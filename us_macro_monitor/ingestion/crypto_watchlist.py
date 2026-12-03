"""Build-time static snapshots for the Crypto view's starter watchlist (BLOCK CRYPTO-03).

The browser searches CoinGecko live, but cellular IPs are often rate limited (HTTP 429). So the GitHub Actions build fetches
the starter assets once, server-side, and publishes one small JSON per asset next to the site (``data/crypto_xray_<id>.json``).
The UI falls back to it -- tagged CACHED SNAPSHOT -- whenever live CoinGecko fails. UNOFFICIAL market data, read-only, no forecasts.

Fail-soft by design: every endpoint is isolated; a failure leaves that asset (or part of it) out, never fails the build, and
nothing is invented. Reuses ``CryptoSession`` (exponential backoff, Retry-After) and the crypto analytics (Wilder RSI).
"""
from __future__ import annotations

import json
import math
import re
import time
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Callable, Optional
from urllib.parse import quote

from ..analytics import crypto as cx
from ..models import Frequency, SeriesKind
from ..normalization.series import Series
from .crypto_client import CryptoSession, finite

CG = "https://api.coingecko.com/api/v3"
LLAMA = "https://api.llama.fi"
SCHEMA = 1
WATCHLIST: list[tuple[str, str]] = [
    ("bitcoin", "BTC"), ("ethereum", "ETH"), ("solana", "SOL"), ("aave", "AAVE"), ("uniswap", "UNI"),
    ("chainlink", "LINK"), ("hyperliquid", "HYPE"), ("sui", "SUI"), ("avalanche-2", "AVAX"), ("ripple", "XRP"),
]
NOT_PROTOCOL = {"CEX", "Chain", "Canonical Bridge"}


def snapshot_file(coin_id: str) -> str:
    """Mirrors lib/cryptoSearch.ts snapshotPath()."""
    return "data/crypto_xray_" + re.sub(r"[^A-Za-z0-9]+", "_", coin_id) + ".json"


def _num(x: Any) -> Optional[float]:
    return finite(x)


# ---- CoinGecko reductions (same field names as the frontend's Coin / Chart types) --------------------------------------
def reduce_market_row(row: dict) -> dict:
    return {
        "id": str(row.get("id")), "symbol": str(row.get("symbol") or "").upper(), "name": str(row.get("name") or row.get("id")),
        "rank": _num(row.get("market_cap_rank")), "image": row.get("image") if isinstance(row.get("image"), str) else None,
        "price": _num(row.get("current_price")), "mcap": _num(row.get("market_cap")), "fdv": _num(row.get("fully_diluted_valuation")),
        "volume24h": _num(row.get("total_volume")), "circ": _num(row.get("circulating_supply")), "total": _num(row.get("total_supply")),
        "max": _num(row.get("max_supply")), "chg24h": _num(row.get("price_change_percentage_24h")),
        "chg7d": _num(row.get("price_change_percentage_7d_in_currency")), "mcapChg24h": _num(row.get("market_cap_change_percentage_24h")),
    }


def _pairs(x: Any) -> list[list[float]]:
    out = []
    for p in x if isinstance(x, list) else []:
        if isinstance(p, (list, tuple)) and len(p) >= 2 and _num(p[0]) is not None and _num(p[1]) is not None:
            out.append([int(p[0]), float(p[1])])
    return out


def reduce_chart(payload: Any) -> dict:
    o = payload if isinstance(payload, dict) else {}
    return {"prices": _pairs(o.get("prices")), "mcaps": _pairs(o.get("market_caps")), "volumes": _pairs(o.get("total_volumes"))}


def daily_closes(chart: dict) -> list[tuple[date, float]]:
    """One 00:00-UTC reading per day (the prior day's close), same rule as the frontend's toDaily()."""
    out: dict[date, float] = {}
    for t, v in chart["prices"]:
        d = datetime.fromtimestamp(t / 1000, tz=timezone.utc)
        if d.hour != 0 or d.minute > 29 or d.date() in out:
            continue
        out[d.date()] = v
    return sorted(out.items())


