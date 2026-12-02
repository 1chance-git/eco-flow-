"""BLOCK E -- five-sector stock-flow accounting engine."""
import pytest

from tests.helpers import raw
from us_macro_monitor.accounting.sector_balance_sheets import (SectorBalanceSheet, build_balance_sheets,
                                                               instrument_conservation)
from us_macro_monitor.accounting.transaction_flows import (DEPOSIT_RULES, WITHDRAWAL_RULES, Ledger, LedgerError,
                                                           build_dts_transactions, classify,
                                                           treasury_cash_stock_flow)
from us_macro_monitor.ingestion.treasury_dts_client import TGA_CLOSE, TGA_DEPOSITS, TGA_OPEN, TGA_WITHDRAWALS
from us_macro_monitor.models import UNALLOCATED, SectorTransaction


def tx(i, payer="us_treasury", receiver="federal_reserve", amt=0.025, unit="trillions"):
    return SectorTransaction(f"t{i}", "2026-11-30", "bank_reserves", payer, receiver, amt, "USD", unit, "financial",
                             "TEST", False, "unallocated")


def test_double_entry_conserves():
    led = Ledger()
    led.post(tx(1))
    led.post(tx(2, "federal_reserve", "commercial_banks", 0.01))
    assert all(r.status == "validated" for r in led.conservation_residuals())


def test_single_sided_entry_detected():
    led = Ledger()
    led.post(tx(1))
    led.post_raw_single_sided("us_treasury", "bank_reserves", "2026-11-30", 0.5)
    r = led.conservation_residuals()[0]
    assert r.status == "reconciliation_failed" and r.residual == pytest.approx(0.5)


@pytest.mark.parametrize("bad", [dict(payer="mars"), dict(receiver="us_treasury"), dict(unit="billions"),
                                 dict(amt=None)])
def test_ledger_rejects_invalid(bad):
    with pytest.raises(LedgerError):
        Ledger().post(tx(1, **bad))


def test_duplicate_transaction_rejected():
    led = Ledger()
    led.post(tx(1))
    with pytest.raises(LedgerError):
        led.post(tx(1))


def test_classification_rules():
    assert classify("PUBLIC_DEBT_CASH_ISSUES_TABLE_IIIB", DEPOSIT_RULES).counterparty == UNALLOCATED
    fed = classify("FEDERAL_RESERVE_EARNINGS", DEPOSIT_RULES)
    assert fed.counterparty == "federal_reserve" and fed.verified
    corp = classify("TAXES_CORPORATE_INCOME", DEPOSIT_RULES)
    assert corp.counterparty == "households_nonfinancial_firms" and not corp.verified
    assert corp.subledger == "nonfinancial_firms"
    assert classify("DEPT_OF_AGRICULTURE_USDA_MISC", DEPOSIT_RULES).counterparty == UNALLOCATED
    assert classify("INTEREST_ON_TREASURY_SECURITIES", WITHDRAWAL_RULES).counterparty == UNALLOCATED


def test_dts_ledger_reconciles_with_tga_and_books_discrepancy(store):
    d = "2026-11-30"
    store.insert_raw([raw(TGA_OPEN, d, 1000), raw(TGA_DEPOSITS, d, 301), raw(TGA_WITHDRAWALS, d, 100),
                      raw(TGA_CLOSE, d, 1201),
                      raw("DTS_DEP:TAXES_CORPORATE_INCOME", d, 100), raw("DTS_DEP:PUBLIC_DEBT_CASH_ISSUES_TABLE_IIIB",
                                                                         d, 200),
                      raw("DTS_WDL:INTEREST_ON_TREASURY_SECURITIES", d, 100)])
    led = Ledger()
    stats = build_dts_transactions(store, led)
    assert stats["discrepancy_entries"] == 1  # 301 official vs 300 itemized
    disc = [t for t in led.transactions if t.transaction_type == "statistical_discrepancy"][0]
    assert disc.payer_sector == "residual_sector" and disc.amount == pytest.approx(1e-6)
    sfc = treasury_cash_stock_flow(store, led)
    assert sfc[0].status == "validated" and sfc[0].residual == pytest.approx(0, abs=1e-12)
    assert all(r.status == "validated" for r in led.conservation_residuals())
    unalloc = [t for t in led.transactions if t.reconciliation_status == "unallocated"]
    assert {t.source_reference for t in unalloc} == {"DTS_DEP:PUBLIC_DEBT_CASH_ISSUES_TABLE_IIIB",
                                                     "DTS_WDL:INTEREST_ON_TREASURY_SECURITIES"}


