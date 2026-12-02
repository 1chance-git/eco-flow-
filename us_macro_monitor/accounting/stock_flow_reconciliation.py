"""Treasury cash-flow reconciliation (BLOCK D) and generic stock-flow identity.

Checks implemented (all residuals persisted):
  TGA_DAILY_IDENTITY        TGA_close - TGA_open - Deposits + Withdrawals - Adj ~= 0
  TGA_CONTINUITY            TGA_open(t) - TGA_close(t-1) ~= 0
  DTS_DEP_ITEMIZED_VS_TOTAL SUM(itemized deposits) - Total TGA deposits (rounding)
  DTS_WDL_ITEMIZED_VS_TOTAL SUM(itemized withdrawals) - Total TGA withdrawals
  DTS_TOTALS_CROSS_TABLE    Table I total vs Table II total (same concept, two tables)
  DTS_MTD_CROSSCHECK_{DEP,WDL}  SUM(daily today amounts in month) - LAST(MTD)
  MTS_DEFICIT_IDENTITY      Deficit - (Outlays - Receipts) ~= 0  (every vintage)
  MTS_FYTD_CROSSCHECK_*     SUM(monthly, same vintage) - FYTD line
  FINANCING_IDENTITY        OtherFinancingAdjustments = Deficit - NetDebtIssuance + dTGA
"""
from __future__ import annotations

import re
from collections import defaultdict
from datetime import date
from typing import Optional

from ..ingestion.treasury_dts_client import TGA_CLOSE, TGA_DEPOSITS, TGA_OPEN, TGA_WITHDRAWALS
from ..models import ReconciliationResidual
from ..normalization.observation_dates import month_end, parse_date
from ..storage.db import Store
from .discrepancy_tracking import DTS_ROUNDING_T, MTS_ROUNDING_T, make_residual

DEBT_ISSUES = "DTS_DEP:PUBLIC_DEBT_CASH_ISSUES_TABLE_IIIB"
DEBT_REDEMPTIONS = "DTS_WDL:PUBLIC_DEBT_CASH_REDEMP_TABLE_IIIB"


def stock_flow_residual(opening: Optional[float], inflows: Optional[float], outflows: Optional[float],
                        adjustments: Optional[float], closing: Optional[float]) -> Optional[float]:
    """Residual = Closing - (Opening + Inflows - Outflows + Adjustments)."""
    if None in (opening, inflows, outflows, adjustments, closing):
        return None
    return closing - (opening + inflows - outflows + adjustments)  # type: ignore[operator]


def _latest_map(store: Store, sid: str) -> dict[str, Optional[float]]:
    return {o.observation_date: o.normalized_value for o in store.latest_raw(sid)}


def _origin(store: Store, sid: str) -> str:
    rows = store.latest_raw(sid)
    return rows[-1].data_origin if rows else "live"


def _itemized_daily(store: Store, prefix: str) -> tuple[dict[str, float], dict[str, int], bool]:
    sums: dict[str, float] = defaultdict(float)
    counts: dict[str, int] = defaultdict(int)
    any_missing = False
    for sid in store.series_ids(prefix=prefix):
        for o in store.latest_raw(sid):
            if o.normalized_value is None:
                any_missing = True
                continue
            sums[o.observation_date] += o.normalized_value
            counts[o.observation_date] += 1
    return sums, counts, any_missing


def reconcile_tga(store: Store, adjustments: Optional[dict[str, float]] = None) -> list[ReconciliationResidual]:
    adjustments = adjustments or {}
    opn, cls = _latest_map(store, TGA_OPEN), _latest_map(store, TGA_CLOSE)
    dep, wdl = _latest_map(store, TGA_DEPOSITS), _latest_map(store, TGA_WITHDRAWALS)
    origin = _origin(store, TGA_CLOSE)
    out: list[ReconciliationResidual] = []
    prev_close: Optional[tuple[str, Optional[float]]] = None
    for d in sorted(set(opn) | set(cls)):
        adj = adjustments.get(d, 0.0)
        r = stock_flow_residual(opn.get(d), dep.get(d), wdl.get(d), adj, cls.get(d))
        out.append(make_residual("TGA_DAILY_IDENTITY", d, r, 2 * DTS_ROUNDING_T,
                                 {"open": opn.get(d), "deposits": dep.get(d), "withdrawals": wdl.get(d),
                                  "adjustments": adj, "close": cls.get(d)}, origin))
        if prev_close is not None:
            o = opn.get(d)
            r2 = None if o is None or prev_close[1] is None else o - prev_close[1]
            out.append(make_residual("TGA_CONTINUITY", d, r2, DTS_ROUNDING_T,
                                     {"open": o, "prior_close": prev_close[1], "prior_date": prev_close[0]}, origin))
        prev_close = (d, cls.get(d))
    return out


