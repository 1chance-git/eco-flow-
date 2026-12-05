"use client";

import { InfoTip } from "@/components/guide/InfoTip";
import { Sparkline } from "@/components/Sparkline";
import { fmtUsd } from "@/lib/company";
import {
  type Band, type Baseline, BENCHMARK_NOTE, type Basis, roicBand, sbcBand, SP500_ROIC_REFERENCE, type ValuationReport, type VMetric,
  yieldSpreadBand,
} from "@/lib/valuation";

const TAG: Record<Basis, string> = {
  REPORTED: "border-emerald-800/70 text-emerald-300/90",
  DERIVED: "border-amber-800/70 text-amber-300/90",
  UNOFFICIAL: "border-amber-500/50 text-amber-200",
  AWAITING: "border-dashed border-slate-600 text-slate-400",
};
const TONE: Record<Band["tone"], string> = {
  rose: "border-rose-700/70 text-rose-300 bg-rose-950/40",
  amber: "border-amber-700/70 text-amber-300 bg-amber-950/30",
  emerald: "border-emerald-700/70 text-emerald-300 bg-emerald-950/40",
};
const TONE_TEXT: Record<Band["tone"], string> = { rose: "text-rose-300", amber: "text-amber-300", emerald: "text-emerald-300" };

export function BasisTag({ b }: { b: Basis }) {
  return <span className={`shrink-0 rounded-sm border px-1 py-px font-mono text-[8.5px] tracking-wider ${TAG[b]}`}>{b === "AWAITING" ? "AWAITING DATA" : b}</span>;
}

function BandBadge({ band, id }: { band: Band | null; id: string }) {
  if (!band) return <span data-band={id} className="shrink-0 rounded-sm border border-dashed border-slate-600 px-1.5 py-px font-mono text-[9px] tracking-wider text-slate-400">AWAITING DATA</span>;
  return (
    <span data-band={id} title={`${band.rule} · analytical benchmark, not a recommendation`}
      className={`shrink-0 rounded-sm border px-1.5 py-px font-mono text-[9px] uppercase tracking-wider ${TONE[band.tone]}`}>
      {band.label}
    </span>
  );
}

const fin = (x: number | null | undefined): x is number => typeof x === "number" && Number.isFinite(x);
const tip = (m: VMetric) => [m.formula, m.note].filter(Boolean).join(" · ") || undefined;
const pct = (x: number | null, d = 2) => (fin(x) ? `${x.toFixed(d)}%` : "Awaiting Data");
const bps = (pp: number | null) => (fin(pp) ? `${pp >= 0 ? "+" : "−"}${Math.abs(Math.round(pp * 100))} bps` : "n/a");
const mult = (x: number | null) => (fin(x) ? `${x.toFixed(1)}×` : "Awaiting Data");

function Row({ m, value, sign }: { m: VMetric; value?: string; sign?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 border-t border-line py-1 text-[11px]" title={tip(m)}>
      <span className="min-w-0 truncate text-slate-400">{sign && <span className="mr-1 text-slate-500">{sign}</span>}{m.label}</span>
      <span className="flex shrink-0 items-center gap-1.5 font-mono tabular-nums text-slate-100">
        {value ?? (m.value === null ? <span className="text-slate-500">{m.note?.startsWith("Not Disclosed") ? m.note : "Awaiting Data"}</span> : fmtUsd(m.value))}
        {m.value === null && m.note?.startsWith("Not Disclosed") ? <span className="rounded-full border border-slate-500 px-1.5 text-[8.5px] text-slate-300">NOT DISCLOSED</span> : <BasisTag b={m.basis} />}
      </span>
    </div>
  );
}

