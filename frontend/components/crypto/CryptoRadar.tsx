"use client";

import { useApi } from "@/lib/api";
import { fmtNum, fmtOrdinal, isNum, shortDate } from "@/lib/format";
import type { CryptoGaugeResponse, CryptoKpi, CryptoOverview, Timeseries } from "@/lib/types";

import { ExportLink } from "../ExportLink";
import { InfoTip } from "../guide/InfoTip";
import { Sparkline } from "../Sparkline";
import { ErrorBox, Loading } from "../ui";
import { FoxHedgehogIntelPanel } from "../intel/FoxHedgehogIntelPanel";
import { CryptoSearchBar } from "./CryptoSearchBar";
import { CryptoXray } from "./CryptoXray";

export const CRYPTO_OVERVIEW_PATH = "/crypto/overview";
export const CRYPTO_GAUGE_PATH = "/crypto/gauge";
export const CRYPTO_SPARK = ["CRYPTO:STABLECOIN_SUPPLY", "CRYPTO:BTC_MCAP", "CRYPTO:PROTOCOL_FEES_DAILY", "CRYPTO:FEAR_GREED"] as const;
export const CRYPTO_SPARK_PATH = `/macro/timeseries?series=${encodeURIComponent(CRYPTO_SPARK.join(","))}&window=1y`;
export const CRYPTO_CSV = { dataset: "crypto" };

const ZONES = [
  { to: 25, color: "#06B6D4", label: "Low" },
  { to: 50, color: "#10B981", label: "Moderate-Low" },
  { to: 75, color: "#F59E0B", label: "Elevated" },
  { to: 90, color: "#FB7185", label: "High" },
  { to: 100, color: "#F43F5E", label: "Extreme" },
];
const bandColor = (p: number | null | undefined) => (!isNum(p) ? "#64748B" : (ZONES.find((z) => p < z.to) ?? ZONES[4]).color);

const money = (v: number | null | undefined, unit: "T" | "B", digits = 2, signed = false) => {
  if (!isNum(v)) return "—";
  const x = unit === "B" ? v * 1000 : v;
  return `${signed && x > 0 ? "+" : x < 0 ? "−" : ""}$${Math.abs(x).toFixed(digits)}${unit}`;
};
const utc = (k: CryptoKpi) => (k.timestamp_utc ? `${k.timestamp_utc.replace("T", " ").slice(0, 16)} UTC` : shortDate(k.observation_date));

function StatusBadge({ k }: { k: CryptoKpi }) {
  const tone = k.status === "ok" ? "border-emerald-500/40 text-emerald-300" : k.status === "stale" ? "border-amber-500/50 text-amber-300" : "border-dashed border-slate-600 text-slate-400";
  const text = k.status === "ok" ? k.basis : k.status === "stale" ? "STALE" : "AWAITING DATA";
  return <span className={`shrink-0 rounded-full border px-1.5 font-mono text-[9px] ${tone}`}>{text}</span>;
}

function Card({ k, tip, accent, primary, secondary, spark }: {
  k: CryptoKpi | undefined; tip: string; accent: string; primary: string; secondary: React.ReactNode;
  spark: { points: { date: string; value: number | null }[] | undefined; label: string };
}) {
  return (
    <article className="glass relative flex min-w-0 flex-col gap-1.5 overflow-hidden rounded-2xl p-3 pl-4 sm:p-4 sm:pl-5" style={{ borderTopColor: `${accent}66` }} data-crypto-card={k?.id}>
      <span aria-hidden className="absolute bottom-3 left-0 top-3 w-[2px] rounded-full" style={{ background: accent }} />
      <div className="flex items-start justify-between gap-2">
        <h3 className="eyebrow min-w-0">{k?.label ?? "…"}<InfoTip tipKey={tip} label={k?.label ?? ""} /></h3>
        {k && k.status !== "ok" && <StatusBadge k={k} />}
      </div>
      <div className="font-mono text-[22px] font-semibold leading-none tabular-nums text-slate-50 sm:text-[26px]">{primary}</div>
      <div className="min-h-[16px] font-mono text-[11px] text-slate-300">{secondary}</div>
      <div className="mt-auto pt-1"><Sparkline points={spark.points} color={accent} label={spark.label} /></div>
      <div className="truncate font-mono text-[9.5px] text-slate-500" title={k ? utc(k) : ""}>{k ? `UNOFFICIAL · ${utc(k)}` : ""}</div>
    </article>
  );
}

const flow = (v: number | null | undefined) => (
  <span className={isNum(v) ? (v < 0 ? "text-rose-300" : "text-emerald-300") : "text-slate-500"}>{money(v, "B", 1, true)}</span>
);

