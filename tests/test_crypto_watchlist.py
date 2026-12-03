"""BLOCK CRYPTO-03: build-time starter-watchlist snapshots (parsing, protocol/chain matching, 429 fail-soft, no NaN, file layout)."""
import json
from datetime import datetime, timezone
from pathlib import Path

import pytest

from us_macro_monitor.ingestion import crypto_watchlist as cw
from us_macro_monitor.ingestion.crypto_client import SourceError

T0 = int(datetime(2026, 11, 1, tzinfo=timezone.utc).timestamp() * 1000)


def hourly(f, n=24 * 20):
    return [[T0 + i * 3_600_000, f(i)] for i in range(n)]


MARKETS = [{"id": i, "symbol": s.lower(), "name": i.title(), "image": "https://x/img.png", "current_price": 10.0, "market_cap": 1e9,
            "fully_diluted_valuation": 1.5e9 if i != "bitcoin" else None, "total_volume": 1e8, "circulating_supply": 1e8, "total_supply": 1.2e8,
            "max_supply": None, "market_cap_rank": k + 1, "price_change_percentage_24h": -1.0, "price_change_percentage_7d_in_currency": 2.0,
            "market_cap_change_percentage_24h": -1.0} for k, (i, s) in enumerate(cw.WATCHLIST)]
PROTOCOLS = [
    {"name": "Aave V3", "slug": "aave-v3", "symbol": "AAVE", "gecko_id": None, "parentProtocol": "parent#aave", "tvl": 14e9, "category": "Lending"},
    {"name": "Aave V2", "slug": "aave-v2", "symbol": "AAVE", "gecko_id": "aave", "parentProtocol": "parent#aave", "tvl": 7e7, "category": "Lending"},
    {"name": "Uniswap V3", "slug": "uniswap-v3", "symbol": "UNI", "gecko_id": None, "parentProtocol": "parent#uniswap", "tvl": 1e9, "category": "Dexs"},
    {"name": "Ethereum Foundation", "slug": "ethereum-foundation", "symbol": "-", "gecko_id": "ethereum", "parentProtocol": None, "tvl": None, "category": "Foundation"},
    {"name": "Binance CEX", "slug": "binance-cex", "symbol": "BNB", "gecko_id": None, "parentProtocol": None, "tvl": 1e11, "category": "CEX"},
    {"name": "Solana", "slug": "solana", "symbol": "SOL", "gecko_id": "solana", "parentProtocol": None, "tvl": 0, "category": "Canonical Bridge"},
]
CHAINS = [{"name": "Solana", "gecko_id": "solana", "tokenSymbol": "SOL", "tvl": 4.4e9}, {"name": "Ethereum", "gecko_id": "ethereum", "tokenSymbol": "ETH", "tvl": 3e10},
          {"name": "XRPL EVM", "gecko_id": "ripple", "tokenSymbol": "XRP", "tvl": 2e4}, {"name": "XRPL", "gecko_id": "ripple", "tokenSymbol": "XRP", "tvl": 3e7}]


