"use client";

import { useMemo } from "react";

import { absentText, type CNodeId, type Flows, fmtUsd, type Measure, type Spoke, type SpokeId } from "@/lib/company";
import { type GraphEdge, type Layout, placeEdges } from "@/lib/radar";

const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

// Company in the middle; money in from customers (top centre), out to everyone else.
export const C_WIDE: Layout<CNodeId> = {
  name: "wide", w: 1000, h: 640, pipeScale: 1, badgeH: 20, badgeFont: 11.5, spacing: 54,
  node: {
    company: box(500, 320, 290, 156),
    suppliers: box(170, 92, 250, 112),
    customers: box(500, 92, 250, 112),
    government: box(830, 92, 250, 112),
    lenders: box(170, 548, 250, 112),
    shareholders: box(500, 548, 250, 112),
    capital: box(830, 548, 250, 112),
  },
};
export const C_TALL: Layout<CNodeId> = {
  name: "tall", w: 400, h: 760, pipeScale: 0.62, badgeH: 19, badgeFont: 11, spacing: 34,
  node: {
    company: box(200, 380, 236, 160),
    suppliers: box(70, 76, 122, 112),
    customers: box(200, 76, 122, 112),
    government: box(330, 76, 122, 112),
    lenders: box(70, 684, 122, 112),
    shareholders: box(200, 684, 122, 112),
    capital: box(330, 684, 122, 112),
  },
};

export interface CEdge extends GraphEdge {
  spoke: Spoke;
  missing: boolean;
}

export function companyEdges(spokes: Spoke[]): CEdge[] {
  return spokes.map((s) => {
    const val = s.measure.value;
    const missing = val === null || !Number.isFinite(val);
    // a negative outflow (e.g. a net tax refund) is drawn in the direction the money actually moved
    const inward = s.direction === "in" ? !missing && val! >= 0 : !missing && val! < 0;
    return {
      key: `sp-${s.id}`, from: inward ? s.id : "company", to: inward ? "company" : s.id,
      value: missing ? 0 : Math.abs(val!), spoke: s, missing,
    };
  });
}


const BASIS: Record<Measure["basis"], { text: string; tone: string }> = {
  reported: { text: "REPORTED", tone: "#34D399" },
  derived: { text: "DERIVED", tone: "#F59E0B" },
  not_reported: { text: "NOT REPORTED", tone: "#94A3B8" },
};

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export type CSel = { type: "node"; id: CNodeId } | { type: "edge"; id: SpokeId } | null;

