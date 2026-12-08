"""Company micro-radar: read-only pass-through to SEC EDGAR + optional unofficial market quote.

Routes (all GET, all read-only):
    /api/v1/company/sec/tickers            SEC ticker -> CIK map (www.sec.gov/files/company_tickers.json)
    /api/v1/company/sec/facts/CIK##########  XBRL company facts (data.sec.gov companyfacts)
    /api/v1/company/market/{ticker}        last price + market cap via yfinance (UNOFFICIAL, local only)

The SEC payloads are passed through unmodified; the browser parses them (frontend/lib/company.ts),
exactly like the Cloudflare Pages Function in functions/sec/[[path]].js does for the public site.

SEC fair-access policy asks automated clients to declare a contact in the User-Agent. Set
SEC_USER_AGENT="Your Name your@email" yourself in the environment; this module never invents one.
Without it a generic client name is sent and SEC may refuse some requests (reported as an error,
never replaced with substitute data).
"""
from __future__ import annotations

import math
import os
import re
import threading
import time
from datetime import datetime, timezone
from typing import Any

import requests
from fastapi import APIRouter, HTTPException, Path
from fastapi.responses import Response

router = APIRouter(prefix="/api/v1/company", tags=["company"])

GENERIC_UA = "CompanyMicroRadar/1.0 (research@local.app)"   # descriptive default; SEC_USER_AGENT overrides it with a real contact
SEC_URLS = {
    "tickers": "https://www.sec.gov/files/company_tickers.json",
    "facts": "https://data.sec.gov/api/xbrl/companyfacts/{cik}.json",
    "submissions": "https://data.sec.gov/submissions/{cik}.json",
    "form4": "https://www.sec.gov/Archives/edgar/data/{cik}/{acc}/{doc}",
}
CIK_RE = re.compile(r"^CIK\d{10}$")
NUM_CIK_RE = re.compile(r"^\d{1,10}$")
ACC_RE = re.compile(r"^\d{18}$")
XML_DOC_RE = re.compile(r"^[A-Za-z0-9._-]+\.xml$")
TICKER_RE = re.compile(r"^[A-Z0-9][A-Z0-9.\-]{0,9}$")
TTL_SECONDS = {"tickers": 24 * 3600, "facts": 3600, "market": 300, "submissions": 3600, "form4": 24 * 3600, "filing": 6 * 3600}
_MAX_ENTRIES = 48

_cache: dict[tuple, tuple[float, Any]] = {}
_lock = threading.Lock()


def sec_user_agent() -> tuple[str, bool]:
    ua = os.environ.get("SEC_USER_AGENT", "").strip()
    return (ua, True) if ua else (GENERIC_UA, False)


def _cache_get(key: tuple) -> Any | None:
    with _lock:
        hit = _cache.get(key)
        if hit and hit[0] > time.time():
            return hit[1]
    return None


def _cache_put(key: tuple, ttl: int, value: Any) -> None:
    with _lock:
        if len(_cache) >= _MAX_ENTRIES:
            _cache.pop(min(_cache, key=lambda k: _cache[k][0]))
        _cache[key] = (time.time() + ttl, value)


def _sec_get(kind: str, url: str, xml: bool = False) -> Response:
    key = ("sec", url)
    cached = _cache_get(key)
    ua, declared = sec_user_agent()
    headers = {"x-sec-user-agent": "declared" if declared else "generic", "cache-control": "public, max-age=600"}
    if cached is not None:
        return Response(cached, media_type="application/xml" if xml else "application/json", headers=headers)
    try:
        r = requests.get(url, headers={"User-Agent": ua, "Accept-Encoding": "gzip, deflate", "Accept": "application/xml, text/xml, */*" if xml else "application/json"}, timeout=30)
    except requests.RequestException as e:
        raise HTTPException(502, f"SEC EDGAR unreachable: {type(e).__name__}") from e
    if r.status_code == 404:
        raise HTTPException(404, "SEC EDGAR has no such filing document" if xml else "SEC EDGAR has no XBRL company facts for this CIK")
    ctype = r.headers.get("content-type", "")
    if r.status_code != 200 or not ("xml" in ctype if xml else ctype.startswith("application/json")):
        hint = "" if declared else " (set SEC_USER_AGENT to a contact name and email; SEC may refuse undeclared clients)"
        raise HTTPException(502, f"SEC EDGAR returned HTTP {r.status_code}{hint}")
    _cache_put(key, TTL_SECONDS[kind], r.content)
    return Response(r.content, media_type="application/xml" if xml else "application/json", headers=headers)


