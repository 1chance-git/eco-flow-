"use client";

import { Sparkline } from "@/components/Sparkline";
import { fmtUsd } from "@/lib/company";
import type { Basis, Range, ValuationReport, VMetric } from "@/lib/valuation";

const TAG: Record<Basis, string> = {
  REPORTED: "border-emerald-800/70 text-emerald-300/90",
  DERIVED: "border-amber-800/70 text-amber-300/90",
  UNOFFICIAL: "border-amber-500/50 text-amber-200",
  AWAITING: "border-dashed border-slate-600 text-slate-400",
};

export function BasisTag({ b }: { b: Basis }) {
  return <span className={`shrink-0 rounded-sm border px-1 py-px font-mono text-[8.5px] tracking-wider ${TAG[b]}`}>{b === "AWAITING" ? "AWAITING DATA" : b}</span>;
}

const pctTxt = (m: VMetric, d = 2) => (m.value === null ? "Awaiting Data" : `${m.value.toFixed(d)}%`);
const tip = (m: VMetric) => [m.formula, m.note].filter(Boolean).join(" · ") || undefined;

function Row({ m, value, sign }: { m: VMetric; value?: string; sign?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 border-t border-line py-1 text-[11px]" title={tip(m)}>
      <span className="min-w-0 truncate text-slate-400">{sign && <span className="mr-1 text-slate-500">{sign}</span>}{m.label}</span>
      <span className="flex shrink-0 items-center gap-1.5 font-mono tabular-nums text-slate-100">
        {value ?? (m.value === null ? <span className="text-slate-500">Awaiting Data</span> : fmtUsd(m.value))}
        <BasisTag b={m.basis} />
      </span>
    </div>
  );
}

/** Own-history range: 5Y low → high with the current value marked at its position. */
function RangeBar({ r, current, label }: { r: Range; current: number | null; label: string }) {
  const ok = r.min !== null && r.max !== null && current !== null && r.n >= 8;
  const pos = ok ? (r.max! === r.min! ? 50 : Math.max(0, Math.min(100, ((current! - r.min!) / (r.max! - r.min!)) * 100))) : null;
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={r.percentile ?? undefined}
      aria-valuetext={r.percentile === null ? "not enough history" : `${r.percentile.toFixed(0)}th percentile of ${r.n} quarters`}>
      <div className="relative h-1.5 rounded-full bg-gradient-to-r from-slate-700 via-slate-600 to-slate-500">
        {pos !== null && (
          <span className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-ink bg-white shadow-[0_0_10px_rgba(167,139,250,0.8)]" style={{ left: `${pos}%` }} />
        )}
      </div>
      <div className="mt-1 flex justify-between font-mono text-[9.5px] text-slate-500">
        <span>{r.min === null ? "5Y low —" : `low ${r.min.toFixed(2)}%`}</span>
        <span className="text-slate-400">{r.percentile === null ? (r.n < 8 ? `needs 8+ quarters (${r.n})` : "current n/a") : `${r.percentile.toFixed(0)}th pct · ${r.n}q`}</span>
        <span>{r.max === null ? "high —" : `high ${r.max.toFixed(2)}%`}</span>
      </div>
    </div>
  );
}

function Card({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <article className="glass relative min-w-0 overflow-hidden rounded-2xl p-3.5 pl-4" data-valuation={id}>
      <span aria-hidden className="absolute bottom-3.5 left-0 top-3.5 w-[2px] rounded-full bg-violet-400" />
      <h3 className="text-[12.5px] font-semibold text-slate-100">{title}</h3>
      {children}
    </article>
  );
}

function Hero({ m, sub }: { m: VMetric; sub?: React.ReactNode }) {
  return (
    <div className="mt-1.5 flex items-end justify-between gap-2" title={tip(m)}>
      <div className="font-mono text-[22px] font-semibold tabular-nums" style={{ color: m.value === null ? "#64748B" : "#E9D5FF" }}>
        {m.value === null ? "Awaiting Data" : `${m.value.toFixed(2)}%`}
      </div>
      <div className="flex flex-col items-end gap-1">
        <BasisTag b={m.basis} />
        {sub}
      </div>
    </div>
  );
}

