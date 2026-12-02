"use client";

import { useMemo, useState } from "react";

import { coverageLabel, fmtSide, fmtT, humanize, isNum, sectorLabel, shortDate } from "@/lib/format";
import type { BalanceSheets, FlowPipe, Flows, NetPair, SectorSheet, StockChange } from "@/lib/types";

import { ErrorBox, KV, Loading, Panel, QualityBadge, Segmented, Signed } from "./ui";

// ---- layout -------------------------------------------------------------------------------
type NodeId = "federal_reserve" | "us_treasury" | "commercial_banks" | "households_nonfinancial_firms" | "foreign_sector" | "residual";
const NODES: { id: NodeId; x: number; y: number; title: string }[] = [
  { id: "federal_reserve", x: 500, y: 92, title: "Federal Reserve" },
  { id: "us_treasury", x: 150, y: 300, title: "US Treasury" },
  { id: "commercial_banks", x: 850, y: 300, title: "Commercial Banks" },
  { id: "residual", x: 500, y: 300, title: "Residual / Unallocated" },
  { id: "households_nonfinancial_firms", x: 285, y: 520, title: "Households & Nonfin. Firms" },
  { id: "foreign_sector", x: 715, y: 520, title: "Foreign Sector" },
];
const NODE_W = 220;
const NODE_H = 112;
const toNode = (sector: string): NodeId =>
  sector === "residual_sector" || sector === "unallocated" ? "residual" : (sector as NodeId);

const CATEGORY_COLOR: Record<string, string> = {
  tax_receipts: "#fbbf24", // drain
  debt_financing: "#22d3ee",
  other_government_cash: "#34d399", // injection
  social_benefits: "#34d399",
  tax_refunds: "#6ee7b7",
  interest: "#2dd4bf",
  fed_remittance: "#a78bfa",
  trade: "#fb7185",
  imports: "#fb7185",
  exports: "#34d399",
  statistical_discrepancy: "#71717a",
  WALCL: "#38bdf8",
  WRESBAL: "#818cf8",
  DTS_TGA_CLOSE: "#f59e0b",
  RRPONTSYD: "#94a3b8",
  TOTBKCR: "#4ade80",
};

type Edge =
  | { kind: "net"; key: string; from: NodeId; to: NodeId; value: number; color: string; label: string; data: NetPair }
  | { kind: "gross"; key: string; from: NodeId; to: NodeId; value: number; color: string; label: string; data: FlowPipe }
  | { kind: "stock"; key: string; from: NodeId; to: NodeId; value: number; color: string; label: string; data: StockChange };

type Selection = { type: "node"; id: NodeId } | { type: "edge"; edge: Edge } | null;

function buildEdges(flows: Flows, mode: "net" | "gross", showStock: boolean): Edge[] {
  const edges: Edge[] = [];
  if (mode === "net") {
    for (const n of flows.net_pairs) {
      const from = toNode(n.net_from);
      const to = toNode(n.net_to);
      if (from === to || n.category === "statistical_discrepancy" || !(n.net_annualized_trillions_per_year > 0)) continue;
      edges.push({
        kind: "net", key: `net:${n.pair.join("-")}:${n.category}`, from, to, value: n.net_annualized_trillions_per_year,
        color: CATEGORY_COLOR[n.category] ?? "#a1a1aa", label: n.category === "trade" ? "Net imports (leakage)" : n.category_label, data: n,
      });
    }
  } else {
    for (const p of flows.pipes) {
      const from = toNode(p.from);
      const to = toNode(p.to);
      if (from === to || p.category === "statistical_discrepancy") continue;
      edges.push({
        kind: "gross", key: `gross:${p.id}`, from, to, value: p.annualized_trillions_per_year,
        color: CATEGORY_COLOR[p.category] ?? "#a1a1aa", label: p.category_label, data: p,
      });
    }
  }
  if (showStock) {
    for (const c of flows.stock_changes) {
      if (!isNum(c.annualized_trillions_per_year) || c.annualized_trillions_per_year === 0) continue;
      const pos = c.annualized_trillions_per_year > 0;
      const from = toNode(pos ? c.from : c.to);
      const to = toNode(pos ? c.to : c.from);
      if (from === to) continue;
      edges.push({
        kind: "stock", key: `stock:${c.series_id}`, from, to, value: Math.abs(c.annualized_trillions_per_year),
        color: CATEGORY_COLOR[c.series_id] ?? "#a1a1aa", label: c.label, data: c,
      });
    }
  }
  return edges;
}