export function CompanyGraph({ L, spokes, flows, name, ticker, fy, per = "yr", sel, onSelect }: {
  L: Layout<CNodeId>;
  spokes: Spoke[];
  flows: Flows;
  name: string;
  ticker: string;
  fy: string;
  per?: "yr" | "qtr";
  sel: CSel;
  onSelect: (s: CSel) => void;
}) {
  const edges = useMemo(() => companyEdges(spokes), [spokes]);
  const placed = useMemo(() => placeEdges(edges, L, (e: CEdge) => (e.missing ? absentText(e.spoke.measure) : `${fmtUsd(e.value)}/${per}`)), [edges, L, per]);
  const compact = L.name === "tall";
  const rev = flows.revenue.value;
  const selSpoke = sel?.type === "edge" ? sel.id : sel?.type === "node" && sel.id !== "company" ? sel.id : null;
  const dimEdge = (e: CEdge) => (selSpoke ? e.spoke.id !== selSpoke : false);
  const hub = L.node.company;

  return (
    <svg viewBox={`0 0 ${L.w} ${L.h}`} className="mx-auto block h-auto w-full" style={{ maxHeight: compact ? undefined : 680 }} role="img"
      aria-label={`Money flows between ${name} and its customers, suppliers, government, lenders, shareholders and capital assets, ${fy}`}>
      <defs>
        <filter id="cglow" x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="9" />
        </filter>
        <radialGradient id="cSweep" cx="0" cy="0" r="1">
          <stop offset="0" stopColor="#A78BFA" stopOpacity="0.16" />
          <stop offset="1" stopColor="#A78BFA" stopOpacity="0" />
        </radialGradient>
        {placed.map(({ edge }) => (
          <marker key={edge.key} id={`carrow-${edge.spoke.id}`} viewBox="0 0 10 10" refX="6" refY="5" markerUnits="userSpaceOnUse"
            markerWidth={compact ? 11 : 13} markerHeight={compact ? 11 : 13} orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill={edge.spoke.color} />
          </marker>
        ))}
      </defs>
      <g aria-hidden opacity="0.6">
        {[0.2, 0.34, 0.48].map((r) => (
          <circle key={r} cx={hub.x} cy={hub.y} r={Math.min(L.w, L.h) * r} fill="none" stroke="rgba(148,163,184,0.07)" strokeDasharray="2 6" />
        ))}
        <path className="radar-sweep" fill="url(#cSweep)"
          d={`M ${hub.x} ${hub.y} L ${hub.x + Math.min(L.w, L.h) * 0.48} ${hub.y} A ${Math.min(L.w, L.h) * 0.48} ${Math.min(L.w, L.h) * 0.48} 0 0 0 ${hub.x + Math.min(L.w, L.h) * 0.48 * Math.cos(-0.55)} ${hub.y + Math.min(L.w, L.h) * 0.48 * Math.sin(-0.55)} Z`}
          style={{ transformOrigin: `${hub.x}px ${hub.y}px`, transformBox: "view-box" }} />
      </g>

      {placed.map(({ edge, d, width, duration }) => (
        <g key={edge.key} opacity={dimEdge(edge) ? 0.12 : 1} className="cursor-pointer" data-edge={edge.spoke.id}
          onClick={() => onSelect({ type: "edge", id: edge.spoke.id })}>
          {edge.missing ? (
            <path d={d} fill="none" stroke="#64748B" strokeOpacity="0.55" strokeWidth="1.5" strokeDasharray="3 6" />
          ) : (
            <>
              <path d={d} fill="none" stroke={edge.spoke.color} strokeOpacity="0.1" strokeWidth={width + 10} strokeLinecap="round" />
              <path d={d} fill="none" stroke={edge.spoke.color} strokeOpacity="0.34" strokeWidth={width} strokeLinecap="round" markerEnd={`url(#carrow-${edge.spoke.id})`} />
              <path d={d} fill="none" stroke="#F5F3FF" strokeOpacity="0.85" strokeWidth={Math.max(1.4, width * 0.42)} strokeLinecap="round"
                strokeDasharray="2 22" className="pipe-particles" style={{ ["--dur" as string]: `${duration.toFixed(2)}s` }} />
            </>
          )}
          <path d={d} fill="none" stroke="transparent" strokeWidth={Math.max(18, width + 12)} />
        </g>
      ))}

      {/* hub */}
      <HubCard L={L} flows={flows} name={name} ticker={ticker} fy={fy} selected={sel?.type === "node" && sel.id === "company"}
        dim={!!selSpoke} onSelect={() => onSelect({ type: "node", id: "company" })} />
      {spokes.map((s) => (
        <SpokeCard key={s.id} L={L} s={s} rev={rev} selected={selSpoke === s.id} dim={!!selSpoke && selSpoke !== s.id}
          onSelect={() => onSelect({ type: "node", id: s.id })} />
      ))}

      {placed.map(({ edge, badge }) => (
        <g key={`b-${edge.key}`} opacity={dimEdge(edge) ? 0.15 : 1} className="cursor-pointer" data-badge={edge.spoke.id}
          onClick={() => onSelect({ type: "edge", id: edge.spoke.id })}>
          <rect x={badge.x - badge.w / 2} y={badge.y - badge.h / 2} width={badge.w} height={badge.h} rx={badge.h / 2} fill="#060A12" fillOpacity="0.92"
            stroke={edge.missing ? "#64748B" : edge.spoke.color} strokeOpacity="0.7" strokeDasharray={edge.missing ? "3 2" : undefined} />
          <text x={badge.x} y={badge.y + L.badgeFont * 0.36} textAnchor="middle" fill={edge.missing ? "#94A3B8" : edge.spoke.color}
            fontSize={L.badgeFont} fontFamily="var(--font-mono)" fontWeight="500">{badge.text}</text>
        </g>
      ))}
    </svg>
  );
}

function cardProps(onSelect: () => void, label: string, id: string) {
  return {
    role: "button" as const,
    tabIndex: 0,
    "aria-label": label,
    "data-node": id,
    className: "cursor-pointer outline-none",
    onClick: onSelect,
    onKeyDown: (e: React.KeyboardEvent) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onSelect()),
  };
}

function Frame({ x0, y0, w, h, accent, selected }: { x0: number; y0: number; w: number; h: number; accent: string; selected: boolean }) {
  return (
    <>
      <rect x={x0 - 3} y={y0 - 3} width={w + 6} height={h + 6} rx="18" fill={accent} opacity={selected ? 0.28 : 0.1} filter="url(#cglow)" />
      <rect x={x0} y={y0} width={w} height={h} rx="15" fill="#0D1424" fillOpacity="0.95" stroke={selected ? accent : "rgba(148,163,184,0.22)"} strokeWidth={selected ? 1.6 : 1} />
      <rect x={x0} y={y0 + 12} width="3" height={h - 24} rx="1.5" fill={accent} />
    </>
  );
}