def test_balance_sheets_balance_and_instruments_conserve():
    sheets = build_balance_sheets("2026-11-25", tga=0.9, walcl=6.6, reserves=3.0, rrp=0.1, federal_debt=38.0,
                                  bank_credit=18.0, corporate_debt=14.0, household_debt=20.0)
    by = {s.sector: s for s in sheets}
    for name in ("federal_reserve", "us_treasury", "commercial_banks", "households_nonfinancial_firms"):
        r = by[name].check("fixture")
        assert r.status == "validated", name
        assert by[name].imbalance() == pytest.approx(0.0, abs=1e-12)  # signed: A - L - E = 0
    assert by["foreign_sector"].check("fixture").status == "awaiting_data"
    assert all(r.status == "validated" for r in instrument_conservation(sheets, "fixture"))
    tga_fed = [p for p in by["federal_reserve"].positions if p.instrument == "treasury_general_account"][0]
    assert tga_fed.counterparty_verified and tga_fed.amount == pytest.approx(-0.9)


def test_fed_assets_not_equated_with_reserves():
    sheets = build_balance_sheets("2026-11-25", tga=0.9, walcl=6.6, reserves=3.0)
    fed = [s for s in sheets if s.sector == "federal_reserve"][0]
    inst = {p.instrument: p.amount for p in fed.positions}
    assert inst["fed_total_assets"] == pytest.approx(6.6) and inst["bank_reserves"] == pytest.approx(-3.0)


def test_unbalanced_sheet_detected_without_plug():
    s = SectorBalanceSheet("commercial_banks", "2026-11-25")
    s.add("loans", "asset", 10.0, "t")
    s.add("deposits", "liability", 9.0, "t")
    assert s.check("fixture").status == "reconciliation_failed"


def test_missing_core_input_never_reported_balanced():
    sheets = build_balance_sheets("2026-11-25", tga=0.9, walcl=None)
    fed = [s for s in sheets if s.sector == "federal_reserve"][0]
    assert fed.check("live").status == "awaiting_data"


# ---- Balance-sheet staleness measured from period END; quarter-end alignment ----------
from datetime import date as _date  # noqa: E402

from us_macro_monitor.models import Frequency, SeriesKind  # noqa: E402
from us_macro_monitor.normalization.observation_dates import period_end_date  # noqa: E402
from us_macro_monitor.normalization.series import Series  # noqa: E402
from us_macro_monitor.pipeline import BALANCE_SHEET_STALENESS_DAYS, build_snapshot  # noqa: E402


def _s(sid, freq, pts):
    return Series(sid, "trillions_usd", SeriesKind.STOCK, freq, [(_date.fromisoformat(d), v) for d, v in pts])


def test_period_end_date():
    assert period_end_date(_date(2026, 4, 1), Frequency.QUARTERLY) == _date(2026, 6, 30)
    assert period_end_date(_date(2026, 10, 1), "quarterly") == _date(2026, 12, 31)
    assert period_end_date(_date(2026, 2, 1), Frequency.MONTHLY) == _date(2026, 2, 28)
    assert period_end_date(_date(2026, 11, 25), Frequency.WEEKLY) == _date(2026, 11, 25)


