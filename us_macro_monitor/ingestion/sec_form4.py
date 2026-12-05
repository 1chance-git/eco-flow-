"""SEC Form 4 insider buying vs. selling (BLOCK MICRO-04): reads SEC EDGAR only, nothing is imputed.

Flow: ``submissions/CIK##########.json`` -> the latest Form 4 filings of the trailing 12 months (capped, newest first) -> each filing's
XML -> ``nonDerivativeTransaction`` rows. Only OPEN-MARKET trades count: code ``P`` (purchase) and ``S`` (sale). Tax withholding (``F``),
grants (``A``), option exercises (``M``), gifts (``G``) and everything else are ignored. A trade without a price has no dollar value: it is
counted as ``unpriced`` and left out of the dollar totals (never valued at 0).

Honesty rules the UI relies on:
  * ``window`` states exactly which filing dates were read. With the cap, a busy issuer's 25 filings can cover only weeks, so the
    ``12M`` totals are labelled as covering ``window`` and ``truncated`` says when the cap cut the 12 months short.
  * A Form 4 only counts when its ``issuerCik`` is the company: a company's submissions list also holds Form 4s it filed as a REPORTING
    OWNER in other issuers (TSMC has 100+ of those), which are not insider trades in its own stock.
  * Foreign private issuers (20-F / 40-F filers with no 10-K) are exempt from Section 16: status ``exempt``, not zeros.
"""
from __future__ import annotations

import json
import math
import re
import xml.etree.ElementTree as ET
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

from .sec_client import SecClient, SecError

SUBMISSIONS_URL = "https://data.sec.gov/submissions/CIK{cik:010d}.json"
ARCHIVE_URL = "https://www.sec.gov/Archives/edgar/data/{cik}/{acc_nodash}/{doc}"
INDEX_URL = "https://www.sec.gov/Archives/edgar/data/{cik}/{acc_nodash}/{acc}-index.htm"
MAX_FILINGS = 25
MONTHS = 12
OPEN_MARKET = {"P": "buy", "S": "sell"}
EXEMPT_LABEL = {"20-F": "Exempt (Foreign 20-F Filer)", "40-F": "Exempt (Foreign 40-F Filer)"}
_XSL = re.compile(r"^xslF345X\d+/")


def form4_file(ticker: str) -> str:
    return f"data/company_form4_{ticker.upper()}.json"


def _num(x: Any) -> Optional[float]:
    try:
        v = float(str(x).replace(",", "").strip())
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


@dataclass
class Trade:
    date: str                 # transaction date
    insider: str
    role: str
    side: str                 # "buy" | "sell"
    code: str                 # "P" | "S"
    shares: Optional[float]
    price: Optional[float]
    value: Optional[float]    # shares x price, None when either is missing
    accession: str
    filing_date: str
    url: str                  # EDGAR filing index
    plan_10b5_1: Optional[bool] = None
    security: str = ""


def raw_xml_name(primary_document: str) -> str:
    """submissions list the XSL-rendered HTML view ('xslF345X06/form4.xml'); the raw ownership XML is the same file name without the folder."""
    return _XSL.sub("", primary_document or "")


def filing_urls(cik: int, accession: str, primary_document: str) -> tuple[str, str]:
    nd = accession.replace("-", "")
    return (ARCHIVE_URL.format(cik=cik, acc_nodash=nd, doc=raw_xml_name(primary_document)), INDEX_URL.format(cik=cik, acc_nodash=nd, acc=accession))


# ---- XML ---------------------------------------------------------------------------------------------------------------
def _text(node: Optional[ET.Element], path: str) -> str:
    el = node.find(path) if node is not None else None
    return (el.text or "").strip() if el is not None and el.text else ""


def _role(owner: ET.Element) -> str:
    rel = owner.find("reportingOwnerRelationship")
    if rel is None:
        return "Insider"
    flag = lambda k: _text(rel, k) in ("1", "true")  # noqa: E731
    parts = []
    if flag("isOfficer"):
        parts.append(_text(rel, "officerTitle") or "Officer")
    if flag("isDirector"):
        parts.append("Director")
    if flag("isTenPercentOwner"):
        parts.append("10% Owner")
    if flag("isOther") and not parts:
        parts.append(_text(rel, "otherText") or "Other")
    return ", ".join(parts) or "Insider"


