"""Crypto liquidity & sentiment analytics (BLOCK CRYPTO-01). Deterministic, read-only, no forecasts.

Every function maps persisted series to derived series or a gauge. Missing inputs give None (never 0);
non-finite results are impossible by construction (``_f`` rejects them). Nothing here is a trading signal:
RSI is reported descriptively as an oscillator reading, the gauge as a percentile of its own history.
"""
from __future__ import annotations

import math
from datetime import date, timedelta
from typing import Optional

from ..models import Frequency, NormalizedObservation, QualityStatus, RiskGauge, SeriesKind
from ..normalization.series import Series
from . import risk_gauges as rg

GAUGE_ID = "crypto_liquidity_sentiment"
# DeFiLlama / CoinGecko history is deep, but Alternative.me's Fear & Greed free endpoint holds ~365 days, so the
# rolling window is 180 days (>= 90 needed) rather than the 252-day macro default.
GAUGE_LOOKBACK = 180
RSI_PERIOD = 14


def _f(x: Optional[float]) -> Optional[float]:
    return x if x is not None and math.isfinite(x) else None


def _div(a: Optional[float], b: Optional[float]) -> Optional[float]:
    a, b = _f(a), _f(b)
    return None if a is None or b is None or b == 0 else _f(a / b)


def _by_date(s: Optional[Series]) -> dict[date, Optional[float]]:
    return {} if s is None else s.as_dict()


# ---- series transforms -------------------------------------------------------------------------------------------
def net_change(s: Series, days: int, out_id: str, unit: Optional[str] = None) -> Series:
    """value(t) - value(t - days) on exact calendar-day lags; None if either end is missing."""
    d = s.as_dict()
    pts: list[tuple[date, Optional[float]]] = []
    for t, v in s.points:
        prev = d.get(t - timedelta(days=days))
        pts.append((t, None if v is None or prev is None else _f(v - prev)))
    return Series(out_id, unit or s.unit, SeriesKind.FLOW, Frequency.DAILY, pts)


def growth_pct(s: Series, days: int, out_id: str) -> Series:
    """Percent change over ``days`` calendar days; None if either end is missing or the base is not positive."""
    d = s.as_dict()
    pts: list[tuple[date, Optional[float]]] = []
    for t, v in s.points:
        prev = d.get(t - timedelta(days=days))
        base_ok = prev is not None and prev > 0
        pts.append((t, None if v is None or not base_ok else _f((v - prev) / prev * 100)))  # type: ignore[operator]
    return Series(out_id, "percent", SeriesKind.RATIO, Frequency.DAILY, pts)


def rolling_sum(s: Series, days: int, out_id: str, unit: str) -> Series:
    """Sum over the trailing ``days`` calendar days; None unless every day in the window is present."""
    d = s.as_dict()
    pts = []
    for t, _ in s.points:
        window = [d.get(t - timedelta(days=i)) for i in range(days)]
        pts.append((t, None if any(v is None for v in window) else _f(sum(window))))  # type: ignore[arg-type]
    return Series(out_id, unit, SeriesKind.FLOW, Frequency.DAILY, pts)


def rolling_mean(s: Series, days: int, out_id: str) -> Series:
    d = s.as_dict()
    pts = []
    for t, _ in s.points:
        window = [d.get(t - timedelta(days=i)) for i in range(days)]
        pts.append((t, None if any(v is None for v in window) else _f(sum(window) / days)))  # type: ignore[arg-type]
    return Series(out_id, s.unit, s.kind, Frequency.DAILY, pts)


def annualize(s: Series, window_days: int, out_id: str) -> Series:
    """Trailing-window total scaled to a year: total x 365.2425 / window_days (same convention as the Treasury flows)."""
    return Series(out_id, "trillions_usd_per_year", SeriesKind.FLOW, Frequency.DAILY,
                  [(t, None if v is None else _f(v * 365.2425 / window_days)) for t, v in s.points], annualized=True)


def ratio_series(num: Series, den: Series, out_id: str, scale: float = 1.0, unit: str = "ratio") -> Series:
    dn = den.as_dict()
    return Series(out_id, unit, SeriesKind.RATIO, num.frequency,
                  [(t, None if v is None or _div(v, dn.get(t)) is None else _f(_div(v, dn.get(t)) * scale)) for t, v in num.points])