def test_quarterly_stock_selected_by_period_end_no_lookahead():
    q = _s("CMDEBT", Frequency.QUARTERLY, [("2026-01-01", 20.0), ("2026-04-01", 21.0)])
    # 2026Q2 level (stamped 04-01) is measured 06-30: not visible mid-quarter
    assert q.last_period_end_on_or_before(_date(2026, 5, 15)) == (_date(2026, 1, 1), _date(2026, 3, 31), 20.0)
    assert q.last_period_end_on_or_before(_date(2026, 6, 30))[2] == 21.0
    # age measured from period end: 2026-11-30 - 2026-06-30 = 153 days (not 243)
    _, pe, _ = q.last_period_end_on_or_before(_date(2026, 11, 30))
    assert (_date(2026, 11, 30) - pe).days == 153


def _live_like_inputs():
    return {TGA_CLOSE: _s(TGA_CLOSE, Frequency.DAILY, [("2026-06-30", 0.9), ("2026-11-30", 1.03)]),
            "WALCL": _s("WALCL", Frequency.WEEKLY, [("2026-06-24", 6.7), ("2026-11-25", 6.73)]),
            "WRESBAL": _s("WRESBAL", Frequency.WEEKLY, [("2026-06-24", 3.1), ("2026-11-25", 2.96)]),
            "RRPONTSYD": _s("RRPONTSYD", Frequency.DAILY, [("2026-06-30", 0.1), ("2026-11-30", 0.0006)]),
            "TOTBKCR": _s("TOTBKCR", Frequency.WEEKLY, [("2026-06-24", 18.9), ("2026-11-18", 19.4)]),
            "GFDEBTN": _s("GFDEBTN", Frequency.QUARTERLY, [("2026-04-01", 38.0)]),
            "BCNSDODNS": _s("BCNSDODNS", Frequency.QUARTERLY, [("2026-04-01", 14.0)]),
            "CMDEBT": _s("CMDEBT", Frequency.QUARTERLY, [("2026-04-01", 21.4)])}


def test_snapshots_populate_treasury_banks_households():
    assert BALANCE_SHEET_STALENESS_DAYS["TOTBKCR"] == 15
    for asof in (_date(2026, 6, 30), _date(2026, 11, 30)):
        snap = build_snapshot(_live_like_inputs(), asof, "fixture")
        for sector in ("us_treasury", "commercial_banks", "households_nonfinancial_firms", "federal_reserve"):
            assert snap["sheets"][sector]["missing_inputs"] == [], (asof, sector)
        assert all(i["status"] == "used" for i in snap["inputs"].values())
        assert all(r.status != "reconciliation_failed" for r in snap["_residuals"])
    q = build_snapshot(_live_like_inputs(), _date(2026, 6, 30), "fixture")
    assert q["inputs"]["CMDEBT"]["age_days"] == 0 and q["inputs"]["TOTBKCR"]["age_days"] == 6
    latest = build_snapshot(_live_like_inputs(), _date(2026, 11, 30), "fixture")
    assert latest["inputs"]["TOTBKCR"]["age_days"] == 12  # excluded under the old 10-day window
    assert latest["inputs"]["GFDEBTN"]["age_days"] == 153
    # Treasury: cash 1.03 vs debt 38.0 -> NEGATIVE net financial position (sign preserved)
    assert latest["sheets"]["us_treasury"]["net_financial_position"] == pytest.approx(1.03 - 38.0)


def test_stale_input_is_excluded_not_used():
    inp = _live_like_inputs()
    inp["TOTBKCR"] = _s("TOTBKCR", Frequency.WEEKLY, [("2026-11-04", 19.4)])  # 26 days old
    snap = build_snapshot(inp, _date(2026, 11, 30), "fixture")
    assert snap["inputs"]["TOTBKCR"]["status"] == "stale_excluded"
    assert "bank_credit" in snap["sheets"]["commercial_banks"]["missing_inputs"]
