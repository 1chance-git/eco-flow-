"""SQLite persistence for the four core data contracts plus provenance and
reconciliation residuals.

Raw observations are *append-only*: the natural key is
(source, series_id, observation_date, vintage_date). A re-delivered identical
observation is ignored; a conflicting value for the same key is rejected and
logged as a discrepancy -- the historical value is never overwritten.
"""
from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable, Optional

from ..models import (NormalizedObservation, QualityStatus, RawObservation, ReconciliationResidual, RiskGauge,
                      SectorPosition, SectorTransaction)

SCHEMA = """
CREATE TABLE IF NOT EXISTS raw_observations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    series_id TEXT NOT NULL,
    observation_date TEXT NOT NULL,
    vintage_date TEXT NOT NULL,
    release_date TEXT,
    raw_value REAL,              -- NULL when missing; never 0
    raw_text TEXT,
    native_unit TEXT NOT NULL,
    native_frequency TEXT NOT NULL,
    seasonal_adjustment TEXT NOT NULL,
    normalized_value REAL,
    normalized_unit TEXT NOT NULL,
    transformation TEXT NOT NULL,
    is_missing INTEGER NOT NULL,
    quality_status TEXT NOT NULL,
    data_origin TEXT NOT NULL,
    source_endpoint TEXT,
    source_field TEXT,
    ingested_at TEXT NOT NULL,
    UNIQUE (source, series_id, observation_date, vintage_date)
);
CREATE INDEX IF NOT EXISTS ix_raw_series ON raw_observations(series_id, observation_date);

CREATE TABLE IF NOT EXISTS normalized_observations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    metric_id TEXT NOT NULL,
    observation_date TEXT NOT NULL,
    vintage_date TEXT NOT NULL,
    payload TEXT NOT NULL,
    normalized_value REAL,
    quality_status TEXT NOT NULL,
    computed_at TEXT NOT NULL,
    UNIQUE (metric_id, observation_date, vintage_date)
);

CREATE TABLE IF NOT EXISTS sector_transactions (
    transaction_id TEXT PRIMARY KEY,
    observation_date TEXT NOT NULL,
    payload TEXT NOT NULL,
    reconciliation_status TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sector_positions (
    sector TEXT NOT NULL,
    instrument TEXT NOT NULL,
    observation_date TEXT NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (sector, instrument, observation_date)
);

CREATE TABLE IF NOT EXISTS calculated_metrics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    gauge_id TEXT NOT NULL,
    observation_date TEXT NOT NULL,
    payload TEXT NOT NULL,
    quality_status TEXT NOT NULL,
    computed_at TEXT NOT NULL,
    UNIQUE (gauge_id, observation_date)
);

CREATE TABLE IF NOT EXISTS reconciliation_residuals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    check_id TEXT NOT NULL,
    observation_date TEXT NOT NULL,
    residual REAL,
    unit TEXT NOT NULL,
    tolerance REAL NOT NULL,
    status TEXT NOT NULL,
    detail TEXT NOT NULL,
    data_origin TEXT NOT NULL,
    computed_at TEXT NOT NULL,
    UNIQUE (check_id, observation_date)
);

CREATE TABLE IF NOT EXISTS data_provenance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    request_params TEXT NOT NULL,
    retrieved_at TEXT NOT NULL,
    record_count INTEGER,
    metadata TEXT NOT NULL,      -- e.g. Treasury meta.dataFormats, BEA line resolution
    data_origin TEXT NOT NULL
);

-- One row per pipeline run: source health, errors, snapshot metadata (BLOCK 02 API reads it).
CREATE TABLE IF NOT EXISTS pipeline_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mode TEXT NOT NULL,
    run_date TEXT NOT NULL,
    finished_at TEXT NOT NULL,
    sources TEXT NOT NULL,
    errors TEXT NOT NULL,
    summary TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ingestion_conflicts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    series_id TEXT NOT NULL,
    observation_date TEXT NOT NULL,
    vintage_date TEXT NOT NULL,
    stored_value REAL,
    rejected_value REAL,
    detected_at TEXT NOT NULL
);
"""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


@dataclass
class InsertStats:
    inserted: int = 0
    duplicates_ignored: int = 0
    conflicts_rejected: int = 0
    revisions_detected: int = 0

    def __iadd__(self, o: "InsertStats") -> "InsertStats":
        self.inserted += o.inserted
        self.duplicates_ignored += o.duplicates_ignored
        self.conflicts_rejected += o.conflicts_rejected
        self.revisions_detected += o.revisions_detected
        return self


def _same(a: Optional[float], b: Optional[float]) -> bool:
    if a is None or b is None:
        return a is None and b is None
    return abs(a - b) <= 1e-9 * max(1.0, abs(a), abs(b))


