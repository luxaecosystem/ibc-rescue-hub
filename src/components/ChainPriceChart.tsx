import { useEffect, useState } from "react";

export const CG_IDS: Record<string, string> = {
  cosmoshub: "cosmos",
  osmosis: "osmosis",
  celestia: "celestia",
  noble: "usd-coin",
  neutron: "neutron-3",
  injective: "injective-protocol",
  stride: "stride",
  akash: "akash-network",
  kava: "kava",
  dydx: "dydx-chain",
  axelar: "axelar",
  sei: "sei-network",
  secretnetwork: "secret",
  juno: "juno-network",
  kujira: "kujira",
  terra2: "terra-luna-2",
  persistence: "persistence",
  archway: "archway",
  dymension: "dymension",
  fetchhub: "fetch-ai",
  bandchain: "band-protocol",
  initia: "initia",
  babylon: "babylon",
  saga: "saga-2",
  mantra: "mantra-dao",
  evmos: "evmos",
  nibiru: "nibiru",
  lava: "lava-network",
  xion: "xion-2",
  chihuahua: "chihuahua-token",
  migaloo: "white-whale",
  sommelier: "sommelier",
  nolus: "nolus",
  regen: "regen",
  sentinel: "sentinel",
  bitsong: "bitsong",
  aura: "aura-network",
  quicksilver: "quicksilver",
};

type Point = [number, number];
const CACHE = new Map<string, Point[]>();

function fmtUsd(v: number): string {
  if (v >= 100) return `${v.toFixed(2)} $`;
  if (v >= 1) return `${v.toFixed(3)} $`;
  if (v >= 0.01) return `${v.toFixed(4)} $`;
  return `${v.toFixed(5)} $`;
}

