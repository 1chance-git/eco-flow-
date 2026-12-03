"""Payload builders for the read-only API. Every number comes from BLOCK 01 storage.

Rules enforced here:
* missing -> ``None`` (rendered "Awaiting Data"), never 0 and never imputed;
* non-finite floats -> ``None`` (the JSON layer additionally refuses NaN/Infinity);
* signs are preserved: ``net_financial_position = assets - liabilities`` (never ``abs``);
* derived figures (spreads, ratios) are computed only on dates where every input exists,
  and list their inputs and observation dates.
"""
from __future__ import annotations

import math
from collections import defaultdict
from datetime import date, timedelta
from typing import Any, Optional

from ..normalization.observation_dates import parse_date, period_end_date
from .catalog import (BAND_LABELS, DIRECTION_LABELS, GAUGES, SECTOR_LABELS, SECTORS, SERIES_KPIS, SERIES_LABELS,
                      flow_category)
from .db import ReadOnlyStore

DAYS_PER_YEAR = 365.2425


# ---- helpers ------------------------------------------------------------------------
def fin(x: Any) -> Optional[float]:
    if x is None:
        return None
    try:
        f = float(x)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def clean(obj: Any) -> Any:
    """Recursively replace NaN/Infinity with None (defence in depth)."""
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: clean(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [clean(v) for v in obj]
    return obj


def _values(rows: list[dict]) -> dict[str, float]:
    return {r["observation_date"]: r["normalized_value"] for r in rows if fin(r["normalized_value"]) is not None}


def _awaiting(kpi_id: str, label: str, group: str, display_unit: str, series_ids: list[str], note: str) -> dict:
    return {"id": kpi_id, "label": label, "group": group, "value": None, "unit": None, "display_unit": display_unit,
            "observation_date": None, "release_date": None, "vintage_date": None, "native_frequency": None,
            "seasonal_adjustment": None, "quality_status": "awaiting_data", "source": None,
            "series_ids": series_ids, "derivation": note}


def _kpi_from_row(kpi_id: str, label: str, group: str, display_unit: str, sid: str, row: Optional[dict]) -> dict:
    if row is None:
        return _awaiting(kpi_id, label, group, display_unit, [sid], f"{sid} not in BLOCK 01 storage")
    return {"id": kpi_id, "label": label, "group": group, "value": fin(row["normalized_value"]),
            "unit": row["normalized_unit"], "display_unit": display_unit,
            "observation_date": row["observation_date"], "release_date": row["release_date"],
            "vintage_date": row["vintage_date"], "native_frequency": row["native_frequency"],
            "seasonal_adjustment": row["seasonal_adjustment"], "quality_status": row["quality_status"],
            "source": row["source"], "series_ids": [sid], "derivation": None}


def _derived(kpi_id: str, label: str, group: str, display_unit: str, value: Optional[float], unit: str,
             obs_date: Optional[str], freq: str, inputs: list[dict], derivation: str,
             quality: Optional[str] = None) -> dict:
    statuses = {i.get("quality_status") for i in inputs}
    q = quality or ("validated" if statuses <= {"validated"} else "provisional")
    return {"id": kpi_id, "label": label, "group": group, "value": fin(value), "unit": unit,
            "display_unit": display_unit, "observation_date": obs_date,
            "release_date": max((i.get("release_date") or "" for i in inputs), default=None) or None,
            "vintage_date": max((i.get("vintage_date") or "" for i in inputs), default=None) or None,
            "native_frequency": freq, "seasonal_adjustment": None,
            "quality_status": q if value is not None else "awaiting_data",
            "source": "derived", "series_ids": [i["series_id"] for i in inputs], "derivation": derivation,
            "inputs": [{k: i.get(k) for k in ("series_id", "observation_date", "vintage_date", "quality_status")}
                       for i in inputs]}


def run_meta(s: ReadOnlyStore) -> dict:
    run = s.latest_run()
    return {"database": s.path.name, "mode": run["mode"] if run else None,
            "data_vintage": run["finished_at"] if run else None, "run_date": run["run_date"] if run else None,
            "sources": run["sources"] if run else {}, "errors": run["errors"] if run else []}


# ---- 1. overview -----------------------------------------------------------------------
def overview(s: ReadOnlyStore) -> dict:
    kpis = [_kpi_from_row(k, lbl, grp, du, sid, s.latest_point(sid)) for k, lbl, sid, du, grp in SERIES_KPIS]

    # 10Y-2Y spread on the latest date where BOTH yields exist
    r10, r2 = s.latest_series("DGS10"), s.latest_series("DGS2")
    v10, v2 = _values(r10), _values(r2)
    common = sorted(set(v10) & set(v2))
    if common:
        d = common[-1]
        i10 = next(r for r in r10 if r["observation_date"] == d)
        i2 = next(r for r in r2 if r["observation_date"] == d)
        kpis.append(_derived("spread_10y_2y", "10Y-2Y Spread", "rates", "bps", (v10[d] - v2[d]) * 100, "bps", d,
                             "daily", [i10, i2], "(DGS10 - DGS2) x 100 on the latest date both are published"))
    else:
        kpis.append(_awaiting("spread_10y_2y", "10Y-2Y Spread", "rates", "bps", ["DGS10", "DGS2"],
                              "no common observation date"))

    kpis.append(_liquidity_ratio(s))
    kpis.extend(_fiscal_kpis(s))
    meta = run_meta(s)
    return {"meta": meta, "kpis": kpis}


def _liquidity_ratio(s: ReadOnlyStore) -> dict:
    gdp = s.latest_point("GDP")
    m2 = s.latest_series("M2SL")
    if gdp is None or not m2:
        return _awaiting("liquidity_ratio", "GDP-to-M2 Liquidity Ratio", "money", "ratio", ["GDP", "M2SL"],
                         "GDP or M2 missing")
    q0 = parse_date(gdp["observation_date"])
    months = {date(q0.year, q0.month + i, 1).isoformat() for i in range(3)}
    rows = [r for r in m2 if r["observation_date"] in months and fin(r["normalized_value"]) is not None]
    note = "GDP (SAAR) / mean(M2 over the GDP quarter's three months)"
    if len(rows) != 3:
        return _derived("liquidity_ratio", "GDP-to-M2 Liquidity Ratio", "money", "ratio", None, "ratio",
                        gdp["observation_date"], "quarterly", [gdp] + rows,
                        note + f" -- awaiting M2 months ({len(rows)}/3 published)")
    ratio = gdp["normalized_value"] / (sum(r["normalized_value"] for r in rows) / 3)
    return _derived("liquidity_ratio", "GDP-to-M2 Liquidity Ratio", "money", "ratio", ratio, "ratio",
                    gdp["observation_date"], "quarterly", [gdp] + rows, note)


def _fiscal_kpis(s: ReadOnlyStore) -> list[dict]:
    out: list[dict] = []
    gdp = s.latest_point("GDP")
    latest_ann: dict[str, dict] = {}
    for key, metric, label in (("receipts", "treasury_monthly_receipts_annualized", "Federal Receipts"),
                               ("outlays", "treasury_monthly_outlays_annualized", "Federal Outlays"),
                               ("deficit", "treasury_monthly_deficit_annualized", "Federal Deficit")):
        rows = [r for r in s.normalized_series(metric) if fin(r["normalized_value"]) is not None]
        if not rows:
            out.append(_awaiting(f"{key}_annualized", f"{label} (latest month x12)", "fiscal", "$T/yr", [metric],
                                 "not in storage"))
            continue
        r = rows[-1]
        latest_ann[key] = r
        p = r["payload"]
        out.append({"id": f"{key}_annualized", "label": f"{label} (latest month x12)", "group": "fiscal",
                    "value": fin(r["normalized_value"]), "unit": p.get("normalized_unit"), "display_unit": "$T/yr",
                    "observation_date": r["observation_date"], "release_date": r["vintage_date"],
                    "vintage_date": r["vintage_date"], "native_frequency": p.get("native_frequency", "monthly"),
                    "seasonal_adjustment": "NSA", "quality_status": r["quality_status"],
                    "source": p.get("source", "TREASURY_MTS"), "series_ids": p.get("inputs", [metric]),
                    "derivation": f"{p.get('annualization_method', 'x12')}; single NSA month -- seasonal"})
    # trailing-12-month sums from MTS monthly (latest vintage), contiguous months only
    t12: dict[str, Optional[dict]] = {}
    for key, sid in (("receipts", "MTS_RECEIPTS"), ("outlays", "MTS_OUTLAYS"), ("deficit", "MTS_DEFICIT")):
        rows = [r for r in s.latest_series(sid) if fin(r["normalized_value"]) is not None][-12:]
        months = [parse_date(r["observation_date"]) for r in rows]
        contiguous = len(rows) == 12 and all(
            (b.year * 12 + b.month) - (a.year * 12 + a.month) == 1 for a, b in zip(months, months[1:]))
        val = sum(r["normalized_value"] for r in rows) if contiguous else None
        t12[key] = {"value": val, "rows": rows}
        out.append(_derived(f"{key}_t12m", f"Federal {key.title()} (trailing 12 months)", "fiscal", "$T/yr", val,
                            "trillions_usd_per_year", rows[-1]["observation_date"] if rows else None, "monthly",
                            rows[-1:] if rows else [],
                            f"sum of the 12 latest monthly {sid} values ({months[0].isoformat() if rows else '?'}"
                            f" .. {months[-1].isoformat() if rows else '?'}), latest vintage" +
                            ("" if contiguous else " -- awaiting 12 contiguous months")))
    for key, src, label in (("deficit_annualized", latest_ann.get("deficit"), "latest month x12"),
                            ("deficit_t12m", None, "trailing 12 months")):
        if key == "deficit_annualized":
            val = fin(src["normalized_value"]) if src else None
            d = src["observation_date"] if src else None
            inputs = [{"series_id": "treasury_monthly_deficit_annualized", "observation_date": d,
                       "vintage_date": src["vintage_date"] if src else None,
                       "quality_status": src["quality_status"] if src else None}]
        else:
            val = t12["deficit"]["value"]
            rows = t12["deficit"]["rows"]
            d = rows[-1]["observation_date"] if rows else None
            inputs = rows[-1:]
        pct = None if val is None or gdp is None or not gdp["normalized_value"] else val / gdp["normalized_value"] * 100
        out.append(_derived(f"{key}_pct_gdp", f"Deficit % of GDP ({label})", "fiscal", "% GDP", pct, "percent", d,
                            "monthly", inputs + ([gdp] if gdp else []),
                            f"deficit ({label}) / latest nominal GDP SAAR ({gdp['observation_date'] if gdp else '?'})"
                            "; deficit > 0 means outlays exceed receipts"))
    return out


# ---- 2. flows ------------------------------------------------------------------------------
STOCK_FLOWS = [  # (series, from, to, label, explanation)
    ("WALCL", "federal_reserve", "unallocated", "Fed balance-sheet change (QE > 0, QT < 0)",
     "Change in Fed total assets; sellers/issuers of the assets are not identified"),
    ("WRESBAL", "federal_reserve", "commercial_banks", "Bank reserves change",
     "Change in reserve balances held at the Fed"),
    ("DTS_TGA_CLOSE", "commercial_banks", "us_treasury", "TGA settlement (build > 0 drains reserves)",
     "Change in the Treasury General Account at the Fed; a build settles against bank reserves"),
    ("RRPONTSYD", "residual_sector", "federal_reserve", "ON RRP change (MMF/GSE cash parked at the Fed)",
     "Change in overnight reverse repo; counterparties are money funds/GSEs (residual sector)"),
    ("TOTBKCR", "commercial_banks", "unallocated", "Bank credit creation (loans + securities)",
     "Change in commercial bank credit; borrowers/issuers not identified"),
]


def _value_on_or_before(rows: list[dict], d: date) -> Optional[dict]:
    best = None
    for r in rows:
        if parse_date(r["observation_date"]) > d:
            break
        if fin(r["normalized_value"]) is not None:
            best = r
    return best


def flows(s: ReadOnlyStore, window_days: int = 365) -> dict:
    tga_dates = s.transaction_dates("tga_cash")
    trade_dates = s.transaction_dates("goods_services_trade")
    groups: list[tuple[str, list[dict], str, str, int]] = []
    if tga_dates:
        end = parse_date(tga_dates[-1])
        start = end - timedelta(days=window_days - 1)
        groups.append(("TREASURY_DTS", s.transactions(start.isoformat(), end.isoformat(), "tga_cash"),
                       start.isoformat(), end.isoformat(), window_days))
    if trade_dates:
        q = trade_dates[-4:]
        q_end = period_end_date(parse_date(q[-1]), "quarterly")
        days = (q_end - parse_date(q[0])).days + 1
        groups.append(("BEA_NIPA", s.transactions(q[0], q[-1], "goods_services_trade"), q[0], q_end.isoformat(),
                       days))

    pipes: dict[tuple, dict] = {}
    for source, txs, start_s, end_s, days in groups:
        factor = DAYS_PER_YEAR / days
        for t in txs:
            cat, cat_label = flow_category(t.get("classification_rule", ""), t["payer_sector"], t["receiver_sector"])
            key = (t["payer_sector"], t["receiver_sector"], cat, t["instrument"])
            p = pipes.setdefault(key, {
                "id": "|".join(key), "from": key[0], "to": key[1], "category": cat, "category_label": cat_label,
                "instrument": t["instrument"], "transaction_type": t["transaction_type"], "kind": "transaction",
                "source": source, "period_start": start_s, "period_end": end_s, "days": days,
                "annualization_factor": factor, "amount_period_trillions": 0.0, "n_transactions": 0,
                "by_status": defaultdict(float), "verified_amount_trillions": 0.0, "_refs": defaultdict(float),
                "classification_rules": set()})
            amt = t["amount"]
            p["amount_period_trillions"] += amt
            p["n_transactions"] += 1
            p["by_status"][t["reconciliation_status"]] += amt
            if t["counterparty_verified"]:
                p["verified_amount_trillions"] += amt
            p["_refs"][t.get("source_reference", "")] += amt
            p["classification_rules"].add(t.get("classification_rule", ""))

    pipe_list = []
    for p in pipes.values():
        p["annualized_trillions_per_year"] = p["amount_period_trillions"] * p["annualization_factor"]
        st = p["by_status"]
        p["counterparty_status"] = ("verified" if p["verified_amount_trillions"] >= p["amount_period_trillions"] > 0
                                    else "unallocated" if "unallocated" in (p["from"], p["to"]) or st.get("unallocated")
                                    else "provisional")
        p["by_status"] = dict(st)
        p["top_source_references"] = [{"reference": k, "amount_period_trillions": v}
                                      for k, v in sorted(p.pop("_refs").items(), key=lambda kv: -kv[1])[:8]]
        p["classification_rules"] = sorted(p["classification_rules"])
        pipe_list.append(p)
    pipe_list.sort(key=lambda p: -p["annualized_trillions_per_year"])

    # net pairs (same category, opposite directions netted)
    net: dict[tuple, dict] = {}
    for p in pipe_list:
        a, b = sorted((p["from"], p["to"]))
        group = "trade" if p["category"] in ("exports", "imports") else p["category"]
        glabel = "Net trade (exports - imports)" if group == "trade" else p["category_label"]
        k = (a, b, group)
        n = net.setdefault(k, {"pair": [a, b], "category": group, "category_label": glabel,
                               "net_annualized_trillions_per_year": 0.0, "gross_annualized_trillions_per_year": 0.0})
        sign = 1.0 if p["from"] == a else -1.0
        n["net_annualized_trillions_per_year"] += sign * p["annualized_trillions_per_year"]
        n["gross_annualized_trillions_per_year"] += p["annualized_trillions_per_year"]
    net_pairs = []
    for n in net.values():
        v = n["net_annualized_trillions_per_year"]
        a, b = n["pair"]
        n.update({"net_from": a if v >= 0 else b, "net_to": b if v >= 0 else a,
                  "net_annualized_trillions_per_year": abs(v),
                  "note": "netted magnitude; direction given by net_from -> net_to"})
        net_pairs.append(n)
    net_pairs.sort(key=lambda n: -n["net_annualized_trillions_per_year"])

    # sector summaries + double-entry conservation (sum over sectors of net = 0)
    sectors: dict[str, dict] = {sid: {"sector": sid, "label": lbl, "inflow_annualized": 0.0,
                                      "outflow_annualized": 0.0, "inflow_period": 0.0, "outflow_period": 0.0}
                                for sid, lbl in SECTORS}
    for p in pipe_list:
        for side, sec in (("outflow", p["from"]), ("inflow", p["to"])):
            row = sectors.setdefault(sec, {"sector": sec, "label": SECTOR_LABELS.get(sec, sec),
                                           "inflow_annualized": 0.0, "outflow_annualized": 0.0,
                                           "inflow_period": 0.0, "outflow_period": 0.0})
            row[f"{side}_annualized"] += p["annualized_trillions_per_year"]
            row[f"{side}_period"] += p["amount_period_trillions"]
    for row in sectors.values():
        row["net_annualized"] = row["inflow_annualized"] - row["outflow_annualized"]
        row["net_period"] = row["inflow_period"] - row["outflow_period"]
        row["has_ledger_flows"] = bool(row["inflow_period"] or row["outflow_period"])
    total_net_period = sum(r["net_period"] for r in sectors.values())
    total_net_ann = sum(r["net_annualized"] for r in sectors.values())
    ledger_checks = _check_summary(s, "TRANSACTION_CONSERVATION:")

    # stock-change flows (NOT ledger transactions): change in persisted stocks over the window
    stock_changes = []
    end_d = parse_date(tga_dates[-1]) if tga_dates else None
    for sid, frm, to, label, expl in STOCK_FLOWS:
        rows = s.latest_series(sid)
        if end_d is None or not rows:
            stock_changes.append({"series_id": sid, "label": label, "from": frm, "to": to, "kind": "stock_change",
                                  "change_trillions": None, "annualized_trillions_per_year": None,
                                  "quality_status": "awaiting_data", "explanation": expl})
            continue
        e = _value_on_or_before(rows, end_d)
        b = _value_on_or_before(rows, end_d - timedelta(days=window_days))
        if e is None or b is None:
            chg = ann = None
        else:
            days = (parse_date(e["observation_date"]) - parse_date(b["observation_date"])).days or None
            chg = e["normalized_value"] - b["normalized_value"]
            ann = chg * DAYS_PER_YEAR / days if days else None
        stock_changes.append({
            "series_id": sid, "label": label, "from": frm, "to": to, "kind": "stock_change",
            "start_date": b["observation_date"] if b else None, "end_date": e["observation_date"] if e else None,
            "start_value_trillions": fin(b["normalized_value"]) if b else None,
            "end_value_trillions": fin(e["normalized_value"]) if e else None,
            "change_trillions": fin(chg), "annualized_trillions_per_year": fin(ann),
            "direction": None if chg is None else ("expansion" if chg > 0 else "contraction" if chg < 0 else "flat"),
            "quality_status": "awaiting_data" if chg is None else "validated",
            "explanation": expl + ". Stock change -- includes valuation/non-transaction effects; not a ledger entry."})

    # Independent cross-check: Treasury's net DTS ledger flow over the window must equal the
    # change in the TGA stock (opening balance = close of the last business day before the window).
    tsy_identity = None
    tga_change = next((c for c in stock_changes if c["series_id"] == "DTS_TGA_CLOSE"), None)
    tsy_row = sectors.get("us_treasury")
    if tga_change and tga_change["change_trillions"] is not None and tsy_row and groups:
        diff = tsy_row["net_period"] - tga_change["change_trillions"]
        tsy_identity = {"treasury_net_ledger_flow_trillions": tsy_row["net_period"],
                        "tga_stock_change_trillions": tga_change["change_trillions"],
                        "difference_trillions": diff, "tolerance_trillions": 1e-5,
                        "status": "validated" if abs(diff) <= 1e-5 else "reconciliation_failed",
                        "identity": "sum(DTS deposits - withdrawals over window) = TGA_close(end) - TGA_close(start-1)"}

    return {"meta": run_meta(s), "window_days": window_days,
            "coverage": [{"source": g[0], "period_start": g[2], "period_end": g[3], "days": g[4],
                          "transactions": len(g[1])} for g in groups],
            "pipes": pipe_list, "net_pairs": net_pairs, "sectors": list(sectors.values()),
            "conservation": {"sum_of_sector_net_period_trillions": total_net_period,
                             "sum_of_sector_net_annualized_trillions": total_net_ann,
                             "balanced": abs(total_net_period) < 1e-9 and abs(total_net_ann) < 1e-9,
                             "ledger_checks": ledger_checks, "treasury_cash_identity": tsy_identity},
            "stock_changes": stock_changes,
            "notes": ["Treasury DTS cash flows: trailing window ending at the latest DTS date; "
                      "trade: latest 4 BEA quarters (SAAR/4 quarterly actuals).",
                      "Annualized = period actual x 365.2425 / days covered.",
                      "DTS does not identify most counterparties: 'unallocated' is an explicit suspense sector.",
                      "Bank credit creation and Fed QE/QT are stock changes, shown separately from ledger flows."]}


def _check_summary(s: ReadOnlyStore, prefix: str) -> list[dict]:
    out: dict[str, dict] = {}
    for r in s.residual_summary():
        if not r["check_id"].startswith(prefix):
            continue
        row = out.setdefault(r["check_id"], {"check_id": r["check_id"], "n": 0, "by_status": {},
                                             "max_abs_residual": None})
        row["n"] += r["n"]
        row["by_status"][r["status"]] = r["n"]
        m = fin(r["max_abs_residual"])
        if m is not None:
            row["max_abs_residual"] = m if row["max_abs_residual"] is None else max(row["max_abs_residual"], m)
    return list(out.values())


# ---- 3. balance sheets --------------------------------------------------------------------------
def snapshot_dates(s: ReadOnlyStore) -> dict[str, Optional[str]]:
    run = s.latest_run()
    bs = (run or {}).get("summary", {}).get("balance_sheets") if run else None
    dates = s.position_dates()
    if bs:
        return {"latest": bs.get("as_of"), "quarter_end": bs.get("common_quarter_end")}
    return {"latest": dates[-1] if dates else None, "quarter_end": dates[0] if len(dates) > 1 else None}


class UnknownSnapshot(LookupError):
    """as_of names a date for which no balance-sheet snapshot was built."""


def quarter_end_history(s: ReadOnlyStore) -> list[str]:
    """Quarter-end snapshot dates built by the pipeline (oldest -> newest)."""
    run = s.latest_run()
    bs = (run or {}).get("summary", {}).get("balance_sheets") if run else None
    return list((bs or {}).get("quarter_end_history") or [])


def resolve_snapshot(s: ReadOnlyStore, as_of: str) -> Optional[str]:
    """'quarter_end' | 'latest' | an ISO quarter-end date from quarter_end_history -> snapshot date."""
    if as_of in ("quarter_end", "latest"):
        return snapshot_dates(s).get(as_of)
    return as_of if as_of in quarter_end_history(s) else None


def balance_sheets(s: ReadOnlyStore, as_of: str = "quarter_end") -> dict:
    snaps = snapshot_dates(s)
    d = resolve_snapshot(s, as_of)
    run = s.latest_run()
    bs_summary = (run or {}).get("summary", {}).get("balance_sheets", {}) if run else {}
    if d is None and as_of not in ("quarter_end", "latest"):
        raise UnknownSnapshot(as_of)
    # the common quarter-end is stored under the "quarter_end" key, earlier quarter-ends by date
    snap_key = "quarter_end" if as_of != "latest" and d is not None and d == snaps.get("quarter_end") else as_of
    inputs = (bs_summary.get("snapshots", {}).get(snap_key, {}) or {}).get("inputs", {})
    result = {"meta": run_meta(s), "as_of": as_of, "snapshot_date": d, "available_snapshots": snaps,
              "quarter_end_history": quarter_end_history(s),
              "inputs": inputs, "staleness_policy_days": bs_summary.get("staleness_policy_days"), "sectors": [],
              "instrument_conservation": []}
    if d is None:
        result["status"] = "awaiting_data"
        return result
    positions = s.positions(d)
    by_sector: dict[str, list[dict]] = defaultdict(list)
    for p in positions:
        by_sector[p["sector"]].append(p)
    for sid, label in SECTORS:
        pos = by_sector.get(sid, [])
        chk = s.residual(f"BALANCE_SHEET:{sid}", d)
        missing = (chk or {}).get("detail", {}).get("missing_inputs", []) if chk else []
        # Measured positions only. BLOCK 01's derived balancing plug is NOT a measurement and
        # is reported separately (``balancing_item``), never mixed into line items or totals.
        measured = [p for p in pos if p["side"] != "equity" and p["amount"] is not None]
        plug = [p for p in pos if p["side"] == "equity"]
        has_a = any(p["side"] == "asset" for p in measured)
        has_l = any(p["side"] == "liability" for p in measured)
        # A side with no measured position is NULL ("not measured"), never an imputed 0.
        assets = sum(p["amount"] for p in measured if p["side"] == "asset") if has_a else None
        liabilities = sum(-p["amount"] for p in measured if p["side"] == "liability") if has_l else None
        complete = bool(pos) and not missing
        both = complete and has_a and has_l
        net = assets - liabilities if both else None  # type: ignore[operator]
        coverage = ("both_sides" if has_a and has_l else "assets_only" if has_a
                    else "liabilities_only" if has_l else "none")
        status = (chk or {}).get("status", "awaiting_data" if not pos else "unknown")
        result["sectors"].append({
            "sector": sid, "label": label, "snapshot_date": d,
            "assets_trillions": fin(assets),
            "liabilities_trillions": fin(liabilities),
            # signed: assets - liabilities, only when BOTH sides are measured.
            # Equity identity A = L + E  =>  E = net_financial_position (never abs()).
            "net_financial_position_trillions": fin(net),
            "equity_trillions": fin(net),
            "measured_net_trillions": fin(sum(p["amount"] for p in measured)) if measured else None,
            "coverage": coverage,
            "balancing_item": [{
                "instrument": p["instrument"],
                "stored_signed_amount_trillions": fin(p["amount"]),
                "interpretation": ("derived equity = assets - liabilities" if both else
                                   "identity plug standing in for UNMEASURED "
                                   + ("assets" if coverage == "liabilities_only" else "liabilities")
                                   + " -- not data"),
                "equity_value_trillions": fin(net) if both else None,
                "quality_status": p["quality_status"], "note": p.get("note", "")} for p in plug],
            "reconciliation_status": status,
            "identity_residual_trillions": fin((chk or {}).get("residual")),
            "missing_inputs": missing,
            "quality_status": "awaiting_data" if not complete else (
                "validated" if all(p["quality_status"] == "validated" for p in measured) else "provisional"),
            "line_items": [{"instrument": p["instrument"], "side": p["side"],
                            "amount_trillions": fin(p["amount"]), "unit": p["unit"], "source": p["source"],
                            "counterparty_verified": p["counterparty_verified"],
                            "quality_status": p["quality_status"], "note": p.get("note", ""),
                            "input": inputs.get(_input_key(p["source"]))} for p in measured]})
    result["instrument_conservation"] = [
        {"check_id": r["check_id"], "instrument": r["check_id"].split(":", 1)[1], "residual": fin(r["residual"]),
         "status": r["status"], "detail": r["detail"]}
        for r in s.residuals("INSTRUMENT_CONSERVATION:") if r["observation_date"] == d]
    result["status"] = "ok"
    return result


def _input_key(source: str) -> str:
    if source == "TREASURY_DTS":
        return "DTS_TGA_CLOSE"
    return source.split(":", 1)[1] if ":" in source else source


# ---- 4. gauges ------------------------------------------------------------------------------------
def _band(c: Optional[str]) -> str:
    return BAND_LABELS.get(c or "unavailable", (c or "unavailable").replace("_", " ").title())


def gauges(s: ReadOnlyStore) -> dict:
    out = []
    for gid, meta in GAUGES.items():
        recs = s.gauge_records(gid)
        if not recs:
            out.append({"gauge_id": gid, "label": meta["label"], "question": meta["question"], "score": None,
                        "classification": "awaiting_data", "band": "Awaiting Data", "quality_status": "awaiting_data",
                        "components": [], "explanatory": [], "history": [], "interpretation":
                        f"{meta['label']}: awaiting data -- no records in calculated_metrics."})
            continue
        out.append(_capital_xray(s, gid, meta, recs) if gid == "speculative_vs_productive_capital"
                   else _composite(gid, meta, recs))
    return {"meta": run_meta(s), "gauges": out}


def _explanatory(recs: list[dict], meta: dict) -> list[dict]:
    expl = next((r["components"]["explanatory"] for r in reversed(recs) if "explanatory" in r["components"]), {})
    rows = []
    for k, v in (expl or {}).items():
        rows.append({"id": k, "label": meta["explanatory"].get(k, k), "value": fin((v or {}).get("value")),
                     "unit": (v or {}).get("unit"), "observation_date": (v or {}).get("date"),
                     "quality_status": "awaiting_data" if not v or v.get("value") is None else "validated"})
    return rows


def _composite(gid: str, meta: dict, recs: list[dict]) -> dict:
    scored = [r for r in recs if fin(r["score"]) is not None]
    latest = scored[-1] if scored else recs[-1]
    most_recent = recs[-1]
    comps = []
    for cid, c in latest["components"].items():
        if cid == "explanatory" or not isinstance(c, dict):
            continue
        label, unit = meta["components"].get(cid, (cid, ""))
        z, w = fin(c.get("z")), fin(c.get("weight"))
        comps.append({"id": cid, "label": label, "unit": unit, "value": fin(c.get("value")), "z": z, "weight": w,
                      "sign": c.get("sign", "as_is"),
                      "contribution": None if z is None or w is None else z * w})
    history = [{"date": r["observation_date"], "score": fin(r["score"]),
                "percentile": fin(r["historical_percentile"]), "classification": r["classification"]}
               for r in scored]
    pending = None
    if most_recent is not latest and most_recent["observation_date"] > latest["observation_date"]:
        pending = {"observation_date": most_recent["observation_date"],
                   "quality_status": most_recent["quality_status"], "missing_inputs": most_recent["missing_inputs"]}
    g = {"gauge_id": gid, "label": meta["label"], "question": meta["question"], "kind": "composite",
         "observation_date": latest["observation_date"], "score": fin(latest["score"]),
         "historical_percentile": fin(latest["historical_percentile"]),
         "classification": latest["classification"], "band": _band(latest["classification"]),
         "direction": DIRECTION_LABELS.get(latest["direction"], latest["direction"]),
         "confidence": latest["confidence"], "lookback": latest["lookback"], "method": latest["method"],
         "missing_inputs": latest["missing_inputs"], "quality_status": latest["quality_status"],
         "components": comps, "explanatory": _explanatory(recs, meta), "history": history,
         "pending_period": pending}
    g["interpretation"] = _interpret_composite(g)
    return g


def _fmt_pct(p: Optional[float]) -> str:
    if p is None:
        return "n/a"
    if p >= 99.5 or p < 0.5:  # never round 99.6 up to "100th" or 0.4 down to "0th"
        return f"{p:.1f}th"
    n = int(round(p))
    suffix = "th" if 10 <= n % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"{n}{suffix}"


def _interpret_composite(g: dict) -> str:
    if g["score"] is None:
        miss = ", ".join(g["missing_inputs"]) or "inputs"
        return f"{g['label']} is not scored: awaiting {miss}. Weights are never renormalized to fill gaps."
    comps = [c for c in g["components"] if c["contribution"] is not None]
    up = max(comps, key=lambda c: c["contribution"], default=None)
    down = min(comps, key=lambda c: c["contribution"], default=None)
    txt = (f"{g['label']} reads {g['band']} at {g['score']:+.2f} ({_fmt_pct(g['historical_percentile'])} percentile "
           f"of its scored history, {g['lookback']}-period z-score window) and is {g['direction']} as of "
           f"{g['observation_date']}.")
    if up is not None and up["contribution"] > 0:
        txt += f" Largest upward pressure: {up['label']} (z {up['z']:+.2f}, weight {up['weight']:.2f})."
    if down is not None and down["contribution"] < 0:
        txt += f" Largest offset: {down['label']} (z {down['z']:+.2f})."
    if g.get("pending_period"):
        p = g["pending_period"]
        txt += (f" The {p['observation_date']} period is not yet scored (awaiting "
                f"{', '.join(p['missing_inputs']) or 'inputs'}).")
    return txt


def _capital_xray(s: ReadOnlyStore, gid: str, meta: dict, recs: list[dict]) -> dict:
    r = recs[-1]
    comps = []
    for cid, c in r["components"].items():
        if cid in ("labels", "leverage_context_trillions_usd", "explanatory") or not isinstance(c, dict):
            continue
        label, unit = meta["components"].get(cid, (cid, ""))
        comps.append({"id": cid, "label": label, "unit": unit, "value": fin(c.get("value")), "z": fin(c.get("z")),
                      "percentile": fin(c.get("percentile")), "classification": c.get("classification"),
                      "band": _band(c.get("classification")), "observation_date": c.get("date"),
                      "weight": None, "contribution": None})
    # dividend payout vs reinvestment on the same (economic) basis, from persisted BEA rows
    dpr = derived_series(s, "derived:DPR")
    upr = derived_series(s, "derived:UPR")
    payout = None
    if dpr and dpr["points"]:
        last = dpr["points"][-1]
        u = next((p for p in reversed(upr["points"]) if p["date"] == last["date"]), None) if upr else None
        payout = {"observation_date": last["date"], "dividend_payout_ratio": last["value"],
                  "reinvestment_ratio": u["value"] if u else None,
                  "basis": "BEA T11200 economic basis (with IVA and CCAdj): net dividends and undistributed "
                           "profits / profits after tax"}
    ctx = r["components"].get("leverage_context_trillions_usd") or {}
    explanatory = [{"id": k, "label": k, "value": fin((v or {}).get("value")), "unit": "trillions_usd",
                    "observation_date": (v or {}).get("date"),
                    "quality_status": "awaiting_data" if not v else "validated"} for k, v in ctx.items()]
    g = {"gauge_id": gid, "label": meta["label"], "question": meta["question"], "kind": "component_view",
         "observation_date": r["observation_date"], "score": None, "historical_percentile": None,
         "classification": r["classification"], "band": _band(r["classification"]),
         "direction": DIRECTION_LABELS.get(r["direction"], r["direction"]), "confidence": r["confidence"],
         "lookback": r["lookback"], "method": r["method"], "missing_inputs": r["missing_inputs"],
         "quality_status": r["quality_status"], "components": comps, "explanatory": explanatory,
         "payout": payout, "history": [], "pending_period": None,
         "labels": r["components"].get("labels", {})}
    parts = [f"{c['label']}: {c['value']:.2f}{'%' if c['unit'] == '%' else ''} ({_fmt_pct(c['percentile'])} pct, "
             f"{c['band']}, {c['observation_date']})" for c in comps if c["value"] is not None]
    g["interpretation"] = ("No composite score by design -- each indicator stands alone. " + "; ".join(parts) + "."
                           + (f" Dividend payout {payout['dividend_payout_ratio']:.1f}% vs reinvestment "
                              f"{payout['reinvestment_ratio']:.1f}% ({payout['observation_date']})."
                              if payout and payout["dividend_payout_ratio"] is not None
                              and payout["reinvestment_ratio"] is not None else ""))
    return g


# ---- 5. timeseries ---------------------------------------------------------------------------------
WINDOWS = {"1y": 365, "5y": 5 * 365 + 1, "10y": 10 * 365 + 2, "max": None}


def _points_from_rows(rows: list[dict]) -> list[dict]:
    return [{"date": r["observation_date"], "value": fin(r["normalized_value"]), "vintage_date": r["vintage_date"],
             "quality_status": r["quality_status"]} for r in rows]


def _join(s: ReadOnlyStore, ids: list[str], fn) -> list[dict]:
    rows = {i: s.latest_series(i) for i in ids}
    vals = {i: _values(r) for i, r in rows.items()}
    vint = {i: {r["observation_date"]: r["vintage_date"] for r in rows[i]} for i in ids}
    dates = sorted(set.intersection(*[set(v) for v in vals.values()])) if vals else []
    out = []
    for d in dates:
        v = fn(*[vals[i][d] for i in ids])
        out.append({"date": d, "value": fin(v), "vintage_date": max(vint[i][d] for i in ids),
                    "quality_status": "validated" if v is not None else "missing"})
    return out


def derived_series(s: ReadOnlyStore, sid: str) -> Optional[dict]:
    defs: dict[str, tuple[list[str], Any, str, str]] = {
        "derived:YC_10_2_BPS": (["DGS10", "DGS2"], lambda a, b: (a - b) * 100, "bps", "daily"),
        "derived:PAS": (["BEA:nonresidential_structures", "BEA:equipment_investment", "BEA:intellectual_property",
                         "GDP"], lambda a, b, c, g: (a + b + c) / g * 100 if g else None, "percent", "quarterly"),
        "derived:DPR": (["BEA:corporate_dividends_paid", "BEA:corporate_profits_aftertax"],
                        lambda d, p: d / p * 100 if p > 0 else None, "percent", "quarterly"),
        "derived:UPR": (["BEA:undistributed_profits", "BEA:corporate_profits_aftertax"],
                        lambda u, p: u / p * 100 if p > 0 else None, "percent", "quarterly"),
        "derived:NONFIN_DEBT_TO_GDP": (["TCMDODNS", "GDP"], lambda a, g: a / g * 100 if g else None, "percent",
                                       "quarterly"),
    }
    if sid == "derived:BUDGET_BALANCE_T12M":
        # receipts - outlays over the trailing 12 contiguous months = -sum(MTS_DEFICIT); <0 is a deficit
        rows = [r for r in s.latest_series("MTS_DEFICIT") if fin(r["normalized_value"]) is not None]
        pts = []
        for i in range(11, len(rows)):
            win = rows[i - 11:i + 1]
            ms = [parse_date(r["observation_date"]) for r in win]
            if all((b.year * 12 + b.month) - (a.year * 12 + a.month) == 1 for a, b in zip(ms, ms[1:])):
                pts.append({"date": rows[i]["observation_date"],
                            "value": -sum(r["normalized_value"] for r in win),
                            "vintage_date": rows[i]["vintage_date"], "quality_status": "validated"})
        return {"id": sid, "label": SERIES_LABELS[sid], "unit": "trillions_usd_per_year", "frequency": "monthly",
                "source": "derived", "inputs": ["MTS_DEFICIT"], "points": pts}
    if sid == "derived:BCNSDODNS_YOY_CHANGE":
        rows = s.latest_series("BCNSDODNS")
        vals = _values(rows)
        pts = []
        for r in rows:
            d = parse_date(r["observation_date"])
            prev = date(d.year - 1, d.month, d.day).isoformat()
            if r["observation_date"] in vals and prev in vals:
                pts.append({"date": r["observation_date"], "value": vals[r["observation_date"]] - vals[prev],
                            "vintage_date": r["vintage_date"], "quality_status": "validated"})
        return {"id": sid, "label": SERIES_LABELS[sid], "unit": "trillions_usd", "frequency": "quarterly",
                "source": "derived", "inputs": ["BCNSDODNS"], "points": pts}
    if sid not in defs:
        return None
    ids, fn, unit, freq = defs[sid]
    return {"id": sid, "label": SERIES_LABELS.get(sid, sid), "unit": unit, "frequency": freq, "source": "derived",
            "inputs": ids, "points": _join(s, ids, fn)}


def one_series(s: ReadOnlyStore, sid: str) -> Optional[dict]:
    if sid.startswith("derived:"):
        return derived_series(s, sid)
    if sid.startswith("gauge:"):
        gid = sid.split(":", 1)[1]
        recs = s.gauge_records(gid)
        if not recs:
            return None
        return {"id": sid, "label": f"{GAUGES.get(gid, {}).get('label', gid)} score", "unit": "z-score composite",
                "frequency": "per gauge", "source": "calculated_metrics", "inputs": [gid],
                "points": [{"date": r["observation_date"], "value": fin(r["score"]),
                            "percentile": fin(r["historical_percentile"]), "vintage_date": None,
                            "quality_status": r["quality_status"]} for r in recs if fin(r["score"]) is not None]}
    if sid.startswith("metric:"):
        mid = sid.split(":", 1)[1]
        rows = s.normalized_series(mid)
        if not rows:
            return None
        p = rows[-1]["payload"]
        return {"id": sid, "label": SERIES_LABELS.get(mid, mid.replace("_", " ")), "unit": p.get("normalized_unit"),
                "frequency": p.get("native_frequency"), "source": p.get("source"), "inputs": p.get("inputs", []),
                "points": [{"date": r["observation_date"], "value": fin(r["normalized_value"]),
                            "vintage_date": r["vintage_date"], "quality_status": r["quality_status"]} for r in rows]}
    rows = s.latest_series(sid)
    if not rows:
        return None
    last = rows[-1]
    return {"id": sid, "label": SERIES_LABELS.get(sid, sid), "unit": last["normalized_unit"],
            "frequency": last["native_frequency"], "seasonal_adjustment": last["seasonal_adjustment"],
            "source": last["source"], "inputs": [sid], "n_vintages": s.vintage_count(sid),
            "points": _points_from_rows(rows)}


def timeseries(s: ReadOnlyStore, series: list[str], window: str = "10y") -> dict:
    found, missing = [], []
    for sid in series:
        x = one_series(s, sid)
        (found if x is not None else missing).append(x if x is not None else sid)
    ends = [x["points"][-1]["date"] for x in found if x["points"]]
    end = max(ends) if ends else None
    days = WINDOWS.get(window)
    start = (parse_date(end) - timedelta(days=days)).isoformat() if end and days else None
    for x in found:
        if start:
            x["points"] = [p for p in x["points"] if p["date"] >= start]
        x["n_points"] = len(x["points"])
    return {"meta": run_meta(s), "window": window, "start": start, "end": end, "series": found,
            "missing_series": missing}


def series_catalog(s: ReadOnlyStore) -> dict:
    rows = s.series_catalog()
    for r in rows:
        r["label"] = SERIES_LABELS.get(r["series_id"], r["series_id"])
    derived = [{"series_id": k, "label": v, "source": "derived"} for k, v in SERIES_LABELS.items()
               if k.startswith("derived:")]
    return {"raw": rows, "normalized_metrics": s.normalized_metric_ids(), "derived": derived,
            "gauges": [f"gauge:{g}" for g in s.gauge_ids()]}


# ---- 6. reconciliation --------------------------------------------------------------------------------
def reconciliation(s: ReadOnlyStore) -> dict:
    meta = run_meta(s)
    run = s.latest_run()
    summary = (run or {}).get("summary", {}) if run else {}
    checks = _check_summary(s, "")
    totals: dict[str, int] = defaultdict(int)
    for c in checks:
        for st, n in c["by_status"].items():
            totals[st] += n
    bs = summary.get("balance_sheets", {})
    stale_inputs = [{"snapshot": k, "series_id": sid, **v} for k, snap in bs.get("snapshots", {}).items()
                    for sid, v in snap.get("inputs", {}).items() if v.get("status") != "used"]

    # source health
    catalog = s.series_catalog()
    by_source: dict[str, dict] = {}
    for r in catalog:
        src = r["source"]
        b = by_source.setdefault(src, {"source": src, "series": 0, "observations": 0, "latest_observation": None})
        b["series"] += 1
        b["observations"] += r["n_observations"]
        if r["source"] != "TREASURY_DTS" or r["series_id"].startswith(("DTS_TGA", "DTS_DW")):
            b["latest_observation"] = max(filter(None, [b["latest_observation"], r["last_date"]]), default=None)
    prov = s.provenance()
    for p in prov:
        src = p["source"]
        if src in by_source:
            by_source[src]["last_retrieved"] = max(filter(None, [by_source[src].get("last_retrieved"),
                                                                 p["retrieved_at"]]))
    status_map = meta["sources"] or {}
    errors = meta["errors"] or []
    health = []
    for key, label, srcs in (("FRED", "FRED", ["FRED"]), ("TREASURY", "Treasury DTS/MTS",
                                                          ["TREASURY_DTS", "TREASURY_MTS"]),
                             ("BEA", "BEA NIPA", ["BEA_NIPA"])):
        errs = [e for e in errors if any(e.get("step", "").startswith(x) for x in srcs + [key])]
        st = str(status_map.get(key, "unknown"))
        health.append({"source": key, "label": label, "status": st,
                       "connected": st.startswith("live") and not errs,
                       "errors": errs, "detail": [by_source.get(x) for x in srcs if x in by_source]})
    extra = {k: v for k, v in status_map.items() if k not in ("FRED", "TREASURY", "BEA")}

    bea = [p for p in prov if p["source"] == "BEA_NIPA"]
    bea_meta = bea[-1]["metadata"] if bea else {}
    fred_units = []
    for p in prov:
        if p["source"] != "FRED":
            continue
        m = p["metadata"]
        fred_units.append({"series_id": p["endpoint"].split(":", 1)[-1], "title": m.get("title"),
                           "units_label": m.get("units_label"), "native_unit": m.get("native_unit"),
                           "seasonal_adjustment": m.get("seasonal_adjustment"),
                           "last_updated": m.get("last_updated"), "unit_mismatch": m.get("unit_mismatch"),
                           "record_count": p["record_count"], "retrieved_at": p["retrieved_at"]})
    treasury_units = [{"endpoint": p["endpoint"], "units": p["metadata"].get("units"),
                       "record_count": p["record_count"], "retrieved_at": p["retrieved_at"]}
                      for p in prov if p["source"].startswith("TREASURY")]
    failures = [{"check_id": r["check_id"], "observation_date": r["observation_date"], "residual": fin(r["residual"]),
                 "unit": r["unit"], "tolerance": r["tolerance"], "detail": r["detail"]}
                for r in s.residuals(status="reconciliation_failed")]
    awaiting = [{"check_id": r["check_id"], "observation_date": r["observation_date"], "detail": r["detail"]}
                for r in s.residuals(status="awaiting_data") if r["check_id"].startswith("BALANCE_SHEET")]
    return {"meta": meta,
            "quality_summary": {"residuals_by_status": dict(totals),
                                "raw_observations_by_quality": s.raw_quality_counts(),
                                "stale_or_excluded_inputs": stale_inputs,
                                "table_counts": {t: s.count(t) for t in (
                                    "raw_observations", "normalized_observations", "sector_transactions",
                                    "sector_positions", "calculated_metrics", "reconciliation_residuals",
                                    "data_provenance", "ingestion_conflicts")}},
            "source_health": health, "source_notes": extra,
            "bea_resolution": {"tables_validated": bea_meta.get("tables_validated", {}),
                               "resolved_lines": bea_meta.get("resolved_lines", [])},
            "fred_unit_checks": fred_units, "treasury_unit_metadata": treasury_units,
            "checks": checks, "failures": failures, "awaiting_data": awaiting}
