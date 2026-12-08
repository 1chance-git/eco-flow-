"""BLOCK MICRO-06: 10-K / 20-F qualitative engine. HTML excerpts below reproduce the structure of the real MSFT and XOM 10-Ks and the TSM and ASML
20-Fs (contents tables, page headers, hard-wrapped lines, Item-less annual report). Their sentences are copied from those filings. No network."""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from us_macro_monitor.api import company
from us_macro_monitor.api.app import app
from us_macro_monitor.ingestion import sec_filing_sections as S
from us_macro_monitor.ingestion.sec_client import SecError


# ---- tiny HTML builders -----------------------------------------------------------------------------------------------------------
def p(t: str) -> str: return f"<div>{t}</div>"
def h(t: str) -> str: return f"<div><b>{t}</b></div>"          # an emphasised (bold) line: a heading
def lead(a: str, rest: str) -> str: return f"<div><b>{a}</b> {rest}</div>"
def row(*cells: str) -> str: return "<tr>" + "".join(f"<td>{c}</td>" for c in cells) + "</tr>"
def table(*rows: str) -> str: return "<table>" + "".join(rows) + "</table>"
def doc(*parts: str) -> str: return "<html><body><ix:header><div>HIDDEN XBRL CONTEXT</div></ix:header>" + "".join(parts) + "</body></html>"


def blocks_of(html: str) -> list[S.Block]:
    return S.clean_blocks(S.html_to_blocks(html))


def meta(ticker: str, form: str, name: str, index: dict | None = None) -> S.Meta:
    return S.Meta(ticker, 1, name, form, "2026-07-29" if form == "10-K" else "2026-04-16", "https://www.sec.gov/Archives/edgar/data/1/0000000000/x.htm", index or {})


# ---- MSFT-like 10-K ---------------------------------------------------------------------------------------------------------------
MSFT = doc(
    p("PART I"),
    table(row("Item 1.", "Business", "3"), row("Item 1A.", "Risk Factors", "14"), row("Item 7.", "Management’s Discussion and Analysis of Financial Condition and Results of Operations", "34"),
          row("Item 8.", "Financial Statements and Supplementary Data", "50")),
    h("ITEM 1. BUSINESS"), h("GENERAL"),
    p("Microsoft is a technology company committed to making digital technology and artificial intelligence available broadly and doing so responsibly. Our mission is to empower every person and every organization on the planet to achieve more."),
    p("We operate our business and report our financial performance using three segments: Productivity and Business Processes, Intelligent Cloud, and More Personal Computing."),
    p("We offer an array of services, including cloud-based solutions that provide customers with AI, software, services, platforms, and content, and we provide solution support and consulting services."),
    p("Our products include operating systems, server applications, business solution applications, software development tools, desktop and server management tools, and video games."),
    p("3"), p("PART I"), p("Item 1"),
    h("Competition"),
    p("Competitors to Office include software and global application vendors, web-based and mobile application companies, AI-first application companies, as well as local application developers. We compete by providing secure, integrated industry-specific, and easy-to-use productivity and collaboration tools and services."),
    p("Windows faces competition from various software products and from alternative platforms and devices. Microsoft Defender for Endpoint competes with endpoint security solution providers."),
    h("ITEM 1A. RISK FACTORS"),
    p("Our operations and financial results are subject to various risks and uncertainties, including those described below, that could adversely affect our business, operations, financial condition, results of operations, and stock price. " * 3),
    h("STRATEGIC AND COMPETITIVE RISKS"),
    h("We face intense competition across all markets for our products and services, which could adversely affect our results of operations."),
    p("Our competitors range in size from diversified global companies with significant research and development resources to small, specialized firms who may be more effective in deploying technical, marketing, and financial resources. " * 3),
    h("Our stock price may be volatile and could decline for reasons outside our control and could result in losses for investors."),
    p("The market price of our common stock has fluctuated significantly in the past and may continue to fluctuate. " * 3),
    h("We make significant investments in products and services that may not achieve expected returns."),
    p("We will continue to make significant investments in research, development, and marketing for existing products, services, and technologies. " * 3),
    h("ITEM 1B. UNRESOLVED STAFF COMMENTS"), p("None."),
    h("ITEM 3. LEGAL PROCEEDINGS"), p("Refer to Note 14 – Contingencies of the Notes to Financial Statements for information regarding legal proceedings in which we are involved and other contingencies."),
    h("ITEM 7. MANAGEMENT’S DISCUSSION AND ANALYSIS OF FINANCIAL CONDITION AND RESULTS OF OPERATIONS"),
    p("The following Management’s Discussion and Analysis of Financial Condition and Results of Operations is intended to help the reader understand the results of operations and financial condition of Microsoft Corporation. " * 6),
    h("OVERVIEW"),
    p("Revenue increased $50.1 billion or 18% driven by growth in Microsoft Cloud. Gross margin increased $31.6 billion or 16% with growth across each of our segments."),
    p("Microsoft Cloud gross margin percentage decreased to 66% driven by continued investments in AI infrastructure and growing AI product usage, offset in part by efficiency gains in Azure and Microsoft 365 Commercial cloud."),
    p("Operating income increased $26.7 billion or 21% driven by growth in Productivity and Business Processes and Intelligent Cloud. Cash used for additions to property and equipment was $88.2 billion, and we expect capital expenditures to continue to increase."),
    p("We repurchased 40 million shares of common stock for $17.0 billion and our quarterly dividend per share increased 10%. " * 3),
    h("ITEM 8. FINANCIAL STATEMENTS AND SUPPLEMENTARY DATA"),
    h("NOTE 10 — DEBT"),
    p("The components of long-term debt were as follows:"),
    table(row("(In millions, issuance by calendar year)", "Maturities(calendar year)", "Stated InterestRate", "June 30,2026"),
          row("2009 issuance of $3.8 billion", "2039", "5.20%", "520"), row("2010 issuance of $4.8 billion", "2040", "4.50%", "486"), row("2011 issuance of $2.3 billion", "2041", "5.30%", "718")),
    p("The following table outlines maturities of our long-term debt, including the current portion, as of June 30, 2026:"),
    table(row("(In millions)"), row("Year Ending June 30,"), row("2027", "9,250"), row("2028", "0"), row("2029", "2,001"), row("2030", "0"), row("2031", "500"), row("Thereafter", "34,385"), row("Total", "46,136")),
    h("NOTE 11 — INCOME TAXES"),
    p("Our effective tax rate for fiscal years 2026 and 2025 was 19% and 18%, respectively. The effective tax rate was lower than the U.S. federal statutory rate primarily due to earnings taxed at lower rates in foreign jurisdictions."),
    h("NOTE 13 — LEASES"),
    p("The following table outlines maturities of our lease liabilities as of June 30, 2026:"),
    table(row("(In millions)"), row("Year Ending June 30,", "Operating Leases", "Finance Leases"), row("2027", "6,082", "7,121"), row("2028", "4,334", "7,294"), row("2029", "3,146", "6,668"),
          row("Thereafter", "6,216", "55,490"), row("Total lease payments", "24,706", "89,686")),
    h("NOTE 14 — CONTINGENCIES"),
    p("In 2018, the Irish Data Protection Commission began investigating a complaint against LinkedIn as to whether LinkedIn’s targeted advertising practices violated the recently implemented European privacy law."),
    h("NOTE 18 — SEGMENT INFORMATION AND GEOGRAPHIC DATA"),
    p("Segment revenue, cost of revenue, operating expenses, and operating income were as follows during the periods presented:"),
    table(row("(In millions)"), row("Year Ended June 30,", "2026", "2025", "2024"), row("Productivity and Business Processes"), row("Revenue", "139,996", "120,810", "106,820"),
          row("Cost of revenue", "25,017", "22,422", "19,611"), row("Operating income", "83,879", "69,773", "59,661"), row("Intelligent Cloud"), row("Revenue", "137,791", "106,265", "87,464"),
          row("Operating income", "56,972", "44,589", "37,813")),
    h("ITEM 9. CHANGES IN AND DISAGREEMENTS WITH ACCOUNTANTS ON ACCOUNTING AND FINANCIAL DISCLOSURE"), p("None."),
)


