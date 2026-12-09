# Deploying the Macro Weather Radar (Cloudflare Pages, free)

The site is a static, read-only snapshot rebuilt from live FRED / Treasury / BEA data.
**GitHub Actions builds it and uploads it to Cloudflare Pages** (`.github/workflows/deploy-radar.yml`).
No server runs between builds; the data keys stay in GitHub secrets and never reach the published files.

- Cloudflare Pages project: `macro-weather-radar` (direct upload, production branch `main`)
- URL: https://macro-weather-radar.pages.dev

## Competitive landscape (SEC SIC peer graph)

The Filing X-Ray's Competitor strip adds peers from the official 4-digit SEC SIC code (`sic` in each company's `data.sec.gov/submissions` record, recorded in `filing_index.json`; widens to the 3-digit group when fewer than 3 exact matches). `peer_graph.py` resolves `NAMED IN FILING` and `SEC SIC PEERS`; cohort shares (`PUBLIC COHORT SHARE`) are the company's share of the tracked cohort's combined TTM revenue and positive FCF, never global market share. Metrics (`data/peer_metrics.json`) come from the same TypeScript valuation engine as the Company page, run with Node at build time (`peer_build.py`, budget `PEER_BUDGET_SECONDS`); anything unavailable is `Awaiting Data`. Outputs: `data/peer_graph.json`, `data/peer_metrics.json`.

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

## Company micro-radar (`#/company/TICKER`)

The Company view reads each company's 10-K figures from SEC EDGAR XBRL. On the public site the browser
calls a small Cloudflare Pages Function (`functions/sec/[[path]].js`, deployed with the static files) that
passes through exactly two SEC resources: the ticker list and `companyfacts/CIK##########.json`. It does no
computation; parsing happens in the browser (`frontend/lib/company.ts`).

SEC requires automated clients to declare a contact. Add one repository secret:

| Secret | Value |
|---|---|
| `SEC_USER_AGENT` | `Your Name your@email.com` (any contact you are happy to send to SEC) |

The deploy workflow copies it into the Pages project's encrypted environment variables before each
deploy. Without it SEC refuses the ticker list (HTTP 403) and the search box shows "ticker list unavailable".
The Pages Function also passes through `submissions/CIK##########.json` and Form 4 ownership XML
(`/sec/form4/<cik>/<accession>/<file>.xml`) for the insider card; every other path is refused.
Without the secret the build-time pre-cache and the proxy fall back to the descriptive User-Agent
`CompanyMicroRadar/1.0 (research@local.app)`; set the secret so SEC can reach a real contact.

**Foreign filers and archetypes.** 20-F filers (ASML, TSMC, ...) are read from IFRS or US-GAAP XBRL and converted
to USD with FRED exchange rates (`DEXUSEU`, `DEXTAUS`, `DEXJPUS`, `DEXUSUK`, `DEXKOUS`, `DEXSZUS`, `DEXCAUS`, `DEXCHUS`), which the
pipeline ingests as optional series. At build time the export saves trimmed SEC facts and Form 4 summaries for MSFT, XOM,
ASML and TSM (`data/company_facts_*.json`, `data/company_form4_*.json`) so they load instantly; any other ticker is read
live. A failed SEC call only means that file is absent; it never fails the build.

Market prices are **not** on the public site (SEC filings carry none, and Yahoo data may not be
redistributed). Locally, `./start.sh` installs `requirements-market.txt` (yfinance) and the Company view
shows an unofficial quote, market cap and two valuation ratios, labelled UNOFFICIAL · YAHOO. For local SEC
calls, export `SEC_USER_AGENT` in your shell before `./start.sh`.

## Fox & Hedgehog X-intelligence (Supabase, read-only)

The fifth top-level tab, **X Intel** (`#/intel`), shows "The Fox" and "The Hedgehog" from your nightly 9 PM digests (the Macro, Crypto, Company and $10K Arena views stay strictly data-only). A row's `automation_type` (`fox` / `hedgehog`) classifies it first; the title and headline brackets are only a fallback. The deploy workflow compiles in only the
public project URL and the **publishable anon key** (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` secrets); the browser then
does read-only `GET` requests to `/rest/v1/`. A service-role / `sb_secret_` key is refused at build time (never embedded or printed). Set the
optional repository variable `NEXT_PUBLIC_GROK_DIGEST_TABLE` to name the table; otherwise it is found from the PostgREST OpenAPI document, or by
probing common names (`grok_digests`, `x_intel`, ...). The `anon` role needs **both** a `select` RLS policy **and** `grant select on public.<table> to anon;` (a policy alone gives "permission denied"), or the tab shows
"Awaiting 9 PM Supabase Digest". The summaries never feed any gauge, balance sheet or valuation.

## 10-K / 20-F Filing X-Ray (Company view)

The Company Micro-Radar shows a "10-K / 20-F Filing X-Ray" under the valuation cards: Item 1 business and named competitors, MD&A drivers, footnote schedules
(debt maturities, leases, CapEx commitments, tax rate, contingencies, segments) and the first-listed risk factors, every line copied from the latest official
filing with its form, filing date and section. The build publishes about 1,300 large US and foreign companies' filings (`filing_watchlist.BROAD`; add a ticker there and the next deploy picks it up) parsed with `us_macro_monitor/ingestion/sec_filing_sections.py`
(needs `lxml`, already in `requirements.txt`) and ships only the small JSON (`data/filing_qualitative_<TICKER>.json` plus `data/filing_index.json`, the list of tickers that exist). Parsed summaries persist between CI runs in `filing_cache/` (actions/cache): a run asks SEC for each company's newest filing reference and re-parses only what changed, within `FILING_BUDGET_SECONDS` (default 720 s), so the first deploys fill the cache and later ones are quick. A company whose 10-K only incorporates the annual report by reference (several banks) shows too few sections and is left out; the raw 5-25 MB HTML never reaches the
browser. The local app parses any other ticker on demand through `GET /api/v1/company/filing/<TICKER>` (6-hour cache). The public static site shows
a "not pre-parsed" note plus an EDGAR link for tickers outside the list. Item 1 and MD&A are each split into four cited subsections (a subsection the filing does not break out reads "Not explicitly broken out in filing"); integrated annual reports without Item headings (ASML) are read from their named chapters. Set `SEC_USER_AGENT` to declare your contact to SEC.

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