function geometry(edges: Edge[]) {
  const pos = Object.fromEntries(NODES.map((n) => [n.id, n]));
  const groups: Record<string, Edge[]> = {};
  for (const e of edges) {
    const k = [e.from, e.to].sort().join("|");
    (groups[k] ??= []).push(e);
  }
  return edges.map((e) => {
    const k = [e.from, e.to].sort().join("|");
    const g = groups[k];
    const i = g.indexOf(e);
    const a = pos[e.from];
    const b = pos[e.to];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    // normal relative to a canonical direction so parallel edges fan out consistently
    const canon = [e.from, e.to].sort()[0] === e.from ? 1 : -1;
    const nx = (-dy / len) * canon;
    const ny = (dx / len) * canon;
    const offset = (i - (g.length - 1) / 2) * 68 + (g.length === 1 ? 22 : 0);
    const cx = (a.x + b.x) / 2 + nx * offset;
    const cy = (a.y + b.y) / 2 + ny * offset;
    const mx = 0.25 * a.x + 0.5 * cx + 0.25 * b.x;
    const my = 0.25 * a.y + 0.5 * cy + 0.25 * b.y;
    const tx = b.x - a.x;
    const ty = b.y - a.y;
    const angle = (Math.atan2(ty, tx) * 180) / Math.PI;
    // label sits beside its own curve, on the side it bulges toward, so parallel pipes never collide
    const side = offset === 0 ? 1 : Math.sign(offset);
    return { e, d: `M ${a.x} ${a.y} Q ${cx} ${cy} ${b.x} ${b.y}`, mx, my, angle, nx: nx * side, ny: ny * side };
  });
}

// ---- component ----------------------------------------------------------------------------------
export function FlowRadar({ flows, flowsError, sheets, sheetsError }: {
  flows: Flows | null;
  flowsError: string | null;
  sheets: BalanceSheets | null;
  sheetsError: string | null;
}) {
  const [mode, setMode] = useState<"net" | "gross">("net");
  const [showStock, setShowStock] = useState(true);
  const [sel, setSel] = useState<Selection>(null);

  const edges = useMemo(() => (flows ? buildEdges(flows, mode, showStock) : []), [flows, mode, showStock]);
  const geo = useMemo(() => geometry(edges), [edges]);
  const vmax = Math.max(1e-9, ...edges.map((e) => e.value));
  const width = (v: number) => 1.5 + 15 * Math.sqrt(v / vmax);

  const sheetBy = useMemo(() => Object.fromEntries((sheets?.sectors ?? []).map((s) => [s.sector, s])), [sheets]);

  return (
    <Panel
      title="View 1 · Five-Sector Money-Flow Radar"
      subtitle={
        flows
          ? `Ledger flows annualized ($T/yr): DTS ${flows.coverage[0]?.period_start ?? ""} → ${flows.coverage[0]?.period_end ?? ""}; trade = latest 4 BEA quarters. Balance sheets: ${sheets?.snapshot_date ?? "…"}`
          : "Annualized sector flows and signed balance-sheet positions"
      }
      actions={
        <>
          <Segmented<"net" | "gross">
            ariaLabel="Flow netting"
            value={mode}
            onChange={setMode}
            options={[
              { value: "net", label: "Net" },
              { value: "gross", label: "Gross" },
            ]}
          />
          <button
            onClick={() => setShowStock((v) => !v)}
            aria-pressed={showStock}
            className={`border px-2.5 py-1 font-mono text-[11px] uppercase tracking-wider ${
              showStock ? "border-sky-700 text-sky-300" : "border-zinc-700 text-zinc-500"
            }`}
          >
            Stock changes {showStock ? "on" : "off"}
          </button>
        </>
      }
    >
      {flowsError && <ErrorBox error={flowsError} />}
      {sheetsError && <ErrorBox error={sheetsError} />}
      {!flows && !flowsError && <Loading label="Loading sector flows" />}
      {flows && (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
          <div className="overflow-x-auto">
            <svg viewBox="0 0 1000 610" className="min-w-[720px]" role="img" aria-label="Sector money-flow network">
              <defs>
                <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
                  <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#18181b" strokeWidth="1" />
                </pattern>
              </defs>
              <rect width="1000" height="610" fill="url(#grid)" />
              {/* pipes */}
              {geo.map(({ e, d, mx, my, angle, nx, ny }) => {
                const active = sel?.type === "edge" && sel.edge.key === e.key;
                const dim = sel && !active && !(sel.type === "node" && (e.from === sel.id || e.to === sel.id));
                return (
                  <g
                    key={e.key}
                    className="cursor-pointer"
                    opacity={dim ? 0.18 : 1}
                    onClick={() => setSel({ type: "edge", edge: e })}
                  >
                    <path d={d} fill="none" stroke={e.color} strokeOpacity={0.16} strokeWidth={width(e.value) + 6} />
                    <path
                      d={d}
                      fill="none"
                      stroke={e.color}
                      strokeWidth={width(e.value)}
                      strokeLinecap="round"
                      className={e.kind === "stock" ? "flow-dash flow-dash-stock" : "flow-dash"}
                    />
                    <path d={d} fill="none" stroke="transparent" strokeWidth={Math.max(16, width(e.value) + 8)} />
                    <g transform={`translate(${mx} ${my}) rotate(${angle})`}>
                      <polygon points="-7,-6 7,0 -7,6" fill={e.color} />
                    </g>
                    <text
                      x={mx + nx * (width(e.value) / 2 + 16)}
                      y={my + ny * (width(e.value) / 2 + 16) + 4}
                      textAnchor="middle"
                      className="fill-zinc-200 font-mono"
                      fontSize="11"
                      paintOrder="stroke"
                      stroke="#09090b"
                      strokeWidth="4"
                    >
                      {fmtT(e.value, { perYear: true })}
                    </text>
                  </g>
                );
              })}
              {/* nodes */}
              {NODES.map((n) => (
                <foreignObject key={n.id} x={n.x - NODE_W / 2} y={n.y - NODE_H / 2} width={NODE_W} height={NODE_H}>
                  <NodeCard
                    id={n.id}
                    title={n.title}
                    sheet={n.id === "residual" ? undefined : sheetBy[n.id]}
                    residual={n.id === "residual" ? [sheetBy["residual_sector"], sheetBy["unallocated"]] : undefined}
                    selected={sel?.type === "node" && sel.id === n.id}
                    onClick={() => setSel({ type: "node", id: n.id })}
                  />
                </foreignObject>
              ))}
            </svg>
            <Legend />
          </div>
          <Inspector sel={sel} flows={flows} sheets={sheets} sheetBy={sheetBy} onClear={() => setSel(null)} />
        </div>
      )}
    </Panel>
  );
}

