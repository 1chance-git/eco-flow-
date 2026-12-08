// Plain-English copy for the "How to read this radar" drawer and the ⓘ tooltips.
// Describes what each element measures and how to read its baseline. Never a recommendation,
// forecast or price target. Wording mirrors what the cards actually compute.
export type GuideView = "macro" | "company" | "crypto" | "compounding" | "intel";
export type Block = { p: string } | { ul: [term: string, text: string][] };
export interface GuideSection {
  id: string;
  title: string;
  blocks: Block[];
}

const NO_ADVICE = "This radar is read-only: it explains what the numbers are. It never forecasts or tells you what to buy or sell.";

const MACRO: GuideSection[] = [
  {
    id: "big-picture",
    title: "1 · The big picture",
    blocks: [
      { p: "A price chart only shows what traders agreed on a moment ago. This radar looks under the hood instead: official accounts of where money comes from, where it goes next, and whether the machine is healthy." },
      { p: "Every number comes from the US Treasury's daily statements, the Federal Reserve's data (FRED) or the Bureau of Economic Analysis, and each card says when it was last updated. " + NO_ADVICE },
    ],
  },
  {
    id: "pipes",
    title: "2 · Reading the money-flow map",
    blocks: [
      {
        ul: [
          ["Boxes (the buckets)", "Each box is one sector's balance sheet: the Federal Reserve, US Treasury, Commercial Banks (the hub), Households & Firms, the Foreign Sector, and 'Unallocated' for Treasury cash the official data doesn't attribute to anyone."],
          ["Minus signs", "−$38.54T on the Treasury means it owes more than the assets measured here: net position = assets − liabilities. A minus is a net amount owed, not an error."],
          ["Awaiting Data / Not measured", "The official figure isn't published yet or isn't part of the data this radar reads. It stays blank rather than showing a made-up zero."],
          ["Pipes (the cash flows)", "Each glowing pipe is money moving between two boxes over a year ($T/yr is trillions, $B/yr is billions). Thicker pipes and faster particles mean more dollars; the scale uses the square root so small flows stay visible."],
          ["Solid vs dashed", "Solid pipes are real cash transactions from the Treasury's daily statements and national accounts: taxes, benefits, spending, debt sales, trade. Dashed pipes are changes in a stock, like the Fed's balance sheet or bank credit, which include valuation moves and not only transactions."],
          ["Tap to inspect", "Tap any box or pipe for its exact numbers and sources. The Balance sheets strip picks which quarter-end the boxes describe; the layout buttons only move the boxes and never change the numbers."],
        ],
      },
    ],
  },
  {
    id: "gauges",
    title: "3 · Reading the gauges",
    blocks: [
      { p: "Each storm gauge scores a topic against its own recent history (about 10 years) as a percentile: 0 is the lowest it has been, 100 the highest. The bands are Low (under 25th), Moderate (25–50), Elevated (50–75), High (75–90) and Extreme (90+). Cool colours mean low versus its past, amber is elevated, red and rose are high. A high percentile means high compared with its own history, not that anything is right or wrong." },
      {
        ul: [
          ["Inflation Heat", "How fast consumer prices are rising, blending CPI and PCE (yearly and 3-month pace)."],
          ["Debt-Service Burden", "How heavy federal interest is against tax receipts and GDP, plus how indebted the domestic non-financial economy is."],
          ["Yield Curve & Liquidity Stress", "How tight money-market conditions are: the 10-year minus 2-year yield gap, Fed balance-sheet change, Treasury cash drain and bank-credit growth."],
          ["Capital Allocation X-Ray", "No single score by design. It shows productive investment as a share of GDP, how much corporate profit is kept versus paid out, and a leverage-versus-investment proxy, each against its own history."],
        ],
      },
    ],
  },
  {
    id: "checks",
    title: "4 · Reading the integrity checks",
    blocks: [
      { p: "Double-entry accounting means every dollar leaving one box arrives in another, and every balance sheet satisfies Assets = Liabilities + Equity. The radar recomputes these identities on every run: sector flows net to zero, Treasury deposits minus withdrawals equal the change in its cash account, the Fed's balance sheet balances, and the Treasury's month-to-date totals match its daily numbers." },
      {
        ul: [
          ["PASS", "It balances within tolerance."],
          ["FLAGGED", "Public figures disagree by more than tolerance, for example the Treasury's own month-to-date total versus the sum of its daily amounts on a few dates. It is a real discrepancy in published data, shown on purpose and kept exactly as published; it does not mean the radar is broken."],
        ],
      },
    ],
  },
];

