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
// Tag lists live in xbrlTags.json (shared with the Python build-time pre-cache, which uses the same list to trim
// company facts), per concept: ordered us-gaap tags, ordered ifrs-full tags, and ifrs-sum groups (IFRS lines that
// are ADDED when a filer reports debt as bonds + bank loans instead of one Borrowings line).
import { fxPair, type FxPair, type FxTable, FX_MAX_GAP_DAYS, rateOn } from "./fx";
import T from "./xbrlTags.json";

type Kind = "flow" | "instant";
interface ConceptDef {
  label: string;
  kind: Kind;
  tags: string[];
  ifrs: string[];
  ifrsSum: string[];
}
export type Taxonomy = "us-gaap" | "ifrs-full";
/** IFRS tags that are broader than the concept (e.g. all current financial assets): used only as a last resort and flagged. */
const BROAD_IFRS = new Set<string>(T._broad_ifrs_tags);
const C = <T extends Record<string, ConceptDef>>(x: T) => x;
export const CONCEPTS = C({
  revenue: { label: "Revenue", kind: "flow", tags: T.revenue["us-gaap"], ifrs: T.revenue["ifrs-full"], ifrsSum: T.revenue["ifrs-sum"] },
  operatingIncome: { label: "Operating income", kind: "flow", tags: T.operatingIncome["us-gaap"], ifrs: T.operatingIncome["ifrs-full"], ifrsSum: T.operatingIncome["ifrs-sum"] },
  costsAndExpenses: { label: "Costs and expenses (reported total)", kind: "flow", tags: T.costsAndExpenses["us-gaap"], ifrs: T.costsAndExpenses["ifrs-full"], ifrsSum: T.costsAndExpenses["ifrs-sum"] },
  netIncome: { label: "Net income", kind: "flow", tags: T.netIncome["us-gaap"], ifrs: T.netIncome["ifrs-full"], ifrsSum: T.netIncome["ifrs-sum"] },
  interestPaid: { label: "Interest paid (cash)", kind: "flow", tags: T.interestPaid["us-gaap"], ifrs: T.interestPaid["ifrs-full"], ifrsSum: T.interestPaid["ifrs-sum"] },
  interestExpense: { label: "Interest expense", kind: "flow", tags: T.interestExpense["us-gaap"], ifrs: T.interestExpense["ifrs-full"], ifrsSum: T.interestExpense["ifrs-sum"] },
  taxesPaid: { label: "Income taxes paid (cash)", kind: "flow", tags: T.taxesPaid["us-gaap"], ifrs: T.taxesPaid["ifrs-full"], ifrsSum: T.taxesPaid["ifrs-sum"] },
  taxExpense: { label: "Income tax expense", kind: "flow", tags: T.taxExpense["us-gaap"], ifrs: T.taxExpense["ifrs-full"], ifrsSum: T.taxExpense["ifrs-sum"] },
  cfo: { label: "Cash from operations", kind: "flow", tags: T.cfo["us-gaap"], ifrs: T.cfo["ifrs-full"], ifrsSum: T.cfo["ifrs-sum"] },
  cfi: { label: "Cash from investing", kind: "flow", tags: T.cfi["us-gaap"], ifrs: T.cfi["ifrs-full"], ifrsSum: T.cfi["ifrs-sum"] },
  cff: { label: "Cash from financing", kind: "flow", tags: T.cff["us-gaap"], ifrs: T.cff["ifrs-full"], ifrsSum: T.cff["ifrs-sum"] },
  fxEffect: { label: "FX effect on cash", kind: "flow", tags: T.fxEffect["us-gaap"], ifrs: T.fxEffect["ifrs-full"], ifrsSum: T.fxEffect["ifrs-sum"] },
  cashChange: { label: "Net change in cash", kind: "flow", tags: T.cashChange["us-gaap"], ifrs: T.cashChange["ifrs-full"], ifrsSum: T.cashChange["ifrs-sum"] },
  capex: { label: "Capital expenditures", kind: "flow", tags: T.capex["us-gaap"], ifrs: T.capex["ifrs-full"], ifrsSum: T.capex["ifrs-sum"] },
  acquisitions: { label: "Acquisitions (net of cash acquired)", kind: "flow", tags: T.acquisitions["us-gaap"], ifrs: T.acquisitions["ifrs-full"], ifrsSum: T.acquisitions["ifrs-sum"] },
  dividends: { label: "Dividends paid", kind: "flow", tags: T.dividends["us-gaap"], ifrs: T.dividends["ifrs-full"], ifrsSum: T.dividends["ifrs-sum"] },
  buybacks: { label: "Share repurchases", kind: "flow", tags: T.buybacks["us-gaap"], ifrs: T.buybacks["ifrs-full"], ifrsSum: T.buybacks["ifrs-sum"] },
  shareIssuance: { label: "Share issuance proceeds", kind: "flow", tags: T.shareIssuance["us-gaap"], ifrs: T.shareIssuance["ifrs-full"], ifrsSum: T.shareIssuance["ifrs-sum"] },
  da: { label: "Depreciation & amortization", kind: "flow", tags: T.da["us-gaap"], ifrs: T.da["ifrs-full"], ifrsSum: T.da["ifrs-sum"] },
  assets: { label: "Total assets", kind: "instant", tags: T.assets["us-gaap"], ifrs: T.assets["ifrs-full"], ifrsSum: T.assets["ifrs-sum"] },
  liabilities: { label: "Total liabilities", kind: "instant", tags: T.liabilities["us-gaap"], ifrs: T.liabilities["ifrs-full"], ifrsSum: T.liabilities["ifrs-sum"] },
  equity: { label: "Total equity", kind: "instant", tags: T.equity["us-gaap"], ifrs: T.equity["ifrs-full"], ifrsSum: T.equity["ifrs-sum"] },
  liabilitiesAndEquity: { label: "Liabilities and equity (reported total)", kind: "instant", tags: T.liabilitiesAndEquity["us-gaap"], ifrs: T.liabilitiesAndEquity["ifrs-full"], ifrsSum: T.liabilitiesAndEquity["ifrs-sum"] },
  assetsCurrent: { label: "Current assets", kind: "instant", tags: T.assetsCurrent["us-gaap"], ifrs: T.assetsCurrent["ifrs-full"], ifrsSum: T.assetsCurrent["ifrs-sum"] },
  liabilitiesCurrent: { label: "Current liabilities", kind: "instant", tags: T.liabilitiesCurrent["us-gaap"], ifrs: T.liabilitiesCurrent["ifrs-full"], ifrsSum: T.liabilitiesCurrent["ifrs-sum"] },
  cash: { label: "Cash & equivalents", kind: "instant", tags: T.cash["us-gaap"], ifrs: T.cash["ifrs-full"], ifrsSum: T.cash["ifrs-sum"] },
  longTermDebt: { label: "Long-term debt (incl. current portion)", kind: "instant", tags: T.longTermDebt["us-gaap"], ifrs: T.longTermDebt["ifrs-full"], ifrsSum: T.longTermDebt["ifrs-sum"] },
  longTermDebtNoncurrent: { label: "Long-term debt, non-current", kind: "instant", tags: T.longTermDebtNoncurrent["us-gaap"], ifrs: T.longTermDebtNoncurrent["ifrs-full"], ifrsSum: T.longTermDebtNoncurrent["ifrs-sum"] },
  longTermDebtCurrent: { label: "Long-term debt, current portion", kind: "instant", tags: T.longTermDebtCurrent["us-gaap"], ifrs: T.longTermDebtCurrent["ifrs-full"], ifrsSum: T.longTermDebtCurrent["ifrs-sum"] },
  shortTermDebt: { label: "Commercial paper / short-term borrowings", kind: "instant", tags: T.shortTermDebt["us-gaap"], ifrs: T.shortTermDebt["ifrs-full"], ifrsSum: T.shortTermDebt["ifrs-sum"] },
  // total current debt (short-term borrowings + current portion of long-term debt): used ONLY when the
  // two parts are not tagged separately, so parent and child tags are never both added
  debtCurrent: { label: "Debt, current (total)", kind: "instant", tags: T.debtCurrent["us-gaap"], ifrs: T.debtCurrent["ifrs-full"], ifrsSum: T.debtCurrent["ifrs-sum"] },
  // valuation inputs (BLOCK MICRO-02)
  sbc: { label: "Stock-based compensation", kind: "flow", tags: T.sbc["us-gaap"], ifrs: T.sbc["ifrs-full"], ifrsSum: T.sbc["ifrs-sum"] },
  pretaxIncome: { label: "Pre-tax income", kind: "flow", tags: T.pretaxIncome["us-gaap"], ifrs: T.pretaxIncome["ifrs-full"], ifrsSum: T.pretaxIncome["ifrs-sum"] },
  shortTermInvestments: { label: "Short-term investments", kind: "instant", tags: T.shortTermInvestments["us-gaap"], ifrs: T.shortTermInvestments["ifrs-full"], ifrsSum: T.shortTermInvestments["ifrs-sum"] },
  preferredStock: { label: "Preferred stock", kind: "instant", tags: T.preferredStock["us-gaap"], ifrs: T.preferredStock["ifrs-full"], ifrsSum: T.preferredStock["ifrs-sum"] },
  minorityInterest: { label: "Non-controlling interest", kind: "instant", tags: T.minorityInterest["us-gaap"], ifrs: T.minorityInterest["ifrs-full"], ifrsSum: T.minorityInterest["ifrs-sum"] },
});
export type ConceptId = keyof typeof CONCEPTS;