@router.get("/sec/tickers")
def sec_tickers() -> Response:
    return _sec_get("tickers", SEC_URLS["tickers"])


@router.get("/sec/facts/{cik}")
def sec_facts(cik: str = Path(..., description="CIK with prefix, zero-padded: CIK0000320193")) -> Response:
    if not CIK_RE.match(cik):
        raise HTTPException(422, "cik must look like CIK0000320193")
    return _sec_get("facts", SEC_URLS["facts"].format(cik=cik))


@router.get("/sec/submissions/{cik}")
def sec_submissions(cik: str = Path(..., description="CIK with prefix, zero-padded: CIK0000320193")) -> Response:
    if not CIK_RE.match(cik):
        raise HTTPException(422, "cik must look like CIK0000320193")
    return _sec_get("submissions", SEC_URLS["submissions"].format(cik=cik))


@router.get("/sec/form4/{cik}/{acc}/{doc}")
def sec_form4(cik: str, acc: str, doc: str) -> Response:
    """A Form 4 ownership-document XML (numeric CIK, 18-digit accession folder, plain *.xml name only)."""
    if not (NUM_CIK_RE.match(cik) and ACC_RE.match(acc) and XML_DOC_RE.match(doc)):
        raise HTTPException(422, "expected /form4/<cik>/<18-digit accession>/<file>.xml")
    return _sec_get("form4", SEC_URLS["form4"].format(cik=cik, acc=acc, doc=doc), xml=True)


@router.get("/filing/{ticker}")
def filing(ticker: str) -> dict:
    """10-K / 20-F filing X-ray (BLOCK MICRO-06): Item 1 business + named competitors, MD&A drivers, footnote schedules and top risks, each cited
    to the filing. Parsed server-side from the latest annual report on SEC EDGAR (never in the browser); cached for 6 hours. Missing sections
    come back as {"status": "awaiting"}; nothing is guessed or filled in."""
    from ..ingestion import sec_filing_sections as sfs      # parser dependency (lxml) is only needed for this route
    from ..ingestion.company_precache import PREDECESSORS
    from ..ingestion.sec_client import SecClient, SecError

    tk = ticker.upper()
    if not TICKER_RE.match(tk):
        raise HTTPException(422, "ticker must be 1-10 characters: letters, digits, '.' or '-'")
    key = ("filing", tk)
    hit = _cache_get(key)
    if hit is not None:
        return hit
    client = SecClient()
    try:
        table = _cache_get(("filing-tickers",))
        if table is None:
            table = client.get_json(sfs.TICKERS_URL)
            _cache_put(("filing-tickers",), TTL_SECONDS["tickers"], table)
        cik = {str(r["ticker"]).upper(): int(r["cik_str"]) for r in table.values() if isinstance(r, dict) and "ticker" in r}.get(tk)
        if cik is None:
            raise HTTPException(404, f"{tk} is not in SEC's company ticker list")
        body = sfs.build_filing_qualitative(tk, [cik, *PREDECESSORS.get(tk, [])], client, sfs.build_name_index(table))
    except SecError as e:
        raise HTTPException(502, f"SEC EDGAR: {str(e)[:160]}") from e
    except ImportError as e:
        raise HTTPException(503, "the filing parser needs lxml (pip install -r requirements.txt)") from e
    _cache_put(key, TTL_SECONDS["filing"], body)
    return body


def _finite(x: Any) -> float | None:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