const COMPANY: GuideSection[] = [
  {
    id: "big-picture",
    title: "1 · The big picture",
    blocks: [
      { p: "A price chart only shows what traders agreed on a moment ago. This radar looks at the company's own filings instead: the cash that actually flows in from customers and out to suppliers, government, lenders, shareholders and investment, and whether that engine is healthy." },
      { p: "Figures come from SEC 10-K (annual) and 10-Q (quarterly) filings, and for foreign companies from their 20-F annual reports (US-GAAP or IFRS). Amounts reported in euros, Taiwan dollars, yen and other supported currencies are converted to US dollars with official FRED exchange rates at each period end, and a pill says so. The share price is the only market input; it is labelled UNOFFICIAL and is delayed. " + NO_ADVICE },
    ],
  },
  {
    id: "pipes",
    title: "2 · Reading the money-flow map",
    blocks: [
      {
        ul: [
          ["The hub", "The company sits in the middle with its cash from operations, net income, free cash flow and debt."],
          ["The six boxes", "Customers (revenue in), Suppliers & operations (operating costs), Government (income tax), Lenders (interest), Shareholders (dividends + buybacks) and Capital assets (capex + acquisitions)."],
          ["Pipes", "Each pipe is dollars for the chosen year or quarter ($B or $T). Thicker pipes and faster particles mean more money; the scale uses the square root so small flows stay visible."],
          ["Solid vs dashed", "Solid pipes are amounts the company reported. A dashed grey pipe means Not reported: the company doesn't file that line (banks often have no operating costs), and the radar leaves it empty instead of showing a made-up zero."],
          ["REPORTED vs DERIVED", "REPORTED is one value straight from a filing. DERIVED is simple arithmetic on reported values (for example, Q4 = full year minus the first nine months); tap a box to see the formula and the filing."],
          ["Annual vs Quarterly", "Annual shows fiscal years as filed. Quarterly shows seasonality; each quarter is a reported 3-month figure or a stated subtraction."],
        ],
      },
    ],
  },
  {
    id: "gauges",
    title: "3 · Reading the gauges and the valuation check",
    blocks: [
      { p: "Each engine gauge places the latest fiscal year between the company's own lowest and highest year (up to 10 years). Green is the healthier end of its own range, amber the middle, rose the weaker end; violet means neither end is good or bad." },
      {
        ul: [
          ["Liquidity", "Current assets ÷ current liabilities: can short-term assets cover bills due within a year?"],
          ["Debt service", "Operating income ÷ interest: how many times profit covers interest."],
          ["Capital allocation", "Dividends + buybacks ÷ operating cash flow: how much cash is handed back to shareholders. Neither good nor bad by itself."],
          ["Earnings quality", "Operating cash flow ÷ net income: above 1× means reported profit is backed by cash."],
          ["Leverage", "Debt ÷ operating cash flow: roughly how many years of operating cash it would take to repay the debt."],
        ],
      },
      {
        ul: [
          ["Enterprise Value (EV)", "The price tag for the whole business: market cap + debt (+ any preferred stock and minority interest) − cash and short-term investments."],
          ["FCF yield (FCF / EV)", "Free cash flow (operating cash flow − capex) over the last twelve months as a percent of EV: the yearly cash return on the whole price, before deducting stock-based pay."],
          ["Owner earnings", "FCF − stock-based compensation (SBC): the cash left for outside owners after paying employees in shares. The SBC drag meter shows what share of FCF that is."],
          ["Baselines", "5Y Avg and median are the company's own yield over about the last 20 quarters at the prices of those dates. The 10Y Treasury tick is what a risk-free 10-year bond pays now. Below the Treasury tick means today's cash return is lower than a risk-free bond; above it means higher. The spread is shown in basis points (100 bps = 1 percentage point)."],
          ["ROIC", "After-tax operating profit ÷ average invested capital (equity + debt − cash): how much each dollar put into the business earns."],
          ["Reference bands", "The band labels (Compressed / Decent / Wide for yield versus Treasuries; under 8% / 8–15% / over 15% for ROIC; under 10% / 10–25% / over 25% for SBC drag) are analytical reference benchmarks set by the radar owner. They are not data and not advice."],
        ],
      },
      {
        ul: [
          ["Accounting pills", "US-GAAP · USD means dollar statements from 10-K filings. IFRS 20-F · TWD→USD means a foreign filer's annual report in Taiwan dollars, converted at the period-end exchange rate (so converted figures are DERIVED). Lines a 20-F omits show Not Disclosed in 20-F, never a zero."],
          ["ADR pill", "A US-listed ADR can stand for several ordinary shares (for example 5:1). When price × SEC share count is a standard 2, 4, 5 or 10 times the quoted market cap, the share count is divided by that bundle so enterprise value and FCF / EV are not inflated."],
          ["Insider Form 4", "Executives and directors report their own trades on Form 4. The card counts open-market purchases and sales only; tax withholding, grants and option exercises are ignored. Foreign 20-F filers are exempt and show Exempt (Foreign 20-F Filer) instead of zeros."],
          ["Filing X-Ray", "Below the valuation cards, the latest 10-K (or 20-F) is read for you: what the business says it does and who it names as competitors, management's stated drivers, the debt, lease and CapEx commitment schedules, and the risks it lists first. Every line is copied from the filing with its section and filing date, and a section the filing does not contain shows Awaiting Filing Section. Tap a linked competitor to open its own Micro-Radar. Under it, SEC SIC peers (companies sharing the official SEC industry code) appear even when the filing names none, with a bar of the company's share of that tracked public cohort's revenue and free cash flow (not total market share) and a side-by-side peer table; missing numbers read Awaiting Data."],
          ["Credit pills", "The Debt service and Leverage cards show the 10-year Treasury yield and the ICE BofA US high-yield spread from FRED. A tight spread means markets charge little extra for corporate risk; a wide one means refinancing debt costs more."],
        ],
      },
    ],
  },
  {
    id: "checks",
    title: "4 · Reading the integrity checks",
    blocks: [
      { p: "Every dollar has to balance. The radar recomputes the accounting identities from the reported totals: Assets = Liabilities + Equity, and operating + investing + financing cash flow + currency effect = change in cash. The valuation card adds two more: EV re-added from its parts, and SEC share count × close compared with Yahoo's market cap." },
      {
        ul: [
          ["PASS", "It balances (statement checks allow for the rounding companies file in)."],
          ["GAP / FLAGGED", "A real difference worth knowing about, for example temporary equity with no standard tag, or a share count that doesn't line up with the quote. It is shown rather than hidden."],
          ["NOT CHECKABLE", "A needed figure isn't reported or no market quote is available."],
        ],
      },
    ],
  },
];

