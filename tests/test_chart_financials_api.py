"""Integration (2026-11-29, chart financials and the AI earnings summary): the
real GET /api/chart-financials and GET /api/ai/earnings-summary over HTTP, with
the real modules behind them. Only what leaves the PC is faked: the SEC, the
two earnings providers and the AI model."""

from __future__ import annotations

import json
import threading
import time

import pytest

from agents import ai_endpoints, ai_provider
from api_harness import api_server, running_api
from test_chart_financials import FMP_YEARS as JAN_YEARS, JANCO

SYMBOL = "ZJAN"  # not a real ticker
BOOKS = ("_chart_earnings_book", "_chart_financials_book", "_chart_sec_client")
FMP_YEARS = [{**row, "symbol": SYMBOL} for row in JAN_YEARS]  # rows named for another ticker are left out

FMP_EARNINGS = [
    {"symbol": SYMBOL, "date": "2099-02-24", "epsActual": None, "epsEstimated": 5.9, "revenueActual": None, "revenueEstimated": 590_000_000},
    {"symbol": SYMBOL, "date": "2026-11-17", "epsActual": 5.2, "epsEstimated": 5.0, "revenueActual": 520_000_000, "revenueEstimated": 500_000_000},
    {"symbol": SYMBOL, "date": "2026-08-26", "epsActual": 4.6, "epsEstimated": 4.4, "revenueActual": 450_000_000, "revenueEstimated": 440_000_000},
]
FINNHUB_CALENDAR = {"earningsCalendar": [
    {"symbol": SYMBOL, "date": "2099-05-18", "hour": "", "quarter": 1, "year": 2028, "epsEstimate": 6.4, "epsActual": None,
     "revenueEstimate": 640_000_000, "revenueActual": None},
    {"symbol": SYMBOL, "date": "2099-02-23", "hour": "amc", "quarter": 4, "year": 2027, "epsEstimate": 5.95, "epsActual": None,
     "revenueEstimate": 595_000_000, "revenueActual": None},
    {"symbol": SYMBOL, "date": "2026-11-17", "hour": "amc", "quarter": 3, "year": 2027, "epsEstimate": 5.05, "epsActual": 5.2,
     "revenueEstimate": 505_000_000, "revenueActual": 520_000_000},
]}
FINNHUB_QUARTERS = [{"symbol": SYMBOL, "actual": 4.1, "estimate": 3.9, "year": 2027, "quarter": 1, "period": "2026-06-30"}]

SUBMISSIONS = {"cik": "0000000777", "filings": {"recent": {
    "form": ["8-K", "10-Q"], "filingDate": ["2026-11-17", "2026-08-26"],
    "accessionNumber": ["0000000777-26-000088", "0000000777-26-000075"], "items": ["2.02,9.01", ""],
    "primaryDocument": ["zjan-20261117.htm", "zjan-20260726.htm"],
}}}
FOLDER = "https://www.sec.gov/Archives/edgar/data/777/000000077726000088/"
FOLDER_INDEX = {"directory": {"item": [
    {"name": "zjan-20261117.htm", "size": "26811"}, {"name": "q3fy27pr.htm", "size": "348063"}, {"name": "R1.htm", "size": "38221"},
]}}
RELEASE_HTML = (
    b"<html><head><style>p {margin: 0}</style></head><body><p>Zjan Announces Third Quarter Fiscal 2027 Results</p>"
    b"<table><tr><td>Revenue</td><td>$</td><td>520</td></tr></table></body></html>"
)


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    ai_endpoints.invalidate()
    for name in BOOKS:
        api_server.STATE.__dict__.pop(name, None)
    monkeypatch.setenv("FMP_API_KEY", "test-only-not-a-key")
    monkeypatch.setenv("FINNHUB_API_KEY", "test-only-not-a-key")
    yield
    ai_endpoints.invalidate()
    for name in BOOKS:
        api_server.STATE.__dict__.pop(name, None)


