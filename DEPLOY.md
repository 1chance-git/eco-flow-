# Deploying the Macro Weather Radar (Cloudflare Pages, free)

The site is a static, read-only snapshot rebuilt from live FRED / Treasury / BEA data.
Cloudflare builds it; a GitHub Actions schedule triggers a fresh build each weekday.
No server runs between builds, and the API keys are used only at build time.

## 1. Create the Pages project (one time)

Cloudflare dashboard → **Workers & Pages** → **Create** → **Pages** → **Connect to Git** → pick `1chance-git/eco-flow-`.

| Setting | Value |
|---|---|
| Production branch | `main` (or `claude/blissful-cray-y5le2q` until that branch is merged) |
| Framework preset | None |
| Build command | `bash scripts/cloudflare_pages_build.sh` |
| Build output directory | `dist` |
| Root directory | *(leave empty)* |

**Environment variables** (Production, and Preview if you use previews):

| Name | Value | Type |
|---|---|---|
| `FRED_API_KEY` | your FRED key | Encrypt |
| `BEA_API_KEY` | your BEA key | Encrypt |
| `PYTHON_VERSION` | `3.12` | Plain text |
| `NODE_VERSION` | `22` | Plain text |

Save and deploy. The first build takes about 3–5 minutes (pip + npm install, live pipeline, snapshot build).
The site appears at `https://<project>.pages.dev`.

## 2. Daily refresh (one time)

1. Cloudflare: your Pages project → **Settings** → **Builds & deployments** → **Deploy hooks** → **Add deploy hook**
   (name `daily-refresh`, branch = your production branch). Copy the URL.
2. GitHub: repo → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**:
   name `CF_PAGES_DEPLOY_HOOK`, value = the hook URL.
3. `.github/workflows/refresh-radar.yml` then triggers a rebuild at 13:17 UTC on weekdays.
   You can also run it by hand: **Actions** → **Refresh macro radar** → **Run workflow**.

GitHub only runs scheduled workflows from the **default branch (`main`)**, so the daily schedule starts
once this work is merged into `main`. Until then, rebuild by pushing or with **Retry deployment** in Cloudflare.

## 3. Optional: keep it private

`*.pages.dev` sites are public by default (the page sets `noindex`, so search engines skip it).
To restrict it: Pages project → **Settings** → **General** → **Access policy** (Cloudflare Access, free for up to
50 users), allow your email.

Before making it public, check the FRED and BEA terms of use on redistribution and attribution.

## Building locally

```bash
python -m us_macro_monitor.pipeline --mode live    # or --mode fixture (synthetic, no keys)
bash frontend/snapshot/build.sh "$PWD/dist" "" standalone
python -m http.server -d dist 8080                 # open http://localhost:8080
```