def rsi_wilder(closes: Series, period: int = RSI_PERIOD, out_id: str = "RSI") -> Series:
    """Wilder's RSI on consecutive daily closes, 0..100. A missing day or a gap restarts the calculation (no value is
    carried across a hole). The first value needs ``period`` consecutive changes."""
    pts: list[tuple[date, Optional[float]]] = []
    gains: list[float] = []
    losses: list[float] = []
    avg_g: Optional[float] = None
    avg_l: Optional[float] = None
    prev: Optional[tuple[date, float]] = None
    for d, v in closes.points:
        if v is None:
            prev, gains, losses, avg_g, avg_l = None, [], [], None, None
            pts.append((d, None))
            continue
        if prev is None or (d - prev[0]).days != 1:
            gains, losses, avg_g, avg_l = [], [], None, None
            prev = (d, v)
            pts.append((d, None))
            continue
        ch = v - prev[1]
        g, lo = max(ch, 0.0), max(-ch, 0.0)
        if avg_g is None or avg_l is None:
            gains.append(g)
            losses.append(lo)
            if len(gains) == period:
                avg_g, avg_l = sum(gains) / period, sum(losses) / period
        else:
            avg_g = (avg_g * (period - 1) + g) / period
            avg_l = (avg_l * (period - 1) + lo) / period
        if avg_g is None or avg_l is None:
            val = None
        elif avg_l == 0:
            val = 100.0 if avg_g > 0 else None   # flat: undefined, not 0 or 50
        else:
            val = _f(100.0 - 100.0 / (1.0 + avg_g / avg_l))
        pts.append((d, val))
        prev = (d, v)
    return Series(out_id, "index", SeriesKind.RATIO, Frequency.DAILY, pts)


def stablecoin_to_m2_pct(stable: Optional[Series], m2: Optional[Series]) -> Optional[Series]:
    """Stablecoin supply / US M2 x 100, aligned in time: each M2 month (observed on the 1st) is paired with the stablecoin
    supply on that month's LAST day, so both describe the same month-end."""
    if stable is None or m2 is None:
        return None
    sd = stable.as_dict()
    pts: list[tuple[date, Optional[float]]] = []
    for d, v in m2.points:
        nxt = date(d.year + (d.month == 12), d.month % 12 + 1, 1)
        me = nxt - timedelta(days=1)
        s = sd.get(me)
        r = None if v is None or s is None else _div(s, v)   # both in trillions
        pts.append((me, None if r is None else _f(r * 100)))
    return Series("crypto_stablecoin_to_m2_pct", "percent", SeriesKind.RATIO, Frequency.MONTHLY, pts)


def velocity(volume_24h: Optional[float], market_cap: Optional[float]) -> Optional[float]:
    """Annualized 24h spot volume over total market cap (the crypto analogue of M2 velocity)."""
    v = _div(volume_24h, market_cap)
    return None if v is None else _f(v * 365.2425)


# ---- normalized-observation helper --------------------------------------------------------------------------------
def to_normalized(s: Series, category: str, source: str, vintage: str, origin: str, inputs: list[str],
                  native_unit: Optional[str] = None, method: str = "deterministic") -> list[NormalizedObservation]:
    return [NormalizedObservation(
        metric_id=s.series_id, category=category, observation_date=d.isoformat(), source=source, native_frequency="daily"
        if s.frequency == Frequency.DAILY else "monthly", native_value=v, native_unit=native_unit or s.unit,
        normalized_value=v, normalized_unit=s.unit, annualization_factor=365.2425 / 30 if s.annualized else None,
        annualization_method="trailing_30d_x_365.2425/30" if s.annualized else "none", seasonally_adjusted=False,
        is_estimate=False, is_revised=False,
        quality_status=(QualityStatus.PROVISIONAL if v is not None else QualityStatus.MISSING).value,
        vintage_date=vintage, data_origin=origin, inputs=inputs) for d, v in s.points]


# ---- the gauge ---------------------------------------------------------------------------------------------------
def liquidity_sentiment_gauge(stable_growth_30d: Optional[Series], fee_momentum_30d: Optional[Series],
                              fear_greed: Optional[Series]) -> list[RiskGauge]:
    """crypto_liquidity_sentiment: equal-weight rolling z-scores of (1) 30-day stablecoin supply growth, (2) 30-day
    on-chain fee momentum, (3) the Fear & Greed index. The 0-100 needle is the composite's percentile of its own history
    (the same engine, bands and classification as the macro storm gauges)."""
    comps = [
        rg.Component("StablecoinGrowth30D", stable_growth_30d, 1 / 3, required_inputs=("CRYPTO:STABLECOIN_SUPPLY",)),
        rg.Component("OnChainFeeMomentum30D", fee_momentum_30d, 1 / 3, required_inputs=("CRYPTO:PROTOCOL_FEES_DAILY",)),
        rg.Component("FearGreedIndex", fear_greed, 1 / 3, required_inputs=("CRYPTO:FEAR_GREED",)),
    ]
    available = {i for c in comps if c.series is not None for i in c.required_inputs}
    return rg.composite_gauge(GAUGE_ID, comps, Frequency.DAILY, lookback=GAUGE_LOOKBACK, available=available)
