"""Typed time series that carries unit, kind, frequency and annualization state.

All analytics operate on ``Series`` so invariants are enforced at the type
level rather than by convention:
  * stocks / prices / rates / ratios refuse annualization
  * already-annualized (SAAR) flows refuse a second annualization
  * arithmetic between series requires identical units
"""
from __future__ import annotations

from dataclasses import dataclass, field, replace
from datetime import date
from typing import Callable, Iterable, Optional

from ..models import Frequency, SeriesKind
from .units import UnitError


class AnnualizationError(ValueError):
    pass


@dataclass
class Series:
    series_id: str
    unit: str
    kind: SeriesKind
    frequency: Frequency
    points: list[tuple[date, Optional[float]]] = field(default_factory=list)
    annualized: bool = False          # True for SAAR / run-rate values
    seasonally_adjusted: bool = False
    provenance: list[str] = field(default_factory=list)

    def __post_init__(self) -> None:
        self.points = sorted(self.points, key=lambda p: p[0])
        dates = [d for d, _ in self.points]
        if len(dates) != len(set(dates)):
            raise ValueError(f"{self.series_id}: duplicate observation dates")

    # -- access -----------------------------------------------------------
    def as_dict(self) -> dict[date, Optional[float]]:
        return dict(self.points)

    def dates(self) -> list[date]:
        return [d for d, _ in self.points]

    def values(self) -> list[Optional[float]]:
        return [v for _, v in self.points]

    def last_on_or_before(self, d: date) -> tuple[Optional[date], Optional[float]]:
        best: tuple[Optional[date], Optional[float]] = (None, None)
        for pd_, v in self.points:
            if pd_ > d:
                break
            if v is not None:
                best = (pd_, v)
        return best

    def last_period_end_on_or_before(self, asof: date) -> tuple[Optional[date], Optional[date], Optional[float]]:
        """Latest valid observation whose PERIOD END is <= ``asof``:
        (observation_date, period_end_date, value). Selecting on the period end (not the
        stamped period start) prevents look-ahead: a 2026Q2 level stamped 2026-04-01 is
        not available to a 2026-05-15 snapshot."""
        from .observation_dates import period_end_date
        best: tuple[Optional[date], Optional[date], Optional[float]] = (None, None, None)
        for pd_, v in self.points:
            pe = period_end_date(pd_, self.frequency)
            if pe > asof:
                break
            if v is not None:
                best = (pd_, pe, v)
        return best

    def derive(self, series_id: str, points: Iterable[tuple[date, Optional[float]]], **changes) -> "Series":
        return replace(self, series_id=series_id, points=list(points),
                       provenance=self.provenance + [self.series_id], **changes)


def require_same_unit(*series: Series) -> str:
    units = {s.unit for s in series}
    if len(units) != 1:
        raise UnitError(f"Unit mismatch {[(s.series_id, s.unit) for s in series]}")
    return units.pop()


def combine(a: Series, b: Series, fn: Callable[[float, float], Optional[float]],
            series_id: str, unit: Optional[str] = None, kind: Optional[SeriesKind] = None,
            check_units: bool = True) -> Series:
    """Combine two series on exactly matching dates; missing -> None (never 0)."""
    if check_units:
        require_same_unit(a, b)
    if a.frequency != b.frequency:
        raise ValueError(f"Frequency mismatch {a.series_id}:{a.frequency} vs {b.series_id}:{b.frequency}")
    bd = b.as_dict()
    out = []
    for d, av in a.points:
        if d not in bd:
            continue
        bv = bd[d]
        out.append((d, None if av is None or bv is None else fn(av, bv)))
    return Series(series_id, unit or a.unit, kind or a.kind, a.frequency, out,
                  annualized=a.annualized, seasonally_adjusted=a.seasonally_adjusted and b.seasonally_adjusted,
                  provenance=[a.series_id, b.series_id])


def safe_div(n: float, d: float) -> Optional[float]:
    return None if d == 0 else n / d
