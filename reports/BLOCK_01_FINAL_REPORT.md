# BLOCK 01 — US Macro Money-Flow Normalization & Accounting Engine: Final Report

Run date: 2026-12-02. Spec source: `README.md` (no `BLOCK_01_US_MACRO_ENGINE.md` file exists in the repo; the README contains the full BLOCK 01 spec).

Machine-readable evidence: `reports/live/block01_report.json` (live run), `reports/fixture/block01_report.json` (synthetic fixture run).
Reproduce: `python -m us_macro_monitor.pipeline --mode live` / `--mode fixture`; tests: `python -m pytest` (`-m live` for live-only).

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
| FRED | **Not connected** — `FRED_API_KEY` unset; API returned HTTP 400 `api_key is not set` | Adapter verified on labeled fixtures only |
| BEA NIPA | **Not connected** — `BEA_API_KEY` unset; `apps.bea.gov` returned HTTP 503 | Adapter verified on labeled fixtures only |

Network: the session's default environment blocked all three hosts; a personal environment `eco-flow-` allowing exactly `api.fiscaldata.treasury.gov`, `api.stlouisfed.org`, `apps.bea.gov` was created and approved.

## 3. Series and endpoints implemented

**FRED** `GET https://api.stlouisfed.org/fred/series/observations` (`series_id, api_key, file_type=json, observation_start, observation_end`):
required `GDP, M2SL, M2V, WALCL, FEDFUNDS, DGS10, DGS2, TOTBKCR, CMDEBT, BCNSDODNS, CPIAUCSL, PCEPI`; optional `WRESBAL, RRPONTSYD, TDSP, GFDEBTN, MORTGAGE30US, UNRATE, INDPRO, PPIACO`.

**Treasury** (`https://api.fiscaldata.treasury.gov/services/api/fiscal_service`):
- `/v1/accounting/dts/operating_cash_balance` — TGA open/close/total deposits/total withdrawals, 2024-01-02 → 2026-11-30 (730 days)
- `/v1/accounting/dts/deposits_withdrawals_operating_cash` — itemized `transaction_today_amt`; MTD/FYTD stored only as cumulative cross-check series
- `/v1/accounting/dts/public_debt_transactions` — last 120 days, tagged `financing_flow`
- `/v1/accounting/dts/federal_tax_deposits` — informational only (never added to deposits); **last record 2023-02-13** (table discontinued)
- `/v1/accounting/mts/mts_table_1` — receipts/outlays/deficit, `MTH` vs `SL`/Year-to-Date separated, 140 vintages (2014-10 → 2026-10)
- `/v1/accounting/mts/mts_table_5` — `Total--Interest on Treasury Debt Securities (Gross)`, 2015-03 → 2026-10

Not ingested: MTS tables 2, 3, 4, 6 (endpoints registered in `MTS_TABLES`, no parser — not needed by any BLOCK 01 equation).

**BEA** (`https://apps.bea.gov/api/data/`): `GetParameterValues(TableName)` → `GetParameterValues(LineNumber)` (falls back to `LineNumber/LineDescription` from `GetData` if BEA rejects it) → `GetData(Frequency=Q, Year=ALL)`. Tables `T10105`, `T50305` (R&D), `T11200` (profits/dividends). All 14 semantic identifiers resolve by description + anchor; nothing hardcoded (a test shifts all line numbers by +100 and resolution still succeeds).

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

| Gauge | Formula | Live status |
|---|---|---|
| `inflation_heat` | `0.30Z(CPI_YoY)+0.30Z(PCE_YoY)+0.20Z(CPI_3M)+0.20Z(PCE_3M)` (monthly, 120) | `awaiting_data` — CPIAUCSL, PCEPI |
| `debt_service_burden` | `0.50Z(FIB)+0.30Z(InterestToGDP)+0.20Z(DebtToGDP)` (quarterly, 40) | `awaiting_data` — CMDEBT, GDP. Live component FederalInterestBurden (gross interest / receipts): 2025Q4 28.95%, 2026Q1 21.30%, 2026Q2 25.74%, **2026Q3 24.60%** |
| `yield_curve_treasury_liquidity_stress` | `0.30Z(−YC)+0.25Z(−WALCL_g)+0.25Z(−TGAImpulse)+0.20Z(−BankCredit_g)` (weekly, 520, min 260) | `awaiting_data` — DGS10, DGS2, WALCL, TOTBKCR (TGA available live) |
| `speculative_vs_productive_capital` | SPPI proxy, ProductiveAllocation, ProfitReinvestment — **separately, no composite** | `awaiting_data` — BCNSDODNS, GDP, BEA lines |

