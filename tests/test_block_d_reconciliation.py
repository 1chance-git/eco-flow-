"""BLOCK D -- Treasury cash-flow reconciliation."""
import pytest

from tests.helpers import raw
from us_macro_monitor.accounting import stock_flow_reconciliation as sfr
from us_macro_monitor.ingestion.treasury_dts_client import TGA_CLOSE, TGA_DEPOSITS, TGA_OPEN, TGA_WITHDRAWALS


def _tga_day(store, d, o, dep, w, c):
    store.insert_raw([raw(TGA_OPEN, d, o), raw(TGA_DEPOSITS, d, dep, ), raw(TGA_WITHDRAWALS, d, w),
                      raw(TGA_CLOSE, d, c)])


def test_tga_identity_passes_and_fails(store):
    _tga_day(store, "2026-11-27", 951593, 100000, 86000, 965593)        # 951593+100000-86000 = 965593
    _tga_day(store, "2026-11-30", 965593, 273789, 207628, 1031763)      # off by 9 ($9M)
    res = {(r.check_id, r.observation_date): r for r in sfr.reconcile_tga(store)}
    assert res[("TGA_DAILY_IDENTITY", "2026-11-27")].status == "validated"
    bad = res[("TGA_DAILY_IDENTITY", "2026-11-30")]
    assert bad.status == "reconciliation_failed" and bad.residual == pytest.approx(9e-6)
    assert res[("TGA_CONTINUITY", "2026-11-30")].residual == pytest.approx(0.0)


def test_adjustments_enter_identity(store):
    _tga_day(store, "2026-11-30", 100, 10, 5, 110)
    r = sfr.reconcile_tga(store, adjustments={"2026-11-30": 5e-6})[0]
    assert r.status == "validated" and r.residual == pytest.approx(0)


def test_missing_input_awaits_not_zero(store):
    store.insert_raw([raw(TGA_OPEN, "2026-11-30", 100), raw(TGA_CLOSE, "2026-11-30", 110),
                      raw(TGA_DEPOSITS, "2026-11-30", None), raw(TGA_WITHDRAWALS, "2026-11-30", 5)])
    r = sfr.reconcile_tga(store)[0]
    assert r.residual is None and r.status == "awaiting_data"


def test_mtd_crosscheck_uses_last_not_sum(store):
    # today: 10, 20, 30 ; MTD: 10, 30, 60.  SUM(MTD)=100 would be wrong; LAST(MTD)=60.
    for d, t, m in (("2026-11-02", 10, 10), ("2026-11-03", 20, 30), ("2026-11-04", 30, 60)):
        store.insert_raw([raw("DTS_DW_TOTAL_DEP", d, t), raw("DTS_DW_TOTAL_DEP_MTD", d, m)])
    res = [r for r in sfr.reconcile_mtd(store) if r.check_id == "DTS_MTD_CROSSCHECK_DEP"]
    assert len(res) == 1 and res[0].residual == pytest.approx(0) and res[0].detail["last_mtd"] == pytest.approx(6e-5)


def test_mtd_daily_delta_localizes_restatement(store):
    for d, t, m in (("2026-11-02", 10, 10), ("2026-11-03", 20, 29)):
        store.insert_raw([raw("DTS_DW_TOTAL_DEP", d, t), raw("DTS_DW_TOTAL_DEP_MTD", d, m)])
    deltas = [r for r in sfr.reconcile_mtd(store) if r.check_id == "DTS_MTD_DAILY_DELTA_DEP"]
    assert deltas[0].observation_date == "2026-11-03" and deltas[0].residual == pytest.approx(-1e-6)


def test_mts_deficit_identity_and_fytd(store):
    v = "2026-10-31"
    store.insert_raw([raw("MTS_RECEIPTS", "2026-10-31", 3.0e11, "usd", v), raw("MTS_OUTLAYS", "2026-10-31", 5.0e11, "usd", v),
                      raw("MTS_DEFICIT", "2026-10-31", 2.0e11, "usd", v),
                      raw("MTS_RECEIPTS_FYTD_FY2027", v, 3.0e11, "usd", v),
                      raw("MTS_OUTLAYS_FYTD_FY2027", v, 5.0e11, "usd", v),
                      raw("MTS_DEFICIT_FYTD_FY2027", v, 2.0e11, "usd", v)])
    res = sfr.reconcile_mts(store)
    ids = {r.check_id: r for r in res}
    assert ids["MTS_DEFICIT_IDENTITY"].status == "validated"
    assert ids["MTS_FYTD_CROSSCHECK_MTS_OUTLAYS"].status == "validated"


def test_financing_identity_residual_is_persisted_as_explained(store):
    # Oct close 800, Nov close 900; Nov net issuance 150; deficit 0.1T -> other = 0.1 - 0.15 + 0.1
    store.insert_raw([raw(TGA_CLOSE, "2026-10-30", 800000), raw(TGA_CLOSE, "2026-11-30", 900000),
                      raw(sfr.DEBT_ISSUES, "2026-11-30", 200000), raw(sfr.DEBT_REDEMPTIONS, "2026-11-30", 50000),
                      raw("MTS_DEFICIT", "2026-11-30", 1.0e11, "usd", "2026-12-10")])
    r = sfr.monthly_financing_identity(store)[0]
    assert r.residual == pytest.approx(0.1 - 0.15 + 0.1) and r.status == "provisional"
