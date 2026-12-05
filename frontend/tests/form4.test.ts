// BLOCK MICRO-04: TypeScript Form 4 port, run on the SAME fixtures as the Python engine (tests/fixtures/form4).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { exemptResult, fetchForm4, foreignPrivateIssuer, parseForm4, rawXmlName, selectForm4Filings, summarize, type Form4Trade, type SubmissionsLike } from "../lib/form4";

const DIR = join(process.cwd(), "..", "tests", "fixtures", "form4");
const xml = (n: string) => readFileSync(join(DIR, n), "utf8");
const subs = (t: string) => JSON.parse(readFileSync(join(DIR, `submissions_${t}.min.json`), "utf8")) as SubmissionsLike;
const parse = (n: string, expect: number | null = null) => parseForm4(xml(n), "0000000001-26-000001", "2026-11-21", 1, expect);
const TODAY = "2026-12-04";

test("P is a buy and S a sell, with value, role, 10b5-1 flag and the EDGAR filing-index link", () => {
  const { trades: [b], issuer } = parse("p_open_market_buy.xml");
  assert.equal(issuer, 1); assert.deepEqual([b.code, b.side, b.shares, b.price, b.value], ["P", "buy", 1000, 50, 50000]);
  assert.equal(b.insider, "Doe Jane A."); assert.equal(b.role, "Chief Financial Officer");
  assert.equal(b.url, "https://www.sec.gov/Archives/edgar/data/1/000000000126000001/0000000001-26-000001-index.htm");
  const { trades: [s] } = parse("s_open_market_sale_10b5.xml");
  assert.deepEqual([s.code, s.side, s.value, s.plan_10b5_1, s.role], ["S", "sell", 151250, true, "Director"]);
});
test("F, A, M, G and derivative-table rows are ignored", () => {
  assert.deepEqual(parse("f_tax_withholding_only.xml").trades, []);
  assert.deepEqual(parse("derivative_only.xml").trades, []);
  assert.deepEqual(parse("mixed_a_m_s_p.xml").trades.map((t) => [t.code, t.shares]), [["S", 1500], ["P", 200], ["S", 800]]);
});
test("no price -> no dollar value (never 0); two owners joined; another issuer's Form 4 is skipped", () => {
  const t = parse("sale_without_price.xml").trades;
  assert.equal(t[0].price, null); assert.equal(t[0].value, null);
  const s = summarize(t); assert.equal(s.insider_sales_12m_usd, 7000); assert.equal(s.unpriced_trades, 1);
  assert.equal(parse("two_owners_buy.xml").trades[0].insider, "Jointly Owned LLC / Larry Large");
  assert.deepEqual(parse("p_open_market_buy.xml", 999), { trades: [], issuer: 1 });
  assert.deepEqual(parseForm4(xml("real_msft_form4_a.xml"), "0000789019-26-000240", "2026-12-01", 789019, 789019), { trades: [], issuer: 789019 });
});
const T = (side: "buy" | "sell", value: number, date: string): Form4Trade => ({ date, insider: "X", role: "r", side, code: side === "buy" ? "P" : "S", shares: 1, price: value, value, accession: "a", filing_date: date, url: "u", plan_10b5_1: null, security: "" });
test("summary: totals, net flow, buy/sell ratio (null without sales, never Infinity), five most recent", () => {
  const s = summarize([T("buy", 100, "2026-01-01"), T("buy", 300, "2026-02-01"), T("sell", 1000, "2026-03-01"), T("sell", 500, "2026-04-01"), T("buy", 50, "2026-05-01"), T("sell", 10, "2026-06-01"), T("buy", 5, "2026-07-01")]);
  assert.deepEqual([s.insider_purchases_12m_usd, s.insider_sales_12m_usd, s.net_insider_flow_12m_usd], [455, 1510, -1055]);
  assert.ok(Math.abs(s.buy_to_sell_ratio! - 455 / 1510) < 1e-12);
  assert.deepEqual(s.recent_trades.map((t) => t.date), ["2026-07-01", "2026-06-01", "2026-05-01", "2026-04-01", "2026-03-01"]);
  assert.equal(summarize([T("buy", 1, "2026-01-01")]).buy_to_sell_ratio, null);
  assert.equal(summarize([]).recent_trades.length, 0);
});
test("selection on the real submissions: MSFT newest 25 (truncated), ASML and TSM are foreign 20-F filers (exempt)", () => {
  const m = selectForm4Filings(subs("MSFT"), TODAY);
  assert.equal(m.filings.length, 25); assert.equal(m.truncated, true); assert.equal(m.fpi, null);
  const d = m.filings.map((f) => f.filing_date); assert.deepEqual(d, [...d].sort().reverse());
  assert.equal(selectForm4Filings(subs("XOM"), TODAY).window_start, "2025-12-04");
  assert.equal(selectForm4Filings(subs("ASML"), TODAY).fpi, "20-F"); assert.equal(selectForm4Filings(subs("TSM"), TODAY).fpi, "20-F");
  assert.equal(foreignPrivateIssuer(new Set(["20-F", "10-K"])), null); assert.equal(foreignPrivateIssuer(new Set(["40-F"])), "40-F");
  assert.equal(rawXmlName("xslF345X06/form4.xml"), "form4.xml");
});
test("fetchForm4: aggregates open-market trades from raw XML URLs; exempt filers make no XML request; issuer filter; unreadable filings are errors", async () => {
  const rows = [["0000000001-26-000010", "2026-11-21", "p_open_market_buy.xml"], ["0000000001-26-000009", "2026-11-20", "s_open_market_sale_10b5.xml"], ["0000000001-26-000008", "2026-11-19", "f_tax_withholding_only.xml"], ["0000000001-26-000007", "2026-11-18", "mixed_a_m_s_p.xml"]];
  const sub = { filings: { recent: { form: ["4", "4", "4", "4", "10-K"], accessionNumber: [...rows.map((r) => r[0]), "x"], filingDate: [...rows.map((r) => r[1]), "2026-07-01"], primaryDocument: [...rows.map((r) => `xslF345X06/${r[2]}`), "10k.htm"] } } };
  const urls: string[] = [];
  const io = (fail = "") => ({ json: async (u: string) => (urls.push(u), sub), text: async (u: string) => { urls.push(u); if (fail && u.includes(fail)) throw new Error("HTTP 503"); return xml(u.split("/").pop()!); } });
  const out = await fetchForm4("EXM", 1, "sec", io(), TODAY);
  assert.equal(out.status, "ok"); assert.equal(out.insider_purchases_12m_usd, 61000); assert.equal(out.insider_sales_12m_usd, 293050);
  assert.equal(out.net_insider_flow_12m_usd, 61000 - 293050); assert.equal(out.window!.filings_read, 4); assert.equal(out.window!.from, "2026-11-18");
  assert.ok(urls[0].endsWith("sec/submissions/CIK0000000001") && urls.slice(1).every((u) => u.startsWith("sec/form4/1/00000000012600") && !u.includes("xslF345")));
  const other = await fetchForm4("EXM", 999, "sec", io(), TODAY);
  assert.equal(other.open_market_buys, 0); assert.equal(other.window!.other_issuer_skipped, 4);
  const bad = await fetchForm4("EXM", 1, "sec", io("p_open_market_buy.xml"), TODAY);
  assert.equal(bad.errors!.length, 1); assert.equal(bad.window!.filings_read, 3); assert.equal(bad.insider_purchases_12m_usd, 11000);
  for (const t of ["ASML", "TSM"]) {
    const calls: string[] = [];
    const r = await fetchForm4(t, 1, "sec", { json: async (u) => (calls.push(u), subs(t)), text: async () => "" }, TODAY);
    assert.equal(r.status, "exempt"); assert.equal(r.exempt_label, "Exempt (Foreign 20-F Filer)"); assert.equal(calls.length, 1); assert.equal(r.insider_purchases_12m_usd, undefined);
  }
  assert.equal(exemptResult("TSM", 1046179, "20-F").exempt_label, "Exempt (Foreign 20-F Filer)");
  const down = await fetchForm4("EXM", 1, "sec", { json: async () => { throw new Error("HTTP 502"); }, text: async () => "" }, TODAY);
  assert.equal(down.status, "unavailable");
});

