"""Optional, guarded ingestion refresh.

Disabled unless ``MACRO_RADAR_ENABLE_REFRESH=1`` and the request comes from loopback.
The BLOCK 01 pipeline runs in a background subprocess against a TEMPORARY database;
only on success is the file atomically swapped in (``os.replace``), so UI reads are
never blocked and never see a half-built store. API keys are inherited from the
environment and redacted from any captured output.
"""
from __future__ import annotations

import hmac
import os
import subprocess
import sys
import threading
from datetime import datetime, timezone
from typing import Any

from ..config import ROOT
from .db import db_path

LOOPBACK = {"127.0.0.1", "::1", "localhost", "testclient"}
FORWARDING_HEADERS = ("x-forwarded-for", "x-forwarded-host", "forwarded", "x-real-ip")
_lock = threading.Lock()
_state: dict[str, Any] = {"status": "idle", "started_at": None, "finished_at": None, "mode": None,
                          "returncode": None, "output_tail": None}


def enabled() -> bool:
    return os.environ.get("MACRO_RADAR_ENABLE_REFRESH") == "1"


def token_ok(supplied: str | None) -> bool:
    """If MACRO_RADAR_ADMIN_TOKEN is set, the request must present it (constant-time compare)."""
    expected = os.environ.get("MACRO_RADAR_ADMIN_TOKEN")
    if not expected:
        return True
    return supplied is not None and hmac.compare_digest(supplied.encode(), expected.encode())


def state() -> dict[str, Any]:
    with _lock:
        return dict(_state)


def _redact(text: str) -> str:
    for k in ("FRED_API_KEY", "BEA_API_KEY"):
        v = os.environ.get(k)
        if v:
            text = text.replace(v, "***")
    return text


def _run(mode: str) -> None:
    target = db_path()
    tmp = target.with_suffix(".refresh.sqlite")
    cmd = [sys.executable, "-m", "us_macro_monitor.pipeline", "--mode", mode, "--db", str(tmp)]
    try:
        proc = subprocess.run(cmd, cwd=str(ROOT), capture_output=True, text=True, timeout=3600)
        rc, out = proc.returncode, (proc.stdout + proc.stderr)[-2000:]
        if rc == 0 and tmp.exists():
            os.replace(tmp, target)
    except Exception as e:  # report, never crash the API
        rc, out = -1, str(e)
    finally:
        if tmp.exists():
            tmp.unlink()
    with _lock:
        _state.update(status="succeeded" if rc == 0 else "failed", returncode=rc,
                      finished_at=datetime.now(timezone.utc).isoformat(timespec="seconds"),
                      output_tail=_redact(out))


def start(mode: str) -> dict[str, Any]:
    with _lock:
        if _state["status"] == "running":
            return dict(_state)
        _state.update(status="running", mode=mode, returncode=None, output_tail=None, finished_at=None,
                      started_at=datetime.now(timezone.utc).isoformat(timespec="seconds"))
    threading.Thread(target=_run, args=(mode,), daemon=True).start()
    return state()
