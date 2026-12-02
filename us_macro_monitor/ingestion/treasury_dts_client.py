"""Treasury Daily Treasury Statement (DTS) adapter (PART 1.4).

Endpoints:
  /v1/accounting/dts/operating_cash_balance
  /v1/accounting/dts/deposits_withdrawals_operating_cash
  /v1/accounting/dts/federal_tax_deposits        (informational only)
  /v1/accounting/dts/public_debt_transactions    (financing, not revenue)

Rules:
  * daily totals come from ``transaction_today_amt`` only
  * ``transaction_mtd_amt`` / ``transaction_fytd_amt`` are stored as separate
    CUMULATIVE series flagged ``cumulative_crosscheck_only`` and are never summed
  * federal tax deposits are already inside DTS deposits -> never added again
  * public debt cash issues/redemptions are financing flows
"""
from __future__ import annotations

import re
from typing import Optional

from ..models import QualityStatus, RawObservation
from ..normalization.units import parse_numeric, to_trillions
from .treasury_base import TreasuryBase

EP_OCB = "/v1/accounting/dts/operating_cash_balance"
EP_DW = "/v1/accounting/dts/deposits_withdrawals_operating_cash"
EP_FTD = "/v1/accounting/dts/federal_tax_deposits"
EP_PDT = "/v1/accounting/dts/public_debt_transactions"

# Canonical TGA series ids
TGA_OPEN = "DTS_TGA_OPEN"
TGA_CLOSE = "DTS_TGA_CLOSE"
TGA_DEPOSITS = "DTS_TGA_DEPOSITS_TOTAL"
TGA_WITHDRAWALS = "DTS_TGA_WITHDRAWALS_TOTAL"


def slug(s: str) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "_", s).strip("_").upper()


def _date_filter(start: str, end: Optional[str]) -> str:
    f = f"record_date:gte:{start}"
    if end:
        f += f",record_date:lte:{end}"
    return f


