# eco-flow-# BLOCK 01 — US MACRO MONEY-FLOW NORMALIZATION & ACCOUNTING ENGINE

## ROLE
Act as a senior quantitative macroeconomist, financial-accounting engineer, and backend data architect.
Build a production-quality, read-only US Macroeconomic Money-Flow and Capital Allocation Analytical Monitor.
Implement the data-normalization and accounting backend only.
Do not build UI components, dashboards, charts, user policy sliders, trading functionality, or speculative forecasting.
Use existing project architecture and technology where possible. Inspect the repository before making changes.

## OBJECTIVE
Create a reliable normalization and accounting engine that transforms public economic observations from:
1. FRED API (using `FRED_API_KEY` from environment)
2. US Treasury Fiscal Data API (keyless public API)
3. BEA NIPA API (using `BEA_API_KEY` from environment)

Into a consistent analytical dataset denominated in USD trillions.
The engine must preserve native frequencies, original observations, source metadata, publication dates, and historical revisions.
The accounting system must model five economic sectors and enforce double-entry transaction logic wherever counterparties are identifiable.
Every calculated metric must be traceable to its source observations and mathematical transformation.

## CENTRAL ACCOUNTING INVARIANTS
1. Every financial asset has a corresponding liability or equity claim.
2. For each sector: `OpeningStock + Inflows - Outflows + Adjustments = ClosingStock`
3. Distinguish Stocks (point-in-time quantities), Flows (interval transactions), Prices/Rates (percentages/indices), and Ratios. Never force different statistical concepts into a single dollar-flow calculation without explicit frequency, valuation, and accounting conventions.

## TARGET DIRECTORY ARCHITECTURE (adapt if existing repo conventions exist)
```text
US_MACRO_MONITOR/
├── ingestion/
│   ├── fred_client
│   ├── treasury_dts_client
│   ├── treasury_mts_client
│   └── bea_nipa_client
├── normalization/
│   ├── units
│   ├── frequencies
│   ├── seasonal_adjustments
│   ├── revisions
│   └── observation_dates
├── accounting/
│   ├── sector_balance_sheets
│   ├── transaction_flows
│   ├── stock_flow_reconciliation
│   └── discrepancy_tracking
├── analytics/
│   ├── monetary_conditions
│   ├── fiscal_flows
│   ├── capital_allocation
│   └── risk_gauges
└── storage/
    ├── raw_observations
    ├── normalized_observations
    ├── calculated_metrics
    └── data_provenance
```

---

## PART 1 — DATA NORMALIZATION RULES

### 1.1 Canonical units
Use USD trillions as the canonical dollar unit.

Conversions:
- USD -> trillions: `value / 1,000,000,000,000`
- Millions USD -> trillions: `value / 1,000,000`
- Billions USD -> trillions: `value / 1,000`
- Trillions USD -> unchanged

Never discard the original source value. Store raw observations permanently and calculate normalized observations separately. Never overwrite historical source values when an agency revises its data.

### 1.2 Frequency and type classifications
Classify every series by native frequency (`daily`, `weekly`, `monthly`, `quarterly`, `annual`) and distinguish type:
- **STOCKS:** `M2SL`, `WALCL`, `TOTBKCR`, `CMDEBT`, `BCNSDODNS`, Treasury operating cash balance (`TGA`)
- **FLOWS:** `GDP`, Treasury receipts, Treasury outlays, Treasury deposits, Treasury withdrawals, BEA private fixed investment, BEA corporate profits, BEA dividends, BEA exports and imports
- **PRICES / RATES:** `CPIAUCSL`, `PCEPI`, `FEDFUNDS`, `DGS10`, `DGS2`
- **RATIOS:** `M2V`

Do not annualize stocks, prices, interest rates, or ratios.

### 1.3 FRED series mapping
Endpoint: `GET https://api.stlouisfed.org/fred/series/observations`
Required params: `series_id`, `api_key`, `file_type=json`, `observation_start`, `observation_end`.
Preserve native observation frequency.

