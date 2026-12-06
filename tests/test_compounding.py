"""BLOCK 04: 10Y $10K compounding -- adjusted-close parsing, $10,000 math, CPI deflation, IPO alignment, no NaN/Infinity."""
import json
import math
from datetime import date, datetime, timezone
from pathlib import Path

import pytest

from us_macro_monitor.analytics import compounding as cm
from us_macro_monitor.ingestion import compounding as ing

FIX = Path(__file__).parent / "fixtures" / "compounding"
END = "2026-10"


def flat(months, v=1.0):
    return [(cm.shift(END, -i), v) for i in range(months - 1, -1, -1)]


def grow(months, total, end=END):
    """geometric series from 100 to 100*total over `months`+... points ending at `end`"""
    r = total ** (1 / (months - 1))
    return [(cm.shift(end, -(months - 1 - i)), 100 * r ** i) for i in range(months)]


# ---- exact compounding ---------------------------------------------------------------------------------------------------------
def test_ten_thousand_doubles_over_ten_years_and_cagr_is_exact():
    px = grow(121, 2.0)
    out = cm.compound(px, flat(121), END)
    assert out["months"] == 120 and out["aligned"] is False and out["start"] == "2016-10"
    assert out["nominal_end"] == pytest.approx(20_000) and out["nominal_cagr"] == pytest.approx(2 ** 0.1 - 1)
    assert out["inflation_cagr"] == pytest.approx(0.0) and out["real_end"] == pytest.approx(20_000) and out["hurdle_end"] == pytest.approx(10_000)


def test_cpi_deflation_and_inflation_hurdle():
    cpi = grow(121, 1.5)                                     # prices up 50% over the decade
    out = cm.compound(grow(121, 3.0), cpi, END)
    assert out["hurdle_end"] == pytest.approx(15_000)                                  # $10,000 x CPI_end / CPI_start
    assert out["real_end"] == pytest.approx(30_000 / 1.5) and out["nominal_end"] == pytest.approx(30_000)
    assert out["inflation_cagr"] == pytest.approx(1.5 ** 0.1 - 1)
    assert out["real_cagr"] == pytest.approx((1 + out["nominal_cagr"]) / (1 + out["inflation_cagr"]) - 1)        # Fisher identity
    assert out["spread_vs_inflation"] == pytest.approx(out["nominal_cagr"] - out["inflation_cagr"])
    assert out["real_gain_per_year"] == pytest.approx((20_000 - 10_000) / 10)


def test_an_asset_that_only_matches_inflation_has_zero_real_gain():
    cpi = grow(121, 1.8)
    out = cm.compound(cpi, cpi, END)
    assert out["real_end"] == pytest.approx(10_000) and out["real_cagr"] == pytest.approx(0, abs=1e-12) and out["spread_vs_inflation"] == pytest.approx(0, abs=1e-12)


def test_max_drawdown_is_peak_to_trough_on_the_wealth_curve():
    assert cm.max_drawdown([100, 120, 60, 90, 200, 150]) == pytest.approx(-0.5)
    assert cm.max_drawdown([1, 2, 3]) == 0.0 and cm.max_drawdown([]) is None and cm.max_drawdown([1, 0, 2]) is None
    px = [(cm.shift(END, -(120 - i)), v) for i, v in enumerate([100] * 40 + [50] * 40 + [100] * 41)]
    assert cm.compound(px, flat(121), END)["max_drawdown"] == pytest.approx(-0.5)


def test_spread_vs_spy_uses_the_same_window():
    out = cm.compound(grow(121, 4.0), flat(121), END, spy=grow(121, 2.0))
    assert out["spread_vs_spy"] == pytest.approx((4 ** 0.1 - 1) - (2 ** 0.1 - 1))
    assert cm.compound(grow(121, 4.0), flat(121), END)["spread_vs_spy"] is None


