# BLOCK 03 — Macro radar redesign to match the Company Micro-Radar

Run date 2026-12-02 · live FRED / Treasury / BEA store · static Cloudflare Pages build verified.

## What changed

| Part | Delivered |
|---|---|
| 1. Header & selector | Single-row header on desktop: beacon, **US MACRO WEATHER RADAR**, `READ-ONLY · FRED / TREASURY / BEA`, `[Macro \| Company]` switch, source dots, `[Q-End \| Latest]` pill, CSV menu. New scrollable **balance-sheet quarter strip** (Q1 2025 … Q2 2026 + Latest). Pulse cards gain 2px left accent + tinted top border; "Rates & Yield Curve" renamed "Rates & Spread". |
| 2. Radar | 2px node accent bars; `#090E1A` badge fill with 1px channel-coloured stroke; phone toggle renamed `[Hub & Spoke \| Stacked]` (820px pannable hub view, auto-centred on Commercial Banks, kept from BLOCK 02C). |
| 3. Gauges | Arc gauges replaced by range-bar cards: title + lookback badge (`10 YR`, derived from lookback ÷ observation spacing) + band pill; signed z-score hero + history sparkline; 0–100 track with BLOCK 01 band zones (25/50/75/90) and a glowing marker at the exact historical percentile; one-line diagnostic (largest weighted component); compact rows that expand to all components, context and the full interpretation. Capital X-Ray keeps **NO COMPOSITE** and positions Productive CapEx/GDP. |
| 4. Audit grid | Left: four integrity checks with PASS / FLAGGED. Right: last 6 quarters × 8 series with REPORTED / DERIVED tags and CSV export. |

## Backend change (required for an honest quarter selector)

The store previously held only two balance-sheet snapshots (latest, latest common quarter-end).
`pipeline.accounting` now also builds the **five preceding quarter-ends** with the *same* `build_snapshot`
and the *same* staleness rules (a stock observed too long before that quarter-end is excluded, never
carried). The API accepts `as_of=YYYY-MM-DD` for those dates (`quarter_end_history`), returns 404 for
any other date and 422 for malformed input; the static exporter writes each snapshot and its CSV.

| Quarter-end | Treasury net financial position | Fed total assets (measured) |
|---|---|---|
| 2025-03-31 | −$35.81T | $6.74T |
| 2025-06-30 | −$35.75T | $6.66T |
| 2025-09-30 | −$36.75T | $6.61T |
| 2025-12-31 | −$37.64T | $6.64T |
| 2026-03-31 | −$38.17T | $6.66T |
| **2026-06-30** | **−$38.54T** (headline, unchanged) | $6.74T |

No input was stale-excluded at any of the six dates.

## Data notes (facts vs. spec wording)

* **Treasury TGA identity** shows **−$5M** over 365 days (spec example: −$7M). The value is recomputed on every
  run; this run's window ends 2026-12-01.
* **DTS month-to-date cross-check: FLAGGED** — 8 of 1,460 residuals exceed tolerance, on 2025-08-28/29 and
  2026-11-12/30 (max $1,931M). The UI does **not** call these "restatements": the data shows that daily DTS
  amounts do not sum to Treasury's own MTD totals on those dates, not why. Values are kept as reported.
* **Node rows follow the selected snapshot.** For any quarter-end snapshot, the Treasury "Budget bal. T12M" and
  Households "CapEx / GDP" rows now use that quarter's value (strict alignment), instead of the latest KPI.
  Default view (Q2 2026): Budget T12M **−$1.80T/yr** (was showing the Oct-2026 figure −$2.11T/yr next to a
  June balance sheet). The pulse card still shows the latest −$2.11T/yr, labelled with its own date.
* **Quarter table alignment** (no carry-forward): quarterly series by quarter start date; M2 and budget balance by
  the quarter's last month; WALCL within 7 days, TGA within 4 days, 10Y−2Y within 5 days before quarter-end.
  Unmatched cells render AWAITING.
* During this work one live run hit a transient **BEA HTTP 503**; the pipeline reported `BEA: failed` and BEA
  fields would have rendered Awaiting Data. The run was repeated successfully before building.

## Verification

* `tsc --noEmit`, ESLint, `next build` (static `/` route), static snapshot build (30 JSON + 27 CSV) — clean.
* `pytest`: **146 passed** (3 new: quarter-end arithmetic, history snapshots incl. signed-net coverage rule,
  unknown-date refusal).
* Headless Chromium at **1440px and 390px**, both on `next dev` + API and on the static build served by
  `wrangler pages dev` with the Pages Function:
  no `NaN` / `undefined` / `Infinity`; no horizontal page overflow; no clipped HTML text; no text overlaps or
  text outside any radar node card; Treasury −$38.54T preserved; quarter strip switches balance sheets
  (Q1 2025 → −$35.81T); phone hub view scrolls (820px canvas, starts centred), `[Hub & Spoke | Stacked]` present;
  no console errors.
* On phones the header wraps to three rows (title / mode + sources / snapshot pill); a single row does not fit
  390px without truncating labels.

Screenshots: `reports/block03_screenshots/`.

## Follow-up (2026-12-03)

At the owner's request the Part 3 range-bar gauge cards were reverted to the original BLOCK 02B
semicircular storm gauges (`frontend/components/StormGauges.tsx` restored from `bbccd09`). All other
BLOCK 03 changes (header, quarter strip, snapshot-aligned node rows, audit grid, quarter table) remain.
Later additions on the branch: Treasury Axis layout and holographic US map floor (`7080189`); the
company radar's TTM view was removed (`4513438`).
