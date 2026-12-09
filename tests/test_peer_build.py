"""BLOCK MICRO-10: peer facts cache, quote batching and the build orchestration. No network, no Node (the metrics step is injected)."""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

from tests.test_filing_sections import FakeClient, subs_of
from us_macro_monitor.ingestion import peer_build as pb
from us_macro_monitor.ingestion import peer_facts as pf
from us_macro_monitor.ingestion import peer_quotes as pq

NOW = datetime(2026, 12, 9, tzinfo=timezone.utc)
TABLE = {"0": {"cik_str": 9, "ticker": "AAA", "title": "Aaa Corp"}, "1": {"cik_str": 10, "ticker": "BBB", "title": "Bbb Ltd"}, "2": {"cik_str": 11, "ticker": "CCC", "title": "Ccc Inc"}}


class FactsClient(FakeClient):
    def __init__(self, subs, facts):
        super().__init__(subs, {}, TABLE)
        self.facts = facts
        self.fact_calls = 0

    def get_json(self, url):
        if "companyfacts" in url:
            self.fact_calls += 1
            cik = int(url.split("CIK")[1].split(".")[0])
            return self.facts[cik]
        return super().get_json(url)


def facts_doc(name):
    return {"cik": 1, "entityName": name, "facts": {"us-gaap": {"Revenues": {"units": {"USD": [{"start": "2025-01-01", "end": "2025-12-31", "val": 100, "accn": "a", "form": "10-K", "filed": "2026-02-01"}]}}}}}


def client(acc_a="0000000009-26-000010"):
    subs = {9: subs_of([("10-Q", "2026-11-01", acc_a, "a.htm"), ("10-K", "2026-02-01", "0000000009-26-000001", "a.htm")]), 10: subs_of([("20-F", "2026-04-01", "0000000010-26-000001", "b.htm")]),
            11: subs_of([("8-K", "2026-04-01", "x", "x.htm")])}
    return FactsClient(subs, {9: facts_doc("Aaa"), 10: facts_doc("Bbb")})


def test_latest_report_picks_the_newest_periodic_filing_including_10_q():
    assert pf.latest_report(client(), [9]) == {"accession": "0000000009-26-000010", "form": "10-Q", "filed": "2026-11-01"}
    assert pf.latest_report(client(), [11]) is None


def test_facts_are_fetched_once_and_refetched_only_when_a_new_report_is_filed(tmp_path: Path):
    c = client()
    r1 = pf.refresh_peer_facts(tmp_path, ["AAA", "BBB"], c, now=NOW)
    assert r1["fetched"] == ["AAA", "BBB"] and c.fact_calls == 2
    saved = json.loads((tmp_path / "AAA.json").read_text())
    assert saved["_peer"]["accession"] == "0000000009-26-000010" and saved["_peer"]["form"] == "10-Q" and "Revenues" in saved["facts"]["us-gaap"]
    r2 = pf.refresh_peer_facts(tmp_path, ["AAA", "BBB"], c, now=NOW)
    assert r2["unchanged"] == ["AAA", "BBB"] and c.fact_calls == 2                                  # accession unchanged: no second download
    r3 = pf.refresh_peer_facts(tmp_path, ["AAA"], client(acc_a="0000000009-27-000002"), now=NOW)
    assert r3["fetched"] == ["AAA"]                                                                  # a new filing: refetched


def test_a_changed_xbrl_tag_list_refetches_cached_facts_even_without_a_new_filing(tmp_path: Path, monkeypatch):
    c = client()
    pf.refresh_peer_facts(tmp_path, ["AAA"], c, now=NOW)
    monkeypatch.setattr(pf, "tags_version", lambda: "newlist")
    r = pf.refresh_peer_facts(tmp_path, ["AAA"], c, now=NOW)
    assert r["fetched"] == ["AAA"] and c.fact_calls == 2
    assert json.loads((tmp_path / "AAA.json").read_text())["_peer"]["tags"] == "newlist"


