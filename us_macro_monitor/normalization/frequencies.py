"""Frequency alignment, annualization and growth equations (PART 2).

Rules enforced here:
  * only FLOW series may be annualized, and only once
  * stocks are averaged or sampled at period end -- never annualized
  * aggregation of flows uses ``SUM`` of the period's actual observations
"""
from __future__ import annotations

from collections import OrderedDict
from datetime import date
from typing import Callable, Optional

from ..models import Frequency, SeriesKind
from .observation_dates import (days_in_month, days_in_quarter, month_end, month_start, quarter_of,
                                quarter_start, wednesday_on_or_before)
from .series import AnnualizationError, Series

DAYS_PER_YEAR = 365.2425
BUSINESS_DAYS_PER_YEAR = 252


def _require_unannualized_flow(s: Series) -> None:
    if s.kind != SeriesKind.FLOW:
        raise AnnualizationError(f"{s.series_id}: {s.kind.value} series cannot be annualized")
    if s.annualized:
        raise AnnualizationError(f"{s.series_id}: already annualized (e.g. SAAR); refusing to annualize twice")


def annualize(s: Series, factor: float, series_id: str, method: str) -> Series:
    _require_unannualized_flow(s)
    out = s.derive(series_id, [(d, None if v is None else v * factor) for d, v in s.points], annualized=True)
    out.provenance.append(f"annualization:{method}:x{factor}")
    return out


# ---- 2.1 daily Treasury flows ---------------------------------------------
def daily_net(deposits: Series, withdrawals: Series) -> Series:
    from .series import combine
    return combine(deposits, withdrawals, lambda d, w: d - w, "treasury_daily_net_cash_flow")


def trailing_average(s: Series, n: int = 7, series_id: Optional[str] = None) -> Series:
    """Average of the last ``n`` *reporting observations* (not calendar days).
    Any missing value inside the window yields None (no silent imputation)."""
    pts = []
    vals = s.points
    for i, (d, _) in enumerate(vals):
        if i + 1 < n:
            pts.append((d, None))
            continue
        window = [v for _, v in vals[i + 1 - n:i + 1]]
        pts.append((d, None if any(v is None for v in window) else sum(window) / n))
    return s.derive(series_id or f"{s.series_id}_avg{n}obs", pts)


def business_day_run_rate(s: Series, series_id: Optional[str] = None) -> Series:
    """ARR = value * 252 (label: business-day run-rate)."""
    return annualize(s, BUSINESS_DAYS_PER_YEAR, series_id or f"{s.series_id}_arr_business_day",
                     "business_day_run_rate_x252")


def calendar_annualized(s: Series, start: date, end: date) -> Optional[float]:
    """ARR_calendar = SUM(Net_t in [start,end]) / elapsed_calendar_days * 365.2425."""
    _require_unannualized_flow(s)
    vals = [v for d, v in s.points if start <= d <= end]
    if not vals or any(v is None for v in vals):
        return None
    elapsed = (end - start).days + 1
    return sum(vals) / elapsed * DAYS_PER_YEAR


# ---- 2.4 aggregation ------------------------------------------------------
def _group(s: Series, key: Callable[[date], date]) -> "OrderedDict[date, list[Optional[float]]]":
    groups: OrderedDict[date, list[Optional[float]]] = OrderedDict()
    for d, v in s.points:
        groups.setdefault(key(d), []).append(v)
    return groups


def aggregate_flow(s: Series, to: Frequency, series_id: Optional[str] = None,
                   allow_partial: bool = False) -> Series:
    """Flow_month / Flow_quarter = SUM of daily (or monthly) flows within the period.

    Periods are keyed by period-END date. A period containing a missing
    observation is None unless ``allow_partial``.
    """
    if s.kind != SeriesKind.FLOW:
        raise AnnualizationError(f"{s.series_id}: only flows can be summed across time")
    if s.annualized:
        raise AnnualizationError(f"{s.series_id}: cannot sum annualized rates across time")
    if to == Frequency.MONTHLY:
        key = month_end
    elif to == Frequency.QUARTERLY:
        def key(d: date) -> date:
            y, q = quarter_of(d)
            return month_end(date(y, 3 * q, 1))
    else:
        raise ValueError(f"unsupported target frequency {to}")
    pts = []
    for k, vals in _group(s, key).items():
        if any(v is None for v in vals) and not allow_partial:
            pts.append((k, None))
        else:
            pts.append((k, sum(v for v in vals if v is not None)))
    return Series(series_id or f"{s.series_id}_{to.value}", s.unit, SeriesKind.FLOW, to, pts,
                  provenance=[s.series_id, f"sum_to_{to.value}"])


def annualized_equivalent(agg: Series) -> Series:
    """Flow_period * (365.2425 / days_in_period). Labeled as annualized equivalent,
    NOT a BEA seasonally adjusted annual rate."""
    _require_unannualized_flow(agg)
    pts = []
    for d, v in agg.points:
        if agg.frequency == Frequency.MONTHLY:
            n = days_in_month(d)
        elif agg.frequency == Frequency.QUARTERLY:
            n = days_in_quarter(*quarter_of(d))
        else:
            raise ValueError("annualized_equivalent expects monthly or quarterly flows")
        pts.append((d, None if v is None else v * DAYS_PER_YEAR / n))
    out = agg.derive(f"{agg.series_id}_annualized_equiv", pts, annualized=True)
    out.provenance.append("annualized_equivalent_calendar_days")
    return out