export interface Value {
  value: number;
  unit?: string; // native currency of the filed value ("USD" unless a foreign filer reports in EUR, TWD, ...)
  tag: string;
  accn: string;
  form: string;
  filed: string;
  start?: string;
  end: string;
}
/** A number that is either reported, derived from reported numbers, or absent. */
export interface FxRecord {
  currency: string;
  rate: number; // USD per 1 unit of `currency`
  rateDate: string; // FRED observation used (on or before the period end)
  series: string; // FRED series id
  native: number; // the value as filed, in `currency`
}
export interface Measure {
  value: number | null;
  basis: "reported" | "derived" | "not_reported";
  label: string;
  note?: string;
  sources: Value[];
  fx?: FxRecord;
}

const DAY = 86_400_000;
const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / DAY;
const isAnnualForm = (f: string) => ["10-K", "10-K/A", "10-KT", "10-KT/A", "20-F", "20-F/A", "40-F", "40-F/A"].includes(f);
export type AnnualFormType = "10-K" | "20-F" | "40-F";
const formType = (f: string): AnnualFormType => (f.startsWith("20-F") ? "20-F" : f.startsWith("40-F") ? "40-F" : "10-K");

/** What the filing is written in: taxonomy (us-gaap | ifrs-full), the currency of its annual amounts, and the annual form. */
export interface Reporting {
  taxonomy: Taxonomy;
  currency: string;
  form: AnnualFormType;
}
const isCurrency = (u: string) => /^[A-Z]{3}$/.test(u);
/** Pick the taxonomy and unit with the most annual facts for the key statement lines (revenue, net income, operating cash flow, assets).
 *  A filer can tag one statement in several currencies (TSMC adds a USD convenience translation to its TWD figures): the one
 *  with the longest history wins (unless it stopped more than a year before another's newest period), ties go to us-gaap then USD. */
