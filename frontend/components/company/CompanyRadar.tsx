"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { InfoTip } from "@/components/guide/InfoTip";
import { Sparkline } from "@/components/Sparkline";
import { InspectorSheet } from "@/components/InspectorSheet";
import { KV, Loading } from "@/components/ui";
import {
  absentText, type Check, checksOf, type CompanyModel, CONCEPTS, type ConceptId, filingUrl, type Flows, flowsOf, fmtUsd, gaugesOf, type Measure,
  type MicroGauge, searchTickers, type Spoke, spokesOf,
} from "@/lib/company";
import { SNAPSHOT } from "@/lib/snapshot";
import { ARCHETYPES } from "@/lib/companyArchetypes";
import { type CreditContext, CREDIT_BENCHMARK_NOTE, creditRegime } from "@/lib/credit";
import { type FilingState } from "@/lib/filing";
import { type PeersState } from "@/lib/peerView";
import { type Form4Result } from "@/lib/form4";
import { type MarketQuote, useCompany, useCredit, useDgs10, useFiling, useForm4, usePeers, useMarket, usePriceHistory, useTickers } from "@/lib/companyApi";
import { snapshotForEnd, type ValuationReport, valuationReport, type VMetric } from "@/lib/valuation";
import { useMedia } from "@/lib/useMedia";

import { C_TALL, C_WIDE, CompanyGraph, type CSel } from "./CompanyGraph";
import { FilingXRay } from "./FilingXRay";
import { InsiderCard } from "./InsiderCard";
import { ValuationStrip } from "./ValuationStrip";

const QUICK = ["AAPL", "NVDA", "JPM", "MCD"];
type Mode = "annual" | "quarterly";
type Period = CompanyModel["years"][number];

export function CompanyRadar({ ticker, onTicker }: { ticker: string | null; onTicker: (t: string | null) => void }) {
  const company = useCompany(ticker);
  const market = useMarket(company.model ? ticker : null);
  const prices = usePriceHistory(company.model ? ticker : null);
  const dgs10 = useDgs10();
  const credit = useCredit();
  const form4 = useForm4(company.entry, company.model);
  const filing = useFiling(company.model ? company.entry : null);
  const peers = usePeers(company.model ? company.model.ticker : null);
  const [mode, setMode] = useState<Mode>("annual");
  const [idx, setIdx] = useState<number | null>(null);
  useEffect(() => setIdx(null), [ticker, mode]);
  const model = company.model;
  const usable = model && !model.unsupported && model.years.length > 0;

  return (
    <div className="space-y-5">
      <SearchBar ticker={ticker} onTicker={onTicker} />
      <CategoryPills ticker={ticker} onTicker={onTicker} />
      {!ticker && <Intro onTicker={onTicker} />}
      {company.loading && (
        <div className="glass rounded-3xl p-6">
          <Loading label={`Fetching ${ticker} XBRL company facts from SEC EDGAR`} />
        </div>
      )}
      {company.error && <Problem title={`Could not load ${ticker}`} detail={company.error} />}
      {model?.unsupported && <Problem title={model.name} detail={model.unsupported} />}
      {usable && (
        <CompanyBody model={model} prices={prices} dgs10={dgs10} credit={credit} form4={form4} filing={filing} peers={peers} onTicker={onTicker} mode={mode === "quarterly" && !model.quarters.length ? "annual" : mode} onMode={setMode} market={market}
          idx={idx ?? (mode === "quarterly" && model.quarters.length ? model.quarters.length : model.years.length) - 1} onIdx={setIdx} />
      )}
    </div>
  );
}

/** One-tap archetype starters directly under the search: software, energy, semiconductor equipment (a foreign filer) and a foundry ADR. */
function CategoryPills({ ticker, onTicker }: { ticker: string | null; onTicker: (t: string) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Category quick select" data-category-pills="">
      {ARCHETYPES.map((a) => (
        <button key={a.ticker} type="button" onClick={() => onTicker(a.ticker)} aria-pressed={ticker?.toUpperCase() === a.ticker}
          className={"rounded-full border px-3 py-1 font-mono text-[11px] transition-colors " + (ticker?.toUpperCase() === a.ticker ? "border-violet-400 bg-violet-400 text-ink" : "border-line text-slate-300 hover:border-violet-400/60 hover:text-violet-200")}>
          {a.ticker} · {a.category}
        </button>
      ))}
      <span className="px-1 font-mono text-[10.5px] text-slate-500">Search any SEC ticker…</span>
    </div>
  );
}

const PILL_TONE = { ok: "border-emerald-700/60 bg-emerald-950/40 text-emerald-300", info: "border-violet-500/50 bg-violet-950/30 text-violet-200", warn: "border-amber-700/60 bg-amber-950/30 text-amber-300", plain: "border-slate-600 bg-white/5 text-slate-300" } as const;
const Pill = ({ tone, title, children }: { tone: keyof typeof PILL_TONE; title?: string; children: React.ReactNode }) => (
  <span title={title} className={"inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] " + PILL_TONE[tone]}>{children}</span>
);

