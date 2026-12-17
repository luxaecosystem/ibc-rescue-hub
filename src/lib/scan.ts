import type { Chain, ChainScan, ChainSummary, GasAlert, HopView, IbcHolding, NativeBalance, UnwindStep } from "../types";
import { convertAddress } from "./bech32";
import { firstChannel, guessSymbol, ibcDenomHash, stripFirstHop, traceString } from "./denom";
import { feeAmount } from "./format";
import { fetchBalances, fetchChannelHealth, fetchDenomTrace } from "./ibc";
import { mapPool } from "./pool";
import { assetListed, chainById, loadChain, metaForBase } from "./registry";

const GAS = 200_000;

export type ScanProgress = {
  chain: string;
  phase: "balances" | "traces" | "done" | "error" | "skipped";
  detail?: string;
};

export function addressOnChain(sourceAddress: string, source: Chain, target: Chain): string | null {
  if (source.slip44 !== target.slip44) return null;
  try {
    return convertAddress(sourceAddress, target.prefix);
  } catch {
    return null;
  }
}

async function resolveChain(
  chainId: string | undefined,
  known: Map<string, Chain>,
  index: ChainSummary[],
  signal?: AbortSignal,
): Promise<Chain | null> {
  if (!chainId) return null;
  const hit = chainById(known.values(), chainId);
  if (hit) return hit;
  const summary = index.find((item) => item.chainId === chainId);
  if (!summary) return null;
  try {
    const loaded = await loadChain(summary.name, signal);
    known.set(loaded.name, loaded);
    return loaded;
  } catch {
    return null;
  }
}

async function enrichIbc(
  chain: Chain,
  denom: string,
  amount: string,
  known: Map<string, Chain>,
  index: ChainSummary[],
  osmosis: Chain | undefined,
  luxa: Chain | undefined,
  signal?: AbortSignal,
): Promise<IbcHolding> {
  const empty = (traceError?: string): IbcHolding => ({
    denom,
    amount,
    tracePath: null,
    baseDenom: null,
    symbol: "IBC",
    decimals: 6,
    hops: [],
    originName: null,
    health: null,
    plan: [],
    listedOnOsmosis: false,
    listedOnLdex: false,
    traceError,
  });

  let trace;
  try {
    trace = await fetchDenomTrace(chain, denom.slice(4), signal);
  } catch (err) {
    return empty(err instanceof Error ? err.message : String(err));
  }
  if (!trace) return empty("denom trace assente");

  const full = traceString(trace.path, trace.base);
  const hops: HopView[] = [];
  let cursor: Chain | null = chain;
  let path = trace.path;
  const plan: UnwindStep[] = [];
  let sendDenom = denom;

  const segments = path.split("/").filter(Boolean);
  for (let i = 0; i + 1 < segments.length && cursor; i += 2) {
    const channel = segments[i + 1];
    let health;
    try {
      health = await fetchChannelHealth(cursor, channel, signal);
    } catch (err) {
      hops.push({
        fromName: "?",
        toName: cursor.prettyName,
        toChainId: cursor.chainId,
        channel,
        open: false,
        clientStatus: "Unknown",
        clientActive: false,
      });
      plan.push({
        fromChainName: cursor.name,
        toChainName: "",
        fromChainId: cursor.chainId,
        toChainId: "",
        toPrefix: "",
        toSlip44: cursor.slip44,
        sourcePort: "transfer",
        sourceChannel: channel,
        sendDenom,
        arriveDenom: "",
        open: false,
        clientActive: false,
        clientKnown: false,
      });
      break;
    }
    const previous = await resolveChain(health.counterpartyChainId, known, index, signal);
    hops.push({
      fromName: previous?.prettyName ?? health.counterpartyChainId ?? "?",
      fromChainId: previous?.chainId ?? health.counterpartyChainId,
      toName: cursor.prettyName,
      toChainId: cursor.chainId,
      channel,
      counterpartyChannel: health.counterpartyChannel,
      open: health.open,
      clientStatus: health.clientStatus,
      clientActive: health.clientActive,
    });
    const remainingPath = stripFirstHop(path);
    const arriveTrace = remainingPath ? `${remainingPath}/${trace.base}` : trace.base;
    const arriveDenom = await ibcDenomHash(arriveTrace);
    plan.push({
      fromChainName: cursor.name,
      toChainName: previous?.name ?? "",
      fromChainId: cursor.chainId,
      toChainId: previous?.chainId ?? health.counterpartyChainId ?? "",
      toPrefix: previous?.prefix ?? "",
      toSlip44: previous?.slip44 ?? cursor.slip44,
      sourcePort: "transfer",
      sourceChannel: channel,
      sendDenom,
      arriveDenom,
      open: health.open,
      clientActive: health.clientActive,
      clientKnown: health.clientKnown,
    });
    sendDenom = arriveDenom;
    path = remainingPath;
    cursor = previous;
    if (!previous) break;
  }

  const meta = metaForBase(trace.base, known.values());
  const listedOnOsmosis = assetListed(osmosis, full, denom);
  const listedOnLdex = assetListed(luxa, full, denom);
  const topChannel = firstChannel(trace.path);
  let health = null;
  if (topChannel) {
    try {
      health = await fetchChannelHealth(chain, topChannel, signal);
    } catch {
      health = null;
    }
  }

  return {
    denom,
    amount,
    tracePath: trace.path,
    baseDenom: trace.base,
    symbol: meta.symbol || guessSymbol(trace.base),
    decimals: meta.decimals,
    hops,
    originName: cursor?.prettyName ?? hops.at(-1)?.fromName ?? null,
    health,
    plan,
    listedOnOsmosis,
    listedOnLdex,
  };
}

