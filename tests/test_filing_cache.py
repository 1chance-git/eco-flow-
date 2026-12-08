"""BLOCK MICRO-09: persistent cache + publish step + the 400-company watchlist. No network."""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path

from tests.test_filing_sections import MSFT, FakeClient, subs_of
from us_macro_monitor.ingestion import filing_cache as fc
from us_macro_monitor.ingestion import filing_watchlist as W
from us_macro_monitor.ingestion import sec_filing_sections as S

NOW = datetime(2026, 12, 8, tzinfo=timezone.utc)
TABLE = {"0": {"cik_str": 9, "ticker": "MSFT", "title": "Microsoft Corp"}, "1": {"cik_str": 10, "ticker": "TSM", "title": "TSMC"}, "2": {"cik_str": 11, "ticker": "NOF", "title": "No Annual Co"},
         "3": {"cik_str": 12, "ticker": "BAD", "title": "Unreadable Co"}}
URL = "https://www.sec.gov/Archives/edgar/data/9/{acc}/msft.htm"


def client(acc: str = "000000000926000001", dash: str = "0000000009-26-000001") -> FakeClient:
    subs = {9: subs_of([("10-K", "2026-07-29", dash, "msft.htm")], "Microsoft Corp"),
            10: subs_of([("20-F", "2026-04-16", "0000000010-26-000002", "tsm.htm")], "TSMC"),
            11: subs_of([("8-K", "2026-01-01", "x", "x.htm")], "No Annual Co"),
            12: subs_of([("10-K", "2026-02-02", "0000000012-26-000003", "bad.htm")], "Unreadable Co")}
    pages = {URL.format(acc=acc): MSFT.encode(), "https://www.sec.gov/Archives/edgar/data/10/000000001026000002/tsm.htm": MSFT.replace("ITEM 1. BUSINESS", "ITEM 1. BUSINESS").encode()}
    return FakeClient(subs, pages, TABLE)


def test_sic_code_and_description_are_recorded_from_the_submissions_json_and_published(tmp_path: Path):
    c = client()
    c.subs[9] = {**c.subs[9], "sic": "7372", "sicDescription": "Services-Prepackaged Software"}
    fc.refresh_filing_cache(tmp_path / "cache", ["MSFT"], c, now=NOW)
    body = json.loads((tmp_path / "cache" / "MSFT.json").read_text())
    assert body["sic"] == "7372" and body["sic_description"] == "Services-Prepackaged Software"
    idx = fc.publish(tmp_path / "cache", tmp_path / "site", ["MSFT"], now=NOW)
    assert idx["tickers"]["MSFT"]["sic"] == "7372" and idx["tickers"]["MSFT"]["sicDescription"] == "Services-Prepackaged Software"


def doc_fetches(c: FakeClient) -> int:
    return sum(1 for u in c.urls if u.endswith(".htm"))


def test_refresh_parses_new_filings_then_skips_unchanged_ones(tmp_path: Path):
    c = client()
    r1 = fc.refresh_filing_cache(tmp_path, ["MSFT"], c, now=NOW)
    assert r1["parsed"] == ["MSFT"] and r1["unchanged"] == [] and doc_fetches(c) == 1
    saved = json.loads((tmp_path / "MSFT.json").read_text())
    assert saved["status"] == "ok" and saved["parser"] == S.PARSER_VERSION and saved["filing"]["accession"] == "0000000009-26-000001"
    r2 = fc.refresh_filing_cache(tmp_path, ["MSFT"], c, now=NOW)
    assert r2["unchanged"] == ["MSFT"] and r2["parsed"] == [] and doc_fetches(c) == 1          # only the cheap submissions look-up, no second download


def test_a_new_accession_or_a_parser_bump_triggers_a_reparse(tmp_path: Path, monkeypatch):
    fc.refresh_filing_cache(tmp_path, ["MSFT"], client(), now=NOW)
    newer = client(acc="000000000927000009", dash="0000000009-27-000009")
    assert fc.refresh_filing_cache(tmp_path, ["MSFT"], newer, now=NOW)["parsed"] == ["MSFT"]
    assert json.loads((tmp_path / "MSFT.json").read_text())["filing"]["accession"] == "0000000009-27-000009"
    monkeypatch.setattr(S, "PARSER_VERSION", S.PARSER_VERSION + 1)
    assert fc.refresh_filing_cache(tmp_path, ["MSFT"], newer, now=NOW)["parsed"] == ["MSFT"]      # parser improved: everything is re-read


