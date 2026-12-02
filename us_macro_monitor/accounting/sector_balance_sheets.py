"""Five-sector balance sheets + residual sector (BLOCK E, PART 3.2).

Sign convention: asset > 0, liability/equity < 0, so each sector satisfies
SUM(positions) = 0  <=>  Assets = Liabilities + Equity, and each instrument
satisfies SUM over sectors = 0 (every asset has a counterpart claim).

Where an agency does not publish a component (e.g. Fed capital is not in the
spec's inputs), the balancing item is created EXPLICITLY as a labeled
derived position with ``quality_status=provisional``; a sheet missing a core
input is ``awaiting_data`` and is never reported as balanced.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from typing import Optional

from ..models import UNALLOCATED, QualityStatus, ReconciliationResidual, SectorPosition
from .discrepancy_tracking import make_residual

TOL = 1e-9


@dataclass
class SectorBalanceSheet:
    sector: str
    date: str
    positions: list[SectorPosition] = field(default_factory=list)
    missing_inputs: list[str] = field(default_factory=list)

    def add(self, instrument: str, side: str, amount: Optional[float], source: str, verified: bool = False,
            status: str = QualityStatus.VALIDATED.value, note: str = "") -> None:
        if amount is None:
            self.missing_inputs.append(instrument)
            return
        signed = amount if side == "asset" else -amount
        self.positions.append(SectorPosition(self.sector, instrument, self.date, signed, side, source=source,
                                             counterparty_verified=verified, quality_status=status, note=note))

    def total(self, side: str) -> float:
        return sum(abs(p.amount) for p in self.positions if p.side == side and p.amount is not None)

    def imbalance(self) -> float:
        return sum(p.amount for p in self.positions if p.amount is not None)

    def plug_equity(self, label: str, note: str) -> None:
        """Explicit balancing item: Equity = Assets - Liabilities (labeled derived)."""
        if not self.positions:
            return  # nothing to balance; an empty sheet is awaiting_data, never 'balanced'
        gap = self.imbalance()
        self.positions.append(SectorPosition(self.sector, label, self.date, -gap, "equity", source="derived",
                                             quality_status=QualityStatus.PROVISIONAL.value, note=note))

    def check(self, data_origin: str) -> ReconciliationResidual:
        if not self.positions and not self.missing_inputs:
            return make_residual(f"BALANCE_SHEET:{self.sector}", self.date, None, TOL,
                                 {"note": "no positions available"}, data_origin)
        if self.missing_inputs:
            return make_residual(f"BALANCE_SHEET:{self.sector}", self.date, None, TOL,
                                 {"missing_inputs": self.missing_inputs}, data_origin)
        return make_residual(f"BALANCE_SHEET:{self.sector}", self.date, self.imbalance(), TOL,
                             {"assets": self.total("asset"), "liabilities": self.total("liability"),
                              "equity": self.total("equity")}, data_origin)


def counterpart(sheets: list[SectorBalanceSheet], sector: str, instrument: str, side: str, amount: Optional[float],
                source: str, date: str) -> None:
    """Add a counterpart position for an instrument to the holder/issuer sheet (creating
    an ``unallocated`` sheet for unidentified holders)."""
    for s in sheets:
        if s.sector == sector:
            s.add(instrument, side, amount, source, verified=sector != UNALLOCATED,
                  status=(QualityStatus.VALIDATED if sector != UNALLOCATED else QualityStatus.UNALLOCATED).value)
            return
    s = SectorBalanceSheet(sector, date)
    s.add(instrument, side, amount, source, verified=False, status=QualityStatus.UNALLOCATED.value)
    sheets.append(s)


def instrument_conservation(sheets: list[SectorBalanceSheet], data_origin: str) -> list[ReconciliationResidual]:
    """For every instrument j: SUM_s(FinancialPosition_s,j) = 0. Derived equity
    lines are excluded (equity is a residual claim, not a two-sided instrument)."""
    sums: dict[str, float] = defaultdict(float)
    date = sheets[0].date if sheets else ""
    for s in sheets:
        for p in s.positions:
            if p.side != "equity" and p.amount is not None:
                sums[p.instrument] += p.amount
    return [make_residual(f"INSTRUMENT_CONSERVATION:{k}", date, v, TOL, {}, data_origin)
            for k, v in sorted(sums.items())]


def build_balance_sheets(date: str, *, tga: Optional[float], walcl: Optional[float],
                         reserves: Optional[float] = None, rrp: Optional[float] = None,
                         federal_debt: Optional[float] = None, bank_credit: Optional[float] = None,
                         corporate_debt: Optional[float] = None, household_debt: Optional[float] = None
                         ) -> list[SectorBalanceSheet]:
    """All inputs in USD trillions, as of ``date`` (stocks, never annualized)."""
    fed = SectorBalanceSheet("federal_reserve", date)
    tsy = SectorBalanceSheet("us_treasury", date)
    banks = SectorBalanceSheet("commercial_banks", date)
    hnf = SectorBalanceSheet("households_nonfinancial_firms", date)
    foreign = SectorBalanceSheet("foreign_sector", date)
    residual = SectorBalanceSheet("residual_sector", date)
    unalloc = SectorBalanceSheet(UNALLOCATED, date)
    sheets = [fed, tsy, banks, hnf, foreign, residual, unalloc]

    # TGA: Treasury asset / Fed liability -- counterparty verified by definition.
    tsy.add("treasury_general_account", "asset", tga, "TREASURY_DTS", verified=True)
    fed.add("treasury_general_account", "liability", tga, "TREASURY_DTS", verified=True)

    # Fed: total assets (WALCL) held against unidentified issuers; reserves & RRP are
    # liabilities to banks / money funds (residual sector). WALCL != reserves.
    fed.add("fed_total_assets", "asset", walcl, "FRED:WALCL", note="WALCL total assets; issuers unallocated")
    if walcl is not None:
        unalloc.add("fed_total_assets", "liability", walcl, "FRED:WALCL", status=QualityStatus.UNALLOCATED.value)
    if reserves is not None:
        fed.add("bank_reserves", "liability", reserves, "FRED:WRESBAL", verified=True)
        banks.add("bank_reserves", "asset", reserves, "FRED:WRESBAL", verified=True)
    if rrp is not None:
        fed.add("reverse_repo", "liability", rrp, "FRED:RRPONTSYD")
        residual.add("reverse_repo", "asset", rrp, "FRED:RRPONTSYD", note="MMFs/GSEs: omitted entities")
    if not fed.missing_inputs:
        fed.plug_equity("fed_other_liabilities_and_capital",
                        "Derived: WALCL - identified liabilities (currency, other liabilities, capital)")

    # Treasury: securities outstanding held by unidentified holders.
    tsy.add("treasury_securities", "liability", federal_debt, "FRED:GFDEBTN")
    if federal_debt is not None:
        unalloc.add("treasury_securities", "asset", federal_debt, "FRED:GFDEBTN",
                    status=QualityStatus.UNALLOCATED.value)
    if not tsy.missing_inputs:
        tsy.plug_equity("treasury_net_worth", "Derived: cash assets - debt (financial net worth)")

    # Banks
    banks.add("bank_credit", "asset", bank_credit, "FRED:TOTBKCR")
    if bank_credit is not None:
        unalloc.add("bank_credit", "liability", bank_credit, "FRED:TOTBKCR", status=QualityStatus.UNALLOCATED.value)
    if not banks.missing_inputs:
        banks.plug_equity("bank_deposits_funding_and_equity_unidentified",
                          "Derived: deposits/other funding/equity not in BLOCK 01 inputs")

    # Households & nonfinancial firms (separate subledgers via instrument names)
    hnf.add("nonfinancial_corporate_debt", "liability", corporate_debt, "FRED:BCNSDODNS",
            note="subledger: nonfinancial_firms")
    hnf.add("household_credit_market_debt", "liability", household_debt, "FRED:CMDEBT",
            note="subledger: households")
    for inst, amt, src in (("nonfinancial_corporate_debt", corporate_debt, "FRED:BCNSDODNS"),
                           ("household_credit_market_debt", household_debt, "FRED:CMDEBT")):
        if amt is not None:
            unalloc.add(inst, "asset", amt, src, status=QualityStatus.UNALLOCATED.value)
    if not hnf.missing_inputs:
        hnf.plug_equity("hnf_net_worth_unidentified", "Derived: real/financial assets not in BLOCK 01 inputs")

    # Unallocated suspense: by construction holds the counterpart claims; its net is
    # an explicit residual claim on the system (never hidden).
    unalloc.plug_equity("unallocated_net_claims", "Net of unidentified counterparties")
    residual.plug_equity("residual_sector_net", "Omitted entities net position")
    # Foreign stock positions require the International Investment Position, which is
    # outside BLOCK 01 inputs; flows are handled via BEA net exports. Never reported as balanced.
    foreign.missing_inputs.append("international_investment_position")
    return sheets
