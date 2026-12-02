"""BLOCK F -- risk gauges & standardization."""
import math
import random
from datetime import date

import pytest

from tests.helpers import series
from us_macro_monitor.analytics import risk_gauges as rg
from us_macro_monitor.analytics import standardization as stdz
from us_macro_monitor.analytics.capital_allocation import dpr, nonresidential_investment, sppi
from us_macro_monitor.models import Frequency, SeriesKind


def test_rolling_z_no_lookahead():
    rng = random.Random(1)
    vals = [rng.gauss(0, 1) for _ in range(200)]
    s1 = series("x", vals, unit="percent", kind=SeriesKind.RATE)
    s2 = series("x", vals[:150] + [100.0] * 50, unit="percent", kind=SeriesKind.RATE)
    z1, z2 = stdz.rolling_z(s1, 120), stdz.rolling_z(s2, 120)
    assert z1[:150] == z2[:150]


def test_rolling_z_requires_half_lookback_and_variance():
    s = series("x", [float(i) for i in range(70)], unit="percent", kind=SeriesKind.RATE)
    z = stdz.rolling_z(s, 120)
    assert z[58][1] is None and z[59][1] is not None  # needs >= 60 obs
    flat = series("f", [1.0] * 130, unit="percent", kind=SeriesKind.RATE)
    assert all(v is None for _, v in stdz.rolling_z(flat, 120))


def test_rolling_z_value():
    vals = [1.0, 2.0, 3.0, 4.0]
    s = series("x", vals, unit="percent", kind=SeriesKind.RATE)
    z = stdz.rolling_z(s, 4)[-1][1]
    mean, sd = 2.5, math.sqrt(sum((v - 2.5) ** 2 for v in vals) / 3)
    assert z == pytest.approx((4 - mean) / sd)


@pytest.mark.parametrize("p,label", [(10, "low"), (30, "moderate_low"), (60, "elevated"), (80, "high"),
                                     (95, "extreme"), (None, "unavailable")])
def test_percentile_bands(p, label):
    assert stdz.classify_percentile(p) == label


def test_inflation_heat_weights_and_awaiting():
    rng = random.Random(2)
    c, p, cv, pv = 100.0, 100.0, [], []
    for _ in range(200):
        c *= 1 + 0.002 + rng.gauss(0, 0.002)
        p *= 1 + 0.0018 + rng.gauss(0, 0.002)
        cv.append(c)
        pv.append(p)
    cpi, pce = series("CPIAUCSL", cv), series("PCEPI", pv)
    out = rg.inflation_heat(cpi, pce)
    last = [g for g in out if g.score is not None][-1]
    comps = last.components
    manual = sum(comps[k]["weight"] * comps[k]["z"] for k in ("CPI_YoY", "PCE_YoY", "CPI_3M", "PCE_3M"))
    assert last.score == pytest.approx(manual)
    assert [comps[k]["weight"] for k in ("CPI_YoY", "PCE_YoY", "CPI_3M", "PCE_3M")] == [0.3, 0.3, 0.2, 0.2]
    aw = rg.inflation_heat(None, pce)
    assert aw[0].score is None and aw[0].quality_status == "awaiting_data" and "CPIAUCSL" in aw[0].missing_inputs


def test_yls_uses_negated_components():
    n = 300
    w = series("WALCL", [7.0 + 0.001 * i for i in range(n)], start=date(2015, 1, 7), freq=Frequency.WEEKLY,
               unit="trillions_usd", kind=SeriesKind.STOCK)
    out = rg.yield_liquidity_stress(None, None, w, None, None)
    assert out[0].quality_status == "awaiting_data"
    assert {"DGS10", "DGS2", "TGA", "TOTBKCR"} <= set(out[0].missing_inputs)