class Outside:
    """Everything the two routes read from outside the PC, with a record of what was asked."""

    def __init__(self, monkeypatch, *, facts=JANCO, estimates=FMP_YEARS, earnings=FMP_EARNINGS, calendar=FINNHUB_CALENDAR):
        self.asked: list[str] = []
        self.sec: list[str] = []
        self.gate = threading.Event()
        self.gate.set()
        self.facts, self.estimates, self.earnings, self.calendar = facts, estimates, earnings, calendar
        self.filings = SUBMISSIONS
        self.files = {FOLDER + "index.json": json.dumps(FOLDER_INDEX).encode(), FOLDER + "q3fy27pr.htm": RELEASE_HTML}
        state = api_server.DashboardState
        monkeypatch.setattr(state, "_earnings_calendar_request", staticmethod(self.request))
        monkeypatch.setattr(state, "_sec_company_facts", lambda _self, symbol: self.company_facts(symbol))
        monkeypatch.setattr(state, "_sec_submissions", lambda _self, symbol: self.submissions(symbol))
        monkeypatch.setattr(state, "_sec_fetch", lambda _self, url: self.fetch(url))

    def request(self, url):
        path = url.split("?")[0]
        self.asked.append(path)
        if path.endswith("/stable/earnings"):
            answer = self.earnings
        elif path.endswith("/analyst-estimates"):
            answer = self.estimates
        elif path.endswith("/calendar/earnings"):
            answer = self.calendar
        else:
            answer = FINNHUB_QUARTERS
        if isinstance(answer, Exception):
            raise answer
        return answer

    def company_facts(self, symbol):
        self.sec.append(f"facts:{symbol}")
        self.gate.wait(20)
        if isinstance(self.facts, Exception):
            raise self.facts
        return self.facts

    def submissions(self, symbol):
        self.sec.append(f"submissions:{symbol}")
        return self.filings

    def fetch(self, url):
        self.sec.append(url)
        if url in self.files:
            return self.files[url]
        raise AssertionError(f"unexpected SEC request {url}")


def settled(api, path):
    for _ in range(60):
        status, body = api.get(path)
        if not body.get("pending"):
            return status, body
        time.sleep(0.25)
    raise AssertionError(f"{path} never finished")


# ---- GET /api/chart-financials ---------------------------------------------------


