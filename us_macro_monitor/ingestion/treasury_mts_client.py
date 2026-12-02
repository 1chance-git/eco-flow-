"""Monthly Treasury Statement (MTS) adapter (PART 1.4).

Each MTS release (``record_date``) restates the current and prior fiscal year
month by month. The release date is therefore used as the VINTAGE and the
month the row describes as the OBSERVATION date, which yields genuine revision
histories.

``record_type_cd`` = 'MTH' rows are single-month observations; 'SL' rows are
labels or Year-to-Date lines. YTD lines are stored as separate cumulative
cross-check series and never mixed with monthly observations.
"""
from __future__ import annotations

import re
from typing import Optional

from ..models import QualityStatus, RawObservation
from ..normalization.observation_dates import MONTHS, fiscal_month_to_calendar
from ..normalization.units import parse_numeric, to_trillions
from .treasury_base import TreasuryBase

EP_MTS1 = "/v1/accounting/mts/mts_table_1"
EP_MTS5 = "/v1/accounting/mts/mts_table_5"
MTS_TABLES = {f"mts_table_{i}": f"/v1/accounting/mts/mts_table_{i}" for i in range(1, 7)}

MTS1_FIELDS = {
    "current_month_gross_rcpt_amt": "MTS_RECEIPTS",
    "current_month_gross_outly_amt": "MTS_OUTLAYS",
    "current_month_dfct_sur_amt": "MTS_DEFICIT",
}
INTEREST_LINE = "Total--Interest on Treasury Debt Securities (Gross)"
INTEREST_SERIES = "MTS_INTEREST_GROSS"

_FY = re.compile(r"FY\s*(\d{4})")


class TreasuryMTSClient(TreasuryBase):
    source = "TREASURY_MTS"

    def _obs(self, sid: str, obs_date: str, vintage: str, raw_text, unit: str, endpoint: str, field: str,
             frequency: str = "monthly", suffix: str = "") -> RawObservation:
        raw = parse_numeric(raw_text)
        norm, nu, tr = to_trillions(raw, unit)
        return RawObservation(
            series_id=sid, source=self.source, observation_date=obs_date, release_date=vintage, raw_value=raw,
            native_unit=unit, native_frequency=frequency, seasonal_adjustment="NSA", normalized_value=norm,
            normalized_unit=nu, transformation=tr + suffix, vintage_date=vintage, is_missing=raw is None,
            quality_status=(QualityStatus.MISSING if raw is None else QualityStatus.VALIDATED).value,
            data_origin=self.data_origin, source_endpoint=endpoint, source_field=field,
            raw_text=None if raw_text is None else str(raw_text))

    # ---- Table 1: receipts / outlays / deficit -----------------------------
    def fetch_table1(self, start: str, end: Optional[str] = None) -> tuple[list[RawObservation], dict]:
        f = f"record_date:gte:{start}" + (f",record_date:lte:{end}" if end else "")
        rows, meta = self.fetch_all(EP_MTS1, {"filter": f, "sort": "record_date"},
                                    ("record_date", "classification_desc", "record_type_cd", "parent_id",
                                     *MTS1_FIELDS))
        obs, issues = self.parse_table1(rows, meta)
        meta["parse_issues"] = issues
        return obs, meta

    def parse_table1(self, rows: list[dict], meta: dict) -> tuple[list[RawObservation], list[str]]:
        u = meta["units"]
        out: list[RawObservation] = []
        issues: list[str] = []
        # Map classification_id -> fiscal year for label rows (per release).
        fy_of: dict[tuple[str, str], int] = {}
        for r in rows:
            m = _FY.fullmatch(r["classification_desc"].strip())
            if m and r.get("record_type_cd") == "SL":
                fy_of[(r["record_date"], r["classification_id"])] = int(m.group(1))
        for r in rows:
            vintage = r["record_date"]
            desc = r["classification_desc"].strip()
            rtype = r.get("record_type_cd")
            fy = fy_of.get((vintage, r.get("parent_id") or ""))
            if rtype == "MTH" and desc in MONTHS:
                if fy is None:
                    issues.append(f"{vintage}: month row '{desc}' without fiscal-year parent -> skipped")
                    continue
                obs_date = fiscal_month_to_calendar(fy, desc).isoformat()
                for field, sid in MTS1_FIELDS.items():
                    out.append(self._obs(sid, obs_date, vintage, r[field], u[field], EP_MTS1, field))
            elif rtype == "SL" and desc == "Year-to-Date" and fy is not None:
                # Cumulative YTD: stored under its own series id, dated by fiscal year.
                for field, sid in MTS1_FIELDS.items():
                    out.append(self._obs(f"{sid}_FYTD_FY{fy}", vintage, vintage, r[field], u[field], EP_MTS1,
                                         field, frequency="cumulative", suffix=":cumulative_crosscheck_only"))
        return out, issues

    # ---- Table 5: gross interest on Treasury debt securities ---------------
    def fetch_interest(self, start: str, end: Optional[str] = None) -> tuple[list[RawObservation], dict]:
        f = f"record_date:gte:{start}" + (f",record_date:lte:{end}" if end else "")
        f += f",classification_desc:eq:{INTEREST_LINE}"
        rows, meta = self.fetch_all(EP_MTS5, {"filter": f, "sort": "record_date"},
                                    ("record_date", "classification_desc", "current_month_gross_outly_amt"))
        u = meta["units"]
        out = []
        for r in rows:
            if r["classification_desc"].strip() != INTEREST_LINE:
                continue
            # Table 5 'current month' columns describe the release month itself.
            vintage = r["record_date"]
            out.append(self._obs(INTEREST_SERIES, vintage, vintage, r["current_month_gross_outly_amt"],
                                 u["current_month_gross_outly_amt"], EP_MTS5, "current_month_gross_outly_amt"))
        return out, meta