def test_facts_failures_budget_and_unknown_tickers(tmp_path: Path):
    c = client()
    r = pf.refresh_peer_facts(tmp_path, ["ZZZ", "CCC", "AAA"], c, now=NOW)
    assert r["failed"] == ["ZZZ", "CCC"] and r["fetched"] == ["AAA"]                                  # CCC has no facts payload: logged, run continues
    t = [0.0]

    def clock():
        t[0] += 10
        return t[0]

    r = pf.refresh_peer_facts(tmp_path / "b", ["AAA", "BBB"], client(), budget_seconds=15, clock=clock, now=NOW)
    assert r["fetched"] == ["AAA"] and r["deferred"] == ["BBB"]


def test_quotes_are_batched_filtered_and_fail_soft():
    calls = []

    def dl(chunk):
        calls.append(list(chunk))
        return {t: ("2026-12-08", 10.0 + i) for i, t in enumerate(chunk) if t != "NOQ"} | ({"BAD": ("2026-12-08", float("nan"))} if "BAD" in chunk else {})

    q = pq.fetch_quotes(["AAA", "BBB", "NOQ", "BAD", "CCC"], ["BBB", "NOQ"], download=dl, cap=lambda t: 5e9 if t == "BBB" else None, chunk=2)
    assert [len(c) for c in calls] == [2, 2, 1]
    assert sorted(q["closes"]) == ["AAA", "BBB", "CCC"] and q["closes"]["BBB"] == {"date": "2026-12-08", "price": 11.0}
    assert q["market_caps"] == {"BBB": 5e9} and q["missing"] == ["NOQ", "BAD"]

    def boom(chunk):
        raise RuntimeError("yahoo down")

    assert pq.fetch_quotes(["AAA"], [], download=boom)["closes"] == {}


def test_build_peer_data_writes_metrics_and_graph_and_survives_a_missing_node_step(tmp_path: Path):
    cache, out = tmp_path / "cache", tmp_path / "site"
    cache.mkdir()
    for t, rev in (("AAA", 100), ("BBB", 60)):
        (cache / f"{t}.json").write_text(json.dumps({"sic": "3674", "sic_description": "Semiconductors & Related Devices", "filing": {"form": "20-F" if t == "BBB" else "10-K"}}))
    seen = {}

    def fake_node(frontend, facts, quotes, fx, out_json):
        seen.update(facts=sorted(p.name for p in facts.glob("*.json")), quotes=json.loads(quotes.read_text()), fx=fx)
        out_json.write_text(json.dumps({"generated_at": "x", "count": 2, "ok": 2, "metrics": {
            "AAA": {"status": "ok", "revenue_ttm_usd": 100e9, "fcf_ttm_usd": 10e9}, "BBB": {"status": "ok", "revenue_ttm_usd": 60e9, "fcf_ttm_usd": -1e9}}}))
        return True

    fetched = {}

    def fake_fetch(tickers, adr):
        fetched.update(t=list(tickers), adr=list(adr))
        return {"closes": {"AAA": {"date": "2026-12-08", "price": 5.0}}, "market_caps": {}, "missing": ["BBB"]}

    res = pb.build_peer_data(cache, out, ["AAA", "BBB"], ["AAA", "BBB"], client(), run_node=fake_node, fetch=fake_fetch, now=NOW)
    assert seen["facts"] == ["AAA.json", "BBB.json"] and fetched == {"t": ["AAA", "BBB"], "adr": ["BBB"]}                # the 20-F filer is an ADR candidate
    assert res["modelled"] == 2 and res["graph"] == 2 and res["node"] is True
    g = json.loads((out / "data" / "peer_graph.json").read_text())
    a = g["tickers"]["AAA"]
    assert [p["ticker"] for p in a["sic_peers"]] == ["BBB"] and abs(a["shares"]["revenue_pct"] - 100 / 160 * 100) < 1e-9 and a["shares"]["fcf_pct"] == 100.0
    assert json.loads((out / "data" / "peer_metrics.json").read_text())["metrics"]["BBB"]["fcf_ttm_usd"] == -1e9

    out2 = tmp_path / "site2"
    res2 = pb.build_peer_data(cache, out2, ["AAA", "BBB"], ["AAA", "BBB"], client(), run_node=lambda *a: False, fetch=fake_fetch, now=NOW)
    assert res2["node"] is False and res2["modelled"] == 0
    g2 = json.loads((out2 / "data" / "peer_graph.json").read_text())
    assert g2["tickers"]["AAA"]["shares"] is None and g2["tickers"]["AAA"]["sic_peers"] == []                           # no metrics: no cohort, never a fabricated share
