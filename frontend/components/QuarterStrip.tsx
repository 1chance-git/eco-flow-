"use client";

import { useEffect, useRef } from "react";

import type { BalanceSheets, Reconciliation, SnapshotKey } from "@/lib/types";

const qLabel = (d: string) => `Q${Math.floor((Number(d.slice(5, 7)) - 1) / 3) + 1} ${d.slice(0, 4)}`;

/**
 * Balance-sheet snapshot selector: every quarter-end the pipeline actually built (same staleness
 * rules as the headline quarter-end) plus the latest snapshot. Dates come from the API, never
 * generated here, so a quarter without a snapshot simply does not appear.
 */
export function QuarterStrip({ sheets, recon, snapshot, onSnapshot }: {
  sheets: BalanceSheets | null;
  recon: Reconciliation | null;
  snapshot: SnapshotKey;
  onSnapshot: (s: SnapshotKey) => void;
}) {
  const qe = sheets?.available_snapshots.quarter_end ?? null;
  const latest = sheets?.available_snapshots.latest ?? null;
  const hist = sheets?.quarter_end_history?.length ? sheets.quarter_end_history : qe ? [qe] : [];
  const active = snapshot === "quarter_end" ? qe : snapshot === "latest" ? "latest" : snapshot;
  const vintage = recon?.meta.data_vintage;
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = strip.current;
    const on = el?.querySelector<HTMLElement>('[aria-checked="true"]');
    if (el && on) el.scrollLeft = Math.max(0, on.offsetLeft - el.clientWidth / 2 + on.clientWidth / 2);
  }, [active, hist.length]);

  return (
    <section aria-label="Balance-sheet snapshot" className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="flex min-w-0 max-w-full items-center gap-2.5">
        <span className="eyebrow shrink-0">Balance sheets</span>
        <div ref={strip} role="radiogroup" aria-label="Quarter-end snapshot"
          className="flex min-w-0 gap-1 overflow-x-auto rounded-full border border-line bg-panel/70 p-1 [scrollbar-width:none]">
          {hist.map((d) => (
            <button key={d} type="button" role="radio" aria-checked={active === d} title={`Quarter-end ${d}`}
              onClick={() => onSnapshot(d === qe ? "quarter_end" : d)}
              className={`shrink-0 rounded-full px-3 py-1 font-mono text-[10.5px] tracking-wide transition-colors ${
                active === d ? "bg-cyan-400 text-ink shadow-[0_0_12px_rgba(6,182,212,0.4)]" : "text-slate-400 hover:text-slate-100"
              }`}>
              {qLabel(d)}
              {d === qe && <span className={active === d ? "text-ink/70" : "text-slate-600"}> · {d}</span>}
            </button>
          ))}
          {latest && (
            <button type="button" role="radio" aria-checked={active === "latest"} title={`Latest snapshot ${latest}`}
              onClick={() => onSnapshot("latest")}
              className={`shrink-0 rounded-full px-3 py-1 font-mono text-[10.5px] tracking-wide transition-colors ${
                active === "latest" ? "bg-slate-100 text-ink" : "text-slate-400 hover:text-slate-100"
              }`}>
              Latest {latest}
            </button>
          )}
        </div>
      </div>
      <span className="ml-auto font-mono text-[10px] text-slate-500">
        {vintage ? `Vintage ${vintage.slice(0, 16).replace("T", " ")} UTC` : ""}
      </span>
    </section>
  );
}
