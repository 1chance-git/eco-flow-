"""BLOCK A -- source adapters & metadata discovery (offline, fixture-labeled)."""
import pytest

from tests.helpers import DW_FORMATS, MTS1_FORMATS, OCB_FORMATS, dw_row, ocb_rows, page
from us_macro_monitor.config import FRED_BASE_URL, FRED_SERIES_URL, TREASURY_BASE_URL
from us_macro_monitor.normalization.units import UnitError, unit_from_fred_label
from us_macro_monitor.fixtures import BEA_LAYOUT, fixture_session, synthetic_bea
from us_macro_monitor.ingestion.bea_nipa_client import (SEMANTIC_LINES, BEANipaClient, ResolutionError, TableLines,
                                                        resolve_line)
from us_macro_monitor.ingestion.fred_client import FRED_CATALOG, FredClient
from us_macro_monitor.ingestion.http import FixtureSession
from us_macro_monitor.ingestion.treasury_base import TreasurySchemaError
from us_macro_monitor.ingestion.treasury_dts_client import (TGA_CLOSE, TGA_DEPOSITS, TGA_OPEN, TGA_WITHDRAWALS,
                                                            TreasuryDTSClient)
from us_macro_monitor.ingestion.treasury_mts_client import TreasuryMTSClient
from us_macro_monitor.normalization.units import UnitError


# ---- FRED -------------------------------------------------------------------
def test_fred_catalog_covers_required_series():
    required = {"GDP", "M2SL", "M2V", "WALCL", "FEDFUNDS", "DGS10", "DGS2", "TOTBKCR", "CMDEBT", "BCNSDODNS",
                "TCMDO", "TCMDODNS", "CPIAUCSL", "PCEPI"}
    assert required <= {k for k, v in FRED_CATALOG.items() if v.required}
    assert FRED_CATALOG["GDP"].annualized and FRED_CATALOG["GDP"].seasonal_adjustment == "SAAR"


def test_fred_parse_units_missing_and_origin():
    sess = fixture_session(fred={"GDP": [("2024-01-01", "28000.5"), ("2024-04-01", ".")],
                                 "WALCL": [("2024-01-03", "7700000")], "M2V": [("2024-01-01", "1.37")]})
    c = FredClient(sess, "k")
    gdp, _ = c.fetch("GDP", "2020-01-01", "2025-01-01")
    assert gdp[0].normalized_value == pytest.approx(28.0005) and gdp[0].transformation == "divide_by_1000"
    assert gdp[1].raw_value is None and gdp[1].normalized_value is None and gdp[1].is_missing
    assert gdp[1].quality_status == "missing"
    assert all(o.data_origin == "fixture" for o in gdp)
    walcl, _ = c.fetch("WALCL", "2020-01-01", "2025-01-01")
    assert walcl[0].normalized_value == pytest.approx(7.7)
    m2v, _ = c.fetch("M2V", "2020-01-01", "2025-01-01")
    assert m2v[0].normalized_unit == "ratio" and m2v[0].normalized_value == 1.37
    # metadata is fetched first, then observations with the required params
    assert sess.calls[0][0] == FRED_SERIES_URL
    url, params = next(c for c in sess.calls if c[0] == FRED_BASE_URL)
    assert {"series_id", "api_key", "file_type", "observation_start", "observation_end"} <= set(params)
    assert params["file_type"] == "json"


def test_fred_units_come_from_series_metadata_not_catalog():
    # Live FRED publishes WRESBAL/CMDEBT/BCNSDODNS in MILLIONS. If metadata disagrees with
    # the catalog, metadata wins and the mismatch is reported -- never a silent 1000x error.
    def resolver(url, params):
        if url == FRED_SERIES_URL:
            return {"seriess": [{"id": "GDP", "title": "Gross Domestic Product",
                                 "units": "Millions of U.S. Dollars", "seasonal_adjustment_short": "SAAR"}]}
        return {"observations": [{"date": "2024-01-01", "value": "28000500", "realtime_start": "2024-02-01"}]}
    obs, info = FredClient(FixtureSession(resolver), "k").fetch("GDP", "2020-01-01", "2025-01-01")
    assert obs[0].native_unit == "millions_usd" and obs[0].normalized_value == pytest.approx(28.0005)
    assert info["unit_mismatch"] == {"catalog": "billions_usd", "fred_metadata": "millions_usd",
                                     "resolution": "fred_metadata_used"}


def test_fred_catalog_units_match_live_metadata_labels():
    assert FRED_CATALOG["WRESBAL"].native_unit == "millions_usd"
    assert FRED_CATALOG["CMDEBT"].native_unit == "millions_usd"
    assert FRED_CATALOG["BCNSDODNS"].native_unit == "millions_usd"
    assert FRED_CATALOG["TCMDO"].native_unit == "millions_usd"
    assert FRED_CATALOG["TCMDODNS"].native_unit == "millions_usd"
    assert FRED_CATALOG["CMDEBT"].description.startswith("household_debt")
    assert unit_from_fred_label("Billions of US Dollars") == "billions_usd"
    assert unit_from_fred_label("Millions of U.S. Dollars") == "millions_usd"
    assert unit_from_fred_label("Index 1982-1984=100") == "index"
    with pytest.raises(UnitError):
        unit_from_fred_label("Thousands of Persons")


