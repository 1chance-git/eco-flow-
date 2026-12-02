"""Offline payload builders shaped exactly like the live Treasury responses
observed on 2026-12-02 (field names and meta.dataFormats copied from live)."""
from __future__ import annotations

from datetime import date
from typing import Optional

from us_macro_monitor.models import Frequency, RawObservation, SeriesKind
from us_macro_monitor.normalization.series import Series

OCB_FORMATS = {"record_date": "YYYY-MM-DD", "account_type": "String", "close_today_bal": "$1,000,000",
               "open_today_bal": "$1,000,000", "open_month_bal": "$1,000,000", "open_fiscal_year_bal": "$1,000,000",
               "src_line_nbr": "10"}
DW_FORMATS = {"record_date": "YYYY-MM-DD", "account_type": "String", "transaction_type": "String",
              "transaction_catg": "String", "transaction_today_amt": "$1,000,000",
              "transaction_mtd_amt": "$1,000,000", "transaction_fytd_amt": "$1,000,000", "src_line_nbr": "10"}
MTS1_FORMATS = {"record_date": "YYYY-MM-DD", "parent_id": "String", "classification_id": "String",
                "classification_desc": "String", "current_month_gross_rcpt_amt": "$10.20",
                "current_month_gross_outly_amt": "$10.20", "current_month_dfct_sur_amt": "$10.20",
                "record_type_cd": "String"}


def page(data: list[dict], formats: dict, total_pages: int = 1) -> dict:
    return {"data": data, "meta": {"count": len(data), "dataFormats": formats, "labels": {k: k for k in formats},
                                   "total-count": len(data), "total-pages": total_pages}}


def ocb_rows(d: str, open_: int, dep: int, wdl: int, close: int) -> list[dict]:
    """Post-2022 layout: closing value sits in open_today_bal; close_today_bal is 'null'."""
    return [
        {"record_date": d, "account_type": "Treasury General Account (TGA) Opening Balance",
         "open_today_bal": str(open_), "close_today_bal": "null"},
        {"record_date": d, "account_type": "Total TGA Deposits (Table II)", "open_today_bal": str(dep),
         "close_today_bal": "null"},
        {"record_date": d, "account_type": "Total TGA Withdrawals (Table II) (-)", "open_today_bal": str(wdl),
         "close_today_bal": "null"},
        {"record_date": d, "account_type": "Treasury General Account (TGA) Closing Balance",
         "open_today_bal": str(close), "close_today_bal": "null"},
    ]


def dw_row(d: str, ttype: str, catg: str, today: int, mtd: int, fytd: int, total: bool = False) -> dict:
    at = (f"Treasury General Account Total {ttype}" if total else "Treasury General Account (TGA)")
    return {"record_date": d, "account_type": at, "transaction_type": ttype,
            "transaction_catg": "null" if total else catg, "transaction_today_amt": str(today),
            "transaction_mtd_amt": str(mtd), "transaction_fytd_amt": str(fytd), "src_line_nbr": "1"}


def raw(sid: str, d: str, v: Optional[float], unit: str = "millions_usd", vintage: Optional[str] = None,
        source: str = "TEST", freq: str = "daily") -> RawObservation:
    from us_macro_monitor.normalization.units import to_trillions
    n, nu, tr = to_trillions(v, unit)
    return RawObservation(sid, source, d, vintage or d, v, unit, freq, "NSA", n, nu, tr, vintage or d, v is None,
                          "missing" if v is None else "validated", "fixture", "test", "test")


def series(sid: str, vals: list[Optional[float]], start: date = date(2000, 1, 1), freq: Frequency = Frequency.MONTHLY,
           unit: str = "index", kind: SeriesKind = SeriesKind.PRICE, annualized: bool = False) -> Series:
    pts = []
    y, m = start.year, start.month
    for i, v in enumerate(vals):
        if freq == Frequency.MONTHLY:
            d = date(y + (m - 1 + i) // 12, (m - 1 + i) % 12 + 1, 1)
        elif freq == Frequency.QUARTERLY:
            k = m - 1 + 3 * i
            d = date(y + k // 12, k % 12 + 1, 1)
        elif freq == Frequency.WEEKLY:
            d = date.fromordinal(start.toordinal() + 7 * i)
        else:
            d = date.fromordinal(start.toordinal() + i)
        pts.append((d, v))
    return Series(sid, unit, kind, freq, pts, annualized=annualized)
