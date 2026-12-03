"""BLOCK 02 -- read-only FastAPI layer: contract, integrity and safety tests.

A synthetic fixture database is built once with the real BLOCK 01 pipeline (fixture mode)
into a temp directory; the API is pointed at it via MACRO_RADAR_DB. A second set of tests
runs against the live database when it exists (skipped otherwise).
"""
from __future__ import annotations

import csv
import io
import json
import math
import sqlite3

import pytest
from fastapi.testclient import TestClient

from us_macro_monitor import pipeline
from us_macro_monitor.api import app as app_module
from us_macro_monitor.api import refresh
from us_macro_monitor.api.db import DEFAULT_DB, open_store

ENDPOINTS = [
    "/api/v1/health",
    "/api/v1/macro/overview",
    "/api/v1/macro/flows",
    "/api/v1/macro/flows?window_days=90",
    "/api/v1/macro/balance-sheets",
    "/api/v1/macro/balance-sheets?as_of=latest",
    "/api/v1/macro/gauges",
    "/api/v1/macro/timeseries?series=WALCL,M2SL,DTS_TGA_CLOSE,WRESBAL&window=5y",
    "/api/v1/macro/timeseries?series=derived:YC_10_2_BPS,derived:PAS,derived:UPR,gauge:inflation_heat&window=max",
    "/api/v1/macro/series",
    "/api/v1/macro/reconciliation",
]
BANDS = {"Low", "Moderate-Low", "Elevated", "High", "Extreme", "Awaiting Data", "Component View", "Unavailable"}


def _strict_json(text: str):
    def bad(c):
        raise AssertionError(f"non-finite JSON constant {c}")
    return json.loads(text, parse_constant=bad)


def _no_nonfinite(obj) -> None:
    if isinstance(obj, float):
        assert math.isfinite(obj)
    elif isinstance(obj, dict):
        for v in obj.values():
            _no_nonfinite(v)
    elif isinstance(obj, list):
        for v in obj:
            _no_nonfinite(v)


@pytest.fixture(scope="module")
def fixture_db(tmp_path_factory):
    d = tmp_path_factory.mktemp("block02")
    db = d / "fixture.sqlite"
    mp = pytest.MonkeyPatch()
    mp.setattr(pipeline, "REPORTS_DIR", d / "reports")  # never touch committed reports
    assert pipeline.main(["--mode", "fixture", "--db", str(db)]) == 0
    mp.undo()
    return db


@pytest.fixture
def client(fixture_db, monkeypatch):
    monkeypatch.setenv("MACRO_RADAR_DB", str(fixture_db))
    app_module._CACHE.clear()
    return TestClient(app_module.app)


# ---- contract -----------------------------------------------------------------------------
@pytest.mark.parametrize("url", ENDPOINTS)
def test_endpoints_ok_and_finite(client, url):
    r = client.get(url)
    assert r.status_code == 200, r.text[:500]
    assert "NaN" not in r.text and "Infinity" not in r.text
    _no_nonfinite(_strict_json(r.text))


def test_openapi_lists_all_endpoints(client):
    paths = client.get("/openapi.json").json()["paths"]
    for p in ("/api/v1/macro/overview", "/api/v1/macro/flows", "/api/v1/macro/balance-sheets",
              "/api/v1/macro/gauges", "/api/v1/macro/timeseries", "/api/v1/macro/reconciliation",
              "/api/v1/macro/export.csv", "/api/v1/ingest/refresh", "/api/v1/crypto/overview", "/api/v1/crypto/gauge"):
        assert p in paths
    # every macro GET is read-only
    for p, ops in paths.items():
        if p.startswith("/api/v1/macro"):
            assert set(ops) == {"get"}


def test_store_is_opened_read_only(fixture_db):
    with open_store(fixture_db) as s:
        with pytest.raises(sqlite3.OperationalError):
            s.conn.execute("DELETE FROM raw_observations")


def test_missing_database_returns_awaiting_data(monkeypatch, tmp_path):
    monkeypatch.setenv("MACRO_RADAR_DB", str(tmp_path / "nope.sqlite"))
    app_module._CACHE.clear()
    c = TestClient(app_module.app)
    r = c.get("/api/v1/macro/overview")
    assert r.status_code == 503 and r.json()["status"] == "awaiting_data"
    assert c.get("/api/v1/health").json()["status"] == "awaiting_data"


