import type { Chain, RouteSimulation } from "../types";
import { classifyTransfer, firstChannel, ibcDenomHash, traceString } from "./denom";
import { fetchChannelHealth, fetchDenomTrace } from "./ibc";
import { assetListed } from "./registry";

type IbcFile = {
  chain_1?: { chain_name?: string };
  chain_2?: { chain_name?: string };
  channels?: {
    chain_1?: { channel_id?: string; port_id?: string };
    chain_2?: { channel_id?: string; port_id?: string };
    tags?: { status?: string; preferred?: boolean };
  }[];
};

export type ChannelPair = {
  sourceChannel: string;
  destChannel: string;
  preferred: boolean;
};

function ibcNames(a: string, b: string): string {
  return [a, b].sort().join("-");
}

export async function fetchCanonicalChannel(from: Chain, to: Chain, signal?: AbortSignal): Promise<ChannelPair | null> {
  const file = `_IBC/${ibcNames(from.name, to.name)}.json`;
  const urls = [
    `https://raw.githubusercontent.com/cosmos/chain-registry/master/${file}`,
    `https://cdn.jsdelivr.net/gh/cosmos/chain-registry@master/${file}`,
  ];
  let json: IbcFile | null = null;
  for (const url of urls) {
    try {
      const res = await fetch(url, { signal });
      if (!res.ok) continue;
      json = (await res.json()) as IbcFile;
      break;
    } catch (err) {
      if (signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) throw err;
    }
  }
  if (!json?.channels?.length) return null;
  const side = json.chain_1?.chain_name === from.name ? "chain_1" : json.chain_2?.chain_name === from.name ? "chain_2" : null;
  const other = side === "chain_1" ? "chain_2" : side === "chain_2" ? "chain_1" : null;
  if (!side || !other) return null;
  const transfer = json.channels.filter((ch) => ch[side]?.port_id === "transfer" && ch[other]?.port_id === "transfer");
  const live = transfer.filter((ch) => !ch.tags?.status || ch.tags.status === "live");
  const chosen = live.find((ch) => ch.tags?.preferred) ?? live[0] ?? transfer[0];
  if (!chosen?.[side]?.channel_id || !chosen[other]?.channel_id) return null;
  return {
    sourceChannel: chosen[side].channel_id,
    destChannel: chosen[other].channel_id,
    preferred: Boolean(chosen.tags?.preferred) || live.length <= 1,
  };
}

export async function simulateRoute(input: {
  from: Chain;
  to: Chain;
  denom: string;
  osmosis?: Chain;
  luxa?: Chain;
  signal?: AbortSignal;
}): Promise<RouteSimulation> {
  const pair = await fetchCanonicalChannel(input.from, input.to, input.signal);
  if (!pair) {
    throw new Error(`Nessun canale ICS-20 nel Chain Registry tra ${input.from.prettyName} e ${input.to.prettyName}.`);
  }

  let tokenTrace: string | null = null;
  let baseDenom = input.denom.trim();
  let unwindChannel: string | undefined;
  let unwindChainId: string | undefined;
  let unwindChainName: string | undefined;

  if (baseDenom.startsWith("ibc/")) {
    const trace = await fetchDenomTrace(input.from, baseDenom.slice(4), input.signal);
    if (!trace) throw new Error(`Nessun denom trace per ${baseDenom} su ${input.from.prettyName}.`);
    tokenTrace = traceString(trace.path, trace.base);
    baseDenom = trace.base;
    unwindChannel = firstChannel(trace.path) ?? undefined;
    if (unwindChannel) {
      const health = await fetchChannelHealth(input.from, unwindChannel, input.signal);
      unwindChainId = health.counterpartyChainId;
      unwindChainName = health.counterpartyChainId;
    }
  }

  const classified = classifyTransfer({
    tokenTrace,
    baseDenom,
    sourceChannel: pair.sourceChannel,
    destChannel: pair.destChannel,
    preferred: pair.preferred,
  });
  const resultDenom = await ibcDenomHash(classified.resultTrace);
  const onDestination =
    assetListed(input.to, classified.resultTrace, resultDenom) || classified.resultTrace === input.to.feeDenom;
  const onOsmosis = input.to.name === "osmosis" ? onDestination : assetListed(input.osmosis, classified.resultTrace, resultDenom);
  const onLdex = input.to.name === "luxa" ? onDestination : assetListed(input.luxa, classified.resultTrace, resultDenom);

  return {
    action: classified.action,
    sourceChannel: pair.sourceChannel,
    destChannel: pair.destChannel,
    preferred: pair.preferred,
    resultTrace: classified.resultTrace,
    resultDenom,
    onDestination,
    onOsmosis,
    onLdex,
    unwindChannel,
    unwindChainId,
    unwindChainName,
  };
}
