"""Chart financials (2026-11-29, "I want like this and futures earnings also"):
the logic behind GET /api/chart-financials. No network: small hand-made SEC
records, earnings rows and provider answers, shaped like the real ones."""

from __future__ import annotations

from datetime import date

import pytest

import chart_financials

TODAY = date(2026, 11, 29)


def fact(start, end, val, fy, fp, form, filed):
    row = {"end": end, "val": val, "fy": fy, "fp": fp, "form": form, "filed": filed}
    if start:
        row["start"] = start
    return row


def record(name, tags, namespace="us-gaap"):
    """An SEC companyfacts record: tags = {tag: {unit: [facts]}}."""
    return {"entityName": name, "facts": {namespace: {tag: {"units": units} for tag, units in tags.items()}}}


def flow(scale, *, per_share=False):
    """One income-statement figure of a company whose year ends late January
    (like NVDA): two full years, the quarters of fiscal 2026 with their
    year-so-far facts, and the first two quarters of fiscal 2027."""
    n = (lambda value: round(value * scale, 2)) if per_share else (lambda value: value * scale)
    return [
        fact("2024-01-29", "2025-01-26", n(600), 2025, "FY", "10-K", "2025-02-26"),
        # The next 10-K repeats the year as a comparison, restated: the latest filed wins.
        fact("2024-01-29", "2025-01-26", n(610), 2026, "FY", "10-K", "2026-02-25"),
        fact("2025-01-27", "2025-04-27", n(200), 2026, "Q1", "10-Q", "2025-05-28"),
        fact("2025-01-27", "2025-07-27", n(420), 2026, "Q2", "10-Q", "2025-08-27"),   # six months so far
        fact("2025-04-28", "2025-07-27", n(220), 2026, "Q2", "10-Q", "2025-08-27"),
        fact("2025-01-27", "2025-10-26", n(680), 2026, "Q3", "10-Q", "2025-11-19"),   # nine months so far
        fact("2025-07-28", "2025-10-26", n(260), 2026, "Q3", "10-Q", "2025-11-19"),
        fact("2025-01-27", "2026-01-25", n(1000), 2026, "FY", "10-K", "2026-02-25"),
        fact("2026-01-26", "2026-04-26", n(400), 2027, "Q1", "10-Q", "2026-05-20"),
        fact("2026-01-26", "2026-07-26", n(850), 2027, "Q2", "10-Q", "2026-08-26"),
        fact("2026-04-27", "2026-07-26", n(450), 2027, "Q2", "10-Q", "2026-08-26"),
    ]


def balance(values):
    return [fact(None, end, val, 2027, "Q2", "10-Q", "2026-08-26") for end, val in values.items()]


JANCO = record("JANCO CORP", {
    "Revenues": {"USD": flow(1_000_000)},
    "NetIncomeLoss": {"USD": flow(500_000)},
    "EarningsPerShareDiluted": {"USD/shares": flow(0.01, per_share=True)},
    "Assets": {"USD": balance({"2026-01-25": 9_000_000, "2026-04-26": 9_500_000, "2026-07-26": 9_900_000})},
    "Liabilities": {"USD": balance({"2026-01-25": 2_000_000, "2026-04-26": 2_100_000, "2026-07-26": 2_200_000})},
})

# The chart's earnings rows (chart_events.merge_earnings), oldest first.
JANCO_EARNINGS = [
    # Only the first provider names this one: no fiscal quarter, no time of day.
    {"date": "2026-08-26", "timingCode": "tbd", "timing": "Time not confirmed", "epsActual": 4.6, "epsEstimate": 4.4,
     "revenueActual": 450_000_000, "revenueEstimate": 440_000_000, "upcoming": False, "fiscalQuarter": None, "fiscalYear": None},
    # Reported, but the 10-Q is not at the SEC yet.
    {"date": "2026-11-17", "timingCode": "amc", "timing": "After market close", "epsActual": 5.2, "epsEstimate": 5.0,
     "revenueActual": 520_000_000, "revenueEstimate": 500_000_000, "upcoming": False, "fiscalQuarter": 3, "fiscalYear": 2027},
    {"date": "2027-02-23", "timingCode": "amc", "timing": "After market close", "epsActual": None, "epsEstimate": 5.9,
     "revenueActual": None, "revenueEstimate": 590_000_000, "upcoming": True, "fiscalQuarter": 4, "fiscalYear": 2027},
    {"date": "2027-05-18", "timingCode": "tbd", "timing": "Time not confirmed", "epsActual": None, "epsEstimate": 6.4,
     "revenueActual": None, "revenueEstimate": 640_000_000, "upcoming": True, "fiscalQuarter": 1, "fiscalYear": 2028},
]


def by_end(rows):
    return {row["periodEnd"].isoformat() if isinstance(row["periodEnd"], date) else row["periodEnd"]: row for row in rows}


# ---- SEC record -> years and quarters ------------------------------------------


def test_quarters_are_the_three_month_facts_and_the_fourth_is_the_year_minus_three():
    sec = chart_financials.sec_periods(JANCO)
    quarters = by_end(sec["quarterly"])
    # Six- and nine-month "year so far" facts are not quarters.
    assert sorted(quarters) == ["2025-04-27", "2025-07-27", "2025-10-26", "2026-01-25", "2026-04-26", "2026-07-26"]
    assert quarters["2025-10-26"]["revenue"] == 260_000_000
    # No filing carries the fourth quarter: 1000 for the year minus 200 + 220 + 260.
    fourth = quarters["2026-01-25"]
    assert fourth["revenue"] == 320_000_000 and fourth["netIncome"] == 160_000_000
    assert fourth["eps"] == pytest.approx(3.2)
    assert (fourth["assets"], fourth["liabilities"]) == (9_000_000, 2_000_000)
    assert sec["name"] == "JANCO CORP" and sec["currency"] == "USD"


def test_a_year_with_a_quarter_missing_gets_no_made_up_fourth_quarter():
    sec = chart_financials.sec_periods(JANCO)
    # Fiscal 2025 has its full year but none of its quarters.
    assert "2025-01-26" not in by_end(sec["quarterly"])
    assert "2025-01-26" in by_end(sec["annual"])


def test_the_same_period_in_two_filings_takes_the_latest_filed():
    years = by_end(chart_financials.sec_periods(JANCO)["annual"])
    assert years["2025-01-26"]["revenue"] == 610_000_000
    assert years["2026-01-25"]["revenue"] == 1_000_000_000


def test_revenue_is_merged_across_the_tags_a_company_has_used():
    """NVDA files revenue under "Revenues" lately and under the long tag earlier; LITE the other way round."""
    company = record("TAGS INC", {
        "RevenueFromContractWithCustomerExcludingAssessedTax": {"USD": [
            fact("2023-01-01", "2023-12-31", 700, 2023, "FY", "10-K", "2024-02-20"),
            # Both tags carry 2024: one is only a part of the other, the larger is the company's revenue.
            fact("2024-01-01", "2024-12-31", 650, 2024, "FY", "10-K", "2025-02-20"),
        ]},
        "Revenues": {"USD": [
            fact("2024-01-01", "2024-12-31", 800, 2024, "FY", "10-K", "2025-02-20"),
            fact("2025-01-01", "2025-12-31", 900, 2025, "FY", "10-K", "2026-02-20"),
        ]},
    })
    years = chart_financials.sec_periods(company)["annual"]
    assert [(row["fiscalYear"], row["revenue"]) for row in years] == [(2023, 700), (2024, 800), (2025, 900)]


def test_liabilities_fall_back_to_the_balance_sheet_total_minus_equity():
    company = record("NOLIAB INC", {
        "Revenues": {"USD": [fact("2025-01-01", "2025-12-31", 900, 2025, "FY", "10-K", "2026-02-20")]},
        "LiabilitiesAndStockholdersEquity": {"USD": [fact(None, "2025-12-31", 5000, 2025, "FY", "10-K", "2026-02-20")]},
        "StockholdersEquity": {"USD": [fact(None, "2025-12-31", 3200, 2025, "FY", "10-K", "2026-02-20")]},
    })
    (year,) = chart_financials.sec_periods(company)["annual"]
    # Total 5000 with 3200 of equity leaves 1800 owed; the total is also the assets.
    assert (year["assets"], year["liabilities"]) == (5000, 1800)


