"use client";

import { useState } from "react";
import { Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, YAxis } from "recharts";

import { fmtNum, fmtOrdinal, fmtPct, fmtT, fmtUnitValue, humanize, isNum } from "@/lib/format";
import type { Gauge, Gauges } from "@/lib/types";

import { ErrorBox, Loading, Panel, QualityBadge } from "./ui";

const BAND_TONE: Record<string, string> = {
  Low: "border-sky-700 text-sky-300",
  "Moderate-Low": "border-cyan-700 text-cyan-300",
  Elevated: "border-amber-600 text-amber-300",
  High: "border-orange-600 text-orange-300",
  Extreme: "border-rose-600 text-rose-300",
};
const BAND_BAR = ["#0ea5e9", "#06b6d4", "#f59e0b", "#f97316", "#f43f5e"]; // 0-20-40-60-80-100

function DirectionArrow({ d }: { d: string }) {
  const map: Record<string, [string, string]> = {
    rising: ["▲", "text-amber-300"],
    falling: ["▼", "text-cyan-300"],
    flat: ["▶", "text-zinc-400"],
    unknown: ["·", "text-zinc-500"],
  };
  const [glyph, tone] = map[d] ?? map.unknown;
  return (
    <span className={`font-mono text-xs ${tone}`} title={`direction: ${d}`}>
      {glyph} {d}
    </span>
  );
}

function PercentileBar({ p }: { p: number | null }) {
  return (
    <div className="relative mt-1" aria-label={`Historical percentile ${fmtOrdinal(p)}`}>
      <div className="flex h-1.5 w-full overflow-hidden">
        {BAND_BAR.map((c) => (
          <div key={c} className="h-full flex-1" style={{ background: c, opacity: 0.35 }} />
        ))}
      </div>
      {isNum(p) && (
        <div className="absolute -top-1 h-3.5 w-0.5 bg-zinc-100" style={{ left: `calc(${Math.min(100, Math.max(0, p))}% - 1px)` }} />
      )}
      <div className="mt-0.5 flex justify-between font-mono text-[9px] text-zinc-600">
        <span>0</span>
        <span>50</span>
        <span>100th</span>
      </div>
    </div>
  );
}

function ZBar({ z }: { z: number | null }) {
  if (!isNum(z)) return <span className="text-zinc-600">—</span>;
  const w = Math.min(50, (Math.abs(z) / 3) * 50);
  return (
    <div className="relative h-2 w-24 bg-zinc-900">
      <div className="absolute left-1/2 top-0 h-full w-px bg-zinc-600" />
      <div
        className={`absolute top-0 h-full ${z >= 0 ? "bg-amber-400/80" : "bg-cyan-400/80"}`}
        style={z >= 0 ? { left: "50%", width: `${w}%` } : { right: "50%", width: `${w}%` }}
      />
    </div>
  );
}

