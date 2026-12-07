"use client";

import { useMemo, useState } from "react";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { InfoTip } from "@/components/guide/InfoTip";
import { type Comparison, compare, fmtMultiple, type Monthly, toCsv } from "@/lib/compounding";
import { type SeriesState, useBaseline, useSeries } from "@/lib/compoundingApi";
import { ARCHETYPE_TICKERS, ASSET_NAMES, BASKETS, BENCHMARK, CRYPTO_IDS, DEFAULT_BASKET, isCrypto, MAX_TICKERS, MIN_TICKERS, NON_COMPANY, PALETTE, TICKER_RE } from "@/lib/compoundingConfig";
import { FoxHedgehogIntelPanel } from "@/components/intel/FoxHedgehogIntelPanel";
import { Loading } from "@/components/ui";

const fin = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const usd = (v: number | null | undefined) => (fin(v) ? (v < 0 ? "−$" : "$") + Math.abs(Math.round(v)).toLocaleString("en-US") : "—");
const pct = (v: number | null | undefined, d = 2) => (fin(v) ? (v < 0 ? "−" : "") + Math.abs(v * 100).toFixed(d) + "%" : "—");
const pp = (v: number | null | undefined) => (fin(v) ? (v >= 0 ? "+" : "−") + Math.abs(v * 100).toFixed(2) + " pp/yr" : "—");
const signedUsd = (v: number | null | undefined) => (fin(v) ? (v >= 0 ? "+" : "−") + "$" + Math.abs(Math.round(v)).toLocaleString("en-US") : "—");
const monthLabel = (m: string) => new Date(m + "-01T00:00:00Z").toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const tone = (v: number | null | undefined) => (fin(v) ? (v >= 0 ? "text-emerald-300" : "text-rose-300") : "text-slate-500");

const Seg = <T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) => (
  <div role="radiogroup" aria-label={label} className="flex shrink-0 overflow-hidden rounded-full border border-line bg-panel/80 p-0.5">
    {options.map(([k, text]) => (
      <button key={k} type="button" role="radio" aria-checked={value === k} onClick={() => onChange(k)}
        className={"whitespace-nowrap rounded-full px-3 py-1 font-mono text-[10.5px] tracking-wide transition-colors " + (value === k ? "bg-emerald-400 text-ink" : "text-slate-400 hover:text-slate-100")}>{text}</button>
    ))}
  </div>
);