def test_an_odd_or_unreadable_record_never_crashes():
    assert chart_financials.sec_periods(None)["annual"] == []
    assert chart_financials.sec_periods({"facts": "nope"})["quarterly"] == []
    odd = {"entityName": "ODD CO", "facts": {"us-gaap": {
        "Revenues": {"units": {"USD": [
            {"start": "soon", "end": "2025-12-31", "val": 5}, {"end": "2025-12-31"}, "junk",
            {"start": "2025-01-01", "end": "2025-12-31", "val": "many", "form": "10-K", "filed": "2026-02-20"},
            fact("2025-01-01", "2025-12-31", 900, None, None, "10-K", "2026-02-20"),
        ]}},
        "NetIncomeLoss": {"units": None},
        "Assets": "broken",
    }}}
    (year,) = chart_financials.sec_periods(odd)["annual"]
    assert (year["revenue"], year["netIncome"], year["assets"], year["fiscalYear"]) == (900, None, None, 2025)


# ---- fiscal labels -------------------------------------------------------------


def test_fiscal_labels_for_a_january_year_end():
    """NVDA's year ending 2026-01-25 is its fiscal 2026, so the October 2026 quarter is Q3 of fiscal 2027."""
    sec = chart_financials.sec_periods(JANCO)
    assert [(row["periodEnd"].isoformat(), row["fiscalYear"]) for row in sec["annual"]] == [
        ("2025-01-26", 2025), ("2026-01-25", 2026),
    ]
    year_ends = [(row["periodEnd"], row["fiscalYear"]) for row in sec["annual"]]
    assert chart_financials.fiscal_position(date(2026, 10, 25), year_ends) == (2027, 3)
    assert chart_financials.fiscal_position(date(2026, 1, 25), year_ends) == (2026, 4)
    assert chart_financials.fiscal_position(date(2025, 4, 27), year_ends) == (2026, 1)
    assert chart_financials.fiscal_position(date(2027, 4, 25), year_ends) == (2028, 1)


def test_fiscal_labels_for_a_june_year_end():
    """LITE's year ends late June: its quarter ending 2026-09-26 is Q1 of fiscal 2027."""
    company = record("JUNECO", {"Revenues": {"USD": [
        fact("2024-06-30", "2025-06-28", 1600, 2025, "FY", "10-K", "2025-08-19"),
        fact("2024-06-30", "2025-06-28", 1600, 2026, "FY", "10-K", "2026-08-17"),
        fact("2025-06-29", "2026-06-27", 3000, 2026, "FY", "10-K", "2026-08-17"),
        fact("2025-12-28", "2026-03-28", 800, 2026, "Q3", "10-Q", "2026-05-06"),
        fact("2026-06-28", "2026-09-26", 1260, 2027, "Q1", "10-Q", "2026-11-03"),
    ]}})
    answer = chart_financials.build_financials("JUNE", facts=company, earnings=[], today=TODAY)
    assert [row["label"] for row in answer["annual"]] == ["FY2025", "FY2026"]
    labelled = chart_financials.build_quarterly(chart_financials.sec_periods(company), [], today=TODAY)
    assert [(row["label"], row["periodEnd"]) for row in labelled] == [
        ("Q3 FY2026", "2026-03-28"), ("Q1 FY2027", "2026-09-26"),
    ]
    # Shown (2026-11-29 review): only the latest unbroken run. The March quarter sits on
    # the far side of a missing June quarter, so it is not drawn beside September.
    assert [(row["label"], row["periodEnd"]) for row in answer["quarterly"]] == [("Q1 FY2027", "2026-09-26")]


# ---- joining the earnings rows -------------------------------------------------


def test_reports_join_their_quarter_and_a_quarter_not_filed_yet_still_shows():
    answer = chart_financials.build_financials("JAN", facts=JANCO, earnings=JANCO_EARNINGS, today=TODAY)
    assert answer["available"] is True and answer["pending"] is False and answer["reason"] == ""
    quarters = {row["label"]: row for row in answer["quarterly"]}
    assert list(quarters) == [
        "Q1 FY2026", "Q2 FY2026", "Q3 FY2026", "Q4 FY2026", "Q1 FY2027", "Q2 FY2027", "Q3 FY2027", "Q4 FY2027", "Q1 FY2028",
    ]
    # A report with no fiscal quarter named joins the quarter that ended at most about 100 days before it.
    second = quarters["Q2 FY2027"]
    assert (second["reportDate"], second["timingCode"], second["timing"]) == ("2026-08-26", "tbd", "Time not confirmed")
    assert (second["eps"], second["epsBasis"], second["epsEstimate"], second["epsSurprisePct"]) == (4.6, "adjusted", 4.4, 4.55)
    # Revenue is the filed figure; the surprise compares it with what was expected.
    assert (second["revenue"], second["revenueEstimate"], second["revenueSurprisePct"]) == (450_000_000, 440_000_000, 2.27)
    assert second["netIncome"] == 225_000_000 and second["netMarginPct"] == 50.0
    # The October quarter's 10-Q is not at the SEC: revenue and EPS come from the earnings row.
    third = quarters["Q3 FY2027"]
    assert (third["periodEnd"], third["estimate"], third["reportDate"], third["timingCode"]) == ("2026-10-25", False, "2026-11-17", "amc")
    assert (third["revenue"], third["eps"], third["epsBasis"], third["epsEstimate"]) == (520_000_000, 5.2, "adjusted", 5.0)
    assert (third["netIncome"], third["netMarginPct"], third["assets"], third["liabilities"]) == (None, None, None, None)
    assert (third["epsSurprisePct"], third["revenueSurprisePct"]) == (4.0, 4.0)
    # A quarter with no earnings row keeps the filed (GAAP) EPS and has no surprise.
    first = quarters["Q1 FY2026"]
    assert (first["eps"], first["epsBasis"], first["epsEstimate"], first["epsSurprisePct"], first["reportDate"]) == (2.0, "gaap", None, None, None)


def test_the_reports_to_come_are_estimate_rows_for_the_next_fiscal_quarters():
    answer = chart_financials.build_financials("JAN", facts=JANCO, earnings=JANCO_EARNINGS, today=TODAY)
    coming = [row for row in answer["quarterly"] if row["estimate"]]
    assert [(row["label"], row["fiscalYear"], row["fiscalQuarter"], row["periodEnd"], row["reportDate"], row["timingCode"]) for row in coming] == [
        ("Q4 FY2027", 2027, 4, "2027-01-24", "2027-02-23", "amc"),
        ("Q1 FY2028", 2028, 1, "2027-04-25", "2027-05-18", "tbd"),
    ]
    assert [(row["epsEstimate"], row["revenueEstimate"], row["eps"], row["revenue"], row["epsBasis"]) for row in coming] == [
        (5.9, 590_000_000, None, None, ""), (6.4, 640_000_000, None, None, ""),
    ]
    # Reported quarters come first, oldest first.
    assert [row["estimate"] for row in answer["quarterly"]] == [False] * 7 + [True] * 2


def test_an_estimated_report_date_stays_marked_on_the_board():
    """2026-11-29 review: the chart's E said "estimated date", but See all showed the guess as an expected report."""
    rows = [dict(row, estimated=True) if row["date"] == "2027-02-23" else row for row in JANCO_EARNINGS]
    answer = chart_financials.build_financials("JAN", facts=JANCO, earnings=rows, today=TODAY)
    coming = [row for row in answer["quarterly"] if row["estimate"]]
    assert [(row["reportDate"], row.get("estimatedDate")) for row in coming] == [("2027-02-23", True), ("2027-05-18", False)]


def test_at_most_eight_reported_quarters_and_two_to_come():
    more = JANCO_EARNINGS + [{"date": "2027-08-25", "epsEstimate": 7.0, "upcoming": True}]
    # Every quarter from 2020 to March 2026 (no hole: since the 2026-11-29 review a hole ends the run shown).
    spans = (("01-01", "03-31"), ("04-01", "06-30"), ("07-01", "09-30"), ("10-01", "12-31"))
    old = record("LONGCO", {"Revenues": {"USD": [
        fact(f"{year}-{start}", f"{year}-{end}", 100 + year, year, f"Q{number}", "10-Q", f"{year}-12-01")
        for year in range(2020, 2027)
        for number, (start, end) in enumerate(spans, start=1)
        if (year, number) <= (2026, 1)
    ]}})
    answer = chart_financials.build_financials("LONG", facts=old, earnings=more, today=TODAY)
    assert len([row for row in answer["quarterly"] if not row["estimate"]]) == 8
    assert len([row for row in answer["quarterly"] if row["estimate"]]) == 2
    # 25 filed quarters and the two reported since (from the earnings rows): the last eight are kept.
    assert [row["periodEnd"] for row in answer["quarterly"]][:1] + [row["periodEnd"] for row in answer["quarterly"]][6:8] == [
        "2024-12-31", "2026-06-30", "2026-09-30",
    ]


