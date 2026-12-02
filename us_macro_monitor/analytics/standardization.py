"""Rolling z-scores and historical percentile bands (PART 4 standardization).

* Window = last ``lookback`` observations up to AND including t (no look-ahead).
* Requires >= 50% of lookback valid observations; zero variance -> unavailable.
* Sample standard deviation (ddof=1).
* Percentile of the score at t versus all prior-and-current scores (expanding,
  no look-ahead).
"""
from __future__ import annotations

import math
from datetime import date
from typing import Optional

from ..models import Frequency
from ..normalization.series import Series

LOOKBACK = {Frequency.MONTHLY: 120, Frequency.QUARTERLY: 40, Frequency.WEEKLY: 520, Frequency.DAILY: 252}
MIN_FRACTION = 0.5

BANDS = ((25.0, "low"), (50.0, "moderate_low"), (75.0, "elevated"), (90.0, "high"), (100.0001, "extreme"))


def rolling_z(s: Series, lookback: Optional[int] = None) -> list[tuple[date, Optional[float]]]:
    L = lookback or LOOKBACK[s.frequency]
    need = math.ceil(L * MIN_FRACTION)
    out: list[tuple[date, Optional[float]]] = []
    for i, (d, x) in enumerate(s.points):
        window = [v for _, v in s.points[max(0, i + 1 - L):i + 1] if v is not None]
        if x is None or len(window) < need:
            out.append((d, None))
            continue
        mean = sum(window) / len(window)
        var = sum((v - mean) ** 2 for v in window) / (len(window) - 1)
        sd = math.sqrt(var)
        out.append((d, None if sd == 0 else (x - mean) / sd))
    return out


def expanding_percentile(values: list[tuple[date, Optional[float]]]) -> list[tuple[date, Optional[float]]]:
    hist: list[float] = []
    out: list[tuple[date, Optional[float]]] = []
    for d, v in values:
        if v is None:
            out.append((d, None))
            continue
        hist.append(v)
        below = sum(1 for h in hist if h < v)
        equal = sum(1 for h in hist if h == v)
        out.append((d, 100.0 * (below + 0.5 * equal) / len(hist)))
    return out


def classify_percentile(p: Optional[float]) -> str:
    if p is None:
        return "unavailable"
    for upper, label in BANDS:
        if p < upper:
            return label
    return "extreme"


def direction(scores: list[Optional[float]], lag: int = 3, threshold: float = 0.1) -> str:
    if len(scores) <= lag or scores[-1] is None or scores[-1 - lag] is None:
        return "unknown"
    delta = scores[-1] - scores[-1 - lag]  # type: ignore[operator]
    if delta > threshold:
        return "rising"
    if delta < -threshold:
        return "falling"
    return "stable"