function NodeCard({ id, title, sheet, residual, selected, onClick }: {
  id: NodeId;
  title: string;
  sheet?: SectorSheet;
  residual?: (SectorSheet | undefined)[];
  selected: boolean;
  onClick: () => void;
}) {
  const ring = selected ? "border-cyan-400" : "border-zinc-700 hover:border-zinc-500";
  return (
    <button
      onClick={onClick}
      aria-label={`Inspect ${title}`}
      className={`h-full w-full border bg-zinc-950/95 px-2.5 py-1.5 text-left transition-colors ${ring}`}
      data-node={id}
    >
      <div className="flex items-center justify-between gap-1">
        <span className="truncate text-[11px] font-semibold text-zinc-100">{title}</span>
        <QualityBadge status={residual ? "provisional" : sheet?.quality_status} />
      </div>
      {residual ? (
        <div className="mt-1 space-y-0.5 font-mono text-[10.5px] leading-tight">
          {residual.map((s) =>
            s ? (
              <div key={s.sector} className="flex justify-between">
                <span className="text-zinc-500">{s.sector === "unallocated" ? "Unallocated net" : "Residual (measured)"}</span>
                <Signed value={s.net_financial_position_trillions ?? s.measured_net_trillions}>
                  {fmtT(s.net_financial_position_trillions ?? s.measured_net_trillions, { signed: true })}
                </Signed>
              </div>
            ) : null,
          )}
          <div className="text-[9.5px] leading-tight text-zinc-500">Unidentified counterparties (DTS, WALCL issuers)</div>
        </div>
      ) : sheet && sheet.line_items.length > 0 ? (
        <div className="mt-1 grid grid-cols-2 gap-x-2 font-mono text-[10.5px] leading-tight">
          <span className="text-zinc-500">Assets</span>
          <span className={`text-right tabular-nums ${isNum(sheet.assets_trillions) ? "text-zinc-200" : "text-zinc-600"}`}>
            {fmtSide(sheet.assets_trillions)}
          </span>
          <span className="text-zinc-500">Liabilities</span>
          <span className={`text-right tabular-nums ${isNum(sheet.liabilities_trillions) ? "text-zinc-200" : "text-zinc-600"}`}>
            {fmtSide(sheet.liabilities_trillions)}
          </span>
          {isNum(sheet.net_financial_position_trillions) ? (
            <>
              <span className="text-zinc-400">Net fin. pos.</span>
              <Signed value={sheet.net_financial_position_trillions} className="text-right text-[12px] font-semibold">
                {fmtT(sheet.net_financial_position_trillions, { signed: true })}
              </Signed>
            </>
          ) : (
            <>
              <span className="text-zinc-500" title={`Net financial position needs both sides measured; ${coverageLabel(sheet.coverage)} measured`}>
                Measured net*
              </span>
              <Signed value={sheet.measured_net_trillions} className="text-right">
                {fmtT(sheet.measured_net_trillions, { signed: true })}
              </Signed>
            </>
          )}
          {!isNum(sheet.net_financial_position_trillions) && (
            <span className="col-span-2 text-[9.5px] text-zinc-600">*{coverageLabel(sheet.coverage)} measured; A − L null</span>
          )}
        </div>
      ) : (
        <div className="mt-2 font-mono text-[10.5px] leading-snug text-zinc-500 [overflow-wrap:anywhere]">
          Net position: <span className="text-zinc-400">null</span>
          <div>{sheet?.missing_inputs.length ? `awaiting ${sheet.missing_inputs.map(humanize).join(", ")}` : "awaiting data"}</div>
        </div>
      )}
    </button>
  );
}

