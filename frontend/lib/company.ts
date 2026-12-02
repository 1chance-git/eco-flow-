// Company micro-radar model (no React). Parses SEC EDGAR XBRL "company facts" in the browser.
//
// Rules, mirroring the macro radar:
//   * every number is a value a company reported in a 10-K (latest filing for that period wins,
//     so restatements replace originals); each carries its XBRL tag, accession and filing date;
//   * concepts fall back through an ordered list of us-gaap tags, chosen year by year;
//   * derived numbers (e.g. operating costs = revenue - operating income) are labelled derived;
//   * anything not reported is null and renders as "Not reported" -- never imputed or estimated.

export interface XbrlFact {
  start?: string;
  end: string;
  val: number;
  accn: string;
  fy?: number;
  fp?: string;
  form: string;
  filed: string;
  frame?: string;
}
export interface CompanyFactsPayload {
  cik: number;
  entityName: string;
  facts: Record<string, Record<string, { label?: string; description?: string; units: Record<string, XbrlFact[]> }>>;
}
export interface TickerEntry {
  cik: number;
  ticker: string;
  title: string;
}

export const cik10 = (cik: number) => `CIK${String(cik).padStart(10, "0")}`;
export const filingUrl = (cik: number, accn: string) =>
  `https://www.sec.gov/Archives/edgar/data/${cik}/${accn.replace(/-/g, "")}/`;

export function parseTickers(raw: unknown): TickerEntry[] {
  const rows = raw && typeof raw === "object" ? Object.values(raw as Record<string, { cik_str: number; ticker: string; title: string }>) : [];
  return rows
    .filter((r) => r && typeof r.ticker === "string" && Number.isFinite(r.cik_str))
    .map((r) => ({ cik: r.cik_str, ticker: r.ticker.toUpperCase(), title: r.title }));
}

/** Exact ticker first, then ticker prefix, then company-name words. */
export function searchTickers(all: TickerEntry[], q: string, limit = 8): TickerEntry[] {
  const s = q.trim().toUpperCase();
  if (!s) return [];
  const exact = all.filter((t) => t.ticker === s);
  const prefix = all.filter((t) => t.ticker !== s && t.ticker.startsWith(s));
  const name = s.length >= 2 ? all.filter((t) => !t.ticker.startsWith(s) && t.title.toUpperCase().includes(s)) : [];
  const seen = new Set<string>();
  return [...exact, ...prefix.sort((a, b) => a.ticker.length - b.ticker.length), ...name]
    .filter((t) => (seen.has(t.ticker) ? false : (seen.add(t.ticker), true)))
    .slice(0, limit);
}

