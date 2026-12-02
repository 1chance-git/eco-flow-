"""Shared Treasury Fiscal Data plumbing: pagination + live metadata validation.

Unit scales are taken from each response's ``meta.dataFormats`` (e.g. DTS uses
"$1,000,000" = millions, MTS uses "$10.20" = exact dollars). If the scale
for a field changes between pages or is unrecognized, ingestion fails.
"""
from __future__ import annotations

from typing import Any, Iterator

from ..config import TREASURY_BASE_URL
from ..normalization.units import unit_from_treasury_format


class TreasurySchemaError(ValueError):
    pass


class TreasuryBase:
    source = "TREASURY"
    page_size = 10000

    def __init__(self, session) -> None:
        self.session = session

    @property
    def data_origin(self) -> str:
        return getattr(self.session, "data_origin", "live")

    def fetch_all(self, endpoint: str, params: dict[str, Any],
                  required_fields: tuple[str, ...]) -> tuple[list[dict], dict]:
        """Fetch every page. Returns (rows, meta) where meta['units'] maps each
        currency field to its validated native unit."""
        rows: list[dict] = []
        page = 1
        meta_units: dict[str, str] | None = None
        labels: dict[str, str] = {}
        total_pages = 1
        while page <= total_pages:
            p = dict(params)
            p["page[number]"] = page
            p["page[size]"] = self.page_size
            for attempt in (1, 2):  # one re-fetch on schema mismatch (transient bad pages observed live)
                payload = self.session.get_json(TREASURY_BASE_URL + endpoint, p)
                meta = payload.get("meta") or {}
                fmts = meta.get("dataFormats") or {}
                missing = [f for f in required_fields if f not in fmts]
                units = {f: unit_from_treasury_format(v) for f, v in fmts.items() if str(v).startswith("$")}
                mismatch = bool(missing) or (meta_units is not None and units != meta_units)
                if not mismatch:
                    break
                self.schema_refetches = getattr(self, "schema_refetches", 0) + 1
            if missing:
                raise TreasurySchemaError(f"{endpoint}: fields missing from meta.dataFormats: {missing}")
            if meta_units is None:
                meta_units = units
            elif units != meta_units:
                raise TreasurySchemaError(f"{endpoint}: unit scale changed between pages "
                                          f"(page {page}: {units} vs {meta_units})")
            labels = meta.get("labels") or labels
            rows.extend(payload.get("data") or [])
            total_pages = int(meta.get("total-pages") or 1)
            page += 1
        return rows, {"units": meta_units or {}, "labels": labels, "endpoint": endpoint,
                      "record_count": len(rows)}

    @staticmethod
    def iter_nonnull(rows: list[dict], field: str) -> Iterator[dict]:
        for r in rows:
            if r.get(field) not in (None, "null", ""):
                yield r
