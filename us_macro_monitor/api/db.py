"""Read-only access to the BLOCK 01 SQLite store.

The database is opened with ``mode=ro`` (SQLite URI), so the API can never write to
BLOCK 01 storage. A fresh connection is opened per request: when an ingestion refresh
atomically replaces the database file, the next request sees the new file while
in-flight requests finish on the old one.
"""
from __future__ import annotations

import json
import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator, Optional

from ..config import ROOT

DEFAULT_DB = ROOT / "data" / "us_macro_monitor.sqlite"


class DataUnavailable(RuntimeError):
    """The BLOCK 01 database does not exist yet (run the pipeline first)."""


def db_path() -> Path:
    return Path(os.environ.get("MACRO_RADAR_DB", str(DEFAULT_DB)))


class ReadOnlyStore:
    def __init__(self, conn: sqlite3.Connection, path: Path) -> None:
        self.conn = conn
        self.path = path

    # ---- raw observations (latest vintage per observation date) -------------------
    def latest_series(self, series_id: str) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            """SELECT r.series_id, r.source, r.observation_date, r.vintage_date, r.release_date, r.raw_value,
                      r.native_unit, r.native_frequency, r.seasonal_adjustment, r.normalized_value,
                      r.normalized_unit, r.transformation, r.is_missing, r.quality_status, r.data_origin,
                      r.raw_text
               FROM raw_observations r
               JOIN (SELECT observation_date, MAX(vintage_date) AS v FROM raw_observations
                     WHERE series_id = ? GROUP BY observation_date) m
                 ON r.observation_date = m.observation_date AND r.vintage_date = m.v
               WHERE r.series_id = ?
               ORDER BY r.observation_date""", (series_id, series_id))
        return [dict(r) for r in rows]

    def latest_point(self, series_id: str) -> Optional[dict[str, Any]]:
        rows = [r for r in self.latest_series(series_id) if r["normalized_value"] is not None]
        return rows[-1] if rows else None

    def vintage_count(self, series_id: str) -> int:
        return self.conn.execute("SELECT COUNT(DISTINCT vintage_date) FROM raw_observations WHERE series_id=?",
                                 (series_id,)).fetchone()[0]

    def series_catalog(self) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            """SELECT series_id, source, native_frequency, normalized_unit, seasonal_adjustment,
                      COUNT(DISTINCT observation_date) AS n_observations, MIN(observation_date) AS first_date,
                      MAX(observation_date) AS last_date, COUNT(DISTINCT vintage_date) AS n_vintages
               FROM raw_observations GROUP BY series_id, source ORDER BY source, series_id""")
        return [dict(r) for r in rows]

    # ---- normalized observations (BLOCK 01 derived metrics) -----------------------
    def normalized_series(self, metric_id: str) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            """SELECT n.observation_date, n.vintage_date, n.normalized_value, n.quality_status, n.payload
               FROM normalized_observations n
               JOIN (SELECT observation_date, MAX(vintage_date) AS v FROM normalized_observations
                     WHERE metric_id = ? GROUP BY observation_date) m
                 ON n.observation_date = m.observation_date AND n.vintage_date = m.v
               WHERE n.metric_id = ? ORDER BY n.observation_date""", (metric_id, metric_id))
        return [dict(r) | {"payload": json.loads(r["payload"])} for r in rows]

    def normalized_metric_ids(self) -> list[str]:
        return [r[0] for r in self.conn.execute("SELECT DISTINCT metric_id FROM normalized_observations")]

    # ---- gauges -----------------------------------------------------------------------
    def gauge_records(self, gauge_id: str) -> list[dict[str, Any]]:
        return [json.loads(r[0]) for r in self.conn.execute(
            "SELECT payload FROM calculated_metrics WHERE gauge_id=? ORDER BY observation_date", (gauge_id,))]

    def gauge_ids(self) -> list[str]:
        return [r[0] for r in self.conn.execute("SELECT DISTINCT gauge_id FROM calculated_metrics")]

    # ---- accounting -------------------------------------------------------------------
    def position_dates(self) -> list[str]:
        return [r[0] for r in self.conn.execute(
            "SELECT DISTINCT observation_date FROM sector_positions ORDER BY observation_date")]

    def positions(self, as_of: str) -> list[dict[str, Any]]:
        return [json.loads(r[0]) for r in self.conn.execute(
            "SELECT payload FROM sector_positions WHERE observation_date=? ORDER BY sector, instrument", (as_of,))]

    def transactions(self, start: str, end: str, instrument: Optional[str] = None) -> list[dict[str, Any]]:
        q = "SELECT payload FROM sector_transactions WHERE observation_date BETWEEN ? AND ?"
        args: list[Any] = [start, end]
        if instrument:
            q += " AND payload LIKE ?"
            args.append(f'%"instrument": "{instrument}"%')
        return [json.loads(r[0]) for r in self.conn.execute(q, args)]

    def transaction_dates(self, instrument: str) -> list[str]:
        return [r[0] for r in self.conn.execute(
            "SELECT DISTINCT observation_date FROM sector_transactions WHERE payload LIKE ? ORDER BY 1",
            (f'%"instrument": "{instrument}"%',))]

    # ---- residuals / provenance / runs ----------------------------------------------
    def residual(self, check_id: str, as_of: str) -> Optional[dict[str, Any]]:
        r = self.conn.execute("SELECT * FROM reconciliation_residuals WHERE check_id=? AND observation_date=?",
                              (check_id, as_of)).fetchone()
        return None if r is None else dict(r) | {"detail": json.loads(r["detail"])}

    def residuals(self, prefix: str = "", status: Optional[str] = None) -> list[dict[str, Any]]:
        q = "SELECT * FROM reconciliation_residuals WHERE check_id LIKE ?"
        args: list[Any] = [prefix + "%"]
        if status:
            q += " AND status=?"
            args.append(status)
        q += " ORDER BY check_id, observation_date"
        return [dict(r) | {"detail": json.loads(r["detail"])} for r in self.conn.execute(q, args)]

    def residual_summary(self) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            """SELECT check_id, status, COUNT(*) AS n, MAX(ABS(residual)) AS max_abs_residual
               FROM reconciliation_residuals GROUP BY check_id, status ORDER BY check_id""")
        return [dict(r) for r in rows]

    def provenance(self, source: Optional[str] = None) -> list[dict[str, Any]]:
        q = "SELECT * FROM data_provenance"
        args: list[Any] = []
        if source:
            q += " WHERE source=?"
            args.append(source)
        return [dict(r) | {"metadata": json.loads(r["metadata"]), "request_params": json.loads(r["request_params"])}
                for r in self.conn.execute(q + " ORDER BY id", args)]

    def latest_run(self) -> Optional[dict[str, Any]]:
        try:
            r = self.conn.execute("SELECT * FROM pipeline_runs ORDER BY id DESC LIMIT 1").fetchone()
        except sqlite3.OperationalError:  # store written before BLOCK 02 added pipeline_runs
            return None
        if r is None:
            return None
        return dict(r) | {k: json.loads(r[k]) for k in ("sources", "errors", "summary")}

    def raw_quality_counts(self) -> dict[str, int]:
        return {r[0]: r[1] for r in self.conn.execute(
            "SELECT quality_status, COUNT(*) FROM raw_observations GROUP BY quality_status")}

    def count(self, table: str) -> int:
        return self.conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]  # noqa: S608 (internal names)


@contextmanager
def open_store(path: Optional[Path] = None) -> Iterator[ReadOnlyStore]:
    p = path or db_path()
    if not p.exists():
        raise DataUnavailable(f"BLOCK 01 database not found at {p}. Run: python -m us_macro_monitor.pipeline")
    conn = sqlite3.connect(f"file:{p}?mode=ro", uri=True, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    try:
        yield ReadOnlyStore(conn, p)
    finally:
        conn.close()


def db_signature(path: Optional[Path] = None) -> tuple[str, float, int]:
    """Cache key that changes whenever the database file is replaced or rewritten."""
    p = path or db_path()
    st = p.stat()
    return str(p), st.st_mtime, st.st_ino
