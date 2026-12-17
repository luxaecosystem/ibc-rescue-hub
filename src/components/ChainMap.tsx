import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import type { Lang } from "../i18n";
import { t } from "../i18n";
import { formatUnits } from "../lib/format";
import type { Chain, ChainScan, ChainSummary } from "../types";
import { CG_IDS, ChainPriceChart } from "./ChainPriceChart";
import { CopyButton } from "./CopyButton";

type GNode = {
  id: string;
  kind: "chain" | "token";
  chainName: string;
  label: string;
  subLabel?: string;
  chainId?: string;
  image?: string;
  r: number;
  listed: boolean;
  ibcCount: number;
  nativeCount: number;
  x: number;
  y: number;
};

type GLink = {
  a: string;
  b: string;
  channel: string;
  open: boolean;
  n: number;
  kind: "hop" | "token";
};

type AmbientBubble = {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  palIdx: number;
};

function makeAmbientBubbles(): AmbientBubble[] {
  const list: AmbientBubble[] = [];
  for (let i = 0; i < 12; i++) {
    const angle = (i * 2.39996) % (Math.PI * 2);
    const speed = 0.45 + (i % 4) * 0.16;
    list.push({
      id: i,
      x: 110 + ((i * 173) % (W - 220)),
      y: 80 + ((i * 127) % (H - 160)),
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      r: 10 + (i % 5) * 3,
      palIdx: i % 6,
    });
  }
  return list;
}

const W = 1040;
const H = 620;

const PALETTE = [
  { core: "#a855f7", rim: "#e879f9", glow: "rgba(168, 85, 247, 0.45)" }, // violet
  { core: "#06b6d4", rim: "#67e8f9", glow: "rgba(6, 182, 212, 0.45)" },  // cyan
  { core: "#ec4899", rim: "#f9a8d4", glow: "rgba(236, 72, 153, 0.45)" }, // magenta
  { core: "#10b981", rim: "#6ee7b7", glow: "rgba(16, 185, 129, 0.45)" }, // emerald
  { core: "#f59e0b", rim: "#fcd34d", glow: "rgba(245, 158, 11, 0.45)" }, // amber
  { core: "#6366f1", rim: "#a5b4fc", glow: "rgba(99, 102, 241, 0.45)" }, // indigo
];

function meta(id: string, chains: Chain[], index: ChainSummary[]) {
  const chain = chains.find((item) => item.name === id || item.chainId === id || item.prettyName === id);
  const summary = index.find((item) => item.name === id || item.chainId === id || item.prettyName === id);
  return {
    label: chain?.prettyName || summary?.prettyName || id,
    chainId: chain?.chainId || summary?.chainId,
    image: chain?.image || summary?.image,
  };
}

function nodeId(chainId: string | undefined, pretty: string, chains: Chain[], index: ChainSummary[]) {
  const found =
    chains.find((item) => item.chainId === chainId || item.prettyName === pretty || item.name === pretty) ||
    index.find((item) => item.chainId === chainId || item.prettyName === pretty || item.name === pretty);
  return found?.name || pretty || chainId || "";
}

export type MapFilter = "scanned" | "ibc" | "ready" | "blocked" | "all-chains";

function build(
  activeChains: Chain[],
  allChains: Chain[],
  scans: ChainScan[],
  index: ChainSummary[],
  mapFilter: MapFilter = "scanned",
) {
  const hasScans = scans.length > 0 && mapFilter !== "all-chains";
  const ids = new Set<string>(hasScans ? [] : activeChains.map((chain) => chain.name));
  const links = new Map<string, GLink>();
  const tokenNodes: GNode[] = [];

  for (const scan of scans) {
    const filteredIbc = scan.ibc.filter((h) => {
      const ready = Boolean(h.health?.open && h.health.clientActive && scan.gasOk);
      if (mapFilter === "ready") return ready;
      if (mapFilter === "blocked") return !ready;
      return true;
    });

    const includeChain =
      mapFilter === "all-chains" ||
      (mapFilter === "scanned" && (filteredIbc.length > 0 || scan.native.length > 0)) ||
      (mapFilter === "ibc" && filteredIbc.length > 0) ||
      ((mapFilter === "ready" || mapFilter === "blocked") && filteredIbc.length > 0);

    if (includeChain) {
      ids.add(scan.chain.name);
    }
    if (!includeChain && hasScans) continue;

    for (const holding of filteredIbc) {
      const hostId = scan.chain.name;
      // Add true IBC route links from denom trace hops (origin -> holder)
      for (const hop of holding.hops) {
        const a = nodeId(hop.fromChainId, hop.fromName, allChains, index);
        const b = nodeId(hop.toChainId, hop.toName, allChains, index);
        if (!a || !b || a === b || a === "?" || b === "?") continue;
        ids.add(a);
        ids.add(b);
        const key = `${a}->${b}|${hop.channel}`;
        const prev = links.get(key);
        if (prev) prev.n += 1;
        else links.set(key, { a, b, channel: hop.channel, open: hop.open && hop.clientActive, n: 1, kind: "hop" });
      }
      // Fallback to plan only if hops produced no link for that channel
      if (holding.hops.length === 0) {
        for (const step of holding.plan) {
          const a = step.toChainName || nodeId(step.toChainId, step.toChainId, allChains, index);
          const b = step.fromChainName || nodeId(step.fromChainId, step.fromChainId, allChains, index);
          if (!a || !b || a === b) continue;
          ids.add(a);
          ids.add(b);
          const key = `${a}->${b}|${step.sourceChannel}`;
          if (!links.has(key)) {
            links.set(key, { a, b, channel: step.sourceChannel, open: true, n: 1, kind: "hop" });
          }
        }
      }
      // Create satellite IBC token bubble orbiting the chain holding it
      const tokId = `tok:${hostId}:${holding.denom}`;
      const formattedAmt = formatUnits(holding.amount, holding.decimals);
      tokenNodes.push({
        id: tokId,
        kind: "token",
        chainName: hostId,
        label: holding.symbol || "IBC",
        subLabel: formattedAmt,
        chainId: holding.originName ? `${holding.originName} → ${scan.chain.prettyName}` : scan.chain.prettyName,
        r: 17,
        listed: true,
        ibcCount: 1,
        nativeCount: 0,
        x: 0,
        y: 0,
      });
      const tokChannel = holding.hops[0]?.channel || holding.plan[0]?.sourceChannel || "ibc";
      const tokOpen = holding.hops.length ? holding.hops.every((h) => h.open && h.clientActive) : true;
      links.set(`tok:${hostId}:${holding.denom}`, {
        a: hostId,
        b: tokId,
        channel: tokChannel,
        open: tokOpen,
        n: 1,
        kind: "token",
      });
    }
  }

  // If a scan ran with no active balances/vouchers at all, fall back to activeChains
  if (hasScans && ids.size === 0 && mapFilter === "scanned") {
    for (const chain of activeChains) ids.add(chain.name);
  }

  const scanByChain = new Map(scans.map((s) => [s.chain.name, s]));
  const chainNodes: GNode[] = [...ids].map((id) => {
    const info = meta(id, allChains, index);
    const sc = scanByChain.get(id);
    return {
      id,
      kind: "chain",
      chainName: id,
      label: info.label,
      chainId: info.chainId,
      image: info.image,
      r: 26,
      listed: activeChains.some((chain) => chain.name === id),
      ibcCount: sc?.ibc.length ?? 0,
      nativeCount: sc?.native.length ?? 0,
      x: 0,
      y: 0,
    };
  });

  const degree = new Map<string, number>();
  for (const link of links.values()) {
    degree.set(link.a, (degree.get(link.a) ?? 0) + 1);
    degree.set(link.b, (degree.get(link.b) ?? 0) + 1);
  }
  const CORE_HUB_RADIUS: Record<string, number> = {
    cosmoshub: 52,
    osmosis: 50,
    luxa: 48,
    celestia: 44,
    noble: 42,
    neutron: 40,
    injective: 40,
    stride: 36,
    akash: 35,
    kava: 35,
    dydx: 35,
    axelar: 34,
    sei: 34,
    secretnetwork: 33,
    babylon: 33,
    juno: 31,
    kujira: 31,
  };

  for (const node of chainNodes) {
    const baseR = CORE_HUB_RADIUS[node.id] ?? 26;
    node.r = baseR + Math.min(20, (degree.get(node.id) ?? 0) * 5 + node.ibcCount * 4);
  }
  return { nodes: [...chainNodes, ...tokenNodes], links: [...links.values()] };
}

