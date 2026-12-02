"""PART 6 -- the 15 validation & reconciliation invariants, one test each.

Residuals produced in these tests are persisted to the store to demonstrate
that discrepancies are recorded rather than concealed.
"""
from datetime import date

import pytest

from tests.helpers import raw, series
from us_macro_monitor.accounting import stock_flow_reconciliation as sfr
from us_macro_monitor.accounting.sector_balance_sheets import build_balance_sheets
from us_macro_monitor.accounting.transaction_flows import Ledger, build_dts_transactions
from us_macro_monitor.analytics.capital_allocation import nonresidential_investment, pas
from us_macro_monitor.analytics.fiscal_flows import interest_burden_quarterly, monthly_deficit
from us_macro_monitor.analytics.monetary_conditions import liquidity_ratio
from us_macro_monitor.fixtures import fixture_session
from us_macro_monitor.ingestion.bea_nipa_client import BEANipaClient
from us_macro_monitor.ingestion.fred_client import FredClient
from us_macro_monitor.ingestion.treasury_dts_client import TGA_CLOSE, TGA_DEPOSITS, TGA_OPEN, TGA_WITHDRAWALS
from us_macro_monitor.models import Frequency, SeriesKind
from us_macro_monitor.normalization import frequencies as fq
from us_macro_monitor.normalization.series import AnnualizationError, Series, combine
from us_macro_monitor.normalization.units import UnitError, to_trillions
from us_macro_monitor.storage.repository import load_series


def test_inv01_tga_closing_balance_reconciles(store):
    store.insert_raw([raw(TGA_OPEN, "2026-11-30", 965602), raw(TGA_DEPOSITS, "2026-11-30", 273789),
                      raw(TGA_WITHDRAWALS, "2026-11-30", 207628), raw(TGA_CLOSE, "2026-11-30", 1031763)])
    res = sfr.run_treasury_reconciliation(store)
    r = [x for x in res if x.check_id == "TGA_DAILY_IDENTITY"][0]
    assert r.status == "validated" and abs(r.residual) <= 2e-6
    assert store.residuals("TGA_DAILY_IDENTITY")  # persisted


def test_inv02_deficit_equals_outlays_minus_receipts():
    r = series("R", [0.4, 0.84], freq=Frequency.MONTHLY, unit="trillions_usd", kind=SeriesKind.FLOW)
    o = series("O", [0.69, 0.62], freq=Frequency.MONTHLY, unit="trillions_usd", kind=SeriesKind.FLOW)
    f = monthly_deficit(r, o)
    assert [v for _, v in f.points] == pytest.approx([0.29, -0.22])  # negative = surplus


def test_inv03_gdp_not_annualized_twice():
    gdp = series("GDP", [28.0], freq=Frequency.QUARTERLY, unit="trillions_usd", kind=SeriesKind.FLOW,
                 annualized=True)
    with pytest.raises(AnnualizationError):
        fq.annualize(gdp, 4, "x", "times4")
    with pytest.raises(AnnualizationError):
        fq.annualized_equivalent(gdp)
    obs, _ = FredClient(fixture_session(fred={"GDP": [("2024-01-01", "28000")]}), "k").fetch("GDP", "2020-01-01",
                                                                                            "2025-01-01")
    assert obs[0].normalized_value == pytest.approx(28.0)  # /1000, never x4


@pytest.mark.parametrize("kind", [SeriesKind.STOCK, SeriesKind.PRICE, SeriesKind.RATE, SeriesKind.RATIO])
def test_inv04_stocks_prices_rates_ratios_never_annualized(kind):
    s = series("S", [1.0, 2.0], freq=Frequency.MONTHLY, unit="trillions_usd", kind=kind)
    with pytest.raises(AnnualizationError):
        fq.monthly_times_12(s)
    with pytest.raises(AnnualizationError):
        fq.annualize(s, 4, "x", "x")


