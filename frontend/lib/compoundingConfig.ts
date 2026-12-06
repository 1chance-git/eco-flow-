// 10Y $10K view configuration: starter archetypes (pre-cached at build time by us_macro_monitor/ingestion/compounding.py ARCHETYPES),
// default basket and one-tap baskets.
export const ARCHETYPE_TICKERS = ["MSFT", "XOM", "ASML", "TSM", "NVDA", "V", "SPGI", "SPY", "QQQ", "GLD", "BTC", "ETH", "SOL"] as const;
/** Crypto symbols mean the coins (Yahoo BTC-USD / ETH-USD / SOL-USD), not same-named funds; CoinGecko ids feed the #/crypto deep links. */
export const CRYPTO_IDS: Record<string, string> = { BTC: "bitcoin", ETH: "ethereum", SOL: "solana" };
export const isCrypto = (t: string) => t.toUpperCase() in CRYPTO_IDS;
export const yahooSymbol = (t: string) => (isCrypto(t) ? t.toUpperCase() + "-USD" : t.toUpperCase());
export const HORIZONS = [5, 10] as const;
export type Horizon = (typeof HORIZONS)[number];
export const ASSET_NAMES: Record<string, string> = {
  MSFT: "Microsoft", XOM: "Exxon Mobil", ASML: "ASML Holding", TSM: "TSMC", NVDA: "NVIDIA", V: "Visa", SPGI: "S&P Global", SPY: "S&P 500 ETF", QQQ: "Nasdaq-100 ETF",
  GLD: "Gold ETF", BTC: "Bitcoin", ETH: "Ethereum", SOL: "Solana",
};
export const DEFAULT_BASKET = ["MSFT", "XOM", "ASML", "TSM", "SPY"];
/** One-tap baskets; `years` (when set) also switches the horizon. */
export const BASKETS: { id: string; label: string; tickers: string[]; years?: 5 | 10 }[] = [
  { id: "stocks-crypto", label: "Stocks vs Crypto (5Y)", tickers: ["MSFT", "TSM", "BTC", "SOL"], years: 5 },
  { id: "semis-energy", label: "Global Semis & Energy (10Y)", tickers: ["MSFT", "ASML", "TSM", "XOM"], years: 10 },
  { id: "hard-spy", label: "Hard Assets vs S&P 500", tickers: ["BTC", "GLD", "XOM", "SPY"] },
  { id: "semis", label: "Global Semis & Tech", tickers: ["MSFT", "NVDA", "ASML", "TSM"] },
  { id: "hard", label: "Hard Assets & Compounders", tickers: ["XOM", "GLD", "V", "SPY"] },
];
export const MIN_TICKERS = 2;
export const MAX_TICKERS = 5;
export const BENCHMARK = "SPY"; // S&P 500: the spread-vs-market baseline (always loaded, even when not plotted)
/** Funds with no SEC company filings: no Company Micro-Radar link. */
export const NON_COMPANY = new Set(["SPY", "QQQ", "GLD", "IVV", "VOO", "VTI", "IWM", "DIA", "SLV", "TLT", "BTC", "ETH", "SOL"]);
export const PALETTE = ["#22d3ee", "#f59e0b", "#a78bfa", "#34d399", "#f472b6"];
export const precachedSeriesUrl = (ticker: string) => `data/compounding_${ticker.toUpperCase().replace(/[^A-Za-z0-9]+/g, "_")}.json`;
export const TICKER_RE = /^[A-Z0-9][A-Z0-9.\-=^]{0,11}$/;