export function CompoundingView({ tickers, years, onChange }: { tickers: string[] | null; years: 5 | 10; onChange: (t: string[], years: 5 | 10) => void }) {
  const basket = tickers && tickers.length >= MIN_TICKERS ? tickers : DEFAULT_BASKET;
  const windowMonths = years * 12;
  const onTickers = (t: string[], y: 5 | 10 = years) => onChange(t, y);
  const [real, setReal] = useState(false);
  const [log, setLog] = useState(false);
  const [m2On, setM2On] = useState(true);
  const [draft, setDraft] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const need = useMemo(() => [...new Set([...basket, BENCHMARK])], [basket]);
  const series = useSeries(need);
  const base = useBaseline();
  const today = new Date().toISOString().slice(0, 10);

  const ok = basket.filter((t) => series[t]?.state === "ok");
  const spyS = series[BENCHMARK];
  const cmp: Comparison | null = useMemo(() => {
    if (!base.data || !ok.length) return null;
    const entries = ok.map((t) => ({ ticker: t, points: (series[t] as { data: { points: Monthly } }).data.points }));
    const spy = spyS?.state === "ok" ? spyS.data.points : null;
    return compare(entries, base.data.cpi, base.data.m2, today, spy, windowMonths);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base.data, ok.join(","), spyS?.state, today, windowMonths, ...ok.map((t) => series[t]?.state)]);

  const set = (next: string[]) => { setMsg(null); onTickers(next.slice(0, MAX_TICKERS)); };
  const add = (raw: string) => {
    const t = raw.trim().toUpperCase();
    if (!t) return;
    if (!TICKER_RE.test(t)) return setMsg("That is not a valid ticker symbol.");
    if (basket.includes(t)) return setMsg(t + " is already in the basket.");
    if (basket.length >= MAX_TICKERS) return setMsg("At most " + MAX_TICKERS + " stocks at once: remove one first.");
    setDraft("");
    set([...basket, t]);
  };
  const remove = (t: string) => (basket.length <= MIN_TICKERS ? setMsg("Keep at least " + MIN_TICKERS + " stocks to compare.") : set(basket.filter((x) => x !== t)));

  const colors = Object.fromEntries(basket.map((t, i) => [t, PALETTE[i % PALETTE.length]]));
  const mode = real ? "r" : "n";
  const ranked = useMemo(() => {
    if (!cmp) return [];
    return [...cmp.cards].sort((a, b) => (b.result ? (real ? b.result.real_end : b.result.nominal_end) : -1) - (a.result ? (real ? a.result.real_end : a.result.nominal_end) : -1));
  }, [cmp, real]);
  const download = () => {
    if (!cmp) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([toCsv(cmp, ok)], { type: "text/csv" }));
    a.download = "ten_year_10k_" + ok.join("_") + ".csv";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const hurdleKey = "hurdle_" + mode, m2Key = "m2_" + mode;
  const loading = basket.some((t) => series[t]?.state === "loading") || (!base.data && !base.error);

  return (
    <div className="space-y-4" data-compounding="">
      {/* picker */}
      <section aria-label="Stock basket" className="glass space-y-2.5 rounded-2xl p-3.5 sm:p-4">
        <div className="flex flex-wrap items-center gap-1.5" data-basket="">
          {basket.map((t, i) => {
            const s = series[t];
            return (
              <span key={t} data-chip={t} className={"inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] " + (s?.state === "error" ? "border-rose-700/60 text-rose-300" : "border-line text-slate-100")}>
                <span aria-hidden className="h-2 w-2 rounded-full" style={{ background: colors[t] ?? PALETTE[i % PALETTE.length] }} />
                {t}
                {s?.state === "loading" && <span className="text-[9px] text-slate-500">…</span>}
                <button type="button" aria-label={"Remove " + t} onClick={() => remove(t)} className="text-slate-500 hover:text-rose-300">×</button>
              </span>
            );
          })}
          <form onSubmit={(e) => { e.preventDefault(); add(draft); }} className="flex items-center gap-1.5">
            <input value={draft} onChange={(e) => setDraft(e.target.value.toUpperCase())} placeholder={basket.length >= MAX_TICKERS ? "5 of 5" : "Add ticker, e.g. NVDA"} aria-label="Add a ticker symbol" disabled={basket.length >= MAX_TICKERS}
              autoCapitalize="characters" autoComplete="off" spellCheck={false}
              className="w-[150px] rounded-full border border-line bg-transparent px-3 py-1 font-mono text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-emerald-400/60 focus:outline-none disabled:opacity-50" />
            <button type="submit" disabled={basket.length >= MAX_TICKERS} className="rounded-full bg-emerald-400 px-3 py-1 font-mono text-[11px] font-semibold text-ink disabled:opacity-40">Add</button>
          </form>
        </div>
        <div className="flex flex-wrap items-center gap-1.5" data-baskets="">
          {BASKETS.map((b) => (
            <button key={b.id} type="button" onClick={() => { setMsg(null); onTickers([...b.tickers], b.years ?? years); }}
              className="rounded-full border border-line px-3 py-1 font-mono text-[10.5px] text-slate-300 hover:border-emerald-400/60 hover:text-emerald-200">
              {b.label}: {b.tickers.join(" · ")}
            </button>
          ))}
          <button type="button" onClick={() => set([...DEFAULT_BASKET])} className="rounded-full border border-line px-3 py-1 font-mono text-[10.5px] text-slate-400 hover:text-slate-100">Reset default</button>
        </div>
        <div className="flex flex-wrap items-center gap-1" aria-label="Starter tickers">
          <span className="font-mono text-[10px] text-slate-500">Starters:</span>
          {ARCHETYPE_TICKERS.filter((t) => !basket.includes(t)).map((t) => (
            <button key={t} type="button" onClick={() => add(t)} disabled={basket.length >= MAX_TICKERS} className="rounded-full border border-line px-2 py-0.5 font-mono text-[10px] text-slate-400 hover:text-emerald-200 disabled:opacity-40">+ {t}</button>
          ))}
        </div>
        {msg && <p role="status" className="font-mono text-[10.5px] text-amber-300">{msg}</p>}
      </section>

      {/* controls */}
      <div className="flex flex-wrap items-center gap-2" data-controls="">
        <Seg label="Horizon" value={years === 5 ? "5" : "10"} options={[["5", "5Y"], ["10", "10Y"]]} onChange={(v) => onTickers(basket, v === "5" ? 5 : 10)} />
        <Seg label="Dollar basis" value={real ? "real" : "nominal"} options={[["nominal", "Nominal $"], ["real", "Real (Inflation-Adjusted) $"]]} onChange={(v) => setReal(v === "real")} />
        <Seg label="Axis scale" value={log ? "log" : "linear"} options={[["linear", "Linear"], ["log", "Log Scale"]]} onChange={(v) => setLog(v === "log")} />
        <button type="button" aria-pressed={m2On} onClick={() => setM2On((x) => !x)} className={"rounded-full border px-3 py-1 font-mono text-[10.5px] " + (m2On ? "border-sky-400/60 text-sky-200" : "border-line text-slate-400")}>+ M2 Supply</button>
        <button type="button" onClick={download} disabled={!cmp} className="ml-auto rounded-full border border-line px-3 py-1 font-mono text-[10.5px] text-slate-300 hover:text-emerald-200 disabled:opacity-40">↓ Export CSV</button>
      </div>

      {base.error && <p className="glass rounded-2xl p-3 font-mono text-[11.5px] text-amber-300" role="alert">Awaiting Data: {base.error} The inflation baseline needs FRED CPIAUCSL.</p>}
      {loading && !cmp && <div className="glass rounded-2xl p-5"><Loading label="Loading ten years of monthly total returns" /></div>}

      {cmp && (
        <>
          {/* hurdle summary */}
          <section className="glass grid gap-2 rounded-2xl p-3.5 sm:grid-cols-3 sm:p-4" aria-label="Inflation hurdle" data-hurdle="">
            <div>
              <div className="eyebrow">Inflation hurdle · CPIAUCSL<InfoTip tipKey="comp_hurdle" label="Inflation hurdle" /></div>
              <div className="mt-1 font-mono text-[22px] font-semibold tabular-nums text-amber-300">{usd(cmp.baseline?.hurdle_end)}</div>
              <div className="font-mono text-[10.5px] text-slate-400">needed in {monthLabel(cmp.end)} to match $10,000 of {monthLabel(cmp.start)} purchasing power</div>
            </div>
            <div>
              <div className="eyebrow">{years}Y CPI inflation</div>
              <div className="mt-1 font-mono text-[22px] font-semibold tabular-nums text-slate-50">{pct(cmp.baseline?.inflation_cagr)}<span className="text-[12px] text-slate-400"> / yr</span></div>
              <div className="font-mono text-[10.5px] text-slate-400">{cmp.baseline?.months} months · FRED, last CPI month {monthLabel(cmp.end)}</div>
              {cmp.baseline && cmp.baseline.cpi_filled.length > 0 && (
                <div className="mt-0.5 font-mono text-[10px] text-amber-300" data-cpi-filled="">
                  CPI not published for {cmp.baseline.cpi_filled.map(monthLabel).join(", ")} (BLS shutdown gap): interpolated between the neighbouring months; the headline start and end values are published figures.
                </div>
              )}
            </div>
            <div>
              <div className="eyebrow">Window</div>
              <div className="mt-1 font-mono text-[15px] font-semibold text-slate-50">{monthLabel(cmp.start)} → {monthLabel(cmp.end)}</div>
              <div className="font-mono text-[10.5px] text-slate-400">month-end adjusted closes (dividends reinvested) · history only, no forecast</div>
            </div>
          </section>

          <Leaderboard ranked={ranked} real={real} colors={colors} cmp={cmp} series={series} />

          {/* chart */}
          <section className="glass rounded-2xl p-3 sm:p-4" aria-label="Wealth curves" data-chart="">
            <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-[13px] font-semibold text-slate-100">$10,000 over the trailing {years} years · {real ? "real (CPI-adjusted) dollars" : "nominal dollars"}</h2>
              <span className="font-mono text-[10px] text-slate-500">UNOFFICIAL Yahoo total returns · FRED CPI &amp; M2</span>
            </div>
            <div className="h-[260px] sm:h-[380px]">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={cmp.rows} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
                  <CartesianGrid stroke="rgba(148,163,184,0.08)" />
                  <XAxis dataKey="date" ticks={cmp.rows.map((r) => r.date as string).filter((d) => d.endsWith("-01"))} tickFormatter={(m: string) => m.slice(0, 4)} stroke="#52525b" tick={{ fontSize: 10, fontFamily: "var(--font-mono)" }} minTickGap={24} />
                  <YAxis scale={log ? "log" : "linear"} domain={log ? ["auto", "auto"] : [0, "auto"]} allowDataOverflow={false} stroke="#52525b" tick={{ fontSize: 10, fontFamily: "var(--font-mono)" }} width={56}
                    tickFormatter={(v: number) => (v >= 1000 ? "$" + (v / 1000).toFixed(v >= 10000 ? 0 : 1) + "K" : "$" + v)} />
                  <Tooltip content={<RankTip cmp={cmp} real={real} colors={colors} tickers={ok} m2On={m2On} />} />
                  <Legend wrapperStyle={{ fontSize: 10 }} formatter={(v: string) => <span className="text-[10.5px] text-slate-300">{v}</span>} />
                  {m2On && <Line type="monotone" dataKey={m2Key} name="M2 money supply" stroke="#38bdf8" strokeWidth={1.4} strokeDasharray="2 3" dot={false} isAnimationActive={false} connectNulls />}
                  <Line type="monotone" dataKey={hurdleKey} name="CPI inflation hurdle" stroke="#f59e0b" strokeWidth={3} strokeDasharray="7 4" dot={false} isAnimationActive={false} connectNulls />
                  {ok.map((t) => <Line key={t} type="monotone" dataKey={mode + ":" + t} name={t} stroke={colors[t]} strokeWidth={2} dot={false} isAnimationActive={false} connectNulls={false} />)}
                </LineChart>
              </ResponsiveContainer>
            </div>
          </section>

          <FoxHedgehogIntelPanel view="compounding" />

          {/* scorecards */}
          <section aria-label="Scorecards" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5" data-scorecards="">
            {ranked.map((k, i) => {
              const r = k.result;
              return (
                <article key={k.ticker} className="glass min-w-0 rounded-2xl p-3.5" data-card={k.ticker} style={{ borderTopColor: (colors[k.ticker] ?? "#64748b") + "88" }}>
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <h3 className="flex items-center gap-1.5 text-[14px] font-semibold text-slate-50"><span className="font-mono text-[11px] text-slate-500">#{i + 1}</span>{k.ticker}</h3>
                    {r?.aligned ? <span className="rounded-full border border-amber-700/60 bg-amber-950/30 px-2 font-mono text-[9px] text-amber-300" title="Less than 10 years of history: the window starts at the first month and the CPI hurdle is rescaled to that start.">Aligned from {r.start}</span>
                      : r ? <span className="rounded-full border border-emerald-700/60 bg-emerald-950/40 px-2 font-mono text-[9px] text-emerald-300">{r.months / 12}Y</span> : <span className="rounded-full border border-dashed border-slate-600 px-2 font-mono text-[9px] text-slate-400">AWAITING DATA</span>}
                  </div>
                  {r ? (
                    <>
                      <div className="mt-1.5 font-mono text-[11px] text-slate-400">$10,000 →</div>
                      <div className="font-mono text-[22px] font-semibold tabular-nums" style={{ color: colors[k.ticker] }}>{usd(real ? r.real_end : r.nominal_end)}</div>
                      <div className="font-mono text-[10px] text-slate-500">{real ? "real, CPI-adjusted" : "nominal"} · {real ? "nominal " + usd(r.nominal_end) : "real " + usd(r.real_end)}</div>
                      <dl className="mt-2 space-y-1 font-mono text-[10.5px]">
                        <div className="flex justify-between gap-2"><dt className="text-slate-400">CAGR nominal / real<InfoTip tipKey="comp_real_cagr" label="Real CAGR" /></dt><dd className="text-slate-100">{pct(r.nominal_cagr)} / <span className={tone(r.real_cagr)}>{pct(r.real_cagr)}</span></dd></div>
                        <div className="flex justify-between gap-2"><dt className="text-slate-400">Beat inflation by</dt><dd className={tone(r.real_gain_per_year)}>{signedUsd(r.real_gain_per_year)}/yr</dd></div>
                        <div className="flex justify-between gap-2"><dt className="text-slate-400">Spread vs inflation</dt><dd className={tone(r.spread_vs_inflation)}>{pp(r.spread_vs_inflation)}</dd></div>
                        <div className="flex justify-between gap-2"><dt className="text-slate-400">Spread vs S&amp;P 500 (SPY)</dt><dd className={k.ticker === BENCHMARK ? "text-slate-500" : tone(r.spread_vs_spy)}>{k.ticker === BENCHMARK ? "benchmark" : pp(r.spread_vs_spy)}</dd></div>
                        <div className="flex justify-between gap-2"><dt className="text-slate-400">Max drawdown<InfoTip tipKey="comp_drawdown" label="Max drawdown" /></dt><dd className="text-rose-300">{pct(r.max_drawdown, 1)}</dd></div>
                        <div className="flex justify-between gap-2"><dt className="text-slate-500">CPI hurdle (this window)</dt><dd className="text-amber-300">{usd(r.hurdle_end)}</dd></div>
                      </dl>
                    </>
                  ) : <p className="mt-2 font-mono text-[11px] text-slate-500">Awaiting Data: {k.reason}</p>}
                  {CRYPTO_IDS[k.ticker] && <a href={"#/crypto/" + CRYPTO_IDS[k.ticker]} className="mt-2 inline-block font-mono text-[10.5px] text-amber-300 underline">Inspect in Crypto view ↗</a>}
                  {!NON_COMPANY.has(k.ticker) && <a href={"#/company/" + k.ticker} className="mt-2 inline-block font-mono text-[10.5px] text-violet-300 underline">Inspect in Company Micro-Radar ↗</a>}
                </article>
              );
            })}
          </section>
        </>
      )}

      {basket.filter((t) => series[t]?.state === "error").map((t) => (
        <p key={t} role="alert" className="glass rounded-2xl px-3 py-2 font-mono text-[11px] text-rose-300">{t}: {(series[t] as { error: string }).error}. Awaiting Data: it is left out of the chart.</p>
      ))}

      <footer className="border-t border-line pt-3 font-mono text-[10.5px] leading-relaxed text-slate-500">
        Historical only: what $10,000 actually became over the window, never a forecast, price target or recommendation. Prices: Yahoo Finance split- and dividend-adjusted month-end closes
        (unofficial, delayed; starters pre-cached at build time, other symbols fetched live). Inflation: FRED CPIAUCSL (a monthly average, paired with the month-end price of the same month). M2: FRED M2SL.
        The current partial month is excluded. Max drawdown is measured on month-end values.
      </footer>
    </div>
  );
}