function onRing(list: GNode[], rx: number, ry: number, turn: number) {
  list.forEach((node, index) => {
    const angle = turn + (index / Math.max(list.length, 1)) * Math.PI * 2;
    node.x = W / 2 + Math.cos(angle) * rx;
    node.y = H / 2 + Math.sin(angle) * ry;
  });
}

function place(nodes: GNode[], links: GLink[]): GNode[] {
  const chains = nodes.filter((n) => n.kind === "chain");
  const tokens = nodes.filter((n) => n.kind === "token");
  const placed = [...chains, ...tokens].map((node) => ({ ...node, x: W / 2, y: H / 2, vx: 0, vy: 0 }));
  const placedChains = placed.filter((n) => n.kind === "chain");

  const CENTER_ORDER = ["cosmoshub", "osmosis", "luxa", "celestia", "noble", "neutron", "injective"];
  const centerHubs = placedChains
    .filter((n) => CENTER_ORDER.includes(n.id))
    .sort((a, b) => CENTER_ORDER.indexOf(a.id) - CENTER_ORDER.indexOf(b.id));
  const midAndOuter = placedChains
    .filter((n) => !CENTER_ORDER.includes(n.id))
    .sort((a, b) => b.r - a.r);

  if (centerHubs.length > 0) {
    // Primary core hub dead center, surrounding major Cosmos hubs in tight inner cluster
    centerHubs[0].x = W / 2;
    centerHubs[0].y = H / 2;
    if (centerHubs.length > 1) {
      onRing(centerHubs.slice(1), 132, 108, -Math.PI / 2);
    }
    const midCount = Math.min(9, midAndOuter.length);
    onRing(midAndOuter.slice(0, midCount), 265, 195, -Math.PI / 2 + 0.22);
    onRing(midAndOuter.slice(midCount), 395, 248, -Math.PI / 2 + 0.45);
  } else {
    const innerCount = placedChains.length > 10 ? 6 : placedChains.length;
    onRing(placedChains.slice(0, innerCount), placedChains.length > 10 ? 140 : 230, placedChains.length > 10 ? 110 : 175, -Math.PI / 2);
    onRing(placedChains.slice(innerCount), 340, 225, -Math.PI / 2 + 0.24);
  }

  const byId = new Map(placed.map((node) => [node.id, node]));
  // Place satellite token bubbles in tight flower clusters around their host chain
  const tokensByHost = new Map<string, typeof placed>();
  for (const tok of placed.filter((n) => n.kind === "token")) {
    const arr = tokensByHost.get(tok.chainName) ?? [];
    arr.push(tok);
    tokensByHost.set(tok.chainName, arr);
  }
  for (const [hostId, arr] of tokensByHost.entries()) {
    const host = byId.get(hostId);
    if (!host) continue;
    arr.forEach((tok, i) => {
      const ang = -Math.PI / 2 + (i / Math.max(arr.length, 1)) * Math.PI * 2;
      const dist = host.r + tok.r + 28;
      tok.x = host.x + Math.cos(ang) * dist;
      tok.y = host.y + Math.sin(ang) * dist;
    });
  }

  if (links.length === 0) return placed.map(({ vx: _vx, vy: _vy, ...node }) => node);

  for (let step = 0; step < 190; step++) {
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i];
        const b = placed[j];
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        const dist = Math.hypot(dx, dy) || 0.1;
        const pad = a.kind === "token" && b.kind === "token" ? 14 : 46;
        const min = a.r + b.r + pad;
        if (dist >= min) continue;
        const push = (min - dist) * 0.22;
        dx /= dist;
        dy /= dist;
        a.vx += dx * push;
        a.vy += dy * push;
        b.vx -= dx * push;
        b.vy -= dy * push;
      }
    }
    for (const link of links) {
      const a = byId.get(link.a);
      const b = byId.get(link.b);
      if (!a || !b) continue;
      const pull = link.kind === "token" ? 0.06 : 0.032;
      a.vx += (b.x - a.x) * pull;
      a.vy += (b.y - a.y) * pull;
      b.vx -= (b.x - a.x) * pull;
      b.vy -= (b.y - a.y) * pull;
    }
    for (const node of placed) {
      node.vx *= 0.6;
      node.vy *= 0.6;
      node.x = Math.min(W - 60, Math.max(60, node.x + node.vx));
      node.y = Math.min(H - 64, Math.max(46, node.y + node.vy));
    }
  }
  return placed.map(({ vx: _vx, vy: _vy, ...node }) => node);
}


