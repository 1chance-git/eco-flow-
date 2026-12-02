# BLOCK 01 — US Macro Money-Flow Normalization & Accounting Engine: Final Report

Run date: 2026-12-02. Spec source: `README.md` (no `BLOCK_01_US_MACRO_ENGINE.md` file exists in the repo; the README contains the full BLOCK 01 spec).

Machine-readable evidence: `reports/live/block01_report.json` (live run), `reports/fixture/block01_report.json` (synthetic fixture run).
Reproduce: `python -m us_macro_monitor.pipeline --mode live` / `--mode fixture`; tests: `python -m pytest` (`-m live` for live-only).

> **Update 2026-12-02 — live FRED + BEA run.** With `FRED_API_KEY` and `BEA_API_KEY` configured, all three sources connect live and the pipeline completes with **0 ingestion errors**. The first live run exposed two defects, both fixed (see §12): (1) BEA `T11200` repeats `Net dividends` (lines 16 and 46), so line resolution raised `ambiguous` and the whole BEA fetch was lost; (2) the FRED catalog hard-coded **billions** for `CMDEBT`, `BCNSDODNS` and `WRESBAL`, which FRED publishes in **millions**, which inflated them 1000× (Fed reserves showed as $2,963.7T). All four risk gauges now produce live readings (§6).

---

## 1. Files created

| Path | Purpose |
|---|---|
| `us_macro_monitor/models.py` | Data contracts (RawObservation, NormalizedObservation, SectorTransaction, SectorPosition, RiskGauge, ReconciliationResidual), quality-status, series-kind, sector enums |
| `us_macro_monitor/config.py` | Endpoints, paths, credential presence (never values) |
| `us_macro_monitor/ingestion/http.py` | Retrying JSON GET; `FixtureSession` (marks data `fixture`) |
| `us_macro_monitor/ingestion/fred_client.py` | FRED adapter + catalog (unit, frequency, kind, SA, annualized flag) |
| `us_macro_monitor/ingestion/treasury_base.py` | Pagination + `meta.dataFormats` unit validation |
| `us_macro_monitor/ingestion/treasury_dts_client.py` | DTS: operating cash balance, deposits/withdrawals, federal tax deposits, public debt transactions |
| `us_macro_monitor/ingestion/treasury_mts_client.py` | MTS Table 1 (vintaged), Table 5 gross interest |
| `us_macro_monitor/ingestion/bea_nipa_client.py` | BEA NIPA with dynamic table/line discovery |
| `us_macro_monitor/normalization/{units,series,frequencies,observation_dates,revisions,seasonal_adjustments}.py` | Unit conversion, typed Series with invariant guards, PART 2 equations, date logic, vintage analysis |
| `us_macro_monitor/accounting/stock_flow_reconciliation.py` | BLOCK D Treasury reconciliation checks |
| `us_macro_monitor/accounting/transaction_flows.py` | Double-entry ledger, DTS classification rules, foreign trade flows |
| `us_macro_monitor/accounting/sector_balance_sheets.py` | Five sectors + residual + unallocated suspense; balance & instrument conservation |
| `us_macro_monitor/accounting/discrepancy_tracking.py` | Residual construction/summary |
| `us_macro_monitor/analytics/{standardization,monetary_conditions,fiscal_flows,capital_allocation,risk_gauges}.py` | Z-scores, percentile bands, derived indicators, four gauges |
| `us_macro_monitor/storage/{db,repository}.py` | SQLite (append-only vintaged raw store, contracts, residuals, provenance, conflicts) + JSON export |
| `us_macro_monitor/fixtures.py` | **Synthetic** FRED/BEA/Treasury fixtures, labeled `SYNTHETIC FIXTURE - NOT LIVE DATA` |
| `us_macro_monitor/pipeline.py` | Orchestrator (live / fixture modes, separate DBs) |
| `tests/` (8 files) | Blocks A–G, 15 invariants, live Treasury tests |
| `.gitignore`, `pytest.ini`, `requirements.txt` | Tooling |

No existing files were modified.

## 2. Data sources

| Source | Status | Evidence |
|---|---|---|
| Treasury Fiscal Data (DTS, MTS) | **Connected, live** | 151,618 raw observations; units read from live `meta.dataFormats` |
| FRED | **Connected, live** (2026-12-02) | 20/20 catalog series ingested, 36,475 observations; native units **verified against `/fred/series` metadata on every fetch** (0 mismatches after the catalog fix) |
| BEA NIPA | **Connected, live** (2026-12-02) | Tables `T10105`, `T11200`, `T50305` validated; 14/14 semantic lines resolved; 4,466 observations |

