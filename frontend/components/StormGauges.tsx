"use client";

import { useState } from "react";

import { fmtNum, fmtOrdinal, fmtPct, fmtT, fmtUnitValue, humanize, isNum } from "@/lib/format";
import type { Gauge, GaugeComponent, Gauges, TSPoint } from "@/lib/types";

import { Sparkline } from "./Sparkline";
import { ErrorBox, Loading, QualityBadge } from "./ui";

// Percentile bands exactly as BLOCK 01 classifies them (standardization.BANDS).
const ZONES = [
  { from: 0, to: 25, color: "#06B6D4", label: "Low" },
  { from: 25, to: 50, color: "#10B981", label: "Moderate" },
  { from: 50, to: 75, color: "#F59E0B", label: "Elevated" },
  { from: 75, to: 90, color: "#FB7185", label: "High" },
  { from: 90, to: 100, color: "#F43F5E", label: "Extreme" },
];
const bandColor = (p: number | null | undefined) =>
  !isNum(p) ? "#64748B" : (ZONES.find((z) => p < z.to) ?? ZONES[ZONES.length - 1]).color;
const TRACK = `linear-gradient(90deg, ${ZONES.map((z) => `${z.color}55 ${z.from}%, ${z.color}55 ${z.to}%`).join(", ")})`;

const DIR: Record<string, [string, string]> = { rising: ["▲", "#F59E0B"], falling: ["▼", "#06B6D4"], flat: ["▶", "#94A3B8"], unknown: ["·", "#64748B"] };

/** Lookback in years from the gauge's own observation spacing (monthly 120 -> 10 YR, quarterly 40, weekly 520). */
function lookbackYears(g: Gauge): string | null {
  const d = g.history.map((h) => Date.parse(h.date)).filter(Number.isFinite);
  let perYear: number | null = null;
  if (d.length >= 3) {
    const gaps = d.slice(1).map((t, i) => (t - d[i]) / 86_400_000).sort((a, b) => a - b);
    const med = gaps[Math.floor(gaps.length / 2)];
    perYear = med < 10 ? 52 : med < 45 ? 12 : med < 120 ? 4 : 1;
  } else if (g.kind === "component_view") {
    perYear = 4; // BEA quarterly components
  }
  if (!perYear || !g.lookback) return null;
  const y = g.lookback / perYear;
  return `${Number.isInteger(y) ? y : y.toFixed(1)} YR`;
}

