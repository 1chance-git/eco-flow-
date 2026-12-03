"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Area, Bar, CartesianGrid, ComposedChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { ApiError, browserDeps, buildCsv, buildXray, type Xray } from "@/lib/cryptoSearch";
import { fmtNum, isNum } from "@/lib/format";

import { InfoTip } from "../guide/InfoTip";
import { Loading } from "../ui";

const usd = (v: number | null | undefined, d = 2): string => {
  if (!isNum(v)) return "—";
  const a = Math.abs(v), s = v < 0 ? "−" : "";
  if (a >= 1e12) return `${s}$${(a / 1e12).toFixed(d)}T`;
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(d)}B`;
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(d)}M`;
  if (a >= 1e3) return `${s}$${(a / 1e3).toFixed(1)}K`;
  return `${s}$${a.toFixed(a < 1 ? 4 : 2)}`;
};
const chg = (v: number | null) => (isNum(v) ? <span className={v < 0 ? "text-rose-300" : "text-emerald-300"}>{v > 0 ? "+" : v < 0 ? "−" : ""}{Math.abs(v).toFixed(1)}%</span> : <span className="text-slate-500">—</span>);


const Pill = ({ tone, children }: { tone: "ok" | "warn" | "off"; children: React.ReactNode }) => (
  <span className={`shrink-0 rounded-full border px-1.5 font-mono text-[9px] ${tone === "ok" ? "border-emerald-500/40 text-emerald-300" : tone === "warn" ? "border-amber-500/50 text-amber-300" : "border-dashed border-slate-600 text-slate-400"}`}>{children}</span>
);

function Card({ title, tip, badge, accent, children }: { title: string; tip: string; badge: React.ReactNode; accent: string; children: React.ReactNode }) {
  return (
    <article className="glass relative flex min-w-0 flex-col gap-1.5 overflow-hidden rounded-2xl p-3 pl-4 sm:p-4 sm:pl-5" style={{ borderTopColor: `${accent}66` }} data-xray-card={tip}>
      <span aria-hidden className="absolute bottom-3 left-0 top-3 w-[2px] rounded-full" style={{ background: accent }} />
      <div className="flex items-start justify-between gap-2"><h3 className="eyebrow min-w-0">{title}<InfoTip tipKey={tip} label={title} /></h3>{badge}</div>
      {children}
    </article>
  );
}
const Big = ({ children }: { children: React.ReactNode }) => <div className="font-mono text-[22px] font-semibold leading-none tabular-nums text-slate-50 sm:text-[26px]">{children}</div>;
const Sub = ({ children }: { children: React.ReactNode }) => <div className="min-h-[16px] font-mono text-[11px] leading-snug text-slate-300">{children}</div>;
const Await = ({ why }: { why?: string }) => <div className="font-mono text-[12px] text-slate-500">Awaiting Data{why ? <span className="text-[10px]"> · {why}</span> : null}</div>;

