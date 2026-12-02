"""Four automated risk gauges (BLOCK F, PART 4).

Composite gauges are only scored when EVERY weighted component has a valid
z-score at t. Missing inputs are reported in ``missing_inputs`` and the gauge
is ``awaiting_data`` -- weights are never silently renormalized and missing
values are never imputed.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Optional

from ..models import Frequency, QualityStatus, RiskGauge, SeriesKind
from ..normalization import frequencies as fq
from ..normalization.series import Series, combine
from . import standardization as stdz
from .capital_allocation import nonresidential_investment, pas, sppi, upr


@dataclass
class Component:
    name: str
    series: Optional[Series]
    weight: float
    sign: float = 1.0          # -1 implements Z(-X)
    required_inputs: tuple[str, ...] = ()


def _neg(s: Series) -> Series:
    return s.derive(f"-{s.series_id}", [(d, None if v is None else -v) for d, v in s.points])


def composite_gauge(gauge_id: str, components: list[Component], frequency: Frequency,
                    explanatory: Optional[dict[str, Optional[Series]]] = None,
                    lookback: Optional[int] = None, extra_missing: Optional[list[str]] = None,
                    available: Optional[set[str]] = None) -> list[RiskGauge]:
    """``available`` = raw inputs actually present; only absent ones are reported missing."""
    L = lookback or stdz.LOOKBACK[frequency]
    available = available or set()
    missing = [i for c in components if c.series is None for i in (c.required_inputs or (c.name,))
               if i not in available]
    if any(c.series is None for c in components) and not missing:
        missing = [c.name for c in components if c.series is None]
    missing += extra_missing or []
    explanatory = explanatory or {}
    expl_latest = {k: (None if s is None or not s.points else
                       {"date": s.points[-1][0].isoformat(), "value": s.points[-1][1], "unit": s.unit})
                   for k, s in explanatory.items()}
    zmaps: dict[str, dict[date, Optional[float]]] = {}
    for c in components:
        if c.series is not None:
            s = c.series if c.sign > 0 else _neg(c.series)
            zmaps[c.name] = dict(stdz.rolling_z(s, L))
    if missing or not zmaps:
        latest_components = {c.name: _latest(zmaps.get(c.name), c) for c in components}
        latest_components["explanatory"] = expl_latest
        return [RiskGauge(gauge_id, date.today().isoformat(), None, None, QualityStatus.AWAITING_DATA.value,
                          "unknown", latest_components, "rolling_weighted_zscore", L, "unavailable",
                          sorted(set(missing)), QualityStatus.AWAITING_DATA.value)]
    dates = sorted(set().union(*[set(m) for m in zmaps.values()]))
    scores: list[tuple[date, Optional[float]]] = []
    for d in dates:
        zs = [zmaps[c.name].get(d) for c in components]
        scores.append((d, None if any(z is None for z in zs) else
                       sum(c.weight * z for c, z in zip(components, zs))))  # type: ignore[misc]
    pct = dict(stdz.expanding_percentile(scores))
    out: list[RiskGauge] = []
    history: list[Optional[float]] = []
    for d, sc in scores:
        history.append(sc)
        comps = {c.name: {"z": zmaps[c.name].get(d), "weight": c.weight, "sign": "negated" if c.sign < 0 else "as_is",
                          "value": _value_at(c.series, d)} for c in components}
        n_valid = min(_valid_count(c.series, d, L) for c in components)
        conf = "high" if n_valid >= L else "medium" if n_valid >= L * stdz.MIN_FRACTION else "unavailable"
        p = pct.get(d)
        out.append(RiskGauge(
            gauge_id, d.isoformat(), sc, p,
            stdz.classify_percentile(p) if sc is not None else QualityStatus.AWAITING_DATA.value,
            stdz.direction(history), comps, "rolling_weighted_zscore", L, conf if sc is not None else "unavailable",
            [c.name for c in components if zmaps[c.name].get(d) is None],
            (QualityStatus.VALIDATED if sc is not None else QualityStatus.MISSING).value))
    if out:
        out[-1].components["explanatory"] = expl_latest
    return out


def _latest(zmap: Optional[dict[date, Optional[float]]], c: Component) -> dict:
    if not zmap:
        return {"z": None, "weight": c.weight, "available": False}
    valid = [(d, z) for d, z in sorted(zmap.items()) if z is not None]
    return {"z": valid[-1][1] if valid else None, "date": valid[-1][0].isoformat() if valid else None,
            "weight": c.weight, "available": True}


def _value_at(s: Optional[Series], d: date) -> Optional[float]:
    return None if s is None else s.as_dict().get(d)


def _valid_count(s: Optional[Series], d: date, L: int) -> int:
    if s is None:
        return 0
    pts = [v for pd_, v in s.points if pd_ <= d][-L:]
    return sum(1 for v in pts if v is not None)


# ---- 4.1 Inflation heat -----------------------------------------------------
def inflation_heat(cpi: Optional[Series], pce: Optional[Series], m2: Optional[Series] = None,
                   m2v: Optional[Series] = None) -> list[RiskGauge]:
    comps = [
        Component("CPI_YoY", fq.yoy(cpi, "CPI_YoY") if cpi else None, 0.30, required_inputs=("CPIAUCSL",)),
        Component("PCE_YoY", fq.yoy(pce, "PCE_YoY") if pce else None, 0.30, required_inputs=("PCEPI",)),
        Component("CPI_3M", fq.three_month_annualized(cpi, "CPI_3M") if cpi else None, 0.20,
                  required_inputs=("CPIAUCSL",)),
        Component("PCE_3M", fq.three_month_annualized(pce, "PCE_3M") if pce else None, 0.20,
                  required_inputs=("PCEPI",)),
    ]
    expl = {"M2_YoY_transmission": fq.yoy(m2, "M2_YoY") if m2 else None, "M2V_transmission": m2v}
    have = {n for n, v in (("CPIAUCSL", cpi), ("PCEPI", pce)) if v is not None}
    return composite_gauge("inflation_heat", comps, Frequency.MONTHLY, expl, available=have)


# ---- 4.2 Debt-service burden --------------------------------------------------
def debt_service_burden(federal_interest_burden: Optional[Series], interest_ann_q: Optional[Series],
                        gdp: Optional[Series], nonfinancial_debt: Optional[Series],
                        bcnsdodns: Optional[Series] = None, tdsp: Optional[Series] = None,
                        household_debt: Optional[Series] = None,
                        all_sector_debt: Optional[Series] = None) -> list[RiskGauge]:
    """Leverage component = DOMESTIC NONFINANCIAL debt (FRED TCMDODNS) / GDP. It excludes
    financial-sector debt, so credit intermediated through banks/funds is not double-counted.
    Context sub-gauges only: all-sector TCMDO/GDP, household CMDEBT/GDP (households &
    nonprofits -- not total credit market debt) and nonfinancial-corporate BCNSDODNS/GDP."""
    def pct_of_gdp(num: Optional[Series], sid: str) -> Optional[Series]:
        if num is None or gdp is None:
            return None
        return combine(num, gdp, lambda a, b: a / b * 100 if b else None, sid, unit="percent",
                       kind=SeriesKind.RATIO, check_units=True)
    # InterestToGDP compares NSA cash interest (annualized-equivalent) with SAAR GDP;
    # both are annual-rate $T. Documented SA/NSA mix (interest has little seasonality).
    interest_to_gdp = pct_of_gdp(interest_ann_q, "InterestToGDP")
    debt_to_gdp = pct_of_gdp(nonfinancial_debt, "NonfinancialDebtToGDP")
    all_to_gdp = pct_of_gdp(all_sector_debt, "AllSectorDebtToGDP")
    corp_to_gdp = pct_of_gdp(bcnsdodns, "CorporateDebtToGDP")
    hh_to_gdp = pct_of_gdp(household_debt, "HouseholdDebtToGDP")
    comps = [
        Component("FederalInterestBurden", federal_interest_burden, 0.50,
                  required_inputs=("MTS_INTEREST_GROSS", "MTS_RECEIPTS")),
        Component("InterestToGDP", interest_to_gdp, 0.30, required_inputs=("MTS_INTEREST_GROSS", "GDP")),
        Component("NonfinancialDebtToGDP", debt_to_gdp, 0.20, required_inputs=("TCMDODNS", "GDP")),
    ]
    expl = {"AllSectorDebtToGDP_subgauge": all_to_gdp,
            "CorporateDebtToGDP_subgauge": corp_to_gdp, "HouseholdDebtToGDP_subgauge": hh_to_gdp,
            "TDSP_household_subgauge": tdsp,
            "FederalInterestBurden_series": federal_interest_burden}
    have = {n for n, v in (("MTS_INTEREST_GROSS", interest_ann_q), ("MTS_RECEIPTS", federal_interest_burden),
                           ("GDP", gdp), ("TCMDODNS", nonfinancial_debt)) if v is not None}
    return composite_gauge("debt_service_burden", comps, Frequency.QUARTERLY, expl, available=have)


# ---- 4.3 Yield curve / Treasury liquidity stress ------------------------------
def yield_liquidity_stress(dgs10: Optional[Series], dgs2: Optional[Series], walcl: Optional[Series],
                           tga_daily: Optional[Series], totbkcr: Optional[Series],
                           fedfunds: Optional[Series] = None, wresbal: Optional[Series] = None,
                           rrp: Optional[Series] = None) -> list[RiskGauge]:
    yc = walcl_g = impulse = credit_g = None
    if walcl is not None:
        wdates = walcl.dates()
        if dgs10 is not None and dgs2 is not None:
            a10 = fq.align_to_dates(dgs10, wdates, "DGS10_w")
            a2 = fq.align_to_dates(dgs2, wdates, "DGS2_w")
            yc = combine(a10, a2, lambda a, b: a - b, "YC", unit="percent", kind=SeriesKind.RATE)
        walcl_g = fq.growth_lag(walcl, 52, 1.0, "WALCL_Growth")
        if tga_daily is not None:
            if tga_daily.unit != walcl.unit:
                raise ValueError("TGA and WALCL must both be in USD trillions")
            tw = fq.align_to_dates(tga_daily, wdates, "TGA_weekly", max_staleness_days=4)
            wd = walcl.as_dict()
            pts = []
            for i, (d, v) in enumerate(tw.points):
                prev = tw.points[i - 1][1] if i else None
                w = wd.get(d)
                pts.append((d, None if v is None or prev is None or not w else -((v - prev) / w) * 10000))
            impulse = Series("TGAImpulse", "basis_points", SeriesKind.RATIO, Frequency.WEEKLY, pts,
                             provenance=["TGA_weekly", walcl.series_id])
        if totbkcr is not None:
            tb = fq.align_to_dates(totbkcr, wdates, "TOTBKCR_w")
            credit_g = fq.growth_lag(tb, 52, 1.0, "BankCreditGrowth")
    comps = [
        Component("YC", yc, 0.30, -1.0, ("DGS10", "DGS2", "WALCL")),
        Component("WALCL_Growth", walcl_g, 0.25, -1.0, ("WALCL",)),
        Component("TGAImpulse", impulse, 0.25, -1.0, ("TGA", "WALCL")),
        Component("BankCreditGrowth", credit_g, 0.20, -1.0, ("TOTBKCR", "WALCL")),
    ]
    expl = {"FEDFUNDS": fedfunds, "WRESBAL": wresbal, "RRPONTSYD": rrp}
    # 520 weekly lookback, minimum 260 observations (= 50%)
    have = {n for n, v in (("DGS10", dgs10), ("DGS2", dgs2), ("WALCL", walcl), ("TGA", tga_daily),
                           ("TOTBKCR", totbkcr)) if v is not None}
    return composite_gauge("yield_curve_treasury_liquidity_stress", comps, Frequency.WEEKLY, expl, available=have)


# ---- 4.4 Speculative vs productive capital (component view) ---------------------
def speculative_vs_productive(bcnsdodns: Optional[Series], structures: Optional[Series],
                              equipment: Optional[Series], ipp: Optional[Series], gdp: Optional[Series],
                              profits_after_tax: Optional[Series], undistributed: Optional[Series],
                              household_debt: Optional[Series] = None,
                              economy_wide_debt: Optional[Series] = None,
                              nonfinancial_debt: Optional[Series] = None) -> list[RiskGauge]:
    """Three indicators exposed SEPARATELY; no arbitrary composite score."""
    L = stdz.LOOKBACK[Frequency.QUARTERLY]
    missing: list[str] = []
    pi = None
    if structures and equipment and ipp:
        pi = nonresidential_investment(structures, equipment, ipp)
    else:
        missing += [n for n, s in (("BEA:nonresidential_structures", structures),
                                   ("BEA:equipment_investment", equipment),
                                   ("BEA:intellectual_property", ipp)) if s is None]
    indicators: dict[str, Optional[Series]] = {
        "SPPI_leverage_vs_investment_proxy": sppi(bcnsdodns, pi) if bcnsdodns and pi else None,
        "ProductiveAllocation": pas(pi, gdp) if pi and gdp else None,
        "ProfitReinvestment": upr(undistributed, profits_after_tax) if undistributed and profits_after_tax else None,
    }
    if bcnsdodns is None:
        missing.append("BCNSDODNS")
    if gdp is None:
        missing.append("GDP")
    if profits_after_tax is None:
        missing.append("BEA:corporate_profits_aftertax")
    if undistributed is None:
        missing.append("BEA:undistributed_profits")
    comps: dict = {}
    latest_date = None
    for name, s in indicators.items():
        if s is None or not s.points:
            comps[name] = {"value": None, "z": None, "percentile": None, "classification": "unavailable"}
            continue
        z = stdz.rolling_z(s, L)
        p = dict(stdz.expanding_percentile(z))
        d, v = s.points[-1]
        latest_date = max(latest_date or d, d)
        comps[name] = {"date": d.isoformat(), "value": v, "z": z[-1][1], "percentile": p.get(d),
                       "classification": stdz.classify_percentile(p.get(d))}
    comps["labels"] = {"SPPI_leverage_vs_investment_proxy":
                       "Leverage-vs-productive-investment PROXY; not a direct measure of speculation"}
    comps["leverage_context_trillions_usd"] = {
        name: (None if s is None else {"date": s.points[-1][0].isoformat(), "value": s.points[-1][1]})
        for name, s in (("household_debt (CMDEBT)", household_debt),
                        ("nonfinancial_corporate_debt (BCNSDODNS)", bcnsdodns),
                        ("domestic_nonfinancial_debt (TCMDODNS)", nonfinancial_debt),
                        ("all_sector_debt (TCMDO)", economy_wide_debt))}
    status = QualityStatus.AWAITING_DATA.value if missing else QualityStatus.VALIDATED.value
    return [RiskGauge("speculative_vs_productive_capital", (latest_date or date.today()).isoformat(), None, None,
                      "component_view" if not missing else QualityStatus.AWAITING_DATA.value, "unknown", comps,
                      "separate_indicators_no_composite", L,
                      "unavailable" if missing else "medium", sorted(set(missing)), status)]
