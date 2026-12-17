import { useState } from "react";
import type { Lang } from "../i18n";
import { t, type MsgKey } from "../i18n";
import { shortDenom } from "../lib/format";
import { loadChain } from "../lib/registry";
import { simulateRoute } from "../lib/route";
import type { Chain, ChainSummary, RouteAction, RouteSimulation } from "../types";
import { ChainSelect } from "./ChainSelect";
import { CopyButton } from "./CopyButton";

const ATOM = "ibc/27394FB092D2ECCD56123C74F36E4C1F926001CEADA9CA97EA622B25F41E5EB2";

const ACTION_KEY: Record<RouteAction, MsgKey> = {
  canonical: "simCanonical",
  noncanonical: "simNonCanon",
  unwind: "simUnwind",
  double_wrap: "simWrap",
};

export function Simulator({
  lang,
  index,
  osmosis,
  luxa,
}: {
  lang: Lang;
  index: ChainSummary[];
  osmosis?: Chain;
  luxa?: Chain;
}) {
  const [fromName, setFromName] = useState("cosmoshub");
  const [toName, setToName] = useState("osmosis");
  const [denom, setDenom] = useState("uatom");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RouteSimulation | null>(null);

  async function run(next?: { from: string; to: string; denom: string }) {
    const from = next?.from ?? fromName;
    const to = next?.to ?? toName;
    const token = (next?.denom ?? denom).trim();
    if (next) {
      setFromName(next.from);
      setToName(next.to);
      setDenom(next.denom);
    }
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const [fromChain, toChain] = await Promise.all([loadChain(from), loadChain(to)]);
      const osmo = osmosis ?? (from === "osmosis" ? fromChain : to === "osmosis" ? toChain : await loadChain("osmosis").catch(() => undefined));
      const lux = luxa ?? (from === "luxa" ? fromChain : to === "luxa" ? toChain : await loadChain("luxa").catch(() => undefined));
      setResult(await simulateRoute({ from: fromChain, to: toChain, denom: token, osmosis: osmo, luxa: lux }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const unwindName = result?.unwindChainId ? index.find((item) => item.chainId === result.unwindChainId)?.prettyName ?? result.unwindChainId : "";

  return (
    <section className="panel">
      <p className="hint">{t(lang, "simHint")}</p>
      <div className="presets">
        <button type="button" className="ghost" onClick={() => run({ from: "cosmoshub", to: "osmosis", denom: "uatom" })}>
          {t(lang, "presetAtom")}
        </button>
        <button type="button" className="ghost" onClick={() => run({ from: "osmosis", to: "cosmoshub", denom: ATOM })}>
          {t(lang, "presetBack")}
        </button>
        <button type="button" className="ghost" onClick={() => run({ from: "osmosis", to: "celestia", denom: ATOM })}>
          {t(lang, "presetWrap")}
        </button>
      </div>
      <div className="sim-grid">
        <ChainSelect label={t(lang, "simFrom")} value={fromName} options={index} onChange={setFromName} />
        <ChainSelect label={t(lang, "simTo")} value={toName} options={index} onChange={setToName} />
        <label className="wide">
          {t(lang, "simToken")}
          <input value={denom} spellCheck={false} placeholder={t(lang, "simTokenHint")} onChange={(event) => setDenom(event.target.value)} />
        </label>
      </div>
      <div className="actions">
        <button type="button" className="primary" disabled={busy || !denom.trim() || fromName === toName} onClick={() => run()}>
          {busy ? t(lang, "scanning") : t(lang, "simRun")}
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      {result && (
        <div className="result">
          <h2 className="section-title">{t(lang, "simTitle")}</h2>
          <span className={result.action === "double_wrap" || result.action === "noncanonical" ? "pill bad" : "pill ok"}>
            {t(lang, ACTION_KEY[result.action])}
          </span>
          <div className="kv">
            <span>{t(lang, "sourceChannel")}</span>
            <code>{result.sourceChannel}</code>
            <span />
          </div>
          <div className="kv">
            <span>{t(lang, "destChannel")}</span>
            <code>{result.destChannel}</code>
            <span />
          </div>
          <div className="kv">
            <span>{t(lang, "resultTrace")}</span>
            <code>{result.resultTrace}</code>
            <CopyButton value={result.resultTrace} lang={lang} />
          </div>
          <div className="kv">
            <span>{t(lang, "resultDenom")}</span>
            <code title={result.resultDenom}>{shortDenom(result.resultDenom)}</code>
            <CopyButton value={result.resultDenom} lang={lang} />
          </div>
          <div className="pills">
            <span className={result.onDestination ? "pill ok" : "pill bad"}>
              {t(lang, "destination")} · {result.onDestination ? t(lang, "recognized") : t(lang, "notListed")}
            </span>
            <span className={result.onOsmosis ? "pill ok" : "pill"}>
              {t(lang, "osmosis")} · {result.onOsmosis ? t(lang, "recognized") : t(lang, "notListed")}
            </span>
            <span className={result.onLdex ? "pill ok" : "pill"}>
              {t(lang, "ldex")} · {result.onLdex ? t(lang, "recognized") : t(lang, "notListed")}
            </span>
          </div>
          {result.action === "double_wrap" && result.unwindChannel && (
            <p className="banner">{t(lang, "simAdvice", { channel: result.unwindChannel, chain: unwindName || "?" })}</p>
          )}
        </div>
      )}
    </section>
  );
}
