"""Static presentation metadata: labels, units and descriptions.

Nothing here is data -- every value served by the API is read from BLOCK 01 storage.
"""
from __future__ import annotations

import re

SECTORS: list[tuple[str, str]] = [
    ("federal_reserve", "Federal Reserve"),
    ("us_treasury", "US Treasury"),
    ("commercial_banks", "Commercial Banks"),
    ("households_nonfinancial_firms", "Households & Nonfinancial Firms"),
    ("foreign_sector", "Foreign Sector"),
    ("residual_sector", "Residual Sector"),
    ("unallocated", "Unallocated (suspense)"),
]
SECTOR_LABELS = dict(SECTORS)

# (kpi_id, label, series_id, display_unit, group)
SERIES_KPIS: list[tuple[str, str, str, str, str]] = [
    ("gdp", "Nominal GDP", "GDP", "$T SAAR", "output"),
    ("net_exports", "Net Exports", "BEA:net_exports", "$T SAAR", "output"),
    ("m2", "M2 Money Supply", "M2SL", "$T", "money"),
    ("m2_velocity", "M2 Velocity", "M2V", "ratio", "money"),
    ("fed_total_assets", "Fed Balance Sheet (WALCL)", "WALCL", "$T", "fed_plumbing"),
    ("bank_reserves", "Bank Reserves (WRESBAL)", "WRESBAL", "$T", "fed_plumbing"),
    ("tga", "Treasury General Account", "DTS_TGA_CLOSE", "$T", "fed_plumbing"),
    ("reverse_repo", "Overnight Reverse Repo", "RRPONTSYD", "$T", "fed_plumbing"),
    ("fed_funds", "Effective Fed Funds Rate", "FEDFUNDS", "%", "rates"),
    ("ust_10y", "10Y Treasury Yield", "DGS10", "%", "rates"),
    ("ust_2y", "2Y Treasury Yield", "DGS2", "%", "rates"),
]

