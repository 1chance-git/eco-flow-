"""SYNTHETIC FIXTURES -- NOT LIVE DATA.

Deterministic, schema-faithful payloads that mimic FRED and BEA responses so
the full engine can be exercised when API keys are missing. Every record
produced from these payloads carries ``data_origin='fixture'`` and must never
be reported as live-data verification. Values are synthetic random walks with
plausible magnitudes, NOT historical observations.
"""
from __future__ import annotations

import math
import random
from datetime import date, timedelta
from typing import Any, Optional

from .config import BEA_BASE_URL, FRED_BASE_URL, FRED_SERIES_URL
from .ingestion.http import FixtureSession
from .models import RawObservation

NOTICE = "SYNTHETIC FIXTURE - NOT LIVE DATA"
FIXTURE_VINTAGE = "2026-12-01"


def _months(start: date, end: date) -> list[date]:
    out, d = [], date(start.year, start.month, 1)
    while d <= end:
        out.append(d)
        d = date(d.year + (d.month == 12), d.month % 12 + 1, 1)
    return out


def _quarters(start: date, end: date) -> list[date]:
    return [d for d in _months(start, end) if d.month in (1, 4, 7, 10)]


def _weeks(start: date, end: date) -> list[date]:
    d = start + timedelta(days=(2 - start.weekday()) % 7)  # Wednesdays
    out = []
    while d <= end:
        out.append(d)
        d += timedelta(days=7)
    return out


def _bdays(start: date, end: date) -> list[date]:
    out, d = [], start
    while d <= end:
        if d.weekday() < 5:
            out.append(d)
        d += timedelta(days=1)
    return out


def _walk(n: int, start: float, drift: float, vol: float, rng: random.Random, floor: float = 0.0) -> list[float]:
    v, out = start, []
    for _ in range(n):
        v = max(floor, v * (1 + drift + rng.gauss(0, vol)))
        out.append(v)
    return out


