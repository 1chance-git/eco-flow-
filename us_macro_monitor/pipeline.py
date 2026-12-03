"""End-to-end BLOCK 01 pipeline.

    python -m us_macro_monitor.pipeline --mode live       # real APIs where reachable/keyed
    python -m us_macro_monitor.pipeline --mode fixture    # labeled synthetic data, separate DB

Live and fixture data are written to SEPARATE databases so synthetic values
can never contaminate live analytics or be reported as live verification.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

from .accounting.discrepancy_tracking import summarize
from .accounting.sector_balance_sheets import build_balance_sheets, instrument_conservation
from .accounting.stock_flow_reconciliation import run_treasury_reconciliation
from .accounting.transaction_flows import (Ledger, build_dts_transactions, build_foreign_trade_flows,
                                           treasury_cash_stock_flow)
from .analytics import capital_allocation as ca
from .analytics import fiscal_flows as ff
from .analytics import monetary_conditions as mc
from .analytics import risk_gauges as rg
from .config import REPORTS_DIR, ROOT, Credentials
from .ingestion.bea_nipa_client import BEANipaClient
from .ingestion.fred_client import FRED_CATALOG, FredClient
from .analytics import crypto as cx
from .ingestion import crypto_client as cc
from .ingestion.http import HttpSession
from .ingestion.treasury_dts_client import TGA_CLOSE, TGA_DEPOSITS, TGA_WITHDRAWALS, TreasuryDTSClient
from .ingestion.treasury_mts_client import INTEREST_SERIES, TreasuryMTSClient
from .models import Frequency, NormalizedObservation, QualityStatus, ReconciliationResidual, SeriesKind
from .normalization.frequencies import align_to_dates
from .normalization.observation_dates import parse_date
from .normalization.revisions import is_revised, revision_history
from .normalization.series import Series
from .storage.db import InsertStats, Store
from .storage.repository import load_series

FREQ = {"daily": Frequency.DAILY, "weekly": Frequency.WEEKLY, "monthly": Frequency.MONTHLY,
        "quarterly": Frequency.QUARTERLY}


class Run:
    def __init__(self, mode: str, db_path: Path) -> None:
        self.mode = mode
        if db_path.exists():
            db_path.unlink()  # each run rebuilds; raw history is re-fetched with vintages
        self.store = Store(db_path)
        self.db_path = db_path
        self.report: dict[str, Any] = {"mode": mode, "run_date": date.today().isoformat(), "sources": {},
                                       "ingestion": {}, "errors": [], "unavailable": []}

    def ingest(self, label: str, fn, *args, **kwargs) -> Optional[dict]:
        t0 = time.time()
        try:
            obs, meta = fn(*args, **kwargs)
        except Exception as e:  # source failures are reported, never hidden
            self.report["errors"].append({"step": label, "error": str(e)[:400]})
            return None
        stats: InsertStats = self.store.insert_raw(obs)
        origin = obs[0].data_origin if obs else "n/a"
        self.store.log_provenance(label.split(":")[0], meta.get("endpoint", label), {"args": list(args)},
                                  len(obs), {k: v for k, v in meta.items() if k != "parse_issues"}, origin)
        self.report["ingestion"][label] = {"observations": len(obs), "inserted": stats.inserted,
                                           "duplicates_ignored": stats.duplicates_ignored,
                                           "conflicts_rejected": stats.conflicts_rejected,
                                           "revisions_detected": stats.revisions_detected,
                                           "data_origin": origin, "seconds": round(time.time() - t0, 1),
                                           "units_from_metadata": meta.get("units"),
                                           "parse_issues": (meta.get("parse_issues") or [])[:5]}
        for k in ("title", "units_label", "native_unit", "unit_mismatch"):
            if meta.get(k) is not None:
                self.report["ingestion"][label][k] = meta[k]
        return meta


def ingest_live(run: Run, creds: Credentials, dts_start: str, mts_start: str,
                tga_start: Optional[str] = None) -> None:
    http = HttpSession()
    dts, mts = TreasuryDTSClient(http), TreasuryMTSClient(http)
    # TGA balances get a longer window than itemized flows: the liquidity-stress gauge needs
    # >=260 weekly TGAImpulse points. 2021-10-01 is where the current DTS schema begins (the
    # adapter does not map the pre-redesign 'Federal Reserve Account' rows).
    run.ingest("TREASURY_DTS:operating_cash_balance", dts.fetch_operating_cash_balance, tga_start or dts_start)
    run.ingest("TREASURY_DTS:deposits_withdrawals_operating_cash", dts.fetch_deposits_withdrawals, dts_start)
    pdt_start = date.fromordinal(date.today().toordinal() - 120).isoformat()
    run.ingest("TREASURY_DTS:public_debt_transactions", dts.fetch_public_debt_transactions, pdt_start)
    meta = run.ingest("TREASURY_DTS:federal_tax_deposits", dts.fetch_federal_tax_deposits, "2022-01-01")
    if meta is not None:
        last = run.store.conn.execute("SELECT MAX(observation_date) FROM raw_observations WHERE series_id LIKE "
                                      "'DTS_FTD_INFO:%'").fetchone()[0]
        run.report["sources"]["treasury_federal_tax_deposits_last_record"] = last
    run.ingest("TREASURY_MTS:mts_table_1", mts.fetch_table1, mts_start)
    run.ingest("TREASURY_MTS:mts_table_5_interest", mts.fetch_interest, mts_start)
    run.report["sources"]["TREASURY"] = "live (keyless)"

    status = creds.status()
    if creds.fred_api_key:
        fred = FredClient(http, creds.fred_api_key)
        failed = [sid for sid in FRED_CATALOG if run.ingest(f"FRED:{sid}", fred.fetch, sid, "1990-01-01") is None]
        run.report["sources"]["FRED"] = "live" if not failed else f"live, {len(failed)} series failed: {failed}"
    else:
        run.report["sources"]["FRED"] = "unavailable: FRED_API_KEY missing (api.stlouisfed.org returned HTTP 400 " \
                                        "'api_key is not set' when probed)"
        run.report["unavailable"] += [f"FRED:{s}" for s in FRED_CATALOG]
    if creds.bea_api_key:
        # apps.bea.gov has multi-minute 503 outages: its own, longer retry window (~3 min of waits)
        bea_http = HttpSession(**BEA_RETRY)
        ok = run.ingest("BEA_NIPA:T10105,T50305,T11200", BEANipaClient(bea_http, creds.bea_api_key).fetch)
        run.report["sources"]["BEA"] = "live" if ok is not None else "failed (see errors)"
    else:
        run.report["sources"]["BEA"] = "unavailable: BEA_API_KEY missing (apps.bea.gov also returned HTTP 503 " \
                                       "when probed)"
        run.report["unavailable"].append("BEA_NIPA:T10105,T50305,T11200")
    run.report["credentials"] = status
    ingest_crypto(run, cc.CryptoClient(cc.CryptoSession()))


BEA_RETRY = {"retries": 7, "backoff": 5.0, "max_wait": 60.0}  # waits 5,10,20,40,60,60 s


def missing_required_sources(sources: dict[str, Any], required: list[str]) -> list[str]:
    """Required sources whose status is not live ('live', 'live (keyless)'); partial FRED counts as missing."""
    bad = []
    for name in required:
        status = str(sources.get(name, "absent"))
        if not (status == "live" or status.startswith("live (")):
            bad.append(f"{name}: {status}")
    return bad


# ---- crypto liquidity & on-chain cash flows (BLOCK CRYPTO-01): optional, read-only, never fails a build -----------
CRYPTO_MAX_AGE_DAYS = {"daily": 3, "snapshot": 2}   # newest completed UTC day / newest quote allowed before 'stale'


def crypto_steps(client: cc.CryptoClient) -> list[tuple[str, Any, str]]:
    return [
        ("DEFILLAMA:stablecoin_charts", client.fetch_stablecoin_charts, "DEFILLAMA"),
        ("DEFILLAMA:stablecoin_snapshot", client.fetch_stablecoin_snapshot, "DEFILLAMA"),
        ("DEFILLAMA:tvl", client.fetch_tvl, "DEFILLAMA"),
        ("DEFILLAMA:fees", client.fetch_fees, "DEFILLAMA"),
        ("COINGECKO:global", client.fetch_cg_global, "COINGECKO"),
        ("COINGECKO:markets", client.fetch_cg_markets, "COINGECKO"),
        ("COINGECKO:chart:bitcoin", lambda: client.fetch_cg_chart("bitcoin"), "COINGECKO"),
        ("COINGECKO:chart:ethereum", lambda: client.fetch_cg_chart("ethereum"), "COINGECKO"),
        ("ALTERNATIVE_ME:fng", client.fetch_fng, "ALTERNATIVE_ME"),
    ]


def ingest_crypto(run: "Run", client: cc.CryptoClient) -> None:
    """Fetch every crypto endpoint independently. A failure is recorded and that source's data stays Awaiting Data /
    stale; the pipeline continues and the build is unaffected (CRYPTO is not a required source)."""
    endpoints: dict[str, str] = {}
    called_cg = False
    for label, fn, src in crypto_steps(client):
        if src == "COINGECKO":
            if called_cg:
                client.spaced()   # CoinGecko's free tier throttles bursts
            called_cg = True
        try:
            ok = run.ingest(label, fn)
        except Exception as e:  # noqa: BLE001 -- parsing bugs / odd payloads must not break the run either
            run.report["errors"].append({"step": label, "error": f"{type(e).__name__}: {str(e)[:300]}"})
            ok = None
        endpoints[label] = "ok" if ok is not None else "failed"
    run.report["crypto"] = {"endpoints": endpoints, "attribution": cc.ATTRIBUTION}
    run.report["sources"]["CRYPTO"] = crypto_status(run, endpoints)


def crypto_status(run: "Run", endpoints: dict[str, str]) -> str:
    """live | partial | stale | failed -- computed from what is actually stored (newest observation dates)."""
    failed = [k for k, v in endpoints.items() if v != "ok"]
    if len(failed) == len(endpoints):
        return "failed (see errors): every crypto endpoint failed; crypto panels show Awaiting Data"
    today = date.today()
    stale = []
    for sid, kind in ((cc.S_STABLE_SUPPLY, "daily"), (cc.S_TVL, "daily"), (cc.S_FEES, "daily"), (cc.S_FNG, "daily"),
                      (cc.S_TOTAL_MCAP, "snapshot")):
        rows = run.store.latest_raw(sid)
        newest = max((date.fromisoformat(r.observation_date) for r in rows if r.normalized_value is not None), default=None)
        if newest is not None and (today - newest).days > CRYPTO_MAX_AGE_DAYS[kind]:
            stale.append(f"{sid.split(':')[1]} {newest.isoformat()}")
    if failed:
        return f"partial ({len(failed)}/{len(endpoints)} endpoints failed: {', '.join(failed)})"
    if stale:
        return f"stale ({'; '.join(stale)})"
    return "live (keyless, UNOFFICIAL market data)"


def crypto_series(store: Store, sid: str, kind: SeriesKind) -> Optional[Series]:
    return _s(store, sid, Frequency.DAILY, kind)


def crypto_metrics(run: "Run") -> None:
    """Derived liquidity / valuation ratios and the crypto_liquidity_sentiment gauge (deterministic, read-only)."""
    store = run.store
    origin = "fixture" if run.mode == "fixture" else "live"
    vintage = date.today().isoformat()
    stable = crypto_series(store, cc.S_STABLE_SUPPLY, SeriesKind.STOCK)
    stable_usd = crypto_series(store, cc.S_STABLE_USD, SeriesKind.STOCK)
    snap = crypto_series(store, cc.S_STABLE_SNAPSHOT, SeriesKind.STOCK)
    tvl = crypto_series(store, cc.S_TVL, SeriesKind.STOCK)
    fees = crypto_series(store, cc.S_FEES, SeriesKind.FLOW)
    fng = crypto_series(store, cc.S_FNG, SeriesKind.RATIO)
    mcap, vol = crypto_series(store, cc.S_TOTAL_MCAP, SeriesKind.STOCK), crypto_series(store, cc.S_TOTAL_VOL, SeriesKind.FLOW)
    m2 = fred_series(store, "M2SL")
    out: list = []
    derived: dict[str, Optional[Series]] = {}

    def add(s: Optional[Series], category: str, source: str, inputs: list[str]) -> Optional[Series]:
        if s is not None:
            derived[s.series_id] = s
            out.extend(cx.to_normalized(s, category, source, vintage, origin, inputs))
        return s

    growth30 = None
    if stable is not None:
        add(cx.net_change(stable, 7, "crypto_stablecoin_net_flow_7d", "trillions_usd"), "crypto_liquidity", "DEFILLAMA", [cc.S_STABLE_SUPPLY])
        add(cx.net_change(stable, 30, "crypto_stablecoin_net_flow_30d", "trillions_usd"), "crypto_liquidity", "DEFILLAMA", [cc.S_STABLE_SUPPLY])
        growth30 = add(cx.growth_pct(stable, 30, "crypto_stablecoin_growth_30d_pct"), "crypto_liquidity", "DEFILLAMA", [cc.S_STABLE_SUPPLY])
    fee_mom = None
    if fees is not None:
        sum30 = cx.rolling_sum(fees, 30, "crypto_fees_30d_sum", "trillions_usd")
        ann = add(cx.annualize(sum30, 30, "crypto_fees_annualized"), "crypto_cash_flow", "DEFILLAMA", [cc.S_FEES])
        fee_mom = add(cx.growth_pct(sum30, 30, "crypto_fee_momentum_30d_pct"), "crypto_cash_flow", "DEFILLAMA", [cc.S_FEES])
        if tvl is not None and ann is not None:
            add(cx.ratio_series(ann, tvl, "crypto_fee_yield_pct", 100.0, "percent"), "crypto_cash_flow", "DEFILLAMA",
                [cc.S_FEES, cc.S_TVL])
    add(cx.stablecoin_to_m2_pct(stable, m2), "crypto_liquidity", "DEFILLAMA+FRED", [cc.S_STABLE_SUPPLY, "M2SL"])
    if fng is not None:
        add(cx.rolling_mean(fng, 30, "crypto_fear_greed_30d_avg"), "crypto_sentiment", "ALTERNATIVE_ME", [cc.S_FNG])
    for sym in ("BTC", "ETH"):
        px = crypto_series(store, f"CRYPTO:{sym}_PRICE", SeriesKind.PRICE)
        if px is not None:
            add(cx.rsi_wilder(px, out_id=f"crypto_{sym.lower()}_rsi14"), "crypto_market", "COINGECKO", [f"CRYPTO:{sym}_PRICE"])
    # point-in-time metrics (no free history): velocity, snapshot flows
    if mcap is not None and vol is not None:
        md, vd = mcap.as_dict(), vol.as_dict()
        common = sorted(set(md) & set(vd))
        if common:
            d = common[-1]
            vel = cx.velocity(vd[d], md[d])
            add(Series("crypto_liquidity_velocity", "ratio", SeriesKind.RATIO, Frequency.DAILY, [(d, vel)]), "crypto_market",
                "COINGECKO", [cc.S_TOTAL_VOL, cc.S_TOTAL_MCAP])
    if snap is not None:
        sd = snap.as_dict()
        now_d = max(sd)
        for back, mid in ((7, "crypto_stablecoin_net_flow_7d_snapshot"), (30, "crypto_stablecoin_net_flow_30d_snapshot")):
            a, b = sd.get(now_d), sd.get(now_d - timedelta(days=back))
            add(Series(mid, "trillions_usd", SeriesKind.FLOW, Frequency.DAILY,
                       [(now_d, None if a is None or b is None else cx._f(a - b))]), "crypto_liquidity", "DEFILLAMA", [cc.S_STABLE_SNAPSHOT])
    if out:
        store.upsert_normalized(out)

    # cross-check: /stablecoins snapshot (USD-pegged, now) vs the chart history (USD-pegged, last complete day)
    resid = []
    if snap is not None and stable_usd is not None:
        sd = snap.as_dict()
        now_v = sd.get(max(sd))
        last_d, last_v = next(((d, v) for d, v in reversed(stable_usd.points) if v is not None), (None, None))
        if now_v is not None and last_v:
            rel = abs(now_v - last_v) / last_v
            resid.append(ReconciliationResidual("CRYPTO_STABLECOIN_SNAPSHOT_VS_HISTORY", last_d.isoformat(), rel, "fraction", 0.01,
                                                QualityStatus.PROVISIONAL.value if rel <= 0.01 else QualityStatus.RECONCILIATION_FAILED.value,
                                                {"snapshot_trillions": now_v, "history_trillions": last_v, "history_date": last_d.isoformat(),
                                                 "note": "USD-pegged supply: live snapshot vs last completed UTC day; tolerance 1%"}, origin))
        store.upsert_residuals(resid)

    g = cx.liquidity_sentiment_gauge(growth30, fee_mom, fng)
    store.upsert_gauges(g)
    scored = [x for x in g if x.score is not None]
    run.report["crypto_gauge"] = (scored or g)[-1].to_dict() if g else None
    run.report["crypto_metrics"] = {"derived_series": sorted(derived), "observations": len(out)}


def ingest_fixture(run: Run) -> None:
    from .fixtures import NOTICE, fixture_session, synthetic_treasury_raw
    sess = fixture_session()
    fred = FredClient(sess, "fixture-key")
    for sid in FRED_CATALOG:
        if sid in ("MORTGAGE30US", "INDPRO", "PPIACO"):
            continue  # deliberately absent -> exercises unavailable-optional path
        run.ingest(f"FRED:{sid}", fred.fetch, sid, "1990-01-01", "2026-11-30")
    run.ingest("BEA_NIPA:T10105,T50305,T11200", BEANipaClient(sess, "fixture-key").fetch, "2026-12-01")
    obs = synthetic_treasury_raw()
    st = run.store.insert_raw(obs)
    run.report["ingestion"]["TREASURY:synthetic"] = {"observations": len(obs), "inserted": st.inserted,
                                                     "data_origin": "fixture"}
    run.report["sources"] = {"FRED": f"fixture ({NOTICE})", "BEA": f"fixture ({NOTICE})",
                             "TREASURY": f"fixture ({NOTICE})"}
    from .fixtures import crypto_fixture_session
    ingest_crypto(run, cc.CryptoClient(crypto_fixture_session(), pause=0, today=date(2026, 12, 1),
                                       now=lambda: datetime(2026, 12, 1, 15, 0, tzinfo=timezone.utc).timestamp()))
    run.report["sources"]["CRYPTO"] = f"fixture ({NOTICE})"


def _s(store: Store, sid: str, freq: Frequency, kind: SeriesKind, annualized: bool = False,
       alias: Optional[str] = None) -> Optional[Series]:
    return load_series(store, sid, kind, freq, annualized=annualized, alias=alias)


def fred_series(store: Store, sid: str) -> Optional[Series]:
    spec = FRED_CATALOG[sid]
    return _s(store, sid, FREQ[spec.frequency], spec.kind, spec.annualized)


def bea_series(store: Store, key: str) -> Optional[Series]:
    return _s(store, f"BEA:{key}", Frequency.QUARTERLY, SeriesKind.FLOW, annualized=True, alias=key)


def accounting(run: Run) -> None:
    store = run.store
    origin = "fixture" if run.mode == "fixture" else "live"
    ledger = Ledger()
    tx_stats = build_dts_transactions(store, ledger)
    residuals = treasury_cash_stock_flow(store, ledger)
    residuals += build_foreign_trade_flows(store, ledger)
    residuals += ledger.conservation_residuals(origin)
    store.upsert_transactions(ledger.transactions)
    store.upsert_residuals(residuals)
    run.report["transactions"] = tx_stats | {
        "total_in_ledger": len(ledger.transactions),
        "by_status": dict(Counter(t.reconciliation_status for t in ledger.transactions)),
        "by_instrument": dict(Counter(t.instrument for t in ledger.transactions))}

    # Balance sheets: (1) latest available snapshot (latest TGA date) and (2) latest common
    # quarter-end, where every quarterly Z.1 / debt stock is measured on the same date.
    tga = load_series(store, TGA_CLOSE, SeriesKind.STOCK, Frequency.DAILY)
    if tga is None or not tga.points:
        return
    latest_asof = tga.points[-1][0]
    series = {sid: fred_series(store, sid) for sid in BALANCE_SHEET_STALENESS_DAYS if sid != TGA_CLOSE}
    series[TGA_CLOSE] = tga
    quarterly = [s for sid, s in series.items() if s is not None and s.frequency == Frequency.QUARTERLY]
    q_ends = [s.last_period_end_on_or_before(latest_asof)[1] for s in quarterly]
    common_q_end = min(q_ends) if q_ends and all(q_ends) else None

    snapshots = {"latest": build_snapshot(series, latest_asof, origin)}
    history: list[str] = []
    if common_q_end is not None and common_q_end != latest_asof:
        snapshots["quarter_end"] = build_snapshot(series, common_q_end, origin)
        # Earlier quarter-ends for the historical selector: same inputs, same staleness rules
        # (a stock not measured close enough to that quarter-end is excluded, never carried).
        q = common_q_end
        for _ in range(QUARTER_END_HISTORY - 1):
            q = previous_quarter_end(q)
            snapshots[q.isoformat()] = build_snapshot(series, q, origin)
        history = sorted([common_q_end.isoformat()] + [k for k in snapshots if k[:1].isdigit()])
    for snap in snapshots.values():
        store.upsert_positions([p for s in snap.pop("_sheets") for p in s.positions])
        store.upsert_residuals(snap.pop("_residuals"))
    # "as_of"/"sheets" kept at top level (= latest snapshot) for backward compatibility.
    run.report["balance_sheets"] = {**{k: v for k, v in snapshots["latest"].items()},
                                    "common_quarter_end": None if common_q_end is None else common_q_end.isoformat(),
                                    "quarter_end_history": history,
                                    "staleness_policy_days": dict(BALANCE_SHEET_STALENESS_DAYS),
                                    "snapshots": snapshots}


# Max age (days) of a stock input relative to the snapshot date, measured from the
# observation's PERIOD END (quarter-end for Z.1 / GFDEBTN levels). Quarterly: one quarter
# plus the ~10-week Z.1 publication lag (a level naturally ages to ~165 days before the
# next release). TOTBKCR (H.8, weekly, published ~9 days after the Wednesday) -> 15 days.
BALANCE_SHEET_STALENESS_DAYS: dict[str, int] = {
    TGA_CLOSE: 4, "WALCL": 10, "WRESBAL": 10, "RRPONTSYD": 10, "TOTBKCR": 15,
    "GFDEBTN": 200, "BCNSDODNS": 200, "CMDEBT": 200}


QUARTER_END_HISTORY = 6  # common quarter-end plus the five before it


def previous_quarter_end(d: date) -> date:
    """Last day of the calendar quarter before the quarter containing ``d``."""
    first_month = 3 * ((d.month - 1) // 3) + 1
    return date(d.year, first_month, 1) - timedelta(days=1)


def build_snapshot(series: dict[str, Optional[Series]], asof: date, origin: str) -> dict[str, Any]:
    inputs: dict[str, Any] = {}

    def stock_at(sid: str) -> Optional[float]:
        s, max_days = series.get(sid), BALANCE_SHEET_STALENESS_DAYS[sid]
        if s is None:
            inputs[sid] = {"status": "missing_series"}
            return None
        obs_d, pe, v = s.last_period_end_on_or_before(asof)
        if obs_d is None:
            inputs[sid] = {"status": "no_observation_on_or_before_asof"}
            return None
        age = (asof - pe).days
        ok = age <= max_days
        inputs[sid] = {"observation_date": obs_d.isoformat(), "period_end_date": pe.isoformat(),
                       "age_days": age, "max_days": max_days, "value_trillions_usd": v,
                       "status": "used" if ok else "stale_excluded"}
        return v if ok else None

    sheets = build_balance_sheets(
        asof.isoformat(), tga=stock_at(TGA_CLOSE), walcl=stock_at("WALCL"),
        reserves=stock_at("WRESBAL"), rrp=stock_at("RRPONTSYD"),
        federal_debt=stock_at("GFDEBTN"), bank_credit=stock_at("TOTBKCR"),
        corporate_debt=stock_at("BCNSDODNS"), household_debt=stock_at("CMDEBT"))
    residuals = [s.check(origin) for s in sheets] + instrument_conservation(sheets, origin)
    return {"as_of": asof.isoformat(), "inputs": inputs,
            "sheets": {s.sector: {"assets": s.total("asset"), "liabilities": s.total("liability"),
                                  "equity_or_derived": s.total("equity"),
                                  # signed: assets - liabilities (equity_or_derived is an absolute size)
                                  "net_financial_position": s.total("asset") - s.total("liability"),
                                  "missing_inputs": s.missing_inputs,
                                  "positions": [p.to_dict() for p in s.positions]} for s in sheets},
            "_sheets": sheets, "_residuals": residuals}


def normalized_metrics(run: Run) -> None:
    store = run.store
    origin = "fixture" if run.mode == "fixture" else "live"
    out: list[NormalizedObservation] = []
    rec = _s(store, "MTS_RECEIPTS", Frequency.MONTHLY, SeriesKind.FLOW)
    outl = _s(store, "MTS_OUTLAYS", Frequency.MONTHLY, SeriesKind.FLOW)
    if rec and outl:
        vint = max(o.vintage_date for o in store.latest_raw("MTS_RECEIPTS"))
        out += ff.monthly_fiscal_observations(rec, outl, vint, origin)
    dep = _s(store, TGA_DEPOSITS, Frequency.DAILY, SeriesKind.FLOW)
    wdl = _s(store, TGA_WITHDRAWALS, Frequency.DAILY, SeriesKind.FLOW)
    if dep and wdl:
        m = ff.daily_treasury_metrics(dep, wdl)
        methods = {"net": (None, "none"), "avg7": (None, "trailing_7_reporting_observations"),
                   "arr_daily": (252, "business_day_run_rate_x252"),
                   "arr_7": (252, "business_day_run_rate_x252_of_avg7obs")}
        for k, s in m.items():
            factor, method = methods[k]
            for d, v in s.points[-400:]:
                out.append(NormalizedObservation(
                    s.series_id, "fiscal", d.isoformat(), "TREASURY_DTS", "daily", None, "millions_usd", v,
                    "trillions_usd_per_year" if factor else "trillions_usd", factor, method, False, False, False,
                    (QualityStatus.MISSING if v is None else QualityStatus.VALIDATED).value, d.isoformat(), origin,
                    s.provenance))
        net = m["net"]
        if net.points:
            end = net.points[-1][0]
            start = date(end.year, end.month, 1)
            run.report["fiscal_snapshot"] = {
                "latest_dts_date": end.isoformat(),
                "net_cash_flow_T": net.points[-1][1],
                "avg7obs_T": m["avg7"].points[-1][1],
                "arr_business_day_T": m["arr_daily"].points[-1][1],
                "arr_7_business_day_T": m["arr_7"].points[-1][1],
                "arr_calendar_month_to_date_T": ff.calendar_arr(net, start, end)}
    if rec and outl and rec.points:
        d = rec.points[-1][0]
        r, o = rec.points[-1][1], outl.as_dict()[d]
        run.report.setdefault("fiscal_snapshot", {}).update({
            "latest_mts_month": d.isoformat(), "receipts_T": r, "outlays_T": o, "deficit_T": o - r,
            "receipts_annualized_T": r * 12, "outlays_annualized_T": o * 12, "deficit_annualized_T": (o - r) * 12})
    # monetary conditions (FRED)
    snap: dict[str, Any] = {}
    gdp, m2 = fred_series(store, "GDP"), fred_series(store, "M2SL")
    d10, d2 = fred_series(store, "DGS10"), fred_series(store, "DGS2")
    if d10 and d2:
        yc = mc.yield_curve_10_2(d10, d2)
        snap["YC_10_2_latest"] = yc.last_on_or_before(yc.points[-1][0])
    if m2:
        g = mc.m2_yoy(m2)
        snap["g_M2_YoY_latest"] = g.last_on_or_before(g.points[-1][0])
    if gdp and m2:
        lr = mc.liquidity_ratio(gdp, m2)
        snap["LiquidityRatio_latest"] = lr.last_on_or_before(lr.points[-1][0])
        snap["GDP_T_SAAR_latest"] = gdp.points[-1]
        snap["GDP_quarter_actual_latest"] = (gdp.points[-1][0], gdp.points[-1][1] / 4)
    # BEA ratios
    st, eq, ip = (bea_series(store, k) for k in ("nonresidential_structures", "equipment_investment",
                                                 "intellectual_property"))
    if st and eq and ip:
        inr = ca.nonresidential_investment(st, eq, ip)
        bgdp = bea_series(store, "gdp")
        rd = bea_series(store, "research_development")
        pat = bea_series(store, "corporate_profits_aftertax")
        for name, s in (("PAS", ca.pas(inr, bgdp) if bgdp else None), ("RAS", ca.ras(rd, inr) if rd else None),
                        ("DPR", ca.dpr(bea_series(store, "corporate_dividends_paid"), pat) if pat else None),
                        ("UPR", ca.upr(bea_series(store, "undistributed_profits"), pat) if pat else None)):
            if s is not None and s.points:
                snap[f"{name}_latest"] = s.last_on_or_before(s.points[-1][0])
    run.report["monetary_and_allocation_snapshot"] = {k: [str(v[0]), v[1]] if isinstance(v, tuple) else v
                                                     for k, v in snap.items()}
    store.upsert_normalized(out)
    run.report["normalized_observations"] = len(out)


def gauges(run: Run) -> None:
    store = run.store
    g: list = []
    cpi, pce = fred_series(store, "CPIAUCSL"), fred_series(store, "PCEPI")
    g += rg.inflation_heat(cpi, pce, fred_series(store, "M2SL"), fred_series(store, "M2V"))
    rec = _s(store, "MTS_RECEIPTS", Frequency.MONTHLY, SeriesKind.FLOW)
    intr = _s(store, INTEREST_SERIES, Frequency.MONTHLY, SeriesKind.FLOW)
    fib = ff.interest_burden_quarterly(intr, rec) if intr and rec else None
    ian = ff.interest_annualized_quarterly(intr) if intr else None
    gdp = fred_series(store, "GDP")
    household_debt, economy_wide_debt = fred_series(store, "CMDEBT"), fred_series(store, "TCMDO")
    nonfinancial_debt = fred_series(store, "TCMDODNS")
    g += rg.debt_service_burden(fib, ian, gdp, nonfinancial_debt, fred_series(store, "BCNSDODNS"),
                                fred_series(store, "TDSP"), household_debt=household_debt,
                                all_sector_debt=economy_wide_debt)
    tga = load_series(store, TGA_CLOSE, SeriesKind.STOCK, Frequency.DAILY)
    g += rg.yield_liquidity_stress(fred_series(store, "DGS10"), fred_series(store, "DGS2"),
                                   fred_series(store, "WALCL"), tga, fred_series(store, "TOTBKCR"),
                                   fred_series(store, "FEDFUNDS"), fred_series(store, "WRESBAL"),
                                   fred_series(store, "RRPONTSYD"))
    g += rg.speculative_vs_productive(fred_series(store, "BCNSDODNS"), bea_series(store, "nonresidential_structures"),
                                      bea_series(store, "equipment_investment"),
                                      bea_series(store, "intellectual_property"), gdp,
                                      bea_series(store, "corporate_profits_aftertax"),
                                      bea_series(store, "undistributed_profits"),
                                      household_debt=household_debt, economy_wide_debt=economy_wide_debt,
                                      nonfinancial_debt=nonfinancial_debt)
    store.upsert_gauges(g)
    latest: dict[str, Any] = {}
    for gid in dict.fromkeys(x.gauge_id for x in g):
        recs = [x for x in g if x.gauge_id == gid]
        scored = [x for x in recs if x.score is not None]
        pick = (scored or recs)[-1].to_dict()
        if scored and recs[-1].observation_date != pick["observation_date"]:
            pick["most_recent_period"] = {"observation_date": recs[-1].observation_date,
                                          "quality_status": recs[-1].quality_status,
                                          "missing_inputs": recs[-1].missing_inputs}
        latest[gid] = pick
    # Partial live evidence: FederalInterestBurden is computable from Treasury alone.
    if fib is not None:
        valid = [(d.isoformat(), v) for d, v in fib.points if v is not None]
        latest.setdefault("debt_service_burden", {})["live_component_FederalInterestBurden_last4q"] = valid[-4:]
    run.report["gauges_latest"] = latest
    run.report["gauge_records"] = len(g)


def revision_evidence(run: Run) -> None:
    hist = revision_history(run.store.raw_history("MTS_OUTLAYS"))
    multi = {k: v for k, v in hist.items() if len(v) > 1}
    revised = {k: v for k, v in multi.items() if is_revised(v)}
    sample = next(iter(sorted(revised.items(), reverse=True)), None)
    run.report["revisions"] = {"series": "MTS_OUTLAYS", "observations_with_multiple_vintages": len(multi),
                               "observations_revised": len(revised),
                               "example": None if sample is None else {"observation": sample[0][1],
                                                                       "vintages": sample[1]},
                               "ingestion_conflicts": run.store.count("ingestion_conflicts")}


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=["live", "fixture"], default="live")
    ap.add_argument("--dts-start", default="2024-01-01")
    ap.add_argument("--tga-start", default="2021-10-01")
    ap.add_argument("--mts-start", default="2014-10-01")
    ap.add_argument("--db", default=None)
    ap.add_argument("--require-sources", default="",
                    help="Comma list (e.g. FRED,TREASURY,BEA): exit 2 if any is not live, so a deploy can "
                         "keep the last good site instead of publishing one with a source missing")
    a = ap.parse_args(argv)
    db = Path(a.db) if a.db else ROOT / "data" / ("us_macro_monitor.sqlite" if a.mode == "live"
                                                  else "fixture_demo.sqlite")
    run = Run(a.mode, db)
    if a.mode == "live":
        ingest_live(run, Credentials.from_env(), a.dts_start, a.mts_start, a.tga_start)
    else:
        ingest_fixture(run)
    run.report["treasury_reconciliation"] = summarize(run_treasury_reconciliation(run.store))
    accounting(run)
    normalized_metrics(run)
    gauges(run)
    crypto_metrics(run)
    revision_evidence(run)
    run.report["residual_summary_all"] = summarize(run.store.residuals())
    run.report["table_counts"] = {t: run.store.count(t) for t in
                                  ("raw_observations", "normalized_observations", "sector_transactions",
                                   "sector_positions", "calculated_metrics", "reconciliation_residuals",
                                   "data_provenance", "ingestion_conflicts")}
    out_dir = REPORTS_DIR / a.mode
    run.report["json_exports"] = run.store.export_json(out_dir / "exports")
    path = out_dir / "block01_report.json"
    path.write_text(json.dumps(run.report, indent=1, default=str))
    run.store.log_run(run.report)
    print(json.dumps({k: run.report[k] for k in ("mode", "sources", "errors", "table_counts")}, indent=1,
                     default=str))
    print(f"report: {path}")
    required = [s.strip().upper() for s in a.require_sources.split(",") if s.strip()]
    missing = missing_required_sources(run.report["sources"], required) if a.mode == "live" else []
    if missing:
        print("REQUIRED SOURCES NOT LIVE -- failing so the previous deploy stays up: " + "; ".join(missing),
              file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