class FakeSession:
    def __init__(self, fail=lambda url: False):
        self.calls, self.fail = [], fail

    def get_json(self, url, params):
        self.calls.append(url)
        if self.fail(url):
            raise SourceError(f"HTTP 429 (rate limited) from {url} after 4 attempts")
        if url.endswith("/coins/markets"):
            return MARKETS
        if "/market_chart" in url:
            return {"prices": hourly(lambda i: 100 + (i // 24) + (1 if i % 5 else -1)), "market_caps": hourly(lambda i: 1e9), "total_volumes": hourly(lambda i: 1e8)}
        if url.endswith("/protocols"):
            return PROTOCOLS
        if url.endswith("/v2/chains"):
            return CHAINS
        if "/historicalChainTvl/" in url:
            return [{"date": 1796083200, "tvl": 4.9e9}, {"date": 1796169600, "tvl": 4.4e9}]
        if "/summary/fees/ethereum-foundation" in url:
            raise SourceError(f"HTTP 400 from {url}")            # as on the real API: a registry entry without a fee adapter
        if "/overview/fees/" in url or "/summary/fees/" in url:
            return {"total30d": 3_000_000.0}
        raise AssertionError(url)


def run(tmp_path, session=None, **kw):
    return cw.Snapshotter(session or FakeSession(), pause=0, sleep=lambda s: None,
                          now=lambda: datetime(2026, 12, 3, 13, 20, tzinfo=timezone.utc), **kw).build(tmp_path)


def load(tmp_path, cid):
    return json.loads((tmp_path / cw.snapshot_file(cid)).read_text())


def test_watchlist_is_the_ten_starters_and_files_match_the_frontend_path_rule(tmp_path):
    assert [s for _, s in cw.WATCHLIST] == ["BTC", "ETH", "SOL", "AAVE", "UNI", "LINK", "HYPE", "SUI", "AVAX", "XRP"]
    assert cw.snapshot_file("avalanche-2") == "data/crypto_xray_avalanche_2.json"
    rep = run(tmp_path)
    assert rep["written"] == [i for i, _ in cw.WATCHLIST] and rep["skipped"] == [] and [e["step"] for e in rep["errors"]] == ["defillama:fees:ethereum-foundation"]
    assert json.loads((tmp_path / "data/crypto_xray_index.json").read_text())["assets"] == rep["written"]


def test_solana_snapshot_has_market_chart_rsi_and_real_chain_metrics(tmp_path):
    run(tmp_path)
    b = load(tmp_path, "solana")
    assert b["schema"] == 1 and b["basis"] == "UNOFFICIAL" and b["generated_at"] == "2026-12-03T13:20:00Z"
    assert b["coin"]["mcap"] == 1e9 and b["coin"]["fdv"] == 1.5e9 and b["coin"]["chg7d"] == 2.0 and b["coin"]["symbol"] == "SOL"
    assert len(b["chart"]["prices"]) == 480 and len(b["chart"]["mcaps"]) == 480
    assert b["chain"] == {"name": "Solana", "tvlUsd": 4.4e9, "tvlDate": "2026-12-02", "fees30dUsd": 3_000_000.0}
    assert b["protocol"] is None                         # the "Solana" Canonical Bridge entry is not a protocol
    assert b["derived"]["rsi14"] is not None and 0 <= b["derived"]["rsi14"] <= 100
    assert b["derived"]["velocity"] == pytest.approx(0.1)


def test_protocol_family_tvl_and_fee_slugs_and_junk_registry_entries_dropped(tmp_path):
    m = cw.match_protocols("aave", PROTOCOLS)
    assert m["feeSlugs"] == ["aave"] and m["tvlUsd"] == pytest.approx(14e9 + 7e7)
    u = cw.match_protocols("uniswap", PROTOCOLS)
    assert u["feeSlugs"] == ["uniswap"] and u["tvlUsd"] == pytest.approx(1e9)
    assert cw.match_protocols("binancecoin", PROTOCOLS) is None
    run(tmp_path)
    assert load(tmp_path, "ethereum")["protocol"] is None   # "Ethereum Foundation": no TVL, no fees -> not a protocol
    assert load(tmp_path, "aave")["protocol"]["fees30dUsd"] == 3_000_000.0
    assert load(tmp_path, "ripple")["chain"]["name"] == "XRPL"   # biggest TVL among chains sharing the gecko id


def test_rate_limited_endpoints_are_recorded_not_raised_and_other_assets_still_written(tmp_path):
    s = FakeSession(fail=lambda u: "coins/solana/market_chart" in u)
    rep = run(tmp_path, s)
    assert "solana" in rep["written"] and len(rep["written"]) == 10
    assert any("coingecko:chart" in e["step"] and "429" in e["error"] for e in rep["errors"])
    assert load(tmp_path, "solana")["chart"]["prices"] == []          # nothing invented; the UI shows Awaiting Data for the chart
    assert load(tmp_path, "solana")["derived"]["rsi14"] is None


def test_total_failure_never_raises_and_writes_an_empty_index(tmp_path):
    rep = cw.build_snapshots(tmp_path, FakeSession(fail=lambda u: True), pause=0, sleep=lambda s: None)
    assert rep["written"] == [] and rep["errors"]
    assert json.loads((tmp_path / "data/crypto_xray_index.json").read_text())["assets"] == []


def test_outputs_are_finite_json(tmp_path):
    bad = [dict(r, market_cap=float("nan")) if r["id"] == "sui" else r for r in MARKETS]
    s = FakeSession()
    orig = s.get_json
    s.get_json = lambda url, params: bad if url.endswith("/coins/markets") else orig(url, params)   # type: ignore[method-assign]
    run(tmp_path, s)
    for f in (tmp_path / "data").glob("crypto_xray_*.json"):
        json.loads(f.read_text(), parse_constant=lambda c: (_ for _ in ()).throw(ValueError(c)))
    assert load(tmp_path, "sui")["coin"]["mcap"] is None