# ---- overview ------------------------------------------------------------------------------------
def test_overview_kpis_carry_provenance(client):
    o = client.get("/api/v1/macro/overview").json()
    ids = {k["id"] for k in o["kpis"]}
    for need in ("gdp", "m2", "m2_velocity", "liquidity_ratio", "fed_total_assets", "bank_reserves", "tga",
                 "reverse_repo", "fed_funds", "ust_10y", "ust_2y", "spread_10y_2y", "receipts_annualized",
                 "outlays_annualized", "deficit_annualized", "deficit_t12m_pct_gdp", "net_exports"):
        assert need in ids
    for k in o["kpis"]:
        if k["value"] is None:
            assert k["quality_status"] == "awaiting_data"
        else:
            assert k["observation_date"] and k["native_frequency"] and k["quality_status"]
    kp = {k["id"]: k for k in o["kpis"]}
    s10, s2 = kp["ust_10y"], kp["ust_2y"]
    if s10["observation_date"] == s2["observation_date"] == kp["spread_10y_2y"]["observation_date"]:
        assert kp["spread_10y_2y"]["value"] == pytest.approx((s10["value"] - s2["value"]) * 100)


# ---- flows -----------------------------------------------------------------------------------------
def test_flows_double_entry_conservation(client):
    f = client.get("/api/v1/macro/flows").json()
    assert f["conservation"]["balanced"] is True
    assert abs(sum(s["net_period"] for s in f["sectors"])) < 1e-9
    for p in f["pipes"]:
        assert p["annualized_trillions_per_year"] == pytest.approx(
            p["amount_period_trillions"] * 365.2425 / p["days"])
        assert p["counterparty_status"] in ("verified", "provisional", "unallocated")
    assert {c["series_id"] for c in f["stock_changes"]} >= {"WALCL", "TOTBKCR", "DTS_TGA_CLOSE"}
    assert all(c["kind"] == "stock_change" for c in f["stock_changes"])


# ---- balance sheets ---------------------------------------------------------------------------------------
@pytest.mark.parametrize("as_of", ["quarter_end", "latest"])
def test_balance_sheets_signed_and_honest(client, as_of):
    b = client.get(f"/api/v1/macro/balance-sheets?as_of={as_of}").json()
    assert b["snapshot_date"] == b["available_snapshots"][as_of]
    secs = {s["sector"]: s for s in b["sectors"]}
    for s in b["sectors"]:
        if s["net_financial_position_trillions"] is not None:
            # signed, never abs(): net = assets - liabilities
            assert s["net_financial_position_trillions"] == pytest.approx(
                s["assets_trillions"] - s["liabilities_trillions"])
            assert s["equity_trillions"] == s["net_financial_position_trillions"]
            assert s["reconciliation_status"] == "validated"
    # Treasury owes far more debt than it holds in cash -> negative
    assert secs["us_treasury"]["net_financial_position_trillions"] < 0
    # derived plugs are never line items; a side with no measured position is null, never 0
    for s in b["sectors"]:
        assert all(li["side"] in ("asset", "liability") for li in s["line_items"])
        if not any(li["side"] == "asset" for li in s["line_items"]):
            assert s["assets_trillions"] is None
        if not any(li["side"] == "liability" for li in s["line_items"]):
            assert s["liabilities_trillions"] is None
    hnf = secs["households_nonfinancial_firms"]  # financial assets are not BLOCK 01 inputs
    assert hnf["assets_trillions"] is None and hnf["net_financial_position_trillions"] is None
    assert hnf["coverage"] == "liabilities_only" and hnf["measured_net_trillions"] < 0
    assert "UNMEASURED assets" in hnf["balancing_item"][0]["interpretation"]
    tb = secs["us_treasury"]["balancing_item"][0]
    assert tb["equity_value_trillions"] == secs["us_treasury"]["net_financial_position_trillions"]
    # foreign sector has no IIP input: null + awaiting, never zero
    f = secs["foreign_sector"]
    assert f["assets_trillions"] is None and f["net_financial_position_trillions"] is None
    assert f["quality_status"] == "awaiting_data" and f["missing_inputs"] == ["international_investment_position"]