SERIES_LABELS: dict[str, str] = {
    "GDP": "Nominal GDP (SAAR)", "M2SL": "M2 money stock", "M2V": "M2 velocity", "WALCL": "Fed total assets",
    "WRESBAL": "Bank reserves", "DTS_TGA_CLOSE": "TGA closing balance", "RRPONTSYD": "ON reverse repo",
    "FEDFUNDS": "Effective fed funds", "DGS10": "10Y Treasury", "DGS2": "2Y Treasury", "TOTBKCR": "Bank credit",
    "CMDEBT": "Household & nonprofit debt", "BCNSDODNS": "Nonfinancial corporate debt",
    "TCMDO": "All-sector debt (incl. financial)", "TCMDODNS": "Domestic nonfinancial debt",
    "GFDEBTN": "Federal debt (total public)", "CPIAUCSL": "CPI-U", "PCEPI": "PCE price index",
    "TDSP": "Household debt service ratio", "UNRATE": "Unemployment rate", "INDPRO": "Industrial production",
    "MORTGAGE30US": "30Y mortgage rate", "PPIACO": "PPI all commodities",
    "BAMLH0A0HYM2": "US high-yield option-adjusted spread", "DEXUSEU": "USD per EUR", "DEXUSUK": "USD per GBP", "DEXTAUS": "TWD per USD",
    "DEXJPUS": "JPY per USD", "DEXKOUS": "KRW per USD", "DEXSZUS": "CHF per USD", "DEXCAUS": "CAD per USD", "DEXCHUS": "CNY per USD",
    "MTS_RECEIPTS": "Federal receipts (monthly)", "MTS_OUTLAYS": "Federal outlays (monthly)",
    "MTS_DEFICIT": "Federal deficit (monthly)", "MTS_INTEREST_GROSS": "Gross interest on Treasury debt",
    "BEA:gdp": "GDP (BEA)", "BEA:net_exports": "Net exports", "BEA:exports_goods_services": "Exports",
    "BEA:imports_goods_services": "Imports", "BEA:nonresidential_structures": "Nonresidential structures",
    "BEA:equipment_investment": "Equipment investment", "BEA:intellectual_property": "IP products investment",
    "BEA:research_development": "R&D (subset of IP)", "BEA:corporate_dividends_paid": "Net dividends (economic)",
    "BEA:corporate_profits_aftertax": "Profits after tax (economic)",
    "BEA:corporate_profits_pretax": "Profits before tax (economic)",
    "BEA:undistributed_profits": "Undistributed profits (economic)",
    "BEA:private_fixed_investment": "Private fixed investment",
    "BEA:nonresidential_investment": "Nonresidential fixed investment",
    "derived:YC_10_2_BPS": "10Y-2Y spread (bps)",
    "derived:BUDGET_BALANCE_T12M": "Federal budget balance, trailing 12 months ($T/yr; < 0 = deficit)", "derived:PAS": "Productive allocation share I_NR/GDP (%)",
    "derived:DPR": "Dividend payout ratio (%)", "derived:UPR": "Profit reinvestment ratio (%)",
    "derived:BCNSDODNS_YOY_CHANGE": "Corporate debt expansion, YoY change ($T)",
    "derived:NONFIN_DEBT_TO_GDP": "Domestic nonfinancial debt / GDP (%)",
    # crypto (BLOCK CRYPTO-01): UNOFFICIAL market data; $T series, see /api/v1/crypto/overview
    "CRYPTO:STABLECOIN_SUPPLY": "Stablecoin supply (all pegs, USD)", "CRYPTO:STABLECOIN_SUPPLY_USDPEGGED": "Stablecoin supply (USD-pegged)",
    "CRYPTO:STABLECOIN_SNAPSHOT_USDPEGGED": "Stablecoin supply snapshot (USD-pegged)", "CRYPTO:DEFI_TVL": "DeFi total value locked",
    "CRYPTO:PROTOCOL_FEES_DAILY": "On-chain protocol fees (daily)", "CRYPTO:TOTAL_MCAP": "Total crypto market cap (point-in-time)",
    "CRYPTO:TOTAL_VOLUME_24H": "Crypto 24h spot volume (point-in-time)", "CRYPTO:FEAR_GREED": "Crypto Fear & Greed index",
    "CRYPTO:BTC_PRICE": "Bitcoin price (USD)", "CRYPTO:ETH_PRICE": "Ether price (USD)", "CRYPTO:BTC_MCAP": "Bitcoin market cap",
    "crypto_stablecoin_net_flow_7d": "Stablecoin net flow, 7 days ($T)", "crypto_stablecoin_net_flow_30d": "Stablecoin net flow, 30 days ($T)",
    "crypto_stablecoin_growth_30d_pct": "Stablecoin supply growth, 30 days (%)", "crypto_fees_annualized": "On-chain fees, annualized ($T/yr)",
    "crypto_fee_momentum_30d_pct": "On-chain fee momentum, 30 days (%)", "crypto_fee_yield_pct": "On-chain fee yield, fees / TVL (%)",
    "crypto_stablecoin_to_m2_pct": "Stablecoin supply / US M2 (%)", "crypto_fear_greed_30d_avg": "Fear & Greed, 30-day average",
    "crypto_btc_rsi14": "BTC RSI-14", "crypto_eth_rsi14": "ETH RSI-14", "crypto_liquidity_velocity": "Crypto liquidity velocity (x)",
    "CRYPTO:ETH_MCAP": "Ether market cap", "CRYPTO:BTC_VOLUME_24H": "Bitcoin 24h volume", "CRYPTO:ETH_VOLUME_24H": "Ether 24h volume",
}

