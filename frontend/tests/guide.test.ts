// The plain-English guide must stay explanatory: complete coverage, two-sentence tips, no advice wording.
import assert from "node:assert/strict";
import { test } from "node:test";

import { GUIDE, TIPS } from "../lib/guideCopy";

const MACRO_GAUGES = ["inflation_heat", "debt_service_burden", "yield_curve_treasury_liquidity_stress", "speculative_vs_productive_capital"];
const COMPANY_GAUGES = ["liquidity", "debt_service", "capital_allocation", "earnings_quality", "leverage"];
const VALUATION = ["fcf_ev", "oe_ev", "roic"];
const ADVICE = /\b(you should|should buy|buy it|sell it|undervalued|overvalued|price target|target price|will rise|will fall|cheap|expensive|bargain)\b/i;

test("every gauge and valuation card has a tooltip", () => {
  for (const k of [...MACRO_GAUGES, ...COMPANY_GAUGES, ...VALUATION]) assert.ok(TIPS[k], `missing tip: ${k}`);
});

test("each tooltip is exactly two sentences (what it measures, then healthy vs stretched)", () => {
  for (const [k, t] of Object.entries(TIPS)) {
    const sentences = t.split(/(?<=[.!?])\s+(?=[A-Z])/);
    assert.equal(sentences.length, 2, `${k}: ${sentences.length} sentences`);
  }
});

test("no recommendation or prediction wording anywhere in tips or guide", () => {
  for (const [k, t] of Object.entries(TIPS)) assert.doesNotMatch(t, ADVICE, k);
  for (const g of Object.values(GUIDE))
    for (const s of g.sections)
      for (const b of s.blocks) for (const text of "p" in b ? [b.p] : b.ul.map((u) => u[1])) assert.doesNotMatch(text, ADVICE, `${s.id}: ${text.slice(0, 40)}`);
});

test("every radar has the four sections, in order (Crypto adds a trailing search section)", () => {
  const base = ["big-picture", "pipes", "gauges", "checks"];
  for (const [view, g] of Object.entries(GUIDE)) assert.deepEqual(g.sections.map((s) => s.id), view === "crypto" ? [...base, "search"] : base);
});

test("copy matches what each radar actually shows", () => {
  const macro = JSON.stringify(GUIDE.macro);
  for (const name of ["Inflation Heat", "Debt-Service Burden", "Yield Curve & Liquidity Stress", "Capital Allocation X-Ray", "FLAGGED"]) assert.ok(macro.includes(name), name);
  const co = JSON.stringify(GUIDE.company);
  for (const name of ["Liquidity", "Debt service", "Capital allocation", "Earnings quality", "Leverage", "Enterprise Value", "Owner earnings", "5Y Avg", "10Y Treasury", "UNOFFICIAL"]) assert.ok(co.includes(name), name);
});
