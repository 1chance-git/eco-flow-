// 10-K / 20-F Filing X-Ray helpers: badge, item titles per form, competitor link targets, safe SEC links, section counts, and the real JSON shape.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { AWAITING_LABEL, competitorTarget, edgarFilingsUrl, type FilingIndex, type FilingQualitative, filingBadge, indexHas, isAwaiting, NOT_BROKEN_OUT, safeSecUrl, sectionsFound, subsectionsFilled, tabTitles } from "../lib/filing";
import { filingIndexUrl, precachedFilingUrl } from "../lib/companyArchetypes";

test("badge, tab titles and awaiting label follow the filing form", () => {
  assert.equal(filingBadge({ form: "10-K", filed: "2026-07-29" }), "FORM 10-K · Filed 2026-07-29");
  assert.equal(filingBadge({ form: "20-F", filed: "2026-04-16" }), "FORM 20-F · Filed 2026-04-16");
  assert.deepEqual(tabTitles("10-K"), { business: "Item 1: Business & Moat", mdna: "Item 7: MD&A Drivers", footnotes: "Footnotes: Debt & Commitments", risks: "Item 1A: Structural Risks" });
  assert.deepEqual(tabTitles("20-F"), { business: "Item 4: Business & Moat", mdna: "Item 5: MD&A Drivers", footnotes: "Footnotes: Debt & Commitments", risks: "Item 3.D: Structural Risks" });
  assert.equal(AWAITING_LABEL, "Awaiting Filing Section");
  assert.equal(isAwaiting(undefined), true); assert.equal(isAwaiting({ status: "awaiting" }), true); assert.equal(isAwaiting({ status: "ok" }), false);
});

test("a competitor chip links to a Micro-Radar only for a real SEC ticker that is not the company itself", () => {
  assert.equal(competitorTarget({ ticker: "AMD" }, "NVDA"), "AMD");
  assert.equal(competitorTarget({ ticker: "brk.b" }, "NVDA"), null);      // not upper-case ticker syntax: never routed
  assert.equal(competitorTarget({ ticker: null }, "NVDA"), null);
  assert.equal(competitorTarget({ ticker: "NVDA" }, "nvda"), null);
  assert.equal(competitorTarget({ ticker: "<script>" }, "NVDA"), null);
});

test("only https sec.gov links are rendered as filing links; EDGAR fallback link pads the CIK", () => {
  assert.equal(safeSecUrl("https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/"), "https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/");
  for (const bad of ["http://www.sec.gov/Archives/x", "https://evil.example/www.sec.gov/", "javascript:alert(1)", "https://www.sec.gov/<x>", undefined]) assert.equal(safeSecUrl(bad as string | undefined), null);
  assert.equal(edgarFilingsUrl(789019), "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0000789019&owner=include&count=40");
  assert.equal(precachedFilingUrl("msft"), "data/filing_qualitative_MSFT.json");
});

test("the filing index decides which tickers have a pre-parsed file", () => {
  const idx: FilingIndex = { count: 2, tickers: { MSFT: { form: "10-K", filed: "2026-07-29" }, TSM: { form: "20-F", filed: "2026-04-16" } } };
  assert.equal(indexHas(idx, "msft"), true); assert.equal(indexHas(idx, "TSM"), true);
  assert.equal(indexHas(idx, "AAPL"), false); assert.equal(indexHas(idx, "constructor"), false); assert.equal(indexHas(null, "MSFT"), false);
  assert.equal(filingIndexUrl, "data/filing_index.json");
  assert.equal(NOT_BROKEN_OUT, "Not explicitly broken out in filing");
});

test("sectionsFound counts the four sections; footnotes count when any schedule is found", () => {
  const base = { schema: 1, ticker: "T", cik: 1, status: "ok" } as FilingQualitative;
  assert.equal(sectionsFound(base), 0);
  assert.equal(sectionsFound({ ...base, business: { status: "ok", subsections: [{ id: "core", title: "x", status: "ok", bullets: [{ label: "", text: "t", cite: { form: "10-K", filed: "2026-01-01", section: "Item 1" } }] }] }, mdna: { status: "awaiting" }, footnotes: { status: "ok" }, risks: { status: "ok" } }), 3);
});

test("the JSON the Python extractor writes has the shape the panel reads (when a generated sample is present)", () => {
  const dir = join(process.cwd(), "tests", "fixtures");
  const sample = JSON.parse(readFileSync(join(dir, "filing_qualitative_sample.json"), "utf8")) as FilingQualitative;
  assert.equal(sample.status, "ok");
  assert.match(filingBadge(sample.filing!), /^FORM (10-K|20-F) · Filed \d{4}-\d{2}-\d{2}$/);
  assert.equal(sectionsFound(sample), 4);
  const subs = [...(sample.business?.subsections ?? []), ...(sample.mdna?.subsections ?? [])];
  assert.deepEqual(sample.business?.subsections?.map((x) => x.title), ["Core Business Model & Products", "Revenue Engines & Monetization", "Customers, End-Markets & Geography", "Moat, R&D & Competitive Edge"]);
  assert.deepEqual(sample.mdna?.subsections?.map((x) => x.title), ["Top-Line Revenue & Demand Drivers", "Margin & Cost Structure Shifts", "Cash Flow & Capital Allocation Priorities", "Liquidity & Near-Term Operational Focus"]);
  assert.equal(subsectionsFilled(sample), 8);
  for (const sub of subs) {
    assert.ok(sub.status === "ok" ? sub.bullets.length > 0 : sub.label === NOT_BROKEN_OUT);
    for (const b of sub.bullets) assert.ok(b.text.length > 20 && b.cite.form === sample.filing!.form && b.cite.filed === sample.filing!.filed && /^Item (1|7)/.test(b.cite.section), JSON.stringify(b).slice(0, 80));
  }
  for (const b of sample.risks?.bullets ?? []) assert.ok(b.text.length > 20 && b.cite.form === sample.filing!.form && b.cite.section.length > 3);
  assert.ok(sample.footnotes?.debt?.rows?.length && sample.footnotes.debt.cite);
  assert.ok(safeSecUrl(sample.filing!.url) && safeSecUrl(sample.filing!.index_url));
  assert.doesNotMatch(JSON.stringify(sample), /\b(buy rating|sell rating|price target|outperform|undervalued|overvalued)\b/i);
});
