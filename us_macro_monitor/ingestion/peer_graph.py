"""Competitor graph and public-cohort share for the Company Micro-Radar (BLOCK MICRO-10).

Three kinds of fact are kept apart and labelled that way in the UI:

* ``filing_named``  a competitor the company's own 10-K / 20-F competition text names (extracted verbatim by sec_filing_sections.py).
* ``sec_sic``       a company in OUR tracked watchlist that shares the official SEC Standard Industrial Classification code (``sic`` in
                    data.sec.gov/submissions). Deterministic; it says "same registered industry", not "direct rival".
* cohort share      the company's share of the COMBINED TTM revenue / free cash flow of the tracked SEC-SIC public cohort (the company plus up to eight
                    peers with valid numbers). It is NOT a global or total-market share: private and non-US-listed firms are not in it.

No number is invented: a figure comes from the XBRL / quote pipeline (peer_metrics.json) or is None ("Awaiting Data").
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

MAX_COHORT_PEERS = 8
MIN_EXACT_SIC4 = 3          # fewer than this many 4-digit matches -> widen to the 3-digit SIC industry group
MIN_NAMED_FOR_NO_SIC = 4    # fewer than this many filing-named competitors -> SIC peers are added to the comparison set
BASIS_NOTE = "Share of the tracked SEC SIC public cohort (excludes private and non-US-listed firms); not total market share."


@dataclass
class Company:
    ticker: str
    sic: Optional[str] = None
    sic_description: Optional[str] = None
    revenue: Optional[float] = None       # TTM, USD
    fcf: Optional[float] = None           # TTM free cash flow, USD
    named: list[str] = field(default_factory=list)   # tickers the filing's competition text names


def _pos(x: Optional[float]) -> bool:
    return isinstance(x, (int, float)) and x == x and x > 0


def _fin(x: Any) -> bool:
    return isinstance(x, (int, float)) and x == x and abs(x) != float("inf")


def cohort_of(ticker: str, universe: dict[str, Company], max_peers: int = MAX_COHORT_PEERS) -> tuple[Optional[str], list[Company]]:
    """The SEC-SIC peers of `ticker` in the tracked universe, best-scale first, and the basis used ("sic4" or "sic3").

    Peers must have a valid (positive) TTM USD revenue. Exact 4-digit SIC matches are used; if fewer than three exist, the 3-digit industry group
    (first three digits) is used instead. A company with no SIC code has no SIC peers."""
    me = universe.get(ticker)
    if not me or not me.sic or len(me.sic) < 4:
        return None, []
    others = [c for t, c in universe.items() if t != ticker and c.sic and _pos(c.revenue)]
    exact = [c for c in others if c.sic == me.sic]
    if len(exact) >= MIN_EXACT_SIC4:
        basis, pool = "sic4", exact
    else:
        group = [c for c in others if c.sic[:3] == me.sic[:3]]
        basis, pool = ("sic3", group) if len(group) > len(exact) else ("sic4", exact)
        if not pool:
            return None, []
    pool = sorted(pool, key=lambda c: (-(c.revenue or 0), c.ticker))
    return basis, pool[:max_peers]


def cohort_shares(me: Company, peers: list[Company]) -> Optional[dict]:
    """Revenue and FCF share of `me` within {me} ∪ peers. Revenue shares sum to 100; a negative / missing FCF counts as zero capture and never as negative share."""
    if not _pos(me.revenue) or not peers:
        return None
    members = [me, *peers]
    rev_total = sum(c.revenue for c in members if _pos(c.revenue))
    out: dict[str, Any] = {"revenue_pct": me.revenue / rev_total * 100, "n_revenue": sum(1 for c in members if _pos(c.revenue)), "fcf_pct": None, "n_fcf": 0}
    pos_fcf = [c.fcf for c in members if _fin(c.fcf) and c.fcf > 0]
    out["n_fcf"] = sum(1 for c in members if _fin(c.fcf))
    if _fin(me.fcf) and pos_fcf:
        out["fcf_pct"] = max(0.0, me.fcf) / sum(pos_fcf) * 100
    return out


def resolve_peers(ticker: str, universe: dict[str, Company]) -> dict:
    """Everything the strip needs for one company: provenance-tagged peers, the SIC cohort and the cohort shares."""
    me = universe.get(ticker)
    if me is None:
        return {"ticker": ticker, "sic": None, "named": [], "sic_peers": [], "peers": [], "cohort_basis": None, "shares": None, "cohort": [], "cohort_totals": None}
    basis, cohort = cohort_of(ticker, universe)
    shares = cohort_shares(me, cohort)
    rev_total = (sum(c.revenue for c in [me, *cohort] if _pos(c.revenue)) if cohort else 0) or None
    named = [{"ticker": t, "source": "filing_named", "tracked": t in universe} for t in dict.fromkeys(me.named) if t != ticker]
    named_set = {n["ticker"] for n in named}
    sic_peers = [{"ticker": c.ticker, "source": "sec_sic", "revenue_share_pct": (c.revenue / rev_total * 100) if rev_total and _pos(c.revenue) else None}
                 for c in cohort if c.ticker not in named_set]
    label = (f"SIC {me.sic} · {me.sic_description}" if basis == "sic4" else f"SIC {me.sic[:3]}x industry group (SIC {me.sic} · {me.sic_description})") if basis and me.sic else None
    # comparison set: every filing-named rival; SIC peers are added only when the filing names fewer than four
    peers = [n["ticker"] for n in named] + ([p["ticker"] for p in sic_peers] if len(named) < MIN_NAMED_FOR_NO_SIC else [])
    members = [me, *cohort] if shares else []
    totals = {"revenue_usd": sum(c.revenue for c in members if _pos(c.revenue)) or None, "fcf_positive_usd": sum(c.fcf for c in members if _fin(c.fcf) and c.fcf > 0) or None} if members else None
    return {"ticker": ticker, "sic": me.sic, "sic_description": me.sic_description, "cohort_basis": basis, "cohort_label": label,
            "named": named, "sic_peers": sic_peers, "peers": list(dict.fromkeys(peers)), "shares": shares,
            "cohort": [c.ticker for c in sorted(members, key=lambda c: (-(c.revenue or 0), c.ticker))], "cohort_totals": totals,
            "company_revenue_share_pct": shares["revenue_pct"] if shares else None}


def load_universe(cache_dir: Path, metrics: dict[str, dict], tickers: list[str]) -> dict[str, Company]:
    """Company records from the filing cache (SIC code, named competitors) and the peer-metrics file (TTM revenue / FCF in USD)."""
    uni: dict[str, Company] = {}
    for t in tickers:
        try:
            body = json.loads((cache_dir / f"{t.upper()}.json").read_text())
        except (OSError, ValueError):
            body = {}
        m = metrics.get(t.upper()) or {}
        comp = body.get("competitors") or {}
        named = [c["ticker"] for c in (comp.get("items") or []) if c.get("ticker")] if comp.get("status") == "ok" else []
        uni[t.upper()] = Company(t.upper(), body.get("sic"), body.get("sic_description"), m.get("revenue_ttm_usd"), m.get("fcf_ttm_usd"), named)
    return uni


def build_peer_graph(cache_dir: Path, metrics: dict[str, dict], tickers: list[str], published: Optional[list[str]] = None,
                     now: Optional[datetime] = None) -> dict:
    """data/peer_graph.json: a resolved peer entry for every published company."""
    stamp = (now or datetime.now(timezone.utc)).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    uni = load_universe(cache_dir, metrics, tickers)
    return {"generated_at": stamp, "basis_note": BASIS_NOTE, "count": len(published or tickers),
            "tickers": {t: resolve_peers(t, uni) for t in (published if published is not None else tickers)}}
