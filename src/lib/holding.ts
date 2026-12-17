import type { Lang } from "../i18n";
import { t } from "../i18n";
import { formatUnits } from "./format";
import type { ChainScan, IbcHolding } from "../types";

export type HoldingBucket = "ready" | "gas" | "stuck";

function channelOpen(holding: IbcHolding): boolean {
  const step = holding.plan[0];
  return holding.health?.open ?? step?.open ?? false;
}

function clientBlocked(holding: IbcHolding): boolean {
  return Boolean(holding.health?.clientKnown && !holding.health.clientActive);
}

export function classifyHolding(scan: ChainScan, holding: IbcHolding): HoldingBucket {
  const step = holding.plan[0];
  const open = channelOpen(holding);
  const pathKnown = Boolean(holding.tracePath && step?.toPrefix && open && !clientBlocked(holding));
  if (pathKnown && !scan.gasOk) return "gas";
  if (!pathKnown || !scan.gasOk) return "stuck";
  return "ready";
}

export function holdingBlockReason(lang: Lang, scan: ChainScan, holding: IbcHolding): string | null {
  const step = holding.plan[0];
  const health = holding.health;
  const open = channelOpen(holding);
  if (!holding.tracePath) return holding.traceError ?? t(lang, "traceMissing");
  if (!open) return t(lang, "channelBlocked");
  if (health?.clientKnown && !health.clientActive) return t(lang, "clientBlocked", { status: health.clientStatus });
  if (!scan.gasOk) {
    return t(lang, "gasBlocked", {
      fee: formatUnits(scan.feeAmount, scan.chain.decimals),
      symbol: scan.chain.symbol,
    });
  }
  if (!step?.toPrefix) return t(lang, "noReceiver");
  if (health && !health.clientKnown) return t(lang, "clientSoft");
  return null;
}