# ---- Treasury DTS -----------------------------------------------------------
def _dts_session(pages_by_endpoint):
    def resolver(url, params):
        ep = url.replace(TREASURY_BASE_URL, "")
        pages = pages_by_endpoint[ep]
        return pages[params["page[number]"] - 1]
    return FixtureSession(resolver)


def test_dts_operating_cash_balance_closing_quirk_and_units():
    rows = ocb_rows("2026-11-30", 965602, 273789, 207628, 1031763)
    c = TreasuryDTSClient(_dts_session({"/v1/accounting/dts/operating_cash_balance": [page(rows, OCB_FORMATS)]}))
    obs, meta = c.fetch_operating_cash_balance("2026-11-30")
    by = {o.series_id: o for o in obs}
    assert meta["units"]["open_today_bal"] == "millions_usd"
    assert by[TGA_CLOSE].raw_value == 1031763 and by[TGA_CLOSE].source_field == "open_today_bal"
    assert by[TGA_CLOSE].normalized_value == pytest.approx(1.031763)
    assert by[TGA_OPEN].normalized_value + by[TGA_DEPOSITS].normalized_value - by[TGA_WITHDRAWALS].normalized_value \
        == pytest.approx(by[TGA_CLOSE].normalized_value)


def test_dts_legacy_layout():
    rows = [{"record_date": "2022-04-15", "account_type": "Treasury General Account (TGA)",
             "open_today_bal": "602292", "close_today_bal": "578473"}]
    c = TreasuryDTSClient(_dts_session({"/v1/accounting/dts/operating_cash_balance": [page(rows, OCB_FORMATS)]}))
    obs, _ = c.fetch_operating_cash_balance("2022-04-15")
    assert {o.series_id: o.raw_value for o in obs} == {TGA_OPEN: 602292, TGA_CLOSE: 578473}


def test_treasury_pagination_and_unit_validation():
    p1 = page([dw_row("2026-11-02", "Deposits", "Taxes - Corporate Income", 5, 5, 9)], DW_FORMATS, total_pages=2)
    p2 = page([dw_row("2026-11-03", "Deposits", "Taxes - Corporate Income", 7, 12, 16)], DW_FORMATS, total_pages=2)
    c = TreasuryDTSClient(_dts_session({"/v1/accounting/dts/deposits_withdrawals_operating_cash": [p1, p2]}))
    obs, meta = c.fetch_deposits_withdrawals("2026-11-01")
    assert meta["record_count"] == 2 and len(obs) == 2
    bad = dict(DW_FORMATS, transaction_today_amt="$1,000")
    p2b = page(p2["data"], bad, total_pages=2)
    c2 = TreasuryDTSClient(_dts_session({"/v1/accounting/dts/deposits_withdrawals_operating_cash": [p1, p2b]}))
    with pytest.raises(TreasurySchemaError):
        c2.fetch_deposits_withdrawals("2026-11-01")
    weird = dict(DW_FORMATS, transaction_today_amt="$1,000,000,000,000,000")
    c3 = TreasuryDTSClient(_dts_session({"/v1/accounting/dts/deposits_withdrawals_operating_cash":
                                         [page(p1["data"], weird)]}))
    with pytest.raises(UnitError):
        c3.fetch_deposits_withdrawals("2026-11-01")


def test_dts_missing_field_in_metadata_fails():
    fm = {k: v for k, v in DW_FORMATS.items() if k != "transaction_mtd_amt"}
    c = TreasuryDTSClient(_dts_session({"/v1/accounting/dts/deposits_withdrawals_operating_cash": [page([], fm)]}))
    with pytest.raises(TreasurySchemaError):
        c.fetch_deposits_withdrawals("2026-11-01")


# ---- Treasury MTS -----------------------------------------------------------
def _mts_rows():
    v = "2026-10-31"
    return [
        {"record_date": v, "classification_id": "A", "parent_id": "null", "classification_desc": "FY 2026",
         "record_type_cd": "SL", "current_month_gross_rcpt_amt": "null", "current_month_gross_outly_amt": "null",
         "current_month_dfct_sur_amt": "null"},
        {"record_date": v, "classification_id": "A1", "parent_id": "A", "classification_desc": "October",
         "record_type_cd": "MTH", "current_month_gross_rcpt_amt": "404371348973.70",
         "current_month_gross_outly_amt": "688704092972.07", "current_month_dfct_sur_amt": "284332743998.37"},
        {"record_date": v, "classification_id": "A2", "parent_id": "A", "classification_desc": "Year-to-Date",
         "record_type_cd": "SL", "current_month_gross_rcpt_amt": "404371348973.70",
         "current_month_gross_outly_amt": "688704092972.07", "current_month_dfct_sur_amt": "284332743998.37"},
        {"record_date": v, "classification_id": "B", "parent_id": "null", "classification_desc": "FY 2027",
         "record_type_cd": "SL", "current_month_gross_rcpt_amt": "null", "current_month_gross_outly_amt": "null",
         "current_month_dfct_sur_amt": "null"},
        {"record_date": v, "classification_id": "B1", "parent_id": "B", "classification_desc": "October",
         "record_type_cd": "MTH", "current_month_gross_rcpt_amt": "368940118602.77",
         "current_month_gross_outly_amt": "773003666480.36", "current_month_dfct_sur_amt": "404063547877.59"},
    ]


