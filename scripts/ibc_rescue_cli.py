#!/usr/bin/env python3
"""
IBC Rescue Hub — Python CLI Scanner & Report Generator (Zero external dependencies).

Scans one or more Cosmos bech32 addresses across Chain Registry chains, resolves
`ibc/...` denom traces, checks IBC channel/client health, generates ready-to-run
CLI unwind commands, and exports JSON / CSV reports.

Usage:
  python scripts/ibc_rescue_cli.py luxa1... --json report.json --csv report.csv
  python scripts/ibc_rescue_cli.py cosmos1... osmo1... --chains cosmoshub,osmosis,luxa,celestia
"""

from __future__ import annotations

import argparse
import concurrent.futures
import csv
import hashlib
import json
import sys
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any

REGISTRY_BASE = "https://chains.cosmos.directory"
REST_PROXY_BASE = "https://rest.cosmos.directory"

DEFAULT_CHAINS = [
    "luxa",
    "cosmoshub",
    "osmosis",
    "celestia",
    "noble",
    "secretnetwork",
    "neutron",
    "stride",
    "akash",
    "injective",
    "kava",
    "juno",
    "kujira",
    "dydx",
    "axelar",
    "terra2",
    "sei",
    "persistence",
    "archway",
    "dymension",
    "babylon",
    "genesisl1",
]

# --- Pure-Python Bech32 (BIP-173) for zero-dependency address conversion ---
_BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"
_BECH32_GEN = [0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3]


def _bech32_polymod(values: list[int]) -> int:
    chk = 1
    for v in values:
        top = chk >> 25
        chk = ((chk & 0x1FFFFFF) << 5) ^ v
        for i in range(5):
            if (top >> i) & 1:
                chk ^= _BECH32_GEN[i]
    return chk


def _bech32_hrp_expand(hrp: str) -> list[int]:
    return [ord(x) >> 5 for x in hrp] + [0] + [ord(x) & 31 for x in hrp]


def _bech32_create_checksum(hrp: str, data: list[int]) -> list[int]:
    values = _bech32_hrp_expand(hrp) + data
    polymod = _bech32_polymod(values + [0, 0, 0, 0, 0, 0]) ^ 1
    return [(polymod >> 5 * (5 - i)) & 31 for i in range(6)]


def bech32_decode(addr: str) -> tuple[str, list[int]]:
    if not addr or addr.lower() != addr and addr.upper() != addr:
        raise ValueError("Mixed case bech32 address")
    addr = addr.lower()
    pos = addr.rfind("1")
    if pos < 1 or pos + 7 > len(addr):
        raise ValueError("Invalid bech32 separator position")
    hrp = addr[:pos]
    data: list[int] = []
    for ch in addr[pos + 1 :]:
        idx = _BECH32_CHARSET.find(ch)
        if idx == -1:
            raise ValueError(f"Invalid bech32 character: {ch}")
        data.append(idx)
    if _bech32_polymod(_bech32_hrp_expand(hrp) + data) != 1:
        raise ValueError("Invalid bech32 checksum")
    return hrp, data[:-6]


def bech32_encode(hrp: str, data: list[int]) -> str:
    combined = data + _bech32_create_checksum(hrp, data)
    return hrp + "1" + "".join(_BECH32_CHARSET[d] for d in combined)


def convert_bech32(addr: str, target_prefix: str) -> str:
    _, words = bech32_decode(addr)
    return bech32_encode(target_prefix, words)


def ibc_denom_hash(trace_path: str, base_denom: str) -> str:
    full = f"{trace_path}/{base_denom}" if trace_path else base_denom
    digest = hashlib.sha256(full.encode("utf-8")).hexdigest().upper()
    return f"ibc/{digest}"


# --- HTTP Helpers ---
def http_get_json(url: str, timeout: float = 8.0) -> dict[str, Any] | None:
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": "ibc-rescue-hub-cli/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status != 200:
                return None
            return json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, json.JSONDecodeError):
        return None