def test_html_to_blocks_drops_hidden_xbrl_and_keeps_table_rows():
    bl = blocks_of(MSFT)
    assert not any("HIDDEN XBRL" in b.text for b in bl)
    assert any(b.kind == "row" and b.text == "2027 | 9,250" for b in bl)
    assert not any(b.text in ("3", "PART I", "Item 1") for b in bl)               # page numbers and running headers are removed


def test_item_split_ignores_contents_table_and_finds_real_sections():
    bl = blocks_of(MSFT)
    items = S.split_items(bl)
    assert {"1", "1A", "1B", "3", "7", "8", "9"} <= set(items)
    assert items["1"].size(bl) > 600 and "segments" in " ".join(b.text for b in bl[items["1"].lo:items["1"].hi])
    assert "Competitors to Office" in " ".join(b.text for b in bl[items["1"].lo:items["1"].hi])
    assert not any(" | " in b.text and b.kind == "row" and "Business | 3" in b.text for b in bl[items["1"].lo:items["1"].hi])


def test_msft_business_cites_item_1_and_leads_with_segments():
    bl = blocks_of(MSFT)
    r = S.extract_business(bl, S.split_items(bl)["1"], meta("MSFT", "10-K", "Microsoft Corp"), "Item 1")
    assert r["status"] == "ok"
    first = r["bullets"][0]
    assert first["label"] == "Segments" and first["text"].startswith("We operate our business and report") and "Intelligent Cloud" in first["text"]
    assert first["cite"] == {"form": "10-K", "filed": "2026-07-29", "section": "Item 1"}
    assert all(b["text"] in " ".join(x.text for x in bl) for b in r["bullets"])      # verbatim: every bullet is a substring of the filing


def test_msft_competition_without_names_is_reported_honestly_not_invented():
    bl = blocks_of(MSFT)
    m = meta("MSFT", "10-K", "Microsoft Corp", {"alphabet": "GOOGL", "apple": "AAPL", "microsoft": "MSFT"})
    r = S.extract_competitors(bl, S.split_items(bl)["1"], m, "Item 1")
    assert r["status"] == "none" and r["items"] == [] and r["label"].startswith("No named competitors")
    assert r["note"].startswith("Competitors to Office include software") and r["cite"]["section"] == "Item 1 — Competition"