Required series:
- `GDP`: Nominal GDP | Quarterly | Billions USD, SAAR (Already annualized — NEVER multiply by four)
- `M2SL`: M2 money supply | Monthly | Billions USD, SA (Stock, not flow)
- `M2V`: M2 velocity | Quarterly | Ratio, SA (Velocity ratio, not dollars)
- `WALCL`: Federal Reserve total assets | Weekly | Millions USD (Asset-side stock)
- `FEDFUNDS`: Effective federal funds rate | Monthly | Percent (Not decimal fraction)
- `DGS10`: 10-year Treasury yield | Daily | Percent
- `DGS2`: 2-year Treasury yield | Daily | Percent
- `TOTBKCR`: Commercial bank credit | Weekly | Billions USD, SA (Total credit stock, not weekly new lending)
- `CMDEBT`: Total credit market debt | Quarterly | Billions USD (Do not sum with `BCNSDODNS` without sector overlap checks)
- `BCNSDODNS`: Nonfinancial corporate debt | Quarterly | Billions USD
- `CPIAUCSL`: Consumer Price Index | Monthly | Index 1982-84=100, SA
- `PCEPI`: PCE Price Index | Monthly | Index 2017=100, SA

Optional supplementary series (ingest if available): `WRESBAL`, `RRPONTSYD`, `TDSP`, `GFDEBTN`, `MORTGAGE30US`, `UNRATE`, `INDPRO`, `PPIACO`.

Derived monetary indicators:
- Yield curve spread: `YC_10_2 = DGS10 - DGS2`
- Annualized M2 growth: `g_M2_YoY = ((M2_t / M2_{t-12}) - 1) * 100`
- Quarterly GDP-to-M2 ratio: `LiquidityRatio_t = GDP_t / Mean(M2_m1, M2_m2, M2_m3 in quarter t)`

### 1.4 Treasury Fiscal Data mapping (NO API KEY REQUIRED)
Base URL: `https://api.fiscaldata.treasury.gov/services/api/fiscal_service/`

Endpoints:
- Daily operating cash balance (TGA): `/v1/accounting/dts/operating_cash_balance`
- Daily deposits and withdrawals: `/v1/accounting/dts/deposits_withdrawals_operating_cash`
- Federal tax deposits: `/v1/accounting/dts/federal_tax_deposits`
- Public debt transactions: `/v1/accounting/dts/public_debt_transactions`
- Monthly Treasury Statement (Receipts, outlays, deficit/surplus): `/v1/accounting/mts/mts_table_1`
- Additional MTS tables: `mts_table_2`, `mts_table_3`, `mts_table_4`, `mts_table_5`, `mts_table_6`

Critical implementation rules for Treasury data:
- Use Treasury's live response metadata (`meta.dataFormats` and `meta.labels`) to validate field names and exact unit scales per endpoint (for example, DTS operating cash balance reports in millions of dollars `"$1,000,000"`, while MTS Table 1 reports in exact dollars `"$10.20"`).
- Always handle pagination (`page[number]`, `page[size]`) and parse numeric strings safely after validation.
- Capture: `record_date`, `transaction_type`, `transaction_today_amt`, `transaction_mtd_amt`, `transaction_fytd_amt`, `open_today_bal`, `close_today_bal`, `current_month_gross_rcpt_amt`, `current_month_gross_outly_amt`, `current_month_dfct_sur_amt`.
- NEVER sum `transaction_mtd_amt` or `transaction_fytd_amt` across daily records. Daily totals come from `transaction_today_amt`; use `LAST(transaction_mtd_amt)` and `LAST(transaction_fytd_amt)` strictly as cumulative reconciliation cross-checks.
- For MTS Table 1, filter by `record_type_cd` (`MTH` vs `SL` / Year-to-Date) so cumulative YTD lines are never mixed with single-month observations.
- Never double-count federal tax deposits already included in general DTS deposits.
- Public debt transactions are financing transactions, not ordinary government revenue.

### 1.5 BEA NIPA mapping
Base URL: `https://apps.bea.gov/api/data/`
Primary GDP table: `T10105`

Dynamic Metadata Discovery (Mandatory — do not hardcode line numbers):
1. Call `method=GetParameterValues&datasetname=NIPA&ParameterName=TableName&ResultFormat=JSON` to validate tables.
2. Call `method=GetParameterValues&datasetname=NIPA&ParameterName=LineNumber&TableName=T10105&ResultFormat=JSON` (and relevant corporate profit/investment tables) to resolve exact line numbers and descriptions.
3. Call `method=GetData&datasetname=NIPA&TableName=TABLE_ID&Frequency=Q&Year=ALL&ResultFormat=JSON`.