def test_the_second_providers_last_four_quarters_fill_eps_where_the_earnings_rows_have_none():
    finnhub = [
        {"symbol": "JAN", "actual": 4.1, "estimate": 3.9, "year": 2027, "quarter": 1, "period": "2026-06-30"},
        # The earnings row already has this quarter: it is not overwritten.
        {"symbol": "JAN", "actual": 9.9, "estimate": 9.9, "year": 2027, "quarter": 2, "period": "2026-09-30"},
        # Another listing of the same company, in another currency.
        {"symbol": "9999.TW", "actual": 77.0, "estimate": 70.0, "year": 2026, "quarter": 4, "period": "2026-03-31"},
        {"symbol": "JAN", "actual": None, "estimate": 3.0, "year": 2026, "quarter": 3}, "junk",
    ]
    answer = chart_financials.build_financials("JAN", facts=JANCO, earnings=JANCO_EARNINGS, finnhub_quarters=finnhub, today=TODAY)
    quarters = {row["label"]: row for row in answer["quarterly"]}
    assert (quarters["Q1 FY2027"]["eps"], quarters["Q1 FY2027"]["epsBasis"], quarters["Q1 FY2027"]["epsEstimate"]) == (4.1, "adjusted", 3.9)
    assert quarters["Q1 FY2027"]["epsSurprisePct"] == 5.13
    assert quarters["Q2 FY2027"]["eps"] == 4.6
    assert (quarters["Q4 FY2026"]["eps"], quarters["Q4 FY2026"]["epsBasis"]) == (pytest.approx(3.2), "gaap")
    assert (quarters["Q3 FY2026"]["eps"], quarters["Q3 FY2026"]["epsBasis"]) == (2.6, "gaap")
    assert "Finnhub" in answer["sources"]


def test_a_company_that_closes_on_month_ends_gets_month_end_quarters_ahead():
    company = record("BANKCO", {"Revenues": {"USD": [
        fact("2025-01-01", "2025-12-31", 180, 2025, "FY", "10-K", "2026-02-13"),
        fact("2026-04-01", "2026-06-30", 57, 2026, "Q2", "10-Q", "2026-08-06"),
        fact("2026-07-01", "2026-09-30", 50, 2026, "Q3", "10-Q", "2026-11-03"),
    ]}})
    rows = [
        {"date": "2026-10-13", "epsActual": 5.75, "epsEstimate": 5.93, "upcoming": False},
        {"date": "2027-01-14", "timingCode": "bmo", "epsEstimate": 5.86, "upcoming": True},
        {"date": "2027-04-13", "epsEstimate": 6.33, "upcoming": True},
    ]
    answer = chart_financials.build_financials("BANK", facts=company, earnings=rows, today=TODAY)
    assert [(row["label"], row["periodEnd"], row["estimate"]) for row in answer["quarterly"]] == [
        ("Q2 FY2026", "2026-06-30", False), ("Q3 FY2026", "2026-09-30", False),
        ("Q4 FY2026", "2026-12-31", True), ("Q1 FY2027", "2027-03-31", True),
    ]
    assert answer["quarterly"][1]["reportDate"] == "2026-10-13"
    assert (answer["quarterly"][2]["timingCode"], answer["quarterly"][2]["timing"]) == ("bmo", "Before market open")


# ---- fiscal years and yearly estimates -----------------------------------------

FMP_YEARS = [  # newest first, as the provider sends them; its dates sit a few days off the real year end
    {"symbol": "JAN", "date": "2030-01-25", "revenueAvg": 4_000_000_000, "epsAvg": 40.0, "numAnalystsRevenue": 20, "numAnalystsEps": 9},
    {"symbol": "JAN", "date": "2029-01-25", "revenueAvg": 3_000_000_000, "epsAvg": 30.0, "numAnalystsRevenue": 30, "numAnalystsEps": 21},
    {"symbol": "JAN", "date": "2028-01-25", "revenueAvg": 2_500_000_000, "epsAvg": 25.0, "numAnalystsRevenue": 35, "numAnalystsEps": 34},
    {"symbol": "JAN", "date": "2027-01-25", "revenueAvg": 2_000_000_000, "epsAvg": 20.0, "numAnalystsRevenue": 41, "numAnalystsEps": 31},
    {"symbol": "JAN", "date": "2026-01-25", "revenueAvg": 980_000_000, "epsAvg": 9.6, "numAnalystsRevenue": 34, "numAnalystsEps": 30},
    {"symbol": "JAN", "date": "2025-01-28", "revenueAvg": 600_000_000, "epsAvg": 6.2, "numAnalystsRevenue": 34, "numAnalystsEps": 33},
]


def test_yearly_rows_get_analyst_estimates_and_up_to_three_years_ahead():
    answer = chart_financials.build_financials("JAN", facts=JANCO, earnings=JANCO_EARNINGS, fmp_estimates=FMP_YEARS, today=TODAY)
    years = {row["label"]: row for row in answer["annual"]}
    assert list(years) == ["FY2025", "FY2026", "FY2027", "FY2028", "FY2029"]
    reported = years["FY2026"]
    assert (reported["periodEnd"], reported["estimate"], reported["revenue"], reported["netIncome"], reported["netMarginPct"]) == (
        "2026-01-25", False, 1_000_000_000, 500_000_000, 50.0,
    )
    # Not all four quarters have the EPS analysts compare, so the year shows the filed (GAAP) EPS, with no EPS surprise.
    assert (reported["eps"], reported["epsBasis"], reported["epsEstimate"], reported["epsSurprisePct"]) == (10.0, "gaap", 9.6, None)
    assert (reported["revenueEstimate"], reported["revenueSurprisePct"]) == (980_000_000, 2.04)
    assert (reported["assets"], reported["liabilities"]) == (9_000_000, 2_000_000)
    # The provider's 2025-01-28 is the year that ended 2025-01-26.
    assert years["FY2025"]["revenueEstimate"] == 600_000_000
    ahead = years["FY2028"]
    assert (ahead["estimate"], ahead["periodEnd"], ahead["epsEstimate"], ahead["revenueEstimate"], ahead["analysts"]) == (
        True, "2028-01-25", 25.0, 2_500_000_000, 35,
    )
    assert (ahead["revenue"], ahead["netIncome"], ahead["eps"], ahead["epsBasis"], ahead["assets"]) == (None, None, None, "", None)
    # Three years ahead at most: fiscal 2030 is left out.
    assert [row["estimate"] for row in answer["annual"]] == [False, False, True, True, True]
    assert answer["sources"] == ["SEC filings", "Finnhub", "FMP"]


# (The "a year's EPS is the sum of its four quarters" test that stood here was replaced on
# 2026-11-29 by test_a_years_eps_is_the_one_the_company_filed and
# test_a_year_with_no_filed_eps_shows_the_sum_of_its_four_quarters below: the sum is now
# used only when the company filed no EPS for the year.)


def test_at_most_six_reported_years():
    company = record("OLDCO", {"Revenues": {"USD": [
        fact(f"{year}-01-01", f"{year}-12-31", year, year, "FY", "10-K", f"{year + 1}-02-20") for year in range(2012, 2026)
    ]}})
    answer = chart_financials.build_financials("OLD", facts=company, today=TODAY)
    assert [row["label"] for row in answer["annual"]] == [f"FY{year}" for year in range(2020, 2026)]


# ---- reading it all: a provider failing, a fund, a foreign filer -----------------


def reader(*, fmp=None, finnhub=None):
    asked = []

    def request(url):
        asked.append(url.split("?")[0])
        answer = fmp if "financialmodelingprep" in url else finnhub
        if isinstance(answer, Exception):
            raise answer
        return answer

    return request, asked


def test_a_provider_that_refuses_only_removes_what_it_would_have_added():
    """FMP's free plan answers HTTP 402 for most tickers; Finnhub's can answer 403."""
    request, asked = reader(fmp=OSError("HTTP Error 402: Payment Required"), finnhub=OSError("HTTP Error 403"))
    answer = chart_financials.fetch_financials(
        "jan", company_facts=lambda ticker: JANCO, earnings_rows=lambda ticker: JANCO_EARNINGS, request=request,
        fmp_key="k1", finnhub_key="k2", today=TODAY,
    )
    assert asked == ["https://finnhub.io/api/v1/stock/earnings", "https://financialmodelingprep.com/stable/analyst-estimates"]
    assert answer["available"] is True and answer["symbol"] == "JAN"
    assert [row["label"] for row in answer["annual"]] == ["FY2025", "FY2026"]
    assert all(row["epsEstimate"] is None and row["revenueEstimate"] is None for row in answer["annual"])
    assert len(answer["quarterly"]) == 9
    assert set(answer) == {"symbol", "available", "pending", "reason", "name", "currency", "annual", "quarterly", "sources", "asOf"}
    assert answer["asOf"].endswith("+00:00")