def test_balance_sheet_default_is_quarter_end(client):
    b = client.get("/api/v1/macro/balance-sheets").json()
    assert b["as_of"] == "quarter_end"
    assert b["snapshot_date"] < b["available_snapshots"]["latest"]


# ---- gauges ---------------------------------------------------------------------------------------------------
def test_gauges_contributions_sum_to_score(client):
    g = client.get("/api/v1/macro/gauges").json()["gauges"]
    assert [x["gauge_id"] for x in g] == ["inflation_heat", "debt_service_burden",
                                          "yield_curve_treasury_liquidity_stress",
                                          "speculative_vs_productive_capital"]
    for x in g:
        assert x["band"] in BANDS and x["interpretation"]
        assert x["direction"] in ("rising", "falling", "flat", "unknown")
        if x["kind"] == "composite" and x["score"] is not None:
            assert sum(c["contribution"] for c in x["components"]) == pytest.approx(x["score"])
            assert 0 <= x["historical_percentile"] <= 100
    dsb = next(x for x in g if x["gauge_id"] == "debt_service_burden")
    assert "NonfinancialDebtToGDP" in {c["id"] for c in dsb["components"]}
    assert {"AllSectorDebtToGDP_subgauge", "HouseholdDebtToGDP_subgauge", "CorporateDebtToGDP_subgauge"} <= \
        {e["id"] for e in dsb["explanatory"]}
    xray = g[-1]
    assert xray["score"] is None and xray["kind"] == "component_view"


def test_derived_series_match_block01_gauge_values(client):
    g = {x["gauge_id"]: x for x in client.get("/api/v1/macro/gauges").json()["gauges"]}
    ts = client.get("/api/v1/macro/timeseries?series=derived:PAS,derived:UPR,derived:DPR,"
                    "derived:NONFIN_DEBT_TO_GDP&window=max").json()
    last = {s["id"]: {p["date"]: p["value"] for p in s["points"]} for s in ts["series"]}
    comps = {c["id"]: c for c in g["speculative_vs_productive_capital"]["components"]}
    pa = comps["ProductiveAllocation"]
    assert last["derived:PAS"][pa["observation_date"]] == pytest.approx(pa["value"])
    pr = comps["ProfitReinvestment"]
    assert last["derived:UPR"][pr["observation_date"]] == pytest.approx(pr["value"])
    d = pr["observation_date"]
    assert last["derived:DPR"][d] + last["derived:UPR"][d] == pytest.approx(100.0)
    dsb = g["debt_service_burden"]
    nf = next(c for c in dsb["components"] if c["id"] == "NonfinancialDebtToGDP")
    assert last["derived:NONFIN_DEBT_TO_GDP"][dsb["observation_date"]] == pytest.approx(nf["value"])


# ---- timeseries ---------------------------------------------------------------------------------------------
def test_timeseries_window_and_unknown_series(client):
    t = client.get("/api/v1/macro/timeseries?series=GDP,NOT_A_SERIES&window=5y").json()
    assert t["missing_series"] == ["NOT_A_SERIES"]
    pts = t["series"][0]["points"]
    assert pts and all(p["date"] >= t["start"] for p in pts) and pts[-1]["date"] == t["end"]
    full = client.get("/api/v1/macro/timeseries?series=GDP&window=max").json()["series"][0]
    assert full["n_points"] > len(pts)
    assert all("vintage_date" in p for p in pts)


def test_timeseries_requires_series(client):
    assert client.get("/api/v1/macro/timeseries?series=").status_code == 422


# ---- reconciliation -------------------------------------------------------------------------------------------
def test_reconciliation_surfaces_provenance(client):
    r = client.get("/api/v1/macro/reconciliation").json()
    assert {h["source"] for h in r["source_health"]} == {"FRED", "TREASURY", "BEA"}
    keys = {x["key"]: x["line_number"] for x in r["bea_resolution"]["resolved_lines"]}
    assert keys["corporate_profits_aftertax"] == "15" and keys["undistributed_profits"] == "17"
    units = {u["series_id"]: u for u in r["fred_unit_checks"]}
    assert units["TCMDODNS"]["native_unit"] == "millions_usd"
    assert sum(r["quality_summary"]["residuals_by_status"].values()) == \
        r["quality_summary"]["table_counts"]["reconciliation_residuals"]


