// BLOCK MICRO-10: peer metrics come from the same engine as the Company page (real SEC XBRL fixtures: MSFT, XOM, TSM, ASML).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { buildCompany, type CompanyFactsPayload } from "../lib/company";
import { fxTableFrom } from "../lib/fx";
import { peerMetricsFor } from "../lib/peerMetrics";
import { periodsOf, ttm, valuationReport } from "../lib/valuation";

const FIX = join(process.cwd(), "tests", "fixtures");
const load = (f: string) => JSON.parse(readFileSync(join(FIX, f), "utf8")) as CompanyFactsPayload;
const MSFT = load("msft_companyfacts.min.json"), XOM = load("xom_companyfacts.min.json"), ASML = load("asml_companyfacts.min.json"), TSM = load("tsm_companyfacts.min.json");
const FX = fxTableFrom(JSON.parse(readFileSync(join(FIX, "fx_fred_yearend.min.json"), "utf8")));
const closes = (JSON.parse(readFileSync(join(FIX, "msft_closes.min.json"), "utf8")) as { closes: [string, number][] }).closes;
const lastClose = { date: closes[closes.length - 1][0], price: closes[closes.length - 1][1] };

test("MSFT peer metrics equal the Company page's valuation engine, to the last digit", () => {
  const m = peerMetricsFor(MSFT, "MSFT", lastClose, null);
  const model = buildCompany(MSFT, "MSFT");
  const rep = valuationReport(model, lastClose, null, null, null).current!;
  assert.equal(m.status, "ok");
  assert.equal(m.fcf_ttm_usd, rep.fcf.value); assert.equal(m.fcf_yield_ev_pct, rep.fcfYieldEv.value);
  assert.equal(m.oe_yield_ev_pct, rep.oeYieldEv.value); assert.equal(m.roic_pct, rep.roic.value);
  const i = periodsOf(model).length - 1;
  assert.equal(m.revenue_ttm_usd, ttm(model, i, "revenue").value);
  assert.equal(m.operating_margin_pct, (ttm(model, i, "operatingIncome").value! / ttm(model, i, "revenue").value!) * 100);
  assert.ok(m.revenue_ttm_usd! > 1e11 && m.operating_margin_pct! > 20 && m.operating_margin_pct! < 60 && m.fcf_ttm_usd! > 1e10);
  assert.equal(m.price_date, lastClose.date); assert.equal(m.period_end, periodsOf(model)[i].end); assert.equal(m.currency, "USD");
});

test("without a quote the EV-based figures stay Awaiting Data but the fundamentals remain", () => {
  const m = peerMetricsFor(MSFT, "MSFT", null, null);
  assert.equal(m.status, "ok");
  assert.equal(m.fcf_yield_ev_pct, null); assert.equal(m.oe_yield_ev_pct, null); assert.equal(m.price_date, null);
  assert.ok(m.revenue_ttm_usd! > 1e11 && m.fcf_ttm_usd! > 1e10 && m.operating_margin_pct! > 0);
});

test("XOM and the foreign filers are modelled in USD (20-F annual filers use the fiscal year as TTM)", () => {
  const xom = peerMetricsFor(XOM, "XOM", null, null);
  assert.equal(xom.status, "ok"); assert.ok(xom.revenue_ttm_usd! > 1e11);
  const tsm = peerMetricsFor(TSM, "TSM", null, FX);
  assert.equal(tsm.status, "ok"); assert.equal(tsm.currency, "TWD"); assert.ok(tsm.revenue_ttm_usd! > 2e10 && tsm.revenue_ttm_usd! < 3e11, String(tsm.revenue_ttm_usd));
  assert.ok(tsm.operating_margin_pct! > 20 && tsm.operating_margin_pct! < 70);
  const asml = peerMetricsFor(ASML, "ASML", null, FX);
  assert.equal(asml.status, "ok"); assert.equal(asml.currency, "EUR"); assert.ok(asml.revenue_ttm_usd! > 1e10);
});

test("a foreign filer whose currency needs a rate that is not supplied is Awaiting Data, never a guess", () => {
  const noFx = peerMetricsFor(TSM, "TSM", null, null);
  assert.equal(noFx.status, "awaiting"); assert.match(noFx.reason ?? "", /./);
  assert.equal(noFx.revenue_ttm_usd, null); assert.equal(noFx.fcf_ttm_usd, null); assert.equal(noFx.roic_pct, null);
  const empty = peerMetricsFor({ cik: 1, entityName: "X", facts: {} } as CompanyFactsPayload, "X", null, null);
  assert.equal(empty.status, "awaiting");
});

test("every number is finite or null (no NaN / Infinity can reach the JSON)", () => {
  for (const m of [peerMetricsFor(MSFT, "MSFT", lastClose, null), peerMetricsFor(XOM, "XOM", null, null), peerMetricsFor(TSM, "TSM", null, FX)])
    for (const v of [m.revenue_ttm_usd, m.operating_margin_pct, m.fcf_ttm_usd, m.fcf_yield_ev_pct, m.oe_yield_ev_pct, m.roic_pct]) assert.ok(v === null || Number.isFinite(v));
  JSON.stringify(peerMetricsFor(MSFT, "MSFT", lastClose, null));
});
