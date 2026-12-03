"use client";

import { isNum } from "@/lib/format";
import { fmtCell, lastQuarters, pick, TABLE_CSV, TABLE_ROWS, tableSeries } from "@/lib/macroTable";
import type { BalanceSheets, Flows, Reconciliation, Timeseries } from "@/lib/types";

import { ExportLink } from "./ExportLink";
import { Loading } from "./ui";

type Status = "PASS" | "FLAGGED" | "AWAITING DATA";
const STYLE: Record<Status, string> = {
  PASS: "border-emerald-700/60 text-emerald-300 bg-emerald-950/40",
  FLAGGED: "border-amber-700/60 text-amber-300 bg-amber-950/30",
  "AWAITING DATA": "border-slate-600 border-dashed text-slate-400 bg-white/5",
};

interface CheckView {
  id: string;
  label: string;
  status: Status;
  figure: string;
  detail: string;
}

const usd = (t: number, digits = 3) => `${t < 0 ? "−" : "+"}$${Math.abs(t).toFixed(digits)}T`;
const musd = (t: number) => `${t < 0 ? "−" : "+"}$${Math.abs(t * 1e6).toFixed(0)}M`;

/** Every figure below is read from /macro/flows, /macro/reconciliation and /macro/balance-sheets. */
function buildChecks(flows: Flows | null, recon: Reconciliation | null, sheets: BalanceSheets | null): CheckView[] {
  const out: CheckView[] = [];
  const cons = flows?.conservation;
  out.push(
    cons
      ? {
          id: "conservation", label: "Double-entry sector flow conservation", status: cons.balanced ? "PASS" : "FLAGGED",
          figure: `${usd(cons.sum_of_sector_net_period_trillions)} net`,
          detail: `Σ sector net flows over ${flows!.window_days}d of ledger pipes; ${cons.ledger_checks.map((c) => `${c.by_status.validated ?? 0}/${c.n}`).join(" + ")} ledger conservation checks validated.`,
        }
      : { id: "conservation", label: "Double-entry sector flow conservation", status: "AWAITING DATA", figure: "—", detail: "Flows not loaded." },
  );
  const tci = cons?.treasury_cash_identity;
  out.push(
    tci
      ? {
          id: "tga", label: "Treasury TGA cash identity", status: tci.status === "validated" ? "PASS" : "FLAGGED",
          figure: `${musd(tci.difference_trillions)} diff over ${flows!.window_days}d`,
          detail: `DTS deposits − withdrawals ${usd(tci.treasury_net_ledger_flow_trillions)} vs ΔTGA ${usd(tci.tga_stock_change_trillions)} (tolerance $${(tci.tolerance_trillions * 1e6).toFixed(0)}M).`,
        }
      : { id: "tga", label: "Treasury TGA cash identity", status: "AWAITING DATA", figure: "—", detail: "No overlapping DTS ledger and TGA closing balances." },
  );
  const fedCheck = recon?.checks.find((c) => c.check_id === "BALANCE_SHEET:federal_reserve");
  const fed = sheets?.sectors.find((s) => s.sector === "federal_reserve");
  const fedOk = fedCheck && (fedCheck.by_status.validated ?? 0) === fedCheck.n;
  out.push({
    id: "fed", label: "Fed balance sheet identity",
    status: !fedCheck ? "AWAITING DATA" : fedOk ? "PASS" : "FLAGGED",
    figure: isNum(fed?.assets_trillions) ? `$${fed!.assets_trillions!.toFixed(2)}T assets = liabilities + capital` : "—",
    detail: fedCheck
      ? `A = L + E validated on ${fedCheck.by_status.validated ?? 0} of ${fedCheck.n} snapshot dates; max residual ${isNum(fedCheck.max_abs_residual) ? fedCheck.max_abs_residual.toExponential(1) : "—"} $T. Snapshot ${sheets?.snapshot_date ?? "—"}.`
      : "Check not found in this run.",
  });
  const mtd = recon?.checks.filter((c) => c.check_id.startsWith("DTS_MTD_")) ?? [];
  const failed = recon?.failures.filter((f) => f.check_id.startsWith("DTS_MTD_")) ?? [];
  const n = mtd.reduce((a, c) => a + c.n, 0);
  const dates = [...new Set(failed.map((f) => f.observation_date))].sort();
  out.push({
    id: "dts_mtd", label: "DTS month-to-date statement cross-check",
    status: !mtd.length ? "AWAITING DATA" : failed.length ? "FLAGGED" : "PASS",
    figure: failed.length ? `${failed.length} of ${n} residuals above tolerance` : `${n} of ${n} within tolerance`,
    detail: failed.length
      ? `Σ daily DTS amounts vs Treasury's own month-to-date totals differ on ${dates.join(", ")} (max $${Math.max(...failed.map((f) => Math.abs(f.residual ?? 0) * 1e6)).toLocaleString("en-US", { maximumFractionDigits: 0 })}M). Kept as reported, not adjusted.`
      : "Daily DTS amounts sum to Treasury's month-to-date totals.",
  });
  return out;
}

