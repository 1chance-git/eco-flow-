// BLOCK MICRO-02 — read-only valuation & owner-earnings check (no forecasts, targets or ratings).
//
// Every figure is either REPORTED (one SEC XBRL value), DERIVED (deterministic arithmetic on SEC values
// and/or a market quote, formula attached), UNOFFICIAL (Yahoo quote, local app only) or AWAITING (an
// input is missing). Missing inputs give null -- never 0, NaN or Infinity -- except preferred stock and
// non-controlling interest, which count as 0 only when the balance sheet has no such line (labelled).
import { type CompanyModel, type FiscalYear, flowsOf, type Measure, type ShareCount } from "./company";
import { type AdrResult, detectAdr } from "./fx";

export type Basis = "REPORTED" | "DERIVED" | "UNOFFICIAL" | "AWAITING";
export interface VMetric {
  value: number | null;
  basis: Basis;
  label: string;
  formula?: string;
  note?: string;
}
const DAY = 86_400_000;
const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / DAY;
const fin = (x: number | null | undefined): x is number => typeof x === "number" && Number.isFinite(x);
const awaiting = (label: string, note: string, formula?: string): VMetric => ({ value: null, basis: "AWAITING", label, note, formula });
const der = (label: string, value: number | null, formula: string, note?: string): VMetric =>
  fin(value) ? { value, basis: "DERIVED", label, formula, note } : awaiting(label, note ?? "An input is missing.", formula);
/** a / b, null unless both finite and b > 0 (negative/zero denominators are not meaningful here) */
export const safeDiv = (a: number | null, b: number | null): number | null => (fin(a) && fin(b) && b > 0 ? a / b : null);
const pct = (a: number | null, b: number | null) => {
  const r = safeDiv(a, b);
  return r === null ? null : r * 100;
};
const joinNote = (...n: (string | undefined)[]) => n.filter(Boolean).join(" ");
const fromMeasure = (m: Measure, label = m.label): VMetric =>
  fin(m.value)
    ? { value: m.value, basis: m.basis === "reported" ? "REPORTED" : "DERIVED", label, note: m.note }
    : awaiting(label, m.note ?? "Not reported in SEC XBRL for this period.");