export function detectReporting(p: CompanyFactsPayload): Reporting | null {
  const best: { r: Reporting; n: number; last: string; forms: Map<AnnualFormType, number> }[] = [];
  for (const taxonomy of ["us-gaap", "ifrs-full"] as Taxonomy[]) {
    const facts = p.facts[taxonomy];
    if (!facts) continue;
    const tally = new Map<string, { n: number; last: string; forms: Map<AnnualFormType, number> }>();
    for (const id of ["revenue", "netIncome", "cfo", "assets"] as const) {
      const tags = taxonomy === "us-gaap" ? T[id]["us-gaap"] : T[id]["ifrs-full"];
      for (const tag of tags) for (const [unit, rows] of Object.entries(facts[tag]?.units ?? {})) {
        if (!isCurrency(unit)) continue;
        const e = tally.get(unit) ?? { n: 0, last: "", forms: new Map() };
        for (const f of rows) if (isAnnualForm(f.form) && Number.isFinite(f.val)) { e.n++; if (f.end > e.last) e.last = f.end; e.forms.set(formType(f.form), (e.forms.get(formType(f.form)) ?? 0) + 1); }
        tally.set(unit, e);
      }
    }
    for (const [currency, e] of tally) {
      if (e.n === 0) continue;
      const form = [...e.forms.entries()].sort((a, b) => b[1] - a[1])[0][0];
      best.push({ r: { taxonomy, currency, form }, n: e.n, last: e.last, forms: e.forms });
    }
  }
  // a filer that SWITCHED framework (Sony: US GAAP until FY2020, IFRS since) keeps a long stale history in the old one: a candidate whose newest annual period is
  // more than a year older than another's loses, so the radar never reads a years-old statement as the current one.
  const newest = best.reduce((m, x) => (x.last > m ? x.last : m), "");
  const stale = (x: { last: string }) => (Date.parse(newest) - Date.parse(x.last)) / 86_400_000 > 400;
  best.sort((a, b) => Number(stale(a)) - Number(stale(b)) || b.n - a.n || (a.r.taxonomy === "us-gaap" ? -1 : 1) - (b.r.taxonomy === "us-gaap" ? -1 : 1) || (a.r.currency === "USD" ? -1 : 1) - (b.r.currency === "USD" ? -1 : 1));
  return best[0]?.r ?? null;
}

