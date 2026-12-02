"use client";

import { fmtKpi, isNum } from "@/lib/format";
import type { KPI, Overview } from "@/lib/types";

import { ErrorBox, Loading, QualityBadge } from "./ui";

const GROUPS: { id: string; label: string; ids: string[] }[] = [
  { id: "output", label: "Output & Money", ids: ["gdp", "net_exports", "m2", "m2_velocity", "liquidity_ratio"] },
  { id: "plumbing", label: "Fed Plumbing", ids: ["fed_total_assets", "bank_reserves", "tga", "reverse_repo"] },
  { id: "rates", label: "Rates", ids: ["fed_funds", "ust_10y", "ust_2y", "spread_10y_2y"] },
  {
    id: "fiscal",
    label: "Federal Cash (MTS)",
    ids: ["receipts_t12m", "outlays_t12m", "deficit_t12m", "deficit_t12m_pct_gdp", "deficit_annualized", "deficit_annualized_pct_gdp"],
  },
];

function tone(k: KPI): string {
  if (!isNum(k.value)) return "text-zinc-500";
  if (k.id.startsWith("deficit") && k.value > 0) return "text-amber-300";
  if (k.id === "net_exports" && k.value < 0) return "text-rose-300";
  if (k.id === "spread_10y_2y" && k.value < 0) return "text-rose-300";
  return "text-zinc-100";
}

export function KpiStrip({ data, error }: { data: Overview | null; error: string | null }) {
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading label="Loading headline indicators" />;
  const byId = Object.fromEntries(data.kpis.map((k) => [k.id, k]));
  return (
    <div className="grid gap-px border border-zinc-800 bg-zinc-800 md:grid-cols-2 xl:grid-cols-4">
      {GROUPS.map((g) => (
        <div key={g.id} className="bg-zinc-950 p-3">
          <div className="mb-2 font-mono text-[10px] uppercase tracking-[0.16em] text-zinc-500">{g.label}</div>
          <dl className="space-y-1.5">
            {g.ids.map((id) => {
              const k = byId[id];
              if (!k) return null;
              return (
                <div key={id} className="flex items-baseline justify-between gap-2" title={k.derivation ?? k.series_ids.join(", ")}>
                  <dt className="min-w-0 truncate text-xs text-zinc-400">{k.label}</dt>
                  <dd className="flex shrink-0 items-baseline gap-2">
                    <span className={`font-mono text-sm tabular-nums ${tone(k)}`}>{fmtKpi(k.value, k.display_unit)}</span>
                    <span className="hidden w-[74px] text-right font-mono text-[10px] text-zinc-600 sm:inline">
                      {k.observation_date ?? ""}
                    </span>
                    {k.quality_status !== "validated" && <QualityBadge status={k.quality_status} />}
                  </dd>
                </div>
              );
            })}
          </dl>
        </div>
      ))}
    </div>
  );
}