Network: the session's default environment blocked all three hosts; a personal environment `eco-flow-` allowing exactly `api.fiscaldata.treasury.gov`, `api.stlouisfed.org`, `apps.bea.gov` was created and approved.

## 3. Series and endpoints implemented

**FRED** `GET https://api.stlouisfed.org/fred/series` (metadata: units, title, SA) then `GET .../fred/series/observations` (`series_id, api_key, file_type=json, observation_start, observation_end`):
required `GDP, M2SL, M2V, WALCL, FEDFUNDS, DGS10, DGS2, TOTBKCR, CMDEBT, BCNSDODNS, CPIAUCSL, PCEPI`; optional `WRESBAL, RRPONTSYD, TDSP, GFDEBTN, MORTGAGE30US, UNRATE, INDPRO, PPIACO`.

**Treasury** (`https://api.fiscaldata.treasury.gov/services/api/fiscal_service`):
- `/v1/accounting/dts/operating_cash_balance` — TGA open/close/total deposits/total withdrawals, 2021-10 → 2026-11-30 (`--tga-start`, default 2021-10-01 = start of the current DTS schema; needed for ≥260 weekly TGAImpulse points)
- `/v1/accounting/dts/deposits_withdrawals_operating_cash` — itemized `transaction_today_amt`; MTD/FYTD stored only as cumulative cross-check series
- `/v1/accounting/dts/public_debt_transactions` — last 120 days, tagged `financing_flow`
- `/v1/accounting/dts/federal_tax_deposits` — informational only (never added to deposits); **last record 2023-02-13** (table discontinued)
- `/v1/accounting/mts/mts_table_1` — receipts/outlays/deficit, `MTH` vs `SL`/Year-to-Date separated, 140 vintages (2014-10 → 2026-10)
- `/v1/accounting/mts/mts_table_5` — `Total--Interest on Treasury Debt Securities (Gross)`, 2015-03 → 2026-10

Not ingested: MTS tables 2, 3, 4, 6 (endpoints registered in `MTS_TABLES`, no parser — not needed by any BLOCK 01 equation).

**BEA** (`https://apps.bea.gov/api/data/`): `GetParameterValues(TableName)` → `GetParameterValues(LineNumber)` (falls back to `LineNumber/LineDescription` from `GetData` if BEA rejects it) → `GetData(Frequency=Q, Year=ALL)`. Tables `T10105`, `T50305` (R&D), `T11200` (profits/dividends). All 14 semantic identifiers resolve by description + anchor; nothing hardcoded (a test shifts all line numbers by +100 and resolution still succeeds). Anchors are priority-ordered so that alternative-basis blocks in the same table resolve consistently.

**Live BEA line resolution (2026-12-02, `data_provenance.metadata.resolved_lines`; live BEA rejects the `LineNumber` parameter, so every line used the `GetData:LineNumber/LineDescription` fallback):**

| Key | Table | Line | Live description |
|---|---|---|---|
| gdp | T10105 | 1 | Gross domestic product |
| private_fixed_investment | T10105 | 8 | Fixed investment |
| nonresidential_investment | T10105 | 9 | Nonresidential |
| nonresidential_structures | T10105 | 10 | Structures |
| equipment_investment | T10105 | 11 | Equipment |
| intellectual_property | T10105 | 12 | Intellectual property products |
| net_exports | T10105 | 15 | Net exports of goods and services |
| exports_goods_services | T10105 | 16 | Exports |
| imports_goods_services | T10105 | 19 | Imports |
| research_development | T50305 | 18 | Research and development |
| corporate_profits_pretax | T11200 | 43 | Profits before tax (without IVA and CCAdj) |
| corporate_profits_aftertax | T11200 | 45 | Profits after tax (without IVA and CCAdj) |
| corporate_dividends_paid | T11200 | 46 | Net dividends |
| undistributed_profits | T11200 | 47 | Undistributed profits (without IVA and CCAdj) |

All four profit lines are on the **book basis** (lines 43–47, without IVA/CCAdj). The economic-basis block (lines 13–17, with IVA/CCAdj) exists in the same table and is **not** used. That follows the existing alias priority; see §10 item 4.

## 4. Normalization equations implemented