test("successor registrant (XOM): Form 4s from both CIKs are merged and the predecessor's issuer CIK counts", async () => {
  const sNew = { filings: { recent: { form: ["4"], accessionNumber: ["0000000002-26-000002"], filingDate: ["2026-11-30"], primaryDocument: ["xslF345X06/p_open_market_buy.xml"] } } };
  const sOld = { filings: { recent: { form: ["4", "10-K"], accessionNumber: ["0000000001-26-000001", "k"], filingDate: ["2026-06-01", "2026-02-01"], primaryDocument: ["xslF345X06/s_open_market_sale_10b5.xml", "10k.htm"] } } };
  const urls: string[] = [];
  const io = { json: async (u: string) => (urls.push(u), u.includes("CIK0000000002") ? sNew : sOld), text: async (u: string) => (urls.push(u), xml(u.split("/").pop()!)) };
  const out = await fetchForm4("XOM", [2, 1], "sec", io, TODAY);
  assert.equal(out.status, "ok"); assert.equal(out.window!.filings_read, 2);
  assert.equal(out.insider_purchases_12m_usd, 50000); assert.equal(out.insider_sales_12m_usd, 151250);
  assert.ok(urls.some((u) => u.includes("form4/2/000000000226000002/")) && urls.some((u) => u.includes("form4/1/000000000126000001/")));
  const only = await fetchForm4("XOM", 2, "sec", io, TODAY);
  assert.equal(only.open_market_buys, 0); assert.equal(only.window!.other_issuer_skipped, 1);
});