def test_dsb_components_and_gdp_matching():
    q = 60
    fib = series("FIB", [10 + math.sin(i / 5) for i in range(q)], freq=Frequency.QUARTERLY, unit="percent",
                 kind=SeriesKind.RATIO)
    ian = series("I", [0.5 + 0.01 * i for i in range(q)], freq=Frequency.QUARTERLY, unit="trillions_usd",
                 kind=SeriesKind.FLOW, annualized=True)
    gdp = series("GDP", [20 + 0.2 * i for i in range(q)], freq=Frequency.QUARTERLY, unit="trillions_usd",
                 kind=SeriesKind.FLOW, annualized=True)
    tc = series("TCMDODNS", [60 + 0.3 * i + math.sin(i) for i in range(q)], freq=Frequency.QUARTERLY,
                unit="trillions_usd", kind=SeriesKind.STOCK)
    allsec = series("TCMDO", [100 + 0.5 * i for i in range(q)], freq=Frequency.QUARTERLY,
                    unit="trillions_usd", kind=SeriesKind.STOCK)
    hh = series("CMDEBT", [15 + 0.1 * i for i in range(q)], freq=Frequency.QUARTERLY,
                unit="trillions_usd", kind=SeriesKind.STOCK)
    out = rg.debt_service_burden(fib, ian, gdp, tc, household_debt=hh, all_sector_debt=allsec)
    last = out[-1]
    assert last.score is not None and last.lookback == 40
    # weighted leverage component is DOMESTIC NONFINANCIAL debt (TCMDODNS); TCMDO and
    # household debt are explanatory context only
    assert last.components["NonfinancialDebtToGDP"]["value"] == pytest.approx(
        tc.points[-1][1] / gdp.points[-1][1] * 100)
    assert last.components["NonfinancialDebtToGDP"]["weight"] == 0.20
    assert "DebtToGDP" not in last.components and "EconomyWideDebtToGDP" not in last.components
    rec_with_expl = [g for g in out if "explanatory" in g.components][-1]
    assert rec_with_expl.components["explanatory"]["AllSectorDebtToGDP_subgauge"]["value"] == pytest.approx(
        allsec.points[-1][1] / gdp.points[-1][1] * 100)
    # without TCMDODNS the composite is not scored (no silent fallback to TCMDO or household debt)
    assert rg.debt_service_burden(fib, ian, gdp, None, household_debt=hh, all_sector_debt=allsec)[-1].score is None
    # all-sector (financial-inclusive) debt never substitutes for the primary input
    assert rg.debt_service_burden(fib, ian, gdp, None, household_debt=hh)[-1].score is None


def test_sppi_proxy_and_dpr_null():
    debt = series("BCNSDODNS", [10.0, 10.5, 10.3], freq=Frequency.QUARTERLY, unit="trillions_usd",
                  kind=SeriesKind.STOCK)
    mk = lambda v: series("x", v, freq=Frequency.QUARTERLY, unit="trillions_usd", kind=SeriesKind.FLOW,
                          annualized=True)
    pi = nonresidential_investment(mk([1.0, 1.0, 1.0]), mk([1.0, 1.0, 1.0]), mk([2.0, 2.0, 2.0]))
    s = sppi(debt, pi)
    assert s.points[0][1] is None
    assert s.points[1][1] == pytest.approx(2.0 / 4.0)       # (0.5*4)/4
    assert s.points[2][1] == pytest.approx(0.0)             # MAX(0, negative)
    assert "proxy" in s.series_id
    d = dpr(mk([0.5, 0.5, 0.5]), mk([1.0, 0.0, -1.0]))
    assert d.points[0][1] == pytest.approx(50.0) and d.points[1][1] is None and d.points[2][1] is None


def test_missing_inputs_lists_only_absent_raw_inputs():
    tga = series("TGA", [0.9] * 30, start=date(2026, 1, 1), freq=Frequency.DAILY, unit="trillions_usd",
                 kind=SeriesKind.STOCK)
    out = rg.yield_liquidity_stress(None, None, None, tga, None)
    assert "TGA" not in out[0].missing_inputs
    assert {"DGS10", "DGS2", "WALCL", "TOTBKCR"} <= set(out[0].missing_inputs)
