"use client";

import { useEffect, useRef, type ReactNode } from "react";

/** Slide-over (desktop) / bottom sheet (phone) inspector. Esc, backdrop tap or ✕ closes it. */
export function InspectorSheet({ open, title, subtitle, onClose, children }: {
  open: boolean;
  title: ReactNode;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Inspector">
      <button type="button" aria-label="Close inspector" className="absolute inset-0 bg-ink/70 backdrop-blur-[2px]" onClick={onClose} />
      <aside
        className="sheet-enter glass absolute inset-x-0 bottom-0 flex max-h-[78vh] flex-col rounded-t-3xl pb-[env(safe-area-inset-bottom,0px)]
                   md:inset-y-3 md:left-auto md:right-[max(12px,env(safe-area-inset-right,0px))] md:max-h-none md:w-[430px] md:rounded-2xl md:pb-0"
        style={{ background: "rgba(10,16,30,0.96)" }}
      >
        <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-slate-600 md:hidden" aria-hidden />
        <header className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <div className="text-[15px] font-semibold text-slate-50">{title}</div>
            {subtitle && <div className="mt-0.5 font-mono text-[10.5px] text-slate-400">{subtitle}</div>}
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="rounded-full border border-line px-2.5 py-1 font-mono text-[11px] text-slate-300 hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400"
          >
            ✕ Close
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 text-xs">{children}</div>
      </aside>
    </div>
  );
}
