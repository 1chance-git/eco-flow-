"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { coverageLabel, fmtPct, fmtSide, fmtT, humanize, isNum, sectorLabel, shortDate } from "@/lib/format";
import { floorGeometry } from "@/lib/holoFloor";
import { AXIS_ABOVE, AXIS_BELOW, badgeText, buildEdges, CHANNELS, type Edge, type Layout, lerpLayout, type NodeId, placeEdges, STOCK_COLORS, TALL, WIDE } from "@/lib/radar";
import type { BalanceSheets, Flows, Gauges, Overview, SectorSheet } from "@/lib/types";
import { useMedia } from "@/lib/useMedia";

import { InspectorSheet } from "./InspectorSheet";
import { ErrorBox, KV, Loading, QualityBadge, Signed } from "./ui";

// ---- node content (every number read from API payloads) -----------------------------------------
interface Row {
  label: string;
  short?: string; // phone layout label
  value: string;
  tone?: string;
}
interface NodeView {
  title: string;
  shortTitle?: string;
  accent: string;
  status: { text: string; tone: string };
  primary: Row;
  rows: Row[];
}

const tone = (v: number | null | undefined) => (!isNum(v) ? "#64748B" : v < 0 ? "#FB7185" : "#34D399");
const liab = (s: SectorSheet | undefined, inst: string) => {
  const li = s?.line_items.find((x) => x.instrument === inst);
  return li && isNum(li.amount_trillions) ? Math.abs(li.amount_trillions) : null; // liability magnitude, labelled as owed
};
const asset = (s: SectorSheet | undefined, inst: string) => s?.line_items.find((x) => x.instrument === inst)?.amount_trillions ?? null;

function statusOf(s: SectorSheet | undefined): NodeView["status"] {
  if (!s || s.quality_status === "awaiting_data") return { text: "AWAITING DATA", tone: "#94A3B8" };
  if (s.coverage !== "both_sides") return { text: s.coverage === "assets_only" ? "ASSETS ONLY" : "LIABS ONLY", tone: "#F59E0B" };
  return s.quality_status === "validated" ? { text: "VALIDATED", tone: "#34D399" } : { text: "PROVISIONAL", tone: "#F59E0B" };
}

/** Node rows that are flows/ratios rather than balance-sheet stocks, aligned to a quarter-end snapshot. */
export interface SnapshotAligned {
  date: string;
  budgetT12m: number | null;
  capexToGdp: number | null;
}

