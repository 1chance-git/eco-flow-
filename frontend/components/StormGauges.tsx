"use client";

import { useEffect, useState } from "react";

import { fmtNum, fmtOrdinal, fmtPct, fmtT, fmtUnitValue, humanize, isNum } from "@/lib/format";
import type { Gauge, Gauges } from "@/lib/types";

import { InfoTip } from "./guide/InfoTip";
import { ErrorBox, Loading, QualityBadge } from "./ui";

// Percentile bands exactly as BLOCK 01 classifies them (standardization.BANDS).
const ZONES = [
  { from: 0, to: 25, color: "#06B6D4", label: "Low" },
  { from: 25, to: 50, color: "#10B981", label: "Moderate-Low" },
  { from: 50, to: 75, color: "#F59E0B", label: "Elevated" },
  { from: 75, to: 90, color: "#FB7185", label: "High" },
  { from: 90, to: 100, color: "#F43F5E", label: "Extreme" },
];
const bandColor = (p: number | null | undefined) =>
  !isNum(p) ? "#64748B" : (ZONES.find((z) => p < z.to) ?? ZONES[ZONES.length - 1]).color;

const CX = 120;
const CY = 118;
const R = 92;
const polar = (pct: number, r = R) => {
  const a = Math.PI * (1 - pct / 100);
  return { x: CX + r * Math.cos(a), y: CY - r * Math.sin(a) };
};
const arcPath = (from: number, to: number, r = R) => {
  const a = polar(from, r);
  const b = polar(to, r);
  return `M ${a.x.toFixed(2)} ${a.y.toFixed(2)} A ${r} ${r} 0 0 1 ${b.x.toFixed(2)} ${b.y.toFixed(2)}`;
};

function useMounted() {
  const [m, setM] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setM(true));
    return () => cancelAnimationFrame(id);
  }, []);
  return m;
}

function RadialGauge({ p, score, color }: { p: number | null; score: number | null; color: string }) {
  const mounted = useMounted();
  const target = isNum(p) ? Math.max(0, Math.min(100, p)) : 0;
  const shown = mounted ? target : 0;
  const len = Math.PI * R;
  return (
    <svg viewBox="0 0 240 166" className="mx-auto block w-full max-w-[280px]" role="img"
      aria-label={isNum(p) ? `Historical percentile ${fmtOrdinal(p)}, score ${fmtNum(score, 3, true)}` : "Awaiting data"}>
      <defs>
        <filter id="gglow" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="3.5" />
        </filter>
      </defs>
      {ZONES.map((z) => (
        <path key={z.label} d={arcPath(z.from + 0.6, z.to - 0.6)} fill="none" stroke={z.color} strokeOpacity="0.22" strokeWidth="10" strokeLinecap="butt" />
      ))}
      {[0, 25, 50, 75, 90, 100].map((t) => {
        const a = polar(t, R + 9);
        const b = polar(t, R + 14);
        return <line key={t} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="rgba(148,163,184,0.35)" strokeWidth="1" />;
      })}
      {isNum(p) && (
        <>
          <path d={arcPath(0, 100)} fill="none" stroke={color} strokeWidth="10" strokeDasharray={len} strokeDashoffset={len * (1 - shown / 100)}
            className="gauge-arc" filter="url(#gglow)" opacity="0.55" />
          <path d={arcPath(0, 100)} fill="none" stroke={color} strokeWidth="4" strokeDasharray={len} strokeDashoffset={len * (1 - shown / 100)} className="gauge-arc" />
          <g className="gauge-needle" style={{ transform: `rotate(${(shown / 100) * 180}deg)`, transformOrigin: `${CX}px ${CY}px` }}>
            <line x1={CX} y1={CY} x2={CX - R + 18} y2={CY} stroke="#F8FAFC" strokeWidth="2.2" strokeLinecap="round" />
          </g>
          <circle cx={CX} cy={CY} r="5.5" fill="#0D1424" stroke="#F8FAFC" strokeWidth="2" />
        </>
      )}
      <text x={CX - R - 4} y={CY + 16} fill="#64748B" fontSize="9" fontFamily="var(--font-mono)">0</text>
      <text x={CX + R - 14} y={CY + 16} fill="#64748B" fontSize="9" fontFamily="var(--font-mono)">100</text>
      <text x={CX} y={CY + 40} textAnchor="middle" fill={isNum(score) ? "#F8FAFC" : "#64748B"} fontSize="26" fontWeight="600" fontFamily="var(--font-mono)">
        {isNum(score) ? fmtNum(score, 3, true) : "—"}
      </text>
    </svg>
  );
}

