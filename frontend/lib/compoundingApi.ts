"use client";

import { useEffect, useState } from "react";

import { clean, type Monthly, normalizeSeries, type SeriesPayload } from "./compounding";
import { ARCHETYPE_TICKERS, precachedSeriesUrl, TICKER_RE, yahooSymbol } from "./compoundingConfig";
import { SNAPSHOT, snapshotDataFile } from "./snapshot";

// Public site: pre-cached archetypes (data/compounding_<T>.json) load instantly; any other ticker goes through the Pages Function /px/<T>
// (Yahoo, UNOFFICIAL). Local app: the read-only API /api/v1/compounding/<T>. CPI and M2 come from the persisted FRED series.
export const CPI_M2_PATH = "/macro/timeseries?series=CPIAUCSL,M2SL&window=max";
const seriesUrl = (path: string) => (SNAPSHOT ? snapshotDataFile(path) : `/api/v1${path}`);

async function getJson(url: string): Promise<unknown> {
  const r = await fetch(url);
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new Error(body && typeof body === "object" && "detail" in body ? String((body as { detail: unknown }).detail) : `HTTP ${r.status}`);
  return body;
}

const memo = new Map<string, Promise<SeriesPayload>>();
export function loadSeries(ticker: string): Promise<SeriesPayload> {
  const t = ticker.toUpperCase();
  if (!TICKER_RE.test(t)) return Promise.reject(new Error("Not a valid ticker symbol."));
  let p = memo.get(t);
  if (!p) {
    p = (async () => {
      if (SNAPSHOT && (ARCHETYPE_TICKERS as readonly string[]).includes(t)) {
        const pre = await getJson(precachedSeriesUrl(t)).then((j) => normalizeSeries(j, t)).catch(() => null);
        if (pre) return pre;
      }
      const url = SNAPSHOT ? `px/${encodeURIComponent(yahooSymbol(t))}` : `/api/v1/compounding/${encodeURIComponent(t)}`;
      return normalizeSeries(await getJson(url), t);
    })();
    memo.set(t, p);
    p.catch(() => memo.delete(t)); // a failure may be retried
  }
  return p;
}

export type SeriesState = { state: "loading" } | { state: "ok"; data: SeriesPayload } | { state: "error"; error: string };
export function useSeries(tickers: string[]): Record<string, SeriesState> {
  const [st, setSt] = useState<Record<string, SeriesState>>({});
  const key = tickers.join(",");
  useEffect(() => {
    let live = true;
    for (const t of tickers) {
      setSt((s) => (s[t]?.state === "ok" ? s : { ...s, [t]: { state: "loading" } }));
      loadSeries(t).then(
        (data) => live && setSt((s) => ({ ...s, [t]: { state: "ok", data } })),
        (e: unknown) => live && setSt((s) => ({ ...s, [t]: { state: "error", error: e instanceof Error ? e.message : String(e) } })),
      );
    }
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return st;
}

export interface Baseline { cpi: Monthly; m2: Monthly; lastCpi: string | null }
export function useBaseline(): { data: Baseline | null; error: string | null } {
  const [s, setS] = useState<{ data: Baseline | null; error: string | null }>({ data: null, error: null });
  useEffect(() => {
    let live = true;
    getJson(seriesUrl(CPI_M2_PATH)).then((j) => {
      const by = Object.fromEntries(((j as { series?: { id: string; points: { date: string; value: number | null }[] }[] }).series ?? []).map((x) => [x.id, clean(x.points.map((p) => [p.date.slice(0, 7), p.value]))]));
      const cpi: Monthly = by["CPIAUCSL"] ?? [], m2: Monthly = by["M2SL"] ?? [];
      if (live) setS({ data: cpi.length ? { cpi, m2, lastCpi: cpi.at(-1)?.[0] ?? null } : null, error: cpi.length ? null : "FRED CPIAUCSL is not in the store (run the pipeline)." });
    }).catch((e: unknown) => live && setS({ data: null, error: e instanceof Error ? e.message : String(e) }));
    return () => { live = false; };
  }, []);
  return s;
}
