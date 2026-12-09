"""Export the API responses the radar UI requests into static files (read-only, via TestClient).

    python frontend/snapshot/export_snapshot.py <paths.json> <out_dir>
"""
import json
import sys
from pathlib import Path
from urllib.parse import urlencode

from fastapi.testclient import TestClient

from us_macro_monitor.api.app import app

spec = json.loads(Path(sys.argv[1]).read_text())
out = Path(sys.argv[2])
client = TestClient(app)


def bad(c):
    raise ValueError(f"non-finite JSON constant {c}")


import re


def data_file(path: str) -> str:  # mirrors lib/snapshot.ts snapshotDataFile
    return "data/" + re.sub(r"[^A-Za-z0-9]+", "_", path.lstrip("/")) + ".json"


def csv_file(params: dict) -> str:  # mirrors lib/snapshot.ts snapshotCsvFile
    return "exports/" + re.sub(r"[^A-Za-z0-9_-]+", "_", "__".join(f"{k}-{v}" for k, v in params.items())) + ".csv"


# Historical quarter-end balance sheets are data-driven (the pipeline decides which dates exist),
# so their paths come from the API rather than from the UI code.
history = client.get("/api/v1/macro/balance-sheets?as_of=quarter_end").json().get("quarter_end_history", [])
for d in history:
    path = f"/macro/balance-sheets?as_of={d}"
    spec["data"].append({"path": path, "file": data_file(path)})
    params = {"dataset": "balance_sheets", "as_of": d}
    spec["csv"].append({"params": params, "file": csv_file(params)})

# Market quotes for the public build: a build-time snapshot for a short watchlist (Yahoo via yfinance,
# UNOFFICIAL and delayed; the UI shows the date). Fail-soft: a Yahoo refusal (cloud IPs are often
# blocked) just leaves that ticker without a quote -- it never fails the build or invents a price.
import os

from fastapi import HTTPException

from us_macro_monitor.api import company as company_api

QUOTE_TICKERS = [t.strip().upper() for t in os.environ.get("QUOTE_TICKERS", "AAPL,MSFT,NVDA,JPM,XOM,MCD,ASML,TSM").split(",") if t.strip()]
quotes_ok = []
for t in QUOTE_TICKERS:
    try:
        quote = company_api.fetch_market(t)
        hist = company_api.fetch_price_history(t)
        hist["closes"] = company_api.thin_closes_for_quarters(hist["closes"])
        for path, body in ((f"/company/market/{t}", quote), (f"/company/market/{t}/history", hist)):
            dest = out / data_file(path)
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text(json.dumps(body, separators=(",", ":")))
        quotes_ok.append(t)
    except Exception as e:  # noqa: BLE001 -- any Yahoo failure (incl. HTTPException) is non-fatal
        detail = getattr(e, "detail", str(e))
        print(f"WARNING: no market quote for {t}: {type(e).__name__}: {detail}", file=sys.stderr)
print(f"market quotes exported for {len(quotes_ok)}/{len(QUOTE_TICKERS)} tickers: {quotes_ok}")

# Company micro-radar archetypes (BLOCK MICRO-04): trimmed SEC company facts + Form 4 insider summaries for MSFT, XOM, ASML and TSM, so the
# public site loads them instantly; live search for any other ticker is unchanged. Fail-soft: an SEC error just means that file is absent.
from us_macro_monitor.ingestion import company_precache, sec_form4
from us_macro_monitor.ingestion.sec_client import SecClient

_sec = SecClient()
_pc = company_precache.precache_company_facts(out, client=_sec)
_f4 = sec_form4.write_form4_snapshots(out, _pc["ciks"], _sec)
# 10-K / 20-F filing X-ray (BLOCK MICRO-06 / 09): ~400 large companies' latest annual reports (Item 1 / MD&A / footnotes / risks), parsed ahead of time and
# saved as small cited JSON (data/filing_qualitative_<TICKER>.json) plus data/filing_index.json (which tickers exist). The parsed summaries live in a persistent
# cache (filing_cache/, restored between CI runs): a run asks SEC for each company's newest filing reference and re-parses only what changed, within a time
# budget so a deploy never stalls. The raw 5-25 MB HTML never reaches the browser. Fail-soft per ticker.
import os

from us_macro_monitor.ingestion import filing_cache, filing_watchlist

