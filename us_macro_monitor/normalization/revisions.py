"""Vintage / revision analysis over persisted raw observations."""
from __future__ import annotations

from collections import defaultdict
from typing import Iterable, Optional

from ..models import RawObservation


def latest_vintage(obs: Iterable[RawObservation]) -> dict[tuple[str, str], RawObservation]:
    """Latest vintage per (series_id, observation_date)."""
    best: dict[tuple[str, str], RawObservation] = {}
    for o in obs:
        k = (o.series_id, o.observation_date)
        if k not in best or o.vintage_date > best[k].vintage_date:
            best[k] = o
    return best


def revision_history(obs: Iterable[RawObservation]) -> dict[tuple[str, str], list[tuple[str, Optional[float]]]]:
    hist: dict[tuple[str, str], list[tuple[str, Optional[float]]]] = defaultdict(list)
    for o in obs:
        hist[(o.series_id, o.observation_date)].append((o.vintage_date, o.raw_value))
    return {k: sorted(v) for k, v in hist.items()}


def is_revised(history: list[tuple[str, Optional[float]]], tol: float = 0.0) -> bool:
    vals = [v for _, v in history]
    if len(vals) < 2:
        return False
    first = vals[0]
    return any((v is None) != (first is None) or (v is not None and first is not None and abs(v - first) > tol)
               for v in vals[1:])