function nodeViews(sheets: BalanceSheets | null, flows: Flows, overview: Overview | null, gauges: Gauges | null,
  aligned: SnapshotAligned | null): Record<NodeId, NodeView> {
  const by = Object.fromEntries((sheets?.sectors ?? []).map((s) => [s.sector, s])) as Record<string, SectorSheet | undefined>;
  const kpi = Object.fromEntries((overview?.kpis ?? []).map((k) => [k.id, k]));
  const deficit = kpi["deficit_t12m"]?.value;
  // Latest snapshot: latest KPIs. Quarter-end snapshot: the same series at that quarter (never a later value).
  const balance = aligned ? aligned.budgetT12m : isNum(deficit) ? -deficit : null;
  const xray = gauges?.gauges.find((g) => g.gauge_id === "speculative_vs_productive_capital");
  const pas = xray?.components.find((c) => c.id === "ProductiveAllocation");
  const trade = flows.net_pairs.find((n) => n.category === "trade");
  const tradeSigned = trade ? (trade.net_to === "foreign_sector" ? trade.net_annualized_trillions_per_year : -trade.net_annualized_trillions_per_year) : null;
  const totalDts = flows.pipes.filter((p) => p.source === "TREASURY_DTS").reduce((a, p) => a + p.amount_period_trillions, 0);
  const unalloc = flows.pipes.filter((p) => p.source === "TREASURY_DTS" && p.counterparty_status === "unallocated").reduce((a, p) => a + p.amount_period_trillions, 0);
  const fed = by["federal_reserve"];
  const tsy = by["us_treasury"];
  const banks = by["commercial_banks"];
  const hnf = by["households_nonfinancial_firms"];
  const foreign = by["foreign_sector"];
  return {
    federal_reserve: {
      title: "Federal Reserve", accent: "#22D3EE", status: statusOf(fed),
      primary: { label: "Total assets", value: fmtT(fed?.assets_trillions), tone: "#E2E8F0" },
      rows: [
        { label: "Reserves owed", value: fmtT(liab(fed, "bank_reserves")) },
        { label: "TGA owed", value: fmtT(liab(fed, "treasury_general_account")) },
      ],
    },
    us_treasury: {
      title: "US Treasury", accent: "#F43F5E", status: statusOf(tsy),
      primary: { label: "Net fin. position", short: "Net position", value: fmtT(tsy?.net_financial_position_trillions, { signed: true }), tone: tone(tsy?.net_financial_position_trillions) },
      rows: [
        { label: "Budget bal. T12M", short: "Budget T12M", value: fmtT(balance, { signed: true, perYear: true }), tone: tone(balance) },
        { label: "Debt (GFDEBTN)", value: fmtT(liab(tsy, "treasury_securities")) },
      ],
    },
    commercial_banks: {
      title: "Commercial Banks", shortTitle: "Banks", accent: "#10B981", status: statusOf(banks),
      primary: { label: "Measured assets", short: "Assets", value: fmtT(banks?.assets_trillions), tone: "#E2E8F0" },
      rows: [
        { label: "Bank credit", value: fmtT(asset(banks, "bank_credit")) },
        { label: "Liabilities", value: fmtSide(banks?.liabilities_trillions), tone: "#64748B" },
      ],
    },
    households_nonfinancial_firms: {
      title: "Households & Firms", shortTitle: "Households & Firms", accent: "#F59E0B", status: statusOf(hnf),
      primary: {
        label: hnf?.net_financial_position_trillions !== null && hnf ? "Net fin. position" : "Measured debt",
        short: hnf?.net_financial_position_trillions !== null && hnf ? "Net position" : "Debt",
        value: fmtT(hnf?.net_financial_position_trillions ?? hnf?.measured_net_trillions, { signed: true }),
        tone: tone(hnf?.net_financial_position_trillions ?? hnf?.measured_net_trillions),
      },
      rows: [
        { label: "CapEx / GDP", ...(() => {
          const v = aligned ? aligned.capexToGdp : (pas?.value ?? null);
          return isNum(v) ? { value: fmtPct(v, 1), tone: "#34D399" } : { value: "Awaiting Data", tone: "#94A3B8" };
        })() },
        { label: "Fin. assets", value: fmtSide(hnf?.assets_trillions), tone: "#64748B" },
      ],
    },
    foreign_sector: {
      title: "Foreign Sector", accent: "#FB7185", status: statusOf(foreign),
      primary: { label: "Net imports (leakage)", short: "Net imports", value: tradeSigned === null ? "—" : fmtT(tradeSigned, { perYear: true }), tone: "#FB7185" },
      rows: [{ label: "IIP position", value: "Awaiting Data", tone: "#94A3B8" }],
    },
    residual: {
      title: "Unallocated / Residual", shortTitle: "Unallocated", accent: "#94A3B8", status: { text: "SUSPENSE", tone: "#94A3B8" },
      primary: { label: "DTS $ w/o counterparty", short: "Unattributed", value: totalDts > 0 ? fmtPct((unalloc / totalDts) * 100, 0) : "—", tone: "#CBD5E1" },
      rows: [],
    },
  };
}