Standardization: window ends at t (no look-ahead), ≥50% of lookback, sample SD, zero variance → unavailable; expanding percentile → bands Low/Moderate-Low/Elevated/High/Extreme. Composite scored only when every weighted component exists — no silent reweighting. All four gauges compute end-to-end in fixture mode (numbers there are synthetic and meaningless).

## 7. Test results

`python -m pytest`: **87 passed, 0 failed** (incl. 3 live Treasury tests). A mutation check (disabling the double-annualization guard) was caught by `test_inv03`.

| Block | Result | Basis |
|---|---|---|
| A — Source adapters | **PASS** (Treasury live) / **PASS-fixture** (FRED, BEA) | live units from metadata; pagination; schema-change rejection; BEA dynamic resolution |
| B — Raw persistence & vintages | **PASS** (live) | live re-ingest: 76/76 duplicates ignored; 316 revisions detected across 140 MTS vintages, prior vintages preserved; 0 conflicts |
| C — Normalization | **PASS** | equation tests + live fiscal metrics |
| D — Treasury reconciliation | **PASS** with 4 source discrepancies flagged (below) | 730 live days |
| E — Sector accounting | **PASS** (Treasury live; other sectors fixture) | 132,126 live ledger transactions, conservation 730/730 |
| F — Risk gauges | **PASS-fixture**; live = `awaiting_data` (correct behavior) | |
| G — Validation suite | **PASS** | |

15 invariants (`tests/test_invariants.py`) — all **PASS**:
1 TGA reconciles · 2 deficit = outlays − receipts · 3 GDP not annualized twice · 4 stocks/prices/rates/ratios never annualized · 5 M2V never dollars · 6 R&D not double-counted · 7 NX = X − M · 8 balance sheets balance · 9 counterpart entries sum to 0 · 10 MTD/FYTD not summed · 11 revisions preserve vintages · 12 missing = null · 13 original timestamps retained · 14 matching periods/conventions · 15 consistent USD trillions.

## 8. Reconciliation residuals (live Treasury data, all persisted in `reconciliation_residuals`)

| Check | n | Validated | Failed | Max \|residual\| |
|---|---|---|---|---|
| TGA_DAILY_IDENTITY | 730 | 730 | 0 | $1M (rounding) |
| TGA_CONTINUITY | 729 | 729 | 0 | $0 |
| SECTOR_SFC:us_treasury:tga (via ledger) | 730 | 730 | 0 | $1M |
| TRANSACTION_CONSERVATION (tga_cash) | 730 | 730 | 0 | 5.3e-16 T |
| DTS_DEP_ITEMIZED_VS_TOTAL | 730 | 730 | 0 | $9M (2026-05-22, rounding) |
| DTS_WDL_ITEMIZED_VS_TOTAL | 730 | 730 | 0 | $7M |
| DTS_{DEP,WDL}_TOTALS_CROSS_TABLE | 1,460 | 1,460 | 0 | $0 |
| MTS_DEFICIT_IDENTITY (every vintage) | 2,602 | 2,602 | 0 | 1.7e-16 T |
| MTS_FYTD_CROSSCHECK (×3 series) | 840 | 840 | 0 | 8.9e-16 T |
| INSTRUMENT_CONSERVATION:treasury_general_account | 1 | 1 | 0 | 0 |
| DTS_MTD_CROSSCHECK_{DEP,WDL} | 70 | 66 | **4** | $1.93B |
| DTS_MTD_DAILY_DELTA_{DEP,WDL} | 1,390 | 1,386 | **4** | $1.93B |
| FINANCING_IDENTITY_OTHER_ADJ (explained) | 34 | — | — | 33 provisional; median \|other\| $34B (19% of deficit); max $148B (2024-06) |