# ---- CSV ----------------------------------------------------------------------------------------------------------
@pytest.mark.parametrize("q", ["dataset=balance_sheets", "dataset=gauges", "dataset=flows",
                               "dataset=timeseries&series=GDP,WALCL"])
def test_csv_exports_have_provenance_columns(client, q):
    r = client.get(f"/api/v1/macro/export.csv?{q}")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv")
    rows = list(csv.DictReader(io.StringIO(r.text)))
    assert rows
    for col in ("observation_date", "unit", "frequency", "quality_status"):
        assert col in rows[0]
    assert "nan" not in r.text.lower().split(",") and "inf" not in r.text.lower().split(",")


def test_csv_balance_sheet_keeps_negative_sign(client):
    rows = list(csv.DictReader(io.StringIO(client.get(
        "/api/v1/macro/export.csv?dataset=balance_sheets&as_of=quarter_end").text)))
    net = next(r for r in rows if r["sector"] == "us_treasury" and r["side"] == "summary")
    assert float(net["amount_signed"]) < 0


def test_csv_timeseries_requires_series(client):
    assert client.get("/api/v1/macro/export.csv?dataset=timeseries").status_code == 422


# ---- refresh guard ------------------------------------------------------------------------------------------------
def test_refresh_disabled_by_default(client, monkeypatch):
    monkeypatch.delenv("MACRO_RADAR_ENABLE_REFRESH", raising=False)
    assert client.post("/api/v1/ingest/refresh").status_code == 403


def test_refresh_runs_in_background_when_enabled(client, monkeypatch):
    monkeypatch.setenv("MACRO_RADAR_ENABLE_REFRESH", "1")
    calls = []
    monkeypatch.setattr(refresh, "_run", lambda mode: calls.append(mode))
    monkeypatch.setitem(refresh._state, "status", "idle")
    r = client.post("/api/v1/ingest/refresh?mode=fixture")
    assert r.status_code == 202 and r.json()["status"] == "running"
    refresh._state["status"] = "idle"
    # reads keep working while a refresh is "running"
    assert client.get("/api/v1/macro/overview").status_code == 200


def test_refresh_rejects_non_loopback(fixture_db, monkeypatch):
    monkeypatch.setenv("MACRO_RADAR_DB", str(fixture_db))
    monkeypatch.setenv("MACRO_RADAR_ENABLE_REFRESH", "1")
    c = TestClient(app_module.app, client=("203.0.113.9", 5000))
    assert c.post("/api/v1/ingest/refresh").status_code == 403


# ---- live database (skipped unless BLOCK 01 has been run live) -------------------------------------------------
live_db = pytest.mark.skipif(not DEFAULT_DB.exists(), reason="live BLOCK 01 database not built")


@pytest.fixture
def live_client(monkeypatch):
    monkeypatch.setenv("MACRO_RADAR_DB", str(DEFAULT_DB))
    app_module._CACHE.clear()
    return TestClient(app_module.app)


@live_db
def test_live_payloads(live_client):
    with open_store(DEFAULT_DB) as s:
        run = s.latest_run()
    if not run or run["mode"] != "live":
        pytest.skip("database is not from a live run")
    for url in ENDPOINTS:
        r = live_client.get(url)
        assert r.status_code == 200
        _no_nonfinite(_strict_json(r.text))
    b = live_client.get("/api/v1/macro/balance-sheets").json()
    tsy = next(s for s in b["sectors"] if s["sector"] == "us_treasury")
    assert tsy["net_financial_position_trillions"] < -30  # ~ -$38.5T: debt >> cash, sign preserved
    f = live_client.get("/api/v1/macro/flows").json()
    assert f["conservation"]["treasury_cash_identity"]["status"] == "validated"


# ---- BLOCK 02B: preview/proxy access ----------------------------------------------------------------
PREVIEW = "https://abc123-3000.preview.example.app"


def test_read_only_gets_allowed_from_any_preview_origin(client):
    for url in ("/api/v1/macro/overview", "/api/v1/macro/gauges", "/api/v1/macro/flows"):
        r = client.get(url, headers={"Origin": PREVIEW, "Host": "abc123-8000.preview.example.app",
                                     "X-Forwarded-Host": "abc123-3000.preview.example.app",
                                     "X-Forwarded-For": "203.0.113.9", "X-Forwarded-Proto": "https"})
        assert r.status_code == 200
        assert r.headers["access-control-allow-origin"] == "*"
    pre = client.options("/api/v1/macro/overview",
                         headers={"Origin": PREVIEW, "Access-Control-Request-Method": "GET"})
    assert pre.status_code == 200


