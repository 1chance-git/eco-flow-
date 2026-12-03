"""Crypto liquidity & on-chain cash-flow adapters (BLOCK CRYPTO-01). Read-only, keyless public APIs.

    DeFiLlama   stablecoins.llama.fi/stablecoins, /stablecoincharts/all   (supply, history)
                api.llama.fi/v2/historicalChainTvl                         (DeFi TVL)
                api.llama.fi/overview/fees                                 (protocol fees, daily)
    CoinGecko   api.coingecko.com/api/v3/global, /coins/markets, /coins/{id}/market_chart
    Alternative.me  api.alternative.me/fng                                 (Fear & Greed)

Rules (same spirit as the FRED/BEA/Treasury adapters):
  * every observation is quality_status=PROVISIONAL (market data: UNOFFICIAL in the UI), never validated;
  * the native row -- including its Unix timestamp -- is preserved as an envelope in ``raw_text`` and the
    UTC calendar date it belongs to is ``observation_date`` (00:00:00 UTC alignment);
  * dollars are normalised to USD trillions via the shared unit module; missing / non-finite values stay
    None (never 0, never NaN);
  * the CURRENT UTC day is incomplete in every daily feed, so daily history keeps completed UTC days only;
  * a source failure raises SourceError to the caller, which records it and carries on: a crypto outage
    can never fail a build.
"""
from __future__ import annotations

import json
import math
import time
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable, Optional

import requests

from ..models import DataOrigin, Frequency, QualityStatus, RawObservation, SeriesKind
from ..normalization.units import to_trillions
from .http import HttpSession, SourceError

LLAMA_STABLES = "https://stablecoins.llama.fi/stablecoins"
LLAMA_STABLE_CHARTS = "https://stablecoins.llama.fi/stablecoincharts/all"
LLAMA_TVL = "https://api.llama.fi/v2/historicalChainTvl"
LLAMA_FEES = "https://api.llama.fi/overview/fees"
CG_GLOBAL = "https://api.coingecko.com/api/v3/global"
CG_MARKETS = "https://api.coingecko.com/api/v3/coins/markets"
CG_CHART = "https://api.coingecko.com/api/v3/coins/{id}/market_chart"
FNG = "https://api.alternative.me/fng/"

COINS = {"bitcoin": "BTC", "ethereum": "ETH", "solana": "SOL"}
CHART_COINS = ("bitcoin", "ethereum")  # history for RSI and market-cap comparison
ATTRIBUTION = {"DEFILLAMA": "DeFiLlama (defillama.com)", "COINGECKO": "CoinGecko (coingecko.com)",
               "ALTERNATIVE_ME": "Alternative.me (alternative.me/crypto/fear-and-greed-index)"}

# Series ids (all prefixed so they never collide with FRED / BEA / Treasury ids)
S_STABLE_SUPPLY = "CRYPTO:STABLECOIN_SUPPLY"                # all pegs, USD-converted (DeFiLlama chart)
S_STABLE_USD = "CRYPTO:STABLECOIN_SUPPLY_USDPEGGED"         # USD-pegged only (cross-check)
S_STABLE_SNAPSHOT = "CRYPTO:STABLECOIN_SNAPSHOT_USDPEGGED"  # /stablecoins now + prevDay/Week/Month
S_TVL = "CRYPTO:DEFI_TVL"
S_FEES = "CRYPTO:PROTOCOL_FEES_DAILY"
S_TOTAL_MCAP = "CRYPTO:TOTAL_MCAP"                          # current point only (history is paid on CoinGecko)
S_TOTAL_VOL = "CRYPTO:TOTAL_VOLUME_24H"
S_FNG = "CRYPTO:FEAR_GREED"


def utc_date(unix_s: float) -> date:
    return datetime.fromtimestamp(unix_s, timezone.utc).date()


