"""Runtime configuration. Secrets are read from the environment and never logged."""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB_PATH = ROOT / "data" / "us_macro_monitor.sqlite"
REPORTS_DIR = ROOT / "reports"

FRED_BASE_URL = "https://api.stlouisfed.org/fred/series/observations"
FRED_SERIES_URL = "https://api.stlouisfed.org/fred/series"  # series metadata (units, title)
TREASURY_BASE_URL = "https://api.fiscaldata.treasury.gov/services/api/fiscal_service"
BEA_BASE_URL = "https://apps.bea.gov/api/data/"


@dataclass(frozen=True)
class Credentials:
    fred_api_key: str | None
    bea_api_key: str | None

    @classmethod
    def from_env(cls) -> "Credentials":
        return cls(
            fred_api_key=os.environ.get("FRED_API_KEY") or None,
            bea_api_key=os.environ.get("BEA_API_KEY") or None,
        )

    def status(self) -> dict[str, str]:
        """Presence only -- never the value."""
        return {
            "FRED_API_KEY": "configured" if self.fred_api_key else "missing",
            "BEA_API_KEY": "configured" if self.bea_api_key else "missing",
        }

    def __repr__(self) -> str:  # never leak secrets via repr/logging
        return f"Credentials({self.status()})"
