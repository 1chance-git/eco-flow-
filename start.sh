#!/usr/bin/env bash
# One-command launcher for the US Macro Weather Radar.
#   ./start.sh          production build: FastAPI on 0.0.0.0:8000, Next.js on 0.0.0.0:3000
#   ./start.sh --dev    Next.js dev server instead of the production build
# If the BLOCK 01 store is missing or empty it is populated first: live data when FRED_API_KEY and
# BEA_API_KEY are set, otherwise clearly labelled SYNTHETIC fixture data (separate database file).
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$PWD"
DEV=0; [[ "${1:-}" == "--dev" ]] && DEV=1

python -c "import fastapi, uvicorn, httpx, requests" 2>/dev/null || python -m pip install -q -r requirements.txt
python -c "import yfinance" 2>/dev/null || python -m pip install -q -r requirements-market.txt || echo "WARN: yfinance unavailable -- company radar market quotes will show Not measured" >&2

LIVE_DB="data/us_macro_monitor.sqlite"
DB="${MACRO_RADAR_DB:-$LIVE_DB}"
has_data() {
  python - "$1" <<'PY'
import sqlite3, sys, pathlib
p = pathlib.Path(sys.argv[1])
try:
    ok = p.exists() and sqlite3.connect(f"file:{p}?mode=ro", uri=True).execute(
        "SELECT COUNT(*) FROM raw_observations").fetchone()[0] > 0
except sqlite3.Error:
    ok = False
sys.exit(0 if ok else 1)
PY
}
if ! has_data "$DB"; then
  if [[ -n "${FRED_API_KEY:-}" && -n "${BEA_API_KEY:-}" ]]; then
    echo "==> Store empty: running the live BLOCK 01 pipeline (FRED + Treasury + BEA) into $DB"
    python -m us_macro_monitor.pipeline --mode live --db "$DB"
  else
    DB="data/fixture_demo.sqlite"
    echo "==> FRED_API_KEY/BEA_API_KEY not set: building SYNTHETIC fixture data into $DB"
    echo "    (the UI shows a FIXTURE DATA badge; set both keys and delete $DB to use live data)"
    has_data "$DB" || python -m us_macro_monitor.pipeline --mode fixture --db "$DB"
  fi
fi
export MACRO_RADAR_DB="$ROOT/$DB"

cd frontend
[[ -d node_modules ]] || npm ci --no-audit --no-fund
if [[ $DEV -eq 0 ]]; then
  if [[ ! -f .next/BUILD_ID ]] || [[ -n "$(find app components lib next.config.mjs -newer .next/BUILD_ID -print -quit)" ]]; then
    echo "==> Building the frontend"
    npm run build
  fi
fi
cd "$ROOT"

pids=()
cleanup() { trap - EXIT INT TERM; kill "${pids[@]}" 2>/dev/null || true; wait 2>/dev/null || true; }
trap cleanup EXIT INT TERM

echo "==> API      http://0.0.0.0:8000/docs   (read-only; store: $MACRO_RADAR_DB)"
python -m uvicorn us_macro_monitor.api.app:app --host 0.0.0.0 --port 8000 &
pids+=($!)
if [[ $DEV -eq 1 ]]; then
  (cd frontend && exec npx next dev -H 0.0.0.0 -p 3000) & pids+=($!)
else
  (cd frontend && exec npx next start -H 0.0.0.0 -p 3000) & pids+=($!)
fi
LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
echo "==> Radar    http://localhost:3000${LAN_IP:+   ·   phone on same Wi-Fi: http://$LAN_IP:3000}"
wait -n "${pids[@]}"
