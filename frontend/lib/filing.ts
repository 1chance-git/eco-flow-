// 10-K / 20-F Filing X-Ray (BLOCK MICRO-06): types and pure helpers for the structured, cited JSON that
// us_macro_monitor/ingestion/sec_filing_sections.py writes. Everything is extracted verbatim from the filing; nothing here computes,
// ranks or scores. No React.

export interface Cite { form: string; filed: string; section: string }
export interface FBullet { label: string; text: string; support?: string | null; cite: Cite }
export interface TableRow { label: string; values: string[]; raw: string }
export interface Awaiting { status: "awaiting"; label?: string; reason?: string }
export interface BulletSection { status: "ok" | "awaiting"; bullets?: FBullet[]; label?: string; reason?: string }
/** Item 1 and MD&A are each split into four cited subsections; one the filing does not break out says so instead of being invented. */
export interface Subsection { id: string; title: string; status: "ok" | "absent"; label?: string; bullets: FBullet[] }
export interface StructuredSection { status: "ok" | "awaiting"; subsections?: Subsection[]; label?: string; reason?: string }
export const NOT_BROKEN_OUT = "Not explicitly broken out in filing";
export interface TableSection {
  status: "ok" | "awaiting";
  unit?: string | null;
  columns?: string[] | null;
  rows?: TableRow[];
  bullets?: FBullet[];
  cite?: Cite;
  label?: string;
  reason?: string;
}
export interface Competitor { name: string; ticker: string | null; evidence: string; cite: Cite }
export interface CompetitorSection { status: "ok" | "none" | "awaiting"; items?: Competitor[]; note?: string | null; cite?: Cite; label?: string; reason?: string }
export interface FilingMeta { form: "10-K" | "20-F"; filed: string; accession: string; url: string; index_url: string }
export interface FilingQualitative {
  schema: number;
  ticker: string;
  cik: number;
  entity?: string;
  status: "ok" | "awaiting";
  label?: string;
  reason?: string;
  generated_at?: string;
  filing?: FilingMeta;
  business?: StructuredSection;
  competitors?: CompetitorSection;
  mdna?: StructuredSection;
  footnotes?: {
    status: "ok" | "awaiting";
    debt?: TableSection;
    leases?: TableSection;
    commitments?: TableSection;
    tax?: BulletSection;
    contingencies?: BulletSection;
    segments?: TableSection;
  };
  risks?: BulletSection;
}

export type FilingState =
  | { status: "loading" }
  | { status: "ready"; data: FilingQualitative }
  | { status: "snapshot-only"; ticker: string; cik: number; count: number }   // the public static site only carries the pre-parsed list (data/filing_index.json)
  | { status: "error"; detail: string };

export const AWAITING_LABEL = "Awaiting Filing Section";

/** "FORM 10-K · Filed 2026-07-29" */
export const filingBadge = (f: Pick<FilingMeta, "form" | "filed">) => `FORM ${f.form} · Filed ${f.filed}`;

/** Tab titles follow the filing's own item numbers: a 20-F keeps its business in Item 4, MD&A in Item 5 and risks in Item 3.D. */
export function tabTitles(form: "10-K" | "20-F" | undefined): { business: string; mdna: string; footnotes: string; risks: string } {
  const f = form === "20-F";
  return {
    business: f ? "Item 4: Business & Moat" : "Item 1: Business & Moat",
    mdna: f ? "Item 5: MD&A Drivers" : "Item 7: MD&A Drivers",
    footnotes: "Footnotes: Debt & Commitments",
    risks: f ? "Item 3.D: Structural Risks" : "Item 1A: Structural Risks",
  };
}

/** A competitor chip jumps to that company's Micro-Radar only when the filing's name matched a registrant with a ticker. */
export const competitorTarget = (c: Pick<Competitor, "ticker">, self: string): string | null =>
  c.ticker && /^[A-Z0-9][A-Z0-9.\-]{0,9}$/.test(c.ticker) && c.ticker.toUpperCase() !== self.toUpperCase() ? c.ticker.toUpperCase() : null;

/** EDGAR's own filing-index page for the company (used when a live parse is not available on the static site). */
export const edgarFilingsUrl = (cik: number) => `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${String(cik).padStart(10, "0")}&owner=include&count=40`;

/** Only https links on sec.gov are ever rendered as filing links. */
export const safeSecUrl = (u: string | undefined): string | null => (u && /^https:\/\/www\.sec\.gov\/[A-Za-z0-9\/._\-?=&]+$/.test(u) ? u : null);

export const isAwaiting = (s: { status: string } | undefined): boolean => !s || s.status === "awaiting";

/** How many of the four sections have real content (drives the header summary). */
export function sectionsFound(d: FilingQualitative): number {
  const fn = d.footnotes;
  return [d.business?.status === "ok", d.mdna?.status === "ok", fn?.status === "ok", d.risks?.status === "ok"].filter(Boolean).length;
}

/** How many of the eight Item 1 / MD&A subsections carry text (header summary). */
export function subsectionsFilled(d: FilingQualitative): number {
  return [...(d.business?.subsections ?? []), ...(d.mdna?.subsections ?? [])].filter((x) => x.status === "ok" && x.bullets.length > 0).length;
}

/** data/filing_index.json: which tickers have a pre-parsed filing next to the static site. */
export interface FilingIndex { generated_at?: string; count: number; tickers: Record<string, { form: "10-K" | "20-F"; filed: string }> }
export const indexHas = (idx: FilingIndex | null, ticker: string): boolean => !!idx && Object.prototype.hasOwnProperty.call(idx.tickers, ticker.toUpperCase());
