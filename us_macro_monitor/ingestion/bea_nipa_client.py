"""BEA NIPA adapter with dynamic metadata discovery (PART 1.5).

Line numbers are NEVER hardcoded. Discovery sequence:
  1. GetParameterValues(TableName)       -> validate tables exist
  2. GetParameterValues(LineNumber, T..) -> resolve lines (if BEA supports it)
     fallback: resolve from LineNumber/LineDescription in the GetData payload
  3. GetData(Frequency=Q, Year=ALL)
Semantic identifiers resolve by description aliases, optionally anchored to a
parent line (e.g. 'Structures' that follows 'Nonresidential'). Ambiguous or
missing resolutions raise -- they are never guessed.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from typing import Optional

from ..config import BEA_BASE_URL
from ..models import QualityStatus, RawObservation
from ..normalization.observation_dates import bea_period_to_date
from ..normalization.units import parse_numeric, to_trillions, unit_from_bea_mult


@dataclass(frozen=True)
class SemanticLine:
    key: str
    table: str
    aliases: tuple[str, ...]
    anchor: Optional[tuple[str, ...]] = None  # must follow a line matching one of these
    note: str = ""


# Profit basis = ECONOMIC (with inventory valuation and capital consumption adjustments).
# Live T11200 (verified 2026-12-02) carries two blocks:
#   economic basis  13 Corporate profits with IVA and CCAdj / 14 Taxes / 15 Profits after tax
#                   with IVA and CCAdj / 16 Net dividends / 17 Undistributed profits with IVA and CCAdj
#   book basis      43 Profits before tax (without IVA and CCAdj) / 44 / 45 / 46 / 47 (without ...)
# (line 41 repeats line 13's description as the header of the book-basis reconciliation).
# Economic profits measure profits from current production (inventory gains and
# tax-depreciation effects removed), the standard basis for capital-allocation analysis.
# _AFTER_TAX is priority-ordered and used both as the after-tax aliases AND as the anchor
# of its components, so after-tax, dividends and undistributed resolve to ONE block.
_AFTER_TAX = ("Profits after tax with IVA and CCAdj", "Corporate profits after tax",
              "Profits after tax (without IVA and CCAdj)", "Profits after tax")

SEMANTIC_LINES: tuple[SemanticLine, ...] = (
    SemanticLine("gdp", "T10105", ("Gross domestic product",)),
    SemanticLine("private_fixed_investment", "T10105", ("Fixed investment",)),
    SemanticLine("nonresidential_investment", "T10105", ("Nonresidential",), anchor=("Fixed investment",)),
    SemanticLine("nonresidential_structures", "T10105", ("Structures",), anchor=("Nonresidential",)),
    SemanticLine("equipment_investment", "T10105", ("Equipment",), anchor=("Nonresidential",)),
    SemanticLine("intellectual_property", "T10105", ("Intellectual property products",), anchor=("Nonresidential",)),
    SemanticLine("exports_goods_services", "T10105", ("Exports", "Exports of goods and services"),
                 anchor=("Net exports of goods and services",)),
    SemanticLine("imports_goods_services", "T10105", ("Imports", "Imports of goods and services"),
                 anchor=("Net exports of goods and services",)),
    SemanticLine("net_exports", "T10105", ("Net exports of goods and services",)),
    SemanticLine("research_development", "T50305", ("Research and development",),
                 anchor=("Intellectual property products",),
                 note="Subcomponent of IPP - never added on top of IPP"),
    SemanticLine("corporate_profits_pretax", "T11200",
                 ("Corporate profits with IVA and CCAdj",
                  "Corporate profits with inventory valuation and capital consumption adjustments",
                  "Corporate profits before tax", "Profits before tax (without IVA and CCAdj)"),
                 anchor=("National income",),
                 note="Economic basis, before tax (line 13); line 41 repeats the description further down"),
    SemanticLine("corporate_profits_aftertax", "T11200", _AFTER_TAX),
    SemanticLine("corporate_dividends_paid", "T11200", ("Dividends paid", "Net dividends", "Dividends"),
                 anchor=_AFTER_TAX,
                 note="BEA T11200 publishes NET dividends of corporations"),
    SemanticLine("undistributed_profits", "T11200",
                 ("Undistributed profits with IVA and CCAdj",
                  "Undistributed corporate profits with IVA and CCAdj",
                  "Undistributed corporate profits", "Undistributed profits",
                  "Undistributed profits (without IVA and CCAdj)"),
                 anchor=_AFTER_TAX),
)
BEA_TABLES = tuple(sorted({s.table for s in SEMANTIC_LINES}))


class ResolutionError(LookupError):
    pass


@dataclass
class ResolvedLine:
    key: str
    table: str
    line_number: str
    description: str
    metadata_retrieved: str
    discovery_method: str


@dataclass
class TableLines:
    table: str
    lines: list[tuple[str, str]] = field(default_factory=list)  # (line_number, description) in order
    method: str = ""


def _norm(s: str) -> str:
    return " ".join(s.replace("\\", "").split()).strip().rstrip(":").lower()


def resolve_line(spec: SemanticLine, table_lines: TableLines, retrieved: str) -> ResolvedLine:
    """Aliases are tried in priority order; the first alias with a match wins.

    Anchors are ALSO priority-ordered: for a given alias, candidates following the
    first anchor (in tuple order) that has any match win over candidates following
    later anchors. Within one anchor, the match closest after it wins; ties raise.
    This disambiguates tables that repeat a description under alternative bases
    (live BEA T11200 lists 'Net dividends' under both 'Profits after tax with IVA
    and CCAdj' (line 16) and 'Profits after tax (without IVA and CCAdj)' (line 46)).
    """
    lines = table_lines.lines
    anchor_groups = [[_norm(a)] for a in spec.anchor] if spec.anchor else [[]]
    for alias in spec.aliases:
        for group in anchor_groups:
            anchors = set(group)
            candidates = []
            for i, (ln, desc) in enumerate(lines):
                if _norm(desc) != _norm(alias):
                    continue
                if anchors:
                    prior = [j for j in range(i) if _norm(lines[j][1]) in anchors]
                    if not prior:
                        continue
                    candidates.append((i - prior[-1], ln, desc))
                else:
                    candidates.append((0, ln, desc))
            if not candidates:
                continue
            candidates.sort()
            if len(candidates) > 1 and candidates[0][0] == candidates[1][0] and candidates[0][1] != candidates[1][1]:
                raise ResolutionError(f"{spec.key}: ambiguous lines {candidates[:2]}")
            _, ln, desc = candidates[0]
            return ResolvedLine(spec.key, spec.table, ln, desc, retrieved, table_lines.method)
    raise ResolutionError(f"{spec.key}: no line in {spec.table} matches {spec.aliases}")


class BEANipaClient:
    source = "BEA_NIPA"

    def __init__(self, session, api_key: Optional[str]) -> None:
        self.session = session
        self._key = api_key

    @property
    def data_origin(self) -> str:
        return getattr(self.session, "data_origin", "live")

    def _get(self, **params) -> dict:
        p = {"UserID": self._key or "", "ResultFormat": "JSON", **params}
        payload = self.session.get_json(BEA_BASE_URL, p)
        api = payload.get("BEAAPI", {})
        results = api.get("Results")
        err = api.get("Error") or (results.get("Error") if isinstance(results, dict) else None)
        if err:
            raise RuntimeError(f"BEA error: {err}")
        return results if isinstance(results, dict) else (results[0] if results else {})

    # step 1
    def list_tables(self) -> set[str]:
        res = self._get(method="GetParameterValues", datasetname="NIPA", ParameterName="TableName")
        return {v.get("TableName") for v in res.get("ParamValue", [])}

    # step 2 (with documented fallback)
    def line_catalog(self, table: str, data_rows: Optional[list[dict]] = None) -> TableLines:
        try:
            res = self._get(method="GetParameterValues", datasetname="NIPA", ParameterName="LineNumber",
                            TableName=table)
            vals = res.get("ParamValue", [])
            lines = [(str(v.get("Key") or v.get("LineNumber")), v.get("Desc") or v.get("LineDescription") or "")
                     for v in vals]
            if lines and all(d for _, d in lines):
                return TableLines(table, lines, "GetParameterValues:LineNumber")
        except Exception:  # BEA does not expose LineNumber as a NIPA parameter for all tables
            pass
        if data_rows is None:
            raise ResolutionError(f"{table}: no line metadata available")
        seen: dict[str, str] = {}
        for r in data_rows:
            seen.setdefault(str(r["LineNumber"]), r["LineDescription"])
        lines = sorted(seen.items(), key=lambda kv: int(kv[0]))
        return TableLines(table, lines, "GetData:LineNumber/LineDescription")

    # step 3
    def get_data(self, table: str, frequency: str = "Q", year: str = "ALL") -> list[dict]:
        res = self._get(method="GetData", datasetname="NIPA", TableName=table, Frequency=frequency, Year=year)
        return res.get("Data", [])

    def fetch(self, retrieved: Optional[str] = None) -> tuple[list[RawObservation], dict]:
        retrieved = retrieved or date.today().isoformat()
        available = self.list_tables()
        meta: dict = {"tables_validated": {}, "resolved_lines": []}
        out: list[RawObservation] = []
        for table in BEA_TABLES:
            meta["tables_validated"][table] = table in available
            if table not in available:
                continue
            rows = self.get_data(table)
            catalog = self.line_catalog(table, rows)
            for spec in (s for s in SEMANTIC_LINES if s.table == table):
                rl = resolve_line(spec, catalog, retrieved)
                meta["resolved_lines"].append(rl.__dict__)
                out.extend(self.parse_rows(rl, rows, retrieved))
        return out, meta

    def parse_rows(self, rl: ResolvedLine, rows: list[dict], vintage: str) -> list[RawObservation]:
        out = []
        for r in rows:
            if str(r["LineNumber"]) != rl.line_number:
                continue
            metric = r.get("METRIC_NAME", "")
            if metric and "current dollars" not in metric.lower():
                continue  # current-dollar values only
            unit = unit_from_bea_mult(r.get("UNIT_MULT"), r.get("CL_UNIT"))
            raw = parse_numeric(r.get("DataValue"))
            norm, nu, tr = to_trillions(raw, unit)
            out.append(RawObservation(
                series_id=f"BEA:{rl.key}", source=self.source,
                observation_date=bea_period_to_date(r["TimePeriod"]).isoformat(), release_date=vintage,
                raw_value=raw, native_unit=unit, native_frequency="quarterly", seasonal_adjustment="SAAR",
                normalized_value=norm, normalized_unit=nu, transformation=tr, vintage_date=vintage,
                is_missing=raw is None,
                quality_status=(QualityStatus.MISSING if raw is None else QualityStatus.VALIDATED).value,
                data_origin=self.data_origin, source_endpoint=f"{BEA_BASE_URL}?TableName={rl.table}",
                source_field=f"LineNumber={rl.line_number}:{rl.description}", raw_text=r.get("DataValue")))
        return out