def test_everything_answering_gives_the_whole_table_and_no_keys_means_no_requests():
    request, asked = reader(fmp=FMP_YEARS, finnhub=[{"symbol": "JAN", "actual": 4.1, "estimate": 3.9, "year": 2027, "quarter": 1}])
    answer = chart_financials.fetch_financials(
        "JAN", company_facts=lambda ticker: JANCO, earnings_rows=lambda ticker: JANCO_EARNINGS, request=request,
        fmp_key="k1", finnhub_key="k2", today=TODAY,
    )
    assert len(answer["annual"]) == 5 and answer["sources"] == ["SEC filings", "Finnhub", "FMP"]
    assert {row["label"]: row for row in answer["quarterly"]}["Q1 FY2027"]["eps"] == 4.1

    def no_request(url):
        raise AssertionError("no key, no request")

    bare = chart_financials.fetch_financials(
        "JAN", company_facts=lambda ticker: JANCO, earnings_rows=lambda ticker: [], request=no_request, today=TODAY,
    )
    assert bare["available"] is True and bare["sources"] == ["SEC filings"]


# (The "earnings rows failing still gives the filed figures" test that stood here was replaced
# on 2026-11-29 by test_the_earnings_rows_failing_raises_so_the_read_is_tried_again_soon below:
# that half answer was kept for 12 hours.)


def test_the_sec_being_down_raises_so_the_read_is_tried_again_soon():
    def down(ticker):
        raise OSError("SEC timeout")

    request, _asked = reader()
    with pytest.raises(OSError):
        chart_financials.fetch_financials("JAN", company_facts=down, earnings_rows=lambda ticker: [], request=request, today=TODAY)


def test_a_fund_an_index_and_a_future_say_so_in_plain_words():
    # A fund has no SEC company record, and the provider only has empty rows for it.
    empty_rows = [{"date": "2017-11-29", "epsActual": None, "epsEstimate": None, "revenueActual": None, "revenueEstimate": None, "upcoming": False}]
    request, _asked = reader(fmp=[], finnhub=[])
    fund = chart_financials.fetch_financials(
        "SPY", company_facts=lambda ticker: None, earnings_rows=lambda ticker: empty_rows, request=request,
        fmp_key="k1", finnhub_key="k2", today=TODAY,
    )
    assert (fund["available"], fund["pending"], fund["annual"], fund["quarterly"], fund["sources"]) == (False, False, [], [], [])
    assert "SPY" in fund["reason"] and "fund" in fund["reason"]

    def never(*args):
        raise AssertionError("an index or a future is never looked up")

    index = chart_financials.fetch_financials("$SPX", company_facts=never, earnings_rows=never, request=never, today=TODAY)
    future = chart_financials.fetch_financials("/ES", company_facts=never, earnings_rows=never, request=never, today=TODAY)
    assert index["available"] is False and "$SPX" in index["reason"] and "index" in index["reason"]
    assert future["available"] is False and "/ES" in future["reason"] and "future" in future["reason"]
    for answer in (fund, index, future):
        assert "—" not in answer["reason"]


def test_a_company_with_no_filings_but_with_earnings_rows_still_shows_them():
    rows = [
        {"date": "2026-10-20", "epsActual": 1.1, "epsEstimate": 1.0, "revenueActual": 500, "revenueEstimate": 480, "upcoming": False,
         "fiscalQuarter": 3, "fiscalYear": 2026},
        {"date": "2027-01-20", "epsEstimate": 1.2, "upcoming": True, "fiscalQuarter": 4, "fiscalYear": 2026},
    ]
    answer = chart_financials.build_financials("NEWCO", facts=None, earnings=rows, today=TODAY)
    assert answer["available"] is True and answer["annual"] == [] and answer["currency"] == "USD"
    assert [(row["label"], row["periodEnd"], row["estimate"], row["eps"], row["epsEstimate"]) for row in answer["quarterly"]] == [
        ("Q3 FY2026", "2026-09-30", False, 1.1, 1.0), ("Q4 FY2026", "2026-12-31", True, None, 1.2),
    ]


def test_a_foreign_filer_gets_its_fiscal_years_in_its_own_currency():
    """TSM files a yearly 20-F under IFRS in Taiwan dollars; its quarters are not at the SEC."""
    def years(scale, unit_form="20-F"):
        return [fact(f"{year}-01-01", f"{year}-12-31", value * scale, year, "FY", unit_form, f"{year + 1}-04-17")
                for year, value in ((2022, 2264), (2023, 2162), (2024, 2894))]

    def year_ends(values):
        return [fact(None, f"{year}-12-31", value, year, "FY", "20-F", f"{year + 1}-04-17") for year, value in values.items()]

    company = record("FORMOSA CHIPS", {
        "Revenue": {"TWD": years(1_000_000_000), "USD": years(30_000_000)[-1:]},
        "ProfitLossAttributableToOwnersOfParent": {"TWD": years(400_000_000)},
        "DilutedEarningsLossPerShare": {"TWD/shares": [fact("2024-01-01", "2024-12-31", 44.67, 2024, "FY", "20-F", "2025-04-17")]},
        "Assets": {"TWD": year_ends({2024: 6_691_000_000_000})},
        "EquityAndLiabilities": {"TWD": year_ends({2024: 6_691_000_000_000})},
        "Equity": {"TWD": year_ends({2024: 4_279_000_000_000})},
    }, namespace="ifrs-full")
    estimates = [  # revenue in Taiwan dollars like the filings, EPS per US-listed share (five ordinary shares)
        {"symbol": "TSM", "date": "2026-12-31", "revenueAvg": 5_472_000_000_000, "epsAvg": 544.6, "numAnalystsRevenue": 23, "numAnalystsEps": 10},
        {"symbol": "TSM", "date": "2025-12-31", "revenueAvg": 3_806_000_000_000, "epsAvg": 323.3, "numAnalystsRevenue": 19, "numAnalystsEps": 8},
        {"symbol": "TSM", "date": "2024-12-31", "revenueAvg": 2_903_000_000_000, "epsAvg": 226.9, "numAnalystsRevenue": 18, "numAnalystsEps": 7},
    ]
    dollar_rows = [  # the earnings providers quote US dollars per US-listed share
        {"date": "2026-10-15", "epsActual": 4.6, "epsEstimate": 4.45, "revenueActual": 46_059_610_000, "upcoming": False},
        {"date": "2027-01-21", "epsEstimate": 5.17, "upcoming": True},
    ]
    answer = chart_financials.build_financials("TSM", facts=company, earnings=dollar_rows, fmp_estimates=estimates, today=TODAY)
    assert answer["available"] is True and answer["currency"] == "TWD" and answer["name"] == "FORMOSA CHIPS"
    # FY2025 ended eleven months ago and is not in the SEC record yet: it is not shown as a year to come,
    # and FY2026 is not put right after FY2024 as if no year were skipped (second review, 2026-11-29).
    assert [row["label"] for row in answer["annual"]] == ["FY2022", "FY2023", "FY2024"]
    latest = answer["annual"][2]
    assert (latest["revenue"], latest["netIncome"], latest["eps"], latest["epsBasis"]) == (2_894_000_000_000, 1_157_600_000_000, 44.67, "gaap")
    assert (latest["assets"], latest["liabilities"]) == (6_691_000_000_000, 2_412_000_000_000)
    # Revenue estimates are in the filing's currency and stay; the per-share ones are on another scale and are left out.
    assert latest["revenueEstimate"] == 2_903_000_000_000 and latest["epsEstimate"] is None
    # Dollar quarters beside Taiwan-dollar years would mix two currencies: yearly only.
    assert answer["quarterly"] == []
    assert answer["sources"] == ["SEC filings", "FMP"]


# ---- review of 2026-11-29 against real filings -----------------------------------


def calendar_quarters(scale, year, values):
    """Three-month facts of one calendar year: values = {quarter number: value}."""
    spans = {1: ("01-01", "03-31", "05-01"), 2: ("04-01", "06-30", "08-01"), 3: ("07-01", "09-30", "10-31")}
    return [
        fact(f"{year}-{spans[number][0]}", f"{year}-{spans[number][1]}", value * scale, year, f"Q{number}", "10-Q", f"{year}-{spans[number][2]}")
        for number, value in values.items()
    ]


