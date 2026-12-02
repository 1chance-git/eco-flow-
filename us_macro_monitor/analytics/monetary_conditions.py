"""Derived monetary indicators (PART 1.3)."""
from __future__ import annotations

from ..models import Frequency, SeriesKind
from ..normalization.frequencies import average_stock, yoy
from ..normalization.series import Series, combine, safe_div


def yield_curve_10_2(dgs10: Series, dgs2: Series) -> Series:
    """YC_10_2 = DGS10 - DGS2 (percentage points)."""
    if dgs10.unit != "percent" or dgs2.unit != "percent":
        raise ValueError("yields must be in percent")
    return combine(dgs10, dgs2, lambda a, b: a - b, "YC_10_2", unit="percent", kind=SeriesKind.RATE)


def m2_yoy(m2: Series) -> Series:
    """g_M2_YoY = ((M2_t / M2_{t-12}) - 1) * 100 (monthly, 12 observations)."""
    if m2.frequency != Frequency.MONTHLY or m2.kind != SeriesKind.STOCK:
        raise ValueError("M2SL must be a monthly stock")
    return yoy(m2, "g_M2_YoY")


def liquidity_ratio(gdp_saar: Series, m2_monthly: Series) -> Series:
    """LiquidityRatio_t = GDP_t (SAAR, $T) / mean(M2 in quarter t) ($T).

    M2 is averaged (stock) -- never annualized. Quarter keys use the FRED
    quarter-start convention for both sides, so periods match exactly.
    """
    if gdp_saar.unit != "trillions_usd" or m2_monthly.unit != "trillions_usd":
        raise ValueError("both inputs must be normalized to USD trillions")
    m2q = average_stock(m2_monthly, Frequency.QUARTERLY, "M2_quarter_avg")
    m2d = m2q.as_dict()
    pts = [(d, None if v is None or m2d.get(d) is None else safe_div(v, m2d[d]))  # type: ignore[arg-type]
           for d, v in gdp_saar.points if d in m2d]
    return Series("LiquidityRatio", "ratio", SeriesKind.RATIO, Frequency.QUARTERLY, pts,
                  provenance=[gdp_saar.series_id, m2q.series_id])