def fetch_market(ticker: str) -> dict:
    """Last close + market cap from Yahoo Finance via yfinance. Unofficial; nothing is imputed."""
    try:
        import yfinance as yf  # optional dependency (requirements-market.txt)
    except ImportError as e:
        raise HTTPException(503, "yfinance is not installed (pip install -r requirements-market.txt)") from e
    t = yf.Ticker(ticker)
    try:
        hist = t.history(period="5d", auto_adjust=False)
    except Exception as e:  # yfinance raises many types when Yahoo changes or rate-limits
        raise HTTPException(502, f"Yahoo Finance request failed: {type(e).__name__}") from e
    if hist is not None and len(hist):
        hist = hist.dropna(subset=["Close"])   # the current session's row can arrive with an empty Close: use the last real close and its own date
    if hist is None or len(hist) == 0:
        raise HTTPException(404, f"Yahoo Finance returned no prices for {ticker}")
    last = hist.iloc[-1]
    price_date = hist.index[-1]
    fi: Any = {}
    try:
        fi = t.fast_info
    except Exception:
        fi = {}

    def g(name: str) -> Any:
        try:
            return fi[name]
        except Exception:
            return getattr(fi, name, None)

    return {
        "ticker": ticker,
        "price": _finite(last.get("Close")),
        "price_date": str(getattr(price_date, "date", lambda: price_date)()),
        "currency": g("currency"),
        "market_cap": _finite(g("marketCap")),
        "shares": _finite(g("shares")),
        "source": "Yahoo Finance via yfinance (unofficial, not for redistribution)",
        "retrieved_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }


@router.get("/market/{ticker}")
def market(ticker: str) -> dict:
    tk = ticker.upper()
    if not TICKER_RE.match(tk):
        raise HTTPException(422, "ticker must be 1-10 characters: letters, digits, '.' or '-'")
    key = ("market", tk)
    hit = _cache_get(key)
    if hit is not None:
        return hit
    val = fetch_market(tk)
    _cache_put(key, TTL_SECONDS["market"], val)
    return val


def unadjust_for_splits(rows: list[tuple[str, float]], splits: list[tuple[str, float]]) -> list[list]:
    """Yahoo closes are split-adjusted. Multiply each close by every split ratio that took effect AFTER
    that date so prices are as-traded and line up with the as-reported SEC share counts."""
    sp = sorted((d, r) for d, r in splits if r and r > 0)
    out = []
    for d, c in rows:
        f = 1.0
        for sd, r in sp:
            if sd > d:
                f *= r
        out.append([d, round(c * f, 6)])
    return out


def thin_closes_for_quarters(closes: list[list], keep_per_quarter: int = 7, tail: int = 10) -> list[list]:
    """Keep only what period-end valuation needs: the last ``keep_per_quarter`` closes on or before each
    calendar quarter-end (the UI accepts a close up to 6 days before the period end) plus the latest
    ``tail`` closes. Cuts a ~6-year daily series to ~200 points for the static snapshot."""
    by_q: dict[tuple[int, int], list[list]] = {}
    for d, c in closes:
        by_q.setdefault((int(d[:4]), (int(d[5:7]) - 1) // 3), []).append([d, c])
    keep: dict[str, float] = {}
    for rows in by_q.values():
        for d, c in rows[-keep_per_quarter:]:
            keep[d] = c
    for d, c in closes[-tail:]:
        keep[d] = c
    return [[d, keep[d]] for d in sorted(keep)]


def fetch_price_history(ticker: str) -> dict:
    """~6 years of daily closes, as traded (split-unadjusted), plus the split events used."""
    try:
        import yfinance as yf
    except ImportError as e:
        raise HTTPException(503, "yfinance is not installed (pip install -r requirements-market.txt)") from e
    try:
        h = yf.Ticker(ticker).history(period="6y", auto_adjust=False, actions=True)
    except Exception as e:
        raise HTTPException(502, f"Yahoo Finance request failed: {type(e).__name__}") from e
    if h is None or len(h) == 0:
        raise HTTPException(404, f"Yahoo Finance returned no price history for {ticker}")
    rows, splits = [], []
    for idx, r in h.iterrows():
        d = str(getattr(idx, "date", lambda: idx)())
        c = _finite(r.get("Close"))
        if c is not None:
            rows.append((d, c))
        s = _finite(r.get("Stock Splits"))
        if s:
            splits.append((d, s))
    return {"ticker": ticker, "closes": unadjust_for_splits(rows, splits), "splits": [[d, r] for d, r in splits],
            "basis": "as-traded daily close (Yahoo split adjustment removed)",
            "source": "Yahoo Finance via yfinance (unofficial, not for redistribution)",
            "retrieved_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}


@router.get("/market/{ticker}/history")
def market_history(ticker: str) -> dict:
    tk = ticker.upper()
    if not TICKER_RE.match(tk):
        raise HTTPException(422, "ticker must be 1-10 characters: letters, digits, '.' or '-'")
    key = ("history", tk)
    hit = _cache_get(key)
    if hit is not None:
        return hit
    val = fetch_price_history(tk)
    _cache_put(key, 3600, val)
    return val
