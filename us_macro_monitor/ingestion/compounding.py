"""Monthly total-return series for the 10Y $10K view (BLOCK 04): Yahoo Finance chart API, UNOFFICIAL, read-only.

``adjclose`` is Yahoo's split- AND dividend-adjusted close (total return with dividends reinvested). Monthly bars are stamped with the
first trading day of the month and close on its last day, so a bar is the month-end value (stamp + 12 h gives its month for every exchange and DST state). Yahoo appends one extra real-time bar for
today that duplicates the current month: months are de-duplicated (last wins) and the radar drops the current, incomplete month.
Fail-soft: every ticker is independent and a failure leaves that file absent; it never fails the build or invents data.
"""
from __future__ import annotations

import json
import math
import re
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Optional

import requests

from ..analytics import compounding as cm

CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{ticker}"
UA = "Mozilla/5.0 (compatible; CompanyMicroRadar/1.0; research@local.app)"
TICKER_RE = re.compile(r"^[A-Z0-9][A-Z0-9.\-=^]{0,11}$")
ARCHETYPES = ["MSFT", "XOM", "ASML", "TSM", "NVDA", "V", "SPGI", "SPY", "QQQ", "GLD"]   # mirrored by frontend/lib/compoundingConfig.ts
RANGE = "11y"


class PriceError(RuntimeError):
    def __init__(self, message: str, status: Optional[int] = None) -> None:
        super().__init__(message)
        self.status = status


def compounding_file(ticker: str) -> str:
    return "data/compounding_" + re.sub(r"[^A-Za-z0-9]+", "_", ticker.upper()) + ".json"


def parse_chart(payload: Any, ticker: str) -> dict:
    """Yahoo chart JSON -> {symbol, currency, first_month, months, adj}. Raises PriceError on an error payload or no usable bars."""
    chart = (payload or {}).get("chart") or {}
    if chart.get("error"):
        raise PriceError(str((chart["error"] or {}).get("description") or "Yahoo returned an error"), 404)
    res = (chart.get("result") or [None])[0]
    if not res:
        raise PriceError("Yahoo returned no data for " + ticker, 404)
    meta = res.get("meta") or {}
    ts = res.get("timestamp") or []
    ind = res.get("indicators") or {}
    adj = ((ind.get("adjclose") or [{}])[0] or {}).get("adjclose")
    if adj is None:
        adj = ((ind.get("quote") or [{}])[0] or {}).get("close") or []   # instruments without dividends carry no separate adjclose
    pts = []
    for t, v in zip(ts, adj):
        if v is None or not isinstance(v, (int, float)) or not math.isfinite(v) or v <= 0:
            continue
        # a monthly bar is stamped at local midnight of the month's first trading day (04:00 or 05:00 UTC in New York depending on DST,
        # the previous evening in UTC for Asian exchanges); +12 h lands on that same local day for every exchange
        d = datetime.fromtimestamp(int(t) + 12 * 3600, tz=timezone.utc)
        pts.append((f"{d.year:04d}-{d.month:02d}", float(v)))
    series = cm.clean(pts)
    if len(series) < 2:
        raise PriceError("not enough monthly history for " + ticker, 404)
    return {"symbol": str(meta.get("symbol") or ticker).upper(), "currency": meta.get("currency"), "first_month": series[0][0],
            "months": [m for m, _ in series], "adj": [round(v, 6) for _, v in series]}


def fetch_monthly(ticker: str, session: Any = None, retries: int = 3, sleep: Callable[[float], None] = time.sleep) -> dict:
    t = ticker.strip().upper()
    if not TICKER_RE.match(t):
        raise PriceError("ticker must be 1-12 characters: letters, digits, '.', '-', '=' or '^'", 422)
    s = session or requests
    last = "request failed"
    for attempt in range(retries):
        try:
            r = s.get(CHART_URL.format(ticker=t), params={"range": RANGE, "interval": "1mo", "events": "div|split"}, headers={"User-Agent": UA}, timeout=30)
        except requests.RequestException as e:
            last = type(e).__name__
        else:
            if r.status_code == 200:
                try:
                    return finish(parse_chart(r.json(), t))
                except ValueError as e:
                    raise PriceError("non-JSON response from Yahoo") from e
            if r.status_code == 404:
                raise PriceError("Yahoo has no such symbol: " + t, 404)
            last = f"HTTP {r.status_code}"
            if r.status_code not in (429, 500, 502, 503, 504):
                raise PriceError(last, r.status_code)
        if attempt < retries - 1:
            sleep(2.0 * 2 ** attempt)
    raise PriceError(f"{last} from Yahoo after {retries} attempts")


def finish(body: dict, now: Optional[datetime] = None) -> dict:
    body.update({"basis": "UNOFFICIAL", "adjusted": "split- and dividend-adjusted close (total return, dividends reinvested)", "frequency": "monthly, month-end",
                 "source": "Yahoo Finance chart API (unofficial, delayed)", "retrieved_at": (now or datetime.now(timezone.utc)).replace(microsecond=0).isoformat().replace("+00:00", "Z")})
    return body


def trailing_stats(body: dict, today: date) -> Optional[dict]:
    """Nominal trailing-120-month reference computed at build time (the frontend recomputes it; a test requires both to agree)."""
    pts = cm.completed_months(list(zip(body["months"], body["adj"])), today.isoformat())
    if not pts:
        return None
    end = pts[-1][0]
    first = pts[0][0]
    start, aligned = cm.window_start(first, end)
    p = dict(pts)
    n = cm.month_index(end) - cm.month_index(start)
    if n < cm.MIN_MONTHS or start not in p:
        return None
    wealth = [cm.START * p[cm.month_str(i)] / p[start] for i in range(cm.month_index(start), cm.month_index(end) + 1) if cm.month_str(i) in p]
    return {"asof_today": today.isoformat(), "start": start, "end": end, "aligned": aligned, "months": n, "nominal_end": wealth[-1],
            "nominal_cagr": cm.cagr(cm.START, wealth[-1], n), "max_drawdown": cm.max_drawdown(wealth)}


def precache(out: Path, tickers: Optional[list[str]] = None, session: Any = None, pause: float = 0.6, today: Optional[date] = None,
             sleep: Callable[[float], None] = time.sleep) -> dict:
    written, errors = [], []
    today = today or date.today()
    for t in tickers or ARCHETYPES:
        try:
            body = fetch_monthly(t, session, sleep=sleep)
            body["stats"] = trailing_stats(body, today)
            dest = out / compounding_file(t)
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text(json.dumps(body, separators=(",", ":"), allow_nan=False))
            written.append(t)
        except (PriceError, ValueError) as e:
            errors.append({"step": "compounding:" + t, "error": str(e)[:200]})
        sleep(pause)
    return {"written": written, "errors": errors}