/** Accounting provenance: taxonomy, form, currency conversion, ADR bundle, successor registrant. */
function ProvenanceRow({ model, vreport }: { model: CompanyModel; vreport: ValuationReport }) {
  const r = model.reporting;
  if (!r) return null;
  const gaap = r.taxonomy === "ifrs-full" ? "IFRS" : "US-GAAP";
  const form = r.form === "10-K" ? "" : " " + r.form;
  const ccy = model.fx ? r.currency + "→USD" : "USD";
  const adr = vreport.adr;
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-provenance="">
      <Pill tone="info" title={model.fx ? "Statement amounts are converted at the period-end FRED rate " + model.fx.series + " (spot, not an average rate); every converted figure is DERIVED and keeps its native amount." : "Reported in US dollars."}>
        {gaap}{form} · {ccy}
      </Pill>
      {adr.status === "adr" && <Pill tone="ok" title={adr.note}>ADR Ratio {adr.ratio}:1</Pill>}
      {adr.status === "mismatch" && <Pill tone="warn" title={adr.note}>ADR ratio unclear · not adjusted</Pill>}
      {model.combinedCiks.length > 1 && (
        <Pill tone="plain" title={"Filing history spans CIKs " + model.combinedCiks.join(" and ") + ": the current registrant succeeded the earlier one in a holding-company reorganization."}>
          successor registrant · CIK {model.combinedCiks.join(" + ")}
        </Pill>
      )}
      {r.form !== "10-K" && <Pill tone="plain" title="Foreign private issuers file annual reports on Form 20-F and are not required to file 10-Q or Form 4.">annual only · no 10-Q</Pill>}
    </div>
  );
}

function Problem({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="glass rounded-3xl border-rose-900/60 p-5">
      <div className="text-[14px] font-semibold text-slate-100">{title}</div>
      <p className="mt-1 font-mono text-[11.5px] text-rose-300 [overflow-wrap:anywhere]">{detail}</p>
    </div>
  );
}

function Intro({ onTicker }: { onTicker: (t: string) => void }) {
  return (
    <section className="glass rounded-3xl p-5 sm:p-6">
      <h2 className="eyebrow text-violet-300/90">Company micro-radar</h2>
      <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-slate-300">
        Search any US-listed SEC filer. The radar puts the company at the hub and draws where its money came from and went in each fiscal year or quarter:
        customers, suppliers and operations, government, lenders, shareholders and capital assets. Every figure is read from the company&apos;s 10-K and 10-Q
        filings, or the 20-F of a foreign issuer such as ASML or TSMC (SEC EDGAR XBRL, US-GAAP or IFRS, converted to USD with FRED exchange rates), with the source
        tag and filing linked; anything a company does not report is shown as Not reported (Not Disclosed in 20-F for foreign filers), never estimated.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        {QUICK.map((t) => (
          <button key={t} type="button" onClick={() => onTicker(t)}
            className="rounded-full border border-line px-3 py-1 font-mono text-[11px] text-slate-300 hover:border-violet-400/60 hover:text-violet-200">
            {t}
          </button>
        ))}
      </div>
    </section>
  );
}