function CompositeCard({ g }: { g: Gauge }) {
  const [open, setOpen] = useState(false);
  const hist = g.history.slice(-Math.min(g.history.length, 160));
  return (
    <article className="flex flex-col border border-zinc-800 bg-zinc-950" data-gauge={g.gauge_id}>
      <div className="border-b border-zinc-800 px-3 py-2">
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-sm font-semibold text-zinc-100">{g.label}</h3>
          <span className={`border px-1.5 py-px font-mono text-[10px] uppercase tracking-wider ${BAND_TONE[g.band] ?? "border-zinc-700 text-zinc-400"}`}>
            {g.band}
          </span>
        </div>
        <p className="mt-0.5 text-[11px] text-zinc-500">{g.question}</p>
      </div>
      <div className="grid grid-cols-[auto_1fr] items-end gap-3 px-3 pt-3">
        <div>
          <div className={`font-mono text-3xl tabular-nums ${isNum(g.score) ? "text-zinc-50" : "text-zinc-600"}`}>
            {isNum(g.score) ? fmtNum(g.score, 2, true) : "—"}
          </div>
          <div className="font-mono text-[10px] text-zinc-500">z-composite · {g.observation_date}</div>
        </div>
        <div className="h-12">
          {hist.length > 1 && (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={hist} margin={{ top: 2, right: 2, bottom: 2, left: 2 }}>
                <YAxis hide domain={["auto", "auto"]} />
                <ReferenceLine y={0} stroke="#3f3f46" />
                <Tooltip
                  contentStyle={{ background: "#09090b", border: "1px solid #27272a", fontSize: 11 }}
                  labelFormatter={(_, p) => String(p?.[0]?.payload?.date ?? "")}
                  formatter={(v) => [fmtNum(v as number, 2, true), "score"]}
                />
                <Line type="monotone" dataKey="score" stroke="#fbbf24" dot={false} strokeWidth={1.4} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>
      <div className="px-3 pt-2">
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-zinc-400">
            Historical percentile <span className="font-mono text-zinc-100">{fmtOrdinal(g.historical_percentile)}</span>
          </span>
          <DirectionArrow d={g.direction} />
        </div>
        <PercentileBar p={g.historical_percentile} />
      </div>
      <p className="mx-3 mt-3 border-l-2 border-amber-500/60 bg-zinc-900/50 px-2.5 py-1.5 text-[11.5px] leading-relaxed text-zinc-300">
        {g.interpretation}
      </p>
      <div className="mt-auto px-3 pb-3 pt-2">
        <button
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="font-mono text-[10px] uppercase tracking-wider text-cyan-300 hover:text-cyan-200"
        >
          {open ? "▾" : "▸"} Component z-score breakdown
        </button>
        {open && (
          <div className="mt-2 space-y-3">
            <table className="w-full font-mono text-[10.5px]">
              <thead className="text-zinc-500">
                <tr>
                  <th className="text-left font-normal">Component</th>
                  <th className="text-right font-normal">Value</th>
                  <th className="text-right font-normal">z</th>
                  <th className="px-2 font-normal" />
                  <th className="text-right font-normal">w</th>
                  <th className="text-right font-normal">w·z</th>
                </tr>
              </thead>
              <tbody>
                {g.components.map((c) => (
                  <tr key={c.id} className="border-t border-zinc-900">
                    <td className="py-1 pr-2 font-sans text-[11px] text-zinc-300">{c.label}</td>
                    <td className="text-right tabular-nums text-zinc-200">
                      {isNum(c.value) ? `${fmtNum(c.value, 2)}${c.unit === "%" ? "%" : ""}` : "—"}
                    </td>
                    <td className="text-right tabular-nums text-zinc-200">{fmtNum(c.z, 2, true)}</td>
                    <td className="px-2">
                      <ZBar z={c.z} />
                    </td>
                    <td className="text-right tabular-nums text-zinc-400">{fmtNum(c.weight, 2)}</td>
                    <td className="text-right tabular-nums text-zinc-100">{fmtNum(c.contribution, 3, true)}</td>
                  </tr>
                ))}
                <tr className="border-t border-zinc-700">
                  <td className="py-1 text-zinc-400" colSpan={5}>
                    Σ w·z = score · lookback {g.lookback} · confidence {g.confidence}
                  </td>
                  <td className="text-right tabular-nums text-zinc-50">{fmtNum(g.score, 3, true)}</td>
                </tr>
              </tbody>
            </table>
            {g.explanatory.length > 0 && (
              <div>
                <div className="mb-1 font-mono text-[10px] uppercase tracking-wider text-zinc-500">Context (not weighted)</div>
                {g.explanatory.map((e) => (
                  <div key={e.id} className="flex justify-between gap-2 border-b border-zinc-900 py-0.5 text-[11px]">
                    <span className="text-zinc-400">{e.label}</span>
                    <span className="font-mono tabular-nums text-zinc-200">
                      {isNum(e.value) ? fmtUnitValue(e.value, e.unit) : <QualityBadge status="awaiting_data" />}
                      <span className="ml-2 text-[10px] text-zinc-600">{e.observation_date ?? ""}</span>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </article>
  );
}

function CapitalXRay({ g }: { g: Gauge }) {
  const p = g.payout;
  return (
    <article className="flex flex-col border border-zinc-800 bg-zinc-950" data-gauge={g.gauge_id}>
      <div className="border-b border-zinc-800 px-3 py-2">
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-sm font-semibold text-zinc-100">{g.label}</h3>
          <span className="border border-zinc-700 px-1.5 py-px font-mono text-[10px] uppercase tracking-wider text-zinc-400">
            No composite
          </span>
        </div>
        <p className="mt-0.5 text-[11px] text-zinc-500">{g.question}</p>
      </div>
      <div className="space-y-3 px-3 py-3">
        {g.components.map((c) => (
          <div key={c.id}>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[11.5px] text-zinc-300">{c.label}</span>
              <span className={`border px-1 font-mono text-[9.5px] uppercase ${BAND_TONE[c.band ?? ""] ?? "border-zinc-700 text-zinc-400"}`}>{c.band}</span>
            </div>
            <div className="flex items-baseline justify-between font-mono text-[11px]">
              <span className="text-lg tabular-nums text-zinc-50">
                {isNum(c.value) ? (c.unit === "%" ? fmtPct(c.value, 1) : fmtNum(c.value, 3)) : "—"}
              </span>
              <span className="text-zinc-500">
                z {fmtNum(c.z, 2, true)} · {fmtOrdinal(c.percentile)} pct · {c.observation_date}
              </span>
            </div>
            <PercentileBar p={c.percentile ?? null} />
          </div>
        ))}
        {p && isNum(p.dividend_payout_ratio) && isNum(p.reinvestment_ratio) && (
          <div>
            <div className="mb-1 flex justify-between text-[11px] text-zinc-400">
              <span>Economic-basis profit split · {p.observation_date}</span>
            </div>
            <div className="flex h-4 w-full overflow-hidden font-mono text-[10px]">
              <div className="flex items-center justify-center bg-amber-500/70 text-zinc-950" style={{ width: `${Math.max(0, Math.min(100, p.dividend_payout_ratio))}%` }}>
                Dividends {fmtPct(p.dividend_payout_ratio, 1)}
              </div>
              <div className="flex items-center justify-center bg-emerald-500/70 text-zinc-950" style={{ width: `${Math.max(0, Math.min(100, p.reinvestment_ratio))}%` }}>
                Reinvested {fmtPct(p.reinvestment_ratio, 1)}
              </div>
            </div>
            <div className="mt-0.5 text-[10px] text-zinc-600">{p.basis}</div>
          </div>
        )}
        <div>
          <div className="mb-1 font-mono text-[10px] uppercase tracking-wider text-zinc-500">Leverage context</div>
          {g.explanatory.map((e) => (
            <div key={e.id} className="flex justify-between border-b border-zinc-900 py-0.5 text-[11px]">
              <span className="text-zinc-400">{humanize(e.label)}</span>
              <span className="font-mono tabular-nums text-zinc-200">{fmtT(e.value)}</span>
            </div>
          ))}
        </div>
      </div>
      <p className="mx-3 mb-3 mt-auto border-l-2 border-emerald-500/60 bg-zinc-900/50 px-2.5 py-1.5 text-[11.5px] leading-relaxed text-zinc-300">
        {g.interpretation}
      </p>
    </article>
  );
}

export function GaugeGrid({ data, error }: { data: Gauges | null; error: string | null }) {
  return (
    <Panel
      title="View 2 · Automated Storm & Pressure Gauges"
      subtitle="Rolling z-score composites (no look-ahead, no silent reweighting). Percentile = rank of the latest score within its own scored history."
    >
      {error && <ErrorBox error={error} />}
      {!data && !error && <Loading label="Loading gauges" />}
      {data && (
        <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-4">
          {data.gauges.map((g) => (g.kind === "component_view" ? <CapitalXRay key={g.gauge_id} g={g} /> : <CompositeCard key={g.gauge_id} g={g} />))}
        </div>
      )}
    </Panel>
  );
}
