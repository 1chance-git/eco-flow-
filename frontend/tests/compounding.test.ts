// BLOCK 04: $10,000 compounding on split/dividend-adjusted series, CPI deflation, IPO alignment, no NaN/Infinity.
// Python (us_macro_monitor/analytics/compounding.py) computed tests/fixtures/compounding/reference.json: this must match it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { cagr, clean, compare, compound, completedMonths, fmtMultiple, type Monthly, maxDrawdown, normalizeSeries, parseYahooChart, shift, toCsv, windowStart } from "../lib/compounding";
import { ARCHETYPE_TICKERS, BASKETS, DEFAULT_BASKET, isCrypto, MAX_TICKERS, precachedSeriesUrl, yahooSymbol } from "../lib/compoundingConfig";

const FIX = join(process.cwd(), "..", "tests", "fixtures", "compounding");
const END = "2026-10";
const flat = (n: number, v = 1): Monthly => Array.from({ length: n }, (_, i) => [shift(END, -(n - 1 - i)), v]);
const grow = (n: number, total: number): Monthly => Array.from({ length: n }, (_, i) => [shift(END, -(n - 1 - i)), 100 * Math.pow(total, i / (n - 1))]);
const near = (a: number | null, b: number, tol = 1e-9) => assert.ok(a !== null && Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} vs ${b}`);

test("matches the Python reference to 1e-9 for 5Y and 10Y windows (synthetic, IPO-aligned, too-short, and real BTC / ETH / SOL)", () => {
  const ref = JSON.parse(readFileSync(join(FIX, "reference.json"), "utf8"));
  assert.deepEqual(ref.windows, [60, 120]); assert.deepEqual(Object.keys(ref.series), ["FULL", "IPO", "SHORT", "BTC", "ETH", "SOL"]);
  let checked = 0;
  for (const [k, v] of Object.entries<Monthly>(ref.series)) {
    for (const w of ref.windows as number[]) {
      const got = compound(v, ref.cpi, ref.end, w, ref.spy), exp = ref.expected[`${k}@${w}`];
      if (exp === null) { assert.equal(got, null, `${k}@${w}`); continue; }
      for (const [f, e] of Object.entries(exp)) { if (typeof e === "number") near((got as unknown as Record<string, number>)[f], e); else assert.deepEqual((got as unknown as Record<string, unknown>)[f], e, `${k}@${w}.${f}`); checked++; }
    }
  }
  assert.ok(checked > 150);
  const sol10 = compound(ref.series.SOL, ref.cpi, ref.end, 120, ref.spy)!, sol5 = compound(ref.series.SOL, ref.cpi, ref.end, 60, ref.spy)!;
  assert.deepEqual([sol10.aligned, sol10.start], [true, "2020-05"]); assert.deepEqual([sol5.aligned, sol5.months], [false, 60]);       // SOL: aligned in 10Y, a full window in 5Y
  assert.equal(compound(ref.series.ETH, ref.cpi, ref.end, 120, ref.spy)!.start, "2017-12");
});
test("5Y vs 10Y: same series, half the window, CPI hurdle rescaled; leaderboard fields; multiple formatting", () => {
  const ten = compound(grow(121, 4), grow(121, 1.5), END, 120)!, five = compound(grow(121, 4), grow(121, 1.5), END, 60)!;
  assert.deepEqual([ten.months, five.months, five.start], [120, 60, "2021-10"]);
  near(ten.multiple, 4); near(five.multiple, 2); near(ten.cagr_pct, (Math.pow(4, 0.1) - 1) * 100); near(five.cagr_pct, ten.cagr_pct!);
  near(ten.cpi_hurdle_multiple, 1.5); near(five.cpi_hurdle_multiple, Math.sqrt(1.5)); near(ten.cpi_hurdle_ending, 15000); near(five.cpi_hurdle_cagr, Math.pow(1.5, 0.1) - 1);
  near(five.real_multiple, 2 / Math.sqrt(1.5)); near(ten.ending_value, 40000);
  const c5 = compare([{ ticker: "A", points: grow(133, 4) }], grow(140, 1.5), grow(140, 1.9), "2026-12-04", null, 60)!, c10 = compare([{ ticker: "A", points: grow(133, 4) }], grow(140, 1.5), grow(140, 1.9), "2026-12-04", null, 120)!;
  assert.deepEqual([c5.baseline!.months, c10.baseline!.months, c5.rows.length, c10.rows.length], [60, 120, 61, 121]);
  assert.ok(c5.baseline!.hurdle_end < c10.baseline!.hurdle_end); near(c5.rows[0].hurdle_n as number, 10000); near(c5.rows[0].m2_n as number, 10000);
  assert.equal(fmtMultiple(7.5894), "7.59x"); assert.equal(fmtMultiple(0.5), "0.50x"); assert.equal(fmtMultiple(12), "12.00x"); assert.equal(fmtMultiple(null), "—"); assert.equal(fmtMultiple(NaN), "—");
});
test("crypto config: symbols map to Yahoo pairs, are typed crypto, and ship in the archetypes and baskets", () => {
  assert.deepEqual(["BTC", "ETH", "SOL"].map(yahooSymbol), ["BTC-USD", "ETH-USD", "SOL-USD"]); assert.equal(yahooSymbol("msft"), "MSFT");
  assert.ok(isCrypto("sol") && !isCrypto("MSFT")); for (const t of ["BTC", "ETH", "SOL"]) assert.ok((ARCHETYPE_TICKERS as readonly string[]).includes(t));
  assert.equal(normalizeSeries({ symbol: "BTC", months: ["2025-01", "2025-02"], adj: [1, 2] }, "BTC").assetType, "crypto");
  assert.equal(normalizeSeries({ symbol: "X", months: ["2025-01", "2025-02"], adj: [1, 2], asset_type: "crypto" }, "X").assetType, "crypto");
  assert.equal(normalizeSeries({ symbol: "MSFT", months: ["2025-01", "2025-02"], adj: [1, 2] }, "MSFT").assetType, "stock");
  const sc = BASKETS.find((b) => b.id === "stocks-crypto")!; assert.deepEqual([sc.tickers, sc.years], [["MSFT", "TSM", "BTC", "SOL"], 5]);
  assert.deepEqual(BASKETS.find((b) => b.id === "semis-energy")!.tickers, ["MSFT", "ASML", "TSM", "XOM"]); assert.deepEqual(BASKETS.find((b) => b.id === "hard-spy")!.tickers, ["BTC", "GLD", "XOM", "SPY"]);
  for (const b of BASKETS) assert.ok(b.tickers.length >= 2 && b.tickers.length <= MAX_TICKERS);
});
test("$10,000 doubles in ten years; CAGR exact; flat CPI means no hurdle", () => {
  const o = compound(grow(121, 2), flat(121), END)!;
  assert.deepEqual([o.months, o.aligned, o.start], [120, false, "2016-10"]);
  near(o.nominal_end, 20000); near(o.nominal_cagr, Math.pow(2, 0.1) - 1); near(o.hurdle_end, 10000); near(o.real_end, 20000);
});
test("CPI deflation: hurdle = $10,000 × CPI_end/CPI_start; real end = nominal ÷ cumulative CPI; Fisher identity for real CAGR", () => {
  const o = compound(grow(121, 3), grow(121, 1.5), END)!;
  near(o.hurdle_end, 15000); near(o.real_end, 20000); near(o.inflation_cagr, Math.pow(1.5, 0.1) - 1);
  near(o.real_cagr, (1 + o.nominal_cagr!) / (1 + o.inflation_cagr!) - 1); near(o.spread_vs_inflation, o.nominal_cagr! - o.inflation_cagr!); near(o.real_gain_per_year, 1000);
  const same = compound(grow(121, 1.8), grow(121, 1.8), END)!;
  near(same.real_end, 10000); near(same.real_cagr, 0, 1e-9);
});
test("max drawdown is peak-to-trough; spread vs SPY over the same window", () => {
  near(maxDrawdown([100, 120, 60, 90, 200, 150]), -0.5); assert.equal(maxDrawdown([1, 2, 3]), 0); assert.equal(maxDrawdown([]), null); assert.equal(maxDrawdown([1, 0, 2]), null);
  near(compound(grow(121, 4), flat(121), END, 120, grow(121, 2))!.spread_vs_spy, (Math.pow(4, 0.1) - 1) - (Math.pow(2, 0.1) - 1));
  assert.equal(compound(grow(121, 4), flat(121), END)!.spread_vs_spy, null);
});
test("IPO / short history: window starts at the first month and CPI is rescaled to that start; under 12 months or a gap -> null", () => {
  const cpi = grow(121, 1.5);
  const o = compound(grow(37, 3), cpi, END)!;
  assert.deepEqual([o.aligned, o.start, o.months], [true, "2023-10", 36]);
  const c = new Map(cpi);
  near(o.hurdle_end, (10000 * c.get(END)!) / c.get("2023-10")!); assert.ok(o.hurdle_end < 15000);
  near(o.inflation_cagr, Math.pow(c.get(END)! / c.get("2023-10")!, 12 / 36) - 1);
  assert.deepEqual(windowStart("2020-01", "2026-11"), { start: "2020-01", aligned: true });
  assert.equal(compound(grow(8, 2), flat(121), END), null);
  assert.equal(compound(grow(121, 2).filter((p) => p[0] !== "2021-05"), flat(121), END), null);
});
test("bad numbers never leak: NaN / 0 / negative inputs give null, outputs are finite JSON", () => {
  const px = grow(121, 2); px[60] = [px[60][0], NaN]; assert.equal(compound(px, flat(121), END), null);
  const z = grow(121, 2); z[10] = [z[10][0], 0]; assert.equal(compound(z, flat(121), END), null);
  assert.equal(cagr(0, 10, 12), null); assert.equal(cagr(10, 0, 12), null); assert.equal(cagr(10, 20, 0), null);
  const o = compound(grow(121, 5), grow(121, 1.3), END, 120, grow(121, 2))!;
  JSON.parse(JSON.stringify(o)); for (const v of Object.values(o)) if (typeof v === "number") assert.ok(Number.isFinite(v));
  assert.deepEqual(clean([["2025-01", 1], ["2025-01", 2], ["2025-02", NaN], ["2025-03", -1]]), [["2025-01", 2]]);
  assert.deepEqual(completedMonths([["2026-10", 1], ["2026-11", 2], ["2026-12", 3]], "2026-12-04"), [["2026-10", 1], ["2026-11", 2]]);
});

test("Yahoo parsing: adjusted close (split + dividends), DST / Tokyo month stamps, duplicate real-time bar, nulls dropped", () => {
  const ts = (iso: string) => Date.parse(iso + "Z") / 1000;
  const mk = (rows: [string, number | null, number | null][]) => ({ chart: { error: null, result: [{ meta: { symbol: "t", currency: "USD" }, timestamp: rows.map((r) => ts(r[0])),
    indicators: { quote: [{ close: rows.map((r) => r[2]) }], adjclose: [{ adjclose: rows.map((r) => r[1]) }] } }] } });
  const split = parseYahooChart(mk([["2025-01-01T05:00:00", 50, 200], ["2025-02-01T05:00:00", 52, 208], ["2025-03-01T05:00:00", 55, 110], ["2025-04-01T04:00:00", 60, 120]]), "T");
  assert.deepEqual(split.points.map((p) => p[0]), ["2025-01", "2025-02", "2025-03", "2025-04"]);
  near((10000 * split.points[3][1]) / split.points[0][1], 12000);                                               // +20% with the split and dividends handled, not -40%
  const dst = parseYahooChart(mk([["2026-09-30T15:00:00", 1, 1], ["2026-10-01T04:00:00", 2, 2], ["2026-11-01T05:00:00", 3, 3], ["2026-12-01T05:00:00", 4, 4], ["2026-12-04T21:00:00", 4, 4]]), "T");
  assert.deepEqual(dst.points, [["2026-10", 2], ["2026-11", 3], ["2026-12", 4]]);
  assert.deepEqual(parseYahooChart(mk([["2025-01-01T05:00:00", 10, 10], ["2025-02-01T05:00:00", null, null], ["2025-04-01T04:00:00", 12, 12]]), "T").points.map((p) => p[0]), ["2025-01", "2025-04"]);
  assert.throws(() => parseYahooChart({ chart: { error: { description: "No data found" }, result: null } }, "ZZZ"));
  assert.throws(() => parseYahooChart(mk([["2025-01-01T05:00:00", 10, 10]]), "T"));
});
test("real Yahoo payloads: MSFT full history and ARM IPO match the Python parser; both payload shapes normalize", () => {
  const msft = parseYahooChart(JSON.parse(readFileSync(join(FIX, "yahoo_chart_MSFT.json"), "utf8")), "MSFT"), arm = parseYahooChart(JSON.parse(readFileSync(join(FIX, "yahoo_chart_ARM.json"), "utf8")), "ARM");
  assert.equal(msft.points[0][0], "2016-01"); assert.equal(arm.points[0][0], "2023-10"); assert.equal(msft.points.at(-1)![0], "2026-12");
  const reduced = normalizeSeries({ symbol: "msft", months: msft.points.map((p) => p[0]), adj: msft.points.map((p) => p[1]) }, "MSFT");
  assert.deepEqual(reduced.points, msft.points);
  assert.equal(normalizeSeries(JSON.parse(readFileSync(join(FIX, "yahoo_chart_MSFT.json"), "utf8")), "MSFT").points.length, msft.points.length);
});

test("compare(): one common end month, per-ticker IPO start, hurdle and M2 rows, ranked cards, CSV without NaN", () => {
  const cpi = grow(140, 1.4), m2 = grow(140, 1.9);
  const A = grow(133, 3), B = grow(30, 2);
  const cmp = compare([{ ticker: "A", points: A }, { ticker: "B", points: B }], cpi, m2, "2026-12-04", A)!;
  assert.equal(cmp.end, "2026-10"); assert.equal(cmp.start, "2016-10");
  const [ca, cb] = cmp.cards;
  assert.equal(ca.result!.aligned, false); assert.equal(cb.result!.aligned, true); assert.equal(cb.result!.months, 29);
  const first = cmp.rows[0], last = cmp.rows.at(-1)!;
  near(first["n:A"] as number, 10000); near(first.hurdle_n as number, 10000); near(first.m2_n as number, 10000); assert.equal(first["n:B"], null);
  near(last.hurdle_n as number, cmp.baseline!.hurdle_end); near(last["r:A"] as number, ca.result!.real_end); near(last["n:A"] as number, ca.result!.nominal_end);
  const bStart = cmp.rows.find((r) => r["n:B"] !== null)!; near(bStart["n:B"] as number, 10000); assert.equal(bStart.date, cb.result!.start);
  near(last.hurdle_r as number, 10000);
  const csv = toCsv(cmp, ["A", "B"]); assert.ok(!/NaN|Infinity|undefined/.test(csv)); assert.equal(csv.split("\n")[0], "month,cpi_hurdle_nominal,m2_index_nominal,A_nominal,A_real,B_nominal,B_real");
  assert.equal(compare([{ ticker: "A", points: A }], [], [], "2026-12-04", null), null);
});
test("config: default basket, one-tap baskets and the cap", () => {
  assert.deepEqual(DEFAULT_BASKET, ["MSFT", "XOM", "ASML", "TSM", "SPY"]); assert.equal(MAX_TICKERS, 5);
  assert.deepEqual(BASKETS.slice(3).map((b) => b.tickers.join("·")), ["MSFT·NVDA·ASML·TSM", "XOM·GLD·V·SPY"]);
  assert.equal(precachedSeriesUrl("brk-b"), "data/compounding_BRK_B.json");
});

test("a missing CPI month (BLS published no October 2025 CPI) is interpolated, reported, and does not blank the result; long gaps are not bridged", () => {
  const cpi = grow(121, 1.5).filter((p) => p[0] !== "2025-10");
  const o = compound(grow(121, 3), cpi, END)!;
  assert.deepEqual(o.cpi_filled, ["2025-10"]); near(o.hurdle_end, 15000);
  assert.equal(compound(grow(121, 3), grow(121, 1.5).filter((p) => !["2025-08", "2025-09", "2025-10"].includes(p[0])), END), null);
  assert.equal(compound(grow(121, 3), grow(121, 1.5).filter((p) => p[0] !== "2016-10"), END), null);
  const cmp = compare([{ ticker: "A", points: grow(133, 3) }], cpi, grow(140, 1.9), "2026-12-04", null)!;
  assert.deepEqual(cmp.baseline!.cpi_filled, ["2025-10"]); assert.ok(cmp.rows.every((r) => typeof r.hurdle_n === "number"));
});