def rsi14(chart: dict) -> Optional[float]:
    closes = daily_closes(chart)
    if len(closes) < 15:
        return None
    s = Series("rsi", "usd_price", SeriesKind.PRICE, Frequency.DAILY, closes)
    vals = [v for _, v in cx.rsi_wilder(s).points if v is not None]
    return vals[-1] if vals else None


# ---- DeFiLlama ---------------------------------------------------------------------------------------------------------
def match_protocols(coin_id: str, protocols: list[dict]) -> Optional[dict]:
    """Mirror of the frontend matcher (without the symbol fallback): gecko_id, then parent#<id> family, then slug == id."""
    real = [p for p in protocols if p.get("category") not in NOT_PROTOCOL and p.get("slug")]
    hit = [p for p in real if p.get("gecko_id") == coin_id] or [p for p in real if p.get("parentProtocol") == f"parent#{coin_id}"] \
        or [p for p in real if p.get("slug") == coin_id]
    if not hit:
        return None
    parents = {p["parentProtocol"] for p in hit if p.get("parentProtocol")}
    fee_slugs = []
    for p in hit:
        s = p["parentProtocol"].replace("parent#", "") if p.get("parentProtocol") else p["slug"]
        if s not in fee_slugs:
            fee_slugs.append(s)
    counted: dict[str, float] = {}
    for p in hit + [q for q in real if q.get("parentProtocol") in parents]:
        v = _num(p.get("tvl"))
        if v is not None:
            counted.setdefault(p["slug"], v)
    return {"names": list(dict.fromkeys(p.get("name", p["slug"]) for p in hit))[:4], "feeSlugs": fee_slugs[:4],
            "tvlUsd": sum(counted.values()) if counted else None, "matchedBy": "gecko_id"}


def pick_chain(coin_id: str, chains: list[dict]) -> Optional[dict]:
    """The chain whose gas token is this coin (DeFiLlama's own gecko_id); the biggest by TVL if several (e.g. XRPL vs XRPL EVM)."""
    c = [x for x in chains if x.get("gecko_id") == coin_id and x.get("name")]
    return max(c, key=lambda x: _num(x.get("tvl")) or 0.0) if c else None


