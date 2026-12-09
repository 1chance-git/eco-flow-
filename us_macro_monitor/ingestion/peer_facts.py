"""Trimmed SEC XBRL company facts for every watchlist company, cached between builds (BLOCK MICRO-10).

The peer-comparison numbers (TTM revenue, operating margin, FCF, FCF / EV, owner earnings / EV, ROIC) are computed by the SAME TypeScript model the
Company page uses (frontend/lib/peerMetrics.ts), so this module only has to fetch and keep the inputs: for each ticker the trimmed company-facts JSON
(the tags the model reads, ~12 years, ~0.4 MB), re-fetched only when the company files a new 10-K / 10-Q / 20-F. A time budget bounds a run.
"""
from __future__ import annotations

import hashlib
import json
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Optional

from .company_precache import FACTS_URL, TAGS_JSON, PREDECESSORS, TICKERS_URL, merge_company_facts, trim_company_facts
from .sec_client import SecClient, SecError
from .sec_filing_sections import SUBMISSIONS_URL

REPORT_FORMS = ("10-K", "10-K/A", "10-KT", "10-Q", "10-Q/A", "20-F", "20-F/A", "40-F", "40-F/A")



def tags_version() -> str:
    """Fingerprint of the XBRL tag list the trim keeps: a cached file trimmed with an older list is re-fetched even if no new filing appeared."""
    try:
        return hashlib.sha1(TAGS_JSON.read_bytes()).hexdigest()[:10]
    except OSError:
        return "unknown"


def facts_path(facts_dir: Path, ticker: str) -> Path:
    return facts_dir / f"{ticker.upper()}.json"


def latest_report(client: Any, ciks: list[int]) -> Optional[dict]:
    """Newest periodic report (10-K, 10-Q, 20-F ...) across the registrant's CIKs: {accession, form, filed}."""
    best: Optional[dict] = None
    for cik in ciks:
        try:
            sub = client.get_json(SUBMISSIONS_URL.format(cik=cik))
        except SecError as e:
            if e.status == 404:
                continue
            raise
        rec = (sub.get("filings") or {}).get("recent") or {}
        for i, form in enumerate(rec.get("form") or []):
            if form in REPORT_FORMS:
                cand = {"accession": rec["accessionNumber"][i], "form": form, "filed": rec["filingDate"][i]}
                if best is None or cand["filed"] > best["filed"]:
                    best = cand
                break
    return best


def refresh_peer_facts(facts_dir: Path, tickers: list[str], client: Optional[Any] = None, budget_seconds: Optional[float] = None,
                       clock: Callable[[], float] = time.monotonic, now: Optional[datetime] = None) -> dict:
    """Make `facts_dir/<TICKER>.json` current for each ticker, within the budget. Fail-soft per ticker."""
    client = client or SecClient()
    facts_dir.mkdir(parents=True, exist_ok=True)
    out: dict[str, Any] = {"fetched": [], "unchanged": [], "failed": [], "deferred": [], "errors": []}
    try:
        table = client.get_json(TICKERS_URL)
        cik_by = {str(r["ticker"]).upper(): int(r["cik_str"]) for r in table.values() if isinstance(r, dict) and "ticker" in r and "cik_str" in r}
    except (SecError, KeyError, ValueError, AttributeError) as e:
        out["errors"].append({"step": "tickers", "error": str(e)[:200]})
        return out
    stamp = (now or datetime.now(timezone.utc)).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    start = clock()
    for n, t in enumerate(tickers):
        if budget_seconds is not None and clock() - start > budget_seconds:
            out["deferred"] = list(tickers[n:])
            break
        t = t.upper()
        cik = cik_by.get(t)
        if cik is None:
            out["failed"].append(t)
            out["errors"].append({"step": f"facts:{t}", "error": "ticker not in SEC's ticker list"})
            continue
        ciks = [cik, *PREDECESSORS.get(t, [])]
        try:
            latest = latest_report(client, ciks)
            try:
                old = json.loads(facts_path(facts_dir, t).read_text())
            except (OSError, ValueError):
                old = None
            if latest and old and (old.get("_peer") or {}).get("accession") == latest["accession"] and (old.get("_peer") or {}).get("tags") == tags_version():
                out["unchanged"].append(t)
                continue
            payloads = [client.get_json(FACTS_URL.format(cik=c)) for c in ciks]
            body = trim_company_facts(merge_company_facts(*payloads) if len(payloads) > 1 else payloads[0])
            body["_peer"] = {"accession": (latest or {}).get("accession"), "form": (latest or {}).get("form"), "filed": (latest or {}).get("filed"), "tags": tags_version(), "retrieved_at": stamp}
            facts_path(facts_dir, t).write_text(json.dumps(body, separators=(",", ":"), allow_nan=False))
            out["fetched"].append(t)
        except SecError as e:
            out["failed"].append(t)
            out["errors"].append({"step": f"facts:{t}", "error": str(e)[:160]})
        except Exception as e:  # noqa: BLE001 -- one company's odd payload must never stop the run
            out["failed"].append(t)
            out["errors"].append({"step": f"facts:{t}", "error": f"{type(e).__name__}: {str(e)[:160]}"})
    return out
