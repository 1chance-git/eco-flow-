"""Fiscal flow metrics (PART 2.1 / 2.2) producing NormalizedObservation records."""
from __future__ import annotations

from datetime import date
from typing import Optional

from ..models import Frequency, NormalizedObservation, QualityStatus, SeriesKind
from ..normalization import frequencies as fq
from ..normalization.series import Series, combine


def daily_treasury_metrics(deposits: Series, withdrawals: Series) -> dict[str, Series]:
    net = fq.daily_net(deposits, withdrawals)
    avg7 = fq.trailing_average(net, 7, "treasury_net_cash_flow_avg7obs")
    return {
        "net": net,
        "avg7": avg7,
        "arr_daily": fq.business_day_run_rate(net, "treasury_net_cash_flow_arr_business_day"),
        "arr_7": fq.business_day_run_rate(avg7, "treasury_net_cash_flow_avg7obs_arr_business_day"),
    }


def calendar_arr(net: Series, start: date, end: date) -> Optional[float]:
    return fq.calendar_annualized(net, start, end)


def monthly_deficit(receipts: Series, outlays: Series) -> Series:
    """F_m = O_m - R_m (positive = deficit)."""
    return combine(outlays, receipts, lambda o, r: o - r, "treasury_monthly_deficit")


def monthly_fiscal_observations(receipts: Series, outlays: Series, vintage: str, data_origin: str
                                ) -> list[NormalizedObservation]:
    f = monthly_deficit(receipts, outlays)
    out = []
    for metric, s in (("treasury_monthly_receipts", receipts), ("treasury_monthly_outlays", outlays),
                      ("treasury_monthly_deficit", f)):
        ann = fq.monthly_times_12(s, f"{metric}_saar")
        annd = ann.as_dict()
        for d, v in s.points:
            out.append(NormalizedObservation(
                metric_id=f"{metric}_annualized", category="fiscal", observation_date=d.isoformat(),
                source="TREASURY_MTS", native_frequency="monthly", native_value=None if v is None else v * 1e12,
                native_unit="usd", normalized_value=annd[d], normalized_unit="trillions_usd_per_year",
                annualization_factor=12, annualization_method="monthly_times_12", seasonally_adjusted=False,
                is_estimate=False, is_revised=False,
                quality_status=(QualityStatus.MISSING if v is None else QualityStatus.VALIDATED).value,
                vintage_date=vintage, data_origin=data_origin, inputs=s.provenance + [s.series_id]))
    return out


def interest_burden_quarterly(interest_m: Series, receipts_m: Series) -> Series:
    """FederalInterestBurden = SUM(interest in quarter) / SUM(receipts in quarter) * 100.
    Sums over MATCHING complete quarters (3 months each) -- never mixes periods."""
    iq = fq.aggregate_flow(interest_m, Frequency.QUARTERLY)
    rq = fq.aggregate_flow(receipts_m, Frequency.QUARTERLY)
    ic, rc = _month_counts(interest_m), _month_counts(receipts_m)
    rd = rq.as_dict()
    pts = []
    for d, v in iq.points:
        r = rd.get(d)
        ok = ic.get(d) == 3 and rc.get(d) == 3 and v is not None and r not in (None, 0)
        pts.append((_qstart(d), (v / r * 100) if ok else None))  # type: ignore[operator]
    return Series("FederalInterestBurden", "percent", SeriesKind.RATIO, Frequency.QUARTERLY, pts,
                  provenance=[interest_m.series_id, receipts_m.series_id, "quarter_sum_ratio"])


def interest_annualized_quarterly(interest_m: Series) -> Series:
    """Quarterly interest outlays as annualized equivalent ($T/yr), keyed by quarter start."""
    iq = fq.aggregate_flow(interest_m, Frequency.QUARTERLY)
    counts = _month_counts(interest_m)
    iq = Series(iq.series_id, iq.unit, iq.kind, iq.frequency,
                [(d, v if counts.get(d) == 3 else None) for d, v in iq.points], provenance=iq.provenance)
    ann = fq.annualized_equivalent(iq)
    return Series("FederalInterestOutlays_annualized_equiv", ann.unit, SeriesKind.FLOW, Frequency.QUARTERLY,
                  [(_qstart(d), v) for d, v in ann.points], annualized=True, provenance=ann.provenance)


def _qstart(d: date) -> date:
    return date(d.year, 3 * ((d.month - 1) // 3) + 1, 1)


def _month_counts(s: Series) -> dict[date, int]:
    from ..normalization.observation_dates import month_end
    out: dict[date, int] = {}
    for d, v in s.points:
        if v is None:
            continue
        qe = month_end(date(d.year, 3 * ((d.month - 1) // 3 + 1), 1))
        out[qe] = out.get(qe, 0) + 1
    return out