def test_msft_mdna_drivers_are_verbatim_scored_and_cited():
    bl = blocks_of(MSFT)
    r = S.extract_mdna(bl, S.split_items(bl)["7"], meta("MSFT", "10-K", "Microsoft Corp"), "Item 7 MD&A")
    assert r["status"] == "ok"
    by = {}
    for b in r["bullets"]:
        by.setdefault(b["label"], []).append(b["text"])
    assert by["Revenue drivers"][0].startswith("Revenue increased $50.1 billion or 18% driven by growth in Microsoft Cloud")
    assert any("gross margin percentage decreased to 66%" in t for t in by["Margin drivers"])
    assert any("additions to property and equipment" in t for t in by["CapEx & R&D priorities"])
    assert all(b["cite"]["section"] == "Item 7 MD&A" for b in r["bullets"])


def test_msft_footnotes_debt_maturity_schedule_not_the_issuance_table():
    bl = blocks_of(MSFT)
    f = S.extract_footnotes(bl, S.split_items(bl), meta("MSFT", "10-K", "Microsoft Corp"), "10-K")
    debt = f["debt"]
    assert debt["status"] == "ok" and debt["unit"] == "in millions" and debt["cite"]["section"] == "Note 10 — Debt"
    assert [r["label"] for r in debt["rows"]] == ["2027", "2028", "2029", "2030", "2031", "Thereafter", "Total"]
    assert debt["rows"][0]["values"] == ["9,250"] and debt["rows"][-1]["values"] == ["46,136"]     # not the "2009 issuance of $3.8 billion" rows
    leases = f["leases"]
    assert leases["status"] == "ok" and leases["cite"]["section"] == "Note 13 — Leases" and leases["columns"][1:] == ["Operating Leases", "Finance Leases"]
    assert leases["rows"][0]["values"] == ["6,082", "7,121"]
    assert f["tax"]["bullets"][0]["text"].startswith("Our effective tax rate for fiscal years 2026 and 2025 was 19% and 18%")
    assert "Irish Data Protection Commission" in f["contingencies"]["bullets"][0]["text"] and f["contingencies"]["bullets"][0]["cite"]["section"] == "Note 14 — Contingencies"
    seg = f["segments"]
    assert seg["status"] == "ok" and seg["rows"][0]["label"] == "Productivity and Business Processes — Revenue" and seg["rows"][0]["values"] == ["139,996", "120,810", "106,820"]
    assert f["commitments"]["status"] == "awaiting" and f["commitments"]["label"] == S.AWAITING


def test_msft_risks_skip_boilerplate_and_carry_category():
    bl = blocks_of(MSFT)
    r = S.extract_risks(bl, S.split_items(bl)["1A"], meta("MSFT", "10-K", "Microsoft Corp"), "Item 1A")
    texts = [b["text"] for b in r["bullets"]]
    assert texts[0].startswith("We face intense competition across all markets") and r["bullets"][0]["label"] == "Strategic And Competitive Risks"
    assert not any("stock price may be volatile" in t.lower() for t in texts)                    # generic stock-price boilerplate is skipped
    assert any(t.startswith("We make significant investments") for t in texts)
    assert r["bullets"][0]["support"].startswith("Our competitors range in size") and r["bullets"][0]["cite"]["section"] == "Item 1A"


# ---- XOM-like 10-K: pointer Items, Financial Section, lead-in risk factors ---------------------------------------------------------------
XOM = doc(
    p("ITEM 1. BUSINESS"),
    p("Exxon Mobil Corporation was incorporated in the State of New Jersey in 1882. Our principal business involves exploration for, and production of, crude oil and natural gas; manufacture, trade, transport and sale of crude oil, natural gas, petroleum products, petrochemicals, and a wide variety of specialty products. " * 2),
    p("The energy and petrochemical industries are highly competitive, both within the industries and also with other industries in supplying the energy, fuel, and chemical needs of industrial and individual consumers. Certain industry participants, including ExxonMobil, are vertically integrated."),
    p("Operating data and industry segment information for the Corporation are contained in the Financial Section of this report under the following: Management's Discussion and Analysis of Financial Condition and Results of Operations: Business Results and Note 3."),
    p("ITEM 1A. RISK FACTORS"),
    p("ExxonMobil’s financial and operating results are subject to a variety of risks inherent in the global oil, gas, and petrochemical businesses and the pursuit of lower-emission energy solutions. " * 4),
    h("Supply and Demand"),
    lead("Economic conditions.", "The demand for energy and petrochemicals is generally linked closely with broad-based economic activities and levels of prosperity. " * 3),
    lead("Other demand-related factors.", "Other factors that may affect the demand for oil, gas, petrochemicals or our other products, and therefore our results, include technological advances. " * 3),
    h("Government and Political Factors"),
    lead("Access limitations.", "A number of countries limit access to their oil and gas resources, including by restricting leasing, licensing, or permitting activities directly or indirectly. " * 3),
    p("ITEM 7. MANAGEMENT'S DISCUSSION AND ANALYSIS OF FINANCIAL CONDITION AND RESULTS OF OPERATIONS"),
    p("Reference is made to the section entitled “Management’s Discussion and Analysis of Financial Condition and Results of Operations” in the Financial Section of this report."),
    p("ITEM 7A. QUANTITATIVE AND QUALITATIVE DISCLOSURES ABOUT MARKET RISK"), p("Reference is made to the section entitled Market Risks in the Financial Section of this report."),
    h("FINANCIAL SECTION"),
    h("MANAGEMENT’S DISCUSSION AND ANALYSIS OF FINANCIAL CONDITION AND RESULTS OF OPERATIONS"),
    p("Price – Lower realizations decreased earnings by $6.1 billion, primarily driven by lower crude prices as record demand was more than offset by increased industry supply. " * 4),
    p("Advantaged Volume Growth – Increased earnings by $1.9 billion, mainly driven by record production in Permian and Guyana. " * 4),
    p("Cash Capex in 2025 was $29.0 billion, including $2.6 billion of acquisitions, reflecting the Corporation’s continued active investment program. " * 3),
    p("During 2025, the Corporation continued its share repurchase program, including the purchase of 180.1 million shares at a book value of $20 billion in 2025. " * 3),
    h("REPORT OF INDEPENDENT REGISTERED PUBLIC ACCOUNTING FIRM"),
    h("Note 13. Leases"),
    table(row("Maturity Analysis of Lease Liabilities(millions of dollars)", "Operating Leases", "Finance Leases"), row("2026", "2,189", "362"), row("2027", "1,609", "351"), row("2028", "1,042", "348"),
          row("2031 and beyond", "2,237", "3,128"), row("Total lease payments", "7,981", "4,865")),
    p("The effective tax rate, which is calculated based on consolidated company income taxes and ExxonMobil’s share of equity company income taxes, was 31 percent."),
)