def test_cross_origin_browser_cannot_preflight_refresh(client):
    pre = client.options("/api/v1/ingest/refresh",
                         headers={"Origin": PREVIEW, "Access-Control-Request-Method": "POST"})
    assert pre.status_code == 400  # POST is not a CORS-allowed method


def test_refresh_refuses_proxied_requests_even_from_loopback(client, monkeypatch):
    monkeypatch.setenv("MACRO_RADAR_ENABLE_REFRESH", "1")
    monkeypatch.setattr(refresh, "_run", lambda mode: None)
    for h in ({"X-Forwarded-For": "203.0.113.9"}, {"X-Forwarded-Host": "x.example"}, {"Forwarded": "for=1.2.3.4"}):
        assert client.post("/api/v1/ingest/refresh?mode=fixture", headers=h).status_code == 403


def test_refresh_admin_token(client, monkeypatch):
    monkeypatch.setenv("MACRO_RADAR_ENABLE_REFRESH", "1")
    monkeypatch.setenv("MACRO_RADAR_ADMIN_TOKEN", "s3cret")
    monkeypatch.setattr(refresh, "_run", lambda mode: None)
    monkeypatch.setitem(refresh._state, "status", "idle")
    assert client.post("/api/v1/ingest/refresh?mode=fixture").status_code == 403
    assert client.post("/api/v1/ingest/refresh?mode=fixture", headers={"X-Admin-Token": "nope"}).status_code == 403
    assert client.post("/api/v1/ingest/refresh?mode=fixture", headers={"X-Admin-Token": "s3cret"}).status_code == 202
    refresh._state["status"] = "idle"


def test_budget_balance_series_matches_overview_deficit(client):
    o = {k["id"]: k for k in client.get("/api/v1/macro/overview").json()["kpis"]}
    ts = client.get("/api/v1/macro/timeseries?series=derived:BUDGET_BALANCE_T12M&window=max").json()["series"][0]
    last = ts["points"][-1]
    assert last["date"] == o["deficit_t12m"]["observation_date"]
    assert last["value"] == pytest.approx(-o["deficit_t12m"]["value"])  # balance = -deficit, sign kept


# ---- BLOCK 03: historical quarter-end balance-sheet snapshots -------------------------------------
def test_previous_quarter_end():
    from datetime import date

    from us_macro_monitor.pipeline import previous_quarter_end
    assert previous_quarter_end(date(2026, 6, 30)) == date(2026, 3, 31)
    assert previous_quarter_end(date(2026, 1, 15)) == date(2025, 12, 31)
    assert previous_quarter_end(date(2026, 12, 31)) == date(2026, 9, 30)


def test_quarter_end_history_snapshots(client):
    q = client.get("/api/v1/macro/balance-sheets?as_of=quarter_end").json()
    hist = q["quarter_end_history"]
    if q["available_snapshots"]["quarter_end"] is None:
        pytest.skip("fixture has no common quarter-end")
    assert hist == sorted(hist) and hist[-1] == q["available_snapshots"]["quarter_end"]
    for d in hist:
        b = client.get(f"/api/v1/macro/balance-sheets?as_of={d}")
        assert b.status_code == 200
        body = b.json()
        assert body["snapshot_date"] == d and body["as_of"] == d
        for sec in body["sectors"]:  # signed net only when both sides are measured
            if sec["net_financial_position_trillions"] is not None:
                assert sec["coverage"] == "both_sides"
    # the common quarter-end by date returns exactly the quarter_end snapshot
    same = client.get(f"/api/v1/macro/balance-sheets?as_of={hist[-1]}").json()
    assert [s["net_financial_position_trillions"] for s in same["sectors"]] == \
        [s["net_financial_position_trillions"] for s in q["sectors"]]


def test_unknown_snapshot_dates_are_refused(client):
    assert client.get("/api/v1/macro/balance-sheets?as_of=1999-03-31").status_code == 404
    assert client.get("/api/v1/macro/balance-sheets?as_of=nope").status_code == 422
