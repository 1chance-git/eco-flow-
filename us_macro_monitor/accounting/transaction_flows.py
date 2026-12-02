"""Double-entry sector transaction ledger (BLOCK E, PART 3).

Every transaction posts ``+amount`` to the receiver and ``-amount`` to the
payer for its instrument, so for every transaction j: SUM_s(Transaction_s,j)=0.
Entries without a verified counterparty are booked against the explicit
``unallocated`` suspense account -- never an invented sector, never dropped.

DTS classification rules map Treasury cash categories to counterparty sectors.
Only rules that are true by construction (e.g. Federal Reserve earnings
remittances come from the Fed) are marked ``counterparty_verified``; sector
inferences from category names are ``provisional``.
"""
from __future__ import annotations

import hashlib
import re
from collections import defaultdict
from dataclasses import dataclass
from typing import Iterable, Optional

from ..models import LEDGER_ACCOUNTS, UNALLOCATED, QualityStatus, ReconciliationResidual, SectorTransaction
from ..storage.db import Store
from .discrepancy_tracking import DTS_ROUNDING_T, make_residual


class LedgerError(ValueError):
    pass


@dataclass(frozen=True)
class Rule:
    pattern: str
    counterparty: str
    instrument: str
    transaction_type: str
    verified: bool
    subledger: str = ""


# Deposits: counterparty is the PAYER; receiver is us_treasury.
DEPOSIT_RULES: tuple[Rule, ...] = (
    Rule(r"^PUBLIC_DEBT_CASH_ISSUES", UNALLOCATED, "treasury_securities", "financial", False),
    Rule(r"^FEDERAL_RESERVE_EARNINGS", "federal_reserve", "fed_remittance", "nonfinancial", True),
    Rule(r"^TAXES_CORPORATE", "households_nonfinancial_firms", "tax_payment", "nonfinancial", False,
         "nonfinancial_firms"),
    Rule(r"^TAXES_(WITHHELD_INDIVIDUAL|NON_WITHHELD|ESTATE|RAILROAD|FEDERAL_UNEMPLOYMENT)",
         "households_nonfinancial_firms", "tax_payment", "nonfinancial", False, "households"),
    Rule(r"^TAXES_", "households_nonfinancial_firms", "tax_payment", "nonfinancial", False, "unspecified"),
)
# Withdrawals: counterparty is the RECEIVER; payer is us_treasury.
WITHDRAWAL_RULES: tuple[Rule, ...] = (
    Rule(r"^PUBLIC_DEBT_CASH_REDEMP", UNALLOCATED, "treasury_securities", "financial", False),
    Rule(r"^INTEREST_ON_TREASURY_SECURITIES", UNALLOCATED, "interest_payment", "nonfinancial", False),
    Rule(r"^TAXES_.*REFUNDS", "households_nonfinancial_firms", "tax_refund", "nonfinancial", False, "mixed"),
    Rule(r"^(SSA|SOCIAL_SECURITY)", "households_nonfinancial_firms", "transfer", "nonfinancial", False, "households"),
)
DEFAULT_RULE = Rule(r".*", UNALLOCATED, "government_cash_flow", "nonfinancial", False)


def classify(category_slug: str, rules: tuple[Rule, ...]) -> Rule:
    for r in rules:
        if re.search(r.pattern, category_slug):
            return r
    return DEFAULT_RULE


def tx_id(*parts: str) -> str:
    return hashlib.sha1("|".join(parts).encode()).hexdigest()[:20]