def test_the_first_read_answers_pending_and_then_the_whole_table(monkeypatch):
    outside = Outside(monkeypatch)
    outside.gate.clear()  # the SEC is slow
    with running_api() as api:
        status, first = api.get(f"/api/chart-financials?symbol={SYMBOL.lower()}")
        assert status == 200
        assert (first["symbol"], first["available"], first["pending"], first["annual"], first["quarterly"]) == (SYMBOL, False, True, [], [])
        assert first["reason"]
        outside.gate.set()
        status, body = settled(api, f"/api/chart-financials?symbol={SYMBOL}")
        again_status, again = api.get(f"/api/chart-financials?symbol={SYMBOL}")
    assert status == 200 and again_status == 200
    assert (body["symbol"], body["available"], body["pending"], body["reason"]) == (SYMBOL, True, False, "")
    assert (body["name"], body["currency"], body["sources"]) == ("JANCO CORP", "USD", ["SEC filings", "Finnhub", "FMP"])
    assert [row["label"] for row in body["annual"]] == ["FY2025", "FY2026", "FY2027", "FY2028", "FY2029"]
    year = body["annual"][1]
    assert (year["periodEnd"], year["revenue"], year["netIncome"], year["netMarginPct"], year["eps"], year["epsBasis"]) == (
        "2026-01-25", 1_000_000_000, 500_000_000, 50.0, 10.0, "gaap",
    )
    assert (year["revenueEstimate"], year["revenueSurprisePct"], body["annual"][3]["analysts"]) == (980_000_000, 2.04, 35)
    quarters = {row["label"]: row for row in body["quarterly"]}
    assert list(quarters) == [
        "Q1 FY2026", "Q2 FY2026", "Q3 FY2026", "Q4 FY2026", "Q1 FY2027", "Q2 FY2027", "Q3 FY2027", "Q4 FY2027", "Q1 FY2028",
    ]
    # The quarter reported on 2026-11-17 is not at the SEC yet: it comes from the earnings row, with its fiscal label.
    third = quarters["Q3 FY2027"]
    assert (third["periodEnd"], third["estimate"], third["reportDate"], third["timingCode"], third["timing"]) == (
        "2026-10-25", False, "2026-11-17", "amc", "After market close",
    )
    assert (third["revenue"], third["eps"], third["epsBasis"], third["epsEstimate"], third["epsSurprisePct"]) == (520_000_000, 5.2, "adjusted", 5.0, 4.0)
    assert quarters["Q1 FY2027"]["eps"] == 4.1  # the second provider's last four quarters
    assert [(row["label"], row["estimate"], row["epsEstimate"]) for row in body["quarterly"][-2:]] == [
        ("Q4 FY2027", True, 5.9), ("Q1 FY2028", True, 6.4),
    ]
    # Every row has every field the screen reads.
    fields = {"label", "fiscalYear", "periodEnd", "estimate", "revenue", "netIncome", "netMarginPct", "eps", "epsBasis",
              "epsEstimate", "revenueEstimate", "epsSurprisePct", "revenueSurprisePct", "assets", "liabilities", "analysts"}
    assert all(set(row) == fields for row in body["annual"])
    assert all(set(row) == fields | {"fiscalQuarter", "reportDate", "timingCode", "timing", "estimatedDate"} for row in body["quarterly"])
    # Read once and kept: the second answer made no new request.
    assert again == body
    assert outside.sec == [f"facts:{SYMBOL}"]
    assert sorted(outside.asked) == sorted([
        "https://financialmodelingprep.com/stable/earnings", "https://finnhub.io/api/v1/calendar/earnings",
        "https://finnhub.io/api/v1/stock/earnings", "https://financialmodelingprep.com/stable/analyst-estimates",
    ])


def test_the_yearly_estimates_provider_refusing_still_gives_the_filed_table(monkeypatch):
    Outside(monkeypatch, estimates=OSError("HTTP Error 402: Payment Required"), earnings=OSError("HTTP Error 402: Payment Required"))
    with running_api() as api:
        status, body = settled(api, f"/api/chart-financials?symbol={SYMBOL}")
    assert status == 200 and body["available"] is True
    assert [row["label"] for row in body["annual"]] == ["FY2025", "FY2026"]
    assert body["sources"] == ["SEC filings", "Finnhub"]
    # The other provider still names the reported quarter and the two to come.
    assert [row["label"] for row in body["quarterly"]][-3:] == ["Q3 FY2027", "Q4 FY2027", "Q1 FY2028"]


def test_a_fund_an_index_and_a_future_answer_in_plain_words(monkeypatch):
    outside = Outside(monkeypatch, facts=None, estimates=[], earnings=[], calendar={"earningsCalendar": []})
    with running_api() as api:
        status, fund = settled(api, "/api/chart-financials?symbol=ZETF")
        asked_for_the_fund = list(outside.sec)
        _status, index = api.get("/api/chart-financials?symbol=%24SPX")
        _status, future = api.get("/api/chart-financials?symbol=%2FES")
        _status, nothing = api.get("/api/chart-financials")
    assert status == 200
    assert (fund["symbol"], fund["available"], fund["pending"], fund["annual"], fund["quarterly"]) == ("ZETF", False, False, [], [])
    assert "ZETF" in fund["reason"] and "fund" in fund["reason"]
    assert index["available"] is False and "index" in index["reason"] and index["pending"] is False
    assert future["available"] is False and "future" in future["reason"]
    assert nothing["available"] is False and nothing["reason"]
    # An index or a future is never looked up. A fund's filings list is read once (2026-11-29: a company no
    # provider lists, like HUT, gets its past reports from its SEC results filings; a fund has none).
    assert outside.sec == asked_for_the_fund
    assert sorted(asked_for_the_fund) == ["facts:ZETF", "submissions:ZETF"]