def test_twelve_months_so_far_in_a_quarterly_report_is_not_a_fiscal_year():
    """AMZN puts "the last twelve months" in every 10-Q: 2024-07-01..2025-06-30 net income
    70,623,000,000, fp Q2, form 10-Q. That is not a fiscal year."""
    million = 1_000_000
    company = record("RIVERCO", {"NetIncomeLoss": {"USD": [
        fact("2024-01-01", "2024-12-31", 59_248 * million, 2024, "FY", "10-K", "2025-02-07"),
        fact("2024-04-01", "2025-03-31", 65_944 * million, 2025, "Q1", "10-Q", "2025-05-02"),
        fact("2024-07-01", "2025-06-30", 70_623 * million, 2025, "Q2", "10-Q", "2025-08-01"),
        fact("2024-10-01", "2025-09-30", 76_482 * million, 2025, "Q3", "10-Q", "2025-10-31"),
        fact("2025-01-01", "2025-12-31", 77_670 * million, 2025, "FY", "10-K", "2026-02-06"),
        fact("2025-01-01", "2025-12-31", 77_670 * million, None, None, "DEF 14A", "2026-04-09"),
        fact("2025-04-01", "2026-03-31", 90_798 * million, 2026, "Q1", "10-Q", "2026-04-30"),
        fact("2025-07-01", "2026-06-30", 135_281 * million, 2026, "Q2", "10-Q", "2026-07-31"),
        fact("2025-10-01", "2026-09-30", 134_779 * million, 2026, "Q3", "10-Q", "2026-10-30"),
        *calendar_quarters(million, 2026, {1: 30_000, 2: 62_000, 3: 21_000}),
    ]}})
    sec = chart_financials.sec_periods(company)
    assert [(row["periodEnd"].isoformat(), row["fiscalYear"]) for row in sec["annual"]] == [("2024-12-31", 2024), ("2025-12-31", 2025)]
    answer = chart_financials.build_financials("RIVR", facts=company, earnings=[], today=TODAY)
    assert [row["label"] for row in answer["annual"]] == ["FY2024", "FY2025"]
    assert [row["label"] for row in answer["quarterly"]] == ["Q1 FY2026", "Q2 FY2026", "Q3 FY2026"]


def split_company():
    """NFLX's real per-share facts around its 10-for-1 split of November 2025: a
    period is restated only when a later filing repeats it."""
    eps = [
        fact("2022-01-01", "2022-12-31", 9.95, 2022, "FY", "10-K", "2023-01-26"),
        fact("2022-01-01", "2022-12-31", 9.95, 2024, "FY", "10-K", "2025-01-27"),
        fact("2023-01-01", "2023-12-31", 12.03, 2023, "FY", "10-K", "2024-01-26"),
        fact("2023-01-01", "2023-12-31", 12.03, 2024, "FY", "10-K", "2025-01-27"),
        fact("2023-01-01", "2023-12-31", 1.2, 2025, "FY", "10-K", "2026-01-23"),
        fact("2024-01-01", "2024-03-31", 5.28, 2024, "Q1", "10-Q", "2024-04-22"),
        fact("2024-01-01", "2024-03-31", 5.28, 2025, "Q1", "10-Q", "2025-04-18"),
        fact("2024-04-01", "2024-06-30", 4.88, 2024, "Q2", "10-Q", "2024-07-19"),
        fact("2024-04-01", "2024-06-30", 4.88, 2025, "Q2", "10-Q", "2025-07-18"),
        fact("2024-07-01", "2024-09-30", 5.4, 2024, "Q3", "10-Q", "2024-10-18"),
        fact("2024-07-01", "2024-09-30", 5.4, 2025, "Q3", "10-Q", "2025-10-22"),
        fact("2024-01-01", "2024-12-31", 19.83, 2024, "FY", "10-K", "2025-01-27"),
        fact("2024-01-01", "2024-12-31", 1.98, 2025, "FY", "10-K", "2026-01-23"),
        fact("2025-01-01", "2025-03-31", 6.61, 2025, "Q1", "10-Q", "2025-04-18"),
        fact("2025-01-01", "2025-03-31", 0.66, 2026, "Q1", "10-Q", "2026-04-17"),
        fact("2025-04-01", "2025-06-30", 7.19, 2025, "Q2", "10-Q", "2025-07-18"),
        fact("2025-04-01", "2025-06-30", 0.72, 2026, "Q2", "10-Q", "2026-07-17"),
        fact("2025-07-01", "2025-09-30", 5.87, 2025, "Q3", "10-Q", "2025-10-22"),
        fact("2025-07-01", "2025-09-30", 0.59, 2026, "Q3", "10-Q", "2026-10-21"),
        fact("2025-01-01", "2025-12-31", 2.53, 2025, "FY", "10-K", "2026-01-23"),
        fact("2026-01-01", "2026-03-31", 1.23, 2026, "Q1", "10-Q", "2026-04-17"),
    ]
    million = 1_000_000
    income = [
        fact("2022-01-01", "2022-12-31", 4_492 * million, 2022, "FY", "10-K", "2023-01-26"),
        fact("2023-01-01", "2023-12-31", 5_408 * million, 2023, "FY", "10-K", "2024-01-26"),
        fact("2024-01-01", "2024-03-31", 2_332 * million, 2024, "Q1", "10-Q", "2024-04-22"),
        fact("2024-04-01", "2024-06-30", 2_147 * million, 2024, "Q2", "10-Q", "2024-07-19"),
        fact("2024-07-01", "2024-09-30", 2_364 * million, 2024, "Q3", "10-Q", "2024-10-18"),
        fact("2024-01-01", "2024-12-31", 8_712 * million, 2024, "FY", "10-K", "2025-01-27"),
        fact("2025-01-01", "2025-03-31", 2_890 * million, 2025, "Q1", "10-Q", "2025-04-18"),
        fact("2025-04-01", "2025-06-30", 3_125 * million, 2025, "Q2", "10-Q", "2025-07-18"),
        fact("2025-07-01", "2025-09-30", 2_547 * million, 2025, "Q3", "10-Q", "2025-10-22"),
        fact("2025-01-01", "2025-12-31", 10_981 * million, 2025, "FY", "10-K", "2026-01-23"),
        fact("2026-01-01", "2026-03-31", 5_283 * million, 2026, "Q1", "10-Q", "2026-04-17"),
    ]
    return eps, income


def test_every_eps_is_on_todays_share_basis_after_a_stock_split():
    """NFLX split 10 for 1 in November 2025. The review found FY2020-22 at 6.08, 11.24, 9.95
    beside FY2023-25 at 1.20, 1.98, 2.53, and a fourth quarter of 2024 at -13.58."""
    eps, income = split_company()
    company = record("STREAMCO", {"EarningsPerShareDiluted": {"USD/shares": eps}, "NetIncomeLoss": {"USD": income}})
    sec = chart_financials.sec_periods(company)
    years = by_end(sec["annual"])
    # 9.95 was never restated by a later filing: it is divided by the split seen in the periods that were.
    assert years["2022-12-31"]["eps"] == pytest.approx(1.0, abs=0.011)
    assert [years[end]["eps"] for end in ("2023-12-31", "2024-12-31", "2025-12-31")] == [1.2, 1.98, 2.53]
    quarters = by_end(sec["quarterly"])
    assert quarters["2024-03-31"]["eps"] == pytest.approx(0.53, abs=0.006)
    assert quarters["2024-09-30"]["eps"] == pytest.approx(0.54, abs=0.006)
    # The fourth quarter of 2024: 1.98 for the year minus 0.528 + 0.488 + 0.540, not 1.98 minus 15.56.
    assert quarters["2024-12-31"]["eps"] == pytest.approx(0.42, abs=0.011)
    # Restated in the next year's 10-Q, and filed after the split: both are already on today's basis.
    assert (quarters["2025-09-30"]["eps"], quarters["2026-03-31"]["eps"]) == (0.59, 1.23)
    assert quarters["2025-12-31"]["eps"] == pytest.approx(2.53 - 0.66 - 0.72 - 0.59, abs=0.011)


