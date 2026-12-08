"""BLOCK MICRO-10: SEC-SIC peer resolution, cohort share maths and provenance tagging. SIC codes are the real EDGAR values; revenues are round test numbers."""
from __future__ import annotations

import json
from pathlib import Path

from us_macro_monitor.ingestion import peer_graph as pg
from us_macro_monitor.ingestion.peer_graph import Company

SEMI = ("3674", "Semiconductors & Related Devices")
SW = ("7372", "Services-Prepackaged Software")
OIL = ("2911", "Petroleum Refining")
MACH = ("3559", "Special Industry Machinery, NEC")


def co(t, sic, rev, fcf, named=()):
    return Company(t, sic[0], sic[1], rev, fcf, list(named))


def universe() -> dict[str, Company]:
    rows = [
        co("NVDA", SEMI, 200e9, 100e9, ["AMD", "INTC", "AVGO", "MSFT", "GOOGL"]),     # names 5 rivals itself
        co("AVGO", SEMI, 60e9, 25e9), co("TSM", SEMI, 90e9, 30e9, []), co("INTC", SEMI, 55e9, -5e9), co("AMD", SEMI, 30e9, 4e9),
        co("MU", SEMI, 28e9, 2e9), co("TXN", SEMI, 18e9, 1e9), co("AMAT", SEMI, 27e9, 6e9), co("ADI", SEMI, 12e9, 3e9), co("MCHP", SEMI, 7e9, 2e9),
        co("MSFT", SW, 330e9, 70e9, []), co("ORCL", SW, 55e9, 10e9), co("ADBE", SW, 21e9, 8e9), co("CRM", SW, 38e9, 9e9),
        co("XOM", OIL, 340e9, 30e9, []), co("CVX", OIL, 200e9, 15e9), co("COP", OIL, 58e9, 7e9),
        co("ASML", MACH, 35e9, 10e9, []), co("LRCX", MACH, 17e9, 4e9),
        co("KLAC", ("3827", "Optical Instruments & Lenses"), 10e9, 3e9),
    ]
    return {c.ticker: c for c in rows}


def test_four_digit_sic_cohort_is_top_eight_by_revenue_and_excludes_self():
    uni = universe()
    basis, peers = pg.cohort_of("NVDA", uni)
    assert basis == "sic4" and len(peers) == 8
    assert [c.ticker for c in peers] == ["TSM", "AVGO", "INTC", "AMD", "MU", "AMAT", "TXN", "ADI"]      # MCHP is the 9th: cut; NVDA itself is not its own peer
    assert all(c.sic == "3674" for c in peers) and "NVDA" not in [c.ticker for c in peers]
    _, msft = pg.cohort_of("MSFT", uni)
    assert [c.ticker for c in msft] == ["ORCL", "CRM", "ADBE"]                                          # exactly three 4-digit matches: still 4-digit


def test_three_digit_fallback_when_fewer_than_three_exact_matches():
    uni = universe()
    # ASML has only one 4-digit match (LRCX, SIC 3559) -> widen to the 355x group; no other 355x company is tracked, so the group adds nothing
    basis, peers = pg.cohort_of("ASML", uni)
    assert basis == "sic4" and [c.ticker for c in peers] == ["LRCX"]
    uni["TEL"] = co("TEL", ("3554", "Paper Industries Machinery"), 15e9, 3e9)
    uni["PKG2"] = co("PKG2", ("3552", "Textile Machinery"), 9e9, 1e9)
    basis, peers = pg.cohort_of("ASML", uni)
    assert basis == "sic3" and [c.ticker for c in peers] == ["LRCX", "TEL", "PKG2"]                     # 3-digit industry group 355x
    assert pg.cohort_of("KLAC", uni) == (None, [])                                                       # lone 3827: nothing to compare with
    assert pg.cohort_of("ZZZ", uni) == (None, [])
    uni["NOSIC"] = Company("NOSIC", None, None, 5e9, 1e9)
    assert pg.cohort_of("NOSIC", uni) == (None, [])                                                      # no SIC code, no SIC peers


