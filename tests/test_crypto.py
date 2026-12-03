"""BLOCK CRYPTO-01: parsers, 429/backoff/fallback, UTC alignment, analytics and the read-only API. No network."""
from __future__ import annotations

import json
import math
import os
from datetime import date, datetime, timezone

import pytest

from us_macro_monitor import pipeline
from us_macro_monitor.analytics import crypto as cx
from us_macro_monitor.ingestion import crypto_client as cc
from us_macro_monitor.ingestion.http import FixtureSession, SourceError
from us_macro_monitor.models import Frequency, SeriesKind
from us_macro_monitor.normalization.series import Series

TODAY = date(2026, 12, 3)
VINTAGE = TODAY.isoformat()


def ts(y, m, d, h=0, mi=0, s=0) -> int:
    return int(datetime(y, m, d, h, mi, s, tzinfo=timezone.utc).timestamp())


def ser(vals, start=date(2026, 1, 1), sid="x", unit="ratio") -> Series:
    from datetime import timedelta
    return Series(sid, unit, SeriesKind.RATIO, Frequency.DAILY, [(start + timedelta(days=i), v) for i, v in enumerate(vals)])


# ---- parsing --------------------------------------------------------------------------------------------------
def test_stablecoin_charts_sum_pegs_drop_today_and_keep_native_timestamp():
    rows = [{"date": str(ts(2026, 12, 1)), "totalCirculatingUSD": {"peggedUSD": 280e9, "peggedEUR": 0.8e9, "peggedVAR": None}},
            {"date": str(ts(2026, 12, 2)), "totalCirculatingUSD": {"peggedUSD": 281e9, "peggedEUR": 0.8e9}},
            {"date": str(ts(2026, 12, 3)), "totalCirculatingUSD": {"peggedUSD": 1.0}}]      # today: incomplete
    obs = cc.parse_stablecoin_charts(rows, TODAY, VINTAGE, "live")
    total = [o for o in obs if o.series_id == cc.S_STABLE_SUPPLY]
    assert [o.observation_date for o in total] == ["2026-12-01", "2026-12-02"]               # today dropped
    assert total[0].raw_value == pytest.approx(280.8e9)                                       # pegs summed, None ignored
    assert total[0].normalized_value == pytest.approx(0.2808) and total[0].normalized_unit == "trillions_usd"
    env = json.loads(total[0].raw_text)
    assert env["unix"] == ts(2026, 12, 1) and env["iso"] == "2026-12-01T00:00:00Z"            # native timestamps preserved
    assert all(o.quality_status == "provisional" for o in obs)                                # never 'validated'


def test_non_finite_or_missing_values_become_null_never_zero_or_nan():
    rows = [{"date": str(ts(2026, 12, 1)), "totalCirculatingUSD": {"peggedUSD": "NaN"}},
            {"date": str(ts(2026, 12, 2)), "totalCirculatingUSD": {}},
            {"date": str(ts(2026, 11, 30)), "totalCirculatingUSD": {"peggedUSD": float("inf")}}]
    for o in cc.parse_stablecoin_charts(rows, TODAY, VINTAGE, "live"):
        assert o.raw_value is None and o.normalized_value is None and o.is_missing and o.quality_status == "missing"
    fees = cc.parse_fees({"totalDataChart": [[ts(2026, 12, 1), None], [ts(2026, 12, 2), "x"], [ts(2026, 11, 30), 5e7]]}, TODAY, VINTAGE, "live")
    assert [o.normalized_value is None for o in fees] == [True, True, False]   # None, "x" -> null; 5e7 kept


def test_utc_alignment_near_midnight():
    last_second, midnight = ts(2026, 12, 1, 23, 59, 59), ts(2026, 12, 2, 0, 0, 0)
    obs = cc.parse_tvl([{"date": last_second, "tvl": 1e9}, {"date": midnight, "tvl": 2e9}], TODAY, VINTAGE, "live")
    assert [o.observation_date for o in obs] == ["2026-12-01", "2026-12-02"]
    assert cc.utc_date(last_second).isoformat() == "2026-12-01" and cc.iso_utc(midnight) == "2026-12-02T00:00:00Z"


