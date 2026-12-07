#!/usr/bin/env bash
# Build the static, read-only snapshot of the radar UI (published as a claude.ai artifact).
# Usage: frontend/snapshot/build.sh <out_dir> [esbuild_bin] [artifact|standalone]
#   artifact   (default): page body only; claude.ai adds the document skeleton at publish time.
#   standalone: full HTML document, for static hosts such as Cloudflare Pages.
#   Requires the BLOCK 01 store (data/us_macro_monitor.sqlite) and the frontend's node_modules.
set -euo pipefail
OUT="$1"; MODE="${3:-artifact}"
HERE="$(cd "$(dirname "$0")" && pwd)"; FE="$(dirname "$HERE")"; ROOT="$(dirname "$FE")"
rm -rf "$OUT" && mkdir -p "$OUT"
cd "$FE"
ESBUILD="${2:-$FE/node_modules/.bin/esbuild}"
# Supabase intel (Fox & Hedgehog): only the PUBLIC project URL and the publishable anon key are compiled into the page, as JSON string defines.
# A service-role / secret key is refused here (never embedded, never printed); a missing value just yields an "Awaiting 9 PM Supabase Digest" panel.
SB_URL="${NEXT_PUBLIC_SUPABASE_URL:-}"; SB_KEY="${NEXT_PUBLIC_SUPABASE_ANON_KEY:-}"; SB_TABLE="${NEXT_PUBLIC_GROK_DIGEST_TABLE:-}"
if [[ -n "$SB_KEY" ]] && SB_KEY="$SB_KEY" python3 -c '
import base64, json, os, sys
k = os.environ["SB_KEY"]
bad = k.startswith("sb_secret_")
parts = k.split(".")
if len(parts) == 3:
    try:
        seg = parts[1] + "=" * (-len(parts[1]) % 4)
        bad = bad or json.loads(base64.urlsafe_b64decode(seg)).get("role") == "service_role"
    except Exception:
        pass
sys.exit(0 if bad else 1)'; then
  echo "::error::NEXT_PUBLIC_SUPABASE_ANON_KEY holds a service-role/secret key: NOT embedding it. Use the publishable anon key." >&2
  SB_KEY=""
fi
jstr() { SB_V="$1" python3 -c 'import json, os; print(json.dumps(os.environ["SB_V"]))'; }
COMMON=(--bundle --format=iife --platform=browser --target=es2020 --tsconfig=tsconfig.json
  --jsx=transform --jsx-factory=React.createElement --jsx-fragment=React.Fragment
  --inject:snapshot/shims/react-inject.js
  --alias:react=./snapshot/shims/react.js --alias:react-dom/client=./snapshot/shims/react-dom.js --alias:react-dom=./snapshot/shims/react-dom.js
  --alias:recharts=./snapshot/shims/recharts.js
  "--define:process.env.NEXT_PUBLIC_RADAR_SNAPSHOT=\"1\"" "--define:process.env.NODE_ENV=\"production\""
  "--define:process.env.NEXT_PUBLIC_SUPABASE_URL=$(jstr "$SB_URL")" "--define:process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY=$(jstr "$SB_KEY")"
  "--define:process.env.NEXT_PUBLIC_GROK_DIGEST_TABLE=$(jstr "$SB_TABLE")")
# 1. request list straight from the UI code, 2. export data through the read-only API
"$ESBUILD" snapshot/paths.ts "${COMMON[@]}" --platform=node --format=cjs --outfile="$OUT/.paths.cjs" --log-level=warning
node -e 'global.window={React:{}};require(process.argv[1])' "$OUT/.paths.cjs" > "$OUT/.paths.json"
(cd "$ROOT" && PYTHONPATH="$ROOT" python "$FE/snapshot/export_snapshot.py" "$OUT/.paths.json" "$OUT")
# 3. app bundle + compiled Tailwind CSS, inlined into one page
"$ESBUILD" snapshot/main.tsx "${COMMON[@]}" --minify --outfile="$OUT/.bundle.js" --log-level=warning
npx tailwindcss -c tailwind.config.ts -i app/globals.css -o "$OUT/.tw.css" --minify 2>/dev/null
python3 - "$HERE/template.html" "$OUT" "$MODE" <<'PY'
import sys, pathlib
tpl, out, mode = pathlib.Path(sys.argv[1]).read_text(), pathlib.Path(sys.argv[2]), sys.argv[3]
js = (out / ".bundle.js").read_text().replace("</script", "<\\/script")
html = tpl.replace("/*__TAILWIND__*/", (out / ".tw.css").read_text()).replace("/*__BUNDLE__*/", js)
if mode == "standalone":
    head, body = html.split('<div id="root">', 1)  # title/meta/fonts/styles belong in <head>
    html = ('<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n'
            '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n'
            '<meta name="robots" content="noindex">\n<style>body{margin:0}</style>\n'
            + head + '</head>\n<body>\n<div id="root">' + body + '\n</body>\n</html>\n')
(out / "index.html").write_text(html)
print(f"index.html {len(html)//1024} KB")
PY
rm -f "$OUT"/.paths.cjs "$OUT"/.paths.json "$OUT"/.bundle.js "$OUT"/.tw.css
