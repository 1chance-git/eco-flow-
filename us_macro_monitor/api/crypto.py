"""Crypto liquidity & on-chain cash-flow read models (BLOCK CRYPTO-01). Read-only over the BLOCK 01 store.

Everything is tagged UNOFFICIAL market data / provisional quality; a missing or old input is returned as
``awaiting_data`` / ``stale`` with a null value -- never 0. Timestamps are preserved: ``observation_date`` is the UTC
calendar day (00:00:00 UTC alignment) and ``timestamp_unix`` / ``timestamp_utc`` are the source's native timestamp.
"""
from __future__ import annotations

import json
from datetime import date
from typing import Any, Iterator, Optional

from .catalog import BAND_LABELS, DIRECTION_LABELS
from .db import ReadOnlyStore
from .services import _composite, fin, run_meta

GAUGE_ID = "crypto_liquidity_sentiment"
GAUGE_META = {
    "label": "Crypto Liquidity & Sentiment",
    "question": "Is on-chain dollar liquidity expanding, are protocol fees growing, and is sentiment hot or cold, "
                "relative to the last year?",
    "components": {"StablecoinGrowth30D": ("Stablecoin supply, 30-day growth", "%"),
                   "OnChainFeeMomentum30D": ("On-chain fees, 30-day momentum", "%"),
                   "FearGreedIndex": ("Fear & Greed index", "index")},
    "explanatory": {},
}
# monthly: the stablecoin/M2 ratio is aligned to M2's month-end and M2 is published ~4-8 weeks after it
MAX_AGE_DAYS = {"daily": 3, "snapshot": 2, "monthly": 75}
ATTRIBUTION = [
    {"source": "DeFiLlama", "url": "https://defillama.com", "covers": "stablecoin supply, DeFi TVL, protocol fees"},
    {"source": "CoinGecko", "url": "https://www.coingecko.com", "covers": "market cap, volume, BTC/ETH prices"},
    {"source": "Alternative.me", "url": "https://alternative.me/crypto/fear-and-greed-index/", "covers": "Fear & Greed index"},
]


def _envelope(row: dict) -> dict:
    try:
        return json.loads(row.get("raw_text") or "{}")
    except ValueError:
        return {}


def _age_days(run_date: Optional[str], obs_date: Optional[str]) -> Optional[int]:
    if not run_date or not obs_date:
        return None
    return (date.fromisoformat(run_date) - date.fromisoformat(obs_date)).days


def _status(run_date: Optional[str], obs_date: Optional[str], value: Optional[float], kind: str) -> str:
    if value is None or obs_date is None:
        return "awaiting_data"
    age = _age_days(run_date, obs_date)
    return "stale" if age is not None and age > MAX_AGE_DAYS[kind] else "ok"


def _raw(s: ReadOnlyStore, sid: str) -> Optional[dict]:
    rows = [r for r in s.latest_series(sid) if fin(r["normalized_value"]) is not None]
    return rows[-1] if rows else None


def _metric(s: ReadOnlyStore, mid: str) -> Optional[dict]:
    rows = [r for r in s.normalized_series(mid) if fin(r["normalized_value"]) is not None]
    return rows[-1] if rows else None


def _kpi(kid: str, label: str, value: Optional[float], unit: str, display_unit: str, obs_date: Optional[str],
         run_date: Optional[str], kind: str = "daily", ts: Optional[dict] = None, spark: Optional[str] = None,
         note: str = "", basis: str = "UNOFFICIAL", **extra: Any) -> dict:
    v = fin(value)
    st = _status(run_date, obs_date, v, kind)
    return {"id": kid, "label": label, "value": v, "unit": unit, "display_unit": display_unit, "observation_date": obs_date,
            "timestamp_unix": (ts or {}).get("unix"), "timestamp_utc": (ts or {}).get("iso"), "status": st,
            "quality_status": "awaiting_data" if st == "awaiting_data" else "provisional", "basis": basis,
            "spark_series": spark, "note": note, **extra}


