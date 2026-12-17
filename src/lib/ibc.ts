import type { Chain, ChannelHealth, DenomTrace } from "../types";
import { isNotFound, restGet, restGetFirst } from "./rest";

const healthCache = new Map<string, ChannelHealth>();

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function isChannelOpen(state: string): boolean {
  return state === "STATE_OPEN" || state === "OPEN";
}

function parseLegacyTrace(json: unknown): DenomTrace | null {
  const trace = asRecord(asRecord(json).denom_trace ?? asRecord(json).denomTrace);
  const base = str(trace.base_denom) ?? str(trace.baseDenom);
  if (!base) return null;
  return { path: str(trace.path) ?? "", base };
}

function parseDenomTrace(json: unknown): DenomTrace | null {
  const denom = asRecord(asRecord(json).denom);
  const base = str(denom.base);
  if (!base) return null;
  const hops = Array.isArray(denom.trace) ? denom.trace : [];
  const path = hops
    .map((hop) => {
      const row = asRecord(hop);
      const port = str(row.port_id) ?? str(row.portId);
      const channel = str(row.channel_id) ?? str(row.channelId);
      return port && channel ? `${port}/${channel}` : "";
    })
    .filter(Boolean)
    .join("/");
  return { path, base };
}

async function readTrace(chain: Chain, hash: string, signal?: AbortSignal): Promise<DenomTrace | null> {
  try {
    const json = await restGetFirst(
      chain,
      [`/ibc/apps/transfer/v1/denom_traces/${hash}`, `/ibc/apps/transfer/v1/denoms/${hash}`],
      signal,
    );
    return parseLegacyTrace(json) ?? parseDenomTrace(json);
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}

export async function fetchDenomTrace(chain: Chain, hash: string, signal?: AbortSignal): Promise<DenomTrace | null> {
  try {
    return await readTrace(chain, hash, signal);
  } catch (err) {
    if (isNotFound(err) || signal?.aborted) return isNotFound(err) ? null : Promise.reject(err);
    await new Promise((resolve) => setTimeout(resolve, 900));
    if (signal?.aborted) throw err;
    try {
      return await readTrace(chain, hash, signal);
    } catch (retryErr) {
      if (isNotFound(retryErr)) return null;
      throw retryErr;
    }
  }
}

export async function fetchChannelHealth(chain: Chain, channelId: string, signal?: AbortSignal): Promise<ChannelHealth> {
  const key = `${chain.chainId}:${channelId}`;
  const cached = healthCache.get(key);
  if (cached) return cached;

  const base: ChannelHealth = {
    portId: "transfer",
    channelId,
    state: "UNKNOWN",
    open: false,
    clientStatus: "Unknown",
    clientActive: false,
    clientKnown: false,
  };

  try {
    const json = asRecord(await restGet(chain, `/ibc/core/channel/v1/channels/${channelId}/ports/transfer`, signal));
    const channel = asRecord(json.channel);
    const counterparty = asRecord(channel.counterparty);
    const hops = Array.isArray(channel.connection_hops) ? channel.connection_hops : [];
    base.state = str(channel.state) ?? "UNKNOWN";
    base.open = isChannelOpen(base.state);
    base.counterpartyPort = str(counterparty.port_id) ?? str(counterparty.portId);
    base.counterpartyChannel = str(counterparty.channel_id) ?? str(counterparty.channelId);
    base.connectionId = str(hops[0]);
  } catch (err) {
    base.error = err instanceof Error ? err.message : String(err);
    healthCache.set(key, base);
    return base;
  }

  if (base.connectionId) {
    try {
      const json = asRecord(
        await restGet(chain, `/ibc/core/connection/v1/connections/${base.connectionId}`, signal),
      );
      const connection = asRecord(json.connection);
      base.clientId = str(connection.client_id) ?? str(connection.clientId);
    } catch {
      /* client id stays empty; status stays unknown */
    }
  }

  if (base.clientId) {
    try {
      const json = asRecord(await restGet(chain, `/ibc/core/client/v1/client_status/${base.clientId}`, signal));
      const status = str(json.status) ?? "Unknown";
      base.clientStatus = status;
      base.clientKnown = true;
      base.clientActive = status === "Active";
    } catch {
      base.clientKnown = false;
    }
    try {
      const json = asRecord(await restGet(chain, `/ibc/core/client/v1/client_states/${base.clientId}`, signal));
      const state = asRecord(json.client_state ?? json.clientState);
      base.counterpartyChainId = str(state.chain_id) ?? str(state.chainId);
    } catch {
      /* chain id is optional for the unwind itself */
    }
  }

  healthCache.set(key, base);
  return base;
}

export async function fetchBalances(
  chain: Chain,
  address: string,
  signal?: AbortSignal,
): Promise<{ denom: string; amount: string }[]> {
  const all: { denom: string; amount: string }[] = [];
  let key: string | null = null;
  for (let page = 0; page < 6; page++) {
    const query = key
      ? `?pagination.limit=300&pagination.key=${encodeURIComponent(key)}`
      : "?pagination.limit=300";
    const json = asRecord(await restGet(chain, `/cosmos/bank/v1beta1/balances/${address}${query}`, signal));
    const balances = Array.isArray(json.balances) ? json.balances : [];
    for (const row of balances) {
      const item = asRecord(row);
      const denom = str(item.denom);
      const amount = str(item.amount);
      if (denom && amount && amount !== "0") all.push({ denom, amount });
    }
    const pagination = asRecord(json.pagination);
    key = str(pagination.next_key) ?? null;
    if (!key) break;
  }
  return all;
}

export async function fetchBalance(chain: Chain, address: string, denom: string, signal?: AbortSignal): Promise<bigint> {
  const json = asRecord(
    await restGet(
      chain,
      `/cosmos/bank/v1beta1/balances/${address}/by_denom?denom=${encodeURIComponent(denom)}`,
      signal,
    ),
  );
  const balance = asRecord(json.balance);
  const amount = str(balance.amount) ?? "0";
  try {
    return BigInt(amount);
  } catch {
    return 0n;
  }
}

export function readAccount(json: unknown): { accountNumber: number; sequence: number } {
  const root = asRecord(asRecord(json).account ?? json);
  const vesting = asRecord(root.base_vesting_account);
  const base = asRecord(root.base_account ?? vesting.base_account ?? root);
  return {
    accountNumber: Number(base.account_number ?? base.accountNumber ?? 0),
    sequence: Number(base.sequence ?? 0),
  };
}

export async function fetchAccount(chain: Chain, address: string, signal?: AbortSignal): Promise<{ accountNumber: number; sequence: number }> {
  try {
    const json = await restGet(chain, `/cosmos/auth/v1beta1/accounts/${address}`, signal);
    return readAccount(json);
  } catch (err) {
    if (isNotFound(err)) return { accountNumber: 0, sequence: 0 };
    throw err;
  }
}
