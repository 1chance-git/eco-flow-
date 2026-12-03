"use client";

import { useEffect, useState } from "react";

import { buildCompany, cik10, type CompanyFactsPayload, type CompanyModel, parseTickers, type TickerEntry } from "./company";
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
      const facts = await getJson<CompanyFactsPayload>(`${SEC_BASE}/facts/${cik10(entry.cik)}`, ctrl.signal);
      return { entry, model: buildCompany(facts, entry.ticker) };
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
