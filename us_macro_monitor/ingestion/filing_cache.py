"""Persistent cache of parsed 10-K / 20-F summaries for the public site (BLOCK MICRO-09).

Parsing one annual report takes 1-5 s plus the download, so ~400 companies cannot be re-parsed on every deploy. Instead each parsed summary is kept as
``<cache>/<TICKER>.json`` (restored between CI runs with actions/cache). A refresh asks SEC only for the company's newest 10-K / 20-F reference and
re-parses it ONLY when the accession number changed (or the parser version was bumped). A time budget bounds a single run: whatever finished is
published, the rest continues on the next run. ``publish`` then copies the usable files next to the static site and writes ``data/filing_index.json``,
which the browser reads to know which tickers have a pre-parsed filing.
"""
from __future__ import annotations

import argparse
import json
import os
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Optional

from . import sec_filing_sections as sfs
from .company_precache import PREDECESSORS, TICKERS_URL
from .sec_client import SecClient, SecError

INDEX_FILE = "data/filing_index.json"


def cache_file(cache_dir: Path, ticker: str) -> Path:
    return cache_dir / f"{ticker.upper()}.json"


def load(cache_dir: Path, ticker: str) -> Optional[dict]:
    try:
        return json.loads(cache_file(cache_dir, ticker).read_text())
    except (OSError, ValueError):
        return None


def _transient(body: dict) -> bool:
    """A document that could not be downloaded is worth retrying next run; "no 10-K / 20-F exists" is a stable answer."""
    return body.get("status") == "awaiting" and "could not be read" in str(body.get("reason", ""))


def refresh_filing_cache(cache_dir: Path, tickers: list[str], client: Optional[Any] = None, budget_seconds: Optional[float] = None,
                         clock: Callable[[], float] = time.monotonic, now: Optional[datetime] = None) -> dict:
    """Bring the cache up to date for `tickers`, in order, within the time budget. Fail-soft per ticker."""
    client = client or SecClient()
    cache_dir.mkdir(parents=True, exist_ok=True)
    out: dict[str, Any] = {"parsed": [], "unchanged": [], "failed": [], "deferred": [], "errors": []}
    try:
        table = client.get_json(TICKERS_URL)
        idx = sfs.build_name_index(table)
        cik_by = {str(r["ticker"]).upper(): int(r["cik_str"]) for r in table.values() if isinstance(r, dict) and "ticker" in r and "cik_str" in r}
    except (SecError, KeyError, ValueError, AttributeError) as e:
        out["errors"].append({"step": "tickers", "error": str(e)[:200]})
        return out
    start = clock()
    for n, t in enumerate(tickers):
        if budget_seconds is not None and clock() - start > budget_seconds:
            out["deferred"] = list(tickers[n:])
            break
        t = t.upper()
        cik = cik_by.get(t)
        if cik is None:
            out["failed"].append(t)
            out["errors"].append({"step": f"filing:{t}", "error": "ticker not in SEC's ticker list"})
            continue
        ciks = [cik, *PREDECESSORS.get(t, [])]
        try:
            latest = sfs.latest_annual_filing(client, ciks)
        except sfs.FilingError:
            latest = None                                                # no 10-K / 20-F at all: record that once, it will not change soon
        except SecError as e:
            out["failed"].append(t)
            out["errors"].append({"step": f"filing:{t}", "error": str(e)[:160]})
            continue
        old = load(cache_dir, t)
        if old and old.get("parser") == sfs.PARSER_VERSION and ((latest is None and old.get("status") == "awaiting" and "filing" not in old)
                                                                or (latest and (old.get("filing") or {}).get("accession") == latest["accession"])):
            out["unchanged"].append(t)
            continue
        try:
            body = sfs.build_filing_qualitative(t, ciks, client, idx, now=now, latest=latest)
        except Exception as e:  # noqa: BLE001 -- one company's odd filing must never stop the run
            out["failed"].append(t)
            out["errors"].append({"step": f"filing:{t}", "error": f"{type(e).__name__}: {str(e)[:160]}"})
            continue
        if _transient(body):
            out["failed"].append(t)
            out["errors"].append({"step": f"filing:{t}", "error": str(body.get("reason"))[:160]})
            continue
        cache_file(cache_dir, t).write_text(json.dumps(body, separators=(",", ":"), ensure_ascii=False, allow_nan=False))
        out["parsed"].append(t)
    return out


def usable(body: Optional[dict]) -> bool:
    """Worth showing: parsed OK and at least two of the four sections (business, MD&A, footnotes, risks) have content. A filing that only points to an
    exhibit ("incorporated by reference to the Annual Report") would otherwise show a mostly empty panel."""
    if not body or body.get("status") != "ok" or not body.get("filing"):
        return False
    found = [(body.get(k) or {}).get("status") == "ok" for k in ("business", "mdna", "footnotes", "risks")]
    return sum(found) >= 2


def publish(cache_dir: Path, out_dir: Path, tickers: list[str], now: Optional[datetime] = None) -> dict:
    """Copy every usable (see `usable`) cached summary to <out>/data/filing_qualitative_<T>.json and write <out>/data/filing_index.json."""
    stamp = (now or datetime.now(timezone.utc)).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    (out_dir / "data").mkdir(parents=True, exist_ok=True)
    index: dict[str, dict] = {}
    for t in tickers:
        body = load(cache_dir, t)
        if not usable(body):
            continue
        assert body is not None
        (out_dir / sfs.filing_file(t)).write_text(json.dumps(body, separators=(",", ":"), ensure_ascii=False, allow_nan=False))
        index[t.upper()] = {"form": body["filing"]["form"], "filed": body["filing"]["filed"], "name": body.get("entity"), "sic": body.get("sic"), "sicDescription": body.get("sic_description")}
    payload = {"generated_at": stamp, "count": len(index), "tickers": index}
    (out_dir / INDEX_FILE).write_text(json.dumps(payload, separators=(",", ":"), allow_nan=False))
    return payload


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description="Refresh and publish the parsed 10-K / 20-F cache")
    ap.add_argument("--cache", default="filing_cache")
    ap.add_argument("--out", default="")
    ap.add_argument("--budget", type=float, default=float(os.environ.get("FILING_BUDGET_SECONDS", "1500")))
    ap.add_argument("--tickers", nargs="*", default=None)
    a = ap.parse_args(argv)
    from .filing_watchlist import BROAD
    tickers = [t.upper() for t in a.tickers] if a.tickers else BROAD
    res = refresh_filing_cache(Path(a.cache), tickers, budget_seconds=a.budget)
    print({k: (len(v) if isinstance(v, list) else v) for k, v in res.items()})
    for e in res["errors"][:20]:
        print("WARNING:", e)
    if a.out:
        idx = publish(Path(a.cache), Path(a.out), tickers)
        print("published", idx["count"], "filings")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