def reconcile_dts_itemization(store: Store) -> list[ReconciliationResidual]:
    out: list[ReconciliationResidual] = []
    origin = _origin(store, TGA_DEPOSITS)
    for kind, total_sid, table2_total in (("DEP", TGA_DEPOSITS, "DTS_DW_TOTAL_DEP"),
                                          ("WDL", TGA_WITHDRAWALS, "DTS_DW_TOTAL_WDL")):
        sums, counts, _ = _itemized_daily(store, f"DTS_{kind}:")
        totals = _latest_map(store, total_sid)
        t2 = _latest_map(store, table2_total)
        for d in sorted(totals):
            tot = totals[d]
            if d in sums and tot is not None:
                # each itemized figure is rounded to $1M independently
                tol = max(DTS_ROUNDING_T, 0.5 * DTS_ROUNDING_T * counts[d])
                out.append(make_residual(f"DTS_{kind}_ITEMIZED_VS_TOTAL", d, sums[d] - tot, tol,
                                         {"itemized_sum": sums[d], "official_total": tot, "n_items": counts[d]},
                                         origin))
            if d in t2 and t2[d] is not None and tot is not None:
                out.append(make_residual(f"DTS_{kind}_TOTALS_CROSS_TABLE", d, t2[d] - tot, DTS_ROUNDING_T,
                                         {"table_II_total": t2[d], "table_I_total": tot}, origin))
    return out


def reconcile_mtd(store: Store) -> list[ReconciliationResidual]:
    """NEVER sums MTD values: compares SUM(today amounts) with LAST(MTD) per month."""
    out: list[ReconciliationResidual] = []
    for kind, today_sid in (("DEP", "DTS_DW_TOTAL_DEP"), ("WDL", "DTS_DW_TOTAL_WDL")):
        today = _latest_map(store, today_sid)
        mtd = _latest_map(store, f"{today_sid}_MTD")
        by_month: dict[str, list[str]] = defaultdict(list)
        for d in sorted(today):
            by_month[d[:7]].append(d)
        for m, days in by_month.items():
            # Localize: (MTD_t - MTD_{t-1}) - today_t per day; flags intra-month
            # restatements Treasury folds into the cumulative figure.
            for p, c in zip(days, days[1:]):
                if None in (mtd.get(p), mtd.get(c), today.get(c)):
                    continue
                r = (mtd[c] - mtd[p]) - today[c]  # type: ignore[operator]
                out.append(make_residual(f"DTS_MTD_DAILY_DELTA_{kind}", c, r, 1.5 * DTS_ROUNDING_T,
                                         {"mtd": mtd[c], "prior_mtd": mtd[p], "today": today[c]},
                                         _origin(store, today_sid)))
            first = days[0]
            # Only complete coverage: first stored day's MTD equals its today amount.
            if today.get(first) is None or mtd.get(first) is None or abs(mtd[first] - today[first]) > DTS_ROUNDING_T:
                continue
            vals = [today[d] for d in days]
            if any(v is None for v in vals) or mtd.get(days[-1]) is None:
                continue
            s = sum(vals)  # type: ignore[arg-type]
            out.append(make_residual(f"DTS_MTD_CROSSCHECK_{kind}", days[-1], s - mtd[days[-1]],
                                     DTS_ROUNDING_T * len(days),
                                     {"sum_daily_today": s, "last_mtd": mtd[days[-1]], "n_days": len(days)},
                                     _origin(store, today_sid)))
    return out


