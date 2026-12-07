"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import {
  allSignals, BADGE, type Digest, emptyDigest, filterSignals, type KindFilter, LAYER_LABELS, loadDigest, type Signal, tagCounts, type ViewId, VIEW_TAGS,
} from "@/lib/supabaseGrok";

// Strictly isolated: social-media intelligence is context only. Nothing here feeds a gauge, balance sheet, valuation or any accounting number.

const PRESET_NOTE: Record<ViewId, string> = {
  macro: "All macro, plumbing, credit, supply-chain and global-regime signals",
  crypto: "Crypto, stablecoin, on-chain and BTC / ETH / SOL / XRP signals",
  compounding: "Equity, AI / CapEx, energy and macro-regime signals",
};

function useDigest() {
  const [d, setD] = useState<Digest | null>(null);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (force: boolean) => {
    setBusy(true);
    try { setD(await loadDigest(undefined, force)); } catch { setD(emptyDigest("error", "Supabase could not be reached.")); }
    setBusy(false);
  }, []);
  useEffect(() => { void run(false); }, [run]);
  return { d, busy, refresh: () => run(true) };
}

const ago = (h: number | null) => (h === null ? "" : h < 1 ? "just now" : h < 48 ? Math.round(h) + " h ago" : Math.round(h / 24) + " d ago");
const stamp = (iso: string | null) => (iso ? iso.slice(0, 16).replace("T", " ") + " UTC" : "—");

