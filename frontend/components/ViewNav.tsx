"use client";

import { useEffect, useState } from "react";

import { parseHash, type View, viewHash } from "@/lib/viewRoute";
import { freshCount, loadDigest } from "@/lib/supabaseGrok";

import { GuideButton } from "./guide/RadarGuideDrawer";

export { parseHash, viewHash, type View };

/** Hash routing (works in the Next app and in the static Cloudflare snapshot alike). */
export function useView(): [View, (v: View) => void] {
  const [view, setView] = useState<View>({ kind: "macro" });
  useEffect(() => {
    const sync = () => setView(parseHash(window.location.hash));
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const go = (v: View) => {
    if (window.location.hash !== viewHash(v)) window.location.hash = viewHash(v);
    setView(v);
    window.scrollTo({ top: 0 });
  };
  return [view, go];
}

/** Number of Fox / Hedgehog signals from the last 24 h (null while loading or when none): the live badge on the X Intel pill. Shares the panel's 2-minute cache. */
export function useFreshIntelCount(): number | null {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    loadDigest().then((d) => { if (alive) { const c = d.status === "ok" ? freshCount(d, Date.now()) : 0; setN(c > 0 ? c : null); } }).catch(() => undefined);
    return () => { alive = false; };
  }, []);
  return n;
}

export function ViewNav({ view, onView }: { view: View; onView: (v: View) => void }) {
  const fresh = useFreshIntelCount();
  const items: [View["kind"], string][] = [
    ["macro", "Macro"],
    ["crypto", "Crypto"],
    ["company", "Company"],
    ["compounding", "$10K Arena"],
    ["intel", "X Intel"],
  ];
  const accent: Record<View["kind"], string> = { macro: "bg-cyan-400 text-ink", crypto: "bg-amber-400 text-ink", company: "bg-violet-400 text-ink", compounding: "bg-emerald-400 text-ink", intel: "bg-fuchsia-400 text-ink" };
  return (
    <nav aria-label="Radar view" className="flex max-w-full shrink-0 overflow-x-auto rounded-full border border-line bg-panel/80 p-0.5 [scrollbar-width:none]">
      {items.map(([k, label]) => (
        <a
          key={k}
          href={k === "macro" ? "#/" : k === "crypto" ? "#/crypto" : k === "compounding" ? "#/compounding" : k === "intel" ? "#/intel" : "#/company"}
          aria-current={view.kind === k ? "page" : undefined}
          onClick={(e) => {
            e.preventDefault();
            onView(k === "macro" ? { kind: "macro" } : k === "intel" ? { kind: "intel" } : k === "crypto" ? { kind: "crypto", asset: view.kind === "crypto" ? view.asset : null }
              : k === "compounding" ? { kind: "compounding", tickers: view.kind === "compounding" ? view.tickers : null, years: view.kind === "compounding" ? view.years : 10 } : { kind: "company", ticker: view.kind === "company" ? view.ticker : null });
          }}
          className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 font-mono text-[10.5px] tracking-wide transition-colors sm:px-3 ${
            view.kind === k ? accent[k] : "text-slate-400 hover:text-slate-100"
          }`}
        >
          {label}
          {k === "intel" && fresh !== null && (
            <span data-intel-count="" aria-label={fresh + " fresh signals"} className={"ml-1.5 inline-block min-w-[1.1rem] rounded-full px-1 text-center text-[9px] font-bold leading-4 " + (view.kind === "intel" ? "bg-ink text-fuchsia-300" : "bg-fuchsia-400 text-ink")}>{fresh}</span>
          )}
        </a>
      ))}
    </nav>
  );
}

/** Header for the non-macro views: beacon, title, subtitle, mode switch and the Guide button. */
export function ModeHeader({ nav, title, subtitle, beacon, guide }: { nav: React.ReactNode; title: string; subtitle: string; beacon: string; guide: "company" | "crypto" | "compounding" | "intel" }) {
  return (
    <header className="sticky top-[env(safe-area-inset-top,0px)] z-40 border-b border-line bg-ink/85 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1480px] flex-wrap items-center gap-x-4 gap-y-2 py-2.5 pl-[max(16px,env(safe-area-inset-left,0px))] pr-[max(16px,env(safe-area-inset-right,0px))]">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className={`beacon relative h-2.5 w-2.5 shrink-0 rounded-full ${beacon}`} aria-hidden />
          <div className="min-w-0">
            <h1 className="truncate font-mono text-[13px] font-semibold tracking-[0.14em] text-slate-50">{title}</h1>
            <p className="truncate font-mono text-[9.5px] uppercase tracking-[0.16em] text-slate-500">{subtitle}</p>
          </div>
        </div>
        {nav}
        <div className="ml-auto">
          <GuideButton view={guide} />
        </div>
      </div>
    </header>
  );
}

export function CompanyHeader({ nav }: { nav: React.ReactNode }) {
  return <ModeHeader nav={nav} title="COMPANY MICRO-RADAR" subtitle="Read-only · SEC EDGAR 10-K / 10-Q XBRL" beacon="bg-violet-400" guide="company" />;
}

export function CryptoHeader({ nav }: { nav: React.ReactNode }) {
  return <ModeHeader nav={nav} title="CRYPTO LIQUIDITY & ON-CHAIN" subtitle="Read-only · DeFiLlama / CoinGecko / Alternative.me · UNOFFICIAL" beacon="bg-amber-400" guide="crypto" />;
}

export function CompoundingHeader({ nav }: { nav: React.ReactNode }) {
  return <ModeHeader nav={nav} title="$10K ARENA · 5Y / 10Y" subtitle="Read-only · total return vs CPI & M2 · history only" beacon="bg-emerald-400" guide="compounding" />;
}

export function IntelHeader({ nav }: { nav: React.ReactNode }) {
  return <ModeHeader nav={nav} title="X INTEL · FOX & HEDGEHOG" subtitle="Read-only · Grok 9 PM X-native digests via Supabase · UNOFFICIAL" beacon="bg-fuchsia-400" guide="intel" />;
}