def test_the_sec_not_answering_is_said_and_not_kept_as_no_data(monkeypatch):
    outside = Outside(monkeypatch, facts=OSError("timed out"))
    with running_api() as api:
        status, body = settled(api, f"/api/chart-financials?symbol={SYMBOL}")
    assert status == 200
    assert (body["available"], body["pending"], body["annual"]) == (False, False, [])
    assert "could not be read" in body["reason"]
    assert outside.sec == [f"facts:{SYMBOL}"]


# ---- GET /api/ai/earnings-summary ------------------------------------------------


class FakeProvider:
    name = "fake"

    def __init__(self):
        self.calls = []

    def available(self):
        return True

    def complete(self, *, system, user, max_tokens=2000, schema=None):
        self.calls.append(user)
        return {"ok": True, "data": {
            "headline": "Q3 revenue rose to $520 million",
            "bullets": ["Q3 fiscal 2027 revenue was $520 million.", "Earnings per share were $5.20."],
        }}


def test_the_summary_of_a_past_report_is_written_from_the_press_release(monkeypatch):
    outside = Outside(monkeypatch)
    provider = FakeProvider()
    monkeypatch.setattr(ai_provider, "get_provider", lambda *args, **kwargs: provider)
    path = f"/api/ai/earnings-summary?symbol={SYMBOL.lower()}&date=2026-11-17"
    with running_api() as api:
        status, body = settled(api, path)
        again_status, again = settled(api, path)
    assert status == 200 and again_status == 200
    assert (body["available"], body["pending"], body["symbol"], body["date"]) == (True, False, SYMBOL, "2026-11-17")
    assert body["headline"] == "Q3 revenue rose to $520 million"
    assert body["bullets"] == ["Q3 fiscal 2027 revenue was $520 million.", "Earnings per share were $5.20."]
    assert (body["filingUrl"], body["form"]) == (FOLDER + "q3fy27pr.htm", "8-K")
    assert again["headline"] == body["headline"]
    # One model call for the two reads; it was shown the release text and the report's numbers.
    assert len(provider.calls) == 1
    assert "Zjan Announces Third Quarter Fiscal 2027 Results" in provider.calls[0] and "Revenue | $520" in provider.calls[0]
    assert "$5.20 against $5.00 expected" in provider.calls[0]
    # The SEC was asked for the filing list, the folder and the release, once each.
    assert outside.sec == [f"submissions:{SYMBOL}", FOLDER + "index.json", FOLDER + "q3fy27pr.htm"]


def test_a_date_that_is_not_a_past_report_asks_neither_the_sec_nor_the_ai(monkeypatch):
    outside = Outside(monkeypatch)
    provider = FakeProvider()
    monkeypatch.setattr(ai_provider, "get_provider", lambda *args, **kwargs: provider)
    with running_api() as api:
        answers = {
            "another day": settled(api, f"/api/ai/earnings-summary?symbol={SYMBOL}&date=2026-11-18"),
            "a report still to come": settled(api, f"/api/ai/earnings-summary?symbol={SYMBOL}&date=2099-02-23"),
            "not a date": settled(api, f"/api/ai/earnings-summary?symbol={SYMBOL}&date=last-week"),
            "no date": settled(api, f"/api/ai/earnings-summary?symbol={SYMBOL}"),
            "no symbol": settled(api, "/api/ai/earnings-summary?date=2026-11-17"),
            "an index": settled(api, "/api/ai/earnings-summary?symbol=%24SPX&date=2026-11-17"),
        }
    for name, (status, body) in answers.items():
        assert status == 200, name
        assert (body["available"], body["pending"], body["headline"], body["bullets"], body["filingUrl"]) == (False, False, "", [], ""), name
        assert body["reason"], name
    assert "2026-11-18" in answers["another day"][1]["reason"]
    assert outside.sec == [] and provider.calls == []


