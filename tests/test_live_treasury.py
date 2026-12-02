"""LIVE verification against the real Treasury Fiscal Data API (keyless).

Skipped automatically when the API is unreachable. These are the only tests
that may be reported as live-data verification.
"""
from datetime import date, timedelta

import pytest

from us_macro_monitor.accounting import stock_flow_reconciliation as sfr
from us_macro_monitor.ingestion.http import HttpSession, SourceError
from us_macro_monitor.ingestion.treasury_dts_client import TGA_CLOSE, TreasuryDTSClient
from us_macro_monitor.ingestion.treasury_mts_client import TreasuryMTSClient

pytestmark = pytest.mark.live


@pytest.fixture(scope="module")
def http():
    s = HttpSession(retries=2, timeout=30)
    try:
        s.get_json("https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/dts/"
                   "operating_cash_balance", {"page[size]": 1})
    except SourceError as e:
        pytest.skip(f"Treasury API unreachable: {e}")
    return s


def test_live_dts_units_from_metadata_and_tga_identity(http, store):
    start = (date.today() - timedelta(days=21)).isoformat()
    dts = TreasuryDTSClient(http)
    obs, meta = dts.fetch_operating_cash_balance(start)
    assert meta["units"]["open_today_bal"] == "millions_usd"
    assert all(o.data_origin == "live" for o in obs)
    store.insert_raw(obs)
    res = sfr.reconcile_tga(store)
    ident = [r for r in res if r.check_id == "TGA_DAILY_IDENTITY"]
    assert ident and all(r.status == "validated" for r in ident), [r.to_dict() for r in ident if r.status != "validated"]
    assert all(r.status == "validated" for r in res if r.check_id == "TGA_CONTINUITY")
    assert 0.05 < store.latest_raw(TGA_CLOSE)[-1].normalized_value < 3.0  # TGA in $T, sanity band


def test_live_dts_itemization_and_cross_table(http, store):
    start = (date.today() - timedelta(days=10)).isoformat()
    dts = TreasuryDTSClient(http)
    for f in (dts.fetch_operating_cash_balance, dts.fetch_deposits_withdrawals):
        store.insert_raw(f(start)[0])
    res = sfr.reconcile_dts_itemization(store)
    assert res and all(r.status == "validated" for r in res)


def test_live_mts_units_vintages_and_identities(http, store):
    mts = TreasuryMTSClient(http)
    start = (date.today() - timedelta(days=95)).isoformat()
    obs, meta = mts.fetch_table1(start)
    assert meta["units"]["current_month_gross_outly_amt"] == "usd"
    assert not meta["parse_issues"]
    st = store.insert_raw(obs)
    assert st.inserted > 0
    res = sfr.reconcile_mts(store)
    assert res and all(r.status == "validated" for r in res)
    vintages = {o.vintage_date for o in store.raw_history("MTS_OUTLAYS")}
    assert len(vintages) >= 2  # multiple releases restating months -> revision tracking
