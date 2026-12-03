// Multi-quarter macro figures: one value per calendar quarter, aligned strictly to the quarter
// (no carrying a stale observation forward). Every value is a persisted observation or a
// BLOCK 02 derived series point; anything outside its alignment window is null -> Awaiting Data.
import type { TSPoint, Timeseries } from "./types";

export interface TableRow {
  id: string;
  label: string;
  basis: "REPORTED" | "DERIVED";
  unit: "T" | "T/yr" | "bps" | "%";
  signed?: boolean;
  /** how an observation is matched to a quarter (see `pick`) */
  align: "quarter_start" | "last_month" | "within_days";
  days?: number;
  note: string;
}

export const TABLE_ROWS: TableRow[] = [
  { id: "GDP", label: "Nominal GDP (SAAR)", basis: "REPORTED", unit: "T", align: "quarter_start", note: "FRED GDP, quarterly SAAR" },
  { id: "M2SL", label: "M2 money supply", basis: "REPORTED", unit: "T", align: "last_month", note: "FRED M2SL, last month of the quarter" },
  { id: "WALCL", label: "Fed total assets", basis: "REPORTED", unit: "T", align: "within_days", days: 7, note: "FRED WALCL, last Wednesday on or before quarter-end" },
  { id: "DTS_TGA_CLOSE", label: "TGA balance", basis: "REPORTED", unit: "T", align: "within_days", days: 4, note: "Treasury DTS closing balance, last business day of the quarter" },
  { id: "derived:YC_10_2_BPS", label: "10Y − 2Y spread", basis: "DERIVED", unit: "bps", signed: true, align: "within_days", days: 5, note: "DGS10 − DGS2 at quarter-end" },
  { id: "derived:BUDGET_BALANCE_T12M", label: "Federal budget balance, T12M", basis: "DERIVED", unit: "T/yr", signed: true, align: "last_month", note: "Receipts − outlays over 12 months to quarter-end (MTS); < 0 = deficit" },
  { id: "derived:PAS", label: "Productive CapEx / GDP", basis: "DERIVED", unit: "%", align: "quarter_start", note: "(structures + equipment + IP) / GDP, BEA NIPA" },
  { id: "derived:UPR", label: "Corporate profit retention", basis: "DERIVED", unit: "%", align: "quarter_start", note: "Undistributed / after-tax profits, BEA economic basis" },
];

export const TABLE_SERIES = TABLE_ROWS.map((r) => r.id).join(",");
export const TABLE_PATH = `/macro/timeseries?series=${encodeURIComponent(TABLE_SERIES)}&window=5y`;
export const TABLE_CSV = { dataset: "timeseries", series: TABLE_SERIES, window: "5y" };

export interface Quarter {
  label: string; // "Q3 2026"
  start: string; // 2026-07-01
  end: string; // 2026-09-30
  lastMonth: string; // 2026-09 (YYYY-MM)
}

const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);

/** The `n` most recent calendar quarters that had fully ended by `asOf` (oldest first). */
export function lastQuarters(asOf: string, n = 6): Quarter[] {
  const y = Number(asOf.slice(0, 4));
  const m = Number(asOf.slice(5, 7));
  let q = Math.floor((m - 1) / 3); // current quarter index 0..3 -> the previous one has ended
  let yr = y;
  const out: Quarter[] = [];
  for (let i = 0; i < n; i++) {
    q -= 1;
    if (q < 0) {
      q = 3;
      yr -= 1;
    }
    const sm = q * 3 + 1;
    out.unshift({ label: `Q${q + 1} ${yr}`, start: iso(yr, sm, 1), end: iso(yr, sm + 3, 0), lastMonth: iso(yr, sm + 2, 1).slice(0, 7) });
  }
  return out;
}

/** The calendar quarter containing an ISO date. */
export function quarterOf(d: string): Quarter {
  const y = Number(d.slice(0, 4));
  const q = Math.floor((Number(d.slice(5, 7)) - 1) / 3);
  const sm = q * 3 + 1;
  return { label: `Q${q + 1} ${y}`, start: iso(y, sm, 1), end: iso(y, sm + 3, 0), lastMonth: iso(y, sm + 2, 1).slice(0, 7) };
}

/** Value of a table row in the quarter that ends on a balance-sheet snapshot date (strict alignment). */
export function valueAtQuarterEnd(rowId: string, ts: Timeseries | null, snapshotDate: string): number | null {
  const row = TABLE_ROWS.find((r) => r.id === rowId);
  if (!row) return null;
  return pick(row, tableSeries(ts)[rowId], quarterOf(snapshotDate))?.value ?? null;
}

const DAY = 86_400_000;

/** Strict quarter alignment. Returns the matched point or null (never the nearest stale value). */
export function pick(row: TableRow, pts: TSPoint[] | undefined, q: Quarter): TSPoint | null {
  const ok = (pts ?? []).filter((p) => p.value !== null && Number.isFinite(p.value));
  if (row.align === "quarter_start") return ok.find((p) => p.date.slice(0, 10) === q.start) ?? null;
  if (row.align === "last_month") {
    const inMonth = ok.filter((p) => p.date.slice(0, 7) === q.lastMonth);
    return inMonth[inMonth.length - 1] ?? null;
  }
  const end = Date.parse(`${q.end}T00:00:00Z`);
  const lo = end - (row.days ?? 0) * DAY;
  const within = ok.filter((p) => {
    const t = Date.parse(`${p.date.slice(0, 10)}T00:00:00Z`);
    return t <= end && t >= lo;
  });
  return within[within.length - 1] ?? null;
}

export function fmtCell(row: TableRow, v: number): string {
  const sign = v < 0 ? "−" : row.signed && v > 0 ? "+" : "";
  const a = Math.abs(v);
  switch (row.unit) {
    case "T":
      return `${sign}$${a.toFixed(2)}T`;
    case "T/yr":
      return `${sign}$${a.toFixed(2)}T/yr`;
    case "bps":
      return `${sign}${a.toFixed(0)} bps`;
    case "%":
      return `${sign}${a.toFixed(1)}%`;
  }
}

export function tableSeries(ts: Timeseries | null): Record<string, TSPoint[]> {
  return Object.fromEntries((ts?.series ?? []).map((s) => [s.id, s.points]));
}