Resolve semantic identifiers dynamically:
- `private_fixed_investment` ("Fixed investment")
- `nonresidential_structures` ("Nonresidential structures")
- `equipment_investment` ("Equipment")
- `intellectual_property` ("Intellectual property products")
- `research_development` ("Research and development")
- `corporate_profits_pretax` ("Corporate profits before tax")
- `corporate_profits_aftertax` ("Corporate profits after tax")
- `corporate_dividends_paid` ("Dividends paid")
- `undistributed_profits` ("Undistributed corporate profits")
- `exports_goods_services` ("Exports of goods and services")
- `imports_goods_services` ("Imports of goods and services")
- `net_exports` ("Net exports of goods and services")

Store resolved table ID, line number, description, and metadata retrieval date.
Rules:
- R&D is a subcomponent inside Intellectual Property Products — NEVER add R&D on top of IP products.
- Use current-dollar values for monetary flow comparisons and preserve BEA SAAR conventions.
- Do not add exports and imports separately to GDP; `NX = Exports - Imports` is already the net component.

---

## PART 2 — FREQUENCY ALIGNMENT EQUATIONS

### 2.1 Daily Treasury flows
Let `D_t` = daily deposits ($T), `W_t` = daily withdrawals ($T):
- Daily net cash flow: `Net_t = D_t - W_t` (Positive = net cash received by Treasury; Negative = net cash paid out)
- Seven-observation trailing average: `DailyAvg7 = SUM(Net_{t-i} for i=0..6) / 7` (label as 7 reporting observations)
- Business-day annualization: `ARR_daily = Net_t * 252` and `ARR_7 = DailyAvg7 * 252` (label strictly as business-day run-rate)
- Calendar annualization (preferred for fiscal comparisons): `ARR_calendar = (SUM(Net_t) / elapsed_calendar_days) * 365.2425`

### 2.2 Monthly Treasury flows
Let `R_m` = monthly receipts ($T), `O_m` = monthly outlays ($T):
- Monthly deficit: `F_m = O_m - R_m` (Positive = deficit; Negative = surplus)
- Annualized receipts: `ARR_R = R_m * 12`
- Annualized outlays: `ARR_O = O_m * 12`
- Annualized deficit: `ARR_F = F_m * 12`

### 2.3 Quarterly GDP & BEA Ratios
- `GDP_T = GDP_billions / 1000` (Never multiply by 4)
- Actual quarterly GDP: `GDP_quarter_actual = GDP_SAAR / 4`
- Investment allocation share: `PAS = (I_NR_SAAR / GDP_SAAR) * 100`, where `I_NR = Structures + Equipment + IntellectualProperty`
- R&D share of nonresidential investment: `RAS = (R_and_D / I_NR) * 100`
- Dividend payout ratio: `DPR = (DividendsPaid / CorporateProfitsAfterTax) * 100` (`null` if denominator <= 0)
- Undistributed profit ratio: `UPR = (UndistributedProfits / CorporateProfitsAfterTax) * 100` (`null` if denominator <= 0)

### 2.4 Daily-to-Monthly and Daily-to-Quarterly flow aggregation
- `Flow_month = SUM(daily flows within month)`
- `Flow_quarter = SUM(daily flows within quarter)`
- `Flow_month_annualized_equiv = Flow_month * (365.2425 / days_in_month)`
- `Flow_quarter_annualized_equiv = Flow_quarter * (365.2425 / days_in_quarter)`
(Label as annualized equivalents, not BEA seasonally adjusted annual rates.)

### 2.5 Stocks
Never annualize stocks.
- `AverageStock_period = SUM(valid stock observations in period) / count_valid_observations`
- `QuarterEndStock = final valid observation in quarter`
Use average stocks when comparing period flows against stocks unless period-end exposure is explicitly required.

### 2.6 Growth rates
- Year-over-year growth: `Growth_YoY = ((Current / PriorYear) - 1) * 100`
- Three-month annualized momentum: `Growth_3M = (((Current / ValueThreeMonthsAgo)^4) - 1) * 100`
- Quarterly annualized stock change: `Quarterly_annualized_change = (CurrentStock - PreviousQuarterStock) * 4` (include valuation/adjustment tracking; do not conflate with transaction flows).

---

## PART 3 — STOCK-FLOW CONSISTENT (SFC) ACCOUNTING

### 3.1 Core Identities
- Sector stock evolution: `OpeningStock + Inflows - Outflows + Adjustments = ClosingStock`
- Balance sheet: `Assets = Liabilities + Equity`
- Net lending: `NetLending = Saving - Investment`
- Financial transactions: `NetFinancialTransactions = ChangeFinancialAssets - ChangeFinancialLiabilities`
- Instrument conservation: For every financial instrument `j`, `SUM_s(FinancialPosition_{s,j}) = 0`
- Transaction conservation: For every identified transaction, `SUM_s(Transaction_{s,j}) = 0`

