import type { AssetMeta, Chain, ChainSummary } from "../types";

export const DEFAULT_CHAIN_NAMES = [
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
];

/** One-click adds. They are not scanned until the user turns them on. */
export const EXTRA_CHAIN_NAMES = [
  "mantra",
  "xion",
  "initia",
  "saga",
  "provenance",
  "regen",
  "bitsong",
  "chihuahua",
  "migaloo",
  "sommelier",
  "nolus",
  "evmos",
  "fetchhub",
  "bandchain",
  "sentinel",
  "lava",
  "nibiru",
  "pryzm",
  "passage",
  "aura",
  "quicksilver",
  "quasar",
  "omniflixhub",
  "assetmantle",
  "sifchain",
];

const DIRECTORY = "https://chains.cosmos.directory";

const chainCache = new Map<string, Chain>();
let indexCache: ChainSummary[] | null = null;

function num(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n;
}

function httpsList(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const item of list) {
    const address = typeof item === "string" ? item : item && typeof item === "object" ? (item as { address?: string }).address : undefined;
    if (typeof address === "string" && address.startsWith("https://")) {
      out.push(address.replace(/\/+$/, ""));
    }
  }
  return out;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function readAssets(raw: unknown): AssetMeta[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const a = item as {
      symbol?: string;
      denom?: string;
      decimals?: number;
      base?: { denom?: string; aliases?: string[] };
      denom_units?: { aliases?: string[] }[];
    };
    const denom = a.denom ?? a.base?.denom;
    if (!denom) return [];
    const aliases = [
      ...(a.base?.aliases ?? []),
      ...(a.denom_units?.flatMap((u) => u.aliases ?? []) ?? []),
    ].filter((x) => typeof x === "string");
    return [
      {
        symbol: a.symbol || denom,
        denom,
        decimals: typeof a.decimals === "number" ? a.decimals : 6,
        aliases,
      },
    ];
  });
}

export function normalizeChain(root: Record<string, unknown>): Chain {
  const chain = (root.chain && typeof root.chain === "object" ? root.chain : root) as Record<string, unknown>;
  const name = String(chain.chain_name ?? root.name ?? "");
  const fees = chain.fees as { fee_tokens?: { denom?: string; low_gas_price?: number; average_gas_price?: number; high_gas_price?: number }[] } | undefined;
  const fee = fees?.fee_tokens?.[0];
  const staking = chain.staking as { staking_tokens?: { denom?: string }[] } | undefined;
  const apis = (chain.apis ?? {}) as { rest?: unknown; rpc?: unknown };
  const best = (root.best_apis ?? {}) as { rest?: unknown; rpc?: unknown };
  const restPublic = unique([...httpsList(best.rest), ...httpsList(apis.rest)]);
  const rpcPublic = unique([...httpsList(best.rpc), ...httpsList(apis.rpc)]);
  const rootAssets = Array.isArray(root.assets) ? root.assets : [];
  const nestedAssets = Array.isArray(chain.assets) ? chain.assets : [];
  const assets = readAssets([...rootAssets, ...nestedAssets]);
  const feeDenom = fee?.denom ?? (typeof root.denom === "string" ? root.denom : "stake");
  const native = assets.find((a) => a.denom === feeDenom);
  const explorers = chain.explorers as { tx_page?: string }[] | undefined;
  const images = chain.images as { png?: string; svg?: string }[] | undefined;
  const logo = chain.logo_URIs as { png?: string; svg?: string } | undefined;
  return {
    name,
    prettyName: String(chain.pretty_name ?? name),
    chainId: String(chain.chain_id ?? ""),
    prefix: String(chain.bech32_prefix ?? ""),
    slip44: typeof chain.slip44 === "number" ? chain.slip44 : 118,
    daemon: String(chain.daemon_name ?? "gaiad"),
    feeDenom,
    stakeDenom: staking?.staking_tokens?.[0]?.denom ?? feeDenom,
    symbol: native?.symbol ?? (typeof root.symbol === "string" ? root.symbol : feeDenom),
    decimals: native?.decimals ?? (typeof root.decimals === "number" ? root.decimals : 6),
    gasPrice: {
      low: num(fee?.low_gas_price, 0.01),
      average: num(fee?.average_gas_price, 0.025),
      high: num(fee?.high_gas_price, 0.04),
    },
    rest: unique([`https://rest.cosmos.directory/${name}`, ...restPublic]),
    rpc: unique([`https://rpc.cosmos.directory/${name}`, ...rpcPublic]),
    restPublic,
    rpcPublic,
    website: typeof chain.website === "string" ? chain.website : undefined,
    explorerTx: explorers?.find((e) => e.tx_page)?.tx_page,
    image: (typeof root.image === "string" ? root.image : undefined) ?? logo?.svg ?? logo?.png ?? images?.[0]?.svg ?? images?.[0]?.png,
    assets,
  };
}