def reconcile_mts(store: Store) -> list[ReconciliationResidual]:
    out: list[ReconciliationResidual] = []
    rec = {(o.observation_date, o.vintage_date): o for o in store.raw_history("MTS_RECEIPTS")}
    outl = {(o.observation_date, o.vintage_date): o for o in store.raw_history("MTS_OUTLAYS")}
    dfc = {(o.observation_date, o.vintage_date): o for o in store.raw_history("MTS_DEFICIT")}
    origin = next(iter(dfc.values())).data_origin if dfc else "live"
    for key in sorted(dfc):
        r, o, f = rec.get(key), outl.get(key), dfc[key]
        vals = (None if r is None else r.normalized_value, None if o is None else o.normalized_value,
                f.normalized_value)
        res = None if None in vals else vals[2] - (vals[1] - vals[0])  # type: ignore[operator]
        out.append(make_residual("MTS_DEFICIT_IDENTITY", f"{key[0]}@v{key[1]}", res, 3 * MTS_ROUNDING_T + 1e-12,
                                 {"receipts": vals[0], "outlays": vals[1], "deficit": vals[2],
                                  "observation_month": key[0], "vintage": key[1]}, origin))
    # FYTD cross-check, per vintage: SUM(monthly rows in FY) vs YTD line.
    for base in ("MTS_RECEIPTS", "MTS_OUTLAYS", "MTS_DEFICIT"):
        monthly = store.raw_history(base)
        for sid in store.series_ids(prefix=f"{base}_FYTD_FY"):
            fy = int(re.search(r"FY(\d{4})$", sid).group(1))  # type: ignore[union-attr]
            lo, hi = date(fy - 1, 10, 1), date(fy, 9, 30)
            for ytd in store.raw_history(sid):
                v = ytd.vintage_date
                months = [m for m in monthly if m.vintage_date == v and lo <= parse_date(m.observation_date) <= hi]
                if not months or ytd.normalized_value is None or any(m.normalized_value is None for m in months):
                    continue
                s = sum(m.normalized_value for m in months)  # type: ignore[misc]
                out.append(make_residual(f"MTS_FYTD_CROSSCHECK_{base}", f"FY{fy}@v{v}", s - ytd.normalized_value,
                                         len(months) * MTS_ROUNDING_T + 1e-12,
                                         {"sum_monthly": s, "fytd_line": ytd.normalized_value,
                                          "n_months": len(months)}, ytd.data_origin))
    return out


def monthly_financing_identity(store: Store) -> list[ReconciliationResidual]:
    """Deficit = NetDebtIssuance - dTGA + OtherFinancingAdjustments.

    NetDebtIssuance uses DTS public-debt CASH issues minus redemptions; dTGA uses
    month-end DTS closing balances; Deficit uses the latest MTS vintage.
    OtherFinancingAdjustments is the explained residual (accrual vs cash timing,
    non-cash interest, other means of financing) and is persisted, not hidden.
    """
    out: list[ReconciliationResidual] = []
    deficit = _latest_map(store, "MTS_DEFICIT")
    issues = _latest_map(store, DEBT_ISSUES)
    redemp = _latest_map(store, DEBT_REDEMPTIONS)
    close = _latest_map(store, TGA_CLOSE)
    if not issues or not close:
        return out
    month_close: dict[str, float] = {}
    for d in sorted(close):
        if close[d] is not None:
            month_close[d[:7]] = close[d]  # type: ignore[assignment]
    net_issue: dict[str, float] = defaultdict(float)
    covered_days: dict[str, int] = defaultdict(int)
    for d, v in issues.items():
        rv = redemp.get(d)
        if v is None or rv is None:
            continue
        net_issue[d[:7]] += v - rv
        covered_days[d[:7]] += 1
    tga_days: dict[str, int] = defaultdict(int)
    for d in close:
        tga_days[d[:7]] += 1
    months = sorted(month_close)
    for prev, cur in zip(months, months[1:]):
        me = month_end(parse_date(cur + "-01")).isoformat()
        dfc = deficit.get(me)
        if cur not in net_issue or covered_days[cur] != tga_days[cur]:
            continue
        d_tga = month_close[cur] - month_close[prev]
        other = None if dfc is None else dfc - net_issue[cur] + d_tga
        out.append(make_residual("FINANCING_IDENTITY_OTHER_ADJ", me, other, 0.0,
                                 {"deficit_mts": dfc, "net_debt_issuance_cash": net_issue[cur], "change_tga": d_tga,
                                  "share_of_deficit": None if not dfc or other is None else other / dfc},
                                 _origin(store, TGA_CLOSE), explained=True))
    return out


def run_treasury_reconciliation(store: Store) -> list[ReconciliationResidual]:
    res = (reconcile_tga(store) + reconcile_dts_itemization(store) + reconcile_mtd(store) + reconcile_mts(store)
           + monthly_financing_identity(store))
    store.upsert_residuals(res)
    return res
