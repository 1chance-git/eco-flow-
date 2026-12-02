"use client";

import { useState } from "react";

import { FlowRadar } from "@/components/FlowRadar";
import { GaugeGrid } from "@/components/GaugeGrid";
import { HeaderBar } from "@/components/HeaderBar";
import { KpiStrip } from "@/components/KpiStrip";
import { LedgerAudit } from "@/components/LedgerAudit";
import { TimeSeriesExplorer } from "@/components/TimeSeriesExplorer";
import { useApi } from "@/lib/api";
import type { BalanceSheets, Flows, Gauges, Overview, Reconciliation, SnapshotKey } from "@/lib/types";

export default function RadarPage() {
  const [snapshot, setSnapshot] = useState<SnapshotKey>("quarter_end");
  const overview = useApi<Overview>("/macro/overview");
  const recon = useApi<Reconciliation>("/macro/reconciliation");
  const flows = useApi<Flows>("/macro/flows");
  const gauges = useApi<Gauges>("/macro/gauges");
  const sheets = useApi<BalanceSheets>(`/macro/balance-sheets?as_of=${snapshot}`);

  return (
    <>
      <HeaderBar
        recon={recon.data}
        snapshot={snapshot}
        onSnapshot={setSnapshot}
        snapshots={sheets.data?.available_snapshots ?? null}
      />
      <main className="mx-auto max-w-[1600px] space-y-4 py-4 pl-[max(16px,env(safe-area-inset-left,0px))] pr-[max(16px,env(safe-area-inset-right,0px))]">
        <KpiStrip data={overview.data} error={overview.error} />
        <FlowRadar flows={flows.data} flowsError={flows.error} sheets={sheets.data} sheetsError={sheets.error} />
        <GaugeGrid data={gauges.data} error={gauges.error} />
        <TimeSeriesExplorer />
        <LedgerAudit
          sheets={sheets.data}
          sheetsError={sheets.error}
          recon={recon.data}
          reconError={recon.error}
          snapshot={snapshot}
        />
        <footer className="border-t border-zinc-900 py-4 font-mono text-[10.5px] text-zinc-600">
          Read-only analytical monitor. All figures are read from the BLOCK 01 store ({overview.data?.meta.database ?? "—"}); null values are
          shown as Awaiting Data and are never imputed. No forecasts, no policy controls, no trading signals.
        </footer>
      </main>
    </>
  );
}