const CRYPTO: GuideSection[] = [
  {
    id: "big-picture",
    title: "1 · The big picture",
    blocks: [
      { p: "Crypto has its own plumbing: dollar-backed stablecoins are the cash that sits inside it, and on-chain fees are the revenue its networks earn from people actually using them. This view reads that plumbing next to the official US liquidity numbers, instead of looking at a price chart." },
      { p: "These are unofficial market data feeds (DeFiLlama, CoinGecko, Alternative.me), not audited statements, so every card is tagged UNOFFICIAL and each shows its own UTC timestamp. " + NO_ADVICE },
    ],
  },
  {
    id: "pipes",
    title: "2 · The four pulse cards",
    blocks: [
      {
        ul: [
          ["Total market cap", "The combined value of all listed crypto assets right now. It is a point-in-time reading; the free feed has no history for it, so the small chart shows Bitcoin's market cap instead."],
          ["Stablecoin supply", "Dollar-pegged tokens in circulation, with the 7-day and 30-day net change. Growth means more dollars are inside crypto; shrinkage means dollars are leaving."],
          ["Protocol fees", "What users paid to use on-chain apps over the last 30 days, scaled to a year. It is a revenue-style measure, not a profit figure."],
          ["Fear & Greed", "A 0–100 sentiment index from Alternative.me. Low readings mean fear, high readings mean greed; the 30-day average shows the recent mood."],
        ],
      },
    ],
  },
  {
    id: "gauges",
    title: "3 · The liquidity & sentiment gauge",
    blocks: [
      { p: "The needle places today's reading between the lowest and highest values of its own recent history (about the last 180 days). It blends stablecoin supply growth, fee momentum and Fear & Greed, each compared with its own past, so it describes the mix rather than predicting anything." },
      { p: "The history is short compared with the macro gauges, so treat the percentile as a recent-range reading. RSI-14 and stablecoin supply as a share of US M2 are shown beside it as descriptive context only." },
    ],
  },
  {
    id: "checks",
    title: "4 · Data checks and statuses",
    blocks: [
      {
        ul: [
          ["LIVE / PARTIAL", "Every source answered, or some did not and those cards say so."],
          ["STALE", "A source answered with old data, so the card shows its date and not today's."],
          ["AWAITING DATA", "A source was unavailable; the radar leaves it empty instead of filling a number in."],
          ["Cross-check", "Two DeFiLlama views of stablecoin supply are compared; they should agree within about 1%."],
        ],
      },
    ],
  },
  {
    id: "search",
    title: "5 · Searching any asset",
    blocks: [
      { p: "The search bar loads any coin or DeFi protocol straight from CoinGecko and DeFiLlama in your browser, so it needs no account and the figures are unofficial. Results are kept for five minutes, and if a free-tier rate limit is hit the card says so and shows the last copy it has." },
      {
        ul: [
          ["Market cap vs FDV", "Market cap counts only coins already circulating, while fully diluted value (FDV) prices every coin that will ever exist. A low ratio means a large share of supply is still to be released."],
          ["Velocity", "24-hour trading volume divided by market cap shows how much of the asset changed hands in a day. It describes activity, not direction."],
          ["Fees & TVL", "Fees are what users paid an on-chain app or chain, and TVL is the value deposited in it; for a Layer-1 coin such as Solana the card shows the chain's TVL and network fees. A coin with no linked chain or protocol shows Base Layer / Non-Protocol Asset instead of a made-up zero."],
          ["Cached snapshot", "If CoinGecko is rate limited or unreachable, popular assets load from a snapshot saved when the site was last built and are tagged CACHED SNAPSHOT with its date; other assets fall back to CoinPaprika."],
        ],
      },
    ],
  },
];

