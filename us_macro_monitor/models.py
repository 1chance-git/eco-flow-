"""Core data contracts (PART 5) and statistical-concept vocabulary.

Every value in the engine travels with its unit, frequency and statistical
kind so that invalid operations (annualizing a stock, converting a velocity
ratio into dollars, mixing millions with trillions) fail loudly instead of
producing a plausible-looking wrong number.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from enum import Enum
from typing import Any, Optional


class QualityStatus(str, Enum):
    VALIDATED = "validated"
    PROVISIONAL = "provisional"
    REVISED = "revised"
    STALE = "stale"
    MISSING = "missing"
    UNALLOCATED = "unallocated"
    RECONCILIATION_FAILED = "reconciliation_failed"
    AWAITING_DATA = "awaiting_data"


class SeriesKind(str, Enum):
    STOCK = "stock"      # point-in-time quantity
    FLOW = "flow"        # interval transaction
    PRICE = "price"      # price index
    RATE = "rate"        # percent
    RATIO = "ratio"      # dimensionless ratio


class Frequency(str, Enum):
    DAILY = "daily"
    WEEKLY = "weekly"
    MONTHLY = "monthly"
    QUARTERLY = "quarterly"
    ANNUAL = "annual"


class DataOrigin(str, Enum):
    """Whether an observation came from a live API call or a labeled fixture."""
    LIVE = "live"
    FIXTURE = "fixture"


SECTORS = (
    "federal_reserve",
    "us_treasury",
    "commercial_banks",
    "households_nonfinancial_firms",
    "foreign_sector",
    "residual_sector",
)
# Explicit suspense account for entries whose counterparty is not verified.
UNALLOCATED = "unallocated"
LEDGER_ACCOUNTS = SECTORS + (UNALLOCATED,)


@dataclass
class RawObservation:
    series_id: str
    source: str
    observation_date: str
    release_date: Optional[str]
    raw_value: Optional[float]
    native_unit: str
    native_frequency: str
    seasonal_adjustment: str
    normalized_value: Optional[float]
    normalized_unit: str
    transformation: str
    vintage_date: str
    is_missing: bool
    quality_status: str
    data_origin: str = DataOrigin.LIVE.value
    source_endpoint: str = ""
    source_field: str = ""
    raw_text: Optional[str] = None  # exact string returned by the source

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class NormalizedObservation:
    metric_id: str
    category: str
    observation_date: str
    source: str
    native_frequency: str
    native_value: Optional[float]
    native_unit: str
    normalized_value: Optional[float]
    normalized_unit: str
    annualization_factor: Optional[float]
    annualization_method: str
    seasonally_adjusted: bool
    is_estimate: bool
    is_revised: bool
    quality_status: str
    vintage_date: str = ""
    data_origin: str = DataOrigin.LIVE.value
    inputs: list[str] = field(default_factory=list)  # provenance keys

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class SectorTransaction:
    transaction_id: str
    observation_date: str
    instrument: str
    payer_sector: str
    receiver_sector: str
    amount: float
    currency: str
    unit: str
    transaction_type: str  # financial | nonfinancial | statistical_discrepancy
    source: str
    counterparty_verified: bool
    reconciliation_status: str
    classification_rule: str = ""
    source_reference: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class SectorPosition:
    """A balance-sheet position. Sign: asset > 0, liability/equity < 0."""
    sector: str
    instrument: str
    observation_date: str
    amount: Optional[float]
    side: str  # asset | liability | equity
    unit: str = "trillions_usd"
    source: str = ""
    counterparty_verified: bool = False
    quality_status: str = QualityStatus.VALIDATED.value
    note: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class RiskGauge:
    gauge_id: str
    observation_date: str
    score: Optional[float]
    historical_percentile: Optional[float]
    classification: str
    direction: str
    components: dict[str, Any]
    method: str
    lookback: int
    confidence: str
    missing_inputs: list[str]
    quality_status: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class ReconciliationResidual:
    check_id: str
    observation_date: str
    residual: Optional[float]
    unit: str
    tolerance: float
    status: str
    detail: dict[str, Any] = field(default_factory=dict)
    data_origin: str = DataOrigin.LIVE.value

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)
