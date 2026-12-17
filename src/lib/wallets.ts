import type { Chain, CosmosProvider, WalletKind, WalletSession } from "../types";
import { convertAddress, evmToBech32 } from "./bech32";

const KNOWN_CHAIN_IDS = new Set([
  "cosmoshub-4",
  "osmosis-1",
  "celestia",
  "noble-1",
  "secret-4",
  "neutron-1",
  "stride-1",
  "juno-1",
  "akashnet-2",
  "injective-1",
  "kaiyo-1",
  "stargaze-1",
  "dydx-mainnet-1",
  "kava_2222-10",
  "pacific-1",
  "core-1",
  "axelar-dojo-1",
  "sommelier-3",
  "umee-1",
  "comdex-1",
  "phoenix-1",
  "columbus-5",
  "crypto-org-chain-mainnet-1",
  "bitsong-2b",
  "chihuahua-1",
  "migaloo-1",
  "archway-1",
  "dymension_1100-1",
  "bbn-1",
  "mantra-1",
  "xion-mainnet-1",
  "interwoven-1",
  "ssc-1",
  "pio-mainnet-1",
  "regen-1",
  "fetchhub-4",
  "lava-mainnet-1",
  "cataclysm-1",
  "pryzm-1",
  "passage-2",
  "xstaxy-1",
  "quicksilver-2",
  "quasar-1",
  "omniflixhub-1",
  "mantle-1",
  "sifchain-1",
  "evmos_9001-2",
  "sentinelhub-2",
]);

type EthereumProvider = {
  isMetaMask?: boolean;
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
};

type WindowProviders = Window & {
  luxa?: CosmosProvider;
  keplr?: CosmosProvider;
  cosmostation?: { providers?: { keplr?: CosmosProvider } };
  ethereum?: EthereumProvider;
};

function providers(): WindowProviders {
  return window as WindowProviders;
}

export function detectWallets(): Record<WalletKind, boolean> {
  const w = providers();
  return {
    spider: Boolean(w.luxa),
    keplr: Boolean(w.keplr),
    cosmostation: Boolean(w.cosmostation?.providers?.keplr),
    metamask: Boolean(w.ethereum),
  };
}

export function providerFor(kind: WalletKind): CosmosProvider | null {
  const w = providers();
  if (kind === "spider") return w.luxa ?? null;
  if (kind === "keplr") return w.keplr ?? null;
  if (kind === "cosmostation") return w.cosmostation?.providers?.keplr ?? null;
  return null;
}

function currency(denom: string, symbol: string, decimals: number) {
  return { coinDenom: symbol, coinMinimalDenom: denom, coinDecimals: decimals };
}

export function toKeplrChain(chain: Chain) {
  const fee = currency(chain.feeDenom, chain.symbol, chain.decimals);
  const stake =
    chain.stakeDenom === chain.feeDenom
      ? fee
      : currency(chain.stakeDenom, chain.stakeDenom.replace(/^u/, "").toUpperCase(), chain.decimals);
  const currencies = chain.stakeDenom === chain.feeDenom ? [fee] : [fee, stake];
  const features = ["ibc-transfer", "ibc-go"];
  if (chain.slip44 === 60) features.push("eth-address-gen", "eth-key-sign");
  if (chain.name === "secretnetwork") features.push("secretwasm");
  return {
    chainId: chain.chainId,
    chainName: chain.prettyName,
    rpc: chain.rpcPublic[0] ?? chain.rpc[0],
    rest: chain.restPublic[0] ?? chain.rest[0],
    bip44: { coinType: chain.slip44 },
    bech32Config: {
      bech32PrefixAccAddr: chain.prefix,
      bech32PrefixAccPub: `${chain.prefix}pub`,
      bech32PrefixValAddr: `${chain.prefix}valoper`,
      bech32PrefixValPub: `${chain.prefix}valoperpub`,
      bech32PrefixConsAddr: `${chain.prefix}valcons`,
      bech32PrefixConsPub: `${chain.prefix}valconspub`,
    },
    currencies,
    feeCurrencies: [{ ...fee, gasPriceStep: { ...chain.gasPrice } }],
    stakeCurrency: stake,
    features,
  };
}