# ---- partial history (IPO) -----------------------------------------------------------------------------------------------------
def test_short_history_aligns_to_the_first_month_and_rescales_cpi_to_that_start():
    cpi = grow(121, 1.5)
    px = grow(37, 3.0)                                       # 36 months of history
    out = cm.compound(px, cpi, END)
    assert out["aligned"] is True and out["start"] == "2023-10" and out["months"] == 36
    c = dict(cpi)
    assert out["hurdle_end"] == pytest.approx(10_000 * c[END] / c["2023-10"]) and out["hurdle_end"] < 15_000         # NOT the 10-year hurdle
    assert out["inflation_cagr"] == pytest.approx((c[END] / c["2023-10"]) ** (12 / 36) - 1)
    assert out["nominal_cagr"] == pytest.approx(3 ** (12 / 36) - 1)


def test_less_than_a_year_or_a_gap_has_no_result_not_a_guess():
    assert cm.compound(grow(8, 2.0), flat(121), END) is None
    px = [p for p in grow(121, 2.0) if p[0] != "2021-05"]
    assert cm.compound(px, flat(121), END) is None
    assert cm.compound(grow(121, 2.0), [c for c in flat(121) if c[0] != END], END) is None


def test_bad_values_never_produce_nan_or_infinity():
    px = grow(121, 2.0)
    px[60] = ("2021-10", float("nan"))
    assert cm.compound(px, flat(121), END) is None
    px = grow(121, 2.0)
    px[10] = (px[10][0], 0.0)
    assert cm.compound(px, flat(121), END) is None
    assert cm.cagr(0, 10, 12) is None and cm.cagr(10, 0, 12) is None and cm.cagr(10, 20, 0) is None
    out = cm.compound(grow(121, 5.0), grow(121, 1.3), END, spy=grow(121, 2.0))
    json.dumps(out, allow_nan=False)
    assert all(math.isfinite(v) for v in out.values() if isinstance(v, float))


def test_completed_months_drops_the_current_partial_month():
    pts = [("2026-10", 1.0), ("2026-11", 2.0), ("2026-12", 3.0)]
    assert cm.completed_months(pts, "2026-12-04") == pts[:2]
    assert cm.window_start("2016-03", "2026-11") == ("2016-11", False) and cm.window_start("2020-01", "2026-11") == ("2020-01", True)


def test_reference_fixture_for_the_typescript_tests_is_current():
    ref = json.loads((FIX / "reference.json").read_text())
    for k, v in ref["series"].items():
        for w in ref["windows"]:
            assert cm.compound(v, ref["cpi"], ref["end"], window=w, spy=ref["spy"]) == ref["expected"][f"{k}@{w}"], (k, w)


# ---- Yahoo parsing: split- and dividend-adjusted closes, month stamping ------------------------------------------------------------
def payload(rows, symbol="T"):
    """rows: [(utc 'YYYY-MM-DD HH:MM', adjclose, close)]"""
    ts = [int(datetime.strptime(r[0], "%Y-%m-%d %H:%M").replace(tzinfo=timezone.utc).timestamp()) for r in rows]
    return {"chart": {"error": None, "result": [{"meta": {"symbol": symbol, "currency": "USD", "gmtoffset": -18000}, "timestamp": ts,
                                                  "indicators": {"quote": [{"close": [r[2] for r in rows]}], "adjclose": [{"adjclose": [r[1] for r in rows]}]}}]}}


def test_parse_uses_adjusted_close_so_a_split_and_dividends_do_not_distort_growth():
    # raw close falls 200 -> 100 on a 2:1 split; the adjusted close is smooth and also carries reinvested dividends
    rows = [("2025-01-01 05:00", 50.0, 200.0), ("2025-02-01 05:00", 52.0, 208.0), ("2025-03-01 05:00", 55.0, 110.0), ("2025-04-01 04:00", 60.0, 120.0)]
    b = ing.parse_chart(payload(rows), "T")
    assert b["months"] == ["2025-01", "2025-02", "2025-03", "2025-04"] and b["adj"] == [50.0, 52.0, 55.0, 60.0]
    assert cm.START * b["adj"][-1] / b["adj"][0] == pytest.approx(12_000)                       # +20%, not the -40% the raw closes imply
    assert cm.START * 120.0 / 200.0 == pytest.approx(6_000)