def test_market_chart_keeps_only_aligned_completed_daily_points():
    d1, d2 = ts(2026, 12, 1), ts(2026, 12, 2)
    payload = {"prices": [[d1 * 1000, 90000.0], [d2 * 1000, 91000.0], [(ts(2026, 12, 3)) * 1000, 92000.0],        # today 00:00 -> dropped
                          [(ts(2026, 12, 3, 17, 13)) * 1000, 53000.0], [(ts(2026, 12, 1, 12)) * 1000, 1.0]],        # intraday -> dropped
               "market_caps": [[d1 * 1000, 1.8e12]], "total_volumes": [[d1 * 1000, 5e10]]}
    obs = cc.parse_cg_chart("bitcoin", payload, TODAY, VINTAGE, "live")
    px = [o for o in obs if o.series_id == "CRYPTO:BTC_PRICE"]
    assert [o.observation_date for o in px] == ["2026-12-01", "2026-12-02"] and px[0].normalized_unit == "usd_price"
    assert [o for o in obs if o.series_id == "CRYPTO:BTC_MCAP"][0].normalized_value == pytest.approx(1.8)


def test_global_and_fng_parsing_with_timestamps():
    g = cc.parse_cg_global({"data": {"updated_at": ts(2026, 12, 3, 17, 5), "total_market_cap": {"usd": 1.94e12}, "total_volume": {"usd": 2e11}}}, VINTAGE, "live")
    assert {o.series_id for o in g} == {cc.S_TOTAL_MCAP, cc.S_TOTAL_VOL}
    assert g[0].observation_date == "2026-12-03" and g[0].normalized_value == pytest.approx(1.94)
    assert json.loads(g[0].raw_text)["iso"] == "2026-12-03T17:05:00Z"
    f = cc.parse_fng({"data": [{"value": "13", "value_classification": "Extreme Fear", "timestamp": str(ts(2026, 12, 3))},
                               {"value": "bad", "timestamp": str(ts(2026, 12, 2))}, {"value": "5", "timestamp": "nan"}]}, VINTAGE, "live")
    assert [(o.observation_date, o.raw_value) for o in f] == [("2026-12-03", 13.0), ("2026-12-02", None)]
    with pytest.raises(ValueError):
        cc.parse_cg_global({"data": {"total_market_cap": {"usd": 1}}}, VINTAGE, "live")        # no updated_at: refuse, don't guess


def test_snapshot_counts_only_usd_pegs_and_dates_the_four_points():
    now = ts(2026, 12, 3, 12)
    payload = {"peggedAssets": [
        {"pegType": "peggedUSD", "circulating": {"peggedUSD": 100.0}, "circulatingPrevDay": {"peggedUSD": 99.0},
         "circulatingPrevWeek": {"peggedUSD": 95.0}, "circulatingPrevMonth": {"peggedUSD": 90.0}},
        {"pegType": "peggedUSD", "circulating": {"peggedUSD": 50.0}, "circulatingPrevDay": {"peggedUSD": 50.0},
         "circulatingPrevWeek": {"peggedUSD": 55.0}, "circulatingPrevMonth": {"peggedUSD": None}},
        {"pegType": "peggedEUR", "circulating": {"peggedEUR": 9e9}}]}
    obs, info = cc.parse_stablecoin_snapshot(payload, now, VINTAGE, "live")
    by_date = {o.observation_date: o.raw_value for o in obs}
    assert by_date == {"2026-12-03": 150.0, "2026-12-02": 149.0, "2026-11-26": 150.0, "2026-11-03": 90.0}
    assert info == {"usd_pegged_assets": 2, "non_usd_pegs_skipped": 1}


