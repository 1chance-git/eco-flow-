// BLOCK MICRO-02 valuation engine tests: real SEC XBRL (MSFT, trimmed) + synthetic edge cases.
// Run: npm test  (esbuild bundle + node:test, no extra dependencies)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { buildCompany, type CompanyFactsPayload, flowsOf, sharesOutstanding } from "../lib/company";
import { baselineOf, closeOn, rangeOf, roicBand, safeDiv, sbcBand, sharesFor, ttm, valuationAt, valuationReport, type VMetric, yieldSpreadBand } from "../lib/valuation";

const FIX = join(process.cwd(), "tests", "fixtures");
const facts = JSON.parse(readFileSync(join(FIX, "msft_companyfacts.min.json"), "utf8")) as CompanyFactsPayload;
const prices = JSON.parse(readFileSync(join(FIX, "msft_closes.min.json"), "utf8")) as { closes: [string, number][] };
const model = buildCompany(facts, "MSFT");
const last = prices.closes[prices.closes.length - 1];
const report = valuationReport(model, { date: last[0], price: last[1] }, prices, 4.1, null);
const c = report.current!;

const allMetrics = (s: object) => Object.values(s).filter((v): v is VMetric => !!v && typeof v === "object" && "basis" in v);
const finiteOrNull = (m: VMetric) => m.value === null || Number.isFinite(m.value);

test("EV reconciles to its components exactly", () => {
  assert.ok(c.ev.value !== null);
  const rhs = c.marketCap.value! + c.totalDebt.value! + c.preferred.value! + c.minority.value! - c.cashAndSti.value!;
  assert.equal(c.ev.value, rhs);
  assert.equal(report.checks.find((k) => k.id === "ev")?.status, "pass");
});

test("market cap = as-traded close × SEC cover-page shares", () => {
  assert.equal(c.price.basis, "UNOFFICIAL");
  assert.equal(c.shares.basis, "REPORTED");
  assert.equal(c.marketCap.value, c.price.value! * c.shares.value!);
});

test("owner earnings deduct SBC from FCF; SBC drag is SBC / FCF", () => {
  assert.equal(c.fcf.value, c.cfo.value! - c.capex.value!);
  assert.equal(c.ownerEarnings.value, c.fcf.value! - c.sbc.value!);
  assert.ok(c.sbc.value! > 0, "MSFT reports ShareBasedCompensation");
  assert.ok(Math.abs(c.sbcDrag.value! - (c.sbc.value! / c.fcf.value!) * 100) < 1e-9);
  assert.ok(c.oeYieldEv.value! < c.fcfYieldEv.value!, "SBC lowers the yield");
});

test("TTM equals the 10-K when the window is a fiscal year", () => {
  const fy = model.years[model.years.length - 1];
  const i = model.quarters.findIndex((q) => q.end === fy.end);
  assert.ok(i >= 3);
  assert.equal(ttm(model, i, "cfo").value, fy.m.cfo.value);
  assert.equal(ttm(model, i, "sbc").value, fy.m.sbc.value);
});

test("TTM off fiscal year = sum of four quarters", () => {
  const i = model.quarters.length - 1;
  const sum = model.quarters.slice(i - 3, i + 1).reduce((a, q) => a + q.m.cfo.value!, 0);
  if (model.years.some((y) => y.end === model.quarters[i].end)) return; // latest quarter is a FY end
  assert.equal(ttm(model, i, "cfo").value, sum);
});

test("no NaN or Infinity anywhere; missing inputs are null", () => {
  for (const s of [c, ...report.history]) for (const m of allMetrics(s)) assert.ok(finiteOrNull(m), `${m.label} = ${m.value}`);
});

test("historical percentile is bounded and uses ≥ 8 quarters", () => {
  for (const r of [report.fcfEvRange, report.oeEvRange]) {
    assert.ok(r.n >= 8 && r.n <= 20);
    assert.ok(r.percentile !== null && r.percentile >= 0 && r.percentile <= 100);
    assert.ok(r.min! <= r.max!);
  }
});

test("cash ROIC: tax rate clamped to [0, 50]% and ROIC finite", () => {
  assert.ok(c.taxRate.value! >= 0 && c.taxRate.value! <= 50);
  assert.ok(Number.isFinite(c.roic.value!));
  assert.ok(Math.abs(c.spread10y.value! - (c.oeYieldEv.value! - 4.1)) < 1e-12);
});

// ---- edge cases ----------------------------------------------------------------------------------
test("safeDiv: zero or negative denominators give null, never Infinity", () => {
  assert.equal(safeDiv(1, 0), null);
  assert.equal(safeDiv(1, -5), null);
  assert.equal(safeDiv(null, 5), null);
  assert.equal(safeDiv(Number.NaN, 5), null);
  assert.equal(safeDiv(10, 4), 2.5);
});

