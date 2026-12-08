// Peer-comparison metrics (BLOCK MICRO-10): one company's TTM revenue, operating margin, FCF, FCF / EV, owner-earnings / EV and ROIC, computed by the SAME
// XBRL model and valuation engine the Company page uses (lib/company.ts, lib/valuation.ts), so a peer table can never disagree with the Valuation cards.
// Used by the build (snapshot/peer_metrics.ts) and by tests; no React. A figure the pipeline cannot support is null ("Awaiting Data"), never estimated.
import { buildCompany, type CompanyFactsPayload, detectReporting } from "./company";
import { fxPair, type FxTable } from "./fx";
import { periodsOf, ttm, valuationReport } from "./valuation";

export interface PeerMetrics {
  status: "ok" | "awaiting";
  reason?: string;
  currency?: string;                 // reporting currency of the filing (amounts below are USD)
  period_end?: string;               // end of the latest reported period the TTM figures cover
  price_date?: string | null;        // close used for EV-based figures (null: none)
  revenue_ttm_usd: number | null;
  operating_margin_pct: number | null;
  fcf_ttm_usd: number | null;
  fcf_yield_ev_pct: number | null;
  oe_yield_ev_pct: number | null;
  roic_pct: number | null;
}

const fin = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const val = (x: { value: number | null }): number | null => (fin(x.value) ? x.value : null);
const awaiting = (reason: string): PeerMetrics => ({ status: "awaiting", reason, revenue_ttm_usd: null, operating_margin_pct: null, fcf_ttm_usd: null, fcf_yield_ev_pct: null, oe_yield_ev_pct: null, roic_pct: null });

/** `price` is the latest as-traded close (null = no quote: EV-based figures stay null); `yahooMarketCap` lets the engine detect ADR bundles (foreign filers). */
export function peerMetricsFor(payload: CompanyFactsPayload, ticker: string, price: { date: string; price: number } | null, fx: FxTable | null, yahooMarketCap: number | null = null): PeerMetrics {
  const rep = detectReporting(payload);
  const useFx = rep && rep.currency !== "USD" && fxPair(rep.currency) ? fx : null;
  let model;
  try {
    model = buildCompany(payload, ticker, 10, useFx);
  } catch (e) {
    return awaiting(`XBRL could not be modelled (${e instanceof Error ? e.message : String(e)})`);
  }
  if (model.unsupported) return awaiting(model.unsupported);
  const per = periodsOf(model);
  if (!per.length) return awaiting("No annual or quarterly statements in SEC XBRL.");
  const i = per.length - 1;
  const report = valuationReport(model, price, null, null, fin(yahooMarketCap) ? yahooMarketCap : null);
  const c = report.current;
  const revenue = val(ttm(model, i, "revenue"));
  const opInc = val(ttm(model, i, "operatingIncome"));
  return {
    status: "ok",
    currency: rep?.currency ?? "USD",
    period_end: per[i].end,
    price_date: c?.priceDate ?? null,
    revenue_ttm_usd: revenue !== null && revenue > 0 ? revenue : null,
    operating_margin_pct: revenue !== null && revenue > 0 && opInc !== null ? (opInc / revenue) * 100 : null,
    fcf_ttm_usd: c ? val(c.fcf) : null,
    fcf_yield_ev_pct: c ? val(c.fcfYieldEv) : null,
    oe_yield_ev_pct: c ? val(c.oeYieldEv) : null,
    roic_pct: c ? val(c.roic) : null,
  };
}
