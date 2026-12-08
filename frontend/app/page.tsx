"use client";

import { useMemo, useState } from "react";

import { FlowChannels } from "@/components/FlowChannels";
import { LedgerAudit } from "@/components/LedgerAudit";
import { MacroAudit } from "@/components/MacroAudit";
import { PulseStrip } from "@/components/PulseStrip";
import { QuarterStrip } from "@/components/QuarterStrip";
import { StockFlowRadar } from "@/components/StockFlowRadar";
import { StormGauges } from "@/components/StormGauges";
import { TelemetryHeader } from "@/components/TelemetryHeader";
import { TimeSeriesExplorer } from "@/components/TimeSeriesExplorer";
import { CryptoRadar } from "@/components/crypto/CryptoRadar";
import { CompanyRadar } from "@/components/company/CompanyRadar";
import { CompanyHeader, CompoundingHeader, CryptoHeader, IntelHeader, useView, ViewNav } from "@/components/ViewNav";
import { CompoundingView } from "@/components/compounding/CompoundingView";
import { IntelBriefingRoom } from "@/components/intel/IntelBriefingRoom";
import { useApi } from "@/lib/api";
import { TABLE_PATH, valueAtQuarterEnd } from "@/lib/macroTable";
import type { BalanceSheets, Flows, Gauges, Overview, Reconciliation, SnapshotKey, Timeseries } from "@/lib/types";

type Tab = "flows" | "regimes" | "ledgers";
const TABS: { id: Tab; label: string }[] = [
  { id: "flows", label: "Money-Flow Radar" },
  { id: "regimes", label: "Historical Regimes" },
  { id: "ledgers", label: "Balance Sheet Ledgers & Audit" },
];

export default function RadarPage() {
  const [view, setView] = useView();
  const nav = <ViewNav view={view} onView={setView} />;
  if (view.kind === "intel") {
    return (
      <>
        <IntelHeader nav={nav} />
        <main className="mx-auto max-w-[1480px] space-y-5 pb-10 pt-4 pl-[max(16px,env(safe-area-inset-left,0px))] pr-[max(16px,env(safe-area-inset-right,0px))]">
          <IntelBriefingRoom />
        </main>
      </>
    );
  }
  if (view.kind === "compounding") {
    return (
      <>
        <CompoundingHeader nav={nav} />
        <main className="mx-auto max-w-[1480px] space-y-5 pb-10 pt-4 pl-[max(16px,env(safe-area-inset-left,0px))] pr-[max(16px,env(safe-area-inset-right,0px))]">
          <CompoundingView tickers={view.tickers} years={view.years} onChange={(t, y) => setView({ kind: "compounding", tickers: t, years: y })} />
        </main>
      </>
    );
  }
  if (view.kind === "crypto") {
    return (
      <>
        <CryptoHeader nav={nav} />
        <main className="mx-auto max-w-[1480px] space-y-5 pb-10 pt-4 pl-[max(16px,env(safe-area-inset-left,0px))] pr-[max(16px,env(safe-area-inset-right,0px))]">
          <CryptoRadar asset={view.asset} onAsset={(a) => setView({ kind: "crypto", asset: a })} />
        </main>
      </>
    );
  }
  if (view.kind === "company") {
    return (
      <>
        <CompanyHeader nav={nav} />
        <main className="mx-auto max-w-[1480px] space-y-5 pb-10 pt-4 pl-[max(16px,env(safe-area-inset-left,0px))] pr-[max(16px,env(safe-area-inset-right,0px))]">
          <CompanyRadar ticker={view.ticker} onTicker={(t) => setView({ kind: "company", ticker: t })} />
        </main>
      </>
    );
  }
  return <MacroPage nav={nav} />;
}

function MacroPage({ nav }: { nav: React.ReactNode }) {
  const [snapshot, setSnapshot] = useState<SnapshotKey>("quarter_end");
  const [tab, setTab] = useState<Tab>("flows");
  const overview = useApi<Overview>("/macro/overview");
  const recon = useApi<Reconciliation>("/macro/reconciliation");
  const flows = useApi<Flows>("/macro/flows");
  const gauges = useApi<Gauges>("/macro/gauges");
  const sheets = useApi<BalanceSheets>(`/macro/balance-sheets?as_of=${snapshot}`);
  const table = useApi<Timeseries>(TABLE_PATH);
  const snapDate = sheets.data?.snapshot_date ?? null;
  const aligned = useMemo(
    () => snapshot !== "latest" && snapDate && table.data
      ? { date: snapDate, budgetT12m: valueAtQuarterEnd("derived:BUDGET_BALANCE_T12M", table.data, snapDate), capexToGdp: valueAtQuarterEnd("derived:PAS", table.data, snapDate) }
      : null,
    [snapshot, snapDate, table.data],
  );

  return (
    <>
      <TelemetryHeader recon={recon.data} snapshot={snapshot} onSnapshot={setSnapshot} snapshots={sheets.data?.available_snapshots ?? null} nav={nav} />
      <main className="mx-auto max-w-[1480px] space-y-5 pb-10 pt-4 pl-[max(16px,env(safe-area-inset-left,0px))] pr-[max(16px,env(safe-area-inset-right,0px))]">
        <QuarterStrip sheets={sheets.data} recon={recon.data} snapshot={snapshot} onSnapshot={setSnapshot} />
        <PulseStrip data={overview.data} error={overview.error} />
        <StockFlowRadar flows={flows.data} flowsError={flows.error} sheets={sheets.data} sheetsError={sheets.error} overview={overview.data} gauges={gauges.data} aligned={aligned} />
        <StormGauges data={gauges.data} error={gauges.error} />
        <MacroAudit flows={flows.data} recon={recon.data} sheets={sheets.data} table={table.data} tableError={table.error} />

        <section aria-label="Detail views" className="space-y-3">
          <div role="tablist" aria-label="Detail views" className="flex gap-1 overflow-x-auto rounded-full border border-line bg-panel/70 p-1">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                id={`tab-${t.id}`}
                aria-selected={tab === t.id}
                aria-controls={`panel-${t.id}`}
                onClick={() => setTab(t.id)}
                className={`shrink-0 whitespace-nowrap rounded-full px-4 py-1.5 text-[12px] font-medium transition-colors ${
                  tab === t.id ? "bg-slate-100 text-ink" : "text-slate-400 hover:text-slate-100"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
            {tab === "flows" && (
              <div className="glass rounded-2xl p-4">
                <FlowChannels flows={flows.data} />
              </div>
            )}
            {tab === "regimes" && <TimeSeriesExplorer />}
            {tab === "ledgers" && (
              <LedgerAudit sheets={sheets.data} sheetsError={sheets.error} recon={recon.data} reconError={recon.error} snapshot={snapshot} />
            )}
          </div>
        </section>

        <footer className="border-t border-line pt-4 font-mono text-[10.5px] leading-relaxed text-slate-500">
          Read-only analytical monitor · every figure is read from the BLOCK 01 store ({overview.data?.meta.database ?? "—"}) · nulls render as Awaiting Data
          or Not Measured and are never imputed · no forecasts, policy controls or trading signals.
        </footer>
      </main>
    </>
  );
}
