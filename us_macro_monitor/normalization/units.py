"""Canonical unit conversion (PART 1.1).

USD trillions is the canonical dollar unit. Non-dollar units (percent,
index, ratio) pass through unchanged and can NEVER be converted to dollars.
"""
from __future__ import annotations

from typing import Optional

CANONICAL_DOLLAR_UNIT = "trillions_usd"

# native unit -> (divisor to reach trillions, transformation label)
DOLLAR_UNITS: dict[str, tuple[float, str]] = {
    "usd": (1_000_000_000_000.0, "divide_by_1e12"),
    "thousands_usd": (1_000_000_000.0, "divide_by_1e9"),
    "millions_usd": (1_000_000.0, "divide_by_1e6"),
    "billions_usd": (1_000.0, "divide_by_1000"),
    "trillions_usd": (1.0, "identity"),
}

NON_DOLLAR_UNITS = {"percent", "index", "ratio", "basis_points", "usd_price", "fx_rate"}  # usd_price = USD per unit (coin), never trillions


class UnitError(ValueError):
    """Raised when a conversion would mix incompatible statistical units."""


def is_dollar_unit(unit: str) -> bool:
    return unit in DOLLAR_UNITS or unit.startswith("trillions_usd")


def to_trillions(value: Optional[float], native_unit: str) -> tuple[Optional[float], str, str]:
    """Return (normalized_value, normalized_unit, transformation).

    Missing values stay ``None`` -- never zero.
    """
    if native_unit in DOLLAR_UNITS:
        divisor, label = DOLLAR_UNITS[native_unit]
        return (None if value is None else value / divisor), CANONICAL_DOLLAR_UNIT, label
    if native_unit in NON_DOLLAR_UNITS:
        return value, native_unit, "identity_non_dollar"
    raise UnitError(f"Unknown native unit: {native_unit!r}")


def unit_from_fred_label(label: Optional[str]) -> str:
    """Map FRED series metadata ``units`` (e.g. 'Millions of U.S. Dollars',
    'Billions of US Dollars', 'Percent', 'Index 2017=100', 'Ratio') to a canonical
    native unit. Unrecognised labels raise -- they are never guessed."""
    t = " ".join((label or "").lower().replace(".", "").split())
    if " to one " in t:   # FRED exchange rates: "U.S. Dollars to One Euro", "Taiwan Dollars to One U.S. Dollar" -> a price, not dollars
        return "fx_rate"
    if "dollar" in t:
        for word, unit in (("trillions", "trillions_usd"), ("billions", "billions_usd"),
                           ("millions", "millions_usd"), ("thousands", "thousands_usd")):
            if t.startswith(word + " of"):
                return unit
        if t in ("dollars", "us dollars"):
            return "usd"
    elif t.startswith("percent"):
        return "percent"
    elif t.startswith("index"):
        return "index"
    elif t == "ratio":
        return "ratio"
    raise UnitError(f"Unrecognised FRED units label: {label!r}")


def unit_from_treasury_format(data_format: str) -> str:
    """Map Treasury ``meta.dataFormats`` scale strings to a native unit.

    "$1,000,000" -> millions; "$10.20" -> exact dollars. Anything else is
    rejected so a silent schema change cannot corrupt the scale.
    """
    fmt = data_format.strip()
    if fmt == "$1,000,000":
        return "millions_usd"
    if fmt in ("$10.20", "$1.00", "$10"):
        return "usd"
    if fmt == "$1,000":
        return "thousands_usd"
    if fmt == "$1,000,000,000":
        return "billions_usd"
    raise UnitError(f"Unrecognized Treasury data format {data_format!r}")


def unit_from_bea_mult(unit_mult: str | int | None, cl_unit: str | None = None) -> str:
    """BEA reports scale as UNIT_MULT (power of ten) on 'Level' values."""
    if cl_unit and cl_unit.lower() not in ("level", "dollars", ""):
        # Percent changes, indexes, etc. are not dollar levels.
        if "percent" in cl_unit.lower():
            return "percent"
        return "index"
    mult = int(unit_mult) if unit_mult not in (None, "") else 0
    mapping = {0: "usd", 3: "thousands_usd", 6: "millions_usd", 9: "billions_usd", 12: "trillions_usd"}
    if mult not in mapping:
        raise UnitError(f"Unsupported BEA UNIT_MULT {unit_mult!r}")
    return mapping[mult]


def parse_numeric(text: object) -> Optional[float]:
    """Safely parse numeric strings ("1,234.5", "null", ".", "(NA)") -> float|None."""
    if text is None:
        return None
    if isinstance(text, (int, float)):
        return float(text)
    s = str(text).strip()
    if s in ("", ".", "null", "None", "(NA)", "(D)", "NA", "n/a", "---", "(X)"):
        return None
    s = s.replace(",", "").replace("$", "")
    try:
        return float(s)
    except ValueError:
        return None
