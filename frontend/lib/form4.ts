// SEC Form 4 insider buying vs selling, in the browser (BLOCK MICRO-04). A TypeScript port of
// us_macro_monitor/ingestion/sec_form4.py: both read the same fixtures in tests/fixtures/form4 and must agree.
//
//   * only OPEN-MARKET trades count: code P (purchase) and S (sale) in the NON-derivative table; F (tax withholding), A (grant),
//     M (exercise), G (gift) and every other code are ignored;
//   * a trade without a price has no dollar value (counted as unpriced, never valued at 0);
//   * a Form 4 only counts when its issuerCik is the company (a company's filing list also holds Form 4s it filed as a reporting
//     OWNER in other issuers -- TSMC has 100+);
//   * foreign private issuers (20-F / 40-F, no 10-K) are exempt from Section 16: status "exempt", never zeros;
//   * the totals cover exactly the filings read (newest 25 within 12 months): `window` says so, and `truncated` flags a cut-short year.

export const MAX_FILINGS = 25;
export const WINDOW_DAYS = 365;
export const FORM4_CONCURRENCY = 3; // polite: a few at a time through the SEC proxy
const DAY = 86_400_000;

export interface Form4Trade {
  date: string;
  insider: string;
  role: string;
  side: "buy" | "sell";
  code: "P" | "S";
  shares: number | null;
  price: number | null;
  value: number | null;
  accession: string;
  filing_date: string;
  url: string;
  plan_10b5_1: boolean | null;
  security: string;
}
export interface Form4Window {
  from: string | null;
  to: string | null;
  filings_read: number;
  filings_selected: number;
  available_in_12m: number;
  truncated: boolean;
  twelve_month_start: string;
  other_issuer_skipped: number;
  cap: number;
}
export interface Form4Result {
  status: "ok" | "exempt" | "no_filings" | "unavailable" | "loading";
  ticker: string;
  cik: number;
  as_of?: string;
  retrieved_at?: string;
  detail?: string;
  exempt_label?: string;
  window?: Form4Window | null;
  insider_purchases_12m_usd?: number;
  insider_sales_12m_usd?: number;
  net_insider_flow_12m_usd?: number;
  buy_to_sell_ratio?: number | null;
  open_market_buys?: number;
  open_market_sells?: number;
  unpriced_trades?: number;
  recent_trades?: Form4Trade[];
  errors?: { accession: string; error: string }[];
  source?: string;
}

const finite = (x: number): number | null => (Number.isFinite(x) ? x : null);
const num = (s: string): number | null => {
  const t = s.replace(/,/g, "").trim();
  return t === "" ? null : finite(Number(t));
};
const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");

/** Inner text of the first <tag>...</tag> (attributes allowed); "" when absent. Form 4 element names do not nest within themselves. */
const inner = (xml: string, tag: string): string => {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml);
  return m ? m[1] : "";
};
const all = (xml: string, tag: string): string[] => [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => m[1]);
const path = (xml: string, ...tags: string[]): string => decode(tags.reduce((acc, t) => inner(acc, t), xml).trim());