// ---- concepts ----------------------------------------------------------------------------------------
type Kind = "flow" | "instant";
interface ConceptDef {
  label: string;
  kind: Kind;
  tags: string[];
}
const C = <T extends Record<string, ConceptDef>>(x: T) => x;
export const CONCEPTS = C({
  revenue: { label: "Revenue", kind: "flow", tags: ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "RevenueFromContractWithCustomerIncludingAssessedTax", "SalesRevenueNet", "RevenuesNetOfInterestExpense", "SalesRevenueGoodsNet"] },
  operatingIncome: { label: "Operating income", kind: "flow", tags: ["OperatingIncomeLoss"] },
  costsAndExpenses: { label: "Costs and expenses (reported total)", kind: "flow", tags: ["CostsAndExpenses"] },
  netIncome: { label: "Net income", kind: "flow", tags: ["NetIncomeLoss", "ProfitLoss", "NetIncomeLossAvailableToCommonStockholdersBasic"] },
  interestPaid: { label: "Interest paid (cash)", kind: "flow", tags: ["InterestPaidNet", "InterestPaid"] },
  interestExpense: { label: "Interest expense", kind: "flow", tags: ["InterestExpense", "InterestExpenseNonoperating", "InterestAndDebtExpense", "InterestExpenseDebt"] },
  taxesPaid: { label: "Income taxes paid (cash)", kind: "flow", tags: ["IncomeTaxesPaidNet", "IncomeTaxesPaid"] },
  taxExpense: { label: "Income tax expense", kind: "flow", tags: ["IncomeTaxExpenseBenefit"] },
  cfo: { label: "Cash from operations", kind: "flow", tags: ["NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"] },
  cfi: { label: "Cash from investing", kind: "flow", tags: ["NetCashProvidedByUsedInInvestingActivities", "NetCashProvidedByUsedInInvestingActivitiesContinuingOperations"] },
  cff: { label: "Cash from financing", kind: "flow", tags: ["NetCashProvidedByUsedInFinancingActivities", "NetCashProvidedByUsedInFinancingActivitiesContinuingOperations"] },
  fxEffect: { label: "FX effect on cash", kind: "flow", tags: ["EffectOfExchangeRateOnCashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents", "EffectOfExchangeRateOnCashCashEquivalentsRestrictedCashAndRestrictedCashEquivalentsIncludingDisposalGroupAndDiscontinuedOperations", "EffectOfExchangeRateOnCashAndCashEquivalents"] },
  cashChange: { label: "Net change in cash", kind: "flow", tags: ["CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalentsPeriodIncreaseDecreaseIncludingExchangeRateEffect", "CashAndCashEquivalentsPeriodIncreaseDecrease", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalentsPeriodIncreaseDecreaseExcludingExchangeRateEffect"] },
  capex: { label: "Capital expenditures", kind: "flow", tags: ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets", "PaymentsForCapitalImprovements"] },
  acquisitions: { label: "Acquisitions (net of cash acquired)", kind: "flow", tags: ["PaymentsToAcquireBusinessesNetOfCashAcquired"] },
  dividends: { label: "Dividends paid", kind: "flow", tags: ["PaymentsOfDividends", "PaymentsOfDividendsCommonStock"] },
  buybacks: { label: "Share repurchases", kind: "flow", tags: ["PaymentsForRepurchaseOfCommonStock"] },
  shareIssuance: { label: "Share issuance proceeds", kind: "flow", tags: ["ProceedsFromIssuanceOfCommonStock"] },
  da: { label: "Depreciation & amortization", kind: "flow", tags: ["DepreciationDepletionAndAmortization", "DepreciationAndAmortization", "DepreciationAmortizationAndAccretionNet", "Depreciation"] },
  assets: { label: "Total assets", kind: "instant", tags: ["Assets"] },
  liabilities: { label: "Total liabilities", kind: "instant", tags: ["Liabilities"] },
  equity: { label: "Total equity", kind: "instant", tags: ["StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest", "StockholdersEquity"] },
  liabilitiesAndEquity: { label: "Liabilities and equity (reported total)", kind: "instant", tags: ["LiabilitiesAndStockholdersEquity"] },
  assetsCurrent: { label: "Current assets", kind: "instant", tags: ["AssetsCurrent"] },
  liabilitiesCurrent: { label: "Current liabilities", kind: "instant", tags: ["LiabilitiesCurrent"] },
  cash: { label: "Cash & equivalents", kind: "instant", tags: ["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents", "Cash"] },
  longTermDebt: { label: "Long-term debt (incl. current portion)", kind: "instant", tags: ["LongTermDebt"] },
  longTermDebtNoncurrent: { label: "Long-term debt, non-current", kind: "instant", tags: ["LongTermDebtNoncurrent"] },
  longTermDebtCurrent: { label: "Long-term debt, current portion", kind: "instant", tags: ["LongTermDebtCurrent"] },
  shortTermDebt: { label: "Commercial paper / short-term borrowings", kind: "instant", tags: ["ShortTermBorrowings", "CommercialPaper"] },
});
export type ConceptId = keyof typeof CONCEPTS;

export interface Value {
  value: number;
  tag: string;
  accn: string;
  form: string;
  filed: string;
  start?: string;
  end: string;
}
/** A number that is either reported, derived from reported numbers, or absent. */
export interface Measure {
  value: number | null;
  basis: "reported" | "derived" | "not_reported";
  label: string;
  note?: string;
  sources: Value[];
}

const DAY = 86_400_000;
const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / DAY;
const isAnnualForm = (f: string) => f === "10-K" || f === "10-K/A" || f === "10-KT" || f === "10-KT/A";

/** Annual (10-K) values of one tag keyed by period end; the latest filing per period wins. */
function annualSeries(p: CompanyFactsPayload, tag: string, kind: Kind): Map<string, Value> {
  const out = new Map<string, Value>();
  const usd = p.facts["us-gaap"]?.[tag]?.units?.["USD"];
  if (!usd) return out;
  for (const f of usd) {
    if (!isAnnualForm(f.form) || !Number.isFinite(f.val)) continue;
    if (kind === "flow") {
      if (!f.start) continue;
      const d = days(f.start, f.end);
      if (d < 340 || d > 380) continue; // fiscal years only (52/53-week years included)
    } else if (f.start) continue;
    const prev = out.get(f.end);
    if (!prev || f.filed > prev.filed || (f.filed === prev.filed && f.accn > prev.accn)) {
      out.set(f.end, { value: f.val, tag, accn: f.accn, form: f.form, filed: f.filed, start: f.start, end: f.end });
    }
  }
  return out;
}

export interface FiscalYear {
  end: string; // period end date (fiscal year end)
  label: string; // "FY2025"
  m: Record<ConceptId, Measure>;
}
export interface CompanyModel {
  cik: number;
  name: string;
  ticker: string;
  years: FiscalYear[]; // oldest -> newest
  unsupported: string | null; // e.g. IFRS-only (20-F) filers
}

const notReported = (label: string, note?: string): Measure => ({ value: null, basis: "not_reported", label, note, sources: [] });

export function buildCompany(p: CompanyFactsPayload, ticker: string, maxYears = 10): CompanyModel {
  const series = {} as Record<ConceptId, Map<string, Value>[]>;
  for (const [id, def] of Object.entries(CONCEPTS) as [ConceptId, ConceptDef][]) {
    series[id] = def.tags.map((t) => annualSeries(p, t, def.kind));
  }
  // fiscal year ends = annual net-income / revenue periods (a period counts once, by end date)
  const ends = new Set<string>();
  for (const id of ["netIncome", "revenue", "cfo"] as ConceptId[]) for (const m of series[id]) for (const k of m.keys()) ends.add(k);
  // collapse near-duplicate ends (e.g. 52/53-week calendars tagged a day apart): keep one per ~300 days
  const sorted = [...ends].sort();
  const fyEnds: string[] = [];
  for (const e of sorted) {
    if (fyEnds.length && days(fyEnds[fyEnds.length - 1], e) < 300) fyEnds[fyEnds.length - 1] = e;
    else fyEnds.push(e);
  }
  const pick = (id: ConceptId, end: string): Measure => {
    const def = CONCEPTS[id];
    for (const m of series[id]) {
      const v = m.get(end);
      if (v) return { value: v.value, basis: "reported", label: def.label, sources: [v] };
    }
    return notReported(def.label);
  };
  const years: FiscalYear[] = fyEnds.slice(-maxYears).map((end) => {
    const m = {} as Record<ConceptId, Measure>;
    for (const id of Object.keys(CONCEPTS) as ConceptId[]) m[id] = pick(id, end);
    return { end, label: `FY${fiscalYearLabel(end)}`, m };
  });
  const hasUsGaap = !!p.facts["us-gaap"];
  return {
    cik: p.cik,
    name: p.entityName,
    ticker,
    years,
    unsupported: !hasUsGaap
      ? p.facts["ifrs-full"]
        ? "This company files under IFRS (Form 20-F); the radar reads US-GAAP 10-K filings only."
        : "No US-GAAP financial statements in SEC XBRL for this company."
      : years.length === 0
        ? "No annual (10-K) financial statements found in SEC XBRL for this company."
        : null,
  };
}

/** Fiscal years are labelled by the calendar year in which they end (SEC "fy" tags vary by filer). */
function fiscalYearLabel(end: string): string {
  return end.slice(0, 4);
}

// ---- derived measures -------------------------------------------------------------------------------
const v = (m: Measure) => m.value;
const num = (x: number | null): x is number => x !== null && Number.isFinite(x);

function derived(label: string, value: number | null, note: string, parts: Measure[]): Measure {
  if (!num(value)) return notReported(label, note);
  return { value, basis: "derived", label, note, sources: parts.flatMap((p) => p.sources) };
}

export interface Flows {
  revenue: Measure;
  operatingCosts: Measure;
  government: Measure;
  lenders: Measure;
  shareholders: Measure;
  dividends: Measure;
  buybacks: Measure;
  capitalAssets: Measure;
  capex: Measure;
  acquisitions: Measure;
  cfo: Measure;
  fcf: Measure;
  netIncome: Measure;
  totalDebt: Measure;
  liabilities: Measure;
}

export function flowsOf(y: FiscalYear): Flows {
  const m = y.m;
  const opCosts = num(v(m.revenue)) && num(v(m.operatingIncome))
    ? derived("Operating costs (incl. D&A)", v(m.revenue)! - v(m.operatingIncome)!, "Revenue − operating income, both as reported", [m.revenue, m.operatingIncome])
    : num(v(m.costsAndExpenses))
      ? { ...m.costsAndExpenses, label: "Costs and expenses (reported total)", note: "Company reports no operating-income subtotal; reported total costs and expenses shown instead." }
      : notReported("Operating costs", "Neither operating income nor a total costs-and-expenses line is reported (typical for banks and insurers).");
  const government = num(v(m.taxesPaid)) ? m.taxesPaid : num(v(m.taxExpense)) ? { ...m.taxExpense, note: "Cash taxes paid not reported; accrual income-tax expense shown." } : m.taxesPaid;
  const lenders = num(v(m.interestPaid)) ? m.interestPaid : num(v(m.interestExpense)) ? { ...m.interestExpense, note: "Cash interest paid not reported; accrual interest expense shown." } : m.interestPaid;
  const payout = [m.dividends, m.buybacks].filter((x) => num(x.value));
  const shareholders = payout.length
    ? derived("Dividends + buybacks", payout.reduce((a, x) => a + x.value!, 0), payout.length === 2 ? "Dividends paid + share repurchases (cash flow statement)" : `${payout[0].label} only; the other is not reported`, payout)
    : notReported("Dividends + buybacks", "Neither dividends paid nor share repurchases are reported.");
  const invest = [m.capex, m.acquisitions].filter((x) => num(x.value));
  const capitalAssets = invest.length
    ? derived("Capex + acquisitions", invest.reduce((a, x) => a + x.value!, 0), invest.length === 2 ? "Capital expenditures + acquisitions (net of cash acquired)" : `${invest[0].label} only`, invest)
    : notReported("Capex + acquisitions");
  const fcf = num(v(m.cfo)) && num(v(m.capex)) ? derived("Free cash flow", v(m.cfo)! - v(m.capex)!, "Cash from operations − capital expenditures", [m.cfo, m.capex]) : notReported("Free cash flow", "Needs cash from operations and capital expenditures.");
  const ltd = num(v(m.longTermDebt))
    ? m.longTermDebt
    : num(v(m.longTermDebtNoncurrent))
      ? derived("Long-term debt", v(m.longTermDebtNoncurrent)! + (v(m.longTermDebtCurrent) ?? 0), num(v(m.longTermDebtCurrent)) ? "Non-current + current portion" : "Non-current only; current portion not reported", [m.longTermDebtNoncurrent, m.longTermDebtCurrent])
      : notReported("Long-term debt");
  const totalDebt = num(v(ltd))
    ? derived("Measured debt", v(ltd)! + (v(m.shortTermDebt) ?? 0), num(v(m.shortTermDebt)) ? "Long-term debt + short-term borrowings / commercial paper" : "Long-term debt; no short-term borrowings tagged", [ltd, m.shortTermDebt])
    : notReported("Measured debt", "No long-term debt tag reported (banks report deposits and borrowings under other lines).");
  const liabilities = num(v(m.liabilities))
    ? m.liabilities
    : num(v(m.liabilitiesAndEquity)) && num(v(m.equity))
      ? derived("Total liabilities", v(m.liabilitiesAndEquity)! - v(m.equity)!, "Not tagged directly: reported (liabilities + equity) − equity", [m.liabilitiesAndEquity, m.equity])
      : notReported("Total liabilities");
  return {
    revenue: m.revenue, operatingCosts: opCosts, government, lenders, shareholders, dividends: m.dividends, buybacks: m.buybacks,
    capitalAssets, capex: m.capex, acquisitions: m.acquisitions, cfo: m.cfo, fcf, netIncome: m.netIncome, totalDebt, liabilities,
  };
}

// ---- integrity checks ----------------------------------------------------------------------------------
export interface Check {
  id: string;
  label: string;
  status: "pass" | "gap" | "not_checkable";
  detail: string;
  lhs: number | null;
  rhs: number | null;
}
const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(1, Math.abs(a), Math.abs(b));

export function checksOf(y: FiscalYear, f: Flows): Check[] {
  const m = y.m;
  const out: Check[] = [];
  const A = v(m.assets);
  const L = v(f.liabilities);
  const E = v(m.equity);
  if (num(A) && num(L) && num(E) && f.liabilities.basis === "reported") {
    const ok = rel(A, L + E) < 0.005;
    out.push({ id: "ale", label: "Assets = Liabilities + Equity", lhs: A, rhs: L + E, status: ok ? "pass" : "gap",
      detail: ok ? "Balance-sheet identity holds within 0.5%." : "Gap is usually temporary (mezzanine) equity or redeemable non-controlling interests, which have no common us-gaap tag." });
  } else if (num(A) && num(v(m.liabilitiesAndEquity))) {
    const ok = rel(A, v(m.liabilitiesAndEquity)!) < 0.005;
    out.push({ id: "ale", label: "Assets = Liabilities + Equity (reported total)", lhs: A, rhs: v(m.liabilitiesAndEquity), status: ok ? "pass" : "gap",
      detail: "Total liabilities not tagged separately; checked against the reported liabilities-and-equity total." });
  } else out.push({ id: "ale", label: "Assets = Liabilities + Equity", lhs: A, rhs: null, status: "not_checkable", detail: "Totals not reported in XBRL." });

  const parts = [v(m.cfo), v(m.cfi), v(m.cff)];
  const dc = v(m.cashChange);
  if (parts.every(num) && num(dc)) {
    const fx = v(m.fxEffect) ?? 0;
    const sum = (parts as number[]).reduce((a, b) => a + b, 0) + fx;
    // some filers tag the change in cash excluding FX: accept either
    const ok = rel(sum, dc) < 0.005 || rel(sum - fx, dc) < 0.005;
    out.push({ id: "cash", label: "CFO + CFI + CFF + FX = Δ cash", lhs: sum, rhs: dc, status: ok ? "pass" : "gap",
      detail: ok ? "Cash-flow statement ties out." : "Gap usually reflects discontinued operations or cash reclassifications tagged outside the three sections." });
  } else out.push({ id: "cash", label: "CFO + CFI + CFF + FX = Δ cash", lhs: null, rhs: dc, status: "not_checkable", detail: "A cash-flow section total is not reported." });
  return out;
}

// ---- micro gauges: each metric positioned within the company's OWN reported history --------------------
export interface MicroGauge {
  id: string;
  title: string;
  metric: string;
  unit: "x" | "%";
  higherIs: "healthier" | "riskier" | "neutral";
  latest: number | null;
  history: { label: string; value: number | null }[];
  percentile: number | null; // position of latest within own history (0 = lowest, 100 = highest)
  n: number;
  note: string;
}

const ratio = (a: number | null, b: number | null) => (num(a) && num(b) && b !== 0 ? a / b : null);

export function gaugesOf(model: CompanyModel): MicroGauge[] {
  const ys = model.years;
  const fl = ys.map(flowsOf);
  const mk = (id: string, title: string, metric: string, unit: "x" | "%", higherIs: MicroGauge["higherIs"], note: string, f: (y: FiscalYear, x: Flows) => number | null): MicroGauge => {
    const history = ys.map((y, i) => ({ label: y.label, value: f(y, fl[i]) }));
    const vals = history.map((h) => h.value).filter(num);
    const latest = history.length ? history[history.length - 1].value : null;
    let percentile: number | null = null;
    if (num(latest) && vals.length >= 3) {
      const below = vals.filter((x) => x < latest).length;
      const eq = vals.filter((x) => x === latest).length;
      percentile = ((below + (eq - 1) / 2) / (vals.length - 1)) * 100;
    }
    return { id, title, metric, unit, higherIs, latest, history, percentile, n: vals.length, note };
  };
  return [
    mk("liquidity", "Liquidity", "Current ratio (current assets ÷ current liabilities)", "x", "healthier",
      "Banks and insurers do not present a classified balance sheet, so this is Not reported for them.",
      (y) => ratio(v(y.m.assetsCurrent), v(y.m.liabilitiesCurrent))),
    mk("debt_service", "Debt service", "Interest coverage (operating income ÷ interest)", "x", "healthier",
      "Uses accrual interest expense, else cash interest paid. Not reported when either side is missing.",
      (y) => ratio(v(y.m.operatingIncome), v(y.m.interestExpense) ?? v(y.m.interestPaid))),
    mk("capital_allocation", "Capital allocation", "Payouts to shareholders ÷ cash from operations", "%", "neutral",
      "Dividends + buybacks as a share of operating cash flow. High is neither good nor bad on its own. Not meaningful when operating cash flow is ≤ 0.",
      (y, x) => { const c = v(y.m.cfo); const r = num(c) && c > 0 ? ratio(x.shareholders.value, c) : null; return num(r) ? r * 100 : null; }),
    mk("earnings_quality", "Earnings quality", "Cash from operations ÷ net income", "x", "healthier",
      "Above 1× means reported profit is backed by cash. Not meaningful when net income is ≤ 0.",
      (y) => { const ni = v(y.m.netIncome); return num(ni) && ni > 0 ? ratio(v(y.m.cfo), ni) : null; }),
    mk("leverage", "Leverage", "Measured debt ÷ cash from operations", "x", "riskier",
      "Years of operating cash flow to repay measured debt. Not reported when debt tags or CFO are missing.",
      (_y, x) => { const c = x.cfo.value; return num(c) && c > 0 ? ratio(x.totalDebt.value, c) : null; }),
  ];
}

// ---- radar graph ---------------------------------------------------------------------------------------
export type SpokeId = "customers" | "suppliers" | "government" | "lenders" | "shareholders" | "capital";
export type CNodeId = "company" | SpokeId;
export interface Spoke {
  id: SpokeId;
  title: string;
  short: string;
  color: string;
  measure: Measure;
  direction: "in" | "out";
  breakdown: Measure[];
}
export function spokesOf(f: Flows): Spoke[] {
  return [
    { id: "customers", title: "Customers", short: "Customers", color: "#34D399", direction: "in", measure: f.revenue, breakdown: [f.revenue] },
    { id: "suppliers", title: "Suppliers, staff & operations", short: "Suppliers & ops", color: "#F59E0B", direction: "out", measure: f.operatingCosts, breakdown: [f.operatingCosts] },
    { id: "government", title: "Government (income tax)", short: "Government", color: "#F43F5E", direction: "out", measure: f.government, breakdown: [f.government] },
    { id: "lenders", title: "Lenders (interest)", short: "Lenders", color: "#22D3EE", direction: "out", measure: f.lenders, breakdown: [f.lenders, f.totalDebt] },
    { id: "shareholders", title: "Shareholders", short: "Shareholders", color: "#A78BFA", direction: "out", measure: f.shareholders, breakdown: [f.dividends, f.buybacks] },
    { id: "capital", title: "Capital assets (capex + M&A)", short: "Capital assets", color: "#60A5FA", direction: "out", measure: f.capitalAssets, breakdown: [f.capex, f.acquisitions] },
  ];
}

/** Money values arrive in USD; render in $B / $M / $T. */
export function fmtUsd(x: number | null | undefined, opts: { signed?: boolean } = {}): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return "Not reported";
  const a = Math.abs(x);
  const sign = x < 0 ? "−" : opts.signed && x > 0 ? "+" : "";
  if (a >= 1e12) return `${sign}$${(a / 1e12).toFixed(2)}T`;
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(a >= 1e11 ? 0 : 1)}B`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(0)}M`;
  return `${sign}$${a.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}