export function CryptoXray({ id }: { id: string }) {
  const deps = useMemo(() => (typeof window === "undefined" ? null : browserDeps()), []);
  const [x, setX] = useState<Xray | null>(null);
  const [err, setErr] = useState<{ msg: string; rl: boolean } | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!deps) return;
    let live = true;
    setLoading(true); setErr(null);
    buildXray(id, deps).then((r) => live && (setX(r), setLoading(false)), (e) => {
      if (!live) return;
      setX(null); setLoading(false);
      setErr({ rl: e instanceof ApiError && e.rateLimited, msg: e instanceof ApiError ? (e.rateLimited ? "CoinGecko's free rate limit was reached (HTTP 429)." : e.status === 404 ? "That asset was not found on CoinGecko." : `CoinGecko returned an error (${e.message}).`) : "Could not reach CoinGecko." });
    });
    return () => { live = false; };
  }, [id, deps, tick]);

  const download = useCallback(() => {
    if (!x || x.daily.state !== "ok") return;
    const blob = new Blob([buildCsv(x.daily.data)], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = `crypto_${x.coin.id}_30d.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }, [x]);

  const rows = useMemo(() => (x && x.daily.state === "ok" ? x.daily.data.points.map((p) => ({ t: Date.parse(p.date + "T00:00:00Z"), marketCap: p.marketCap, velocity: p.velocity === null ? null : p.velocity * 100 })) : []), [x]);

  if (loading && !x) return <Loading label="Loading asset" />;
  if (err) return (
    <div className="glass rounded-2xl p-4 font-mono text-[12px] text-amber-300" role="alert">
      {err.msg} {err.rl ? "Free public limits apply; try again in a minute." : ""}
      <button type="button" onClick={() => setTick((t) => t + 1)} className="ml-3 rounded-full border border-line px-3 py-1 text-[11px] text-slate-200 hover:text-amber-200">Retry</button>
    </div>
  );
  if (!x) return null;

  const c = x.coin, d = x.dilution;
  const fetched = new Date(x.fetchedAt).toISOString().slice(11, 16) + " UTC";
  const proto = x.protocol.state === "ok" ? x.protocol.data : null;
  return (
    <section aria-label={`${c.name} fundamental X-Ray`} className="space-y-3" data-xray={c.id}>
      <header className="glass flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl px-4 py-2.5">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {c.image && <img src={c.image} alt="" width={28} height={28} className="h-7 w-7 rounded-full" />}
        <h2 className="text-[16px] font-semibold text-slate-50">{c.name} <span className="font-mono text-[12px] text-amber-200">{c.symbol}</span></h2>
        <span className="font-mono text-[11px] text-slate-400">{c.rank ? `Rank #${c.rank}` : "Unranked"}</span>
        <span className="font-mono text-[12px] tabular-nums text-slate-100">{usd(c.price, 2)}</span>
        <Pill tone="warn">UNOFFICIAL</Pill>
        {x.origins.coin === "snapshot" && <Pill tone="warn">CACHED SNAPSHOT</Pill>}
        {x.origins.coin === "paprika" && <Pill tone="warn">FALLBACK · COINPAPRIKA</Pill>}
        {x.coinStale && <Pill tone="warn">STALE · rate limited</Pill>}
        <span className="ml-auto font-mono text-[10px] text-slate-500">
          {x.origins.coin === "snapshot" ? `Build-time snapshot ${x.snapshotAt?.slice(0, 16).replace("T", " ")} UTC · live CoinGecko was unavailable` : x.origins.coin === "paprika" ? `CoinPaprika · CoinGecko was unavailable · fetched ${fetched}` : `CoinGecko + DeFiLlama · fetched ${fetched}`}
          {x.origins.coin === "live" && (x.origins.daily === "snapshot" || x.origins.llama === "snapshot") ? ` · ${[x.origins.daily === "snapshot" ? "chart" : "", x.origins.llama === "snapshot" ? "DeFiLlama" : ""].filter(Boolean).join(" + ")} from build snapshot` : ""}
        </span>
      </header>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card title="Market Cap & Rank" tip="crypto_xray_mcap" accent="#F59E0B" badge={x.origins.coin === "live" ? <Pill tone="ok">UNOFFICIAL</Pill> : null}>
          <Big>{usd(c.mcap)}</Big>
          <Sub>{c.rank ? `Rank #${c.rank}` : "Unranked"} · 24h {chg(c.mcapChg24h ?? c.chg24h)} · 7d {chg(c.chg7d)}</Sub>
        </Card>

        <Card title="Supply Overhang (Mkt Cap / FDV)" tip="crypto_xray_fdv" accent="#A78BFA" badge={isNum(d.mcapToFdv) ? <Pill tone="ok">{d.fdvSource === "derived" ? "DERIVED" : x.origins.coin === "live" ? "UNOFFICIAL" : "SNAPSHOT"}</Pill> : <Pill tone="off">AWAITING DATA</Pill>}>
          {isNum(d.mcapToFdv) ? (
            <>
              <Big>{(d.mcapToFdv * 100).toFixed(1)}%</Big>
              <div className="h-2 overflow-hidden rounded-full bg-white/5" role="img" aria-label={`circulating ${d.circulatingPct?.toFixed(0)} percent`}>
                <div className="h-full rounded-full" style={{ width: `${Math.min(100, d.mcapToFdv * 100)}%`, background: "linear-gradient(90deg,#A78BFA,#F59E0B)" }} />
              </div>
              <Sub>
                Circulating {isNum(d.circulatingPct) ? `${d.circulatingPct.toFixed(1)}%` : "—"} of {d.basis === "max" ? "max" : "total"} supply · FDV {usd(d.fdv)}
                <span className="text-slate-500"> · not yet circulating {usd(d.overhangUsd)} ({isNum(d.overhangPct) ? `${d.overhangPct.toFixed(1)}%` : "—"})</span>
              </Sub>
            </>
          ) : <Await why={d.basis ? "supply figures inconsistent or incomplete" : "no max / total supply published"} />}
        </Card>

        <Card title="Liquidity Velocity (24h Vol / Mkt Cap)" tip="crypto_xray_velocity" accent="#06B6D4" badge={!isNum(x.velocity) ? <Pill tone="off">AWAITING DATA</Pill> : x.origins.coin === "live" ? <Pill tone="ok">UNOFFICIAL</Pill> : null}>
          <Big>{isNum(x.velocity) ? `${(x.velocity * 100).toFixed(1)}%` : "—"}</Big>
          <Sub>
            24h volume {usd(c.volume24h)} · RSI-14{" "}
            {x.daily.state === "ok" ? (isNum(x.daily.data.rsi14) ? <span className="text-slate-100">{x.daily.data.rsi14.toFixed(1)}</span> : <span className="text-slate-500">needs 15 daily closes</span>)
              : <span className="text-slate-500">Awaiting Data{x.daily.rateLimited ? " (429)" : ""}</span>}
          </Sub>
        </Card>

        <Card title={proto?.state === "chain" ? "Chain TVL & Network Fees (DeFiLlama)" : "On-Chain Fees & TVL (DeFiLlama)"} tip="crypto_xray_fees" accent="#10B981"
          badge={x.protocol.state !== "ok" ? <Pill tone="off">AWAITING DATA</Pill> : proto?.state === "base_layer" ? <Pill tone="off">NO PROTOCOL</Pill>
            : proto?.state === "chain" || proto?.feesState === "ok" ? (x.origins.llama === "live" ? <Pill tone="ok">UNOFFICIAL</Pill> : null) : <Pill tone="off">AWAITING DATA</Pill>}>
          {x.protocol.state !== "ok" ? <Await why={x.protocol.reason} />
            : proto?.state === "chain" && proto.chain ? (
              <>
                <Big>{usd(proto.chain.tvlUsd)}</Big>
                <Sub>
                  Chain TVL · Network fees {isNum(proto.chain.annualFeesUsd) ? `${usd(proto.chain.annualFeesUsd, 1)}/yr` : <span className="text-slate-500">Awaiting Data</span>}
                  <span className="text-slate-500"> · Fees / mkt cap </span>{isNum(proto.chain.feeToMcapPct) ? `${proto.chain.feeToMcapPct.toFixed(2)}%` : "—"}
                </Sub>
                <div className="truncate font-mono text-[9.5px] text-slate-500">{proto.chain.name} chain{proto.chain.tvlDate ? ` · TVL ${proto.chain.tvlDate}` : ""}{x.protocol.stale ? " · stale" : ""}</div>
              </>
            )
            : proto?.state === "base_layer" ? (
              <>
                <Big><span className="text-[17px] sm:text-[19px]">Base Layer / Non-Protocol Asset</span></Big>
                <Sub><span className="text-slate-400">No DeFiLlama chain or protocol is linked to this asset, so there are no fees or TVL to show.</span></Sub>
              </>
            ) : proto ? (
              <>
                <Big>{proto.feesState === "ok" ? `${usd(proto.annualFeesUsd, 1)}/yr` : "Awaiting Data"}</Big>
                <Sub>
                  TVL {usd(proto.tvlUsd)} · Fee yield {isNum(proto.feeYieldPct) ? `${proto.feeYieldPct.toFixed(1)}%` : "—"}
                  {proto.feesState !== "ok" && <span className="text-slate-500"> · fees: {proto.feesReason}</span>}
                </Sub>
                <div className="truncate font-mono text-[9.5px] text-slate-500" title={proto.names.join(", ")}>{proto.names.join(" · ")} · matched by {proto.matchedBy === "gecko_id" ? "CoinGecko id" : proto.matchedBy}{x.protocol.stale ? " · stale" : ""}</div>
              </>
            ) : null}
        </Card>
      </div>

      <article className="glass rounded-2xl p-4" data-xray-chart>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[14px] font-semibold text-slate-50">30-Day Market Cap & Volume Velocity</h3>
            <p className="font-mono text-[10px] text-slate-500">Daily 00:00 UTC readings · area = market cap (left) · bars = 24h volume / market cap, % (right) · UNOFFICIAL</p>
          </div>
          <button type="button" onClick={download} disabled={x.daily.state !== "ok"} className="rounded-full border border-line px-3 py-1 font-mono text-[10.5px] text-slate-300 hover:text-amber-200 disabled:opacity-40">↓ Export CSV</button>
        </div>
        {x.daily.state !== "ok" ? <div className="mt-3"><Await why={x.daily.reason} /></div> : rows.length < 2 ? <div className="mt-3"><Await why="not enough daily points" /></div> : (
          <div className="mt-2 h-60">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={rows} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
                <CartesianGrid stroke="rgba(148,163,184,0.08)" />
                <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={(t) => new Date(Number(t)).toISOString().slice(5, 10)} stroke="#52525b" tick={{ fontSize: 10, fontFamily: "var(--font-mono)" }} minTickGap={32} />
                <YAxis yAxisId="left" stroke="#52525b" tick={{ fontSize: 10, fontFamily: "var(--font-mono)" }} width={56} tickFormatter={(v) => usd(Number(v), 1)} domain={["auto", "auto"]} />
                <YAxis yAxisId="right" orientation="right" domain={[0, (max: number) => max * 3]} stroke="#52525b" tick={{ fontSize: 10, fontFamily: "var(--font-mono)" }} width={40} tickFormatter={(v) => `${Number(v).toFixed(0)}%`} />
                <Tooltip contentStyle={{ background: "#0D1424", border: "1px solid rgba(148,163,184,0.18)", borderRadius: 10, fontSize: 11, fontFamily: "var(--font-mono)" }}
                  labelFormatter={(t) => new Date(Number(t)).toISOString().slice(0, 10)}
                  formatter={(v, name) => (name === "marketCap" ? [usd(typeof v === "number" ? v : null), "Market cap"] : [`${fmtNum(typeof v === "number" ? v : null, 1)}%`, "Volume / mkt cap"])} />
                <Bar yAxisId="right" dataKey="velocity" fill="#06B6D4" fillOpacity={0.4} maxBarSize={14} isAnimationActive={false} />
                <Area yAxisId="left" type="monotone" dataKey="marketCap" stroke="#F59E0B" fill="#F59E0B" fillOpacity={0.14} strokeWidth={1.6} isAnimationActive={false} connectNulls />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </article>
    </section>
  );
}