/** Annual (10-K / 20-F / 40-F) values of one tag keyed by period end, in the filing's reporting unit; the latest filing per period wins. */
function annualSeries(p: CompanyFactsPayload, tag: string, kind: Kind, taxonomy: Taxonomy = "us-gaap", unit = "USD"): Map<string, Value> {
  const out = new Map<string, Value>();
  const usd = p.facts[taxonomy]?.[tag]?.units?.[unit];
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
      out.set(f.end, { value: f.val, unit, tag, accn: f.accn, form: f.form, filed: f.filed, start: f.start, end: f.end });
    }
  }
  return out;
}

/** One reporting period: a fiscal year (10-K) or a fiscal quarter (10-Q; Q4 derived from the 10-K). */
export interface FiscalYear {
  kind: "FY" | "Q";
  start?: string;
  end: string; // period end date
  label: string; // "FY2025" or "Q3 FY2025"
  m: Record<ConceptId, Measure>;
}
/** Union of company-facts payloads (first = current registrant, whose name is kept). Duplicate facts are dropped. */
export function mergeFacts(first: CompanyFactsPayload, ...rest: CompanyFactsPayload[]): CompanyFactsPayload {
  const out: CompanyFactsPayload = { cik: first.cik, entityName: first.entityName, facts: {} };
  for (const p of [first, ...rest]) {
    for (const [tax, tags] of Object.entries(p.facts)) {
      const dst = (out.facts[tax] ??= {});
      for (const [tag, node] of Object.entries(tags)) {
        const d = (dst[tag] ??= { units: {} });
        for (const [unit, rows] of Object.entries(node.units ?? {})) {
          const have = (d.units[unit] ??= []);
          const key = (r: XbrlFact) => `${r.accn}|${r.start ?? ""}|${r.end}|${r.val}|${r.form}`;
          const seen = new Set(have.map(key));
          for (const r of rows) if (!seen.has(key(r))) { have.push(r); seen.add(key(r)); }
        }
      }
    }
  }
  return out;
}

export interface CompanyModel {
  cik: number;
  combinedCiks: number[]; // [current, predecessor...] when the filing history spans a successor registrant
  name: string;
  ticker: string;
  years: FiscalYear[]; // fiscal years, oldest -> newest
  quarters: FiscalYear[]; // fiscal quarters, oldest -> newest (may be empty)
  shares: ShareCount[]; // dei cover-page shares outstanding, oldest -> newest
  unsupported: string | null; // e.g. a currency with no FRED FX series, or no annual statements
  reporting: Reporting | null; // taxonomy, native currency and annual form type
  fx: { currency: string; series: string } | null; // set when amounts were converted to USD
}

const notReported = (label: string, note?: string): Measure => ({ value: null, basis: "not_reported", label, note, sources: [] });

/** Shares outstanding from the filing cover page (dei). Multi-class filers report one fact per class
 *  for the same filing and date; those are summed. */