const COMPOUNDING: GuideSection[] = [
  {
    id: "big-picture",
    title: "1 · The big picture",
    blocks: [
      { p: "This view asks a backward-looking question: if you had put $10,000 into each asset five or ten years ago (the 5Y | 10Y switch) and reinvested every dividend, what would it be worth today, and how much of that is real purchasing power after inflation? Stocks, funds and the crypto coins BTC, ETH and SOL can be mixed. Everything is measured from the past; nothing is projected." },
      { p: "The leaderboard ranks each asset by what the $10,000 became, shown as a multiple (7.59x), an annual rate and a dollar amount, with the CPI hurdle as the baseline row. Prices are split- and dividend-adjusted month-end closes from Yahoo Finance (unofficial and delayed; crypto uses the USD pairs). Inflation is the US CPI and money supply is M2, both from the Federal Reserve's FRED database. " + NO_ADVICE },
    ],
  },
  {
    id: "pipes",
    title: "2 · Reading the chart",
    blocks: [
      {
        ul: [
          ["Wealth lines", "Each line starts at $10,000 and shows what that money became. Nominal dollars are the raw amounts; Real dollars divide by cumulative CPI, so they are in the purchasing power of ten years ago."],
          ["Inflation hurdle", "The dashed amber line is how many dollars today are needed just to match $10,000 of purchasing power ten years ago. A line above it beat inflation."],
          ["M2 line", "Optional: US M2 money supply scaled to $10,000, so you can see which assets outpaced the growth of the money supply."],
          ["Log scale", "A log axis gives equal vertical distance to equal percentage moves, which makes slow and fast compounders comparable."],
        ],
      },
    ],
  },
  {
    id: "gauges",
    title: "3 · The scorecards",
    blocks: [
      {
        ul: [
          ["CAGR", "The steady yearly growth rate that would turn $10,000 into the ending value. Real CAGR is the same after removing inflation."],
          ["Spread vs inflation / S&P 500", "Nominal CAGR minus CPI inflation, and minus the SPY (S&P 500) CAGR over the same window, in percentage points per year."],
          ["Beat inflation by $/yr", "Average real dollars gained per year, in the purchasing power of the starting date."],
          ["Max drawdown", "The largest fall from a month-end peak to a later month-end low in the window. It uses monthly data, so intra-month swings are not captured."],
        ],
      },
    ],
  },
  {
    id: "checks",
    title: "4 · Short histories and data limits",
    blocks: [
      { p: "A stock with under ten years of history (for example a recent IPO) starts at its first month, and the inflation hurdle is rescaled to that same start. Its card says Aligned from YYYY-MM, so its numbers are not comparable one-for-one with a full ten-year line." },
      { p: "The last complete month is used so a half-finished month never counts. Starter tickers load from a build-time snapshot; any other symbol is fetched live and shows Awaiting Data if Yahoo does not answer." },
    ],
  },
];