export function MacroAudit({ flows, recon, sheets, table, tableError }: {
  flows: Flows | null;
  recon: Reconciliation | null;
  sheets: BalanceSheets | null;
  table: Timeseries | null;
  tableError: string | null;
}) {
  const checks = buildChecks(flows, recon, sheets);
  const asOf = recon?.meta.run_date ?? table?.meta.run_date ?? null;
  const quarters = asOf ? lastQuarters(asOf, 6) : [];
  const series = tableSeries(table);

  return (
    <section aria-label="Integrity checks and multi-quarter figures" className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.7fr)]">
      <div className="glass min-w-0 rounded-2xl" aria-label="Integrity checks">
        <header className="border-b border-line px-4 py-3">
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-300">Accounting & integrity checks</h2>
          <p className="mt-0.5 text-xs text-slate-500">Identities recomputed by BLOCK 01 on every run.</p>
        </header>
        <ul className="space-y-3.5 p-4">
          {checks.map((c) => (
            <li key={c.id} data-check={c.id} className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 text-[12.5px] text-slate-200">{c.label}</span>
                <span className={`shrink-0 rounded-sm border px-1.5 py-px font-mono text-[10px] tracking-wider ${STYLE[c.status]}`}>{c.status}</span>
              </div>
              <div className="font-mono text-[11.5px] tabular-nums text-slate-300">{c.figure}</div>
              <p className="text-[10.5px] leading-snug text-slate-500">{c.detail}</p>
            </li>
          ))}
        </ul>
      </div>

      <div className="glass min-w-0 rounded-2xl" aria-label="Multi-quarter macro figures">
        <header className="flex flex-wrap items-start justify-between gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-300">Macro figures · last {quarters.length} quarters</h2>
            <p className="mt-0.5 text-xs text-slate-500">Values at each quarter-end, strictly aligned (no carry-forward). Hover a row for its source.</p>
          </div>
          <ExportLink label="CSV" params={TABLE_CSV}
            className="shrink-0 rounded-full border border-line px-3 py-1 font-mono text-[10.5px] text-slate-300 hover:border-cyan-500/50 hover:text-cyan-300" />
        </header>
        {!table && !tableError && <div className="p-4"><Loading label="Loading quarterly series" /></div>}
        {tableError && <p className="p-4 font-mono text-[11px] text-rose-300">{tableError}</p>}
        {table && (
          <div className="overflow-x-auto p-3">
            <table className="w-full min-w-[640px] font-mono text-[11px]">
              <thead>
                <tr className="text-slate-500">
                  <th className="py-1 pr-2 text-left font-normal">Series</th>
                  <th className="py-1 pr-2 text-left font-normal">Basis</th>
                  {quarters.map((q) => (
                    <th key={q.end} className="py-1 text-right font-normal" title={`Quarter ended ${q.end}`}>{q.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {TABLE_ROWS.map((row) => (
                  <tr key={row.id} className="border-t border-line" title={row.note} data-row={row.id}>
                    <td className="py-1.5 pr-2 font-sans text-[11.5px] text-slate-300">{row.label}</td>
                    <td className="py-1.5 pr-2">
                      <span className={`rounded-sm border px-1 py-px text-[9px] tracking-wider ${row.basis === "REPORTED" ? "border-emerald-800/70 text-emerald-300/90" : "border-amber-800/70 text-amber-300/90"}`}>
                        {row.basis}
                      </span>
                    </td>
                    {quarters.map((q) => {
                      const p = pick(row, series[row.id], q);
                      const v = p?.value ?? null;
                      return (
                        <td key={q.end} className={`py-1.5 text-right tabular-nums ${v === null ? "text-slate-600" : v < 0 ? "text-rose-300" : "text-slate-100"}`}
                          title={p ? `${row.id} · observed ${p.date}` : `${row.id}: no observation aligned to ${q.end}`}>
                          {v === null ? <span className="text-[9.5px] tracking-wide">AWAITING</span> : fmtCell(row, v)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
