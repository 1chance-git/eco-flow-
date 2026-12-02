"use client";

import { useEffect, useRef, useState } from "react";

import { exportUrl } from "@/lib/api";
import { SNAPSHOT } from "@/lib/snapshot";

/**
 * CSV export control. In the live app it is a download link to the API.
 * In the static snapshot (where browser downloads are blocked) it opens the
 * pre-exported CSV in a panel with a Copy button.
 */
export function ExportLink({ label, params, className }: { label: string; params: Record<string, string>; className: string }) {
  const [open, setOpen] = useState(false);
  if (!SNAPSHOT) {
    return (
      <a href={exportUrl(params)} className={className}>
        ↓ {label}
      </a>
    );
  }
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={className}>
        ⧉ {label}
      </button>
      {open && <CsvPanel title={label} url={exportUrl(params)} onClose={() => setOpen(false)} />}
    </>
  );
}

function CsvPanel({ title, url, onClose }: { title: string; url: string; onClose: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<"idle" | "copied" | "selected">("idle");
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let live = true;
    fetch(url)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((t) => live && setText(t))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)));
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      live = false;
      window.removeEventListener("keydown", onKey);
    };
  }, [url, onClose]);

  const copy = () => {
    if (text == null) return;
    const selectAll = () => {
      area.current?.focus();
      area.current?.select();
      setCopied("selected");
    };
    try {
      navigator.clipboard.writeText(text).then(() => setCopied("copied"), selectAll);
    } catch {
      selectAll();
    }
  };

  const rows = text ? text.split("\n").filter(Boolean).length - 1 : 0;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${title} CSV`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={onClose}
    >
      <div className="flex max-h-[85vh] w-full max-w-3xl flex-col border border-zinc-700 bg-zinc-950" onClick={(e) => e.stopPropagation()}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-3 py-2">
          <div className="min-w-0">
            <div className="text-[12px] font-semibold text-zinc-100">{title} · CSV</div>
            <div className="font-mono text-[10px] text-zinc-500">
              {text ? `${rows.toLocaleString()} rows · ${(text.length / 1024).toFixed(0)} KB · ${url}` : url}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={copy}
              disabled={text == null}
              className="border border-cyan-700 px-2.5 py-1 font-mono text-[11px] uppercase tracking-wider text-cyan-200 hover:bg-cyan-950 disabled:opacity-40"
            >
              {copied === "copied" ? "Copied" : copied === "selected" ? "Selected — press Ctrl/⌘+C" : "Copy CSV"}
            </button>
            <button type="button" onClick={onClose} className="border border-zinc-700 px-2.5 py-1 font-mono text-[11px] uppercase text-zinc-300 hover:bg-zinc-800">
              Close
            </button>
          </div>
        </div>
        {error && <div className="p-3 font-mono text-xs text-rose-300">Could not load {url}: {error}</div>}
        {!error && (
          <textarea
            ref={area}
            id="csv-export-text"
            readOnly
            value={text ?? "Loading…"}
            spellCheck={false}
            className="min-h-[50vh] w-full flex-1 resize-none bg-zinc-950 p-3 font-mono text-[11px] leading-snug text-zinc-300 outline-none"
          />
        )}
      </div>
    </div>
  );
}