class Ledger:
    def __init__(self) -> None:
        self.transactions: list[SectorTransaction] = []
        # (account, instrument, date) -> net posting
        self.postings: dict[tuple[str, str, str], float] = defaultdict(float)
        self._ids: set[str] = set()

    def post(self, t: SectorTransaction) -> None:
        if t.payer_sector not in LEDGER_ACCOUNTS or t.receiver_sector not in LEDGER_ACCOUNTS:
            raise LedgerError(f"{t.transaction_id}: unknown sector")
        if t.payer_sector == t.receiver_sector:
            raise LedgerError(f"{t.transaction_id}: payer == receiver")
        if t.amount is None:
            raise LedgerError(f"{t.transaction_id}: missing amount (store as missing obs, not as a transaction)")
        if t.unit != "trillions" or t.currency != "USD":
            raise LedgerError(f"{t.transaction_id}: must be USD trillions before posting")
        if t.transaction_id in self._ids:
            raise LedgerError(f"{t.transaction_id}: duplicate transaction")
        self._ids.add(t.transaction_id)
        self.transactions.append(t)
        self.postings[(t.receiver_sector, t.instrument, t.observation_date)] += t.amount
        self.postings[(t.payer_sector, t.instrument, t.observation_date)] -= t.amount

    def post_raw_single_sided(self, account: str, instrument: str, date: str, amount: float) -> None:
        """Test hook to simulate a broken (single-sided) entry."""
        self.postings[(account, instrument, date)] += amount

    def conservation_residuals(self, data_origin: str = "live") -> list[ReconciliationResidual]:
        """For every (instrument, date): SUM over all accounts must be 0."""
        sums: dict[tuple[str, str], float] = defaultdict(float)
        for (_, inst, d), v in self.postings.items():
            sums[(inst, d)] += v
        return [make_residual(f"TRANSACTION_CONSERVATION:{inst}", d, v, 1e-12, {"instrument": inst}, data_origin)
                for (inst, d), v in sorted(sums.items())]

    def net_flow(self, sector: str, date: str, instruments: Optional[Iterable[str]] = None) -> tuple[float, float]:
        """(inflows, outflows) for a sector on a date."""
        inflow = outflow = 0.0
        inst = set(instruments) if instruments else None
        for t in self.transactions:
            if t.observation_date != date or (inst and t.instrument not in inst):
                continue
            if t.receiver_sector == sector:
                inflow += t.amount
            if t.payer_sector == sector:
                outflow += t.amount
        return inflow, outflow


def build_dts_transactions(store: Store, ledger: Ledger) -> dict[str, int]:
    """Post every itemized DTS deposit/withdrawal plus an explicit statistical
    discrepancy entry so Treasury flows equal the official daily totals."""
    from ..ingestion.treasury_dts_client import TGA_DEPOSITS, TGA_WITHDRAWALS
    stats = {"posted": 0, "verified": 0, "unallocated": 0, "provisional": 0, "discrepancy_entries": 0}
    itemized: dict[tuple[str, str], float] = defaultdict(float)
    for kind, rules in (("DEP", DEPOSIT_RULES), ("WDL", WITHDRAWAL_RULES)):
        for sid in store.series_ids(prefix=f"DTS_{kind}:"):
            cat = sid.split(":", 1)[1].split("#")[0]
            rule = classify(cat, rules)
            for o in store.latest_raw(sid):
                if o.normalized_value is None:
                    continue  # missing stays missing; no zero transaction
                payer, receiver = (rule.counterparty, "us_treasury") if kind == "DEP" else (
                    "us_treasury", rule.counterparty)
                status = (QualityStatus.VALIDATED if rule.verified else
                          QualityStatus.UNALLOCATED if rule.counterparty == UNALLOCATED else
                          QualityStatus.PROVISIONAL).value
                ledger.post(SectorTransaction(
                    transaction_id=tx_id("DTS", sid, o.observation_date), observation_date=o.observation_date,
                    instrument="tga_cash", payer_sector=payer, receiver_sector=receiver,
                    amount=o.normalized_value, currency="USD", unit="trillions",
                    transaction_type=rule.transaction_type, source="TREASURY_DTS",
                    counterparty_verified=rule.verified, reconciliation_status=status,
                    classification_rule=f"{rule.pattern}->{rule.counterparty}"
                                        f"{'/' + rule.subledger if rule.subledger else ''}:{rule.instrument}",
                    source_reference=sid))
                itemized[(kind, o.observation_date)] += o.normalized_value
                stats["posted"] += 1
                key = {"validated": "verified", "unallocated": "unallocated", "provisional": "provisional"}[status]
                stats[key] += 1
    # statistical discrepancy: official total - itemized sum, booked vs residual_sector
    for kind, total_sid in (("DEP", TGA_DEPOSITS), ("WDL", TGA_WITHDRAWALS)):
        for o in store.latest_raw(total_sid):
            if o.normalized_value is None or (kind, o.observation_date) not in itemized:
                continue
            gap = o.normalized_value - itemized[(kind, o.observation_date)]
            if abs(gap) < 1e-15:
                continue
            # positive gap on deposits = more cash in than itemized
            inflow = (gap > 0) == (kind == "DEP")
            ledger.post(SectorTransaction(
                transaction_id=tx_id("DTS_DISCREPANCY", kind, o.observation_date), observation_date=o.observation_date,
                instrument="tga_cash", payer_sector="residual_sector" if inflow else "us_treasury",
                receiver_sector="us_treasury" if inflow else "residual_sector", amount=abs(gap), currency="USD",
                unit="trillions", transaction_type="statistical_discrepancy", source="TREASURY_DTS",
                counterparty_verified=False, reconciliation_status=QualityStatus.PROVISIONAL.value,
                classification_rule=f"official_total_minus_itemized_{kind}", source_reference=total_sid))
            stats["discrepancy_entries"] += 1
    return stats