class Store:
    def __init__(self, path: str | Path = ":memory:") -> None:
        if str(path) != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(str(path))
        self.conn.row_factory = sqlite3.Row
        self.conn.executescript(SCHEMA)

    def close(self) -> None:
        self.conn.close()

    # ---- raw observations (append-only, vintage-tracked) ------------------
    def insert_raw(self, observations: Iterable[RawObservation]) -> InsertStats:
        stats = InsertStats()
        cur = self.conn.cursor()
        for o in observations:
            row = cur.execute(
                "SELECT raw_value FROM raw_observations WHERE source=? AND series_id=? AND observation_date=? "
                "AND vintage_date=?", (o.source, o.series_id, o.observation_date, o.vintage_date)).fetchone()
            if row is not None:
                if _same(row["raw_value"], o.raw_value):
                    stats.duplicates_ignored += 1
                else:
                    stats.conflicts_rejected += 1
                    cur.execute("INSERT INTO ingestion_conflicts (source, series_id, observation_date, vintage_date,"
                                " stored_value, rejected_value, detected_at) VALUES (?,?,?,?,?,?,?)",
                                (o.source, o.series_id, o.observation_date, o.vintage_date, row["raw_value"],
                                 o.raw_value, _now()))
                continue
            prior = cur.execute(
                "SELECT raw_value FROM raw_observations WHERE source=? AND series_id=? AND observation_date=? "
                "AND vintage_date<? ORDER BY vintage_date DESC LIMIT 1",
                (o.source, o.series_id, o.observation_date, o.vintage_date)).fetchone()
            status = o.quality_status
            if prior is not None and not _same(prior["raw_value"], o.raw_value):
                status = QualityStatus.REVISED.value
                stats.revisions_detected += 1
            cur.execute(
                "INSERT INTO raw_observations (source, series_id, observation_date, vintage_date, release_date,"
                " raw_value, raw_text, native_unit, native_frequency, seasonal_adjustment, normalized_value,"
                " normalized_unit, transformation, is_missing, quality_status, data_origin, source_endpoint,"
                " source_field, ingested_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (o.source, o.series_id, o.observation_date, o.vintage_date, o.release_date, o.raw_value, o.raw_text,
                 o.native_unit, o.native_frequency, o.seasonal_adjustment, o.normalized_value, o.normalized_unit,
                 o.transformation, int(o.is_missing), status, o.data_origin, o.source_endpoint, o.source_field,
                 _now()))
            stats.inserted += 1
        self.conn.commit()
        return stats

    def _row_to_raw(self, r: sqlite3.Row) -> RawObservation:
        return RawObservation(
            series_id=r["series_id"], source=r["source"], observation_date=r["observation_date"],
            release_date=r["release_date"], raw_value=r["raw_value"], native_unit=r["native_unit"],
            native_frequency=r["native_frequency"], seasonal_adjustment=r["seasonal_adjustment"],
            normalized_value=r["normalized_value"], normalized_unit=r["normalized_unit"],
            transformation=r["transformation"], vintage_date=r["vintage_date"], is_missing=bool(r["is_missing"]),
            quality_status=r["quality_status"], data_origin=r["data_origin"], source_endpoint=r["source_endpoint"],
            source_field=r["source_field"], raw_text=r["raw_text"])

    def raw_history(self, series_id: str, source: Optional[str] = None) -> list[RawObservation]:
        q = "SELECT * FROM raw_observations WHERE series_id=?"
        args: list = [series_id]
        if source:
            q += " AND source=?"
            args.append(source)
        q += " ORDER BY observation_date, vintage_date"
        return [self._row_to_raw(r) for r in self.conn.execute(q, args)]

    def latest_raw(self, series_id: str, source: Optional[str] = None) -> list[RawObservation]:
        """Latest vintage per observation date (as-of-now view)."""
        latest: dict[str, RawObservation] = {}
        for o in self.raw_history(series_id, source):
            latest[o.observation_date] = o  # ordered by vintage ascending
        return [latest[k] for k in sorted(latest)]

    def series_ids(self, source: Optional[str] = None, prefix: str = "") -> list[str]:
        q = "SELECT DISTINCT series_id FROM raw_observations WHERE series_id LIKE ?"
        args: list = [prefix + "%"]
        if source:
            q += " AND source=?"
            args.append(source)
        return [r[0] for r in self.conn.execute(q, args)]

    # ---- other contracts ---------------------------------------------------
    def upsert_normalized(self, obs: Iterable[NormalizedObservation]) -> int:
        n = 0
        for o in obs:
            self.conn.execute(
                "INSERT OR REPLACE INTO normalized_observations (metric_id, observation_date, vintage_date, payload,"
                " normalized_value, quality_status, computed_at) VALUES (?,?,?,?,?,?,?)",
                (o.metric_id, o.observation_date, o.vintage_date, json.dumps(o.to_dict()), o.normalized_value,
                 o.quality_status, _now()))
            n += 1
        self.conn.commit()
        return n

    def upsert_transactions(self, txs: Iterable[SectorTransaction]) -> int:
        n = 0
        for t in txs:
            self.conn.execute("INSERT OR REPLACE INTO sector_transactions VALUES (?,?,?,?)",
                              (t.transaction_id, t.observation_date, json.dumps(t.to_dict()), t.reconciliation_status))
            n += 1
        self.conn.commit()
        return n

    def upsert_positions(self, positions: Iterable[SectorPosition]) -> int:
        n = 0
        for p in positions:
            self.conn.execute("INSERT OR REPLACE INTO sector_positions VALUES (?,?,?,?)",
                              (p.sector, p.instrument, p.observation_date, json.dumps(p.to_dict())))
            n += 1
        self.conn.commit()
        return n

    def upsert_gauges(self, gauges: Iterable[RiskGauge]) -> int:
        n = 0
        for g in gauges:
            self.conn.execute("INSERT OR REPLACE INTO calculated_metrics (gauge_id, observation_date, payload,"
                              " quality_status, computed_at) VALUES (?,?,?,?,?)",
                              (g.gauge_id, g.observation_date, json.dumps(g.to_dict()), g.quality_status, _now()))
            n += 1
        self.conn.commit()
        return n

    def upsert_residuals(self, residuals: Iterable[ReconciliationResidual]) -> int:
        n = 0
        for r in residuals:
            self.conn.execute(
                "INSERT OR REPLACE INTO reconciliation_residuals (check_id, observation_date, residual, unit,"
                " tolerance, status, detail, data_origin, computed_at) VALUES (?,?,?,?,?,?,?,?,?)",
                (r.check_id, r.observation_date, r.residual, r.unit, r.tolerance, r.status, json.dumps(r.detail),
                 r.data_origin, _now()))
            n += 1
        self.conn.commit()
        return n

    def log_provenance(self, source: str, endpoint: str, params: dict, record_count: int, metadata: dict,
                       data_origin: str) -> None:
        safe = {k: ("***" if k.lower() in ("api_key", "userid") else v) for k, v in params.items()}
        self.conn.execute("INSERT INTO data_provenance (source, endpoint, request_params, retrieved_at, record_count,"
                          " metadata, data_origin) VALUES (?,?,?,?,?,?,?)",
                          (source, endpoint, json.dumps(safe, default=str), _now(), record_count,
                           json.dumps(metadata, default=str), data_origin))
        self.conn.commit()

    def log_run(self, report: dict) -> None:
        """Persist the run's source health, errors and summary (never credentials)."""
        summary = {k: v for k, v in report.items() if k not in ("sources", "errors")}
        self.conn.execute("INSERT INTO pipeline_runs (mode, run_date, finished_at, sources, errors, summary)"
                          " VALUES (?,?,?,?,?,?)",
                          (report.get("mode", ""), report.get("run_date", ""), _now(),
                           json.dumps(report.get("sources", {}), default=str),
                           json.dumps(report.get("errors", []), default=str), json.dumps(summary, default=str)))
        self.conn.commit()

    def count(self, table: str) -> int:
        return self.conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]  # noqa: S608 (internal names)

    def residuals(self, check_prefix: str = "") -> list[dict]:
        rows = self.conn.execute("SELECT * FROM reconciliation_residuals WHERE check_id LIKE ? ORDER BY check_id,"
                                 " observation_date", (check_prefix + "%",))
        return [dict(r) | {"detail": json.loads(r["detail"])} for r in rows]

    def gauges(self) -> list[dict]:
        return [json.loads(r["payload"]) for r in
                self.conn.execute("SELECT payload FROM calculated_metrics ORDER BY gauge_id, observation_date")]

    def export_json(self, out_dir: str | Path) -> dict[str, str]:
        """JSON repository layer: dump each contract table to a JSON file."""
        out = Path(out_dir)
        out.mkdir(parents=True, exist_ok=True)
        paths = {}
        for table in ("normalized_observations", "sector_transactions", "sector_positions", "calculated_metrics"):
            rows = [json.loads(r["payload"]) for r in self.conn.execute(f"SELECT payload FROM {table}")]  # noqa: S608
            p = out / f"{table}.json"
            p.write_text(json.dumps(rows, indent=1, default=str))
            paths[table] = str(p)
        p = out / "reconciliation_residuals.json"
        p.write_text(json.dumps(self.residuals(), indent=1, default=str))
        paths["reconciliation_residuals"] = str(p)
        return paths
