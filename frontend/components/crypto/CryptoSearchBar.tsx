"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { ApiError, STARTERS, browserDeps, rememberHint, searchAssets, type CoinHit } from "@/lib/cryptoSearch";

/** Universal crypto asset & protocol search: CoinGecko /search from the browser, 350 ms debounce, cached 5 min, 429-aware. */
export function CryptoSearchBar({ selectedId, selectedLabel, onSelect }: { selectedId: string | null; selectedLabel: string | null; onSelect: (id: string) => void }) {
  const deps = useMemo(() => (typeof window === "undefined" ? null : browserDeps()), []);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [hits, setHits] = useState<CoinHit[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [via, setVia] = useState<"coingecko" | "coinpaprika">("coingecko");
  const wrap = useRef<HTMLDivElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 1 || !deps) { setHits([]); setErr(null); setBusy(false); return; }
    const my = ++seq.current;
    setBusy(true);
    const timer = setTimeout(async () => {
      try {
        const r = await searchAssets(term, deps);
        if (my !== seq.current) return;
        setHits(r.hits); setVia(r.source); setErr(null); setHi(0);
      } catch (e) {
        if (my !== seq.current) return;
        setHits([]);
        setErr(e instanceof ApiError && e.rateLimited ? "Both CoinGecko and CoinPaprika are rate limited — wait a minute, or pick a quick-select asset" : "Search unavailable right now (CoinGecko and CoinPaprika did not respond)");
      } finally { if (my === seq.current) setBusy(false); }
    }, 350);
    return () => clearTimeout(timer);
  }, [q, deps]);

  useEffect(() => {
    const close = (e: MouseEvent) => wrap.current && !wrap.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  const choose = (id: string) => { const h = hits.find((x) => x.id === id); if (h && deps) rememberHint(deps, id, { name: h.name, symbol: h.symbol }); onSelect(id); setQ(""); setOpen(false); setHits([]); };

  return (
    <div className="space-y-2.5" data-crypto-search>
      <div ref={wrap} className="relative">
        <form role="search" onSubmit={(e) => { e.preventDefault(); const pick = hits[hi]; if (pick) choose(pick.id); }}
          className="glass flex items-center gap-2 rounded-full px-4 py-2">
          <span aria-hidden className="shrink-0 font-mono text-[13px] font-semibold text-amber-300">Q</span>
          <input
            value={q}
            onChange={(e) => { setQ(e.target.value); setOpen(true); }}
            onFocus={() => setOpen(true)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(hits.length - 1, h + 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
              if (e.key === "Escape") setOpen(false);
            }}
            placeholder={selectedLabel ? `Showing ${selectedLabel} · search another asset or protocol` : "Search any crypto asset or protocol — e.g. BTC, ETH, SOL, AAVE, UNI, HYPE..."}
            aria-label="Search any crypto asset or protocol"
            role="combobox" aria-expanded={open && hits.length > 0} aria-controls="crypto-results" aria-autocomplete="list"
            autoComplete="off" spellCheck={false}
            className="min-w-0 flex-1 bg-transparent font-mono text-[14px] text-slate-100 placeholder:text-slate-500 focus:outline-none"
          />
          {busy && <span className="shrink-0 font-mono text-[10px] text-slate-500">searching…</span>}
          <button type="submit" className="shrink-0 rounded-full bg-amber-400 px-3 py-1 font-mono text-[11px] font-semibold text-ink">Go</button>
        </form>
        {open && q.trim() && (hits.length > 0 || err || (!busy && hits.length === 0)) && (
          <ul id="crypto-results" role="listbox" className="glass absolute inset-x-0 top-full z-30 mt-1.5 overflow-hidden rounded-2xl p-1" style={{ background: "rgba(10,16,30,0.97)" }}>
            {!err && via === "coinpaprika" && hits.length > 0 && <li className="px-3 py-1.5 font-mono text-[10px] text-amber-300">CoinGecko is rate limited — results from CoinPaprika</li>}
            {err && <li className="px-3 py-2 font-mono text-[11px] text-amber-300">{err}</li>}
            {!err && !busy && hits.length === 0 && <li className="px-3 py-2 font-mono text-[11px] text-slate-500">No matching asset</li>}
            {hits.map((r, i) => (
              <li key={r.id} role="option" aria-selected={i === hi}>
                <button type="button" onMouseEnter={() => setHi(i)} onClick={() => choose(r.id)}
                  className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left ${i === hi ? "bg-white/[0.06]" : ""}`}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {r.thumb ? <img src={r.thumb} alt="" width={20} height={20} loading="lazy" className="h-5 w-5 shrink-0 rounded-full" /> : <span className="h-5 w-5 shrink-0 rounded-full bg-slate-700" />}
                  <span className="min-w-0 flex-1 truncate text-[12.5px] text-slate-200">{r.name}</span>
                  <span className="w-16 shrink-0 font-mono text-[11.5px] font-semibold text-amber-200">{r.symbol}</span>
                  <span className="w-12 shrink-0 text-right font-mono text-[10.5px] text-slate-500">{r.rank ? `#${r.rank}` : "—"}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Quick select">
        {STARTERS.map((s) => (
          <button key={s.id} type="button" onClick={() => choose(s.id)} aria-pressed={selectedId === s.id}
            className={`rounded-full border px-3 py-1 font-mono text-[11px] transition-colors ${selectedId === s.id ? "border-amber-400 bg-amber-400 text-ink" : "border-line text-slate-300 hover:border-amber-400/60 hover:text-amber-200"}`}>
            {s.symbol}
          </button>
        ))}
      </div>
    </div>
  );
}