/** "$10K Became" leaderboard: every asset ranked by ending value, with the CPI hurdle as the muted dashed baseline row. */
function Leaderboard({ ranked, real, colors, cmp, series }: {
  ranked: Comparison["cards"]; real: boolean; colors: Record<string, string>; cmp: Comparison; series: Record<string, SeriesState>;
}) {
  const b = cmp.baseline;
  const months = b?.months ?? 0;
  return (
    <section aria-label="$10K became" data-leaderboard="" className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
        <h2 className="text-[13px] font-semibold text-slate-100">$10K became · {months / 12}Y · {real ? "real, CPI-adjusted" : "nominal"}</h2>
        <span className="font-mono text-[10px] text-slate-500">{monthLabel(cmp.start)} → {monthLabel(cmp.end)} · total return, dividends reinvested</span>
      </div>
      {ranked.map((k, i) => {
        const r = k.result;
        const s = series[k.ticker];
        const crypto = s?.state === "ok" ? s.data.assetType === "crypto" : isCrypto(k.ticker);
        const mult = r ? (real ? r.real_multiple : r.multiple) : null;
        const rate = r ? (real ? r.real_cagr : r.nominal_cagr) : null;
        const end = r ? (real ? r.real_end : r.nominal_end) : null;
        return (
          <div key={k.ticker} data-lb-row={k.ticker} className="flex items-center gap-3 rounded-xl border border-line py-2.5 pl-0 pr-3.5" style={{ background: "#0D1424" }}>
            <span aria-hidden className="h-10 w-1 shrink-0 self-stretch rounded-r-full" style={{ background: colors[k.ticker] ?? "#64748b", width: 4 }} />
            <span className="w-5 shrink-0 text-center font-mono text-[11px] text-slate-500">{i + 1}</span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="font-mono text-[14px] font-semibold text-slate-50">{k.ticker}</span>
                {ASSET_NAMES[k.ticker] && <span className="truncate text-[11.5px] text-slate-400">{ASSET_NAMES[k.ticker]}</span>}
                <span className={"rounded-full border px-1.5 font-mono text-[8.5px] " + (crypto ? "border-amber-700/60 text-amber-300" : "border-slate-600 text-slate-300")}>{crypto ? "CRYPTO" : "STOCK"}</span>
                {r?.aligned && <span className="rounded-full border border-amber-700/60 bg-amber-950/30 px-1.5 font-mono text-[8.5px] text-amber-300" title="Less history than the selected horizon: the window starts at the first month and the CPI hurdle is rescaled to it.">Aligned from {r.start}</span>}
              </div>
              <div className="mt-0.5 font-mono text-[12.5px] tabular-nums text-slate-200" data-lb-rate="">
                {fmtMultiple(mult)} · <span className={tone(rate)}>{fin(rate) ? (rate * 100).toFixed(1) + "% / yr" : "—"}</span>
              </div>
            </div>
            <div className="shrink-0 text-right font-mono text-[20px] font-semibold tabular-nums sm:text-[24px]" style={{ color: colors[k.ticker] }} data-lb-end="">{r ? usd(end) : "Awaiting Data"}</div>
          </div>
        );
      })}
      {b && (
        <div data-lb-cpi="" className="flex items-center gap-3 rounded-xl border border-dashed border-amber-700/50 py-2.5 pl-3 pr-3.5" style={{ background: "rgba(13,20,36,0.55)" }}>
          <span className="w-5 shrink-0 text-center font-mono text-[11px] text-amber-400/70">—</span>
          <div className="min-w-0 flex-1">
            <div className="font-mono text-[13px] font-semibold text-amber-300">US CPI Inflation Hurdle</div>
            <div className="mt-0.5 font-mono text-[12.5px] tabular-nums text-slate-400">
              {real ? "1.00x · 0.0% / yr" : fmtMultiple(b.hurdle_end / 10000) + " · " + (fin(b.inflation_cagr) ? (b.inflation_cagr * 100).toFixed(1) + "% / yr" : "—")}
            </div>
            <div className="font-mono text-[9.5px] text-slate-500">{real ? "real dollars hold $10,000 of purchasing power constant; " + usd(b.hurdle_end) + " nominal is needed today" : "needed today just to match $10,000 of purchasing power " + months / 12 + " years ago"}</div>
          </div>
          <div className="shrink-0 text-right font-mono text-[20px] font-semibold tabular-nums text-amber-300 sm:text-[24px]">{real ? usd(10000) : usd(b.hurdle_end)}</div>
        </div>
      )}
    </section>
  );
}

