import { useEffect, useMemo, useRef, useState } from "react";
import type { MapFilter } from "./components/ChainMap";
import { ScanView } from "./components/ScanView";
import { WebTerminal } from "./components/WebTerminal";
import type { Lang } from "./i18n";
import { t } from "./i18n";
import { addressPrefix, convertAddress, isBech32 } from "./lib/bech32";
import { fetchBalance } from "./lib/ibc";
import { DEFAULT_CHAIN_NAMES, EXTRA_CHAIN_NAMES, fetchChainIndex, loadChain, loadChains } from "./lib/registry";
import { gasAlerts, scanAddress } from "./lib/scan";
import { sendIbcTransfer } from "./lib/transfer";
import { WALLET_LINKS, connectWallet, detectWallets, ensureChain } from "./lib/wallets";
import type { Chain, ChainScan, ChainSummary, IbcHolding, UnwindJob, UnwindStep, WalletKind, WalletSession } from "./types";
import { APP_VERSION } from "./version";

const LANG_KEY = "rescue-hub-lang";
const LANG_CHOSEN_KEY = "rescue-hub-lang-chosen";
const CHAINS_KEY = "rescue-hub-chains";
const CHAINS_VERSION_KEY = "rescue-hub-chains-version";
const CHAINS_VERSION = "2";

function savedLang(): Lang {
  if (localStorage.getItem(LANG_CHOSEN_KEY) !== "1") return "en";
  return localStorage.getItem(LANG_KEY) === "it" ? "it" : "en";
}

function savedChains(): string[] {
  let saved: string[] | null = null;
  try {
    const parsed = JSON.parse(localStorage.getItem(CHAINS_KEY) ?? "");
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string") && parsed.length > 0) saved = parsed;
  } catch {
    /* keep the default set */
  }
  if (!saved) return [...DEFAULT_CHAIN_NAMES];
  if (localStorage.getItem(CHAINS_VERSION_KEY) === CHAINS_VERSION) return saved;
  return [...new Set([...DEFAULT_CHAIN_NAMES, ...saved])];
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    });
  });
}