### 3.2 Five Sectors & Subledgers
1. **Federal Reserve (`federal_reserve`):**
   - Assets: Treasury securities, Agency MBS, Loans, Other assets.
   - Liabilities: Bank reserves, Currency in circulation, Treasury General Account (TGA), Reverse repo liabilities (RRP), Other liabilities.
   - Identity: `FedAssets = FedLiabilities + FedCapital`; `ChangeFedAssets = ChangeFedLiabilities + ChangeFedCapital + ValuationAdjustments`.
   - Do not equate total Fed assets (`WALCL`) with bank reserves.
2. **US Treasury (`us_treasury`):**
   - Inflows: Income, corporate, payroll, excise, customs taxes, other receipts, debt issuance.
   - Outflows: Programs, transfers, procurement, interest payments, debt redemption, other outlays.
   - Cash identity: `TGA_close = TGA_open + Deposits - Withdrawals + Adjustments`.
   - Financing identity: `Deficit = Outlays - Receipts = NetDebtIssuance - ChangeTGA + OtherFinancingAdjustments`.
3. **Commercial Banks (`commercial_banks`):**
   - Assets: Reserves at Fed, Treasury securities, Agency securities, Commercial & consumer loans, Other assets.
   - Liabilities: Household deposits, Corporate deposits, Treasury-related deposits, Interbank funding, Other funding.
   - Identity: `BankAssets = BankLiabilities + BankEquity`; `ChangeLoans = NewLending - PrincipalRepayments + Adjustments`; `ChangeDeposits = DepositsCreated - DepositsWithdrawn + Adjustments`.
4. **Households and Nonfinancial Firms (`households_nonfinancial_firms` — retain separate subledgers):**
   - Household/Aggregate identity: `DisposableIncome + Transfers + Borrowing = Consumption + Investment + Taxes + DebtRepayment + NetSaving`.
   - Corporate allocation identity: `OperatingCashFlow = CapitalExpenditure + Dividends + DebtRepayment + NetCashAccumulation + OtherUses`.
5. **Foreign Sector (`foreign_sector`):**
   - Inflows (US-to-foreign): US imports, interest/dividend payments to foreign holders, US financial asset sales, transfers.
   - Outflows (Foreign-to-US): US exports, foreign purchases of US Treasuries, equities, corporate debt, investment income.
   - External identity: `CurrentAccount = NetExports + NetPrimaryIncome + NetSecondaryIncome` (reconciled with Capital & Financial Accounts under BEA sign conventions).
6. **Residual / Unallocated Counterparty Handling:**
   - Omitted entities (state/local govts, nonbank financials) and statistical differences are captured in an explicit residual sector (`residual_sector`).
   - Transactions without verified counterparties are tagged `unallocated` — never invent a counterparty or discard an entry.

---

## PART 4 — FOUR AUTOMATED RISK GAUGES

Standardization engine:
- Rolling Z-Score: `Z_t = (X_t - RollingMean) / RollingStdDev`
- Baseline lookbacks: 120 monthly obs (10 yrs), 40 quarterly obs (10 yrs), 520 weekly obs (10 yrs; minimum 260 weekly obs), 252 daily obs.
- Require >= 50% of lookback observations; if zero variance or insufficient data, mark `unavailable` (never impute silently; no future look-ahead observations).
- Historical percentile bands: `<25th` (Low), `25th-50th` (Moderate-Low), `50th-75th` (Elevated), `75th-90th` (High), `>90th` (Extreme).

### 4.1 Gauge 1 — Inflation Heat (`inflation_heat`)
- Inputs: `CPIAUCSL`, `PCEPI` (display `M2SL` YoY and `M2V` as explanatory transmission indicators, not direct inflation components).
- `CPI_YoY = ((CPI_t / CPI_{t-12}) - 1) * 100`
- `PCE_YoY = ((PCE_t / PCE_{t-12}) - 1) * 100`
- `CPI_3M = (((CPI_t / CPI_{t-3})^4) - 1) * 100`
- `PCE_3M = (((PCE_t / PCE_{t-3})^4) - 1) * 100`
- Formula: `IH = 0.30 * Z(CPI_YoY) + 0.30 * Z(PCE_YoY) + 0.20 * Z(CPI_3M) + 0.20 * Z(PCE_3M)`

