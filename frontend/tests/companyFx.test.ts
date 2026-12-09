// BLOCK MICRO-04: dual taxonomy (us-gaap / ifrs-full), FX conversion with FRED rates, ADR bundle guard -- on REAL SEC XBRL
// (trimmed by the build's own company_precache.py): MSFT and XOM (US-GAAP, USD, 10-K), ASML (US-GAAP in EUR, 20-F), TSM (IFRS in TWD, 20-F).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { buildCompany, type CompanyFactsPayload, detectReporting, flowsOf } from "../lib/company";
import { detectAdr, fxPair, fxTableFrom, rateOn } from "../lib/fx";
import { periodsOf, valuationReport } from "../lib/valuation";

const FIX = join(process.cwd(), "tests", "fixtures");
const load = (f: string) => JSON.parse(readFileSync(join(FIX, f), "utf8")) as CompanyFactsPayload;
const MSFT = load("msft_companyfacts.min.json"), XOM = load("xom_companyfacts.min.json"), ASML = load("asml_companyfacts.min.json"), TSM = load("tsm_companyfacts.min.json");
const FX = fxTableFrom(JSON.parse(readFileSync(join(FIX, "fx_fred_yearend.min.json"), "utf8")));

test("detectReporting: taxonomy, currency and annual form for the four archetypes", () => {
  assert.deepEqual(detectReporting(MSFT), { taxonomy: "us-gaap", currency: "USD", form: "10-K" });
  assert.deepEqual(detectReporting(XOM), { taxonomy: "us-gaap", currency: "USD", form: "10-K" });
  assert.deepEqual(detectReporting(ASML), { taxonomy: "us-gaap", currency: "EUR", form: "20-F" });          // ASML files US-GAAP, in euros
  assert.deepEqual(detectReporting(TSM), { taxonomy: "ifrs-full", currency: "TWD", form: "20-F" });          // IFRS; the USD convenience translation has a shorter history
});

test("US-GAAP USD filers are untouched: no FX, quarters present, XOM energy tags resolve", () => {
  const m = buildCompany(MSFT, "MSFT"), x = buildCompany(XOM, "XOM");
  assert.equal(m.fx, null); assert.ok(m.quarters.length > 0);
  const f = flowsOf(x.years[x.years.length - 1]);
  assert.ok(f.revenue.value! > 1e11 && f.revenue.basis === "reported");
  assert.ok(f.capex.value! > 1e10);                                                                         // PaymentsToAcquirePropertyPlantAndEquipment
  assert.equal(f.revenue.fx, undefined);
});

test("FRED quote conventions: USD-per-currency pairs multiply, currency-per-USD pairs divide", () => {
  assert.equal(fxPair("EUR")!.quote, "usd_per_ccy"); assert.equal(fxPair("GBP")!.quote, "usd_per_ccy");
  for (const c of ["TWD", "JPY", "KRW", "CHF", "CAD", "CNY", "RMB"]) assert.equal(fxPair(c)!.quote, "ccy_per_usd", c);
  assert.deepEqual(["EUR", "TWD", "JPY", "GBP", "KRW", "CHF", "CAD", "CNY", "RMB"].map((c) => fxPair(c)!.series), ["DEXUSEU", "DEXTAUS", "DEXJPUS", "DEXUSUK", "DEXKOUS", "DEXSZUS", "DEXCAUS", "DEXCHUS", "DEXCHUS"]);
  const eur = rateOn(FX, fxPair("EUR")!, "2025-12-31")!, twd = rateOn(FX, fxPair("TWD")!, "2025-12-31")!;
  assert.equal(eur.usdPerUnit, eur.observed); assert.ok(Math.abs(twd.usdPerUnit - 1 / twd.observed) < 1e-15);
  assert.ok(eur.usdPerUnit > 0.9 && eur.usdPerUnit < 1.5 && twd.usdPerUnit > 0.02 && twd.usdPerUnit < 0.045);
});
test("rateOn: weekends use the prior business day; a gap over 7 days is null, never guessed", () => {
  const eur = fxPair("EUR")!;
  const fri = rateOn(FX, eur, "2025-12-26")!;
  assert.equal(rateOn(FX, eur, "2025-12-28")!.date, fri.date);                                              // Sunday
  assert.equal(rateOn(FX, eur, "2025-06-30"), null);
  assert.equal(rateOn(FX, eur, "2010-01-01"), null); assert.equal(rateOn(null, eur, "2025-12-31"), null);
});