def iso_utc(unix_s: float) -> str:
    return datetime.fromtimestamp(unix_s, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def finite(x: Any) -> Optional[float]:
    """float(x) if it is a real finite number, else None (strings like 'NaN', None, inf all -> None)."""
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


# ---- HTTP: 429-aware, bounded, exponential ------------------------------------------------------------------
class CryptoSession(HttpSession):
    """HttpSession that honours HTTP 429 ``Retry-After`` and bounds the total wait per request, so a throttled
    free tier degrades to a recorded failure instead of stalling a GitHub Actions build."""

    def __init__(self, retries: int = 4, backoff: float = 2.0, timeout: float = 45.0, max_wait: float = 45.0,
                 sleep: Callable[[float], None] = time.sleep) -> None:
        super().__init__(retries=retries, backoff=backoff, timeout=timeout, max_wait=max_wait)
        self._sleep = sleep
        self.waited = 0.0

    def get_json(self, url: str, params: dict[str, Any]) -> Any:
        last: Optional[str] = None
        for attempt in range(self.retries):
            wait = self.wait_for(attempt)
            try:
                r = self._s.get(url, params=params, timeout=self.timeout)
            except requests.RequestException as e:
                last = f"{type(e).__name__}"
            else:
                if r.status_code == 429:
                    ra = finite(r.headers.get("Retry-After"))
                    wait = min(self.max_wait or 60.0, max(wait, ra)) if ra is not None else wait
                    last = "HTTP 429 (rate limited)"
                elif r.status_code in (500, 502, 503, 504):
                    last = f"HTTP {r.status_code}"
                elif r.status_code >= 400:
                    raise SourceError(f"HTTP {r.status_code} from {url}")  # client errors are not retried
                else:
                    try:
                        return r.json()
                    except ValueError as e:
                        raise SourceError(f"non-JSON response from {url}") from e
            if attempt < self.retries - 1:
                self.waited += wait
                self._sleep(wait)
        raise SourceError(f"{last or 'request failed'} from {url} after {self.retries} attempts")


# ---- observation builder ---------------------------------------------------------------------------------------
def _obs(series_id: str, source: str, d: date, value: Optional[float], native_unit: str, freq: str, kind: SeriesKind,
         endpoint: str, field: str, native: Any, unix_s: Optional[float], vintage: str, origin: str) -> RawObservation:
    v = finite(value)
    norm, norm_unit, transform = to_trillions(v, native_unit)
    envelope = {"unix": None if unix_s is None else int(unix_s), "iso": None if unix_s is None else iso_utc(unix_s),
                "native": native}
    return RawObservation(
        series_id=series_id, source=source, observation_date=d.isoformat(), release_date=vintage, raw_value=v,
        native_unit=native_unit, native_frequency=freq, seasonal_adjustment="NA", normalized_value=norm,
        normalized_unit=norm_unit, transformation=transform, vintage_date=vintage, is_missing=v is None,
        quality_status=(QualityStatus.MISSING if v is None else QualityStatus.PROVISIONAL).value, data_origin=origin,
        source_endpoint=endpoint, source_field=field, raw_text=json.dumps(envelope, separators=(",", ":"), default=str))


def _complete_days(rows: list, today: date, date_of: Callable[[Any], Optional[date]]) -> list:
    """Drop the in-progress current UTC day (and anything dated in the future)."""
    out = []
    for r in rows:
        d = date_of(r)
        if d is not None and d < today:
            out.append(r)
    return out


# ---- parsers (pure; tested against shaped payloads) ------------------------------------------------------------
def parse_stablecoin_charts(payload: Any, today: date, vintage: str, origin: str) -> list[RawObservation]:
    """/stablecoincharts/all: [{date, totalCirculatingUSD: {peggedUSD: x, peggedEUR: y, ...}}]. The value is a
    DICT keyed by peg type (already USD-converted): total supply = sum of the finite entries."""
    if not isinstance(payload, list):
        raise ValueError("DeFiLlama stablecoincharts: expected a list")
    rows = _complete_days(payload, today, lambda r: utc_date(float(r["date"])) if finite(r.get("date")) is not None else None)
    out: list[RawObservation] = []
    for r in rows:
        ts = float(r["date"])
        d = utc_date(ts)
        by_peg = r.get("totalCirculatingUSD")
        vals = [finite(v) for v in by_peg.values()] if isinstance(by_peg, dict) else []
        total = sum(v for v in vals if v is not None) if any(v is not None for v in vals) else None
        usd = finite(by_peg.get("peggedUSD")) if isinstance(by_peg, dict) else None
        out.append(_obs(S_STABLE_SUPPLY, "DEFILLAMA", d, total, "usd", "daily", SeriesKind.STOCK, LLAMA_STABLE_CHARTS,
                        "totalCirculatingUSD(sum of pegs)", r, ts, vintage, origin))
        out.append(_obs(S_STABLE_USD, "DEFILLAMA", d, usd, "usd", "daily", SeriesKind.STOCK, LLAMA_STABLE_CHARTS,
                        "totalCirculatingUSD.peggedUSD", r, ts, vintage, origin))
    return out


def parse_stablecoin_snapshot(payload: Any, now_unix: float, vintage: str, origin: str) -> tuple[list[RawObservation], dict]:
    """/stablecoins: per-asset circulating now / prevDay / prevWeek / prevMonth. Only USD-pegged assets are summed
    (their circulating amount IS dollars; other pegs would need a priced conversion). Returns the four points
    (now, -1d, -7d, -30d) of USD-pegged supply and a summary."""
    assets = payload.get("peggedAssets") if isinstance(payload, dict) else None
    if not isinstance(assets, list):
        raise ValueError("DeFiLlama stablecoins: no peggedAssets")
    keys = (("circulating", 0), ("circulatingPrevDay", 1), ("circulatingPrevWeek", 7), ("circulatingPrevMonth", 30))
    sums: dict[str, float] = {k: 0.0 for k, _ in keys}
    seen: dict[str, int] = {k: 0 for k, _ in keys}
    skipped = 0
    for a in assets:
        if a.get("pegType") != "peggedUSD":
            skipped += 1
            continue
        for k, _ in keys:
            v = finite((a.get(k) or {}).get("peggedUSD"))
            if v is not None:
                sums[k] += v
                seen[k] += 1
    today = utc_date(now_unix)
    out = []
    for k, back in keys:
        d = today - timedelta(days=back)
        v = sums[k] if seen[k] else None
        out.append(_obs(S_STABLE_SNAPSHOT, "DEFILLAMA", d, v, "usd", "daily", SeriesKind.STOCK, LLAMA_STABLES + "?includePrices=true",
                        f"sum(peggedAssets[peggedUSD].{k}.peggedUSD)", {"field": k, "assets_counted": seen[k]}, None, vintage, origin))
    return out, {"usd_pegged_assets": seen["circulating"], "non_usd_pegs_skipped": skipped}


def parse_tvl(payload: Any, today: date, vintage: str, origin: str) -> list[RawObservation]:
    if not isinstance(payload, list):
        raise ValueError("DeFiLlama historicalChainTvl: expected a list")
    rows = _complete_days(payload, today, lambda r: utc_date(float(r["date"])) if finite(r.get("date")) is not None else None)
    return [_obs(S_TVL, "DEFILLAMA", utc_date(float(r["date"])), r.get("tvl"), "usd", "daily", SeriesKind.STOCK, LLAMA_TVL,
                 "tvl", r, float(r["date"]), vintage, origin) for r in rows]


def parse_fees(payload: Any, today: date, vintage: str, origin: str) -> list[RawObservation]:
    chart = payload.get("totalDataChart") if isinstance(payload, dict) else None
    if not isinstance(chart, list):
        raise ValueError("DeFiLlama fees: no totalDataChart")
    rows = _complete_days(chart, today, lambda r: utc_date(float(r[0])) if isinstance(r, list) and len(r) == 2 and finite(r[0]) is not None else None)
    return [_obs(S_FEES, "DEFILLAMA", utc_date(float(r[0])), r[1], "usd", "daily", SeriesKind.FLOW, LLAMA_FEES,
                 "totalDataChart[1]", r, float(r[0]), vintage, origin) for r in rows]


def parse_cg_global(payload: Any, vintage: str, origin: str) -> list[RawObservation]:
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, dict):
        raise ValueError("CoinGecko global: no data")
    ts = finite(data.get("updated_at"))
    if ts is None:
        raise ValueError("CoinGecko global: no updated_at")
    d = utc_date(ts)
    native = {"updated_at": data.get("updated_at"), "total_market_cap_usd": (data.get("total_market_cap") or {}).get("usd"),
              "total_volume_usd": (data.get("total_volume") or {}).get("usd")}
    return [
        _obs(S_TOTAL_MCAP, "COINGECKO", d, (data.get("total_market_cap") or {}).get("usd"), "usd", "daily", SeriesKind.STOCK,
             CG_GLOBAL, "data.total_market_cap.usd", native, ts, vintage, origin),
        _obs(S_TOTAL_VOL, "COINGECKO", d, (data.get("total_volume") or {}).get("usd"), "usd", "daily", SeriesKind.FLOW,
             CG_GLOBAL, "data.total_volume.usd", native, ts, vintage, origin)]