def overview(s: ReadOnlyStore) -> dict:
    meta = run_meta(s)
    rd = meta.get("run_date")
    src_status = (meta.get("sources") or {}).get("CRYPTO")
    k: list[dict] = []

    mc = _raw(s, "CRYPTO:TOTAL_MCAP")
    k.append(_kpi("total_market_cap", "Total crypto market cap", mc and mc["normalized_value"], "trillions_usd", "$T",
                  mc and mc["observation_date"], rd, "snapshot", mc and _envelope(mc), spark="CRYPTO:BTC_MCAP",
                  note="Point-in-time quote: CoinGecko's free tier has no total-market-cap history. Sparkline shows BTC market cap."))

    sup = _raw(s, "CRYPTO:STABLECOIN_SUPPLY")
    f7, f30 = _metric(s, "crypto_stablecoin_net_flow_7d_snapshot"), _metric(s, "crypto_stablecoin_net_flow_30d_snapshot")
    basis_note = "7D/30D net flow: live snapshot of USD-pegged stablecoins vs 7/30 days earlier (DeFiLlama)."
    if f7 is None or f30 is None:   # snapshot endpoint down: fall back to history-based all-peg flows
        f7, f30 = _metric(s, "crypto_stablecoin_net_flow_7d"), _metric(s, "crypto_stablecoin_net_flow_30d")
        basis_note = "7D/30D net flow from completed-day history, all pegs (the live snapshot was unavailable)."
    k.append(_kpi("stablecoin_supply", "Stablecoin supply", sup and sup["normalized_value"], "trillions_usd", "$B",
                  sup and sup["observation_date"], rd, "daily", sup and _envelope(sup), spark="CRYPTO:STABLECOIN_SUPPLY",
                  note=basis_note + " Supply is the last completed UTC day, all pegs USD-converted.",
                  net_flow_7d=fin(f7 and f7["normalized_value"]), net_flow_30d=fin(f30 and f30["normalized_value"]),
                  flow_date=(f30 or f7 or {}).get("observation_date")))

    fa = _metric(s, "crypto_fees_annualized")
    fm = _metric(s, "crypto_fee_momentum_30d_pct")
    fee_row = _raw(s, "CRYPTO:PROTOCOL_FEES_DAILY")
    k.append(_kpi("protocol_fees", "On-chain protocol fees (annualized)", fa and fa["normalized_value"], "trillions_usd_per_year", "$B/yr",
                  fa and fa["observation_date"], rd, "daily", fee_row and _envelope(fee_row), spark="metric:crypto_fees_annualized",
                  note="Trailing 30 completed days x 365.2425 / 30: fees actually paid by users to on-chain protocols.",
                  daily_fees=fin(fee_row and fee_row["normalized_value"]), momentum_30d_pct=fin(fm and fm["normalized_value"])))

    fg = _raw(s, "CRYPTO:FEAR_GREED")
    fga = _metric(s, "crypto_fear_greed_30d_avg")
    k.append(_kpi("fear_greed", "Crypto Fear & Greed", fg and fg["raw_value"], "index", "0-100", fg and fg["observation_date"], rd, "daily",
                  fg and _envelope(fg), spark="CRYPTO:FEAR_GREED", note="0 = extreme fear, 100 = extreme greed (Alternative.me).",
                  classification=((_envelope(fg).get("native") or {}).get("value_classification") if fg else None),
                  avg_30d=fin(fga and fga["normalized_value"])))

    vel, vel_row = _metric(s, "crypto_liquidity_velocity"), None
    s2m = _metric(s, "crypto_stablecoin_to_m2_pct")
    fy = _metric(s, "crypto_fee_yield_pct")
    rb, re_ = _metric(s, "crypto_btc_rsi14"), _metric(s, "crypto_eth_rsi14")
    secondary = [
        _kpi("liquidity_velocity", "Crypto liquidity velocity", vel and vel["normalized_value"], "ratio", "x", vel and vel["observation_date"], rd, "snapshot",
             note="24h spot volume x 365.2425 / total market cap (the crypto analogue of M2 velocity)."),
        _kpi("stablecoin_to_m2", "Stablecoin supply / US M2", s2m and s2m["normalized_value"], "percent", "%", s2m and s2m["observation_date"], rd, "monthly",
             note="Aligned to M2's observation month-end, so both describe the same month (M2 is published with a lag).", basis="DERIVED"),
        _kpi("fee_yield", "On-chain fee yield (fees / TVL)", fy and fy["normalized_value"], "percent", "%", fy and fy["observation_date"], rd, "daily",
             note="Annualized protocol fees over DeFi total value locked.", basis="DERIVED"),
        _kpi("btc_rsi14", "BTC RSI-14", rb and rb["normalized_value"], "index", "0-100", rb and rb["observation_date"], rd, "daily",
             note="Wilder RSI on 00:00-UTC daily closes. A descriptive oscillator reading, not a signal.", basis="DERIVED"),
        _kpi("eth_rsi14", "ETH RSI-14", re_ and re_["normalized_value"], "index", "0-100", re_ and re_["observation_date"], rd, "daily",
             note="Wilder RSI on 00:00-UTC daily closes. A descriptive oscillator reading, not a signal.", basis="DERIVED"),
    ]
    markets = []
    for sym in ("BTC", "ETH", "SOL"):
        m, v = _raw(s, f"CRYPTO:{sym}_MCAP_NOW"), _raw(s, f"CRYPTO:{sym}_VOLUME_24H_NOW")
        markets.append({"symbol": sym, "market_cap_trillions": fin(m and m["normalized_value"]), "volume_24h_trillions": fin(v and v["normalized_value"]),
                        "observation_date": m and m["observation_date"]})
    tv = _raw(s, "CRYPTO:TOTAL_VOLUME_24H")
    snap, hist = _raw(s, "CRYPTO:STABLECOIN_SNAPSHOT_USDPEGGED"), None
    checks = [{"check_id": r["check_id"], "observation_date": r["observation_date"], "status": r["status"], "residual": fin(r["residual"]),
               "tolerance": fin(r["tolerance"]), "detail": r["detail"]} for r in s.residuals("CRYPTO_")]
    return {"meta": meta, "source_status": src_status, "kpis": k, "secondary": secondary, "markets": markets,
            "total_volume_24h_trillions": fin(tv and tv["normalized_value"]), "checks": checks, "attribution": ATTRIBUTION,
            "notes": ["All crypto figures are UNOFFICIAL market data (free public APIs) and provisional.",
                      "Daily feeds use completed UTC days only; the current day is excluded as incomplete.",
                      "No forecasts, price targets or trading signals."]}