test("EUR → USD (ASML, US-GAAP 20-F): every statement amount converted at the period-end FRED rate, with the record kept", () => {
  const nat = buildCompany(ASML, "ASML", 10, FX);
  assert.equal(nat.unsupported, null); assert.equal(nat.fx!.series, "DEXUSEU"); assert.equal(nat.quarters.length, 0);
  const y = nat.years[nat.years.length - 1];
  const rev = y.m.revenue;
  assert.equal(rev.basis, "derived"); assert.equal(rev.fx!.currency, "EUR");
  assert.ok(Math.abs(rev.value! - rev.fx!.native * rev.fx!.rate) < 1e-3);
  assert.ok(Math.abs(rev.fx!.rate - rateOn(FX, fxPair("EUR")!, y.end)!.usdPerUnit) < 1e-12);
  assert.match(rev.note!, /EUR→USD at .* \(FRED DEXUSEU \d{4}-\d{2}-\d{2}, period-end spot\)/);
  assert.equal(rev.sources[0].unit, "EUR"); assert.equal(rev.sources[0].form, "20-F");
  assert.ok(rev.value! > 2e10 && rev.value! < 6e10);                                                        // ASML revenue is tens of billions of USD
  // ratios are currency-neutral
  const f = flowsOf(y); assert.ok(f.cfo.value! > 0 && f.capex.value! > 0);
});

test("TWD → USD (TSM, IFRS): converted at DEXTAUS, and ties to TSMC's own USD convenience translation within 3%", () => {
  const m = buildCompany(TSM, "TSM", 10, FX);
  assert.equal(m.unsupported, null); assert.equal(m.reporting!.taxonomy, "ifrs-full"); assert.equal(m.fx!.series, "DEXTAUS");
  const y = m.years.find((x) => x.end === "2024-12-31")!;
  const usdFacts = TSM.facts["ifrs-full"].Revenue.units["USD"].find((f) => f.end === "2024-12-31" && f.form === "20-F" && f.start === "2024-01-01")!;
  assert.ok(Math.abs(y.m.revenue.value! - usdFacts.val) / usdFacts.val < 0.03, `${y.m.revenue.value} vs ${usdFacts.val}`);
  assert.equal(y.m.revenue.fx!.series, "DEXTAUS"); assert.ok(y.m.revenue.fx!.rate < 0.05);
  assert.equal(y.m.revenue.sources[0].tag === "Revenue" || y.m.revenue.sources[0].tag === "RevenueFromContractsWithCustomers", true);
});

test("IFRS tag resolution: finance costs, capex, dividends; missing SBC stays null with the 'Not Disclosed in 20-F' note (never 0)", () => {
  const m = buildCompany(TSM, "TSM", 10, FX);
  const y = m.years.find((x) => x.end === "2024-12-31")!;
  assert.equal(y.m.interestExpense.sources[0].tag, "FinanceCosts");
  assert.equal(y.m.capex.sources[0].tag, "PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities");
  assert.equal(y.m.dividends.sources[0].tag, "DividendsPaidClassifiedAsFinancingActivities");
  assert.equal(y.m.operatingIncome.sources[0].tag, "ProfitLossFromOperatingActivities");
  assert.equal(y.m.cfo.sources[0].tag, "CashFlowsFromUsedInOperatingActivities");
  assert.equal(y.m.sbc.value, null); assert.equal(y.m.sbc.basis, "not_reported"); assert.equal(y.m.sbc.note, "Not Disclosed in 20-F");
  assert.equal(y.m.buybacks.note, "Not Disclosed in 20-F");
});
test("IFRS debt: bonds + bank loans are SUMMED (derived, tags listed) when the filer has no single Borrowings line", () => {
  const m = buildCompany(TSM, "TSM", 10, FX);
  const y = m.years.find((x) => x.end === "2024-12-31")!;
  const ltd = y.m.longTermDebtNoncurrent;
  assert.equal(ltd.basis, "derived"); assert.ok(ltd.sources.length >= 1);
  assert.match(ltd.note!, /NoncurrentPortionOfNoncurrentBondsIssued/);
  const native = ltd.sources.reduce((a, s) => a + s.value, 0);
  assert.ok(Math.abs(ltd.fx!.native - native) < 1);
  assert.ok(flowsOf(y).totalDebt.value! > 0);
});