function GaugeCard({ data }: { data: CryptoGaugeResponse | null }) {
  const g = data?.gauge;
  const p = g?.historical_percentile ?? null;
  const color = bandColor(p);
  const avg = data?.percentile_30d_avg ?? null;
  return (
    <article className="glass min-w-0 rounded-2xl p-4" data-crypto-gauge>
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-[14px] font-semibold text-slate-50">Crypto Liquidity & Sentiment<InfoTip tipKey="crypto_liquidity_sentiment" label="Crypto Liquidity & Sentiment" /></h3>
        <span className="rounded-full border px-2 font-mono text-[10px]" style={{ color, borderColor: `${color}88` }}>{g ? g.band.toUpperCase() : "AWAITING DATA"}</span>
      </div>
      <div className="mt-4 px-1">
        <div className="relative h-3 overflow-visible rounded-full">
          <div className="absolute inset-0 flex overflow-hidden rounded-full">
            {ZONES.map((z, i) => (
              <div key={z.label} title={z.label} style={{ width: `${z.to - (i ? ZONES[i - 1].to : 0)}%`, background: `${z.color}55` }} />
            ))}
          </div>
          {isNum(avg) && <span title={`30D average percentile ${avg.toFixed(0)}`} className="absolute -top-1 h-5 w-[2px] bg-slate-300/80" style={{ left: `${Math.min(100, Math.max(0, avg))}%` }} />}
          {isNum(p) && (
            <span aria-label={`needle ${p.toFixed(0)}`} className="absolute -top-2 h-7 w-1 -translate-x-1/2 rounded-full" style={{ left: `${Math.min(100, Math.max(0, p))}%`, background: color, boxShadow: `0 0 10px ${color}` }} />
          )}
        </div>
        <div className="mt-1 flex justify-between font-mono text-[9.5px] text-slate-500"><span>0</span><span>25</span><span>50</span><span>75</span><span>100</span></div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px]">
        <span style={{ color }}>{isNum(p) ? `${fmtOrdinal(p)} pct` : "—"}</span>
        <span className="text-slate-500">30D avg pct {isNum(avg) ? avg.toFixed(0) : "—"}</span>
        <span className="text-slate-500">{g ? shortDate(g.observation_date) : ""}</span>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-2 font-mono text-[11px]">
        <div><dt className="text-slate-500">BTC RSI-14</dt><dd className="text-slate-100">{isNum(data?.rsi_btc?.value) ? data!.rsi_btc!.value!.toFixed(1) : "—"}</dd></div>
        <div><dt className="text-slate-500">Stablecoin / M2</dt><dd className="text-slate-100">{isNum(data?.stablecoin_to_m2?.value) ? `${data!.stablecoin_to_m2!.value!.toFixed(2)}%` : "—"}</dd></div>
      </dl>
      <div className="mt-3 space-y-1.5">
        {(g?.components ?? []).map((c) => (
          <div key={c.id} className="flex items-baseline justify-between gap-2 text-[11px]">
            <span className="min-w-0 truncate text-slate-300" title={c.label}>{c.label}</span>
            <span className="shrink-0 font-mono tabular-nums text-slate-100">{isNum(c.value) ? fmtNum(c.value, 1) : "—"}<span className="text-slate-500"> · z {isNum(c.z) ? fmtNum(c.z, 2, true) : "—"}</span></span>
          </div>
        ))}
      </div>
      {g && g.missing_inputs.length > 0 && <p className="mt-2 font-mono text-[10px] text-amber-300">Awaiting: {g.missing_inputs.join(", ")}</p>}
    </article>
  );
}

