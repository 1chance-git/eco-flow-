"""BLOCK MICRO-04: Form 4 insider flows, polite SEC client, company-facts pre-cache (both taxonomies), FRED FX / credit series.
Archetypes MSFT / XOM (US-GAAP, 10-K), ASML (US-GAAP in EUR, 20-F), TSM (IFRS in TWD, 20-F) use REAL trimmed SEC payloads."""
import json
from datetime import date
from pathlib import Path

import pytest
import requests

from us_macro_monitor.ingestion import company_precache as cp
from us_macro_monitor.ingestion import sec_form4 as f4
from us_macro_monitor.ingestion.fred_client import FRED_CATALOG, FredClient
from us_macro_monitor.ingestion.sec_client import DEFAULT_UA, SecClient, SecError, user_agent
from us_macro_monitor.normalization.units import unit_from_fred_label

FX = Path(__file__).parent / "fixtures" / "form4"
FRONT = Path(__file__).resolve().parents[1] / "frontend" / "tests" / "fixtures"
TODAY = date(2026, 12, 4)


def xml(name):
    return (FX / name).read_text()


def subs(t):
    return json.loads((FX / f"submissions_{t}.min.json").read_text())


# ---- Form 4 parsing -------------------------------------------------------------------------------------------------------
def parse(name, **kw):
    return f4.parse_form4(xml(name), "0000000001-26-000001", "2026-11-21", 1, **kw)


def test_open_market_purchase_p_is_a_buy_with_value_role_and_filing_link():
    (t,), issuer = parse("p_open_market_buy.xml")
    assert issuer == 1 and (t.code, t.side) == ("P", "buy")
    assert (t.shares, t.price, t.value) == (1000.0, 50.0, 50000.0)
    assert t.insider == "Doe Jane A." and t.role == "Chief Financial Officer"
    assert t.url == "https://www.sec.gov/Archives/edgar/data/1/000000000126000001/0000000001-26-000001-index.htm"


def test_open_market_sale_s_is_a_sell_and_keeps_the_10b5_1_flag():
    (t,), _ = parse("s_open_market_sale_10b5.xml")
    assert (t.code, t.side, t.value, t.plan_10b5_1, t.role) == ("S", "sell", 151250.0, True, "Director")


def test_f_a_m_g_and_derivative_rows_are_ignored():
    assert parse("f_tax_withholding_only.xml")[0] == []                       # F: tax withholding
    assert parse("derivative_only.xml")[0] == []                              # derivative table is never read, even with code S
    mixed, _ = parse("mixed_a_m_s_p.xml")                                       # A grant, M exercise, G gift are dropped
    assert [(t.code, t.shares) for t in mixed] == [("S", 1500.0), ("P", 200.0), ("S", 800.0)]


def test_a_trade_without_a_price_has_no_dollar_value_never_zero():
    trades, _ = parse("sale_without_price.xml")
    assert trades[0].price is None and trades[0].value is None
    s = f4.summarize(trades)
    assert s["insider_sales_12m_usd"] == 7000.0 and s["unpriced_trades"] == 1 and s["open_market_sells"] == 2


def test_two_reporting_owners_are_joined_and_a_foreign_issuer_form_is_skipped_by_issuer_cik():
    (t,), _ = parse("two_owners_buy.xml")
    assert t.insider == "Jointly Owned LLC / Larry Large" and t.role == "10% Owner"
    skipped, issuer = parse("p_open_market_buy.xml", expect_issuer=999)       # a filer reporting as an OWNER in someone else's stock
    assert skipped == [] and issuer == 1


def test_real_msft_form4_f_code_only_is_parsed_without_trades():
    trades, issuer = f4.parse_form4((FX / "real_msft_form4_a.xml").read_text(), "0000789019-26-000240", "2026-12-01", 789019)
    assert issuer == 789019 and trades == []


def test_raw_xml_name_strips_the_xsl_folder():
    assert f4.raw_xml_name("xslF345X06/form4.xml") == "form4.xml"
    assert f4.raw_xml_name("xslF345X05/wk-form4_1795172790.xml") == "wk-form4_1795172790.xml"
    assert f4.raw_xml_name("form4.xml") == "form4.xml"
    assert f4.filing_urls(789019, "0000789019-26-000240", "xslF345X06/form4.xml")[0] == "https://www.sec.gov/Archives/edgar/data/789019/000078901926000240/form4.xml"


