"use client";

import { useEffect, useState } from "react";

import { buildCompany, cik10, type CompanyFactsPayload, type CompanyModel, detectReporting, mergeFacts, parseTickers, type TickerEntry } from "./company";
import { archetypeTickers, filingIndexUrl, PREDECESSORS, precachedFactsUrl, precachedFilingUrl, precachedForm4Url } from "./companyArchetypes";
import { type CreditContext, creditFrom } from "./credit";
import { type FilingIndex, type FilingQualitative, type FilingState, indexHas } from "./filing";
import { type PeerGraph, type PeerMetricsFile, type PeersState } from "./peerView";
import { exemptResult, fetchForm4, type Form4Result } from "./form4";
import { fxPair, FX_SERIES, type FxTable, fxTableFrom } from "./fx";
import { SNAPSHOT, snapshotDataFile } from "./snapshot";

// Public site (static snapshot on Cloudflare Pages): the Pages Function at /sec/* passes SEC EDGAR
// through. Local app: the read-only FastAPI does the same at /api/v1/company/sec/*, and also serves
// an unofficial yfinance quote that the public site never calls.
const SEC_BASE = SNAPSHOT ? "sec" : "/api/v1/company/sec";
// Quotes: local app = live Yahoo via the read-only API; public site = a build-time snapshot for a short
// watchlist (data/company_market_<TICKER>.json). Either way they are UNOFFICIAL and carry their date.
export const MARKET_AVAILABLE = true;
const marketUrl = (path: string) => (SNAPSHOT ? snapshotDataFile(path) : `/api/v1${path}`);

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const r = await fetch(url, { signal });
  const body = await r.json().catch(() => null);
  if (!r.ok) {
    const detail = body && typeof body === "object" && "detail" in body ? String((body as { detail: unknown }).detail) : r.statusText;
    throw new Error(`HTTP ${r.status}: ${detail}`);
  }
  return body as T;
}

let tickersPromise: Promise<TickerEntry[]> | null = null;
export function loadTickers(): Promise<TickerEntry[]> {
  tickersPromise ??= getJson<unknown>(`${SEC_BASE}/tickers`).then(parseTickers).catch((e) => {
    tickersPromise = null; // allow a retry
    throw e;
  });
  return tickersPromise;
}

export function useTickers() {
  const [state, setState] = useState<{ data: TickerEntry[] | null; error: string | null }>({ data: null, error: null });
  useEffect(() => {
    let live = true;
    loadTickers()
      .then((data) => live && setState({ data, error: null }))
      .catch((e: unknown) => live && setState({ data: null, error: e instanceof Error ? e.message : String(e) }));
    return () => {
      live = false;
    };
  }, []);
  return state;
}

export interface CompanyState {
  model: CompanyModel | null;
  entry: TickerEntry | null;
  error: string | null;
  loading: boolean;
}

export function useCompany(ticker: string | null): CompanyState {
  const [state, setState] = useState<CompanyState>({ model: null, entry: null, error: null, loading: false });
  useEffect(() => {
    if (!ticker) {
      setState({ model: null, entry: null, error: null, loading: false });
      return;
    }
    const ctrl = new AbortController();
    setState({ model: null, entry: null, error: null, loading: true });
    (async () => {
      const all = await loadTickers();
      const entry = all.find((t) => t.ticker === ticker.toUpperCase());
      if (!entry) throw new Error(`${ticker.toUpperCase()} is not in SEC's ticker list (US-listed SEC filers only).`);
      // archetypes (MSFT, XOM, ASML, TSM) are pre-cached at build time as TRIMMED company facts: instant, same parser; any failure falls back to live SEC
      const cached = SNAPSHOT && archetypeTickers.includes(entry.ticker) ? await getJson<CompanyFactsPayload>(precachedFactsUrl(entry.ticker), ctrl.signal).catch(() => null) : null;
      const old = PREDECESSORS[entry.ticker] ?? [];
      const facts = cached ?? (old.length
        ? mergeFacts(...(await Promise.all([entry.cik, ...old].map((c) => getJson<CompanyFactsPayload>(`${SEC_BASE}/facts/${cik10(c)}`, ctrl.signal)))) as [CompanyFactsPayload, ...CompanyFactsPayload[]])
        : await getJson<CompanyFactsPayload>(`${SEC_BASE}/facts/${cik10(entry.cik)}`, ctrl.signal));
      // foreign filers report in EUR, TWD, JPY...: convert with FRED exchange rates (period-end); a failed rate load leaves the model unconverted and says so
      const rep = detectReporting(facts);
      const fx = rep && rep.currency !== "USD" && fxPair(rep.currency) ? await loadFx().catch(() => null) : null;
      return { entry, model: buildCompany(facts, entry.ticker, 10, fx, old.length ? [entry.cik, ...old] : []) };
    })()
      .then(({ entry, model }) => setState({ model, entry, error: null, loading: false }))
      .catch((e: unknown) => {
        if (ctrl.signal.aborted) return;
        setState({ model: null, entry: null, error: e instanceof Error ? e.message : String(e), loading: false });
      });
    return () => ctrl.abort();
  }, [ticker]);
  return state;
}