function Pill({ children, color, dashed }: { children: React.ReactNode; color: string; dashed?: boolean }) {
  return (
    <span className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[9.5px] tracking-[0.08em] ${dashed ? "border-dashed" : ""}`}
      style={{ borderColor: `${color}80`, color }}>
      {children}
    </span>
  );
}

/** 0-100 percentile track with BLOCK 01 band zones and a glowing marker at the exact percentile. */
export function RangeTrack({ pct, label }: { pct: number | null | undefined; label: string }) {
  const p = isNum(pct) ? Math.max(0, Math.min(100, pct)) : null;
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={p ?? undefined}
      aria-valuetext={p === null ? "not scored" : `${fmtOrdinal(p)} percentile`}>
      <div className="relative h-2 rounded-full" style={{ background: TRACK }}>
        {[25, 50, 75, 90].map((t) => (
          <span key={t} aria-hidden className="absolute top-0 h-full w-px bg-ink/80" style={{ left: `${t}%` }} />
        ))}
        {p !== null && (
          <span aria-hidden className="range-marker absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-ink bg-white"
            style={{ left: `${p}%`, boxShadow: `0 0 0 2px ${bandColor(p)}, 0 0 12px 2px ${bandColor(p)}aa` }} />
        )}
      </div>
      <div className="mt-1 grid grid-cols-5 font-mono text-[8.5px] uppercase tracking-wider text-slate-500">
        {ZONES.map((z, i) => (
          <span key={z.label} className={i === 0 ? "text-left" : i === ZONES.length - 1 ? "text-right" : "text-center"}>{z.label}</span>
        ))}
      </div>
    </div>
  );
}

function CardShell({ g, accent, pill, children }: { g: Gauge; accent: string; pill: React.ReactNode; children: React.ReactNode }) {
  const lb = lookbackYears(g);
  return (
    <article className="glass relative flex min-w-0 flex-col gap-3 overflow-hidden rounded-2xl p-4 pl-5" data-gauge={g.gauge_id}>
      <span aria-hidden className="absolute bottom-4 left-0 top-4 w-[2px] rounded-full" style={{ background: accent }} />
      <header className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1.5">
        <h3 className="min-w-0 text-[13.5px] font-semibold leading-snug text-slate-50">{g.label}</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          {lb && <Pill color="#94A3B8">{lb}</Pill>}
          {pill}
        </div>
      </header>
      {children}
    </article>
  );
}

function Row({ k, v, sub, title }: { k: string; v: string; sub?: string; title?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-t border-line py-1 text-[11px]" title={title}>
      <span className="min-w-0 text-slate-400">{k}</span>
      <span className="shrink-0 text-right font-mono tabular-nums text-slate-100">
        {v}
        {sub && <span className="ml-1.5 text-slate-500">{sub}</span>}
      </span>
    </div>
  );
}

const compValue = (c: GaugeComponent) => (isNum(c.value) ? `${fmtNum(c.value, 2)}${c.unit === "%" ? "%" : c.unit === "pp" ? " pp" : ""}` : "Awaiting Data");

function CompositeCard({ g }: { g: Gauge }) {
  const [open, setOpen] = useState(false);
  const color = bandColor(g.historical_percentile);
  const [glyph, dirColor] = DIR[g.direction] ?? DIR.unknown;
  const top = [...g.components].filter((c) => isNum(c.contribution)).sort((a, b) => Math.abs(b.contribution!) - Math.abs(a.contribution!))[0];
  const context = g.explanatory.filter((e) => e.id !== "FederalInterestBurden_series");
  const shown = open ? g.components : g.components.slice(0, 2);
  return (
    <CardShell g={g} accent={color} pill={<Pill color={color}>{g.band.toUpperCase()}</Pill>}>
      <div className="flex items-end justify-between gap-3">
        <div className="shrink-0">
          <div className="font-mono text-[26px] font-semibold leading-none tabular-nums" style={{ color: isNum(g.score) ? "#F8FAFC" : "#64748B" }}>
            {isNum(g.score) ? fmtNum(g.score, 3, true) : "Awaiting"}
          </div>
          <div className="mt-1 font-mono text-[10px] text-slate-500">z-score composite</div>
        </div>
        <div className="min-w-0 max-w-[150px] flex-1">
          <Sparkline points={g.history.map((h) => ({ date: h.date, value: h.score }))} color={color} height={36} zero label={`${g.label} history`} />
        </div>
      </div>
      <RangeTrack pct={g.historical_percentile} label={`${g.label} historical percentile`} />
      <p className="font-mono text-[10.5px] leading-snug text-slate-400">
        <span style={{ color }}>{fmtOrdinal(g.historical_percentile)} pct</span>
        <span style={{ color: dirColor }}> · {glyph} {g.direction}</span>
        <span> · {g.observation_date}</span>
        {top && (
          <span className="block truncate text-slate-500" title={top.label}>
            Largest {top.contribution! >= 0 ? "pressure" : "offset"}: {top.label} (z {fmtNum(top.z, 2, true)})
          </span>
        )}
      </p>
      <div>
        {shown.map((c) => (
          <Row key={c.id} k={c.label} v={compValue(c)} sub={isNum(c.z) ? `z ${fmtNum(c.z, 2, true)}` : undefined}
            title={isNum(c.weight) ? `weight ${fmtNum(c.weight, 2)} · contribution ${fmtNum(c.contribution, 3, true)}` : undefined} />
        ))}
        {open &&
          context.map((e) => (
            <Row key={e.id} k={e.label} v={isNum(e.value) ? fmtUnitValue(e.value, e.unit) : "Awaiting Data"} sub="context" />
          ))}
      </div>
      <div className="mt-auto">
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
          className="font-mono text-[10.5px] uppercase tracking-wider text-cyan-300 hover:text-cyan-200">
          {open ? "▾ Less" : `▸ All ${g.components.length} components${context.length ? ` + ${context.length} context` : ""} & diagnostic`}
        </button>
        {open && (
          <div className="mt-2 space-y-2">
            <div className="font-mono text-[10px] text-slate-500">
              Σ w·z = {fmtNum(g.score, 3, true)} · lookback {g.lookback} periods · confidence {g.confidence}
              {g.pending_period && ` · ${g.pending_period.observation_date} pending (${g.pending_period.missing_inputs.join(", ")})`}
            </div>
            <p className="rounded-lg border-l-2 bg-white/[0.03] px-2.5 py-1.5 text-[11px] leading-relaxed text-slate-300" style={{ borderColor: color }}>
              {g.interpretation}
            </p>
          </div>
        )}
      </div>
    </CardShell>
  );
}

function CapitalXRay({ g, pasHistory }: { g: Gauge; pasHistory: TSPoint[] | undefined }) {
  const [open, setOpen] = useState(false);
  const c = Object.fromEntries(g.components.map((x) => [x.id, x]));
  const pas = c["ProductiveAllocation"];
  const upr = c["ProfitReinvestment"];
  const sppi = c["SPPI_leverage_vs_investment_proxy"];
  const p = g.payout;
  const color = bandColor(pas?.percentile);
  return (
    <CardShell g={g} accent="#94A3B8" pill={<Pill color="#94A3B8" dashed>NO COMPOSITE</Pill>}>
      <div className="flex items-end justify-between gap-3">
        <div className="shrink-0">
          <div className="font-mono text-[26px] font-semibold leading-none tabular-nums text-slate-50">
            {pas && isNum(pas.value) ? fmtPct(pas.value, 1) : "Awaiting"}
          </div>
          <div className="mt-1 font-mono text-[10px] text-slate-500">productive CapEx / GDP</div>
        </div>
        <div className="min-w-0 max-w-[150px] flex-1">
          <Sparkline points={pasHistory} color={color} height={36} label="Productive CapEx / GDP history" />
        </div>
      </div>
      <RangeTrack pct={pas?.percentile} label="Productive CapEx / GDP historical percentile" />
      <p className="font-mono text-[10.5px] leading-snug text-slate-400">
        <span style={{ color }}>{fmtOrdinal(pas?.percentile)} pct</span> · {pas?.band ?? "—"} · {pas?.observation_date ?? "—"}
        <span className="block text-slate-500">Each indicator stands alone; no composite score by design.</span>
      </p>
      <div>
        {upr && <Row k="Profit retention (undistributed / after-tax)" v={isNum(upr.value) ? fmtPct(upr.value, 1) : "Awaiting Data"} sub={`${fmtOrdinal(upr.percentile)} pct`} />}
        {(open || !upr) && sppi && (
          <Row k="Leverage vs investment proxy (SPPI)" v={isNum(sppi.value) ? fmtNum(sppi.value, 3) : "Awaiting Data"} sub={`${fmtOrdinal(sppi.percentile)} pct`}
            title="Proxy, not a direct measure" />
        )}
        {open && p && (
          <Row k={`Dividends vs retained (${p.observation_date})`}
            v={isNum(p.dividend_payout_ratio) && isNum(p.reinvestment_ratio) ? `${fmtPct(p.dividend_payout_ratio, 1)} / ${fmtPct(p.reinvestment_ratio, 1)}` : "Awaiting Data"} />
        )}
        {open && g.explanatory.map((e) => <Row key={e.id} k={humanize(e.label).replace(/\s*\(.*\)$/, "")} v={fmtT(e.value)} sub="context" />)}
        {!pas && <QualityBadge status="awaiting_data" />}
      </div>
      <div className="mt-auto">
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
          className="font-mono text-[10.5px] uppercase tracking-wider text-cyan-300 hover:text-cyan-200">
          {open ? "▾ Less" : "▸ All indicators & context"}
        </button>
        {open && (
          <p className="mt-2 rounded-lg border-l-2 border-slate-500 bg-white/[0.03] px-2.5 py-1.5 text-[11px] leading-relaxed text-slate-300">{g.interpretation}</p>
        )}
      </div>
    </CardShell>
  );
}

export function StormGauges({ data, error, pasHistory }: { data: Gauges | null; error: string | null; pasHistory?: TSPoint[] }) {
  return (
    <section aria-label="Macro gauges" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2 px-1">
        <h2 className="eyebrow text-amber-300/90">Macro gauges · vs own history</h2>
        <p className="text-[11px] text-slate-500">Marker = historical percentile of each gauge&apos;s own scored history · bands as classified in BLOCK 01</p>
      </div>
      {error && <ErrorBox error={error} />}
      {!data && !error && <Loading label="Loading gauges" />}
      {data && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {data.gauges.map((g) =>
            g.kind === "component_view" ? <CapitalXRay key={g.gauge_id} g={g} pasHistory={pasHistory} /> : <CompositeCard key={g.gauge_id} g={g} />,
          )}
        </div>
      )}
    </section>
  );
}
