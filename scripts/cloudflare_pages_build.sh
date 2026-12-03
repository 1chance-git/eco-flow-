#!/usr/bin/env bash
# Build: live BLOCK 01 pipeline -> static read-only radar snapshot in ./dist (used by
# .github/workflows/deploy-radar.yml; also usable as a Cloudflare Pages Git-integration build command).
#
# Cloudflare Pages settings (Settings > Builds & deployments):
#   Build command:          bash scripts/cloudflare_pages_build.sh
#   Build output directory: dist
#   Root directory:         (leave empty = repository root)
# Environment variables (Settings > Environment variables, mark the keys as Encrypted):
#   FRED_API_KEY, BEA_API_KEY, PYTHON_VERSION=3.12, NODE_VERSION=22
# Keys are used only at build time; they never reach the published files.
set -euo pipefail
cd "$(dirname "$0")/.."

python -m pip install --quiet -r requirements.txt
# Optional: market quotes for the company radar's valuation cards (fail-soft; see export_snapshot.py)
python -m pip install --quiet -r requirements-market.txt || echo "WARNING: yfinance unavailable -- no market quotes in this build" >&2

if [[ -z "${FRED_API_KEY:-}" || -z "${BEA_API_KEY:-}" ]]; then
  echo "WARNING: FRED_API_KEY/BEA_API_KEY not set -- FRED/BEA panels will show Awaiting Data." >&2
fi
# Fail the build (and so skip the deploy, keeping the last good site) if any source is not live.
python -m us_macro_monitor.pipeline --mode live --require-sources "${REQUIRE_SOURCES:-FRED,TREASURY,BEA}"

(cd frontend && npm ci --no-audit --no-fund)
bash frontend/snapshot/build.sh "$PWD/dist" "" standalone
echo "Built dist/ ($(du -sh dist | cut -f1))"
