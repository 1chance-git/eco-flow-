// Foreign-private-issuer support (BLOCK MICRO-04): converts statement amounts reported in EUR, GBP, TWD, JPY, KRW, CHF, CAD or CNY (RMB)
// to USD with official FRED daily exchange rates at the PERIOD-END date (the filing's balance-sheet / fiscal-period date).
// Flows (income, cash flow) are converted at that same period-end spot rate, not an average rate: a stated approximation that
// is shown on every converted figure. Missing rates give null (never a guess), and ADR bundles are detected, never assumed.

export interface FxPair {
  currency: string;
  series: string; // FRED series id
  /** how FRED quotes it: USD per 1 unit of currency, or units of currency per 1 USD */
  quote: "usd_per_ccy" | "ccy_per_usd";
}
export const FX_PAIRS: FxPair[] = [
  { currency: "EUR", series: "DEXUSEU", quote: "usd_per_ccy" },
  { currency: "GBP", series: "DEXUSUK", quote: "usd_per_ccy" },
  { currency: "TWD", series: "DEXTAUS", quote: "ccy_per_usd" },
  { currency: "JPY", series: "DEXJPUS", quote: "ccy_per_usd" },
  { currency: "KRW", series: "DEXKOUS", quote: "ccy_per_usd" },
  { currency: "CHF", series: "DEXSZUS", quote: "ccy_per_usd" },
  { currency: "CAD", series: "DEXCAUS", quote: "ccy_per_usd" },
  { currency: "CNY", series: "DEXCHUS", quote: "ccy_per_usd" }, // yuan per 1 USD, same convention as JPY / KRW / TWD
  { currency: "RMB", series: "DEXCHUS", quote: "ccy_per_usd" }, // some filers tag renminbi amounts with the unit code RMB: same series
];
export const FX_SERIES = [...new Set(FX_PAIRS.map((p) => p.series))];
export const fxPair = (currency: string): FxPair | null => FX_PAIRS.find((p) => p.currency === currency) ?? null;

/** FRED series id -> ascending [date, value] observations (missing "." days already dropped). */
export type FxTable = Record<string, [string, number][]>;
export const FX_MAX_GAP_DAYS = 7; // weekends and holidays: the latest rate on or before the date, at most a week old

export interface FxRate {
  usdPerUnit: number; // USD per 1 unit of the filing currency
  observed: number; // the FRED value as published
  date: string; // the observation date used
}
const DAY = 86_400_000;

export function rateOn(table: FxTable | null, pair: FxPair, date: string): FxRate | null {
  const rows = table?.[pair.series];
  if (!rows?.length) return null;
  let lo = 0;
  let hi = rows.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid][0] <= date) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (best < 0) return null;
  const [d, obs] = rows[best];
  if (!Number.isFinite(obs) || obs <= 0 || (Date.parse(date) - Date.parse(d)) / DAY > FX_MAX_GAP_DAYS) return null;
  return { usdPerUnit: pair.quote === "usd_per_ccy" ? obs : 1 / obs, observed: obs, date: d };
}

/** Parse the /macro/timeseries response for FX_SERIES into an FxTable. */
export function fxTableFrom(resp: { series?: { id: string; points: { date: string; value: number | null }[] }[] } | null | undefined): FxTable {
  const out: FxTable = {};
  for (const s of resp?.series ?? []) out[s.id] = s.points.filter((p) => typeof p.value === "number" && Number.isFinite(p.value)).map((p) => [p.date, p.value as number]);
  return out;
}

// ---- ADR ratio guard -------------------------------------------------------------------------------------------------
export const ADR_RATIOS = [2, 4, 5, 10] as const;
export const ADR_TOLERANCE = 0.05;
export interface AdrResult {
  /** none: share count and quote agree (1:1) · adr: a standard bundle was detected and shares normalized · mismatch: neither (flagged, not adjusted) · unchecked: an input is missing */
  status: "none" | "adr" | "mismatch" | "unchecked";
  ratio: number | null; // ordinary shares per ADR when status === "adr"
  rawRatio: number | null; // ADR price × SEC shares ÷ quote market cap
  note: string;
}
/** Cross-check Quote_Market_Cap against ADR_Price × SEC_Shares_Outstanding. SEC cover pages count ORDINARY shares; an ADR represents a bundle of them,
 *  so price × ordinary shares overstates the company by the bundle size. If the ratio sits within 5% of 2, 4, 5 or 10 the share count is divided
 *  by that bundle (ADR-equivalent shares) so market cap, EV and FCF/EV are not distorted. Anything else is flagged and left unadjusted. */
export function detectAdr(price: number | null, secShares: number | null, quoteMarketCap: number | null, tol = ADR_TOLERANCE): AdrResult {
  const ok = (x: number | null): x is number => typeof x === "number" && Number.isFinite(x) && x > 0;
  if (!ok(price) || !ok(secShares) || !ok(quoteMarketCap)) return { status: "unchecked", ratio: null, rawRatio: null, note: "Needs a quote, a share count and a quoted market cap." };
  const raw = (price * secShares) / quoteMarketCap;
  if (Math.abs(raw - 1) <= tol) return { status: "none", ratio: null, rawRatio: raw, note: `Price × SEC shares is ${(Math.abs(raw - 1) * 100).toFixed(1)}% from the quoted market cap: 1:1.` };
  for (const n of ADR_RATIOS) {
    if (Math.abs(raw / n - 1) <= tol) return { status: "adr", ratio: n, rawRatio: raw, note: `Price × SEC shares is ${raw.toFixed(2)}× the quoted market cap: a ${n}:1 ADR bundle (within 5%). Shares divided by ${n}.` };
  }
  return { status: "mismatch", ratio: null, rawRatio: raw, note: `Price × SEC shares is ${raw.toFixed(2)}× the quoted market cap: not 1:1 and not a standard 2/4/5/10 ADR bundle. Not adjusted.` };
}