def parse_cg_markets(payload: Any, vintage: str, origin: str) -> list[RawObservation]:
    if not isinstance(payload, list):
        raise ValueError("CoinGecko coins/markets: expected a list")
    out = []
    for c in payload:
        sym = COINS.get(c.get("id"))
        if sym is None:
            continue
        stamp = c.get("last_updated")
        try:
            ts = datetime.fromisoformat(str(stamp).replace("Z", "+00:00")).timestamp()
        except ValueError:
            continue
        d = utc_date(ts)
        out.append(_obs(f"CRYPTO:{sym}_MCAP_NOW", "COINGECKO", d, c.get("market_cap"), "usd", "daily", SeriesKind.STOCK, CG_MARKETS,
                        "market_cap", c, ts, vintage, origin))
        out.append(_obs(f"CRYPTO:{sym}_VOLUME_24H_NOW", "COINGECKO", d, c.get("total_volume"), "usd", "daily", SeriesKind.FLOW,
                        CG_MARKETS, "total_volume", c, ts, vintage, origin))
        out.append(_obs(f"CRYPTO:{sym}_PRICE_NOW", "COINGECKO", d, c.get("current_price"), "usd_price", "daily", SeriesKind.PRICE,
                        CG_MARKETS, "current_price", c, ts, vintage, origin))
    return out