export interface MarketQuote {
  ticker: string;
  price: number | null;
  price_date: string;
  currency: string | null;
  market_cap: number | null;
  shares: number | null;
  source: string;
  retrieved_at: string;
}

export function useMarket(ticker: string | null) {
  const [state, setState] = useState<{ data: MarketQuote | null; error: string | null }>({ data: null, error: null });
  useEffect(() => {
    if (!ticker || !MARKET_AVAILABLE) {
      setState({ data: null, error: null });
      return;
    }
    const ctrl = new AbortController();
    setState({ data: null, error: null });
    getJson<MarketQuote>(marketUrl(`/company/market/${encodeURIComponent(ticker)}`), ctrl.signal)
      .then((data) => setState({ data, error: null }))
      .catch((e: unknown) => !ctrl.signal.aborted && setState({ data: null, error: e instanceof Error ? e.message : String(e) }));
    return () => ctrl.abort();
  }, [ticker]);
  return state;
}

/** As-traded daily closes (~6y) for period-end valuation. Local app only (Yahoo, unofficial). */
export function usePriceHistory(ticker: string | null) {
  const [state, setState] = useState<{ data: { closes: [string, number][]; splits: [string, number][]; retrieved_at: string } | null; error: string | null }>({ data: null, error: null });
  useEffect(() => {
    if (!ticker || !MARKET_AVAILABLE) {
      setState({ data: null, error: null });
      return;
    }
    const ctrl = new AbortController();
    setState({ data: null, error: null });
    getJson<{ closes: [string, number][]; splits: [string, number][]; retrieved_at: string }>(marketUrl(`/company/market/${encodeURIComponent(ticker)}/history`), ctrl.signal)
      .then((data) => setState({ data, error: null }))
      .catch((e: unknown) => !ctrl.signal.aborted && setState({ data: null, error: e instanceof Error ? e.message : String(e) }));
    return () => ctrl.abort();
  }, [ticker]);
  return state;
}

export const DGS10_PATH = "/macro/timeseries?series=DGS10&window=1y";

/** Latest 10-year Treasury yield (FRED DGS10, %) from the BLOCK 01 store: live API locally, the
 *  pre-exported snapshot file on the public site (same persisted series, as of the last build). */
export function useDgs10() {
  const [state, setState] = useState<{ value: number | null; date: string | null }>({ value: null, date: null });
  useEffect(() => {
    const ctrl = new AbortController();
    getJson<{ series: { points: { date: string; value: number | null }[] }[] }>(SNAPSHOT ? snapshotDataFile(DGS10_PATH) : `/api/v1${DGS10_PATH}`, ctrl.signal)
      .then((d) => {
        const pts = (d.series[0]?.points ?? []).filter((p) => p.value !== null && Number.isFinite(p.value));
        const last = pts[pts.length - 1];
        setState(last ? { value: last.value, date: last.date } : { value: null, date: null });
      })
      .catch(() => setState({ value: null, date: null }));
    return () => ctrl.abort();
  }, []);
  return state;
}

// ---- FRED exchange rates and corporate credit context (BLOCK MICRO-04) -------------------------------------------------------
export const FX_PATH = `/macro/timeseries?series=${FX_SERIES.join(",")}&window=10y`;
export const CREDIT_PATH = "/macro/timeseries?series=DGS10,BAMLH0A0HYM2&window=5y";
const seriesUrl = (path: string) => (SNAPSHOT ? snapshotDataFile(path) : `/api/v1${path}`);

let fxPromise: Promise<FxTable> | null = null;
export function loadFx(): Promise<FxTable> {
  fxPromise ??= getJson<Parameters<typeof fxTableFrom>[0]>(seriesUrl(FX_PATH)).then(fxTableFrom).catch((e) => {
    fxPromise = null;
    throw e;
  });
  return fxPromise;
}

export function useCredit(): CreditContext {
  const [state, setState] = useState<CreditContext>(creditFrom(null));
  useEffect(() => {
    const ctrl = new AbortController();
    getJson<Parameters<typeof creditFrom>[0]>(seriesUrl(CREDIT_PATH), ctrl.signal)
      .then((d) => setState(creditFrom(d)))
      .catch(() => !ctrl.signal.aborted && setState(creditFrom(null)));
    return () => ctrl.abort();
  }, []);
  return state;
}

