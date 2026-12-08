"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import {
  allSignals, BADGE, type Digest, DOMAIN_FILTERS, type DomainId, emptyDigest, filterByDomain, filterSignals, type KindFilter, LAYER_LABELS, loadDigest,
  type Signal, tagCounts,
} from "@/lib/supabaseGrok";

// Strictly isolated: social-media intelligence is context only. Nothing here feeds a gauge, balance sheet, valuation or any accounting number.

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

/** True from 1024px up: cards are expanded by default there and collapsed on phones. */
function useDesktop(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const sync = () => setOn(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return on;
}

const ago = (h: number | null) => (h === null ? "" : h < 1 ? "just now" : h < 48 ? Math.round(h) + " h ago" : Math.round(h / 24) + " d ago");
const stamp = (iso: string | null) => (iso ? iso.slice(0, 16).replace("T", " ") + " UTC" : "—");
/** The nightly run is scheduled in Pacific time, so show the last sync there too. */
export function stampPT(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(iso));
  } catch { return stamp(iso); }
}
const HANDLE = /^@[A-Za-z0-9_]{1,15}$/;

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
  return <div className="space-y-1.5 text-[12px] leading-snug text-slate-300">{out}</div>;
}

/** Clickable @handle: opens the account on X in a new tab. Handles are regex-validated before they become a URL. */
function HandlePill({ h }: { h: string }) {
  if (!HANDLE.test(h)) return <span className="rounded-full border border-violet-500/40 px-2 font-mono text-[10px] text-violet-200">{h}</span>;
  return (
    <a href={"https://x.com/" + h.slice(1)} target="_blank" rel="noopener noreferrer" data-intel-handle={h}
      className="rounded-full border border-violet-500/40 bg-violet-950/30 px-2 py-px font-mono text-[10px] text-violet-200 hover:border-violet-300 hover:text-white">{h}</a>
  );
}

