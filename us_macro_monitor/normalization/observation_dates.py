"""Observation-date utilities. Original timestamps are never rewritten."""
from __future__ import annotations

import calendar
from datetime import date, timedelta

MONTHS = {name: i for i, name in enumerate(calendar.month_name) if name}


def parse_date(s: str) -> date:
    return date.fromisoformat(s[:10])


def month_end(d: date) -> date:
    return date(d.year, d.month, calendar.monthrange(d.year, d.month)[1])


def month_start(d: date) -> date:
    return date(d.year, d.month, 1)


def quarter_of(d: date) -> tuple[int, int]:
    return d.year, (d.month - 1) // 3 + 1


def quarter_start(year: int, q: int) -> date:
    return date(year, 3 * (q - 1) + 1, 1)


def quarter_end(year: int, q: int) -> date:
    return month_end(date(year, 3 * q, 1))


def period_end_date(d: date, frequency: str) -> date:
    """Date a STOCK observation is measured at. FRED/BEA stamp quarterly and monthly
    observations with the period START (2026Q2 level -> 2026-04-01) but the level is
    as of the period END (2026-06-30). Daily/weekly observations are already point dates.
    ``frequency`` is a Frequency value ('daily', 'weekly', 'monthly', 'quarterly', 'annual')."""
    f = getattr(frequency, "value", frequency)
    if f == "quarterly":
        return quarter_end(*quarter_of(d))
    if f == "monthly":
        return month_end(d)
    if f == "annual":
        return date(d.year, 12, 31)
    return d


def days_in_month(d: date) -> int:
    return calendar.monthrange(d.year, d.month)[1]


def days_in_quarter(year: int, q: int) -> int:
    return (quarter_end(year, q) - quarter_start(year, q)).days + 1


def fiscal_month_to_calendar(fiscal_year: int, month_name: str) -> date:
    """US federal FY N runs Oct (N-1) .. Sep N. Returns the calendar month-end."""
    m = MONTHS[month_name.strip()]
    year = fiscal_year - 1 if m >= 10 else fiscal_year
    return month_end(date(year, m, 1))


def bea_period_to_date(period: str) -> date:
    """'2024Q3' -> 2024-07-01 (FRED convention: quarter start); '2024' -> Jan 1."""
    period = period.strip()
    if "Q" in period:
        y, q = period.split("Q")
        return quarter_start(int(y), int(q))
    if "M" in period:
        y, m = period.split("M")
        return date(int(y), int(m), 1)
    return date(int(period), 1, 1)


def wednesday_on_or_before(d: date) -> date:
    return d - timedelta(days=(d.weekday() - 2) % 7)