def test_month_stamps_survive_dst_asian_exchanges_and_the_duplicate_realtime_bar():
    rows = [("2026-09-30 15:00", 1.0, 1.0),     # Tokyo: Oct 1 00:00 JST
            ("2026-10-01 04:00", 2.0, 2.0),     # New York in EDT
            ("2026-11-01 05:00", 3.0, 3.0),     # New York in EST
            ("2026-12-01 05:00", 4.0, 4.0), ("2026-12-04 21:00", 4.0, 4.0)]
    b = ing.parse_chart(payload(rows), "T")
    assert b["months"] == ["2026-10", "2026-11", "2026-12"] and b["adj"] == [2.0, 3.0, 4.0]      # Tokyo and NY bars both land in Oct (last wins); Dec duplicate collapsed


def test_nulls_and_non_finite_bars_are_dropped_and_errors_raise():
    rows = [("2025-01-01 05:00", 10.0, 10.0), ("2025-02-01 05:00", None, None), ("2025-03-01 05:00", float("nan"), 1.0), ("2025-04-01 04:00", 12.0, 12.0)]
    assert ing.parse_chart(payload(rows), "T")["months"] == ["2025-01", "2025-04"]
    with pytest.raises(ing.PriceError):
        ing.parse_chart({"chart": {"error": {"description": "No data found"}, "result": None}}, "ZZZ")
    with pytest.raises(ing.PriceError):
        ing.parse_chart(payload(rows[:1]), "T")


def test_instruments_without_adjclose_fall_back_to_close():
    p = payload([("2025-01-01 05:00", 1.0, 5.0), ("2025-02-01 05:00", 2.0, 6.0)])
    del p["chart"]["result"][0]["indicators"]["adjclose"]
    assert ing.parse_chart(p, "T")["adj"] == [5.0, 6.0]


@pytest.mark.parametrize("name,first,aligned", [("MSFT", "2016-01", False), ("ARM", "2023-10", True)])
def test_real_yahoo_payloads_msft_full_history_and_arm_ipo(name, first, aligned):
    b = ing.finish(ing.parse_chart(json.loads((FIX / f"yahoo_chart_{name}.json").read_text()), name))
    assert b["first_month"] == first and b["basis"] == "UNOFFICIAL"
    ms = b["months"]
    assert all(cm.month_index(y) - cm.month_index(x) == 1 for x, y in zip(ms, ms[1:])), "monthly series has no gaps"
    st = ing.trailing_stats(b, date(2026, 12, 4))
    assert st["end"] == "2026-11" and st["aligned"] is aligned and (st["months"] == 120) is (not aligned)
    json.dumps(b, allow_nan=False)


# ---- fetching, pre-cache, API --------------------------------------------------------------------------------------------------
class Resp:
    def __init__(self, status, body=None):
        self.status_code, self._b = status, body

    def json(self):
        return self._b


class Sess:
    def __init__(self, *rs):
        self.rs, self.calls = list(rs), []

    def get(self, url, params, headers, timeout):
        self.calls.append((url, params, headers["User-Agent"]))
        return self.rs.pop(0)


GOOD = payload([(f"{2015 + i // 12}-{i % 12 + 1:02d}-01 05:00", 10.0 + i, 10.0 + i) for i in range(30)])


def test_fetch_retries_429_with_backoff_404_is_final_and_tickers_are_validated():
    s = Sess(Resp(429), Resp(503), Resp(200, GOOD))
    sleeps = []
    body = ing.fetch_monthly("msft", s, sleep=sleeps.append)
    assert body["symbol"] == "MSFT" and body["asset_type"] == "stock" and sleeps == [2.0, 4.0] and "range" in s.calls[0][1] and s.calls[0][1]["interval"] == "1mo"
    with pytest.raises(ing.PriceError) as e:
        ing.fetch_monthly("ZZZZ", Sess(Resp(404)), sleep=lambda x: None)
    assert e.value.status == 404
    for bad in ("../etc", "A B", "", "X" * 20):
        with pytest.raises(ing.PriceError) as e:
            ing.fetch_monthly(bad, Sess(), sleep=lambda x: None)
        assert e.value.status == 422
    with pytest.raises(ing.PriceError, match="after 2 attempts"):
        ing.fetch_monthly("MSFT", Sess(Resp(503), Resp(503)), retries=2, sleep=lambda x: None)


