export function formatUnits(amount: string, decimals: number): string {
  let v: bigint;
  try {
    v = BigInt(amount);
  } catch {
    return amount;
  }
  if (decimals <= 0) return v.toString();
  const base = 10n ** BigInt(decimals);
  const whole = v / base;
  const frac = v % base;
  if (frac === 0n) return whole.toString();
  const digits = frac.toString().padStart(decimals, "0").replace(/0+$/, "");
  const shown = digits.slice(0, 6);
  if (shown.replace(/0/g, "") === "") return "<0.000001";
  return `${whole.toString()}.${shown}`;
}

export function parseUnits(input: string, decimals: number): string | null {
  const s = input.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [w, f = ""] = s.split(".");
  if (f.length > decimals) return null;
  const frac = (f + "0".repeat(decimals)).slice(0, decimals);
  try {
    return (BigInt(w) * 10n ** BigInt(decimals) + BigInt(frac || "0")).toString();
  } catch {
    return null;
  }
}

export function shortDenom(denom: string): string {
  if (!denom.startsWith("ibc/")) return denom.length > 28 ? `${denom.slice(0, 18)}…` : denom;
  const h = denom.slice(4);
  if (h.length < 14) return denom;
  return `ibc/${h.slice(0, 6)}…${h.slice(-4)}`;
}

export function shortAddr(address: string): string {
  if (address.length < 18) return address;
  return `${address.slice(0, 12)}…${address.slice(-6)}`;
}

export function feeAmount(gas: number, price: number): string {
  const p = price > 0 ? price : 0.01;
  return Math.ceil(gas * p).toString();
}

export function timeoutNanos(minutes = 10): bigint {
  return (BigInt(Date.now()) + BigInt(minutes) * 60_000n) * 1_000_000n;
}
