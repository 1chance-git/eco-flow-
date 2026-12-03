"""HTTP helpers: retrying JSON GET and a fixture session for offline tests.

A ``FixtureSession`` serves canned JSON and marks everything it returns as
fixture-origin so it can never be reported as live-data verification.
"""
from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any, Callable, Optional

import requests


class SourceError(RuntimeError):
    pass


class HttpSession:
    data_origin = "live"

    def __init__(self, retries: int = 4, backoff: float = 1.5, timeout: float = 60.0,
                 max_wait: Optional[float] = None) -> None:
        self._s = requests.Session()
        self._s.headers["User-Agent"] = "us-macro-monitor/0.1 (read-only analytics)"
        self.retries, self.backoff, self.timeout, self.max_wait = retries, backoff, timeout, max_wait

    def wait_for(self, attempt: int) -> float:
        """Exponential backoff before retry ``attempt`` (0-based), optionally capped."""
        w = self.backoff * (2 ** attempt)
        return w if self.max_wait is None else min(w, self.max_wait)

    def get_json(self, url: str, params: dict[str, Any]) -> Any:
        last: Optional[Exception] = None
        for attempt in range(self.retries):
            try:
                r = self._s.get(url, params=params, timeout=self.timeout)
                if r.status_code in (429, 500, 502, 503, 504):
                    raise SourceError(f"HTTP {r.status_code} from {url}")
                if r.status_code >= 400:
                    # Client errors are not retried; surface the API's message (no secrets: params not echoed)
                    raise SourceError(f"HTTP {r.status_code} from {url}: {r.text[:300]}")
                return r.json()
            except (requests.RequestException, SourceError, ValueError) as e:
                last = e
                if isinstance(e, SourceError) and "HTTP 4" in str(e) and "HTTP 429" not in str(e):
                    break
                if attempt < self.retries - 1:
                    time.sleep(self.wait_for(attempt))
        raise SourceError(str(last))


class FixtureSession:
    """Routes requests to fixture payloads via a resolver(url, params) -> payload."""
    data_origin = "fixture"

    def __init__(self, resolver: Callable[[str, dict[str, Any]], Any]) -> None:
        self.resolver = resolver
        self.calls: list[tuple[str, dict[str, Any]]] = []

    def get_json(self, url: str, params: dict[str, Any]) -> Any:
        self.calls.append((url, dict(params)))
        payload = self.resolver(url, params)
        if payload is None:
            raise SourceError(f"no fixture for {url} {params}")
        return payload


def load_fixture(path: str | Path) -> Any:
    return json.loads(Path(path).read_text())