const INTEL: GuideSection[] = [
  {
    id: "big-picture",
    title: "1 · The big picture",
    blocks: [
      { p: "Every night around 9 PM two scheduled Grok automations scan native X posts only (no news articles) and email a briefing. Each briefing is saved to your own Supabase table, and this tab reads it back, read-only." },
      { p: "The Fox is the regime scout: early cross-system signals. The Hedgehog is the plumbing forensic accountant: balance-sheet and liquidity mechanics. Everything here is unofficial social-media summarisation and is context only. " + NO_ADVICE },
    ],
  },
  {
    id: "pipes",
    title: "2 · Reading a card",
    blocks: [
      {
        ul: [
          ["Raw X Data / Hard Metric", "What the X post actually said or showed, before any interpretation."],
          ["First-Order Mechanism / Balance-Sheet Impact", "The immediate effect, or the double-entry change on the balance sheets involved."],
          ["Second-Order Ripple / Structural Threshold", "Where the effect could spread over the next 30 to 90 days, or the threshold that marks stress."],
          ["Confirm or Invalidate / Leading Horizon", "The later data that would support the read or contradict it, and how soon it should show up."],
          ["@handle pills", "The X accounts the item cites. Each opens that profile in a new tab."],
        ],
      },
    ],
  },
  {
    id: "gauges",
    title: "3 · Filters and status",
    blocks: [
      {
        ul: [
          ["Signal type", "All, The Fox, or The Hedgehog. The row's automation_type column decides which one a digest belongs to."],
          ["Domain pills", "Macro & Fed, Credit & Liquidity, Supply Chain & AI, Crypto & On-Chain, Equities. A signal can sit under more than one."],
          ["SUPABASE LIVE / STALE", "LIVE means the newest digest is under 36 hours old. STALE means tonight's has not arrived, so the last one is shown."],
          ["Awaiting 9 PM Supabase Digest", "No readable rows: the table is empty, access is blocked or the build has no Supabase settings."],
        ],
      },
    ],
  },
  {
    id: "checks",
    title: "4 · Limits and isolation",
    blocks: [
      { p: "These summaries are never used in any gauge score, balance sheet, valuation or chart on the other tabs. Posts can be wrong, selective or out of date, and a headline here is a lead to check against the official data, not a measurement." },
      { p: "The page uses only the public read-only anon key with GET requests, and refreshes on demand with the Refresh button." },
    ],
  },
];