function Card({ s, desktop }: { s: Signal; desktop: boolean }) {
  const [manual, setManual] = useState<boolean | null>(null);
  const open = manual ?? desktop;               // expanded by default on desktop, collapsed on mobile; the reader's tap wins
  const fox = s.kind === "fox";
  const accent = fox ? "#F59E0B" : "#22D3EE";
  const labels = LAYER_LABELS[s.kind];
  const layers = [s.layers.l1, s.layers.l2, s.layers.l3, s.layers.l4];
  const preview = s.layers.l1 ?? (s.freeform ? s.freeform.replace(/\*\*|__/g, "").split("\n").find((x) => x.trim()) ?? null : null);
  return (
    <article data-intel-card={s.kind} className="min-w-0 rounded-xl border border-line" style={{ background: "#0D1424", borderLeft: "3px solid " + accent }}>
      <button type="button" aria-expanded={open} onClick={() => setManual(!open)} className="block w-full px-3 py-2.5 text-left">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded-full px-2 py-px font-mono text-[9px] font-bold tracking-wider text-ink" style={{ background: fox ? "linear-gradient(90deg,#F59E0B,#A78BFA)" : "linear-gradient(90deg,#22D3EE,#34D399)" }}>{fox ? "FOX" : "HEDGEHOG"}</span>
          <span className="rounded-full border border-line px-2 font-mono text-[9.5px] text-slate-300">{s.domain}</span>
          <span className="ml-auto font-mono text-[10px] text-slate-500" aria-hidden>{open ? "▾" : "▸"}</span>
        </div>
        <h4 className="mt-1.5 text-[13.5px] font-semibold leading-snug text-slate-100 [overflow-wrap:anywhere]">{s.headline}</h4>
        {!open && preview && <p className="mt-1 line-clamp-2 text-[11.5px] leading-snug text-slate-400 [overflow-wrap:anywhere]">{preview}</p>}
      </button>
      {s.handles.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 px-3 pb-2" aria-label="Cited X accounts">
          <span className="font-mono text-[9.5px] text-slate-500">via</span>
          {s.handles.map((h) => <HandlePill key={h} h={h} />)}
        </div>
      )}
      <div className={"grid transition-[grid-template-rows] duration-200 ease-out " + (open ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}>
        <div className="overflow-hidden">
          <div className="space-y-2.5 border-t border-line px-3 pb-3 pt-2.5" data-intel-layers={open ? "open" : "closed"}>
            {s.freeform ? <MiniMarkdown text={s.freeform} /> : layers.map((t, i) => (
              <div key={i}>
                <div className="font-mono text-[9.5px] uppercase tracking-wider" style={{ color: accent }}>{labels[i]}</div>
                <p className="mt-0.5 whitespace-pre-line text-[12px] leading-snug text-slate-300 [overflow-wrap:anywhere]">{t ?? <span className="text-slate-600">Not provided in this digest</span>}</p>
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

function Column({ title, note, accent, signals, desktop }: { title: string; note: string; accent: string; signals: Signal[]; desktop: boolean }) {
  return (
    <div className="min-w-0 space-y-2.5" data-intel-column={title}>
      <div className="flex items-baseline gap-2 border-b border-line pb-1.5">
        <h3 className="text-[13px] font-semibold" style={{ color: accent }}>{title}</h3>
        <span className="font-mono text-[10px] text-slate-500">{signals.length} {signals.length === 1 ? "signal" : "signals"} · {note}</span>
      </div>
      {signals.length === 0 ? <p className="font-mono text-[10.5px] text-slate-600">No matching signals.</p> : signals.map((s) => <Card key={s.id + s.kind} s={s} desktop={desktop} />)}
    </div>
  );
}

/** #/intel: the nightly Fox & Hedgehog X-exclusive intelligence from Supabase, unofficial and fully isolated from every number on the radar. */
export function IntelBriefingRoom() {
  const { d, busy, refresh } = useDigest();
  const desktop = useDesktop();
  const [kind, setKind] = useState<KindFilter>("all");
  const [domain, setDomain] = useState<DomainId>("all");
  const [tags, setTags] = useState<string[]>([]);

  const all = useMemo(() => (d ? allSignals(d) : []), [d]);
  const byKind = useMemo(() => filterSignals(all, kind, []), [all, kind]);
  const byDomain = useMemo(() => filterByDomain(byKind, domain), [byKind, domain]);
  const visible = useMemo(() => (tags.length ? filterSignals(byDomain, "all", tags) : byDomain), [byDomain, tags]);
  const chips = useMemo(() => tagCounts(byDomain), [byDomain]);
  const domainCount = useMemo(() => Object.fromEntries(DOMAIN_FILTERS.map((f) => [f.id, filterByDomain(byKind, f.id).length])) as Record<DomainId, number>, [byKind]);
  const fox = visible.filter((s) => s.kind === "fox");
  const hedge = visible.filter((s) => s.kind === "hedgehog");
  const showLegacy = !!d && d.legacy.length > 0 && kind === "all" && domain === "all" && tags.length === 0;
  const empty = !d || d.status === "awaiting" || d.status === "unconfigured" || d.status === "blocked" || d.status === "error";
  const toggle = (t: string) => setTags((x) => (x.includes(t) ? x.filter((y) => y !== t) : [...x, t]));

  return (
    <section aria-label="Fox and Hedgehog X intelligence" data-intel-panel="intel" className="min-w-0 space-y-3">
      {/* header strip */}
      <div className="rounded-2xl border border-line p-3.5 sm:p-4" style={{ background: "#0D1424" }}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold text-slate-50">Fox &amp; Hedgehog — 9 PM X-Exclusive Intelligence</h2>
            <p className="font-mono text-[10px] text-slate-500">The Fox: X-only global regime &amp; cross-system scout · The Hedgehog: X-only deep plumbing &amp; cash-flow forensics</p>
          </div>
          <button type="button" onClick={() => void refresh()} disabled={busy} className="shrink-0 rounded-full border border-line px-3 py-1 font-mono text-[10.5px] text-slate-300 hover:text-amber-200 disabled:opacity-50">{busy ? "Refreshing…" : "[ Refresh ]"}</button>
        </div>
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5" data-intel-strip="">
          <span data-intel-badge="" className="rounded-full border border-amber-700/60 bg-amber-950/30 px-2.5 py-0.5 font-mono text-[9.5px] text-amber-300">{BADGE}</span>
          {d?.status === "ok" && <span data-intel-status="live" className="rounded-full border border-emerald-700/60 bg-emerald-950/40 px-2 font-mono text-[9.5px] text-emerald-300">SUPABASE LIVE</span>}
          {d?.status === "stale" && <span data-intel-stale="" className="rounded-full border border-rose-700/60 bg-rose-950/30 px-2 font-mono text-[9.5px] text-rose-300">STALE · {ago(d.ageHours)}</span>}
          {d && (d.status === "blocked" || d.status === "error" || d.status === "unconfigured") && <span className="rounded-full border border-slate-600 px-2 font-mono text-[9.5px] text-slate-300">SUPABASE OFFLINE</span>}
          <span className="rounded-full border border-line px-2 font-mono text-[9.5px] text-slate-300">9:37 PM PT Daily Automation</span>
          {d && d.receivedAt && <span data-intel-sync="" className="font-mono text-[10px] text-slate-400">Last sync {stampPT(d.receivedAt)} · {ago(d.ageHours)}</span>}
        </div>
      </div>

      {(!d || empty) && (
        <div data-intel-awaiting="" className="rounded-2xl border border-dashed border-slate-600 px-4 py-4">
          <span className="rounded-full border border-dashed border-slate-500 px-2.5 py-0.5 font-mono text-[10.5px] text-slate-300">{d ? "Awaiting 9 PM Supabase Digest" : "Loading digest…"}</span>
          {d && <p className="mt-1.5 font-mono text-[10.5px] text-slate-500">{d.reason}</p>}
        </div>
      )}

      {d && !empty && (
        <>
          {d.status === "stale" && <p className="font-mono text-[10.5px] text-rose-300">{d.reason} Showing the last digest received; tonight&apos;s has not arrived.</p>}

          {/* filter bar */}
          <div className="space-y-2 rounded-2xl border border-line p-3" style={{ background: "#0D1424" }}>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Signal type">
              {([["all", "All Signals"], ["fox", "The Fox (Regime Scout)"], ["hedgehog", "The Hedgehog (Plumbing Forensics)"]] as [KindFilter, string][]).map(([k, label]) => (
                <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}
                  className={"rounded-full border px-3 py-1 font-mono text-[10.5px] " + (kind === k ? "border-amber-400 bg-amber-400 text-ink" : "border-line text-slate-300 hover:text-amber-200")}>{label}</button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Domain">
              {DOMAIN_FILTERS.map((f) => (
                <button key={f.id} type="button" aria-pressed={domain === f.id} onClick={() => { setDomain(f.id); setTags([]); }}
                  className={"rounded-full border px-2.5 py-0.5 font-mono text-[10px] " + (domain === f.id ? "border-cyan-400 bg-cyan-400 text-ink" : "border-line text-slate-300 hover:text-cyan-200")}>
                  {f.label} <span className={domain === f.id ? "text-ink/70" : "text-slate-500"}>{domainCount[f.id]}</span>
                </button>
              ))}
            </div>
            {chips.length > 0 && (
              <div className="flex flex-wrap items-center gap-1" aria-label="Tags">
                {chips.map(([t, n]) => (
                  <button key={t} type="button" aria-pressed={tags.includes(t)} onClick={() => toggle(t)}
                    className={"rounded-full border px-2 py-0.5 font-mono text-[9.5px] " + (tags.includes(t) ? "border-violet-400 bg-violet-400 text-ink" : "border-line text-slate-400 hover:text-violet-200")}>{t} {n}</button>
                ))}
                {tags.length > 0 && <button type="button" onClick={() => setTags([])} className="px-1 font-mono text-[9.5px] text-slate-500 underline">clear</button>}
              </div>
            )}
          </div>

          {/* briefing: Fox | Hedgehog side by side on desktop, stacked on phones */}
          <div className={"grid gap-4 " + (kind === "all" ? "lg:grid-cols-2" : "")} data-intel-list="">
            {(kind === "all" || kind === "fox") && <Column title="The Fox" note="regime scout" accent="#F59E0B" signals={fox} desktop={desktop} />}
            {(kind === "all" || kind === "hedgehog") && <Column title="The Hedgehog" note="plumbing forensics" accent="#22D3EE" signals={hedge} desktop={desktop} />}
          </div>
          {visible.length === 0 && (
            <p className="font-mono text-[11px] text-slate-500">
              No signals match this filter.
              <button type="button" onClick={() => { setKind("all"); setDomain("all"); setTags([]); }} className="ml-1 text-amber-300 underline">Show all X intel ({all.length})</button>
            </p>
          )}

          {showLegacy && (
            <div className="space-y-2" data-intel-legacy="">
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
      <p className="border-t border-line pt-2 font-mono text-[9.5px] leading-snug text-slate-600">
        Social-media summaries read from your own Supabase table (read-only, public anon key). They are context only: never used in any gauge score, balance sheet, valuation or chart on this site, and not investment advice.
      </p>
    </section>
  );
}
