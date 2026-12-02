"""BEA quarterly allocation ratios (PART 2.3) and Gauge-4 indicators (PART 4.4).

All inputs are BEA SAAR current-dollar levels in USD trillions. Ratios of two
SAAR series need no further annualization (the factors cancel).
"""
from __future__ import annotations

from typing import Optional

from ..models import Frequency, SeriesKind
from ..normalization.frequencies import quarterly_annualized_stock_change
from ..normalization.series import Series, require_same_unit


def _ratio_pct(num: Series, den: Series, sid: str, null_if_den_le_zero: bool = False) -> Series:
    require_same_unit(num, den)
    if num.annualized != den.annualized:
        raise ValueError(f"{sid}: numerator/denominator annualization conventions differ")
    dd = den.as_dict()
    pts = []
    for d, v in num.points:
        if d not in dd:
            continue
        den_v = dd[d]
        if v is None or den_v is None or den_v == 0 or (null_if_den_le_zero and den_v <= 0):
            pts.append((d, None))
        else:
            pts.append((d, v / den_v * 100))
    return Series(sid, "percent", SeriesKind.RATIO, Frequency.QUARTERLY, pts, provenance=[num.series_id, den.series_id])


def nonresidential_investment(structures: Series, equipment: Series, ipp: Series) -> Series:
    """I_NR = Structures + Equipment + IntellectualProperty. R&D is INSIDE IPP and is
    deliberately not a parameter here, so it cannot be double counted."""
    require_same_unit(structures, equipment, ipp)
    e, i = equipment.as_dict(), ipp.as_dict()
    pts = []
    for d, s in structures.points:
        if d not in e or d not in i:
            continue
        vals = (s, e[d], i[d])
        pts.append((d, None if any(v is None for v in vals) else sum(vals)))  # type: ignore[arg-type]
    return Series("I_NR", structures.unit, SeriesKind.FLOW, Frequency.QUARTERLY, pts, annualized=True,
                  seasonally_adjusted=True, provenance=[structures.series_id, equipment.series_id, ipp.series_id])


def pas(i_nr: Series, gdp: Series) -> Series:
    return _ratio_pct(i_nr, gdp, "PAS")


def ras(rd: Series, i_nr: Series) -> Series:
    return _ratio_pct(rd, i_nr, "RAS")


def dpr(dividends: Series, profits_after_tax: Series) -> Series:
    return _ratio_pct(dividends, profits_after_tax, "DPR", null_if_den_le_zero=True)


def upr(undistributed: Series, profits_after_tax: Series) -> Series:
    return _ratio_pct(undistributed, profits_after_tax, "UPR", null_if_den_le_zero=True)


def sppi(corporate_debt_stock: Series, productive_investment: Series) -> Series:
    """SPPI = MAX(0, DebtExpansion_SAAR) / PI.

    LABEL: leverage-vs-productive-investment PROXY -- not a direct measure of
    speculation. DebtExpansion is the annualized change in the debt STOCK
    (includes valuation/reclassification), compared with SAAR investment.
    """
    dexp = quarterly_annualized_stock_change(corporate_debt_stock, "DebtExpansion_SAAR")
    require_same_unit(dexp, productive_investment)
    pi = productive_investment.as_dict()
    pts = []
    for d, v in dexp.points:
        p: Optional[float] = pi.get(d)
        if d not in pi:
            continue
        pts.append((d, None if v is None or p is None or p <= 0 else max(0.0, v) / p))
    return Series("SPPI_leverage_vs_investment_proxy", "ratio", SeriesKind.RATIO, Frequency.QUARTERLY, pts,
                  provenance=[dexp.series_id, productive_investment.series_id])


def net_exports_check(exports: Series, imports: Series) -> Series:
    """NX = Exports - Imports (already the net component; never add X and M to GDP)."""
    require_same_unit(exports, imports)
    m = imports.as_dict()
    pts = [(d, None if v is None or m.get(d) is None else v - m[d]) for d, v in exports.points if d in m]  # type: ignore[operator]
    return Series("NX_computed", exports.unit, SeriesKind.FLOW, Frequency.QUARTERLY, pts, annualized=True)