- Units → USD trillions: `/1e12` (usd), `/1e6` (millions), `/1e3` (billions), identity (trillions); percent/index/ratio pass through and can never be combined with dollars.
- Daily: `Net_t = D_t − W_t`; `DailyAvg7` over 7 reporting observations; `ARR = ×252` (business-day run-rate); `ARR_calendar = Σ Net / elapsed_days × 365.2425`.
- Monthly: `F_m = O_m − R_m`; `ARR_R, ARR_O, ARR_F = ×12`.
- Quarterly: `GDP_T = GDP_bn/1000`; `GDP_quarter_actual = SAAR/4`; `PAS, RAS, DPR, UPR` (DPR/UPR null when denominator ≤ 0).
- Aggregation: `Flow_month/quarter = Σ`; annualized equivalent `× 365.2425/days_in_period` (labeled, not SAAR).
- Stocks: period average, period-end; never annualized.
- Growth: YoY, 3M annualized `((x_t/x_{t−3})^4 − 1)×100`, quarterly stock change `×4` tagged `includes_valuation`.
- Monetary: `YC_10_2`, `g_M2_YoY`, `LiquidityRatio = GDP / mean(M2 in quarter)`.

Guards enforced by type: annualizing a stock/price/rate/ratio raises; annualizing an already-annualized series (GDP SAAR) raises; mixing units raises; missing → `None`, never 0.

## 5. Sector accounting equations implemented

- `Opening + Inflows − Outflows + Adjustments = Closing` (generic `stock_flow_residual`; applied to TGA directly and through the ledger).
- Double-entry ledger: every transaction posts +receiver / −payer → `Σ_s Transaction_{s,j} = 0`.
- Balance sheet: signed positions → `Assets = Liabilities + Equity`; `Σ_s Position_{s,j} = 0` per instrument.
- Financing identity: `Deficit = NetDebtIssuance − ΔTGA + OtherFinancingAdjustments` (residual persisted as explained, `provisional`).
- `NX = Exports − Imports`; trade posted as quarterly actual (SAAR/4).
- Sectors: `federal_reserve, us_treasury, commercial_banks, households_nonfinancial_firms` (households / nonfinancial_firms subledgers), `foreign_sector`, `residual_sector`, plus explicit `unallocated` suspense account.
- DTS counterparty rules: Fed earnings → `federal_reserve` (verified); tax categories → households/firms (provisional, rule-based); public-debt issues/redemptions, interest, all other → `unallocated`. Itemized-vs-official-total gaps booked as `statistical_discrepancy` vs `residual_sector`.

## 6. Risk gauges implemented

| Gauge | Formula | Live reading (2026-12-02 run) |
|---|---|---|
| `inflation_heat` | `0.30Z(CPI_YoY)+0.30Z(PCE_YoY)+0.20Z(CPI_3M)+0.20Z(PCE_3M)` (monthly, 120) | **2026-09: score 0.355, 66th pct, `elevated`, rising**, confidence medium, no missing inputs. CPI YoY 3.72%, PCE YoY 3.67%, CPI 3M ann. 4.56%, PCE 3M ann. 3.64%. 2026-10 not scored: `CPI_YoY` missing for that month |
| `debt_service_burden` | `0.50Z(FIB)+0.30Z(InterestToGDP)+0.20Z(DebtToGDP)` (quarterly, 40) | **2026Q2: score 1.128, 86.5th pct, `high`, rising**, confidence high, no missing inputs. FIB 25.74% (z +1.53), InterestToGDP 5.29% (z +2.49), DebtToGDP 65.7% (z **−1.92**). 2026Q3 not scored: quarter incomplete for all three inputs |
| `yield_curve_treasury_liquidity_stress` | `0.30Z(−YC)+0.25Z(−WALCL_g)+0.25Z(−TGAImpulse)+0.20Z(−BankCredit_g)` (weekly, 520, min 260) | **2026-11-25: score 0.115, 72nd pct, `elevated`, rising**, confidence medium, no missing inputs. YC 0.24pp, WALCL YoY 2.74%, TGAImpulse −46.4bp, bank-credit YoY 6.39%. Context: reserves $2.964T, ON RRP $0.6B, fed funds 3.88% |
| `speculative_vs_productive_capital` | SPPI proxy, ProductiveAllocation, ProfitReinvestment — **separately, no composite** | `component_view`, no missing inputs. SPPI proxy 0.179 (2026Q2, 40th pct, `moderate_low`); ProductiveAllocation 15.0% of GDP (2026Q3, 99.6th pct, `extreme`); ProfitReinvestment (UPR) 49.7% (2026Q3, 99.5th pct, `extreme`; book basis). Household debt context (CMDEBT) $21.38T |