class TreasuryDTSClient(TreasuryBase):
    source = "TREASURY_DTS"

    def _obs(self, series_id: str, date: str, raw_text, native_unit: str, endpoint: str, field: str,
             transformation_suffix: str = "") -> RawObservation:
        raw = parse_numeric(raw_text)
        norm, nu, tr = to_trillions(raw, native_unit)
        return RawObservation(
            series_id=series_id, source=self.source, observation_date=date, release_date=date, raw_value=raw,
            native_unit=native_unit, native_frequency="daily", seasonal_adjustment="NSA", normalized_value=norm,
            normalized_unit=nu, transformation=tr + transformation_suffix, vintage_date=date, is_missing=raw is None,
            quality_status=(QualityStatus.MISSING if raw is None else QualityStatus.VALIDATED).value,
            data_origin=self.data_origin, source_endpoint=endpoint, source_field=field,
            raw_text=None if raw_text is None else str(raw_text))

    # ---- operating cash balance ------------------------------------------
    def fetch_operating_cash_balance(self, start: str, end: Optional[str] = None) -> tuple[list[RawObservation], dict]:
        rows, meta = self.fetch_all(EP_OCB, {"filter": _date_filter(start, end), "sort": "record_date"},
                                    ("record_date", "account_type", "open_today_bal", "close_today_bal"))
        return self.parse_operating_cash_balance(rows, meta), meta

    def parse_operating_cash_balance(self, rows: list[dict], meta: dict) -> list[RawObservation]:
        u = meta["units"]
        out: list[RawObservation] = []
        for r in rows:
            at = r["account_type"]
            d = r["record_date"]
            if at == "Treasury General Account (TGA) Opening Balance":
                out.append(self._obs(TGA_OPEN, d, r["open_today_bal"], u["open_today_bal"], EP_OCB, "open_today_bal"))
            elif at == "Treasury General Account (TGA) Closing Balance":
                # Post-2022-04-18 format publishes the closing amount in the open_today_bal
                # column with close_today_bal = null. Prefer close_today_bal when present.
                field = "close_today_bal" if parse_numeric(r.get("close_today_bal")) is not None else "open_today_bal"
                out.append(self._obs(TGA_CLOSE, d, r[field], u[field], EP_OCB, field))
            elif at.startswith("Total TGA Deposits"):
                out.append(self._obs(TGA_DEPOSITS, d, r["open_today_bal"], u["open_today_bal"], EP_OCB,
                                     "open_today_bal"))
            elif at.startswith("Total TGA Withdrawals"):
                out.append(self._obs(TGA_WITHDRAWALS, d, r["open_today_bal"], u["open_today_bal"], EP_OCB,
                                     "open_today_bal"))
            elif at == "Treasury General Account (TGA)":
                # Legacy (pre-2022-04-18) layout: explicit opening and closing columns.
                out.append(self._obs(TGA_OPEN, d, r["open_today_bal"], u["open_today_bal"], EP_OCB, "open_today_bal"))
                out.append(self._obs(TGA_CLOSE, d, r["close_today_bal"], u["close_today_bal"], EP_OCB,
                                     "close_today_bal"))
        return out

    # ---- deposits & withdrawals ------------------------------------------
    def fetch_deposits_withdrawals(self, start: str, end: Optional[str] = None) -> tuple[list[RawObservation], dict]:
        rows, meta = self.fetch_all(EP_DW, {"filter": _date_filter(start, end), "sort": "record_date"},
                                    ("record_date", "transaction_type", "transaction_catg", "transaction_today_amt",
                                     "transaction_mtd_amt", "transaction_fytd_amt"))
        return self.parse_deposits_withdrawals(rows, meta), meta

    def parse_deposits_withdrawals(self, rows: list[dict], meta: dict) -> list[RawObservation]:
        u = meta["units"]
        out: list[RawObservation] = []
        seen: dict[tuple[str, str], int] = {}
        for r in rows:
            d = r["record_date"]
            kind = "DEP" if r["transaction_type"] == "Deposits" else "WDL"
            if r["account_type"].startswith("Treasury General Account Total"):
                base = f"DTS_DW_TOTAL_{kind}"
                # Totals: keep MTD/FYTD as cumulative cross-check series only.
                out.append(self._obs(base + "_MTD", d, r["transaction_mtd_amt"], u["transaction_mtd_amt"], EP_DW,
                                     "transaction_mtd_amt", ":cumulative_crosscheck_only"))
                out.append(self._obs(base + "_FYTD", d, r["transaction_fytd_amt"], u["transaction_fytd_amt"], EP_DW,
                                     "transaction_fytd_amt", ":cumulative_crosscheck_only"))
            else:
                base = f"DTS_{kind}:{slug(r['transaction_catg'])}"
            # Treasury occasionally repeats a category label on one day (distinct src lines).
            key = (base, d)
            seen[key] = seen.get(key, 0) + 1
            sid = base if seen[key] == 1 else f"{base}#L{r.get('src_line_nbr', seen[key])}"
            out.append(self._obs(sid, d, r["transaction_today_amt"], u["transaction_today_amt"], EP_DW,
                                 "transaction_today_amt"))
        return out

    # ---- federal tax deposits (informational) -----------------------------
    def fetch_federal_tax_deposits(self, start: str, end: Optional[str] = None) -> tuple[list[RawObservation], dict]:
        rows, meta = self.fetch_all(EP_FTD, {"filter": _date_filter(start, end), "sort": "record_date"},
                                    ("record_date", "tax_deposit_type", "tax_deposit_today_amt"))
        u = meta["units"]
        out = []
        seen: dict[tuple[str, str], int] = {}
        for r in rows:
            base = f"DTS_FTD_INFO:{slug(r['tax_deposit_type'])}"
            key = (base, r["record_date"])
            seen[key] = seen.get(key, 0) + 1
            sid = base if seen[key] == 1 else f"{base}#L{r.get('src_line_nbr', seen[key])}"
            out.append(self._obs(sid, r["record_date"], r["tax_deposit_today_amt"], u["tax_deposit_today_amt"],
                                 EP_FTD, "tax_deposit_today_amt", ":informational_already_in_dts_deposits"))
        return out, meta

    # ---- public debt transactions (financing) -----------------------------
    def fetch_public_debt_transactions(self, start: str, end: Optional[str] = None
                                       ) -> tuple[list[RawObservation], dict]:
        rows, meta = self.fetch_all(EP_PDT, {"filter": _date_filter(start, end), "sort": "record_date"},
                                    ("record_date", "transaction_type", "security_market", "security_type",
                                     "transaction_today_amt"))
        u = meta["units"]
        out = []
        seen: dict[tuple[str, str], int] = {}
        for r in rows:
            desc = r.get("security_type_desc")
            desc = "" if desc in (None, "null") else f"_{slug(desc)}"
            base = f"DTS_PDT:{slug(r['transaction_type'])}:{slug(r['security_market'])}:{slug(r['security_type'])}{desc}"
            key = (base, r["record_date"])
            seen[key] = seen.get(key, 0) + 1
            sid = base if seen[key] == 1 else f"{base}#L{r.get('src_line_nbr', seen[key])}"
            out.append(self._obs(sid, r["record_date"], r["transaction_today_amt"], u["transaction_today_amt"], EP_PDT,
                                 "transaction_today_amt", ":financing_flow"))
        return out, meta