test("FX is never guessed: no rate loaded -> unsupported with the series name; unsupported currency -> says so; a gap -> Not reported with the reason", () => {
  assert.match(buildCompany(TSM, "TSM").unsupported!, /DEXTAUS/);
  assert.match(buildCompany(ASML, "ASML", 10, { DEXUSEU: [] }).unsupported!, /DEXUSEU/);
  const sek = JSON.parse(JSON.stringify(ASML)) as CompanyFactsPayload;
  for (const t of Object.values(sek.facts["us-gaap"])) { if (t.units.EUR) { t.units.SEK = t.units.EUR; delete t.units.EUR; } }
  assert.match(buildCompany(sek, "X", 10, FX).unsupported!, /reports in SEK/);
  const sparse = { DEXUSEU: [["2010-01-04", 1.44]] as [string, number][] };
  const g = buildCompany(ASML, "ASML", 10, sparse);
  assert.equal(g.unsupported, null);
  assert.equal(g.years[g.years.length - 1].m.revenue.value, null);
  assert.match(g.years[g.years.length - 1].m.revenue.note!, /No DEXUSEU exchange rate within 7 days/);
});

test("ADR guard: TSM-style 5:1 bundle is detected and normalized; 1:1, other bundles, mismatches and missing inputs behave", () => {
  const shares = 25.93e9, price = 220;
  const mcap = (price * shares) / 5;                                                                       // quoted market cap = ordinary shares / 5 × ADR price
  const a = detectAdr(price, shares, mcap);
  assert.equal(a.status, "adr"); assert.equal(a.ratio, 5); assert.ok(Math.abs(a.rawRatio! - 5) < 1e-9);
  assert.equal(detectAdr(price, shares, mcap * 1.04).ratio, 5);                                            // inside 5%
  assert.equal(detectAdr(price, shares, mcap * 1.5).status, "mismatch");                                   // outside 5%: flagged, not adjusted
  assert.equal(detectAdr(100, 385e6, 100 * 385e6 * 1.01).status, "none");                                  // ASML-style 1:1
  for (const n of [2, 4, 10]) assert.equal(detectAdr(10, 1e9, (10 * 1e9) / n).ratio, n);
  assert.equal(detectAdr(10, 1e9, (10 * 1e9) / 3).status, "mismatch");
  assert.equal(detectAdr(null, shares, mcap).status, "unchecked"); assert.equal(detectAdr(price, shares, 0).status, "unchecked");
});

test("valuation for an annual-only 20-F filer: ADR-equivalent shares, FCF/EV computed, owner earnings Awaiting (SBC not disclosed), no NaN", () => {
  const m = buildCompany(TSM, "TSM", 10, FX);
  assert.equal(m.quarters.length, 0); assert.ok(periodsOf(m).length === m.years.length);
  const last = m.shares.find((x) => x.date === "2024-12-31")!;                                              // the cover count the latest fiscal year pairs with
  const price = 200, adrMcap = (price * last.shares) / 5;
  const r = valuationReport(m, { date: "2026-03-31", price }, null, 4.1, adrMcap);
  assert.equal(r.adr.status, "adr"); assert.equal(r.adr.ratio, 5);
  const c = r.current!;
  assert.equal(c.shares.basis, "DERIVED"); assert.ok(Math.abs(c.shares.value! - last.shares / 5) < 1);
  assert.ok(Math.abs(c.marketCap.value! - adrMcap) / adrMcap < 1e-9);
  assert.ok(c.fcf.value !== null && c.ev.value !== null && c.fcfYieldEv.value !== null, "standard FCF / EV is computed without SBC");
  assert.equal(c.ownerEarnings.value, null); assert.equal(c.sbc.value, null); assert.match(c.sbc.note!, /Not Disclosed in 20-F/);
  assert.equal(r.checks.find((k) => k.id === "shares")!.status, "pass");
  for (const v of Object.values(c)) if (v && typeof v === "object" && "basis" in v) assert.ok(v.value === null || Number.isFinite(v.value));
  // without the ADR guard the same inputs overstate EV by ~5x: this is what the guard prevents
  const naive = valuationReport(m, { date: "2026-03-31", price }, null, 4.1, null).current!;
  assert.ok(naive.marketCap.value! > 4.5 * c.marketCap.value!);
});