/** Insider Form 4 flows: exempt foreign filers need no network; archetypes come pre-cached; everything else is read live from SEC via the proxy. */
export function useForm4(entry: TickerEntry | null, model: CompanyModel | null): Form4Result | null {
  const [state, setState] = useState<Form4Result | null>(null);
  useEffect(() => {
    setState(null);
    if (!entry || !model) return;
    const form = model.reporting?.form;
    if (form === "20-F" || form === "40-F") {
      setState(exemptResult(entry.ticker, entry.cik, form));
      return;
    }
    let live = true;
    const run = async () => {
      if (SNAPSHOT && archetypeTickers.includes(entry.ticker)) {
        const pre = await getJson<Form4Result>(precachedForm4Url(entry.ticker)).catch(() => null);
        if (pre && live) return setState(pre);
      }
      setState({ status: "loading", ticker: entry.ticker, cik: entry.cik });
      const today = new Date().toISOString().slice(0, 10);
      const io = {
        json: (u: string) => getJson<unknown>(u),
        text: async (u: string) => { const r = await fetch(u); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); },
        sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
      };
      const res = await fetchForm4(entry.ticker, [entry.cik, ...(PREDECESSORS[entry.ticker] ?? [])], SEC_BASE, io, today, (p) => live && setState(p));
      if (live) setState(res);
    };
    run().catch((e: unknown) => live && setState({ status: "unavailable", ticker: entry.ticker, cik: entry.cik, detail: e instanceof Error ? e.message : String(e) }));
    return () => { live = false; };
  }, [entry, model]);
  return state;
}

let filingIndexPromise: Promise<FilingIndex | null> | null = null;
/** The static site's list of pre-parsed filings (null if the file is absent, e.g. an older build). Fetched once. */
function loadFilingIndex(): Promise<FilingIndex | null> {
  filingIndexPromise ??= getJson<FilingIndex>(filingIndexUrl).catch(() => null);
  return filingIndexPromise;
}

/** 10-K / 20-F Filing X-Ray. Public site: every ticker in data/filing_index.json has a pre-parsed file; the local app asks the read-only API to parse the
 *  latest filing server-side (the raw HTML never reaches the browser). A ticker the public site has not pre-parsed says so and links to EDGAR. */
export function useFiling(entry: TickerEntry | null): FilingState | null {
  const [state, setState] = useState<FilingState | null>(null);
  useEffect(() => {
    setState(null);
    if (!entry) return;
    let live = true;
    setState({ status: "loading" });
    const run = async () => {
      let url = `/api/v1/company/filing/${encodeURIComponent(entry.ticker)}`;
      if (SNAPSHOT) {
        const idx = await loadFilingIndex();
        if (!indexHas(idx, entry.ticker)) {
          if (live) setState({ status: "snapshot-only", ticker: entry.ticker, cik: entry.cik, count: idx?.count ?? 0 });
          return;
        }
        url = precachedFilingUrl(entry.ticker);
      }
      const data = await getJson<FilingQualitative>(url);
      if (live) setState({ status: "ready", data });
    };
    run().catch((e: unknown) => live && setState({ status: "error", detail: e instanceof Error ? e.message : String(e) }));
    return () => { live = false; };
  }, [entry]);
  return state;
}

let peerPromise: Promise<{ graph: PeerGraph | null; metrics: PeerMetricsFile | null }> | null = null;
/** data/peer_graph.json + data/peer_metrics.json (the published site; absent files just mean no peer data). Fetched once. */
function loadPeerData() {
  peerPromise ??= Promise.all([getJson<PeerGraph>("data/peer_graph.json").catch(() => null), getJson<PeerMetricsFile>("data/peer_metrics.json").catch(() => null)]).then(([graph, metrics]) => ({ graph, metrics }));
  return peerPromise;
}

/** Competitive-landscape data for one company: its provenance-tagged peers, cohort shares and every tracked company's peer metrics. */
export function usePeers(ticker: string | null): PeersState {
  const [state, setState] = useState<PeersState>({ entry: null, metrics: null, loaded: false });
  useEffect(() => {
    setState({ entry: null, metrics: null, loaded: false });
    if (!ticker) return;
    let live = true;
    loadPeerData().then(({ graph, metrics }) => live && setState({ entry: graph?.tickers[ticker.toUpperCase()] ?? null, metrics: metrics?.metrics ?? null, loaded: true }));
    return () => { live = false; };
  }, [ticker]);
  return state;
}