def test_inv05_m2_velocity_never_dollars():
    v, unit, _ = to_trillions(1.37, "ratio")
    assert unit == "ratio" and v == 1.37
    m2v = series("M2V", [1.37], freq=Frequency.QUARTERLY, unit="ratio", kind=SeriesKind.RATIO)
    gdp = series("GDP", [28.0], freq=Frequency.QUARTERLY, unit="trillions_usd", kind=SeriesKind.FLOW,
                 annualized=True)
    with pytest.raises(UnitError):
        combine(m2v, gdp, lambda a, b: a * b, "bad")


def test_inv06_rd_not_double_counted():
    mk = lambda v: series("x", [v], freq=Frequency.QUARTERLY, unit="trillions_usd", kind=SeriesKind.FLOW,
                          annualized=True)
    inr = nonresidential_investment(mk(1.0), mk(1.6), mk(1.7))
    assert inr.points[0][1] == pytest.approx(4.3)  # R&D (inside IPP) is not an argument
    import inspect
    assert "rd" not in inspect.signature(nonresidential_investment).parameters
    _, meta = BEANipaClient(fixture_session(fred={}), "k").fetch("2026-12-01")
    rd = [r for r in meta["resolved_lines"] if r["key"] == "research_development"][0]
    assert rd["table"] == "T50305"


def test_inv07_net_exports_equals_exports_minus_imports(store):
    from us_macro_monitor.accounting.transaction_flows import build_foreign_trade_flows
    obs, _ = BEANipaClient(fixture_session(fred={}), "k").fetch("2026-12-01")
    store.insert_raw(obs)
    res = build_foreign_trade_flows(store, Ledger())
    assert res and all(r.status == "validated" for r in res)


def test_inv08_sector_balance_sheets_balance():
    sheets = build_balance_sheets("2026-11-25", tga=0.95, walcl=6.6, reserves=3.1, rrp=0.05, federal_debt=38.0,
                                  bank_credit=18.5, corporate_debt=14.0, household_debt=20.5)
    checks = [s.check("fixture") for s in sheets]
    assert all(c.status in ("validated", "awaiting_data") for c in checks)
    assert [c for c in checks if c.status == "awaiting_data"][0].check_id == "BALANCE_SHEET:foreign_sector"


def test_inv09_financial_counterpart_entries_reconcile(store):
    d = "2026-11-30"
    store.insert_raw([raw(TGA_DEPOSITS, d, 300), raw(TGA_WITHDRAWALS, d, 0),
                      raw("DTS_DEP:PUBLIC_DEBT_CASH_ISSUES_TABLE_IIIB", d, 300)])
    led = Ledger()
    build_dts_transactions(store, led)
    res = led.conservation_residuals("fixture")
    assert res and all(r.residual == pytest.approx(0, abs=1e-15) for r in res)


def test_inv10_mtd_fytd_not_summed_as_daily(store):
    for d, t, m, y in (("2026-11-02", 10, 10, 500), ("2026-11-03", 20, 30, 520)):
        store.insert_raw([raw("DTS_DW_TOTAL_DEP", d, t), raw("DTS_DW_TOTAL_DEP_MTD", d, m),
                          raw("DTS_DW_TOTAL_DEP_FYTD", d, y)])
    # cumulative series are excluded from itemized daily sums and from the ledger
    led = Ledger()
    build_dts_transactions(store, led)
    assert not any("MTD" in t.source_reference or "FYTD" in t.source_reference for t in led.transactions)
    r = [x for x in sfr.reconcile_mtd(store) if x.check_id == "DTS_MTD_CROSSCHECK_DEP"][0]
    assert r.detail["sum_daily_today"] == pytest.approx(30e-6) and r.detail["last_mtd"] == pytest.approx(30e-6)


def test_inv11_revisions_preserve_previous_vintages(store):
    store.insert_raw([raw("MTS_OUTLAYS", "2026-09-30", 584774866340.26, "usd", "2026-09-30")])
    store.insert_raw([raw("MTS_OUTLAYS", "2026-09-30", 584871754305.96, "usd", "2026-10-31")])
    hist = store.raw_history("MTS_OUTLAYS")
    assert [h.raw_value for h in hist] == [584774866340.26, 584871754305.96]
    assert hist[-1].quality_status == "revised"