export async function scanAddress(input: {
  address: string;
  source: Chain;
  chains: Chain[];
  index: ChainSummary[];
  osmosis?: Chain;
  luxa?: Chain;
  signal?: AbortSignal;
  onProgress?: (progress: ScanProgress) => void;
}): Promise<ChainScan[]> {
  const known = new Map(input.chains.map((chain) => [chain.name, chain]));
  if (input.osmosis) known.set(input.osmosis.name, input.osmosis);
  if (input.luxa) known.set(input.luxa.name, input.luxa);

  return mapPool(input.chains, 2, async (chain) => {
    const fee = feeAmount(GAS, chain.gasPrice.average);
    const address = addressOnChain(input.address, input.source, chain);
    if (!address) {
      input.onProgress?.({ chain: chain.name, phase: "skipped" });
      return {
        chain,
        address: null,
        skipReason: "coin_type" as const,
        native: [],
        ibc: [],
        gasBalance: "0",
        gasOk: false,
        feeAmount: fee,
      };
    }
    input.onProgress?.({ chain: chain.name, phase: "balances" });
    try {
      const balances = await fetchBalances(chain, address, input.signal);
      const native: NativeBalance[] = [];
      const ibcRows: { denom: string; amount: string }[] = [];
      for (const row of balances) {
        if (row.amount === "0") continue;
        if (row.denom.startsWith("ibc/")) ibcRows.push(row);
        else {
          const meta = metaForBase(row.denom, [chain]);
          native.push({
            denom: row.denom,
            amount: row.amount,
            symbol: row.denom === chain.feeDenom ? chain.symbol : meta.symbol,
            decimals: row.denom === chain.feeDenom ? chain.decimals : meta.decimals,
          });
        }
      }
      const gasBalance = balances.find((row) => row.denom === chain.feeDenom)?.amount ?? "0";
      let gasOk = false;
      try {
        gasOk = BigInt(gasBalance) >= BigInt(fee);
      } catch {
        gasOk = false;
      }
      input.onProgress?.({ chain: chain.name, phase: "traces", detail: String(ibcRows.length) });
      const ibc = await mapPool(ibcRows, 2, (row) =>
        enrichIbc(chain, row.denom, row.amount, known, input.index, input.osmosis, input.luxa, input.signal),
      );
      input.onProgress?.({ chain: chain.name, phase: "done" });
      return { chain, address, native, ibc, gasBalance, gasOk, feeAmount: fee };
    } catch (err) {
      if (input.signal?.aborted) throw err;
      const message = err instanceof Error ? err.message : String(err);
      input.onProgress?.({ chain: chain.name, phase: "error", detail: message });
      return {
        chain,
        address,
        error: message,
        native: [],
        ibc: [],
        gasBalance: "0",
        gasOk: false,
        feeAmount: fee,
      };
    }
  });
}

export function gasAlerts(scans: ChainScan[]): GasAlert[] {
  const alerts: GasAlert[] = [];
  for (const scan of scans) {
    if (!scan.address || scan.error || scan.skipReason) continue;
    if (scan.ibc.length === 0 || scan.gasOk) continue;
    const holders: GasAlert["holders"] = [];
    for (const other of scans) {
      if (other.chain.name === scan.chain.name || !other.address) continue;
      for (const holding of other.ibc) {
        if (holding.baseDenom === scan.chain.feeDenom) {
          holders.push({
            chainName: other.chain.name,
            prettyName: other.chain.prettyName,
            kind: "ibc",
            denom: holding.denom,
          });
        }
      }
      for (const native of other.native) {
        if (native.denom === scan.chain.feeDenom) {
          holders.push({
            chainName: other.chain.name,
            prettyName: other.chain.prettyName,
            kind: "native",
            denom: native.denom,
          });
        }
      }
    }
    alerts.push({ chain: scan.chain, feeAmount: scan.feeAmount, gasBalance: scan.gasBalance, holders });
  }
  return alerts;
}