def synthetic_fred(start: date = date(1995, 1, 1), end: date = date(2026, 11, 30), seed: int = 7
                   ) -> dict[str, list[tuple[str, Optional[str]]]]:
    rng = random.Random(seed)
    S: dict[str, list[tuple[str, Optional[str]]]] = {}

    def put(sid: str, dates: list[date], vals: list[float], fmt: str = "{:.3f}") -> None:
        S[sid] = [(d.isoformat(), fmt.format(v)) for d, v in zip(dates, vals)]

    m, q, w, b = _months(start, end), _quarters(start, end), _weeks(start, end), _bdays(start, end)
    # inflation regime: slow cycle + shocks
    infl = [0.0018 + 0.0012 * math.sin(i / 30) + (0.004 if 316 <= i <= 340 else 0) for i in range(len(m))]
    cpi, pce, c, p = [], [], 150.0, 70.0
    for x in infl:
        c *= 1 + x + rng.gauss(0, 0.0015)
        p *= 1 + 0.85 * x + rng.gauss(0, 0.0012)
        cpi.append(c)
        pce.append(p)
    put("CPIAUCSL", m, cpi)
    put("PCEPI", m, pce)
    put("M2SL", m, _walk(len(m), 3500, 0.005, 0.004, rng), "{:.1f}")
    put("FEDFUNDS", m, [max(0.05, 3 + 2.5 * math.sin(i / 40) + rng.gauss(0, 0.1)) for i in range(len(m))], "{:.2f}")
    put("UNRATE", m, [5 + math.sin(i / 50) + rng.gauss(0, 0.1) for i in range(len(m))], "{:.1f}")
    gdp = _walk(len(q), 7500, 0.012, 0.006, rng)
    put("GDP", q, gdp, "{:.3f}")
    put("M2V", q, [1.9 + 0.3 * math.sin(i / 20) for i in range(len(q))], "{:.3f}")
    put("CMDEBT", q, [1000 * g * 0.75 * (1 + 0.1 * math.sin(i / 25)) for i, g in enumerate(gdp)], "{:.3f}")
    put("BCNSDODNS", q, [1000 * (g * 0.45 * (1 + 0.08 * math.sin(i / 18)) + rng.gauss(0, 20)) for i, g in enumerate(gdp)],
        "{:.3f}")
    put("TCMDODNS", q, [1000 * g * 2.4 * (1 + 0.04 * math.sin(i / 28)) for i, g in enumerate(gdp)], "{:.3f}")
    put("TCMDO", q, [1000 * g * 2.6 * (1 + 0.05 * math.sin(i / 30)) for i, g in enumerate(gdp)], "{:.3f}")
    put("TDSP", q, [10 + math.sin(i / 15) for i in range(len(q))], "{:.2f}")
    put("GFDEBTN", q, [g * 1000 * (0.6 + i * 0.005) for i, g in enumerate(gdp)], "{:.0f}")
    put("WALCL", w, _walk(len(w), 600000, 0.0012, 0.004, rng), "{:.0f}")
    put("TOTBKCR", w, _walk(len(w), 4000, 0.0011, 0.002, rng), "{:.4f}")
    put("WRESBAL", w, [1000 * v for v in _walk(len(w), 30, 0.002, 0.01, rng, 1.0)], "{:.1f}")
    y10 = [max(0.5, 5 - i / 2500 + 1.5 * math.sin(i / 700) + rng.gauss(0, 0.05)) for i in range(len(b))]
    y2 = [max(0.1, v - 1.2 * math.sin(i / 900) - 0.3 + rng.gauss(0, 0.05)) for i, v in enumerate(y10)]
    put("DGS10", b, y10, "{:.2f}")
    put("DGS2", b, y2, "{:.2f}")
    put("RRPONTSYD", b, [max(0.0, 300 + 800 * math.sin(i / 800)) for i in range(len(b))], "{:.3f}")
    # company micro-radar: HY spread and FX (synthetic, labelled fixture origin like everything else here)
    put("BAMLH0A0HYM2", b, [max(1.5, 4.0 + 1.5 * math.sin(i / 300) + rng.gauss(0, 0.05)) for i in range(len(b))], "{:.2f}")
    put("DEXUSEU", b, [1.1 + 0.15 * math.sin(i / 700) + rng.gauss(0, 0.003) for i in range(len(b))], "{:.4f}")
    put("DEXUSUK", b, [1.3 + 0.12 * math.sin(i / 650) + rng.gauss(0, 0.003) for i in range(len(b))], "{:.4f}")
    for sid, base, amp in (("DEXTAUS", 30.0, 2.0), ("DEXJPUS", 120.0, 15.0), ("DEXKOUS", 1200.0, 100.0), ("DEXSZUS", 0.92, 0.06), ("DEXCAUS", 1.3, 0.08), ("DEXCHUS", 6.9, 0.3)):
        put(sid, b, [base + amp * math.sin(i / 800) + rng.gauss(0, amp / 100) for i in range(len(b))], "{:.4f}")
    # FRED-style missing markers on holidays (".")
    for sid in ("DGS10", "DGS2"):
        S[sid] = [(d, "." if i % 97 == 0 else v) for i, (d, v) in enumerate(S[sid])]
    return S


_FRED_UNIT_LABELS = {"millions_usd": "Millions of U.S. Dollars", "billions_usd": "Billions of Dollars",
                     "percent": "Percent", "index": "Index 2017=100", "ratio": "Ratio", "fx_rate": "Currency Units to One U.S. Dollar"}


def fred_payload(series: list[tuple[str, Optional[str]]], obs_start: str, obs_end: str) -> dict[str, Any]:
    obs = [{"realtime_start": FIXTURE_VINTAGE, "realtime_end": FIXTURE_VINTAGE, "date": d, "value": v}
           for d, v in series if obs_start <= d <= obs_end]
    return {"_fixture_notice": NOTICE, "realtime_start": FIXTURE_VINTAGE, "realtime_end": FIXTURE_VINTAGE,
            "count": len(obs), "observations": obs}


