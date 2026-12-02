"""FRED adapter (PART 1.3).

Endpoint: GET https://api.stlouisfed.org/fred/series/observations
The catalog encodes each series' native unit, frequency, statistical kind and
seasonal-adjustment convention; parsing never infers these from values.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Optional

from ..config import FRED_BASE_URL
from ..models import DataOrigin, QualityStatus, RawObservation, SeriesKind
from ..normalization.units import parse_numeric, to_trillions


@dataclass(frozen=True)
class FredSeriesSpec:
    series_id: str
    description: str
    frequency: str
    native_unit: str
    kind: SeriesKind
    seasonal_adjustment: str
    annualized: bool = False
    required: bool = True
    note: str = ""


FRED_CATALOG: dict[str, FredSeriesSpec] = {s.series_id: s for s in [
    FredSeriesSpec("GDP", "Nominal GDP", "quarterly", "billions_usd", SeriesKind.FLOW, "SAAR", annualized=True,
                   note="Already annualized - NEVER multiply by four"),
    FredSeriesSpec("M2SL", "M2 money supply", "monthly", "billions_usd", SeriesKind.STOCK, "SA"),
    FredSeriesSpec("M2V", "M2 velocity", "quarterly", "ratio", SeriesKind.RATIO, "SA",
                   note="Velocity ratio - never dollars"),
    FredSeriesSpec("WALCL", "Fed total assets", "weekly", "millions_usd", SeriesKind.STOCK, "NSA"),
    FredSeriesSpec("FEDFUNDS", "Effective fed funds rate", "monthly", "percent", SeriesKind.RATE, "NA"),
    FredSeriesSpec("DGS10", "10-year Treasury yield", "daily", "percent", SeriesKind.RATE, "NA"),
    FredSeriesSpec("DGS2", "2-year Treasury yield", "daily", "percent", SeriesKind.RATE, "NA"),
    FredSeriesSpec("TOTBKCR", "Commercial bank credit", "weekly", "billions_usd", SeriesKind.STOCK, "SA",
                   note="Total credit stock, not weekly new lending"),
    FredSeriesSpec("CMDEBT", "Credit market debt (households & nonprofits)", "quarterly", "billions_usd",
                   SeriesKind.STOCK, "NSA", note="Do not sum with BCNSDODNS without sector overlap checks"),
    FredSeriesSpec("BCNSDODNS", "Nonfinancial corporate debt", "quarterly", "billions_usd", SeriesKind.STOCK, "NSA"),
    FredSeriesSpec("CPIAUCSL", "CPI-U all items", "monthly", "index", SeriesKind.PRICE, "SA"),
    FredSeriesSpec("PCEPI", "PCE price index", "monthly", "index", SeriesKind.PRICE, "SA"),
    # optional supplementary
    FredSeriesSpec("WRESBAL", "Reserve balances with Fed", "weekly", "billions_usd", SeriesKind.STOCK, "NSA",
                   required=False),
    FredSeriesSpec("RRPONTSYD", "Overnight reverse repo", "daily", "billions_usd", SeriesKind.STOCK, "NSA",
                   required=False),
    FredSeriesSpec("TDSP", "Household debt service ratio", "quarterly", "percent", SeriesKind.RATIO, "SA",
                   required=False),
    FredSeriesSpec("GFDEBTN", "Federal debt total public debt", "quarterly", "millions_usd", SeriesKind.STOCK, "NSA",
                   required=False),
    FredSeriesSpec("MORTGAGE30US", "30Y mortgage rate", "weekly", "percent", SeriesKind.RATE, "NA", required=False),
    FredSeriesSpec("UNRATE", "Unemployment rate", "monthly", "percent", SeriesKind.RATE, "SA", required=False),
    FredSeriesSpec("INDPRO", "Industrial production", "monthly", "index", SeriesKind.PRICE, "SA", required=False),
    FredSeriesSpec("PPIACO", "PPI all commodities", "monthly", "index", SeriesKind.PRICE, "NSA", required=False),
]}


class FredClient:
    source = "FRED"

    def __init__(self, session, api_key: Optional[str]) -> None:
        self.session = session
        self._api_key = api_key

    @property
    def data_origin(self) -> str:
        return getattr(self.session, "data_origin", DataOrigin.LIVE.value)

    def fetch(self, series_id: str, observation_start: str = "1990-01-01",
              observation_end: Optional[str] = None) -> tuple[list[RawObservation], dict]:
        spec = FRED_CATALOG[series_id]
        params = {"series_id": series_id, "api_key": self._api_key or "", "file_type": "json",
                  "observation_start": observation_start,
                  "observation_end": observation_end or date.today().isoformat()}
        payload = self.session.get_json(FRED_BASE_URL, params)
        return self.parse(spec, payload), {"count": payload.get("count"), "units": payload.get("units"),
                                           "realtime_start": payload.get("realtime_start")}

    def parse(self, spec: FredSeriesSpec, payload: dict) -> list[RawObservation]:
        if "observations" not in payload:
            raise ValueError(f"FRED {spec.series_id}: malformed payload (no observations)")
        out = []
        for o in payload["observations"]:
            raw = parse_numeric(o.get("value"))  # FRED encodes missing as "."
            norm, norm_unit, transform = to_trillions(raw, spec.native_unit)
            vintage = o.get("realtime_start") or payload.get("realtime_start") or date.today().isoformat()
            out.append(RawObservation(
                series_id=spec.series_id, source=self.source, observation_date=o["date"], release_date=vintage,
                raw_value=raw, native_unit=spec.native_unit, native_frequency=spec.frequency,
                seasonal_adjustment=spec.seasonal_adjustment, normalized_value=norm, normalized_unit=norm_unit,
                transformation=transform, vintage_date=vintage, is_missing=raw is None,
                quality_status=(QualityStatus.MISSING if raw is None else QualityStatus.VALIDATED).value,
                data_origin=self.data_origin, source_endpoint=FRED_BASE_URL, source_field="value",
                raw_text=o.get("value")))
        return out
