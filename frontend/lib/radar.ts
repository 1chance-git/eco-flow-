// Pure model + geometry for the Stock-and-Flow Radar (no React). Every value comes from the API
// payloads; this module only aggregates (sums of persisted ledger pipes) and lays them out.
import type { FlowPipe, Flows, StockChange } from "./types";

export type NodeId = "federal_reserve" | "us_treasury" | "commercial_banks" | "households_nonfinancial_firms" | "foreign_sector" | "residual";

export const toNode = (sector: string): NodeId =>
  sector === "residual_sector" || sector === "unallocated" ? "residual" : (sector as NodeId);

// ---- channels: ledger pipes grouped into readable money channels (sums only, no estimation) -----
export interface ChannelDef {
  id: string;
  label: string;
  categories: string[];
  color: string;
  role: "injection" | "drain" | "financing" | "leakage" | "remittance";
}
export const CHANNELS: ChannelDef[] = [
  { id: "taxes", label: "Tax receipts", categories: ["tax_receipts"], color: "#F59E0B", role: "drain" },
  { id: "transfers", label: "Benefits & tax refunds", categories: ["social_benefits", "tax_refunds"], color: "#10B981", role: "injection" },
  { id: "spending", label: "Spending & interest (counterparty unidentified)", categories: ["other_government_cash", "interest"], color: "#34D399", role: "injection" },
  { id: "financing", label: "Net Treasury debt financing", categories: ["debt_financing"], color: "#06B6D4", role: "financing" },
  { id: "remittance", label: "Fed remittance to Treasury", categories: ["fed_remittance"], color: "#67E8F9", role: "remittance" },
  { id: "trade", label: "Net imports (leakage)", categories: ["exports", "imports"], color: "#F43F5E", role: "leakage" },
];

export const STOCK_COLORS: Record<string, string> = {
  WALCL: "#22D3EE",
  WRESBAL: "#7DD3FC",
  DTS_TGA_CLOSE: "#FBBF24",
  RRPONTSYD: "#94A3B8",
  TOTBKCR: "#4ADE80",
};

export type Edge =
  | { kind: "channel"; key: string; from: NodeId; to: NodeId; value: number; color: string; label: string; channel: ChannelDef; pipes: FlowPipe[] }
  | { kind: "stock"; key: string; from: NodeId; to: NodeId; value: number; color: string; label: string; change: StockChange };

export function buildEdges(flows: Flows, showStock: boolean): Edge[] {
  const edges: Edge[] = [];
  for (const ch of CHANNELS) {
    // net per node pair, signed relative to the sorted pair
    const pairs = new Map<string, { a: NodeId; b: NodeId; net: number; pipes: FlowPipe[] }>();
    for (const p of flows.pipes) {
      if (!ch.categories.includes(p.category)) continue;
      const f = toNode(p.from);
      const t = toNode(p.to);
      if (f === t) continue;
      const [a, b] = [f, t].sort() as [NodeId, NodeId];
      const k = `${a}|${b}`;
      const e = pairs.get(k) ?? { a, b, net: 0, pipes: [] };
      e.net += (f === a ? 1 : -1) * p.annualized_trillions_per_year;
      e.pipes.push(p);
      pairs.set(k, e);
    }
    for (const e of pairs.values()) {
      if (!(Math.abs(e.net) > 0)) continue;
      edges.push({
        kind: "channel", key: `ch:${ch.id}:${e.a}-${e.b}`, from: e.net > 0 ? e.a : e.b, to: e.net > 0 ? e.b : e.a,
        value: Math.abs(e.net), color: ch.color, label: ch.label, channel: ch, pipes: e.pipes,
      });
    }
  }
  if (showStock) {
    for (const c of flows.stock_changes) {
      const v = c.annualized_trillions_per_year;
      if (v === null || !Number.isFinite(v) || v === 0) continue;
      const from = toNode(v > 0 ? c.from : c.to);
      const to = toNode(v > 0 ? c.to : c.from);
      if (from === to) continue;
      edges.push({ kind: "stock", key: `st:${c.series_id}`, from, to, value: Math.abs(v), color: STOCK_COLORS[c.series_id] ?? "#94A3B8", label: c.label, change: c });
    }
  }
  return edges;
}