def test_inv12_missing_is_null_not_zero(store):
    obs, _ = FredClient(fixture_session(fred={"DGS10": [("2026-11-26", ".")]}), "k").fetch("DGS10", "2026-01-01",
                                                                                          "2026-12-01")
    store.insert_raw(obs)
    row = store.conn.execute("SELECT raw_value, normalized_value FROM raw_observations").fetchone()
    assert row["raw_value"] is None and row["normalized_value"] is None
    s = Series("d", "trillions_usd", SeriesKind.FLOW, Frequency.DAILY, [(date(2026, 1, 1), 1.0),
                                                                       (date(2026, 1, 2), None)])
    assert fq.aggregate_flow(s, Frequency.MONTHLY).points[0][1] is None


def test_inv13_original_timestamps_retained(store):
    store.insert_raw([raw("DTS_TGA_CLOSE", "2026-11-27", 951593), raw("MTS_RECEIPTS", "2026-10-31", 3.6e11, "usd",
                                                                       "2026-11-12", freq="monthly")])
    dates = {r["series_id"]: (r["observation_date"], r["vintage_date"]) for r in
             store.conn.execute("SELECT series_id, observation_date, vintage_date FROM raw_observations")}
    assert dates == {"DTS_TGA_CLOSE": ("2026-11-27", "2026-11-27"), "MTS_RECEIPTS": ("2026-10-31", "2026-11-12")}
    # aggregation produces NEW derived series; raw rows are untouched
    s = load_series(store, "DTS_TGA_CLOSE", SeriesKind.STOCK, Frequency.DAILY)
    fq.period_end_stock(s, Frequency.MONTHLY)
    assert store.raw_history("DTS_TGA_CLOSE")[0].observation_date == "2026-11-27"


def test_inv14_quarterly_ratios_use_matching_periods_and_conventions():
    gdp = series("GDP", [28.0, 28.4], freq=Frequency.QUARTERLY, unit="trillions_usd", kind=SeriesKind.FLOW,
                 annualized=True)
    m2 = series("M2", [21.0, 21.3, 21.6, 22.0, 22.0, 22.0], freq=Frequency.MONTHLY, unit="trillions_usd",
                kind=SeriesKind.STOCK)
    lr = liquidity_ratio(gdp, m2)
    assert lr.points[0][1] == pytest.approx(28.0 / 21.3) and lr.points[1][1] == pytest.approx(28.4 / 22.0)
    # annualization conventions must match for a ratio of flows
    inr_actual = series("I", [1.0], freq=Frequency.QUARTERLY, unit="trillions_usd", kind=SeriesKind.FLOW)
    with pytest.raises(ValueError):
        pas(inr_actual, gdp.derive("GDP", gdp.points[:1]))
    # interest burden needs 3 complete months in a quarter for both legs
    i = series("I", [0.1, 0.1, 0.1, 0.1], freq=Frequency.MONTHLY, unit="trillions_usd", kind=SeriesKind.FLOW)
    r = series("R", [0.4, 0.4, 0.4, 0.4], freq=Frequency.MONTHLY, unit="trillions_usd", kind=SeriesKind.FLOW)
    b = interest_burden_quarterly(i, r)
    assert b.points[0][1] == pytest.approx(25.0) and b.points[1][1] is None  # Q2 has only April


def test_inv15_consistent_trillions_before_math():
    a = series("A", [1.0], unit="trillions_usd", kind=SeriesKind.FLOW)
    b = series("B", [1000.0], unit="billions_usd", kind=SeriesKind.FLOW)
    with pytest.raises(UnitError):
        combine(a, b, lambda x, y: x + y, "bad")
    for v, u in ((1e12, "usd"), (1e6, "millions_usd"), (1e3, "billions_usd")):
        assert to_trillions(v, u)[1] == "trillions_usd"
