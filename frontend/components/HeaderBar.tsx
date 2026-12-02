"use client";

import { SNAPSHOT } from "@/lib/snapshot";
import type { Reconciliation, SnapshotKey } from "@/lib/types";

import { Segmented } from "./ui";

export function HeaderBar({ recon, snapshot, onSnapshot, snapshots }: {
  recon: Reconciliation | null;
  snapshot: SnapshotKey;
  onSnapshot: (s: SnapshotKey) => void;
  snapshots: Record<SnapshotKey, string | null> | null;
}) {
  const vintage = recon?.meta.data_vintage;
  return (
    <header className="sticky top-[env(safe-area-inset-top,0px)] z-30 border-b border-zinc-800 bg-zinc-950/95 backdrop-blur">
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-5 gap-y-2 py-2.5 pl-[max(16px,env(safe-area-inset-left,0px))] pr-[max(16px,env(safe-area-inset-right,0px))]">
        <div className="flex items-center gap-3">
          <span className="h-2 w-2 rounded-full bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.8)]" aria-hidden />
          <div>
            <div className="text-sm font-semibold tracking-tight text-zinc-100">US Macroeconomic Weather Radar</div>
            <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-amber-300/90">
              Read-only analytical monitor · no forecasts · no policy controls
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5" aria-label="Source status">
          {(recon?.source_health ?? []).map((s) => (
            <span
              key={s.source}
              title={`${s.status}${s.errors.length ? " — " + s.errors.map((e) => e.error).join("; ") : ""}`}
              className={`inline-flex items-center gap-1.5 border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider ${
                s.connected ? "border-emerald-800 text-emerald-300" : "border-rose-800 text-rose-300"
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${s.connected ? "bg-emerald-400" : "bg-rose-400"}`} />
              {s.label}
            </span>
          ))}
          {!recon && <span className="font-mono text-[10px] text-zinc-500">sources…</span>}
        </div>

        <div className="font-mono text-[11px] text-zinc-400">
          <span className="text-zinc-600">DATA VINTAGE </span>
          {vintage ? vintage.replace("T", " ").replace("+00:00", " UTC") : "—"}
          {SNAPSHOT && (
            <span
              className="ml-2 border border-sky-700 px-1 text-sky-300"
              title="Static snapshot of the live BLOCK 01 store; the API refresh is not available here"
            >
              STATIC SNAPSHOT
            </span>
          )}
          {recon?.meta.mode && recon.meta.mode !== "live" && (
            <span className="ml-2 border border-amber-700 px-1 text-amber-300">{recon.meta.mode.toUpperCase()} DATA</span>
          )}
        </div>

        <div className="ml-auto flex items-center gap-2">
          <span className="hidden font-mono text-[10px] uppercase tracking-wider text-zinc-500 sm:inline">Snapshot</span>
          <Segmented<SnapshotKey>
            ariaLabel="Balance-sheet snapshot date"
            value={snapshot}
            onChange={onSnapshot}
            options={[
              { value: "quarter_end", label: `Common Q-End ${snapshots?.quarter_end ?? ""}` },
              { value: "latest", label: `Latest ${snapshots?.latest ?? ""}` },
            ]}
          />
        </div>
      </div>
    </header>
  );
}