Interpretation caveats: `DebtToGDP` is **household** debt/GDP (§10 item 1), so its negative z (post-2008 household deleveraging) *lowers* the debt-service gauge while federal interest components are near cycle highs. The two `extreme` capital-allocation readings are on BEA's book-profit basis and a 40-quarter window; treat them as level-shift signals to check before drawing conclusions.

Standardization: window ends at t (no look-ahead), ≥50% of lookback, sample SD, zero variance → unavailable; expanding percentile → bands Low/Moderate-Low/Elevated/High/Extreme. Composite scored only when every weighted component exists — no silent reweighting. All four gauges compute end-to-end in fixture mode (numbers there are synthetic and meaningless).

## 7. Test results

`python -m pytest`: **90 passed, 0 failed** (incl. 3 live Treasury tests; was 87, plus 3 regression tests for the live defects in §12). A mutation check (disabling the double-annualization guard) was caught by `test_inv03`.

| Block | Result | Basis |
|---|---|---|
| A — Source adapters | **PASS** (Treasury, FRED, BEA all live) | live units from metadata for all three sources; pagination; schema-change rejection; BEA dynamic resolution incl. duplicated lines |
| B — Raw persistence & vintages | **PASS** (live) | live re-ingest: 76/76 duplicates ignored; 316 revisions detected across 140 MTS vintages, prior vintages preserved; 0 conflicts |
| C — Normalization | **PASS** | equation tests + live fiscal metrics |
| D — Treasury reconciliation | **PASS** with 4 source discrepancies flagged (below) | 730 live days |
| E — Sector accounting | **PASS** (live) | 132,764 live ledger transactions (132,126 TGA cash + 638 trade), conservation 730/730 + 319/319 |
| F — Risk gauges | **PASS** (live) | all four gauges produce live readings with no missing inputs |
| G — Validation suite | **PASS** | |

15 invariants (`tests/test_invariants.py`) — all **PASS**:
1 TGA reconciles · 2 deficit = outlays − receipts · 3 GDP not annualized twice · 4 stocks/prices/rates/ratios never annualized · 5 M2V never dollars · 6 R&D not double-counted · 7 NX = X − M · 8 balance sheets balance · 9 counterpart entries sum to 0 · 10 MTD/FYTD not summed · 11 revisions preserve vintages · 12 missing = null · 13 original timestamps retained · 14 matching periods/conventions · 15 consistent USD trillions.

## 8. Reconciliation residuals (live Treasury data, all persisted in `reconciliation_residuals`)

| Check | n | Validated | Failed | Max \|residual\| |
|---|---|---|---|---|
| TGA_DAILY_IDENTITY | 1,293 | 1,157 | 0 | $1M (rounding); 136 `awaiting_data` (2021-10 → 2022-03, before DTS published total deposits/withdrawals in this table) |
| TGA_CONTINUITY | 1,292 | 1,292 | 0 | $0 |
| SECTOR_SFC:us_treasury:tga (via ledger) | 730 | 730 | 0 | $1M |
| TRANSACTION_CONSERVATION (tga_cash) | 730 | 730 | 0 | 5.3e-16 T |
| DTS_DEP_ITEMIZED_VS_TOTAL | 730 | 730 | 0 | $9M (2026-05-22, rounding) |
| DTS_WDL_ITEMIZED_VS_TOTAL | 730 | 730 | 0 | $7M |
| DTS_{DEP,WDL}_TOTALS_CROSS_TABLE | 1,460 | 1,460 | 0 | $0 |
| MTS_DEFICIT_IDENTITY (every vintage) | 2,602 | 2,602 | 0 | 1.7e-16 T |
| MTS_FYTD_CROSSCHECK (×3 series) | 840 | 840 | 0 | 8.9e-16 T |
| INSTRUMENT_CONSERVATION (TGA, bank_reserves, fed_total_assets, reverse_repo) | 4 | 4 | 0 | 0 |
| NET_EXPORTS_IDENTITY (BEA) | 319 | 319 | 0 | $1M |
| TRANSACTION_CONSERVATION (goods_services_trade) | 319 | 319 | 0 | 0 |
| BALANCE_SHEET:federal_reserve / residual_sector / unallocated | 3 | 3 | 0 | 1.7e-13 T |
| BALANCE_SHEET:us_treasury / commercial_banks / households_nonfinancial_firms / foreign_sector | 4 | — | 0 | `awaiting_data` (missing: treasury_securities, bank_credit, nonfinancial_corporate_debt + household_credit_market_debt, international_investment_position) |
| DTS_MTD_CROSSCHECK_{DEP,WDL} | 70 | 66 | **4** | $1.93B |
| DTS_MTD_DAILY_DELTA_{DEP,WDL} | 1,390 | 1,386 | **4** | $1.93B |
| FINANCING_IDENTITY_OTHER_ADJ (explained) | 35 | — | — | 34 provisional, 1 awaiting; median \|other\| $34B (19% of deficit); max $148B (2024-06) |