# ---- aggregation ----------------------------------------------------------------------------------------------------------
def T(side, value, d, acc="a"):
    return f4.Trade(date=d, insider="X", role="r", side=side, code="P" if side == "buy" else "S", shares=1, price=value, value=value, accession=acc, filing_date=d, url="u")


def test_summary_totals_net_flow_ratio_and_five_most_recent():
    trades = [T("buy", 100, "2026-01-01"), T("buy", 300, "2026-02-01"), T("sell", 1000, "2026-03-01"), T("sell", 500, "2026-04-01"), T("buy", 50, "2026-05-01"),
              T("sell", 10, "2026-06-01"), T("buy", 5, "2026-07-01")]
    s = f4.summarize(trades)
    assert (s["insider_purchases_12m_usd"], s["insider_sales_12m_usd"], s["net_insider_flow_12m_usd"]) == (455, 1510, 455 - 1510)
    assert s["buy_to_sell_ratio"] == pytest.approx(455 / 1510)
    assert [t["date"] for t in s["recent_trades"]] == ["2026-07-01", "2026-06-01", "2026-05-01", "2026-04-01", "2026-03-01"]


def test_ratio_is_null_not_infinity_when_there_were_no_sales_and_empty_is_zero_trades():
    s = f4.summarize([T("buy", 100, "2026-01-01")])
    assert s["buy_to_sell_ratio"] is None and s["insider_sales_12m_usd"] == 0
    e = f4.summarize([])
    assert e["buy_to_sell_ratio"] is None and e["recent_trades"] == [] and e["open_market_buys"] == 0
    json.dumps(f4.summarize([T("buy", 1, "2026-01-01")]), allow_nan=False)


# ---- filing selection + exemption, on the REAL submissions of the four archetypes ------------------------------------------
def test_msft_selects_the_newest_25_form4s_and_says_the_12_months_were_truncated():
    sel = f4.select_form4_filings(subs("MSFT"), TODAY)
    assert len(sel["filings"]) == 25 and sel["truncated"] is True and sel["available_in_window"] > 25 and sel["fpi"] is None
    dates = [f["filing_date"] for f in sel["filings"]]
    assert dates == sorted(dates, reverse=True) and min(dates) >= sel["window_start"]


def test_xom_is_domestic_and_the_window_start_is_twelve_months_back():
    sel = f4.select_form4_filings(subs("XOM"), TODAY)
    assert sel["fpi"] is None and sel["window_start"] == "2025-12-04" and 1 <= len(sel["filings"]) <= 25


@pytest.mark.parametrize("ticker", ["ASML", "TSM"])
def test_foreign_20f_filers_are_exempt_even_though_tsmc_files_form4s_as_an_owner_elsewhere(ticker):
    sel = f4.select_form4_filings(subs(ticker), TODAY)
    assert sel["fpi"] == "20-F"


def test_fpi_rule_needs_20f_and_no_10k():
    assert f4.is_foreign_private_issuer({"20-F", "6-K"}) == "20-F"
    assert f4.is_foreign_private_issuer({"40-F"}) == "40-F"
    assert f4.is_foreign_private_issuer({"20-F", "10-K"}) is None
    assert f4.is_foreign_private_issuer({"10-K", "4"}) is None and f4.is_foreign_private_issuer({"8-K"}) is None


# ---- Form4Client end to end with a fake SEC ----------------------------------------------------------------------------------
class FakeSec:
    def __init__(self, submissions, xml_by_name=None, fail=()):
        self.sub, self.xml, self.fail, self.urls = submissions, xml_by_name or {}, set(fail), []

    def get_json(self, url):
        self.urls.append(url)
        return self.sub

    def get_text(self, url):
        self.urls.append(url)
        if any(f in url for f in self.fail):
            raise SecError("HTTP 503 from " + url)
        return self.xml[url.rsplit("/", 1)[1]]


