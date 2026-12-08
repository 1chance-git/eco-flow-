"use client";

import { useState } from "react";
import { PeerLandscape } from "./PeerLandscape";
import type { PeersState } from "@/lib/peerView";

import {
  AWAITING_LABEL, type BulletSection, type Cite, competitorTarget, edgarFilingsUrl, type FBullet, type FilingQualitative, filingBadge, type FilingState, isAwaiting,
  NOT_BROKEN_OUT, safeSecUrl, sectionsFound, type StructuredSection, subsectionsFilled, type TableSection, tabTitles,
} from "@/lib/filing";

// Everything on this panel is copied from the company's own SEC annual report (10-K, or 20-F for foreign filers). It states what the filing
// says and where it says it; it never rates, targets or recommends.

const citeText = (c: Cite) => `${c.section} · ${c.form} · filed ${c.filed}`;

function AwaitingPill({ reason }: { reason?: string }) {
  return (
    <div data-filing-awaiting="" className="rounded-xl border border-dashed border-slate-600 px-3 py-2.5">
      <span className="rounded-full border border-dashed border-slate-500 px-2.5 py-0.5 font-mono text-[10.5px] text-slate-300">{AWAITING_LABEL}</span>
      {reason && <p className="mt-1.5 font-mono text-[10px] leading-snug text-slate-500">{reason}</p>}
    </div>
  );
}

function Bullets({ items }: { items: FBullet[] }) {
  return (
    <ul className="space-y-2.5">
      {items.map((b, i) => (
        <li key={i} data-filing-bullet="" className="min-w-0 rounded-lg border border-line px-3 py-2" style={{ background: "#0A101D" }}>
          <span className="inline-block rounded-full border border-line px-2 font-mono text-[9px] uppercase tracking-wider text-cyan-300/90">{b.label}</span>
          <p className="mt-1 text-[12px] leading-snug text-slate-200 [overflow-wrap:anywhere]">{b.text}</p>
          {b.support && <p className="mt-1 text-[11px] leading-snug text-slate-400 [overflow-wrap:anywhere]">{b.support}</p>}
          <p className="mt-1.5 font-mono text-[9px] text-slate-500" data-filing-cite="">{citeText(b.cite)}</p>
        </li>
      ))}
    </ul>
  );
}

function BulletBlock({ sec }: { sec: BulletSection | undefined }) {
  if (isAwaiting(sec) || !sec?.bullets?.length) return <AwaitingPill reason={sec?.reason} />;
  return <Bullets items={sec.bullets} />;
}

/** Item 1 / MD&A as four inset sub-cards: a crisp category header and a few verbatim, cited bullets each (2 columns on desktop, 1 on phones). */
function SubCards({ sec, group }: { sec: StructuredSection | undefined; group: string }) {
  if (isAwaiting(sec) || !sec?.subsections?.length) return <AwaitingPill reason={sec?.reason} />;
  return (
    <div className="grid gap-3 md:grid-cols-2" data-filing-subgrid={group}>
      {sec.subsections.map((sub) => (
        <article key={sub.id} data-filing-sub={sub.id} data-filing-sub-status={sub.status} className="min-w-0 rounded-xl border border-line p-3" style={{ background: "#090E1A" }}>
          <h5 className="font-mono text-[10.5px] font-semibold uppercase tracking-wider text-cyan-300">{sub.title}</h5>
          {sub.bullets.length === 0 ? (
            <p data-filing-notbroken="" className="mt-2 rounded-lg border border-dashed border-slate-700 px-2.5 py-2 font-mono text-[10.5px] text-slate-500">{sub.label ?? NOT_BROKEN_OUT}</p>
          ) : (
            <ul className="mt-2 space-y-2.5">
              {sub.bullets.map((b, i) => (
                <li key={i} data-filing-bullet="" className="min-w-0 border-l-2 border-slate-700 pl-2.5">
                  <p className="text-[12px] leading-snug text-slate-200 [overflow-wrap:anywhere]">{b.text}</p>
                  <p className="mt-1 font-mono text-[9px] text-slate-500 [overflow-wrap:anywhere]" data-filing-cite="">{citeText(b.cite)}</p>
                </li>
              ))}
            </ul>
          )}
        </article>
      ))}
    </div>
  );
}