def test_xom_pointer_item_7_falls_back_to_the_named_financial_section():
    bl = blocks_of(XOM)
    items = S.split_items(bl)
    assert items["7"].size(bl) < 400                                                   # Item 7 itself only points to the Financial Section
    alt = S.find_named_mdna(bl)
    assert alt is not None and alt.size(bl) > 1500
    r = S.extract_mdna(bl, items["7"], meta("XOM", "10-K", "Exxon Mobil Corp"), "Item 7 MD&A", alt)
    assert r["status"] == "ok" and any(b["label"] == "Margin drivers" and "Lower realizations decreased earnings by $6.1 billion" in b["text"] for b in r["bullets"])
    assert any(b["label"] == "CapEx & R&D priorities" and b["text"].startswith("Cash Capex in 2025 was $29.0 billion") for b in r["bullets"])


def test_xom_inline_competition_passage_and_lead_in_risks_and_lease_table():
    bl = blocks_of(XOM)
    items = S.split_items(bl)
    m = meta("XOM", "10-K", "Exxon Mobil Corp")
    comp = S.extract_competitors(bl, items["1"], m, "Item 1")
    assert comp["status"] == "none" and comp["cite"]["section"] == "Item 1 — business description (competition passages)"
    risks = S.extract_risks(bl, items["1A"], m, "Item 1A")
    texts = [b["text"] for b in risks["bullets"]]
    assert texts[0].startswith("Economic conditions — The demand for energy") and risks["bullets"][0]["label"] == "Supply and Demand"
    assert not any(t.startswith("Other demand-related") for t in texts) and any(t.startswith("Access limitations —") for t in texts)
    foot = S.extract_footnotes(bl, items, m, "10-K")
    assert foot["leases"]["status"] == "ok" and foot["leases"]["rows"][0]["raw"] == "2026 | 2,189 | 362" and foot["leases"]["cite"]["section"] == "Note 13. Leases"
    assert foot["debt"]["status"] == "awaiting" and foot["debt"]["label"] == S.AWAITING
    assert "31 percent" in foot["tax"]["bullets"][0]["text"]