import { mergeFacts } from "../lib/company";
import { PREDECESSORS } from "../lib/companyArchetypes";
test("successor registrant (XOM): the new CIK has no annual statements; merging the predecessor's facts restores the history without duplicates", () => {
  assert.deepEqual(PREDECESSORS, { XOM: [34088] });
  const newOnly: CompanyFactsPayload = { cik: 2115436, entityName: "ExxonMobil Holdings Corp", facts: { "us-gaap": { Assets: { units: { USD: [{ end: "2026-09-30", val: 1, accn: "a", form: "10-Q", filed: "2026-11-01" }] } } } } };
  assert.match(buildCompany(newOnly, "XOM").unsupported!, /No annual/);
  const merged = mergeFacts(newOnly, XOM);
  assert.equal(merged.entityName, "ExxonMobil Holdings Corp");
  const m = buildCompany(merged, "XOM", 10, null, [2115436, 34088]);
  assert.equal(m.unsupported, null); assert.ok(m.years.length >= 8); assert.deepEqual(m.combinedCiks, [2115436, 34088]);
  const twice = mergeFacts(XOM, XOM);
  assert.equal(twice.facts["us-gaap"].Revenues.units.USD.length, XOM.facts["us-gaap"].Revenues.units.USD.length);
});

test("CNY and RMB convert to USD by DIVIDING by DEXCHUS (yuan per USD) at the period-end date, like JPY / KRW / TWD", () => {
  const table = fxTableFrom({ series: [{ id: "DEXCHUS", points: [{ date: "2024-12-30", value: 7.3 }, { date: "2024-12-31", value: 7.2993 }, { date: "2025-01-02", value: 7.3 }] }] });
  for (const c of ["CNY", "RMB"]) {
    const pair = fxPair(c)!;
    assert.equal(pair.series, "DEXCHUS", c);
    const r = rateOn(table, pair, "2024-12-31")!;
    assert.equal(r.observed, 7.2993); assert.equal(r.date, "2024-12-31");
    assert.ok(Math.abs(730 * r.usdPerUnit - 100.0096) < 1e-3, c);                                         // 730 CNY ÷ 7.2993 ≈ 100.01 USD
    assert.equal(rateOn(table, pair, "2024-12-31")!.usdPerUnit, 1 / 7.2993);
  }
  assert.equal(rateOn(table, fxPair("CNY")!, "2025-02-01"), null);                                          // stale beyond a week: no guess
  assert.equal(rateOn(null, fxPair("RMB")!, "2024-12-31"), null);
});

test("a filer that switched from US GAAP to IFRS reads the framework with the NEWEST annual period, not the longer stale history (Sony-style)", () => {
  const rows = (years: number[], form = "20-F") => years.map((y) => ({ start: `${y}-04-01`, end: `${y + 1}-03-31`, val: 100 + y, accn: `a-${y}`, form, filed: `${y + 1}-06-20` }));
  const us = { units: { JPY: rows([2012, 2013, 2014, 2015, 2016, 2017, 2018, 2019, 2020]) } };
  const ifrs = { units: { JPY: rows([2021, 2022, 2023, 2024]) } };
  const p = { cik: 1, entityName: "SWITCHER", facts: { "us-gaap": { Revenues: us, NetIncomeLoss: us, NetCashProvidedByUsedInOperatingActivities: us, Assets: us }, "ifrs-full": { Revenue: ifrs, ProfitLoss: ifrs, CashFlowsFromUsedInOperatingActivities: ifrs, Assets: ifrs } } } as unknown as CompanyFactsPayload;
  assert.deepEqual(detectReporting(p), { taxonomy: "ifrs-full", currency: "JPY", form: "20-F" });
  const old = { ...p, facts: { "us-gaap": p.facts["us-gaap"], "ifrs-full": { Revenue: { units: { JPY: rows([2019]) } } } } } as unknown as CompanyFactsPayload;
  assert.equal(detectReporting(old)!.taxonomy, "us-gaap");                                                  // within a year of each other: the longer history still wins
});