function Legend() {
  const items: [string, string, boolean][] = [
    ["Treasury spending / benefits (injection)", CATEGORY_COLOR.other_government_cash, false],
    ["Tax receipts (drain)", CATEGORY_COLOR.tax_receipts, false],
    ["Net Treasury debt financing", CATEGORY_COLOR.debt_financing, false],
    ["Net imports (leakage)", CATEGORY_COLOR.trade, false],
    ["Fed remittance", CATEGORY_COLOR.fed_remittance, false],
    ["Fed QE/QT (ΔWALCL)", CATEGORY_COLOR.WALCL, true],
    ["Bank credit creation (ΔTOTBKCR)", CATEGORY_COLOR.TOTBKCR, true],
    ["TGA settlement (ΔTGA)", CATEGORY_COLOR.DTS_TGA_CLOSE, true],
  ];
  return (
    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-zinc-400">
      {items.map(([l, c, dashed]) => (
        <span key={l} className="inline-flex items-center gap-1.5">
          <svg width="22" height="6" aria-hidden>
            <line x1="0" y1="3" x2="22" y2="3" stroke={c} strokeWidth="3" strokeDasharray={dashed ? "3 3" : undefined} />
          </svg>
          {l}
        </span>
      ))}
      <span className="text-zinc-600">Width ∝ √($T/yr). Dashed = stock change, not a ledger transaction.</span>
    </div>
  );
}

