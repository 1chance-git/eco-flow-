// One-tap starter tickers for the Company Micro-Radar: representative archetypes whose SEC facts and Form 4 summaries are pre-cached at
// build time (us_macro_monitor/ingestion/company_precache.py ARCHETYPES mirrors this list). Any other SEC ticker still loads live.
export const ARCHETYPES = [
  { ticker: "MSFT", category: "Software" },
  { ticker: "XOM", category: "Energy" },
  { ticker: "ASML", category: "Semi Equip" },
  { ticker: "TSM", category: "Foundry" },
] as const;
/** Successor registrants: a holding-company reorganization gave the ticker a new CIK while the filing history stayed under the old one
 *  (ExxonMobil Holdings Corp, CIK 2115436, succeeds Exxon Mobil Corp, CIK 34088). Facts and Form 4s of both are combined; mirrored by
 *  us_macro_monitor/ingestion/company_precache.py PREDECESSORS. Any other ticker is read under its current CIK only. */
export const PREDECESSORS: Record<string, number[]> = { XOM: [34088] };
export const archetypeTickers: string[] = ARCHETYPES.map((a) => a.ticker);
export const precachedFactsUrl = (ticker: string) => `data/company_facts_${ticker.toUpperCase()}.json`;
export const precachedForm4Url = (ticker: string) => `data/company_form4_${ticker.toUpperCase()}.json`;
/** Companies whose parsed 10-K / 20-F ships with the static build (mirrors FILING_WATCHLIST in sec_filing_sections.py); any other ticker needs the local API. */
export const FILING_WATCHLIST: string[] = ["MSFT", "XOM", "ASML", "TSM", "NVDA", "AMD", "META", "AVGO"];
export const precachedFilingUrl = (ticker: string) => `data/filing_qualitative_${ticker.toUpperCase()}.json`;