def test_failures_do_not_poison_the_cache_and_do_not_stop_the_run(tmp_path: Path):
    c = client()
    r = fc.refresh_filing_cache(tmp_path, ["BAD", "ZZZ", "MSFT", "NOF"], c, now=NOW)
    assert r["parsed"] == ["MSFT", "NOF"] and r["failed"] == ["BAD", "ZZZ"]                      # BAD: document download failed; ZZZ: not in SEC's list
    assert not (tmp_path / "BAD.json").exists()                                                  # transient: retried next run
    nof = json.loads((tmp_path / "NOF.json").read_text())
    assert nof["status"] == "awaiting" and "no 10-K or 20-F" in nof["reason"]                    # stable: recorded once
    assert fc.refresh_filing_cache(tmp_path, ["NOF"], c, now=NOW)["unchanged"] == ["NOF"]
    assert {e["step"] for e in r["errors"]} == {"filing:BAD", "filing:ZZZ"}


def test_time_budget_defers_the_rest_in_order(tmp_path: Path):
    t = [0.0]

    def clock():
        t[0] += 10
        return t[0]

    r = fc.refresh_filing_cache(tmp_path, ["MSFT", "TSM", "NOF"], client(), budget_seconds=15, clock=clock, now=NOW)
    assert r["parsed"] == ["MSFT"] and r["deferred"] == ["TSM", "NOF"]


def test_publish_copies_only_usable_summaries_and_writes_the_index(tmp_path: Path):
    cache, out = tmp_path / "cache", tmp_path / "site"
    c = client()
    fc.refresh_filing_cache(cache, ["MSFT", "NOF", "TSM"], c, now=NOW)
    idx = fc.publish(cache, out, ["MSFT", "NOF", "TSM", "AAPL"], now=NOW)
    assert sorted(idx["tickers"]) == sorted(t for t in ("MSFT", "TSM") if fc.usable(fc.load(cache, t))) and "MSFT" in idx["tickers"]
    assert idx["count"] == len(idx["tickers"]) >= 1 and idx["generated_at"] == "2026-12-08T00:00:00Z"
    assert idx["tickers"]["MSFT"] == {"form": "10-K", "filed": "2026-07-29", "name": "Microsoft Corp", "sic": None, "sicDescription": None}
    assert (out / "data" / "filing_qualitative_MSFT.json").exists() and not (out / "data" / "filing_qualitative_NOF.json").exists() and not (out / "data" / "filing_qualitative_AAPL.json").exists()
    assert json.loads((out / "data" / "filing_index.json").read_text())["count"] == idx["count"]


def test_the_watchlist_is_large_unique_valid_and_core_first():
    assert len(W.BROAD) >= 100 and len(W.BROAD) == len(set(W.BROAD)) and W.BROAD[:len(W.CORE)] == W.CORE
    assert W.CORE == ["MSFT", "XOM", "ASML", "TSM", "NVDA", "AMD", "META", "AVGO"]
    assert all(re.match(r"^[A-Z0-9][A-Z0-9.\-]{0,9}$", t) for t in W.BROAD)
    assert not ({"SHOP", "RY", "TD", "BNS", "ENB"} & set(W.BROAD))                                # 40-F filers have no Item 1 / MD&A to read
    assert {"AAPL", "GOOGL", "AMZN", "JPM", "TSLA", "BRK-B", "NVO", "SAP", "TM"} <= set(W.BROAD)


def test_a_mostly_empty_summary_is_cached_but_not_published(tmp_path: Path):
    cache, out = tmp_path / "cache", tmp_path / "site"
    cache.mkdir()
    base = {"status": "ok", "filing": {"form": "10-K", "filed": "2026-01-01"}}
    thin = {**base, "business": {"status": "awaiting"}, "mdna": {"status": "awaiting"}, "footnotes": {"status": "awaiting"}, "risks": {"status": "ok"}}
    full = {**base, "business": {"status": "ok"}, "mdna": {"status": "awaiting"}, "footnotes": {"status": "ok"}, "risks": {"status": "awaiting"}}
    (cache / "THIN.json").write_text(json.dumps(thin))
    (cache / "FULL.json").write_text(json.dumps(full))
    assert fc.usable(thin) is False and fc.usable(full) is True and fc.usable(None) is False
    idx = fc.publish(cache, out, ["THIN", "FULL"], now=NOW)
    assert list(idx["tickers"]) == ["FULL"] and not (out / "data" / "filing_qualitative_THIN.json").exists()