/** "5Y avg X (±bps vs avg) · median Y" for a percentage metric, or × for a multiple. */
function AvgPill({ b, id, unit = "%" }: { b: Baseline; id: string; unit?: "%" | "x" }) {
  const f = (x: number | null) => (unit === "%" ? pct(x) : mult(x));
  return (
    <div data-baseline={id} className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg border border-line bg-white/[0.02] px-2 py-1 font-mono text-[10px] text-slate-400"
      title={`Company's own trailing ${b.n} quarters (DERIVED) · min ${f(b.min)} · max ${f(b.max)}`}>
      <span>5Y avg <span className="text-slate-100">{fin(b.avg) ? f(b.avg) : "Awaiting Data"}</span></span>
      {fin(b.deltaVsAvg) && (
        <span className={b.deltaVsAvg >= 0 ? "text-emerald-300" : "text-rose-300"}>
          ({unit === "%" ? bps(b.deltaVsAvg) : `${b.deltaVsAvg >= 0 ? "+" : "−"}${Math.abs(b.deltaVsAvg).toFixed(1)}×`} vs avg)
        </span>
      )}
      <span>· median <span className="text-slate-200">{fin(b.median) ? f(b.median) : "—"}</span></span>
      <span className="ml-auto text-slate-500">{b.n}q</span>
    </div>
  );
}

interface Tick { at: number; label: string; color: string; id: string }

