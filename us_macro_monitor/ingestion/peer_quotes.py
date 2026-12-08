"""Latest closes (and, for foreign ADRs, market caps) for the peer metrics (BLOCK MICRO-10).

UNOFFICIAL Yahoo Finance data via yfinance, fetched in batches at build time. Fail-soft: a ticker without a quote simply has no EV-based figures
(the peer table shows "Awaiting Data"); nothing is estimated. The ADR market cap lets the valuation engine detect ordinary-share-per-ADR bundles.
"""
from __future__ import annotations

import math
from typing import Callable, Optional

Downloader = Callable[[list[str]], dict[str, tuple[str, float]]]
CapFetcher = Callable[[str], Optional[float]]


def _yf_download(chunk: list[str]) -> dict[str, tuple[str, float]]:
    import yfinance as yf  # optional dependency (requirements-market.txt)

    df = yf.download(" ".join(chunk), period="10d", auto_adjust=False, group_by="ticker", progress=False, threads=True)
    out: dict[str, tuple[str, float]] = {}
    for t in chunk:
        try:
            s = (df[t] if len(chunk) > 1 else df)["Close"].dropna()
            if len(s):
                out[t] = (str(s.index[-1].date()), float(s.iloc[-1]))
        except Exception:  # noqa: BLE001 -- missing / delisted symbol in the batch
            continue
    return out


def _yf_cap(t: str) -> Optional[float]:
    import yfinance as yf

    try:
        v = yf.Ticker(t).fast_info["marketCap"]
        return float(v) if v and math.isfinite(float(v)) and float(v) > 0 else None
    except Exception:  # noqa: BLE001
        return None


def fetch_quotes(tickers: list[str], adr_tickers: list[str] = (), download: Downloader = _yf_download, cap: CapFetcher = _yf_cap, chunk: int = 80) -> dict:
    """{"closes": {T: {"date", "price"}}, "market_caps": {T: cap}, "missing": [T]} for the tickers Yahoo knows."""
    closes: dict[str, dict] = {}
    for i in range(0, len(tickers), chunk):
        try:
            got = download(list(tickers[i:i + chunk]))
        except Exception:  # noqa: BLE001 -- yfinance missing or Yahoo unreachable: the rest of the build goes on without quotes
            got = {}
        for t, (d, p) in got.items():
            if isinstance(p, (int, float)) and math.isfinite(p) and p > 0:
                closes[t] = {"date": d, "price": p}
    caps = {t: c for t in adr_tickers if t in closes and (c := cap(t))}
    return {"closes": closes, "market_caps": caps, "missing": [t for t in tickers if t not in closes]}
