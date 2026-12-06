// 10Y $10K: trailing-window compounding of $10,000 (split- and dividend-adjusted total return) against CPI and M2. Historical only:
// no forecast, projection or target. TypeScript twin of us_macro_monitor/analytics/compounding.py; tests/fixtures/compounding/reference.json
// (computed by Python) must match this to 1e-9. Missing inputs give null, never 0, NaN or Infinity.
import { isCrypto } from "./compoundingConfig";

export type Monthly = [string, number][]; // ascending [YYYY-MM, value]
export const START = 10_000;
export const WINDOW_MONTHS = 120;
export const MIN_MONTHS = 12;

export const monthIndex = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
export const monthStr = (i: number) => `${String(Math.floor(i / 12)).padStart(4, "0")}-${String((i % 12) + 1).padStart(2, "0")}`;
export const shift = (m: string, n: number) => monthStr(monthIndex(m) + n);
const ok = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x > 0;

/** Ascending, one value per month (the last wins), finite and positive only. */
export function clean(points: [string, number | null | undefined][]): Monthly {
  const by = new Map<string, number>();
  for (const [m, v] of points) if (ok(v)) by.set(m, v);
  return [...by.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}
/** Drop the calendar month containing `today` (YYYY-MM-DD): a partial month's close is not a month-end value. */
export const completedMonths = (pts: Monthly, today: string): Monthly => pts.filter(([m]) => m < today.slice(0, 7));

export function cagr(startV: number, endV: number, months: number): number | null {
  if (!ok(startV) || !ok(endV) || months <= 0) return null;
  const r = Math.pow(endV / startV, 12 / months) - 1;
  return Number.isFinite(r) ? r : null;
}
export function maxDrawdown(values: number[]): number | null {
  if (!values.length || !values.every(ok)) return null;
  let peak = values[0], worst = 0;
  for (const v of values) { peak = Math.max(peak, v); worst = Math.min(worst, v / peak - 1); }
  return worst;
}
/** CPI with interior gaps filled by straight-line interpolation between the published neighbours (BLS published no October 2025 CPI). The
 *  window's first and last month must be published; a gap over `maxGap` months is not bridged. Filled months are reported. */
export function fillCpi(cpi: Map<string, number>, start: string, end: string, maxGap = 2): { map: Map<string, number>; filled: string[] } | null {
  if (!cpi.has(start) || !cpi.has(end)) return null;
  const s = monthIndex(start), e = monthIndex(end);
  const have: number[] = [];
  for (let i = s; i <= e; i++) if (cpi.has(monthStr(i))) have.push(i);
  const map = new Map<string, number>(), filled: string[] = [];
  for (let i = s; i <= e; i++) {
    const m = monthStr(i);
    if (cpi.has(m)) { map.set(m, cpi.get(m)!); continue; }
    const lo = Math.max(...have.filter((j) => j < i)), hi = Math.min(...have.filter((j) => j > i));
    if (hi - lo - 1 > maxGap) return null;
    const a = cpi.get(monthStr(lo))!, b = cpi.get(monthStr(hi))!;
    map.set(m, a + ((b - a) * (i - lo)) / (hi - lo)); filled.push(m);
  }
  return { map, filled };
}
export function windowStart(first: string, end: string, window = WINDOW_MONTHS): { start: string; aligned: boolean } {
  const want = shift(end, -window);
  return first > want ? { start: first, aligned: true } : { start: want, aligned: false };
}

export interface Compounded {
  start: string; end: string; months: number; aligned: boolean;
  nominal_end: number; real_end: number; hurdle_end: number;
  nominal_cagr: number | null; real_cagr: number | null; inflation_cagr: number | null;
  spread_vs_inflation: number | null; real_gain_per_year: number; max_drawdown: number | null; spread_vs_spy: number | null;
  cpi_filled: string[]; // interior CPI months that were not published and were interpolated
  // leaderboard fields (BLOCK 04B), identical to Python: multiple = ending value / $10,000, cagr_pct in percent, the CPI hurdle for the same window
  multiple: number; cagr_pct: number | null; ending_value: number; real_multiple: number;
  cpi_hurdle_multiple: number; cpi_hurdle_cagr: number | null; cpi_hurdle_ending: number;
}
export function compound(prices: Monthly, cpi: Monthly, end: string, window = WINDOW_MONTHS, spy?: Monthly | null): Compounded | null {
  const p = new Map(clean(prices)), c0 = new Map(clean(cpi));
  const firsts = [...p.keys()].filter((m) => m <= end).sort();
  if (!firsts.length) return null;
  const { start, aligned } = windowStart(firsts[0], end, window);
  const n = monthIndex(end) - monthIndex(start);
  if (n < MIN_MONTHS || !p.has(start) || !p.has(end)) return null;
  const fc = fillCpi(c0, start, end);
  if (!fc) return null;
  const c = fc.map;
  const months: string[] = [];
  for (let i = monthIndex(start); i <= monthIndex(end); i++) months.push(monthStr(i));
  if (months.some((m) => !p.has(m))) return null; // price gaps are never imputed
  const wealth = months.map((m) => (START * p.get(m)!) / p.get(start)!);
  const real = months.map((m, i) => (wealth[i] * c.get(start)!) / c.get(m)!);
  const hurdleEnd = (START * c.get(end)!) / c.get(start)!;
  const nomC = cagr(START, wealth[wealth.length - 1], n), inflC = cagr(c.get(start)!, c.get(end)!, n), realC = cagr(START, real[real.length - 1], n);
  let spread: number | null = null;
  if (spy && nomC !== null) {
    const s = new Map(clean(spy));
    if (s.has(start) && s.has(end)) { const sc = cagr(s.get(start)!, s.get(end)!, n); spread = sc === null ? null : nomC - sc; }
  }
  return { start, end, months: n, aligned, nominal_end: wealth[wealth.length - 1], real_end: real[real.length - 1], hurdle_end: hurdleEnd,
    nominal_cagr: nomC, real_cagr: realC, inflation_cagr: inflC, spread_vs_inflation: nomC === null || inflC === null ? null : nomC - inflC,
    real_gain_per_year: (real[real.length - 1] - START) / (n / 12), max_drawdown: maxDrawdown(wealth), spread_vs_spy: spread, cpi_filled: fc.filled,
    multiple: wealth[wealth.length - 1] / START, cagr_pct: nomC === null ? null : nomC * 100, ending_value: wealth[wealth.length - 1], real_multiple: real[real.length - 1] / START,
    cpi_hurdle_multiple: hurdleEnd / START, cpi_hurdle_cagr: inflC, cpi_hurdle_ending: hurdleEnd };
}

// ---- input normalization ----------------------------------------------------------------------------------------------------
export interface SeriesPayload { symbol: string; points: Monthly; currency: string | null; source: string; retrieved_at: string | null; basis: "UNOFFICIAL"; assetType: "stock" | "crypto" }
/** "7.59x": the multiple of the starting $10,000, two decimals. */
export const fmtMultiple = (x: number | null | undefined) => (typeof x === "number" && Number.isFinite(x) ? x.toFixed(2) + "x" : "—");
const rec = (x: unknown): Record<string, unknown> => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

/** Raw Yahoo chart JSON (from the /px proxy) -> monthly adjusted closes. A bar stamped at local midnight of the month's first trading day
 *  lands in its month when 12 h are added (04:00 / 05:00 UTC in New York across DST, the previous evening in UTC for Asia). */
export function parseYahooChart(payload: unknown, ticker: string): SeriesPayload {
  const chart = rec(rec(payload).chart);
  if (chart.error) throw new Error(String(rec(chart.error).description ?? "Yahoo returned an error"));
  const res = rec(arr(chart.result)[0]);
  const meta = rec(res.meta), ind = rec(res.indicators);
  const ts = arr(res.timestamp);
  const adj = arr(rec(arr(ind.adjclose)[0]).adjclose);
  const closes = adj.length ? adj : arr(rec(arr(ind.quote)[0]).close);   // instruments without dividends carry no separate adjclose
  const pts: [string, number | null][] = [];
  ts.forEach((t, i) => {
    const v = closes[i];
    if (typeof t !== "number" || typeof v !== "number") return;
    const d = new Date((t + 12 * 3600) * 1000);
    pts.push([`${String(d.getUTCFullYear()).padStart(4, "0")}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`, v]);
  });
  const points = clean(pts);
  if (points.length < 2) throw new Error(`not enough monthly history for ${ticker}`);
  return { symbol: String(meta.symbol ?? ticker).toUpperCase(), points, currency: typeof meta.currency === "string" ? meta.currency : null,
    source: "Yahoo Finance chart API (unofficial, delayed)", retrieved_at: null, basis: "UNOFFICIAL", assetType: isCrypto(ticker) ? "crypto" : "stock" };
}
/** Accepts the build-time / local-API shape ({months, adj}) or a raw Yahoo chart payload. */
export function normalizeSeries(json: unknown, ticker: string): SeriesPayload {
  const o = rec(json);
  if (o.chart) return parseYahooChart(json, ticker);
  const months = arr(o.months), adj = arr(o.adj);
  const points = clean(months.map((m, i) => [String(m), adj[i] as number] as [string, number]));
  if (points.length < 2) throw new Error(`not enough monthly history for ${ticker}`);
  return { symbol: String(o.symbol ?? ticker).toUpperCase(), points, currency: typeof o.currency === "string" ? o.currency : null,
    source: String(o.source ?? "Yahoo Finance"), retrieved_at: typeof o.retrieved_at === "string" ? o.retrieved_at : null, basis: "UNOFFICIAL",
    assetType: o.asset_type === "crypto" || isCrypto(ticker) ? "crypto" : "stock" };
}

// ---- comparison: scorecards + chart rows ------------------------------------------------------------------------------------
export interface Entry { ticker: string; points: Monthly }
export interface Comparison {
  end: string;
  start: string; // common window start (120 months before `end`)
  cpiMonths: Monthly;
  baseline: { hurdle_end: number; inflation_cagr: number | null; months: number; cpi_filled: string[] } | null;
  cards: { ticker: string; result: Compounded | null; reason: string | null }[];
  rows: Record<string, number | string | null>[]; // one per month: date, hurdle_n/r, m2_n/r, n:T / r:T
}
/** All series are cut to the same last completed month; each ticker gets its own start when it has under 10 years of history. */
export function compare(entries: Entry[], cpi: Monthly, m2: Monthly, today: string, spy: Monthly | null, window = WINDOW_MONTHS): Comparison | null {
  const c = clean(cpi);
  if (!c.length) return null;
  const lasts = entries.map((e) => completedMonths(clean(e.points), today).at(-1)?.[0]).filter((x): x is string => !!x);
  const end = [c[c.length - 1][0], ...lasts].sort()[0];
  const start = shift(end, -window);
  const cpiFill = fillCpi(new Map(c), start, end);
  const cm = cpiFill ? cpiFill.map : new Map(c), m2m = new Map(clean(m2));
  const done = (pts: Monthly) => completedMonths(clean(pts), today);
  const spyDone = spy ? done(spy) : null;
  const cards = entries.map((e) => {
    const r = compound(done(e.points), c, end, window, spyDone);
    return { ticker: e.ticker, result: r, reason: r ? null : "Less than 12 months of monthly history, or a month is missing." };
  });
  const rows: Comparison["rows"] = [];
  const maps = entries.map((e) => new Map(done(e.points)));
  const startOf = cards.map((k) => k.result?.start ?? null);
  for (let i = monthIndex(start); i <= monthIndex(end); i++) {
    const m = monthStr(i);
    const row: Comparison["rows"][number] = { date: m };
    const c0 = cm.get(start), cmv = cm.get(m);
    row.hurdle_n = c0 && cmv ? (START * cmv) / c0 : null;
    row.hurdle_r = c0 && cmv ? START : null;
    const m0 = m2m.get(start), mv = m2m.get(m);
    row.m2_n = m0 && mv ? (START * mv) / m0 : null;
    row.m2_r = m0 && mv && c0 && cmv ? (START * mv * c0) / (m0 * cmv) : null;
    entries.forEach((e, k) => {
      const s = startOf[k];
      const p0 = s ? maps[k].get(s) : undefined, pm = maps[k].get(m), cs = s ? cm.get(s) : undefined;
      const live = s !== null && m >= s && p0 && pm && cs && cmv;
      row[`n:${e.ticker}`] = live ? (START * pm!) / p0! : null;
      row[`r:${e.ticker}`] = live ? (START * pm! * cs!) / (p0! * cmv!) : null;
    });
    rows.push(row);
  }
  const b = clean(cpi);
  const baseHurdle = cm.get(end) && cm.get(start) ? (START * cm.get(end)!) / cm.get(start)! : null;
  return { end, start, cpiMonths: b, rows, cards,
    baseline: baseHurdle === null ? null : { hurdle_end: baseHurdle, inflation_cagr: cagr(cm.get(start)!, cm.get(end)!, monthIndex(end) - monthIndex(start)), months: monthIndex(end) - monthIndex(start), cpi_filled: cpiFill?.filled ?? [] } };
}

export const CSV_NOTE = "UNOFFICIAL Yahoo adjusted closes (total return) deflated by FRED CPIAUCSL; historical only";
export function toCsv(cmp: Comparison, tickers: string[]): string {
  const f = (x: unknown, d = 2) => (typeof x === "number" && Number.isFinite(x) ? x.toFixed(d) : "");
  const head = ["month", "cpi_hurdle_nominal", "m2_index_nominal", ...tickers.flatMap((t) => [`${t}_nominal`, `${t}_real`])];
  const lines = [head.join(",")];
  for (const r of cmp.rows) lines.push([r.date, f(r.hurdle_n), f(r.m2_n), ...tickers.flatMap((t) => [f(r[`n:${t}`]), f(r[`r:${t}`])])].join(","));
  return lines.join("\n") + "\n";
}