// ---- inspector ----------------------------------------------------------------------------------------
function Inspector({ sel, flows, sheets, sheetBy, onClear }: {
  sel: Selection;
  flows: Flows;
  sheets: BalanceSheets | null;
  sheetBy: Record<string, SectorSheet>;
  onClear: () => void;
}) {
  const ti = flows.conservation.treasury_cash_identity;
  return (
    <aside className="border border-zinc-800 bg-zinc-900/30 p-3 text-xs" aria-live="polite">
      <div className="mb-2 flex items-center justify-between">
        <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-zinc-500">Inspector</span>
        {sel && (
          <button onClick={onClear} className="font-mono text-[10px] uppercase text-zinc-500 hover:text-zinc-200">
            clear ✕
          </button>
        )}
      </div>
      {!sel && (
        <div className="space-y-3">
          <p className="text-zinc-400">Click a sector node or a flow pipe to inspect its subledger, identity check and source series.</p>
          <div>
            <div className="mb-1 font-semibold text-zinc-300">Double-entry conservation</div>
            <KV k="Σ sector net (period)" v={fmtT(flows.conservation.sum_of_sector_net_period_trillions, { signed: true })} />
            <KV k="Status" v={<QualityBadge status={flows.conservation.balanced ? "validated" : "reconciliation_failed"} />} />
            {flows.conservation.ledger_checks.map((c) => (
              <KV key={c.check_id} k={c.check_id.replace("TRANSACTION_CONSERVATION:", "ledger: ")} v={`${c.by_status.validated ?? 0}/${c.n} validated`} />
            ))}
          </div>
          {ti && (
            <div>
              <div className="mb-1 font-semibold text-zinc-300">Treasury cash identity</div>
              <p className="mb-1 text-[11px] text-zinc-500">{ti.identity}</p>
              <KV k="Net DTS ledger flow" v={fmtT(ti.treasury_net_ledger_flow_trillions, { signed: true })} />
              <KV k="ΔTGA (stock)" v={fmtT(ti.tga_stock_change_trillions, { signed: true })} />
              <KV k="Difference" v={`${(ti.difference_trillions * 1e6).toFixed(0)} $M`} />
              <KV k="Status" v={<QualityBadge status={ti.status} />} />
            </div>
          )}
          <ul className="list-disc space-y-1 pl-4 text-[11px] text-zinc-500">
            {flows.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      )}
      {sel?.type === "edge" && <EdgeDetail edge={sel.edge} flows={flows} />}
      {sel?.type === "node" && <NodeDetail id={sel.id} flows={flows} sheets={sheets} sheetBy={sheetBy} />}
    </aside>
  );
}

function EdgeDetail({ edge, flows }: { edge: Edge; flows: Flows }) {
  if (edge.kind === "stock") {
    const c = edge.data;
    return (
      <div className="space-y-1">
        <div className="text-sm font-semibold text-zinc-100">{c.label}</div>
        <p className="text-[11px] text-zinc-500">{c.explanation}</p>
        <KV k="Series" v={c.series_id} />
        <KV k="Start" v={`${shortDate(c.start_date)} · ${fmtT(c.start_value_trillions ?? null)}`} />
        <KV k="End" v={`${shortDate(c.end_date)} · ${fmtT(c.end_value_trillions ?? null)}`} />
        <KV k="Change" v={<Signed value={c.change_trillions}>{fmtT(c.change_trillions, { signed: true })}</Signed>} />
        <KV k="Annualized" v={<Signed value={c.annualized_trillions_per_year}>{fmtT(c.annualized_trillions_per_year, { signed: true, perYear: true })}</Signed>} />
        <KV k="Quality" v={<QualityBadge status={c.quality_status} />} />
      </div>
    );
  }
  const pipes =
    edge.kind === "gross"
      ? [edge.data]
      : flows.pipes.filter((p) => {
          const n = edge.data;
          const cat = p.category === "exports" || p.category === "imports" ? "trade" : p.category;
          return cat === n.category && [p.from, p.to].sort().join() === [...n.pair].sort().join();
        });
  return (
    <div className="space-y-2">
      <div className="text-sm font-semibold text-zinc-100">{edge.label}</div>
      <div className="font-mono text-[11px] text-zinc-400">
        {sectorLabel(edge.kind === "net" ? edge.data.net_from : edge.data.from)} → {sectorLabel(edge.kind === "net" ? edge.data.net_to : edge.data.to)}
      </div>
      {edge.kind === "net" && (
        <>
          <KV k="Net annualized" v={fmtT(edge.data.net_annualized_trillions_per_year, { perYear: true })} />
          <KV k="Gross (both directions)" v={fmtT(edge.data.gross_annualized_trillions_per_year, { perYear: true })} />
        </>
      )}
      {pipes.map((p) => (
        <div key={p.id} className="border-t border-zinc-800 pt-2">
          <div className="mb-1 font-mono text-[11px] text-zinc-300">
            {sectorLabel(p.from)} → {sectorLabel(p.to)} · {p.category_label}
          </div>
          <KV k="Period actual" v={`${fmtT(p.amount_period_trillions)} (${p.period_start} → ${p.period_end})`} />
          <KV k="Annualized" v={fmtT(p.annualized_trillions_per_year, { perYear: true })} />
          <KV k="Transactions" v={p.n_transactions.toLocaleString()} />
          <KV k="Counterparty" v={<QualityBadge status={p.counterparty_status} />} />
          <KV k="Verified amount" v={fmtT(p.verified_amount_trillions)} />
          <KV k="Source" v={`${p.source} · ${p.instrument}`} />
          {Object.entries(p.by_status).map(([k, v]) => (
            <KV key={k} k={`  status: ${k}`} v={fmtT(v)} />
          ))}
          <div className="mt-1 text-[11px] text-zinc-500">Top source line items</div>
          <ul className="font-mono text-[10.5px] text-zinc-400">
            {p.top_source_references.slice(0, 6).map((r) => (
              <li key={r.reference} className="flex justify-between gap-2">
                <span className="truncate">{r.reference}</span>
                <span className="tabular-nums">{fmtT(r.amount_period_trillions)}</span>
              </li>
            ))}
          </ul>
          <div className="mt-1 text-[10px] text-zinc-600">rule: {p.classification_rules.join(" | ")}</div>
        </div>
      ))}
    </div>
  );
}

function NodeDetail({ id, flows, sheets, sheetBy }: {
  id: NodeId;
  flows: Flows;
  sheets: BalanceSheets | null;
  sheetBy: Record<string, SectorSheet>;
}) {
  const ids = id === "residual" ? ["residual_sector", "unallocated"] : [id];
  return (
    <div className="space-y-3">
      {ids.map((sid) => {
        const s = sheetBy[sid];
        const f = flows.sectors.find((x) => x.sector === sid);
        return (
          <div key={sid} className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-zinc-100">{s?.label ?? sectorLabel(sid)}</span>
              <QualityBadge status={s?.quality_status} />
            </div>
            <div className="font-mono text-[10px] text-zinc-500">Balance sheet as of {sheets?.snapshot_date ?? "—"}</div>
            {s && (
              <>
                <KV k="Assets" v={fmtSide(s.assets_trillions)} />
                <KV k="Liabilities" v={fmtSide(s.liabilities_trillions)} />
                <KV
                  k="Net financial position (A − L)"
                  v={
                    isNum(s.net_financial_position_trillions) ? (
                      <Signed value={s.net_financial_position_trillions}>{fmtT(s.net_financial_position_trillions, { signed: true })}</Signed>
                    ) : (
                      <span className="text-zinc-500">null · {coverageLabel(s.coverage)} measured</span>
                    )
                  }
                />
                {!isNum(s.net_financial_position_trillions) && isNum(s.measured_net_trillions) && (
                  <KV
                    k={`Measured net (${coverageLabel(s.coverage)})`}
                    v={<Signed value={s.measured_net_trillions}>{fmtT(s.measured_net_trillions, { signed: true })}</Signed>}
                  />
                )}
                <KV k="Identity A = L + E" v={<QualityBadge status={s.reconciliation_status} />} />
                <KV k="Identity residual" v={s.identity_residual_trillions === null ? "—" : s.identity_residual_trillions.toExponential(1)} />
                {s.missing_inputs.length > 0 && <KV k="Missing inputs" v={s.missing_inputs.join(", ")} />}
                <table className="mt-1 w-full font-mono text-[10.5px]">
                  <thead className="text-zinc-500">
                    <tr>
                      <th className="text-left font-normal">Line item</th>
                      <th className="text-right font-normal">$T (signed)</th>
                      <th className="text-right font-normal">Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.line_items.map((li) => (
                      <tr key={li.instrument} className="border-t border-zinc-900" title={li.note}>
                        <td className="py-0.5 text-zinc-300">
                          {humanize(li.instrument)} <span className="text-zinc-600">({li.side})</span>
                        </td>
                        <td className="text-right">
                          <Signed value={li.amount_trillions}>{fmtT(li.amount_trillions, { signed: true })}</Signed>
                        </td>
                        <td className="text-right text-zinc-500">
                          {li.source}
                          {li.input?.observation_date && <div className="text-[9.5px] text-zinc-600">{li.input.observation_date} · {li.input.age_days}d</div>}
                        </td>
                      </tr>
                    ))}
                    {s.balancing_item.map((b) => (
                      <tr key={b.instrument} className="border-t border-dashed border-zinc-800 text-zinc-500" title={b.note}>
                        <td className="py-0.5 italic">{humanize(b.instrument)} (derived)</td>
                        <td className="text-right">
                          {isNum(b.equity_value_trillions) ? (
                            <Signed value={b.equity_value_trillions}>{fmtT(b.equity_value_trillions, { signed: true })}</Signed>
                          ) : (
                            "not data"
                          )}
                        </td>
                        <td className="text-right text-[9.5px]">{b.interpretation}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
            {f && f.has_ledger_flows && (
              <div className="pt-1">
                <div className="text-[11px] text-zinc-500">Ledger flows (annualized)</div>
                <KV k="Inflows" v={fmtT(f.inflow_annualized, { perYear: true })} />
                <KV k="Outflows" v={fmtT(f.outflow_annualized, { perYear: true })} />
                <KV k="Net" v={<Signed value={f.net_annualized}>{fmtT(f.net_annualized, { signed: true, perYear: true })}</Signed>} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
