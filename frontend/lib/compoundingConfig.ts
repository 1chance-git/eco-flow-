// 10Y $10K view configuration: starter archetypes (pre-cached at build time by us_macro_monitor/ingestion/compounding.py ARCHETYPES),
// default basket and one-tap baskets.
export const ARCHETYPE_TICKERS = ["MSFT", "XOM", "ASML", "TSM", "NVDA", "V", "SPGI", "SPY", "QQQ", "GLD"] as const;
export const DEFAULT_BASKET = ["MSFT", "XOM", "ASML", "TSM", "SPY"];
export const BASKETS = [
  { id: "semis", label: "Global Semis & Tech", tickers: ["MSFT", "NVDA", "ASML", "TSM"] },
  { id: "hard", label: "Hard Assets & Compounders", tickers: ["XOM", "GLD", "V", "SPY"] },
] as const;
export const MIN_TICKERS = 2;
export const MAX_TICKERS = 5;
export const BENCHMARK = "SPY"; // S&P 500: the spread-vs-market baseline (always loaded, even when not plotted)
/** Funds with no SEC company filings: no Company Micro-Radar link. */
export const NON_COMPANY = new Set(["SPY", "QQQ", "GLD", "IVV", "VOO", "VTI", "IWM", "DIA", "SLV", "TLT"]);
export const PALETTE = ["#22d3ee", "#f59e0b", "#a78bfa", "#34d399", "#f472b6"];
export const precachedSeriesUrl = (ticker: string) => `data/compounding_${ticker.toUpperCase().replace(/[^A-Za-z0-9]+/g, "_")}.json`;
export const TICKER_RE = /^[A-Z0-9][A-Z0-9.\-=^]{0,11}$/;
