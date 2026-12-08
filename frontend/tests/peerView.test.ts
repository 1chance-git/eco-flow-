// BLOCK MICRO-08: cohort share maths used by the stacked bar and the side-by-side table.
import assert from "node:assert/strict";
import { test } from "node:test";

import type { PeerMetrics } from "../lib/peerMetrics";
import { compareTickers, fmtPct, memberShares, segments, type PeerEntry } from "../lib/peerView";

const m = (rev: number | null, fcf: number | null): PeerMetrics => ({ status: "ok", revenue_ttm_usd: rev, fcf_ttm_usd: fcf } as PeerMetrics);
const METRICS = { NVDA: m(60, 30), AVGO: m(40, -5), AMD: m(100, 10), INTC: m(null, null) };
const ENTRY: PeerEntry = {
  ticker: "NVDA", sic: "3674", cohort_basis: "sic4", named: [], sic_peers: [], peers: ["AVGO", "AMD", "INTC", "X1", "X2", "X3"], shares: null,
  cohort: ["AMD", "NVDA", "AVGO", "INTC"], cohort_totals: { revenue_usd: 200, fcf_positive_usd: 40 },
};

test("revenue shares of the cohort sum to 100 and FCF uses positive capture only", () => {
  const rev = segments(ENTRY, METRICS, "revenue", "NVDA");
  assert.equal(rev.reduce((a, s) => a + s.pct, 0), 100);
  assert.deepEqual(rev.map((s) => s.ticker), ["AMD", "NVDA", "AVGO"]);
  const fcf = segments(ENTRY, METRICS, "fcf", "NVDA");
  assert.deepEqual(fcf.map((s) => s.ticker), ["NVDA", "AMD"]);
  assert.equal(fcf.reduce((a, s) => a + s.pct, 0), 100);
});

test("negative FCF is zero capture, missing numbers stay null", () => {
  assert.equal(memberShares(ENTRY, METRICS, "AVGO").fcf_pct, 0);
  assert.equal(memberShares(ENTRY, METRICS, "NVDA").fcf_pct, 75);
  assert.equal(memberShares(ENTRY, METRICS, "INTC").revenue_pct, null);
  assert.equal(memberShares(ENTRY, METRICS, "ZZZ").inCohort, false);
  assert.equal(fmtPct(null), "Awaiting Data");
});

test("comparison columns are the company plus four peers", () => {
  assert.deepEqual(compareTickers(ENTRY, "nvda"), ["NVDA", "AVGO", "AMD", "INTC", "X1"]);
});