def fetch_chain_meta(chain_name: str, timeout: float = 8.0) -> dict[str, Any] | None:
    data = http_get_json(f"{REGISTRY_BASE}/{urllib.parse.quote(chain_name)}", timeout=timeout)
    if not data or "chain" not in data:
        return None
    c = data["chain"]
    rest_urls: list[str] = []
    for item in c.get("apis", {}).get("rest", []) or []:
        addr = str(item.get("address") or "").rstrip("/")
        if addr.startswith("https://"):
            rest_urls.append(addr)
    proxy_url = f"{REST_PROXY_BASE}/{chain_name}"
    if proxy_url not in rest_urls:
        rest_urls.insert(0, proxy_url)
    return {
        "name": chain_name,
        "pretty_name": c.get("pretty_name") or chain_name,
        "chain_id": c.get("chain_id") or "",
        "prefix": c.get("bech32_prefix") or "",
        "slip44": int(c.get("slip44") or 118),
        "daemon": c.get("daemon_name") or f"{chain_name}d",
        "rest": rest_urls[:5],
    }


def rest_get_first(rest_urls: list[str], path: str, timeout: float = 8.0) -> dict[str, Any] | None:
    for base in rest_urls:
        res = http_get_json(f"{base.rstrip('/')}{path}", timeout=timeout)
        if res is not None:
            return res
    return None


@dataclass
class IbcVoucherReport:
    chain: str
    chain_id: str
    address: str
    ibc_denom: str
    amount: str
    base_denom: str
    trace_path: str
    channel: str
    channel_open: bool
    client_status: str
    counterparty_chain_id: str
    ready_to_unwind: bool
    unwind_command: str


@dataclass
class ChainScanReport:
    chain: str
    pretty_name: str
    chain_id: str
    address: str
    status: str
    native_balances: list[dict[str, str]] = field(default_factory=list)
    ibc_vouchers: list[IbcVoucherReport] = field(default_factory=list)
    error: str = ""


def resolve_denom_trace(rest_urls: list[str], ibc_denom: str, timeout: float) -> tuple[str, str] | None:
    h = ibc_denom.split("/", 1)[1]
    # Standard ibc-go v4-v8 endpoint
    res = rest_get_first(rest_urls, f"/ibc/apps/transfer/v1/denom_traces/{h}", timeout)
    if res and isinstance(res.get("denom_trace"), dict):
        dt = res["denom_trace"]
        return str(dt.get("path") or ""), str(dt.get("base_denom") or "")
    # Newer ibc-go v8.5+/v10 endpoint
    res2 = rest_get_first(rest_urls, f"/ibc/apps/transfer/v1/denoms/{h}", timeout)
    if res2 and isinstance(res2.get("denom"), dict):
        dm = res2["denom"]
        hops = dm.get("trace") or []
        path = "/".join(f"{hp.get('port_id', 'transfer')}/{hp.get('channel_id', '')}" for hp in hops)
        return path, str(dm.get("base") or "")
    return None


def check_channel_and_client(
    rest_urls: list[str],
    port_id: str,
    channel_id: str,
    timeout: float,
) -> tuple[bool, str, str]:
    ch_res = rest_get_first(
        rest_urls,
        f"/ibc/core/channel/v1/channels/{urllib.parse.quote(channel_id)}/ports/{urllib.parse.quote(port_id)}",
        timeout,
    )
    ch = (ch_res or {}).get("channel") or {}
    ch_open = ch.get("state") == "STATE_OPEN"

    cs_res = rest_get_first(
        rest_urls,
        f"/ibc/core/channel/v1/channels/{urllib.parse.quote(channel_id)}/ports/{urllib.parse.quote(port_id)}/client_state",
        timeout,
    )
    ics = (cs_res or {}).get("identified_client_state") or {}
    cs = ics.get("client_state") or {}
    counterparty_chain_id = str(cs.get("chain_id") or "")
    client_id = str(ics.get("client_id") or "")

    client_status = "Unknown"
    if client_id:
        st_res = rest_get_first(
            rest_urls,
            f"/ibc/core/client/v1/client_status/{urllib.parse.quote(client_id)}",
            timeout,
        )
        if st_res and st_res.get("status"):
            client_status = str(st_res["status"])
    return ch_open, client_status, counterparty_chain_id


