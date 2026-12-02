"""BLOCK B -- raw persistence & vintage tracking."""
import json

from tests.helpers import raw
from us_macro_monitor.models import Frequency, SeriesKind
from us_macro_monitor.storage.repository import load_series


def test_duplicate_observation_ignored(store):
    s1 = store.insert_raw([raw("X", "2026-01-01", 100.0)])
    s2 = store.insert_raw([raw("X", "2026-01-01", 100.0)])
    assert (s1.inserted, s2.inserted, s2.duplicates_ignored) == (1, 0, 1)
    assert store.count("raw_observations") == 1


def test_conflicting_value_same_vintage_rejected_not_overwritten(store):
    store.insert_raw([raw("X", "2026-01-01", 100.0)])
    st = store.insert_raw([raw("X", "2026-01-01", 999.0)])
    assert st.conflicts_rejected == 1
    assert store.raw_history("X")[0].raw_value == 100.0
    assert store.count("ingestion_conflicts") == 1


def test_revision_preserves_previous_vintage(store):
    store.insert_raw([raw("X", "2026-01-31", 100.0, vintage="2026-02-15")])
    st = store.insert_raw([raw("X", "2026-01-31", 101.0, vintage="2026-03-15")])
    assert st.revisions_detected == 1
    hist = store.raw_history("X")
    assert [(o.vintage_date, o.raw_value) for o in hist] == [("2026-02-15", 100.0), ("2026-03-15", 101.0)]
    assert hist[1].quality_status == "revised" and hist[0].quality_status == "validated"
    assert store.latest_raw("X")[0].raw_value == 101.0


def test_missing_stored_as_null(store):
    store.insert_raw([raw("X", "2026-01-01", None)])
    r = store.conn.execute("SELECT raw_value, normalized_value, is_missing FROM raw_observations").fetchone()
    assert r["raw_value"] is None and r["normalized_value"] is None and r["is_missing"] == 1
    s = load_series(store, "X", SeriesKind.STOCK, Frequency.DAILY)
    assert s.points[0][1] is None


def test_provenance_masks_secrets(store):
    store.log_provenance("FRED", "ep", {"api_key": "SECRET", "series_id": "GDP"}, 1, {}, "live")
    p = json.loads(store.conn.execute("SELECT request_params FROM data_provenance").fetchone()[0])
    assert p["api_key"] == "***" and "SECRET" not in json.dumps(p)


def test_json_export(store, tmp_path):
    from us_macro_monitor.models import ReconciliationResidual
    store.upsert_residuals([ReconciliationResidual("C", "2026-01-01", 0.0, "trillions_usd", 1e-6, "validated")])
    paths = store.export_json(tmp_path)
    assert json.loads(open(paths["reconciliation_residuals"]).read())[0]["check_id"] == "C"