def gauge(s: ReadOnlyStore) -> dict:
    recs = s.gauge_records(GAUGE_ID)
    meta = run_meta(s)
    if not recs:
        return {"meta": meta, "gauge": {"gauge_id": GAUGE_ID, "label": GAUGE_META["label"], "question": GAUGE_META["question"],
                                        "score": None, "classification": "awaiting_data", "band": "Awaiting Data",
                                        "quality_status": "awaiting_data", "components": [], "explanatory": [], "history": [],
                                        "interpretation": f"{GAUGE_META['label']}: awaiting data -- no records in calculated_metrics."},
                "percentile_30d_avg": None, "rsi_btc": None, "stablecoin_to_m2": None}
    g = _composite(GAUGE_ID, GAUGE_META, recs)
    scored = [r for r in recs if fin(r["score"]) is not None and fin(r["historical_percentile"]) is not None]
    last30 = [fin(r["historical_percentile"]) for r in scored[-30:]]
    rb, s2m = _metric(s, "crypto_btc_rsi14"), _metric(s, "crypto_stablecoin_to_m2_pct")
    return {"meta": meta, "gauge": g, "percentile_30d_avg": (sum(last30) / len(last30)) if last30 else None,
            "rsi_btc": None if rb is None else {"value": fin(rb["normalized_value"]), "date": rb["observation_date"]},
            "stablecoin_to_m2": None if s2m is None else {"value": fin(s2m["normalized_value"]), "date": s2m["observation_date"]}}


# ---- CSV export ---------------------------------------------------------------------------------------------------
CSV_HEADER = ["series_id", "observation_date", "timestamp_unix", "timestamp_iso_utc", "native_value", "native_unit", "value",
              "unit", "kind", "source", "quality_status", "tag", "vintage_date"]


def csv_rows(s: ReadOnlyStore) -> Iterator[list]:
    """Raw crypto series (with the source's native Unix + ISO UTC timestamps), then derived metrics; long format."""
    for cat in s.series_catalog():
        sid = cat["series_id"]
        if not sid.startswith("CRYPTO:"):
            continue
        for r in s.latest_series(sid):
            env = _envelope(r)
            yield [sid, r["observation_date"], env.get("unix"), env.get("iso"), fin(r["raw_value"]), r["native_unit"],
                   fin(r["normalized_value"]), r["normalized_unit"], "raw", r["source"], r["quality_status"], "UNOFFICIAL",
                   r["vintage_date"]]
    for mid in sorted(m for m in s.normalized_metric_ids() if m.startswith("crypto_")):
        for r in s.normalized_series(mid):
            p = r["payload"]
            yield [mid, r["observation_date"], None, None, fin(p.get("native_value")), p.get("native_unit"), fin(r["normalized_value"]),
                   p.get("normalized_unit"), "derived", p.get("source"), r["quality_status"], "DERIVED", r["vintage_date"]]
