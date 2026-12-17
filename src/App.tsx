import { useEffect, useMemo, useRef, useState } from "react";
import { ScanView } from "./components/ScanView";
import { Simulator } from "./components/Simulator";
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
  const [tab, setTab] = useState<"diagnose" | "simulate" | "read">("diagnose");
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
    setWalletError(null);
    if (!wallets[kind]) return;
    try {
      const next = await connectWallet(kind, chains.length ? chains : activeChains);
      setSession(next);
      const preferred = next.addresses.luxa ?? next.addresses.cosmoshub ?? Object.values(next.addresses)[0] ?? "";
      if (preferred) setAddress(preferred);
      setWalletOpen(false);
    } catch (err) {
      setWalletError(err instanceof Error ? err.message : String(err));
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
  };

  return (
    <div className="bm-shell">
      <header className="bm-topbar">
        <div className="bm-brand">
          <img className="bm-mark" src="/logo.png" alt="IBC Rescue Hub" />
          <nav className="bm-tabs" aria-label="Workspace modes">
            <button type="button" className={tab === "diagnose" ? "on" : ""} onClick={() => setTab("diagnose")}>
              {t(lang, "tabDiagnose")}
            </button>
            <button type="button" className={tab === "simulate" ? "on" : ""} onClick={() => setTab("simulate")}>
              {t(lang, "tabSimulate")}
            </button>
            <button type="button" className={tab === "read" ? "on" : ""} onClick={() => setTab("read")}>
              {t(lang, "tabRead")}
            </button>
          </nav>
        </div>

        {tab !== "simulate" ? (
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
          <span className="bm-step-pill"><b>01</b> {t(lang, "stepScan")}</span>
          <span className="bm-step-sep">→</span>
          <span className="bm-step-pill"><b>02</b> {t(lang, "stepTrace")}</span>
          <span className="bm-step-sep">→</span>
          <span className="bm-step-pill"><b>03</b> {t(lang, "stepHealth")}</span>
          <span className="bm-step-sep">→</span>
          <span className="bm-step-pill"><b>04</b> {t(lang, "stepUnwind")}</span>
        </div>
        <span className="bm-subbar-hint">
          {tab === "read" ? t(lang, "readHint") : t(lang, "diagnoseHint")}
        </span>
      </div>

      {loading && <p className="hint bm-loading">{t(lang, "loadingChains")}</p>}
      {bootError && <p className="error bm-loading">{bootError}</p>}
      {!loading && tab === "simulate" && (
        <main className="bm-sim-wrap">
          <Simulator lang={lang} index={index} osmosis={osmosis} luxa={luxa} />
        </main>
      )}
      {!loading && tab !== "simulate" && (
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
                <a href="mailto:contact@luxaecosystem.xyz" className="bm-footer-btn">E-Mail</a>
                <a href="https://x.com/luxaecosystem" target="_blank" rel="noreferrer" className="bm-footer-btn">X</a>
                <a href="https://t.me/LuxaTokenCommunity" target="_blank" rel="noreferrer" className="bm-footer-btn">Telegram</a>
              </div>
            </div>
            <div className="bm-footer-col">
              <span className="bm-footer-heading">ECOSYSTEM</span>
              <div className="bm-footer-links">
                <a href="https://luxaecosystem.xyz" target="_blank" rel="noreferrer" className="bm-footer-btn">Website</a>
                <a href="https://explorer.luxaecosystem.xyz" target="_blank" rel="noreferrer" className="bm-footer-btn">Explorer</a>
                <a href="https://banking.luxaecosystem.xyz" target="_blank" rel="noreferrer" className="bm-footer-btn">LUXA Bank</a>
              </div>
            </div>
            <div className="bm-footer-col">
              <span className="bm-footer-heading">OPEN SOURCE</span>
              <div className="bm-footer-links">
                <a href="https://github.com/luxaecosystem/ibc-rescue-hub" target="_blank" rel="noreferrer" className="bm-footer-btn accent">GitHub Repo</a>
              </div>
            </div>
          </div>
        </div>

        <div className="bm-footer-bottom">
          <span>© 2026 LUXA Ecosystem · {t(lang, "footer")} · v{APP_VERSION}</span>
        </div>
      </footer>
      <dialog
        ref={dialogRef}
        onClose={() => setWalletOpen(false)}
      >
        <h2>{t(lang, "walletTitle")}</h2>
        <p className="muted">{t(lang, "walletBody")}</p>
        <div className="wallet-list">
          {(Object.keys(walletLabels) as WalletKind[]).map((kind) =>
            wallets[kind] ? (
              <button key={kind} type="button" onClick={() => void chooseWallet(kind)}>
                <span>{walletLabels[kind]}</span>
                <span>{t(lang, "connect")}</span>
              </button>
            ) : (
              <a key={kind} href={WALLET_LINKS[kind]} target="_blank" rel="noreferrer">
                <span>{walletLabels[kind]}</span>
                <span>{t(lang, "install")}</span>
              </a>
            ),
          )}
        </div>
        {walletError && <p className="error">{walletError}</p>}
        <div className="actions">
          <button type="button" className="ghost" onClick={() => setWalletOpen(false)}>
            {t(lang, "close")}
          </button>
        </div>
      </dialog>
    </div>
  );
}