test("rangeOf: below 8 observations there is no percentile; bounds hold", () => {
  const pts = (vals: (number | null)[]) => vals.map((value, i) => ({ label: `q${i}`, end: `2020-0${(i % 9) + 1}-28`, value }));
  assert.equal(rangeOf(pts([1, 2, 3]), 2).percentile, null);
  const r = rangeOf(pts([1, 2, 3, 4, 5, 6, 7, 8, null]), 100);
  assert.equal(r.n, 8);
  assert.equal(r.percentile, 100);
  assert.equal(rangeOf(pts([1, 2, 3, 4, 5, 6, 7, 8]), -1).percentile, 0);
});

test("no market quote: market cap, EV and yields are AWAITING (null), ROIC still computed", () => {
  const r = valuationReport(model, null, null, null, null);
  const s = r.current!;
  for (const m of [s.marketCap, s.ev, s.fcfYieldEv, s.oeYieldEv, s.evToOe, s.spread10y]) {
    assert.equal(m.value, null);
    assert.equal(m.basis, "AWAITING");
  }
  assert.ok(s.roic.value !== null, "ROIC needs no price");
  assert.equal(r.checks.find((k) => k.id === "ev")?.status, "not_checkable");
});

test("missing SBC tag: owner earnings AWAITING, never SBC = 0", () => {
  const noSbc = JSON.parse(JSON.stringify(facts)) as CompanyFactsPayload;
  delete noSbc.facts["us-gaap"]["ShareBasedCompensation"];
  delete noSbc.facts["us-gaap"]["AllocatedShareBasedCompensationExpense"];
  const m2 = buildCompany(noSbc, "MSFT");
  const s = valuationAt(m2, m2.quarters.length - 1, { date: last[0], price: last[1] }, 4.1);
  assert.equal(s.sbc.value, null);
  assert.equal(s.ownerEarnings.value, null);
  assert.equal(s.oeYieldEv.basis, "AWAITING");
  assert.ok(s.fcfYieldEv.value !== null, "FCF yield unaffected");
});

test("negative EV makes yields null, not negative-infinite or misleading", () => {
  const s = valuationAt(model, model.quarters.length - 1, { date: last[0], price: 0.000001 }, 4.1);
  assert.ok(s.ev.value! < 0, "tiny price + net cash => negative EV");
  assert.equal(s.fcfYieldEv.value, null);
  assert.equal(s.evToOe.value, null);
});

test("closeOn: on-or-before within the gap, else null", () => {
  const h = { closes: [["2024-06-28", 10], ["2024-07-01", 11]] as [string, number][] };
  assert.deepEqual(closeOn(h, "2024-06-30"), { date: "2024-06-28", price: 10 });
  assert.equal(closeOn(h, "2024-06-20"), null);
  assert.equal(closeOn(h, "2024-07-30"), null);
});

test("shares: classes on one filing are summed; cover date after period end preferred", () => {
  const p = { cik: 1, entityName: "X", facts: { dei: { EntityCommonStockSharesOutstanding: { units: { shares: [
    { end: "2024-07-20", val: 100, accn: "a1", form: "10-Q", filed: "2024-07-25" },
    { end: "2024-07-20", val: 50, accn: "a1", form: "10-Q", filed: "2024-07-25" },
    { end: "2024-04-20", val: 140, accn: "a0", form: "10-Q", filed: "2024-04-25" },
  ] } } } } } as unknown as CompanyFactsPayload;
  const sc = sharesOutstanding(p);
  assert.equal(sc.length, 2);
  assert.equal(sharesFor(sc, "2024-06-30")?.shares, 150);
  assert.equal(sharesFor(sc, "2024-06-30")?.classes, 2);
});

// ---- baselines & bands -------------------------------------------------------------------------------
test("baselineOf: avg, median, min, max, delta on known values", () => {
  const b = baselineOf([1, 2, 3, 4, null, 5, 6, 7, 8], 6);
  assert.equal(b.n, 8);
  assert.equal(b.avg, 4.5);
  assert.equal(b.median, 4.5);
  assert.equal(b.min, 1);
  assert.equal(b.max, 8);
  assert.equal(b.deltaVsAvg, 1.5);
  assert.ok(b.percentile! >= 0 && b.percentile! <= 100);
  assert.equal(baselineOf([3, 1, 2], 2).median, 2);
});