def parse_cg_chart(coin_id: str, payload: Any, today: date, vintage: str, origin: str) -> list[RawObservation]:
    """/market_chart?interval=daily: [[ms, value], ...]. 00:00 UTC points are the daily 'close' used here; the last
    point is intraday (current time) and is dropped with the rest of the incomplete current day."""
    sym = COINS[coin_id]
    if not isinstance(payload, dict) or not isinstance(payload.get("prices"), list):
        raise ValueError(f"CoinGecko market_chart {coin_id}: no prices")
    out: list[RawObservation] = []
    for key, sid, unit, kind in (("prices", f"CRYPTO:{sym}_PRICE", "usd_price", SeriesKind.PRICE),
                                 ("market_caps", f"CRYPTO:{sym}_MCAP", "usd", SeriesKind.STOCK),
                                 ("total_volumes", f"CRYPTO:{sym}_VOLUME_24H", "usd", SeriesKind.FLOW)):
        rows = payload.get(key) or []
        seen: dict[date, list] = {}
        for r in rows:
            if not (isinstance(r, list) and len(r) == 2 and finite(r[0]) is not None):
                continue
            ts = float(r[0]) / 1000.0
            d = utc_date(ts)
            if d >= today:
                continue
            if ts % 86400 != 0:        # not a 00:00:00 UTC point: keep only aligned daily points
                continue
            seen[d] = r
        for d in sorted(seen):
            r = seen[d]
            out.append(_obs(sid, "COINGECKO", d, r[1], unit, "daily", kind, CG_CHART.format(id=coin_id),
                            f"{key}[1]", r, float(r[0]) / 1000.0, vintage, origin))
    return out