export function ValuationStrip({ report, marketOn, dgs10 }: { report: ValuationReport; marketOn: boolean; dgs10: { value: number | null; date: string | null } }) {
  const c = report.current;
  if (!c) return null;
  const hist = (k: "fcfYieldEv" | "oeYieldEv") => report.history.map((h) => ({ date: h.periodEnd, value: h[k].value }));
  const spread = c.spread10y.value;
  const drag = c.sbcDrag.value;
  return (
    <section aria-label="Valuation and owner-earnings check" className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
        <h2 className="eyebrow text-violet-300/90">Valuation & owner-earnings check · TTM</h2>
        <span className="font-mono text-[10px] text-slate-500">
          {marketOn
            ? `Price ${c.priceDate ?? "—"} (UNOFFICIAL) · balance sheet & TTM to ${c.periodEnd} · no forecasts, targets or ratings`
            : "Market cap, EV and yields: Awaiting Data on the public site (SEC filings carry no prices; run ./start.sh locally) · ROIC needs no price"}
        </span>
      </div>
      <div className="grid gap-3 lg:grid-cols-3">
        <Card id="fcf_ev" title="FCF yield vs enterprise value">
          <Hero m={c.fcfYieldEv} sub={<span className="font-mono text-[10px] text-slate-400" title={tip(c.fcfYieldMcap)}>FCF / mkt cap {pctTxt(c.fcfYieldMcap)}</span>} />
          <div className="mt-1">
            <Sparkline points={hist("fcfYieldEv")} color="#A78BFA" height={28} label="FCF / EV history" />
          </div>
          <RangeBar r={report.fcfEvRange} current={c.fcfYieldEv.value} label="FCF / EV within own 5-year range" />
          <div className="mt-2">
            <Row m={c.fcf} />
            <Row m={c.ev} />
            <Row m={c.marketCap} />
            <Row m={c.price} value={c.price.value === null ? undefined : `$${c.price.value.toFixed(2)}`} />
            <Row m={c.shares} value={c.shares.value === null ? undefined : `${(c.shares.value / 1e9).toFixed(3)}B sh`} />
          </div>
        </Card>

        <Card id="oe_ev" title="SBC-adjusted owner-earnings yield">
          <Hero m={c.oeYieldEv} />
          <div className="mt-1">
            <Sparkline points={hist("oeYieldEv")} color="#C084FC" height={28} label="Owner earnings / EV history" />
          </div>
          <RangeBar r={report.oeEvRange} current={c.oeYieldEv.value} label="Owner earnings / EV within own 5-year range" />
          <div className="mt-2">
            <Row m={c.cfo} />
            <Row m={c.capex} sign="−" />
            <Row m={c.sbc} sign="−" />
            <Row m={c.ownerEarnings} sign="=" />
          </div>
          <div className="mt-2" title={tip(c.sbcDrag)}>
            <div className="flex justify-between font-mono text-[10px] text-slate-400">
              <span>SBC drag on FCF</span>
              <span className="text-slate-200">{drag === null ? "Awaiting Data" : `${drag.toFixed(1)}%`}</span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-white/5">
              {drag !== null && <div className="h-full rounded-full bg-rose-400/80" style={{ width: `${Math.max(0, Math.min(100, drag))}%` }} />}
            </div>
          </div>
        </Card>

        <Card id="roic" title="Cash ROIC & spread vs 10Y Treasury">
          <Hero m={c.roic} sub={<span className="font-mono text-[10px] text-slate-400" title={tip(c.taxRate)}>tax rate {c.taxRate.value === null ? "n/a" : `${c.taxRate.value.toFixed(1)}%`}</span>} />
          <div className="mt-2 rounded-xl border border-line bg-white/[0.02] p-2.5" title={tip(c.spread10y)}>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[11px] text-slate-400">Owner-earnings yield − 10Y</span>
              <span className={`font-mono text-[16px] font-semibold tabular-nums ${spread === null ? "text-slate-500" : spread >= 0 ? "text-emerald-300" : spread > -2 ? "text-amber-300" : "text-rose-300"}`}>
                {spread === null ? "Awaiting Data" : `${spread >= 0 ? "+" : "−"}${Math.abs(spread).toFixed(2)} pp`}
              </span>
            </div>
            <div className="mt-0.5 font-mono text-[9.5px] text-slate-500">DGS10 {dgs10.value === null ? "n/a" : `${dgs10.value.toFixed(2)}% (${dgs10.date})`} · FRED</div>
          </div>
          <div className="mt-2">
            <Row m={c.evToOe} value={c.evToOe.value === null ? undefined : `${c.evToOe.value.toFixed(1)}×`} />
            <Row m={c.nopat} />
            <Row m={c.avgInvestedCapital} />
          </div>
        </Card>
      </div>
    </section>
  );
}