// ---- layouts ----------------------------------------------------------------------------------------
/** Anything the layout engine can route: the macro channels and the company radar both use it. */
export interface GraphEdge {
  key: string;
  from: string;
  to: string;
  value: number;
}

export interface Layout<K extends string = NodeId> {
  name: "wide" | "tall";
  w: number;
  h: number;
  node: Record<K, { x: number; y: number; w: number; h: number }>;
  pipeScale: number;
  badgeH: number;
  badgeFont: number;
  spacing: number;
}

const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

export const WIDE: Layout = {
  name: "wide", w: 1000, h: 680, pipeScale: 1, badgeH: 20, badgeFont: 11.5, spacing: 54,
  node: {
    federal_reserve: box(170, 90, 250, 128),
    us_treasury: box(830, 90, 250, 128),
    commercial_banks: box(500, 318, 250, 118),
    households_nonfinancial_firms: box(170, 512, 250, 128),
    foreign_sector: box(830, 512, 250, 128),
    residual: box(500, 628, 260, 76),
  },
};

// "Treasury axis": Commercial Banks stays at the centre and US Treasury sits directly above or below
// it; every other card keeps a fixed station so only the Treasury card moves between the two.
const AXIS_SIDES = {
  federal_reserve: box(150, 140, 250, 128),
  foreign_sector: box(850, 140, 250, 128),
  households_nonfinancial_firms: box(150, 452, 250, 128),
  residual: box(850, 470, 260, 76),
  commercial_banks: box(500, 322, 250, 118),
};
export const AXIS_ABOVE: Layout = {
  name: "wide", w: 1000, h: 680, pipeScale: 1, badgeH: 20, badgeFont: 11.5, spacing: 54,
  node: { ...AXIS_SIDES, us_treasury: box(500, 98, 250, 128) },
};
export const AXIS_BELOW: Layout = {
  name: "wide", w: 1000, h: 680, pipeScale: 1, badgeH: 20, badgeFont: 11.5, spacing: 54,
  node: { ...AXIS_SIDES, us_treasury: box(500, 590, 250, 128) },
};

/** Linear interpolation between two layouts on the same canvas (used for animated layout changes). */
export function lerpLayout<K extends string>(a: Layout<K>, b: Layout<K>, t: number): Layout<K> {
  const mix = (x: number, y: number) => x + (y - x) * t;
  const node = {} as Layout<K>["node"];
  for (const k of Object.keys(b.node) as K[]) {
    const p = a.node[k] ?? b.node[k];
    const q = b.node[k];
    node[k] = { x: mix(p.x, q.x), y: mix(p.y, q.y), w: mix(p.w, q.w), h: mix(p.h, q.h) };
  }
  return { ...b, node };
}

// Portrait topology for phones: Unallocated/Residual sits beside the banks so every channel has a
// corridor; the middle row leaves a central gap for the Treasury <-> households diagonals.
export const TALL: Layout = {
  name: "tall", w: 400, h: 700, pipeScale: 0.62, badgeH: 19, badgeFont: 11.5, spacing: 34,
  node: {
    federal_reserve: box(100, 62, 184, 108),
    us_treasury: box(300, 62, 184, 108),
    commercial_banks: box(88, 336, 164, 104),
    residual: box(312, 336, 164, 104),
    households_nonfinancial_firms: box(100, 630, 184, 108),
    foreign_sector: box(300, 630, 184, 108),
  },
};

