// Corporate credit context for the Company Micro-Radar (BLOCK MICRO-04): FRED BAMLH0A0HYM2 (ICE BofA US High Yield Option-Adjusted Spread)
// next to DGS10 (10-year Treasury). Descriptive only: it shows whether credit markets are tight/benign or stressed when reading a
// company's debt profile (leverage, interest coverage, refinancing). FRED carries only ~3 years of this ICE series, so the percentile is
// "within the available history". Bands are analytical reference benchmarks set by the radar owner, not data or advice.
import type { Band } from "./valuation";

export interface Obs { date: string; value: number }
export interface CreditContext {
  dgs10: Obs | null;
  hy: Obs | null;
  hyPercentile: number | null; // 0..100 within the available history (null below 60 observations)
  hyChange1m: number | null; // percentage points vs ~21 trading days earlier
  hyN: number;
}
export const CREDIT_BENCHMARK_NOTE = "HY-spread bands are analytical reference benchmarks, not data or advice. FRED carries ~3 years of this series.";

export function creditRegime(hy: number | null): Band | null {
  if (typeof hy !== "number" || !Number.isFinite(hy)) return null;
  if (hy < 3.5) return { key: "tight", label: "Tight", tone: "emerald", rule: "HY OAS < 3.5%" };
  if (hy < 5) return { key: "benign", label: "Benign", tone: "emerald", rule: "3.5% ≤ HY OAS < 5%" };
  if (hy < 7) return { key: "elevated", label: "Elevated", tone: "amber", rule: "5% ≤ HY OAS < 7%" };
  return { key: "stressed", label: "Stressed", tone: "rose", rule: "HY OAS ≥ 7%" };
}

const clean = (pts: { date: string; value: number | null }[] | undefined): Obs[] => (pts ?? []).filter((p): p is Obs => typeof p.value === "number" && Number.isFinite(p.value));

export function creditFrom(resp: { series?: { id: string; points: { date: string; value: number | null }[] }[] } | null | undefined): CreditContext {
  const by = Object.fromEntries((resp?.series ?? []).map((s) => [s.id, clean(s.points)]));
  const d = by["DGS10"] ?? [], h = by["BAMLH0A0HYM2"] ?? [];
  const last = h[h.length - 1] ?? null;
  const prev = h.length > 21 ? h[h.length - 22] : null;
  let pct: number | null = null;
  if (last && h.length >= 60) {
    const below = h.filter((x) => x.value < last.value).length, eq = h.filter((x) => x.value === last.value).length;
    pct = Math.max(0, Math.min(100, ((below + eq / 2) / h.length) * 100));
  }
  return { dgs10: d[d.length - 1] ?? null, hy: last, hyPercentile: pct, hyChange1m: last && prev ? last.value - prev.value : null, hyN: h.length };
}