def test_peers_need_a_valid_ttm_revenue():
    uni = universe()
    uni["AMD"].revenue = None
    uni["INTC"].revenue = -1.0
    _, peers = pg.cohort_of("NVDA", uni)
    assert "AMD" not in [c.ticker for c in peers] and "INTC" not in [c.ticker for c in peers]


def test_cohort_revenue_share_sums_to_100_across_the_cohort():
    uni = universe()
    for t in ("NVDA", "MSFT", "XOM", "ASML", "TSM"):
        basis, peers = pg.cohort_of(t, uni)
        if not peers:
            continue
        members = [uni[t], *peers]
        shares = [pg.cohort_shares(c, [m for m in members if m is not c])["revenue_pct"] for c in members]
        assert abs(sum(shares) - 100) < 1e-9, t


def test_fcf_share_treats_negative_or_missing_fcf_as_zero_capture_not_negative_share():
    uni = universe()
    _, peers = pg.cohort_of("NVDA", uni)                      # INTC has -5B FCF
    s = pg.cohort_shares(uni["NVDA"], peers)
    positive = [100e9, 25e9, 30e9, 4e9, 2e9, 6e9, 1e9, 3e9]    # NVDA + TSM, AVGO, AMD, MU, AMAT, TXN, ADI (INTC excluded)
    assert abs(s["fcf_pct"] - 100e9 / sum(positive) * 100) < 1e-9 and s["n_fcf"] == 9
    intc = pg.cohort_shares(uni["INTC"], [c for c in [uni["NVDA"], *peers] if c.ticker != "INTC"])
    assert intc["fcf_pct"] == 0.0 and intc["revenue_pct"] > 0                                            # negative FCF: zero capture, revenue share unaffected
    uni["NVDA"].fcf = None
    assert pg.cohort_shares(uni["NVDA"], peers)["fcf_pct"] is None                                        # unknown stays unknown
    for c in [uni["NVDA"], *peers]:
        c.fcf = -1.0
    assert pg.cohort_shares(uni["TSM"], [uni["NVDA"], *peers[1:]])["fcf_pct"] is None                    # no positive FCF anywhere in the cohort: no share
    assert pg.cohort_shares(Company("X", "3674", "d", None, 1.0), peers) is None and pg.cohort_shares(uni["NVDA"], []) is None


def test_provenance_nvda_names_five_rivals_so_sic_peers_are_not_added_to_the_comparison_set():
    r = pg.resolve_peers("NVDA", universe())
    assert [n["ticker"] for n in r["named"]] == ["AMD", "INTC", "AVGO", "MSFT", "GOOGL"] and all(n["source"] == "filing_named" for n in r["named"])
    assert [n["tracked"] for n in r["named"]] == [True, True, True, True, False]                         # GOOGL is named but not in this universe: no metrics, still a link
    assert r["peers"] == ["AMD", "INTC", "AVGO", "MSFT", "GOOGL"]                                         # >= 4 named: SIC peers are not added
    assert all(p["source"] == "sec_sic" for p in r["sic_peers"]) and {p["ticker"] for p in r["sic_peers"]} == {"TSM", "MU", "AMAT", "TXN", "ADI"}   # named peers are not repeated
    assert r["cohort_basis"] == "sic4" and r["cohort_label"] == "SIC 3674 · Semiconductors & Related Devices"
    assert abs(r["shares"]["revenue_pct"] - 200 / (200 + 90 + 60 + 55 + 30 + 28 + 27 + 18 + 12) * 100) < 1e-9
    assert r["company_revenue_share_pct"] == r["shares"]["revenue_pct"]
    assert r["cohort"] == ["NVDA", "TSM", "AVGO", "INTC", "AMD", "MU", "AMAT", "TXN", "ADI"] and r["cohort_totals"]["revenue_usd"] == 520e9
    assert r["cohort_totals"]["fcf_positive_usd"] == 100e9 + 25e9 + 30e9 + 4e9 + 2e9 + 6e9 + 1e9 + 3e9             # INTC's negative FCF is not in the positive total