GAUGES: dict[str, dict] = {
    "inflation_heat": {
        "label": "Inflation Heat",
        "question": "Is consumer-price inflation running hot relative to its own 10-year history?",
        "components": {
            "CPI_YoY": ("CPI year-over-year", "%"), "PCE_YoY": ("PCE year-over-year", "%"),
            "CPI_3M": ("CPI 3-month annualized", "%"), "PCE_3M": ("PCE 3-month annualized", "%")},
        "explanatory": {"M2_YoY_transmission": "M2 YoY growth (%)", "M2V_transmission": "M2 velocity (ratio)"},
    },
    "debt_service_burden": {
        "label": "Debt-Service Burden",
        "question": "How heavy is federal interest relative to revenue and output, and how leveraged is the "
                    "domestic nonfinancial economy?",
        "components": {
            "FederalInterestBurden": ("Gross federal interest / receipts", "%"),
            "InterestToGDP": ("Gross federal interest / GDP", "%"),
            "NonfinancialDebtToGDP": ("Domestic nonfinancial debt (TCMDODNS) / GDP", "%")},
        "explanatory": {
            "AllSectorDebtToGDP_subgauge": "All-sector debt incl. financial (TCMDO) / GDP (%)",
            "HouseholdDebtToGDP_subgauge": "Household & nonprofit debt (CMDEBT) / GDP (%)",
            "CorporateDebtToGDP_subgauge": "Nonfinancial corporate debt (BCNSDODNS) / GDP (%)",
            "TDSP_household_subgauge": "Household debt service / disposable income (%)",
            "FederalInterestBurden_series": "Federal interest burden, latest quarter (%)"},
    },
    "yield_curve_treasury_liquidity_stress": {
        "label": "Yield Curve & Treasury Liquidity Stress",
        "question": "Are curve shape, Fed balance-sheet growth, TGA drains and bank credit tightening liquidity?",
        "components": {
            "YC": ("10Y-2Y Treasury spread (negated)", "pp"),
            "WALCL_Growth": ("Fed total assets YoY (negated)", "%"),
            "TGAImpulse": ("Weekly TGA liquidity impulse (negated)", "bp of WALCL"),
            "BankCreditGrowth": ("Bank credit YoY (negated)", "%")},
        "explanatory": {"FEDFUNDS": "Effective fed funds (%)", "WRESBAL": "Bank reserves ($T)",
                        "RRPONTSYD": "ON reverse repo ($T)"},
    },
    "speculative_vs_productive_capital": {
        "label": "Capital Allocation X-Ray",
        "question": "Is capital flowing to productive investment or to leverage and payouts? (no composite)",
        "components": {
            "SPPI_leverage_vs_investment_proxy": ("Corporate leverage vs productive investment proxy (SPPI)",
                                                  "ratio"),
            "ProductiveAllocation": ("Productive allocation share I_NR / GDP", "%"),
            "ProfitReinvestment": ("Economic-basis profit reinvestment (undistributed / after-tax)", "%")},
        "explanatory": {},
    },
}

BAND_LABELS = {"low": "Low", "moderate_low": "Moderate-Low", "elevated": "Elevated", "high": "High",
               "extreme": "Extreme", "unavailable": "Unavailable", "awaiting_data": "Awaiting Data",
               "component_view": "Component View"}
DIRECTION_LABELS = {"rising": "rising", "falling": "falling", "stable": "flat", "unknown": "unknown"}

# Ledger classification rule (BLOCK 01) -> presentation flow category
_FLOW_CATEGORY_RULES: list[tuple[str, str, str]] = [
    (r"treasury_securities", "debt_financing", "Treasury debt issues / redemptions (gross, cash)"),
    (r"interest_payme", "interest", "Interest on Treasury securities"),
    (r"REFUNDS", "tax_refunds", "Tax refunds"),
    (r"TAXES_", "tax_receipts", "Tax receipts"),
    (r"SSA|SOCIAL_SECURITY", "social_benefits", "Social Security benefits"),
    (r"fed_remittance", "fed_remittance", "Federal Reserve earnings remittance"),
    (r"government_cash_flow", "other_government_cash", "Other government cash flows (unclassified payer/payee)"),
    (r"SAAR/4", "trade", "Goods & services trade"),
    (r"itemized", "statistical_discrepancy", "DTS itemized vs official total gap"),
]


def flow_category(rule: str, payer: str, receiver: str) -> tuple[str, str]:
    for pat, cat, label in _FLOW_CATEGORY_RULES:
        if re.search(pat, rule):
            if cat == "trade":
                return ("exports", "Exports (foreign purchases of US output)") if payer == "foreign_sector" \
                    else ("imports", "Imports (US purchases of foreign output)")
            return cat, label
    return "other", "Other"
