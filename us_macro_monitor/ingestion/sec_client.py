"""Polite SEC EDGAR client (BLOCK MICRO-04).

SEC's fair-access policy: declare who you are in the User-Agent and stay under 10 requests/second. This client spaces
requests (default 0.12 s => <= ~8/s), honours ``Retry-After`` on HTTP 429, and backs off exponentially on 5xx / network
errors. Clock and sleep are injectable so tests never wait. Failures raise ``SecError`` and are never papered over.
"""
from __future__ import annotations

import os
import time
from typing import Any, Callable, Optional

import requests

DEFAULT_UA = "CompanyMicroRadar/1.0 (research@local.app)"


class SecError(RuntimeError):
    def __init__(self, message: str, status: Optional[int] = None) -> None:
        super().__init__(message)
        self.status = status


def user_agent() -> str:
    """SEC_USER_AGENT (a real "Name email" contact) wins; the descriptive default is used when it is not set."""
    return os.environ.get("SEC_USER_AGENT", "").strip() or DEFAULT_UA


class SecClient:
    def __init__(self, session: Optional[Any] = None, min_interval: float = 0.12, retries: int = 4, backoff: float = 1.0,
                 max_wait: float = 30.0, timeout: float = 30.0, sleep: Callable[[float], None] = time.sleep,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self.s = session or requests.Session()
        self.min_interval, self.retries, self.backoff, self.max_wait, self.timeout = min_interval, retries, backoff, max_wait, timeout
        self._sleep, self._clock = sleep, clock
        self._last = -1e9
        self.requests_made = 0

    def _pace(self) -> None:
        wait = self.min_interval - (self._clock() - self._last)
        if wait > 0:
            self._sleep(wait)
        self._last = self._clock()

    def get(self, url: str, accept: str = "application/json") -> requests.Response:
        last = "request failed"
        for attempt in range(self.retries):
            self._pace()
            self.requests_made += 1
            try:
                r = self.s.get(url, headers={"User-Agent": user_agent(), "Accept": accept, "Accept-Encoding": "gzip, deflate"}, timeout=self.timeout)
            except requests.RequestException as e:
                last = type(e).__name__
            else:
                if r.status_code == 200:
                    return r
                if r.status_code == 404:
                    raise SecError(f"HTTP 404 from {url}", 404)
                if r.status_code == 429 or r.status_code >= 500:
                    last = f"HTTP {r.status_code}"
                    try:
                        ra = float(r.headers.get("Retry-After", ""))
                    except ValueError:
                        ra = 0.0
                    if attempt < self.retries - 1:
                        self._sleep(min(self.max_wait, max(ra, self.backoff * 2 ** attempt)))
                    continue
                raise SecError(f"HTTP {r.status_code} from {url}", r.status_code)
            if attempt < self.retries - 1:
                self._sleep(min(self.max_wait, self.backoff * 2 ** attempt))
        raise SecError(f"{last} from {url} after {self.retries} attempts")

    def get_json(self, url: str) -> Any:
        try:
            return self.get(url).json()
        except ValueError as e:
            raise SecError(f"non-JSON response from {url}") from e

    def get_text(self, url: str) -> str:
        return self.get(url, accept="application/xml, text/xml, */*").text