def test_two_splits_in_a_row_are_both_applied():
    """NVDA split 4 for 1 in 2021 and 10 for 1 in 2024: FY2021 was filed as 6.90, then 1.73;
    FY2022 as 3.85 and never restated again; FY2023 as 1.74, then 0.17; FY2024 as 11.93, then 1.19."""
    eps = [
        fact("2020-01-27", "2021-01-31", 6.9, 2021, "FY", "10-K", "2021-02-26"),
        fact("2020-01-27", "2021-01-31", 1.73, 2022, "FY", "10-K", "2022-03-18"),
        fact("2020-01-27", "2021-01-31", 1.73, 2023, "FY", "10-K", "2023-02-24"),
        fact("2021-02-01", "2022-01-30", 3.85, 2022, "FY", "10-K", "2022-03-18"),
        fact("2021-02-01", "2022-01-30", 3.85, 2024, "FY", "10-K", "2024-02-21"),
        fact("2022-01-31", "2023-01-29", 1.74, 2023, "FY", "10-K", "2023-02-24"),
        fact("2022-01-31", "2023-01-29", 1.74, 2024, "FY", "10-K", "2024-02-21"),
        fact("2022-01-31", "2023-01-29", 0.17, 2025, "FY", "10-K", "2025-02-26"),
        fact("2023-01-30", "2023-04-30", 0.82, 2024, "Q1", "10-Q", "2023-05-26"),
        fact("2023-01-30", "2023-04-30", 0.82, 2025, "Q1", "10-Q", "2024-05-29"),
        fact("2023-05-01", "2023-07-30", 2.48, 2024, "Q2", "10-Q", "2023-08-28"),
        fact("2023-05-01", "2023-07-30", 0.25, 2025, "Q2", "10-Q", "2024-08-28"),
        fact("2023-07-31", "2023-10-29", 3.71, 2024, "Q3", "10-Q", "2023-11-21"),
        fact("2023-07-31", "2023-10-29", 0.37, 2025, "Q3", "10-Q", "2024-11-20"),
        fact("2023-01-30", "2024-01-28", 11.93, 2024, "FY", "10-K", "2024-02-21"),
        fact("2023-01-30", "2024-01-28", 1.19, 2025, "FY", "10-K", "2025-02-26"),
        fact("2024-01-29", "2024-04-28", 5.98, 2025, "Q1", "10-Q", "2024-05-29"),
        fact("2024-01-29", "2024-04-28", 0.6, 2026, "Q1", "10-Q", "2025-05-28"),
        fact("2024-04-29", "2024-07-28", 0.67, 2025, "Q2", "10-Q", "2024-08-28"),
        fact("2024-01-29", "2025-01-26", 2.94, 2025, "FY", "10-K", "2025-02-26"),
    ]
    income = [fact("2024-01-29", "2025-01-26", 72_880_000_000, 2025, "FY", "10-K", "2025-02-26")]
    sec = chart_financials.sec_periods(record("CHIPCO", {"EarningsPerShareDiluted": {"USD/shares": eps}, "NetIncomeLoss": {"USD": income}}))
    years = by_end(sec["annual"])
    assert [years[end]["eps"] for end in ("2021-01-31", "2022-01-30", "2023-01-29", "2024-01-28", "2025-01-26")] == [
        pytest.approx(0.17, abs=0.006), pytest.approx(0.385, abs=0.006), 0.17, 1.19, 2.94,
    ]
    quarters = by_end(sec["quarterly"])
    # Filed again in May 2024, days before the split: still on the old basis, so divided by ten.
    assert quarters["2023-04-30"]["eps"] == pytest.approx(0.082, abs=0.003)
    assert (quarters["2023-07-30"]["eps"], quarters["2024-04-28"]["eps"], quarters["2024-07-28"]["eps"]) == (0.25, 0.6, 0.67)
    assert quarters["2024-01-28"]["eps"] == pytest.approx(0.49, abs=0.011)


def test_a_fourth_quarter_eps_is_left_empty_when_the_year_and_its_quarters_are_on_two_share_bases():
    """A split nothing in the record shows (the year restated, its quarters never repeated):
    the year minus the three quarters would be a nonsense EPS beside a real profit."""
    million = 1_000_000
    company = record("ODDSPLIT", {
        "EarningsPerShareDiluted": {"USD/shares": [
            *calendar_quarters(1, 2024, {1: 5.28, 2: 4.88, 3: 5.4}),
            fact("2024-01-01", "2024-12-31", 1.98, 2025, "FY", "10-K", "2026-01-23"),
        ]},
        "NetIncomeLoss": {"USD": [
            *calendar_quarters(million, 2024, {1: 2_332, 2: 2_147, 3: 2_364}),
            fact("2024-01-01", "2024-12-31", 8_712 * million, 2025, "FY", "10-K", "2026-01-23"),
        ]},
    })
    fourth = by_end(chart_financials.sec_periods(company)["quarterly"])["2024-12-31"]
    assert fourth["netIncome"] == 1_869 * million
    assert fourth["eps"] is None


def test_the_filing_currency_is_the_one_most_of_the_facts_carry():
    """BABA files under US-GAAP tags in yuan, with a dollar "convenience translation" of the
    latest year beside it (47 CNY facts, 16 USD). The review saw revenue 148.401B "USD"
    against an estimate of 1023.767B."""
    def years(scale, repeats=1):
        out = []
        for year, value in ((2024, 941_168), (2025, 996_347), (2026, 1_023_670)):
            for repeat in range(repeats if year < 2026 else 1):
                out.append(fact(f"{year - 1}-04-01", f"{year}-03-31", value * scale, year + repeat, "FY", "20-F", f"{year + repeat}-05-20"))
        return out

    company = record("EASTCO", {
        "Revenues": {"CNY": years(1_000_000, repeats=2), "USD": years(145_000)},
        "NetIncomeLoss": {"CNY": years(120_000, repeats=2), "USD": years(17_400)},
    })
    estimates = [
        {"symbol": "EAST", "date": "2027-03-31", "revenueAvg": 1_120_000_000_000, "numAnalystsRevenue": 30},
        {"symbol": "EAST", "date": "2026-03-31", "revenueAvg": 1_023_767_000_000, "numAnalystsRevenue": 30},
        {"symbol": "EAST", "date": "2025-03-31", "revenueAvg": 1_000_000_000_000, "numAnalystsRevenue": 30},
    ]
    dollar_rows = [
        {"date": "2026-11-20", "epsActual": 0.61, "epsEstimate": 0.8, "revenueActual": 35_000_000_000, "upcoming": False, "fiscalQuarter": 2, "fiscalYear": 2027},
        {"date": "2027-02-20", "epsEstimate": 11.7, "revenueEstimate": 273_200_000_000, "upcoming": True},
    ]
    answer = chart_financials.build_financials("EAST", facts=company, earnings=dollar_rows, fmp_estimates=estimates, today=TODAY)
    assert answer["currency"] == "CNY" and answer["quarterly"] == []
    latest = {row["label"]: row for row in answer["annual"]}["FY2026"]
    assert (latest["revenue"], latest["revenueEstimate"], latest["revenueSurprisePct"]) == (1_023_670_000_000, 1_023_767_000_000, -0.01)


def test_estimates_on_another_scale_than_the_filed_figures_are_left_out_for_a_dollar_company_too():
    wrong_scale = [{**row, "revenueAvg": row["revenueAvg"] * 7, "epsAvg": row["epsAvg"] * 7} for row in FMP_YEARS]
    answer = chart_financials.build_financials("JAN", facts=JANCO, earnings=[], fmp_estimates=wrong_scale, today=TODAY)
    assert [row["label"] for row in answer["annual"]] == ["FY2025", "FY2026"]
    assert all(row["revenueEstimate"] is None and row["epsEstimate"] is None and row["revenueSurprisePct"] is None for row in answer["annual"])
    # With nothing reported to compare with, a dollar company's estimates are taken as they come.
    ahead_only = [row for row in FMP_YEARS if row["date"] > "2026-12-31"]
    answer = chart_financials.build_financials("JAN", facts=JANCO, earnings=[], fmp_estimates=ahead_only, today=TODAY)
    assert [(row["label"], row["revenueEstimate"]) for row in answer["annual"] if row["estimate"]][0] == ("FY2027", 2_000_000_000)


def test_two_dates_for_one_report_to_come_never_make_two_quarters():
    """UNH: one provider dated the next report 2027-01-20, the other 2027-01-25. The second
    copy was shown as Q1 FY2027 with Q4's numbers, and the real Q1 estimate (8.26) was lost."""
    company = record("HEALTHCO", {"Revenues": {"USD": [
        fact("2025-01-01", "2025-12-31", 440, 2025, "FY", "10-K", "2026-02-20"),
        *calendar_quarters(1, 2026, {1: 110, 2: 111, 3: 113}),
    ]}})
    rows = [
        {"date": "2026-10-20", "epsActual": 2.9, "epsEstimate": 2.8, "upcoming": False},
        {"date": "2027-01-20", "epsEstimate": 2.28, "upcoming": True},
        {"date": "2027-01-25", "epsEstimate": 2.2901, "revenueEstimate": 113_449_000_000, "upcoming": True, "fiscalQuarter": 4, "fiscalYear": 2026},
        {"date": "2027-04-19", "epsEstimate": 8.2565, "upcoming": True, "fiscalQuarter": 1, "fiscalYear": 2027},
    ]
    answer = chart_financials.build_financials("HLTH", facts=company, earnings=rows, today=TODAY)
    coming = [row for row in answer["quarterly"] if row["estimate"]]
    assert [(row["label"], row["periodEnd"], row["reportDate"], row["epsEstimate"]) for row in coming] == [
        ("Q4 FY2026", "2026-12-31", "2027-01-20", 2.28), ("Q1 FY2027", "2027-03-31", "2027-04-19", 8.2565),
    ]
    # What the first copy lacked is taken from the second.
    assert coming[0]["revenueEstimate"] == 113_449_000_000
    # No report is dated before the end of its own quarter.
    assert all(row["reportDate"] > row["periodEnd"] for row in coming)