_cache_dir = Path(os.environ.get("FILING_CACHE_DIR") or Path(__file__).resolve().parents[2] / "filing_cache")
_fc = filing_cache.refresh_filing_cache(_cache_dir, filing_watchlist.BROAD, _sec, budget_seconds=float(os.environ.get("FILING_BUDGET_SECONDS", "720")))
_fi = filing_cache.publish(_cache_dir, out, filing_watchlist.BROAD)
for _e in _pc["errors"] + _f4["errors"] + _fc["errors"][:15]:
    print(f"WARNING: company pre-cache {_e['step']}: {_e['error']}", file=sys.stderr)
print(f"company pre-cache: facts {_pc['written']}, form4 {_f4['written']}")
print(f"filing x-ray: published {_fi['count']} of {len(filing_watchlist.BROAD)} (parsed {len(_fc['parsed'])}, unchanged {len(_fc['unchanged'])}, failed {len(_fc['failed'])}, deferred {len(_fc['deferred'])})")

# 10Y $10K archetypes (BLOCK 04): 10-year monthly total-return (split- and dividend-adjusted) series from Yahoo, saved as data/compounding_<T>.json so the
# view loads instantly with no rate limits; any other ticker is fetched live by the browser. Fail-soft per ticker.
from us_macro_monitor.ingestion import compounding as _cmp

_cp = _cmp.precache(out)
for _e in _cp["errors"]:
    print(f"WARNING: compounding pre-cache {_e['step']}: {_e['error']}", file=sys.stderr)
print(f"compounding pre-cache: {_cp['written']}")

# Crypto starter-watchlist snapshots (BLOCK CRYPTO-03): the browser falls back to these (tagged CACHED SNAPSHOT) when live
# CoinGecko is rate limited. Fail-soft: any failure just means fewer snapshot files; it never fails the build.
from us_macro_monitor.ingestion import crypto_watchlist

_cw = crypto_watchlist.build_snapshots(out)
for _e in _cw["errors"]:
    print(f"WARNING: crypto snapshot {_e['step']}: {_e['error']}", file=sys.stderr)
print(f"crypto watchlist snapshots: {len(_cw['written'])} written {_cw['written']}, skipped {_cw['skipped']}")

for item in spec["data"]:
    r = client.get("/api/v1" + item["path"])
    r.raise_for_status()
    json.loads(r.text, parse_constant=bad)  # refuse NaN/Infinity
    dest = out / item["file"]
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(r.text)
for item in spec["csv"]:
    r = client.get("/api/v1/macro/export.csv?" + urlencode(item["params"]))
    r.raise_for_status()
    dest = out / item["file"]
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(r.text)
print(f"exported {len(spec['data'])} JSON + {len(spec['csv'])} CSV files to {out}")

# Competitive landscape (BLOCK MICRO-10): official SEC SIC codes + each company's TTM revenue / FCF / margins from the SAME XBRL model the Company page uses
# (run with Node at build time), giving every published company provenance-tagged peers and a public-cohort revenue / FCF share. Fail-soft: any missing input
# only removes the affected figures ("Awaiting Data"). Runs AFTER the data export so the FRED FX series file exists for foreign filers' currency conversion.
from us_macro_monitor.ingestion import peer_build

_fx = next(iter(sorted((out / "data").glob("macro_timeseries_series_DEX*.json"))), None)
_pd = peer_build.build_peer_data(_cache_dir, out, filing_watchlist.BROAD, list(_fi["tickers"]), _sec, frontend_dir=Path(__file__).resolve().parents[1], fx_json=_fx,
                                 budget_seconds=float(os.environ.get("PEER_BUDGET_SECONDS", "600")))
print(f"peer graph: {_pd['graph']} companies, {_pd['modelled']} of {_pd['metrics']} modelled, {_pd['quotes']} quotes, facts fetched {len(_pd['facts']['fetched'])}, "
      f"unchanged {len(_pd['facts']['unchanged'])}, failed {len(_pd['facts']['failed'])}, deferred {len(_pd['facts']['deferred'])}, node ok={_pd['node']}")
for _e in _pd["facts"]["errors"][:10]:
    print(f"WARNING: peer facts {_e['step']}: {_e['error']}", file=sys.stderr)
if _fx is None:
    print("WARNING: no FX series file found: foreign filers' peer metrics stay Awaiting Data", file=sys.stderr)