def synthetic_msft_like():
    rows = [("0000000001-26-000010", "2026-11-21", "xslF345X06/p_open_market_buy.xml"), ("0000000001-26-000009", "2026-11-20", "xslF345X06/s_open_market_sale_10b5.xml"),
            ("0000000001-26-000008", "2026-11-19", "xslF345X06/f_tax_withholding_only.xml"), ("0000000001-26-000007", "2026-11-18", "xslF345X06/mixed_a_m_s_p.xml")]
    sub = {"filings": {"recent": {"form": ["4"] * 4 + ["10-K"], "accessionNumber": [r[0] for r in rows] + ["x"], "filingDate": [r[1] for r in rows] + ["2026-07-01"],
                                  "primaryDocument": [r[2] for r in rows] + ["10k.htm"]}}}
    return sub, {n: xml(n) for n in ("p_open_market_buy.xml", "s_open_market_sale_10b5.xml", "f_tax_withholding_only.xml", "mixed_a_m_s_p.xml")}


def test_form4_client_aggregates_open_market_trades_and_reads_raw_xml_urls():
    sub, files = synthetic_msft_like()
    sec = FakeSec(sub, files)
    out = f4.Form4Client(sec).fetch_company("EXM", 1, TODAY)
    assert out["status"] == "ok" and out["basis"] == "REPORTED"
    assert out["insider_purchases_12m_usd"] == 50000 + 11000 and out["insider_sales_12m_usd"] == 151250 + 93000 + 48800
    assert out["net_insider_flow_12m_usd"] == out["insider_purchases_12m_usd"] - out["insider_sales_12m_usd"]
    assert out["open_market_buys"] == 2 and out["open_market_sells"] == 3
    assert out["window"]["filings_read"] == 4 and out["window"]["truncated"] is False and out["window"]["from"] == "2026-11-18" and out["window"]["to"] == "2026-11-21"
    assert [t["code"] for t in out["recent_trades"]] and all(t["url"].endswith("-index.htm") for t in out["recent_trades"])
    assert sec.urls[0].endswith("/CIK0000000001.json") and all("xslF345" not in u for u in sec.urls[1:])


def test_form4_client_exempts_foreign_20f_filers_without_fetching_any_form4():
    for t in ("ASML", "TSM"):
        sec = FakeSec(subs(t))
        out = f4.Form4Client(sec).fetch_company(t, 1, TODAY)
        assert out["status"] == "exempt" and out["exempt_label"] == "Exempt (Foreign 20-F Filer)" and "insider_purchases_12m_usd" not in out
        assert len(sec.urls) == 1                                                  # only the submissions list was requested


def test_form4_client_ignores_form4s_filed_as_a_reporting_owner_in_another_issuer():
    sub, files = synthetic_msft_like()
    out = f4.Form4Client(FakeSec(sub, files)).fetch_company("EXM", 999, TODAY)      # the company CIK is not the issuer in any of these
    assert out["status"] == "ok" and out["open_market_buys"] == 0 and out["window"]["other_issuer_skipped"] == 4


def test_unreadable_filings_are_listed_as_errors_not_counted_as_zero_trades():
    sub, files = synthetic_msft_like()
    out = f4.Form4Client(FakeSec(sub, files, fail=("p_open_market_buy.xml",))).fetch_company("EXM", 1, TODAY)
    assert len(out["errors"]) == 1 and out["window"]["filings_read"] == 3 and out["window"]["filings_selected"] == 4
    assert out["insider_purchases_12m_usd"] == 11000


def test_no_form4_in_twelve_months_is_reported_as_such():
    sub = {"filings": {"recent": {"form": ["10-K"], "accessionNumber": ["x"], "filingDate": ["2026-01-01"], "primaryDocument": ["a.htm"]}}}
    assert f4.Form4Client(FakeSec(sub)).fetch_company("EXM", 1, TODAY)["status"] == "no_filings"


def test_snapshot_writer_is_fail_soft(tmp_path):
    sub, files = synthetic_msft_like()

    class Boom(FakeSec):
        def get_json(self, url):
            if "CIK0000000002" in url:
                raise SecError("HTTP 503")
            return super().get_json(url)

    rep = f4.write_form4_snapshots(tmp_path, {"EXM": 1, "BAD": 2, "ASML": 1}, Boom(sub, files), TODAY)
    assert rep["written"] == ["EXM", "ASML"] and len(rep["errors"]) == 1
    body = json.loads((tmp_path / "data/company_form4_EXM.json").read_text())
    assert body["status"] == "ok" and body["ticker"] == "EXM"


