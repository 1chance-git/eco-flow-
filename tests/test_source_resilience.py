"""BEA retry window and fail-closed deploys when a required source is not live."""
from __future__ import annotations

import pytest

from us_macro_monitor import pipeline
from us_macro_monitor.ingestion import http as http_mod
from us_macro_monitor.ingestion.http import HttpSession, SourceError


class _R:
    def __init__(self, code: int, body=None):
        self.status_code, self._body, self.text = code, body, ""

    def json(self):
        return self._body


def test_bea_retry_window_is_minutes_and_capped():
    s = HttpSession(**pipeline.BEA_RETRY)
    waits = [s.wait_for(i) for i in range(s.retries - 1)]
    assert waits == [5, 10, 20, 40, 60, 60]
    assert 150 <= sum(waits) <= 240  # rides out a multi-minute outage, bounded for CI


def test_retries_through_503_then_succeeds(monkeypatch):
    slept = []
    monkeypatch.setattr(http_mod.time, "sleep", slept.append)
    s = HttpSession(**pipeline.BEA_RETRY)
    seq = iter([_R(503), _R(503), _R(503), _R(200, {"ok": True})])
    monkeypatch.setattr(s._s, "get", lambda *a, **k: next(seq))
    assert s.get_json("https://apps.bea.gov/api/data/", {}) == {"ok": True}
    assert slept == [5, 10, 20]


def test_gives_up_without_a_trailing_sleep(monkeypatch):
    slept = []
    monkeypatch.setattr(http_mod.time, "sleep", slept.append)
    s = HttpSession(**pipeline.BEA_RETRY)
    monkeypatch.setattr(s._s, "get", lambda *a, **k: _R(503))
    with pytest.raises(SourceError, match="503"):
        s.get_json("https://apps.bea.gov/api/data/", {})
    assert len(slept) == s.retries - 1


def test_default_session_unchanged():
    s = HttpSession()
    assert [s.wait_for(i) for i in range(3)] == [1.5, 3.0, 6.0]


@pytest.mark.parametrize("sources,missing", [
    ({"FRED": "live", "TREASURY": "live (keyless)", "BEA": "live"}, []),
    ({"FRED": "live", "TREASURY": "live (keyless)", "BEA": "failed (see errors)"}, ["BEA"]),
    ({"FRED": "live, 2 series failed: ['X','Y']", "TREASURY": "live (keyless)", "BEA": "live"}, ["FRED"]),
    ({"FRED": "unavailable: FRED_API_KEY missing", "TREASURY": "live (keyless)"}, ["FRED", "BEA"]),
])
def test_missing_required_sources(sources, missing):
    got = pipeline.missing_required_sources(sources, ["FRED", "TREASURY", "BEA"])
    assert [g.split(":")[0] for g in got] == missing


def test_fixture_mode_never_fails_on_required_sources(tmp_path):
    assert pipeline.main(["--mode", "fixture", "--db", str(tmp_path / "f.sqlite"), "--require-sources", "BEA"]) == 0