export const rawXmlName = (primary: string) => (primary || "").replace(/^xslF345X\d+\//, "");
export const filingIndexUrl = (cik: number, accession: string) => `https://www.sec.gov/Archives/edgar/data/${cik}/${accession.replace(/-/g, "")}/${accession}-index.htm`;

function role(owner: string): string {
  const rel = inner(owner, "reportingOwnerRelationship");
  const flag = (k: string) => ["1", "true"].includes(path(rel, k));
  const parts: string[] = [];
  if (flag("isOfficer")) parts.push(path(rel, "officerTitle") || "Officer");
  if (flag("isDirector")) parts.push("Director");
  if (flag("isTenPercentOwner")) parts.push("10% Owner");
  if (flag("isOther") && !parts.length) parts.push(path(rel, "otherText") || "Other");
  return parts.join(", ") || "Insider";
}

/** All non-derivative P/S trades of one Form 4, or [] when the issuer is not `expectIssuer`. Derivative tables are never read. */
export function parseForm4(xml: string, accession: string, filingDate: string, cik: number, expectIssuer: number | null = null): { trades: Form4Trade[]; issuer: number | null } {
  const issuerN = num(path(xml, "issuer", "issuerCik"));
  const issuer = issuerN === null ? null : Math.trunc(issuerN);
  if (expectIssuer !== null && issuer !== expectIssuer) return { trades: [], issuer };
  const owners = all(xml, "reportingOwner");
  const names = owners.map((o) => path(o, "reportingOwnerId", "rptOwnerName")).filter(Boolean);
  const insider = names.join(" / ") || "Unknown insider";
  const r = owners.length ? role(owners[0]) : "Insider";
  const planRaw = path(xml, "aff10b5One").toLowerCase();
  const plan = planRaw === "1" || planRaw === "true" ? true : planRaw === "0" || planRaw === "false" ? false : null;
  const table = inner(xml, "nonDerivativeTable");
  const trades: Form4Trade[] = [];
  for (const t of all(table, "nonDerivativeTransaction")) {
    const code = path(t, "transactionCoding", "transactionCode").toUpperCase();
    if (code !== "P" && code !== "S") continue;
    const shares = num(path(t, "transactionAmounts", "transactionShares", "value"));
    const price = num(path(t, "transactionAmounts", "transactionPricePerShare", "value"));
    const value = shares !== null && price !== null && price > 0 ? shares * price : null;
    trades.push({ date: path(t, "transactionDate", "value"), insider, role: r, side: code === "P" ? "buy" : "sell", code, shares, price: price !== null && price > 0 ? price : null, value,
      accession, filing_date: filingDate, url: filingIndexUrl(cik, accession), plan_10b5_1: plan, security: path(t, "securityTitle", "value") });
  }
  return { trades, issuer };
}

export interface SubmissionsLike {
  filings?: { recent?: { form?: string[]; accessionNumber?: string[]; filingDate?: string[]; primaryDocument?: string[] } };
}
export interface Selected {
  filings: { accession: string; filing_date: string; primary_document: string; cik: number }[];
  available_in_window: number;
  truncated: boolean;
  window_start: string;
  forms_seen: string[];
  fpi: "20-F" | "40-F" | null;
}
export function foreignPrivateIssuer(forms: Set<string>): "20-F" | "40-F" | null {
  if (forms.has("10-K") || forms.has("10-K405") || forms.has("10-KT")) return null;
  for (const f of ["20-F", "40-F"] as const) if (forms.has(f) || forms.has(`${f}/A`)) return f;
  return null;
}
/** One submissions JSON, or [{cik, sub}, ...] for a company with predecessor registrants (merged, newest first). */
export function selectForm4Filings(input: SubmissionsLike | { cik: number; sub: SubmissionsLike }[], today: string, cap = MAX_FILINGS): Selected {
  const sources = Array.isArray(input) ? input : [{ cik: 0, sub: input }];
  const forms = sources.flatMap((s) => s.sub.filings?.recent?.form ?? []);
  const start = new Date(Date.parse(today) - WINDOW_DAYS * DAY).toISOString().slice(0, 10);
  const rows = sources.flatMap(({ cik, sub }) => {
    const rec = sub.filings?.recent ?? {};
    return (rec.form ?? []).flatMap((f, i) => (f === "4" ? [{ accession: rec.accessionNumber![i], filing_date: rec.filingDate![i], primary_document: rec.primaryDocument![i], cik }] : []));
  });
  rows.sort((a, b) => (a.filing_date === b.filing_date ? (a.accession < b.accession ? 1 : -1) : a.filing_date < b.filing_date ? 1 : -1));
  const inWin = rows.filter((r) => r.filing_date >= start);
  return { filings: inWin.slice(0, cap), available_in_window: inWin.length, truncated: inWin.length > cap, window_start: start, forms_seen: [...new Set(forms)].sort(), fpi: foreignPrivateIssuer(new Set(forms)) };
}

export function summarize(trades: Form4Trade[]) {
  const buys = trades.filter((t) => t.side === "buy"), sells = trades.filter((t) => t.side === "sell");
  const tot = (xs: Form4Trade[]) => xs.reduce((a, t) => a + (t.value ?? 0), 0);
  const purchases = tot(buys), sales = tot(sells);
  const ordered = [...trades].sort((a, b) => (a.date === b.date ? (a.filing_date === b.filing_date ? (a.accession < b.accession ? 1 : -1) : a.filing_date < b.filing_date ? 1 : -1) : a.date < b.date ? 1 : -1));
  return {
    insider_purchases_12m_usd: purchases, insider_sales_12m_usd: sales, net_insider_flow_12m_usd: purchases - sales,
    buy_to_sell_ratio: sales > 0 ? purchases / sales : null, open_market_buys: buys.length, open_market_sells: sells.length,
    unpriced_trades: trades.filter((t) => t.value === null).length, recent_trades: ordered.slice(0, 5),
  };
}

/** Exemption known from the company's own annual form (20-F / 40-F): no network needed. */
export const exemptResult = (ticker: string, cik: number, form: "20-F" | "40-F"): Form4Result => ({
  status: "exempt", ticker, cik, exempt_label: `Exempt (Foreign ${form} Filer)`, window: null,
  detail: `Foreign private issuers filing ${form} are exempt from Section 16 (Form 4) reporting.`, source: "SEC filing form type",
});

export interface Form4Io {
  json: (url: string) => Promise<unknown>;
  text: (url: string) => Promise<string>;
  sleep?: (ms: number) => Promise<void>;
}
/** Live path for any ticker. `base` is the SEC proxy ("sec" on the public site, "/api/v1/company/sec" locally). */
export async function fetchForm4(ticker: string, cikOrCiks: number | number[], base: string, io: Form4Io, today: string, onProgress?: (r: Form4Result) => void): Promise<Form4Result> {
  const ciks = Array.isArray(cikOrCiks) ? cikOrCiks : [cikOrCiks];
  const cik = ciks[0];
  const head = { ticker: ticker.toUpperCase(), cik, as_of: today, source: "SEC EDGAR submissions + Form 4 XML (open-market P and S only)" };
  const subs: { cik: number; sub: SubmissionsLike }[] = [];
  const errors: { accession: string; error: string }[] = [];
  for (const k of ciks) {
    try {
      subs.push({ cik: k, sub: (await io.json(`${base}/submissions/CIK${String(k).padStart(10, "0")}`)) as SubmissionsLike });
    } catch (e) {
      if (k === cik) return { ...head, status: "unavailable", detail: e instanceof Error ? e.message : String(e) };
      errors.push({ accession: `CIK${k}`, error: e instanceof Error ? e.message.slice(0, 120) : "unavailable" });
    }
  }
  const sel = selectForm4Filings(ciks.length > 1 ? subs : subs[0].sub, today);
  if (sel.fpi) return { ...exemptResult(head.ticker, cik, sel.fpi), as_of: today };
  const trades: Form4Trade[] = [];
  let read = 0, skipped = 0;
  const mkWindow = (): Form4Window => {
    const dates = sel.filings.map((f) => f.filing_date).sort();
    return { from: dates[0] ?? null, to: dates[dates.length - 1] ?? null, filings_read: read, filings_selected: sel.filings.length, available_in_12m: sel.available_in_window,
      truncated: sel.truncated, twelve_month_start: sel.window_start, other_issuer_skipped: skipped, cap: MAX_FILINGS };
  };
  const result = (status: Form4Result["status"]): Form4Result => ({ ...head, status, errors, window: mkWindow(), ...summarize(trades) });
  if (!sel.filings.length) return { ...result("no_filings"), detail: "No Form 4 filings in the trailing 12 months." };
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= sel.filings.length) return;
      const f = sel.filings[i];
      const fcik = f.cik || cik;
      const url = `${base}/form4/${fcik}/${f.accession.replace(/-/g, "")}/${rawXmlName(f.primary_document)}`;
      try {
        const { trades: got, issuer } = parseForm4(await io.text(url), f.accession, f.filing_date, fcik, null);
        read++;
        if (issuer !== null && !ciks.includes(issuer)) skipped++;
        else trades.push(...got);
      } catch (e) {
        errors.push({ accession: f.accession, error: e instanceof Error ? e.message.slice(0, 120) : "unreadable" });
      }
      onProgress?.(result("loading"));
      if (io.sleep) await io.sleep(120);          // ≤ ~8 requests/s overall with 3 workers
    }
  };
  await Promise.all(Array.from({ length: Math.min(FORM4_CONCURRENCY, sel.filings.length) }, worker));
  return result("ok");
}