def test_with_no_ai_key_the_summary_is_off_and_the_sec_is_not_asked(monkeypatch):
    outside = Outside(monkeypatch)
    monkeypatch.setattr(ai_provider, "get_provider", lambda *args, **kwargs: None)
    with running_api() as api:
        status, body = settled(api, f"/api/ai/earnings-summary?symbol={SYMBOL}&date=2026-11-17")
    assert status == 200
    assert body["available"] is False and "off" in body["reason"] and body["bullets"] == []
    assert outside.sec == []


def test_a_report_with_no_press_release_at_the_sec_says_so_without_a_model_call(monkeypatch):
    outside = Outside(monkeypatch)
    provider = FakeProvider()
    monkeypatch.setattr(ai_provider, "get_provider", lambda *args, **kwargs: provider)
    with running_api() as api:
        # The August report: this company's filing list has no results 8-K near that date.
        status, body = settled(api, f"/api/ai/earnings-summary?symbol={SYMBOL}&date=2026-08-26")
    assert status == 200
    assert body["available"] is False and "press release" in body["reason"]
    assert provider.calls == [] and outside.sec == [f"submissions:{SYMBOL}"]


# ---- 2026-11-29 review: outages, the wrong exhibit, report day, old reports ---------


def test_an_earnings_provider_outage_is_not_kept_as_this_company_has_no_reports(monkeypatch):
    """Both earnings providers timing out gave a table with no latest quarter, no report dates
    and no quarters to come, and the financials book kept it for 12 hours."""
    outside = Outside(monkeypatch, earnings=OSError("timed out"), calendar=OSError("timed out"))
    path = f"/api/chart-financials?symbol={SYMBOL}"
    with running_api() as api:
        status, during = settled(api, path)
        book = api_server.STATE.__dict__["_chart_financials_book"]
        kept_as_a_failure = bool(book._entries[SYMBOL][2])
        # The providers are back, and the short wait after a failed read (5 minutes in the app) is over.
        outside.earnings, outside.calendar = FMP_EARNINGS, FINNHUB_CALENDAR
        for name in ("_chart_earnings_book", "_chart_financials_book"):
            api_server.STATE.__dict__[name].error_ttl = 0.0
        after_status, after = settled(api, path)
    assert status == 200 and after_status == 200
    assert (during["available"], during["pending"], during["quarterly"]) == (False, False, [])
    assert "could not be read" in during["reason"]
    assert kept_as_a_failure and book.error_ttl < book.ttl
    assert after["available"] is True
    assert [(row["label"], row["estimate"]) for row in after["quarterly"]][-3:] == [
        ("Q3 FY2027", False), ("Q4 FY2027", True), ("Q1 FY2028", True),
    ]
    assert after["quarterly"][-3]["reportDate"] == "2026-11-17"


class FakeAI:
    name = "fake"

    def __init__(self):
        self.calls = []

    def available(self):
        return True

    def complete(self, *, system, user, max_tokens=2000, schema=None):
        self.calls.append(user)
        return {"ok": True, "data": {"headline": "Q3 revenue rose to $520 million", "bullets": ["Revenue was $520 million."]}}


def test_a_first_pick_that_is_another_exhibit_is_passed_over_for_the_press_release(monkeypatch):
    """Goldman Sachs 2026-10-13: the page picked by its name started "EX-99.2 ... Brand Colors"
    (the slide deck); the summary was written from it and the link pointed at it."""
    outside = Outside(monkeypatch)
    outside.files = {
        FOLDER + "index.json": json.dumps({"directory": {"item": [
            {"name": "zjan-20261117.htm", "size": "26811"}, {"name": "a3q27zjanpresentation.htm", "size": "900000"},
            {"name": "a3q27zjanresults.htm", "size": "42768"}, {"name": "R1.htm", "size": "38221"},
        ]}}).encode(),
        FOLDER + "a3q27zjanpresentation.htm": b"<DOCUMENT><TYPE>EX-99.2<html><body><p>114:151:197 255:255:255 Brand Colors</p></body></html>",
        FOLDER + "a3q27zjanresults.htm": b"<DOCUMENT><TYPE>EX-99.1\n<html><body><p>Zjan Reports Third Quarter Earnings</p></body></html>",
    }
    provider = FakeAI()
    monkeypatch.setattr(ai_provider, "get_provider", lambda *args, **kwargs: provider)
    with running_api() as api:
        status, body = settled(api, f"/api/ai/earnings-summary?symbol={SYMBOL}&date=2026-11-17")
    assert status == 200 and body["available"] is True
    assert body["filingUrl"] == FOLDER + "a3q27zjanresults.htm"
    assert len(provider.calls) == 1
    assert "Zjan Reports Third Quarter Earnings" in provider.calls[0] and "Brand Colors" not in provider.calls[0]
    assert outside.sec == [
        f"submissions:{SYMBOL}", FOLDER + "index.json", FOLDER + "a3q27zjanpresentation.htm", FOLDER + "a3q27zjanresults.htm",
    ]


