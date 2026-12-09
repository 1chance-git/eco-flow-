"""FRED adapter (PART 1.3).

Endpoint: GET https://api.stlouisfed.org/fred/series/observations
The catalog encodes each series' expected native unit, frequency, statistical kind
and seasonal-adjustment convention; parsing never infers these from values.
Native units are VERIFIED against FRED series metadata (GET /fred/series) on every
fetch: the metadata unit is authoritative and any catalog disagreement is reported
in the ingestion metadata (``unit_mismatch``). A catalog that said 'billions' for a
series FRED publishes in millions silently inflated it 1000x before this check.
"""
from __future__ import annotations

from dataclasses import dataclass, replace
from datetime import date
from typing import Optional

from ..config import FRED_BASE_URL, FRED_SERIES_URL
from ..models import DataOrigin, QualityStatus, RawObservation, SeriesKind
from ..normalization.units import parse_numeric, to_trillions, unit_from_fred_label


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
    FredSeriesSpec("CMDEBT", "household_debt: Households & Nonprofit Organizations; debt securities and loans",
                   "quarterly", "millions_usd", SeriesKind.STOCK, "SA",
                   note="HOUSEHOLD & nonprofit debt only (Z.1 LA154104005) -- NOT total credit market debt"),
    FredSeriesSpec("TCMDODNS", "nonfinancial_debt: Domestic Nonfinancial Sectors; debt securities and loans",
                   "quarterly", "millions_usd", SeriesKind.STOCK, "NSA",
                   note="Households+business+government; EXCLUDES financial-sector debt, so intermediated "
                        "credit is not double-counted. Primary leverage input of debt_service_burden"),
    FredSeriesSpec("TCMDO", "economy_wide_debt: All Sectors; debt securities and loans (total credit market "
                   "debt owed)", "quarterly", "millions_usd", SeriesKind.STOCK, "NSA",
                   note="All sectors incl. financial (intermediation is double-counted) and foreign borrowers "
                        "in US markets; never summed with sector series"),
    FredSeriesSpec("BCNSDODNS", "Nonfinancial corporate debt", "quarterly", "millions_usd", SeriesKind.STOCK, "SA"),
    FredSeriesSpec("CPIAUCSL", "CPI-U all items", "monthly", "index", SeriesKind.PRICE, "SA"),
    FredSeriesSpec("PCEPI", "PCE price index", "monthly", "index", SeriesKind.PRICE, "SA"),
    # optional supplementary
    FredSeriesSpec("WRESBAL", "Reserve balances with Fed", "weekly", "millions_usd", SeriesKind.STOCK, "NSA",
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
    # company micro-radar (BLOCK MICRO-04): corporate credit context and the FX rates that convert foreign private issuers' statements
    FredSeriesSpec("BAMLH0A0HYM2", "ICE BofA US High Yield Index Option-Adjusted Spread", "daily", "percent", SeriesKind.RATE, "NA",
                   required=False, note="FRED carries only ~3 years of this ICE series"),
    *[FredSeriesSpec(sid, desc, "daily", "fx_rate", SeriesKind.RATE, "NA", required=False,
                     note="Daily noon-buying rate in New York; USD per EUR/GBP, or currency units per USD (see FRED units)")
      for sid, desc in (("DEXUSEU", "USD per euro"), ("DEXUSUK", "USD per pound sterling"), ("DEXTAUS", "New Taiwan dollars per USD"),
                        ("DEXJPUS", "Japanese yen per USD"), ("DEXKOUS", "South Korean won per USD"),
                        ("DEXSZUS", "Swiss francs per USD"), ("DEXCAUS", "Canadian dollars per USD"), ("DEXCHUS", "Chinese yuan per USD"))],
]}


class FredClient:
    source = "FRED"

    def __init__(self, session, api_key: Optional[str]) -> None:
        self.session = session
        self._api_key = api_key

    @property
    def data_origin(self) -> str:
        return getattr(self.session, "data_origin", DataOrigin.LIVE.value)

    def series_metadata(self, series_id: str) -> dict:
        payload = self.session.get_json(FRED_SERIES_URL, {"series_id": series_id, "api_key": self._api_key or "",
                                                          "file_type": "json"})
        seriess = (payload or {}).get("seriess") or []
        if not seriess:
            raise ValueError(f"FRED {series_id}: no series metadata returned")
        return seriess[0]

    def fetch(self, series_id: str, observation_start: str = "1990-01-01",
              observation_end: Optional[str] = None) -> tuple[list[RawObservation], dict]:
        spec = FRED_CATALOG[series_id]
        meta_payload = self.series_metadata(series_id)
        native_unit = unit_from_fred_label(meta_payload.get("units"))
        info: dict = {"title": meta_payload.get("title"), "units_label": meta_payload.get("units"),
                      "native_unit": native_unit,
                      "seasonal_adjustment": meta_payload.get("seasonal_adjustment_short"),
                      "last_updated": meta_payload.get("last_updated")}
        if native_unit != spec.native_unit:
            info["unit_mismatch"] = {"catalog": spec.native_unit, "fred_metadata": native_unit,
                                     "resolution": "fred_metadata_used"}
            spec = replace(spec, native_unit=native_unit)
        params = {"series_id": series_id, "api_key": self._api_key or "", "file_type": "json",
                  "observation_start": observation_start,
                  "observation_end": observation_end or date.today().isoformat()}
        payload = self.session.get_json(FRED_BASE_URL, params)
        info.update({"count": payload.get("count"), "transformation": payload.get("units"),
                     "realtime_start": payload.get("realtime_start")})
        return self.parse(spec, payload), info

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