# ---- TSM-like 20-F: hard-wrapped lines, "ITEM 4.INFORMATION", Item 3.D, contractual obligations ----------------------------------------
TSM = doc(
    table(row("ITEM 3.", "KEY INFORMATION", "3"), row("ITEM 4.", "INFORMATION ON THE COMPANY", "14"), row("ITEM 5.", "OPERATING AND FINANCIAL REVIEWS AND PROSPECTS", "26")),
    h("ITEM 3.KEY INFORMATION"), h("Capitalization and Indebtedness"), p("Not applicable."),
    h("Risk Factors"),
    p("We wish to caution readers that the following important factors, and those important factors described in other"), p("reports submitted to, or filed with, the U.S. Securities and Exchange Commission, among other factors, could"),
    p("affect our actual results and could cause our actual results to differ materially from those expressed in any forward-looking statements."),
    h("Risks Relating to Our Business"),
    h("Any global systemic political, economic and financial crisis (as well as the indirect effects flowing therefrom) could"), h("negatively affect our business, results of operations, and financial condition."),
    p("In recent times, several major systemic political, economic and financial crises negatively affected global business,"), p("banking and financial sectors, including the semiconductor industry and markets. " * 8),
    h("Decreases in demand and average selling prices for products that contain semiconductors may adversely affect demand for our products and may result in a decrease in our revenue and earnings."),
    p("A vast majority of our revenue is derived from customers who use our products in HPC, smartphone, IoT, automotive and digital consumer electronics applications. " * 4),
    h("ITEM 4.INFORMATION ON THE COMPANY"),
    h("Business Overview of the Company"),
    p("As a foundry, we manufacture semiconductors using our manufacturing processes for our customers based on proprietary integrated circuit designs provided by them. " * 4),
    p("We manufacture semiconductors on silicon wafers based on proprietary circuitry designs provided by our customers. " * 4),
    h("Competition"),
    p("We compete internationally and domestically with other foundry service providers, as well as with a number of"), p("integrated device manufacturers. We compete primarily on process technologies, manufacturing excellence, customer trust"),
    p("and service quality, such as earlier technology readiness, better quality, faster yield improvement and shorter cycle time."),
    h("Equipment"), p("We own most of our equipment. " * 10),
    h("ITEM 4A.UNRESOLVED STAFF COMMENTS"), p("None."),
    h("ITEM 5.OPERATING AND FINANCIAL REVIEWS AND PROSPECTS"),
    p("Our net revenue in 2025 increased by 31.6% from 2024, which was mainly attributed to an increase in ASP due to a higher proportion of advanced technology revenue and an increase in wafer shipments. " * 4),
    p("In 2025, our gross margin increased to 59.9% of net revenue from 56.1% in 2024, mainly attributable to higher capacity utilization and cost improvement. " * 4),
    p("Our capital expenditures for 2026 are expected to be between US$52 billion and US$56 billion, which, depending on market conditions, may be adjusted later. " * 2),
    h("Cash Requirements"),
    p("The following table sets forth information on our material contractually obligated payments for the periods indicated as of December 31, 2025:"),
    table(row("Payments Due by Period"), row("Contractual Obligations", "Total", "Less than1 Year", "1-3 Years", "3-5 Years", "More than 5 Years"), row("(in NT$ millions)"),
          row("Long-Term Debt(1)", "1,229,859", "156,822", "321,847", "238,883", "512,307"), row("Capital Leases(2)", "39,470", "4,381", "6,574", "5,805", "22,710"),
          row("Capital Purchase or Other Purchase Obligations(4)", "1,534,575", "1,220,393", "314,181"), row("Total Contractual Cash Obligations", "2,993,762", "1,528,155")),
    h("Taxation"), p("The corporate income tax rate in R.O.C. is 20%. The R.O.C. Controlled Foreign Company rules enacted in 2016 have been implemented since January 1, 2023."),
    h("ITEM 6.DIRECTORS, SENIOR MANAGEMENT AND EMPLOYEES"), p("Directors are listed here."),
)


def test_tsm_20f_items_without_space_and_item_labels_and_wrapped_lines_joined():
    bl = blocks_of(TSM)
    items = S.split_items(bl)
    assert {"3", "4", "4A", "5", "6"} <= set(items)
    out = S.extract_all(bl, meta("TSM", "20-F", "Taiwan Semiconductor Manufacturing Co Ltd"))
    assert out["business"]["bullets"][0]["cite"] == {"form": "20-F", "filed": "2026-04-16", "section": "Item 4"}
    assert out["mdna"]["bullets"][0]["cite"]["section"] == "Item 5 Operating and Financial Review"
    risks = out["risks"]
    assert risks["bullets"][0]["text"].startswith("Any global systemic political, economic and financial crisis") and "negatively affect our business, results of operations, and financial condition." in risks["bullets"][0]["text"]
    assert risks["bullets"][0]["cite"]["section"] == "Item 3.D"
    comp = out["competitors"]
    assert comp["status"] == "none" and comp["note"].startswith("We compete internationally and domestically with other foundry service providers, as well as with a number of integrated device manufacturers.")
    assert comp["cite"]["section"] == "Item 4 — Competition"


def test_tsm_contractual_obligations_feed_debt_leases_and_commitments_by_period():
    bl = blocks_of(TSM)
    f = S.extract_footnotes(bl, S.split_items(bl), meta("TSM", "20-F", "TSMC"), "20-F")
    assert f["debt"]["status"] == "ok" and f["debt"]["unit"] == "in nt$ millions" and f["debt"]["rows"][0]["label"].startswith("Long-Term Debt")
    assert f["debt"]["columns"] == ["Contractual Obligations", "Total", "Less than1 Year", "1-3 Years", "3-5 Years", "More than 5 Years"]
    assert f["debt"]["rows"][0]["values"][:2] == ["1,229,859", "156,822"] and f["leases"]["rows"][0]["label"].startswith("Capital Leases")
    assert f["commitments"]["rows"][0]["label"].startswith("Capital Purchase or Other Purchase Obligations")
    assert f["tax"]["bullets"][0]["text"] == "The corporate income tax rate in R.O.C. is 20%."