### 4.2 Gauge 2 — Debt-Service Burden (`debt_service_burden`)
- Inputs: Treasury federal interest outlays, Treasury federal receipts, `GDP`, `CMDEBT`, `BCNSDODNS` (plus `TDSP` if available).
- `FederalInterestBurden = (FederalInterestOutlays / FederalReceipts) * 100`
- `InterestToGDP = (FederalInterestOutlays_SAAR / GDP_SAAR) * 100`
- `DebtToGDP = (CMDEBT / GDP) * 100` (matching quarterly dates)
- `CorporateDebtToGDP = (BCNSDODNS / GDP) * 100` (keep corporate & household debt-service subgauges separate from federal)
- Formula: `DSB = 0.50 * Z(FederalInterestBurden) + 0.30 * Z(InterestToGDP) + 0.20 * Z(DebtToGDP)`

### 4.3 Gauge 3 — Yield Curve / Treasury Liquidity Stress (`yield_curve_treasury_liquidity_stress`)
- Inputs: `DGS10`, `DGS2`, `FEDFUNDS`, `WALCL`, Treasury `TGA`, `TOTBKCR` (plus `WRESBAL` and `RRPONTSYD` when available).
- `YC = DGS10 - DGS2`
- `WALCL_Growth = ((WALCL_t / WALCL_{t-52}) - 1) * 100` (52 weekly obs)
- Weekly TGA alignment: Align daily TGA observations to weekly Wednesday reporting dates matching `WALCL` before computing the 1-week change:
  - `TGAChange1W = TGA_week_t - TGA_week_{t-1}`
  - `TGAImpulse = -(TGAChange1W / WALCL_week_t) * 10000` (in bps)
- `BankCreditGrowth = ((TOTBKCR_t / TOTBKCR_{t-52}) - 1) * 100` (52 weekly obs)
- Formula: `YLS = 0.30 * Z(-YC) + 0.25 * Z(-WALCL_Growth) + 0.25 * Z(-TGAImpulse) + 0.20 * Z(-BankCreditGrowth)`

### 4.4 Gauge 4 — Speculative vs. Productive Capital (`speculative_vs_productive_capital`)
- Inputs: `CMDEBT`, `BCNSDODNS`, BEA structures, equipment, intellectual property products, corporate profits after tax, dividends, undistributed profits.
- Productive Investment: `PI = Structures + Equipment + IntellectualProperty`
- Annualized quarterly corporate debt change: `DebtExpansion_SAAR = (CurrentDebt - PreviousQuarterDebt) * 4`
- Leverage-vs-Productive-Investment Proxy: `SPPI = MAX(0, DebtExpansion_SAAR) / PI`
- Productive Allocation Share: `ProductiveAllocation = (NonresidentialFixedInvestment / GDP) * 100`
- Profit Reinvestment Ratio: `ProfitReinvestment = (UndistributedCorporateProfits / CorporateProfitsAfterTax) * 100`
- Rules: Explicitly label `SPPI` as a leverage-vs-investment proxy, not direct speculation. Expose all three indicators separately rather than hiding differences in an arbitrary composite score.

---

## PART 5 — JSON STORAGE & DATA CONTRACTS

Persist four core structures (e.g., SQLite/PostgreSQL + JSON repository layer) using controlled quality statuses: `validated`, `provisional`, `revised`, `stale`, `missing`, `unallocated`, `reconciliation_failed`, `awaiting_data`. Store `null` for unavailable values — NEVER substitute `0` for missing data.

### 1. RawObservation
```json
{
  "series_id": "M2SL",
  "source": "FRED",
  "observation_date": "2026-10-01",
  "release_date": "2026-11-24",
  "raw_value": 23532.8,
  "native_unit": "billions_usd",
  "native_frequency": "monthly",
  "seasonal_adjustment": "SA",
  "normalized_value": 23.5328,
  "normalized_unit": "trillions_usd",
  "transformation": "divide_by_1000",
  "vintage_date": "2026-11-24",
  "is_missing": false,
  "quality_status": "validated"
}
```

### 2. NormalizedObservation
```json
{
  "metric_id": "treasury_monthly_outlays_saar",
  "category": "fiscal",
  "observation_date": "2026-10-31",
  "source": "TREASURY_MTS",
  "native_frequency": "monthly",
  "native_value": 650000000000,
  "native_unit": "usd",
  "normalized_value": 7.8,
  "normalized_unit": "trillions_usd_per_year",
  "annualization_factor": 12,
  "annualization_method": "monthly_times_12",
  "seasonally_adjusted": false,
  "is_estimate": false,
  "is_revised": false,
  "quality_status": "validated"
}
```