def build_unwind_cli(
    daemon: str,
    chain_id: str,
    port_id: str,
    channel_id: str,
    receiver: str,
    amount: str,
    ibc_denom: str,
) -> str:
    recv = receiver or "<RECEIVER_ADDRESS>"
    return (
        f"{daemon} tx ibc-transfer transfer {port_id} {channel_id} {recv} "
        f"{amount}{ibc_denom} --from <YOUR_KEY> --chain-id {chain_id} --gas auto --gas-adjustment 1.4"
    )


def scan_single_chain(
    meta: dict[str, Any],
    source_addresses: list[tuple[str, str, int]],
    chains_by_id: dict[str, dict[str, Any]],
    timeout: float = 8.0,
) -> ChainScanReport:
    name = meta["name"]
    prefix = meta["prefix"]
    slip44 = meta["slip44"]
    target_addr = ""

    # Exact prefix match first, then slip44 derivation
    for addr, hrp, _ in source_addresses:
        if hrp == prefix:
            target_addr = addr
            break
    if not target_addr:
        for addr, _, addr_slip in source_addresses:
            if addr_slip == slip44:
                try:
                    target_addr = convert_bech32(addr, prefix)
                    break
                except ValueError:
                    continue

    if not target_addr:
        return ChainScanReport(
            chain=name,
            pretty_name=meta["pretty_name"],
            chain_id=meta["chain_id"],
            address="",
            status="skipped",
            error="Different coin_type (supply an address with matching prefix)",
        )

    bal_res = rest_get_first(
        meta["rest"],
        f"/cosmos/bank/v1beta1/balances/{urllib.parse.quote(target_addr)}?pagination.limit=200",
        timeout,
    )
    if bal_res is None:
        return ChainScanReport(
            chain=name,
            pretty_name=meta["pretty_name"],
            chain_id=meta["chain_id"],
            address=target_addr,
            status="error",
            error="REST endpoints unreachable",
        )

    balances = bal_res.get("balances") or []
    natives: list[dict[str, str]] = []
    vouchers: list[IbcVoucherReport] = []

    for b in balances:
        denom = str(b.get("denom") or "")
        amount = str(b.get("amount") or "0")
        if not denom or amount == "0":
            continue
        if not denom.startswith("ibc/"):
            natives.append({"denom": denom, "amount": amount})
            continue

        traced = resolve_denom_trace(meta["rest"], denom, timeout)
        trace_path, base_denom = traced if traced else ("", "unknown")
        segs = [s for s in trace_path.split("/") if s]
        port_id = segs[0] if len(segs) >= 2 else "transfer"
        channel_id = segs[1] if len(segs) >= 2 else ""

        ch_open = False
        client_status = "Unknown"
        cp_chain_id = ""
        if channel_id:
            ch_open, client_status, cp_chain_id = check_channel_and_client(meta["rest"], port_id, channel_id, timeout)

        cp_meta = chains_by_id.get(cp_chain_id)
        recv_addr = ""
        if cp_meta and cp_meta.get("prefix"):
            try:
                if cp_meta.get("slip44") == slip44:
                    recv_addr = convert_bech32(target_addr, cp_meta["prefix"])
            except ValueError:
                recv_addr = ""

        ready = bool(channel_id and ch_open and client_status.lower() == "active")
        cmd = (
            build_unwind_cli(meta["daemon"], meta["chain_id"], port_id, channel_id, recv_addr, amount, denom)
            if channel_id
            else ""
        )
        vouchers.append(
            IbcVoucherReport(
                chain=name,
                chain_id=meta["chain_id"],
                address=target_addr,
                ibc_denom=denom,
                amount=amount,
                base_denom=base_denom,
                trace_path=trace_path,
                channel=channel_id,
                channel_open=ch_open,
                client_status=client_status,
                counterparty_chain_id=cp_chain_id,
                ready_to_unwind=ready,
                unwind_command=cmd,
            )
        )

    return ChainScanReport(
        chain=name,
        pretty_name=meta["pretty_name"],
        chain_id=meta["chain_id"],
        address=target_addr,
        status="done",
        native_balances=natives,
        ibc_vouchers=vouchers,
    )


