import { useState } from "react";
import type { Chain, ChainScan, IbcHolding } from "../types";
import type { Lang } from "../i18n";
import { t } from "../i18n";
import { buildTransferCli } from "../lib/cli";
import { formatUnits, parseUnits, shortDenom } from "../lib/format";
import { classifyHolding, holdingBlockReason } from "../lib/holding";
import { CopyButton } from "./CopyButton";
import { PathLine } from "./PathLine";

export function TokenCard({
  scan,
  holding,
  lang,
  readOnly,
  canSign,
  signHint,
  busy,
  receiver,
  chainLookup,
  onUnwind,
}: {
  scan: ChainScan;
  holding: IbcHolding;
  lang: Lang;
  readOnly: boolean;
  canSign: boolean;
  signHint?: string;
  busy: boolean;
  receiver: string | null;
  chainLookup: (name: string) => Chain | undefined;
  onUnwind: (amount: string) => void;
}) {
  const step = holding.plan[0];
  const pretty = formatUnits(holding.amount, holding.decimals);
  const [amount, setAmount] = useState(pretty);
  const [touched, setTouched] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const parsed = touched ? parseUnits(amount, holding.decimals) : holding.amount;
  const health = holding.health;
  const channelOk = health?.open ?? step?.open ?? false;
  const clientOk = health ? !health.clientKnown || health.clientActive : step ? !step.clientKnown || step.clientActive : false;
  const blockReason = holdingBlockReason(lang, scan, holding);
  const blocked = classifyHolding(scan, holding) !== "ready";

  const fromChain = step ? chainLookup(step.fromChainName) ?? scan.chain : scan.chain;
  const cli = step
    ? buildTransferCli({
        chain: fromChain,
        sourcePort: step.sourcePort,
        sourceChannel: step.sourceChannel,
        receiver: receiver ?? `<${step.toPrefix || "prefix"}1...>`,
        amount: parsed ?? holding.amount,
        denom: step.sendDenom,
      })
    : "";

  const origin = holding.originName ?? t(lang, "unknownOrigin");
  const sentence = holding.baseDenom
    ? `${t(lang, "nativeOf", { symbol: holding.symbol, origin })}. ${t(lang, "nowOn", { chain: scan.chain.prettyName })}.`
    : t(lang, "traceMissing");

  return (
    <article className="card">
      <header>
        <div>
          <h3 className="symbol">{holding.symbol}</h3>
          <div className="mono faint">{shortDenom(holding.denom)}</div>
        </div>
        <div className="amount">
          <strong>{pretty}</strong>
          <span className="faint">{holding.symbol}</span>
        </div>
      </header>
      <p className="sentence">{sentence}</p>
      <PathLine hops={holding.hops} origin={holding.originName} here={scan.chain.prettyName} lang={lang} />
      <div className="pills">
        <span className={channelOk ? "pill ok" : "pill bad"}>
          {t(lang, "channel")} {step?.sourceChannel ?? "—"} · {channelOk ? t(lang, "open") : t(lang, "closed")}
        </span>
        <span className={health?.clientActive ? "pill ok" : health?.clientKnown ? "pill bad" : "pill warn"}>
          {t(lang, "client")} {health?.clientStatus ?? t(lang, "unknown")}
        </span>
        <span className={scan.gasOk ? "pill ok" : "pill bad"}>
          {t(lang, "gas")} {formatUnits(scan.gasBalance, scan.chain.decimals)} {scan.chain.symbol}
        </span>
        <span className={holding.listedOnOsmosis ? "pill ok" : "pill"}>
          {t(lang, "osmosis")} · {holding.listedOnOsmosis ? t(lang, "recognized") : t(lang, "notListed")}
        </span>
        <span className={holding.listedOnLdex ? "pill ok" : "pill"}>
          {t(lang, "ldex")} · {holding.listedOnLdex ? t(lang, "recognized") : t(lang, "notListed")}
        </span>
      </div>
      {step && (
        <p className="faint">
          {t(lang, "returnVia")}: {step.sourcePort}/{step.sourceChannel} {t(lang, "toward")} {step.toChainId || "?"}
          {receiver ? ` · ${receiver}` : ""}
        </p>
      )}
      {holding.plan.length > 1 && (
        <ol className="checklist">
          {holding.plan.map((item, index) => (
            <li key={`${item.fromChainId}-${item.sourceChannel}`} className={index === 0 ? "now" : ""}>
              {t(lang, "multiHop", { n: index + 1, total: holding.plan.length })} · {item.fromChainId} → {item.toChainId || "?"} · {item.sourceChannel}
            </li>
          ))}
        </ol>
      )}
      {blockReason && <p className={blocked ? "error" : "note"}>{blockReason}</p>}
      {localError && <p className="error">{localError}</p>}
      {!readOnly && step && (
        <div className="actions">
          <label>
            {t(lang, "amount")}
            <input value={amount} onChange={(event) => { setTouched(true); setAmount(event.target.value); }} inputMode="decimal" />
          </label>
          <button
            type="button"
            className="primary"
            disabled={blocked || busy || !canSign}
            onClick={() => {
              if (!parsed) {
                setLocalError(t(lang, "invalidAmount"));
                return;
              }
              if (BigInt(parsed) <= 0n || BigInt(parsed) > BigInt(holding.amount)) {
                setLocalError(t(lang, "partial"));
                return;
              }
              setLocalError(null);
              onUnwind(parsed);
            }}
          >
            {busy ? t(lang, "working") : holding.plan.length > 1 ? t(lang, "signStep", { n: 1 }) : t(lang, "unwind")}
          </button>
          {!canSign && <span className="faint">{signHint ?? t(lang, "needWallet")}</span>}
        </div>
      )}
      {cli && (
        <details open={readOnly}>
          <summary>{t(lang, "cli")}</summary>
          <pre className="cli">{cli}</pre>
          <CopyButton value={cli} lang={lang} label={t(lang, "copyCommand")} />
          <CopyButton value={holding.denom} lang={lang} label={t(lang, "copyDenom")} />
        </details>
      )}
    </article>
  );
}
