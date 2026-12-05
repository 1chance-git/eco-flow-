"""US Macroeconomic Weather Radar -- read-only FastAPI layer (BLOCK 02).

    uvicorn us_macro_monitor.api.app:app --port 8000

Every GET endpoint reads BLOCK 01 storage through a read-only SQLite connection.
The only mutating endpoint, POST /api/v1/ingest/refresh, is disabled unless
MACRO_RADAR_ENABLE_REFRESH=1 and is restricted to loopback clients.
"""
from __future__ import annotations

import json
import math
import os
from collections import OrderedDict
from typing import Any, Callable, Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse

from . import company, compounding, crypto, exports, refresh
from . import services as svc
from .db import DataUnavailable, db_signature, open_store
from .schemas import (BalanceSheetsResponse, FlowsResponse, GaugesResponse, OverviewResponse,
                      ReconciliationResponse, TimeseriesResponse)

app = FastAPI(
    title="US Macroeconomic Weather Radar API",
    version="2.0.0",
    description="READ-ONLY analytical API over the BLOCK 01 normalization & stock-flow accounting engine. "
                "No forecasts, no policy controls. Missing inputs are returned as null with an "
                "awaiting_data status -- never imputed.",
)
# Read-only GETs are safe to share across preview / tunnel / mobile hosts: CORS allows any origin
# (no credentials) for GET only. Override with MACRO_RADAR_CORS="https://a.example,https://b.example".
# The mutating refresh endpoint is NOT exposed to cross-origin browsers (POST not in allow_methods)
# and is additionally guarded server-side (see ingest_refresh).
_cors = [o.strip() for o in os.environ.get("MACRO_RADAR_CORS", "*").split(",") if o.strip()]
app.add_middleware(CORSMiddleware, allow_origins=_cors, allow_methods=["GET"], allow_headers=["*"],
                   allow_credentials=False, max_age=600)

app.include_router(company.router)
app.include_router(compounding.router)

_CACHE: "OrderedDict[tuple, Any]" = OrderedDict()
_CACHE_MAX = 64


def _cached(key: tuple, fn: Callable[[Any], Any]) -> Any:
    """Memoize per database file version; a refresh (new file) invalidates automatically."""
    try:
        full = key + db_signature()
    except FileNotFoundError as e:
        raise DataUnavailable(str(e)) from e
    if full in _CACHE:
        _CACHE.move_to_end(full)
        return _CACHE[full]
    with open_store() as s:
        val = svc.clean(fn(s))
    _assert_finite(val)
    _CACHE[full] = val
    while len(_CACHE) > _CACHE_MAX:
        _CACHE.popitem(last=False)
    return val


def _assert_finite(obj: Any) -> None:
    if isinstance(obj, float) and not math.isfinite(obj):
        raise ValueError("non-finite number in API payload")
    if isinstance(obj, dict):
        for v in obj.values():
            _assert_finite(v)
    elif isinstance(obj, list):
        for v in obj:
            _assert_finite(v)


@app.exception_handler(DataUnavailable)
async def _unavailable(_: Request, exc: DataUnavailable) -> JSONResponse:
    return JSONResponse(status_code=503, content={"status": "awaiting_data", "detail": str(exc)})


@app.exception_handler(svc.UnknownSnapshot)
async def _unknown_snapshot(_: Request, exc: svc.UnknownSnapshot) -> JSONResponse:
    return JSONResponse(status_code=404, content={"detail": f"No balance-sheet snapshot for {exc.args[0]}; "
                                                            "use quarter_end, latest or a quarter_end_history date"})


@app.get("/api/v1/health", tags=["meta"])
def health() -> dict:
    try:
        return _cached(("health",), lambda s: {"status": "ok", "read_only": True, **svc.run_meta(s)})
    except DataUnavailable as e:
        return {"status": "awaiting_data", "read_only": True, "detail": str(e)}


@app.get("/api/v1/macro/overview", response_model=OverviewResponse, tags=["macro"])
def overview() -> Any:
    """Headline KPIs with observation/release dates, native frequency and quality status."""
    return _cached(("overview",), svc.overview)


@app.get("/api/v1/macro/flows", response_model=FlowsResponse, tags=["macro"])
def flows(window_days: int = Query(365, ge=30, le=1095, description="Trailing window for DTS flows")) -> Any:
    """Sector money flows (annualized and period-actual) with counterparty status and conservation check."""
    return _cached(("flows", window_days), lambda s: svc.flows(s, window_days))


@app.get("/api/v1/macro/balance-sheets", response_model=BalanceSheetsResponse, tags=["macro"])
def balance_sheets(as_of: str = Query("quarter_end", pattern=r"^(quarter_end|latest|\d{4}-\d{2}-\d{2})$",
                                      description="quarter_end, latest, or a date from quarter_end_history")) -> Any:
    """Sector balance sheets at the latest common quarter-end (default) or the latest snapshot."""
    return _cached(("bs", as_of), lambda s: svc.balance_sheets(s, as_of))


