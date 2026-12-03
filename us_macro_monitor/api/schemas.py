"""Pydantic response models (drive the OpenAPI schema and validate every response)."""
from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field


class _Open(BaseModel):
    model_config = ConfigDict(extra="allow", ser_json_inf_nan="null")


class RunMeta(_Open):
    database: str
    mode: Optional[str]
    data_vintage: Optional[str]
    run_date: Optional[str]
    sources: dict[str, Any]
    errors: list[dict[str, Any]]


class KPI(_Open):
    id: str
    label: str
    group: str
    value: Optional[float]
    unit: Optional[str]
    display_unit: str
    observation_date: Optional[str]
    release_date: Optional[str]
    vintage_date: Optional[str]
    native_frequency: Optional[str]
    seasonal_adjustment: Optional[str]
    quality_status: str
    source: Optional[str]
    series_ids: list[str]
    derivation: Optional[str]


class OverviewResponse(_Open):
    meta: RunMeta
    kpis: list[KPI]


class FlowPipe(_Open):
    model_config = ConfigDict(extra="allow", populate_by_name=True)
    id: str
    from_: str = Field(alias="from")
    to: str
    category: str
    category_label: str
    instrument: str
    kind: Literal["transaction"]
    source: str
    period_start: str
    period_end: str
    days: int
    amount_period_trillions: float
    annualized_trillions_per_year: float
    n_transactions: int
    counterparty_status: Literal["verified", "provisional", "unallocated"]
    verified_amount_trillions: float
    by_status: dict[str, float]


class StockChange(_Open):
    model_config = ConfigDict(extra="allow", populate_by_name=True)
    series_id: str
    label: str
    from_: str = Field(alias="from")
    to: str
    kind: Literal["stock_change"]
    change_trillions: Optional[float]
    annualized_trillions_per_year: Optional[float]
    quality_status: str


class FlowsResponse(_Open):
    meta: RunMeta
    window_days: int
    coverage: list[dict[str, Any]]
    pipes: list[FlowPipe]
    net_pairs: list[dict[str, Any]]
    sectors: list[dict[str, Any]]
    conservation: dict[str, Any]
    stock_changes: list[StockChange]


class LineItem(_Open):
    instrument: str
    side: Literal["asset", "liability", "equity"]
    amount_trillions: Optional[float]
    source: str
    quality_status: str


class SectorSheet(_Open):
    sector: str
    label: str
    snapshot_date: str
    assets_trillions: Optional[float]
    liabilities_trillions: Optional[float]
    net_financial_position_trillions: Optional[float]
    equity_trillions: Optional[float]
    reconciliation_status: str
    identity_residual_trillions: Optional[float]
    missing_inputs: list[str]
    quality_status: str
    line_items: list[LineItem]


class BalanceSheetsResponse(_Open):
    meta: RunMeta
    as_of: str  # "quarter_end" | "latest" | ISO quarter-end date from quarter_end_history
    snapshot_date: Optional[str]
    available_snapshots: dict[str, Optional[str]]
    quarter_end_history: list[str] = []
    status: str
    sectors: list[SectorSheet]
    instrument_conservation: list[dict[str, Any]]


class GaugeComponent(_Open):
    id: str
    label: str
    unit: str
    value: Optional[float]
    z: Optional[float]
    weight: Optional[float]
    contribution: Optional[float]


class Gauge(_Open):
    gauge_id: str
    label: str
    question: str
    score: Optional[float]
    classification: str
    band: str
    quality_status: str
    components: list[GaugeComponent]
    explanatory: list[dict[str, Any]]
    history: list[dict[str, Any]]
    interpretation: str


class GaugesResponse(_Open):
    meta: RunMeta
    gauges: list[Gauge]


class TSPoint(_Open):
    date: str
    value: Optional[float]
    vintage_date: Optional[str]
    quality_status: str


class TSSeries(_Open):
    id: str
    label: str
    unit: Optional[str]
    frequency: Optional[str]
    source: Optional[str]
    points: list[TSPoint]
    n_points: int


class TimeseriesResponse(_Open):
    meta: RunMeta
    window: str
    start: Optional[str]
    end: Optional[str]
    series: list[TSSeries]
    missing_series: list[str]


class ReconciliationResponse(_Open):
    meta: RunMeta
    quality_summary: dict[str, Any]
    source_health: list[dict[str, Any]]
    bea_resolution: dict[str, Any]
    fred_unit_checks: list[dict[str, Any]]
    checks: list[dict[str, Any]]
    failures: list[dict[str, Any]]
    awaiting_data: list[dict[str, Any]]
