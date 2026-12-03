"""CSV exports. Every row carries provenance columns: observation_date, unit, frequency,
quality_status (plus source/series identifiers)."""
from __future__ import annotations

import csv
import io
from typing import Iterable, Iterator

from . import services as svc
from .db import ReadOnlyStore

DATASETS = ("balance_sheets", "gauges", "flows", "timeseries", "crypto")


def _csv(header: list[str], rows: Iterable[list]) -> Iterator[str]:
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(header)
    yield buf.getvalue()
    for row in rows:
        buf.seek(0)
        buf.truncate()
        w.writerow(["" if v is None else v for v in row])
        yield buf.getvalue()


def _num(v):
    v = svc.fin(v)
    return None if v is None else repr(v)


def balance_sheets_csv(s: ReadOnlyStore, as_of: str) -> Iterator[str]:
    snaps = ["quarter_end", "latest"] if as_of == "all" else [as_of]
    rows = []
    for snap in snaps:
        bs = svc.balance_sheets(s, snap)
        for sec in bs["sectors"]:
            for li in sec["line_items"]:
                rows.append([snap, bs["snapshot_date"], li["input"]["observation_date"] if li["input"] else
                             bs["snapshot_date"], sec["sector"], li["instrument"], li["side"],
                             _num(li["amount_trillions"]), li["unit"], "stock_snapshot", li["quality_status"],
                             li["source"], li["counterparty_verified"], li["note"]])
            net_q = sec["quality_status"] if sec["net_financial_position_trillions"] is not None else "awaiting_data"
            rows.append([snap, bs["snapshot_date"], bs["snapshot_date"], sec["sector"],
                         "NET_FINANCIAL_POSITION (assets - liabilities, signed)", "summary",
                         _num(sec["net_financial_position_trillions"]), "trillions_usd", "stock_snapshot",
                         net_q, "derived", "",
                         ";".join(sec["missing_inputs"]) or f"coverage={sec['coverage']}"])
            rows.append([snap, bs["snapshot_date"], bs["snapshot_date"], sec["sector"],
                         "MEASURED_NET (sum of measured signed positions)", "summary",
                         _num(sec["measured_net_trillions"]), "trillions_usd", "stock_snapshot",
                         sec["quality_status"], "derived", "", f"coverage={sec['coverage']}"])
            for b in sec["balancing_item"]:
                rows.append([snap, bs["snapshot_date"], bs["snapshot_date"], sec["sector"], b["instrument"],
                             "balancing_entry", _num(b["stored_signed_amount_trillions"]), "trillions_usd",
                             "stock_snapshot", b["quality_status"], "derived", "", b["interpretation"]])
    return _csv(["snapshot", "snapshot_date", "observation_date", "sector", "instrument", "side",
                 "amount_signed", "unit", "frequency", "quality_status", "source", "counterparty_verified", "note"],
                rows)


GAUGE_FREQUENCY = {"inflation_heat": "monthly", "debt_service_burden": "quarterly",
                   "yield_curve_treasury_liquidity_stress": "weekly", "speculative_vs_productive_capital": "quarterly"}


def gauges_csv(s: ReadOnlyStore) -> Iterator[str]:
    rows = []
    for gid in s.gauge_ids():
        for r in s.gauge_records(gid):
            for cid, c in r["components"].items():
                if not isinstance(c, dict) or cid in ("explanatory", "labels", "leverage_context_trillions_usd"):
                    continue
                rows.append([gid, r["observation_date"], cid, _num(c.get("value")), _num(c.get("z")),
                             _num(c.get("weight")), _num(r["score"]), _num(r["historical_percentile"]),
                             r["classification"], r["direction"], "z-score",
                             GAUGE_FREQUENCY.get(gid, "unknown"), r["method"], r["lookback"],
                             r["quality_status"]])
    return _csv(["gauge_id", "observation_date", "component", "component_value", "z", "weight", "score",
                 "historical_percentile", "classification", "direction", "unit", "frequency", "method", "lookback",
                 "quality_status"], rows)


def flows_csv(s: ReadOnlyStore, window_days: int) -> Iterator[str]:
    f = svc.flows(s, window_days)
    rows = [[p["period_start"], p["period_end"], p["from"], p["to"], p["category"], p["instrument"], p["kind"],
             _num(p["amount_period_trillions"]), _num(p["annualized_trillions_per_year"]), "trillions_usd",
             f"window_{p['days']}d", p["counterparty_status"], p["source"], p["n_transactions"]]
            for p in f["pipes"]]
    rows += [[c.get("start_date"), c.get("end_date"), c["from"], c["to"], c["series_id"], "stock", c["kind"],
              _num(c["change_trillions"]), _num(c["annualized_trillions_per_year"]), "trillions_usd",
              f"window_{window_days}d", c["quality_status"], c["series_id"], ""] for c in f["stock_changes"]]
    return _csv(["period_start", "observation_date", "from_sector", "to_sector", "category", "instrument", "kind",
                 "amount_period", "annualized_per_year", "unit", "frequency", "quality_status", "source",
                 "n_transactions"], rows)


def timeseries_csv(s: ReadOnlyStore, series: list[str], window: str) -> Iterator[str]:
    ts = svc.timeseries(s, series, window)
    rows = [[x["id"], p["date"], _num(p["value"]), x["unit"], x["frequency"], p["quality_status"],
             p.get("vintage_date"), x["source"]] for x in ts["series"] for p in x["points"]]
    return _csv(["series_id", "observation_date", "value", "unit", "frequency", "quality_status", "vintage_date",
                 "source"], rows)


def crypto_csv(s: ReadOnlyStore) -> Iterator[str]:
    from . import crypto
    return _csv(crypto.CSV_HEADER, crypto.csv_rows(s))