def parse_form4(xml_text: str, accession: str, filing_date: str, cik: int, expect_issuer: Optional[int] = None) -> tuple[list[Trade], Optional[int]]:
    """Return (all non-derivative P/S trades, issuer CIK). If ``expect_issuer`` is given and differs, no trades are returned (the filer was
    a reporting owner here, not the issuer's insider). Derivative tables are never read."""
    root = ET.fromstring(xml_text.lstrip("﻿").strip())
    issuer = _num(_text(root, "issuer/issuerCik"))
    issuer_cik = int(issuer) if issuer is not None else None
    if expect_issuer is not None and issuer_cik != expect_issuer:
        return [], issuer_cik
    owners = root.findall("reportingOwner")
    names = [_text(o, "reportingOwnerId/rptOwnerName") for o in owners if _text(o, "reportingOwnerId/rptOwnerName")]
    insider = " / ".join(names) or "Unknown insider"
    role = _role(owners[0]) if owners else "Insider"
    plan = {"1": True, "true": True, "0": False, "false": False}.get(_text(root, "aff10b5One").lower())
    _, index = filing_urls(cik, accession, "")
    out: list[Trade] = []
    for t in root.findall("nonDerivativeTable/nonDerivativeTransaction"):
        code = _text(t, "transactionCoding/transactionCode").upper()
        if code not in OPEN_MARKET:
            continue
        shares = _num(_text(t, "transactionAmounts/transactionShares/value"))
        price = _num(_text(t, "transactionAmounts/transactionPricePerShare/value"))
        value = shares * price if shares is not None and price is not None and price > 0 else None
        out.append(Trade(date=_text(t, "transactionDate/value"), insider=insider, role=role, side=OPEN_MARKET[code], code=code, shares=shares,
                         price=price if price and price > 0 else None, value=value, accession=accession, filing_date=filing_date, url=index,
                         plan_10b5_1=plan, security=_text(t, "securityTitle/value")))
    return out, issuer_cik


# ---- submissions -> which filings to read ------------------------------------------------------------------------------
def is_foreign_private_issuer(forms: set[str]) -> Optional[str]:
    """'20-F' / '40-F' when the company files those annual forms and no 10-K (Section 16 does not apply to it), else None."""
    if "10-K" in forms or "10-K405" in forms or "10-KT" in forms:
        return None
    for f in ("20-F", "40-F"):
        if f in forms or f + "/A" in forms:
            return f
    return None


def select_form4_filings(submissions: dict | list[tuple[int, dict]], today: date, cap: int = MAX_FILINGS, months: int = MONTHS) -> dict:
    """``submissions`` is one submissions JSON, or [(cik, json), ...] for a company with predecessor registrants (merged, newest first)."""
    sources = submissions if isinstance(submissions, list) else [(0, submissions)]
    start = (today - timedelta(days=round(months * 30.4375))).isoformat()
    rows: list[dict] = []
    forms: list[str] = []
    for cik, sub in sources:
        rec = ((sub.get("filings") or {}).get("recent")) or {}
        fs = list(rec.get("form") or [])
        forms += fs
        for i, f in enumerate(fs):
            if f == "4":
                rows.append({"accession": rec["accessionNumber"][i], "filing_date": rec["filingDate"][i], "primary_document": rec["primaryDocument"][i], "cik": cik})
    rows.sort(key=lambda r: (r["filing_date"], r["accession"]), reverse=True)
    in_window = [r for r in rows if r["filing_date"] >= start]
    picked = in_window[:cap]
    # truncated: the cap stopped us before the 12-month window was exhausted
    return {"filings": picked, "available_in_window": len(in_window), "truncated": len(in_window) > cap, "window_start": start,
            "forms_seen": sorted(set(forms)), "fpi": is_foreign_private_issuer(set(forms))}


# ---- aggregation ---------------------------------------------------------------------------------------------------------
def summarize(trades: list[Trade]) -> dict:
    buys = [t for t in trades if t.side == "buy"]
    sells = [t for t in trades if t.side == "sell"]
    tot = lambda xs: sum(t.value for t in xs if t.value is not None)  # noqa: E731
    purchases, sales = tot(buys), tot(sells)
    ordered = sorted(trades, key=lambda t: (t.date, t.filing_date, t.accession), reverse=True)
    return {
        "insider_purchases_12m_usd": purchases, "insider_sales_12m_usd": sales, "net_insider_flow_12m_usd": purchases - sales,
        "buy_to_sell_ratio": (purchases / sales) if sales > 0 else None,       # None, not infinity, when nobody sold
        "open_market_buys": len(buys), "open_market_sells": len(sells),
        "unpriced_trades": sum(1 for t in trades if t.value is None),
        "recent_trades": [asdict(t) for t in ordered[:5]],
    }