# ---- HTTP: 429 / backoff / fallback ---------------------------------------------------------------------------
class _R:
    def __init__(self, code, body=None, headers=None):
        self.status_code, self._b, self.headers, self.text = code, body, headers or {}, ""

    def json(self):
        if self._b is None:
            raise ValueError("no json")
        return self._b


def _session(monkeypatch, responses, **kw):
    slept: list[float] = []
    s = cc.CryptoSession(sleep=slept.append, **kw)
    it = iter(responses)

    def get(url, params=None, timeout=None):
        r = next(it)
        if isinstance(r, Exception):
            raise r
        return r
    monkeypatch.setattr(s._s, "get", get)
    return s, slept


def test_429_honours_retry_after_then_succeeds(monkeypatch):
    s, slept = _session(monkeypatch, [_R(429, headers={"Retry-After": "7"}), _R(429), _R(200, {"ok": 1})])
    assert s.get_json("https://api.coingecko.com/x", {}) == {"ok": 1}
    assert slept == [7.0, 4.0]                      # Retry-After respected; then exponential (2, 4)... bounded by max_wait


def test_retry_after_is_capped_and_backoff_is_exponential(monkeypatch):
    s, slept = _session(monkeypatch, [_R(429, headers={"Retry-After": "9999"}), _R(503), _R(500), _R(200, {"ok": 1})], max_wait=45.0)
    assert s.get_json("u", {}) == {"ok": 1}
    assert slept == [45.0, 4.0, 8.0] and s.waited == 57.0


def test_gives_up_with_source_error_and_no_trailing_sleep(monkeypatch):
    s, slept = _session(monkeypatch, [_R(429)] * 4)
    with pytest.raises(SourceError, match="429"):
        s.get_json("u", {})
    assert len(slept) == 3


def test_client_errors_and_bad_json_are_not_retried(monkeypatch):
    s, slept = _session(monkeypatch, [_R(404)])
    with pytest.raises(SourceError, match="404"):
        s.get_json("u", {})
    s2, _ = _session(monkeypatch, [_R(200, None)])
    with pytest.raises(SourceError, match="non-JSON"):
        s2.get_json("u", {})
    assert slept == []


def test_timeouts_are_retried(monkeypatch):
    import requests
    s, slept = _session(monkeypatch, [requests.Timeout(), requests.ConnectionError(), _R(200, {"ok": 2})])
    assert s.get_json("u", {}) == {"ok": 2} and len(slept) == 2


# ---- pipeline fallback: a crypto outage never breaks the run ----------------------------------------------------
def _run(tmp_path):
    return pipeline.Run("fixture", tmp_path / "r.sqlite")


def _client(session, today=date(2026, 12, 1)):
    return cc.CryptoClient(session, pause=0, today=today, now=lambda: ts(today.year, today.month, today.day, 15))


def test_every_endpoint_failing_is_recorded_not_raised(tmp_path):
    def boom(url, params):
        raise SourceError("HTTP 429 (rate limited)")
    run = _run(tmp_path)
    pipeline.ingest_crypto(run, _client(FixtureSession(boom)))
    assert run.report["sources"]["CRYPTO"].startswith("failed")
    assert len(run.report["errors"]) == 9 and run.store.count("raw_observations") == 0
    pipeline.crypto_metrics(run)                                       # no data: must not raise
    assert run.report["crypto_gauge"]["score"] is None and run.report["crypto_gauge"]["quality_status"] == "awaiting_data"


def test_partial_failure_is_reported_as_partial_with_the_rest_ingested(tmp_path):
    from us_macro_monitor.fixtures import crypto_fixture_session
    inner = crypto_fixture_session()

    def resolver(url, params):
        if "coingecko" in url:
            raise SourceError("HTTP 429 (rate limited)")
        return inner.resolver(url, params)
    run = _run(tmp_path)
    pipeline.ingest_crypto(run, _client(FixtureSession(resolver)))
    st = run.report["sources"]["CRYPTO"]
    assert st.startswith("partial (4/9") and "COINGECKO:global" in st
    assert run.store.latest_raw(cc.S_STABLE_SUPPLY) and not run.store.latest_raw(cc.S_TOTAL_MCAP)


