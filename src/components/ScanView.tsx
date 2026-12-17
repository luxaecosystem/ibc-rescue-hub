import { useEffect, useRef, useState } from "react";
import type { Lang } from "../i18n";
import { t } from "../i18n";
import { convertAddress } from "../lib/bech32";
import { buildTransferCli } from "../lib/cli";
import { formatUnits } from "../lib/format";
import { classifyHolding, holdingBlockReason } from "../lib/holding";
import type { Chain, ChainScan, ChainSummary, GasAlert, IbcHolding, UnwindJob, WalletSession } from "../types";
import { ChainMap, type MapFilter } from "./ChainMap";
import { CopyButton } from "./CopyButton";
import { TokenCard } from "./TokenCard";

function progressTone(line: string) {
  if (line.includes(": error")) return "bad";
  if (line.includes(": skipped")) return "dim";
  if (line.includes(": done")) return "ok";
  return "live";
}

export function ScanView({
  lang,
  readOnly,
  index,
  selected,
  chains,
  moreChains,
  scans,
  alerts,
  jobs,
  progress,
  scanning,
  formError,
  session,
  chainErrors,
  mapFilter,
  onToggle,
  onSelectDefaults,
  onAdd,
  onUnwind,
  onContinue,
}: {
  lang: Lang;
  readOnly: boolean;
  index: ChainSummary[];
  selected: string[];
  chains: Chain[];
  moreChains: ChainSummary[];
  scans: ChainScan[];
  alerts: GasAlert[];
  jobs: UnwindJob[];
  progress: string[];
  scanning: boolean;
  formError: string | null;
  session: WalletSession | null;
  chainErrors: { name: string; error: string }[];
  mapFilter?: MapFilter;
  onToggle: (name: string) => void;
  onSelectDefaults: () => void;
  onAdd: (name: string) => void;
  onUnwind: (scan: ChainScan, holding: IbcHolding, amount: string) => void;
  onContinue: (job: UnwindJob) => void;
}) {
  const logRef = useRef<HTMLDivElement>(null);
  const [dockTab, setDockTab] = useState<"summary" | "ready" | "gas" | "stuck">("summary");
  const [dockOpen, setDockOpen] = useState(false);
  const [termOpen, setTermOpen] = useState(false);

  useEffect(() => {
    const node = logRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [progress, scanning]);

  const chainByName = (name: string) => chains.find((chain) => chain.name === name);
  const ibcScans = scans.filter((scan) => scan.ibc.length > 0);
  const rows = ibcScans.flatMap((scan) => scan.ibc.map((holding) => ({ scan, holding })));
  const readyRows = rows.filter((row) => classifyHolding(row.scan, row.holding) === "ready");
  const gasRows = rows.filter((row) => classifyHolding(row.scan, row.holding) === "gas");
  const stuckRows = rows.filter((row) => classifyHolding(row.scan, row.holding) === "stuck");
  const blockedChains = scans.filter((scan) => scan.skipReason || scan.error);
  const quiet = scans.filter((scan) => scan.native.length > 0);
  const anyBalance = scans.some((scan) => scan.native.length > 0 || scan.ibc.length > 0);
  const showGroups = scans.length > 0 && (rows.length > 0 || blockedChains.length > 0);
  const gasChainNames = new Set(gasRows.map((row) => row.scan.chain.name));

  useEffect(() => {
    if (scanning) {
      setTermOpen(true);
    } else if (scans.length > 0) {
      setTermOpen(false);
      if (readyRows.length > 0) {
        setDockTab("ready");
        setDockOpen(true);
      } else if (gasRows.length > 0) {
        setDockTab("gas");
        setDockOpen(true);
      } else {
        setDockTab("summary");
      }
    }
  }, [scanning, scans.length, readyRows.length, gasRows.length]);

  function cardFor(row: { scan: ChainScan; holding: IbcHolding }) {
    const { scan, holding } = row;
    const walletAddress = session?.addresses[scan.chain.name];
    const sameWallet = Boolean(walletAddress && scan.address === walletAddress);
    return (
      <TokenCard
        key={`${scan.chain.chainId}:${holding.denom}`}
        scan={scan}
        holding={holding}
        lang={lang}
        readOnly={readOnly}
        canSign={sameWallet}
        signHint={session && !sameWallet ? t(lang, "addressMismatch") : t(lang, "needWallet")}
        busy={jobs.some((job) => job.id === `${scan.chain.chainId}:${holding.denom}` && (job.status === "signing" || job.status === "relaying"))}
        receiver={receiverFor(scan, holding, session)}
        chainLookup={chainByName}
        onUnwind={(amount) => onUnwind(scan, holding, amount)}
      />
    );
  }

  const hasDockData = jobs.length > 0 || showGroups || (scans.length > 0 && ibcScans.length === 0) || quiet.length > 0;

  const terminalWidget = progress.length > 0 ? (
    <div className={`bm-terminal-card ${termOpen ? "open" : ""}`}>
      <div className="bm-term-head">
        <span className="term-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="bm-term-label">
          {lang === "it" ? "Terminale Scan" : "Scan Log"} ({progress.length})
        </span>
        <div className="bm-term-actions">
          <CopyButton compact value={progress.join("\n")} lang={lang} />
          <button
            type="button"
            className="bm-dock-toggle"
            onClick={() => setTermOpen((v) => !v)}
            aria-label={termOpen ? "Collapse terminal" : "Expand terminal"}
          >
            {termOpen ? "▴" : "▾"}
          </button>
        </div>
      </div>
      {termOpen && (
        <div className="term-body bm-term-body" ref={logRef} aria-live="polite">
          {progress.map((line) => (
            <div key={line} className={progressTone(line)}>
              <span className="prompt">$</span>
              {line}
            </div>
          ))}
          {scanning && (
            <div className="caret" aria-hidden="true">
              <span className="prompt">$</span>
              <i />
            </div>
          )}
        </div>
      )}
    </div>
  ) : null;

  const floatingDock = (hasDockData || terminalWidget) ? (
    <>
      {terminalWidget}
      {hasDockData && (
    <div className={`bm-floating-dock ${dockOpen ? "open" : ""}`}>
      <div className="bm-dock-bar">
        <span className="term-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <div className="bm-dock-tabs">
          <button
            type="button"
            className={dockOpen && dockTab === "summary" ? "on" : ""}
            onClick={() => {
              setDockOpen(dockTab === "summary" ? !dockOpen : true);
              setDockTab("summary");
            }}
          >
            {lang === "it" ? "Riepilogo & Saldi" : "Summary & Balances"} ({quiet.length})
          </button>
          <button
            type="button"
            className={dockOpen && dockTab === "ready" ? "on" : ""}
            onClick={() => {
              setDockOpen(dockTab === "ready" ? !dockOpen : true);
              setDockTab("ready");
            }}
          >
            {t(lang, "groupReady")} ({readyRows.length})
          </button>
          {gasRows.length > 0 && (
            <button
              type="button"
              className={dockOpen && dockTab === "gas" ? "on" : ""}
              onClick={() => {
                setDockOpen(dockTab === "gas" ? !dockOpen : true);
                setDockTab("gas");
              }}
            >
              {t(lang, "groupGas")} ({gasRows.length})
            </button>
          )}
          {(stuckRows.length > 0 || blockedChains.length > 0) && (
            <button
              type="button"
              className={dockOpen && dockTab === "stuck" ? "on" : ""}
              onClick={() => {
                setDockOpen(dockTab === "stuck" ? !dockOpen : true);
                setDockTab("stuck");
              }}
            >
              {t(lang, "groupStuck")} ({stuckRows.length + blockedChains.length})
            </button>
          )}
        </div>
        <button
          type="button"
          className="bm-dock-toggle"
          onClick={() => setDockOpen((v) => !v)}
          aria-label={dockOpen ? "Collapse panel" : "Expand panel"}
        >
          {dockOpen ? "▾" : "▴"}
        </button>
      </div>
      {dockOpen && (
        <div className="bm-dock-body">
      {jobs.map((job) => (
        <article key={job.id} className="job">
          <strong>
            {job.symbol} · {t(lang, "multiHop", { n: Math.min(job.index + 1, job.steps.length), total: job.steps.length })}
          </strong>
          <p className="muted">
            {job.status === "relaying" && t(lang, "jobRelaying")}
            {job.status === "ready" && t(lang, "jobReady", { n: job.index + 1 })}
            {job.status === "done" && t(lang, "jobDone")}
            {job.status === "signing" && t(lang, "working")}
            {job.status === "error" && `${t(lang, "jobError")}: ${job.error ?? ""}`}
          </p>
          {job.txHash && <p className="mono faint">{t(lang, "tx")} {job.txHash}</p>}
          <ol className="checklist">
            {job.steps.map((step, index) => (
              <li key={`${step.fromChainId}-${index}`} className={index < job.index ? "done" : index === job.index ? "now" : ""}>
                {step.fromChainId} → {step.toChainId} · {step.sourceChannel}
              </li>
            ))}
          </ol>
          {job.status === "ready" && !readOnly && (
            <div className="job-actions">
              <button type="button" className="primary" onClick={() => onContinue(job)}>
                {t(lang, "signStep", { n: job.index + 1 })}
              </button>
            </div>
          )}
        </article>
      ))}
      {dockTab === "ready" && showGroups && (
        <>
          <header className="group-lead">
            <h2>
              {t(lang, "groupReady")} <span>{readyRows.length}</span>
            </h2>
            <p>{t(lang, "groupReadyHint")}</p>
          </header>
          {readyRows.length === 0 ? (
            <p className="note">{t(lang, "groupReadyEmpty")}</p>
          ) : (
            <div className="stack">{readyRows.map((row) => cardFor(row))}</div>
          )}
        </>
      )}
      {dockTab === "gas" && gasRows.length > 0 && (
            <>
              <header className="group-lead">
                <h2>
                  {t(lang, "groupGas")} <span>{gasRows.length}</span>
                </h2>
                <p>{t(lang, "groupGasHint")}</p>
              </header>
              {alerts
                .filter((alert) => gasChainNames.has(alert.chain.name))
                .map((alert) => (
                  <div key={alert.chain.name} className="banner">
                    <strong>
                      {t(lang, "gasMissing")} · {alert.chain.prettyName}
                    </strong>
                    <p>{feeSentence(alert, lang)}</p>
                    <FeeMove alert={alert} scans={scans} lang={lang} />
                    {alert.holders.length === 0 && BigInt(alert.gasBalance || "0") === 0n && alert.chain.website && (
                      <a href={alert.chain.website} target="_blank" rel="noreferrer">
                        {t(lang, "website")}
                      </a>
                    )}
                  </div>
                ))}
              <div className="stack">{gasRows.map((row) => cardFor(row))}</div>
            </>
      )}
      {dockTab === "stuck" && (stuckRows.length > 0 || blockedChains.length > 0) && (
            <>
              <header className="group-lead">
                <h2>
                  {t(lang, "groupStuck")} <span>{stuckRows.length + blockedChains.length}</span>
                </h2>
                <p>{t(lang, "groupStuckHint")}</p>
              </header>
              <div className="stuck-list">
                {blockedChains.map((scan) => (
                  <p key={scan.chain.name}>
                    <strong>{scan.chain.prettyName}</strong>
                    <span>{scan.skipReason ? t(lang, "coinTypeSkip") : scan.error}</span>
                  </p>
                ))}
                {stuckRows.map((row) => (
                  <details key={`${row.scan.chain.chainId}:${row.holding.denom}`}>
                    <summary>
                      <strong>
                        {row.holding.symbol} · {formatUnits(row.holding.amount, row.holding.decimals)}
                      </strong>
                      <span>
                        {row.scan.chain.prettyName} — {holdingBlockReason(lang, row.scan, row.holding)}
                      </span>
                    </summary>
                    {cardFor(row)}
                  </details>
                ))}
              </div>
            </>
      )}
      {dockTab === "summary" && scans.length > 0 && ibcScans.length === 0 && (
        <p className="note">{anyBalance ? t(lang, "noIbc") : t(lang, "noBalances")}</p>
      )}
      {dockTab === "summary" && quiet.length > 0 && (
        <>
          <h2 className="section-title">{t(lang, "nativeBalances")}</h2>
          <div className="stack">
            {quiet.map((scan) => (
              <article key={scan.chain.name} className="card">
                <header>
                  <h3 className="symbol" style={{ fontSize: 22 }}>{scan.chain.prettyName}</h3>
                  {scan.address && <CopyButton value={scan.address} lang={lang} />}
                </header>
                {scan.skipReason && <p className="muted">{t(lang, "coinTypeSkip")}</p>}
                {scan.error && <p className="error">{scan.error}</p>}
                {scan.address && <p className="mono faint">{scan.address}</p>}
                {scan.native.map((row) => (
                  <div key={row.denom} className="native-row">
                    <span>{row.symbol}</span>
                    <span className="mono">{formatUnits(row.amount, row.decimals)}</span>
                  </div>
                ))}
              </article>
            ))}
          </div>
        </>
      )}
        </div>
      )}
    </div>
      )}
    </>
  ) : null;

  return (
    <section className="bm-workspace">
      {readOnly && <p className="note bm-note-inline">{t(lang, "modeNote")}</p>}
      {chainErrors.length > 0 && (
        <p className="error bm-inline-msg">
          {t(lang, "chainFailed")}: {chainErrors.map((item) => `${item.name} (${item.error})`).join(" · ")}
        </p>
      )}
      {formError && <p className="error bm-inline-msg">{formError}</p>}
      <ChainMap
        lang={lang}
        chains={chains}
        selected={selected}
        moreChains={moreChains}
        scans={scans}
        index={index}
        mapFilter={mapFilter}
        onToggle={onToggle}
        onSelectDefaults={onSelectDefaults}
        onAdd={onAdd}
        bottomOverlay={floatingDock}
      />
    </section>
  );
}

function stillNeed(balance: string, fee: string): string {
  try {
    const gap = BigInt(fee) - BigInt(balance || "0");
    return gap > 0n ? gap.toString() : fee;
  } catch {
    return fee;
  }
}

function feeRoute(alert: GasAlert, scans: ChainScan[]) {
  for (const holder of alert.holders) {
    if (holder.kind !== "ibc") continue;
    const source = scans.find((scan) => scan.chain.name === holder.chainName);
    const holding = source?.ibc.find((item) => item.denom === holder.denom);
    const step = holding?.plan[0];
    if (!source || !holding || !step) continue;
    if (step.toChainId !== alert.chain.chainId && step.toChainName !== alert.chain.name) continue;
    return { source, holding, step };
  }
  return null;
}

function FeeMove({ alert, scans, lang }: { alert: GasAlert; scans: ChainScan[]; lang: Lang }) {
  const needRaw = stillNeed(alert.gasBalance, alert.feeAmount);
  const need = formatUnits(needRaw, alert.chain.decimals);
  const route = feeRoute(alert, scans);
  const target = scans.find((scan) => scan.chain.name === alert.chain.name);
  if (!route || !target?.address) {
    return <p className="fee-move">{t(lang, "feeGet", { need, symbol: alert.chain.symbol, chain: alert.chain.prettyName })}</p>;
  }
  let covered = false;
  try {
    covered = BigInt(route.holding.amount) >= BigInt(needRaw);
  } catch {
    covered = false;
  }
  if (!covered) {
    return (
      <p className="fee-move">
        {t(lang, "feeShort", {
          from: route.source.chain.prettyName,
          have: formatUnits(route.holding.amount, route.holding.decimals),
          symbol: route.holding.symbol,
          need,
          chain: alert.chain.prettyName,
          channel: route.step.sourceChannel,
        })}
      </p>
    );
  }
  const cli = buildTransferCli({
    chain: route.source.chain,
    sourcePort: route.step.sourcePort,
    sourceChannel: route.step.sourceChannel,
    receiver: target.address,
    amount: needRaw,
    denom: route.step.sendDenom,
  });
  return (
    <div className="fee-move">
      <p>
        {t(lang, "feeSend", {
          from: route.source.chain.prettyName,
          have: formatUnits(route.holding.amount, route.holding.decimals),
          symbol: route.holding.symbol,
          need,
          channel: route.step.sourceChannel,
          to: target.address,
        })}
      </p>
      <pre className="cli">{cli}</pre>
      <CopyButton value={cli} lang={lang} label={t(lang, "copyCommand")} />
    </div>
  );
}

function feeSentence(alert: GasAlert, lang: Lang): string {
  if (alert.holders.length > 0) {
    return t(lang, "gasHave", {
      symbol: alert.chain.symbol,
      where: alert.holders.map((holder) => holder.prettyName).join(", "),
    });
  }
  if (BigInt(alert.gasBalance || "0") > 0n) {
    return t(lang, "gasShort", {
      symbol: alert.chain.symbol,
      have: formatUnits(alert.gasBalance, alert.chain.decimals),
      fee: formatUnits(alert.feeAmount, alert.chain.decimals),
      chain: alert.chain.prettyName,
    });
  }
  return t(lang, "gasNone", {
    symbol: alert.chain.symbol,
    fee: formatUnits(alert.feeAmount, alert.chain.decimals),
    chain: alert.chain.prettyName,
  });
}

function receiverFor(scan: ChainScan, holding: IbcHolding, session: WalletSession | null): string | null {
  const step = holding.plan[0];
  if (!step || !scan.address) return null;
  if (session?.addresses[step.toChainName]) return session.addresses[step.toChainName];
  if (!step.toPrefix || scan.chain.slip44 !== step.toSlip44) return null;
  try {
    return convertAddress(scan.address, step.toPrefix);
  } catch {
    return null;
  }
}