test("baselineOf: n < 8 -> no percentile; all-null -> nulls; null current -> null delta", () => {
  const s = baselineOf([1, 2, 3], 2);
  assert.equal(s.percentile, null);
  assert.equal(s.avg, 2);
  const e = baselineOf([null, null, Number.NaN], 5);
  assert.deepEqual([e.avg, e.median, e.min, e.max, e.n, e.percentile, e.deltaVsAvg], [null, null, null, null, 0, null, null]);
  assert.equal(baselineOf([1, 2, 3, 4, 5, 6, 7, 8], null).deltaVsAvg, null);
  assert.equal(baselineOf([1, 2, 3, 4, 5, 6, 7, 8], 100).percentile, 100);
  assert.equal(baselineOf([1, 2, 3, 4, 5, 6, 7, 8], -1).percentile, 0);
});

test("yieldSpreadBand boundaries (middle band inclusive)", () => {
  const k = (y: number) => yieldSpreadBand(y, 4)?.key;
  assert.equal(k(2.4), "compressed"); // -1.6
  assert.equal(k(2.5), "decent"); // -1.5
  assert.equal(k(5.0), "decent"); // +1.0
  assert.equal(k(5.01), "wide");
  assert.equal(yieldSpreadBand(null, 4), null);
  assert.equal(yieldSpreadBand(3, null), null);
});

test("roicBand and sbcBand boundaries", () => {
  assert.deepEqual([7.99, 8, 15, 15.01].map((x) => roicBand(x)?.key), ["below", "solid", "solid", "high"]);
  assert.deepEqual([9.99, 10, 25, 25.01].map((x) => sbcBand(x)?.key), ["low", "moderate", "moderate", "heavy"]);
  assert.equal(roicBand(null), null);
  assert.equal(sbcBand(Number.NaN), null);
});

test("EV / FCF null on non-positive EV or FCF", () => {
  const neg = valuationAt(model, model.quarters.length - 1, { date: last[0], price: 0.000001 }, 4.1);
  assert.equal(neg.evToFcf.value, null);
  assert.ok(Math.abs(c.evToFcf.value! - c.ev.value! / c.fcf.value!) < 1e-9);
});

test("MSFT baselines: 8-20 quarters, avg within range, all finite", () => {
  const b = report.baselines;
  assert.ok(b.fcfYieldEv.n >= 8 && b.fcfYieldEv.n <= 20);
  for (const x of Object.values(b)) {
    for (const v of [x.avg, x.median, x.min, x.max, x.percentile, x.deltaVsAvg, x.current]) assert.ok(v === null || Number.isFinite(v));
    if (x.n) assert.ok(x.min! <= x.avg! && x.avg! <= x.max!);
  }
  assert.equal(report.riskFree, 4.1);
});

test("ROIC baseline is computed without any market data", () => {
  const r = valuationReport(model, null, null, null, null);
  assert.ok(r.baselines.roic.n >= 8);
  assert.ok(r.baselines.roic.avg !== null);
  assert.equal(r.baselines.fcfYieldEv.n, 0);
  assert.equal(r.riskFree, null);
});

// ---- debt tag resolution (no double counting) ---------------------------------------------------------
const withDebtTags = (drop: string[], add: Record<string, number>) => {
  const p = JSON.parse(JSON.stringify(facts)) as CompanyFactsPayload;
  const g = p.facts["us-gaap"];
  for (const t of drop) delete g[t];
  for (const [tag, mult] of Object.entries(add)) {
    g[tag] = { units: { USD: JSON.parse(JSON.stringify(facts.facts["us-gaap"]["LongTermDebtCurrent"].units.USD)).map((f: { val: number }) => ({ ...f, val: f.val * mult })) } };
  }
  return buildCompany(p, "MSFT");
};
const debtOf = (m: ReturnType<typeof buildCompany>) => flowsOf(m.quarters[m.quarters.length - 1]).totalDebt;
const lastQ = (m: ReturnType<typeof buildCompany>) => m.quarters[m.quarters.length - 1];

test("DebtCurrent stands in for a missing current portion and short-term borrowings are not added again", () => {
  const m = withDebtTags(["LongTermDebt", "LongTermDebtCurrent", "ShortTermBorrowings", "CommercialPaper"], { DebtCurrent: 3 });
  const q = lastQ(m);
  const d = debtOf(m);
  assert.equal(d.value, q.m.longTermDebtNoncurrent.value! + q.m.debtCurrent.value!);
  assert.match(d.note ?? "", /already included/);
});

test("when LongTermDebt is reported, DebtCurrent is ignored (parent + child never both counted)", () => {
  const m = withDebtTags([], { DebtCurrent: 3 });
  assert.equal(debtOf(m).value, lastQ(m).m.longTermDebt.value);
});

test("when the current portion is tagged, DebtCurrent is ignored", () => {
  const m = withDebtTags(["LongTermDebt"], { DebtCurrent: 3 });
  const q = lastQ(m);
  assert.equal(debtOf(m).value, q.m.longTermDebtNoncurrent.value! + q.m.longTermDebtCurrent.value!);
});