/** Hover tooltip: every asset ranked by dollar value on that date, with its real gain above inflation. */
function RankTip({ active, label, payload, cmp, real, colors, tickers, m2On }: {
  active?: boolean; label?: string; payload?: unknown; cmp: Comparison; real: boolean; colors: Record<string, string>; tickers: string[]; m2On: boolean;
}) {
  void payload;
  if (!active || !label) return null;
  const row = cmp.rows.find((r) => r.date === label);
  if (!row) return null;
  const m = real ? "r" : "n";
  const items = tickers.map((t) => ({ t, v: row[m + ":" + t] as number | null, real: row["r:" + t] as number | null })).filter((x) => fin(x.v)).sort((a, b) => (b.v as number) - (a.v as number));
  return (
    <div className="rounded-xl border border-line p-2.5 font-mono text-[10.5px] shadow-xl" style={{ background: "#0D1424" }}>
      <div className="mb-1 text-slate-300">{monthLabel(label)} · {real ? "real" : "nominal"} $</div>
      {items.map((x, i) => (
        <div key={x.t} className="flex items-center justify-between gap-3">
          <span className="flex items-center gap-1.5"><span className="text-slate-500">{i + 1}</span><span className="h-2 w-2 rounded-full" style={{ background: colors[x.t] }} />{x.t}</span>
          <span className="text-slate-100">{usd(x.v)} <span className={tone((x.real as number) - 10000)}>({signedUsd((x.real as number) - 10000)} real)</span></span>
        </div>
      ))}
      <div className="mt-1 flex items-center justify-between gap-3 border-t border-line pt-1 text-amber-300"><span>CPI hurdle</span><span>{usd(row["hurdle_" + m] as number | null)}</span></div>
      {m2On && <div className="flex items-center justify-between gap-3 text-sky-300"><span>M2 index</span><span>{usd(row["m2_" + m] as number | null)}</span></div>}
    </div>
  );
}
