"""10Y $10K view: read-only monthly total-return series for any ticker (Yahoo chart API, UNOFFICIAL). Local app only; the public site
uses build-time files for the archetypes plus the Pages Function /px/<ticker> for any other symbol."""
from __future__ import annotations

import threading
import time

from fastapi import APIRouter, HTTPException

from ..ingestion import compounding as cmp_

router = APIRouter(prefix="/api/v1/compounding", tags=["compounding"])
_cache: dict[str, tuple[float, dict]] = {}
_lock = threading.Lock()
TTL = 6 * 3600


@router.get("/{ticker}")
def monthly_total_return(ticker: str) -> dict:
    t = ticker.upper()
    with _lock:
        hit = _cache.get(t)
        if hit and hit[0] > time.time():
            return hit[1]
    try:
        body = cmp_.fetch_monthly(t)
    except cmp_.PriceError as e:
        raise HTTPException(e.status if e.status in (404, 422) else 502, str(e)) from e
    with _lock:
        if len(_cache) > 64:
            _cache.pop(min(_cache, key=lambda k: _cache[k][0]))
        _cache[t] = (time.time() + TTL, body)
    return body