function SearchBar({ ticker, onTicker }: { ticker: string | null; onTicker: (t: string | null) => void }) {
  const tickers = useTickers();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const results = useMemo(() => (tickers.data ? searchTickers(tickers.data, q) : []), [tickers.data, q]);
  useEffect(() => setHi(0), [q]);
  useEffect(() => {
    const close = (e: MouseEvent) => wrap.current && !wrap.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  const choose = (t: string) => {
    onTicker(t);
    setQ("");
    setOpen(false);
  };
  return (
    <div ref={wrap} className="relative">
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          const pick = results[hi]?.ticker ?? q.trim().toUpperCase();
          if (pick) choose(pick);
        }}
        className="glass flex items-center gap-2 rounded-full px-4 py-2"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0 text-violet-300" aria-hidden>
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <input
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setHi((h) => Math.min(results.length - 1, h + 1));
            }
            if (e.key === "ArrowUp") {
              e.preventDefault();
              setHi((h) => Math.max(0, h - 1));
            }
            if (e.key === "Escape") setOpen(false);
          }}
          placeholder={ticker ? `Showing ${ticker} · search another ticker or company` : "Search ticker or company (e.g. AAPL, Costco)"}
          aria-label="Search ticker or company name"
          role="combobox"
          aria-expanded={open && results.length > 0}
          aria-controls="ticker-results"
          aria-autocomplete="list"
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent font-mono text-[14px] text-slate-100 placeholder:text-slate-500 focus:outline-none"
        />
        {tickers.error && <span className="shrink-0 font-mono text-[10px] text-rose-300" title={tickers.error}>ticker list unavailable</span>}
        <button type="submit" className="shrink-0 rounded-full bg-violet-400 px-3 py-1 font-mono text-[11px] font-semibold text-ink">Go</button>
      </form>
      {open && results.length > 0 && (
        <ul id="ticker-results" role="listbox" className="glass absolute inset-x-0 top-full z-30 mt-1.5 overflow-hidden rounded-2xl p-1" style={{ background: "rgba(10,16,30,0.97)" }}>
          {results.map((r, i) => (
            <li key={r.ticker} role="option" aria-selected={i === hi}>
              <button type="button" onMouseEnter={() => setHi(i)} onClick={() => choose(r.ticker)}
                className={`flex w-full items-baseline gap-3 rounded-xl px-3 py-2 text-left ${i === hi ? "bg-white/[0.06]" : ""}`}>
                <span className="w-16 shrink-0 font-mono text-[12px] font-semibold text-violet-200">{r.ticker}</span>
                <span className="min-w-0 truncate text-[12px] text-slate-300">{r.title}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------
function CompanyBody({ model, prices, dgs10, credit, form4, filing, peers, onTicker, mode, onMode, idx, onIdx, market }: {
  model: CompanyModel;
  prices: { data: { closes: [string, number][] } | null; error: string | null };
  dgs10: { value: number | null; date: string | null };
  credit: CreditContext;
  form4: Form4Result | null;
  filing: FilingState | null; peers: PeersState;
  onTicker: (t: string | null) => void;
  mode: Mode;
  onMode: (m: Mode) => void;
  idx: number;
  onIdx: (i: number) => void;
  market: { data: MarketQuote | null; error: string | null };
}) {
  const wide = useMedia("(min-width: 768px)", true);
  const periods = mode === "annual" ? model.years : model.quarters;
  const yearIdx = Math.min(idx, periods.length - 1);
  const year = periods[yearIdx];
  const q = mode === "quarterly";
  const per = q ? "qtr" : "yr";
  const flows = useMemo(() => flowsOf(year), [year]);
  const spokes = useMemo(() => spokesOf(flows), [flows]);
  const checks = useMemo(() => checksOf(year, flows), [year, flows]);
  const gauges = useMemo(() => gaugesOf(model), [model]);
  const history = useMemo(() => periods.map((y) => ({ y, f: flowsOf(y) })), [periods]);
  const valuation = useMemo(() => valuationBasis(model), [model]);
  const quote = market.data;
  const vreport = useMemo(
    () => valuationReport(model, quote?.price ? { date: quote.price_date, price: quote.price } : null, prices.data, dgs10.value, quote?.market_cap ?? null),
    [model, quote, prices.data, dgs10.value],
  );
  const chips = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = chips.current; // keep the selected (usually latest) period chip in view
    el?.querySelector<HTMLElement>('[aria-checked="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [mode, yearIdx]);
  const [sel, setSel] = useState<CSel>(null);
  const close = useCallback(() => setSel(null), []);
  const recent = periods.slice(mode === "annual" ? -8 : -12);
  const offset = periods.length - recent.length;

  return (
    <>
      <ProvenanceRow model={model} vreport={vreport} />
      <section aria-label={`${model.name} money-flow radar`} className="glass relative overflow-hidden rounded-3xl">
        <div className="flex flex-wrap items-end justify-between gap-2 border-b border-line px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <h2 className="eyebrow text-violet-300/90">Company money-flow radar</h2>
            <p className="mt-0.5 text-[12px] text-slate-400">
              {model.name} · CIK {model.cik} · {q
                ? `${year.label}, quarter ended ${year.end} · USD per quarter, from 10-Q filings (Q4 from the 10-K)`
                : `fiscal year ended ${year.end} · USD per year, from ${model.reporting?.form ?? "10-K"} filings${model.fx ? ` (converted from ${model.fx.currency} at the period-end rate)` : ""}`}
            </p>
          </div>
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          {model.quarters.length > 0 && (
            <div role="radiogroup" aria-label="Period type" className="flex shrink-0 overflow-hidden rounded-full border border-line bg-panel/80 p-0.5">
              {(
                [
                  ["annual", "Annual"],
                  ["quarterly", "Quarterly"],
                ] as [Mode, string][]
              ).map(([k, label]) => (
                <button key={k} type="button" role="radio" aria-checked={mode === k} onClick={() => onMode(k)}
                  className={`rounded-full px-3 py-1 font-mono text-[10.5px] tracking-wide transition-colors ${mode === k ? "bg-slate-100 text-ink" : "text-slate-400 hover:text-slate-100"}`}>
                  {label}
                </button>
              ))}
            </div>
          )}
          <div ref={chips} role="radiogroup" aria-label={q ? "Fiscal quarter" : "Fiscal year"} className="flex min-w-0 max-w-full gap-0.5 overflow-x-auto rounded-full border border-line bg-panel/80 p-0.5 [scrollbar-width:none]">
            {recent.map((y, i) => (
              <button key={y.end} type="button" role="radio" aria-checked={offset + i === yearIdx} onClick={() => onIdx(offset + i)}
                className={`shrink-0 rounded-full px-2.5 py-1 font-mono text-[10.5px] tracking-wide transition-colors ${
                  offset + i === yearIdx ? "bg-violet-400 text-ink" : "text-slate-400 hover:text-slate-100"
                }`}>
                {mode === "annual" ? y.label : y.label.replace(" FY", " ’").replace(/’20(\d\d)/, "’$1")}
              </button>
            ))}
          </div>
          </div>
        </div>
        <MarketStrip market={market} basis={valuation} />
        <div className="px-1 pb-2 sm:px-3">
          <CompanyGraph L={wide ? C_WIDE : C_TALL} spokes={spokes} flows={flows} name={model.name} ticker={model.ticker} fy={year.label} per={per} sel={sel} onSelect={setSel} />
          <div className="flex flex-wrap gap-x-4 gap-y-1.5 px-3 pb-2 pt-1 text-[11px] text-slate-400 sm:px-4">
            {spokes.map((s) => (
              <span key={s.id} className="inline-flex items-center gap-1.5">
                <span className="h-1.5 w-4 rounded-full" style={{ background: s.color }} />
                {s.title}
              </span>
            ))}
            <span className="w-full text-[10.5px] text-slate-500">
              Width and particle speed scale with √(USD/{per}).{q && " Quarterly DERIVED values come from year-to-date or full-year filings (formula in the inspector)."} REPORTED = a single filed value; DERIVED (*) = arithmetic on reported values, shown in the inspector;
              dashed grey = Not reported. Tap any node or pipe to inspect sources.
            </span>
          </div>
        </div>
      </section>

      <MicroGauges gauges={gauges} credit={credit} />

      <ValuationStrip report={vreport} marketOn={!!quote} dgs10={dgs10}
        insider={<InsiderCard form4={form4} sbcDrag={vreport.current?.sbcDrag ?? null} form={model.reporting?.form} />} />

      <FilingXRay ticker={model.ticker} state={filing} peers={peers} onTicker={onTicker} />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
        <Checks checks={checks} fy={year.label} extra={vreport.checks} />
        <Statements model={model} history={history} yearIdx={yearIdx} mode={mode} valuation={vreport} />
      </div>

      <footer className="border-t border-line pt-4 font-mono text-[10.5px] leading-relaxed text-slate-500">
        Source: SEC EDGAR XBRL company facts (10-K, 10-Q and 20-F, latest filing per period, so restatements replace originals) · tags fall back through an ordered us-gaap
        or ifrs-full list year by year · foreign-currency amounts are converted at the period-end FRED rate (DERIVED) · insider trades: SEC Form 4 · credit context: FRED · nothing is imputed · {SNAPSHOT ? "market quote: Yahoo Finance snapshot taken at build time for a short watchlist (unofficial, delayed; dated on the card)" : "market quote: Yahoo Finance via yfinance (unofficial, personal use)"} ·
        not investment advice, no forecasts.
      </footer>

      <InspectorSheet
        open={!!sel}
        onClose={close}
        title={sel ? (sel.type === "node" && sel.id === "company" ? model.name : spokes.find((s) => s.id === sel.id)?.title) : ""}
        subtitle={`${year.label} · ${q ? "quarter" : "fiscal year"} ended ${year.end}`}
      >
        {sel && sel.id === "company" && <HubDetail period={year} flows={flows} checks={checks} cik={model.cik} />}
        {sel && sel.id !== "company" && (
          <SpokeDetail model={model} mode={mode} spoke={spokes.find((s) => s.id === sel.id)!} revenue={flows.revenue.value} history={history.map(({ y, f }) => ({ label: y.label, end: y.end, m: spokesOf(f).find((s) => s.id === sel.id)!.measure }))} />
        )}
      </InspectorSheet>
    </>
  );
}

interface Valuation {
  label: string; // "TTM to Q3 FY2026" or "FY2025"
  ni: number | null;
  fcf: number | null;
}

/** Earnings basis for valuation: trailing four reported/derived quarters when all exist, else latest FY. */
function valuationBasis(model: CompanyModel): Valuation {
  const last4 = model.quarters.slice(-4);
  const fy = model.years[model.years.length - 1];
  if (last4.length === 4 && days(last4[0].start ?? last4[0].end, last4[3].end) < 380) {
    const fl = last4.map(flowsOf);
    const sum = (g: (f: Flows) => number | null) => (fl.every((f) => g(f) !== null) ? fl.reduce((a, f) => a + g(f)!, 0) : null);
    const ni = sum((f) => f.netIncome.value);
    if (ni !== null && last4[3].end > fy.end) return { label: `TTM to ${last4[3].label}`, ni, fcf: sum((f) => f.fcf.value) };
  }
  const f = flowsOf(fy);
  return { label: fy.label, ni: f.netIncome.value, fcf: f.fcf.value };
}
const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;

function MarketStrip({ market, basis }: { market: { data: MarketQuote | null; error: string | null }; basis: Valuation }) {
  const q = market.data;
  const cap = q?.market_cap ?? null;
  const pe = cap && basis.ni && basis.ni > 0 ? cap / basis.ni : null;
  const fcfY = cap && basis.fcf !== null ? (basis.fcf / cap) * 100 : null;
  const cell = (k: string, v: string, title?: string) => (
    <div className="min-w-0" title={title}>
      <div className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-slate-500">{k}</div>
      <div className="truncate font-mono text-[14px] font-semibold text-slate-100">{v}</div>
    </div>
  );
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-line bg-white/[0.015] px-4 py-2.5 sm:px-5">
      {market.error ? (
        <span className="font-mono text-[10.5px] text-slate-500" title={market.error}>
          Market price · Not measured{SNAPSHOT ? " (no quote for this ticker in the published snapshot: it carries a short watchlist; run ./start.sh locally for any ticker)" : ` (${market.error})`}
        </span>
      ) : !q ? (
        <Loading label="Loading unofficial market quote" />
      ) : (
        <>
          {cell("Last close", q.price !== null ? `${q.currency === "USD" || !q.currency ? "$" : q.currency + " "}${q.price.toFixed(2)}` : "Not measured", `as of ${q.price_date}`)}
          {cell("Market cap", fmtUsd(cap))}
          {cell(`Mkt cap ÷ net income (${basis.label})`, pe ? `${pe.toFixed(1)}×` : "n/m", "Earnings basis: trailing four quarters when all are available, else the latest fiscal year")}
          {cell(`FCF ÷ mkt cap (${basis.label})`, fcfY !== null ? `${fcfY.toFixed(1)}%` : "n/m")}
          <span className="ml-auto rounded-full border border-amber-500/50 px-2 py-0.5 font-mono text-[9.5px] tracking-wider text-amber-300" title={q.source}>
            UNOFFICIAL · YAHOO {q.price_date}
          </span>
        </>
      )}
    </div>
  );
}

// ---- gauges ------------------------------------------------------------------------------------------
function gaugeTone(g: MicroGauge): string {
  if (g.percentile === null) return "#64748B";
  if (g.higherIs === "neutral") return "#A78BFA";
  const good = g.higherIs === "healthier" ? g.percentile : 100 - g.percentile;
  return good >= 66 ? "#34D399" : good >= 33 ? "#F59E0B" : "#FB7185";
}
const fmtG = (g: MicroGauge, x: number | null) => (x === null ? "Not reported" : g.unit === "%" ? `${x.toFixed(0)}%` : `${x.toFixed(2)}×`);

/** 10Y Treasury and US high-yield spread (FRED) with a credit-regime label: context for reading a company's debt profile. */
function CreditPills({ credit }: { credit: CreditContext }) {
  const band = creditRegime(credit.hy?.value ?? null);
  const tone = band ? PILL_TONE[band.tone === "emerald" ? "ok" : band.tone === "amber" ? "warn" : "plain"] : PILL_TONE.plain;
  const hyTitle = credit.hy
    ? "ICE BofA US High Yield OAS (FRED BAMLH0A0HYM2) " + credit.hy.date + (band ? " · " + band.rule : "")
      + (credit.hyPercentile !== null ? " · " + credit.hyPercentile.toFixed(0) + "th percentile of the " + credit.hyN + " available days" : "")
      + (credit.hyChange1m !== null ? " · " + (credit.hyChange1m >= 0 ? "+" : "") + credit.hyChange1m.toFixed(2) + " pp vs ~1 month earlier" : "") + ". " + CREDIT_BENCHMARK_NOTE
    : "FRED BAMLH0A0HYM2 is not available";
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1" data-credit-pills="">
      <span title={credit.dgs10 ? "10-year Treasury yield (FRED DGS10) " + credit.dgs10.date : "FRED DGS10 is not available"}
        className="inline-flex rounded-full border border-slate-600 bg-white/5 px-2 py-0.5 font-mono text-[9.5px] text-slate-300">
        10Y {credit.dgs10 ? credit.dgs10.value.toFixed(2) + "%" : "n/a"}
      </span>
      <span title={hyTitle} className={"inline-flex rounded-full border px-2 py-0.5 font-mono text-[9.5px] " + tone}>
        HY OAS {credit.hy ? credit.hy.value.toFixed(2) + "%" : "n/a"}{band ? " · " + band.label : ""}
      </span>
    </div>
  );
}

function MicroGauges({ gauges, credit }: { gauges: MicroGauge[]; credit: CreditContext }) {
  return (
    <section aria-label="Micro gauges" className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
        <h2 className="eyebrow text-violet-300/90">Micro gauges · fiscal years vs the company&apos;s own history</h2>
        <span className="font-mono text-[10px] text-slate-500">Marker = where the latest fiscal year sits between this company&apos;s own lowest and highest year. No external thresholds.</span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {gauges.map((g) => {
          const tone = gaugeTone(g);
          return (
            <article key={g.id} className="glass min-w-0 rounded-2xl p-3.5" data-gauge={g.id}>
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-[12.5px] font-semibold text-slate-100">{g.title}<InfoTip tipKey={g.id} label={g.title} /></h3>
                <span className="font-mono text-[9.5px] text-slate-500">{g.n} FY</span>
              </div>
              <p className="mt-0.5 min-h-[28px] text-[10.5px] leading-snug text-slate-400">{g.metric}</p>
              <div className="mt-1 font-mono text-[22px] font-semibold" style={{ color: g.latest === null ? "#64748B" : tone }}>{fmtG(g, g.latest)}</div>
              <Sparkline points={g.history.map((h) => ({ date: h.label, value: h.value }))} color={tone} height={30} label={g.title} />
              <div className="mt-2">
                <div className="relative h-1.5 rounded-full bg-gradient-to-r from-slate-700 via-slate-600 to-slate-500">
                  {g.percentile !== null && (
                    <span className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-ink" style={{ left: `${g.percentile}%`, background: tone }} />
                  )}
                </div>
                <div className="mt-1 flex justify-between font-mono text-[9.5px] text-slate-500">
                  <span>own low</span>
                  <span>{g.percentile === null ? (g.n < 3 ? "needs 3+ years" : "latest not reported") : `${g.percentile.toFixed(0)}th pct`}</span>
                  <span>own high</span>
                </div>
              </div>
              {(g.id === "debt_service" || g.id === "leverage") && <CreditPills credit={credit} />}
              <p className="mt-2 text-[10px] leading-snug text-slate-500">{g.note}</p>
            </article>
          );
        })}
      </div>
    </section>
  );
}

// ---- checks + statements ---------------------------------------------------------------------------------
const CHECK_STYLE: Record<Check["status"] | "flagged", [string, string]> = {
  pass: ["PASS", "border-emerald-700/60 text-emerald-300 bg-emerald-950/40"],
  flagged: ["FLAGGED", "border-amber-700/60 text-amber-300 bg-amber-950/30"],
  gap: ["GAP", "border-amber-700/60 text-amber-300 bg-amber-950/30"],
  not_checkable: ["NOT CHECKABLE", "border-slate-600 border-dashed text-slate-400 bg-white/5"],
};

function Checks({ checks, fy, extra = [] }: { checks: Check[]; fy: string; extra?: ValuationReport["checks"] }) {
  return (
    <section className="glass min-w-0 rounded-2xl" aria-label="Integrity checks">
      <header className="border-b border-line px-4 py-3">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-300">Integrity checks · {fy}</h2>
        <p className="mt-0.5 text-xs text-slate-500">Accounting identities recomputed from the reported totals.</p>
      </header>
      <ul className="space-y-3 p-4">
        {checks.map((c) => (
          <li key={c.id} className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] text-slate-200">{c.label}</span>
              <span className={`shrink-0 rounded-sm border px-1.5 py-px font-mono text-[10px] tracking-wider ${CHECK_STYLE[c.status][1]}`}>{CHECK_STYLE[c.status][0]}</span>
            </div>
            {c.status !== "not_checkable" && (
              <div className="font-mono text-[11px] text-slate-400">
                {fmtUsd(c.lhs, { signed: c.id === "cash" })} vs {fmtUsd(c.rhs, { signed: c.id === "cash" })}
                {c.lhs !== null && c.rhs !== null && <span className="text-slate-500"> · diff {fmtUsd(c.lhs - c.rhs, { signed: true })}</span>}
              </div>
            )}
            <p className="text-[10.5px] leading-snug text-slate-500">{c.detail}</p>
          </li>
        ))}
        {extra.map((c) => (
          <li key={`v-${c.id}`} className="space-y-1" data-vcheck={c.id}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] text-slate-200">{c.label}</span>
              <span className={`shrink-0 rounded-sm border px-1.5 py-px font-mono text-[10px] tracking-wider ${CHECK_STYLE[c.status][1]}`}>{CHECK_STYLE[c.status][0]}</span>
            </div>
            {c.status !== "not_checkable" && (
              <div className="font-mono text-[11px] text-slate-400">
                {fmtUsd(c.lhs)} vs {fmtUsd(c.rhs)}
                {c.lhs !== null && c.rhs !== null && <span className="text-slate-500"> · diff {fmtUsd(c.lhs - c.rhs, { signed: true })}</span>}
              </div>
            )}
            <p className="text-[10.5px] leading-snug text-slate-500">{c.detail} Valuation check (latest quarter, today&apos;s close).</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Valuation rows (TTM basis at each column's period-end close). Values are null without market data. */
const VALUATION_ROWS: [string, (r: ValuationReport, end: string) => VMetric | null, "usd" | "pct" | "x"][] = [
  ["Enterprise value*", (r, e) => snapshotForEnd(r, e)?.ev ?? null, "usd"],
  ["Stock-based comp. (TTM)", (r, e) => snapshotForEnd(r, e)?.sbc ?? null, "usd"],
  ["Owner earnings (TTM)*", (r, e) => snapshotForEnd(r, e)?.ownerEarnings ?? null, "usd"],
  ["FCF / EV*", (r, e) => snapshotForEnd(r, e)?.fcfYieldEv ?? null, "pct"],
  ["Owner earnings / EV*", (r, e) => snapshotForEnd(r, e)?.oeYieldEv ?? null, "pct"],
  ["ROIC*", (r, e) => snapshotForEnd(r, e)?.roic ?? null, "pct"],
  ["EV / FCF*", (r, e) => snapshotForEnd(r, e)?.evToFcf ?? null, "x"],
];
const fmtV = (m: VMetric | null, kind: "usd" | "pct" | "x") =>
  m?.value == null ? "—" : kind === "pct" ? `${m.value.toFixed(2)}%` : kind === "x" ? `${m.value.toFixed(1)}×` : fmtUsd(m.value);

function csvCell(x: string) {
  return /[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x;
}

const STATEMENT_ROWS: [string, (f: Flows, m: Record<ConceptId, Measure>) => Measure][] = [
  ["Revenue", (f) => f.revenue],
  ["Operating income", (_f, m) => m.operatingIncome],
  ["Net income", (f) => f.netIncome],
  ["Cash from operations", (f) => f.cfo],
  ["Capital expenditures", (f) => f.capex],
  ["Free cash flow*", (f) => f.fcf],
  ["Dividends paid", (f) => f.dividends],
  ["Share repurchases", (f) => f.buybacks],
  ["Income taxes (to government)", (f) => f.government],
  ["Interest (to lenders)", (f) => f.lenders],
  ["Cash & equivalents", (_f, m) => m.cash],
  ["Measured debt*", (f) => f.totalDebt],
  ["Total assets", (_f, m) => m.assets],
  ["Total equity", (_f, m) => m.equity],
];

function Statements({ model, history, yearIdx, mode, valuation }: { model: CompanyModel; history: { y: Period; f: Flows }[]; yearIdx: number; mode: Mode; valuation: ValuationReport }) {
  const cols = history.slice(-6);
  const first = history.length - cols.length;
  const csvHref = useMemo(() => {
    const head = ["metric", ...cols.map(({ y }) => `${y.label} (${y.end})`), "basis_or_tag"];
    const lines = [head.map(csvCell).join(",")];
    for (const [label, get] of STATEMENT_ROWS) {
      const ms = cols.map(({ y, f }) => get(f, y.m));
      lines.push([label, ...ms.map((m) => (m.value === null ? "" : String(m.value))), ms.find((m) => m.sources[0])?.sources[0].tag ?? ""].map(csvCell).join(","));
    }
    for (const [label, get, kind] of VALUATION_ROWS) {
      const ms = cols.map(({ y }) => get(valuation, y.end));
      lines.push([label + (kind === "pct" ? " (%)" : kind === "x" ? " (x)" : " (USD)"), ...ms.map((m) => (m?.value == null ? "" : String(m.value))), ms.find((m) => m)?.basis ?? "AWAITING"].map(csvCell).join(","));
    }
    return `data:text/csv;charset=utf-8,${encodeURIComponent(lines.join("\n") + "\n")}`;
  }, [cols, valuation]);
  return (
    <section className="glass min-w-0 rounded-2xl" aria-label="Reported statements">
      <header className="border-b border-line px-4 py-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-300">Reported figures · last {cols.length} {mode === "quarterly" ? "fiscal quarters" : "fiscal years"}</h2>
          <a href={csvHref} download={`${model.ticker}_${mode}_figures.csv`}
            className="shrink-0 rounded-full border border-line px-3 py-0.5 font-mono text-[10.5px] text-slate-300 hover:border-violet-400/60 hover:text-violet-200">↓ CSV</a>
        </div>
        <p className="mt-0.5 text-xs text-slate-500">Hover a value for its XBRL tag and filing. — = not reported (Not Disclosed in 20-F for foreign filers). * = derived (converted foreign-currency figures included). Valuation rows: TTM at each period-end close.</p>
      </header>
      <div className="overflow-x-auto p-3">
        <table className="w-full min-w-[560px] font-mono text-[11px]">
          <thead>
            <tr className="text-slate-500">
              <th className="py-1 pr-2 text-left font-normal">USD</th>
              {cols.map(({ y }, i) => (
                <th key={y.end} className={`py-1 text-right font-normal ${first + i === yearIdx ? "text-violet-300" : ""}`}>{y.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {STATEMENT_ROWS.map(([label, get]) => (
              <tr key={label} className="border-t border-line">
                <td className="py-1 pr-2 text-slate-300">{label}</td>
                {cols.map(({ y, f }, i) => {
                  const m = get(f, y.m);
                  const src = m.sources[0];
                  return (
                    <td key={y.end} className={`py-1 text-right tabular-nums ${first + i === yearIdx ? "bg-violet-400/[0.06]" : ""} ${m.value === null ? "text-slate-600" : m.value < 0 ? "text-rose-300" : "text-slate-200"}`}
                      title={m.value === null ? `${m.label}: ${absentText(m).toLowerCase()}${m.note && m.note !== absentText(m) ? " — " + m.note : ""}` : `${m.label} · ${m.sources.map((s) => s.tag).join(" + ")}${src ? ` · ${src.form} filed ${src.filed}` : ""}${m.note ? " · " + m.note : ""}`}>
                      {m.value === null ? "—" : fmtUsd(m.value)}
                    </td>
                  );
                })}
              </tr>
            ))}
            {VALUATION_ROWS.map(([label, get, kind], ri) => (
              <tr key={label} className={`border-t ${ri === 0 ? "border-violet-500/30" : "border-line"}`} data-vrow={label}>
                <td className="py-1 pr-2 text-violet-200/90">{label}</td>
                {cols.map(({ y }, i) => {
                  const m = get(valuation, y.end);
                  return (
                    <td key={y.end} className={`py-1 text-right tabular-nums ${first + i === yearIdx ? "bg-violet-400/[0.06]" : ""} ${m?.value == null ? "text-slate-600" : m.value < 0 ? "text-rose-300" : "text-slate-200"}`}
                      title={m ? `${m.label} · ${m.basis}${m.formula ? " · " + m.formula : ""}${m.note ? " · " + m.note : ""}` : "Awaiting Data: no market price for this period"}>
                      {fmtV(m, kind)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="px-4 pb-3 font-mono text-[10px] text-slate-500">CIK {model.cik} · {model.years.length} fiscal years and {model.quarters.length} quarters in XBRL (last five fiscal years shown quarterly)</div>
    </section>
  );
}

// ---- inspector ------------------------------------------------------------------------------------------
function Sources({ m, cik }: { m: Measure; cik: number }) {
  if (!m.sources.length) return <p className="text-[11px] text-slate-500">No us-gaap tag reported for this period.</p>;
  return (
    <ul className="space-y-1.5">
      {m.sources.map((s) => (
        <li key={`${s.tag}-${s.accn}-${s.start ?? ""}-${s.end}`} className="rounded-lg border border-line p-2 font-mono text-[10.5px]">
          <div className="text-slate-200 [overflow-wrap:anywhere]">us-gaap:{s.tag}</div>
          <div className="mt-0.5 flex flex-wrap justify-between gap-x-3 text-slate-400">
            <span>{fmtUsd(s.value)}</span>
            <span>{s.start ? `${s.start} → ` : "at "}{s.end}</span>
          </div>
          <a href={filingUrl(cik, s.accn)} target="_blank" rel="noreferrer" className="mt-0.5 inline-block text-cyan-300 underline-offset-2 hover:underline">
            {s.form} filed {s.filed} · {s.accn} ↗
          </a>
        </li>
      ))}
    </ul>
  );
}

function MeasureBlock({ m, cik, revenue }: { m: Measure; cik: number; revenue?: number | null }) {
  return (
    <div className="space-y-1.5">
      <KV k={m.label} v={fmtUsd(m.value)} />
      <KV k="Basis" v={m.basis.replace("_", " ")} />
      {revenue && m.value !== null && revenue > 0 && <KV k="Share of revenue" v={`${((m.value / revenue) * 100).toFixed(1)}%`} />}
      {m.note && <p className="text-[11px] leading-snug text-slate-400">{m.note}</p>}
      <Sources m={m} cik={cik} />
    </div>
  );
}

function SpokeDetail({ model, mode, spoke, revenue, history }: { model: CompanyModel; mode: Mode; spoke: Spoke; revenue: number | null; history: { label: string; end: string; m: Measure }[] }) {
  const parts = spoke.breakdown.filter((b) => b !== spoke.measure);
  return (
    <div className="space-y-4">
      <p className="text-[11.5px] leading-relaxed text-slate-400">
        {spoke.direction === "in" ? "Money in from" : "Money out to"} {spoke.title.toLowerCase()} during the{" "}
        {mode === "quarterly"
          ? "fiscal quarter, from the 10-Q (Q4 from the 10-K)."
          : "fiscal year, as reported in the 10-K."}
      </p>
      <MeasureBlock m={spoke.measure} cik={model.cik} revenue={spoke.id === "customers" ? null : revenue} />
      {parts.length > 0 && (
        <div className="space-y-3">
          <div className="eyebrow">Components</div>
          {parts.map((p) => (
            <MeasureBlock key={p.label} m={p} cik={model.cik} />
          ))}
        </div>
      )}
      <div>
        <div className="eyebrow mb-1">History</div>
        <Sparkline points={history.map((h) => ({ date: h.label, value: h.m.value }))} color={spoke.color} height={42} label={spoke.title} zero />
        <table className="mt-2 w-full font-mono text-[10.5px]">
          <tbody>
            {history.map((h) => (
              <tr key={h.end} className="border-t border-line">
                <td className="py-0.5 text-slate-400">{h.label}</td>
                <td className="py-0.5 text-right text-slate-200">{h.m.value === null ? absentText(h.m) : fmtUsd(h.m.value)}</td>
                <td className="py-0.5 pl-2 text-right text-slate-500">{h.m.basis === "derived" ? "derived" : h.m.sources[0]?.tag.slice(0, 26) ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function HubDetail({ period, flows, checks, cik }: { period: Period; flows: Flows; checks: Check[]; cik: number }) {
  const m = period.m;
  const bs: [string, Measure][] = [
    [CONCEPTS.assets.label, m.assets], [flows.liabilities.label, flows.liabilities], [CONCEPTS.equity.label, m.equity],
    [CONCEPTS.cash.label, m.cash], ["Measured debt", flows.totalDebt],
    [CONCEPTS.assetsCurrent.label, m.assetsCurrent], [CONCEPTS.liabilitiesCurrent.label, m.liabilitiesCurrent],
  ];
  const cf: Measure[] = [flows.cfo, m.cfi, m.cff, m.fxEffect, m.cashChange, flows.fcf, flows.netIncome, m.da];
  return (
    <div className="space-y-4">
      <div>
        <div className="eyebrow mb-1">Balance sheet at period end</div>
        {bs.map(([k, x]) => (
          <KV key={k} k={k} v={<span title={x.sources.map((s) => s.tag).join(" + ")}>{fmtUsd(x.value)}{x.basis === "derived" ? "*" : ""}</span>} />
        ))}
      </div>
      <div>
        <div className="eyebrow mb-1">Cash flow</div>
        {cf.map((x) => (
          <KV key={x.label} k={x.label} v={<span title={x.sources.map((s) => s.tag).join(" + ")}>{fmtUsd(x.value, { signed: true })}{x.basis === "derived" ? "*" : ""}</span>} />
        ))}
      </div>
      <div>
        <div className="eyebrow mb-1">Integrity</div>
        {checks.map((c) => (
          <KV key={c.id} k={c.label} v={CHECK_STYLE[c.status][0]} />
        ))}
      </div>
      <div className="space-y-3">
        <div className="eyebrow">Sources</div>
        {[flows.cfo, m.assets, flows.liabilities, m.equity].map((x) => (
          <div key={x.label}>
            <div className="mb-1 text-[11px] text-slate-300">{x.label}</div>
            <Sources m={x} cik={cik} />
          </div>
        ))}
      </div>
    </div>
  );
}