export function App() {
  const [lang, setLang] = useState<Lang>(savedLang);
  function chooseLang(next: Lang) {
    localStorage.setItem(LANG_CHOSEN_KEY, "1");
    setLang(next);
  }
  const [tab, setTab] = useState<"diagnose" | "read" | "terminal">("diagnose");
  const [mapFilter, setMapFilter] = useState<MapFilter>("scanned");
  const [index, setIndex] = useState<ChainSummary[]>([]);
  const [selected, setSelected] = useState<string[]>(savedChains);
  const [chains, setChains] = useState<Chain[]>([]);
  const [chainErrors, setChainErrors] = useState<{ name: string; error: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [session, setSession] = useState<WalletSession | null>(null);
  const [wallets, setWallets] = useState(detectWallets);
  const [walletOpen, setWalletOpen] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [connectingWallet, setConnectingWallet] = useState<WalletKind | null>(null);
  const [address, setAddress] = useState("");
  const [scans, setScans] = useState<ChainScan[]>([]);
  const [progress, setProgress] = useState<string[]>([]);
  const [scanning, setScanning] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [jobs, setJobs] = useState<UnwindJob[]>([]);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const scanAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    document.documentElement.lang = lang;
    localStorage.setItem(LANG_KEY, lang);
  }, [lang]);

  useEffect(() => {
    localStorage.setItem(CHAINS_KEY, JSON.stringify(selected));
    localStorage.setItem(CHAINS_VERSION_KEY, CHAINS_VERSION);
  }, [selected]);

  useEffect(() => {
    const ctrl = new AbortController();
    (async () => {
      try {
        const list = await fetchChainIndex(ctrl.signal);
        if (ctrl.signal.aborted) return;
        setIndex(list);
        const wanted = savedChains().filter((name) => list.some((item) => item.name === name));
        const names = [...new Set([...(wanted.length ? wanted : DEFAULT_CHAIN_NAMES), "osmosis", "luxa"])];
        const loaded = await loadChains(names, ctrl.signal);
        if (ctrl.signal.aborted) return;
        setChains(loaded.chains);
        setChainErrors(loaded.errors);
        setSelected(wanted.length ? wanted : DEFAULT_CHAIN_NAMES);
      } catch (err) {
        if (ctrl.signal.aborted) return;
        setBootError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    })();
    return () => ctrl.abort();
  }, []);

  useEffect(() => {
    const tick = () => setWallets(detectWallets());
    window.addEventListener("focus", tick);
    return () => window.removeEventListener("focus", tick);
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (walletOpen && !dialog.open) dialog.showModal();
    if (!walletOpen && dialog.open) dialog.close();
  }, [walletOpen]);

  const alerts = useMemo(() => gasAlerts(scans), [scans]);
  const moreChains = useMemo(
    () => index.filter((item) => EXTRA_CHAIN_NAMES.includes(item.name) && !selected.includes(item.name)),
    [index, selected],
  );
  const osmosis = chains.find((chain) => chain.name === "osmosis");
  const luxa = chains.find((chain) => chain.name === "luxa");
  const activeChains = chains.filter((chain) => selected.includes(chain.name));

  async function chooseWallet(kind: WalletKind) {
    if (connectingWallet) return;
    setWalletError(null);
    if (!wallets[kind]) return;
    setConnectingWallet(kind);
    try {
      const next = await connectWallet(kind, chains.length ? chains : activeChains);
      setSession(next);
      const preferred = next.addresses.luxa ?? next.addresses.cosmoshub ?? Object.values(next.addresses)[0] ?? "";
      if (preferred) setAddress(preferred);
      setWalletOpen(false);
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      if (raw.toUpperCase().includes("VAULT_LOCKED")) {
        setWalletError(
          lang === "it"
            ? "Spider Vault è bloccato: sbloccalo nell'estensione e clicca di nuovo Connetti."
            : "Spider Vault is locked — unlock it in the extension popup and click Connect again.",
        );
      } else {
        setWalletError(raw);
      }
    } finally {
      setConnectingWallet(null);
    }
  }

  async function sourceChainFor(value: string): Promise<Chain> {
    const prefix = addressPrefix(value);
    const known = chains.find((chain) => chain.prefix === prefix);
    if (known) return known;
    const summary = index.find((item) => item.prefix === prefix);
    if (!summary) throw new Error(t(lang, "prefixUnknown", { prefix }));
    return loadChain(summary.name);
  }

  async function runScan() {
    setFormError(null);
    const value = address.trim();
    if (!isBech32(value)) {
      setFormError(t(lang, "badAddress"));
      return;
    }
    if (activeChains.length === 0) {
      setFormError(t(lang, "emptySelection"));
      return;
    }
    scanAbort.current?.abort();
    const ctrl = new AbortController();
    scanAbort.current = ctrl;
    setScanning(true);
    setProgress([]);
    setScans([]);
    try {
      const source = await sourceChainFor(value);
      const chainsToScan = activeChains.some((c) => c.name === source.name)
        ? activeChains
        : [source, ...activeChains];
      const result = await scanAddress({
        address: value,
        source,
        chains: chainsToScan,
        index,
        osmosis,
        luxa,
        signal: ctrl.signal,
        onProgress: (item) => {
          const line = `${item.chain}: ${item.phase}${item.detail ? ` ${item.detail}` : ""}`;
          setProgress((prev) => [...prev.filter((row) => !row.startsWith(`${item.chain}:`)), line]);
        },
      });
      if (!ctrl.signal.aborted) setScans(result);
    } catch (err) {
      if (!ctrl.signal.aborted) setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!ctrl.signal.aborted) setScanning(false);
    }
  }

  async function chainByStep(name: string): Promise<Chain | null> {
    return chains.find((chain) => chain.name === name) ?? (name ? loadChain(name).catch(() => null) : null);
  }

  async function senderFor(chain: Chain): Promise<string> {
    if (!session) throw new Error(t(lang, "needWallet"));
    const known = session.addresses[chain.name];
    if (known) return known;
    await ensureChain(session.provider, chain);
    const key = await session.provider.getKey(chain.chainId);
    setSession((prev) => (prev ? { ...prev, addresses: { ...prev.addresses, [chain.name]: key.bech32Address } } : prev));
    return key.bech32Address;
  }

  async function runStep(job: UnwindJob, indexStep: number) {
    if (!session) {
      setFormError(t(lang, "needWallet"));
      setWalletOpen(true);
      return;
    }
    const step: UnwindStep | undefined = job.steps[indexStep];
    if (!step) return;
    setJobs((prev) => prev.map((item) => (item.id === job.id ? { ...item, status: "signing", index: indexStep, error: undefined } : item)));
    try {
      const from = await chainByStep(step.fromChainName);
      const to = await chainByStep(step.toChainName);
      if (!from || !to) throw new Error(t(lang, "noReceiver"));
      const sender = await senderFor(from);
      const receiver =
        session.addresses[to.name] ?? (from.slip44 === to.slip44 ? convertAddress(sender, to.prefix) : "");
      if (!receiver) throw new Error(t(lang, "noReceiver"));
      const before = await fetchBalance(to, receiver, step.arriveDenom).catch(() => 0n);
      const sent = await sendIbcTransfer({
        chain: from,
        provider: session.provider,
        sender,
        receiver,
        denom: step.sendDenom,
        amount: job.amount,
        sourceChannel: step.sourceChannel,
        sourcePort: step.sourcePort,
      });
      setJobs((prev) => prev.map((item) => (item.id === job.id ? { ...item, status: "relaying", txHash: sent.hash } : item)));
      const target = before + BigInt(job.amount);
      let arrived = false;
      for (let attempt = 0; attempt < 20; attempt++) {
        await sleep(8000);
        const now = await fetchBalance(to, receiver, step.arriveDenom).catch(() => 0n);
        if (now >= target) {
          arrived = true;
          break;
        }
      }
      setJobs((prev) =>
        prev.map((item) => {
          if (item.id !== job.id) return item;
          if (!arrived) return { ...item, status: "error", error: t(lang, "awaiting") };
          const next = indexStep + 1;
          if (next >= item.steps.length) return { ...item, status: "done", index: item.steps.length };
          return { ...item, status: "ready", index: next };
        }),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setJobs((prev) => prev.map((item) => (item.id === job.id ? { ...item, status: "error", error: message } : item)));
    }
  }

  function startUnwind(scan: ChainScan, holding: IbcHolding, amount: string) {
    if (holding.plan.length === 0) return;
    const job: UnwindJob = {
      id: `${scan.chain.chainId}:${holding.denom}`,
      symbol: holding.symbol,
      steps: holding.plan,
      index: 0,
      status: "signing",
      amount,
    };
    setJobs((prev) => [...prev.filter((item) => item.id !== job.id), job]);
    void runStep(job, 0);
  }

  const walletLabels: Record<WalletKind, string> = {
    spider: "Spider Vault",
    keplr: "Keplr",
    cosmostation: "Cosmostation",
    metamask: "MetaMask",
  };

  const walletIcons: Record<WalletKind, string> = {
    spider: "/wallets/spider.png",
    keplr: "/wallets/keplr.png",
    cosmostation: "/wallets/cosmostation.jpg",
    metamask: "/wallets/metamask.jpg",
  };

  const scanStats = useMemo(() => {
    let activeChains = 0;
    let ibcChains = 0;
    let readyVouchers = 0;
    let blockedVouchers = 0;
    for (const s of scans) {
      if (s.ibc.length > 0 || s.native.length > 0) activeChains++;
      if (s.ibc.length > 0) ibcChains++;
      for (const h of s.ibc) {
        if (h.health?.open && h.health.clientActive && s.gasOk) readyVouchers++;
        else blockedVouchers++;
      }
    }
    return { activeChains, ibcChains, readyVouchers, blockedVouchers };
  }, [scans]);

  return (
    <div className="bm-shell">
      <header className="bm-topbar">
        <div className="bm-brand">
          <img className="bm-mark" src="/logo.png" alt="IBC Rescue Hub" />
          <nav className="bm-tabs" aria-label="Workspace modes">
            <button type="button" className={tab === "diagnose" ? "on" : ""} onClick={() => setTab("diagnose")}>
              {t(lang, "tabDiagnose")}
            </button>
            <button type="button" className={tab === "read" ? "on" : ""} onClick={() => setTab("read")}>
              {t(lang, "tabRead")}
            </button>
            <button type="button" className={tab === "terminal" ? "on" : ""} onClick={() => setTab("terminal")}>
              Terminal
            </button>
          </nav>
        </div>

        {tab !== "terminal" ? (
          <form
            className="bm-searchbar"
            onSubmit={(e) => {
              e.preventDefault();
              void runScan();
            }}
          >
            <span className="bm-search-icon" aria-hidden="true">⌕</span>
            <input
              value={address}
              placeholder={t(lang, "addressPlaceholder")}
              spellCheck={false}
              onChange={(event) => setAddress(event.target.value)}
            />
            <button type="submit" className="bm-scan-btn" disabled={scanning || chains.length === 0}>
              {scanning ? t(lang, "scanning") : t(lang, "scan")}
            </button>
          </form>
        ) : (
          <div className="bm-topbar-title">{t(lang, "tagline")}</div>
        )}

        <div className="bm-top-actions">
          <div className="lang" role="group" aria-label={lang === "it" ? "Lingua" : "Language"}>
            <button type="button" className={lang === "en" ? "on" : ""} onClick={() => chooseLang("en")} aria-label="English">
              <img src="/flags/1x1/gb.svg" alt="" />
              EN
            </button>
            <button type="button" className={lang === "it" ? "on" : ""} onClick={() => chooseLang("it")} aria-label="Italiano">
              <img src="/flags/1x1/it.svg" alt="" />
              IT
            </button>
          </div>
          {session ? (
            <button type="button" className="ghost" onClick={() => setSession(null)}>
              {walletLabels[session.kind]} · {session.accountName} · ×
            </button>
          ) : (
            <button type="button" className="bm-connect-btn" onClick={() => setWalletOpen(true)}>
              {t(lang, "connect")}
            </button>
          )}
        </div>
      </header>

      <div className="bm-subbar">
        <div className="bm-steps-inline">
          {scans.length > 0 && tab !== "terminal" ? (
            <>
              <button
                type="button"
                className={`bm-filter-pill ${mapFilter === "scanned" ? "on" : ""}`}
                onClick={() => setMapFilter("scanned")}
              >
                {lang === "it" ? "Scansionate" : "Scanned"} ({scanStats.activeChains})
              </button>
              <button
                type="button"
                className={`bm-filter-pill ${mapFilter === "ibc" ? "on" : ""}`}
                onClick={() => setMapFilter("ibc")}
              >
                IBC ({scanStats.ibcChains})
              </button>
              <button
                type="button"
                className={`bm-filter-pill ok ${mapFilter === "ready" ? "on" : ""}`}
                onClick={() => setMapFilter("ready")}
              >
                {lang === "it" ? "Pronti" : "Ready"} ({scanStats.readyVouchers})
              </button>
              <button
                type="button"
                className={`bm-filter-pill bad ${mapFilter === "blocked" ? "on" : ""}`}
                onClick={() => setMapFilter("blocked")}
              >
                {lang === "it" ? "Bloccati" : "Blocked"} ({scanStats.blockedVouchers})
              </button>
              <button
                type="button"
                className={`bm-filter-pill ${mapFilter === "all-chains" ? "on" : ""}`}
                onClick={() => setMapFilter("all-chains")}
              >
                {lang === "it" ? "Tutte" : "All"} ({selected.length})
              </button>
              <button
                type="button"
                className="bm-filter-pill"
                onClick={() => setTab("terminal")}
              >
                {lang === "it" ? "Terminale" : "Terminal"} ↗
              </button>
            </>
          ) : (
            <>
              <span className="bm-step-pill">
                <b>{selected.length}</b> {lang === "it" ? "chain attive" : "active chains"}
              </span>
              {tab !== "terminal" && (
                <button
                  type="button"
                  className="bm-filter-pill"
                  onClick={() => setTab("terminal")}
                >
                  {lang === "it" ? "Apri Terminale" : "Open Terminal"}
                </button>
              )}
            </>
          )}
        </div>
        <span className="bm-subbar-hint">
          {scans.length > 0 && tab !== "terminal"
            ? `${scanStats.readyVouchers} ${lang === "it" ? "pronti" : "ready"} · ${scanStats.blockedVouchers} ${lang === "it" ? "bloccati" : "blocked"}`
            : tab === "read"
              ? t(lang, "readHint")
              : t(lang, "diagnoseHint")}
        </span>
      </div>

      {loading && <p className="hint bm-loading">{t(lang, "loadingChains")}</p>}
      {bootError && <p className="error bm-loading">{bootError}</p>}
      {!loading && tab === "terminal" && (
        <main className="bm-sim-wrap">
          <WebTerminal
            lang={lang}
            chains={chains}
            selected={new Set(selected)}
            index={index}
            address={address}
            scans={scans}
            osmosis={osmosis}
            luxa={luxa}
            onScanComplete={(results, scannedAddr) => {
              setScans(results);
              setAddress(scannedAddr);
            }}
          />
        </main>
      )}
      {!loading && tab !== "terminal" && (
        <ScanView
          lang={lang}
          readOnly={tab === "read"}
          index={index}
          selected={selected}
          chains={chains}
          moreChains={moreChains}
          scans={scans}
          alerts={alerts}
          jobs={jobs}
          progress={progress}
          scanning={scanning}
          formError={formError}
          session={session}
          chainErrors={chainErrors}
          mapFilter={mapFilter}
          onToggle={(name) => setSelected((prev) => (prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name]))}
          onSelectDefaults={() => {
            const loadedNames = chains.map((c) => c.name);
            const extraNames = moreChains.map((m) => m.name).filter((n) => !loadedNames.includes(n));
            if (extraNames.length === 0 && selected.length >= loadedNames.length) {
              setSelected(DEFAULT_CHAIN_NAMES.filter((n) => loadedNames.includes(n)));
              return;
            }
            setSelected([...new Set([...selected, ...loadedNames, ...extraNames])]);
            if (extraNames.length > 0) {
              void loadChains(extraNames)
                .then((res) => {
                  if (res.chains.length > 0) {
                    setChains((prev) => {
                      const have = new Set(prev.map((c) => c.name));
                      return [...prev, ...res.chains.filter((c) => !have.has(c.name))];
                    });
                  }
                })
                .catch((err) => setFormError(err instanceof Error ? err.message : String(err)));
            }
          }}
          onAdd={(name) => {
            void loadChain(name)
              .then((chain) => {
                setChains((prev) => (prev.some((item) => item.name === chain.name) ? prev : [...prev, chain]));
                setSelected((prev) => (prev.includes(name) ? prev : [...prev, name]));
              })
              .catch((err) => setFormError(err instanceof Error ? err.message : String(err)));
          }}
          onUnwind={startUnwind}
          onContinue={(job) => void runStep(job, job.index)}
        />
      )}
      <footer className="bm-footer">
        <div className="bm-footer-top">
          <div className="bm-footer-brand">
            <img src="/luxa-ecosystem-logo.png" alt="LUXA Ecosystem" className="bm-footer-logo" />
            <p className="bm-footer-desc">
              {lang === "it"
                ? "Client-side IBC Rescue Hub per l'ecosistema Cosmos: zero custodia, nessun server, firma diretta dal tuo wallet."
                : "Client-side IBC Rescue Hub for the Cosmos ecosystem — non-custodial, zero server, direct wallet signing."}
            </p>
            <div className="bm-footer-pill">
              <i />
              <span>{lang === "it" ? "Non-custodial · Verifica sempre canali e indirizzi." : "Non-custodial · Always verify channels & addresses."}</span>
            </div>
          </div>

          <div className="bm-footer-cols">
            <div className="bm-footer-col">
              <span className="bm-footer-heading">CONTACT</span>
              <div className="bm-footer-links">
                <a href="mailto:contact@luxaecosystem.xyz" className="bm-footer-btn">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zm0 3.2V17h16V8.2l-8 5.3-8-5.3zm8 2.9L19.4 6H4.6L12 11.1z" /></svg>
                  E-Mail
                </a>
                <a href="https://x.com/luxaecosystem" target="_blank" rel="noreferrer" className="bm-footer-btn">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18.244 2H21.5l-7.11 8.126L22.75 22h-6.545l-5.126-6.705L5.21 22H1.95l7.606-8.693L1.5 2h6.71l4.633 6.126L18.244 2zm-1.14 18.04h1.804L7.234 3.857H5.3L17.104 20.04z" /></svg>
                  X
                </a>
                <a href="https://t.me/LuxaTokenCommunity" target="_blank" rel="noreferrer" className="bm-footer-btn">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M21.94 3.45a1.1 1.1 0 0 0-1.16-.17L2.77 10.69a1.05 1.05 0 0 0 .06 1.98l4.53 1.49 1.74 5.56a1 1 0 0 0 1.69.39l2.63-2.69 4.78 3.55a1.1 1.1 0 0 0 1.73-.66L22.2 4.65a1.1 1.1 0 0 0-.26-1.2zM9.4 13.73l8.67-5.64-6.79 6.82-.32 3.16-1.56-4.34z" /></svg>
                  Telegram
                </a>
              </div>
            </div>
            <div className="bm-footer-col">
              <span className="bm-footer-heading">ECOSYSTEM</span>
              <div className="bm-footer-links">
                <a href="https://luxaecosystem.xyz" target="_blank" rel="noreferrer" className="bm-footer-btn">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm6.93 6h-3.17a14.4 14.4 0 0 0-1.38-3.56A8.03 8.03 0 0 1 18.93 8zM12 4.04c.83 1.2 1.48 2.53 1.91 3.96h-3.82c.43-1.43 1.08-2.76 1.91-3.96zM4.26 14a7.8 7.8 0 0 1 0-4h3.38a16.4 16.4 0 0 0-.14 2c0 .68.05 1.35.14 2H4.26zm.81 2h3.17c.32 1.25.78 2.45 1.38 3.56A8.03 8.03 0 0 1 5.07 16zm3.17-8H5.07a8.03 8.03 0 0 1 4.55-3.56A14.4 14.4 0 0 0 8.24 8zM12 19.96c-.83-1.2-1.48-2.53-1.91-3.96h3.82c-.43 1.43-1.08 2.76-1.91 3.96zM14.34 14H9.66a14.3 14.3 0 0 1-.16-2c0-.68.06-1.35.16-2h4.68c.1.65.16 1.32.16 2s-.06 1.35-.16 2zm.04 5.56c.6-1.11 1.06-2.31 1.38-3.56h3.17a8.03 8.03 0 0 1-4.55 3.56zM16.36 14c.09-.65.14-1.32.14-2s-.05-1.35-.14-2h3.38a7.8 7.8 0 0 1 0 4h-3.38z" /></svg>
                  Website
                </a>
                <a href="https://explorer.luxaecosystem.xyz" target="_blank" rel="noreferrer" className="bm-footer-btn">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2 3 7v10l9 5 9-5V7l-9-5zm0 2.3L18.6 8 12 11.7 5.4 8 12 4.3zM5 9.7l6 3.4v6.6l-6-3.3V9.7zm8 10v-6.6l6-3.4v6.7l-6 3.3z" /></svg>
                  Explorer
                </a>
                <a href="https://banking.luxaecosystem.xyz" target="_blank" rel="noreferrer" className="bm-footer-btn">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2 2 7v2h20V7L12 2zm-7 9v7H3v2h18v-2h-2v-7h-3v7h-2.5v-7h-3v7H8v-7H5z" /></svg>
                  LUXA Bank
                </a>
              </div>
            </div>
            <div className="bm-footer-col">
              <span className="bm-footer-heading">OPEN SOURCE</span>
              <div className="bm-footer-links">
                <a href="https://github.com/luxaecosystem/ibc-rescue-hub" target="_blank" rel="noreferrer" className="bm-footer-btn">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.18-3.37-1.18-.45-1.15-1.11-1.46-1.11-1.46-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.9 1.53 2.35 1.09 2.92.83.09-.65.35-1.09.63-1.34-2.22-.25-4.56-1.11-4.56-4.95 0-1.09.39-1.99 1.03-2.69-.1-.25-.45-1.28.1-2.66 0 0 .84-.27 2.75 1.02A9.56 9.56 0 0 1 12 6.84c.85 0 1.71.11 2.51.34 1.91-1.29 2.75-1.02 2.75-1.02.55 1.38.2 2.41.1 2.66.64.7 1.03 1.6 1.03 2.69 0 3.85-2.34 4.7-4.57 4.95.36.31.68.92.68 1.85v2.75c0 .27.18.58.69.48A10 10 0 0 0 12 2z" /></svg>
                  GitHub Repo
                </a>
              </div>
            </div>
          </div>
        </div>

        <div className="bm-footer-bottom">
          <span>
            © 2026{" "}
            <strong className="bm-brand-luxa">LUXA</strong>
            <strong className="bm-brand-eco">ECOSYSTEM</strong>{" "}
            · {t(lang, "footer")} · v{APP_VERSION}
          </span>
        </div>
      </footer>
      <dialog
        ref={dialogRef}
        className="bm-wallet-dialog"
        onClose={() => setWalletOpen(false)}
      >
        <div className="bm-wallet-head">
          <div className="bm-wallet-head-left">
            <span className="bm-wallet-shield" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18">
                <path
                  fill="currentColor"
                  d="M21 7H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2zm0 9H5V9h16v7zm-3-3.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM18 4H6a1 1 0 0 0 0 2h12a1 1 0 1 0 0-2z"
                />
              </svg>
            </span>
            <div>
              <h2>{t(lang, "walletTitle")}</h2>
              <p className="bm-wallet-sub">{t(lang, "walletBody")}</p>
            </div>
          </div>
          <button
            type="button"
            className="bm-wallet-x"
            aria-label={t(lang, "close")}
            onClick={() => setWalletOpen(false)}
          >
            ×
          </button>
        </div>

        <div className="bm-wallet-list">
          {(Object.keys(walletLabels) as WalletKind[]).map((kind) => {
            const installed = wallets[kind];
            const isConnecting = connectingWallet === kind;
            const badgeColor =
              kind === "spider"
                ? "#22d3ee"
                : kind === "keplr"
                  ? "#a855f7"
                  : kind === "cosmostation"
                    ? "#38bdf8"
                    : "#f97316";
            return installed ? (
              <button
                key={kind}
                type="button"
                className="bm-wallet-card"
                disabled={Boolean(connectingWallet)}
                onClick={() => void chooseWallet(kind)}
              >
                <span className="bm-wallet-left">
                  <span className="bm-wallet-avatar" style={{ borderColor: badgeColor }}>
                    <img src={walletIcons[kind]} alt={walletLabels[kind]} className="bm-wallet-img" />
                  </span>
                  <span className="bm-wallet-info">
                    <strong>{walletLabels[kind]}</strong>
                    <small>
                      <i className="bm-wallet-dot" />
                      {lang === "it" ? "Rilevato" : "Detected"}
                    </small>
                  </span>
                </span>
                <span className="bm-wallet-cta">
                  {isConnecting
                    ? lang === "it"
                      ? "Connessione..."
                      : "Connecting..."
                    : t(lang, "connect")}
                </span>
              </button>
            ) : (
              <a
                key={kind}
                href={WALLET_LINKS[kind]}
                target="_blank"
                rel="noreferrer"
                className="bm-wallet-card muted"
              >
                <span className="bm-wallet-left">
                  <span className="bm-wallet-avatar" style={{ borderColor: "rgba(148,163,184,0.3)" }}>
                    <img src={walletIcons[kind]} alt={walletLabels[kind]} className="bm-wallet-img" />
                  </span>
                  <span className="bm-wallet-info">
                    <strong>{walletLabels[kind]}</strong>
                    <small>{lang === "it" ? "Non installato" : "Not installed"}</small>
                  </span>
                </span>
                <span className="bm-wallet-cta ghost">{t(lang, "install")} ↗</span>
              </a>
            );
          })}
        </div>

        {walletError && <p className="bm-wallet-error">{walletError}</p>}

        <div className="bm-wallet-foot">
          <span>
            {lang === "it"
              ? "100% client-side · Nessuna chiave lascia il browser"
              : "100% client-side · Keys never leave your browser"}
          </span>
          <button type="button" className="ghost" onClick={() => setWalletOpen(false)}>
            {t(lang, "close")}
          </button>
        </div>
      </dialog>
    </div>
  );
}