**The 4 MTD failures are genuine source-side restatements, localized to two days:** on **2025-08-26** Treasury's month-to-date deposits/withdrawals rose ~$1.93B less than that day's reported amounts, and on **2026-11-12** ~$51M less. Treasury folds intra-month corrections into cumulative figures without restating the daily rows. They are flagged `reconciliation_failed`, not suppressed.

Balance sheets (live, as of 2026-11-30): all `awaiting_data` except TGA instrument conservation (Treasury asset $1.031763T = Fed liability), because WALCL, GFDEBTN, TOTBKCR, BCNSDODNS, CMDEBT come from FRED.

## 9. Missing or unavailable data

- `FRED_API_KEY` and `BEA_API_KEY` missing → all FRED series and BEA tables unavailable live; 3 of 4 gauges fully blocked; 4th blocked on GDP/CMDEBT.
- BEA host returned HTTP 503 at probe time (may be transient; unverified with a key).
- DTS `federal_tax_deposits` discontinued after 2023-02-13.
- Foreign-sector stock positions need the International Investment Position (outside BLOCK 01 inputs).

## 10. Known limitations

1. **Spec challenge — `CMDEBT` is not "total credit market debt".** On FRED, `CMDEBT` is *Households and Nonprofit Organizations; Debt Securities and Loans* (the old total, TCMDO, is discontinued). So `DebtToGDP` as specified measures **household** debt/GDP. It is booked to the households subledger; the label in the spec should be corrected or the input replaced. (Stated from domain knowledge; verify against FRED metadata once a key is configured.)
2. **Balance sheets balance partly by construction.** Fed capital, bank deposits/equity and household net worth are not BLOCK 01 inputs, so each sheet's balancing item is an explicit, labeled `derived` equity line (`provisional`). The empirical tests are the stock-flow, conservation, and cross-table checks; balance checks verify structure and completeness. A sheet missing a core input is never reported as balanced.
3. **Counterparty coverage is thin:** 91% of DTS cash flows (119,929 of 132,126 entries) are `unallocated` — DTS does not identify payers/receivers. Only Fed earnings remittances are verified; tax categories are rule-based `provisional`.
4. **BEA line mapping not verified live.** Aliases cover both "Profits after tax (without IVA and CCAdj)" and "...with IVA and CCAdj" wording; `corporate_dividends_paid` resolves to BEA *Net dividends*, not gross dividends paid. The LineNumber-parameter step is attempted, with a documented fallback.
5. **InterestToGDP mixes NSA cash interest (annualized equivalent) with SAAR GDP** — documented; interest has low seasonality. Interest uses *gross* interest on Treasury securities (includes intragovernmental), not net interest.
6. **Financing identity residual is large** (median 19% of the monthly deficit): it absorbs accrual-vs-cash timing, non-cash interest, and DTS-vs-MTS coverage differences. It is reported as `provisional`, not explained away.
7. Pipeline rebuilds its SQLite DB each run (re-fetching vintages); incremental ingestion and scheduled refresh are not implemented. DTS history is limited to 2024-01-01 onward by default (`--dts-start`).
8. Each MTS vintage is the release `record_date`, not the actual publication date (~8th business day after month-end).

## 11. Next recommended block

**BLOCK 02 — API Layer & Read-Only Analytical Radar UI.** Prerequisites first: configure `FRED_API_KEY` and `BEA_API_KEY` (as environment variables in the cloud environment settings — they are query parameters, so proxy header injection cannot supply them) and re-run `--mode live` to clear the `awaiting_data` gauges; resolve the `CMDEBT` definition question. Then: read-only REST endpoints over `calculated_metrics`, `reconciliation_residuals`, `data_provenance`; incremental/scheduled ingestion; a radar UI that shows `data_origin`, `quality_status` and missing inputs next to every number.
