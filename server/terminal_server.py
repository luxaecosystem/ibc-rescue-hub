#!/usr/bin/env python3
"""Hardened, zero-dependency backend for LUXA IBC Rescue Terminal & Anti-CORS RPC Proxy.

Features:
- Strict command allowlist (never invokes a shell)
- Per-IP rate limiting + max concurrent scan semaphore
- Disk cache in /mnt/experiments/ibc-terminal/cache
- Read-only anti-CORS REST proxy (/api/rpc/<chain>/<path>)
- Advanced IBC diagnostics: scan, trace, channel, verify, hash, status
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict, deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HOST = os.environ.get("IBC_TERM_HOST", "127.0.0.1")
PORT = int(os.environ.get("IBC_TERM_PORT", "8787"))
WORK_DIR = Path(__file__).resolve().parent.parent
CLI_SCRIPT = WORK_DIR / "scripts" / "ibc_rescue_cli.py"
CACHE_DIR = WORK_DIR / "cache"
START_TIME = time.time()

ALLOWED_ORIGINS = {
    "https://rescue.luxaecosystem.xyz",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
}

BECH32_RE = re.compile(r"^[a-z0-9]{2,20}1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{20,80}$")
CHAIN_NAME_RE = re.compile(r"^[a-z0-9_-]{2,40}$")
CHAIN_LIST_RE = re.compile(r"^[a-z0-9_-]+(,[a-z0-9_-]+)*$")
SAFE_DENOM_RE = re.compile(r"^[a-zA-Z0-9/:._-]{1,128}$")
CHANNEL_ID_RE = re.compile(r"^channel-[0-9]{1,8}$")
TXHASH_RE = re.compile(r"^[0-9A-Fa-f]{64}$")
IBC_HASH_RE = re.compile(r"^(?:ibc/)?([0-9A-Fa-f]{64})$")
SAFE_RPC_PATH_RE = re.compile(r"^(cosmos|ibc|cosmwasm)/[a-zA-Z0-9/._-]{1,220}$")

# Rate limits & concurrency guards
EXEC_LIMIT = (15, 60)   # 15 commands per 60s per IP
RPC_LIMIT = (90, 60)    # 90 proxy calls per 60s per IP
_rate_lock = threading.Lock()
_rate_hits: dict[str, deque[float]] = defaultdict(deque)
_scan_sem = threading.Semaphore(2)


def allow_request(bucket: str, limit: int, window_sec: int) -> bool:
    now = time.time()
    with _rate_lock:
        q = _rate_hits[bucket]
        while q and now - q[0] > window_sec:
            q.popleft()
        if len(q) >= limit:
            return False
        q.append(now)
        return True


def cache_get(key: str, ttl_sec: int) -> bytes | None:
    try:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        path = CACHE_DIR / f"{hashlib.sha256(key.encode()).hexdigest()}.json"
        if not path.exists():
            return None
        age = time.time() - path.stat().st_mtime
        if age > ttl_sec:
            return None
        return path.read_bytes()
    except Exception:
        return None


def cache_put(key: str, data: bytes) -> None:
    try:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        path = CACHE_DIR / f"{hashlib.sha256(key.encode()).hexdigest()}.json"
        path.write_bytes(data)
    except Exception:
        pass


def fetch_rest(chain: str, path: str, query: str = "", ttl_sec: int = 120) -> tuple[int, bytes]:
    clean_path = path.lstrip("/")
    url = f"https://rest.cosmos.directory/{chain}/{clean_path}"
    if query:
        url = f"{url}?{query}"

    cached = cache_get(url, ttl_sec) if ttl_sec > 0 else None
    if cached is not None:
        return 200, cached

    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": "LUXA-IBC-Rescue-Server/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            data = resp.read()
            if resp.status == 200 and ttl_sec > 0:
                cache_put(url, data)
            return resp.status, data
    except urllib.error.HTTPError as err:
        return err.code, err.read()
    except Exception as err:
        return 502, json.dumps({"message": str(err)}).encode("utf-8")


def emit(wfile, tone: str, text: str) -> None:
    line = json.dumps({"tone": tone, "text": text}) + "\n"
    wfile.write(line.encode("utf-8"))
    wfile.flush()


class TerminalHandler(BaseHTTPRequestHandler):
    server_version = "LUXA-IBC-Terminal/1.1"

    def log_message(self, fmt: str, *args) -> None:
        return

    def _client_ip(self) -> str:
        return (
            self.headers.get("CF-Connecting-IP")
            or self.headers.get("X-Forwarded-For", "").split(",")[0].strip()
            or self.client_address[0]
        )

    def _cors_headers(self) -> None:
        origin = self.headers.get("Origin", "")
        allow = origin if origin in ALLOWED_ORIGINS else "https://rescue.luxaecosystem.xyz"
        self.send_header("Access-Control-Allow-Origin", allow)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Vary", "Origin")

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self._cors_headers()
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)

        if parsed.path == "/api/health":
            usage = shutil.disk_usage(WORK_DIR)
            cache_files = len(list(CACHE_DIR.glob("*.json"))) if CACHE_DIR.exists() else 0
            payload = json.dumps({
                "ok": True,
                "service": "luxa-ibc-terminal",
                "uptimeSec": int(time.time() - START_TIME),
                "diskFreeGB": round(usage.free / (1024**3), 2),
                "diskTotalGB": round(usage.total / (1024**3), 2),
                "cacheEntries": cache_files,
            }).encode("utf-8")
            self.send_response(200)
            self._cors_headers()
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(payload)
            return

        if parsed.path.startswith("/api/rpc/"):
            ip = self._client_ip()
            if not allow_request(f"rpc:{ip}", *RPC_LIMIT):
                self.send_response(429)
                self._cors_headers()
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"message":"Rate limit exceeded"}')
                return

            rest = parsed.path[len("/api/rpc/"):]
            parts = rest.split("/", 1)
            if len(parts) != 2:
                self.send_response(400)
                self._cors_headers()
                self.end_headers()
                return
            chain, rpc_path = parts[0].lower(), parts[1]
            if not CHAIN_NAME_RE.match(chain) or not SAFE_RPC_PATH_RE.match(rpc_path):
                self.send_response(403)
                self._cors_headers()
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"message":"Blocked RPC path"}')
                return

            ttl = 300 if ("denom_trace" in rpc_path or "client_state" in rpc_path) else 15
            status, data = fetch_rest(chain, rpc_path, parsed.query, ttl_sec=ttl)
            self.send_response(status)
            self._cors_headers()
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(data)
            return

        self.send_response(404)
        self._cors_headers()
        self.end_headers()

    def do_POST(self) -> None:  # noqa: N802
        if self.path != "/api/exec":
            self.send_response(404)
            self._cors_headers()
            self.end_headers()
            return

        ip = self._client_ip()
        if not allow_request(f"exec:{ip}", *EXEC_LIMIT):
            self.send_response(429)
            self._cors_headers()
            self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
            self.end_headers()
            emit(self.wfile, "bad", "Rate limit exceeded (max 15 commands/min). Please wait a few seconds.")
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(min(length, 4096)).decode("utf-8")
            body = json.loads(raw) if raw else {}
            cmd_str = str(body.get("command", "")).strip()
        except Exception:
            self.send_response(400)
            self._cors_headers()
            self.end_headers()
            return

        self.send_response(200)
        self._cors_headers()
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()

        ok = self._dispatch(cmd_str)
        self.wfile.write((json.dumps({"done": True, "ok": ok}) + "\n").encode("utf-8"))
        self.wfile.flush()

    def _dispatch(self, cmd_str: str) -> bool:
        parts = cmd_str.split()
        if not parts:
            return True

        cmd = parts[0].lower()
        args = parts[1:]

        if cmd in ("help", "?"):
            emit(self.wfile, "live", "┌─ LUXA Server Terminal (Hardened Sandbox)")
            emit(self.wfile, "dim", "├─ scan <address> [--chains a,b,c]   Run Python ibc_rescue_cli.py on server")
            emit(self.wfile, "dim", "├─ trace <ibc/HASH> <chain>          Resolve full IBC denom trace & base asset")
            emit(self.wfile, "dim", "├─ channel <chain> <channel-id>      Inspect IBC channel, counterparty & client")
            emit(self.wfile, "dim", "├─ verify <txhash> <chain>           Check IBC packet delivery / relayer status")
            emit(self.wfile, "dim", "├─ hash <trace_path> <base_denom>    Compute ibc/<SHA256> on server")
            emit(self.wfile, "dim", "├─ status                            Show sandbox uptime, cache & disk")
            emit(self.wfile, "dim", "└─ clear                             Clear terminal output")
            return True

        if cmd == "status":
            usage = shutil.disk_usage(WORK_DIR)
            up = int(time.time() - START_TIME)
            cache_files = len(list(CACHE_DIR.glob("*.json"))) if CACHE_DIR.exists() else 0
            emit(self.wfile, "live", "┌─ Sandbox Status (/mnt/experiments)")
            emit(self.wfile, "ok", f"├─ python: {sys.version.split()[0]} (no-shell allowlist + rate-limit)")
            emit(self.wfile, "ok", f"├─ uptime: {up}s · cache: {cache_files} entries")
            emit(
                self.wfile,
                "tree",
                f"└─ disk: {usage.used / (1024**3):.2f} GB used / {usage.total / (1024**3):.2f} GB total",
            )
            return True

        if cmd == "hash":
            if len(args) < 2 or not SAFE_DENOM_RE.match(args[0]) or not SAFE_DENOM_RE.match(args[1]):
                emit(self.wfile, "bad", "Usage: hash <trace_path> <base_denom>")
                return False
            trace = f"{args[0].strip('/')}/{args[1]}"
            digest = hashlib.sha256(trace.encode("utf-8")).hexdigest().upper()
            emit(self.wfile, "dim", f"├─ trace: {trace}")
            emit(self.wfile, "ok", f"└─ denom: ibc/{digest}")
            return True

        if cmd == "trace":
            if len(args) < 2:
                emit(self.wfile, "bad", "Usage: trace <ibc/HASH> <chain>  (e.g. trace ibc/8965... osmosis)")
                return False
            m = IBC_HASH_RE.match(args[0])
            chain = args[1].lower()
            if not m or not CHAIN_NAME_RE.match(chain):
                emit(self.wfile, "bad", "Invalid ibc/HASH or chain name.")
                return False
            ibc_hash = m.group(1).upper()
            emit(self.wfile, "live", f"┌─ Resolving ibc/{ibc_hash[:10]}... on {chain}")
            status, raw = fetch_rest(chain, f"ibc/apps/transfer/v1/denom_traces/{ibc_hash}", ttl_sec=300)
            if status != 200:
                status, raw = fetch_rest(chain, f"ibc/apps/transfer/v1/denoms/{ibc_hash}", ttl_sec=300)
            if status != 200:
                emit(self.wfile, "bad", f"└─ Failed (HTTP {status})")
                return False
            data = json.loads(raw.decode("utf-8"))
            dt = data.get("denom_trace") or data.get("denom") or {}
            base = dt.get("base_denom") or dt.get("base") or "?"
            path = dt.get("path") or ""
            if not path and isinstance(dt.get("trace"), list):
                path = "/".join(f"{h.get('port_id','transfer')}/{h.get('channel_id','')}" for h in dt["trace"])
            emit(self.wfile, "ok", f"├─ base_denom: {base}")
            emit(self.wfile, "tree", f"└─ trace_path: {path or '(native)'}")
            return True

        if cmd == "channel":
            if len(args) < 2:
                emit(self.wfile, "bad", "Usage: channel <chain> <channel-id>  (e.g. channel osmosis channel-111100)")
                return False
            chain, chan = args[0].lower(), args[1].lower()
            if not CHAIN_NAME_RE.match(chain) or not CHANNEL_ID_RE.match(chan):
                emit(self.wfile, "bad", "Invalid chain or channel-id (e.g. channel-0).")
                return False
            emit(self.wfile, "live", f"┌─ Inspecting {chain} transfer/{chan}")
            st, raw = fetch_rest(chain, f"ibc/core/channel/v1/channels/{chan}/ports/transfer", ttl_sec=60)
            if st != 200:
                emit(self.wfile, "bad", f"└─ Channel query failed (HTTP {st})")
                return False
            ch = json.loads(raw.decode("utf-8")).get("channel", {})
            state = ch.get("state", "UNKNOWN")
            cp = ch.get("counterparty", {})
            conn_hops = ch.get("connection_hops") or []
            emit(self.wfile, "ok" if "OPEN" in state else "bad", f"├─ state: {state}")
            emit(self.wfile, "dim", f"├─ counterparty: {cp.get('port_id','?')}/{cp.get('channel_id','?')}")
            if conn_hops:
                cst, craw = fetch_rest(
                    chain,
                    f"ibc/core/channel/v1/channels/{chan}/ports/transfer/client_state",
                    ttl_sec=60,
                )
                if cst == 200:
                    ics = json.loads(craw.decode("utf-8")).get("identified_client_state", {})
                    cs = ics.get("client_state", {})
                    emit(
                        self.wfile,
                        "tree",
                        f"└─ client: {ics.get('client_id','?')} · peer_chain={cs.get('chain_id','?')} · trusting={cs.get('trusting_period','?')}",
                    )
                    return True
            emit(self.wfile, "tree", "└─ done")
            return True

        if cmd == "verify":
            if len(args) < 2:
                emit(self.wfile, "bad", "Usage: verify <txhash> <chain>")
                return False
            txh, chain = args[0].upper(), args[1].lower()
            if not TXHASH_RE.match(txh) or not CHAIN_NAME_RE.match(chain):
                emit(self.wfile, "bad", "Invalid 64-char hex txhash or chain name.")
                return False
            emit(self.wfile, "live", f"┌─ Verifying IBC tx {txh[:12]}... on {chain}")
            st, raw = fetch_rest(chain, f"cosmos/tx/v1beta1/txs/{txh}", ttl_sec=30)
            if st != 200:
                emit(self.wfile, "bad", f"└─ Tx not found or RPC error (HTTP {st})")
                return False
            resp = json.loads(raw.decode("utf-8")).get("tx_response", {})
            code = resp.get("code", -1)
            height = resp.get("height", "?")
            events = resp.get("events") or []
            ev_types = {e.get("type", "") for e in events}
            emit(self.wfile, "ok" if code == 0 else "bad", f"├─ height={height} code={code}")
            if "acknowledge_packet" in ev_types or "recv_packet" in ev_types:
                emit(self.wfile, "ok", "└─ IBC status: DELIVERED / ACKNOWLEDGED")
            elif "timeout_packet" in ev_types:
                emit(self.wfile, "bad", "└─ IBC status: TIMED OUT (funds refunded on source chain)")
            elif "send_packet" in ev_types:
                emit(self.wfile, "live", "└─ IBC status: SENT (waiting for relayer packet commitment/ack)")
            else:
                emit(self.wfile, "dim", "└─ No IBC packet events found in tx.")
            return True

        if cmd == "scan":
            if not CLI_SCRIPT.exists():
                emit(self.wfile, "bad", "Server CLI script missing.")
                return False
            addr = None
            chains_arg = "luxa,osmosis,cosmoshub,akash"
            i = 0
            while i < len(args):
                a = args[i]
                if a == "--chains" and i + 1 < len(args):
                    if not CHAIN_LIST_RE.match(args[i + 1].lower()):
                        emit(self.wfile, "bad", "Invalid --chains format (use comma-separated lowercase names).")
                        return False
                    chains_arg = args[i + 1].lower()
                    i += 2
                    continue
                if BECH32_RE.match(a):
                    addr = a
                else:
                    emit(self.wfile, "bad", f"Invalid bech32 address: {a}")
                    return False
                i += 1

            if not addr:
                emit(self.wfile, "bad", "Usage: scan <bech32_address> [--chains luxa,osmosis,cosmoshub]")
                return False

            if not _scan_sem.acquire(blocking=False):
                emit(self.wfile, "bad", "Server busy: 2 scans already running. Retry in a few seconds.")
                return False

            try:
                emit(self.wfile, "live", f"┌─ Running server CLI scan for {addr} ({chains_arg})...")
                proc = subprocess.Popen(
                    [sys.executable, str(CLI_SCRIPT), addr, "--chains", chains_arg, "--timeout", "8"],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    cwd=str(WORK_DIR),
                )
                assert proc.stdout is not None
                for raw_line in proc.stdout:
                    line = raw_line.rstrip("\r\n")
                    tone = "dim"
                    if "[READY]" in line or "READY" in line:
                        tone = "ok"
                    elif "[BLOCKED]" in line or "ERROR" in line:
                        tone = "bad"
                    elif "tx ibc-transfer" in line:
                        tone = "live"
                    emit(self.wfile, tone, line)
                rc = proc.wait(timeout=60)
                return rc == 0
            except subprocess.TimeoutExpired:
                proc.kill()
                emit(self.wfile, "bad", "└─ Scan timed out after 60s.")
                return False
            finally:
                _scan_sem.release()

        emit(self.wfile, "bad", f"Command not allowed in server sandbox: {cmd}. Type 'help'.")
        return False


def main() -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    httpd = ThreadingHTTPServer((HOST, PORT), TerminalHandler)
    print(f"LUXA IBC Terminal Server listening on http://{HOST}:{PORT}", flush=True)
    httpd.serve_forever()


if __name__ == "__main__":
    main()
