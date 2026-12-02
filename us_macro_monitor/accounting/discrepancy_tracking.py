"""Residual construction. Residuals are always persisted -- passing ones too --
so discrepancies can be audited and never silently disappear."""
from __future__ import annotations

from typing import Any, Optional

from ..models import QualityStatus, ReconciliationResidual

# One unit of DTS rounding = $1 million = 1e-6 trillions.
DTS_ROUNDING_T = 1e-6
MTS_ROUNDING_T = 1e-13  # MTS is published to the cent


def make_residual(check_id: str, date: str, residual: Optional[float], tolerance: float,
                  detail: dict[str, Any], data_origin: str, explained: bool = False,
                  unit: str = "trillions_usd") -> ReconciliationResidual:
    """``explained`` residuals (e.g. OtherFinancingAdjustments) are expected to be
    non-zero; they are recorded as ``provisional`` rather than failures."""
    if residual is None:
        status = QualityStatus.AWAITING_DATA.value
    elif explained:
        status = QualityStatus.PROVISIONAL.value
    elif abs(residual) <= tolerance:
        status = QualityStatus.VALIDATED.value
    else:
        status = QualityStatus.RECONCILIATION_FAILED.value
    return ReconciliationResidual(check_id, date, residual, unit, tolerance, status, detail, data_origin)


def summarize(residuals: list[ReconciliationResidual] | list[dict]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for r in residuals:
        d = r if isinstance(r, dict) else r.to_dict()
        s = out.setdefault(d["check_id"], {"n": 0, "validated": 0, "failed": 0, "provisional": 0, "awaiting": 0,
                                           "max_abs_residual": 0.0, "max_abs_residual_date": None,
                                           "data_origin": d.get("data_origin")})
        s["n"] += 1
        st = d["status"]
        key = {"validated": "validated", "reconciliation_failed": "failed", "provisional": "provisional"}.get(
            st, "awaiting")
        s[key] += 1
        if d["residual"] is not None and abs(d["residual"]) >= s["max_abs_residual"]:
            s["max_abs_residual"] = abs(d["residual"])
            s["max_abs_residual_date"] = d["observation_date"]
    return out