def test_old_data_is_flagged_stale(tmp_path):
    from us_macro_monitor.fixtures import crypto_fixture_session
    run = _run(tmp_path)
    old = date(2026, 1, 5)       # the 'completed day' data ends 2026-01-04: far older than the run date
    pipeline.ingest_crypto(run, cc.CryptoClient(crypto_fixture_session(today=old, days=400), pause=0, today=old,
                                                now=lambda: ts(2026, 1, 5, 15)))
    assert run.report["sources"]["CRYPTO"].startswith("stale")


def test_crypto_is_not_a_required_source_so_it_cannot_fail_a_build():
    assert pipeline.missing_required_sources({"FRED": "live", "TREASURY": "live (keyless)", "BEA": "live", "CRYPTO": "failed"},
                                             ["FRED", "TREASURY", "BEA"]) == []


# ---- analytics --------------------------------------------------------------------------------------------------
def test_rsi_matches_wilders_published_example_and_handles_edge_cases():
    closes = [44.3389, 44.0902, 44.1497, 43.6124, 44.3278, 44.8264, 45.0955, 45.4245, 45.8433, 46.0826, 45.8931, 46.0328, 45.6140, 46.2820, 46.2820]
    r = cx.rsi_wilder(ser(closes)).points
    assert all(v is None for _, v in r[:-1]) and r[-1][1] == pytest.approx(70.53, abs=0.01)
    assert all(v is None for _, v in cx.rsi_wilder(ser([10.0] * 30)).points)           # flat: undefined, not 0/50
    rising = [v for _, v in cx.rsi_wilder(ser(list(range(1, 31)))).points if v is not None]
    assert rising and all(v == 100.0 for v in rising)
    gap = ser([float(i % 5 + 1) for i in range(40)])
    pts = gap.points[:20] + gap.points[22:]                                            # a 2-day hole restarts the calculation
    out = dict(cx.rsi_wilder(Series("g", "usd_price", SeriesKind.PRICE, Frequency.DAILY, pts)).points)
    assert out[pts[20][0]] is None                                                       # first day after the hole
    assert out[pts[33][0]] is None and out[pts[34][0]] is not None                       # needs 14 fresh consecutive changes


def test_flows_growth_and_windows_require_complete_inputs():
    s = ser([100.0, 101.0, None, 103.0, 104.0, 105.0, 106.0, 107.0, 108.0, 109.0])        # Jan 1..10; Jan 3 missing
    nc = dict(cx.net_change(s, 7, "n").points)
    assert nc[date(2026, 1, 8)] == pytest.approx(7.0) and nc[date(2026, 1, 9)] == pytest.approx(7.0)
    assert nc[date(2026, 1, 10)] is None                                                 # Jan 3 (the lag end) is missing
    assert nc[date(2026, 1, 3)] is None and nc[date(2026, 1, 4)] is None                 # no value 7 days earlier
    g = dict(cx.growth_pct(ser([0.0, 5.0, 10.0]), 1, "g").points)
    assert g[date(2026, 1, 2)] is None                                                   # base 0: undefined, never Infinity
    assert g[date(2026, 1, 3)] == pytest.approx(100.0)
    rs = dict(cx.rolling_sum(ser([1.0, 1.0, None, 1.0, 1.0]), 2, "s", "u").points)
    assert rs[date(2026, 1, 2)] == 2.0 and rs[date(2026, 1, 3)] is None and rs[date(2026, 1, 4)] is None


