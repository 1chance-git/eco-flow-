# Deploying the Macro Weather Radar (Cloudflare Pages, free)

The site is a static, read-only snapshot rebuilt from live FRED / Treasury / BEA data.
**GitHub Actions builds it and uploads it to Cloudflare Pages** (`.github/workflows/deploy-radar.yml`).
No server runs between builds; the data keys stay in GitHub secrets and never reach the published files.

- Cloudflare Pages project: `macro-weather-radar` (direct upload, production branch `main`)
- URL: https://macro-weather-radar.pages.dev

## One-time setup

GitHub repo → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**, three times:

| Secret | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | Cloudflare API token with **Account → Cloudflare Pages → Edit** |
| `FRED_API_KEY` | your FRED key |
| `BEA_API_KEY` | your BEA key |

## When it runs

- every push to `main` or `claude/blissful-cray-y5le2q`
- weekdays 13:17 UTC (GitHub runs schedules only from the default branch, `main`)
- by hand: **Actions** → **Deploy macro radar** → **Run workflow** (once the workflow is on `main`)

Each run: pipeline (`--mode live`) → `frontend/snapshot/build.sh` (standalone) → `wrangler pages deploy dist`.
The run log prints which sources connected; a failed source shows as Awaiting Data on the site, never as invented numbers.

## Optional: keep it private

`*.pages.dev` sites are public by default (the page sets `noindex`, so search engines skip it).
To restrict it: Cloudflare dashboard → Workers & Pages → `macro-weather-radar` → **Settings** → **General** →
**Access policy** (Cloudflare Access, free for up to 50 users), allow your email.
Check the FRED and BEA terms of use on redistribution and attribution before sharing it publicly.

## Building locally

```bash
python -m us_macro_monitor.pipeline --mode live    # or --mode fixture (synthetic, no keys)
bash frontend/snapshot/build.sh "$PWD/dist" "" standalone
python -m http.server -d dist 8080                 # open http://localhost:8080
```
