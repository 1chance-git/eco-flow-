"use client";

import { useSyncExternalStore } from "react";

/** Subscribes to a CSS media query. Server render (and first paint) assume `fallback`. */
export function useMedia(query: string, fallback = true): boolean {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(query);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    () => window.matchMedia(query).matches,
    () => fallback,
  );
}
