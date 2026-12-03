"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";

import { SNAPSHOT } from "@/lib/snapshot";
import type { Reconciliation, SnapshotKey } from "@/lib/types";

import { ExportLink } from "./ExportLink";
import { GuideButton } from "./guide/RadarGuideDrawer";

const SOURCES: { key: string; label: string }[] = [
  { key: "FRED", label: "FRED" },
  { key: "TREASURY", label: "TREASURY" },
  { key: "BEA", label: "BEA" },
];

export function TelemetryHeader({ recon, snapshot, onSnapshot, snapshots, nav }: {
  recon: Reconciliation | null;
  snapshot: SnapshotKey;
  onSnapshot: (s: SnapshotKey) => void;
  snapshots: Record<"quarter_end" | "latest", string | null> | null;
  nav?: ReactNode;
}) {
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => menuRef.current && !menuRef.current.contains(e.target as Node) && setMenu(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menu]);
  const health = Object.fromEntries((recon?.source_health ?? []).map((s) => [s.source, s]));
  const vintage = recon?.meta.data_vintage;
  const fixture = recon?.meta.mode && recon.meta.mode !== "live";

  return (
    <header className="sticky top-[env(safe-area-inset-top,0px)] z-40 border-b border-line bg-ink/85 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1480px] flex-wrap items-center gap-x-4 gap-y-2 py-2.5 pl-[max(16px,env(safe-area-inset-left,0px))] pr-[max(16px,env(safe-area-inset-right,0px))]">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="beacon relative h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-400" aria-hidden />
          <div className="min-w-0">
            <h1 className="truncate font-mono text-[13px] font-semibold tracking-[0.14em] text-slate-50">US MACRO WEATHER RADAR</h1>
            <p className="truncate font-mono text-[9.5px] uppercase tracking-[0.16em] text-slate-500"
              title={vintage ? `Data vintage ${vintage.slice(0, 16).replace("T", " ")} UTC${SNAPSHOT ? " · static snapshot" : ""}` : undefined}>
              Read-only · FRED / Treasury / BEA
            </p>
          </div>
        </div>

        {nav}

        <ul className="flex items-center gap-2.5" aria-label="Data source status">
          {SOURCES.map((s) => {
            const h = health[s.key];
            const ok = h?.connected;
            return (
              <li
                key={s.key}
                className="flex items-center gap-1.5 font-mono text-[10px] tracking-wider text-slate-300"
                title={h ? `${h.label}: ${h.status}${h.errors.length ? " — " + h.errors.map((e) => e.error).join("; ") : ""}` : "checking"}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${h ? (ok ? "bg-emerald-400 shadow-[0_0_6px_#10B981]" : "bg-rose-500 shadow-[0_0_6px_#F43F5E]") : "bg-slate-600"}`}
                />
                {s.label}
              </li>
            );
          })}
          {fixture && <li className="rounded-full border border-amber-500/60 px-2 font-mono text-[9.5px] text-amber-300">FIXTURE DATA</li>}
        </ul>

        <div className="ml-auto flex items-center gap-2">
          <GuideButton view="macro" />
          <div role="radiogroup" aria-label="Balance-sheet snapshot" className="flex overflow-hidden rounded-full border border-line bg-panel/80 p-0.5">
            {(
              [
                ["quarter_end", `Q-End ${snapshot !== "latest" && snapshot !== "quarter_end" ? snapshot : (snapshots?.quarter_end ?? "")}`],
                ["latest", "Latest"],
              ] as [SnapshotKey, string][]
            ).map(([k, label]) => (
              <button
                key={k}
                role="radio"
                aria-checked={k === "latest" ? snapshot === "latest" : snapshot !== "latest"}
                title={k === "latest" ? `Latest snapshot ${snapshots?.latest ?? ""}` : "Latest common quarter-end: all sector stocks measured on the same date"}
                onClick={() => onSnapshot(k)}
                className={`rounded-full px-3 py-1 font-mono text-[10.5px] tracking-wide transition-colors ${
                  snapshot === k ? "bg-cyan-400 text-ink shadow-[0_0_12px_rgba(6,182,212,0.45)]" : "text-slate-400 hover:text-slate-100"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={menu}
              aria-label="Export CSV"
              onClick={() => setMenu((v) => !v)}
              className="grid h-8 w-8 place-items-center rounded-full border border-line bg-panel/80 text-slate-300 hover:text-cyan-300"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
              </svg>
            </button>
            {menu && (
              <div role="menu" className="glass absolute right-0 top-10 z-50 w-56 rounded-xl p-1.5 shadow-2xl" style={{ background: "rgba(10,16,30,0.97)" }}>
                <div className="eyebrow px-2 pb-1 pt-1">Export CSV</div>
                {(
                  [
                    ["Balance sheets", { dataset: "balance_sheets", as_of: snapshot }],
                    ["Risk gauges", { dataset: "gauges" }],
                    ["Sector flows", { dataset: "flows" }],
                  ] as [string, Record<string, string>][]
                ).map(([label, params]) => (
                  <ExportLink
                    key={label}
                    label={label}
                    params={params}
                    className="block w-full rounded-lg px-2 py-1.5 text-left font-mono text-[11px] text-slate-200 hover:bg-white/5"
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