function ZBar({ z, color }: { z: number | null; color: string }) {
  if (!isNum(z)) return <span className="font-mono text-[10px] text-slate-600">—</span>;
  const w = Math.min(50, (Math.abs(z) / 3) * 50);
  return (
    <div className="relative h-1.5 w-full rounded-full bg-white/5">
      <div className="absolute left-1/2 top-[-2px] h-2.5 w-px bg-slate-500" />
      <div className="absolute top-0 h-full rounded-full" style={{ background: color, ...(z >= 0 ? { left: "50%", width: `${w}%` } : { right: "50%", width: `${w}%` }) }} />
    </div>
  );
}

function Pill({ children, color }: { children: React.ReactNode; color: string }) {
  return (
    <span className="inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[10.5px] tracking-wide" style={{ borderColor: `${color}80`, color }}>
      {children}
    </span>
  );
}

const DIR: Record<string, [string, string]> = { rising: ["▲", "#F59E0B"], falling: ["▼", "#06B6D4"], flat: ["▶", "#94A3B8"], unknown: ["·", "#64748B"] };

function CompositeCard({ g }: { g: Gauge }) {
  const [open, setOpen] = useState(false);
  const color = bandColor(g.historical_percentile);
  const [glyph, dirColor] = DIR[g.direction] ?? DIR.unknown;
  const context = g.explanatory.filter((e) => e.id !== "FederalInterestBurden_series");
  return (
    <article className="glass flex min-w-0 flex-col rounded-2xl p-4" data-gauge={g.gauge_id}>
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-[14px] font-semibold text-slate-50">{g.label}<InfoTip tipKey={g.gauge_id} label={g.label} /></h3>
        <Pill color={color}>{g.band.toUpperCase()}</Pill>
      </div>
      <RadialGauge p={g.historical_percentile} score={g.score} color={color} />
      <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
        <Pill color={color}>{fmtOrdinal(g.historical_percentile)} pct</Pill>
        <span className="font-mono text-[11px]" style={{ color: dirColor }}>
          {glyph} {g.direction}
        </span>
        <span className="font-mono text-[10.5px] text-slate-500">{g.observation_date}</span>
      </div>
      <div className="mt-3 space-y-2">
        {g.components.map((c) => (
          <div key={c.id}>
            <div className="flex items-baseline justify-between gap-2 text-[11px]">
              <span className="min-w-0 truncate text-slate-300" title={c.label}>{c.label}</span>
              <span className="shrink-0 font-mono tabular-nums text-slate-100">
                {isNum(c.value) ? `${fmtNum(c.value, 2)}${c.unit === "%" ? "%" : ""}` : "—"}
              </span>
            </div>
            <ZBar z={c.z} color={isNum(c.z) && c.z >= 0 ? "#F59E0B" : "#06B6D4"} />
          </div>
        ))}
      </div>
      {context.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {context.map((e) => (
            <span key={e.id} title={e.label} className="max-w-full truncate rounded-full bg-white/5 px-2 py-0.5 font-mono text-[10px] text-slate-300">
              {e.label.replace(/\s*\(.*?\)\s*$/, "").replace(/ \/ GDP.*$/, "/GDP")}{" "}
              <span className="text-cyan-300">{isNum(e.value) ? fmtUnitValue(e.value, e.unit) : "Awaiting Data"}</span>
            </span>
          ))}
        </div>
      )}
      <div className="mt-auto pt-3">
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
          className="font-mono text-[10.5px] uppercase tracking-wider text-cyan-300 hover:text-cyan-200">
          {open ? "▾" : "▸"} Z-score breakdown & diagnostic
        </button>
        {open && (
          <div className="mt-2 space-y-2">
            <table className="w-full font-mono text-[10.5px]">
              <thead className="text-slate-500">
                <tr>
                  <th className="text-left font-normal">Component</th>
                  <th className="text-right font-normal">z</th>
                  <th className="text-right font-normal">w</th>
                  <th className="text-right font-normal">w·z</th>
                </tr>
              </thead>
              <tbody>
                {g.components.map((c) => (
                  <tr key={c.id} className="border-t border-line">
                    <td className="py-1 pr-1 text-slate-300">{c.id}</td>
                    <td className="text-right text-slate-200">{fmtNum(c.z, 2, true)}</td>
                    <td className="text-right text-slate-400">{fmtNum(c.weight, 2)}</td>
                    <td className="text-right text-slate-50">{fmtNum(c.contribution, 3, true)}</td>
                  </tr>
                ))}
                <tr className="border-t border-slate-600">
                  <td className="py-1 text-slate-400" colSpan={3}>Σ = score · lookback {g.lookback} · {g.confidence}</td>
                  <td className="text-right text-slate-50">{fmtNum(g.score, 3, true)}</td>
                </tr>
              </tbody>
            </table>
            <p className="rounded-lg border-l-2 bg-white/[0.03] px-2.5 py-1.5 text-[11.5px] leading-relaxed text-slate-300" style={{ borderColor: color }}>
              {g.interpretation}
            </p>
          </div>
        )}
      </div>
    </article>
  );
}

