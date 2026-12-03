"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { TIPS } from "@/lib/guideCopy";

/**
 * Subtle ⓘ next to a card title. Desktop: hover or keyboard focus shows the tooltip; click pins it.
 * Touch: tap toggles it; tap elsewhere or Esc closes it. The popover is portaled to <body> with fixed
 * positioning (clamped to the viewport) so card overflow, backdrop-filter or neighbouring cards never
 * clip or cover it.
 */
export function InfoTip({ tipKey, label }: { tipKey: string; label: string }) {
  const text = TIPS[tipKey];
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const id = useId();

  const hide = () => {
    setOpen(false);
    setPinned(false);
    setPos(null);
  };

  useLayoutEffect(() => {
    if (!open || !btn.current || !pop.current) return;
    const r = btn.current.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const width = Math.min(290, vw - 16);
    const left = Math.max(8, Math.min(r.left + r.width / 2 - width / 2, vw - width - 8));
    const h = pop.current.offsetHeight;
    const below = r.bottom + 8 + h <= vh - 8;
    setPos({ left, width, top: below ? r.bottom + 8 : Math.max(8, r.top - 8 - h) });
  }, [open, text]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!btn.current?.contains(t) && !pop.current?.contains(t)) hide();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && hide();
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [open]);

  if (!text) return null;
  return (
    <>
      <button
        ref={btn}
        type="button"
        aria-label={`About ${label}`}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        data-infotip={tipKey}
        onPointerEnter={(e) => e.pointerType === "mouse" && setOpen(true)}
        onPointerLeave={(e) => e.pointerType === "mouse" && !pinned && hide()}
        onFocus={() => setOpen(true)}
        onBlur={() => !pinned && hide()}
        onClick={() => (open && pinned ? hide() : (setOpen(true), setPinned(true)))}
        className="relative ml-1.5 inline-grid h-4 w-4 shrink-0 place-items-center rounded-full align-middle font-sans text-[13px] leading-none text-slate-500 transition-colors before:absolute before:-inset-2 before:content-[''] hover:text-cyan-300 focus-visible:text-cyan-300 focus-visible:outline focus-visible:outline-1 focus-visible:outline-cyan-400"
      >
        ⓘ
      </button>
      {open &&
        createPortal(
          <div
            ref={pop}
            id={id}
            role="tooltip"
            data-tooltip={tipKey}
            className="pointer-events-none fixed z-[70] rounded-xl border border-line px-3 py-2 text-left font-sans text-[11.5px] font-normal normal-case leading-relaxed tracking-normal text-slate-200 shadow-2xl"
            style={{ background: "rgba(8,13,24,0.98)", ...(pos ? { left: pos.left, top: pos.top, width: pos.width } : { left: -9999, top: 0, width: 290, visibility: "hidden" }) }}
          >
            {text}
          </div>,
          document.body,
        )}
    </>
  );
}