export async function fetchChainIndex(signal?: AbortSignal): Promise<ChainSummary[]> {
  if (indexCache) return indexCache;
  const res = await fetch(`${DIRECTORY}/`, { signal });
  if (!res.ok) throw new Error(`Chain registry non raggiungibile (${res.status})`);
  const json = (await res.json()) as { chains?: Record<string, unknown>[] };
  const list = json.chains ?? [];
  indexCache = list
    .map((item) => ({
      name: String(item.chain_name ?? item.name ?? ""),
      prettyName: String(item.pretty_name ?? item.chain_name ?? ""),
      chainId: String(item.chain_id ?? ""),
      prefix: String(item.bech32_prefix ?? ""),
      slip44: typeof item.slip44 === "number" ? item.slip44 : 118,
      symbol: String(item.symbol ?? ""),
      status: String(item.status ?? ""),
      networkType: String(item.network_type ?? ""),
      image: typeof item.image === "string" ? item.image : undefined,
    }))
    .filter((c) => c.name && c.chainId && c.prefix && c.status === "live" && c.networkType === "mainnet");
  return indexCache;
}

export async function loadChain(name: string, signal?: AbortSignal): Promise<Chain> {
  const cached = chainCache.get(name);
  if (cached) return cached;
  const res = await fetch(`${DIRECTORY}/${name}`, { signal });
  if (!res.ok) throw new Error(`Chain ${name} non trovata nel registry (${res.status})`);
  const json = (await res.json()) as Record<string, unknown>;
  const chain = normalizeChain(json);
  if (!chain.chainId || !chain.prefix) throw new Error(`Metadati incompleti per ${name}`);
  chainCache.set(name, chain);
  return chain;
}

export async function loadChains(names: string[], signal?: AbortSignal): Promise<{ chains: Chain[]; errors: { name: string; error: string }[] }> {
  const chains: Chain[] = [];
  const errors: { name: string; error: string }[] = [];
  await Promise.all(
    names.map(async (name) => {
      try {
        chains.push(await loadChain(name, signal));
      } catch (err) {
        errors.push({ name, error: err instanceof Error ? err.message : String(err) });
      }
    }),
  );
  chains.sort((a, b) => names.indexOf(a.name) - names.indexOf(b.name));
  return { chains, errors };
}

export function chainById(chains: Iterable<Chain>, chainId: string): Chain | undefined {
  for (const chain of chains) if (chain.chainId === chainId) return chain;
  return undefined;
}

export function chainByPrefix(chains: Iterable<Chain>, prefix: string): Chain | undefined {
  const matches = [...chains].filter((c) => c.prefix === prefix);
  return matches.sort((a, b) => a.slip44 - b.slip44 || a.name.localeCompare(b.name))[0];
}

export function assetListed(chain: Chain | undefined, trace: string, denom: string): boolean {
  if (!chain) return false;
  if (trace === chain.feeDenom || denom === chain.feeDenom || trace === chain.stakeDenom) return true;
  return chain.assets.some(
    (a) => a.denom === denom || a.denom === trace || (trace.includes("/") && a.aliases.includes(trace)),
  );
}

export function metaForBase(base: string, chains: Iterable<Chain>): { symbol: string; decimals: number } {
  for (const chain of chains) {
    if (chain.feeDenom === base || chain.stakeDenom === base) {
      return { symbol: chain.symbol, decimals: chain.decimals };
    }
    const hit = chain.assets.find((a) => a.denom === base || a.aliases.includes(base));
    if (hit && !hit.denom.startsWith("ibc/")) return { symbol: hit.symbol, decimals: hit.decimals };
  }
  return { symbol: base.startsWith("ibc/") ? "IBC" : base.replace(/^u/, "").toUpperCase(), decimals: 6 };
}