def parse_fng(payload: Any, vintage: str, origin: str) -> list[RawObservation]:
    rows = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(rows, list):
        raise ValueError("Alternative.me fng: no data")
    out = []
    for r in rows:
        ts = finite(r.get("timestamp"))
        if ts is None:
            continue
        out.append(_obs(S_FNG, "ALTERNATIVE_ME", utc_date(ts), r.get("value"), "index", "daily", SeriesKind.RATIO, FNG,
                        "data[].value", r, ts, vintage, origin))
    return out


# ---- client ----------------------------------------------------------------------------------------------------------
class CryptoClient:
    """Each fetch_* returns (observations, meta) like the other adapters, so Run.ingest can record it."""

    def __init__(self, session, pause: float = 2.5, today: Optional[date] = None, now: Optional[Callable[[], float]] = None) -> None:
        self.session = session
        self.pause = pause   # CoinGecko's free tier throttles bursts: space its calls
        self._today = today
        self._now = now or time.time

    @property
    def data_origin(self) -> str:
        return getattr(self.session, "data_origin", DataOrigin.LIVE.value)

    def today(self) -> date:
        return self._today or datetime.fromtimestamp(self._now(), timezone.utc).date()

    def _vintage(self) -> str:
        return self.today().isoformat()

    def fetch_stablecoin_charts(self) -> tuple[list[RawObservation], dict]:
        p = self.session.get_json(LLAMA_STABLE_CHARTS, {})
        obs = parse_stablecoin_charts(p, self.today(), self._vintage(), self.data_origin)
        return obs, {"endpoint": LLAMA_STABLE_CHARTS, "note": "current UTC day excluded (incomplete)"}

    def fetch_stablecoin_snapshot(self) -> tuple[list[RawObservation], dict]:
        p = self.session.get_json(LLAMA_STABLES, {"includePrices": "true"})
        obs, info = parse_stablecoin_snapshot(p, self._now(), self._vintage(), self.data_origin)
        return obs, {"endpoint": LLAMA_STABLES, **info}

    def fetch_tvl(self) -> tuple[list[RawObservation], dict]:
        obs = parse_tvl(self.session.get_json(LLAMA_TVL, {}), self.today(), self._vintage(), self.data_origin)
        return obs, {"endpoint": LLAMA_TVL}

    def fetch_fees(self) -> tuple[list[RawObservation], dict]:
        p = self.session.get_json(LLAMA_FEES, {"excludeTotalDataChart": "false", "excludeTotalDataChartBreakdown": "true"})
        return parse_fees(p, self.today(), self._vintage(), self.data_origin), {"endpoint": LLAMA_FEES}

    def fetch_cg_global(self) -> tuple[list[RawObservation], dict]:
        return parse_cg_global(self.session.get_json(CG_GLOBAL, {}), self._vintage(), self.data_origin), {"endpoint": CG_GLOBAL}

    def fetch_cg_markets(self) -> tuple[list[RawObservation], dict]:
        p = self.session.get_json(CG_MARKETS, {"vs_currency": "usd", "ids": ",".join(COINS)})
        return parse_cg_markets(p, self._vintage(), self.data_origin), {"endpoint": CG_MARKETS}

    def fetch_cg_chart(self, coin_id: str) -> tuple[list[RawObservation], dict]:
        p = self.session.get_json(CG_CHART.format(id=coin_id), {"vs_currency": "usd", "days": "365", "interval": "daily"})
        return parse_cg_chart(coin_id, p, self.today(), self._vintage(), self.data_origin), {"endpoint": CG_CHART.format(id=coin_id)}

    def fetch_fng(self) -> tuple[list[RawObservation], dict]:
        p = self.session.get_json(FNG, {"limit": "365", "format": "json"})
        return parse_fng(p, self._vintage(), self.data_origin), {"endpoint": FNG}

    def spaced(self) -> None:
        if self.pause:
            time.sleep(self.pause)