def treasury_cash_stock_flow(store: Store, ledger: Ledger) -> list[ReconciliationResidual]:
    """Sector identity for us_treasury's TGA asset, computed THROUGH the ledger:
    Opening + Inflows - Outflows + Adjustments = Closing."""
    from ..ingestion.treasury_dts_client import TGA_CLOSE, TGA_OPEN
    from .stock_flow_reconciliation import stock_flow_residual
    opn = {o.observation_date: o.normalized_value for o in store.latest_raw(TGA_OPEN)}
    cls = {o.observation_date: o for o in store.latest_raw(TGA_CLOSE)}
    by_date: dict[str, list[SectorTransaction]] = defaultdict(list)
    for t in ledger.transactions:
        if t.instrument == "tga_cash":
            by_date[t.observation_date].append(t)
    out = []
    for d, c in sorted(cls.items()):
        txs = by_date.get(d)
        if not txs:
            continue
        inflow = sum(t.amount for t in txs if t.receiver_sector == "us_treasury")
        outflow = sum(t.amount for t in txs if t.payer_sector == "us_treasury")
        r = stock_flow_residual(opn.get(d), inflow, outflow, 0.0, c.normalized_value)
        out.append(make_residual("SECTOR_SFC:us_treasury:tga", d, r, 2 * DTS_ROUNDING_T,
                                 {"opening": opn.get(d), "inflows": inflow, "outflows": outflow, "adjustments": 0.0,
                                  "closing": c.normalized_value, "n_transactions": len(txs)}, c.data_origin))
    return out


def build_foreign_trade_flows(store: Store, ledger: Ledger) -> list[ReconciliationResidual]:
    """Post BEA exports/imports as quarterly ACTUAL flows (SAAR / 4) between the
    foreign sector and domestic households/firms, and verify NX = X - M."""
    from ..models import Frequency, SeriesKind
    from ..storage.repository import load_series
    out: list[ReconciliationResidual] = []
    ex = load_series(store, "BEA:exports_goods_services", SeriesKind.FLOW, Frequency.QUARTERLY, annualized=True)
    im = load_series(store, "BEA:imports_goods_services", SeriesKind.FLOW, Frequency.QUARTERLY, annualized=True)
    nx = load_series(store, "BEA:net_exports", SeriesKind.FLOW, Frequency.QUARTERLY, annualized=True)
    if ex is None or im is None:
        return out
    origin = store.latest_raw("BEA:exports_goods_services")[-1].data_origin
    exd, imd, nxd = ex.as_dict(), im.as_dict(), (nx.as_dict() if nx else {})
    for d in sorted(set(exd) & set(imd)):
        x, m = exd[d], imd[d]
        if x is not None and m is not None:
            for kind, payer, receiver, amt in (("X", "foreign_sector", "households_nonfinancial_firms", x),
                                               ("M", "households_nonfinancial_firms", "foreign_sector", m)):
                ledger.post(SectorTransaction(
                    transaction_id=tx_id("BEA_TRADE", kind, d.isoformat()), observation_date=d.isoformat(),
                    instrument="goods_services_trade", payer_sector=payer, receiver_sector=receiver,
                    amount=amt / 4, currency="USD", unit="trillions", transaction_type="nonfinancial",
                    source="BEA_NIPA", counterparty_verified=False,
                    reconciliation_status=QualityStatus.PROVISIONAL.value,
                    classification_rule="SAAR/4 quarterly actual; domestic counterpart aggregated",
                    source_reference=f"BEA:{'exports' if kind == 'X' else 'imports'}_goods_services"))
        n = nxd.get(d)
        r = None if None in (x, m, n) else n - (x - m)  # type: ignore[operator]
        out.append(make_residual("NET_EXPORTS_IDENTITY", d.isoformat(), r, 2e-6,
                                 {"exports_saar": x, "imports_saar": m, "net_exports_saar": n}, origin))
    return out
