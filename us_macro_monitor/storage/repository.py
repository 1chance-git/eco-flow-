"""Bridges persisted raw observations into typed ``Series`` for analytics.

Reads the *latest vintage* (as-of view) and uses NORMALIZED values only, so
every downstream calculation operates in canonical units (USD trillions for
dollar amounts).
"""
from __future__ import annotations

from typing import Optional

from ..models import Frequency, SeriesKind
from ..normalization.observation_dates import parse_date
from ..normalization.series import Series
from .db import Store


def load_series(store: Store, series_id: str, kind: SeriesKind, frequency: Frequency,
                source: Optional[str] = None, annualized: bool = False, alias: Optional[str] = None) -> Optional[Series]:
    rows = store.latest_raw(series_id, source)
    if not rows:
        return None
    units = {r.normalized_unit for r in rows}
    if len(units) != 1:
        raise ValueError(f"{series_id}: inconsistent normalized units {units}")
    return Series(alias or series_id, units.pop(), kind, frequency,
                  [(parse_date(r.observation_date), r.normalized_value) for r in rows],
                  annualized=annualized,
                  seasonally_adjusted=rows[-1].seasonal_adjustment in ("SA", "SAAR"),
                  provenance=[f"{rows[-1].source}:{series_id}"])