function SpokeCard({ L, s, rev, selected, dim, onSelect }: { L: Layout<CNodeId>; s: Spoke; rev: number | null; selected: boolean; dim: boolean; onSelect: () => void }) {
  const n = L.node[s.id];
  const x0 = n.x - n.w / 2;
  const y0 = n.y - n.h / 2;
  const compact = L.name === "tall";
  const pad = compact ? 10 : 12;
  const b = BASIS[s.measure.basis];
  const val = s.measure.value;
  const share = val !== null && rev && rev > 0 && s.id !== "customers" ? `${((val / rev) * 100).toFixed(1)}% of revenue` : s.id === "customers" ? "money in" : "";
  const pillW = b.text.length * 5.4 + 10;
  return (
    <g {...cardProps(onSelect, `${s.title}: ${fmtUsd(val)}`, s.id)} opacity={dim ? 0.35 : 1}>
      <Frame x0={x0} y0={y0} w={n.w} h={n.h} accent={s.color} selected={selected} />
      <text x={x0 + pad} y={y0 + 21} fill="#F1F5F9" fontSize={compact ? 11.5 : 13.5} fontWeight="600">{compact ? s.short : clip(s.title, 31)}</text>
      <g>
        <rect x={compact ? x0 + pad : x0 + n.w - pad - pillW} y={compact ? y0 + 30 : y0 + 85} width={pillW} height="15" rx="7.5" fill="none" stroke={b.tone} strokeOpacity="0.55" />
        <text x={(compact ? x0 + pad : x0 + n.w - pad - pillW) + pillW / 2} y={compact ? y0 + 41 : y0 + 96} textAnchor="middle" fill={b.tone} fontSize="8.5"
          fontFamily="var(--font-mono)" letterSpacing="0.06em">{b.text}</text>
      </g>
      <text x={x0 + pad} y={y0 + (compact ? 70 : 58)} fill={val === null ? "#64748B" : s.color} fontSize={compact ? (val === null ? 11 : 17) : val === null ? (s.measure.note?.startsWith("Not Disclosed") ? 12 : 15) : 22}
        fontWeight="600" fontFamily="var(--font-mono)">{val === null ? absentText(s.measure) : fmtUsd(val)}</text>
      {!compact && <text x={x0 + pad} y={y0 + 78} fill="#94A3B8" fontSize="10.5" fontFamily="var(--font-mono)">{clip(s.measure.label, 34)}</text>}
      <text x={x0 + pad} y={y0 + (compact ? 90 : 96)} fill="#64748B" fontSize={compact ? 9.5 : 10.5} fontFamily="var(--font-mono)">{compact ? clip(share, 18) : share}</text>
    </g>
  );
}

function HubCard({ L, flows, name, ticker, fy, selected, dim, onSelect }: {
  L: Layout<CNodeId>; flows: Flows; name: string; ticker: string; fy: string; selected: boolean; dim: boolean; onSelect: () => void;
}) {
  const n = L.node.company;
  const x0 = n.x - n.w / 2;
  const y0 = n.y - n.h / 2;
  const compact = L.name === "tall";
  const pad = 14;
  const rows: [string, Measure][] = [
    ["Net income", flows.netIncome],
    ["Free cash flow", flows.fcf],
    ["Measured debt", flows.totalDebt],
  ];
  const cfo = flows.cfo.value;
  // all-caps names (common in SEC records) are ~20% wider than mixed case at the same size
  const caps = name.replace(/[^A-Za-z]/g, "").length > 0 && name === name.toUpperCase();
  const tag = compact ? ticker : `${ticker} · ${fy.replace("FY20", "FY")}`;
  return (
    <g {...cardProps(onSelect, `${name} ${fy}: cash from operations ${fmtUsd(cfo)}`, "company")} opacity={dim ? 0.55 : 1}>
      <Frame x0={x0} y0={y0} w={n.w} h={n.h} accent="#A78BFA" selected={selected} />
      <text x={x0 + pad} y={y0 + 22} fill="#F1F5F9" fontSize={compact ? 13 : 14.5} fontWeight="600">{clip(name, compact ? (caps ? 17 : 20) : Math.max(10, Math.floor((n.w - 2 * pad - tag.length * 6.9 - 14) / (caps ? 10.2 : 8.4))))}</text>
      <text x={x0 + n.w - pad} y={y0 + 22} textAnchor="end" fill="#A78BFA" fontSize="10.5" fontFamily="var(--font-mono)" letterSpacing="0.06em">{tag}</text>
      <text x={x0 + pad} y={y0 + 44} fill="#94A3B8" fontSize="10" fontFamily="var(--font-mono)" letterSpacing="0.04em">CASH FROM OPERATIONS</text>
      <text x={x0 + pad} y={y0 + 70} fill={cfo === null ? "#64748B" : cfo < 0 ? "#FB7185" : "#E2E8F0"} fontSize={compact ? 20 : 23} fontWeight="600" fontFamily="var(--font-mono)">
        {fmtUsd(cfo)}
      </text>
      {rows.map(([k, m], i) => (
        <g key={k}>
          <text x={x0 + pad} y={y0 + 94 + i * 18} fill="#64748B" fontSize="10.5" fontFamily="var(--font-mono)">{k}</text>
          <text x={x0 + n.w - pad} y={y0 + 94 + i * 18} textAnchor="end" fontSize="10.5" fontFamily="var(--font-mono)"
            fill={m.value === null ? "#64748B" : m.value < 0 ? "#FB7185" : "#CBD5E1"}>{fmtUsd(m.value)}{m.basis === "derived" ? "*" : ""}</text>
        </g>
      ))}
    </g>
  );
}
