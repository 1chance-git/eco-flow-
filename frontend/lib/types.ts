// Types mirroring the read-only FastAPI payloads (us_macro_monitor/api/schemas.py).
// Every numeric field is nullable: null means "Awaiting Data", never zero.

export type Quality =
  | "validated"
  | "provisional"
  | "awaiting_data"
  | "missing"
  | "revised"
  | "unallocated"
  | "reconciliation_failed"
  | string;

export interface RunMeta {
  database: string;
  mode: string | null;
  data_vintage: string | null;
  run_date: string | null;
  sources: Record<string, string>;
  errors: { step: string; error: string }[];
}

export interface KPI {
  id: string;
  label: string;
  group: string;
  value: number | null;
  unit: string | null;
  display_unit: string;
  observation_date: string | null;
  release_date: string | null;
  vintage_date: string | null;
  native_frequency: string | null;
  seasonal_adjustment: string | null;
  quality_status: Quality;
  source: string | null;
  series_ids: string[];
  derivation: string | null;
}

export interface Overview {
  meta: RunMeta;
  kpis: KPI[];
}

export interface FlowPipe {
  id: string;
  from: string;
  to: string;
  category: string;
  category_label: string;
  instrument: string;
  transaction_type: string;
  kind: "transaction";
  source: string;
  period_start: string;
  period_end: string;
  days: number;
  annualization_factor: number;
  amount_period_trillions: number;
  annualized_trillions_per_year: number;
  n_transactions: number;
  by_status: Record<string, number>;
  verified_amount_trillions: number;
  counterparty_status: "verified" | "provisional" | "unallocated";
  top_source_references: { reference: string; amount_period_trillions: number }[];
  classification_rules: string[];
}

export interface NetPair {
  pair: [string, string];
  category: string;
  category_label: string;
  net_from: string;
  net_to: string;
  net_annualized_trillions_per_year: number;
  gross_annualized_trillions_per_year: number;
}

export interface StockChange {
  series_id: string;
  label: string;
  from: string;
  to: string;
  kind: "stock_change";
  start_date?: string | null;
  end_date?: string | null;
  start_value_trillions?: number | null;
  end_value_trillions?: number | null;
  change_trillions: number | null;
  annualized_trillions_per_year: number | null;
  direction?: string | null;
  quality_status: Quality;
  explanation: string;
}

export interface SectorFlow {
  sector: string;
  label: string;
  inflow_annualized: number;
  outflow_annualized: number;
  net_annualized: number;
  inflow_period: number;
  outflow_period: number;
  net_period: number;
  has_ledger_flows: boolean;
}

export interface Flows {
  meta: RunMeta;
  window_days: number;
  coverage: { source: string; period_start: string; period_end: string; days: number; transactions: number }[];
  pipes: FlowPipe[];
  net_pairs: NetPair[];
  sectors: SectorFlow[];
  conservation: {
    sum_of_sector_net_period_trillions: number;
    sum_of_sector_net_annualized_trillions: number;
    balanced: boolean;
    ledger_checks: { check_id: string; n: number; by_status: Record<string, number>; max_abs_residual: number | null }[];
    treasury_cash_identity: {
      treasury_net_ledger_flow_trillions: number;
      tga_stock_change_trillions: number;
      difference_trillions: number;
      tolerance_trillions: number;
      status: Quality;
      identity: string;
    } | null;
  };
  stock_changes: StockChange[];
  notes: string[];
}

export interface InputDiag {
  observation_date?: string;
  period_end_date?: string;
  age_days?: number;
  max_days?: number;
  value_trillions_usd?: number;
  status: string;
}

export interface LineItem {
  instrument: string;
  side: "asset" | "liability" | "equity";
  amount_trillions: number | null;
  unit: string;
  source: string;
  counterparty_verified: boolean;
  quality_status: Quality;
  note: string;
  input: InputDiag | null;
}

export interface SectorSheet {
  sector: string;
  label: string;
  snapshot_date: string;
  assets_trillions: number | null;
  liabilities_trillions: number | null;
  net_financial_position_trillions: number | null;
  equity_trillions: number | null;
  /** Sum of measured signed positions; shown when a side is not measured (labelled, never as net worth). */
  measured_net_trillions: number | null;
  coverage: "both_sides" | "assets_only" | "liabilities_only" | "none";
  balancing_item: {
    instrument: string;
    stored_signed_amount_trillions: number | null;
    interpretation: string;
    equity_value_trillions: number | null;
    quality_status: string;
    note: string;
  }[];
  reconciliation_status: Quality;
  identity_residual_trillions: number | null;
  missing_inputs: string[];
  quality_status: Quality;
  line_items: LineItem[];
}

/** "quarter_end" (latest common quarter-end), "latest", or an ISO date from quarter_end_history. */
export type SnapshotKey = string;

export interface BalanceSheets {
  meta: RunMeta;
  as_of: SnapshotKey;
  snapshot_date: string | null;
  available_snapshots: Record<"quarter_end" | "latest", string | null>;
  quarter_end_history?: string[];
  inputs: Record<string, InputDiag>;
  staleness_policy_days: Record<string, number> | null;
  status: string;
  sectors: SectorSheet[];
  instrument_conservation: { check_id: string; instrument: string; residual: number | null; status: Quality }[];
}