def test_a_quarters_revenue_is_the_figure_the_estimate_is_compared_with():
    """COST Q4 FY2026: the earnings row says 93.873B against 94.967B expected (a miss); the
    filings add membership fees (95.723B), which read as a beat on the board."""
    company = record("CLUBCO", {"Revenues": {"USD": [
        fact("2025-01-01", "2025-12-31", 300_000, 2025, "FY", "10-K", "2026-02-20"),
        *calendar_quarters(1, 2026, {1: 70_000, 2: 71_000, 3: 95_723}),
    ]}, "NetIncomeLoss": {"USD": calendar_quarters(1, 2026, {3: 2_871.69})}})
    rows = [
        {"date": "2026-07-25", "epsActual": 4.1, "epsEstimate": 4.0, "upcoming": False},
        {"date": "2026-10-24", "epsActual": 5.9, "epsEstimate": 5.8, "revenueActual": 93_873, "revenueEstimate": 94_967, "upcoming": False},
    ]
    answer = chart_financials.build_financials("CLUB", facts=company, earnings=rows, today=TODAY)
    quarters = {row["label"]: row for row in answer["quarterly"]}
    third = quarters["Q3 FY2026"]
    assert (third["revenue"], third["revenueEstimate"], third["revenueSurprisePct"]) == (93_873, 94_967, -1.15)
    # The margin is worked out from the revenue the row shows (second review, 2026-11-29).
    assert third["netMarginPct"] == 3.1
    # An earnings row with no revenue of its own leaves the filed figure.
    assert quarters["Q2 FY2026"]["revenue"] == 71_000


def test_a_years_eps_is_the_one_the_company_filed():
    """AAPL FY2026: the 10-K says 8.98; four provider quarters summed to 8.93, shown as
    "adjusted" with a surprise. The filed figure stays, and has no surprise."""
    finnhub = [
        {"symbol": "JAN", "actual": 2.4, "estimate": 2.3, "year": 2026, "quarter": quarter} for quarter in (1, 2, 3, 4)
    ]
    answer = chart_financials.build_financials(
        "JAN", facts=JANCO, earnings=JANCO_EARNINGS, finnhub_quarters=finnhub, fmp_estimates=FMP_YEARS, today=TODAY,
    )
    year = {row["label"]: row for row in answer["annual"]}["FY2026"]
    assert (year["eps"], year["epsBasis"], year["epsEstimate"], year["epsSurprisePct"]) == (10.0, "gaap", 9.6, None)


def test_a_year_with_no_filed_eps_shows_the_sum_of_its_four_quarters():
    no_eps = {"entityName": "JANCO CORP", "facts": {"us-gaap": {
        tag: node for tag, node in JANCO["facts"]["us-gaap"].items() if tag != "EarningsPerShareDiluted"
    }}}
    finnhub = [
        {"symbol": "JAN", "actual": 2.5, "estimate": 2.4, "year": 2026, "quarter": quarter} for quarter in (1, 2, 3, 4)
    ]
    answer = chart_financials.build_financials(
        "JAN", facts=no_eps, earnings=JANCO_EARNINGS, finnhub_quarters=finnhub, fmp_estimates=FMP_YEARS, today=TODAY,
    )
    year = {row["label"]: row for row in answer["annual"]}["FY2026"]
    assert (year["eps"], year["epsBasis"], year["epsEstimate"], year["epsSurprisePct"]) == (10.0, "adjusted", 9.6, 4.17)


def test_a_reported_quarter_missing_from_the_filings_still_gets_its_row():
    """XOM (a new SEC registrant number): the filings had Q2 and Q3 of 2025 and of 2026 only.
    The reports of 2026-01-30 (1.71, 82.3B) and 2026-05-01 (1.16, 85.1B) were dropped."""
    company = record("OILCO", {"Revenues": {"USD": [
        fact("2025-04-01", "2025-06-30", 81_506, 2026, "Q2", "10-Q", "2026-08-03"),
        fact("2025-07-01", "2025-09-30", 85_294, 2026, "Q3", "10-Q", "2026-11-02"),
        fact("2026-04-01", "2026-06-30", 116_017, 2026, "Q2", "10-Q", "2026-08-03"),
        fact("2026-07-01", "2026-09-30", 113_164, 2026, "Q3", "10-Q", "2026-11-02"),
    ]}})
    rows = [
        {"date": "2025-10-31", "epsActual": 1.88, "epsEstimate": 1.82, "revenueActual": 85_294, "upcoming": False},
        {"date": "2026-01-30", "epsActual": 1.71, "epsEstimate": 1.68, "revenueActual": 82_300, "upcoming": False},
        {"date": "2026-05-01", "epsActual": 1.16, "epsEstimate": 1.02, "revenueActual": 85_100, "upcoming": False},
        {"date": "2026-07-31", "epsActual": 2.3, "epsEstimate": 2.1, "revenueActual": 116_017, "upcoming": False},
        {"date": "2026-10-30", "epsActual": 2.2, "epsEstimate": 2.0, "revenueActual": 113_164, "upcoming": False},
    ]
    answer = chart_financials.build_financials("OIL", facts=company, earnings=rows, today=TODAY)
    assert [(row["periodEnd"], row["reportDate"], row["eps"], row["revenue"]) for row in answer["quarterly"]] == [
        ("2025-06-30", None, None, 81_506),
        ("2025-09-30", "2025-10-31", 1.88, 85_294),
        ("2025-12-31", "2026-01-30", 1.71, 82_300),
        ("2026-03-31", "2026-05-01", 1.16, 85_100),
        ("2026-06-30", "2026-07-31", 2.3, 116_017),
        ("2026-09-30", "2026-10-30", 2.2, 113_164),
    ]
    assert [row["label"] for row in answer["quarterly"]] == ["Q2 FY2025", "Q3 FY2025", "Q4 FY2025", "Q1 FY2026", "Q2 FY2026", "Q3 FY2026"]


def test_quarters_on_the_far_side_of_a_hole_are_not_shown_beside_the_recent_ones():
    """FIG (IPO 2025): Q3 FY2024 was followed directly by Q1 FY2025, 182 days apart, with no sign of the gap."""
    company = record("NEWLIST", {"Revenues": {"USD": [
        *calendar_quarters(1, 2024, {1: 150, 2: 160, 3: 170}),
        *calendar_quarters(1, 2025, {1: 190, 2: 200, 3: 210}),
    ]}})
    answer = chart_financials.build_financials("NEWL", facts=company, earnings=[], today=TODAY)
    assert [row["periodEnd"] for row in answer["quarterly"]] == ["2025-03-31", "2025-06-30", "2025-09-30"]


def test_a_later_rounded_mention_does_not_replace_the_figure_the_report_gave():
    """JPM: the 10-K says 58,471,000,000 for 2024; the proxy statement filed later says 58.5 billion."""
    million = 1_000_000
    company = record("BANKCO", {"NetIncomeLoss": {"USD": [
        *calendar_quarters(million, 2024, {1: 13_419, 2: 18_149, 3: 12_898}),
        fact("2024-01-01", "2024-12-31", 58_471 * million, 2024, "FY", "10-K", "2025-02-14"),
        fact("2024-01-01", "2024-12-31", 58_471 * million, 2025, "FY", "10-K", "2026-02-13"),
        fact("2024-01-01", "2024-12-31", 58_500 * million, None, None, "DEF 14A", "2026-04-06"),
        # A real restatement (more than a rounding, or just as exact) still wins.
        fact("2023-01-01", "2023-12-31", 49_552 * million, 2023, "FY", "10-K", "2024-02-16"),
        fact("2023-01-01", "2023-12-31", 49_261 * million, 2024, "FY", "10-K", "2025-02-14"),
    ]}})
    sec = chart_financials.sec_periods(company)
    years = by_end(sec["annual"])
    assert years["2024-12-31"]["netIncome"] == 58_471 * million
    assert years["2023-12-31"]["netIncome"] == 49_261 * million
    assert by_end(sec["quarterly"])["2024-12-31"]["netIncome"] == 14_005 * million


