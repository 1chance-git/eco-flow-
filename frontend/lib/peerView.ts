// Competitive landscape view-model (BLOCK MICRO-10): types of data/peer_graph.json and data/peer_metrics.json plus the pure maths the strip and the comparison
// table use. A share is computed ONLY from the tracked SEC SIC public cohort's numbers: it is not total market share. Missing numbers stay null ("Awaiting Data").
import type { PeerMetrics } from "./peerMetrics";

export type PeerSource = "filing_named" | "sec_sic";
export interface PeerNamed { ticker: string; source: "filing_named"; tracked: boolean }
export interface PeerSic { ticker: string; source: "sec_sic"; revenue_share_pct: number | null }
export interface CohortShares { revenue_pct: number; fcf_pct: number | null; n_revenue: number; n_fcf: number }
export interface PeerEntry {
  ticker: string;
  sic: string | null;
  sic_description?: string | null;
  cohort_basis: "sic4" | "sic3" | null;
  cohort_label?: string | null;
  named: PeerNamed[];
  sic_peers: PeerSic[];
  peers: string[];                       // comparison set: filing-named rivals, topped up with SIC peers when the filing names fewer than four
  shares: CohortShares | null;
  cohort: string[];                      // the company plus its SIC cohort, largest revenue first
  cohort_totals: { revenue_usd: number | null; fcf_positive_usd: number | null } | null;
}
export interface PeerGraph { generated_at?: string; basis_note: string; count: number; tickers: Record<string, PeerEntry> }
export interface PeerMetricsFile { generated_at?: string | null; count: number; ok: number; metrics: Record<string, PeerMetrics> }
export interface PeersState { entry: PeerEntry | null; metrics: Record<string, PeerMetrics> | null; loaded: boolean }

export const AWAITING_DATA = "Awaiting Data";
export const COHORT_SUBLABEL = "Share of tracked SEC SIC public cohort (excludes private/non-US-listed firms)";
export const PROVENANCE = { named: "NAMED IN FILING", sic: "SEC SIC PEERS", cohort: "PUBLIC COHORT SHARE" } as const;

const fin = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
export const fmtPct = (v: number | null | undefined, digits = 1): string => (fin(v) ? `${v.toFixed(digits)}%` : AWAITING_DATA);
export const fmtUsdB = (v: number | null | undefined): string => (fin(v) ? `${v < 0 ? "−" : ""}$${(Math.abs(v) / 1e9).toFixed(Math.abs(v) >= 1e10 ? 0 : 1)}B` : AWAITING_DATA);

/** This member's share of the cohort's combined TTM revenue and POSITIVE free cash flow, from the same totals the build used. */
export function memberShares(entry: PeerEntry | null, metrics: Record<string, PeerMetrics> | null, ticker: string): { revenue_pct: number | null; fcf_pct: number | null; inCohort: boolean } {
  const t = ticker.toUpperCase();
  const tot = entry?.cohort_totals;
  const m = metrics?.[t];
  const inCohort = !!entry && entry.cohort.includes(t);
  if (!entry || !tot || !inCohort || !m) return { revenue_pct: null, fcf_pct: null, inCohort };
  return {
    inCohort,
    revenue_pct: fin(m.revenue_ttm_usd) && m.revenue_ttm_usd > 0 && fin(tot.revenue_usd) ? (m.revenue_ttm_usd / tot.revenue_usd) * 100 : null,
    fcf_pct: fin(m.fcf_ttm_usd) && fin(tot.fcf_positive_usd) ? (Math.max(0, m.fcf_ttm_usd) / tot.fcf_positive_usd) * 100 : null,
  };
}

export interface Segment { ticker: string; pct: number; self: boolean }
/** Stacked-bar segments (largest first): every cohort member with a positive amount, as a share of the cohort total. FCF segments exist only for positive FCF. */
export function segments(entry: PeerEntry | null, metrics: Record<string, PeerMetrics> | null, kind: "revenue" | "fcf", self: string): Segment[] {
  if (!entry?.cohort_totals || !metrics) return [];
  const total = kind === "revenue" ? entry.cohort_totals.revenue_usd : entry.cohort_totals.fcf_positive_usd;
  if (!fin(total) || total <= 0) return [];
  return entry.cohort
    .map((t) => ({ t, v: kind === "revenue" ? metrics[t]?.revenue_ttm_usd : metrics[t]?.fcf_ttm_usd }))
    .filter((x): x is { t: string; v: number } => fin(x.v) && x.v > 0)
    .sort((a, b) => b.v - a.v)
    .map((x) => ({ ticker: x.t, pct: (x.v / total) * 100, self: x.t === self.toUpperCase() }));
}

/** Columns of the side-by-side table: the company, then its first four comparison peers. */
export const compareTickers = (entry: PeerEntry | null, ticker: string): string[] => [ticker.toUpperCase(), ...(entry?.peers ?? []).filter((p) => p !== ticker.toUpperCase()).slice(0, 4)];