**The 4 MTD failures are genuine source-side restatements, localized to two days:** on **2025-08-26** Treasury's month-to-date deposits/withdrawals rose ~$1.93B less than that day's reported amounts, and on **2026-11-12** ~$51M less. Treasury folds intra-month corrections into cumulative figures without restating the daily rows. They are flagged `reconciliation_failed`, not suppressed.

Live totals: 12,551 residuals; **12,368 validated, 8 failed** (the MTD restatements above), 34 provisional, 141 awaiting_data.

Balance sheets (live, as of 2026-11-30): **Federal Reserve** assets $6.732T (WALCL) = reserves $2.964T + TGA $1.032T + ON RRP $0.0002T + derived other liabilities & capital $2.736T (`provisional`); reserves and TGA counterpart-verified against commercial banks and Treasury. Before the unit fix this sheet "balanced" with reserves of $2,963.7T, because the derived equity line absorbs any error. That is why §10 item 2 matters, and why the FRED units check is now enforced at ingestion. Treasury, commercial banks and households/firms remain `awaiting_data`. Their inputs are wired, but the as-of-2026-11-30 staleness windows exclude them: `TOTBKCR` latest 2026-11-18 (12 days, window 10); `GFDEBTN`, `BCNSDODNS`, `CMDEBT` latest 2026Q2, stored as 2026-04-01 (243 days, windows 120/200). Staleness is measured from the period-**start** date, which overstates a quarter-end stock's age by about 90 days. Foreign sector needs the IIP (outside BLOCK 01). Recommended policy (not applied): measure staleness from period end, or build a second balance-sheet set at the latest common quarter-end (2026-06-30) so all sectors are populated from same-date stocks.

## 9. Missing or unavailable data

- ~~`FRED_API_KEY` / `BEA_API_KEY` missing~~ — resolved 2026-12-02; both live.
- DTS operating-cash-balance rows before 2021-10 (pre-redesign `Federal Reserve Account` schema) are not mapped, which caps TGA history at about 5 years. The liquidity gauge clears its 260-week minimum, but not yet its full 520-week lookback.
- DTS `federal_tax_deposits` discontinued after 2023-02-13.
- Foreign-sector stock positions need the International Investment Position (outside BLOCK 01 inputs).

## 10. Known limitations

