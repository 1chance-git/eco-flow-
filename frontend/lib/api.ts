"use client";

import { useEffect, useState } from "react";

import { SNAPSHOT, snapshotCsvFile, snapshotDataFile } from "./snapshot";

// All requests are same-origin; next.config.mjs proxies /api/v1/* to the read-only FastAPI.
export const API = "/api/v1";

export interface ApiState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
}

export function useApi<T>(path: string | null): ApiState<T> {
  const [state, setState] = useState<ApiState<T>>({ data: null, error: null, loading: !!path });

  useEffect(() => {
    if (!path) return;
    const ctrl = new AbortController();
    setState((s) => ({ ...s, loading: true, error: null }));
    fetch(SNAPSHOT ? snapshotDataFile(path) : `${API}${path}`, { signal: ctrl.signal, cache: "no-store" })
      .then(async (r) => {
        const body = await r.json().catch(() => null);
        if (!r.ok) {
          const detail = body && typeof body === "object" && "detail" in body ? String(body.detail) : r.statusText;
          throw new Error(`HTTP ${r.status}: ${detail}`);
        }
        return body as T;
      })
      .then((data) => setState({ data, error: null, loading: false }))
      .catch((e: unknown) => {
        if (ctrl.signal.aborted) return;
        setState({ data: null, error: e instanceof Error ? e.message : String(e), loading: false });
      });
    return () => ctrl.abort();
  }, [path]);

  return state;
}

export const exportUrl = (params: Record<string, string>) =>
  SNAPSHOT ? snapshotCsvFile(params) : `${API}/macro/export.csv?${new URLSearchParams(params).toString()}`;