// ---- SVG pieces -----------------------------------------------------------------------------------
function NodeCard({ id, L, v, selected, dim, onSelect }: {
  id: NodeId;
  L: Layout;
  v: NodeView;
  selected: boolean;
  dim: boolean;
  onSelect: (id: NodeId) => void;
}) {
  const n = L.node[id];
  const x0 = n.x - n.w / 2;
  const y0 = n.y - n.h / 2;
  const compact = L.name === "tall";
  const small = id === "residual";
  const pad = 12;
  const titleY = y0 + 20;
  const primLabelY = titleY + (small && !compact ? 18 : 20);
  const primY = primLabelY + (compact ? 23 : 26); // clears the label's descenders at the value's cap height
  const pillW = v.status.text.length * 5.6 + 10;
  const pillY = compact ? primLabelY : titleY; // phones: pill moves off the title row
  const title = compact && v.shortTitle ? v.shortTitle : v.title;
  return (
    <g
      role="button"
      tabIndex={0}
      aria-label={`${v.title}: ${v.primary.label} ${v.primary.value}`}
      data-node={id}
      className="cursor-pointer outline-none"
      opacity={dim ? 0.35 : 1}
      onClick={() => onSelect(id)}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onSelect(id))}
    >
      <rect x={x0 - 3} y={y0 - 3} width={n.w + 6} height={n.h + 6} rx="18" fill={v.accent} opacity={selected ? 0.28 : 0.1} filter="url(#glow)" />
      <rect x={x0} y={y0} width={n.w} height={n.h} rx="15" fill="#0D1424" fillOpacity="0.94" stroke={selected ? v.accent : "rgba(148,163,184,0.22)"} strokeWidth={selected ? 1.6 : 1} />
      <rect x={x0} y={y0 + 12} width="2" height={n.h - 24} rx="1" fill={v.accent} />
      <text x={x0 + pad} y={titleY} fill="#F1F5F9" fontSize={compact ? 12.5 : 13.5} fontWeight="600">{title}</text>
      {(!small || compact) && (
        <g>
          <rect x={x0 + n.w - pad - pillW} y={pillY - 11} width={pillW} height="15" rx="7.5" fill="none" stroke={v.status.tone} strokeOpacity="0.55" />
          <text x={x0 + n.w - pad - pillW / 2} y={pillY} textAnchor="middle" fill={v.status.tone} fontSize="8.5"
            fontFamily="var(--font-mono)" letterSpacing="0.06em">{v.status.text}</text>
        </g>
      )}
      <text x={x0 + pad} y={primLabelY} fill="#94A3B8" fontSize="10" fontFamily="var(--font-mono)" letterSpacing="0.04em">
        {(compact && v.primary.short ? v.primary.short : v.primary.label).toUpperCase()}
      </text>
      <text x={x0 + pad} y={primY} fill={v.primary.tone ?? "#F1F5F9"} fontSize={compact ? 19 : 22} fontWeight="600" fontFamily="var(--font-mono)">{v.primary.value}</text>
      {v.rows.slice(0, compact ? 1 : 2).map((r, i) => (
        <g key={r.label}>
          <text x={x0 + pad} y={primY + 18 + i * 15} fill="#64748B" fontSize="10.5" fontFamily="var(--font-mono)">{compact && r.short ? r.short : r.label}</text>
          <text x={x0 + n.w - pad} y={primY + 18 + i * 15} textAnchor="end" fill={r.tone ?? "#CBD5E1"} fontSize="10.5" fontFamily="var(--font-mono)">{r.value}</text>
        </g>
      ))}
    </g>
  );
}

type Sel = { type: "node"; id: NodeId } | { type: "edge"; edge: Edge } | null;
type Mode = "hub" | "portrait" | "axis";
type TsyPos = "above" | "below";

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/**
 * Animates node stations between two preset layouts on the same canvas. Cards never follow the
 * pointer: positions come only from presets, so pan / pinch gestures cannot move them. Returns the
 * layout to draw this frame and whether a transition is running (badges are re-placed at the end).
 */