async function suggestIfNeeded(provider: CosmosProvider, chain: Chain, force = false): Promise<void> {
  if (!provider.experimentalSuggestChain) return;
  if (!force && KNOWN_CHAIN_IDS.has(chain.chainId)) return;
  await provider.experimentalSuggestChain(toKeplrChain(chain));
}

export async function connectWallet(kind: WalletKind, chains: Chain[]): Promise<WalletSession> {
  if (kind === "metamask") {
    const eth = providers().ethereum;
    if (!eth) throw new Error("wallet-missing");
    const res = await eth.request({ method: "eth_requestAccounts" });
    const accounts = Array.isArray(res) ? res.filter((x): x is string => typeof x === "string") : [];
    const ethAddr = accounts[0];
    if (!ethAddr) throw new Error("No MetaMask account selected.");
    const addresses: Record<string, string> = {};
    for (const chain of chains) {
      if (chain.slip44 === 60) {
        try {
          addresses[chain.name] = evmToBech32(ethAddr, chain.prefix);
        } catch {
          /* skip invalid prefix */
        }
      }
    }
    const shim: CosmosProvider = {
      enable: async () => {
        throw new Error("MetaMask only supports EVM chains (slip44: 60). Use Spider Vault or Keplr to sign Cosmos IBC transactions.");
      },
      getOfflineSigner: () => {
        throw new Error("MetaMask cannot sign Cosmos Amino/Direct IBC transactions directly.");
      },
      getKey: async () => {
        throw new Error("MetaMask key lookup is EVM-only.");
      },
    };
    return {
      kind: "metamask",
      accountName: `${ethAddr.slice(0, 6)}…${ethAddr.slice(-4)}`,
      provider: shim,
      addresses,
    };
  }

  const provider = providerFor(kind);
  if (!provider) throw new Error("wallet-missing");
  if (chains.length === 0) throw new Error("no-chains-loaded");

  // Connect using a single primary chain so the extension only opens ONE popup.
  const primary =
    chains.find((c) => c.name === "cosmoshub") ??
    chains.find((c) => c.name === "luxa") ??
    chains[0];

  try {
    await provider.enable(primary.chainId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const upper = msg.toUpperCase();
    // Do NOT trigger experimentalSuggestChain if the vault is simply locked or the user rejected.
    if (upper.includes("LOCKED") || upper.includes("REJECT") || upper.includes("CANCEL") || upper.includes("DENIED")) {
      throw new Error(msg);
    }
    try {
      await suggestIfNeeded(provider, primary, true);
      await provider.enable(primary.chainId);
    } catch {
      throw err instanceof Error ? err : new Error(msg || "enable-rejected");
    }
  }

  const key = await provider.getKey(primary.chainId);
  const accountName: string = key.name || kind;
  const addresses: Record<string, string> = {};
  for (const chain of chains) {
    if (chain.slip44 === primary.slip44) {
      addresses[chain.name] = convertAddress(key.bech32Address, chain.prefix);
    }
  }
  return { kind, accountName, provider, addresses };
}

export async function ensureChain(provider: CosmosProvider, chain: Chain): Promise<void> {
  try {
    await provider.enable(chain.chainId);
  } catch {
    await suggestIfNeeded(provider, chain, true);
    await provider.enable(chain.chainId);
  }
}

export const WALLET_LINKS: Record<WalletKind, string> = {
  spider: "https://chromewebstore.google.com/detail/spider-vault/jfhaclclifggggclkpeakpgddohpdbmm",
  keplr: "https://www.keplr.app/download",
  cosmostation: "https://www.cosmostation.io/products/cosmostation_extension",
  metamask: "https://metamask.io/download/",
};