# ---- BEA -----------------------------------------------------------------------
BEA_LAYOUT = {
    "T10105": [("1", "Gross domestic product", 1.0), ("2", "Personal consumption expenditures", 0.68),
               ("7", "Gross private domestic investment", 0.18), ("8", "Fixed investment", 0.175),
               ("9", "Nonresidential", 0.137), ("10", "Structures", 0.031), ("11", "Equipment", 0.051),
               ("12", "Intellectual property products", 0.055), ("13", "Residential", 0.038),
               ("15", "Net exports of goods and services", None), ("16", "Exports", 0.11),
               ("17", "Goods", 0.075), ("18", "Services", 0.035), ("19", "Imports", 0.14),
               ("22", "Government consumption expenditures and gross investment", 0.17)],
    "T50305": [("1", "Private fixed investment", 0.175), ("2", "Nonresidential", 0.137),
               ("3", "Structures", 0.031), ("9", "Equipment", 0.051),
               ("19", "Intellectual property products", 0.055), ("20", "Software", 0.024),
               ("21", "Research and development", 0.024), ("22", "Entertainment, literary, and artistic originals",
                                                            0.007),
               ("23", "Residential", 0.038), ("24", "Structures", 0.037)],
    # Mirrors the live BEA T11200 layout (verified 2026-12-02): the after-tax / dividends /
    # undistributed block appears twice -- economic basis (13-17) and book basis (41-47) --
    # so 'Net dividends' is duplicated (lines 16 and 46).
    "T11200": [("1", "National income", 0.85), ("13", "Corporate profits with IVA and CCAdj", 0.12),
               ("14", "Taxes on corporate income", 0.017), ("15", "Profits after tax with IVA and CCAdj", 0.103),
               ("16", "Net dividends", 0.058), ("17", "Undistributed profits with IVA and CCAdj", 0.045),
               ("41", "Corporate profits with IVA and CCAdj", 0.12),
               ("43", "Profits before tax (without IVA and CCAdj)", 0.125),
               ("44", "Taxes on corporate income", 0.017),
               ("45", "Profits after tax (without IVA and CCAdj)", 0.108),
               ("46", "Net dividends", 0.058),
               ("47", "Undistributed profits (without IVA and CCAdj)", 0.05)],
}


def synthetic_bea(start: date = date(1995, 1, 1), end: date = date(2026, 9, 30), seed: int = 11
                  ) -> dict[str, list[dict]]:
    rng = random.Random(seed)
    q = _quarters(start, end)
    gdp = _walk(len(q), 7_500_000, 0.012, 0.006, rng)  # millions, SAAR
    out: dict[str, list[dict]] = {}
    for table, lines in BEA_LAYOUT.items():
        rows = []
        for i, d in enumerate(q):
            period = f"{d.year}Q{(d.month - 1) // 3 + 1}"
            vals: dict[str, float] = {}
            for ln, desc, share in lines:
                if share is None:
                    continue
                noise = 1 + 0.1 * math.sin(i / (7 + int(ln))) + rng.gauss(0, 0.01)
                vals[ln] = round(gdp[i] * share * noise)
            if table == "T10105":
                vals["9"] = vals["10"] + vals["11"] + vals["12"]
                vals["15"] = vals["16"] - vals["19"]
            if table == "T50305":
                vals["21"] = min(vals["21"], vals["19"])  # R&D inside IPP
            if table == "T11200":
                vals["17"] = vals["15"] - vals["16"]
                vals["46"] = vals["16"]  # dividends carry no IVA/CCAdj: identical on both bases
                vals["44"] = vals["14"]
                vals["45"] = vals["43"] - vals["44"]
                vals["47"] = vals["45"] - vals["46"]
            for ln, desc, _ in lines:
                rows.append({"TableName": table, "SeriesCode": f"SYN{table}{ln}", "LineNumber": ln,
                             "LineDescription": desc, "TimePeriod": period, "METRIC_NAME": "Current Dollars",
                             "CL_UNIT": "Level", "UNIT_MULT": "6", "DataValue": f"{vals[ln]:,.0f}",
                             "NoteRef": table})
        out[table] = rows
    return out