def test_mts_fiscal_month_mapping_and_ytd_separation():
    c = TreasuryMTSClient(_dts_session({"/v1/accounting/mts/mts_table_1": [page(_mts_rows(), MTS1_FORMATS)]}))
    obs, meta = c.fetch_table1("2026-10-01")
    assert meta["units"]["current_month_gross_outly_amt"] == "usd"
    monthly = {(o.series_id, o.observation_date): o for o in obs if o.native_frequency == "monthly"}
    assert monthly[("MTS_OUTLAYS", "2025-10-31")].raw_value == pytest.approx(688704092972.07)  # FY2026 October
    assert monthly[("MTS_OUTLAYS", "2026-10-31")].raw_value == pytest.approx(773003666480.36)  # FY2027 October
    assert monthly[("MTS_OUTLAYS", "2026-10-31")].normalized_value == pytest.approx(0.77300366648036)
    assert all(o.vintage_date == "2026-10-31" for o in obs)
    ytd = [o for o in obs if o.native_frequency == "cumulative"]
    assert ytd and all("_FYTD_FY" in o.series_id and "cumulative_crosscheck_only" in o.transformation for o in ytd)


# ---- BEA ----------------------------------------------------------------------
def test_bea_dynamic_resolution_and_fallback():
    c = BEANipaClient(fixture_session(fred={}), "k")
    obs, meta = c.fetch("2026-12-01")
    keys = {r["key"]: r for r in meta["resolved_lines"]}
    assert keys["nonresidential_structures"]["line_number"] == "10"  # not residential 'Structures'
    assert keys["research_development"]["table"] == "T50305"
    assert all(r["discovery_method"] == "GetData:LineNumber/LineDescription" for r in keys.values())
    gdp = [o for o in obs if o.series_id == "BEA:gdp"]
    assert gdp[0].native_unit == "millions_usd" and gdp[0].seasonal_adjustment == "SAAR"
    assert gdp[0].normalized_value == pytest.approx(gdp[0].raw_value / 1e6)
    assert gdp[0].observation_date.endswith("-01")


def test_bea_line_numbers_not_hardcoded():
    # Shift every line number: resolution must follow descriptions, not numbers.
    layout = synthetic_bea()
    shifted = {t: [dict(r, LineNumber=str(int(r["LineNumber"]) + 100)) for r in rows] for t, rows in layout.items()}
    c = BEANipaClient(fixture_session(fred={}, bea=shifted), "k")
    _, meta = c.fetch("2026-12-01")
    keys = {r["key"]: r["line_number"] for r in meta["resolved_lines"]}
    assert keys["equipment_investment"] == "111"


def test_bea_ambiguous_line_raises():
    spec = next(s for s in SEMANTIC_LINES if s.key == "gdp")
    tl = TableLines("T10105", [("1", "Gross domestic product"), ("2", "Gross domestic product")], "test")
    with pytest.raises(ResolutionError):
        resolve_line(spec, tl, "2026-12-01")
    with pytest.raises(ResolutionError):
        resolve_line(spec, TableLines("T10105", [("1", "Something else")], "t"), "x")


def test_bea_t11200_resolves_to_economic_basis_block():
    # Live T11200 repeats 'Corporate profits with IVA and CCAdj' (13, 41) and 'Net dividends'
    # (16, 46) across the economic and book blocks. All four profit keys must resolve to the
    # ECONOMIC basis block (13-17), never mixing bases.
    lines = [(ln, d) for ln, d, _ in BEA_LAYOUT["T11200"]]
    tl = TableLines("T11200", lines, "test")
    got = {s.key: resolve_line(s, tl, "x") for s in SEMANTIC_LINES if s.table == "T11200"}
    assert {k: r.line_number for k, r in got.items()} == {
        "corporate_profits_pretax": "13", "corporate_profits_aftertax": "15",
        "corporate_dividends_paid": "16", "undistributed_profits": "17"}
    assert got["corporate_profits_aftertax"].description == "Profits after tax with IVA and CCAdj"
    assert got["undistributed_profits"].description == "Undistributed profits with IVA and CCAdj"
    assert all("without" not in r.description for r in got.values())


def test_bea_layout_has_rd_inside_ipp():
    descs = [d for _, d, _ in BEA_LAYOUT["T50305"]]
    assert descs.index("Research and development") > descs.index("Intellectual property products")