/** Track over [lo, hi]: optional zones, current marker, labelled ticks stacked BELOW the track. */
function Track({ lo, hi, current, ticks, zones, label, ends }: {
  lo: number; hi: number; current: number | null; ticks: Tick[]; label: string;
  zones?: { from: number; to: number; color: string }[]; ends?: [string, string];
}) {
  const span = hi - lo || 1;
  const pos = (x: number) => Math.max(0, Math.min(100, ((x - lo) / span) * 100));
  const shown = ticks.filter((t) => fin(t.at));
  return (
    <div role="meter" aria-label={label} aria-valuemin={lo} aria-valuemax={hi} aria-valuenow={current ?? undefined} className="mt-2">
      <div className="relative h-2 rounded-full bg-gradient-to-r from-slate-700 via-slate-600 to-slate-500">
        {zones?.map((z, i) => (
          <span key={i} aria-hidden className="absolute inset-y-0" style={{ left: `${pos(z.from)}%`, width: `${pos(z.to) - pos(z.from)}%`, background: z.color }} />
        ))}
        {shown.map((t) => (
          <span key={t.id} data-tick={t.id} aria-hidden className="absolute -top-1 h-4 w-[2px] -translate-x-1/2 rounded-full" style={{ left: `${pos(t.at)}%`, background: t.color }} />
        ))}
        {fin(current) && (
          <span className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-ink bg-white shadow-[0_0_10px_rgba(167,139,250,0.8)]"
            style={{ left: `${pos(current)}%` }} />
        )}
      </div>
      {ends && (
        <div className="mt-1 flex justify-between font-mono text-[9px] text-slate-500"><span>{ends[0]}</span><span>{ends[1]}</span></div>
      )}
      {shown.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[9.5px]">
          {shown.map((t) => (
            <span key={t.id} className="inline-flex items-center gap-1 text-slate-400">
              <span className="inline-block h-2.5 w-[2px] rounded-full" style={{ background: t.color }} />
              {t.label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** Own-range track for a yield: bounds include the 10Y and the current value so both stay on the bar. */
function YieldTrack({ b, current, riskFree, label }: { b: Baseline; current: number | null; riskFree: number | null; label: string }) {
  const vals = [b.min, b.max, current, riskFree].filter(fin);
  if (!vals.length) return <p className="mt-2 font-mono text-[10px] text-slate-500">Range: Awaiting Data</p>;
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const pad = (hi - lo) * 0.06 || 0.5;
  const ticks: Tick[] = [];
  if (fin(b.avg)) ticks.push({ at: b.avg, label: `5Y avg ${b.avg.toFixed(2)}%`, color: "#A78BFA", id: "avg" });
  if (fin(riskFree)) ticks.push({ at: riskFree, label: `10Y ${riskFree.toFixed(2)}%`, color: "#22D3EE", id: "tsy" });
  return (
    <Track lo={lo - pad} hi={hi + pad} current={current} ticks={ticks} label={label}
      ends={[fin(b.min) ? `5Y low ${b.min.toFixed(2)}%` : "5Y low —", fin(b.max) ? `5Y high ${b.max.toFixed(2)}%` : "5Y high —"]} />
  );
}

function Card({ id, title, badge, children }: { id: string; title: string; badge: React.ReactNode; children: React.ReactNode }) {
  return (
    <article className="glass relative min-w-0 rounded-2xl p-3.5 pl-4" data-valuation={id}>
      <span aria-hidden className="absolute bottom-3.5 left-0 top-3.5 w-[2px] rounded-full bg-violet-400" />
      <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
        <h3 className="min-w-0 text-[12.5px] font-semibold text-slate-100">{title}<InfoTip tipKey={id} label={title} /></h3>
        {badge}
      </div>
      {children}
    </article>
  );
}

function Hero({ m, sub }: { m: VMetric; sub?: React.ReactNode }) {
  return (
    <div className="mt-1.5 flex flex-wrap items-end justify-between gap-2" title={tip(m)}>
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

export function ValuationStrip({ report, marketOn, dgs10, insider }: { report: ValuationReport; marketOn: boolean; dgs10: { value: number | null; date: string | null }; insider?: React.ReactNode }) {
  const c = report.current;
  if (!c) return null;
  const rf = report.riskFree ?? dgs10.value;
  const bl = report.baselines;
  const hist = (k: "fcfYieldEv" | "oeYieldEv") => report.history.map((h) => ({ date: h.periodEnd, value: h[k].value }));
  const spread = c.spread10y.value;
  const drag = c.sbcDrag.value;
  const spreadBand = yieldSpreadBand(c.oeYieldEv.value, rf);
  const roicMax = Math.max(30, ...[c.roic.value, bl.roic.max].filter(fin).map((x) => Math.ceil(x / 5) * 5));
  return (
    <section aria-label="Valuation and owner-earnings check" className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
        <h2 className="eyebrow text-violet-300/90">Valuation & owner-earnings check · TTM</h2>
        <span className="font-mono text-[10px] text-slate-500">
          {marketOn
            ? `Price ${c.priceDate ?? "—"} (UNOFFICIAL) · balance sheet & TTM to ${c.periodEnd} · 10Y ${fin(rf) ? `${rf.toFixed(2)}%` : "n/a"}${dgs10.date ? ` (${dgs10.date})` : ""}`
            : "No market quote for this ticker: market cap, EV and yields are Awaiting Data (SEC filings carry no prices; the public site's quote snapshot covers a short watchlist, ./start.sh locally covers any ticker) · ROIC needs no price"}
        </span>
      </div>
      <div className="grid gap-3 lg:grid-cols-3">
        <Card id="fcf_ev" title="FCF yield vs enterprise value" badge={<BandBadge id="fcf_ev" band={yieldSpreadBand(c.fcfYieldEv.value, rf)} />}>
          <Hero m={c.fcfYieldEv} sub={<span className="font-mono text-[10px] text-slate-400" title={tip(c.fcfYieldMcap)}>FCF / mkt cap {pct(c.fcfYieldMcap.value)}</span>} />
          <AvgPill b={bl.fcfYieldEv} id="fcf_ev" />
          <div className="mt-1"><Sparkline points={hist("fcfYieldEv")} color="#A78BFA" height={26} label="FCF / EV history" /></div>
          <YieldTrack b={bl.fcfYieldEv} current={c.fcfYieldEv.value} riskFree={rf} label="FCF / EV vs own 5-year range and 10Y Treasury" />
          <div className="mt-2">
            <Row m={c.evToFcf} value={c.evToFcf.value === null ? undefined : mult(c.evToFcf.value)} />
            <Row m={c.fcf} />
            <Row m={c.ev} />
            <Row m={c.marketCap} />
            <Row m={c.price} value={c.price.value === null ? undefined : `$${c.price.value.toFixed(2)}`} />
            <Row m={c.shares} value={c.shares.value === null ? undefined : `${(c.shares.value / 1e9).toFixed(3)}B sh`} />
          </div>
        </Card>

        <Card id="oe_ev" title="SBC-adjusted owner-earnings yield" badge={<BandBadge id="oe_ev" band={spreadBand} />}>
          <Hero m={c.oeYieldEv} />
          <AvgPill b={bl.oeYieldEv} id="oe_ev" />
          <div className="mt-1"><Sparkline points={hist("oeYieldEv")} color="#C084FC" height={26} label="Owner earnings / EV history" /></div>
          <YieldTrack b={bl.oeYieldEv} current={c.oeYieldEv.value} riskFree={rf} label="Owner earnings / EV vs own 5-year range and 10Y Treasury hurdle" />
          <div className="mt-2">
            <Row m={c.fcf} />
            <Row m={c.sbc} sign="−" />
            <Row m={c.ownerEarnings} sign="=" />
          </div>
          <div className="mt-2" title={tip(c.sbcDrag)}>
            <div className="flex flex-wrap items-center justify-between gap-1 font-mono text-[10px] text-slate-400">
              <span>SBC dilution drag on FCF</span>
              <span className="flex items-center gap-1.5">
                <span className="text-slate-200">{pct(drag, 1)}</span>
                <BandBadge id="sbc" band={sbcBand(drag)} />
              </span>
            </div>
            <Track lo={0} hi={Math.max(40, fin(drag) ? Math.ceil(drag / 10) * 10 : 40)} current={drag} ticks={[]} label="SBC drag vs reference bands"
              zones={[{ from: 0, to: 10, color: "rgba(16,185,129,0.35)" }, { from: 10, to: 25, color: "rgba(245,158,11,0.35)" }, { from: 25, to: 1000, color: "rgba(244,63,94,0.35)" }]}
              ends={["Low <10%", "Moderate 10–25% · Heavy >25%"]} />
          </div>
        </Card>

        <Card id="roic" title="Capital efficiency & Treasury spread" badge={<BandBadge id="roic" band={roicBand(c.roic.value)} />}>
          <Hero m={c.roic} sub={<span className="font-mono text-[10px] text-slate-400" title={tip(c.taxRate)}>tax rate {c.taxRate.value === null ? "n/a" : `${c.taxRate.value.toFixed(1)}%`}</span>} />
          <AvgPill b={bl.roic} id="roic" />
          <Track lo={0} hi={roicMax} current={c.roic.value} label="ROIC vs reference bands"
            zones={[
              { from: 0, to: 8, color: "rgba(244,63,94,0.30)" }, { from: 8, to: 15, color: "rgba(245,158,11,0.30)" }, { from: 15, to: roicMax, color: "rgba(16,185,129,0.30)" },
              { from: SP500_ROIC_REFERENCE.low, to: SP500_ROIC_REFERENCE.high, color: "rgba(226,232,240,0.35)" },
            ]}
            ticks={fin(bl.roic.avg) ? [{ at: bl.roic.avg, label: `5Y avg ${bl.roic.avg.toFixed(1)}%`, color: "#A78BFA", id: "avg" }] : []}
            ends={["<8% below hurdle", `8–15% · >15% high · ${roicMax}%`]} />
          <p className="mt-1 font-mono text-[9.5px] text-slate-500" title={SP500_ROIC_REFERENCE.note}>
            ░ S&amp;P ref ~{SP500_ROIC_REFERENCE.low}–{SP500_ROIC_REFERENCE.high}% (owner reference)
          </p>
          <div className="mt-2 rounded-xl border border-line bg-white/[0.02] p-2.5" title={tip(c.spread10y)}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-[11px] text-slate-400">Owner yield − 10Y</span>
              <span data-spread="" className={`font-mono text-[16px] font-semibold tabular-nums ${spreadBand ? TONE_TEXT[spreadBand.tone] : "text-slate-500"}`}>
                {spread === null ? "Awaiting Data" : bps(spread)}
              </span>
            </div>
            <div className="mt-0.5 font-mono text-[9.5px] text-slate-500">
              {spreadBand ? `${spreadBand.label} · ` : ""}DGS10 {fin(rf) ? `${rf.toFixed(2)}%` : "n/a"} · FRED
            </div>
          </div>
          <div className="mt-2">
            <Row m={c.evToOe} value={c.evToOe.value === null ? undefined : mult(c.evToOe.value)} />
            <div className="flex justify-between gap-2 py-0.5 font-mono text-[10px] text-slate-500" data-baseline="ev_oe">
              <span>5Y avg EV / owner earnings</span><span className="text-slate-300">{mult(bl.evToOe.avg)}</span>
            </div>
            <Row m={c.nopat} />
            <Row m={c.avgInvestedCapital} />
          </div>
        </Card>
      </div>
      {insider}
      <p className="px-1 font-mono text-[9.5px] leading-snug text-slate-500" data-benchmark-note="">{BENCHMARK_NOTE}</p>
    </section>
  );
}