/** Minimal, safe markdown: paragraphs, bullets and **bold**. No HTML is ever injected. */
function MiniMarkdown({ text }: { text: string }) {
  const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.trim() !== "");
  const inline = (s: string) => s.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith("**") && p.endsWith("**") && p.length > 4 ? <strong key={i} className="font-semibold text-slate-100">{p.slice(2, -2)}</strong> : <span key={i}>{p}</span>));
  const out: React.ReactNode[] = [];
  let list: string[] = [];
  const flush = () => { if (list.length) { out.push(<ul key={"u" + out.length} className="list-disc space-y-0.5 pl-4">{list.map((x, i) => <li key={i}>{inline(x)}</li>)}</ul>); list = []; } };
  for (const l of lines) {
    const m = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(l);
    if (m) list.push(m[1]);
    else { flush(); out.push(<p key={"p" + out.length}>{inline(l.replace(/^#{1,6}\s*/, ""))}</p>); }
  }
  flush();
  return <div className="space-y-1.5 text-[11.5px] leading-snug text-slate-300">{out}</div>;
}

function Card({ s }: { s: Signal }) {
  const [open, setOpen] = useState(false);
  const fox = s.kind === "fox";
  const accent = fox ? "#F59E0B" : "#22D3EE";
  const labels = LAYER_LABELS[s.kind];
  const layers = [s.layers.l1, s.layers.l2, s.layers.l3, s.layers.l4];
  const preview = s.layers.l1 ?? (s.freeform ? s.freeform.replace(/\*\*|__/g, "").split("\n").find((x) => x.trim()) ?? null : null);
  return (
    <article data-intel-card={s.kind} className="min-w-0 rounded-xl border border-line" style={{ background: "#0D1424", borderLeft: "3px solid " + accent }}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((x) => !x)} className="block w-full px-3 py-2.5 text-left">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded-full px-2 py-px font-mono text-[9px] font-bold tracking-wider text-ink" style={{ background: fox ? "linear-gradient(90deg,#F59E0B,#A78BFA)" : "linear-gradient(90deg,#22D3EE,#34D399)" }}>{fox ? "FOX" : "HEDGEHOG"}</span>
          <span className="rounded-full border border-line px-2 font-mono text-[9.5px] text-slate-300">{s.domain}</span>
          {s.handles.slice(0, 3).map((h) => <span key={h} className="rounded-full border border-violet-500/40 bg-violet-950/30 px-2 font-mono text-[9.5px] text-violet-200">{h}</span>)}
          {s.handles.length > 3 && <span className="font-mono text-[9.5px] text-slate-500">+{s.handles.length - 3}</span>}
          <span className="ml-auto font-mono text-[9.5px] text-slate-500" aria-hidden>{open ? "▾" : "▸"}</span>
        </div>
        <h4 className="mt-1.5 text-[13px] font-semibold leading-snug text-slate-100 [overflow-wrap:anywhere]">{s.headline}</h4>
        {!open && preview && <p className="mt-1 line-clamp-2 text-[11.5px] leading-snug text-slate-400 [overflow-wrap:anywhere]">{preview}</p>}
      </button>
      <div className={"grid transition-[grid-template-rows] duration-200 ease-out " + (open ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}>
        <div className="overflow-hidden">
          <div className="space-y-2 border-t border-line px-3 pb-3 pt-2" data-intel-layers={open ? "open" : "closed"}>
            {s.freeform ? <MiniMarkdown text={s.freeform} /> : layers.map((t, i) => (
              <div key={i}>
                <div className="font-mono text-[9.5px] uppercase tracking-wider" style={{ color: accent }}>{labels[i]}</div>
                <p className="mt-0.5 whitespace-pre-line text-[11.5px] leading-snug text-slate-300 [overflow-wrap:anywhere]">{t ?? <span className="text-slate-600">Not provided in this digest</span>}</p>
              </div>
            ))}
            {s.tags.length > 0 && <div className="flex flex-wrap gap-1 pt-1">{s.tags.map((t) => <span key={t} className="rounded-full border border-line px-1.5 font-mono text-[9px] text-slate-500">{t}</span>)}</div>}
            <p className="font-mono text-[9px] text-slate-600">Received {stamp(s.receivedAt)}{s.automation ? " · " + s.automation : ""}</p>
          </div>
        </div>
      </div>
    </article>
  );
}

/** Fox & Hedgehog: the nightly 9 PM X-exclusive intelligence from Supabase, unofficial and fully isolated from every number on the radar. */
export function FoxHedgehogIntelPanel({ view }: { view: ViewId }) {
  const { d, busy, refresh } = useDigest();
  const preset = VIEW_TAGS[view];
  const [kind, setKind] = useState<KindFilter>("all");
  const [tags, setTags] = useState<string[]>([]);
  const [showAll, setShowAll] = useState(preset.length === 0);
  const [more, setMore] = useState(false);

  const all = useMemo(() => (d ? allSignals(d) : []), [d]);
  const base = useMemo(() => (showAll ? all : filterSignals(all, "all", preset)), [all, showAll, preset]);
  const kindOnly = useMemo(() => filterSignals(base, kind, []), [base, kind]);
  const visible = useMemo(() => (tags.length ? filterSignals(kindOnly, "all", tags) : kindOnly), [kindOnly, tags]);
  const chips = useMemo(() => tagCounts(kindOnly), [kindOnly]);
  const showLegacy = !!d && d.legacy.length > 0 && kind === "all" && tags.length === 0 && showAll;
  const empty = !d || d.status === "awaiting" || d.status === "unconfigured" || d.status === "blocked" || d.status === "error";
  const toggle = (t: string) => setTags((x) => (x.includes(t) ? x.filter((y) => y !== t) : [...x, t]));
  const shown = more ? visible : visible.slice(0, 6);

  return (
    <section aria-label="Fox and Hedgehog X intelligence" data-intel-panel={view} className="min-w-0 rounded-2xl border border-line p-3.5 sm:p-4" style={{ background: "#0D1424" }}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-[14px] font-semibold text-slate-50">Fox &amp; Hedgehog — 9 PM X-Exclusive Intelligence</h2>
          <p className="font-mono text-[10px] text-slate-500">The Fox: X-only global regime &amp; cross-system scout · The Hedgehog: X-only deep plumbing &amp; cash-flow forensics</p>
        </div>
        <button type="button" onClick={() => void refresh()} disabled={busy} className="shrink-0 rounded-full border border-line px-3 py-1 font-mono text-[10.5px] text-slate-300 hover:text-amber-200 disabled:opacity-50">{busy ? "Refreshing…" : "[ Refresh ]"}</button>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span data-intel-badge="" className="rounded-full border border-amber-700/60 bg-amber-950/30 px-2.5 py-0.5 font-mono text-[9.5px] text-amber-300">{BADGE}</span>
        {d?.status === "ok" && <span className="rounded-full border border-emerald-700/60 bg-emerald-950/40 px-2 font-mono text-[9.5px] text-emerald-300">LIVE</span>}
        {d?.status === "stale" && <span data-intel-stale="" className="rounded-full border border-rose-700/60 bg-rose-950/30 px-2 font-mono text-[9.5px] text-rose-300">STALE · {ago(d.ageHours)}</span>}
        {d && d.receivedAt && <span className="font-mono text-[10px] text-slate-400">Received {stamp(d.receivedAt)} · {ago(d.ageHours)}</span>}
      </div>

      {(!d || empty) && (
        <div data-intel-awaiting="" className="mt-3 rounded-xl border border-dashed border-slate-600 px-3 py-3">
          <span className="rounded-full border border-dashed border-slate-500 px-2.5 py-0.5 font-mono text-[10.5px] text-slate-300">{d ? "Awaiting 9 PM Supabase Digest" : "Loading digest…"}</span>
          {d && <p className="mt-1.5 font-mono text-[10.5px] text-slate-500">{d.reason}</p>}
        </div>
      )}

      {d && !empty && (
        <>
          {d.status === "stale" && <p className="mt-2 font-mono text-[10.5px] text-rose-300">{d.reason} Showing the last digest received; tonight&apos;s has not arrived.</p>}
          <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Signal type">
            {([["all", "All"], ["fox", "The Fox (Regime)"], ["hedgehog", "The Hedgehog (Plumbing)"]] as [KindFilter, string][]).map(([k, label]) => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}
                className={"rounded-full border px-3 py-1 font-mono text-[10.5px] " + (kind === k ? "border-amber-400 bg-amber-400 text-ink" : "border-line text-slate-300 hover:text-amber-200")}>{label}</button>
            ))}
            {preset.length > 0 && (
              <button type="button" onClick={() => { setShowAll((x) => !x); setTags([]); }} className="ml-auto rounded-full border border-line px-3 py-1 font-mono text-[10.5px] text-slate-300 hover:text-cyan-200">
                {showAll ? "[ Filter to this view ]" : "[ Show All X Intel ]"}
              </button>
            )}
          </div>
          {preset.length > 0 && !showAll && <p className="mt-1.5 font-mono text-[10px] text-slate-500">Auto-filtered: {PRESET_NOTE[view]}.</p>}
          {preset.length === 0 && <p className="mt-1.5 font-mono text-[10px] text-slate-500">{PRESET_NOTE[view]}.</p>}
          {chips.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-1" aria-label="Tags">
              {chips.map(([t, n]) => (
                <button key={t} type="button" aria-pressed={tags.includes(t)} onClick={() => toggle(t)}
                  className={"rounded-full border px-2 py-0.5 font-mono text-[9.5px] " + (tags.includes(t) ? "border-violet-400 bg-violet-400 text-ink" : "border-line text-slate-400 hover:text-violet-200")}>{t} {n}</button>
              ))}
              {tags.length > 0 && <button type="button" onClick={() => setTags([])} className="px-1 font-mono text-[9.5px] text-slate-500 underline">clear</button>}
            </div>
          )}

          <div className="mt-3 grid gap-2.5 lg:grid-cols-2" data-intel-list="">
            {shown.map((s) => <Card key={s.id + s.kind} s={s} />)}
          </div>
          {visible.length === 0 && (
            <p className="mt-3 font-mono text-[11px] text-slate-500">
              No signals match this filter{!showAll && all.length > 0 ? " in the latest digests." : "."}
              {!showAll && all.length > 0 && <button type="button" onClick={() => { setShowAll(true); setTags([]); }} className="ml-1 text-amber-300 underline">Show all X intel ({all.length})</button>}
            </p>
          )}
          {visible.length > 6 && <button type="button" onClick={() => setMore((x) => !x)} className="mt-2 font-mono text-[10.5px] text-slate-300 underline">{more ? "Show fewer" : "Show all " + visible.length + " signals"}</button>}

          {showLegacy && (
            <div className="mt-3 space-y-2" data-intel-legacy="">
              <div className="font-mono text-[10px] uppercase tracking-wider text-slate-500">Earlier-format digests</div>
              {d.legacy.map((l) => (
                <details key={l.id} className="rounded-xl border border-line px-3 py-2" style={{ background: "#0D1424" }}>
                  <summary className="cursor-pointer text-[12px] font-semibold text-slate-200">{l.title} <span className="font-mono text-[9.5px] font-normal text-slate-500">{stamp(l.receivedAt)}</span></summary>
                  <div className="mt-2"><MiniMarkdown text={l.body} /></div>
                </details>
              ))}
            </div>
          )}
        </>
      )}
      <p className="mt-3 border-t border-line pt-2 font-mono text-[9.5px] leading-snug text-slate-600">
        Social-media summaries read from your own Supabase table (read-only, public anon key). They are context only: never used in any gauge score, balance sheet, valuation or chart on this site, and not investment advice.
      </p>
    </section>
  );
}
