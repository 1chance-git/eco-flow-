"""Seasonal-adjustment labels. The engine never seasonally adjusts data itself;
it records the agency's convention so SA and NSA values are not mixed silently."""
from __future__ import annotations

SA = "SA"
SAAR = "SAAR"
NSA = "NSA"
NOT_APPLICABLE = "NA"


def is_seasonally_adjusted(label: str) -> bool:
    return label in (SA, SAAR)


def is_annualized_rate(label: str) -> bool:
    return label == SAAR


def require_compatible(a: str, b: str, context: str) -> None:
    """Warn-level guard: comparing SA with NSA is allowed only when explicitly
    documented by the caller (e.g. Treasury NSA cash vs BEA SAAR GDP)."""
    if is_seasonally_adjusted(a) != is_seasonally_adjusted(b):
        raise ValueError(f"{context}: mixing SA ({a}) and NSA ({b}) requires explicit override")
