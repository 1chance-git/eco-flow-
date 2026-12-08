"""Build-time orchestration of the peer data (BLOCK MICRO-10): facts -> quotes -> TypeScript metrics -> peer graph.

    data/peer_metrics.json   per-company TTM revenue / operating margin / FCF / FCF-EV / OE-EV / ROIC (USD, from the Company page's own model)
    data/peer_graph.json     per-company provenance-tagged peers (filing-named, SEC SIC) and the public-cohort revenue / FCF share

Everything is fail-soft: a missing quote, an unreadable facts file or a failed Node step only removes the affected figures ("Awaiting Data").
"""
from __future__ import annotations

import json
import shutil
import subprocess
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Optional

from . import peer_facts, peer_graph, peer_quotes


def default_run_node(frontend_dir: Path, facts_dir: Path, quotes_json: Path, fx_json: Optional[Path], out_json: Path) -> bool:
    """Bundle snapshot/peer_metrics.ts with the repo's esbuild and run it with Node. Returns False (never raises) when Node tooling is unavailable."""
    esbuild = frontend_dir / "node_modules" / ".bin" / "esbuild"
    node = shutil.which("node")
    if not esbuild.exists() or not node:
        return False
    bundle = out_json.parent / ".peer_metrics.cjs"
    try:
        subprocess.run([str(esbuild), "snapshot/peer_metrics.ts", "--bundle", "--platform=node", "--format=cjs", "--tsconfig=tsconfig.json", f"--outfile={bundle}",
                        "--log-level=warning"], cwd=frontend_dir, check=True, capture_output=True, timeout=300)
        subprocess.run([node, str(bundle), str(facts_dir), str(quotes_json), str(fx_json) if fx_json else "-", str(out_json)], cwd=frontend_dir, check=True, capture_output=True, timeout=900)
        return out_json.exists()
    except (subprocess.SubprocessError, OSError):
        return False
    finally:
        bundle.unlink(missing_ok=True)


def _forms(cache_dir: Path, tickers: list[str]) -> dict[str, str]:
    out: dict[str, str] = {}
    for t in tickers:
        try:
            out[t] = (json.loads((cache_dir / f"{t}.json").read_text()).get("filing") or {}).get("form", "")
        except (OSError, ValueError):
            pass
    return out


def build_peer_data(cache_dir: Path, out_dir: Path, tickers: list[str], published: list[str], client: Optional[Any] = None, frontend_dir: Optional[Path] = None,
                    fx_json: Optional[Path] = None, budget_seconds: Optional[float] = None,
                    run_node: Callable[..., bool] = default_run_node, fetch: Callable[..., dict] = peer_quotes.fetch_quotes,
                    now: Optional[datetime] = None) -> dict:
    facts_dir = cache_dir / "facts"
    facts = peer_facts.refresh_peer_facts(facts_dir, tickers, client, budget_seconds=budget_seconds, now=now)
    have = [t for t in tickers if peer_facts.facts_path(facts_dir, t).exists()]
    adr = [t for t, f in _forms(cache_dir, have).items() if f == "20-F"]
    quotes = fetch(have, adr)
    cache_dir.mkdir(parents=True, exist_ok=True)
    quotes_json = cache_dir / "quotes.json"
    quotes_json.write_text(json.dumps(quotes, separators=(",", ":"), allow_nan=False))
    data = out_dir / "data"
    data.mkdir(parents=True, exist_ok=True)
    metrics_json = data / "peer_metrics.json"
    ran = run_node(frontend_dir or Path("frontend"), facts_dir, quotes_json, fx_json, metrics_json)
    metrics: dict[str, dict] = {}
    if ran and metrics_json.exists():
        metrics = json.loads(metrics_json.read_text()).get("metrics", {})
    else:
        metrics_json.write_text(json.dumps({"generated_at": None, "count": 0, "ok": 0, "metrics": {}}))
    graph = peer_graph.build_peer_graph(cache_dir, metrics, tickers, published, now=now)
    (data / "peer_graph.json").write_text(json.dumps(graph, separators=(",", ":"), allow_nan=False))
    return {"facts": facts, "quotes": len(quotes.get("closes", {})), "modelled": sum(1 for m in metrics.values() if m.get("status") == "ok"), "metrics": len(metrics), "graph": graph["count"], "node": ran}