function Schedule({ title, sec }: { title: string; sec: TableSection | undefined }) {
  return (
    <div className="min-w-0 space-y-1.5" data-filing-table={title}>
      <h5 className="font-mono text-[10px] uppercase tracking-wider text-slate-400">{title}</h5>
      {isAwaiting(sec) || (!sec?.rows?.length && !sec?.bullets?.length) ? (
        <AwaitingPill reason={sec?.reason} />
      ) : (
        <>
          {sec!.rows && sec!.rows.length > 0 && (
            <div className="overflow-x-auto rounded-lg border border-line" style={{ background: "#0A101D" }}>
              <table className="w-full min-w-[260px] border-collapse font-mono text-[10.5px]">
                {sec!.columns && sec!.columns.length > 0 && (
                  <thead>
                    <tr className="border-b border-line text-slate-400">
                      {sec!.columns.map((c, i) => <th key={i} className={"px-2 py-1 font-normal " + (i === 0 ? "text-left" : "text-right")}>{c}</th>)}
                    </tr>
                  </thead>
                )}
                <tbody>
                  {sec!.rows!.map((r, i) => (
                    <tr key={i} className="border-b border-line/40 last:border-0">
                      <td className="max-w-[16rem] px-2 py-1 text-left text-slate-200 [overflow-wrap:anywhere]">{r.label}</td>
                      {r.values.map((v, j) => <td key={j} className="whitespace-nowrap px-2 py-1 text-right text-slate-100">{v}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {sec!.bullets && sec!.bullets.length > 0 && <Bullets items={sec!.bullets} />}
          <p className="font-mono text-[9px] text-slate-500" data-filing-cite="">
            {sec!.unit ? `Amounts ${sec!.unit} · ` : ""}{sec!.cite ? citeText(sec!.cite) : ""}
          </p>
        </>
      )}
    </div>
  );
}

function Accordion({ id, title, open, onToggle, status, children }: { id: string; title: string; open: boolean; onToggle: () => void; status: "ok" | "awaiting"; children: React.ReactNode }) {
  return (
    <section className="min-w-0 rounded-xl border border-line" style={{ background: "#0D1424" }} data-filing-section={id}>
      <button type="button" aria-expanded={open} aria-controls={"filing-" + id} onClick={onToggle} className="flex w-full items-center gap-2 px-3 py-2.5 text-left">
        <span className="font-mono text-[11px] text-slate-100">[ {title} ]</span>
        {status === "awaiting" && <span className="rounded-full border border-dashed border-slate-600 px-1.5 font-mono text-[8.5px] text-slate-500">awaiting</span>}
        <span aria-hidden className="ml-auto font-mono text-[10px] text-slate-500">{open ? "▾" : "▸"}</span>
      </button>
      {open && <div id={"filing-" + id} className="space-y-3 border-t border-line px-3 pb-3 pt-3">{children}</div>}
    </section>
  );
}

function Competitors({ d, ticker, onTicker }: { d: FilingQualitative; ticker: string; onTicker: (t: string) => void }) {
  const c = d.competitors;
  return (
    <div className="min-w-0 space-y-2" data-filing-competitors="">
      <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-wider text-slate-400"><span className="rounded-full border border-violet-700/60 bg-violet-950/30 px-2 py-0.5 text-[9px] tracking-wider text-violet-200">NAMED IN FILING</span>Named competitors · {c?.cite ? c.cite.section : d.filing?.form === "20-F" ? "Item 4 — Competition" : "Item 1 — Competition"}</div>
      {isAwaiting(c) && <AwaitingPill reason={c?.reason} />}
      {c?.status === "none" && (
        <div className="rounded-xl border border-line px-3 py-2" style={{ background: "#0A101D" }}>
          <p className="font-mono text-[10.5px] text-slate-300">{c.label}</p>
          {c.note && <p className="mt-1 text-[11.5px] leading-snug text-slate-400 [overflow-wrap:anywhere]">“{c.note}”</p>}
          {c.cite && <p className="mt-1 font-mono text-[9px] text-slate-500">{citeText(c.cite)}</p>}
        </div>
      )}
      {c?.status === "ok" && c.items && (
        <>
          <div className="flex flex-wrap gap-1.5">
            {c.items.map((x) => {
              const to = competitorTarget(x, ticker);
              return to ? (
                <button key={x.name} type="button" data-competitor-link={to} title={`${x.name}: open ${to} Micro-Radar`} onClick={() => onTicker(to)}
                  className="rounded-full border border-slate-500 bg-slate-800/70 px-2.5 py-0.5 font-mono text-[10.5px] text-slate-100 hover:border-violet-300 hover:text-violet-200">
                  {x.name} <span className="text-violet-300">· {to} ↗</span>
                </button>
              ) : (
                <span key={x.name} data-competitor-plain="" className="rounded-full border border-dashed border-slate-600 px-2.5 py-0.5 font-mono text-[10.5px] text-slate-300">{x.name}</span>
              );
            })}
          </div>
          <details className="font-mono text-[10px] text-slate-500">
            <summary className="cursor-pointer select-none hover:text-slate-300">Where the filing says it</summary>
            <ul className="mt-1.5 space-y-1.5">
              {c.items.map((x) => <li key={x.name} className="[overflow-wrap:anywhere]"><span className="text-slate-300">{x.name}</span> — “{x.evidence}” <span className="text-slate-600">({citeText(x.cite)})</span></li>)}
            </ul>
          </details>
          <p className="font-mono text-[9.5px] text-slate-500">Names are those printed in the filing. A linked chip opens that company&apos;s own Micro-Radar; a dashed chip has no SEC ticker match.</p>
        </>
      )}
    </div>
  );
}

/** 10-K / 20-F Filing X-Ray: the latest annual report's business, competition, MD&A drivers, footnote schedules and first-listed risks, each with its citation. */
export function FilingXRay({ ticker, state, peers, onTicker }: { ticker: string; state: FilingState | null; peers: PeersState; onTicker: (t: string) => void }) {
  const [open, setOpen] = useState<Record<string, boolean>>({ business: true });
  const toggle = (k: string) => setOpen((o) => ({ ...o, [k]: !o[k] }));
  const d = state?.status === "ready" ? state.data : null;
  const url = safeSecUrl(d?.filing?.index_url) ?? safeSecUrl(d?.filing?.url);
  const t = tabTitles(d?.filing?.form);
  const fn = d?.footnotes;

  return (
    <section aria-label="10-K / 20-F filing X-ray" data-filing-xray={state?.status ?? "none"} className="min-w-0 rounded-2xl border border-line p-3.5 sm:p-4" style={{ background: "#0B1220" }}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-[14px] font-semibold text-slate-50">10-K / 20-F Filing X-Ray <span className="font-normal text-slate-400">(Item 1 · MD&amp;A · Footnotes · Competition)</span></h3>
          <p className="font-mono text-[10px] text-slate-500">Copied from the company&apos;s own SEC annual report, with section citations · no ratings, targets or recommendations</p>
        </div>
        {d?.filing && (
          url ? (
            <a data-filing-badge="" href={url} target="_blank" rel="noopener noreferrer" className="shrink-0 rounded-full border border-cyan-700/60 bg-cyan-950/30 px-2.5 py-0.5 font-mono text-[10px] text-cyan-200 hover:border-cyan-300">
              {filingBadge(d.filing)} ↗
            </a>
          ) : (
            <span data-filing-badge="" className="shrink-0 rounded-full border border-cyan-700/60 px-2.5 py-0.5 font-mono text-[10px] text-cyan-200">{filingBadge(d.filing)}</span>
          )
        )}
      </div>

      {(!state || state.status === "loading") && (
        <p data-filing-loading="" className="mt-3 font-mono text-[11px] text-slate-400">Reading the latest 10-K / 20-F from SEC EDGAR…</p>
      )}
      {state?.status === "error" && (
        <div className="mt-3"><AwaitingPill reason={`The filing could not be read (${state.detail}).`} /></div>
      )}
      {state?.status === "snapshot-only" && (
        <div className="mt-3 space-y-1.5" data-filing-snapshot-only="">
          <AwaitingPill reason={`This public page carries ${state.count} pre-parsed filings (large US and foreign companies); ${state.ticker} is not among them yet. The local app parses any ticker's latest 10-K / 20-F on demand.`} />
          <a href={edgarFilingsUrl(state.cik)} target="_blank" rel="noopener noreferrer" className="inline-block font-mono text-[10.5px] text-cyan-300 underline">Open {state.ticker}&apos;s filings on SEC EDGAR ↗</a>
        </div>
      )}
      {d && d.status !== "ok" && <div className="mt-3"><AwaitingPill reason={d.reason ?? "No 10-K or 20-F could be read for this company."} /></div>}

      {d && d.status === "ok" && (
        <div className="mt-3 space-y-3">
          <p className="font-mono text-[10px] text-slate-500">{sectionsFound(d)} of 4 sections found · {subsectionsFilled(d)} of 8 Item 1 / MD&A subsections filled · {d.entity ?? ticker} · extracted {d.generated_at?.slice(0, 10) ?? ""}</p>
          <Competitors d={d} ticker={ticker} onTicker={onTicker} />
          <PeerLandscape ticker={ticker} peers={peers} onTicker={onTicker} />
          <Accordion id="business" title={t.business} open={!!open.business} onToggle={() => toggle("business")} status={isAwaiting(d.business) ? "awaiting" : "ok"}>
            <SubCards sec={d.business} group="business" />
          </Accordion>
          <Accordion id="mdna" title={t.mdna} open={!!open.mdna} onToggle={() => toggle("mdna")} status={isAwaiting(d.mdna) ? "awaiting" : "ok"}>
            <SubCards sec={d.mdna} group="mdna" />
          </Accordion>
          <Accordion id="footnotes" title={t.footnotes} open={!!open.footnotes} onToggle={() => toggle("footnotes")} status={isAwaiting(fn) ? "awaiting" : "ok"}>
            <div className="grid gap-3 md:grid-cols-2">
              <Schedule title="Debt maturities" sec={fn?.debt} />
              <Schedule title="Lease commitments" sec={fn?.leases} />
              <Schedule title="CapEx & purchase commitments" sec={fn?.commitments} />
              <Schedule title="Segment breakdown" sec={fn?.segments} />
            </div>
            <div className="space-y-1.5">
              <h5 className="font-mono text-[10px] uppercase tracking-wider text-slate-400">Tax-rate drivers</h5>
              <BulletBlock sec={fn?.tax} />
            </div>
            <div className="space-y-1.5">
              <h5 className="font-mono text-[10px] uppercase tracking-wider text-slate-400">Legal &amp; regulatory contingencies</h5>
              <BulletBlock sec={fn?.contingencies} />
            </div>
          </Accordion>
          <Accordion id="risks" title={t.risks} open={!!open.risks} onToggle={() => toggle("risks")} status={isAwaiting(d.risks) ? "awaiting" : "ok"}>
            <p className="font-mono text-[9.5px] text-slate-500">The risk headings the filing lists first (generic market, stock-price and dividend boilerplate skipped).</p>
            <BulletBlock sec={d.risks} />
          </Accordion>
        </div>
      )}
    </section>
  );
}
