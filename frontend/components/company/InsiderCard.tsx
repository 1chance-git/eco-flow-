"use client";

import { InfoTip } from "@/components/guide/InfoTip";
import type { Form4Result } from "@/lib/form4";
import type { VMetric } from "@/lib/valuation";

const fin = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const money = (v: number | null | undefined) => (fin(v) ? (v < 0 ? "−$" : "$") + (Math.abs(v) / 1e6).toFixed(Math.abs(v) >= 1e8 ? 0 : 2) + "M" : "—");
const shares = (v: number | null) => (fin(v) ? v.toLocaleString("en-US", { maximumFractionDigits: 0 }) : "—");

/** Insider Form 4 & capital alignment: open-market insider buys vs sells from SEC Form 4 (REPORTED), next to the SBC dilution drag. */
export function InsiderCard({ form4, sbcDrag, form }: { form4: Form4Result | null; sbcDrag: VMetric | null; form: string | undefined }) {
  const f = form4;
  const w = f?.window ?? null;
  const ok = f?.status === "ok";
  const capped = !!w?.truncated;
  const span = w?.from && w?.to ? w.from + " → " + w.to : "—";
  const horizon = capped ? "latest " + w!.filings_read + " filings" : "12M";
  const net = f?.net_insider_flow_12m_usd;
  const netTone = fin(net) && net > 0 ? "text-emerald-300" : fin(net) && net < 0 ? "text-rose-300" : "text-slate-200";
  return (
    <article className="min-w-0 rounded-2xl border border-line p-4" style={{ background: "#0D1424" }} data-insider-card={f?.status ?? "none"}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-slate-100">
          Insider Form 4 &amp; capital alignment
          <InfoTip tipKey="insider_form4" label="Insider Form 4 & capital alignment" />
        </h3>
        {f?.status === "exempt" ? (
          <span className="rounded-full border border-slate-500 px-2 font-mono text-[9.5px] text-slate-300">EXEMPT</span>
        ) : ok ? (
          <span className="rounded-full border border-emerald-700/60 bg-emerald-950/40 px-2 font-mono text-[9.5px] text-emerald-300">REPORTED</span>
        ) : (
          <span className="rounded-full border border-dashed border-slate-600 px-2 font-mono text-[9.5px] text-slate-400">{f?.status === "loading" ? "READING SEC…" : "AWAITING DATA"}</span>
        )}
      </div>

      {!f && <p className="mt-2 font-mono text-[11px] text-slate-500">Awaiting Data</p>}
      {f?.status === "loading" && (
        <p className="mt-2 font-mono text-[11px] text-slate-400">Reading Form 4 filings from SEC EDGAR{w ? " · " + w.filings_read + "/" + w.filings_selected : ""}…</p>
      )}
      {f?.status === "unavailable" && <p className="mt-2 font-mono text-[11px] text-amber-300 [overflow-wrap:anywhere]">Awaiting Data: {f.detail ?? "SEC EDGAR did not answer"}.</p>}
      {f?.status === "no_filings" && <p className="mt-2 font-mono text-[11px] text-slate-400">No Form 4 filings in the trailing 12 months.</p>}
      {f?.status === "exempt" && (
        <div className="mt-2" data-form4-exempt="">
          <span className="inline-block rounded-full border border-slate-500 bg-white/5 px-3 py-1 font-mono text-[12px] font-semibold text-slate-100">{f.exempt_label}</span>
          <p className="mt-2 text-[11px] leading-snug text-slate-400">
            {f.detail ?? "Foreign private issuers are exempt from Section 16."} The radar shows this instead of a zero.{form ? " This company files " + form + "." : ""}
          </p>
        </div>
      )}

      {ok && (
        <>
          <div className="mt-2 grid grid-cols-3 gap-2">
            <div>
              <div className="text-[10.5px] text-slate-400">Open-market buys · {horizon}</div>
              <div className="font-mono text-[17px] font-semibold tabular-nums text-emerald-300">{money(f.insider_purchases_12m_usd)}</div>
              <div className="font-mono text-[9.5px] text-slate-500">{f.open_market_buys} {f.open_market_buys === 1 ? "trade" : "trades"}</div>
            </div>
            <div>
              <div className="text-[10.5px] text-slate-400">Open-market sales · {horizon}</div>
              <div className="font-mono text-[17px] font-semibold tabular-nums text-rose-300">{money(f.insider_sales_12m_usd)}</div>
              <div className="font-mono text-[9.5px] text-slate-500">{f.open_market_sells} {f.open_market_sells === 1 ? "trade" : "trades"}</div>
            </div>
            <div>
              <div className="text-[10.5px] text-slate-400">Net insider flow</div>
              <div className={"font-mono text-[17px] font-semibold tabular-nums " + netTone}>
                {fin(net) && net > 0 ? "+" : ""}
                {money(net)}
              </div>
              <div className="font-mono text-[9.5px] text-slate-500">buy:sell {fin(f.buy_to_sell_ratio) ? f.buy_to_sell_ratio.toFixed(2) : f.open_market_sells === 0 ? "no sales" : "—"}</div>
            </div>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-1 rounded-xl border border-line bg-white/[0.02] px-2.5 py-1.5 font-mono text-[10.5px]" title={sbcDrag?.formula ?? sbcDrag?.note}>
            <span className="text-slate-400">SBC dilution drag (SBC ÷ FCF, TTM)</span>
            <span className="text-slate-200" data-sbc-drag="">
              {sbcDrag && fin(sbcDrag.value) ? sbcDrag.value.toFixed(1) + "%" : sbcDrag?.note?.startsWith("Not Disclosed") ? sbcDrag.note : "Awaiting Data"}
            </span>
          </div>
          <p className={"mt-2 font-mono text-[9.5px] leading-snug " + (capped ? "text-amber-300" : "text-slate-500")} data-form4-coverage="">
            Read {w?.filings_read} of {w?.available_in_12m} Form 4 filings in the last 12 months ({span}).
            {capped ? " Capped at the newest " + w?.cap + ": the totals cover " + span + ", not the full year." : ""}
            {f.unpriced_trades ? " " + f.unpriced_trades + " trade(s) had no price and are left out of the dollar totals." : ""}
            {w && w.other_issuer_skipped > 0 ? " " + w.other_issuer_skipped + " filing(s) were filed as an owner in other issuers and are not counted." : ""}
            {f.errors?.length ? " " + f.errors.length + " filing(s) could not be read." : ""} Only open-market purchases (P) and sales (S) count; tax withholding, grants and option
            exercises are ignored.
          </p>
          <details className="mt-2 rounded-xl border border-line bg-white/[0.02]">
            <summary className="cursor-pointer px-2.5 py-1.5 font-mono text-[10.5px] text-slate-300">5 latest open-market Form 4 trades</summary>
            {f.recent_trades && f.recent_trades.length ? (
              <div className="overflow-x-auto px-2.5 pb-2">
                <table className="w-full min-w-[460px] font-mono text-[10.5px]">
                  <thead>
                    <tr className="text-left text-slate-500">
                      <th className="py-1 font-normal">Date</th>
                      <th className="font-normal">Insider</th>
                      <th className="font-normal">Side</th>
                      <th className="text-right font-normal">Shares</th>
                      <th className="text-right font-normal">Price</th>
                      <th className="text-right font-normal">Value</th>
                      <th className="text-right font-normal">SEC</th>
                    </tr>
                  </thead>
                  <tbody>
                    {f.recent_trades.map((t, i) => (
                      <tr key={t.accession + "-" + i} className="border-t border-line align-top">
                        <td className="py-1 pr-2 text-slate-300">{t.date}</td>
                        <td className="pr-2 text-slate-200">
                          <div className="max-w-[170px] truncate" title={t.insider}>{t.insider}</div>
                          <div className="max-w-[170px] truncate text-[9.5px] text-slate-500" title={t.role}>{t.role}{t.plan_10b5_1 ? " · 10b5-1 plan" : ""}</div>
                        </td>
                        <td>
                          <span className={"rounded-full border px-1.5 text-[9px] " + (t.side === "buy" ? "border-emerald-700/60 text-emerald-300" : "border-rose-700/60 text-rose-300")}>{t.side === "buy" ? "BUY" : "SELL"}</span>
                        </td>
                        <td className="text-right tabular-nums text-slate-200">{shares(t.shares)}</td>
                        <td className="text-right tabular-nums text-slate-200">{fin(t.price) ? "$" + t.price.toFixed(2) : "—"}</td>
                        <td className="text-right tabular-nums text-slate-100">{money(t.value)}</td>
                        <td className="text-right">
                          <a href={t.url} target="_blank" rel="noreferrer" className="text-violet-300 underline">Form 4 ↗</a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="px-2.5 pb-2 font-mono text-[10.5px] text-slate-500">No open-market purchases or sales in the filings read.</p>
            )}
          </details>
        </>
      )}
      <p className="mt-2 font-mono text-[9px] text-slate-600">SEC EDGAR Form 4 · REPORTED · descriptive only: what insiders did with their own cash, not a signal.</p>
    </article>
  );
}