# ---- ASML-like 20-F: an integrated annual report with NO Item headings -----------------------------------------------------------------
ASML = doc(
    table(row("1. Strategic report")), table(row("66", "Risk factors")),
    p("STRATEGIC REPORT | CORPORATE GOVERNANCE | SUSTAINABILITY | FINANCIALS | ASML Annual Report 2025 | 5"),
    h("Our marketplace"),
    p("The semiconductor market can be broadly divided into two segments based on the types of chips they produce: the Logic market and the Memory market. " * 6),
    h("Financial performance"),
    p("Total net sales rose by €4.4 billion, or 15.6%, reflecting an increase in net system sales of 12.4%, and an increase in net service and field option sales of 26.2%. " * 5),
    p("Our gross profit and gross margin increased in 2025 compared to 2024, mainly driven by a favorable NXE product mix and higher net service and field option sales and margins. " * 5),
    h("Risk factors"),
    p("The risk factors outlined in this section are categorized into the following types: Strategic, Operations, Finance and reporting, Compliance, and Other. " * 4),
    table(row("We face intense competition", "The semiconductor industry can be cyclical, and we may be adversely affected by any downturn"),
          row("We derive most of our revenues from the sale of a relatively small number of products", "Failure to adequately protect intellectual property could harm our business"),
          row("Defending against intellectual property claims brought by others could harm our business", "We are exposed to economic, geopolitical and other developments in our international operations")),
    p("The semiconductor industry has historically been cyclical. As a supplier to the global semiconductor industry, we are subject to its business cycles. " * 8),
    h("Information security"),
    h("Notes to the Consolidated financial statements"),
    p("The following table presents the maturities of our debt as of December 31, 2025:"),
    table(row("(€, in millions)"), row("2026", "1,694.8"), row("2027", "751.8"), row("2028", "1.8"), row("2029", "751.8"), row("Thereafter", "507.3"), row("Total debt maturities", "4,459.3")),
)


def test_asml_without_item_headings_uses_named_sections_and_reports_missing_ones():
    bl = blocks_of(ASML)
    assert S.split_items(bl) == {}
    out = S.extract_all(bl, meta("ASML", "20-F", "ASML Holding N.V."))
    assert out["business"]["status"] == "ok" and out["business"]["bullets"][0]["cite"]["section"] == "Strategic report — business"
    assert out["mdna"]["status"] == "ok" and out["mdna"]["bullets"][0]["cite"]["section"] == "Strategic report — financial performance"
    assert out["risks"]["bullets"][0]["text"] == "The semiconductor industry can be cyclical, and we may be adversely affected by any downturn"
    assert out["risks"]["status"] == "ok" and all(b["cite"]["section"] == "Risk factors" for b in out["risks"]["bullets"]) and len(out["risks"]["bullets"]) == 4
    assert out["footnotes"]["debt"]["rows"][0]["raw"] == "2026 | 1,694.8" and out["footnotes"]["debt"]["unit"] == "in millions"
    assert out["competitors"]["status"] == "awaiting" and out["competitors"]["label"] == "Awaiting Filing Section"     # ASML's report has no competition passage: nothing is invented
    for sec in (out["footnotes"]["leases"], out["footnotes"]["segments"], out["footnotes"]["commitments"]):
        assert sec == {"status": "awaiting", "label": S.AWAITING, "reason": sec["reason"]}


def test_missing_sections_report_awaiting_filing_section_everywhere():
    bl = blocks_of(doc(p("This document has no recognisable annual-report structure at all."), p("It is only a couple of sentences long.")))
    out = S.extract_all(bl, meta("ZZZ", "10-K", "Zzz Corp"))
    for k in ("business", "competitors", "mdna", "risks"):
        assert out[k]["status"] == "awaiting" and out[k]["label"] == "Awaiting Filing Section", k
    assert out["footnotes"]["status"] == "awaiting" and out["footnotes"]["label"] == "Awaiting Filing Section"
    assert out["footnotes"]["debt"]["label"] == "Awaiting Filing Section" and out["footnotes"]["segments"]["status"] == "awaiting"


# ---- named competitors ------------------------------------------------------------------------------------------------------------
NVDA_COMPETITION = (
    "Our current competitors include: suppliers and licensors of hardware and software for discrete and integrated GPUs, custom chips and other accelerated computing solutions, "
    "including solutions offered for AI, such as Advanced Micro Devices, Inc., Huawei Technologies Co., Ltd., and Intel Corporation; large cloud services companies with internal "
    "teams designing hardware and software that incorporate accelerated or AI computing functionality as part of their internal solutions or platforms, such as Alibaba Group, "
    "Alphabet Inc., Amazon, Baidu, Meta, and Microsoft; and suppliers of hardware and software for SoC products that are used in servers, such as Ambarella and Marvell Technology."
)
NAME_INDEX = {"advanced micro devices": "AMD", "intel": "INTC", "alibaba": "BABA", "alphabet": "GOOGL", "amazon": "AMZN", "baidu": "BIDU", "microsoft": "MSFT",
              "ambarella": "AMBA", "marvell technology": "MRVL", "nvidia": "NVDA"}