# ---- SEC client: User-Agent, pacing, 429 / 5xx handling ----------------------------------------------------------------------
class Resp:
    def __init__(self, status, body="{}", headers=None):
        self.status_code, self.text, self.headers = status, body, headers or {}

    def json(self):
        return json.loads(self.text)


class Sess:
    def __init__(self, *resps):
        self.resps, self.calls = list(resps), []

    def get(self, url, headers, timeout):
        self.calls.append((url, headers))
        r = self.resps.pop(0)
        if isinstance(r, Exception):
            raise r
        return r


def client(sess, **kw):
    t = {"now": 0.0, "sleeps": []}
    c = SecClient(sess, clock=lambda: t["now"], sleep=lambda s: (t["sleeps"].append(s), t.__setitem__("now", t["now"] + s)), **kw)
    return c, t


def test_user_agent_default_is_descriptive_and_env_override_wins(monkeypatch):
    monkeypatch.delenv("SEC_USER_AGENT", raising=False)
    assert user_agent() == DEFAULT_UA == "CompanyMicroRadar/1.0 (research@local.app)"
    monkeypatch.setenv("SEC_USER_AGENT", "Jane Doe jane@example.org")
    assert user_agent() == "Jane Doe jane@example.org"
    s = Sess(Resp(200))
    client(s)[0].get_json("https://data.sec.gov/x")
    assert s.calls[0][1]["User-Agent"] == "Jane Doe jane@example.org"


def test_requests_are_paced_below_ten_per_second():
    c, t = client(Sess(*[Resp(200) for _ in range(5)]), min_interval=0.12)
    for _ in range(5):
        c.get_json("u")
    assert t["now"] >= 0.12 * 4 - 1e-9 and all(s >= 0.0 for s in t["sleeps"])


def test_429_honours_retry_after_then_succeeds_and_5xx_backs_off_exponentially():
    c, t = client(Sess(Resp(429, headers={"Retry-After": "7"}), Resp(200, '{"ok":1}')), min_interval=0)
    assert c.get_json("u") == {"ok": 1} and 7.0 in t["sleeps"]
    c2, t2 = client(Sess(Resp(503), Resp(503), Resp(200)), min_interval=0, backoff=1.0)
    c2.get_json("u")
    assert [s for s in t2["sleeps"] if s >= 1.0] == [1.0, 2.0]


def test_404_is_not_retried_and_persistent_failure_raises():
    s = Sess(Resp(404))
    with pytest.raises(SecError) as e:
        client(s, min_interval=0)[0].get_json("u")
    assert e.value.status == 404 and len(s.calls) == 1
    with pytest.raises(SecError, match="after 3 attempts"):
        client(Sess(*[requests.ConnectionError() for _ in range(3)]), min_interval=0, retries=3)[0].get_json("u")


