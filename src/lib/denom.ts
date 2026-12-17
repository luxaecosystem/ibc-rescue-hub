import type { RouteAction } from "../types";

const KNOWN: Record<string, string> = {
  uatom: "ATOM",
  uosmo: "OSMO",
  utia: "TIA",
  uusdc: "USDC",
  uscrt: "SCRT",
  uluxa: "LUXA",
  ushard: "SHARD",
  untrn: "NTRN",
  ujuno: "JUNO",
  uakt: "AKT",
  inj: "INJ",
  adydx: "DYDX",
  ukuji: "KUJI",
  ustars: "STARS",
  ustrd: "STRD",
  ukava: "KAVA",
  ustake: "STAKE",
};

export function guessSymbol(base: string): string {
  if (base.startsWith("ibc/") || base.startsWith("factory/")) return "IBC";
  if (KNOWN[base]) return KNOWN[base];
  if ((base.startsWith("u") || base.startsWith("a")) && /^[a-z]+$/.test(base.slice(1))) {
    return base.slice(1).toUpperCase();
  }
  return base.toUpperCase();
}

export async function sha256Hex(value: string): Promise<string> {
  const data = new TextEncoder().encode(value);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

/** ICS-20 voucher denom: ibc/ + uppercase hex SHA-256 of the full trace. */
export async function ibcDenomHash(trace: string): Promise<string> {
  if (!trace.includes("/")) return trace;
  return `ibc/${await sha256Hex(trace)}`;
}

export function traceString(path: string, base: string): string {
  return path ? `${path}/${base}` : base;
}

export function splitHops(path: string): { port: string; channel: string }[] {
  const parts = path.split("/").filter(Boolean);
  const hops: { port: string; channel: string }[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    hops.push({ port: parts[i], channel: parts[i + 1] });
  }
  return hops;
}

export function stripFirstHop(path: string): string {
  return path.split("/").filter(Boolean).slice(2).join("/");
}

export function firstChannel(path: string): string | null {
  return splitHops(path)[0]?.channel ?? null;
}

/**
 * What arrives if `tokenTrace` (full path/base, or null when the token is native)
 * is sent on `sourceChannel` toward a chain that will receive it on `destChannel`.
 * The first hop of an IBC trace is the channel that received the voucher on the
 * current chain: sending out on that same channel unwraps one hop.
 */
export function classifyTransfer(input: {
  tokenTrace: string | null;
  baseDenom: string;
  sourceChannel: string;
  destChannel: string;
  preferred: boolean;
}): { action: RouteAction; resultTrace: string } {
  if (!input.tokenTrace) {
    return {
      action: input.preferred ? "canonical" : "noncanonical",
      resultTrace: `transfer/${input.destChannel}/${input.baseDenom}`,
    };
  }
  const slash = input.tokenTrace.lastIndexOf("/");
  const path = input.tokenTrace.slice(0, slash);
  const base = input.tokenTrace.slice(slash + 1);
  const top = firstChannel(path);
  if (top && top === input.sourceChannel) {
    const remaining = stripFirstHop(path);
    return {
      action: "unwind",
      resultTrace: remaining ? `${remaining}/${base}` : base,
    };
  }
  return {
    action: "double_wrap",
    resultTrace: `transfer/${input.destChannel}/${input.tokenTrace}`,
  };
}
