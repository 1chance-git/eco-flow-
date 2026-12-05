"""Build-time pre-cache of company XBRL facts for the representative archetypes (BLOCK MICRO-04).

The radar parses SEC "company facts" in the browser. A full payload is 1-15 MB, so for the four archetypes (a US software
filer, an oil major, and two foreign private issuers) the build saves a TRIMMED copy next to the site: only the tags the radar
reads (``frontend/lib/xbrlTags.json``, the same list the TypeScript model uses), only annual / quarterly filings of the last
~12 years, only currency and share units. Live search for any other ticker is unchanged. Nothing is computed or imputed here.
"""
from __future__ import annotations

import json
import re
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Optional

from .sec_client import SecClient, SecError

TAGS_JSON = Path(__file__).resolve().parents[2] / "frontend" / "lib" / "xbrlTags.json"
FORMS = {"10-K", "10-K/A", "10-KT", "10-KT/A", "10-Q", "10-Q/A", "20-F", "20-F/A", "40-F", "40-F/A"}
CURRENCY = re.compile(r"^[A-Z]{3}$")
TICKERS_URL = "https://www.sec.gov/files/company_tickers.json"
FACTS_URL = "https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json"
KEEP_YEARS = 12

# the one place the archetype list lives for Python; the TypeScript quick-select mirrors it (frontend/lib/companyArchetypes.ts)
ARCHETYPES: dict[str, str] = {"MSFT": "Software", "XOM": "Energy", "ASML": "Semi Equip", "TSM": "Foundry"}


# Successor registrants: a holding-company reorganization gives the ticker a NEW CIK while the filing history stays under the old one
# (ExxonMobil Holdings Corp, CIK 2115436, succeeds Exxon Mobil Corp, CIK 34088, for XOM). Facts and Form 4s of both are combined.
# Mirrored by frontend/lib/companyArchetypes.ts PREDECESSORS; any other ticker is looked up by its current CIK only.
PREDECESSORS: dict[str, list[int]] = {"XOM": [34088]}


def merge_company_facts(*payloads: dict) -> dict:
    """Union of company-facts payloads (first = the current registrant, whose entity name is kept). Duplicate facts are dropped."""
    base = json.loads(json.dumps(payloads[0]))
    for extra in payloads[1:]:
        for taxonomy, tags in (extra.get("facts") or {}).items():
            dst = base.setdefault("facts", {}).setdefault(taxonomy, {})
            for tag, node in tags.items():
                units = dst.setdefault(tag, {"units": {}}).setdefault("units", {})
                for unit, rows in (node.get("units") or {}).items():
                    seen = {(r.get("accn"), r.get("start"), r.get("end"), r.get("val"), r.get("form")) for r in units.get(unit, [])}
                    units.setdefault(unit, []).extend(r for r in rows if (r.get("accn"), r.get("start"), r.get("end"), r.get("val"), r.get("form")) not in seen)
    return base


def facts_file(ticker: str) -> str:
    return f"data/company_facts_{ticker.upper()}.json"


def concept_tags(path: Path = TAGS_JSON) -> dict[str, set[str]]:
    """taxonomy -> every tag the radar can read (including the IFRS debt-sum groups)."""
    raw = json.loads(path.read_text())
    out: dict[str, set[str]] = {"us-gaap": set(), "ifrs-full": set(), "dei": set(raw.get("_dei", []))}
    for key, v in raw.items():
        if key.startswith("_"):
            continue
        out["us-gaap"].update(v.get("us-gaap", []))
        out["ifrs-full"].update(v.get("ifrs-full", []))
        out["ifrs-full"].update(v.get("ifrs-sum", []))
    return out


def trim_company_facts(payload: dict, today: Optional[date] = None, keep_years: int = KEEP_YEARS,
                       tags: Optional[dict[str, set[str]]] = None) -> dict:
    tags = tags or concept_tags()
    today = today or date.today()
    cutoff = f"{today.year - keep_years}-01-01"
    out_facts: dict[str, dict] = {}
    for taxonomy, wanted in tags.items():
        src = (payload.get("facts") or {}).get(taxonomy)
        if not src:
            continue
        kept: dict[str, dict] = {}
        for tag in wanted:
            node = src.get(tag)
            if not node:
                continue
            units: dict[str, list] = {}
            for unit, rows in (node.get("units") or {}).items():
                if not (CURRENCY.match(unit) or unit == "shares"):
                    continue
                keep = [{k: r[k] for k in ("start", "end", "val", "accn", "form", "filed") if k in r}
                        for r in rows if (r.get("form") in FORMS or taxonomy == "dei") and str(r.get("end", "")) >= cutoff]
                if keep:
                    units[unit] = keep
            if units:
                kept[tag] = {"units": units}
        if kept:
            out_facts[taxonomy] = kept
    return {"cik": payload.get("cik"), "entityName": payload.get("entityName"), "facts": out_facts,
            "_trimmed": {"by": "company_precache.py", "tags": "frontend/lib/xbrlTags.json", "keep_years": keep_years,
                         "taxonomies": sorted(out_facts)}}


def precache_company_facts(out: Path, tickers: Optional[list[str]] = None, client: Optional[SecClient] = None,
                           now: Optional[datetime] = None) -> dict:
    """Write data/company_facts_<TICKER>.json for each archetype. Fail-soft: an SEC error skips that ticker."""
    client = client or SecClient()
    tickers = tickers or list(ARCHETYPES)
    written: list[str] = []
    errors: list[dict] = []
    try:
        table = client.get_json(TICKERS_URL)
        cik_by = {str(r["ticker"]).upper(): int(r["cik_str"]) for r in table.values() if isinstance(r, dict) and "ticker" in r}
    except (SecError, KeyError, ValueError, AttributeError) as e:
        return {"written": [], "ciks": {}, "errors": [{"step": "tickers", "error": f"{type(e).__name__}: {str(e)[:200]}"}]}
    stamp = (now or datetime.now(timezone.utc)).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    for t in tickers:
        cik = cik_by.get(t.upper())
        if cik is None:
            errors.append({"step": f"facts:{t}", "error": "ticker not in SEC's ticker list"})
            continue
        try:
            payloads = [client.get_json(FACTS_URL.format(cik=cik))]
            for old in PREDECESSORS.get(t.upper(), []):
                payloads.append(client.get_json(FACTS_URL.format(cik=old)))
            body = trim_company_facts(merge_company_facts(*payloads))
            if len(payloads) > 1:
                body["_trimmed"]["combined_ciks"] = [cik, *PREDECESSORS[t.upper()]]
        except SecError as e:
            errors.append({"step": f"facts:{t}", "error": str(e)[:200]})
            continue
        body["_trimmed"]["retrieved_at"] = stamp
        dest = out / facts_file(t)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(json.dumps(body, separators=(",", ":"), allow_nan=False))
        written.append(t)
    return {"written": written, "errors": errors,
            "ciks": {t.upper(): [cik_by[t.upper()], *PREDECESSORS.get(t.upper(), [])] for t in tickers if t.upper() in cik_by}}