function Bar({ label, value, pct, color, note }: { label: string; value: string; pct: number | null; color: string; note: string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 text-[11.5px] text-slate-300">{label}</span>
        <span className="shrink-0 font-mono text-[15px] font-semibold tabular-nums text-slate-50">{value}</span>
      </div>
      <div className="relative mt-1 h-2 rounded-full bg-white/5">
        {isNum(pct) && <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${Math.max(0, Math.min(100, pct))}%`, background: color, boxShadow: `0 0 10px ${color}66` }} />}
      </div>
      <div className="mt-0.5 font-mono text-[10px] text-slate-500">{note}</div>
    </div>
  );
}

function CapitalXRay({ g }: { g: Gauge }) {
  const c = Object.fromEntries(g.components.map((x) => [x.id, x]));
  const pas = c["ProductiveAllocation"];
  const upr = c["ProfitReinvestment"];
  const sppi = c["SPPI_leverage_vs_investment_proxy"];
  const p = g.payout;
  return (
    <article className="glass flex min-w-0 flex-col gap-4 rounded-2xl p-4" data-gauge={g.gauge_id}>
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-[14px] font-semibold text-slate-50">{g.label}<InfoTip tipKey={g.gauge_id} label={g.label} /></h3>
        <Pill color="#94A3B8">NO COMPOSITE</Pill>
      </div>
      {pas && (
        <Bar label="Productive CapEx / GDP (I_NR)" value={isNum(pas.value) ? fmtPct(pas.value, 1) : "—"} pct={pas.percentile ?? null}
          color={bandColor(pas.percentile)} note={`bar = ${fmtOrdinal(pas.percentile)} percentile of own history · ${pas.band} · ${pas.observation_date}`} />
      )}
      {p && isNum(p.dividend_payout_ratio) && isNum(p.reinvestment_ratio) ? (
        <div>
          <div className="flex items-baseline justify-between gap-2 text-[11.5px] text-slate-300">
            <span>Economic-basis profits: retained vs paid out</span>
            <span className="font-mono text-[10px] text-slate-500">{p.observation_date}</span>
          </div>
          <div className="mt-1.5 flex h-6 overflow-hidden rounded-full font-mono text-[10.5px] font-semibold">
            <div className="flex items-center justify-center bg-emerald-500/80 text-ink" style={{ width: `${Math.max(0, Math.min(100, p.reinvestment_ratio))}%` }}>
              Retained {fmtPct(p.reinvestment_ratio, 1)}
            </div>
            <div className="flex items-center justify-center bg-amber-500/80 text-ink" style={{ width: `${Math.max(0, Math.min(100, p.dividend_payout_ratio))}%` }}>
              Dividends {fmtPct(p.dividend_payout_ratio, 1)}
            </div>
          </div>
          {upr && <div className="mt-0.5 font-mono text-[10px] text-slate-500">retention at {fmtOrdinal(upr.percentile)} percentile · {upr.band}</div>}
        </div>
      ) : (
        <QualityBadge status="awaiting_data" />
      )}
      {sppi && (
        <Bar label="Leverage vs investment proxy (SPPI)" value={isNum(sppi.value) ? fmtNum(sppi.value, 3) : "—"} pct={sppi.percentile ?? null}
          color={bandColor(sppi.percentile)} note={`bar = ${fmtOrdinal(sppi.percentile)} percentile · ${sppi.band} · ${sppi.observation_date} · proxy, not a direct measure`} />
      )}
      <div className="flex flex-wrap gap-1.5">
        {g.explanatory.map((e) => (
          <span key={e.id} className="rounded-full bg-white/5 px-2 py-0.5 font-mono text-[10px] text-slate-300">
            {humanize(e.label).replace(/\s*\(.*\)$/, "")} <span className="text-cyan-300">{fmtT(e.value)}</span>
          </span>
        ))}
      </div>
    </article>
  );
}

export function StormGauges({ data, error }: { data: Gauges | null; error: string | null }) {
  return (
    <section aria-label="Storm and pressure gauges" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2 px-1">
        <h2 className="eyebrow text-amber-300/90">Storm & pressure gauges</h2>
        <p className="text-[11px] text-slate-500">Rolling z-score composites · needle = percentile of the gauge&apos;s own scored history</p>
      </div>
      {error && <ErrorBox error={error} />}
      {!data && !error && <Loading label="Loading gauges" />}
      {data && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {data.gauges.map((g) => (g.kind === "component_view" ? <CapitalXRay key={g.gauge_id} g={g} /> : <CompositeCard key={g.gauge_id} g={g} />))}
        </div>
      )}
    </section>
  );
}
