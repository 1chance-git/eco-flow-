// Number formatting. Signs are ALWAYS preserved (no Math.abs on net positions).
// Non-finite or null values render as an em dash and are flagged upstream as Awaiting Data.

export const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const sign = (v: number) => (v < 0 ? "-" : "");

/** Dollar amounts stored in USD trillions. Small magnitudes fall back to $B. */
export function fmtT(v: number | null | undefined, opts: { signed?: boolean; perYear?: boolean; digits?: number } = {}): string {
  if (!isNum(v)) return "—";
  const suffix = opts.perYear ? "/yr" : "";
  const plus = opts.signed && v > 0 ? "+" : "";
  const a = Math.abs(v);
  if (a !== 0 && a < 0.1) return `${plus}${sign(v)}$${(a * 1000).toFixed(a < 0.001 ? 2 : 1)}B${suffix}`;
  return `${plus}${sign(v)}$${a.toFixed(opts.digits ?? 2)}T${suffix}`;
}

export function fmtPct(v: number | null | undefined, digits = 2, signed = false): string {
  if (!isNum(v)) return "—";
  return `${signed && v > 0 ? "+" : ""}${v.toFixed(digits)}%`;
}

export function fmtNum(v: number | null | undefined, digits = 2, signed = false): string {
  if (!isNum(v)) return "—";
  return `${signed && v > 0 ? "+" : ""}${v.toFixed(digits)}`;
}

export function fmtOrdinal(p: number | null | undefined): string {
  if (!isNum(p)) return "—";
  if (p >= 99.5 || p < 0.5) return `${p.toFixed(1)}th`;
  const n = Math.round(p);
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${s}`;
}

/** Format a KPI according to its display unit. */
export function fmtKpi(v: number | null, displayUnit: string): string {
  if (!isNum(v)) return "—";
  switch (displayUnit) {
    case "$T":
    case "$T SAAR":
      return fmtT(v);
    case "$T/yr":
      return fmtT(v, { perYear: true });
    case "%":
      return fmtPct(v, 2);
    case "% GDP":
      return fmtPct(v, 1);
    case "bps":
      return `${v > 0 ? "+" : ""}${v.toFixed(0)} bps`;
    case "ratio":
      return v.toFixed(3);
    default:
      return fmtNum(v);
  }
}

export function fmtUnitValue(v: number | null, unit: string | null): string {
  if (!isNum(v)) return "—";
  if (!unit) return fmtNum(v);
  if (unit.startsWith("trillions_usd")) return fmtT(v, { perYear: unit.endsWith("per_year") });
  if (unit === "percent" || unit === "%") return fmtPct(v);
  if (unit === "bps") return `${v.toFixed(0)} bps`;
  return fmtNum(v, 3);
}

export const shortDate = (d: string | null | undefined) => (d ? d.slice(0, 10) : "—");

export function sectorLabel(id: string): string {
  return (
    {
      federal_reserve: "Federal Reserve",
      us_treasury: "US Treasury",
      commercial_banks: "Commercial Banks",
      households_nonfinancial_firms: "Households & Nonfin. Firms",
      foreign_sector: "Foreign Sector",
      residual_sector: "Residual Sector",
      unallocated: "Unallocated",
    } as Record<string, string>
  )[id] ?? id;
}

/** Measured side total, or an explicit "not measured" marker (never an imputed 0). */
export const fmtSide = (v: number | null | undefined) => (isNum(v) ? fmtT(v) : "not measured");

export const coverageLabel = (c: string) =>
  ({ liabilities_only: "liabilities only", assets_only: "assets only", both_sides: "both sides", none: "no positions" })[c] ?? c;

export const humanize = (s: string) => s.replace(/_/g, " ");