def export_json(path: str, reports: list[ChainScanReport], addresses: list[str]) -> None:
    payload = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "input_addresses": addresses,
        "chains_scanned": len(reports),
        "total_ibc_vouchers": sum(len(r.ibc_vouchers) for r in reports),
        "reports": [asdict(r) for r in reports],
    }
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2)


def export_csv(path: str, reports: list[ChainScanReport]) -> None:
    fields = [
        "chain",
        "chain_id",
        "address",
        "ibc_denom",
        "amount",
        "base_denom",
        "trace_path",
        "channel",
        "channel_open",
        "client_status",
        "counterparty_chain_id",
        "ready_to_unwind",
        "unwind_command",
    ]
    with open(path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fields)
        writer.writeheader()
        for r in reports:
            for v in r.ibc_vouchers:
                writer.writerow(asdict(v))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="IBC Rescue Hub — Terminal Scanner & Report CLI")
    parser.add_argument("addresses", nargs="+", help="One or more Cosmos bech32 addresses (e.g. luxa1... cosmos1...)")
    parser.add_argument("--chains", default=",".join(DEFAULT_CHAINS), help="Comma-separated chain names from Chain Registry")
    parser.add_argument("--timeout", type=float, default=8.0, help="HTTP request timeout in seconds (default: 8)")
    parser.add_argument("--workers", type=int, default=8, help="Parallel worker threads (default: 8)")
    parser.add_argument("--json", dest="json_out", help="Export full report to JSON file")
    parser.add_argument("--csv", dest="csv_out", help="Export IBC vouchers & unwind commands to CSV file")
    args = parser.parse_args(argv)

    parsed_addrs: list[tuple[str, str, int]] = []
    for raw in args.addresses:
        clean = raw.strip()
        try:
            hrp, _ = bech32_decode(clean)
            slip = 60 if hrp in ("inj", "evmos", "dym") else 118
            parsed_addrs.append((clean, hrp, slip))
        except ValueError as err:
            print(f"[ERROR] Invalid bech32 address '{clean}': {err}", file=sys.stderr)
            return 2

    chain_names = [c.strip().lower() for c in args.chains.split(",") if c.strip()]
    print(f"Loading metadata for {len(chain_names)} chains from Chain Registry...")

    metas: list[dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        for res in pool.map(lambda n: fetch_chain_meta(n, args.timeout), chain_names):
            if res:
                metas.append(res)

    chains_by_id = {m["chain_id"]: m for m in metas if m.get("chain_id")}
    print(f"Scanning {len(metas)} chains...")

    reports: list[ChainScanReport] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        futs = [pool.submit(scan_single_chain, m, parsed_addrs, chains_by_id, args.timeout) for m in metas]
        for fut in concurrent.futures.as_completed(futs):
            rep = fut.result()
            reports.append(rep)
            tag = f"{len(rep.ibc_vouchers)} IBC, {len(rep.native_balances)} native" if rep.status == "done" else rep.status
            print(f"  - {rep.pretty_name:<18} [{rep.status}] {tag}")

    reports.sort(key=lambda r: r.pretty_name.lower())
    all_vouchers = [v for r in reports for v in r.ibc_vouchers]
    ready_vouchers = [v for v in all_vouchers if v.ready_to_unwind]

    print("\n--- Summary ---")
    print(f"Chains scanned : {len(reports)}")
    print(f"IBC vouchers   : {len(all_vouchers)} ({len(ready_vouchers)} ready to unwind)")

    for v in all_vouchers:
        state_lbl = "READY" if v.ready_to_unwind else f"BLOCKED (open={v.channel_open}, client={v.client_status})"
        print(f"\n[{state_lbl}] {v.chain} ({v.address})")
        print(f"  Denom   : {v.ibc_denom}")
        print(f"  Base    : {v.base_denom} | Trace: {v.trace_path or 'n/a'}")
        print(f"  Amount  : {v.amount}")
        if v.unwind_command:
            print(f"  Command : {v.unwind_command}")

    if args.json_out:
        export_json(args.json_out, reports, args.addresses)
        print(f"\nSaved JSON report -> {args.json_out}")
    if args.csv_out:
        export_csv(args.csv_out, reports)
        print(f"Saved CSV report  -> {args.csv_out}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