export interface GaugeComponent {
  id: string;
  label: string;
  unit: string;
  value: number | null;
  z: number | null;
  weight: number | null;
  sign?: string;
  contribution: number | null;
  percentile?: number | null;
  classification?: string | null;
  band?: string;
  observation_date?: string | null;
}

export interface Explanatory {
  id: string;
  label: string;
  value: number | null;
  unit: string | null;
  observation_date: string | null;
  quality_status: Quality;
}

export interface Gauge {
  gauge_id: string;
  label: string;
  question: string;
  kind: "composite" | "component_view";
  observation_date: string;
  score: number | null;
  historical_percentile: number | null;
  classification: string;
  band: string;
  direction: "rising" | "falling" | "flat" | "unknown" | string;
  confidence: string;
  lookback: number;
  method: string;
  missing_inputs: string[];
  quality_status: Quality;
  components: GaugeComponent[];
  explanatory: Explanatory[];
  history: { date: string; score: number | null; percentile: number | null; classification: string }[];
  pending_period: { observation_date: string; quality_status: string; missing_inputs: string[] } | null;
  interpretation: string;
  payout?: {
    observation_date: string;
    dividend_payout_ratio: number | null;
    reinvestment_ratio: number | null;
    basis: string;
  } | null;
}

export interface Gauges {
  meta: RunMeta;
  gauges: Gauge[];
}

export interface TSPoint {
  date: string;
  value: number | null;
  vintage_date: string | null;
  quality_status: Quality;
}

export interface TSSeries {
  id: string;
  label: string;
  unit: string | null;
  frequency: string | null;
  source: string | null;
  points: TSPoint[];
  n_points: number;
}

export interface Timeseries {
  meta: RunMeta;
  window: string;
  start: string | null;
  end: string | null;
  series: TSSeries[];
  missing_series: string[];
}

export interface SourceHealth {
  source: string;
  label: string;
  status: string;
  connected: boolean;
  errors: { step: string; error: string }[];
  detail: ({ source: string; series: number; observations: number; latest_observation: string | null; last_retrieved?: string } | null)[];
}

export interface Reconciliation {
  meta: RunMeta;
  quality_summary: {
    residuals_by_status: Record<string, number>;
    raw_observations_by_quality: Record<string, number>;
    stale_or_excluded_inputs: (InputDiag & { snapshot: string; series_id: string })[];
    table_counts: Record<string, number>;
  };
  source_health: SourceHealth[];
  source_notes: Record<string, string>;
  bea_resolution: {
    tables_validated: Record<string, boolean>;
    resolved_lines: { key: string; table: string; line_number: string; description: string; discovery_method: string }[];
  };
  fred_unit_checks: {
    series_id: string;
    title: string | null;
    units_label: string | null;
    native_unit: string | null;
    seasonal_adjustment: string | null;
    last_updated: string | null;
    unit_mismatch: Record<string, string> | null;
    record_count: number;
  }[];
  checks: { check_id: string; n: number; by_status: Record<string, number>; max_abs_residual: number | null }[];
  failures: { check_id: string; observation_date: string; residual: number | null; unit: string; tolerance: number; detail: Record<string, unknown> }[];
  awaiting_data: { check_id: string; observation_date: string; detail: Record<string, unknown> }[];
}

// ---- crypto liquidity & on-chain cash flows (BLOCK CRYPTO-01): UNOFFICIAL market data -----------------------
export interface CryptoKpi {
  id: string;
  label: string;
  value: number | null;
  unit: string;
  display_unit: string;
  observation_date: string | null;
  timestamp_unix: number | null;
  timestamp_utc: string | null;
  status: "ok" | "stale" | "awaiting_data";
  quality_status: string;
  basis: "UNOFFICIAL" | "DERIVED";
  spark_series: string | null;
  note: string;
  net_flow_7d?: number | null;
  net_flow_30d?: number | null;
  flow_date?: string | null;
  daily_fees?: number | null;
  momentum_30d_pct?: number | null;
  classification?: string | null;
  avg_30d?: number | null;
}
export interface CryptoOverview {
  meta: RunMeta;
  source_status: string | null;
  kpis: CryptoKpi[];
  secondary: CryptoKpi[];
  markets: { symbol: string; market_cap_trillions: number | null; volume_24h_trillions: number | null; observation_date: string | null }[];
  total_volume_24h_trillions: number | null;
  checks: { check_id: string; observation_date: string; status: string; residual: number | null; tolerance: number | null; detail: Record<string, unknown> }[];
  attribution: { source: string; url: string; covers: string }[];
  notes: string[];
}
export interface CryptoGaugeResponse {
  meta: RunMeta;
  gauge: Gauge;
  percentile_30d_avg: number | null;
  rsi_btc: { value: number | null; date: string } | null;
  stablecoin_to_m2: { value: number | null; date: string } | null;
}
