"use client";

import { useMemo, useState } from "react";
import { CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { useApi } from "@/lib/api";
import { fmtNum, fmtUnitValue } from "@/lib/format";
import type { Timeseries } from "@/lib/types";

import { ExportLink } from "./ExportLink";
import { ErrorBox, Loading, Panel, Segmented } from "./ui";

export type Window = "1y" | "5y" | "10y" | "max";
interface SeriesSpec {
  id: string;
  color: string;
  axis?: "left" | "right";
  dashed?: boolean;
}
interface PanelSpec {
  id: string;
  title: string;
  note: string;
  leftLabel: string;
  rightLabel?: string;
  series: SeriesSpec[];
  zeroLine?: boolean;
}

export const PANELS: PanelSpec[] = [
  {
    id: "crypto_liquidity",
    title: "US Liquidity vs Crypto Liquidity",
    note: "US M2 and Fed assets ($T, left) vs stablecoin supply and BTC/ETH market caps ($T, right). Crypto is UNOFFICIAL market data.",
    leftLabel: "$T",
    rightLabel: "$T (crypto)",
    series: [
      { id: "M2SL", color: "#22d3ee" },
      { id: "WALCL", color: "#38bdf8" },
      { id: "CRYPTO:STABLECOIN_SUPPLY", color: "#34d399", axis: "right" },
      { id: "CRYPTO:BTC_MCAP", color: "#f59e0b", axis: "right" },
      { id: "CRYPTO:ETH_MCAP", color: "#a78bfa", axis: "right" },
    ],
  },
  {
    id: "plumbing",
    title: "Monetary & Liquidity Plumbing",
    note: "Stocks, $T. TGA daily (DTS), WALCL/WRESBAL weekly, M2 monthly.",
    leftLabel: "$T",
    series: [
      { id: "M2SL", color: "#22d3ee" },
      { id: "WALCL", color: "#38bdf8" },
      { id: "WRESBAL", color: "#818cf8" },
      { id: "DTS_TGA_CLOSE", color: "#f59e0b" },
    ],
  },
  {
    id: "fiscal",
    title: "Treasury Cash Flows & Deficit Pace · Yield Curve",
    note: "MTS monthly x12 ($T/yr, NSA, left) vs 10Y-2Y spread (bps, right).",
    leftLabel: "$T/yr",
    rightLabel: "bps",
    zeroLine: true,
    series: [
      { id: "metric:treasury_monthly_outlays_annualized", color: "#34d399" },
      { id: "metric:treasury_monthly_receipts_annualized", color: "#fbbf24" },
      { id: "derived:YC_10_2_BPS", color: "#f43f5e", axis: "right" },
    ],
  },
  {
    id: "capital",
    title: "Capital Allocation",
    note: "BEA NIPA SAAR $T: structures, equipment, IP (incl. R&D) vs dividends; corporate debt YoY change.",
    leftLabel: "$T",
    zeroLine: true,
    series: [
      { id: "BEA:nonresidential_structures", color: "#a3e635" },
      { id: "BEA:equipment_investment", color: "#34d399" },
      { id: "BEA:intellectual_property", color: "#22d3ee" },
      { id: "BEA:corporate_dividends_paid", color: "#fbbf24", dashed: true },
      { id: "derived:BCNSDODNS_YOY_CHANGE", color: "#fb7185", dashed: true },
    ],
  },
  {
    id: "regime",
    title: "Gauge Regime History",
    note: "Composite z-scores as persisted in calculated_metrics.",
    leftLabel: "z",
    zeroLine: true,
    series: [
      { id: "gauge:inflation_heat", color: "#f97316" },
      { id: "gauge:debt_service_burden", color: "#f43f5e" },
      { id: "gauge:yield_curve_treasury_liquidity_stress", color: "#38bdf8" },
    ],
  },
];

const MAX_POINTS = 1200; // display thinning only; CSV export carries every observation

function thin<T>(pts: T[]): T[] {
  if (pts.length <= MAX_POINTS) return pts;
  const stride = Math.ceil(pts.length / MAX_POINTS);
  return pts.filter((_, i) => i % stride === 0 || i === pts.length - 1);
}

const ms = (d: string) => Date.parse(`${d.slice(0, 10)}T00:00:00Z`);
const tick = (t: number) => new Date(t).toISOString().slice(0, 7);

function ChartPanel({ spec, win }: { spec: PanelSpec; win: Window }) {
  const ids = spec.series.map((s) => s.id).join(",");
  const { data, error, loading } = useApi<Timeseries>(`/macro/timeseries?series=${encodeURIComponent(ids)}&window=${win}`);

  const { rows, meta, thinned } = useMemo(() => {
    const byT = new Map<number, Record<string, number | null>>();
    const meta: Record<string, { label: string; unit: string | null; n: number }> = {};
    let thinned = false;
    for (const s of data?.series ?? []) {
      meta[s.id] = { label: s.label, unit: s.unit, n: s.n_points };
      const pts = thin(s.points);
      thinned ||= pts.length < s.points.length;
      for (const p of pts) {
        const t = ms(p.date);
        const row = byT.get(t) ?? { t };
        row[s.id] = p.value;
        byT.set(t, row);
      }
    }
    return { rows: [...byT.values()].sort((a, b) => (a.t as number) - (b.t as number)), meta, thinned };
  }, [data]);

  const hasRight = spec.series.some((s) => s.axis === "right");
  return (
    <div className="rounded-xl border border-line bg-ink/40 p-3">
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[12px] font-semibold text-slate-200">{spec.title}</h3>
        <ExportLink
          label="CSV"
          params={{ dataset: "timeseries", series: ids, window: win }}
          className="font-mono text-[10px] uppercase tracking-wider text-cyan-300 hover:text-cyan-200"
        />
      </div>
      <p className="mb-2 text-[10.5px] text-slate-500">
        {spec.note}
        {thinned && " Display thinned to ≤1,200 points per series."}
      </p>
      {error && <ErrorBox error={error} />}
      {loading && !data && <Loading />}
      {data && data.missing_series.length > 0 && (
        <p className="mb-1 font-mono text-[10px] text-slate-500">Awaiting data: {data.missing_series.join(", ")}</p>
      )}
      {rows.length > 0 && (
        <div className="h-64">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={rows} syncId="macro-radar" syncMethod="value" margin={{ top: 4, right: hasRight ? 4 : 12, bottom: 0, left: 0 }}>
              <CartesianGrid stroke="rgba(148,163,184,0.08)" />
              <XAxis
                dataKey="t"
                type="number"
                scale="time"
                domain={["dataMin", "dataMax"]}
                tickFormatter={tick}
                stroke="#52525b"
                tick={{ fontSize: 10, fontFamily: "var(--font-mono)" }}
                minTickGap={40}
              />
              <YAxis
                yAxisId="left"
                stroke="#52525b"
                tick={{ fontSize: 10, fontFamily: "var(--font-mono)" }}
                width={48}
                label={{ value: spec.leftLabel, angle: -90, position: "insideLeft", fill: "#71717a", fontSize: 10 }}
              />
              {hasRight && (
                <YAxis
                  yAxisId="right"
                  orientation="right"
                  stroke="#52525b"
                  tick={{ fontSize: 10, fontFamily: "var(--font-mono)" }}
                  width={44}
                  label={{ value: spec.rightLabel, angle: 90, position: "insideRight", fill: "#71717a", fontSize: 10 }}
                />
              )}
              {spec.zeroLine && <ReferenceLine yAxisId={hasRight ? "right" : "left"} y={0} stroke="#3f3f46" />}
              <Tooltip
                contentStyle={{ background: "#0D1424", border: "1px solid rgba(148,163,184,0.18)", borderRadius: 10, fontSize: 11, fontFamily: "var(--font-mono)" }}
                labelFormatter={(t) => new Date(Number(t)).toISOString().slice(0, 10)}
                formatter={(v, name) => {
                  const id = String(name);
                  const m = meta[id];
                  const val = typeof v === "number" ? v : null;
                  return [m?.unit?.startsWith("z") ? fmtNum(val, 2, true) : fmtUnitValue(val, m?.unit ?? null), m?.label ?? id];
                }}
              />
              <Legend
                formatter={(id) => <span className="text-[10.5px] text-slate-400">{meta[String(id)]?.label ?? String(id)}</span>}
                wrapperStyle={{ fontSize: 10 }}
              />
              {spec.series.map((s) => (
                <Line
                  key={s.id}
                  yAxisId={s.axis ?? "left"}
                  type="linear"
                  dataKey={s.id}
                  name={s.id}
                  stroke={s.color}
                  strokeWidth={1.4}
                  strokeDasharray={s.dashed ? "4 3" : undefined}
                  dot={false}
                  connectNulls
                  isAnimationActive={false}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

export function TimeSeriesExplorer() {
  const [win, setWin] = useState<Window>("10y");
  return (
    <Panel
      title="View 3 · Historical Regime & Time-Series Explorer"
      subtitle="Latest vintage per observation date; native timestamps preserved. Crosshairs are synchronized across panels by date."
      actions={
        <Segmented<Window>
          ariaLabel="Time window"
          value={win}
          onChange={setWin}
          options={[
            { value: "1y", label: "1Y" },
            { value: "5y", label: "5Y" },
            { value: "10y", label: "10Y" },
            { value: "max", label: "MAX" },
          ]}
        />
      }
    >
      <div className="grid gap-4 xl:grid-cols-2">
        {PANELS.map((p) => (
          <ChartPanel key={p.id} spec={p} win={win} />
        ))}
      </div>
    </Panel>
  );
}
