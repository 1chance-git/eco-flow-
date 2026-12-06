"""Trailing-window $10,000 compounding math (BLOCK 04). Deterministic, historical only: no forecast, target or projection.

Series are monthly ``[(YYYY-MM, value)]`` ascending. Prices are SPLIT- AND DIVIDEND-ADJUSTED closes (total return, dividends
reinvested), so growth of $10,000 is simply ``10000 x adj_t / adj_start``. CPI (``CPIAUCSL``) deflates: real_t = nominal_t x CPI_start / CPI_t.
The frontend (frontend/lib/compounding.ts) implements the same definitions; tests/fixtures hold a Python-computed reference both must match.
Missing inputs give None, never 0, NaN or Infinity.
"""
from __future__ import annotations

import math
from typing import Optional, Sequence

START = 10_000.0
WINDOW_MONTHS = 120
MIN_MONTHS = 12
Series = Sequence[tuple[str, float]]


def month_index(m: str) -> int:
    return int(m[:4]) * 12 + int(m[5:7]) - 1


def month_str(i: int) -> str:
    return f"{i // 12:04d}-{i % 12 + 1:02d}"


def shift(m: str, months: int) -> str:
    return month_str(month_index(m) + months)


def _ok(x: Optional[float]) -> bool:
    return x is not None and math.isfinite(x) and x > 0


def clean(points: Sequence[tuple[str, Optional[float]]]) -> list[tuple[str, float]]:
    """Ascending, one value per month (the last wins), finite and positive only."""
    by: dict[str, float] = {}
    for m, v in points:
        if _ok(v):
            by[m] = float(v)  # type: ignore[arg-type]
    return sorted(by.items())


def completed_months(points: Series, today: str) -> list[tuple[str, float]]:
    """Drop the calendar month containing ``today`` (YYYY-MM-DD): a partial month's close is not a month-end value."""
    cur = today[:7]
    return [(m, v) for m, v in points if m < cur]


def cagr(start_value: float, end_value: float, months: int) -> Optional[float]:
    if not (_ok(start_value) and _ok(end_value)) or months <= 0:
        return None
    r = (end_value / start_value) ** (12.0 / months) - 1.0
    return r if math.isfinite(r) else None


def max_drawdown(values: Sequence[float]) -> Optional[float]:
    """Largest peak-to-trough fall of a month-end series, as a negative fraction (0.0 when it never fell)."""
    if not values or not all(_ok(v) for v in values):
        return None
    peak, worst = values[0], 0.0
    for v in values:
        peak = max(peak, v)
        worst = min(worst, v / peak - 1.0)
    return worst


def fill_cpi(cpi: dict[str, float], start: str, end: str, max_gap: int = 2) -> Optional[tuple[dict[str, float], list[str]]]:
    """CPI with interior gaps filled by straight-line interpolation between the neighbouring PUBLISHED months, and the list of filled months.
    BLS published no October 2025 CPI (federal shutdown), a real hole inside every 10-year window. The window's first and last month must be
    published, and a gap of more than ``max_gap`` months is not bridged (None). Filled months are reported, never silent."""
    if start not in cpi or end not in cpi:
        return None
    out: dict[str, float] = {}
    filled: list[str] = []
    s, e = month_index(start), month_index(end)
    have = [i for i in range(s, e + 1) if month_str(i) in cpi]
    for i in range(s, e + 1):
        m = month_str(i)
        if m in cpi:
            out[m] = cpi[m]
            continue
        lo = max(j for j in have if j < i)
        hi = min(j for j in have if j > i)
        if hi - lo - 1 > max_gap:
            return None
        out[m] = cpi[month_str(lo)] + (cpi[month_str(hi)] - cpi[month_str(lo)]) * (i - lo) / (hi - lo)
        filled.append(m)
    return out, filled


def window_start(first_month: str, end_month: str, window: int = WINDOW_MONTHS) -> tuple[str, bool]:
    """(start month, aligned). Aligned = the ticker has less than ``window`` months of history, so the window starts at its first month."""
    want = shift(end_month, -window)
    return (first_month, True) if first_month > want else (want, False)


def compound(prices: Series, cpi: Series, end_month: str, window: int = WINDOW_MONTHS, spy: Optional[Series] = None) -> Optional[dict]:
    """$10,000 trailing-window result for one ticker, or None when the history is shorter than MIN_MONTHS or an input month is missing."""
    p = dict(clean(prices))
    c = dict(clean(cpi))
    if not p:
        return None
    first = min(m for m in p if m <= end_month) if any(m <= end_month for m in p) else None
    if first is None:
        return None
    start, aligned = window_start(first, end_month, window)
    n = month_index(end_month) - month_index(start)
    if n < MIN_MONTHS or start not in p or end_month not in p:
        return None
    filled_cpi = fill_cpi(c, start, end_month)
    if filled_cpi is None:
        return None
    c, cpi_filled = filled_cpi
    months = [month_str(i) for i in range(month_index(start), month_index(end_month) + 1)]
    if any(m not in p for m in months):
        return None                      # price gaps are never imputed
    wealth = [START * p[m] / p[start] for m in months]
    real = [w * c[start] / c[m] for w, m in zip(wealth, months)]
    hurdle = [START * c[m] / c[start] for m in months]
    nom_cagr, infl_cagr, real_cagr = cagr(START, wealth[-1], n), cagr(c[start], c[end_month], n), cagr(START, real[-1], n)
    out = {
        "start": start, "end": end_month, "months": n, "aligned": aligned, "nominal_end": wealth[-1], "real_end": real[-1], "hurdle_end": hurdle[-1],
        "nominal_cagr": nom_cagr, "real_cagr": real_cagr, "inflation_cagr": infl_cagr,
        "spread_vs_inflation": None if nom_cagr is None or infl_cagr is None else nom_cagr - infl_cagr,
        "real_gain_per_year": (real[-1] - START) / (n / 12.0), "max_drawdown": max_drawdown(wealth), "spread_vs_spy": None, "cpi_filled": cpi_filled,
        # leaderboard fields (BLOCK 04B): multiple = ending value / $10,000; cagr_pct in percent; the CPI hurdle for the same window
        "multiple": wealth[-1] / START, "cagr_pct": None if nom_cagr is None else nom_cagr * 100.0, "ending_value": wealth[-1],
        "real_multiple": real[-1] / START, "cpi_hurdle_multiple": hurdle[-1] / START, "cpi_hurdle_cagr": infl_cagr, "cpi_hurdle_ending": hurdle[-1],
    }
    if spy:
        s = dict(clean(spy))
        if start in s and end_month in s and nom_cagr is not None:
            sc = cagr(s[start], s[end_month], n)
            out["spread_vs_spy"] = None if sc is None else nom_cagr - sc
    return out