export function ChainPriceChart({ chainName, symbol }: { chainName: string; symbol?: string }) {
  const cgId = CG_IDS[chainName];
  const [days, setDays] = useState<1 | 7 | 30>(1);
  const [points, setPoints] = useState<Point[] | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!cgId) {
      setPoints(null);
      return;
    }
    const key = `${cgId}:${days}`;
    const cached = CACHE.get(key);
    if (cached) {
      setPoints(cached);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    fetch(`https://api.coingecko.com/api/v3/coins/${encodeURIComponent(cgId)}/market_chart?vs_currency=usd&days=${days}`, {
      signal: ctrl.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (ctrl.signal.aborted) return;
        const arr = Array.isArray(data?.prices) ? (data.prices as Point[]) : null;
        if (arr && arr.length >= 2) {
          CACHE.set(key, arr);
          setPoints(arr);
        } else {
          setPoints(null);
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setPoints(null);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [cgId, days]);

  if (!cgId || (!loading && !points)) return null;

  const W = 520;
  const H = 200;
  const PAD_L = 8;
  const PAD_R = 72;
  const PAD_T = 22;
  const PAD_B = 22;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;

  if (loading && !points) {
    return (
      <div className="bm-chart-box">
        <div className="bm-chart-loading">Loading {symbol || chainName} chart...</div>
      </div>
    );
  }

  if (!points || points.length < 2) return null;

  const vals = points.map((p) => p[1]);
  const open = vals[0];
  const last = vals[vals.length - 1];
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const span = Math.max(maxV - minV, open * 0.0001 || 1e-6);

  const toX = (i: number) => PAD_L + (i / (points.length - 1)) * plotW;
  const toY = (v: number) => PAD_T + (1 - (v - minV) / span) * plotH;

  const baseY = toY(open);
  const lastX = toX(points.length - 1);
  const lastY = toY(last);

  let minIdx = 0;
  let maxIdx = 0;
  vals.forEach((v, i) => {
    if (v < vals[minIdx]) minIdx = i;
    if (v > vals[maxIdx]) maxIdx = i;
  });

  const lineD = points.map((p, i) => `${i === 0 ? "M" : "L"} ${toX(i).toFixed(1)} ${toY(p[1]).toFixed(1)}`).join(" ");
  const areaD = `${lineD} L ${lastX.toFixed(1)} ${baseY.toFixed(1)} L ${PAD_L} ${baseY.toFixed(1)} Z`;
  const pct = open > 0 ? ((last - open) / open) * 100 : 0;
  const up = last >= open;
  const uid = `${chainName}-${days}`.replace(/[^a-zA-Z0-9_-]/g, "");

  return (
    <div className="bm-chart-box">
      <div className="bm-chart-head">
        <div className="bm-chart-tf">
          {([1, 7, 30] as const).map((d) => (
            <button key={d} type="button" className={days === d ? "on" : ""} onClick={() => setDays(d)}>
              {d === 1 ? "1D" : d === 7 ? "1W" : "1M"}
            </button>
          ))}
        </div>
        <div className="bm-chart-price">
          <span>{fmtUsd(last)}</span>
          <b className={up ? "up" : "down"}>
            {up ? "+" : ""}
            {pct.toFixed(2)}%
          </b>
        </div>
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="bm-chart-svg" role="img" aria-label={`${symbol || chainName} price chart`}>
        <defs>
          <clipPath id={`clip-up-${uid}`}>
            <rect x="0" y="0" width={W} height={Math.max(0, baseY)} />
          </clipPath>
          <clipPath id={`clip-down-${uid}`}>
            <rect x="0" y={baseY} width={W} height={Math.max(0, H - baseY)} />
          </clipPath>
          <linearGradient id={`grad-up-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#22c55e" stopOpacity="0.32" />
            <stop offset="100%" stopColor="#22c55e" stopOpacity="0.02" />
          </linearGradient>
          <linearGradient id={`grad-down-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#ef4444" stopOpacity="0.02" />
            <stop offset="100%" stopColor="#ef4444" stopOpacity="0.32" />
          </linearGradient>
        </defs>

        {/* Baseline */}
        <line x1={PAD_L} y1={baseY} x2={W - PAD_R} y2={baseY} stroke="rgba(148,163,184,0.35)" strokeDasharray="4 4" />
        {/* Current price dotted line */}
        <line
          x1={PAD_L}
          y1={lastY}
          x2={W - PAD_R}
          y2={lastY}
          stroke={up ? "rgba(34,197,94,0.5)" : "rgba(239,68,68,0.5)"}
          strokeDasharray="2 3"
        />

        {/* Green above baseline */}
        <path d={areaD} fill={`url(#grad-up-${uid})`} clipPath={`url(#clip-up-${uid})`} />
        <path d={lineD} fill="none" stroke="#4ade80" strokeWidth="1.8" clipPath={`url(#clip-up-${uid})`} />

        {/* Red below baseline */}
        <path d={areaD} fill={`url(#grad-down-${uid})`} clipPath={`url(#clip-down-${uid})`} />
        <path d={lineD} fill="none" stroke="#f87171" strokeWidth="1.8" clipPath={`url(#clip-down-${uid})`} />

        {/* High & Low markers */}
        <circle cx={toX(maxIdx)} cy={toY(maxV)} r="3" fill="#4ade80" />
        <text x={Math.min(W - PAD_R - 4, Math.max(PAD_L + 4, toX(maxIdx)))} y={Math.max(12, toY(maxV) - 6)} textAnchor="middle" fill="#4ade80" fontSize="10" fontWeight="600">
          {fmtUsd(maxV)}
        </text>

        <circle cx={toX(minIdx)} cy={toY(minV)} r="3" fill="#f87171" />
        <text x={Math.min(W - PAD_R - 4, Math.max(PAD_L + 4, toX(minIdx)))} y={Math.min(H - 5, toY(minV) + 13)} textAnchor="middle" fill="#f87171" fontSize="10" fontWeight="600">
          {fmtUsd(minV)}
        </text>

        {/* Current price pill */}
        <circle cx={lastX} cy={lastY} r="3.5" fill={up ? "#4ade80" : "#f87171"} stroke="#05060f" strokeWidth="1.5" />
        <rect x={W - PAD_R + 4} y={Math.max(4, Math.min(H - 22, lastY - 9))} width={PAD_R - 6} height="18" rx="4" fill={up ? "#16a34a" : "#dc2626"} />
        <text x={W - PAD_R + 8} y={Math.max(16, Math.min(H - 10, lastY + 4))} fill="#ffffff" fontSize="10" fontWeight="700">
          {fmtUsd(last)}
        </text>
      </svg>
    </div>
  );
}