export function ChainMap({
  lang,
  chains,
  selected,
  moreChains,
  scans,
  index,
  mapFilter = "scanned",
  onToggle,
  onSelectDefaults,
  onAdd,
  bottomOverlay,
}: {
  lang: Lang;
  chains: Chain[];
  selected: string[];
  moreChains: ChainSummary[];
  scans: ChainScan[];
  index: ChainSummary[];
  mapFilter?: MapFilter;
  onToggle: (name: string) => void;
  onSelectDefaults: () => void;
  onAdd: (name: string) => void;
  bottomOverlay?: ReactNode;
}) {
  const activeChains = useMemo(
    () => chains.filter((chain) => selected.includes(chain.name)),
    [chains, selected],
  );
  const graph = useMemo(() => {
    const built = build(activeChains, chains, scans, index, mapFilter);
    return { nodes: place(built.nodes, built.links), links: built.links };
  }, [activeChains, chains, scans, index, mapFilter]);

  const [nodes, setNodes] = useState(graph.nodes);
  const [ambient, setAmbient] = useState<AmbientBubble[]>(makeAmbientBubbles);
  const ambientRef = useRef<AmbientBubble[]>(ambient);
  const homeRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const velRef = useRef<Map<string, { vx: number; vy: number }>>(new Map());
  const [hover, setHover] = useState<string | null>(null);
  const [priceChanges, setPriceChanges] = useState<Record<string, number>>({});
  const [picked, setPicked] = useState<string | null>(null);
  const [modalId, setModalId] = useState<string | null>(null);
  const [broken, setBroken] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState("");
  const [filterMode, setFilterMode] = useState<"all" | "selected">("all");
  const [chainPage, setChainPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const down = useRef<{ id: string; x: number; y: number } | null>(null);
  const drag = useRef<string | null>(null);
  const panDrag = useRef<{ x: number; y: number; startX: number; startY: number } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    setNodes(graph.nodes);
    const homes = new Map<string, { x: number; y: number }>();
    const vels = new Map<string, { vx: number; vy: number }>();
    graph.nodes.forEach((n, idx) => {
      homes.set(n.id, { x: n.x, y: n.y });
      const ang = (idx * 2.39996 + 0.7) % (Math.PI * 2);
      const spd = 0.45 + (idx % 4) * 0.14;
      vels.set(n.id, { vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd });
    });
    homeRef.current = homes;
    velRef.current = vels;
  }, [graph]);

  useEffect(() => {
    let raf = 0;
    let frame = 0;
    const step = () => {
      frame++;
      const ambs = ambientRef.current;

      setNodes((prevNodes) => {
        if (prevNodes.length === 0) return prevNodes;
        const nextNodes = prevNodes.map((n) => ({ ...n }));

        // 1. Move real chain/token bubbles freely across the whole 3D arena
        for (const n of nextNodes) {
          if (drag.current === n.id) {
            velRef.current.set(n.id, { vx: 0, vy: 0 });
            continue;
          }
          const v = velRef.current.get(n.id) ?? { vx: 0.5, vy: 0.4 };
          // Keep minimum gentle float speed & cap max ping-pong speed
          const spd = Math.hypot(v.vx, v.vy);
          if (spd < 0.32) {
            const scale = 0.45 / (spd || 1);
            v.vx *= scale;
            v.vy *= scale;
          } else if (spd > 2.4) {
            v.vx *= 0.96;
            v.vy *= 0.96;
          }
          n.x += v.vx;
          n.y += v.vy;

          // Bounce off arena walls
          const pad = n.r + 16;
          if (n.x < pad) {
            n.x = pad;
            v.vx = Math.abs(v.vx);
          } else if (n.x > W - pad) {
            n.x = W - pad;
            v.vx = -Math.abs(v.vx);
          }
          if (n.y < pad) {
            n.y = pad;
            v.vy = Math.abs(v.vy);
          } else if (n.y > H - pad) {
            n.y = H - pad;
            v.vy = -Math.abs(v.vy);
          }
          velRef.current.set(n.id, v);
        }

        // 2. Elastic mass-weighted ping-pong collisions BETWEEN token/chain bubbles
        // Bigger/stronger tokens (larger r => mass = r^2) push smaller ones harder!
        const restitution = 0.92;
        for (let i = 0; i < nextNodes.length; i++) {
          for (let j = i + 1; j < nextNodes.length; j++) {
            const a = nextNodes[i];
            const b = nextNodes[j];
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const dist = Math.hypot(dx, dy) || 0.01;
            const minDist = a.r + b.r + 5;
            if (dist < minDist) {
              const nx = dx / dist;
              const ny = dy / dist;
              const ma = a.r * a.r;
              const mb = b.r * b.r;
              const invMa = drag.current === a.id ? 0 : 1 / ma;
              const invMb = drag.current === b.id ? 0 : 1 / mb;
              const invSum = invMa + invMb;
              if (invSum === 0) continue;

              const overlap = minDist - dist;
              a.x -= nx * overlap * (invMa / invSum);
              a.y -= ny * overlap * (invMa / invSum);
              b.x += nx * overlap * (invMb / invSum);
              b.y += ny * overlap * (invMb / invSum);

              const va = velRef.current.get(a.id) ?? { vx: 0, vy: 0 };
              const vb = velRef.current.get(b.id) ?? { vx: 0, vy: 0 };
              const rvx = vb.vx - va.vx;
              const rvy = vb.vy - va.vy;
              const velAlongNormal = rvx * nx + rvy * ny;
              if (velAlongNormal < 0) {
                const jImp = (-(1 + restitution) * velAlongNormal) / invSum;
                const ix = jImp * nx;
                const iy = jImp * ny;
                if (drag.current !== a.id) {
                  va.vx -= ix * invMa;
                  va.vy -= iy * invMa;
                  velRef.current.set(a.id, va);
                }
                if (drag.current !== b.id) {
                  vb.vx += ix * invMb;
                  vb.vy += iy * invMb;
                  velRef.current.set(b.id, vb);
                }
              }
            }
          }
        }

        // 3. Ambient non-token 3D bubbles colliding with token/chain bubbles (ping-pong)
        for (const a of ambs) {
          a.x += a.vx;
          a.y += a.vy;
          if (a.x - a.r < 14) {
            a.x = 14 + a.r;
            a.vx = Math.abs(a.vx);
          } else if (a.x + a.r > W - 14) {
            a.x = W - 14 - a.r;
            a.vx = -Math.abs(a.vx);
          }
          if (a.y - a.r < 14) {
            a.y = 14 + a.r;
            a.vy = Math.abs(a.vy);
          } else if (a.y + a.r > H - 14) {
            a.y = H - 14 - a.r;
            a.vy = -Math.abs(a.vy);
          }

          for (const n of nextNodes) {
            const dx = n.x - a.x;
            const dy = n.y - a.y;
            const dist = Math.hypot(dx, dy) || 0.01;
            const minDist = a.r + n.r + 3;
            if (dist < minDist) {
              const nx = dx / dist;
              const ny = dy / dist;
              const overlap = minDist - dist;
              a.x -= nx * overlap * 0.7;
              a.y -= ny * overlap * 0.7;
              const ma = a.r * a.r;
              const mn = n.r * n.r;
              const invMa = 1 / ma;
              const invMn = drag.current === n.id ? 0 : 1 / mn;
              const vn = velRef.current.get(n.id) ?? { vx: 0, vy: 0 };
              const velAlong = (vn.vx - a.vx) * nx + (vn.vy - a.vy) * ny;
              if (velAlong < 0) {
                const jImp = (-(1 + 0.92) * velAlong) / (invMa + invMn);
                a.vx -= jImp * invMa * nx;
                a.vy -= jImp * invMa * ny;
                if (drag.current !== n.id) {
                  vn.vx += jImp * invMn * nx;
                  vn.vy += jImp * invMn * ny;
                  velRef.current.set(n.id, vn);
                }
              }
            }
          }
        }

        return nextNodes;
      });

      if (frame % 2 === 0) {
        setAmbient(ambs.map((a) => ({ ...a })));
      }
      raf = window.requestAnimationFrame(step);
    };

    raf = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    let dead = false;
    const ids = [...new Set(Object.values(CG_IDS))].join(",");
    const loadPrices = async () => {
      try {
        const res = await fetch(
          `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_change=true`,
        );
        if (!res.ok) return;
        const json = (await res.json()) as Record<string, { usd_24h_change?: number }>;
        if (dead) return;
        const next: Record<string, number> = {};
        for (const [chainKey, cgId] of Object.entries(CG_IDS)) {
          const chg = json[cgId]?.usd_24h_change;
          if (typeof chg === "number" && Number.isFinite(chg)) {
            next[chainKey] = chg;
          }
        }
        setPriceChanges(next);
      } catch {
        /* ignore rate-limit or network errors */
      }
    };
    void loadPrices();
    const iv = window.setInterval(() => void loadPrices(), 120_000);
    return () => {
      dead = true;
      window.clearInterval(iv);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setModalId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function fitAll() {
    if (nodes.length === 0) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
      return;
    }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x - n.r - 18);
      maxX = Math.max(maxX, n.x + n.r + 18);
      minY = Math.min(minY, n.y - n.r - 18);
      maxY = Math.max(maxY, n.y + n.r + 18);
    }
    const bw = Math.max(120, maxX - minX);
    const bh = Math.max(120, maxY - minY);
    const padW = W - 100;
    const padH = H - 100;
    const nextZoom = Math.min(1.8, Math.max(0.45, Math.min(padW / bw, padH / bh)));
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const targetX = W / 2;
    const targetY = H / 2 - 10;
    setZoom(Number(nextZoom.toFixed(2)));
    setPan({
      x: targetX - cx * nextZoom,
      y: targetY - cy * nextZoom,
    });
  }

  useEffect(() => {
    if (scans.length === 0) return;
    const withIbc = scans.find((s) => s.ibc.length > 0);
    const withNative = scans.find((s) => s.native.length > 0);
    const best = withIbc || withNative;
    if (best) setPicked(best.chain.name);
  }, [scans]);

  function at(event: PointerEvent<SVGSVGElement>) {
    const box = svgRef.current?.getBoundingClientRect();
    if (!box) return { x: 0, y: 0 };
    const sx = ((event.clientX - box.left) / box.width) * W;
    const sy = ((event.clientY - box.top) / box.height) * H;
    return {
      x: (sx - pan.x) / zoom,
      y: (sy - pan.y) / zoom,
    };
  }

  function nudgeZoom(delta: number) {
    setZoom((prev) => {
      const next = Math.min(2.8, Math.max(0.4, Number((prev + delta).toFixed(2))));
      const cx = W / 2;
      const cy = H / 2;
      setPan((p) => ({
        x: cx - ((cx - p.x) / prev) * next,
        y: cy - ((cy - p.y) / prev) * next,
      }));
      return next;
    });
  }

  const focusId = picked || hover || null;
  const modalNode = nodes.find((node) => node.id === modalId) ?? null;
  const modalLinks = modalNode ? graph.links.filter((link) => link.a === modalNode.id || link.b === modalNode.id) : [];
  const modalScan = modalNode ? scans.find((s) => s.chain.name === modalNode.chainName) : undefined;
  const modalChain = modalNode ? chains.find((c) => c.name === modalNode.chainName) : undefined;
  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const scanByName = useMemo(() => new Map(scans.map((s) => [s.chain.name, s])), [scans]);

  const unifiedRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const seen = new Set<string>();
    const list: {
      name: string;
      prettyName: string;
      symbol?: string;
      image?: string;
      loaded: boolean;
      active: boolean;
      degree: number;
      ibcCount: number;
      nativeCount: number;
      skipped: boolean;
    }[] = [];

    for (const c of chains) {
      seen.add(c.name);
      const isActive = selected.includes(c.name);
      if (filterMode === "selected" && !isActive) continue;
      if (q && !c.name.toLowerCase().includes(q) && !c.prettyName.toLowerCase().includes(q) && !c.chainId.toLowerCase().includes(q)) continue;
      const gNode = nodeById.get(c.name);
      const sc = scanByName.get(c.name);
      list.push({
        name: c.name,
        prettyName: c.prettyName,
        symbol: c.symbol,
        image: c.image,
        loaded: true,
        active: isActive,
        degree: degreeOf(c.name, graph.links),
        ibcCount: gNode?.ibcCount ?? sc?.ibc.length ?? 0,
        nativeCount: gNode?.nativeCount ?? sc?.native.length ?? 0,
        skipped: Boolean(sc?.skipReason || sc?.error),
      });
    }

    if (filterMode === "all") {
      for (const m of moreChains) {
        if (seen.has(m.name)) continue;
        seen.add(m.name);
        if (q && !m.name.toLowerCase().includes(q) && !m.prettyName.toLowerCase().includes(q) && !m.chainId.toLowerCase().includes(q)) continue;
        list.push({
          name: m.name,
          prettyName: m.prettyName,
          symbol: m.symbol,
          image: m.image,
          loaded: false,
          active: false,
          degree: 0,
          ibcCount: 0,
          nativeCount: 0,
          skipped: false,
        });
      }

      if (q.length >= 2) {
        for (const item of index) {
          if (seen.has(item.name)) continue;
          if (!item.name.toLowerCase().includes(q) && !item.prettyName.toLowerCase().includes(q) && !item.chainId.toLowerCase().includes(q)) continue;
          seen.add(item.name);
          list.push({
            name: item.name,
            prettyName: item.prettyName,
            symbol: item.symbol,
            image: item.image,
            loaded: false,
            active: false,
            degree: 0,
            ibcCount: 0,
            nativeCount: 0,
            skipped: false,
          });
          if (list.length >= 60) break;
        }
      }
    }

    return list.sort((a, b) => {
      if (a.active !== b.active) return a.active ? -1 : 1;
      if (a.ibcCount !== b.ibcCount) return b.ibcCount - a.ibcCount;
      if (a.nativeCount !== b.nativeCount) return b.nativeCount - a.nativeCount;
      if (a.degree !== b.degree) return b.degree - a.degree;
      return a.prettyName.localeCompare(b.prettyName);
    });
  }, [chains, selected, moreChains, index, query, filterMode, nodeById, scanByName, graph.links]);

  const PAGE_SIZE = 9;
  const totalChainPages = Math.max(1, Math.ceil(unifiedRows.length / PAGE_SIZE));
  const safeChainPage = Math.min(chainPage, totalChainPages);
  const pagedRows = useMemo(
    () => unifiedRows.slice((safeChainPage - 1) * PAGE_SIZE, safeChainPage * PAGE_SIZE),
    [unifiedRows, safeChainPage],
  );

  useEffect(() => {
    setChainPage(1);
  }, [query, filterMode]);

  return (
    <section className="bm-board" aria-label={t(lang, "mapTitle")}>
      {/* Full-canvas 3D Bubble Map + Slide-down Modal on Click */}
      <div className="bm-stage">
        {modalNode && (
          <div className="bm-modal-backdrop" onClick={() => setModalId(null)}>
            <div className="bm-bubble-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={modalNode.label}>
              <header className="bm-modal-head">
                <div className="bm-focus-row">
                  {modalNode.image && !broken[modalNode.id] ? (
                    <img src={modalNode.image} alt="" />
                  ) : (
                    <span className="bm-focus-fallback">{modalNode.label.slice(0, 2).toUpperCase()}</span>
                  )}
                  <div className="bm-focus-meta">
                    <strong>{modalNode.label}{modalNode.subLabel ? ` · ${modalNode.subLabel}` : ""}</strong>
                    <span className="bm-focus-id">{modalNode.chainId || modalNode.id}</span>
                  </div>
                </div>
                <div className="bm-modal-actions">
                  <span className="bm-badge-live">{selected.length} {lang === "it" ? "attive" : "active"}</span>
                  {modalNode.kind === "chain" && selected.includes(modalNode.id) && (
                    <button
                      type="button"
                      className="bm-modal-exclude"
                      onClick={() => {
                        onToggle(modalNode.id);
                        setModalId(null);
                      }}
                    >
                      {lang === "it" ? "Escludi" : "Exclude"}
                    </button>
                  )}
                  <button type="button" className="bm-modal-close" onClick={() => setModalId(null)} aria-label="Close">
                    ✕
                  </button>
                </div>
              </header>

              <ChainPriceChart chainName={modalNode.chainName} symbol={modalChain?.symbol || modalNode.label} />
              <div className="bm-modal-grid">
                <div className="bm-modal-col">
                  <div className="bm-modal-kpis">
                    <div className="bm-kpi">
                      <span>{t(lang, "mapLinks")}</span>
                      <b>{modalLinks.length}</b>
                    </div>
                    <div className="bm-kpi ok">
                      <span>IBC</span>
                      <b>{modalNode.ibcCount}</b>
                    </div>
                    <div className="bm-kpi">
                      <span>Native</span>
                      <b>{modalNode.nativeCount}</b>
                    </div>
                    <div className="bm-kpi">
                      <span>Slip44</span>
                      <b>{modalChain?.slip44 ?? "—"}</b>
                    </div>
                  </div>

                  {modalScan?.address && (
                    <div className="bm-modal-addr-box">
                      <span className="bm-modal-label">{t(lang, "addressLabel")}</span>
                      <div className="bm-modal-addr-row">
                        <code>{modalScan.address}</code>
                        <CopyButton compact value={modalScan.address} lang={lang} />
                      </div>
                    </div>
                  )}

                  {modalChain && (
                    <div className="bm-modal-meta-list">
                      <div><span>Chain ID</span><code>{modalChain.chainId}</code></div>
                      <div><span>Prefix</span><code>{modalChain.prefix}1...</code></div>
                      <div><span>Denom</span><code>{modalChain.feeDenom || modalChain.symbol}</code></div>
                      {modalChain.rest && (
                        <div>
                          <span>REST</span>
                          <code>
                            {Array.isArray(modalChain.rest)
                              ? `${modalChain.rest[0] || ""}${modalChain.rest.length > 1 ? ` (+${modalChain.rest.length - 1})` : ""}`
                              : modalChain.rest}
                          </code>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="bm-modal-col">
                  <div className="bm-detail-links-title">{lang === "it" ? "Saldi & Voucher IBC" : "Balances & IBC Vouchers"}</div>
                  {modalScan && (modalScan.native.length > 0 || modalScan.ibc.length > 0) ? (
                    <div className="bm-detail-balances">
                      {modalScan.native.map((n) => (
                        <div key={n.denom} className="bm-detail-bal-row">
                          <span>{n.symbol}</span>
                          <b>{formatUnits(n.amount, n.decimals)}</b>
                        </div>
                      ))}
                      {modalScan.ibc.map((h) => (
                        <div key={h.denom} className="bm-detail-bal-row ibc">
                          <span>{h.symbol} · {h.originName || "IBC"}</span>
                          <b>{formatUnits(h.amount, h.decimals)}</b>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="bm-empty">
                      {modalScan
                        ? (lang === "it" ? "Nessun saldo rilevato su questa chain." : "No balances detected on this chain.")
                        : (lang === "it" ? "Avvia lo Scan per leggere i saldi." : "Run Scan to inspect live balances.")}
                    </p>
                  )}

                  <div className="bm-detail-links-title">{t(lang, "mapLinks")}</div>
                  <div className="bm-arrow-legend">
                    <span><i className="out" /> {lang === "it" ? "Andata" : "Outbound"}</span>
                    <span><i className="ret" /> {lang === "it" ? "Ritorno" : "Return"}</span>
                    <span><i className="closed" /> {lang === "it" ? "Chiuso" : "Closed"}</span>
                  </div>
                  {modalLinks.length === 0 ? (
                    <p className="bm-empty">{t(lang, "mapNone")}</p>
                  ) : (
                    <ul className="bm-link-list">
                      {modalLinks.map((link) => {
                        const otherId = link.a === modalNode.id ? link.b : link.a;
                        const other = nodes.find((node) => node.id === otherId);
                        return (
                          <li key={`${link.a}-${link.b}-${link.channel}`}>
                            <button
                              type="button"
                              onClick={() => {
                                setPicked(otherId);
                                setModalId(otherId);
                              }}
                            >
                              <span>{other ? `${other.label}${other.subLabel ? ` (${other.subLabel})` : ""}` : otherId}</span>
                              <em className={link.open ? "open" : "closed"}>{link.channel}</em>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="bm-zoom-controls" aria-label={lang === "it" ? "Controlli zoom" : "Zoom controls"}>
          <button type="button" onClick={() => nudgeZoom(0.2)} title={lang === "it" ? "Ingrandisci" : "Zoom in"}>+</button>
          <span className="bm-zoom-pct">{Math.round(zoom * 100)}%</span>
          <button type="button" onClick={() => nudgeZoom(-0.2)} title={lang === "it" ? "Riduci" : "Zoom out"}>−</button>
          <button type="button" onClick={fitAll} title={lang === "it" ? "Mostra tutte le bolle" : "Fit all bubbles"}>Fit</button>
          <button
            type="button"
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
            title="Reset 100%"
          >
            1:1
          </button>
        </div>

        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          onWheel={(event) => {
            event.preventDefault();
            const delta = event.deltaY < 0 ? 0.14 : -0.14;
            nudgeZoom(delta);
          }}
          onPointerDown={(event) => {
            if (drag.current) return;
            panDrag.current = { x: event.clientX, y: event.clientY, startX: pan.x, startY: pan.y };
          }}
          onPointerMove={(event) => {
            if (drag.current) {
              const p = at(event);
              const id = drag.current;
              setNodes((prev) => prev.map((node) => (node.id === id ? { ...node, x: p.x, y: p.y } : node)));
              return;
            }
            if (panDrag.current && svgRef.current) {
              const box = svgRef.current.getBoundingClientRect();
              const dx = ((event.clientX - panDrag.current.x) / box.width) * W;
              const dy = ((event.clientY - panDrag.current.y) / box.height) * H;
              setPan({ x: panDrag.current.startX + dx, y: panDrag.current.startY + dy });
            }
          }}
          onPointerUp={(event) => {
            const start = down.current;
            if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) {
              setPicked(start.id);
              setModalId(start.id);
            }
            drag.current = null;
            down.current = null;
            panDrag.current = null;
          }}
        >
          <defs>
            {PALETTE.map((pal, idx) => (
              <radialGradient key={idx} id={`bm-orb-${idx}`} cx="32%" cy="28%" r="72%">
                <stop offset="0%" stopColor="#ffffff" stopOpacity="0.48" />
                <stop offset="22%" stopColor={pal.rim} stopOpacity="0.42" />
                <stop offset="68%" stopColor={pal.core} stopOpacity="0.24" />
                <stop offset="100%" stopColor="#05060f" stopOpacity="0.88" />
              </radialGradient>
            ))}
            <filter id="bm-glow" x="-50%" y="-50%" width="200%" height="200%">
              <feDropShadow dx="0" dy="0" stdDeviation="8" floodColor="#8b5cf6" floodOpacity="0.45" />
            </filter>
            <filter id="bm-glow-active" x="-60%" y="-60%" width="220%" height="220%">
              <feDropShadow dx="0" dy="0" stdDeviation="12" floodColor="#ffffff" floodOpacity="0.6" />
            </filter>
            <marker id="bm-arrow-open" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#22d3ee" />
            </marker>
            <marker id="bm-arrow-return" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#f59e0b" />
            </marker>
            <marker id="bm-arrow-closed" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#fb7185" />
            </marker>
          </defs>

          {/* Directional IBC cluster edges & Bubbles wrapped in interactive pan/zoom transform */}
          <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
          {/* Floating non-token 3D ambient bubbles that collide & push token bubbles */}
          <g pointerEvents="none">
            {ambient.map((ab) => {
              const pal = PALETTE[ab.palIdx];
              return (
                <g key={`amb-${ab.id}`}>
                  <circle
                    cx={ab.x}
                    cy={ab.y}
                    r={ab.r}
                    fill={`url(#bm-orb-${ab.palIdx})`}
                    fillOpacity="0.45"
                    stroke={pal.rim}
                    strokeWidth="0.9"
                    strokeOpacity="0.45"
                  />
                  <ellipse
                    cx={ab.x - ab.r * 0.28}
                    cy={ab.y - ab.r * 0.32}
                    rx={ab.r * 0.36}
                    ry={ab.r * 0.16}
                    fill="#ffffff"
                    fillOpacity="0.28"
                    transform={`rotate(-25 ${ab.x - ab.r * 0.28} ${ab.y - ab.r * 0.32})`}
                  />
                </g>
              );
            })}
          </g>
          {(() => {
            const pairCounts = new Map<string, number>();
            for (const l of graph.links) {
              const pk = [l.a, l.b].sort().join("||");
              pairCounts.set(pk, (pairCounts.get(pk) ?? 0) + 1);
            }
            const pairSeen = new Map<string, number>();
            return graph.links.map((link) => {
              const a = nodes.find((node) => node.id === link.a);
              const b = nodes.find((node) => node.id === link.b);
              if (!a || !b) return null;
              const pk = [link.a, link.b].sort().join("||");
              const totalOnPair = pairCounts.get(pk) ?? 1;
              const idxOnPair = pairSeen.get(pk) ?? 0;
              pairSeen.set(pk, idxOnPair + 1);

              const hasReverse = graph.links.some((o) => o.a === link.b && o.b === link.a);
              const isReturnDir = hasReverse && link.a > link.b;

              const dx = b.x - a.x;
              const dy = b.y - a.y;
              const dist = Math.hypot(dx, dy) || 1;
              const ux = dx / dist;
              const uy = dy / dist;

              // Canonical normal from sorted pair (min -> max) so A->B and B->A always curve to OPPOSITE sides
              const [pA, pB] = a.id < b.id ? [a, b] : [b, a];
              const cdx = pB.x - pA.x;
              const cdy = pB.y - pA.y;
              const cdist = Math.hypot(cdx, cdy) || 1;
              const nx = -cdy / cdist;
              const ny = cdx / cdist;

              const x1 = a.x + ux * (a.r + 3);
              const y1 = a.y + uy * (a.r + 3);
              const x2 = b.x - ux * (b.r + 7);
              const y2 = b.y - uy * (b.r + 7);

              // Separate parallel / bidirectional arrows cleanly on opposite sides
              const dirSign = a.id < b.id ? 1 : -1;
              const curveMag = totalOnPair > 1 ? dirSign * (20 + Math.floor(idxOnPair / 2) * 14) : 0;
              const cx = (x1 + x2) / 2 + nx * curveMag;
              const cy = (y1 + y2) / 2 + ny * curveMag;
              const d = curveMag !== 0 ? `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}` : `M ${x1} ${y1} L ${x2} ${y2}`;

              const dim = focusId != null && focusId !== link.a && focusId !== link.b;
              const strokeColor = !link.open ? "#fb7185" : isReturnDir ? "#f59e0b" : "#22d3ee";
              const markerEnd = !link.open
                ? "url(#bm-arrow-closed)"
                : isReturnDir
                  ? "url(#bm-arrow-return)"
                  : "url(#bm-arrow-open)";

              return (
                <path
                  key={`${link.a}-${link.b}-${link.channel}-${idxOnPair}`}
                  d={d}
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth={link.kind === "hop" ? 1.9 + Math.min(link.n, 3) * 0.5 : 1.35}
                  strokeLinecap="round"
                  strokeDasharray={link.kind === "token" ? "4 3" : undefined}
                  strokeOpacity={dim ? 0.14 : 0.9}
                  markerEnd={markerEnd}
                >
                  <title>{`${a.label} → ${b.label} · ${link.channel}${isReturnDir ? " (return)" : ""}`}</title>
                </path>
              );
            });
          })()}

          {/* 3D Glassy Neon Chain & IBC Token Bubbles */}
          {[...nodes].sort((a, b) => a.r - b.r).map((node, idx) => {
            const palIdx = hashIdx(node.chainName || node.id);
            const pal = PALETTE[palIdx];
            const isActive = picked === node.id || hover === node.id;
            const logo = node.r * 0.86;
            const floatDur = `${(4.2 + (idx % 7) * 0.38).toFixed(2)}s`;
            const floatDelay = `${(-((idx * 0.7) % 4.5)).toFixed(2)}s`;

            return (
              <g
                key={node.id}
                filter={isActive ? "url(#bm-glow-active)" : "url(#bm-glow)"}
                style={{ cursor: "pointer" }}
                onPointerDown={(event) => {
                  event.stopPropagation();
                  drag.current = node.id;
                  down.current = { id: node.id, x: event.clientX, y: event.clientY };
                  (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
                }}
                onPointerEnter={() => setHover(node.id)}
                onPointerLeave={() => setHover((current) => (current === node.id ? null : current))}
              >
                <g
                  className={`bm-bubble-float ${isActive ? "is-active" : ""}`}
                  style={{ animationDuration: floatDur, animationDelay: floatDelay }}
                >
                <circle cx={node.x} cy={node.y} r={node.r + (node.kind === "token" ? 4 : 7)} fill={pal.glow} fillOpacity={isActive ? 0.48 : 0.16} />
                <circle cx={node.x} cy={node.y} r={node.r} fill={`url(#bm-orb-${palIdx})`} />
                {node.image && !broken[node.id] ? (
                  <>
                    <clipPath id={`bubble-${node.id}`}>
                      <circle cx={node.x} cy={node.y} r={logo} />
                    </clipPath>
                    <image
                      href={node.image}
                      x={node.x - logo}
                      y={node.y - logo}
                      width={logo * 2}
                      height={logo * 2}
                      clipPath={`url(#bubble-${node.id})`}
                      preserveAspectRatio="xMidYMid slice"
                      onError={() => setBroken((prev) => ({ ...prev, [node.id]: true }))}
                    />
                  </>
                ) : (
                  <text
                    x={node.x}
                    y={node.y + 4}
                    textAnchor="middle"
                    fill="#f8fafc"
                    fontSize={node.kind === "token" ? 9.5 : Math.max(12, node.r * 0.5)}
                    fontWeight="700"
                  >
                    {node.label.slice(0, node.kind === "token" ? 4 : 2).toUpperCase()}
                  </text>
                )}
                <ellipse
                  cx={node.x - node.r * 0.25}
                  cy={node.y - node.r * 0.34}
                  rx={node.r * 0.42}
                  ry={node.r * 0.2}
                  fill="#ffffff"
                  fillOpacity="0.22"
                  transform={`rotate(-24 ${node.x - node.r * 0.25} ${node.y - node.r * 0.34})`}
                  pointerEvents="none"
                />
                <circle
                  cx={node.x}
                  cy={node.y}
                  r={node.r - 0.6}
                  fill="none"
                  stroke={isActive ? "#ffffff" : pal.rim}
                  strokeWidth={isActive ? 2.8 : 1.4}
                  strokeOpacity={isActive ? 1 : 0.85}
                />
                {(() => {
                  const chg = priceChanges[node.chainName];
                  if (typeof chg !== "number") return null;
                  const up = chg >= 0;
                  const arrowColor = up ? "#22c55e" : "#ef4444";
                  const ay = node.y - node.r - 7;
                  const arrowPts = up
                    ? `${node.x - 5},${ay + 4} ${node.x + 5},${ay + 4} ${node.x},${ay - 4}`
                    : `${node.x - 5},${ay - 4} ${node.x + 5},${ay - 4} ${node.x},${ay + 4}`;
                  return (
                    <g pointerEvents="none">
                      <polygon
                        points={arrowPts}
                        fill={arrowColor}
                        stroke="#05060f"
                        strokeWidth="1"
                        strokeLinejoin="round"
                      />
                    </g>
                  );
                })()}
                {isActive && (
                  <g transform={`translate(${Math.min(W - 154, node.x + node.r + 12)}, ${Math.max(24, node.y - 18)})`} pointerEvents="none">
                    <rect
                      x="0"
                      y="0"
                      width="142"
                      height="38"
                      rx="10"
                      fill="rgba(12, 14, 28, 0.94)"
                      stroke={pal.rim}
                      strokeWidth="1"
                    />
                    <text x="10" y="16" fill="#ffffff" fontSize="11.5" fontWeight="700">
                      {node.label.length > 16 ? `${node.label.slice(0, 15)}…` : node.label}
                    </text>
                    <text x="10" y="30" fill="#94a3b8" fontSize="10" fontWeight="500">
                      {node.subLabel
                        ? `${node.subLabel} · IBC`
                        : `${degreeOf(node.id, graph.links)} ${lang === "it" ? "canali" : "links"} · ${node.ibcCount} IBC`}
                    </text>
                  </g>
                )}
                </g>
              </g>
            );
          })}
          </g>
        </svg>
        {bottomOverlay}
      </div>

      {/* Single Unified Right Sidebar: ALL Chains + Registry Search */}
      <aside className="bm-sidebar">
        <div className="bm-sidebar-head">
          <h2>{t(lang, "mapList")}</h2>
          <div className="bm-sidebar-head-actions">
            <button
              type="button"
              className="bm-select-all-btn"
              onClick={onSelectDefaults}
              title={moreChains.length > 0
                ? (lang === "it" ? "Carica e attiva tutte le chain" : "Load and select all chains")
                : (lang === "it" ? "Ripristina chain predefinite" : "Reset to default chains")}
            >
              {moreChains.length === 0 && selected.length >= chains.length
                ? (lang === "it" ? "Predefinite" : "Defaults")
                : (lang === "it" ? "Attiva tutte" : "Select all")}
            </button>
            <span className="bm-sidebar-count">{unifiedRows.length}</span>
          </div>
        </div>

        <div className="bm-sidebar-search">
          <input
            value={query}
            placeholder={t(lang, "chainSearch")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>

        <div className="bm-sidebar-filters">
          <button
            type="button"
            className={filterMode === "all" ? "on" : ""}
            onClick={() => setFilterMode("all")}
          >
            {lang === "it" ? "Tutte" : "All"}
          </button>
          <button
            type="button"
            className={`${filterMode === "selected" ? "on" : ""} ${selected.length > 0 ? "pulse-green" : ""}`.trim()}
            onClick={() => setFilterMode("selected")}
          >
            {lang === "it" ? "Selezionate" : "Selected"} ({selected.length})
          </button>
        </div>

        <ol className="bm-chain-list">
          {pagedRows.map((row, idx) => (
            <li key={row.name} className={row.name === focusId ? "focused" : ""}>
              <button
                type="button"
                className={`bm-check ${row.active ? "on" : ""}`}
                title={row.active ? (lang === "it" ? "Disattiva chain" : "Disable chain") : (lang === "it" ? "Attiva chain" : "Enable chain")}
                onClick={(e) => {
                  e.stopPropagation();
                  if (row.loaded) onToggle(row.name);
                  else onAdd(row.name);
                }}
              >
                {row.active ? "✓" : "+"}
              </button>
              <button
                type="button"
                className="bm-chain-row-btn"
                onClick={() => {
                  if (!row.loaded) {
                    onAdd(row.name);
                  } else if (!row.active) {
                    onToggle(row.name);
                  }
                  setPicked(row.name);
                  setModalId(row.name);
                }}
              >
                <em>#{(safeChainPage - 1) * PAGE_SIZE + idx + 1}</em>
                {row.image && !broken[row.name] ? (
                  <img
                    src={row.image}
                    alt=""
                    onError={() => setBroken((prev) => ({ ...prev, [row.name]: true }))}
                  />
                ) : (
                  <span className="bm-row-monogram">{row.prettyName.slice(0, 1)}</span>
                )}
                <strong>{row.prettyName}</strong>
                {row.active ? (
                  <b className="bm-row-val">
                    {row.ibcCount > 0
                      ? `${row.ibcCount} IBC`
                      : row.nativeCount > 0
                        ? `${row.nativeCount} bal`
                        : row.skipped
                          ? "Skip"
                          : row.degree}
                  </b>
                ) : (
                  <span className="bm-row-add">{row.loaded ? "Off" : "+ Add"}</span>
                )}
              </button>
            </li>
          ))}
        </ol>
        {totalChainPages > 1 && (
          <div className="bm-sidebar-pager">
            <button
              type="button"
              disabled={safeChainPage <= 1}
              onClick={() => setChainPage((p) => Math.max(1, p - 1))}
              aria-label="Previous chains page"
            >
              ‹
            </button>
            <span>
              {safeChainPage} / {totalChainPages}
            </span>
            <button
              type="button"
              disabled={safeChainPage >= totalChainPages}
              onClick={() => setChainPage((p) => Math.min(totalChainPages, p + 1))}
              aria-label="Next chains page"
            >
              ›
            </button>
          </div>
        )}
      </aside>
    </section>
  );
}

function degreeOf(id: string, links: GLink[]) {
  return links.reduce((sum, link) => sum + (link.a === id || link.b === id ? 1 : 0), 0);
}

function hashIdx(id: string) {
  let hue = 0;
  for (const char of id) hue = (hue * 33 + char.charCodeAt(0)) >>> 0;
  return hue % PALETTE.length;
}