def fixture_session(fred: Optional[dict] = None, bea: Optional[dict] = None) -> FixtureSession:
    fred = fred if fred is not None else synthetic_fred()
    bea = bea if bea is not None else synthetic_bea()

    def resolver(url: str, params: dict[str, Any]):
        if url == FRED_SERIES_URL:
            from .ingestion.fred_client import FRED_CATALOG  # local import: avoid cycle
            sid = params["series_id"]
            spec = FRED_CATALOG.get(sid)
            if sid not in fred or spec is None:
                return {"error_code": 400, "error_message": f"Bad Request. The series {sid} does not exist."}
            return {"_fixture_notice": NOTICE, "seriess": [{
                "id": sid, "title": spec.description, "units": _FRED_UNIT_LABELS[spec.native_unit],
                "seasonal_adjustment_short": spec.seasonal_adjustment, "last_updated": FIXTURE_VINTAGE}]}
        if url == FRED_BASE_URL:
            sid = params["series_id"]
            if sid not in fred:
                return {"error_code": 400, "error_message": f"Bad Request. The series {sid} does not exist."}
            return fred_payload(fred[sid], params["observation_start"], params["observation_end"])
        if url == BEA_BASE_URL:
            method = params.get("method")
            if method == "GetParameterValues" and params.get("ParameterName") == "TableName":
                vals = [{"TableName": t, "Description": t} for t in bea]
                return {"BEAAPI": {"Results": {"ParamValue": vals}}, "_fixture_notice": NOTICE}
            if method == "GetParameterValues" and params.get("ParameterName") == "LineNumber":
                # Simulates BEA rejecting LineNumber as a NIPA parameter -> fallback path
                return {"BEAAPI": {"Results": {"Error": {"APIErrorCode": "40",
                                                         "APIErrorDescription": "Invalid parameter"}}}}
            if method == "GetData":
                return {"BEAAPI": {"Results": {"Data": bea.get(params["TableName"], [])}}, "_fixture_notice": NOTICE}
        return None

    return FixtureSession(resolver)


def synthetic_treasury_raw(start: date = date(2014, 10, 1), end: date = date(2026, 11, 30), seed: int = 3
                           ) -> list[RawObservation]:
    """Synthetic TGA daily balances and MTS monthly receipts/outlays/interest (fixture origin)."""
    rng = random.Random(seed)
    out: list[RawObservation] = []

    def ob(sid: str, d: date, v: float, unit: str, freq: str, src: str) -> RawObservation:
        div = 1e6 if unit == "millions_usd" else 1e12
        return RawObservation(sid, src, d.isoformat(), d.isoformat(), v, unit, freq, "NSA", v / div,
                              "trillions_usd", "divide_by_1e6" if unit == "millions_usd" else "divide_by_1e12",
                              FIXTURE_VINTAGE, False, "validated", "fixture", "synthetic", "synthetic")
    tga = 400000.0
    for d in _bdays(start, end):
        tga = max(50000.0, tga + rng.gauss(500, 25000))
        out.append(ob("DTS_TGA_CLOSE", d, round(tga), "millions_usd", "daily", "TREASURY_DTS"))
    for i, d in enumerate(_months(start, end)):
        from .normalization.observation_dates import month_end
        me = month_end(d)
        rec = 2.5e11 * (1 + i * 0.004) * (1 + 0.3 * (d.month == 4) + rng.gauss(0, 0.05))
        outl = rec * (1.25 + rng.gauss(0, 0.08))
        intr = 2.0e10 * (1 + i * 0.008) * (1 + rng.gauss(0, 0.05))
        out.append(ob("MTS_RECEIPTS", me, round(rec, 2), "usd", "monthly", "TREASURY_MTS"))
        out.append(ob("MTS_OUTLAYS", me, round(outl, 2), "usd", "monthly", "TREASURY_MTS"))
        out.append(ob("MTS_DEFICIT", me, round(outl, 2) - round(rec, 2), "usd", "monthly", "TREASURY_MTS"))
        out.append(ob("MTS_INTEREST_GROSS", me, round(intr, 2), "usd", "monthly", "TREASURY_MTS"))
    return out


# ---- crypto fixtures (BLOCK CRYPTO-01): synthetic payloads with the exact shapes of the real public APIs --------------
def _unix(d: date) -> int:
    from datetime import datetime, timezone
    return int(datetime(d.year, d.month, d.day, tzinfo=timezone.utc).timestamp())