def test_a_year_that_has_already_ended_is_never_shown_as_a_year_to_come():
    """TSM: FY2025 ended 2025-12-31 with no filing for it in the SEC record yet, and was shown
    as an estimate year eleven months later."""
    company = record("LATECO", {"Revenues": {"USD": [
        fact("2024-01-01", "2024-12-31", 2_894, 2024, "FY", "20-F", "2025-04-17"),
    ]}})
    estimates = [
        {"symbol": "LATE", "date": "2027-12-31", "revenueAvg": 7_585, "numAnalystsRevenue": 24},
        {"symbol": "LATE", "date": "2026-12-31", "revenueAvg": 5_472, "numAnalystsRevenue": 23},
        {"symbol": "LATE", "date": "2025-12-31", "revenueAvg": 3_806, "numAnalystsRevenue": 19},
        {"symbol": "LATE", "date": "2024-12-31", "revenueAvg": 2_903, "numAnalystsRevenue": 18},
    ]
    answer = chart_financials.build_financials("LATE", facts=company, fmp_estimates=estimates, today=TODAY)
    assert [(row["label"], row["periodEnd"], row["estimate"]) for row in answer["annual"]] == [
        ("FY2024", "2024-12-31", False),   # FY2026 does not follow FY2024: no years to come until FY2025 is on file
    ]
    # A year that has only just ended is still waiting for its annual report (ADBE's FY2026
    # ended 2026-11-27 and is reported in mid December): it stays, as an estimate.
    just_ended = chart_financials.build_financials("LATE", facts=company, fmp_estimates=estimates, today=date(2026, 1, 20))
    assert [(row["label"], row["estimate"]) for row in just_ended["annual"]] == [
        ("FY2024", False), ("FY2025", True), ("FY2026", True), ("FY2027", True),
    ]
    much_later = chart_financials.build_financials("LATE", facts=company, fmp_estimates=estimates, today=date(2026, 5, 15))
    assert [row["label"] for row in much_later["annual"]] == ["FY2024"]   # FY2026 does not follow FY2024


def test_a_quarter_to_come_ends_a_year_after_the_same_quarter_of_last_year():
    """COST's quarters are 12, 12, 12 and 16 weeks: its coming Q1 and Q2 ends were shown as
    2026-11-29 and 2027-02-28 (13 weeks each); last year's were 2025-11-23 and 2026-02-15."""
    company = record("WEEKCO", {"Revenues": {"USD": [
        fact("2024-09-02", "2025-08-31", 275_000, 2025, "FY", "10-K", "2025-10-08"),
        fact("2025-09-01", "2025-11-23", 67_307, 2026, "Q1", "10-Q", "2025-12-17"),
        fact("2025-11-24", "2026-02-15", 69_597, 2026, "Q2", "10-Q", "2026-03-11"),
        fact("2026-02-16", "2026-05-10", 70_527, 2026, "Q3", "10-Q", "2026-06-03"),
        fact("2025-09-01", "2026-08-30", 303_154, 2026, "FY", "10-K", "2026-10-07"),
    ]}})
    rows = [
        {"date": "2026-09-24", "epsActual": 5.9, "epsEstimate": 5.8, "upcoming": False},
        {"date": "2026-12-10", "epsEstimate": 4.6, "upcoming": True},
        {"date": "2027-03-04", "epsEstimate": 4.7, "upcoming": True},
    ]
    answer = chart_financials.build_financials("WEEK", facts=company, earnings=rows, today=TODAY)
    assert [(row["label"], row["periodEnd"], row["estimate"]) for row in answer["quarterly"]][-3:] == [
        ("Q4 FY2026", "2026-08-30", False), ("Q1 FY2027", "2026-11-22", True), ("Q2 FY2027", "2027-02-14", True),
    ]
    # KO closes three quarters on a Friday and the year on 31 December: the coming Q4 ends 31 December again.
    friday = record("FRIDAYCO", {"Revenues": {"USD": [
        fact("2025-01-01", "2025-12-31", 47_900, 2025, "FY", "10-K", "2026-02-20"),
        fact("2025-01-01", "2025-03-28", 11_100, 2025, "Q1", "10-Q", "2025-04-30"),
        fact("2025-03-29", "2025-06-27", 12_500, 2025, "Q2", "10-Q", "2025-07-30"),
        fact("2025-06-28", "2025-09-26", 12_500, 2025, "Q3", "10-Q", "2025-10-29"),
        fact("2026-01-01", "2026-04-03", 12_500, 2026, "Q1", "10-Q", "2026-04-30"),
        fact("2026-04-04", "2026-07-03", 13_400, 2026, "Q2", "10-Q", "2026-07-30"),
        fact("2026-07-04", "2026-10-02", 13_400, 2026, "Q3", "10-Q", "2026-10-29"),
    ]}})
    answer = chart_financials.build_financials("FRI", facts=friday, earnings=[{"date": "2027-02-08", "epsEstimate": 0.6, "upcoming": True}], today=TODAY)
    assert [(row["label"], row["periodEnd"]) for row in answer["quarterly"]][-1:] == [("Q4 FY2026", "2026-12-31")]


def test_the_earnings_rows_failing_raises_so_the_read_is_tried_again_soon():
    """A provider outage must not be kept for half a day as "this company has no reports"."""
    def broken(ticker):
        raise OSError("FMP TimeoutError; Finnhub TimeoutError")

    request, _asked = reader()
    with pytest.raises(OSError):
        chart_financials.fetch_financials("JAN", company_facts=lambda ticker: JANCO, earnings_rows=broken, request=request, today=TODAY)


# ---- second review, 2026-11-29 -----------------------------------------------------


def test_a_proxy_statement_repeating_the_profit_in_millions_is_not_read():
    # ANET: the DEF 14A "pay versus performance" table gives the year's profit as 3511 (millions),
    # filed after the 10-K, and used to win as the latest filed.
    rows = flow(500_000) + [fact("2025-01-27", "2026-01-25", 500, 2026, "FY", "DEF 14A", "2026-04-16")]
    company = record("PROXY CORP", {"Revenues": {"USD": flow(1_000_000)}, "NetIncomeLoss": {"USD": rows}})
    years = by_end(chart_financials.sec_periods(company)["annual"])
    assert years["2026-01-25"]["netIncome"] == 500_000_000


def test_a_yearly_estimate_far_from_the_filed_revenue_is_not_compared():
    # GE: old years are restated without the businesses it spun off, the estimate was for the whole company.
    estimates = [dict(FMP_YEARS[-1], revenueAvg=1_500_000_000), FMP_YEARS[-2]]
    answer = chart_financials.build_financials("JAN", facts=JANCO, earnings=[], fmp_estimates=estimates, today=TODAY)
    years = {row["label"]: row for row in answer["annual"]}
    assert (years["FY2025"]["revenueEstimate"], years["FY2025"]["revenueSurprisePct"]) == (None, None)
    assert years["FY2026"]["revenueSurprisePct"] == 2.04


def test_years_to_come_are_only_shown_when_they_follow_the_last_filed_year():
    # TSM: fiscal 2025 is not in the SEC record, so FY2026 must not sit right after FY2024.
    estimates = [
        {"symbol": "JAN", "date": "2029-01-25", "revenueAvg": 3_000_000_000, "epsAvg": 30.0, "numAnalystsRevenue": 30, "numAnalystsEps": 30},
        {"symbol": "JAN", "date": "2028-01-25", "revenueAvg": 2_500_000_000, "epsAvg": 25.0, "numAnalystsRevenue": 35, "numAnalystsEps": 30},
    ]
    answer = chart_financials.build_financials("JAN", facts=JANCO, earnings=[], fmp_estimates=estimates, today=TODAY)
    assert [row["label"] for row in answer["annual"]] == ["FY2025", "FY2026"]


def test_a_quarters_margin_is_worked_out_from_the_revenue_the_row_shows():
    earnings = [dict(JANCO_EARNINGS[0], revenueActual=400_000_000)]
    quarters = chart_financials.build_financials("JAN", facts=JANCO, earnings=earnings, today=TODAY)["quarterly"]
    row = next(item for item in quarters if item["periodEnd"] == "2026-07-26")
    assert (row["revenue"], row["netIncome"]) == (400_000_000, 225_000_000)
    assert row["netMarginPct"] == pytest.approx(56.2, abs=0.1)
