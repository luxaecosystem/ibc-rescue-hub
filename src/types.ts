export type AssetMeta = {
  symbol: string;
  denom: string;
  decimals: number;
  aliases: string[];
};

export type Chain = {
  name: string;
  prettyName: string;
  chainId: string;
  prefix: string;
  slip44: number;
  daemon: string;
  feeDenom: string;
  stakeDenom: string;
  symbol: string;
  decimals: number;
  gasPrice: { low: number; average: number; high: number };
  rest: string[];
  rpc: string[];
  rpcPublic: string[];
  restPublic: string[];
  website?: string;
  explorerTx?: string;
  image?: string;
  assets: AssetMeta[];
};

export type ChainSummary = {
  name: string;
  prettyName: string;
  chainId: string;
  prefix: string;
  slip44: number;
  symbol: string;
  status: string;
  networkType: string;
  image?: string;
};

export type DenomTrace = {
  path: string;
  base: string;
};

export type ChannelHealth = {
  portId: string;
  channelId: string;
  state: string;
  open: boolean;
  counterpartyPort?: string;
  counterpartyChannel?: string;
  connectionId?: string;
  clientId?: string;
  clientStatus: string;
  clientActive: boolean;
  clientKnown: boolean;
  counterpartyChainId?: string;
  error?: string;
};

export type HopView = {
  fromName: string;
  fromChainId?: string;
  toName: string;
  toChainId: string;
  channel: string;
  counterpartyChannel?: string;
  open: boolean;
  clientStatus: string;
  clientActive: boolean;
};

export type UnwindStep = {
  fromChainName: string;
  toChainName: string;
  fromChainId: string;
  toChainId: string;
  toPrefix: string;
  toSlip44: number;
  sourcePort: string;
  sourceChannel: string;
  sendDenom: string;
  arriveDenom: string;
  open: boolean;
  clientActive: boolean;
  clientKnown: boolean;
};

export type IbcHolding = {
  denom: string;
  amount: string;
  tracePath: string | null;
  baseDenom: string | null;
  symbol: string;
  decimals: number;
  hops: HopView[];
  originName: string | null;
  health: ChannelHealth | null;
  plan: UnwindStep[];
  listedOnOsmosis: boolean;
  listedOnLdex: boolean;
  traceError?: string;
};

export type NativeBalance = {
  denom: string;
  amount: string;
  symbol: string;
  decimals: number;
};

export type ChainScan = {
  chain: Chain;
  address: string | null;
  skipReason?: "coin_type";
  error?: string;
  native: NativeBalance[];
  ibc: IbcHolding[];
  gasBalance: string;
  gasOk: boolean;
  feeAmount: string;
};

export type GasAlert = {
  chain: Chain;
  feeAmount: string;
  gasBalance: string;
  holders: { chainName: string; prettyName: string; kind: "ibc" | "native"; denom: string }[];
};

export type RouteAction = "canonical" | "noncanonical" | "unwind" | "double_wrap";

export type RouteSimulation = {
  action: RouteAction;
  sourceChannel: string;
  destChannel: string;
  preferred: boolean;
  resultTrace: string;
  resultDenom: string;
  onDestination: boolean;
  onOsmosis: boolean;
  onLdex: boolean;
  unwindChannel?: string;
  unwindChainId?: string;
  unwindChainName?: string;
  note?: string;
};

export type WalletKind = "spider" | "keplr" | "cosmostation" | "metamask";

export type CosmosProvider = {
  enable: (chainIds: string | string[]) => Promise<void>;
  experimentalSuggestChain?: (chainInfo: unknown) => Promise<void>;
  getOfflineSigner: (chainId: string) => {
    getAccounts: () => Promise<readonly { address: string; pubkey: Uint8Array; algo: string }[]>;
    signDirect: (signerAddress: string, signDoc: unknown) => Promise<unknown>;
  };
  getKey: (chainId: string) => Promise<{ name: string; bech32Address: string; pubKey: Uint8Array }>;
};

export type WalletSession = {
  kind: WalletKind;
  accountName: string;
  provider: CosmosProvider;
  addresses: Record<string, string>;
};

export type UnwindJob = {
  id: string;
  symbol: string;
  steps: UnwindStep[];
  index: number;
  status: "signing" | "relaying" | "ready" | "done" | "error";
  txHash?: string;
  error?: string;
  amount: string;
};
