import { useEffect, useMemo, useRef, useState } from "react";
import type { Lang } from "../i18n";
import { addressPrefix, convertAddress, isBech32 } from "../lib/bech32";
import { ibcDenomHash, traceString } from "../lib/denom";
import { formatUnits, shortDenom } from "../lib/format";
import { loadChain } from "../lib/registry";
import { scanAddress } from "../lib/scan";
import type { Chain, ChainScan, ChainSummary } from "../types";

type LineTone = "ok" | "bad" | "live" | "dim" | "cmd";

type TermLine = {
  id: number;
  text: string;
  tone: LineTone;
};

type Props = {
  lang: Lang;
  chains: Chain[];
  selected: Set<string>;
  index: ChainSummary[];
  address: string;
  scans: ChainScan[];
  osmosis?: Chain;
  luxa?: Chain;
  onScanComplete?: (results: ChainScan[], scannedAddress: string) => void;
};

function downloadFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function csvCell(value: string | number | boolean): string {
  const s = String(value);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function WebTerminal({
  lang,
  chains,
  selected,
  index,
  address,
  scans,
  osmosis,
  luxa,
  onScanComplete,
}: Props) {
  const nextId = useRef(1);
  const [lines, setLines] = useState<TermLine[]>(() => [
    {
      id: nextId.current++,
      text: "LUXA IBC Rescue Hub — Interactive Browser Terminal v1.0.0",
      tone: "live",
    },
    {
      id: nextId.current++,
      text:
        lang === "it"
          ? "100% client-side. Digita 'help' per i comandi o clicca un comando rapido sopra."
          : "100% client-side. Type 'help' for commands or click a quick command above.",
      tone: "dim",
    },
  ]);
  const [input, setInput] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const [running, setRunning] = useState(false);
  const [lastScans, setLastScans] = useState<ChainScan[]>(scans);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (scans.length > 0 && lastScans.length === 0) {
      setLastScans(scans);
    }
  }, [scans, lastScans.length]);

  useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [lines]);

  const activeScans = lastScans.length > 0 ? lastScans : scans;

  const pushLines = (items: { text: string; tone: LineTone }[]) => {
    setLines((prev) => [
      ...prev.slice(-300),
      ...items.map((item) => ({ id: nextId.current++, text: item.text, tone: item.tone })),
    ]);
  };

  const pushLine = (text: string, tone: LineTone = "dim") => {
    pushLines([{ text, tone }]);
  };

  const voucherSummary = useMemo(() => {
    let ready = 0;
    let blocked = 0;
    for (const s of activeScans) {
      for (const h of s.ibc) {
        if (h.health?.open && h.health.clientActive && s.gasOk) ready++;
        else blocked++;
      }
    }
    return { ready, blocked, total: ready + blocked };
  }, [activeScans]);

  const runCommand = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;

    setHistory((prev) => [trimmed, ...prev.slice(0, 49)]);
    setHistIdx(-1);
    setInput("");
    pushLine(`luxa@rescue-hub:~$ ${trimmed}`, "cmd");

    const parts = trimmed.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const args = parts.slice(1);

    if (cmd === "clear" || cmd === "cls") {
      setLines([]);
      return;
    }

    if (cmd === "help" || cmd === "?") {
      pushLines([
        { text: "Available commands:", tone: "live" },
        { text: "  scan [address] [--chains a,b,c]   Scan address for IBC vouchers & unwind routes", tone: "dim" },
        { text: "  convert <address> <prefix>        Convert bech32 address to target prefix", tone: "dim" },
        { text: "  hash <trace_path> <base_denom>    Compute ibc/<SHA256> voucher denom", tone: "dim" },
        { text: "  chains [--all]                    List selected or all loaded chains", tone: "dim" },
        { text: "  export json | csv                 Download scan report from browser", tone: "dim" },
        { text: "  clear                             Clear terminal output", tone: "dim" },
      ]);
      return;
    }

    if (cmd === "chains") {
      const showAll = args.includes("--all");
      const list = showAll ? chains : chains.filter((c) => selected.has(c.name));
      pushLine(
        `${showAll ? "Loaded" : "Selected"} chains (${list.length}):`,
        "live",
      );
      const rows = list.map((c) => `  ${c.name.padEnd(18)} ${c.chainId.padEnd(22)} prefix=${c.prefix} slip44=${c.slip44}`);
      for (const r of rows) pushLine(r, "dim");
      return;
    }

    if (cmd === "convert") {
      if (args.length < 2) {
        pushLine("Usage: convert <bech32_address> <target_prefix>  (e.g. convert luxa1... osmo)", "bad");
        return;
      }
      const [addr, prefix] = args;
      if (!isBech32(addr)) {
        pushLine(`Invalid bech32 address: ${addr}`, "bad");
        return;
      }
      try {
        const converted = convertAddress(addr, prefix);
        pushLine(`${addr} -> ${converted}`, "ok");
      } catch (err) {
        pushLine(err instanceof Error ? err.message : String(err), "bad");
      }
      return;
    }

    if (cmd === "hash") {
      if (args.length < 2) {
        pushLine("Usage: hash <trace_path> <base_denom>  (e.g. hash transfer/channel-0 uatom)", "bad");
        return;
      }
      const [tracePath, baseDenom] = args;
      try {
        const fullTrace = traceString(tracePath, baseDenom);
        const hashed = await ibcDenomHash(fullTrace);
        pushLine(`trace: ${fullTrace}`, "dim");
        pushLine(`denom: ${hashed}`, "ok");
      } catch (err) {
        pushLine(err instanceof Error ? err.message : String(err), "bad");
      }
      return;
    }

    if (cmd === "export") {
      const fmt = (args[0] ?? "json").toLowerCase();
      if (activeScans.length === 0) {
        pushLine("No scan results yet. Run 'scan <address>' first.", "bad");
        return;
      }
      if (fmt === "json") {
        const payload = {
          generatedAt: new Date().toISOString(),
          chainsScanned: activeScans.length,
          results: activeScans.map((s) => ({
            chain: s.chain.name,
            chainId: s.chain.chainId,
            address: s.address,
            skipReason: s.skipReason ?? null,
            error: s.error ?? null,
            gasOk: s.gasOk,
            gasBalance: s.gasBalance,
            feeAmount: s.feeAmount,
            native: s.native,
            ibc: s.ibc.map((h) => ({
              denom: h.denom,
              amount: h.amount,
              symbol: h.symbol,
              tracePath: h.tracePath,
              baseDenom: h.baseDenom,
              originName: h.originName,
              channelOpen: h.health?.open ?? false,
              clientActive: h.health?.clientActive ?? false,
              readyToUnwind: Boolean(h.health?.open && h.health.clientActive && s.gasOk),
              plan: h.plan,
            })),
          })),
        };
        downloadFile("ibc-rescue-report.json", JSON.stringify(payload, null, 2), "application/json");
        pushLine(`Downloaded ibc-rescue-report.json (${activeScans.length} chains).`, "ok");
        return;
      }
      if (fmt === "csv") {
        const header = [
          "chain",
          "chain_id",
          "address",
          "denom",
          "symbol",
          "amount",
          "trace_path",
          "base_denom",
          "channel",
          "channel_open",
          "client_active",
          "gas_ok",
          "ready",
        ].join(",");
        const rows: string[] = [header];
        for (const s of activeScans) {
          for (const h of s.ibc) {
            const firstStep = h.plan[0];
            const ready = Boolean(h.health?.open && h.health.clientActive && s.gasOk);
            rows.push(
              [
                s.chain.name,
                s.chain.chainId,
                s.address ?? "",
                h.denom,
                h.symbol,
                formatUnits(h.amount, h.decimals),
                h.tracePath ?? "",
                h.baseDenom ?? "",
                firstStep?.sourceChannel ?? h.health?.channelId ?? "",
                h.health?.open ?? false,
                h.health?.clientActive ?? false,
                s.gasOk,
                ready,
              ]
                .map(csvCell)
                .join(","),
            );
          }
        }
        downloadFile("ibc-rescue-report.csv", rows.join("\n"), "text/csv;charset=utf-8");
        pushLine(`Downloaded ibc-rescue-report.csv (${rows.length - 1} IBC voucher rows).`, "ok");
        return;
      }
      pushLine("Usage: export json | export csv", "bad");
      return;
    }

    if (cmd === "scan") {
      if (running) {
        pushLine("A scan is already running. Click Stop or wait for completion.", "bad");
        return;
      }
      let targetAddr = address.trim();
      let chainFilter: string[] | null = null;
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "--chains" && args[i + 1]) {
          chainFilter = args[i + 1]
            .split(",")
            .map((x) => x.trim().toLowerCase())
            .filter(Boolean);
          i++;
        } else if (!a.startsWith("--") && isBech32(a)) {
          targetAddr = a;
        } else if (!a.startsWith("--") && !isBech32(a)) {
          pushLine(`Invalid bech32 address: ${a}`, "bad");
          return;
        }
      }

      if (!targetAddr || !isBech32(targetAddr)) {
        pushLine("Provide a valid bech32 address (e.g. scan luxa1...) or connect a wallet first.", "bad");
        return;
      }

      const prefix = addressPrefix(targetAddr);
      let sourceChain = chains.find((c) => c.prefix === prefix);
      if (!sourceChain) {
        const summary = index.find((c) => c.prefix === prefix);
        if (summary) {
          try {
            sourceChain = await loadChain(summary.name);
          } catch {
            sourceChain = undefined;
          }
        }
      }
      if (!sourceChain) {
        pushLine(`Unknown address prefix '${prefix}' in Chain Registry.`, "bad");
        return;
      }

      let targetChains: Chain[] = [];
      if (chainFilter && chainFilter.length > 0) {
        for (const name of chainFilter) {
          const hit = chains.find((c) => c.name === name);
          if (hit) targetChains.push(hit);
          else {
            const summary = index.find((c) => c.name === name);
            if (summary) {
              try {
                targetChains.push(await loadChain(summary.name));
              } catch {
                pushLine(`Failed to load chain '${name}'.`, "bad");
              }
            } else {
              pushLine(`Chain '${name}' not found in registry.`, "bad");
            }
          }
        }
      } else {
        targetChains = chains.filter((c) => selected.has(c.name));
      }

      if (targetChains.length === 0) {
        pushLine("No target chains selected.", "bad");
        return;
      }

      setRunning(true);
      const controller = new AbortController();
      abortRef.current = controller;
      pushLine(
        `Scanning ${targetAddr} (${sourceChain.prettyName}) across ${targetChains.length} chains...`,
        "live",
      );

      try {
        const results = await scanAddress({
          address: targetAddr,
          source: sourceChain,
          chains: targetChains,
          index,
          osmosis,
          luxa,
          signal: controller.signal,
          onProgress: (p) => {
            if (p.phase === "done") pushLine(`  $${p.chain}: done`, "ok");
            else if (p.phase === "skipped") pushLine(`  $${p.chain}: skipped (coin_type mismatch)`, "dim");
            else if (p.phase === "error") pushLine(`  $${p.chain}: error (${p.detail ?? "rpc"})`, "bad");
          },
        });
        setLastScans(results);
        onScanComplete?.(results, targetAddr);

        let totalVouchers = 0;
        let readyCount = 0;
        for (const r of results) {
          for (const h of r.ibc) {
            totalVouchers++;
            const ready = Boolean(h.health?.open && h.health.clientActive && r.gasOk);
            if (ready) readyCount++;
            const amt = formatUnits(h.amount, h.decimals);
            const tag = ready ? "[READY]" : "[BLOCKED]";
            const step = h.plan[0];
            pushLine(
              `  ${tag} ${r.chain.prettyName}: ${amt} ${h.symbol} (${shortDenom(h.denom)}) -> ${h.originName ?? "origin"}`,
              ready ? "ok" : "bad",
            );
            if (step && r.address) {
              const recv = convertAddress(r.address, step.toPrefix);
              const cmdLine = `${r.chain.daemon} tx ibc-transfer transfer ${step.sourcePort} ${step.sourceChannel} ${recv} ${h.amount}${h.denom} --from ${r.address} --chain-id ${r.chain.chainId} --fees ${r.feeAmount}${r.chain.feeDenom}`;
              pushLine(`    $ ${cmdLine}`, "dim");
            }
          }
        }
        pushLine(
          `Scan complete: ${results.length} chains, ${totalVouchers} IBC vouchers (${readyCount} ready to unwind).`,
          totalVouchers > 0 ? "ok" : "live",
        );
      } catch (err) {
        if (controller.signal.aborted) {
          pushLine("Scan aborted by user.", "bad");
        } else {
          pushLine(err instanceof Error ? err.message : String(err), "bad");
        }
      } finally {
        setRunning(false);
        abortRef.current = null;
      }
      return;
    }

    pushLine(`Unknown command '${cmd}'. Type 'help' for available commands.`, "bad");
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void runCommand(input);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (history.length === 0) return;
      const next = Math.min(histIdx + 1, history.length - 1);
      setHistIdx(next);
      setInput(history[next]);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (histIdx <= 0) {
        setHistIdx(-1);
        setInput("");
      } else {
        const next = histIdx - 1;
        setHistIdx(next);
        setInput(history[next]);
      }
    }
  };

  return (
    <section className="bm-webterm">
      <div className="bm-webterm-head">
        <div className="bm-webterm-title">
          <span className="bm-webterm-dot" />
          <strong>LUXA Rescue CLI</strong>
          <span className="bm-webterm-sub">
            {lang === "it" ? "Terminale interattivo nel browser" : "Interactive in-browser terminal"}
          </span>
        </div>
        <div className="bm-webterm-chips">
          <button type="button" className="bm-webterm-chip" onClick={() => void runCommand("help")}>
            help
          </button>
          <button
            type="button"
            className="bm-webterm-chip"
            disabled={running}
            onClick={() => void runCommand(address ? `scan ${address}` : "scan")}
          >
            scan
          </button>
          <button type="button" className="bm-webterm-chip" onClick={() => void runCommand("chains")}>
            chains
          </button>
          <button
            type="button"
            className="bm-webterm-chip"
            disabled={activeScans.length === 0}
            onClick={() => void runCommand("export json")}
          >
            export json ({voucherSummary.total})
          </button>
          <button
            type="button"
            className="bm-webterm-chip"
            disabled={activeScans.length === 0}
            onClick={() => void runCommand("export csv")}
          >
            export csv
          </button>
          <button type="button" className="bm-webterm-chip" onClick={() => void runCommand("clear")}>
            clear
          </button>
          {running && (
            <button
              type="button"
              className="bm-webterm-chip bm-webterm-stop"
              onClick={() => abortRef.current?.abort()}
            >
              Stop
            </button>
          )}
        </div>
      </div>

      <div
        className="bm-webterm-body"
        ref={bodyRef}
        onClick={() => inputRef.current?.focus()}
      >
        {lines.map((line) => (
          <div key={line.id} className={`bm-webterm-line bm-webterm-${line.tone}`}>
            {line.text}
          </div>
        ))}
      </div>

      <div className="bm-webterm-prompt">
        <span className="bm-webterm-ps1">luxa@rescue-hub:~$</span>
        <input
          ref={inputRef}
          type="text"
          className="bm-webterm-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={
            lang === "it"
              ? "Scrivi un comando (es. scan luxa1..., convert luxa1... osmo, help)"
              : "Type a command (e.g. scan luxa1..., convert luxa1... osmo, help)"
          }
          spellCheck={false}
          autoComplete="off"
        />
      </div>
    </section>
  );
}