export function CryptoRadar({ asset, onAsset }: { asset: string | null; onAsset: (id: string | null) => void }) {
  const ov = useApi<CryptoOverview>(CRYPTO_OVERVIEW_PATH);
  const gg = useApi<CryptoGaugeResponse>(CRYPTO_GAUGE_PATH);
  const ts = useApi<Timeseries>(CRYPTO_SPARK_PATH);
  if (ov.error) return <ErrorBox error={ov.error} />;
  if (!ov.data) return <Loading label="Loading crypto liquidity" />;
  const o = ov.data;
  const by = Object.fromEntries([...o.kpis, ...o.secondary].map((k) => [k.id, k])) as Record<string, CryptoKpi | undefined>;
  const sp = Object.fromEntries((ts.data?.series ?? []).map((s) => [s.id, s.points]));
  const mc = by.total_market_cap, st = by.stablecoin_supply, fe = by.protocol_fees, fg = by.fear_greed;
  const status = o.source_status ?? "no data";
  const tone = status.startsWith("live") ? "text-emerald-300" : status.startsWith("partial") || status.startsWith("stale") ? "text-amber-300" : "text-rose-300";
  const kv = (id: string, fmt: (v: number) => string, label: string) => {
    const k = by[id];
    return <div key={id}><dt className="text-slate-500">{label}</dt><dd className="text-slate-100">{k && isNum(k.value) ? fmt(k.value) : "Awaiting data"}</dd></div>;
  };
  return (
    <div className="space-y-5">
      <CryptoSearchBar selectedId={asset} selectedLabel={asset} onSelect={onAsset} />
      {asset ? <CryptoXray id={asset} /> : (
        <p className="glass rounded-2xl px-4 py-3 font-mono text-[11.5px] text-slate-400">
          Pick an asset above to see its market cap, supply dilution (market cap vs fully diluted value), trading velocity and, where a DeFiLlama protocol exists, its on-chain fees and TVL. Live in your browser from CoinGecko and DeFiLlama; unofficial data.
        </p>
      )}
      <div className="glass flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl px-4 py-2 font-mono text-[11px]" data-crypto-status>
        <span className={tone}>● {status}</span>
        <span className="rounded-full border border-amber-500/40 px-2 text-[9.5px] text-amber-300">UNOFFICIAL · PROVISIONAL</span>
        <span className="ml-auto"><ExportLink label="CSV" params={CRYPTO_CSV} className="rounded-full border border-line px-2.5 py-1 text-[10.5px] text-slate-300 hover:text-cyan-300" /></span>
      </div>
      <section aria-label="Crypto pulse" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card k={mc} tip="crypto_total_market_cap" accent="#F59E0B" primary={money(mc?.value, "T")} secondary={<span className="text-slate-400">BTC market cap shown</span>} spark={{ points: sp["CRYPTO:BTC_MCAP"], label: "mcap" }} />
        <Card k={st} tip="crypto_stablecoin_supply" accent="#10B981" primary={money(st?.value, "B", 1)}
          secondary={<>7D {flow(st?.net_flow_7d)} <span className="text-slate-500">· 30D </span>{flow(st?.net_flow_30d)}</>} spark={{ points: sp["CRYPTO:STABLECOIN_SUPPLY"], label: "stable" }} />
        <Card k={fe} tip="crypto_protocol_fees" accent="#06B6D4" primary={`${money(fe?.value, "B", 1)}/yr`}
          secondary={<><span className="text-slate-500">30D momentum </span>{isNum(fe?.momentum_30d_pct) ? <span className={fe!.momentum_30d_pct! < 0 ? "text-rose-300" : "text-emerald-300"}>{fmtNum(fe!.momentum_30d_pct, 1, true)}%</span> : "—"}</>} spark={{ points: sp["CRYPTO:PROTOCOL_FEES_DAILY"], label: "fees" }} />
        <Card k={fg} tip="crypto_fear_greed" accent="#A78BFA" primary={isNum(fg?.value) ? fg!.value!.toFixed(0) : "—"}
          secondary={<><span className="text-slate-300">{fg?.classification ?? ""}</span><span className="text-slate-500"> · 30D avg </span>{isNum(fg?.avg_30d) ? fg!.avg_30d!.toFixed(0) : "—"}</>} spark={{ points: sp["CRYPTO:FEAR_GREED"], label: "fng" }} />
      </section>
      <section className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <GaugeCard data={gg.data} />
        <article className="glass min-w-0 rounded-2xl p-4">
          <h3 className="text-[14px] font-semibold text-slate-50">Liquidity ratios & markets</h3>
          <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 font-mono text-[11px]">
            {kv("liquidity_velocity", (v) => `${v.toFixed(1)}×`, "Liquidity velocity (annualized)")}
            {kv("fee_yield", (v) => `${v.toFixed(1)}%`, "Fee yield (fees / TVL)")}
            {kv("eth_rsi14", (v) => v.toFixed(1), "ETH RSI-14")}
            {kv("stablecoin_to_m2", (v) => `${v.toFixed(2)}%`, "Stablecoin / US M2")}
            {o.markets.map((m) => <div key={m.symbol}><dt className="text-slate-500">{m.symbol} mkt cap</dt><dd className="text-slate-100">{money(m.market_cap_trillions, "T", 3)}</dd></div>)}
            <div><dt className="text-slate-500">24h volume</dt><dd className="text-slate-100">{money(o.total_volume_24h_trillions, "B", 0)}</dd></div>
          </dl>
          {o.checks.map((c) => <p key={c.check_id} className="mt-3 font-mono text-[10px] text-slate-500">Cross-check {c.status} · residual {isNum(c.residual) ? `${(c.residual * 100).toFixed(2)}%` : "—"} (tolerance {isNum(c.tolerance) ? `${c.tolerance * 100}%` : "—"})</p>)}
        </article>
      </section>
      <FoxHedgehogIntelPanel view="crypto" />
      <footer className="border-t border-line pt-3 font-mono text-[10.5px] leading-relaxed text-slate-500">
        Unofficial, provisional market data with native UTC timestamps · no forecasts or trading signals · nulls render as Awaiting Data.{" "}
        {o.attribution.map((a, i) => (
          <span key={a.source}>{i ? " · " : "Sources: "}<a href={a.url} target="_blank" rel="noreferrer" className="underline hover:text-slate-300">{a.source}</a></span>
        ))}
      </footer>
    </div>
  );
}