def test_annualize_velocity_and_ratio_guards():
    a = dict(cx.annualize(ser([30.0]), 30, "a").points)
    assert a[date(2026, 1, 1)] == pytest.approx(30.0 * 365.2425 / 30)
    assert cx.velocity(2e11, 1.94e12) == pytest.approx(2e11 / 1.94e12 * 365.2425)
    assert cx.velocity(1.0, 0.0) is None and cx.velocity(None, 1.0) is None and cx.velocity(float("nan"), 1.0) is None
    r = dict(cx.ratio_series(ser([1.0, 2.0]), ser([0.0, 4.0]), "r", 100.0, "percent").points)
    assert r[date(2026, 1, 1)] is None and r[date(2026, 1, 2)] == 50.0


def test_stablecoin_to_m2_is_aligned_to_the_m2_month_end():
    stable = ser([0.3] * 3, start=date(2026, 9, 29))                     # 09-29, 09-30, 10-01
    stable = Series("s", "trillions_usd", SeriesKind.STOCK, Frequency.DAILY, stable.points + [(date(2026, 10, 31), 0.31)])
    m2 = Series("M2SL", "trillions_usd", SeriesKind.STOCK, Frequency.MONTHLY, [(date(2026, 9, 1), 22.0), (date(2026, 10, 1), 23.0)])
    out = dict(cx.stablecoin_to_m2_pct(stable, m2).points)
    assert out[date(2026, 9, 30)] == pytest.approx(0.3 / 22.0 * 100) and out[date(2026, 10, 31)] == pytest.approx(0.31 / 23.0 * 100)
    assert cx.stablecoin_to_m2_pct(None, m2) is None


# ---- end to end on the synthetic fixture: pipeline + read-only API ---------------------------------------------
@pytest.fixture(scope="module")
def crypto_db(tmp_path_factory):
    db = tmp_path_factory.mktemp("crypto") / "fixture.sqlite"
    assert pipeline.main(["--mode", "fixture", "--db", str(db)]) == 0
    return db


@pytest.fixture
def client(crypto_db, monkeypatch):
    monkeypatch.setenv("MACRO_RADAR_DB", str(crypto_db))
    from fastapi.testclient import TestClient

    from us_macro_monitor.api.app import app
    return TestClient(app)


def _walk(o, path=""):
    if isinstance(o, dict):
        for k, v in o.items():
            yield from _walk(v, f"{path}.{k}")
    elif isinstance(o, list):
        for i, v in enumerate(o):
            yield from _walk(v, f"{path}[{i}]")
    else:
        yield path, o


def test_overview_is_unofficial_provisional_and_finite(client):
    j = client.get("/api/v1/crypto/overview").json()
    ids = [k["id"] for k in j["kpis"]]
    assert ids == ["total_market_cap", "stablecoin_supply", "protocol_fees", "fear_greed"]
    for k in j["kpis"] + j["secondary"]:
        assert k["basis"] in ("UNOFFICIAL", "DERIVED") and k["status"] in ("ok", "stale", "awaiting_data")
        assert k["quality_status"] in ("provisional", "awaiting_data")
        if k["value"] is None:
            assert k["status"] == "awaiting_data"
    for path, v in _walk(j):
        assert not (isinstance(v, float) and not math.isfinite(v)), path
    sup = j["kpis"][1]
    assert sup["timestamp_utc"].endswith("T00:00:00Z") and sup["net_flow_7d"] is not None and sup["net_flow_30d"] is not None
    assert j["kpis"][0]["note"].startswith("Point-in-time")                    # the missing history is disclosed
    assert {a["source"] for a in j["attribution"]} == {"DeFiLlama", "CoinGecko", "Alternative.me"}


def test_gauge_is_a_bounded_percentile_needle(client):
    j = client.get("/api/v1/crypto/gauge").json()
    g = j["gauge"]
    assert g["gauge_id"] == "crypto_liquidity_sentiment" and 0 <= g["historical_percentile"] <= 100
    assert {c["id"] for c in g["components"]} == {"StablecoinGrowth30D", "OnChainFeeMomentum30D", "FearGreedIndex"}
    assert 0 <= j["percentile_30d_avg"] <= 100 and 0 <= j["rsi_btc"]["value"] <= 100
    assert all(0 <= h["percentile"] <= 100 for h in g["history"] if h["percentile"] is not None)


