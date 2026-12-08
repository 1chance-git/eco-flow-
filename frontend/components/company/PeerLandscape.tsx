"use client";

import { useState } from "react";
import { AWAITING_DATA, COHORT_SUBLABEL, PROVENANCE, compareTickers, fmtPct, memberShares, segments, type PeersState, type Segment } from "@/lib/peerView";

const SHADES = ["#22d3ee", "#a78bfa", "#34d399", "#fbbf24", "#f472b6", "#60a5fa", "#fb923c", "#94a3b8", "#cbd5e1"];

function Bar({ label, segs, kind }: { label: string; segs: Segment[]; kind: string }) {
  return (
    <div data-peer-bar={kind}>
      <div className="mb-0.5 font-mono text-[10px] uppercase tracking-wider text-slate-400">{label}</div>
      {segs.length === 0 ? (
        <p className="font-mono text-[10.5px] text-slate-500">{AWAITING_DATA}</p>
      ) : (
        <div className="flex h-5 w-full overflow-hidden rounded-md border border-line" role="img" aria-label={segs.map((s) => `${s.ticker} ${s.pct.toFixed(1)}%`).join(", ")}>
          {segs.map((s, i) => (
            <div key={s.ticker} title={`${s.ticker} ${s.pct.toFixed(1)}%`} style={{ width: `${s.pct}%`, background: SHADES[i % SHADES.length], opacity: s.self ? 1 : 0.55 }}
              className={`flex items-center justify-center overflow-hidden font-mono text-[9px] text-slate-950 ${s.self ? "ring-1 ring-inset ring-white" : ""}`}>
              {s.pct >= 9 ? s.ticker : ""}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const ROWS: { key: string; label: string; get: (p: PeersState, t: string) => string }[] = [
  { key: "rev-share", label: "Cohort revenue share", get: (p, t) => fmtPct(memberShares(p.entry, p.metrics, t).revenue_pct) },
  { key: "fcf-share", label: "Cohort FCF share", get: (p, t) => fmtPct(memberShares(p.entry, p.metrics, t).fcf_pct) },
  { key: "op-margin", label: "Operating margin", get: (p, t) => fmtPct(p.metrics?.[t]?.operating_margin_pct) },
  { key: "fcf-yield", label: "FCF / EV", get: (p, t) => fmtPct(p.metrics?.[t]?.fcf_yield_ev_pct) },
  { key: "oe-yield", label: "Owner-earnings yield (OE / EV)", get: (p, t) => fmtPct(p.metrics?.[t]?.oe_yield_ev_pct) },
  { key: "roic", label: "ROIC", get: (p, t) => fmtPct(p.metrics?.[t]?.roic_pct) },
];

/** Competitor strip additions: cohort revenue vs FCF capture bar, SEC SIC peer pills, and the side-by-side peer table. Every figure comes from the verified XBRL pipeline or reads "Awaiting Data". */
export function PeerLandscape({ ticker, peers, onTicker }: { ticker: string; peers: PeersState; onTicker: (t: string) => void }) {
  const [open, setOpen] = useState(false);
  const T = ticker.toUpperCase();
  if (!peers.loaded) return <p data-peer-loading="" className="font-mono text-[10.5px] text-slate-500">Loading SEC SIC peer cohort…</p>;
  const e = peers.entry;
  if (!e) return <p data-peer-none="" className="font-mono text-[10.5px] text-slate-500">SEC SIC peer cohort: {AWAITING_DATA} (this company is not in the tracked peer graph yet).</p>;
  const rev = segments(e, peers.metrics, "revenue", T);
  const fcf = segments(e, peers.metrics, "fcf", T);
  const compare = compareTickers(e, T);
  const pill = "rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] hover:border-violet-300 hover:text-violet-200";
  return (
    <div className="min-w-0 space-y-3" data-peer-landscape="">
      <div className="space-y-2 rounded-xl border border-line px-3 py-2.5" style={{ background: "#0A101D" }}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full border border-emerald-700/60 bg-emerald-950/30 px-2 py-0.5 font-mono text-[9px] tracking-wider text-emerald-200">{PROVENANCE.cohort}</span>
          {e.cohort_label && <span className="font-mono text-[10px] text-slate-400">{e.cohort_label}</span>}
        </div>
        <Bar label="Revenue share (TTM)" segs={rev} kind="revenue" />
        <Bar label="FCF capture share (TTM)" segs={fcf} kind="fcf" />
        <p className="font-mono text-[9.5px] text-slate-500">{COHORT_SUBLABEL}. Negative FCF counts as zero capture.</p>
      </div>

      <div className="space-y-1.5" data-peer-tier="sic">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full border border-cyan-700/60 bg-cyan-950/30 px-2 py-0.5 font-mono text-[9px] tracking-wider text-cyan-200">{PROVENANCE.sic}</span>
          <span className="font-mono text-[10px] text-slate-500">{e.sic ? `SIC ${e.sic}${e.sic_description ? ` · ${e.sic_description}` : ""}` : "SIC code unavailable"}</span>
        </div>
        {e.sic_peers.length === 0 ? (
          <p className="font-mono text-[10.5px] text-slate-500">No tracked SIC peers with positive TTM revenue.</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {e.sic_peers.map((p) => (
              <button key={p.ticker} type="button" data-peer-pill={p.ticker} title={`Open ${p.ticker} Micro-Radar`} onClick={() => onTicker(p.ticker)}
                className={`${pill} border-slate-500 bg-slate-800/70 text-slate-100`}>
                {p.ticker} <span className="text-cyan-300">· {fmtPct(p.revenue_share_pct)} ↗</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {compare.length > 1 && (
        <div>
          <button type="button" data-peer-compare-toggle="" aria-expanded={open} onClick={() => setOpen((o) => !o)}
            className="rounded-lg border border-slate-600 px-3 py-1 font-mono text-[11px] text-slate-200 hover:border-violet-300">
            [ Compare Peers Side-by-Side ] {open ? "▾" : "▸"}
          </button>
          {open && (
            <div className="mt-2 overflow-x-auto rounded-xl border border-line" data-peer-compare="">
              <table className="w-full min-w-[520px] border-collapse font-mono text-[11px]">
                <thead>
                  <tr className="text-left text-slate-400">
                    <th className="px-2 py-1.5 font-normal">Metric</th>
                    {compare.map((t) => <th key={t} className={`px-2 py-1.5 ${t === T ? "text-violet-200" : "text-slate-200"}`}>{t}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {ROWS.map((r) => (
                    <tr key={r.key} data-peer-row={r.key} className="border-t border-line">
                      <td className="px-2 py-1.5 text-slate-400">{r.label}</td>
                      {compare.map((t) => <td key={t} className={`px-2 py-1.5 ${t === T ? "text-violet-100" : "text-slate-200"}`}>{r.get(peers, t)}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