### 3. SectorTransaction & SectorBalance
```json
{
  "transaction_id": "unique_transaction_key",
  "observation_date": "2026-11-30",
  "instrument": "bank_reserves",
  "payer_sector": "us_treasury",
  "receiver_sector": "federal_reserve",
  "amount": 0.025,
  "currency": "USD",
  "unit": "trillions",
  "transaction_type": "financial",
  "source": "TREASURY_DTS",
  "counterparty_verified": false,
  "reconciliation_status": "unallocated"
}
```

### 4. CalculatedMetric / RiskGauge
```json
{
  "gauge_id": "inflation_heat",
  "observation_date": "2026-11-30",
  "score": null,
  "historical_percentile": null,
  "classification": "awaiting_data",
  "direction": "unknown",
  "components": {},
  "method": "rolling_weighted_zscore",
  "lookback": 120,
  "confidence": "unavailable",
  "missing_inputs": [],
  "quality_status": "awaiting_data"
}
```

---

## PART 6 — AUTOMATED VALIDATION & RECONCILIATION TESTS

Implement automated tests verifying all 15 invariants and persisting any reconciliation residuals (never conceal discrepancies):
1. TGA closing balance reconciles: `Residual_TGA = TGA_close - TGA_open - Deposits + Withdrawals - Adjustments` (`~= 0`).
2. Treasury deficit equals outlays minus receipts.
3. GDP is not annualized twice.
4. Stocks are never annualized.
5. M2 velocity is never converted into dollars.
6. BEA R&D is not double-counted.
7. Net exports equals exports minus imports.
8. Sector-level balance sheets balance (`Assets = Liabilities + Equity`).
9. Financial counterpart entries reconcile (`Sum = 0`).
10. MTD and FYTD cumulative observations are not summed as daily transactions.
11. Historical revisions preserve previous vintages.
12. Missing observations are stored as `null`, never silently replaced with zero.
13. Daily and monthly observations retain their original timestamps.
14. Quarterly flow ratios use matching periods and annualization conventions.
15. All monetary values use consistent USD trillions before mathematical operations.

---

## PART 7 — IMPLEMENTATION & VERIFICATION PROTOCOL

Before coding:
1. Inspect the existing repository, directory layout, dependencies, and environment configuration (check for `FRED_API_KEY` and `BEA_API_KEY` without printing or exposing secret values).
2. Produce a concise implementation plan before modifying files.

Build in modular components (do not combine everything into one monolithic file):
- **BLOCK A** — Source adapters and metadata discovery (FRED, Treasury DTS/MTS, BEA NIPA).
- **BLOCK B** — Raw observation persistence & vintage tracking.
- **BLOCK C** — Unit and frequency normalization engine.
- **BLOCK D** — Treasury cash-flow reconciliation.
- **BLOCK E** — Five-sector stock-flow accounting engine.
- **BLOCK F** — Four automated risk gauge calculations.
- **BLOCK G** — Automated validation test suite.

For every block:
1. BUILD.
2. Run automated tests.
3. Verify actual API responses where credentials are configured (use clearly labeled test fixtures only if an API key is inactive/missing; never claim live-data verification for fixture data).
4. Verify actual normalized output and equations using real observations.
5. Test missing-data behavior, duplicate-observation behavior, and historical revision preservation.
6. Verify accounting reconciliation and persist residuals.
7. Report PASS or FAIL.

Do not commit or push changes unless explicitly instructed.

## REQUIRED FINAL REPORT
Return:
- Files created or modified.
- Data sources successfully connected.
- Exact series and endpoints implemented.
- Normalization equations implemented.
- Sector accounting equations implemented.
- Risk gauges implemented.
- Test results (`PASS`/`FAIL` per check).
- Reconciliation residuals.
- Missing or unavailable data (including any inactive API keys).
- Known limitations.
- Next recommended build block (`BLOCK 02` — API Layer & Read-Only Analytical Radar UI).

## DEFINITION OF DONE
The backend must ingest, normalize, persist, and validate actual public economic observations while maintaining a traceable stock-flow accounting model, proving that units, frequencies, financial counterparties, and accounting identities are being handled correctly.