def test_the_summary_is_there_on_report_day_while_the_calendar_still_says_to_come(monkeypatch):
    """The morning's earnings rows (kept 12 hours) still flag today's report as to come, with no
    result yet, when the company has already filed its release that evening."""
    from datetime import datetime
    from zoneinfo import ZoneInfo

    today = datetime.now(ZoneInfo("America/New_York")).date().isoformat()
    folder = "https://www.sec.gov/Archives/edgar/data/777/000000077726000099/"
    outside = Outside(monkeypatch, earnings=[
        {"symbol": SYMBOL, "date": today, "epsActual": None, "epsEstimated": 5.0, "revenueActual": None, "revenueEstimated": 500_000_000},
    ], calendar={"earningsCalendar": []})
    outside.filings = {"cik": "0000000777", "filings": {"recent": {
        "form": ["8-K"], "filingDate": [today], "accessionNumber": ["0000000777-26-000099"], "items": ["2.02,9.01"],
        "primaryDocument": ["zjan-today.htm"],
    }}}
    outside.files = {
        folder + "index.json": json.dumps({"directory": {"item": [{"name": "zjan-today.htm", "size": "100"}, {"name": "ex991.htm", "size": "5000"}]}}).encode(),
        folder + "ex991.htm": b"<DOCUMENT><TYPE>EX-99.1\n<html><body><p>Zjan Announces Results</p></body></html>",
    }
    provider = FakeAI()
    monkeypatch.setattr(ai_provider, "get_provider", lambda *args, **kwargs: provider)
    with running_api() as api:
        for _ in range(60):
            _status, events = api.get(f"/api/chart-events?symbol={SYMBOL}")
            if events.get("earnings"):
                break
            time.sleep(0.25)
        status, body = settled(api, f"/api/ai/earnings-summary?symbol={SYMBOL}&date={today}")
    assert [(row["date"], row["upcoming"]) for row in events["earnings"]] == [(today, True)]
    assert status == 200
    assert (body["available"], body["headline"], body["filingUrl"]) == (True, "Q3 revenue rose to $520 million", folder + "ex991.htm")
    assert len(provider.calls) == 1


def test_a_report_older_than_the_sec_recent_list_says_the_summary_reaches_back_about_a_year(monkeypatch):
    """JPM, GS, BAC: the SEC's "recent" list reaches back about one year, so an older E icon
    answered "press release not found" for ever. The reason now says why."""
    older = FMP_EARNINGS + [
        {"symbol": SYMBOL, "date": "2026-05-20", "epsActual": 3.9, "epsEstimated": 3.7, "revenueActual": 400_000_000, "revenueEstimated": 390_000_000},
    ]
    outside = Outside(monkeypatch, earnings=older)
    provider = FakeAI()
    monkeypatch.setattr(ai_provider, "get_provider", lambda *args, **kwargs: provider)
    with running_api() as api:
        status, body = settled(api, f"/api/ai/earnings-summary?symbol={SYMBOL}&date=2026-05-20")
    assert status == 200
    assert (body["available"], body["headline"], body["bullets"]) == (False, "", [])
    assert body["reason"] == "The summary is only available for this company's reports from about the last year."
    assert provider.calls == [] and outside.sec == [f"submissions:{SYMBOL}"]
