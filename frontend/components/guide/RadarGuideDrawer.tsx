"use client";

import { useState } from "react";
import { createPortal } from "react-dom";

import { GUIDE, type GuideView } from "@/lib/guideCopy";

import { InspectorSheet } from "../InspectorSheet";

/** Compact "? Guide" header button + the plain-English drawer (slide-over on desktop, bottom sheet on phones). */
export function GuideButton({ view }: { view: GuideView }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        data-guide-button=""
        onClick={() => setOpen(true)}
        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-line bg-panel/80 px-3 font-mono text-[10.5px] tracking-wide text-slate-300 transition-colors hover:border-cyan-500/50 hover:text-cyan-300"
      >
        <span aria-hidden className="grid h-4 w-4 place-items-center rounded-full border border-current text-[10px] leading-none">?</span>
        Guide
      </button>
      {/* Portaled to <body>: the sticky header has backdrop-filter, which would make a fixed sheet size
          itself to the header instead of the screen. */}
      {open && createPortal(<RadarGuideDrawer open onClose={() => setOpen(false)} view={view} />, document.body)}
    </>
  );
}

export function RadarGuideDrawer({ open, onClose, view }: { open: boolean; onClose: () => void; view: GuideView }) {
  const g = GUIDE[view];
  return (
    <InspectorSheet open={open} onClose={onClose} title={g.title} subtitle={g.subtitle}>
      <div data-guide-drawer={view} className="space-y-2.5 pb-2">
        {g.sections.map((s, i) => (
          <details key={s.id} open={i === 0} className="group rounded-xl border border-line bg-white/[0.02]">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-[13px] font-semibold text-slate-100 [&::-webkit-details-marker]:hidden">
              <span>{s.title}</span>
              <span aria-hidden className="font-mono text-[11px] text-slate-500 transition-transform group-open:rotate-90">▸</span>
            </summary>
            <div className="space-y-2.5 border-t border-line px-3 py-2.5 text-[12px] leading-relaxed text-slate-300">
              {s.blocks.map((b, j) =>
                "p" in b ? (
                  <p key={j}>{b.p}</p>
                ) : (
                  <ul key={j} className="space-y-2">
                    {b.ul.map(([term, text]) => (
                      <li key={term}>
                        <span className="font-semibold text-slate-100">{term}.</span> {text}
                      </li>
                    ))}
                  </ul>
                ),
              )}
            </div>
          </details>
        ))}
        <p className="px-1 pt-1 font-mono text-[10px] leading-snug text-slate-500">
          Read-only analytical monitor. Nothing here is investment advice, a forecast or a price target.
        </p>
      </div>
    </InspectorSheet>
  );
}
