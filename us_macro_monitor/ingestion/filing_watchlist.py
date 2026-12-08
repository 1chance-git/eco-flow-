"""Companies whose latest 10-K / 20-F is parsed ahead of time for the public site (BLOCK MICRO-09).

CORE is always built (it is also the Company quick-select archetypes plus the AI / semis names). BROAD adds the large caps people actually search:
the S&P 100, the next tier of US large caps by sector, and the biggest foreign filers that file a 20-F. Foreign 40-F filers (Canadian banks, Shopify ...)
are left out on purpose: a 40-F is an exhibit wrapper with no Item 1 / MD&A to read. Add a ticker here and the next deploy picks it up; the weekly
refresh only re-parses a company when its newest annual report changes.
"""
from __future__ import annotations

CORE = ["MSFT", "XOM", "ASML", "TSM", "NVDA", "AMD", "META", "AVGO"]

_BROAD = """
AAPL GOOGL GOOG AMZN TSLA ORCL ADBE CRM INTC QCOM TXN CSCO IBM NFLX INTU AMAT MU LRCX KLAC ADI SNPS CDNS NOW PANW CRWD SNOW PLTR UBER ABNB DELL HPQ HPE ANET
MRVL NXPI MCHP ON WDC STX SMCI MSI ADSK WDAY FTNT DDOG ZS TEAM NET MDB TTD  TTWO ROP ACN CTSH
DIS CMCSA T VZ TMUS CHTR  SPOT LYV
WMT COST HD LOW TGT NKE SBUX MCD KO PEP PG PM MO MDLZ CL KMB GIS KHC HSY EL TJX ROST DG DLTR BKNG MAR HLT YUM CMG LULU ORLY AZO F GM EBAY ETSY
JPM BAC WFC C GS MS BLK SCHW AXP V MA PYPL COF USB PNC TFC  AIG MET PRU CB TRV ALL PGR  AON SPGI MCO ICE CME BRK-B COIN HOOD SOFI
UNH JNJ LLY PFE MRK ABBV ABT TMO DHR BMY AMGN GILD CVS CI ELV HUM MDT SYK BSX ISRG REGN VRTX ZTS MRNA BIIB HCA EW GEHC IQV
CAT DE BA LMT RTX NOC GD GE HON UPS FDX UNP CSX NSC MMM EMR ETN ITW PH WM RSG LUV DAL UAL AAL
CVX COP EOG SLB OXY PSX MPC VLO KMI WMB OKE NEE DUK SO D AEP EXC SRE LIN SHW APD ECL FCX NEM DOW DD NUE
PLD AMT EQIX CCI PSA O SPG WELL
NVO TM SONY SHEL BP AZN NVS UL HSBC BABA PDD JD BIDU NIO INFY SAP TTE DEO RIO BHP SNY GSK BTI STLA
""".split()

_MORE = """
TER KEYS FICO PTC TYL GDDY CPRT PAYX ADP FIS GPN CPAY MSCI NDAQ CBOE TROW BEN IVZ STT NTRS ALLY SYF
RF KEY FITB HBAN MTB CFG MSTR A ALGN BAX BDX COO DXCM IDXX LH MTD PODD RMD RVTY STE TFX UHS
VTRS WAT WST ZBH CNC MOH LVS WYNN MGM RCL CCL NCLH EXPE DPZ DRI KMX BBY ULTA TSCO GPC POOL DHI
LEN NVR PHM HAS CMI PCAR PWR FAST GWW URI XYL AME ROK OTIS CARR JCI TT LHX TXT HII ODFL JBHT
CHRW EXPD VRSK EFX CTAS AXON TDG HWM HAL BKR DVN FANG EQT TRGP LNG APA PEG ED XEL WEC ES EIX
PCG ETR FE AEE DTE CMS CNP PPL MLM VMC CTVA ALB MOS CF IFF PPG STLD PKG IP BALL AMCR DLR
VICI EXR ARE VTR IRM SBAC WY STZ KDP MNST SYY KR ADM TSN CAG HRL CLX CHD
""".split()


def _unique(*groups: list[str]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for g in groups:
        for t in g:
            if t not in seen:
                seen.add(t)
                out.append(t)
    return out


BROAD = _unique(CORE, _BROAD, _MORE)         # CORE first so the build time budget always reaches them