1. **Spec challenge — `CMDEBT` is not "total credit market debt". CONFIRMED live 2026-12-02.** FRED `/fred/series` metadata for `CMDEBT`: title *"Households and Nonprofit Organizations; Debt Securities and Loans; Liability, Level"*, units *Millions of U.S. Dollars*, SA (Financial Accounts series LA154104005). Latest level $21.38T. So `DebtToGDP` as specified measures **household & nonprofit** debt/GDP (live 65.7%, z −1.92), not economy-wide leverage. It is booked to the households subledger. Decision still open: relabel the component as household leverage, or replace it with a total nonfinancial-debt measure (e.g., the Z.1 domestic nonfinancial sectors total) if the gauge is meant to capture system-wide leverage.
2. **Balance sheets balance partly by construction.** Fed capital, bank deposits/equity and household net worth are not BLOCK 01 inputs, so each sheet's balancing item is an explicit, labeled `derived` equity line (`provisional`). The empirical tests are the stock-flow, conservation, and cross-table checks; balance checks verify structure and completeness. A sheet missing a core input is never reported as balanced.
3. **Counterparty coverage is thin:** 91% of DTS cash flows (119,929 of 132,126 entries) are `unallocated` — DTS does not identify payers/receivers. Only Fed earnings remittances are verified; tax categories are rule-based `provisional`.
4. **BEA profits basis = book (verified live).** `T11200` carries both the economic basis (with IVA/CCAdj, lines 13–17) and the book basis (without, lines 43–47). Alias priority selects book profits, and priority-ordered anchors keep dividends and undistributed profits in the same block, so `DPR + UPR = 100%` holds. `corporate_dividends_paid` is BEA *Net dividends* (the same value on both bases), not gross dividends paid. Open choice: economic profits are the conventional basis for capital-allocation analysis. Switching means reordering `_AFTER_TAX` and the pre-tax aliases; it is not done silently here. Live BEA rejects the `LineNumber` parameter, so the documented `GetData` fallback is the path actually used.
5. **InterestToGDP mixes NSA cash interest (annualized equivalent) with SAAR GDP** — documented; interest has low seasonality. Interest uses *gross* interest on Treasury securities (includes intragovernmental), not net interest.
6. **Financing identity residual is large** (median 19% of the monthly deficit): it absorbs accrual-vs-cash timing, non-cash interest, and DTS-vs-MTS coverage differences. It is reported as `provisional`, not explained away.
7. Pipeline rebuilds its SQLite DB each run (re-fetching vintages); incremental ingestion and scheduled refresh are not implemented. Itemized DTS history is limited to 2024-01-01 onward by default (`--dts-start`); TGA balances start 2021-10-01 (`--tga-start`).
8. Each MTS vintage is the release `record_date`, not the actual publication date (~8th business day after month-end).

## 11. Next recommended block

**BLOCK 02 — API Layer & Read-Only Analytical Radar UI.** Prerequisites (keys) are done. Decisions to make before BLOCK 02: (a) the `CMDEBT` / `DebtToGDP` definition (§10 item 1); (b) book vs economic profit basis (§10 item 4); (c) whether to map pre-2021 DTS TGA rows to reach the full 520-week liquidity lookback. Then: read-only REST endpoints over `calculated_metrics`, `reconciliation_residuals`, `data_provenance`; incremental/scheduled ingestion; a radar UI that shows `data_origin`, `quality_status` and missing inputs next to every number.

## 12. Live-run defects found and fixed (2026-12-02)

| # | Symptom on first live run | Root cause | Fix | Regression test |
|---|---|---|---|---|
| 1 | `BEA_NIPA` error: `corporate_dividends_paid: ambiguous lines [(1,'16','Net dividends'), (1,'46','Net dividends')]`; all BEA data lost for the run | Live `T11200` repeats the after-tax block on two bases; both `Net dividends` rows sit one line below an anchor. The fixture had only one block. Also, no undistributed-profits alias matched the live wording | `resolve_line` treats anchors as **priority-ordered**; `_AFTER_TAX` is now both the after-tax alias list and the component anchor, so all three resolve to one basis; added live aliases `Undistributed profits (without IVA and CCAdj)` / `…with IVA and CCAdj`; fixture `T11200` now mirrors the live two-block layout | `test_bea_t11200_duplicate_dividends_resolve_to_after_tax_basis` |
| 2 | Fed balance sheet: reserves **$2,963.7T**, derived equity $2,958T; sheet still "balanced" | Catalog hard-coded `billions_usd` for `WRESBAL`, `CMDEBT`, `BCNSDODNS`; FRED publishes all three in **millions**. Nothing checked the catalog against FRED | `FredClient` now fetches `/fred/series` metadata first; `unit_from_fred_label` maps the label (unknown labels raise); **metadata wins** and any disagreement is recorded as `unit_mismatch` in ingestion metadata and the report. Catalog corrected (and SA flags for CMDEBT/BCNSDODNS). Fixtures now use the real units | `test_fred_units_come_from_series_metadata_not_catalog`, `test_fred_catalog_units_match_live_metadata_labels` |
| 3 | Liquidity gauge `awaiting_data` (`TGAImpulse` z-score unavailable) | TGA history from 2024-01-01 gives about 150 weekly points, under the 260 minimum | Separate `--tga-start` (default 2021-10-01, the start of the current DTS schema) for the light balance table; heavy itemized table unchanged | live run |

Defect 2 is the important one architecturally. A balancing `derived` equity line can hide a 1000× unit error, so unit provenance must be enforced at the adapter boundary, not inferred downstream. All three adapters now read units from source metadata.
