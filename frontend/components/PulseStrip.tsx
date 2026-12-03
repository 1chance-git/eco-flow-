"use client";

import { useApi } from "@/lib/api";
import { fmtKpi, fmtPct, fmtT, isNum } from "@/lib/format";
import type { KPI, Overview, Timeseries } from "@/lib/types";

import { Sparkline } from "./Sparkline";
import { ErrorBox } from "./ui";

export const PULSE_SERIES = ["GDP", "M2SL", "derived:YC_10_2_BPS", "derived:BUDGET_BALANCE_T12M"] as const;
export const PULSE_PATH = `/macro/timeseries?series=${encodeURIComponent(PULSE_SERIES.join(","))}&window=5y`;

function Card({ title, accent, primary, primaryTone = "text-slate-50", secondary, foot, children, kpis }: {
  title: string;
  accent: string;
  primary: string;
  primaryTone?: string;
  secondary: React.ReactNode;
  foot: string;
  children: React.ReactNode;
  kpis: (KPI | undefined)[];
}) {
  const asOf = kpis.map((k) => k?.observation_date).filter(Boolean).join(" · ");
  const pending = kpis.some((k) => !k || k.value === null);
  return (
    <article className="glass relative flex min-w-0 flex-col gap-1.5 overflow-hidden rounded-2xl p-3 pl-4 sm:p-4 sm:pl-5"
      style={{ borderTopColor: `${accent}66` }}>
      <span aria-hidden className="absolute bottom-3 left-0 top-3 w-[2px] rounded-full" style={{ background: accent }} />
      <div className="flex items-center justify-between gap-2">
        <h3 className="eyebrow truncate">{title}</h3>
        {pending && <span className="rounded-full border border-dashed border-slate-600 px-1.5 font-mono text-[9px] text-slate-400">AWAITING DATA</span>}
      </div>
      <div className={`font-mono text-[22px] font-semibold leading-none tabular-nums sm:text-[26px] ${primaryTone}`}>{primary}</div>
      <div className="min-h-[16px] font-mono text-[11px] text-slate-300">{secondary}</div>
      <div className="mt-auto pt-1">{children}</div>
      <div className="truncate font-mono text-[9.5px] text-slate-500" title={foot}>
        {foot} · {asOf}
      </div>
    </article>
  );
}

export function PulseStrip({ data, error }: { data: Overview | null; error: string | null }) {
  const ts = useApi<Timeseries>(PULSE_PATH);
  if (error) return <ErrorBox error={error} />;
  const k = Object.fromEntries((data?.kpis ?? []).map((x) => [x.id, x])) as Record<string, KPI | undefined>;
  const series = Object.fromEntries((ts.data?.series ?? []).map((s) => [s.id, s.points]));
  const v = (id: string) => (k[id] && isNum(k[id]!.value) ? k[id]!.value! : null);
  const balance = v("deficit_t12m") === null ? null : -v("deficit_t12m")!; // receipts - outlays; < 0 = deficit
  const spread = v("spread_10y_2y");

  return (
    <section aria-label="Macro pulse" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Card title="Nominal GDP" accent="#06B6D4" primary={fmtT(v("gdp"))} secondary={<span className="text-slate-400">SAAR · BEA via FRED</span>}
        foot="GDP" kpis={[k.gdp]}>
        <Sparkline points={series["GDP"]} color="#06B6D4" label="GDP" />
      </Card>
      <Card
        title="M2 Liquidity & Velocity"
        accent="#10B981"
        primary={fmtT(v("m2"))}
        secondary={
          <>
            V <span className="text-cyan-300">{isNum(v("m2_velocity")) ? `${v("m2_velocity")!.toFixed(3)}x` : "—"}</span>
            <span className="text-slate-500"> · GDP/M2 </span>
            {isNum(v("liquidity_ratio")) ? v("liquidity_ratio")!.toFixed(3) : "—"}
          </>
        }
        foot="M2SL · M2V"
        kpis={[k.m2, k.m2_velocity]}
      >
        <Sparkline points={series["M2SL"]} color="#10B981" label="M2" />
      </Card>
      <Card
        title="Rates & Spread"
        accent="#F59E0B"
        primary={`${fmtKpi(v("fed_funds"), "%")}`}
        secondary={
          <>
            <span className="text-slate-500">Fed funds · 10Y−2Y </span>
            <span className={isNum(spread) && spread < 0 ? "text-rose-400" : "text-amber-300"}>{fmtKpi(spread, "bps")}</span>
          </>
        }
        foot="FEDFUNDS · DGS10−DGS2"
        kpis={[k.fed_funds, k.spread_10y_2y]}
      >
        <Sparkline points={series["derived:YC_10_2_BPS"]} color="#F59E0B" zero label="10Y-2Y spread" />
      </Card>
      <Card
        title="Federal Deficit Pace"
        accent="#F43F5E"
        primary={balance === null ? "—" : `${fmtT(balance, { perYear: true })}`}
        primaryTone={balance !== null && balance < 0 ? "text-rose-400" : "text-emerald-300"}
        secondary={
          <>
            <span className="text-slate-500">balance, T12M · </span>
            <span className="text-rose-300">{fmtPct(v("deficit_t12m_pct_gdp"), 1)} of GDP</span>
          </>
        }
        foot="MTS receipts − outlays"
        kpis={[k.deficit_t12m, k.deficit_t12m_pct_gdp]}
      >
        <Sparkline points={series["derived:BUDGET_BALANCE_T12M"]} color="#F43F5E" zero label="Budget balance" />
      </Card>
    </section>
  );
}