// ---- geometry ----------------------------------------------------------------------------------------
type Pt = { x: number; y: number };
const qAt = (a: Pt, c: Pt, b: Pt, t: number): Pt => ({
  x: (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * c.x + t * t * b.x,
  y: (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * c.y + t * t * b.y,
});
const qTan = (a: Pt, c: Pt, b: Pt, t: number): Pt => ({
  x: 2 * (1 - t) * (c.x - a.x) + 2 * t * (b.x - c.x),
  y: 2 * (1 - t) * (c.y - a.y) + 2 * t * (b.y - c.y),
});
interface Rect { x0: number; y0: number; x1: number; y1: number }
const rectOf = (n: { x: number; y: number; w: number; h: number }, pad = 0): Rect => ({
  x0: n.x - n.w / 2 - pad, y0: n.y - n.h / 2 - pad, x1: n.x + n.w / 2 + pad, y1: n.y + n.h / 2 + pad,
});
const inRect = (p: Pt, r: Rect) => p.x > r.x0 && p.x < r.x1 && p.y > r.y0 && p.y < r.y1;
const overlap = (a: Rect, b: Rect) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

/** Point where the ray from the node centre toward `toward` leaves the node rectangle (+gap). */
function exitPoint(n: { x: number; y: number; w: number; h: number }, toward: Pt, gap: number): Pt {
  const dx = toward.x - n.x;
  const dy = toward.y - n.y;
  const len = Math.hypot(dx, dy) || 1;
  const tx = dx === 0 ? Infinity : (n.w / 2) / Math.abs(dx);
  const ty = dy === 0 ? Infinity : (n.h / 2) / Math.abs(dy);
  const t = Math.min(tx, ty);
  return { x: n.x + dx * t + (dx / len) * gap, y: n.y + dy * t + (dy / len) * gap };
}

export interface PlacedEdge<E extends GraphEdge = Edge> {
  edge: E;
  d: string;
  width: number;
  duration: number;
  badge: { x: number; y: number; w: number; h: number; text: string };
}

export function badgeText(e: Edge): string {
  const v = e.value;
  const s = v >= 0.1 ? `$${v.toFixed(2)}T` : `$${(v * 1000).toFixed(v < 0.001 ? 2 : 1)}B`;
  return e.kind === "stock" ? `Δ ${s}/yr` : `${s}/yr`;
}

export function placeEdges<E extends GraphEdge>(edges: E[], L: Layout<string>, label: (e: E) => string): PlacedEdge<E>[] {
  const vmax = Math.max(1e-9, ...edges.map((e) => e.value));
  const nodeRects = Object.fromEntries(Object.entries(L.node).map(([k, n]) => [k, rectOf(n, 8)])) as Record<string, Rect>;
  const groups = new Map<string, E[]>();
  for (const e of edges) {
    const k = [e.from, e.to].sort().join("|");
    groups.set(k, [...(groups.get(k) ?? []), e]);
  }
  const inFrame = (p: Pt) => p.x > 10 && p.x < L.w - 10 && p.y > 10 && p.y < L.h - 10;
  // curvature offsets per edge: symmetric fan-out, then shifted as a group until no curve
  // crosses a third node's rectangle
  const offsets = new Map<string, number>();
  for (const [k, g] of groups) {
    const [ia, ib] = k.split("|") as [string, string];
    const A = L.node[ia];
    const B = L.node[ib];
    const others = Object.keys(L.node).filter((n) => n !== ia && n !== ib).map((n) => nodeRects[n]);
    const len = Math.hypot(B.x - A.x, B.y - A.y) || 1;
    const nx = -(B.y - A.y) / len;
    const ny = (B.x - A.x) / len;
    const base = g.map((_, i) => (i - (g.length - 1) / 2) * L.spacing);
    const shifts = [0, 40, -40, 80, -80, 120, -120, 170, -170, 220, -220, 280, -280];
    let chosen = 0;
    for (const sh of shifts) {
      const ok = base.every((b) => {
        const c = { x: (A.x + B.x) / 2 + nx * (b + sh) * 2, y: (A.y + B.y) / 2 + ny * (b + sh) * 2 };
        for (let t = 0.06; t <= 0.94; t += 0.04) {
          const p = qAt(A, c, B, t);
          if (others.some((r) => inRect(p, r)) || !inFrame(p)) return false;
        }
        return true;
      });
      if (ok) {
        chosen = sh;
        break;
      }
    }
    g.sort((a, b) => b.value - a.value).forEach((e, i) => offsets.set(e.key, base[i] + chosen));
  }

  const placedBadges: Rect[] = [];
  const out: PlacedEdge<E>[] = [];
  const bounds: Rect = { x0: 4, y0: 4, x1: L.w - 4, y1: L.h - 4 };
  for (const e of [...edges].sort((a, b) => b.value - a.value)) {
    const A = L.node[e.from];
    const B = L.node[e.to];
    const [ka, kb] = [e.from, e.to].sort();
    const P = L.node[ka];
    const Q = L.node[kb];
    const len = Math.hypot(Q.x - P.x, Q.y - P.y) || 1;
    const nx = -(Q.y - P.y) / len;
    const ny = (Q.x - P.x) / len;
    const others = Object.keys(L.node).filter((n) => n !== e.from && n !== e.to).map((n) => nodeRects[n]);
    const baseOff = (offsets.get(e.key) ?? 0) * 2;
    const rel = Math.sqrt(e.value / vmax);
    const width = Math.max(1.6, (2 + 12 * rel) * L.pipeScale);
    const duration = Math.max(0.9, 4.6 - 3.6 * rel);
    const text = label(e);
    const bw = text.length * L.badgeFont * 0.62 + 16;
    const bh = L.badgeH;
    const geom = (off: number) => {
      const c = { x: (P.x + Q.x) / 2 + nx * off, y: (P.y + Q.y) / 2 + ny * off };
      return { c, a: exitPoint(A, c, 6), b: exitPoint(B, c, 12) };
    };
    const clearOfOthers = (g: ReturnType<typeof geom>) => {
      for (let t = 0.06; t <= 0.94; t += 0.04) {
        const p = qAt(g.a, g.c, g.b, t);
        if (others.some((r) => inRect(p, r)) || !inFrame(p)) return false;
      }
      return true;
    };
    const findBadge = (g: ReturnType<typeof geom>) => {
      for (const t of [0.5, 0.42, 0.58, 0.34, 0.66, 0.27, 0.73, 0.2, 0.8]) {
        const p = qAt(g.a, g.c, g.b, t);
        const tan = qTan(g.a, g.c, g.b, t);
        const tl = Math.hypot(tan.x, tan.y) || 1;
        const px = -tan.y / tl;
        const py = tan.x / tl;
        for (const s of [0, 16, -16, 30, -30, 46, -46, 62, -62]) {
          const x = p.x + px * s;
          const y = p.y + py * s;
          const r = { x0: x - bw / 2, y0: y - bh / 2, x1: x + bw / 2, y1: y + bh / 2 };
          if (r.x0 < bounds.x0 || r.y0 < bounds.y0 || r.x1 > bounds.x1 || r.y1 > bounds.y1) continue;
          if (Object.values(nodeRects).some((n) => overlap(r, n))) continue;
          if (placedBadges.some((o) => overlap(r, { x0: o.x0 - 3, y0: o.y0 - 3, x1: o.x1 + 3, y1: o.y1 + 3 }))) continue;
          return { pos: { x, y }, rect: r };
        }
      }
      return null;
    };
    // Try the planned curve first; if its badge has nowhere clear to sit (narrow phone layout),
    // bow this one pipe further out -- only to curves that still clear every third node.
    let g = geom(baseOff);
    let found = findBadge(g);
    if (!found) {
      for (const extra of [36, -36, 72, -72, 108, -108, 150, -150, 200, -200]) {
        const cand = geom(baseOff + extra);
        if (!clearOfOthers(cand)) continue;
        const f = findBadge(cand);
        if (f) {
          g = cand;
          found = f;
          break;
        }
      }
    }
    const { a, b, c } = g;
    const pos = found ? found.pos : qAt(a, c, b, 0.5);
    placedBadges.push(found ? found.rect : { x0: pos.x - bw / 2, y0: pos.y - bh / 2, x1: pos.x + bw / 2, y1: pos.y + bh / 2 });
    out.push({ edge: e, d: `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${c.x.toFixed(1)} ${c.y.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`, width, duration, badge: { x: pos.x, y: pos.y, w: bw, h: bh, text } });
  }
  return out;
}