@app.get("/api/v1/macro/gauges", response_model=GaugesResponse, tags=["macro"])
def gauges() -> Any:
    """The four automated risk gauges with components, context and plain-English diagnostics."""
    return _cached(("gauges",), svc.gauges)


@app.get("/api/v1/macro/timeseries", response_model=TimeseriesResponse, tags=["macro"])
def timeseries(series: str = Query(..., description="Comma-separated ids: raw series (e.g. WALCL), "
                                                    "metric:<id>, gauge:<id>, derived:<id>"),
               window: Literal["1y", "5y", "10y", "max"] = "10y") -> Any:
    ids = [x.strip() for x in series.split(",") if x.strip()][:12]
    if not ids:
        raise HTTPException(422, "series is required")
    return _cached(("ts", tuple(ids), window), lambda s: svc.timeseries(s, ids, window))


@app.get("/api/v1/crypto/overview", tags=["crypto"])
def crypto_overview() -> Any:
    """Crypto liquidity & on-chain cash flows: pulse KPIs, secondary ratios, source status. UNOFFICIAL market data."""
    return _cached(("crypto", "overview"), crypto.overview)


@app.get("/api/v1/crypto/gauge", tags=["crypto"])
def crypto_gauge() -> Any:
    """crypto_liquidity_sentiment: z-score composite, 0-100 percentile needle, 30D baseline, RSI-14, stablecoin/M2."""
    return _cached(("crypto", "gauge"), crypto.gauge)


@app.get("/api/v1/macro/series", tags=["macro"])
def series_catalog() -> Any:
    """Catalog of series ids available to /timeseries."""
    return _cached(("catalog",), svc.series_catalog)


@app.get("/api/v1/macro/reconciliation", response_model=ReconciliationResponse, tags=["macro"])
def reconciliation() -> Any:
    """Data-quality summary, source health, BEA line provenance, FRED unit checks and residuals."""
    return _cached(("recon",), svc.reconciliation)


@app.get("/api/v1/macro/export.csv", tags=["export"])
def export_csv(dataset: Literal["balance_sheets", "gauges", "flows", "timeseries", "crypto"],
               as_of: str = Query("all", pattern=r"^(all|quarter_end|latest|\d{4}-\d{2}-\d{2})$"),
               series: str = "", window: Literal["1y", "5y", "10y", "max"] = "max",
               window_days: int = Query(365, ge=30, le=1095)) -> StreamingResponse:
    ids = [x.strip() for x in series.split(",") if x.strip()][:12]
    if dataset == "timeseries" and not ids:
        raise HTTPException(422, "series is required for dataset=timeseries")
    try:
        sig = db_signature()
    except FileNotFoundError as e:
        raise DataUnavailable(str(e)) from e
    with open_store() as s:  # materialize inside the connection's lifetime
        if dataset == "balance_sheets":
            chunks = list(exports.balance_sheets_csv(s, as_of))
        elif dataset == "gauges":
            chunks = list(exports.gauges_csv(s))
        elif dataset == "flows":
            chunks = list(exports.flows_csv(s, window_days))
        elif dataset == "crypto":
            chunks = list(exports.crypto_csv(s))
        else:
            chunks = list(exports.timeseries_csv(s, ids, window))
        meta = svc.run_meta(s)
    headers = {"Content-Disposition": f'attachment; filename="macro_radar_{dataset}.csv"',
               "X-Data-Source": "BLOCK 01 SQLite store (read-only)",
               "X-Data-Vintage": str(meta.get("data_vintage")), "X-Database": os.path.basename(sig[0])}
    return StreamingResponse(iter(chunks), media_type="text/csv", headers=headers)


@app.post("/api/v1/ingest/refresh", tags=["admin"], status_code=202)
def ingest_refresh(request: Request, mode: Literal["live", "fixture"] = "live") -> dict:
    """Pull fresh FRED/Treasury/BEA data in the background (admin/loopback only; disabled by default)."""
    if not refresh.enabled():
        raise HTTPException(403, "refresh disabled: set MACRO_RADAR_ENABLE_REFRESH=1 (or run the pipeline CLI)")
    host = request.client.host if request.client else ""
    if host not in refresh.LOOPBACK:
        raise HTTPException(403, "refresh is restricted to loopback clients")
    # A request relayed by a proxy (Next.js rewrite, tunnel, preview host) arrives from 127.0.0.1 too,
    # so loopback alone is not proof of a local admin: refuse anything carrying forwarding headers.
    if any(h in request.headers for h in refresh.FORWARDING_HEADERS):
        raise HTTPException(403, "refresh is not available through a proxy; call the API directly on the host")
    if not refresh.token_ok(request.headers.get("x-admin-token")):
        raise HTTPException(403, "refresh requires the X-Admin-Token header (MACRO_RADAR_ADMIN_TOKEN is set)")
    return refresh.start(mode)


@app.get("/api/v1/ingest/status", tags=["admin"])
def ingest_status() -> dict:
    return refresh.state() | {"enabled": refresh.enabled()}


def openapi_json() -> str:
    return json.dumps(app.openapi(), indent=1)