class Snapshotter:
    def __init__(self, session: Optional[CryptoSession] = None, pause: float = 2.5, sleep: Callable[[float], None] = time.sleep,
                 now: Callable[[], datetime] = lambda: datetime.now(timezone.utc)) -> None:
        self.s = session or CryptoSession()
        self.pause, self.sleep, self.now = pause, sleep, now
        self.errors: list[dict] = []

    def _get(self, label: str, url: str, params: Optional[dict] = None) -> Any:
        try:
            return self.s.get_json(url, params or {})
        except Exception as e:  # noqa: BLE001 -- every source is optional
            self.errors.append({"step": label, "error": f"{type(e).__name__}: {str(e)[:200]}"})
            return None

    def build(self, out: Path, watchlist: list[tuple[str, str]] = WATCHLIST) -> dict:
        ids = [i for i, _ in watchlist]
        markets = self._get("coingecko:markets", f"{CG}/coins/markets", {"vs_currency": "usd", "ids": ",".join(ids), "per_page": 50,
                                                                         "price_change_percentage": "7d", "sparkline": "false"})
        coins = {str(r.get("id")): reduce_market_row(r) for r in markets if isinstance(r, dict)} if isinstance(markets, list) else {}
        protocols = self._get("defillama:protocols", f"{LLAMA}/protocols")
        protocols = protocols if isinstance(protocols, list) else []
        chains = self._get("defillama:chains", f"{LLAMA}/v2/chains")
        chains = chains if isinstance(chains, list) else []
        written, skipped = [], []
        charts: dict[str, dict] = {}
        generated = self.now().replace(microsecond=0).isoformat().replace("+00:00", "Z")
        # CoinGecko's free tier throttles bursts: charts that came back empty get ONE more try after a longer pause (bounded).
        for cid, sym in watchlist:
            self.sleep(self.pause)
            chart = reduce_chart(self._get(f"coingecko:chart:{cid}", f"{CG}/coins/{cid}/market_chart", {"vs_currency": "usd", "days": 30}))
            if not chart["prices"] and len([c for c in charts.values() if not c["prices"]]) <= 3:
                self.sleep(max(self.pause * 8, 0))
                chart = reduce_chart(self._get(f"coingecko:chart-retry:{cid}", f"{CG}/coins/{cid}/market_chart", {"vs_currency": "usd", "days": 30}))
            charts[cid] = chart
            coin = coins.get(cid)
            if coin is None or (coin["mcap"] is None and not chart["prices"]):
                skipped.append(cid)
                continue
            chain_view = self._chain(cid, chains)
            proto_view = self._protocol(cid, protocols)
            body = {"schema": SCHEMA, "id": cid, "symbol": sym, "generated_at": generated, "basis": "UNOFFICIAL",
                    "source": "CoinGecko + DeFiLlama (fetched at build time)", "coin": coin, "chart": chart,
                    "chain": chain_view, "protocol": proto_view,
                    "derived": {"rsi14": rsi14(chart), "velocity": (coin["volume24h"] / coin["mcap"]) if coin["volume24h"] is not None and coin["mcap"] else None}}
            dest = out / snapshot_file(cid)
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text(json.dumps(body, separators=(",", ":"), allow_nan=False))
            written.append(cid)
        index = {"schema": SCHEMA, "generated_at": generated, "assets": written}
        (out / "data").mkdir(parents=True, exist_ok=True)
        (out / "data" / "crypto_xray_index.json").write_text(json.dumps(index, separators=(",", ":")))
        return {"written": written, "skipped": skipped, "errors": self.errors}

    def _chain(self, cid: str, chains: list[dict]) -> Optional[dict]:
        ch = pick_chain(cid, chains)
        if ch is None:
            return None
        name = ch["name"]
        hist = self._get(f"defillama:chainTvl:{name}", f"{LLAMA}/v2/historicalChainTvl/{quote(name)}")
        tvl = tvl_date = None
        if isinstance(hist, list):
            for p in reversed(hist):
                if isinstance(p, dict) and _num(p.get("tvl")) is not None and _num(p.get("date")) is not None:
                    tvl, tvl_date = float(p["tvl"]), datetime.fromtimestamp(float(p["date"]), tz=timezone.utc).date().isoformat()
                    break
        fees = self._get(f"defillama:chainFees:{name}", f"{LLAMA}/overview/fees/{quote(name)}", {"dataType": "dailyFees"})
        f30 = _num(fees.get("total30d")) if isinstance(fees, dict) else None
        return {"name": name, "tvlUsd": tvl, "tvlDate": tvl_date, "fees30dUsd": f30}

    def _protocol(self, cid: str, protocols: list[dict]) -> Optional[dict]:
        m = match_protocols(cid, protocols)
        if m is None:
            return None
        total, got = 0.0, False
        for slug in m["feeSlugs"]:
            d = self._get(f"defillama:fees:{slug}", f"{LLAMA}/summary/fees/{quote(slug)}", {"dataType": "dailyFees"})
            v = _num(d.get("total30d")) if isinstance(d, dict) else None
            if v is not None:
                total, got = total + v, True
        if m["tvlUsd"] is None and not got:
            return None            # e.g. "Ethereum Foundation": a registry entry with no TVL or fees is not a protocol view
        return {"names": m["names"], "matchedBy": m["matchedBy"], "tvlUsd": m["tvlUsd"], "fees30dUsd": total if got else None}


def build_snapshots(out: Path, session: Optional[CryptoSession] = None, **kw: Any) -> dict:
    """Entry point used by frontend/snapshot/export_snapshot.py. Never raises."""
    try:
        return Snapshotter(session, **kw).build(out)
    except Exception as e:  # noqa: BLE001
        return {"written": [], "skipped": [], "errors": [{"step": "build", "error": f"{type(e).__name__}: {str(e)[:200]}"}]}