def test_provenance_msft_xom_asml_tsm_use_sec_sic_peers_when_the_filing_names_nobody():
    uni = universe()
    msft = pg.resolve_peers("MSFT", uni)
    assert msft["named"] == [] and [p["ticker"] for p in msft["sic_peers"]] == ["ORCL", "CRM", "ADBE"] and msft["peers"] == ["ORCL", "CRM", "ADBE"]
    assert msft["cohort_label"] == "SIC 7372 · Services-Prepackaged Software"
    xom = pg.resolve_peers("XOM", uni)
    assert [p["ticker"] for p in xom["sic_peers"]] == ["CVX", "COP"] and xom["named"] == [] and xom["sic"] == "2911"
    assert xom["shares"]["revenue_pct"] == 340 / (340 + 200 + 58) * 100
    tsm = pg.resolve_peers("TSM", uni)
    assert [p["ticker"] for p in tsm["sic_peers"]][:3] == ["NVDA", "AVGO", "INTC"]
    assert tsm["peers"] == [p["ticker"] for p in tsm["sic_peers"]]
    asml = pg.resolve_peers("ASML", uni)
    assert [p["ticker"] for p in asml["sic_peers"]] == ["LRCX"] and asml["cohort_basis"] == "sic4" and asml["shares"]["revenue_pct"] == 35 / 52 * 100
    ghost = pg.resolve_peers("NOPE", uni)
    assert ghost["named"] == [] and ghost["sic_peers"] == [] and ghost["shares"] is None


def test_few_named_rivals_are_topped_up_with_sic_peers():
    uni = universe()
    uni["MSFT"].named = ["GOOGL", "AAPL"]
    r = pg.resolve_peers("MSFT", uni)
    assert r["peers"] == ["GOOGL", "AAPL", "ORCL", "CRM", "ADBE"]                                          # 2 named (< 4): SIC peers follow


def test_no_cohort_means_no_share_and_an_honest_label():
    uni = universe()
    r = pg.resolve_peers("KLAC", uni)
    assert r["shares"] is None and r["sic_peers"] == [] and r["cohort_basis"] is None and r["cohort_label"] is None and r["company_revenue_share_pct"] is None


def test_build_peer_graph_reads_the_filing_cache_and_metrics(tmp_path: Path):
    cache = tmp_path / "c"
    cache.mkdir()
    bodies = {"NVDA": {"sic": "3674", "sic_description": SEMI[1], "competitors": {"status": "ok", "items": [{"name": "Advanced Micro Devices", "ticker": "AMD"}, {"name": "Huawei", "ticker": None}]}},
              "AMD": {"sic": "3674", "sic_description": SEMI[1], "competitors": {"status": "none"}},
              "INTC": {"sic": "3674", "sic_description": SEMI[1]}, "TSM": {"sic": "3674", "sic_description": SEMI[1]}}
    for t, b in bodies.items():
        (cache / f"{t}.json").write_text(json.dumps(b))
    metrics = {"NVDA": {"revenue_ttm_usd": 200e9, "fcf_ttm_usd": 100e9}, "AMD": {"revenue_ttm_usd": 30e9, "fcf_ttm_usd": 4e9},
               "INTC": {"revenue_ttm_usd": 55e9, "fcf_ttm_usd": -5e9}, "TSM": {"revenue_ttm_usd": 90e9, "fcf_ttm_usd": None}}
    g = pg.build_peer_graph(cache, metrics, ["NVDA", "AMD", "INTC", "TSM", "MISSING"], published=["NVDA", "AMD"])
    assert g["count"] == 2 and sorted(g["tickers"]) == ["AMD", "NVDA"] and g["basis_note"].startswith("Share of the tracked SEC SIC public cohort")
    n = g["tickers"]["NVDA"]
    assert [x["ticker"] for x in n["named"]] == ["AMD"] and [x["ticker"] for x in n["sic_peers"]] == ["TSM", "INTC"] and n["peers"] == ["AMD", "TSM", "INTC"]   # unnamed Huawei has no ticker: no pill
    assert abs(n["shares"]["fcf_pct"] - 100 / 104 * 100) < 1e-9 and n["shares"]["n_fcf"] == 3
    json.dumps(g, allow_nan=False)