// ---- market inputs (local app only) ------------------------------------------------------------------
export interface PriceHistory {
  closes: [string, number][]; // as-traded (split-unadjusted) daily closes, ascending
}
/** As-traded close on or before `date`, no more than `maxGap` days earlier (weekends / holidays). */
export function closeOn(h: PriceHistory | null, date: string, maxGap = 6): { date: string; price: number } | null {
  if (!h) return null;
  let lo = 0;
  let hi = h.closes.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (h.closes[mid][0] <= date) {
      best = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (best < 0) return null;
  const [d, p] = h.closes[best];
  return days(d, date) <= maxGap && fin(p) && p > 0 ? { date: d, price: p } : null;
}

/** Cover-page share count for a period: the first cover date on/after the period end (within 120 days),
 *  else the last one before it (within 45 days). Cover counts are as-reported, matching as-traded prices. */
export function sharesFor(shares: ShareCount[], periodEnd: string): ShareCount | null {
  const after = shares.find((s) => s.date >= periodEnd && days(periodEnd, s.date) <= 120);
  if (after) return after;
  const before = [...shares].reverse().find((s) => s.date < periodEnd && days(s.date, periodEnd) <= 45);
  return before ?? null;
}

// ---- valuation periods ---------------------------------------------------------------------------------
/** Quarterly periods (TTM = four quarters) when 10-Q data exist; otherwise fiscal years (20-F / 40-F filers, or filers with no
 *  quarters), where the TTM figure IS the fiscal-year value as filed. */
export const periodsOf = (model: CompanyModel): FiscalYear[] => (model.quarters.length ? model.quarters : model.years);
const annualOnly = (model: CompanyModel) => model.quarters.length === 0;

// ---- TTM flows (internal input only; the radar's views stay Annual | Quarterly) ------------------------
export type FlowKey = "revenue" | "cfo" | "capex" | "sbc" | "operatingIncome" | "taxExpense" | "pretaxIncome" | "netIncome";

/** Trailing twelve months ending at quarter `i`: the 10-K value when the window is a fiscal year,
 *  else the sum of four contiguous quarters; null if any quarter lacks the concept. */
export function ttm(model: CompanyModel, i: number, key: FlowKey): VMetric {
  if (annualOnly(model)) {
    const y = model.years[i];
    const label = `${y?.m[key]?.label ?? key} (TTM)`;
    if (!y) return awaiting(label, "No fiscal year.");
    const m = y.m[key];
    return fin(m.value)
      ? { value: m.value, basis: m.basis === "reported" ? "REPORTED" : "DERIVED", label, note: joinNote(`= ${y.label} as filed (annual filer: no interim statements in SEC XBRL).`, m.note) }
      : awaiting(label, m.note ?? "Not reported in SEC XBRL for this period.");
  }
  const q = model.quarters[i];
  const label = `${q?.m[key]?.label ?? key} (TTM)`;
  if (!q || i < 3) return awaiting(label, "Fewer than four quarters available.");
  const fy = model.years.find((y) => y.end === q.end);
  if (fy && fin(fy.m[key].value)) {
    return { value: fy.m[key].value, basis: fy.m[key].basis === "reported" ? "REPORTED" : "DERIVED", label, note: `= ${fy.label} as filed in the 10-K.` };
  }
  const win = model.quarters.slice(i - 3, i + 1);
  const span = days(win[0].start ?? win[0].end, win[3].end);
  if (span < 330 || span > 380) return awaiting(label, "The four quarters are not contiguous.");
  const missing = win.filter((x) => !fin(x.m[key].value));
  if (missing.length) return awaiting(label, `Not reported for ${missing.map((x) => x.label).join(", ")}.`);
  return { value: win.reduce((a, x) => a + x.m[key].value!, 0), basis: "DERIVED", label, formula: `Σ ${win[0].label} … ${win[3].label}` };
}

// ---- one valuation snapshot ----------------------------------------------------------------------------
export interface ValuationSnapshot {
  periodEnd: string; // balance sheet & TTM end
  priceDate: string | null;
  price: VMetric;
  shares: VMetric;
  marketCap: VMetric;
  totalDebt: VMetric;
  cashAndSti: VMetric;
  preferred: VMetric;
  minority: VMetric;
  ev: VMetric;
  cfo: VMetric;
  capex: VMetric;
  sbc: VMetric;
  fcf: VMetric;
  ownerEarnings: VMetric;
  fcfYieldEv: VMetric;
  fcfYieldMcap: VMetric;
  oeYieldEv: VMetric;
  sbcDrag: VMetric;
  evToOe: VMetric;
  evToFcf: VMetric;
  taxRate: VMetric;
  nopat: VMetric;
  investedCapital: VMetric;
  avgInvestedCapital: VMetric;
  roic: VMetric;
  spread10y: VMetric;
}

function investedCapitalAt(q: FiscalYear): { value: number | null; parts: string } {
  const f = flowsOf(q);
  const eq = q.m.equity.value;
  const debt = f.totalDebt.value;
  const cash = q.m.cash.value;
  const sti = q.m.shortTermInvestments.value ?? 0;
  if (!fin(eq) || !fin(debt) || !fin(cash)) return { value: null, parts: "needs equity, debt and cash" };
  return { value: eq + debt - (cash + sti), parts: "equity + debt − (cash + ST investments)" };
}

/**
 * Valuation at quarter `i`. `price` is the as-traded close to use (period-end close for history, the
 * latest close for "today"); `dgs10` is the latest 10Y Treasury yield in percent.
 */
export function valuationAt(model: CompanyModel, i: number, price: { date: string; price: number } | null, dgs10: number | null, adrRatio: number | null = null): ValuationSnapshot {
  const per = periodsOf(model);
  const q = per[i];
  const f = flowsOf(q);
  const sc = sharesFor(model.shares, q.end);
  const priceM: VMetric = price ? { value: price.price, basis: "UNOFFICIAL", label: "Close", note: `Yahoo close ${price.date}, as traded` } : awaiting("Close", "No market quote (local app with yfinance only).");
  const sharesM: VMetric = sc
    ? adrRatio
      ? { value: sc.shares / adrRatio, basis: "DERIVED", label: "Shares outstanding (ADR-equivalent)", formula: `ordinary shares ÷ ${adrRatio} per ADR`,
          note: `dei cover page ${sc.date} (${sc.form}): ${sc.shares.toLocaleString("en-US")} ordinary shares ÷ ${adrRatio} = ADR-equivalent shares` }
      : { value: sc.shares, basis: "REPORTED", label: "Shares outstanding", note: `dei cover page ${sc.date} (${sc.form}${sc.classes > 1 ? `, ${sc.classes} classes summed` : ""})` }
    : awaiting("Shares outstanding", "No cover-page share count near this period.");
  const mcap = der("Market cap", fin(priceM.value) && fin(sharesM.value) ? priceM.value * sharesM.value : null, "close × SEC shares outstanding");
  const debt = fromMeasure(f.totalDebt, "Total debt");
  const cash = q.m.cash.value;
  const sti = q.m.shortTermInvestments.value;
  const cashSti = fin(cash)
    ? { value: cash + (fin(sti) ? sti : 0), basis: (fin(sti) ? "DERIVED" : "REPORTED") as Basis, label: "Cash + ST investments",
        formula: fin(sti) ? "cash & equivalents + short-term investments" : undefined,
        note: fin(sti) ? undefined : "No separate short-term investments line; cash & equivalents only." }
    : awaiting("Cash + ST investments", "Cash & equivalents not reported.");
  const opt = (m: Measure, label: string): VMetric =>
    fin(m.value) ? { value: m.value, basis: "REPORTED", label } : { value: 0, basis: "DERIVED", label, note: "No such line on the balance sheet: counted as 0." };
  const preferred = opt(q.m.preferredStock, "Preferred stock");
  const minority = opt(q.m.minorityInterest, "Non-controlling interest");
  const ev = der("Enterprise value",
    fin(mcap.value) && fin(debt.value) && fin(cashSti.value) ? mcap.value + debt.value + preferred.value! + minority.value! - cashSti.value : null,
    "market cap + total debt + preferred + non-controlling − (cash + ST investments)");

  const cfo = ttm(model, i, "cfo");
  const capex = ttm(model, i, "capex");
  const sbc = ttm(model, i, "sbc");
  const fcf = der("Free cash flow (TTM)", fin(cfo.value) && fin(capex.value) ? cfo.value - capex.value : null, "CFO − capex (TTM)");
  const oe = der("Owner earnings (TTM)", fin(fcf.value) && fin(sbc.value) ? fcf.value - sbc.value : null, "CFO − capex − SBC (TTM)",
    fin(sbc.value) ? undefined : sbc.note?.startsWith("Not Disclosed") ? sbc.note + ": owner earnings need it, so they stay Awaiting Data. FCF / EV does not use SBC and is unaffected." : "Stock-based compensation not reported in XBRL: not assumed to be 0.");

  const fcfYieldEv = der("FCF / EV", pct(fcf.value, ev.value), "FCF_TTM ÷ EV × 100", fin(ev.value) && ev.value <= 0 ? "EV ≤ 0: not meaningful." : undefined);
  const fcfYieldMcap = der("FCF / market cap", pct(fcf.value, mcap.value), "FCF_TTM ÷ market cap × 100");
  const oeYieldEv = der("Owner earnings / EV", pct(oe.value, ev.value), "owner earnings_TTM ÷ EV × 100");
  const sbcDrag = der("SBC drag", pct(sbc.value, fcf.value), "SBC_TTM ÷ FCF_TTM × 100", fin(fcf.value) && fcf.value <= 0 ? "FCF ≤ 0: not meaningful." : undefined);
  const evToFcf = der("EV / FCF", fin(ev.value) && ev.value > 0 ? safeDiv(ev.value, fcf.value) : null, "EV ÷ FCF_TTM",
    fin(fcf.value) && fcf.value <= 0 ? "FCF ≤ 0: not meaningful." : fin(ev.value) && ev.value <= 0 ? "EV ≤ 0: not meaningful." : undefined);
  const evToOe = der("EV / owner earnings", fin(ev.value) && ev.value > 0 ? safeDiv(ev.value, oe.value) : null, "EV ÷ owner earnings_TTM",
    fin(oe.value) && oe.value <= 0 ? "Owner earnings ≤ 0: not meaningful." : fin(ev.value) && ev.value <= 0 ? "EV ≤ 0: not meaningful." : undefined);

  // Cash ROIC
  const opInc = ttm(model, i, "operatingIncome");
  const tax = ttm(model, i, "taxExpense");
  let pretax = ttm(model, i, "pretaxIncome");
  if (!fin(pretax.value)) {
    const ni = ttm(model, i, "netIncome");
    if (fin(ni.value) && fin(tax.value)) pretax = { value: ni.value + tax.value, basis: "DERIVED", label: "Pre-tax income (TTM)", formula: "net income + income tax expense", note: "No pre-tax income tag reported." };
  }
  const rate = fin(pretax.value) && pretax.value > 0 && fin(tax.value) ? Math.min(0.5, Math.max(0, tax.value / pretax.value)) : null;
  const taxRate = der("Effective tax rate", rate === null ? null : rate * 100, "tax expense ÷ pre-tax income (TTM), clamped to [0, 50]%",
    fin(pretax.value) && pretax.value <= 0 ? "Pre-tax income ≤ 0: tax rate not meaningful." : undefined);
  const nopat = der("NOPAT (TTM)", fin(opInc.value) && rate !== null ? opInc.value * (1 - rate) : null, "operating income_TTM × (1 − tax rate)",
    fin(opInc.value) ? undefined : "No operating-income line (typical for banks and insurers).");
  const icNow = investedCapitalAt(q);
  const back = annualOnly(model) ? 1 : 4;
  const icPrev = i >= back ? investedCapitalAt(per[i - back]) : { value: null, parts: "" };
  const investedCapital = der("Invested capital", icNow.value, icNow.parts);
  const avgIc = der("Average invested capital", fin(icNow.value) && fin(icPrev.value) ? (icNow.value + icPrev.value) / 2 : null,
    annualOnly(model) ? "mean of invested capital now and one year earlier" : "mean of invested capital now and four quarters earlier");
  const roic = der("Cash ROIC", pct(nopat.value, avgIc.value), "NOPAT_TTM ÷ average invested capital × 100", fin(avgIc.value) && avgIc.value <= 0 ? "Invested capital ≤ 0: not meaningful." : undefined);
  const spread10y = der("Owner-earnings yield − 10Y Treasury", fin(oeYieldEv.value) && fin(dgs10) ? oeYieldEv.value - dgs10 : null, "owner earnings / EV − DGS10 (pp)",
    fin(dgs10) ? undefined : "10Y Treasury yield (DGS10) not available.");

  return {
    periodEnd: q.end, priceDate: price?.date ?? null, price: priceM, shares: sharesM, marketCap: mcap, totalDebt: debt, cashAndSti: cashSti,
    preferred, minority, ev, cfo, capex, sbc, fcf, ownerEarnings: oe, fcfYieldEv, fcfYieldMcap, oeYieldEv, sbcDrag, evToOe, evToFcf,
    taxRate, nopat, investedCapital, avgInvestedCapital: avgIc, roic, spread10y,
  };
}

// ---- own-history context --------------------------------------------------------------------------------
export interface HistoryPoint {
  label: string;
  end: string;
  value: number | null;
}
export interface Range {
  points: HistoryPoint[];
  n: number;
  min: number | null;
  max: number | null;
  /** position of `current` within the historical values, 0..100 (null below 8 observations) */
  percentile: number | null;
}
export function rangeOf(points: HistoryPoint[], current: number | null): Range {
  const vals = points.map((p) => p.value).filter(fin);
  const min = vals.length ? Math.min(...vals) : null;
  const max = vals.length ? Math.max(...vals) : null;
  let percentile: number | null = null;
  if (fin(current) && vals.length >= 8) {
    const below = vals.filter((x) => x < current).length;
    const equal = vals.filter((x) => x === current).length;
    percentile = Math.max(0, Math.min(100, ((below + equal / 2) / vals.length) * 100));
  }
  return { points, n: vals.length, min, max, percentile };
}

// ---- baselines & reference bands -------------------------------------------------------------------------
export interface Baseline {
  avg: number | null;
  median: number | null;
  min: number | null;
  max: number | null;
  n: number;
  percentile: number | null;
  deltaVsAvg: number | null;
  current: number | null;
}

/** Company's own trailing baseline: mean, median, range, percentile (≥ 8 values) and current − mean. */
export function baselineOf(values: (number | null)[], current: number | null): Baseline {
  const vals = values.filter(fin);
  const n = vals.length;
  const cur = fin(current) ? current : null;
  if (n === 0) return { avg: null, median: null, min: null, max: null, n: 0, percentile: null, deltaVsAvg: null, current: cur };
  const sorted = [...vals].sort((a, b) => a - b);
  const avg = vals.reduce((a, b) => a + b, 0) / n;
  const median = n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  let percentile: number | null = null;
  if (cur !== null && n >= 8) {
    const below = vals.filter((x) => x < cur).length;
    const equal = vals.filter((x) => x === cur).length;
    percentile = Math.max(0, Math.min(100, ((below + equal / 2) / n) * 100));
  }
  return { avg, median, min: sorted[0], max: sorted[n - 1], n, percentile, deltaVsAvg: cur === null ? null : cur - avg, current: cur };
}

export type BandTone = "rose" | "amber" | "emerald";
export interface Band {
  key: string;
  label: string;
  tone: BandTone;
  rule: string;
}
export const BENCHMARK_NOTE = "Bands are analytical reference benchmarks set by the radar owner, not data or advice.";
export const SP500_ROIC_REFERENCE = { low: 10, high: 12, note: "Owner-supplied reference (S&P 500 median ROIC ~10–12%); not computed from data." };

/** Owner-earnings (or FCF) yield minus the 10Y Treasury, in percentage points. */
export function yieldSpreadBand(yieldPct: number | null, riskFree: number | null): Band | null {
  if (!fin(yieldPct) || !fin(riskFree)) return null;
  const s = yieldPct - riskFree;
  if (s < -1.5) return { key: "compressed", label: "Compressed vs Treasuries", tone: "rose", rule: "spread < −1.5 pp" };
  if (s <= 1.0) return { key: "decent", label: "Decent / market-inline", tone: "amber", rule: "−1.5 pp ≤ spread ≤ +1.0 pp" };
  return { key: "wide", label: "Wide cash-yield spread", tone: "emerald", rule: "spread > +1.0 pp" };
}
export function roicBand(roicPct: number | null): Band | null {
  if (!fin(roicPct)) return null;
  if (roicPct < 8) return { key: "below", label: "Below cost-of-capital hurdle", tone: "rose", rule: "ROIC < 8%" };
  if (roicPct <= 15) return { key: "solid", label: "Decent / solid", tone: "amber", rule: "8% ≤ ROIC ≤ 15%" };
  return { key: "high", label: "High compounder", tone: "emerald", rule: "ROIC > 15%" };
}
export function sbcBand(dragPct: number | null): Band | null {
  if (!fin(dragPct)) return null;
  if (dragPct < 10) return { key: "low", label: "Low / clean", tone: "emerald", rule: "SBC < 10% of FCF" };
  if (dragPct <= 25) return { key: "moderate", label: "Moderate", tone: "amber", rule: "10% ≤ SBC ≤ 25% of FCF" };
  return { key: "heavy", label: "Heavy dilution drag", tone: "rose", rule: "SBC > 25% of FCF" };
}

type BaselineKey = "fcfYieldEv" | "oeYieldEv" | "roic" | "evToOe" | "evToFcf";

export interface ValuationReport {
  riskFree: number | null;
  baselines: Record<BaselineKey, Baseline>;
  current: ValuationSnapshot | null; // latest reported quarter, today's close
  history: ValuationSnapshot[]; // each of the last ≤20 quarters at its own period-end close
  fcfEvRange: Range;
  oeEvRange: Range;
  checks: { id: string; label: string; status: "pass" | "flagged" | "not_checkable"; detail: string; lhs: number | null; rhs: number | null }[];
  adr: AdrResult; // ADR bundle detection (price × SEC shares vs quoted market cap)
}

export function valuationReport(model: CompanyModel, latestClose: { date: string; price: number } | null, history: PriceHistory | null,
  dgs10: number | null, yahooMarketCap: number | null = null): ValuationReport {
  const per = periodsOf(model);
  const n = per.length;
  const emptyB = baselineOf([], null);
  const lastShares = n ? sharesFor(model.shares, per[n - 1].end) : null;
  const adr = detectAdr(latestClose?.price ?? null, lastShares?.shares ?? null, yahooMarketCap);
  const ratio = adr.status === "adr" ? adr.ratio : null;
  if (n === 0)
    return { current: null, history: [], riskFree: fin(dgs10) ? dgs10 : null, fcfEvRange: rangeOf([], null), oeEvRange: rangeOf([], null), checks: [], adr,
      baselines: { fcfYieldEv: emptyB, oeYieldEv: emptyB, roic: emptyB, evToOe: emptyB, evToFcf: emptyB } };
  const first = annualOnly(model) ? 0 : Math.max(3, n - 20);
  const hist: ValuationSnapshot[] = [];
  for (let i = first; i < n; i++) hist.push(valuationAt(model, i, closeOn(history, per[i].end), dgs10, ratio));
  const current = valuationAt(model, n - 1, latestClose, dgs10, ratio);
  const pts = (k: "fcfYieldEv" | "oeYieldEv") => hist.map((h, j) => ({ label: per[first + j].label, end: h.periodEnd, value: h[k].value }));
  const checks: ValuationReport["checks"] = [];
  const c = current;
  if (fin(c.ev.value) && fin(c.marketCap.value) && fin(c.totalDebt.value) && fin(c.cashAndSti.value)) {
    const rhs = c.marketCap.value + c.totalDebt.value + c.preferred.value! + c.minority.value! - c.cashAndSti.value;
    const ok = Math.abs(c.ev.value - rhs) <= Math.max(1, Math.abs(rhs) * 1e-9);
    checks.push({ id: "ev", label: "EV = market cap + debt + preferred + NCI − cash", lhs: c.ev.value, rhs, status: ok ? "pass" : "flagged",
      detail: `Recomputed from components (preferred ${c.preferred.note ? "0, no line" : "reported"}, NCI ${c.minority.note ? "0, no line" : "reported"}).` });
  } else checks.push({ id: "ev", label: "EV = market cap + debt + preferred + NCI − cash", lhs: null, rhs: null, status: "not_checkable", detail: "Needs a market quote, total debt and cash." });
  if (fin(c.marketCap.value) && fin(yahooMarketCap) && yahooMarketCap > 0) {
    const diff = Math.abs(c.marketCap.value - yahooMarketCap) / yahooMarketCap;
    const adrNote = adr.status === "adr" ? ` ${adr.ratio}:1 ADR bundle detected; share count normalized.` : adr.status === "mismatch" ? ` ${adr.note}` : "";
    checks.push({ id: "shares", label: "SEC shares × close ≈ Yahoo market cap", lhs: c.marketCap.value, rhs: yahooMarketCap, status: diff <= 0.05 ? "pass" : "flagged",
      detail: (diff <= 0.05 ? `Within ${(diff * 100).toFixed(1)}%: share count and quote are aligned.` : `Off by ${(diff * 100).toFixed(1)}%: share classes, buybacks since the cover date, or a quote issue.`) + adrNote });
  } else checks.push({ id: "shares", label: "SEC shares × close ≈ Yahoo market cap", lhs: null, rhs: null, status: "not_checkable", detail: "Needs a market quote (local app)." });
  const bl = (k: BaselineKey) => baselineOf(hist.map((h) => h[k].value), c[k].value);
  const baselines = { fcfYieldEv: bl("fcfYieldEv"), oeYieldEv: bl("oeYieldEv"), roic: bl("roic"), evToOe: bl("evToOe"), evToFcf: bl("evToFcf") };
  return { current, history: hist, riskFree: fin(dgs10) ? dgs10 : null, baselines, fcfEvRange: rangeOf(pts("fcfYieldEv"), c.fcfYieldEv.value), oeEvRange: rangeOf(pts("oeYieldEv"), c.oeYieldEv.value), checks, adr };
}

/** Valuation snapshot for a period end shown in the statements table (annual or quarterly column). */
export function snapshotForEnd(report: ValuationReport, end: string): ValuationSnapshot | null {
  return report.history.find((h) => h.periodEnd === end) ?? null;
}