def test_named_competitors_resolve_to_sec_tickers_with_evidence_and_skip_self():
    m = S.Meta("NVDA", 1, "NVIDIA Corp", "10-K", "2026-02-25", "u", NAME_INDEX)
    cite = m.cite("Item 1 — Competition")
    items = S.named_competitors([(NVDA_COMPETITION, cite)], m)
    by = {c["name"]: c for c in items}
    assert by["Advanced Micro Devices"]["ticker"] == "AMD"
    tick = {c["ticker"] for c in items if c["ticker"]}
    assert {"AMD", "INTC", "BABA", "GOOGL", "AMZN", "BIDU", "MSFT", "AMBA", "MRVL"} <= tick and "NVDA" not in tick
    assert any(c["name"].startswith("Huawei") and c["ticker"] is None for c in items)               # printed in the filing, no SEC ticker: kept as an unlinked chip
    assert any(c["name"] == "Meta" and c["ticker"] == "META" for c in items)                         # alias link
    assert all(c["evidence"] and c["cite"] == cite for c in items)
    assert not any(c["name"] in ("Our", "Alphabet Inc., Amazon") for c in items)
    assert [c["ticker"] is None for c in items] == sorted(c["ticker"] is None for c in items)         # linked chips first


def test_extract_competitors_reads_every_competition_subsection_and_cites_it():
    html = doc(p("ITEM 1. BUSINESS"), p("We make graphics processors for gaming and data centers. " * 12), h("Competition"), p(NVDA_COMPETITION), h("Customers"), p("Our customers include many. " * 8), p("ITEM 1A. RISK FACTORS"), p("x " * 30))
    bl = blocks_of(html)
    m = S.Meta("NVDA", 1, "NVIDIA Corp", "10-K", "2026-02-25", "u", NAME_INDEX)
    r = S.extract_competitors(bl, S.split_items(bl)["1"], m, "Item 1")
    assert r["status"] == "ok" and len(r["items"]) >= 9 and all(c["cite"]["section"] == "Item 1 — Competition" for c in r["items"])


def test_normalize_name_and_index_use_the_sec_ticker_list():
    assert S.normalize_name("Amazon.com, Inc.") == "amazon" and S.normalize_name("Meta Platforms, Inc.") == "meta platforms" and S.normalize_name("Taiwan Semiconductor Manufacturing Co Ltd") == "taiwan semiconductor manufacturing"
    idx = S.build_name_index({"0": {"cik_str": 1, "ticker": "GOOGL", "title": "Alphabet Inc."}, "1": {"cik_str": 2, "ticker": "GOOG", "title": "Alphabet Inc."}, "2": {"title": "no ticker"}})
    assert idx == {"alphabet": "GOOGL"}                                                        # first listing wins


def test_sentences_keep_abbreviations_whole_and_clip_cuts_on_words():
    assert S.sentences("Sales in the U.S. rose 4% at Acme Inc. in 2025. Margins fell.") == ["Sales in the U.S. rose 4% at Acme Inc. in 2025.", "Margins fell."]
    c = S.clip("word " * 200, 50)
    assert len(c) <= 52 and c.endswith("…") and S.complete("Ends properly.") and not S.complete("Ends with a lead-in,")


# ---- locating the filing + end to end ---------------------------------------------------------------------------------------------
class FakeClient:
    def __init__(self, subs: dict[int, dict], pages: dict[str, bytes] | None = None, tickers: dict | None = None):
        self.subs, self.pages, self.tickers, self.urls = subs, pages or {}, tickers or {}, []

    def get_json(self, url: str):
        self.urls.append(url)
        if url.endswith("company_tickers.json"):
            return self.tickers
        cik = int(url.split("CIK")[1].split(".")[0])
        if cik not in self.subs:
            raise SecError("HTTP 404", 404)
        return self.subs[cik]

    def get(self, url: str, accept: str = ""):
        self.urls.append(url)
        if url not in self.pages:
            raise SecError("HTTP 404 from " + url, 404)

        class R:
            content = self.pages[url]
        return R()


def subs_of(rows: list[tuple[str, str, str, str]], name: str = "Exxon Mobil Corp") -> dict:
    return {"name": name, "filings": {"recent": {"form": [r[0] for r in rows], "filingDate": [r[1] for r in rows], "accessionNumber": [r[2] for r in rows], "primaryDocument": [r[3] for r in rows]}}}


def test_latest_annual_filing_picks_newest_10k_or_20f_across_a_successor_cik():
    c = FakeClient({2115436: subs_of([("8-K", "2026-03-01", "a", "a.htm")], "ExxonMobil Holdings"),
                    34088: subs_of([("4", "2026-03-02", "b", "b.xml"), ("10-K", "2026-02-18", "0000034088-26-000045", "xom-20251231.htm"), ("10-K", "2025-02-19", "old", "old.htm")])})
    f = S.latest_annual_filing(c, [2115436, 34088])
    assert (f["form"], f["filed"], f["cik"]) == ("10-K", "2026-02-18", 34088)
    assert f["url"] == "https://www.sec.gov/Archives/edgar/data/34088/000003408826000045/xom-20251231.htm" and f["index_url"].endswith("/000003408826000045/")
    f20 = S.latest_annual_filing(FakeClient({5: subs_of([("6-K", "2026-04-20", "z", "z.htm"), ("20-F", "2026-04-16", "0001628280-26-025362", "tsm-20251231.htm")], "TSMC")}), [5])
    assert f20["form"] == "20-F"
    with pytest.raises(S.FilingError):
        S.latest_annual_filing(FakeClient({5: subs_of([("8-K", "2026-04-20", "z", "z.htm")])}), [5])