class Form4Client:
    def __init__(self, client: Optional[SecClient] = None) -> None:
        self.c = client or SecClient()

    def fetch_company(self, ticker: str, cik: int | list[int], today: Optional[date] = None, cap: int = MAX_FILINGS) -> dict:
        """``cik`` may be [current, predecessor, ...]: a holding-company reorganization moves new filings to a new CIK while older Form 4s
        stay under the old one. Filings from all of them are merged; a Form 4 counts when its issuer is any of them."""
        ciks = [cik] if isinstance(cik, int) else list(cik)
        cik = ciks[0]
        today = today or date.today()
        stamp = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
        base: dict[str, Any] = {"ticker": ticker.upper(), "cik": cik, "as_of": today.isoformat(), "retrieved_at": stamp, "basis": "REPORTED",
                                "source": "SEC EDGAR submissions + Form 4 XML (open-market P and S only)", "errors": []}
        subs: list[tuple[int, dict]] = []
        for k in ciks:
            try:
                subs.append((k, self.c.get_json(SUBMISSIONS_URL.format(cik=k))))
            except SecError as e:
                if k == cik:
                    return {**base, "status": "unavailable", "detail": str(e)[:200]}
                base["errors"].append({"accession": f"CIK{k}", "error": str(e)[:120]})
        if len(ciks) > 1:
            base["ciks"] = ciks
        sel = select_form4_filings(subs if len(ciks) > 1 else subs[0][1], today, cap)
        if sel["fpi"]:
            return {**base, "status": "exempt", "exempt_label": EXEMPT_LABEL[sel["fpi"]],
                    "detail": f"Foreign private issuers filing {sel['fpi']} are exempt from Section 16 (Form 4) reporting.", "window": None}
        trades: list[Trade] = []
        read = skipped_other_issuer = 0
        for f in sel["filings"]:
            fcik = f.get("cik") or cik
            xml_url, _ = filing_urls(fcik, f["accession"], f["primary_document"])
            try:
                got, issuer = parse_form4(self.c.get_text(xml_url), f["accession"], f["filing_date"], fcik, expect_issuer=None)
                if issuer is not None and issuer not in ciks:
                    got = []
            except (SecError, ET.ParseError) as e:
                base["errors"].append({"accession": f["accession"], "error": f"{type(e).__name__}: {str(e)[:120]}"})
                continue
            read += 1
            if issuer is not None and issuer not in ciks:
                skipped_other_issuer += 1
                continue
            trades.extend(got)
        dates = [f["filing_date"] for f in sel["filings"]]
        window = {"from": min(dates) if dates else None, "to": max(dates) if dates else None, "filings_read": read, "filings_selected": len(sel["filings"]),
                  "available_in_12m": sel["available_in_window"], "truncated": sel["truncated"], "twelve_month_start": sel["window_start"],
                  "other_issuer_skipped": skipped_other_issuer, "cap": cap}
        if not sel["filings"]:
            return {**base, "status": "no_filings", "detail": "No Form 4 filings in the trailing 12 months.", "window": window, **summarize([])}
        return {**base, "status": "ok", "window": window, **summarize(trades)}


def write_form4_snapshots(out: Path, targets: dict[str, int | list[int]], client: Optional[SecClient] = None, today: Optional[date] = None) -> dict:
    """Build-time pre-cache: data/company_form4_<TICKER>.json for each (ticker -> CIK). Fail-soft per ticker."""
    f4 = Form4Client(client)
    written, errors = [], []
    for t, cik in targets.items():
        try:
            body = f4.fetch_company(t, cik, today)
        except Exception as e:  # noqa: BLE001 -- a build never fails on insider data
            errors.append({"step": f"form4:{t}", "error": f"{type(e).__name__}: {str(e)[:200]}"})
            continue
        if body["status"] == "unavailable":
            errors.append({"step": f"form4:{t}", "error": body.get("detail", "unavailable")})
            continue
        dest = out / form4_file(t)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(json.dumps(body, separators=(",", ":"), allow_nan=False))
        written.append(t)
    return {"written": written, "errors": errors}