function useAnimatedLayout(target: Layout): [Layout, boolean] {
  const [shown, setShown] = useState<Layout>(target);
  const [moving, setMoving] = useState(false);
  const current = useRef<Layout>(target);
  useEffect(() => {
    const from = current.current;
    if (from === target) return;
    const reduce = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce || from.w !== target.w || from.h !== target.h || from.name !== target.name) {
      current.current = target;
      setShown(target);
      setMoving(false);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    setMoving(true);
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / 650);
      const L = k >= 1 ? target : lerpLayout(from, target, ease(k));
      current.current = L;
      setShown(L);
      if (k < 1) raf = requestAnimationFrame(step);
      else setMoving(false);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return [shown, moving];
}

/** Decorative tilted US map under the network: same SVG world space, never receives pointer events. */
function HoloFloor({ w, h, compact }: { w: number; h: number; compact: boolean }) {
  const g = useMemo(() => floorGeometry(w, h, compact ? { span: 1.04, tilt: 50, centerY: 0.5, layers: 3, layerGap: 4 } : {}), [w, h, compact]);
  return (
    <g aria-hidden pointerEvents="none" data-holo-floor="" style={{ pointerEvents: "none" }}>
      <defs>
        <clipPath id="holoClip">
          <path d={g.outline} />
        </clipPath>
        <linearGradient id="holoEdge" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#22D3EE" />
          <stop offset="0.55" stopColor="#2DD4BF" />
          <stop offset="1" stopColor="#10B981" />
        </linearGradient>
        <filter id="holoGlow" x="-10%" y="-10%" width="120%" height="120%">
          <feGaussianBlur stdDeviation="4" />
        </filter>
      </defs>
      {g.depth
        .slice()
        .reverse()
        .map((d, i, arr) => (
          <path key={i} d={d} fill="#070d17" fillOpacity="0.7" stroke="#10B981" strokeWidth="1" strokeOpacity={0.05 + (0.12 * (i + 1)) / arr.length} />
        ))}
      <path d={g.outline} fill="#070d17" fillOpacity="0.94" />
      <g clipPath="url(#holoClip)">
        <path d={g.grid} fill="none" stroke="#22D3EE" strokeOpacity="0.075" strokeWidth="0.8" />
      </g>
      <path d={g.borders} fill="none" stroke="#22D3EE" strokeOpacity="0.16" strokeWidth="0.7" strokeLinejoin="round" />
      <path d={g.outline} fill="none" stroke="url(#holoEdge)" strokeWidth="6" strokeOpacity="0.32" filter="url(#holoGlow)" />
      <path d={g.outline} fill="none" stroke="url(#holoEdge)" strokeWidth="1.3" strokeOpacity="0.85" strokeLinejoin="round" />
    </g>
  );
}

export function StockFlowRadar({ flows, flowsError, sheets, sheetsError, overview, gauges, aligned = null }: {
  flows: Flows | null;
  flowsError: string | null;
  sheets: BalanceSheets | null;
  sheetsError: string | null;
  overview: Overview | null;
  gauges: Gauges | null;
  aligned?: SnapshotAligned | null;
}) {
  const wide = useMedia("(min-width: 768px)", true);
  // Preset layouts only (cards are never draggable): Hub & Spoke, Stacked (phones) and Treasury Axis
  // (US Treasury directly above or below Commercial Banks). Wide layouts pan/zoom on phones.
  const [mode, setMode] = useState<Mode>("hub");
  const [tsyPos, setTsyPos] = useState<TsyPos>("above");
  useEffect(() => {
    try {
      const saved = localStorage.getItem("radar-layout");
      if (saved === "hub" || saved === "portrait" || saved === "axis") setMode(saved);
      const pos = localStorage.getItem("radar-treasury");
      if (pos === "above" || pos === "below") setTsyPos(pos);
    } catch {
      /* storage unavailable: keep default */
    }
  }, []);
  const remember = (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* ignore */
    }
  };
  const chooseMode = (m: Mode) => {
    setMode(m);
    remember("radar-layout", m);
  };
  const chooseTsy = (p: TsyPos) => {
    setTsyPos(p);
    remember("radar-treasury", p);
  };
  const effMode: Mode = wide && mode === "portrait" ? "hub" : mode; // Stacked is a phone layout
  const hubOnPhone = !wide && effMode !== "portrait";
  const target = effMode === "axis" ? (tsyPos === "above" ? AXIS_ABOVE : AXIS_BELOW) : effMode === "portrait" ? TALL : WIDE;
  const [L, moving] = useAnimatedLayout(target);
  const ZOOMS = [820, 1000, 1240];
  const [zoom, setZoom] = useState(0);
  const zoomW = ZOOMS[zoom];
  const scroller = useRef<HTMLDivElement>(null);
  const centerFrac = useRef<number | null>(null); // keeps the view centred across zoom steps
  const [showStock, setShowStock] = useState(true);
  const [sel, setSel] = useState<Sel>(null);
  const close = useCallback(() => setSel(null), []);
  const edges = useMemo(() => (flows ? buildEdges(flows, showStock) : []), [flows, showStock]);
  const placed = useMemo(() => placeEdges(edges, L, badgeText), [edges, L]);
  const views = useMemo(() => (flows ? nodeViews(sheets, flows, overview, gauges, aligned) : null), [sheets, flows, overview, gauges, aligned]);
  const selNode = sel?.type === "node" ? sel.id : null;
  const selEdge = sel?.type === "edge" ? sel.edge.key : null;
  const related = (e: Edge) => (selNode ? e.from === selNode || e.to === selNode : selEdge ? e.key === selEdge : true);
  const hasData = !!(flows && views);

  // Centre the pannable hub view on Commercial Banks on load / mode switch, and keep the
  // current centre when zooming.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!hubOnPhone || !el || !hasData) return;
    const frac = centerFrac.current ?? WIDE.node.commercial_banks.x / WIDE.w;
    el.scrollLeft = Math.max(0, frac * zoomW - el.clientWidth / 2);
    centerFrac.current = null;
  }, [hubOnPhone, zoomW, hasData]);
  const stepZoom = (d: number) => {
    const el = scroller.current;
    if (el) centerFrac.current = (el.scrollLeft + el.clientWidth / 2) / zoomW;
    setZoom((z) => Math.max(0, Math.min(ZOOMS.length - 1, z + d)));
  };
  const recenter = () => {
    const el = scroller.current;
    if (el) el.scrollTo({ left: Math.max(0, (WIDE.node.commercial_banks.x / WIDE.w) * zoomW - el.clientWidth / 2), behavior: "smooth" });
  };

  return (
    <section aria-label="Stock-and-flow radar" className="glass relative overflow-hidden rounded-3xl">
      <div className="flex flex-wrap items-end justify-between gap-2 border-b border-line px-4 py-3 sm:px-5">
        <div className="min-w-0">
          <h2 className="eyebrow text-cyan-300/90">Stock-and-flow radar</h2>
          <p className="mt-0.5 text-[12px] text-slate-400">
            Annualized sector flows ($T/yr){flows ? ` · DTS ${flows.coverage[0]?.period_start ?? ""} → ${flows.coverage[0]?.period_end ?? ""}` : ""}
            {sheets?.snapshot_date ? ` · balance sheets ${sheets.snapshot_date}` : ""}
            {aligned ? ` · node budget & CapEx rows at ${aligned.date.slice(0, 7)} quarter` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="radiogroup" aria-label="Radar layout" className="flex overflow-hidden rounded-full border border-line bg-panel/80 p-0.5">
              {(
                [
                  ["hub", "Hub & Spoke"],
                  ...(wide ? [] : [["portrait", "Stacked"]]),
                  ["axis", "Treasury Axis"],
                ] as [Mode, string][]
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={effMode === k}
                  onClick={() => chooseMode(k)}
                  className={`rounded-full px-3 py-1 font-mono text-[10.5px] tracking-wide transition-colors ${
                    effMode === k ? "bg-cyan-400 text-ink" : "text-slate-400 hover:text-slate-100"
                  }`}
                >
                  {label}
                </button>
              ))}
          </div>
          {effMode === "axis" && (
            <div role="radiogroup" aria-label="US Treasury position" className="flex overflow-hidden rounded-full border border-line bg-panel/80 p-0.5">
              {(
                [
                  ["above", "▲ Treasury above"],
                  ["below", "▼ below"],
                ] as [TsyPos, string][]
              ).map(([k, label]) => (
                <button key={k} type="button" role="radio" aria-checked={tsyPos === k} onClick={() => chooseTsy(k)} disabled={moving}
                  className={`rounded-full px-3 py-1 font-mono text-[10.5px] tracking-wide transition-colors ${
                    tsyPos === k ? "bg-rose-400 text-ink" : "text-slate-400 hover:text-slate-100"
                  }`}>
                  {label}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={() => setShowStock((v) => !v)}
            aria-pressed={showStock}
            className={`rounded-full border px-3 py-1 font-mono text-[10.5px] tracking-wide ${showStock ? "border-cyan-500/50 text-cyan-300" : "border-line text-slate-500"}`}
          >
            {showStock ? "◉" : "○"} Stock-change channels
          </button>
        </div>
      </div>
      {flowsError && <div className="p-4"><ErrorBox error={flowsError} /></div>}
      {sheetsError && <div className="p-4"><ErrorBox error={sheetsError} /></div>}
      {!flows && !flowsError && <div className="p-6"><Loading label="Loading sector flows" /></div>}
      {flows && views && (
        <div className="px-1 pb-2 sm:px-3">
          <div
            ref={scroller}
            data-radar-scroller={hubOnPhone ? "hub" : undefined}
            className={hubOnPhone ? "touch-pan-x touch-pan-y touch-pinch-zoom overflow-x-auto overflow-y-hidden overscroll-x-contain rounded-2xl [scrollbar-width:thin]" : ""}
          >
          <svg viewBox={`0 0 ${L.w} ${L.h}`} className={hubOnPhone ? "block h-auto max-w-none" : "mx-auto block h-auto w-full"}
            style={hubOnPhone ? { width: zoomW } : { maxHeight: wide ? 720 : undefined }} role="img"
            aria-label="Animated network of money flows between the Federal Reserve, Treasury, banks, households and firms, and the foreign sector">
            <defs>
              <filter id="glow" x="-30%" y="-30%" width="160%" height="160%">
                <feGaussianBlur stdDeviation="9" />
              </filter>
              <radialGradient id="sweepGrad" cx="0" cy="0" r="1">
                <stop offset="0" stopColor="#06B6D4" stopOpacity="0.16" />
                <stop offset="1" stopColor="#06B6D4" stopOpacity="0" />
              </radialGradient>
              {placed.map(({ edge }) => (
                <marker key={edge.key} id={`arrow-${edge.key.replace(/[^a-z0-9]/gi, "")}`} viewBox="0 0 10 10" refX="6" refY="5"
                  markerUnits="userSpaceOnUse" markerWidth={wide ? 13 : 11} markerHeight={wide ? 13 : 11} orient="auto-start-reverse">
                  <path d="M0,0 L10,5 L0,10 z" fill={edge.color} />
                </marker>
              ))}
            </defs>
            {/* holographic US floor stage (decorative, pointer-events none, same world space) */}
            <HoloFloor w={L.w} h={L.h} compact={L.name === "tall"} />
            {/* range rings + slow sweep around the banking core */}
            <g aria-hidden opacity="0.6">
              {[0.18, 0.32, 0.46].map((r) => (
                <circle key={r} cx={L.node.commercial_banks.x} cy={L.node.commercial_banks.y} r={Math.min(L.w, L.h) * r} fill="none" stroke="rgba(148,163,184,0.07)" strokeDasharray="2 6" />
              ))}
              <path className="radar-sweep" d={`M ${L.node.commercial_banks.x} ${L.node.commercial_banks.y} L ${L.node.commercial_banks.x + Math.min(L.w, L.h) * 0.46} ${L.node.commercial_banks.y} A ${Math.min(L.w, L.h) * 0.46} ${Math.min(L.w, L.h) * 0.46} 0 0 0 ${L.node.commercial_banks.x + Math.min(L.w, L.h) * 0.46 * Math.cos(-0.55)} ${L.node.commercial_banks.y + Math.min(L.w, L.h) * 0.46 * Math.sin(-0.55)} Z`} fill="url(#sweepGrad)" style={{ transformOrigin: `${L.node.commercial_banks.x}px ${L.node.commercial_banks.y}px`, transformBox: "view-box" }} />
            </g>
            {/* pipes */}
            {placed.map(({ edge, d, width, duration }) => {
              const on = related(edge);
              const mid = `arrow-${edge.key.replace(/[^a-z0-9]/gi, "")}`;
              return (
                <g key={edge.key} opacity={sel && !on ? 0.12 : 1} className="cursor-pointer" onClick={() => setSel({ type: "edge", edge })} data-edge={edge.key}>
                  <path d={d} fill="none" stroke={edge.color} strokeOpacity="0.1" strokeWidth={width + 10} strokeLinecap="round" />
                  <path d={d} fill="none" stroke={edge.color} strokeOpacity={edge.kind === "stock" ? 0.45 : 0.32} strokeWidth={width}
                    strokeLinecap="round" strokeDasharray={edge.kind === "stock" ? "6 7" : undefined} markerEnd={`url(#${mid})`} />
                  <path d={d} fill="none" stroke={edge.kind === "stock" ? edge.color : "#E6FFFB"} strokeOpacity={edge.kind === "stock" ? 0.9 : 0.85}
                    strokeWidth={Math.max(1.4, width * 0.42)} strokeLinecap="round" strokeDasharray={edge.kind === "stock" ? "1.5 22.5" : "2 22"}
                    className="pipe-particles" style={{ ["--dur" as string]: `${duration.toFixed(2)}s` }} />
                  <path d={d} fill="none" stroke="transparent" strokeWidth={Math.max(18, width + 12)} />
                </g>
              );
            })}
            {/* nodes */}
            {(Object.keys(L.node) as NodeId[]).map((id) => (
              <NodeCard key={id} id={id} L={L} v={views[id]} selected={selNode === id}
                dim={!!sel && !(selNode === id || (sel.type === "edge" && (sel.edge.from === id || sel.edge.to === id)))}
                onSelect={(n) => setSel({ type: "node", id: n })} />
            ))}
            {/* value badges last, so they sit above pipes */}
            {placed.map(({ edge, badge }) => (
              <g key={`b-${edge.key}`} opacity={moving ? 0 : sel && !related(edge) ? 0.15 : 1} className="cursor-pointer transition-opacity duration-300" onClick={() => setSel({ type: "edge", edge })}
                data-badge={edge.key}>
                <rect x={badge.x - badge.w / 2} y={badge.y - badge.h / 2} width={badge.w} height={badge.h} rx={badge.h / 2}
                  fill="#090E1A" fillOpacity="0.95" stroke={edge.color} strokeWidth="1" strokeOpacity="0.75" strokeDasharray={edge.kind === "stock" ? "3 2" : undefined} />
                <text x={badge.x} y={badge.y + L.badgeFont * 0.36} textAnchor="middle" fill={edge.color} fontSize={L.badgeFont} fontFamily="var(--font-mono)" fontWeight="500">
                  {badge.text}
                </text>
              </g>
            ))}
          </svg>
          </div>
          {hubOnPhone && (
            <div className="flex items-center justify-between gap-2 px-2 pt-2">
              <span className="font-mono text-[10px] text-slate-500">Drag to pan · pinch or ± to zoom</span>
              <div className="flex items-center gap-1.5">
                {(
                  [
                    ["−", "Zoom out", () => stepZoom(-1), zoom === 0],
                    ["+", "Zoom in", () => stepZoom(1), zoom === ZOOMS.length - 1],
                    ["⌖", "Center on Commercial Banks", recenter, false],
                  ] as [string, string, () => void, boolean][]
                ).map(([g, label, fn, disabled]) => (
                  <button key={label} type="button" aria-label={label} title={label} onClick={fn} disabled={disabled}
                    className="grid h-8 w-8 place-items-center rounded-full border border-line bg-panel/80 font-mono text-[14px] text-slate-200 disabled:opacity-35">
                    {g}
                  </button>
                ))}
              </div>
            </div>
          )}
          <Legend showStock={showStock} />
        </div>
      )}
      {flows && (
        <InspectorSheet
          open={!!sel}
          onClose={close}
          title={sel?.type === "node" ? views?.[sel.id].title : sel?.type === "edge" ? sel.edge.label : ""}
          subtitle={
            sel?.type === "node"
              ? `Balance sheet ${sheets?.snapshot_date ?? "—"} (${sheets?.as_of === "latest" ? "latest" : "common quarter-end"})`
              : sel?.type === "edge"
                ? `${sectorLabel(sel.edge.from === "residual" ? "unallocated" : sel.edge.from)} → ${sectorLabel(sel.edge.to === "residual" ? "unallocated" : sel.edge.to)}`
                : undefined
          }
        >
          {sel?.type === "node" && <NodeDetail id={sel.id} flows={flows} sheets={sheets} />}
          {sel?.type === "edge" && <EdgeDetail edge={sel.edge} />}
        </InspectorSheet>
      )}
    </section>
  );
}

function Legend({ showStock }: { showStock: boolean }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1.5 px-3 pb-2 pt-1 text-[11px] text-slate-400 sm:px-4">
      {CHANNELS.map((c) => (
        <span key={c.id} className="inline-flex items-center gap-1.5">
          <span className="h-1.5 w-4 rounded-full" style={{ background: c.color }} />
          {c.label}
        </span>
      ))}
      {showStock &&
        (
          [
            ["Fed QE/QT ΔWALCL", STOCK_COLORS.WALCL],
            ["Bank credit ΔTOTBKCR", STOCK_COLORS.TOTBKCR],
            ["TGA settlement ΔTGA", STOCK_COLORS.DTS_TGA_CLOSE],
          ] as [string, string][]
        ).map(([l, c]) => (
          <span key={l} className="inline-flex items-center gap-1.5">
            <svg width="16" height="4" aria-hidden>
              <line x1="0" y1="2" x2="16" y2="2" stroke={c} strokeWidth="2.5" strokeDasharray="3 2" />
            </svg>
            {l}
          </span>
        ))}
      <span className="w-full text-[10.5px] text-slate-500">
        Width and particle speed scale with √($T/yr). Dashed channels are stock changes (include valuation), not ledger transactions. Tap any node or pipe to inspect.
      </span>
    </div>
  );
}

// ---- inspector content ---------------------------------------------------------------------------------
function EdgeDetail({ edge }: { edge: Edge }) {
  if (edge.kind === "stock") {
    const c = edge.change;
    return (
      <div className="space-y-1">
        <p className="mb-2 text-[11.5px] leading-relaxed text-slate-400">{c.explanation}</p>
        <KV k="Series" v={c.series_id} />
        <KV k="Start" v={`${shortDate(c.start_date)} · ${fmtT(c.start_value_trillions ?? null)}`} />
        <KV k="End" v={`${shortDate(c.end_date)} · ${fmtT(c.end_value_trillions ?? null)}`} />
        <KV k="Change" v={<Signed value={c.change_trillions}>{fmtT(c.change_trillions, { signed: true })}</Signed>} />
        <KV k="Annualized" v={<Signed value={c.annualized_trillions_per_year}>{fmtT(c.annualized_trillions_per_year, { signed: true, perYear: true })}</Signed>} />
        <KV k="Quality" v={<QualityBadge status={c.quality_status} />} />
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <div>
        <KV k="Net annualized" v={fmtT(edge.value, { perYear: true })} />
        <KV k="Channel role" v={edge.channel.role} />
        <KV k="Ledger pipes summed" v={edge.pipes.length} />
      </div>
      {edge.pipes.map((p) => (
        <div key={p.id} className="rounded-xl border border-line p-2.5">
          <div className="mb-1 font-mono text-[11px] text-slate-200">
            {sectorLabel(p.from)} → {sectorLabel(p.to)} · {p.category_label}
          </div>
          <KV k="Period actual" v={`${fmtT(p.amount_period_trillions)} (${p.period_start} → ${p.period_end})`} />
          <KV k="Annualized" v={fmtT(p.annualized_trillions_per_year, { perYear: true })} />
          <KV k="Transactions" v={p.n_transactions.toLocaleString()} />
          <KV k="Counterparty" v={<QualityBadge status={p.counterparty_status} />} />
          <KV k="Source" v={`${p.source} · ${p.instrument}`} />
          <div className="mt-1.5 text-[10.5px] text-slate-500">Top source line items</div>
          <ul className="font-mono text-[10.5px] text-slate-400">
            {p.top_source_references.slice(0, 5).map((r) => (
              <li key={r.reference} className="flex justify-between gap-2">
                <span className="min-w-0 truncate">{r.reference}</span>
                <span className="shrink-0 tabular-nums">{fmtT(r.amount_period_trillions)}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function NodeDetail({ id, flows, sheets }: { id: NodeId; flows: Flows; sheets: BalanceSheets | null }) {
  const ids = id === "residual" ? ["unallocated", "residual_sector"] : [id];
  const by = Object.fromEntries((sheets?.sectors ?? []).map((s) => [s.sector, s]));
  return (
    <div className="space-y-4">
      {ids.map((sid) => {
        const s = by[sid];
        const f = flows.sectors.find((x) => x.sector === sid);
        return (
          <div key={sid} className="space-y-1">
            {ids.length > 1 && <div className="font-semibold text-slate-200">{s?.label ?? sectorLabel(sid)}</div>}
            {s && (
              <>
                <KV k="Assets" v={fmtSide(s.assets_trillions)} />
                <KV k="Liabilities" v={fmtSide(s.liabilities_trillions)} />
                <KV
                  k="Net financial position (A − L)"
                  v={
                    isNum(s.net_financial_position_trillions) ? (
                      <Signed value={s.net_financial_position_trillions}>{fmtT(s.net_financial_position_trillions, { signed: true })}</Signed>
                    ) : (
                      <span className="text-slate-500">null · {coverageLabel(s.coverage)} measured</span>
                    )
                  }
                />
                {!isNum(s.net_financial_position_trillions) && isNum(s.measured_net_trillions) && (
                  <KV k={`Measured net (${coverageLabel(s.coverage)})`} v={<Signed value={s.measured_net_trillions}>{fmtT(s.measured_net_trillions, { signed: true })}</Signed>} />
                )}
                <KV k="Identity A = L + E" v={<QualityBadge status={s.reconciliation_status} />} />
                {s.missing_inputs.length > 0 && <KV k="Awaiting inputs" v={s.missing_inputs.map(humanize).join(", ")} />}
                {s.line_items.length > 0 && (
                  <table className="mt-2 w-full font-mono text-[10.5px]">
                    <thead className="text-slate-500">
                      <tr>
                        <th className="text-left font-normal">Line item (double entry)</th>
                        <th className="text-right font-normal">$T signed</th>
                        <th className="text-right font-normal">Source · observed</th>
                      </tr>
                    </thead>
                    <tbody>
                      {s.line_items.map((li) => (
                        <tr key={li.instrument} className="border-t border-line align-top" title={li.note}>
                          <td className="py-1 pr-2 text-slate-300">
                            {humanize(li.instrument)} <span className="text-slate-600">({li.side})</span>
                          </td>
                          <td className="py-1 text-right">
                            <Signed value={li.amount_trillions}>{fmtT(li.amount_trillions, { signed: true })}</Signed>
                          </td>
                          <td className="py-1 text-right text-slate-500">
                            {li.source}
                            {li.input?.observation_date && <div className="text-[9.5px] text-slate-600">{li.input.observation_date} · {li.input.age_days}d</div>}
                          </td>
                        </tr>
                      ))}
                      {s.balancing_item.map((b) => (
                        <tr key={b.instrument} className="border-t border-dashed border-line text-slate-500" title={b.note}>
                          <td className="py-1 italic">{humanize(b.instrument)} (derived)</td>
                          <td className="py-1 text-right">
                            {isNum(b.equity_value_trillions) ? <Signed value={b.equity_value_trillions}>{fmtT(b.equity_value_trillions, { signed: true })}</Signed> : "not data"}
                          </td>
                          <td className="py-1 text-right text-[9.5px]">{b.interpretation}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </>
            )}
            {f?.has_ledger_flows && (
              <div className="pt-2">
                <div className="eyebrow mb-1">Ledger flows, annualized</div>
                <KV k="Inflows" v={fmtT(f.inflow_annualized, { perYear: true })} />
                <KV k="Outflows" v={fmtT(f.outflow_annualized, { perYear: true })} />
                <KV k="Net" v={<Signed value={f.net_annualized}>{fmtT(f.net_annualized, { signed: true, perYear: true })}</Signed>} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