def test_build_filing_qualitative_end_to_end_with_citations_and_awaiting_fallbacks():
    url = "https://www.sec.gov/Archives/edgar/data/9/000000000926000001/msft.htm"
    c = FakeClient({9: subs_of([("10-K", "2026-07-29", "0000000009-26-000001", "msft.htm")], "Microsoft Corp")}, {url: MSFT.encode()})
    out = S.build_filing_qualitative("MSFT", [9], c, {"alphabet": "GOOGL"}, now=__import__("datetime").datetime(2026, 12, 8, tzinfo=__import__("datetime").timezone.utc))
    assert out["status"] == "ok" and out["filing"] == {"form": "10-K", "filed": "2026-07-29", "accession": "0000000009-26-000001", "url": url, "index_url": "https://www.sec.gov/Archives/edgar/data/9/000000000926000001/"}
    assert out["generated_at"] == "2026-12-08T00:00:00Z" and out["entity"] == "Microsoft Corp"
    assert out["business"]["bullets"][0]["cite"]["form"] == "10-K" and out["footnotes"]["debt"]["rows"][0]["label"] == "2027"
    json.dumps(out, allow_nan=False)                                                          # strictly JSON-serialisable
    assert len(json.dumps(out)) < 60_000                                                      # small enough to ship beside the page
    miss = S.build_filing_qualitative("MSFT", [9], FakeClient({9: subs_of([("10-K", "2026-07-29", "0000000009-26-000001", "msft.htm")])}, {}), {})
    assert miss["status"] == "awaiting" and miss["label"] == "Awaiting Filing Section" and "could not be read" in miss["reason"] and miss["filing"]["form"] == "10-K"
    none = S.build_filing_qualitative("MSFT", [9], FakeClient({9: subs_of([("8-K", "2026-07-29", "a", "a.htm")])}), {})
    assert none["status"] == "awaiting" and "no 10-K or 20-F" in none["reason"]


def test_write_filing_snapshots_is_fail_soft_and_names_files_by_ticker(tmp_path: Path):
    url = "https://www.sec.gov/Archives/edgar/data/9/000000000926000001/msft.htm"
    c = FakeClient({9: subs_of([("10-K", "2026-07-29", "0000000009-26-000001", "msft.htm")], "Microsoft Corp")}, {url: MSFT.encode()},
                   {"0": {"cik_str": 1, "ticker": "GOOGL", "title": "Alphabet Inc."}})
    res = S.write_filing_snapshots(tmp_path, {"MSFT": [9], "XOM": [404]}, c, ["MSFT", "XOM", "NOPE"])
    assert res["written"] == ["MSFT", "XOM"]                     # XOM: unknown CIK -> an "awaiting" file, not a crash; NOPE has no CIK -> logged
    assert [e["step"] for e in res["errors"]] == ["filing:NOPE"]
    f = json.loads((tmp_path / "data" / "filing_qualitative_MSFT.json").read_text())
    assert f["ticker"] == "MSFT" and f["status"] == "ok" and S.filing_file("msft") == "data/filing_qualitative_MSFT.json"
    assert json.loads((tmp_path / "data" / "filing_qualitative_XOM.json").read_text())["status"] == "awaiting"


# ---- API route ----------------------------------------------------------------------------------------------------------------------
api = TestClient(app)


@pytest.fixture(autouse=True)
def _clear_cache():
    company._cache.clear()
    yield
    company._cache.clear()


def test_api_filing_route_validates_ticker_parses_once_and_caches(monkeypatch):
    calls = []

    class C:
        def get_json(self, url):
            calls.append(url)
            return {"0": {"cik_str": 789019, "ticker": "MSFT", "title": "Microsoft Corp"}}

    monkeypatch.setattr("us_macro_monitor.ingestion.sec_client.SecClient", lambda *a, **k: C())
    monkeypatch.setattr(S, "build_filing_qualitative", lambda tk, ciks, client, idx: {"ticker": tk, "ciks": ciks, "status": "ok"})
    assert api.get("/api/v1/company/filing/bad!ticker").status_code in (404, 422)
    r = api.get("/api/v1/company/filing/msft")
    assert r.status_code == 200 and r.json() == {"ticker": "MSFT", "ciks": [789019], "status": "ok"}
    n = len(calls)
    assert api.get("/api/v1/company/filing/MSFT").json()["status"] == "ok" and len(calls) == n                 # cached for 6 hours
    assert api.get("/api/v1/company/filing/ZZZZ").status_code == 404


def test_api_filing_route_surfaces_sec_errors_as_502(monkeypatch):
    class C:
        def get_json(self, url):
            raise SecError("HTTP 503", 503)

    monkeypatch.setattr("us_macro_monitor.ingestion.sec_client.SecClient", lambda *a, **k: C())
    assert api.get("/api/v1/company/filing/MSFT").status_code == 502


def test_module_uses_a_descriptive_user_agent_and_no_advice_language():
    from us_macro_monitor.ingestion.sec_client import DEFAULT_UA
    assert DEFAULT_UA == "CompanyMicroRadar/1.0 (research@local.app)"
    src = Path(S.__file__).read_text()
    banned = ["buy rating", "sell rating", "price target", "outperform", "undervalued", "overvalued"]
    assert not any(b in src.lower() for b in banned)