def test_archetype_list_and_fail_soft_precache(tmp_path):
    assert ing.ARCHETYPES == ["MSFT", "XOM", "ASML", "TSM", "NVDA", "V", "SPGI", "SPY", "QQQ", "GLD", "BTC", "ETH", "SOL"]
    s = Sess(Resp(200, GOOD), Resp(404))
    rep = ing.precache(tmp_path, ["AAA", "BAD"], s, pause=0, today=date(2027, 6, 1), sleep=lambda x: None)
    assert rep["written"] == ["AAA"] and rep["errors"][0]["step"] == "compounding:BAD"
    body = json.loads((tmp_path / "data/compounding_AAA.json").read_text())
    assert body["stats"]["end"] == "2017-06" and body["stats"]["aligned"] is True and body["stats"]["months"] == 29
    assert ing.compounding_file("BRK-B") == "data/compounding_BRK_B.json"


def test_local_api_returns_the_series_and_maps_errors(monkeypatch):
    from fastapi.testclient import TestClient

    from us_macro_monitor.api import compounding as api
    from us_macro_monitor.api.app import app

    api._cache.clear()
    monkeypatch.setattr(api.cmp_, "fetch_monthly", lambda t, *a, **k: ing.finish(ing.parse_chart(GOOD, t)))
    c = TestClient(app)
    r = c.get("/api/v1/compounding/msft")
    assert r.status_code == 200 and r.json()["basis"] == "UNOFFICIAL" and len(r.json()["adj"]) == 30

    def boom(t, *a, **k):
        raise ing.PriceError("nope", 404)

    api._cache.clear()
    monkeypatch.setattr(api.cmp_, "fetch_monthly", boom)
    assert c.get("/api/v1/compounding/zzzz").status_code == 404
    assert c.post("/api/v1/compounding/msft").status_code == 405
    api._cache.clear()


# ---- a real hole: BLS published no October 2025 CPI ---------------------------------------------------------------------------------
def test_one_unpublished_cpi_month_is_interpolated_and_reported_never_silent():
    cpi = [c for c in grow(121, 1.5) if c[0] != "2025-10"]
    out = cm.compound(grow(121, 3.0), cpi, END)
    assert out is not None and out["cpi_filled"] == ["2025-10"]
    c = dict(grow(121, 1.5))
    assert out["hurdle_end"] == pytest.approx(15_000)                          # endpoints are published: the headline numbers are untouched
    filled, months = cm.fill_cpi(dict(cpi), "2016-10", END)
    assert months == ["2025-10"] and filled["2025-10"] == pytest.approx((c["2025-09"] + c["2025-11"]) / 2)


def test_cpi_gaps_longer_than_two_months_or_at_the_window_ends_are_not_bridged():
    assert cm.compound(grow(121, 3.0), [c for c in grow(121, 1.5) if c[0] not in ("2025-08", "2025-09", "2025-10")], END) is None
    assert cm.compound(grow(121, 3.0), [c for c in grow(121, 1.5) if c[0] != "2016-10"], END) is None
    assert cm.fill_cpi({"2016-10": 1.0}, "2016-10", END) is None


# ---- BLOCK 04B: 5Y | 10Y windows and crypto ------------------------------------------------------------------------------------------
def test_five_year_and_ten_year_windows_slice_the_same_series_and_rescale_the_cpi_hurdle():
    px, cpi = grow(121, 4.0), grow(121, 1.5)
    ten, five = cm.compound(px, cpi, END, window=120), cm.compound(px, cpi, END, window=60)
    assert (ten["months"], ten["start"]) == (120, "2016-10") and (five["months"], five["start"]) == (60, "2021-10")
    assert ten["multiple"] == pytest.approx(4.0) and five["multiple"] == pytest.approx(4.0 ** 0.5)       # geometric series: half the window, square root
    assert ten["cagr_pct"] == pytest.approx((4.0 ** 0.1 - 1) * 100) and five["cagr_pct"] == pytest.approx(ten["cagr_pct"])      # a steady geometric path has one annual rate
    assert ten["cpi_hurdle_multiple"] == pytest.approx(1.5) and five["cpi_hurdle_multiple"] == pytest.approx(1.5 ** 0.5)
    assert ten["cpi_hurdle_ending"] == pytest.approx(15_000) and five["cpi_hurdle_cagr"] == pytest.approx(1.5 ** 0.1 - 1)
    assert ten["ending_value"] == pytest.approx(40_000) and five["real_multiple"] == pytest.approx(2.0 / 1.5 ** 0.5)


