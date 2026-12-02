"use client";

import { fmtT, sectorLabel } from "@/lib/format";
import { buildEdges } from "@/lib/radar";
import type { Flows } from "@/lib/types";

import { ExportLink } from "./ExportLink";
import { KV, QualityBadge, Signed } from "./ui";

const nodeLabel = (n: string) => sectorLabel(n === "residual" ? "unallocated" : n);

export function FlowChannels({ flows }: { flows: Flows | null }) {
  if (!flows) return null;
  const edges = buildEdges(flows, true).sort((a, b) => b.value - a.value);
  const ti = flows.conservation.treasury_cash_identity;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="min-w-0 overflow-x-auto">
        <table className="w-full min-w-[560px] text-[12px]">
          <thead className="eyebrow text-left">
            <tr>
              <th className="py-2 font-normal">Channel</th>
              <th className="font-normal">From → to</th>
              <th className="text-right font-normal">$T / yr</th>
              <th className="pl-3 font-normal">Basis</th>
            </tr>
          </thead>
          <tbody>
            {edges.map((e) => (
              <tr key={e.key} className="border-t border-line">
                <td className="py-2 pr-2">
                  <span className="mr-2 inline-block h-2 w-2 rounded-full align-middle" style={{ background: e.color }} />
                  <span className="text-slate-200">{e.label}</span>
                </td>
                <td className="font-mono text-[11px] text-slate-400">
                  {nodeLabel(e.from)} → {nodeLabel(e.to)}
                </td>
                <td className="text-right font-mono tabular-nums text-slate-50">{fmtT(e.value, { perYear: true })}</td>
                <td className="pl-3">
                  {e.kind === "stock" ? (
                    <span className="font-mono text-[10.5px] text-slate-500">Δ {e.change.series_id} (stock)</span>
                  ) : (
                    <span className="font-mono text-[10.5px] text-slate-500">{e.pipes.length} ledger pipe{e.pipes.length > 1 ? "s" : ""}, netted</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-[11px] text-slate-500">
          Gross Treasury debt issuance and redemption ({fmtT(flows.pipes.filter((p) => p.category === "debt_financing").reduce((a, p) => a + p.annualized_trillions_per_year, 0), { perYear: true })}
          {" "}gross) is shown netted. Every figure sums persisted BLOCK 01 ledger entries; none are estimated.
        </p>
      </div>
      <div className="space-y-4">
        <div>
          <div className="eyebrow mb-1">Double-entry conservation</div>
          <KV k="Σ sector net (period)" v={fmtT(flows.conservation.sum_of_sector_net_period_trillions, { signed: true })} />
          <KV k="Status" v={<QualityBadge status={flows.conservation.balanced ? "validated" : "reconciliation_failed"} />} />
          {flows.conservation.ledger_checks.map((c) => (
            <KV key={c.check_id} k={c.check_id.replace("TRANSACTION_CONSERVATION:", "ledger ")} v={`${c.by_status.validated ?? 0}/${c.n} validated`} />
          ))}
        </div>
        {ti && (
          <div>
            <div className="eyebrow mb-1">Treasury cash identity</div>
            <p className="mb-1 font-mono text-[10.5px] text-slate-500">{ti.identity}</p>
            <KV k="Net DTS ledger flow" v={<Signed value={ti.treasury_net_ledger_flow_trillions}>{fmtT(ti.treasury_net_ledger_flow_trillions, { signed: true })}</Signed>} />
            <KV k="ΔTGA (stock)" v={<Signed value={ti.tga_stock_change_trillions}>{fmtT(ti.tga_stock_change_trillions, { signed: true })}</Signed>} />
            <KV k="Difference" v={`${(ti.difference_trillions * 1e6).toFixed(0)} $M`} />
            <KV k="Status" v={<QualityBadge status={ti.status} />} />
          </div>
        )}
        <ExportLink label="Sector flows CSV" params={{ dataset: "flows" }}
          className="inline-flex rounded-full border border-line px-3 py-1 font-mono text-[10.5px] text-slate-300 hover:text-cyan-300" />
      </div>
    </div>
  );
}