def crypto_fixture_session(today: date = date(2026, 12, 1), days: int = 420, seed: int = 21) -> FixtureSession:
    """Deterministic NOT-REAL crypto payloads (labelled fixture origin). Includes the current, incomplete UTC day in the
    daily feeds so the adapters' 'completed days only' rule is exercised, and an intraday last point in market_chart."""
    import random
    from datetime import timedelta
    rng = random.Random(seed)
    ds = [today - timedelta(days=i) for i in range(days, -1, -1)]          # oldest .. today (partial)
    sup, tvl, price = 150e9, 40e9, 30000.0
    charts, tvls, fees, prices, mcaps, vols, fng = [], [], [], [], [], [], []
    for i, d in enumerate(ds):
        sup *= 1 + rng.gauss(0.0006, 0.002)
        tvl *= 1 + rng.gauss(0.0004, 0.02)
        price *= 1 + rng.gauss(0.0005, 0.03)
        t = _unix(d)
        charts.append({"date": str(t), "totalCirculating": {"peggedUSD": sup}, "totalCirculatingUSD":
                       {"peggedUSD": sup * 0.995, "peggedEUR": sup * 0.004, "peggedVAR": sup * 0.001}})
        tvls.append({"date": t, "tvl": tvl})
        fees.append([t, max(1e6, 40e6 + rng.gauss(0, 6e6) + 2e5 * i / 10)])
        prices.append([t * 1000, price])
        mcaps.append([t * 1000, price * 19.5e6])
        vols.append([t * 1000, price * 19.5e6 * 0.04 * (1 + rng.gauss(0, 0.2))])
        fng.append({"value": str(int(max(1, min(99, 50 + 25 * rng.gauss(0, 1))))), "value_classification": "Neutral",
                    "timestamp": str(t), "time_until_update": "1"})
    prices.append([(_unix(today) + 15 * 3600) * 1000, price * 1.01])     # intraday point: must be dropped
    mcaps.append([prices[-1][0], price * 19.5e6]); vols.append([prices[-1][0], price * 19.5e6 * 0.04])
    assets = [{"id": "1", "name": "Tether", "pegType": "peggedUSD", "price": 0.999,
               "circulating": {"peggedUSD": sup * 0.99 * 0.6}, "circulatingPrevDay": {"peggedUSD": sup * 0.6 * 0.99 * 0.999},
               "circulatingPrevWeek": {"peggedUSD": sup * 0.6 * 0.99 * 0.99}, "circulatingPrevMonth": {"peggedUSD": sup * 0.6 * 0.99 * 0.97}},
              {"id": "2", "name": "USDC", "pegType": "peggedUSD", "price": 1.0,
               "circulating": {"peggedUSD": sup * 0.99 * 0.4}, "circulatingPrevDay": {"peggedUSD": sup * 0.4 * 0.99 * 0.999},
               "circulatingPrevWeek": {"peggedUSD": sup * 0.4 * 0.99 * 0.99}, "circulatingPrevMonth": {"peggedUSD": sup * 0.4 * 0.99 * 0.97}},
              {"id": "3", "name": "Euro Coin", "pegType": "peggedEUR", "price": None, "circulating": {"peggedEUR": 1e9}}]
    now_ms = (_unix(today) + 15 * 3600) * 1000

    def resolver(url: str, params: dict[str, Any]):
        if url.endswith("/stablecoincharts/all"):
            return charts
        if url.endswith("/stablecoins"):
            return {"peggedAssets": assets}
        if url.endswith("/historicalChainTvl"):
            return tvls
        if "/overview/fees" in url:
            return {"totalDataChart": fees}
        if url.endswith("/global"):
            return {"data": {"updated_at": now_ms // 1000, "total_market_cap": {"usd": price * 19.5e6 * 1.9},
                             "total_volume": {"usd": price * 19.5e6 * 0.08}, "market_cap_percentage": {"btc": 52.0}}}
        if url.endswith("/coins/markets"):
            iso = "2026-12-01T15:00:00.000Z"
            return [{"id": "bitcoin", "symbol": "btc", "current_price": price, "market_cap": price * 19.5e6, "total_volume": price * 8e5, "last_updated": iso},
                    {"id": "ethereum", "symbol": "eth", "current_price": price / 15, "market_cap": price / 15 * 120e6, "total_volume": price * 5e5, "last_updated": iso},
                    {"id": "solana", "symbol": "sol", "current_price": price / 300, "market_cap": price / 300 * 540e6, "total_volume": price * 1e5, "last_updated": iso}]
        if "/market_chart" in url:
            scale = 1.0 if "/bitcoin/" in url else 1 / 15
            return {"prices": [[a, b * scale] for a, b in prices], "market_caps": [[a, b * scale] for a, b in mcaps],
                    "total_volumes": [[a, b * scale] for a, b in vols]}
        if url.endswith("/fng/"):
            return {"name": "Fear and Greed Index", "data": list(reversed(fng))[:365]}
        return None

    return FixtureSession(resolver)