def test_a_stock_with_six_years_of_history_is_aligned_in_10y_but_full_in_5y():
    out10, out5 = cm.compound(grow(73, 3.0), flat(121), END, window=120), cm.compound(grow(73, 3.0), flat(121), END, window=60)
    assert out10["aligned"] is True and out10["months"] == 72 and out5["aligned"] is False and out5["months"] == 60


def test_crypto_symbols_map_to_yahoo_pairs_and_are_tagged_crypto():
    assert ing.CRYPTO == {"BTC": ("BTC-USD", "bitcoin"), "ETH": ("ETH-USD", "ethereum"), "SOL": ("SOL-USD", "solana")}
    assert ing.asset_type("sol") == "crypto" and ing.asset_type("MSFT") == "stock" and ing.compounding_file("BTC") == "data/compounding_BTC.json"
    s = Sess(Resp(200, payload([(f"{2020 + i // 12}-{i % 12 + 1:02d}-01 00:00", 100.0 + i, 100.0 + i) for i in range(30)], "BTC-USD")))
    body = ing.fetch_monthly("btc", s, sleep=lambda x: None)
    assert s.calls[0][0].endswith("/BTC-USD") and body["symbol"] == "BTC" and body["asset_type"] == "crypto" and body["first_month"] == "2020-01"


@pytest.mark.parametrize("t,first", [("BTC", "2016-01"), ("ETH", "2017-12"), ("SOL", "2020-05")])
def test_real_crypto_payloads_parse_contiguously_and_align_from_their_first_month(t, first):
    b = ing.finish(ing.parse_chart(json.loads((FIX / f"yahoo_chart_{t}-USD.json").read_text()), t), ticker=t)
    ms = b["months"]
    assert b["first_month"] == first and b["asset_type"] == "crypto" and all(cm.month_index(y) - cm.month_index(x) == 1 for x, y in zip(ms, ms[1:]))
    s10, s5 = ing.trailing_stats(b, date(2026, 12, 6)), ing.trailing_stats(b, date(2026, 12, 6), 60)
    assert s5["months"] == 60 and s5["aligned"] is False                                    # every crypto asset has 5 full years
    assert s10["aligned"] is (t != "BTC") and (s10["months"] == 120) is (t == "BTC")
    json.dumps(b, allow_nan=False)


def test_month_end_closes_takes_the_last_daily_price_of_each_utc_month():
    d = lambda s: int(datetime.strptime(s, "%Y-%m-%d").replace(tzinfo=timezone.utc).timestamp())  # noqa: E731
    pts = [(d("2026-01-30"), 10.0), (d("2026-01-31"), 11.0), (d("2026-02-01"), 12.0), (d("2026-02-28"), 13.0), (d("2026-03-05"), float("nan")), (d("2026-03-06"), 14.0)]
    assert ing.month_end_closes(pts) == [("2026-01", 11.0), ("2026-02", 13.0), ("2026-03", 14.0)]


def test_crypto_falls_back_to_defillama_when_yahoo_fails_and_says_so():
    class Both:
        def __init__(self):
            self.calls = []

        def get(self, url, params, headers, timeout):
            self.calls.append(url)
            if "yahoo" in url:
                return Resp(503)
            days = int(params["span"])
            start = int(params["start"])
            return Resp(200, {"coins": {"coingecko:bitcoin": {"prices": [{"timestamp": start + i * 86400, "price": 100.0 + (start + i * 86400) / 1e8} for i in range(days)]}}})

    s = Both()
    body = ing.fetch_monthly("BTC", s, sleep=lambda x: None)
    assert body["fallback"] is True and "DeFiLlama" in body["source"] and body["asset_type"] == "crypto" and body["symbol"] == "BTC"
    assert len(body["months"]) > 100 and all(m < "2100" for m in body["months"]) and sum("llama" in c for c in s.calls) >= 7           # chunks of <= 480 daily points
    with pytest.raises(ing.PriceError):
        ing.fetch_llama_monthly("MSFT", s)                                                  # no fallback for stocks: Yahoo's error stands