export interface ShareCount {
  date: string; // cover-page "as of" date
  shares: number;
  accn: string;
  form: string;
  filed: string;
  classes: number;
}
export function sharesOutstanding(p: CompanyFactsPayload): ShareCount[] {
  const facts = p.facts["dei"]?.["EntityCommonStockSharesOutstanding"]?.units?.["shares"] ?? [];
  const by = new Map<string, ShareCount>();
  for (const f of facts) {
    if (!Number.isFinite(f.val) || f.val <= 0) continue;
    const k = `${f.accn}|${f.end}`;
    const e = by.get(k);
    if (e) {
      e.shares += f.val;
      e.classes += 1;
    } else by.set(k, { date: f.end, shares: f.val, accn: f.accn, form: f.form, filed: f.filed, classes: 1 });
  }
  // one value per cover date: the latest filing wins (amendments)
  const byDate = new Map<string, ShareCount>();
  for (const s of by.values()) {
    const prev = byDate.get(s.date);
    if (!prev || s.filed > prev.filed) byDate.set(s.date, s);
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

const FPI_NOTE = (r: Reporting) => (r.form === "10-K" ? undefined : `Not Disclosed in ${r.form}`);

export function buildCompany(p: CompanyFactsPayload, ticker: string, maxYears = 10, fx: FxTable | null = null, combinedCiks: number[] = []): CompanyModel {
  const reporting = detectReporting(p);
  const base = { cik: p.cik, combinedCiks, name: p.entityName, ticker, years: [] as FiscalYear[], quarters: [] as FiscalYear[], shares: sharesOutstanding(p), reporting, fx: null };
  if (!reporting) {
    return { ...base, unsupported: p.facts["us-gaap"] || p.facts["ifrs-full"] ? "No annual (10-K, 20-F or 40-F) financial statements found in SEC XBRL for this company." : "No US-GAAP or IFRS financial statements in SEC XBRL for this company." };
  }
  const { taxonomy, currency } = reporting;
  const pair = currency === "USD" ? null : fxPair(currency);
  if (currency !== "USD" && !pair) {
    return { ...base, unsupported: `This company reports in ${currency}. The radar converts EUR, GBP, TWD, JPY, KRW, CHF, CAD and CNY (RMB) to USD with FRED exchange rates; no series is configured for ${currency}.` };
  }
  if (pair && !fx?.[pair.series]?.length) {
    return { ...base, unsupported: `This company reports in ${currency}; its USD conversion needs the FRED series ${pair.series}, which is not loaded.` };
  }
  const missingNote = FPI_NOTE(reporting);
  const ifrs = taxonomy === "ifrs-full";
  const precise = (def: ConceptDef) => def.ifrs.filter((t) => !BROAD_IFRS.has(t));
  const broad = (def: ConceptDef) => def.ifrs.filter((t) => BROAD_IFRS.has(t));
  const series = {} as Record<ConceptId, { tag: string; m: Map<string, Value> }[]>;
  const sums = {} as Record<ConceptId, { tag: string; m: Map<string, Value> }[]>;
  for (const [id, def] of Object.entries(CONCEPTS) as [ConceptId, ConceptDef][]) {
    const tags = ifrs ? [...precise(def), ...broad(def)] : def.tags;
    series[id] = tags.map((t) => ({ tag: t, m: annualSeries(p, t, def.kind, taxonomy, currency) }));
    sums[id] = ifrs ? def.ifrsSum.map((t) => ({ tag: t, m: annualSeries(p, t, def.kind, taxonomy, currency) })) : [];
  }
  // fiscal year ends = annual net-income / revenue periods (a period counts once, by end date)
  const ends = new Set<string>();
  for (const id of ["netIncome", "revenue", "cfo"] as ConceptId[]) for (const s of series[id]) for (const k of s.m.keys()) ends.add(k);
  // collapse near-duplicate ends (e.g. 52/53-week calendars tagged a day apart): keep one per ~300 days
  const sorted = [...ends].sort();
  const fyEnds: string[] = [];
  for (const e of sorted) {
    if (fyEnds.length && days(fyEnds[fyEnds.length - 1], e) < 300) fyEnds[fyEnds.length - 1] = e;
    else fyEnds.push(e);
  }
  const broadNote = (tag: string, label: string) => `IFRS tag ${tag} is broader than "${label}" (it can include items that are not ${label.toLowerCase()}); shown as filed.`;
  const pick = (id: ConceptId, end: string): Measure => {
    const def = CONCEPTS[id];
    const rank = (s: { tag: string }) => (ifrs && BROAD_IFRS.has(s.tag) ? 1 : 0);
    const preciseFirst = series[id].filter((s) => rank(s) === 0);
    for (const s of preciseFirst) {
      const v = s.m.get(end);
      if (v) return { value: v.value, basis: "reported", label: def.label, sources: [v] };
    }
    const parts = sums[id].map((s) => s.m.get(end)).filter((x): x is Value => !!x);
    if (parts.length) {
      return { value: parts.reduce((a, x) => a + x.value, 0), basis: "derived", label: def.label, sources: parts,
        note: `IFRS: ${parts.map((x) => x.tag).join(" + ")} (this filer reports debt as separate bond and bank-loan lines).` };
    }
    for (const s of series[id].filter((x) => rank(x) === 1)) {
      const v = s.m.get(end);
      if (v) return { value: v.value, basis: "reported", label: def.label, note: broadNote(s.tag, def.label), sources: [v] };
    }
    return notReported(def.label, missingNote);
  };
  const years: FiscalYear[] = fyEnds.slice(-maxYears).map((end) => {
    const m = {} as Record<ConceptId, Measure>;
    for (const id of Object.keys(CONCEPTS) as ConceptId[]) m[id] = pick(id, end);
    const start = (["netIncome", "revenue", "cfo"] as ConceptId[]).map((id) => m[id].sources[0]?.start).find(Boolean);
    return { kind: "FY" as const, start, end, label: `FY${fiscalYearLabel(end)}`, m };
  });
  // quarters come from 10-Q filings only (20-F / 40-F filers have no structured interim statements in XBRL)
  const quarters = reporting.form === "10-K" && taxonomy === "us-gaap" ? buildQuarters(p, years.slice(-5), currency) : [];
  const convert = (ps: FiscalYear[]) => (pair ? ps.map((y) => applyFx(y, pair, fx)) : ps);
  const model: CompanyModel = {
    ...base,
    years: convert(years),
    quarters: convert(quarters),
    fx: pair ? { currency, series: pair.series } : null,
    unsupported: years.length === 0 ? "No annual financial statements found in SEC XBRL for this company." : null,
  };
  return model;
}

/** Convert every measure of one period to USD at the period-end rate. A measure with no usable rate becomes Not reported with the reason. */
export function applyFx(y: FiscalYear, pair: FxPair, fx: FxTable | null): FiscalYear {
  const rate = rateOn(fx, pair, y.end);
  const m = {} as Record<ConceptId, Measure>;
  for (const id of Object.keys(y.m) as ConceptId[]) {
    const x = y.m[id];
    if (x.value === null || !Number.isFinite(x.value)) { m[id] = x; continue; }
    if (!rate) {
      m[id] = notReported(x.label, `No ${pair.series} exchange rate within ${FX_MAX_GAP_DAYS} days before ${y.end}: ${pair.currency} amount not converted.`);
      continue;
    }
    const usd = x.value * rate.usdPerUnit;
    m[id] = {
      ...x, value: usd, basis: "derived",
      note: joinNotes(`${pair.currency}→USD at ${rate.usdPerUnit.toPrecision(6)} USD per ${pair.currency} (FRED ${pair.series} ${rate.date}, period-end spot).`, x.note),
      fx: { currency: pair.currency, rate: rate.usdPerUnit, rateDate: rate.date, series: pair.series, native: x.value },
    };
  }
  return { ...y, m };
}

/** Fiscal years are labelled by the calendar year in which they end (SEC "fy" tags vary by filer). */
function fiscalYearLabel(end: string): string {
  return end.slice(0, 4);
}


// ---- quarters (10-Q) -----------------------------------------------------------------------------------
// 10-Q income statements usually carry 3-month values; 10-Q cash-flow statements are year-to-date only;
// no filing carries Q4 alone. So, per concept and tag, a quarter is taken as:
//   1. the reported 3-month value, else
//   2. YTD(to this quarter end) − YTD(to the previous quarter end), with Q4 = 10-K full year − 9-month YTD.
// Both terms of a difference must come from the same tag. Derived quarters are labelled with the formula.
const isQuarterlyForm = (f: string) => f === "10-Q" || f === "10-Q/A" || isAnnualForm(f);
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);
const near = (a: string, b: string, tol = 4) => Math.abs(days(a, b)) <= tol;

interface DurFact extends Value { start: string }

export function buildQuarters(p: CompanyFactsPayload, fys: FiscalYear[], unit = "USD"): FiscalYear[] {
  const gaap = p.facts["us-gaap"] ?? {};
  const durs = new Map<string, DurFact[]>();
  const inst = new Map<string, Map<string, Value>>();
  const allTags = new Set(Object.values(CONCEPTS).flatMap((c) => c.tags));
  for (const tag of allTags) {
    const usd = gaap[tag]?.units?.[unit];
    if (!usd) continue;
    const d: DurFact[] = [];
    const i = new Map<string, Value>();
    for (const f of usd) {
      if (!isQuarterlyForm(f.form) || !Number.isFinite(f.val)) continue;
      const val: Value = { value: f.val, tag, accn: f.accn, form: f.form, filed: f.filed, start: f.start, end: f.end };
      if (f.start) d.push(val as DurFact);
      else {
        const prev = i.get(f.end);
        if (!prev || f.filed > prev.filed) i.set(f.end, val);
      }
    }
    durs.set(tag, d);
    inst.set(tag, i);
  }
  /** latest-filed duration fact of `tag` spanning ~[start, end] */
  const dur = (tag: string, start: string, end: string): Value | null => {
    let best: Value | null = null;
    for (const f of durs.get(tag) ?? []) {
      if (near(f.start, start) && near(f.end, end, 3) && (!best || f.filed > best.filed)) best = f;
    }
    return best;
  };
  const keyTags = (["revenue", "netIncome", "cfo"] as ConceptId[]).flatMap((id) => CONCEPTS[id].tags);
  /** most common end among 10-Q facts starting ~`start` whose length is within [lo, hi] days */
  const commonEnd = (start: string, lo: number, hi: number): string | null => {
    const count = new Map<string, number>();
    for (const t of keyTags) for (const f of durs.get(t) ?? []) {
      if (!f.form.startsWith("10-Q") || !near(f.start, start)) continue;
      const len = days(f.start, f.end);
      if (len >= lo && len <= hi) count.set(f.end, (count.get(f.end) ?? 0) + 1);
    }
    return [...count.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null;
  };

  // fiscal-year spine: closed years from the 10-Ks, plus the year in progress after the last 10-K
  const spine: { start: string; end: string | null; fy: string }[] = fys.map((y) => ({
    start: y.start ?? addDays(y.end, -364), end: y.end, fy: fiscalYearLabel(y.end),
  }));
  if (fys.length) {
    const last = fys[fys.length - 1].end;
    spine.push({ start: addDays(last, 1), end: null, fy: fiscalYearLabel(addDays(last, 364)) });
  }

  const out: FiscalYear[] = [];
  for (const y of spine) {
    // quarter ends: Q1 from 3-month facts; Q2/Q3 from 6/9-month YTD or chained 3-month facts; Q4 = FY end
    const ends: (string | null)[] = [commonEnd(y.start, 75, 105)];
    for (const [lo, hi] of [[165, 195], [250, 285]]) {
      const prev = ends[ends.length - 1];
      ends.push(commonEnd(y.start, lo, hi) ?? (prev ? commonEnd(addDays(prev, 1), 75, 105) : null));
    }
    ends.push(y.end);
    let prevEnd: string | null = null;
    ends.forEach((qe, qi) => {
      if (!qe || (qi > 0 && !prevEnd)) {
        prevEnd = qe;
        return;
      }
      const qs = qi === 0 ? y.start : addDays(prevEnd!, 1);
      const q = qi + 1;
      const m = {} as Record<ConceptId, Measure>;
      for (const [id, def] of Object.entries(CONCEPTS) as [ConceptId, ConceptDef][]) {
        m[id] = notReported(def.label);
        for (const tag of def.tags) {
          if (def.kind === "instant") {
            const iv = inst.get(tag)?.get(qe) ?? [...(inst.get(tag)?.values() ?? [])].find((x) => near(x.end, qe, 3));
            if (iv) {
              m[id] = { value: iv.value, basis: "reported", label: def.label, sources: [iv] };
              break;
            }
            continue;
          }
          const direct = dur(tag, qs, qe);
          if (direct && days(direct.start!, direct.end) <= 105) {
            m[id] = { value: direct.value, basis: "reported", label: def.label, sources: [direct] };
            break;
          }
          if (q === 1) continue;
          const ytd = dur(tag, y.start, qe);
          const prior = dur(tag, y.start, prevEnd!);
          if (ytd && prior) {
            const months = (x: Value) => Math.round(days(x.start!, x.end) / 30.4);
            m[id] = {
              value: ytd.value - prior.value, basis: "derived", label: def.label, sources: [ytd, prior],
              note: q === 4
                ? `Q4 is not filed separately: ${months(ytd)}-month 10-K total − ${months(prior)}-month year-to-date (${tag}).`
                : `10-Q reports this year-to-date only: ${months(ytd)}-month YTD − ${months(prior)}-month YTD (${tag}).`,
            };
            break;
          }
        }
      }
      out.push({ kind: "Q", start: qs, end: qe, label: `Q${q} FY${y.fy}`, m });
      prevEnd = qe;
    });
  }
  // keep quarters that carry at least revenue, net income or operating cash flow
  return out.filter((x) => [x.m.revenue, x.m.netIncome, x.m.cfo].some((mm) => num(mm.value)));
}

// ---- derived measures -------------------------------------------------------------------------------
const v = (m: Measure) => m.value;
const num = (x: number | null): x is number => x !== null && Number.isFinite(x);

const joinNotes = (...n: (string | undefined)[]) => n.filter(Boolean).join(" ");

function derived(label: string, value: number | null, note: string, parts: Measure[]): Measure {
  if (!num(value)) return notReported(label, note);
  // carry each part's own derivation (e.g. a quarter computed from year-to-date figures)
  const partNotes = parts.map((p) => p.note).filter((x): x is string => !!x && x !== note);
  return { value, basis: "derived", label, note: joinNotes(note, ...partNotes), sources: parts.flatMap((p) => p.sources) };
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
      ? { ...m.costsAndExpenses, label: "Costs and expenses (reported total)", note: joinNotes("Company reports no operating-income subtotal; reported total costs and expenses shown instead.", m.costsAndExpenses.note) }
      : notReported("Operating costs", "Neither operating income nor a total costs-and-expenses line is reported (typical for banks and insurers).");
  const government = num(v(m.taxesPaid)) ? m.taxesPaid : num(v(m.taxExpense)) ? { ...m.taxExpense, note: joinNotes("Cash taxes paid not reported; accrual income-tax expense shown.", m.taxExpense.note) } : m.taxesPaid;
  const lenders = num(v(m.interestPaid)) ? m.interestPaid : num(v(m.interestExpense)) ? { ...m.interestExpense, note: joinNotes("Cash interest paid not reported; accrual interest expense shown.", m.interestExpense.note) } : m.interestPaid;
  const payout = [m.dividends, m.buybacks].filter((x) => num(x.value));
  const shareholders = payout.length
    ? derived("Dividends + buybacks", payout.reduce((a, x) => a + x.value!, 0), payout.length === 2 ? "Dividends paid + share repurchases (cash flow statement)" : `${payout[0].label} only; the other is not reported`, payout)
    : notReported("Dividends + buybacks", "Neither dividends paid nor share repurchases are reported.");
  const invest = [m.capex, m.acquisitions].filter((x) => num(x.value));
  const capitalAssets = invest.length
    ? derived("Capex + acquisitions", invest.reduce((a, x) => a + x.value!, 0), invest.length === 2 ? "Capital expenditures + acquisitions (net of cash acquired)" : `${invest[0].label} only`, invest)
    : notReported("Capex + acquisitions");
  const fcf = num(v(m.cfo)) && num(v(m.capex)) ? derived("Free cash flow", v(m.cfo)! - v(m.capex)!, "Cash from operations − capital expenditures", [m.cfo, m.capex]) : notReported("Free cash flow", "Needs cash from operations and capital expenditures.");
  // DebtCurrent already contains short-term borrowings AND the current portion of long-term debt, so
  // when it stands in for a missing current portion, short-term borrowings are not added again.
  const useDebtCurrent = !num(v(m.longTermDebt)) && !num(v(m.longTermDebtCurrent)) && num(v(m.longTermDebtNoncurrent)) && num(v(m.debtCurrent));
  const ltd = num(v(m.longTermDebt))
    ? m.longTermDebt
    : useDebtCurrent
      ? derived("Long-term debt", v(m.longTermDebtNoncurrent)! + v(m.debtCurrent)!, "Non-current + total current debt (DebtCurrent, incl. short-term borrowings)", [m.longTermDebtNoncurrent, m.debtCurrent])
      : num(v(m.longTermDebtNoncurrent))
        ? derived("Long-term debt", v(m.longTermDebtNoncurrent)! + (v(m.longTermDebtCurrent) ?? 0), num(v(m.longTermDebtCurrent)) ? "Non-current + current portion" : "Non-current only; current portion not reported", [m.longTermDebtNoncurrent, m.longTermDebtCurrent])
        : notReported("Long-term debt");
  const totalDebt = num(v(ltd))
    ? derived("Measured debt", v(ltd)! + (useDebtCurrent ? 0 : (v(m.shortTermDebt) ?? 0)), useDebtCurrent ? "Non-current debt + DebtCurrent (short-term borrowings already included)" : num(v(m.shortTermDebt)) ? "Long-term debt + short-term borrowings / commercial paper" : "Long-term debt; no short-term borrowings tagged", useDebtCurrent ? [ltd] : [ltd, m.shortTermDebt])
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
/** Filers round to $1M or $1K; a sum of n rounded terms may be off by up to n half-units. */
const roundingTol = (terms: number[]) =>
  terms.every((x) => x % 1e6 === 0) ? terms.length * 5e5 : terms.every((x) => x % 1e3 === 0) ? terms.length * 500 : 0;
const ties = (a: number, b: number, terms: number[]) => rel(a, b) < 0.005 || Math.abs(a - b) <= roundingTol(terms);

export function checksOf(y: FiscalYear, f: Flows): Check[] {
  const m = y.m;
  const out: Check[] = [];
  const A = v(m.assets);
  const L = v(f.liabilities);
  const E = v(m.equity);
  if (num(A) && num(L) && num(E) && f.liabilities.basis === "reported") {
    const ok = ties(A, L + E, [A, L, E]);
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
    const terms = [...(parts as number[]), fx, dc];
    const ok = ties(sum, dc, terms) || ties(sum - fx, dc, terms);
    out.push({ id: "cash", label: "CFO + CFI + CFF + FX = Δ cash", lhs: sum, rhs: dc, status: ok ? "pass" : "gap",
      detail: ok ? "Cash-flow statement ties out (within filer rounding)." : "Gap usually reflects discontinued operations or cash reclassifications tagged outside the three sections." });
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

/** What to show for a measure that is absent: "Not Disclosed in 20-F" for foreign filers that omit a line, else "Not reported". */
export const absentText = (m?: { basis: string; note?: string } | null): string =>
  m && m.basis === "not_reported" && m.note?.startsWith("Not Disclosed in") ? m.note : "Not reported";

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
