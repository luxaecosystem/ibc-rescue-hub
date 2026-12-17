import type { Chain } from "../types";

const TIMEOUT_MS = 8_000;
const RPC_PROXY = (import.meta.env.VITE_TERMINAL_API as string | undefined) || "https://cli.luxaecosystem.xyz";

export class RestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RestError";
  }
}

function trimBase(base: string): string {
  return base.replace(/\/+$/, "");
}

async function fetchJson(url: string, signal?: AbortSignal, init?: RequestInit): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener("abort", onAbort);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const message =
        json && typeof json === "object" && "message" in json
          ? String((json as { message: unknown }).message)
          : `HTTP ${res.status}`;
      const err = new RestError(message);
      (err as RestError & { status: number; body: unknown }).status = res.status;
      (err as RestError & { body: unknown }).body = json;
      throw err;
    }
    if (json == null) throw new RestError(`Risposta non JSON da ${url}`);
    return json;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export function statusOf(err: unknown): number | undefined {
  if (err && typeof err === "object" && "status" in err) return Number((err as { status: number }).status);
  return undefined;
}

export async function restGetFirst(chain: Chain, paths: string[], signal?: AbortSignal): Promise<unknown> {
  const suffixes = paths.map((path) => (path.startsWith("/") ? path : `/${path}`));
  let last: unknown;
  for (const base of chain.rest.slice(0, 3)) {
    let notFound = false;
    for (const suffix of suffixes) {
      try {
        return await fetchJson(`${trimBase(base)}${suffix}`, signal);
      } catch (err) {
        if (signal?.aborted) throw err;
        const status = statusOf(err);
        last = err;
        if (status === 400) throw err;
        if (status === 404) {
          notFound = true;
          continue;
        }
        if (status === 501) continue;
        break;
      }
    }
    if (notFound && statusOf(last) === 404) throw last;
  }
  // Anti-CORS fallback via isolated LUXA server proxy
  for (const suffix of suffixes) {
    try {
      return await fetchJson(`${trimBase(RPC_PROXY)}/api/rpc/${chain.name}${suffix}`, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
      const status = statusOf(err);
      last = err;
      if (status === 404 || status === 400) throw err;
    }
  }
  throw last instanceof Error ? last : new RestError(`Nessun endpoint REST per ${chain.prettyName}`);
}

export async function restGet(chain: Chain, path: string, signal?: AbortSignal): Promise<unknown> {
  const suffix = path.startsWith("/") ? path : `/${path}`;
  let last: unknown;
  for (const base of chain.rest.slice(0, 3)) {
    try {
      return await fetchJson(`${trimBase(base)}${suffix}`, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
      const status = statusOf(err);
      if (status === 404 || status === 400) throw err;
      last = err;
    }
  }
  // Anti-CORS fallback via isolated LUXA server proxy
  try {
    return await fetchJson(`${trimBase(RPC_PROXY)}/api/rpc/${chain.name}${suffix}`, signal);
  } catch (err) {
    if (signal?.aborted) throw err;
    last = err;
  }
  throw last instanceof Error ? last : new RestError(`Nessun endpoint REST per ${chain.prettyName}`);
}

export async function restPost(chain: Chain, path: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
  const suffix = path.startsWith("/") ? path : `/${path}`;
  let last: unknown;
  for (const base of chain.rest.slice(0, 3)) {
    try {
      return await fetchJson(`${trimBase(base)}${suffix}`, signal, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      const status = statusOf(err);
      if (status === 400) throw err;
      last = err;
    }
  }
  throw last instanceof Error ? last : new RestError(`Broadcast non riuscito su ${chain.prettyName}`);
}

export function isNotFound(err: unknown): boolean {
  const status = statusOf(err);
  return status === 404 || status === 400;
}
