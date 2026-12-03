"use client";

import { useState } from "react";

import { coverageLabel, fmtSide, fmtT, humanize, isNum, shortDate } from "@/lib/format";
import type { BalanceSheets, Reconciliation, SnapshotKey } from "@/lib/types";

import { ExportLink } from "./ExportLink";
import { ErrorBox, KV, Loading, Panel, QualityBadge, Signed } from "./ui";

function CsvButton({ label, params }: { label: string; params: Record<string, string> }) {
  return (
    <ExportLink
      label={label}
      params={params}
      className="inline-flex items-center gap-1 border border-line px-2 py-1 font-mono text-[10.5px] uppercase tracking-wider text-slate-300 hover:border-cyan-600 hover:text-cyan-200"
    />
  );
}

export function LedgerAudit({ sheets, sheetsError, recon, reconError, snapshot }: {
  sheets: BalanceSheets | null;
  sheetsError: string | null;
  recon: Reconciliation | null;
  reconError: string | null;
  snapshot: SnapshotKey;
}) {
  const [tab, setTab] = useState("us_treasury");
  const sector = sheets?.sectors.find((s) => s.sector === tab);

  return (
    <div className="grid gap-4 2xl:grid-cols-2">
      <Panel
        title="View 4a · Sector Ledgers (double-entry balance sheets)"
        subtitle={sheets ? `Snapshot ${sheets.snapshot_date} (${snapshot === "quarter_end" ? "latest common quarter-end" : snapshot === "latest" ? "latest available" : "historical quarter-end"}). Signed amounts: assets +, liabilities −.` : ""}
        actions={
          <>
            <CsvButton label="Balance sheets" params={{ dataset: "balance_sheets", as_of: snapshot }} />
            <CsvButton label="Gauges" params={{ dataset: "gauges" }} />
            <CsvButton label="Flows" params={{ dataset: "flows" }} />
          </>
        }
      >
        {sheetsError && <ErrorBox error={sheetsError} />}
        {!sheets && !sheetsError && <Loading />}
        {sheets && (
          <>
            <div role="tablist" className="mb-3 flex flex-wrap gap-px border-b border-line">
              {sheets.sectors.map((s) => (
                <button
                  key={s.sector}
                  role="tab"
                  aria-selected={tab === s.sector}
                  onClick={() => setTab(s.sector)}
                  className={`px-2.5 py-1.5 text-[11px] ${
                    tab === s.sector ? "border-b-2 border-cyan-400 text-slate-100" : "text-slate-500 hover:text-slate-300"
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
            {sector && (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-[11.5px]">
                  <thead className="text-left font-mono text-[10px] uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="py-1 font-normal">Instrument</th>
                      <th className="font-normal">Side</th>
                      <th className="text-right font-normal">Amount ($T, signed)</th>
                      <th className="pl-3 font-normal">Source</th>
                      <th className="font-normal">Observed · age</th>
                      <th className="font-normal">Quality</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sector.line_items.map((li) => (
                      <tr key={li.instrument} className="border-t border-line" title={li.note}>
                        <td className="py-1 text-slate-200">{humanize(li.instrument)}</td>
                        <td className="text-slate-500">{li.side}</td>
                        <td className="text-right">
                          <Signed value={li.amount_trillions}>{fmtT(li.amount_trillions, { signed: true })}</Signed>
                        </td>
                        <td className="pl-3 font-mono text-[10.5px] text-slate-400">
                          {li.source}
                          {li.counterparty_verified && <span className="ml-1 text-emerald-400" title="counterparty verified">✓</span>}
                        </td>
                        <td className="font-mono text-[10.5px] text-slate-500">
                          {li.input?.observation_date ? `${li.input.observation_date} · ${li.input.age_days}d (≤${li.input.max_days})` : "derived"}
                        </td>
                        <td>
                          <QualityBadge status={li.quality_status} />
                        </td>
                      </tr>
                    ))}
                    {sector.line_items.length === 0 && (
                      <tr>
                        <td colSpan={6} className="py-3 text-slate-500">
                          No positions. <QualityBadge status="awaiting_data" /> {sector.missing_inputs.join(", ")}
                        </td>
                      </tr>
                    )}
                  </tbody>
                  <tfoot className="border-t border-line font-mono text-[11px]">
                    {sector.balancing_item.map((b) => (
                      <tr key={b.instrument} className="border-t border-dashed border-line text-slate-500" title={b.note}>
                        <td className="py-1 italic" colSpan={2}>
                          {humanize(b.instrument)} (derived balancing entry)
                        </td>
                        <td className="text-right">
                          {isNum(b.equity_value_trillions) ? (
                            <Signed value={b.equity_value_trillions}>{fmtT(b.equity_value_trillions, { signed: true })}</Signed>
                          ) : (
                            "not data"
                          )}
                        </td>
                        <td colSpan={3} className="pl-3 text-[10px]">{b.interpretation}</td>
                      </tr>
                    ))}
                    <tr>
                      <td className="py-1 text-slate-400" colSpan={2}>Total assets</td>
                      <td className={`text-right ${isNum(sector.assets_trillions) ? "text-slate-100" : "text-slate-600"}`}>{fmtSide(sector.assets_trillions)}</td>
                      <td colSpan={3} />
                    </tr>
                    <tr>
                      <td className="py-1 text-slate-400" colSpan={2}>Total liabilities</td>
                      <td className={`text-right ${isNum(sector.liabilities_trillions) ? "text-slate-100" : "text-slate-600"}`}>{fmtSide(sector.liabilities_trillions)}</td>
                      <td colSpan={3} />
                    </tr>
                    <tr>
                      <td className="py-1 text-slate-200" colSpan={2}>
                        {isNum(sector.net_financial_position_trillions)
                          ? "Net financial position (A − L)"
                          : `Measured net (${coverageLabel(sector.coverage)}); A − L not computable`}
                      </td>
                      <td className="text-right text-[13px] font-semibold">
                        <Signed value={sector.net_financial_position_trillions ?? sector.measured_net_trillions}>
                          {fmtT(sector.net_financial_position_trillions ?? sector.measured_net_trillions, { signed: true })}
                        </Signed>
                      </td>
                      <td colSpan={2} className="pl-3 text-slate-500">identity A = L + E</td>
                      <td>
                        <QualityBadge status={sector.reconciliation_status} />
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
            <div className="mt-4">
              <div className="mb-1 font-mono text-[10px] uppercase tracking-wider text-slate-500">
                Instrument conservation (Σ positions across sectors = 0)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {sheets.instrument_conservation.map((c) => (
                  <span key={c.check_id} className="inline-flex items-center gap-1 border border-line px-1.5 py-0.5 text-[10.5px] text-slate-400">
                    {humanize(c.instrument)} <QualityBadge status={c.status} />
                  </span>
                ))}
              </div>
            </div>
          </>
        )}
      </Panel>

      <Panel title="View 4b · Data Quality & Reconciliation Audit" subtitle="Everything below is read from BLOCK 01 provenance and residual tables.">
        {reconError && <ErrorBox error={reconError} />}
        {!recon && !reconError && <Loading />}
        {recon && <Audit recon={recon} />}
      </Panel>
    </div>
  );
}

function Audit({ recon }: { recon: Reconciliation }) {
  const q = recon.quality_summary;
  return (
    <div className="space-y-5 text-[11.5px]">
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <div className="mb-1 font-semibold text-slate-300">Reconciliation residuals</div>
          {Object.entries(q.residuals_by_status).map(([k, v]) => (
            <KV key={k} k={<QualityBadge status={k} />} v={v.toLocaleString()} />
          ))}
          <KV k="Stale / excluded inputs" v={q.stale_or_excluded_inputs.length} />
        </div>
        <div>
          <div className="mb-1 font-semibold text-slate-300">Source health</div>
          {recon.source_health.map((s) => (
            <div key={s.source} className="border-b border-line py-1">
              <div className="flex justify-between">
                <span className="text-slate-300">{s.label}</span>
                <QualityBadge status={s.connected ? "connected" : "disconnected"} />
              </div>
              <div className="font-mono text-[10px] text-slate-500">
                {s.status} · latest obs {s.detail.map((d) => d?.latest_observation ?? "—").join(" / ")}
              </div>
              {s.errors.map((e) => (
                <div key={e.step} className="font-mono text-[10px] text-rose-300">{e.error}</div>
              ))}
            </div>
          ))}
          {Object.entries(recon.source_notes).map(([k, v]) => (
            <KV key={k} k={humanize(k)} v={String(v)} />
          ))}
        </div>
      </div>

      <div>
        <div className="mb-1 font-semibold text-slate-300">Flagged reconciliation failures ({recon.failures.length})</div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] font-mono text-[10.5px]">
            <thead className="text-left text-slate-500">
              <tr>
                <th className="font-normal">Check</th>
                <th className="font-normal">Date</th>
                <th className="text-right font-normal">Residual</th>
                <th className="pl-3 font-normal">Detail</th>
              </tr>
            </thead>
            <tbody>
              {recon.failures.map((f) => (
                <tr key={f.check_id + f.observation_date} className="border-t border-line">
                  <td className="py-0.5 text-rose-300">{f.check_id}</td>
                  <td className="text-slate-400">{f.observation_date}</td>
                  <td className="text-right text-slate-200">{fmtT(f.residual, { signed: true })}</td>
                  <td className="pl-3 text-slate-500">{JSON.stringify(f.detail)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-1 text-[10.5px] text-slate-500">
          Paired deposit/withdrawal MTD gaps on the same day are source-side Treasury restatements; they are flagged, never suppressed.
        </p>
      </div>

      <div>
        <div className="mb-1 font-semibold text-slate-300">BEA NIPA line resolution (dynamic, by description)</div>
        <div className="mb-1 flex gap-2 font-mono text-[10px] text-slate-500">
          {Object.entries(recon.bea_resolution.tables_validated).map(([t, ok]) => (
            <span key={t}>
              {t} {ok ? "✓" : "✗"}
            </span>
          ))}
        </div>
        <table className="w-full font-mono text-[10.5px]">
          <tbody>
            {recon.bea_resolution.resolved_lines.map((l) => (
              <tr key={l.key} className="border-t border-line">
                <td className="py-0.5 text-slate-300">{l.key}</td>
                <td className="text-slate-500">{l.table}</td>
                <td className="text-right text-cyan-300">L{l.line_number}</td>
                <td className="pl-3 text-slate-400">{l.description}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div>
        <div className="mb-1 font-semibold text-slate-300">FRED unit metadata checks ({recon.fred_unit_checks.length} series)</div>
        <div className="max-h-64 overflow-auto">
          <table className="w-full font-mono text-[10.5px]">
            <thead className="sticky top-0 bg-panel text-left text-slate-500">
              <tr>
                <th className="font-normal">Series</th>
                <th className="font-normal">FRED units label</th>
                <th className="font-normal">Native</th>
                <th className="font-normal">SA</th>
                <th className="font-normal">Check</th>
              </tr>
            </thead>
            <tbody>
              {recon.fred_unit_checks.map((u) => (
                <tr key={u.series_id} className="border-t border-line" title={u.title ?? ""}>
                  <td className="py-0.5 text-slate-200">{u.series_id}</td>
                  <td className="text-slate-400">{u.units_label ?? "—"}</td>
                  <td className="text-slate-400">{u.native_unit ?? "—"}</td>
                  <td className="text-slate-500">{u.seasonal_adjustment ?? "—"}</td>
                  <td>{u.unit_mismatch ? <QualityBadge status="reconciliation_failed" /> : <QualityBadge status="validated" />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <div className="mb-1 font-semibold text-slate-300">Awaiting data</div>
        {recon.awaiting_data.length === 0 && <div className="text-slate-500">None.</div>}
        {recon.awaiting_data.map((a) => (
          <KV key={a.check_id + a.observation_date} k={`${a.check_id} · ${shortDate(a.observation_date)}`} v={JSON.stringify(a.detail)} />
        ))}
      </div>
    </div>
  );
}