# ---- company-facts pre-cache ------------------------------------------------------------------------------------------------
def test_tag_list_is_shared_with_the_typescript_model_and_covers_both_taxonomies():
    tags = cp.concept_tags()
    assert {"Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "OilAndGasRevenue", "PaymentsToExploreAndDevelopOilAndGasProperties", "ShareBasedCompensation"} <= tags["us-gaap"]
    assert {"Revenue", "RevenueFromContractsWithCustomers", "ProfitLossFromOperatingActivities", "FinanceCosts", "CashFlowsFromUsedInOperatingActivities",
            "PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities", "DividendsPaidClassifiedAsFinancingActivities", "Borrowings",
            "ExpenseFromSharebasedPaymentTransactionsWithEmployees", "NoncurrentPortionOfNoncurrentBondsIssued", "LongtermBorrowings"} <= tags["ifrs-full"]
    assert tags["dei"] == {"EntityCommonStockSharesOutstanding"}


def fact(end, val, form="20-F", start=None):
    return {"start": start, "end": end, "val": val, "accn": "0001-26-000001", "form": form, "filed": "2026-04-01", "fy": 2025, "frame": "CY2025", "extra": 1}


def test_trim_keeps_currency_units_both_taxonomies_annual_forms_and_drops_the_rest():
    payload = {"cik": 5, "entityName": "X", "facts": {
        "ifrs-full": {"Revenue": {"units": {"TWD": [fact("2025-12-31", 3e12, start="2025-01-01"), fact("2005-12-31", 1, start="2005-01-01")], "USD": [fact("2025-12-31", 9e10, start="2025-01-01")],
                                            "USD/shares": [fact("2025-12-31", 1.5)]}},
                      "SomeUnusedTag": {"units": {"TWD": [fact("2025-12-31", 1)]}}},
        "us-gaap": {"Assets": {"units": {"EUR": [fact("2025-12-31", 5, form="20-F"), fact("2025-06-30", 4, form="6-K")]}}},
        "dei": {"EntityCommonStockSharesOutstanding": {"units": {"shares": [fact("2026-02-28", 25.9e9)]}}}}}
    out = cp.trim_company_facts(payload, today=date(2026, 12, 1))
    rev = out["facts"]["ifrs-full"]["Revenue"]["units"]
    assert set(rev) == {"TWD", "USD"} and [r["end"] for r in rev["TWD"]] == ["2025-12-31"]      # 2005 older than 12 years; USD/shares dropped
    assert "SomeUnusedTag" not in out["facts"]["ifrs-full"]
    assert [r["form"] for r in out["facts"]["us-gaap"]["Assets"]["units"]["EUR"]] == ["20-F"]    # 6-K is not a filing the radar reads
    assert set(out["facts"]["ifrs-full"]["Revenue"]["units"]["TWD"][0]) <= {"start", "end", "val", "accn", "form", "filed"}
    assert out["facts"]["dei"]["EntityCommonStockSharesOutstanding"]["units"]["shares"][0]["val"] == 25.9e9
    json.dumps(out, allow_nan=False)


@pytest.mark.parametrize("name,taxonomy,unit,form", [("msft", "us-gaap", "USD", "10-K"), ("xom", "us-gaap", "USD", "10-K"), ("asml", "us-gaap", "EUR", "20-F"), ("tsm", "ifrs-full", "TWD", "20-F")])
def test_precached_archetype_facts_keep_the_right_taxonomy_currency_and_annual_form(name, taxonomy, unit, form):
    d = json.loads((FRONT / f"{name}_companyfacts.min.json").read_text())
    assert taxonomy in d["facts"] and "dei" in d["facts"]
    forms = {r["form"] for t in d["facts"][taxonomy].values() for u, rows in t["units"].items() if u == unit for r in rows}
    assert form in forms
    if name == "asml":
        assert "ifrs-full" not in d["facts"]                                   # ASML tags US-GAAP even though it reports in euros
    if name == "tsm":
        assert "us-gaap" not in d["facts"] and "USD" in d["facts"]["ifrs-full"]["Revenue"]["units"]   # TWD primary + USD convenience translation
    assert len(json.dumps(d)) < 500_000                                         # vs 1-15 MB for the raw SEC payload


def test_precache_writes_trimmed_files_and_is_fail_soft(tmp_path):
    class C:
        def get_json(self, url):
            if url == cp.TICKERS_URL:
                return {"0": {"cik_str": 10, "ticker": "AAA", "title": "A"}, "1": {"cik_str": 11, "ticker": "BBB", "title": "B"}}
            if "CIK0000000011" in url:
                raise SecError("HTTP 503")
            return {"cik": 10, "entityName": "A", "facts": {"ifrs-full": {"Revenue": {"units": {"EUR": [fact("2025-12-31", 1.0, start="2025-01-01")]}}}}}

    rep = cp.precache_company_facts(tmp_path, ["AAA", "BBB", "ZZZ"], C())
    assert rep["written"] == ["AAA"] and {e["step"] for e in rep["errors"]} == {"facts:BBB", "facts:ZZZ"}
    body = json.loads((tmp_path / "data/company_facts_AAA.json").read_text())
    assert body["_trimmed"]["retrieved_at"] and body["facts"]["ifrs-full"]["Revenue"]["units"]["EUR"][0]["val"] == 1.0
    assert list(cp.ARCHETYPES) == ["MSFT", "XOM", "ASML", "TSM"]


# ---- FRED: credit spread and FX series -----------------------------------------------------------------------------------
def test_fred_catalog_has_hy_spread_and_the_seven_fx_series_as_optional_non_dollar_series():
    for sid in ("BAMLH0A0HYM2", "DEXUSEU", "DEXTAUS", "DEXJPUS", "DEXUSUK", "DEXKOUS", "DEXSZUS", "DEXCAUS", "DEXCHUS"):
        spec = FRED_CATALOG[sid]
        assert spec.required is False and spec.frequency == "daily"
    assert FRED_CATALOG["BAMLH0A0HYM2"].native_unit == "percent"
    assert {FRED_CATALOG[s].native_unit for s in ("DEXUSEU", "DEXTAUS", "DEXJPUS", "DEXUSUK", "DEXKOUS", "DEXSZUS", "DEXCAUS", "DEXCHUS")} == {"fx_rate"}


@pytest.mark.parametrize("label", ["U.S. Dollars to One Euro", "Taiwan Dollars to One U.S. Dollar", "Japanese Yen to One U.S. Dollar", "U.S. Dollars to One U.K. Pound Sterling"])
def test_fred_fx_unit_labels_map_to_fx_rate_not_dollars(label):
    assert unit_from_fred_label(label) == "fx_rate"
    assert unit_from_fred_label("Percent") == "percent" and unit_from_fred_label("Millions of U.S. Dollars") == "millions_usd"


def test_fx_series_flow_through_the_adapter_unconverted():
    from us_macro_monitor.fixtures import fixture_session
    obs, info = FredClient(fixture_session(), "k").fetch("DEXTAUS", "2020-01-01", "2026-11-30")
    assert obs and info["native_unit"] == "fx_rate" and "unit_mismatch" not in info
    assert all(o.normalized_unit == "fx_rate" and o.normalized_value == o.raw_value for o in obs if o.raw_value is not None)


# ---- local API: submissions + Form 4 XML pass-through (allow-listed, GET only) ---------------------------------------------------
def test_api_passes_submissions_and_form4_xml_with_the_descriptive_user_agent(monkeypatch):
    from fastapi.testclient import TestClient

    from us_macro_monitor.api import company
    from us_macro_monitor.api.app import app

    company._cache.clear()
    seen = []

    class R:
        def __init__(self, body, ctype):
            self.status_code, self.content, self.headers = 200, body, {"content-type": ctype}

    def fake_get(url, headers, timeout):
        seen.append((url, headers["User-Agent"], headers["Accept"]))
        return R(b"<ownershipDocument/>", "application/xml") if url.endswith(".xml") else R(b'{"filings": {}}', "application/json")

    monkeypatch.delenv("SEC_USER_AGENT", raising=False)
    monkeypatch.setattr(company.requests, "get", fake_get)
    c = TestClient(app)
    assert c.get("/api/v1/company/sec/submissions/CIK0000789019").json() == {"filings": {}}
    r = c.get("/api/v1/company/sec/form4/789019/000078901926000240/form4.xml")
    assert r.status_code == 200 and r.headers["content-type"].startswith("application/xml") and r.text == "<ownershipDocument/>"
    assert seen[0][0] == "https://data.sec.gov/submissions/CIK0000789019.json"
    assert seen[1][0] == "https://www.sec.gov/Archives/edgar/data/789019/000078901926000240/form4.xml"
    assert all(ua == "CompanyMicroRadar/1.0 (research@local.app)" for _, ua, _ in seen) and "xml" in seen[1][2]
    for bad in ("/form4/789019/0000789019/form4.xml", "/form4/789019/000078901926000240/form4.html", "/form4/78901912345/000078901926000240/form4.xml", "/submissions/789019"):
        assert c.get("/api/v1/company/sec" + bad).status_code in (404, 422), bad
    assert c.post("/api/v1/company/sec/submissions/CIK0000789019").status_code == 405
    company._cache.clear()


# ---- successor registrants (XOM: ExxonMobil Holdings Corp 2115436 succeeds Exxon Mobil Corp 34088) --------------------------------
def test_merge_company_facts_unions_registrants_dedupes_and_keeps_the_current_entity_name():
    old = {"cik": 34088, "entityName": "EXXON MOBIL CORP", "facts": {"us-gaap": {"Revenues": {"units": {"USD": [fact("2025-12-31", 5.0, form="10-K", start="2025-01-01")]}}}}}
    new = {"cik": 2115436, "entityName": "ExxonMobil Holdings Corp", "facts": {"us-gaap": {"Revenues": {"units": {"USD": [
        fact("2025-12-31", 5.0, form="10-K", start="2025-01-01"), fact("2026-12-31", 6.0, form="10-K", start="2026-01-01")]}}}, "dei": {}}}
    m = cp.merge_company_facts(new, old)
    rows = m["facts"]["us-gaap"]["Revenues"]["units"]["USD"]
    assert m["entityName"] == "ExxonMobil Holdings Corp" and [r["end"] for r in rows] == ["2025-12-31", "2026-12-31"]    # the duplicate FY2025 fact is dropped
    assert "Revenues" in old["facts"]["us-gaap"] and len(old["facts"]["us-gaap"]["Revenues"]["units"]["USD"]) == 1       # inputs are not mutated
    assert cp.PREDECESSORS == {"XOM": [34088]}


def test_precache_combines_xom_under_both_ciks(tmp_path):
    seen = []

    class C:
        def get_json(self, url):
            seen.append(url)
            if url == cp.TICKERS_URL:
                return {"0": {"cik_str": 2115436, "ticker": "XOM", "title": "ExxonMobil Holdings Corp"}}
            cik = int(url.split("CIK")[1][:10])
            rows = [fact("2025-12-31", 1.0, form="10-K", start="2025-01-01")] if cik == 34088 else []
            return {"cik": cik, "entityName": "X", "facts": {"us-gaap": {"Revenues": {"units": {"USD": rows}}} if rows else {}}}

    rep = cp.precache_company_facts(tmp_path, ["XOM"], C())
    assert rep["ciks"] == {"XOM": [2115436, 34088]} and rep["written"] == ["XOM"]
    body = json.loads((tmp_path / "data/company_facts_XOM.json").read_text())
    assert body["_trimmed"]["combined_ciks"] == [2115436, 34088] and body["facts"]["us-gaap"]["Revenues"]["units"]["USD"][0]["val"] == 1.0


def test_form4_reads_filings_from_both_registrants_and_counts_the_predecessors_issuer_cik():
    s_new = {"filings": {"recent": {"form": ["4"], "accessionNumber": ["0000000002-26-000002"], "filingDate": ["2026-11-30"], "primaryDocument": ["xslF345X06/p_open_market_buy.xml"]}}}
    s_old = {"filings": {"recent": {"form": ["4", "10-K"], "accessionNumber": ["0000000001-26-000001", "k"], "filingDate": ["2026-06-01", "2026-02-01"],
                                    "primaryDocument": ["xslF345X06/s_open_market_sale_10b5.xml", "10k.htm"]}}}

    class Two(FakeSec):
        def get_json(self, url):
            self.urls.append(url)
            return s_new if "CIK0000000002" in url else s_old

    sec = Two({}, {n: xml(n) for n in ("p_open_market_buy.xml", "s_open_market_sale_10b5.xml")})
    out = f4.Form4Client(sec).fetch_company("XOM", [2, 1], TODAY)
    assert out["status"] == "ok" and out["ciks"] == [2, 1] and out["window"]["filings_read"] == 2
    assert out["insider_purchases_12m_usd"] == 50000 and out["insider_sales_12m_usd"] == 151250          # the fixtures' issuer is CIK 1 = the predecessor
    assert any("/data/2/000000000226000002/" in u for u in sec.urls) and any("/data/1/000000000126000001/" in u for u in sec.urls)
    only_new = f4.Form4Client(Two({}, {n: xml(n) for n in ("p_open_market_buy.xml", "s_open_market_sale_10b5.xml")})).fetch_company("XOM", 2, TODAY)
    assert only_new["open_market_buys"] == 0 and only_new["window"]["other_issuer_skipped"] == 1         # without the predecessor the old issuer is "someone else"