export const GUIDE: Record<GuideView, { title: string; subtitle: string; sections: GuideSection[] }> = {
  macro: { title: "How to read the Macro Weather Radar", subtitle: "US sector money flows, gauges and integrity checks", sections: MACRO },
  compounding: { title: "How to read the $10K Arena", subtitle: "Trailing 5- or 10-year total return vs inflation and M2, stocks and crypto (history only)", sections: COMPOUNDING },
  crypto: { title: "How to read the Crypto Liquidity view", subtitle: "Stablecoins, on-chain fees and sentiment (unofficial data)", sections: CRYPTO },
  intel: { title: "How to read X Intel", subtitle: "The Fox and The Hedgehog: nightly X-only digests (unofficial)", sections: INTEL },
  company: { title: "How to read the Company Micro-Radar", subtitle: "SEC filings: cash flows, engine gauges and valuation", sections: COMPANY },
};

/** Two-sentence ⓘ tooltips: what it measures, and what healthy vs stretched looks like. */
export const TIPS: Record<string, string> = {
  // macro storm gauges (keyed by gauge_id)
  inflation_heat:
    "Measures how fast consumer prices are rising, using CPI and PCE at a yearly and a 3-month pace. Against its own last 10 years, a low percentile means calm prices and a high one (amber or red) means prices are rising unusually fast.",
  debt_service_burden:
    "Measures how much federal interest costs relative to tax receipts and GDP, plus how indebted the domestic non-financial economy is. A low percentile is a light burden versus the past decade; a high one means interest is taking a stretched share.",
  yield_curve_treasury_liquidity_stress:
    "Measures how tight money-market conditions are, from the 10Y−2Y yield gap, Fed balance-sheet change, Treasury cash drain and bank-credit growth. Low means looser than usual over the past decade; high means tighter than usual.",
  speculative_vs_productive_capital:
    "Shows whether money goes into productive investment (buildings, equipment, software) or into payouts and leverage, with no single score. Read each bar against its own history: for example the 99th percentile means near the highest in the last decade.",
  // crypto view
  crypto_total_market_cap:
    "Measures the combined value of all listed crypto assets at the latest quote. It is unofficial market data, so read it as a size reference rather than a verified figure.",
  crypto_stablecoin_supply:
    "Measures dollar-pegged tokens in circulation and how much that supply changed over 7 and 30 days. Growth means more dollars are held inside crypto; shrinkage means dollars are leaving.",
  crypto_protocol_fees:
    "Measures what users paid on-chain apps over the last 30 days, scaled to a year. Higher means more paid usage; a negative momentum figure means fees are running below the prior 30 days.",
  crypto_fear_greed:
    "Shows a 0–100 sentiment index where low is fear and high is greed. The 30-day average shows whether today's reading is unusual versus the recent mood.",
  crypto_liquidity_sentiment:
    "Places stablecoin growth, fee momentum and Fear & Greed against their own last 180 days as one percentile. Low means weaker than its recent range and high means stronger; the history is short, so it is a recent-range reading.",
  crypto_xray_mcap:
    "Measures the value of every coin currently circulating at the latest CoinGecko price, with its rank and 24-hour and 7-day change. It is unofficial market data, so read it as a size reference.",
  crypto_xray_fdv:
    "Compares market cap with fully diluted value, which prices all coins that will ever exist. A ratio near 100% means little supply is left to release; a low ratio means a large share of coins is still to enter circulation.",
  crypto_xray_velocity:
    "Divides 24-hour trading volume by market cap to show how much of the asset changed hands in a day. A higher share means busier trading relative to size; RSI-14 beside it is a descriptive momentum reading from daily closes.",
  crypto_xray_fees:
    "Shows what users paid an on-chain app or chain over the last 30 days scaled to a year, and the value locked in it; for a Layer-1 coin it adds fees as a percent of the coin's market cap. Assets with no DeFiLlama chain or protocol show Base Layer / Non-Protocol Asset, and missing data stays Awaiting Data.",
  insider_form4:
    "Shows what insiders paid or received for their own shares in open-market purchases and sales on SEC Form 4, next to how much stock-based pay dilutes free cash flow. Buying with personal cash and selling are both normal; foreign 20-F filers are exempt and show that instead of zeros.",
  credit_regime:
    "Shows the 10-year Treasury yield and the US high-yield credit spread (FRED), the extra yield markets demand from riskier companies. A low spread means refinancing costs less; a high one means credit markets are stressed.",
  adr_ratio:
    "Shows how many ordinary shares one US-listed ADR represents, found by comparing price × SEC share count with the quoted market cap. The share count is divided by that bundle so market cap and enterprise value describe the whole company once.",
  comp_hurdle:
    "Shows the dollars needed today to match $10,000 of purchasing power from the start of the window, using the CPI. A stock ending above this amount kept up with inflation; below it lost purchasing power.",
  comp_real_cagr:
    "Shows the yearly growth rate after removing inflation, from total-return prices deflated by the CPI. A positive figure means purchasing power grew; a negative one means it shrank.",
  comp_drawdown:
    "Measures the largest fall from a month-end peak to a later month-end low over the window. Deeper readings mean a rougher path to the same ending value; monthly data can understate intra-month swings.",
  // company engine gauges (keyed by gauge id)
  liquidity:
    "Measures whether short-term assets cover bills due within a year (the current ratio). Above about 1× they do; a marker near the company's own low end is tighter than it has usually been.",
  debt_service:
    "Measures how many times operating income covers interest costs. Higher is a bigger cushion; a marker near the company's own low end means the cushion is thinner than usual.",
  capital_allocation:
    "Shows what share of operating cash flow is returned to shareholders through dividends and buybacks. It is neither good nor bad on its own; the marker only shows whether payouts are high or low versus the company's own history.",
  earnings_quality:
    "Compares operating cash flow with reported net income. Above 1× means profit is backed by real cash; staying below 1× means profit is running ahead of cash.",
  leverage:
    "Measures debt as years of operating cash flow needed to repay it. Lower is lighter; a marker near the company's own high end means debt is heavy relative to the cash it generates.",
  // company valuation cards
  fcf_ev:
    "Measures the cash a business generates in a year (operating cash flow − capex) as a percent of the price of the whole business (EV). Above its 5Y average and the 10Y Treasury tick means more cash per dollar of price than usual and than a risk-free bond; below both means the price asks for more than today's cash delivers.",
  oe_ev:
    "Same idea as FCF / EV but after subtracting stock-based pay, so it shows the cash left for outside owners. A wide gap between this and FCF / EV means a large part of the cash flow is absorbed by employee share issuance.",
  roic:
    "Measures after-tax operating profit as a percent of the money invested in the business (equity + debt − cash). Under 8% is thin, 8–15% solid and over 15% strong, using reference bands set by the radar owner rather than data.",
};
