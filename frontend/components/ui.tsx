import type { ReactNode } from "react";

import type { Quality } from "@/lib/types";

export function Panel({ title, subtitle, actions, children, className = "" }: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`glass min-w-0 rounded-2xl ${className}`}>
      <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-300">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}

const QUALITY_STYLE: Record<string, string> = {
  validated: "border-emerald-700/60 text-emerald-300 bg-emerald-950/40",
  provisional: "border-amber-700/60 text-amber-300 bg-amber-950/30",
  unallocated: "border-slate-600 text-slate-300 bg-white/5",
  awaiting_data: "border-slate-600 border-dashed text-slate-400 bg-white/5",
  missing: "border-slate-600 border-dashed text-slate-400 bg-white/5",
  reconciliation_failed: "border-rose-700/70 text-rose-300 bg-rose-950/40",
  revised: "border-sky-700/60 text-sky-300 bg-sky-950/30",
  verified: "border-emerald-700/60 text-emerald-300 bg-emerald-950/40",
  stale_excluded: "border-rose-700/70 text-rose-300 bg-rose-950/40",
  used: "border-emerald-700/60 text-emerald-300 bg-emerald-950/40",
  connected: "border-emerald-700/60 text-emerald-300 bg-emerald-950/40",
  disconnected: "border-rose-700/70 text-rose-300 bg-rose-950/40",
};

const QUALITY_LABEL: Record<string, string> = {
  awaiting_data: "Awaiting Data",
  reconciliation_failed: "Failed",
  stale_excluded: "Stale",
};

export function QualityBadge({ status }: { status: Quality | null | undefined }) {
  const s = status ?? "awaiting_data";
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded-sm border px-1.5 py-px font-mono text-[10px] uppercase tracking-wider ${
        QUALITY_STYLE[s] ?? "border-line text-slate-400"
      }`}
    >
      {QUALITY_LABEL[s] ?? s.replace(/_/g, " ")}
    </span>
  );
}

export function AwaitingData({ note }: { note?: string }) {
  return (
    <span className="inline-flex items-center gap-1 font-mono text-xs text-slate-500" title={note}>
      <QualityBadge status="awaiting_data" />
    </span>
  );
}

/** Signed value: rose when negative, emerald when positive. Never strips the sign. */
export function Signed({ value, children, className = "" }: { value: number | null | undefined; children: ReactNode; className?: string }) {
  const tone =
    value == null || !Number.isFinite(value) ? "text-slate-500" : value < 0 ? "text-rose-400" : value > 0 ? "text-emerald-400" : "text-slate-300";
  return <span className={`font-mono tabular-nums ${tone} ${className}`}>{children}</span>;
}

export function Loading({ label = "Loading" }: { label?: string }) {
  return <div className="animate-pulse font-mono text-xs text-slate-500">{label}…</div>;
}

export function ErrorBox({ error }: { error: string }) {
  return (
    <div className="border border-rose-900/70 bg-rose-950/30 px-3 py-2 font-mono text-xs text-rose-300">
      {error}
      <div className="mt-1 text-rose-400/70">
        Is the API running? <code>uvicorn us_macro_monitor.api.app:app --port 8000</code>
      </div>
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange, ariaLabel }: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  ariaLabel: string;
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="inline-flex overflow-hidden rounded-full border border-line bg-ink/60">
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={`px-2.5 py-1 font-mono text-[11px] uppercase tracking-wider transition-colors ${
            value === o.value ? "bg-cyan-400/90 text-ink" : "text-slate-400 hover:bg-white/5 hover:text-slate-100"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function KV({ k, v }: { k: ReactNode; v: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-line py-1 text-xs">
      <span className="shrink-0 text-slate-500">{k}</span>
      <span className="min-w-0 text-right font-mono tabular-nums text-slate-200 [overflow-wrap:anywhere]">{v}</span>
    </div>
  );
}