def test_every_stored_crypto_value_is_finite_and_aligned_to_utc_midnight(crypto_db):
    import sqlite3
    c = sqlite3.connect(crypto_db)
    rows = c.execute("SELECT series_id, observation_date, raw_value, normalized_value, raw_text, quality_status FROM raw_observations WHERE series_id LIKE 'CRYPTO:%'").fetchall()
    assert rows
    for sid, od, rv, nv, raw_text, q in rows:
        assert q == "provisional"
        for v in (rv, nv):
            assert v is None or math.isfinite(v), (sid, od)
        env = json.loads(raw_text)
        if env["unix"] is not None:
            assert cc.utc_date(env["unix"]).isoformat() == od and env["iso"].startswith(od)
            if not sid.endswith("_NOW") and sid not in (cc.S_TOTAL_MCAP, cc.S_TOTAL_VOL):
                assert env["unix"] % 86400 == 0, sid          # daily history is 00:00:00 UTC
    for (v,) in c.execute("SELECT normalized_value FROM normalized_observations WHERE metric_id LIKE 'crypto_%'"):
        assert v is None or math.isfinite(v)


def test_csv_export_and_explorer_series(client):
    r = client.get("/api/v1/macro/export.csv?dataset=crypto")
    assert r.status_code == 200 and "text/csv" in r.headers["content-type"]
    lines = r.text.strip().split("\n")
    assert lines[0].startswith("series_id,observation_date,timestamp_unix,timestamp_iso_utc")
    assert len(lines) > 1000 and not any(t in r.text.lower() for t in ("nan", "inf,", ",inf"))
    assert any(l.startswith("CRYPTO:STABLECOIN_SUPPLY,") and l.split(",")[2] for l in lines[1:50]) or any(",raw," in l for l in lines)
    assert any(",derived,Stablecoin" in l or ",derived," in l for l in lines)
    ts_ = client.get("/api/v1/macro/timeseries?series=M2SL,CRYPTO:STABLECOIN_SUPPLY,CRYPTO:BTC_MCAP,CRYPTO:ETH_MCAP&window=1y").json()
    assert [s["id"] for s in ts_["series"]] == ["M2SL", "CRYPTO:STABLECOIN_SUPPLY", "CRYPTO:BTC_MCAP", "CRYPTO:ETH_MCAP"]
    assert all(s["points"] for s in ts_["series"])


def test_crypto_endpoints_are_get_only(client):
    for p in ("/api/v1/crypto/overview", "/api/v1/crypto/gauge"):
        assert client.post(p).status_code == 405
    assert client.get("/api/v1/macro/export.csv?dataset=nope").status_code == 422


def test_missing_crypto_data_degrades_to_awaiting_data(tmp_path, monkeypatch):
    db = tmp_path / "empty.sqlite"
    run = pipeline.Run("fixture", db)
    run.store.log_run(run.report)
    monkeypatch.setenv("MACRO_RADAR_DB", str(db))
    from fastapi.testclient import TestClient

    from us_macro_monitor.api.app import app
    j = TestClient(app).get("/api/v1/crypto/overview").json()
    assert all(k["value"] is None and k["status"] == "awaiting_data" for k in j["kpis"])
    g = TestClient(app).get("/api/v1/crypto/gauge").json()["gauge"]
    assert g["score"] is None and g["band"] == "Awaiting Data"


def test_monthly_ratio_is_not_flagged_stale_for_normal_m2_publication_lag():
    from us_macro_monitor.api import crypto as api
    assert api._status("2026-12-03", "2026-10-31", 1.26, "monthly") == "ok"          # M2 lag: 33 days is normal
    assert api._status("2026-12-03", "2026-10-31", 1.26, "daily") == "stale"
    assert api._status("2026-12-03", "2026-08-31", 1.26, "monthly") == "stale"       # genuinely old
    assert api._status("2026-12-03", None, None, "daily") == "awaiting_data"
