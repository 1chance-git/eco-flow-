"""BLOCK C -- unit & frequency normalization equations."""
from datetime import date

import pytest

from tests.helpers import series
from us_macro_monitor.models import Frequency, SeriesKind
from us_macro_monitor.normalization import frequencies as fq
from us_macro_monitor.normalization.observation_dates import fiscal_month_to_calendar, wednesday_on_or_before
from us_macro_monitor.normalization.series import AnnualizationError, Series
from us_macro_monitor.normalization.units import UnitError, parse_numeric, to_trillions


@pytest.mark.parametrize("v,unit,expected", [(2.5e12, "usd", 2.5), (2_500_000, "millions_usd", 2.5),
                                             (2500, "billions_usd", 2.5), (2.5, "trillions_usd", 2.5)])
def test_unit_conversions(v, unit, expected):
    assert to_trillions(v, unit)[0] == pytest.approx(expected)


def test_parse_numeric():
    assert parse_numeric("1,234.5") == 1234.5
    assert parse_numeric("null") is None and parse_numeric(".") is None and parse_numeric("") is None


def _daily(vals, start=date(2026, 11, 2), unit="trillions_usd"):
    return Series("d", unit, SeriesKind.FLOW, Frequency.DAILY,
                  [(date.fromordinal(start.toordinal() + i), v) for i, v in enumerate(vals)])


def test_daily_net_avg7_and_run_rates():
    dep, wdl = _daily([0.3] * 8), _daily([0.1] * 7 + [0.5])
    dep.series_id, wdl.series_id = "dep", "wdl"
    net = fq.daily_net(dep, wdl)
    assert net.points[0][1] == pytest.approx(0.2) and net.points[7][1] == pytest.approx(-0.2)
    avg = fq.trailing_average(net, 7)
    assert avg.points[5][1] is None
    assert avg.points[6][1] == pytest.approx(0.2)
    assert avg.points[7][1] == pytest.approx((0.2 * 6 - 0.2) / 7)
    assert fq.business_day_run_rate(net).points[0][1] == pytest.approx(0.2 * 252)
    arr = fq.calendar_annualized(net, date(2026, 11, 2), date(2026, 11, 9))
    assert arr == pytest.approx(sum(v for _, v in net.points) / 8 * 365.2425)


def test_monthly_times_12_and_aggregation():
    m = series("R", [0.4, 0.5, 0.3], freq=Frequency.MONTHLY, unit="trillions_usd", kind=SeriesKind.FLOW)
    assert [v for _, v in fq.monthly_times_12(m).points] == pytest.approx([4.8, 6.0, 3.6])
    d = _daily([1.0] * 31, start=date(2026, 1, 1))
    mo = fq.aggregate_flow(d, Frequency.MONTHLY)
    assert mo.points == [(date(2026, 1, 31), 31.0)]
    ann = fq.annualized_equivalent(mo)
    assert ann.points[0][1] == pytest.approx(31 * 365.2425 / 31)
    with pytest.raises(AnnualizationError):
        fq.annualized_equivalent(ann)  # never twice


def test_aggregation_missing_day_gives_null():
    d = _daily([1.0, None, 1.0], start=date(2026, 1, 1))
    assert fq.aggregate_flow(d, Frequency.MONTHLY).points[0][1] is None


def test_stocks_average_and_period_end():
    s = Series("M2", "trillions_usd", SeriesKind.STOCK, Frequency.MONTHLY,
               [(date(2026, 1, 1), 21.0), (date(2026, 2, 1), 22.0), (date(2026, 3, 1), None)])
    assert fq.average_stock(s, Frequency.QUARTERLY).points == [(date(2026, 1, 1), 21.5)]
    assert fq.period_end_stock(s, Frequency.QUARTERLY).points == [(date(2026, 1, 1), 22.0)]


def test_growth_equations():
    s = series("CPI", [100 * 1.01 ** i for i in range(25)])
    y = fq.yoy(s)
    assert y.points[11][1] is None and y.points[12][1] == pytest.approx((1.01 ** 12 - 1) * 100)
    m3 = fq.three_month_annualized(s)
    assert m3.points[3][1] == pytest.approx(((1.01 ** 3) ** 4 - 1) * 100)


def test_quarterly_stock_change_x4_tagged():
    s = series("D", [10.0, 10.5, 10.2], freq=Frequency.QUARTERLY, unit="trillions_usd", kind=SeriesKind.STOCK)
    c = fq.quarterly_annualized_stock_change(s)
    assert c.points[0][1] is None and c.points[1][1] == pytest.approx(2.0) and c.points[2][1] == pytest.approx(-1.2)
    assert any("includes_valuation" in p for p in c.provenance)


def test_saar_to_quarter_actual_divides():
    gdp = series("GDP", [28.0], freq=Frequency.QUARTERLY, unit="trillions_usd", kind=SeriesKind.FLOW,
                 annualized=True)
    assert fq.saar_to_quarter_actual(gdp).points[0][1] == pytest.approx(7.0)


def test_dates():
    assert fiscal_month_to_calendar(2027, "October") == date(2026, 10, 31)
    assert fiscal_month_to_calendar(2027, "September") == date(2027, 9, 30)
    assert wednesday_on_or_before(date(2026, 12, 2)) == date(2026, 12, 2)
    assert wednesday_on_or_before(date(2026, 12, 1)) == date(2026, 11, 25)


def test_align_no_lookahead():
    s = Series("T", "trillions_usd", SeriesKind.STOCK, Frequency.DAILY,
               [(date(2026, 11, 24), 1.0), (date(2026, 11, 26), 2.0)])
    a = fq.align_to_dates(s, [date(2026, 11, 25)])
    assert a.points[0][1] == 1.0  # uses 11-24, never the future 11-26


def test_unknown_unit_rejected():
    with pytest.raises(UnitError):
        to_trillions(1.0, "furlongs")