# ---- 2.2 monthly Treasury flows ------------------------------------------
def monthly_times_12(s: Series, series_id: Optional[str] = None) -> Series:
    if s.frequency != Frequency.MONTHLY:
        raise AnnualizationError("monthly_times_12 requires a monthly flow")
    return annualize(s, 12, series_id or f"{s.series_id}_annualized", "monthly_times_12")


# ---- 2.3 quarterly GDP ----------------------------------------------------
def saar_to_quarter_actual(s: Series) -> Series:
    """GDP_quarter_actual = GDP_SAAR / 4 (de-annualize; never multiply)."""
    if not s.annualized:
        raise AnnualizationError(f"{s.series_id} is not annualized; cannot de-annualize")
    return s.derive(f"{s.series_id}_quarter_actual", [(d, None if v is None else v / 4) for d, v in s.points],
                    annualized=False)


# ---- 2.5 stocks -----------------------------------------------------------
def _period_key(to: Frequency) -> Callable[[date], date]:
    if to == Frequency.MONTHLY:
        return month_start
    if to == Frequency.QUARTERLY:
        return lambda d: quarter_start(*quarter_of(d))
    if to == Frequency.WEEKLY:
        return wednesday_on_or_before
    raise ValueError(to)


def average_stock(s: Series, to: Frequency, series_id: Optional[str] = None) -> Series:
    """AverageStock = SUM(valid obs) / count_valid. Keys = period start (FRED convention)."""
    if s.kind == SeriesKind.FLOW:
        raise AnnualizationError("average_stock is for stocks/levels, not flows")
    pts = []
    for k, vals in _group(s, _period_key(to)).items():
        valid = [v for v in vals if v is not None]
        pts.append((k, sum(valid) / len(valid) if valid else None))
    return Series(series_id or f"{s.series_id}_avg_{to.value}", s.unit, s.kind, to, pts,
                  seasonally_adjusted=s.seasonally_adjusted, provenance=[s.series_id, f"average_stock_{to.value}"])


def period_end_stock(s: Series, to: Frequency, series_id: Optional[str] = None) -> Series:
    """QuarterEndStock = final valid observation in the period."""
    if s.kind == SeriesKind.FLOW:
        raise AnnualizationError("period_end_stock is for stocks")
    pts = []
    for k, vals in _group(s, _period_key(to)).items():
        valid = [v for v in vals if v is not None]
        pts.append((k, valid[-1] if valid else None))
    return Series(series_id or f"{s.series_id}_end_{to.value}", s.unit, s.kind, to, pts,
                  seasonally_adjusted=s.seasonally_adjusted, provenance=[s.series_id, f"period_end_{to.value}"])


def align_to_dates(s: Series, dates: list[date], series_id: Optional[str] = None,
                   frequency: Frequency = Frequency.WEEKLY, max_staleness_days: int = 7) -> Series:
    """Sample ``s`` at each target date using the last valid observation on or
    before it (no look-ahead). Stale beyond ``max_staleness_days`` -> None."""
    pts = []
    for d in dates:
        od, v = s.last_on_or_before(d)
        pts.append((d, v if od is not None and (d - od).days <= max_staleness_days else None))
    return Series(series_id or f"{s.series_id}_aligned", s.unit, s.kind, frequency, pts,
                  annualized=s.annualized, seasonally_adjusted=s.seasonally_adjusted,
                  provenance=[s.series_id, "align_last_on_or_before"])


# ---- 2.6 growth -----------------------------------------------------------
def growth_lag(s: Series, lag: int, power: float = 1.0, series_id: Optional[str] = None) -> Series:
    """((X_t / X_{t-lag})^power - 1) * 100 using observation counts (not dates)."""
    pts = []
    for i, (d, v) in enumerate(s.points):
        prev = s.points[i - lag][1] if i >= lag else None
        if v is None or prev is None or prev <= 0:
            pts.append((d, None))
        else:
            pts.append((d, ((v / prev) ** power - 1) * 100))
    return Series(series_id or f"{s.series_id}_growth_{lag}", "percent", SeriesKind.RATE, s.frequency, pts,
                  provenance=[s.series_id, f"growth_lag{lag}_pow{power}"])


def yoy(s: Series, series_id: Optional[str] = None) -> Series:
    lag = {Frequency.MONTHLY: 12, Frequency.QUARTERLY: 4, Frequency.WEEKLY: 52, Frequency.ANNUAL: 1}[s.frequency]
    return growth_lag(s, lag, 1.0, series_id or f"{s.series_id}_yoy")


def three_month_annualized(s: Series, series_id: Optional[str] = None) -> Series:
    if s.frequency != Frequency.MONTHLY:
        raise ValueError("3M annualized momentum requires monthly data")
    return growth_lag(s, 3, 4.0, series_id or f"{s.series_id}_3m_ann")


def quarterly_annualized_stock_change(s: Series, series_id: Optional[str] = None) -> Series:
    """(CurrentStock - PreviousQuarterStock) * 4.

    This is a *change in a stock* (includes valuation/reclassification effects);
    it is explicitly NOT a transaction flow and is tagged as such.
    """
    if s.kind != SeriesKind.STOCK or s.frequency != Frequency.QUARTERLY:
        raise ValueError("requires a quarterly stock")
    pts = []
    for i, (d, v) in enumerate(s.points):
        prev = s.points[i - 1][1] if i else None
        pts.append((d, None if v is None or prev is None else (v - prev) * 4))
    return Series(series_id or f"{s.series_id}_qchg_ann", s.unit, SeriesKind.FLOW, Frequency.QUARTERLY, pts,
                  annualized=True, provenance=[s.series_id, "quarterly_stock_change_x4_includes_valuation"])
