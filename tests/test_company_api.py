"""Company micro-radar routes: allow-listed SEC pass-through + optional yfinance quote (no network)."""
from __future__ import annotations

import sys
import types

import pytest
from fastapi.testclient import TestClient

from us_macro_monitor.api import company
from us_macro_monitor.api.app import app

client = TestClient(app)


class _Resp:
    def __init__(self, status: int, body: bytes, ctype: str = "application/json"):
        self.status_code, self.content, self.headers = status, body, {"content-type": ctype}


@pytest.fixture(autouse=True)
def _clear_cache():
    company._cache.clear()
    yield
    company._cache.clear()


def test_facts_passthrough_uses_declared_user_agent(monkeypatch):
    seen = {}

    def fake_get(url, headers, timeout):
        seen.update(url=url, ua=headers["User-Agent"])
        return _Resp(200, b'{"cik": 320193, "entityName": "Apple Inc.", "facts": {}}')

    monkeypatch.setenv("SEC_USER_AGENT", "Test Client test@example.org")
    monkeypatch.setattr(company.requests, "get", fake_get)
    r = client.get("/api/v1/company/sec/facts/CIK0000320193")
    assert r.status_code == 200 and r.json()["entityName"] == "Apple Inc."
    assert seen["url"] == "https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json"
    assert seen["ua"] == "Test Client test@example.org"
    assert r.headers["x-sec-user-agent"] == "declared"


def test_generic_user_agent_when_unset_and_sec_refusal_is_an_error(monkeypatch):
    monkeypatch.delenv("SEC_USER_AGENT", raising=False)
    monkeypatch.setattr(company.requests, "get", lambda url, headers, timeout: _Resp(403, b"<html>", "text/html"))
    r = client.get("/api/v1/company/sec/tickers")
    assert r.status_code == 502
    assert "SEC_USER_AGENT" in r.json()["detail"]


@pytest.mark.parametrize("bad", ["320193", "CIK123", "CIK00003201930", "..%2Fetc"])
def test_cik_is_allow_listed(bad, monkeypatch):
    monkeypatch.setattr(company.requests, "get", lambda *a, **k: pytest.fail("must not reach SEC"))
    assert client.get(f"/api/v1/company/sec/facts/{bad}").status_code in (404, 422)


def test_company_routes_are_get_only():
    assert client.post("/api/v1/company/sec/tickers").status_code == 405


def test_market_quote_from_yfinance_stub(monkeypatch):
    pd = pytest.importorskip("pandas")

    class FakeTicker:
        def __init__(self, t):
            self.fast_info = {"currency": "USD", "marketCap": 1.5e12, "shares": 1e10}

        def history(self, period, auto_adjust):
            return pd.DataFrame({"Close": [149.0, 150.0]}, index=pd.to_datetime(["2026-12-01", "2026-12-02"]))

    monkeypatch.setitem(sys.modules, "yfinance", types.SimpleNamespace(Ticker=FakeTicker))
    r = client.get("/api/v1/company/market/msft")
    assert r.status_code == 200
    body = r.json()
    assert body["ticker"] == "MSFT" and body["price"] == 150.0 and body["price_date"] == "2026-12-02"
    assert body["market_cap"] == 1.5e12 and "unofficial" in body["source"]


def test_market_without_prices_is_404_not_imputed(monkeypatch):
    pd = pytest.importorskip("pandas")

    class Empty:
        fast_info: dict = {}

        def __init__(self, t):
            pass

        def history(self, period, auto_adjust):
            return pd.DataFrame()

    monkeypatch.setitem(sys.modules, "yfinance", types.SimpleNamespace(Ticker=Empty))
    assert client.get("/api/v1/company/market/ZZZZ").status_code == 404


def test_market_rejects_bad_ticker():
    assert client.get("/api/v1/company/market/AAPL;DROP").status_code == 422


# ---- BLOCK MICRO-02: as-traded price history -------------------------------------------------------
def test_unadjust_for_splits_restores_as_traded_prices():
    rows = [("2023-06-30", 42.302), ("2024-06-07", 120.888), ("2024-06-10", 121.79)]
    out = company.unadjust_for_splits(rows, [("2024-06-10", 10.0), ("2021-07-20", 4.0)])
    assert out == [["2023-06-30", 423.02], ["2024-06-07", 1208.88], ["2024-06-10", 121.79]]
    assert company.unadjust_for_splits(rows, []) == [list(r) for r in rows]


def test_price_history_endpoint_from_stub(monkeypatch):
    pd = pytest.importorskip("pandas")

    class FakeTicker:
        def __init__(self, t):
            pass

        def history(self, period, auto_adjust, actions):
            idx = pd.to_datetime(["2024-06-07", "2024-06-10", "2024-06-11"])
            return pd.DataFrame({"Close": [120.0, 121.0, float("nan")], "Stock Splits": [0.0, 10.0, 0.0]}, index=idx)

    monkeypatch.setitem(sys.modules, "yfinance", types.SimpleNamespace(Ticker=FakeTicker))
    r = client.get("/api/v1/company/market/nvda/history")
    assert r.status_code == 200
    body = r.json()
    assert body["closes"] == [["2024-06-07", 1200.0], ["2024-06-10", 121.0]]  # NaN dropped, split undone
    assert body["splits"] == [["2024-06-10", 10.0]]
    assert "unofficial" in body["source"]


def test_price_history_rejects_bad_ticker():
    assert client.get("/api/v1/company/market/A;B/history").status_code in (404, 422)


def test_thin_closes_keeps_quarter_ends_and_latest():
    import datetime as dt
    days = [dt.date(2024, 1, 1) + dt.timedelta(days=i) for i in range(0, 520)]
    rows = [[d.isoformat(), 100.0 + i] for i, d in enumerate(days) if d.weekday() < 5]
    out = company.thin_closes_for_quarters(rows)
    dates = [r[0] for r in out]
    assert dates == sorted(dates) and len(out) < len(rows) / 4
    assert out[-1] == rows[-1]                                  # latest close kept
    for qe in ("2024-03-31", "2024-06-30", "2024-09-30"):       # a close within 6 days before each quarter end
        near = [d for d in dates if d <= qe and (dt.date.fromisoformat(qe) - dt.date.fromisoformat(d)).days <= 6]
        assert near, qe
    assert company.thin_closes_for_quarters([]) == []


def test_market_uses_the_last_real_close_when_the_current_session_row_is_empty(monkeypatch):
    """Yahoo can return today's row with an empty Close (session not closed yet). The quote must use the last real close and its own date,
    not publish price=None (which left every valuation card Awaiting Data)."""
    pd = pytest.importorskip("pandas")

    class Partial:
        def __init__(self, t):
            self.fast_info = {"currency": "USD", "marketCap": 1.5e12, "shares": 1e10}

        def history(self, period, auto_adjust):
            return pd.DataFrame({"Close": [149.0, 150.0, float("nan")]}, index=pd.to_datetime(["2026-12-01", "2026-12-02", "2026-12-03"]))

    monkeypatch.setitem(sys.modules, "yfinance", types.SimpleNamespace(Ticker=Partial))
    body = client.get("/api/v1/company/market/msft").json()
    assert body["price"] == 150.0 and body["price_date"] == "2026-12-02"
    company._cache.clear()

    class AllEmpty(Partial):
        def history(self, period, auto_adjust):
            return pd.DataFrame({"Close": [float("nan")]}, index=pd.to_datetime(["2026-12-03"]))

    monkeypatch.setitem(sys.modules, "yfinance", types.SimpleNamespace(Ticker=AllEmpty))
    assert client.get("/api/v1/company/market/zzzz").status_code == 404
