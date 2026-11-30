"""Chart news and earnings icons (2026-11-28): the logic behind /api/chart-events
and the AI headline bullets. No network: the earnings request and the AI
provider are handed in."""

from __future__ import annotations

import threading
import time
from datetime import date

import chart_events
from agents import headline_digest


FMP_ROWS = [
    {"symbol": "NVDA", "date": "2027-02-24", "epsActual": None, "epsEstimated": 2.87,
     "revenueActual": None, "revenueEstimated": 130799500000},
    {"symbol": "NVDA", "date": "2026-11-17", "epsActual": 2.68, "epsEstimated": 2.49,
     "revenueActual": 115844000000, "revenueEstimated": 109280400000},
    {"symbol": "NVDA", "date": "2026-08-26", "epsActual": 2.22, "epsEstimated": 2.09,
     "revenueActual": 96221000000, "revenueEstimated": 92212870000},
]
FINNHUB_ROWS = [
    {"symbol": "NVDA", "date": "2027-02-23", "hour": "amc", "epsEstimate": 2.9375, "epsActual": None},
    {"symbol": "NVDA", "date": "2026-11-17", "hour": "amc", "epsEstimate": 2.5252, "epsActual": 2.68},
]


def test_past_earnings_keep_their_numbers_and_get_the_report_time():
    rows = chart_events.merge_earnings(FMP_ROWS, FINNHUB_ROWS, today=date(2026, 11, 28))
    by_date = {row["date"]: row for row in rows}
    november = by_date["2026-11-17"]
    assert november["timingCode"] == "amc"
    assert november["timing"] == "After market close"
    assert november["epsActual"] == 2.68 and november["epsEstimate"] == 2.49
    assert november["upcoming"] is False
    # 2.68 against 2.49 expected is a 7.6% beat.
    assert november["surprisePct"] == 7.6
    assert by_date["2026-08-26"]["timingCode"] == "tbd"
    assert [row["date"] for row in rows] == sorted(row["date"] for row in rows)


def test_two_sources_naming_the_next_report_a_day_apart_give_one_icon():
    rows = chart_events.merge_earnings(FMP_ROWS, FINNHUB_ROWS, today=date(2026, 11, 28))
    upcoming = [row for row in rows if row["upcoming"]]
    assert len(upcoming) == 1
    # The source that knows the time of day (before open / after close) wins the date.
    assert upcoming[0]["date"] == "2027-02-23" and upcoming[0]["timingCode"] == "amc"
    assert upcoming[0]["epsActual"] is None and upcoming[0]["surprisePct"] is None


def test_rows_for_another_ticker_or_with_a_bad_date_are_dropped():
    rows = chart_events.merge_earnings(
        [{"symbol": "AMD", "date": "2026-11-03"}, {"symbol": "NVDA", "date": "soon"}, "junk"],
        None, today=date(2026, 11, 28), symbol="NVDA",
    )
    assert rows == []


def test_finnhub_dates_filed_under_another_listing_of_the_same_company_are_kept():
    """2026-11-29 watchlist sweep: Finnhub answers GOOG with GOOGL's rows and TSM with 2330.TW's (its Taiwan
    listing). They were dropped, so GOOG, TSM, ASML and JD had no E icon. The date and time are the company's;
    a foreign listing's EPS is in its own currency and per local share, so its numbers are left out."""
    today = date(2026, 11, 29)
    goog = chart_events.merge_earnings(None, [
        {"symbol": "GOOGL", "date": "2027-02-02", "hour": "amc", "quarter": 4, "year": 2026, "epsEstimate": 3.2277},
    ], today=today, symbol="GOOG")
    assert [(row["date"], row["timingCode"], row["epsEstimate"]) for row in goog] == [("2027-02-02", "amc", 3.2277)]
    tsm = chart_events.merge_earnings(None, [
        {"symbol": "2330.TW", "date": "2027-01-13", "hour": "bmo", "quarter": 4, "year": 2026, "epsEstimate": 33.4763,
         "revenueEstimate": 1.1e12},
    ], today=today, symbol="TSM")
    assert [(row["date"], row["timingCode"], row["epsEstimate"], row["revenueEstimate"], row["upcoming"]) for row in tsm] == [
        ("2027-01-13", "bmo", None, None, True),
    ]


def test_news_rows_become_headlines_newest_first_without_repeats():
    rows = [
        {"headline": "Nvidia CEO to testify", "url": "https://a/1", "source": "Benzinga", "published_at": "2026-11-28T21:13:00+00:00"},
        {"headline": "Nvidia CEO to testify ", "url": "https://b/1", "source": "Stocktwits", "published_at": "2026-11-28T23:15:00+00:00"},
        {"headline": "", "published_at": "2026-11-28T10:00:00+00:00"},
        {"headline": "Older story", "url": "", "source": "Alpaca", "published_at": "2026-11-20T14:00:00+00:00"},
    ]
    items = chart_events.news_items(rows)
    assert [item["headline"] for item in items] == ["Nvidia CEO to testify", "Older story"]
    assert items[0]["publishedAt"] == "2026-11-28T23:15:00+00:00" and items[0]["source"] == "Stocktwits"


def test_a_busy_day_does_not_crowd_out_the_days_before_it():
    # 30 stories today, 2 a week ago: the week-old ones must still reach the chart.
    rows = [
        {"headline": f"Today story {n}", "published_at": f"2026-11-27T{10 + n // 6:02d}:{n % 6}0:00+00:00"} for n in range(30)
    ] + [
        {"headline": "Last week A", "published_at": "2026-11-20T15:00:00+00:00"},
        {"headline": "Last week B", "published_at": "2026-11-20T16:00:00+00:00"},
    ]
    items = chart_events.news_items(rows, per_day=8)
    assert len(items) == 10
    assert [item["headline"] for item in items[-2:]] == ["Last week B", "Last week A"]
    # The eight kept for the busy day are its newest.
    assert items[0]["headline"] == "Today story 29"


def test_a_late_evening_headline_counts_for_its_new_york_day():
    # 03:30 UTC on the 28th is 10:30 PM in New York on the 27th.
    rows = [{"headline": f"Evening {n}", "published_at": f"2026-11-28T03:{n:02d}:00+00:00"} for n in range(3)]
    rows += [{"headline": f"Afternoon {n}", "published_at": f"2026-11-27T19:{n:02d}:00+00:00"} for n in range(3)]
    assert len(chart_events.news_items(rows, per_day=4)) == 4


STORED_8K = "8-K filing: Block, Inc. - Current report (2026-11-27, AccNo 0001193125-26-480257)"


def test_an_8k_reads_as_what_happened_not_as_an_accession_number():
    read = chart_events.filing_headline(
        STORED_8K, "Filed: 2026-11-27 AccNo: 0001193125-26-480257 Size: 141 KB Item 9.01: Financial Statements and Exhibits "
                   "Item 7.01: Regulation FD Disclosure Item 2.02: Results of Operations and Financial Condition")
    # Earnings first, the routine disclosure after it, exhibits never.
    assert read == {"headline": "8-K filing: earnings results released; public disclosure (Reg FD)", "tone": "neutral", "day": "2026-11-27", "drop": False}


def test_an_8k_about_a_delisting_notice_or_a_restatement_is_negative():
    delisting = chart_events.filing_headline(STORED_8K, "Item 3.01: Notice of Delisting Item 8.01: Other Events")
    assert delisting["headline"] == "8-K filing: delisting notice or listing rule failure; other event" and delisting["tone"] == "negative"
    assert chart_events.filing_headline(STORED_8K, "Item 4.02: Non-Reliance on Previously Issued Financial Statements")["tone"] == "negative"
    assert chart_events.filing_headline(STORED_8K, "Item 5.02: Departure of Directors or Certain Officers")["tone"] == "neutral"
    assert chart_events.filing_headline(STORED_8K, "Filed: 2026-11-27 Size: 10 KB")["headline"] == "8-K filing: company announcement"
    assert chart_events.filing_headline(STORED_8K.replace("8-K filing", "8-K/A filing"), "Item 2.02: x")["headline"].endswith("(amended)")


def test_other_forms_read_in_plain_words_and_note_pricing_supplements_are_dropped():
    form4 = "4 filing: NEONC TECHNOLOGIES HOLDINGS, INC. - Statement of changes in beneficial ownership of securities (2026-11-09, AccNo 0001213900-26-117660)"
    assert chart_events.filing_headline(form4)["headline"] == "Insider bought or sold shares (Form 4)"
    assert chart_events.filing_headline(form4.replace("4 filing", "SCHEDULE 13G/A filing"))["headline"] == "Large passive holder reported a stake (13G) (amended)"
    assert chart_events.filing_headline(form4.replace("4 filing", "424B2 filing"))["drop"] is True
    unknown = chart_events.filing_headline("N-CSR filing: Some Fund - Certified shareholder report (2026-11-09, AccNo 1)")
    assert unknown["headline"] == "N-CSR filing: Certified shareholder report"
    assert chart_events.filing_headline("Nvidia wins a contract") is None
    assert chart_events.filing_headline(None) is None


def test_filings_on_the_chart_one_of_a_kind_a_day_and_only_sec_rows_are_rewritten():
    form4 = "4 filing: Zevt Inc - Statement of changes in beneficial ownership of securities ({day}, AccNo 0001-26-{n})"
    rows = [
        {"headline": form4.format(day="2026-11-27", n=1), "source": "SEC EDGAR", "published_at": "2026-11-27T21:00:00+00:00"},
        {"headline": form4.format(day="2026-11-27", n=2), "source": "SEC EDGAR", "published_at": "2026-11-27T21:05:00+00:00"},
        {"headline": form4.format(day="2026-11-24", n=3), "source": "SEC EDGAR", "published_at": "2026-11-24T21:00:00+00:00"},
        {"headline": "424B2 filing: Zevt Inc - Prospectus (2026-11-27, AccNo 9)", "source": "SEC EDGAR", "published_at": "2026-11-27T20:00:00+00:00"},
        {"headline": STORED_8K, "source": "SEC EDGAR", "published_at": "2026-11-27T19:00:00+00:00",
         "summary": "Item 3.01: Notice of Delisting", "aiNews": {"label": "bullish", "p": 0.99}},
        # A news story that merely looks like a filing line is left alone.
        {"headline": "8-K filing: what it means for investors (2026-11-27 explainer)", "source": "Benzinga", "published_at": "2026-11-27T18:00:00+00:00"},
    ]
    items = chart_events.news_items(rows)
    assert [(item["headline"], item["tone"], item["toneBy"]) for item in items] == [
        ("Insider bought or sold shares (Form 4)", "neutral", ""),
        ("8-K filing: delisting notice or listing rule failure", "negative", "filing"),
        ("8-K filing: what it means for investors (2026-11-27 explainer)", "neutral", ""),
        ("Insider bought or sold shares (Form 4)", "neutral", ""),
    ]
    assert [item["filing"] for item in items] == [True, True, False, True]
    # The server passes the finished list through again: nothing changes, both days' Form 4 stay.
    assert chart_events.news_items(items) == items


def test_a_headline_names_the_tickers_it_is_tagged_with_at_most_three():
    rows = [{"headline": "Zevt and Meta sign a deal", "published_at": "2026-11-27T15:00:00+00:00", "tickers": ["zevt", "META", "", "AAPL", "MSFT"]},
            {"headline": "Zevt alone", "published_at": "2026-11-27T14:00:00+00:00"}]
    items = chart_events.news_items(rows)
    assert [item["tickers"] for item in items] == [["ZEVT", "META", "AAPL"], []]


def test_tone_comes_from_the_news_reader_first_then_the_stored_keyword_score():
    assert chart_events.tone_of({"label": "bullish", "p": 0.93}) == {"tone": "positive", "toneBy": "ai", "toneP": 0.93}
    assert chart_events.tone_of({"label": "bearish", "p": 0.989}, "Positive")["tone"] == "negative"
    # The reader read it and found nothing clear: neutral, whatever the keywords said.
    assert chart_events.tone_of({"label": "not_important", "p": None}, "Negative") == {"tone": "neutral", "toneBy": "ai", "toneP": None}
    # Not read (older than the reader's two days): the stored score, clear cases only.
    assert chart_events.tone_of(None, "Negative") == {"tone": "negative", "toneBy": "keywords", "toneP": None}
    assert chart_events.tone_of(None, "Strong")["tone"] == "positive"
    assert chart_events.tone_of(None, "Neutral") == {"tone": "neutral", "toneBy": "", "toneP": None}
    assert chart_events.tone_of("junk", None)["tone"] == "neutral"


def test_each_headline_carries_its_tone_and_off_topic_ones_are_left_out():
    rows = [
        {"headline": "Zevt wins a contract", "published_at": "2026-11-27T15:00:00+00:00", "aiNews": {"label": "bullish", "p": 0.9}},
        {"headline": "Zevt sued", "published_at": "2026-11-27T14:00:00+00:00", "sentiment": "Negative"},
        {"headline": "Tax-savvy ways to give", "published_at": "2026-11-27T13:00:00+00:00",
         "aiNews": {"label": "not_important", "offTopic": True, "why": "not about ZEVT"}},
        {"headline": "Zevt holds its annual meeting", "published_at": "2026-11-27T12:00:00+00:00"},
    ]
    items = chart_events.news_items(rows)
    assert [(item["headline"], item["tone"], item["toneBy"]) for item in items] == [
        ("Zevt wins a contract", "positive", "ai"), ("Zevt sued", "negative", "keywords"), ("Zevt holds its annual meeting", "neutral", ""),
    ]


def test_older_headlines_are_read_in_the_background_and_never_hold_the_chart():
    release = threading.Event()
    seen = []

    def infer(text):
        release.wait(5)
        seen.append(text)
        if "sued" in text:
            return {"positive": 0.02, "negative": 0.95, "neutral": 0.03}
        if "broken" in text:
            raise ValueError("bad text")
        return {"positive": 0.2, "negative": 0.1, "neutral": 0.7}

    book = chart_events.ToneBook(infer)
    assert book.get("Zevt sued over patents") is None      # not read yet: the caller goes on without it
    assert book.get("Zevt  SUED over patents ") is None     # the same headline is not queued twice
    assert book.get("Zevt holds a meeting") is None
    assert book.get("Zevt broken headline") is None
    assert book.get("") is None
    release.set()
    assert book.wait(5)
    assert book.get("Zevt sued over patents") == {"label": "bearish", "p": 0.95}
    assert book.get("Zevt holds a meeting") == {"label": "not_important", "p": 0.7}
    assert book.get("Zevt broken headline") is None and book.errors == 1
    assert sorted(seen) == ["Zevt broken headline", "Zevt holds a meeting", "Zevt sued over patents"]


def test_an_index_or_a_future_has_no_earnings_to_ask_for():
    assert chart_events.has_earnings("NVDA") is True
    assert chart_events.has_earnings("$SPX") is False
    assert chart_events.has_earnings("/ES") is False
    assert chart_events.has_earnings("") is False


def test_earnings_are_asked_once_and_reused():
    calls = []

    def fetch(symbol):
        calls.append(symbol)
        return [{"date": "2026-11-17"}]

    book = chart_events.EarningsBook(fetch, ttl=3600, wait=2.0)
    first = book.get("NVDA")
    second = book.get("nvda")
    assert first == {"rows": [{"date": "2026-11-17"}], "pending": False, "error": ""}
    assert second["rows"] == first["rows"]
    assert calls == ["NVDA"]


def test_a_slow_earnings_source_never_holds_the_chart():
    release = threading.Event()

    def fetch(symbol):
        release.wait(5)
        return [{"date": "2026-11-17"}]

    book = chart_events.EarningsBook(fetch, ttl=3600, wait=0.05)
    assert book.get("NVDA") == {"rows": [], "pending": True, "error": ""}
    release.set()
    for _ in range(100):
        answer = book.get("NVDA")
        if not answer["pending"]:
            break
        threading.Event().wait(0.02)
    assert answer == {"rows": [{"date": "2026-11-17"}], "pending": False, "error": ""}


def test_a_failed_earnings_read_is_said_and_tried_again_soon():
    calls = []

    def fetch(symbol):
        calls.append(symbol)
        raise OSError("down")

    book = chart_events.EarningsBook(fetch, ttl=3600, wait=2.0, error_ttl=0.0)
    answer = book.get("NVDA")
    assert answer["rows"] == [] and answer["pending"] is False and "OSError" in answer["error"]
    book.get("NVDA")
    assert len(calls) == 2


def test_the_chart_being_looked_at_is_read_before_the_background_pass():
    """2026-11-29 review: the watchlist pass queued ~300 headlines a ticker; the trader's chart waited behind them."""
    release = threading.Event()
    seen = []

    def infer(text):
        release.wait(5)
        seen.append(text)
        return {"positive": 0.9, "negative": 0.05, "neutral": 0.05}

    book = chart_events.ToneBook(infer, back_backlog=1)
    assert book.get("warm one", background=True) is None
    for _ in range(500):                                         # the worker has taken it and waits on release
        if book.backlog_size(background=True) == 0:
            break
        threading.Event().wait(0.01)
    assert book.get("warm two", background=True) is None
    assert book.get("warm three", background=True) is None     # the background lane is full: not queued
    assert not book.is_queued("warm three")
    assert book.get("tapped chart") is None                      # the trader's chart is never refused
    assert book.is_queued("tapped chart") and book.backlog_size(background=True) == 1
    assert book.get("only looked up", queue=False) is None and not book.is_queued("only looked up")
    release.set()
    assert book.wait(5)
    # The worker was already busy with the first warm headline; after it the tapped chart comes first.
    assert seen.index("tapped chart") < seen.index("warm two")
    assert book.has_read("warm two") and not book.has_read("warm three")


def test_earnings_from_the_background_pass_are_read_again_in_full_for_a_chart():
    """The background pass asks Finnhub only (FMP allows 250 calls a day); a chart's own read asks both."""
    calls = []

    def full(symbol):
        calls.append(("full", symbol))
        return [{"date": "2026-11-17", "revenueActual": 1}]

    def finnhub_only(symbol):
        calls.append(("finnhub", symbol))
        return [{"date": "2026-11-17"}]

    book = chart_events.EarningsBook(full, ttl=3600, wait=2.0)
    assert book.get("NVDA", fetch=finnhub_only, partial=True)["rows"] == [{"date": "2026-11-17"}]
    assert book.get("NVDA", fetch=finnhub_only, partial=True)["rows"] == [{"date": "2026-11-17"}]  # reused
    answer = book.get("NVDA")                 # the pass's dates at once (2026-11-30), the full read on the next ask
    assert answer == {"rows": [{"date": "2026-11-17"}], "pending": True, "error": ""}
    for _ in range(100):
        answer = book.get("NVDA")
        if not answer["pending"]:
            break
        threading.Event().wait(0.02)
    assert answer["rows"] == [{"date": "2026-11-17", "revenueActual": 1}]
    assert book.get("NVDA", fetch=finnhub_only, partial=True)["rows"] == [{"date": "2026-11-17", "revenueActual": 1}]
    assert calls == [("finnhub", "NVDA"), ("full", "NVDA")]


def test_a_chart_gets_the_background_passs_earnings_at_once_while_the_full_read_runs():
    """2026-11-30, Ganesh: "it should load 1.2 sec". A chart waited up to 1.5 s for the full read although the
    background pass had already put the ticker's dates in the book."""
    release = threading.Event()

    def full(symbol):
        release.wait(5)
        return [{"date": "2026-11-17", "revenueActual": 1}]

    book = chart_events.EarningsBook(full, ttl=3600, wait=2.0)
    book.get("NVDA", fetch=lambda symbol: [{"date": "2026-11-17"}], partial=True)
    started = time.monotonic()
    answer = book.get("NVDA")
    assert time.monotonic() - started < 0.2
    assert answer == {"rows": [{"date": "2026-11-17"}], "pending": True, "error": ""}
    release.set()
    for _ in range(100):
        answer = book.get("NVDA")
        if not answer["pending"]:
            break
        threading.Event().wait(0.02)
    assert answer["rows"] == [{"date": "2026-11-17", "revenueActual": 1}]


def test_old_earnings_are_shown_at_once_while_they_are_read_again():
    release = threading.Event()
    answers = [[{"date": "2026-08-17"}], [{"date": "2026-11-17"}]]

    def fetch(symbol):
        if len(answers) == 1:
            release.wait(5)
        return answers.pop(0)

    book = chart_events.EarningsBook(fetch, ttl=0.0, wait=2.0)
    assert book.get("NVDA")["rows"] == [{"date": "2026-08-17"}]
    started = time.monotonic()
    answer = book.get("NVDA")
    assert time.monotonic() - started < 0.2
    assert answer == {"rows": [{"date": "2026-08-17"}], "pending": True, "error": ""}
    release.set()


def test_a_chart_with_no_earnings_yet_waits_under_a_second():
    assert chart_events.EARNINGS_WAIT_SECONDS <= 0.8


def test_a_failed_earnings_reread_keeps_the_rows_already_shown():
    answers = [[{"date": "2026-11-17"}], OSError("429")]

    def fetch(symbol):
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    book = chart_events.EarningsBook(fetch, ttl=0.0, wait=2.0, error_ttl=60.0)
    assert book.get("NVDA")["rows"] == [{"date": "2026-11-17"}]
    again = book.get("NVDA")                     # the rows already shown come back at once while it reads again
    assert again["rows"] == [{"date": "2026-11-17"}]
    for _ in range(100):
        if not again["pending"]:
            break
        threading.Event().wait(0.02)
        again = book.get("NVDA")
    assert again["rows"] == [{"date": "2026-11-17"}] and "OSError" in again["error"]


def test_no_earnings_because_a_provider_failed_is_an_error_not_an_answer():
    """2026-11-29 sweep of the watchlist: Finnhub was rate-limited and FMP had nothing for GOOG, so "no earnings"
    was kept for 12 hours (GOOG, ASML, TSM, JD showed no E icon although Finnhub has their dates)."""
    def request(url):
        if "finnhub" in url:
            raise OSError("429")
        return []

    import pytest

    with pytest.raises(OSError):
        chart_events.fetch_earnings("GOOG", request, fmp_key="k1", finnhub_key="k2", today=date(2026, 11, 28))


def sec_submissions(*filings):
    """An SEC submissions record: (form, filed day, items, accepted at UTC)."""
    return {"filings": {"recent": {
        "form": [f[0] for f in filings], "filingDate": [f[1] for f in filings], "items": [f[2] for f in filings],
        "acceptanceDateTime": [f[3] for f in filings], "accessionNumber": [f"0000-{i}" for i in range(len(filings))],
    }}}


def test_past_reports_come_from_the_sec_results_filings_when_fmp_has_none():
    """2026-11-29, Ganesh on GOOGL's daily chart: "Earnings icon is missing". Past reports came only from FMP
    (out of free calls that evening; it never covered small companies). The company's 8-K with item 2.02
    ("results of operations") is filed on report day; Finnhub's free last-four-quarters gives the EPS."""
    submissions = sec_submissions(
        ("8-K", "2026-10-28", "2.02,9.01", "2026-10-28T20:05:11.000Z"),   # 4:05 PM ET: after the close
        ("10-Q", "2026-10-29", "", "2026-10-29T10:00:00.000Z"),
        ("8-K", "2026-07-22", "2.02,9.01", "2026-07-22T20:01:00.000Z"),
        ("8-K", "2026-06-02", "5.07", "2026-06-02T20:01:00.000Z"),        # not results
        ("8-K", "2026-04-23", "2.02,9.01", "2026-04-23T11:30:00.000Z"),   # 7:30 AM ET: before the open
        ("8-K", "2024-04-25", "2.02", "2024-04-25T20:01:00.000Z"),        # older than the chart reaches
    )
    quarters = [
        {"period": "2026-09-30", "actual": 2.87, "estimate": 2.29, "quarter": 3, "year": 2026, "symbol": "GOOGL"},
        {"period": "2026-06-30", "actual": 2.31, "estimate": 2.18, "quarter": 2, "year": 2026, "symbol": "GOOGL"},
        {"period": "2026-03-31", "actual": 2.81, "estimate": 2.01, "quarter": 1, "year": 2026, "symbol": "GOOGL"},
    ]
    rows = chart_events.sec_report_rows(submissions, quarters, today=date(2026, 11, 29), symbol="GOOGL")
    assert [(r["date"], r["hour"], r["epsActual"], r["epsEstimate"], r["quarter"], r["year"]) for r in rows] == [
        ("2026-10-28", "amc", 2.87, 2.29, 3, 2026),
        ("2026-07-22", "amc", 2.31, 2.18, 2, 2026),
        ("2026-04-23", "bmo", 2.81, 2.01, 1, 2026),
    ]
    assert chart_events.sec_report_rows(None, quarters, today=date(2026, 11, 29)) == []


def test_a_preliminary_results_filing_weeks_before_the_report_is_not_a_second_report():
    submissions = sec_submissions(
        ("8-K", "2026-11-05", "2.02,9.01", "2026-11-05T21:00:00.000Z"),   # the report
        ("8-K", "2026-10-20", "2.02", "2026-10-20T12:00:00.000Z"),        # preliminary numbers, same quarter
    )
    rows = chart_events.sec_report_rows(submissions, [], today=date(2026, 11, 29), symbol="ZPRE")
    assert [(r["date"], r["epsActual"]) for r in rows] == [("2026-11-05", None)]


def test_fetch_earnings_adds_the_sec_reports_fmp_did_not_give():
    def request(url):
        if "financialmodelingprep" in url:
            raise OSError("HTTP Error 429")
        return {"earningsCalendar": [{"symbol": "GOOGL", "date": "2027-02-02", "hour": "amc", "epsEstimate": 3.2277}]}

    past = [{"symbol": "GOOGL", "date": "2026-10-28", "hour": "amc", "quarter": 3, "year": 2026, "epsActual": 2.87, "epsEstimate": 2.29}]
    rows = chart_events.fetch_earnings(
        "GOOGL", request, fmp_key="k1", finnhub_key="k2", today=date(2026, 11, 29), past_reports=lambda: past,
    )
    assert [(r["date"], r["timingCode"], r["epsActual"], r["upcoming"]) for r in rows] == [
        ("2026-10-28", "amc", 2.87, False), ("2027-02-02", "amc", None, True),
    ]
    # Finnhub's calendar often names the latest report too (LITE that evening): the earlier ones still come from the SEC.
    def with_latest(url):
        answer = request(url)
        if isinstance(answer, dict):
            answer["earningsCalendar"].append({"symbol": "GOOGL", "date": "2026-10-28", "hour": "amc", "epsActual": 2.87})
        return answer

    older = past + [{"symbol": "GOOGL", "date": "2026-07-22", "hour": "amc", "quarter": 2, "year": 2026, "epsActual": 2.31}]
    rows = chart_events.fetch_earnings(
        "GOOGL", with_latest, fmp_key="k1", finnhub_key="k2", today=date(2026, 11, 29), past_reports=lambda: older,
    )
    assert [r["date"] for r in rows] == ["2026-07-22", "2026-10-28", "2027-02-02"]
    # A failing SEC read never costs the rest.
    def broken():
        raise OSError("SEC down")

    rows = chart_events.fetch_earnings("GOOGL", request, fmp_key="k1", finnhub_key="k2", today=date(2026, 11, 29), past_reports=broken)
    assert [r["date"] for r in rows] == ["2027-02-02"]


def test_a_company_with_no_announced_next_date_gets_an_estimated_one():
    """2026-11-29, Ganesh chose "Yes, marked estimated": GAP, ANF, DLTR had reported and had no upcoming E."""
    def request(url):
        if "financialmodelingprep" in url:
            raise OSError("429")
        return {"earningsCalendar": [{"symbol": "GAP", "date": "2026-11-19", "hour": "amc", "epsActual": 0.79, "epsEstimate": 0.7855}]}

    rows = chart_events.fetch_earnings("GAP", request, fmp_key="k1", finnhub_key="k2", today=date(2026, 11, 29))
    assert [(r["date"], r["upcoming"], r.get("estimated", False), r["timingCode"]) for r in rows] == [
        ("2026-11-19", False, False, "amc"),
        ("2027-02-18", True, True, "tbd"),   # 13 weeks on: the same weekday
    ]


def test_no_estimated_date_when_one_is_announced_or_the_guess_has_passed():
    def announced(url):
        if "financialmodelingprep" in url:
            raise OSError("429")
        return {"earningsCalendar": [
            {"symbol": "GAP", "date": "2026-11-19", "hour": "amc", "epsActual": 0.79},
            {"symbol": "GAP", "date": "2027-03-05", "hour": "amc", "epsEstimate": 0.6},
        ]}

    rows = chart_events.fetch_earnings("GAP", announced, fmp_key="k1", finnhub_key="k2", today=date(2026, 11, 29))
    assert [r["date"] for r in rows if r["upcoming"]] == ["2027-03-05"] and not any(r.get("estimated") for r in rows)

    def late(url):
        if "financialmodelingprep" in url:
            raise OSError("429")
        return {"earningsCalendar": [{"symbol": "ZLAT", "date": "2026-07-01", "hour": "amc", "epsActual": 0.1}]}

    rows = chart_events.fetch_earnings("ZLAT", late, fmp_key="k1", finnhub_key="k2", today=date(2026, 11, 29))
    assert not any(r["upcoming"] for r in rows)  # 13 weeks on is already past: no guess


def test_a_company_no_provider_lists_still_gets_its_sec_reports():
    """HUT and GLXY: neither provider lists them; they file results 8-Ks with the SEC."""
    def request(url):
        if "financialmodelingprep" in url:
            return []
        return {"earningsCalendar": []}

    past = [{"symbol": "HUT", "date": "2026-11-04", "hour": "bmo", "quarter": 3, "year": 2026, "epsActual": -0.1}]
    rows = chart_events.fetch_earnings("HUT", request, fmp_key="k1", finnhub_key="k2", today=date(2026, 11, 29), past_reports=lambda: past)
    assert [(r["date"], r["upcoming"], r.get("estimated", False)) for r in rows] == [
        ("2026-11-04", False, False), ("2027-02-03", True, True),
    ]
    # The background pass leaves a company no provider lists to the chart's own read (2026-11-29 review: ~40
    # funds on the watchlist made an SEC and a Finnhub call each on every pass, for nothing).
    asked = []
    rows = chart_events.fetch_earnings(
        "HUT", request, fmp_key="", finnhub_key="k2", today=date(2026, 11, 29),
        past_reports=lambda: asked.append(1) or past, unlisted_too=False,
    )
    assert rows == [] and asked == []
    # A fund: no results filings, so still nothing.
    assert chart_events.fetch_earnings("ZFND", request, fmp_key="k1", finnhub_key="k2", today=date(2026, 11, 29), past_reports=lambda: []) == []


def test_an_answer_from_one_provider_is_shown_but_asked_again_soon():
    """2026-11-29: FMP was out of calls (429) for the evening. Finnhub's rows were shown, but kept as the full
    answer for 12 hours, so the next morning's charts missed FMP's past reports until midday."""
    def request(url):
        if "financialmodelingprep" in url:
            raise OSError("429")
        return {"earningsCalendar": [{"symbol": "NVDA", "date": "2027-02-23", "hour": "amc", "epsEstimate": 2.9}]}

    calls = []

    def fetch(symbol):
        calls.append(symbol)
        return chart_events.fetch_earnings(symbol, request, fmp_key="k1", finnhub_key="k2", today=date(2026, 11, 29))

    book = chart_events.EarningsBook(fetch, ttl=3600, wait=2.0, error_ttl=0.0)
    first = book.get("NVDA")
    assert [row["date"] for row in first["rows"]] == ["2027-02-23"] and "FMP" in first["error"]
    book.get("NVDA")
    assert len(calls) == 2  # asked again after the short error wait, not 12 hours


def test_fetch_earnings_reads_both_sources_and_survives_one_failing():
    asked = []

    def request(url):
        asked.append(url.split("?")[0])
        if "finnhub" in url:
            raise OSError("down")
        return FMP_ROWS

    rows = chart_events.fetch_earnings("NVDA", request, fmp_key="k1", finnhub_key="k2", today=date(2026, 11, 28))
    assert len(asked) == 2
    assert [row["date"] for row in rows] == ["2026-08-26", "2026-11-17", "2027-02-24"]


def test_fetch_earnings_with_no_keys_asks_nobody():
    def request(url):
        raise AssertionError("no key, no request")

    assert chart_events.fetch_earnings("NVDA", request, fmp_key="", finnhub_key="", today=date(2026, 11, 28)) == []


# ------------------------------------------------------------ AI bullets --


class FakeProvider:
    name = "fake"

    def __init__(self, response):
        self.response = response
        self.calls = []

    def available(self):
        return True

    def complete(self, **kwargs):
        self.calls.append(kwargs)
        return self.response


HEADLINES = [
    {"headline": "Nvidia CEO to testify before three House committees", "publishedAt": "2026-11-28T21:13:00+00:00"},
    {"headline": "Nvidia told partners to pause server shipments", "publishedAt": "2026-11-27T15:00:00+00:00"},
]


def test_digest_gives_up_to_three_short_bullets():
    provider = FakeProvider({"ok": True, "data": {"bullets": [
        {"text": "CEO will testify to Congress on chip exports.", "tone": "negative"},
        {"text": "  Server shipments to four countries are paused. ", "tone": "NEGATIVE"},
        "Third point.", {"text": "Fourth point is dropped.", "tone": "positive"},
    ]}})
    result = headline_digest.digest("nvda", HEADLINES, provider=provider)
    assert result["available"] is True and result["symbol"] == "NVDA"
    assert result["bullets"] == [
        "CEO will testify to Congress on chip exports.", "Server shipments to four countries are paused.", "Third point.",
    ]
    # A tone the model shouted is read; a bare string from a model that ignored the shape is neutral.
    assert result["bulletTones"] == ["negative", "negative", "neutral"]
    assert result["headlinesConsidered"] == 2
    assert "Nvidia CEO to testify" in provider.calls[0]["user"]


def test_digest_with_no_headlines_never_calls_the_model():
    provider = FakeProvider({"ok": True, "data": {"bullets": ["made up"]}})
    result = headline_digest.digest("NVDA", [], provider=provider)
    assert result["available"] is True and result["bullets"] == []
    assert provider.calls == []


def test_digest_says_so_when_the_model_fails_or_answers_nothing():
    failed = headline_digest.digest("NVDA", HEADLINES, provider=FakeProvider({"ok": False, "error": "quota"}))
    assert failed["available"] is False and "quota" in failed["reason"] and failed["bullets"] == []
    empty = headline_digest.digest("NVDA", HEADLINES, provider=FakeProvider({"ok": True, "data": {"bullets": []}}))
    assert empty["available"] is False and empty["bullets"] == []


def test_digest_with_no_ai_key_is_a_normal_answer(monkeypatch):
    monkeypatch.setattr(headline_digest, "_resolve_provider", lambda provider: None)
    result = headline_digest.digest("NVDA", HEADLINES)
    assert result["available"] is False and result["bullets"] == [] and result["reason"]


# ---- icons at the time the news came out (2026-11-29, Ganesh: "in TradingView news icon ... when the news
# come with that time icon will come") -------------------------------------------------------------------

def _hourly(day: str, hours: range, each: int, label: str = "Story") -> list[dict]:
    return [
        {"headline": f"{label} {hour:02d}h #{n}", "published_at": f"{day}T{hour:02d}:{10 + n:02d}:00+00:00"}
        for hour in hours for n in range(each)
    ]


def test_a_day_keeps_headlines_from_across_its_hours_not_only_its_last_ones():
    # 5 stories an hour from 13:00 to 22:00 UTC. The eight kept used to be the last two hours' only,
    # so a 5-minute chart had no icon before the late afternoon.
    items = chart_events.news_items(_hourly("2026-10-14", range(13, 23), 5), per_day=8)
    hours = {item["publishedAt"][11:13] for item in items}
    assert len(items) == 8
    assert len(hours) == 8
    # Still newest first.
    assert [item["publishedAt"] for item in items] == sorted((item["publishedAt"] for item in items), reverse=True)


def test_the_last_week_keeps_many_more_headlines_a_day_than_older_days():
    now = chart_events.datetime(2026, 11, 28, 2, 0, tzinfo=chart_events.timezone.utc)   # 9 PM on the 27th in New York
    rows = _hourly("2026-11-27", range(8, 24), 5, "Recent") + _hourly("2026-10-14", range(8, 24), 5, "Old")
    items = chart_events.news_items(rows, per_day=8, recent_per_day=48, now=now)
    recent = [item for item in items if item["headline"].startswith("Recent")]
    old = [item for item in items if item["headline"].startswith("Old")]
    assert len(recent) == 48 and len(old) == 8
    # Every hour of the recent day has an icon to give.
    assert {item["publishedAt"][11:13] for item in recent} == {f"{hour:02d}" for hour in range(8, 24)}


def test_the_finished_list_is_not_cut_again_when_the_reply_is_built():
    now = chart_events.datetime.now(chart_events.timezone.utc)
    day = (now - chart_events.timedelta(days=1)).strftime("%Y-%m-%d")
    finished = chart_events.news_items(_hourly(day, range(13, 21), 5), recent_per_day=48)
    assert len(finished) == 40
    reply = chart_events.build_payload("NVDA", finished, {"rows": [], "pending": False, "error": ""})
    assert len(reply["news"]) == 40


# ---- a bolt only for news that matters (2026-11-29, Ganesh: "so many news" -> "Too many icons") -------------

def test_a_busy_older_day_keeps_morning_news_too_not_only_its_evening():
    # One story in each hour from 05:00 to 23:00 UTC, eight kept: they used to be the eight latest hours.
    items = chart_events.news_items(_hourly("2026-10-14", range(5, 24), 1), per_day=8)
    hours = sorted(int(item["publishedAt"][11:13]) for item in items)
    assert len(items) == 8
    assert hours[0] <= 7 and hours[-1] >= 20


def test_only_news_that_matters_is_marked_for_a_bolt():
    rows = [
        {"headline": "Plain story", "source": "Motley Fool", "published_at": "2026-10-14T13:00:00+00:00"},
        {"headline": "Good story", "source": "Benzinga", "published_at": "2026-10-14T14:00:00+00:00",
         "aiNews": {"label": "bullish", "p": 0.95}},
        {"headline": "Bad story", "source": "Benzinga", "published_at": "2026-10-14T15:00:00+00:00",
         "aiNews": {"label": "bearish", "p": 0.91}},
        {"headline": "Zevt Announces New Product", "source": "PR Newswire", "published_at": "2026-10-14T16:00:00+00:00"},
        {"headline": "Zevt Reports Results", "source": "GlobeNewswire", "published_at": "2026-10-14T16:30:00+00:00"},
        {"headline": STORED_8K, "source": "SEC EDGAR", "summary": "Item 2.02", "published_at": "2026-10-14T17:00:00+00:00"},
        {"headline": "4 filing: Block, Inc. - Statement of changes (2026-10-14, AccNo 0001193125-26-480258)", "source": "SEC EDGAR",
         "published_at": "2026-10-14T18:00:00+00:00"},
    ]
    marked = {item["headline"]: item["important"] for item in chart_events.news_items(rows)}
    assert marked.pop("Plain story") is False
    insider = [name for name in marked if "Form 4" in name or "Insider" in name]
    assert len(insider) == 1 and marked.pop(insider[0]) is False
    assert len(marked) == 5 and all(marked.values())


def test_a_days_important_news_is_kept_ahead_of_the_rest():
    rows = _hourly("2026-10-14", range(12, 24), 5) + [
        {"headline": f"Early good story {n}", "source": "Benzinga", "published_at": f"2026-10-14T0{n}:05:00+00:00",
         "aiNews": {"label": "bullish", "p": 0.95}} for n in range(5, 8)
    ]
    items = chart_events.news_items(rows, per_day=8)
    assert len(items) == 8
    assert sum(item["important"] for item in items) == 3
    # And the reply keeps the mark when the finished list is passed through again.
    reply = chart_events.build_payload("ZEVT", items, {"rows": [], "pending": False, "error": ""})
    assert sum(item["important"] for item in reply["news"]) == 3


def test_a_press_release_gets_a_bolt_only_when_it_is_the_companys_own():
    # Measured on NVDA 2026-11-29: 98 "press release" bolts, nearly all other companies' releases that
    # mention Nvidia (tagged with two or three tickers), plus law-firm adverts.
    rows = [
        {"headline": "NVIDIA Board Reinstates Jensen Huang as President", "source": "GlobeNewswire", "tickers": ["NVDA"], "published_at": "2026-10-14T13:00:00+00:00"},
        {"headline": "YYForce (NASDAQ: YFOR) Launches Trained Humanoid Robot", "source": "GlobeNewswire", "tickers": ["NVDA", "YFOR"], "published_at": "2026-10-14T14:00:00+00:00"},
        {"headline": "Halper Sadeh LLC is Investigating Whether LITE, RRC, SGRY are Obtaining Fair Deals", "source": "PR Newswire", "tickers": ["NVDA"], "published_at": "2026-10-14T15:00:00+00:00"},
        {"headline": "SHAREHOLDER ALERT: class action deadline for NVDA investors", "source": "PR Newswire", "tickers": ["NVDA"], "published_at": "2026-10-14T16:00:00+00:00"},
    ]
    marked = {item["headline"][:6]: item["important"] for item in chart_events.news_items(rows)}
    assert marked == {"NVIDIA": True, "YYForc": False, "Halper": False, "SHAREH": False}


# ---- the summary still arrives when the usual AI model hangs (2026-11-29, "I don't see like TradingView AI
# summary": Google's gemini-3.6-flash timed out after 45 s on every call) ---------------------------------------

def test_the_popup_gives_the_usual_model_a_short_wait(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "test-only-not-a-key")
    provider = headline_digest.quick_provider()
    assert provider is not None and provider.timeout == headline_digest.QUICK_TIMEOUT_SECONDS == 12.0


def test_the_ai_reads_the_companys_real_news_first_and_recent_news_only():
    now = chart_events.datetime(2026, 11, 29, 14, 0, tzinfo=chart_events.timezone.utc)
    items = (
        [{"headline": f"Wrap-up {n}", "publishedAt": f"2026-11-29T{13 - n // 10:02d}:{59 - n % 10:02d}:00+00:00", "important": False} for n in range(30)]
        + [{"headline": "Press release", "publishedAt": "2026-11-27T15:00:00+00:00", "important": True},
           {"headline": "Bad news", "publishedAt": "2026-11-26T15:00:00+00:00", "important": True},
           {"headline": "Month-old big news", "publishedAt": "2026-10-28T15:00:00+00:00", "important": True}]
    )
    rows = chart_events.digest_rows(items, now=now)
    assert len(rows) == 20
    assert [row["headline"] for row in rows[:2]] == ["Press release", "Bad news"]
    assert "Month-old big news" not in [row["headline"] for row in rows]
    # A quiet ticker with nothing in the last week still gets its newest headlines summarised.
    quiet = chart_events.digest_rows([items[-1]], now=now)
    assert [row["headline"] for row in quiet] == ["Month-old big news"]


# ---- stories that are not about the stock (2026-11-29: NVDA's list led with "Great News for Tesla Investors"
# and "Disney Just Raised Its Dividend", stories tagged with NVDA that never mention it) -----------------------

def _story(headline, minute, tickers, **extra):
    return {"headline": headline, "source": "Motley Fool", "published_at": f"2026-10-14T15:{minute:02d}:00+00:00", "tickers": tickers, **extra}


OWN = [_story(text, n, ["NVDA"]) for n, text in enumerate([
    "Nvidia CEO Jensen Huang heads to Congress", "Why Nvidia stock slipped today", "Nvidia to pay $290 million settlement",
    "S&P warns Nvidia of a downgrade", "Is Nvidia still a buy after its rally?",
])]


def test_the_companys_name_is_learned_from_its_own_headlines():
    assert chart_events.name_words(OWN, "NVDA") == ["nvidia"]
    # Too few of its own stories to tell: no name, and then nothing is filtered.
    assert chart_events.name_words(OWN[:2], "NVDA") == []


def test_a_story_tagged_with_other_companies_that_never_names_this_one_is_left_out():
    rows = OWN + [
        _story("Great News for Tesla Investors (and Why Its Robotaxi Service Could Scale Up)", 20, ["NVDA", "TSLA"]),
        _story("Disney Just Raised Its Dividend 33%", 21, ["NVDA", "DIS"]),
        _story("AMD Is Coming For Nvidia's AI Crown, Says Analyst", 22, ["NVDA", "AMD"]),
        _story("Chip stocks slide; NVDA and AMD lead losses", 23, ["NVDA", "AMD"]),
        _story("Tesla recall is bad news", 24, ["NVDA", "TSLA"], aiNews={"label": "bearish", "p": 0.95}),
    ]
    kept = [item["headline"] for item in chart_events.news_items(rows, symbol="NVDA")]
    assert "AMD Is Coming For Nvidia's AI Crown, Says Analyst" in kept and "Chip stocks slide; NVDA and AMD lead losses" in kept
    assert not any("Tesla" in text or "Disney" in text for text in kept)
    assert len(kept) == 7
    # Without the ticker named, or with no name learned, the list is left alone.
    assert len(chart_events.news_items(rows, per_day=20)) == 10
    assert len(chart_events.news_items(OWN[:2] + rows[5:], symbol="NVDA")) == 7


# ---- 2026-11-29: fiscal quarter, revenue surprise, both upcoming quarters ----


def test_each_report_carries_its_fiscal_quarter_and_revenue_surprise():
    finnhub = [
        {"symbol": "NVDA", "date": "2027-05-18", "hour": "", "quarter": 1, "year": 2028, "epsEstimate": 3.3784,
         "epsActual": None, "revenueEstimate": 151406011697, "revenueActual": None},
        {"symbol": "NVDA", "date": "2027-02-23", "hour": "amc", "quarter": 4, "year": 2027, "epsEstimate": 2.9375,
         "epsActual": None, "revenueEstimate": 133310409753, "revenueActual": None},
        # Finnhub can send the same row twice.
        {"symbol": "NVDA", "date": "2026-11-17", "hour": "amc", "quarter": 3, "year": 2027, "epsEstimate": 2.5252,
         "epsActual": 2.68, "revenueEstimate": 111294878734, "revenueActual": 115844000000},
        {"symbol": "NVDA", "date": "2026-11-17", "hour": "amc", "quarter": 3, "year": 2027, "epsEstimate": 2.5252,
         "epsActual": 2.68, "revenueEstimate": 111294878734, "revenueActual": 115844000000},
    ]
    rows = chart_events.merge_earnings(FMP_ROWS, finnhub, today=date(2026, 11, 29))
    by_date = {row["date"]: row for row in rows}
    assert len(rows) == len(by_date) == 4
    november = by_date["2026-11-17"]
    assert (november["fiscalQuarter"], november["fiscalYear"]) == (3, 2027)
    # 115.844B against 109.2804B expected (the first source's estimate is kept) is a 6.0% beat.
    assert november["revenueSurprisePct"] == 6.0
    # A report only the first source names has no fiscal quarter from it.
    august = by_date["2026-08-26"]
    assert (august["fiscalQuarter"], august["fiscalYear"]) == (None, None)
    assert august["revenueSurprisePct"] == 4.3
    # Both upcoming quarters are there, each with its fiscal quarter, and no surprise yet.
    assert [(row["date"], row["fiscalQuarter"], row["fiscalYear"], row["revenueSurprisePct"]) for row in rows if row["upcoming"]] == [
        ("2027-02-23", 4, 2027, None), ("2027-05-18", 1, 2028, None),
    ]


def test_a_fiscal_quarter_that_is_not_a_number_is_left_empty():
    rows = chart_events.merge_earnings(
        None, [{"symbol": "NVDA", "date": "2026-11-17", "hour": "amc", "quarter": "third", "year": None, "epsActual": 2.68}],
        today=date(2026, 11, 29),
    )
    assert (rows[0]["fiscalQuarter"], rows[0]["fiscalYear"], rows[0]["revenueSurprisePct"]) == (None, None, None)


def test_the_second_source_is_asked_far_enough_ahead_for_both_upcoming_quarters():
    asked = []

    def request(url):
        asked.append(url)
        return {"earningsCalendar": []}

    chart_events.fetch_earnings("NVDA", request, fmp_key="", finnhub_key="k2", today=date(2026, 11, 29))
    # 250 days ahead of 2026-11-29 (it was 120, which missed the second upcoming report).
    assert "to=2027-08-06" in asked[0] and "from=2025-10-25" in asked[0]


# ---- 2026-11-29 review: one report to come dated by two providers days apart ----


def test_two_sources_dating_the_next_report_days_apart_are_one_report():
    """UNH: one source said 2027-01-20, the other 2027-01-25 (quarter 4 of 2026). Two icons,
    and the board showed the second copy as the following quarter. AAPL: 2027-01-27 and 2027-02-04."""
    fmp = [
        {"symbol": "UNH", "date": "2027-01-20", "epsActual": None, "epsEstimated": 2.28, "revenueActual": None, "revenueEstimated": None},
        {"symbol": "UNH", "date": "2026-10-13", "epsActual": 4.69, "epsEstimated": 4.14},
    ]
    finnhub = [
        {"symbol": "UNH", "date": "2027-04-19", "hour": "", "quarter": 1, "year": 2027, "epsEstimate": 8.2565, "epsActual": None},
        {"symbol": "UNH", "date": "2027-01-25", "hour": "amc", "quarter": 4, "year": 2026, "epsEstimate": 2.2901, "epsActual": None,
         "revenueEstimate": 113449000000, "revenueActual": None},
    ]
    rows = chart_events.merge_earnings(fmp, finnhub, today=date(2026, 11, 29), symbol="UNH")
    coming = [row for row in rows if row["upcoming"]]
    # The source that names the time of day and the fiscal quarter wins the date; numbers one lacks come from the other.
    assert [(row["date"], row["timingCode"], row["fiscalQuarter"], row["fiscalYear"], row["epsEstimate"], row["revenueEstimate"]) for row in coming] == [
        ("2027-01-25", "amc", 4, 2026, 2.28, 113449000000), ("2027-04-19", "tbd", 1, 2027, 8.2565, None),
    ]
    assert [row["date"] for row in rows] == ["2026-10-13", "2027-01-25", "2027-04-19"]

    apple = chart_events.merge_earnings(
        [{"symbol": "AAPL", "date": "2027-02-04", "epsActual": None, "epsEstimated": 2.94}],
        [{"symbol": "AAPL", "date": "2027-01-27", "hour": "", "quarter": 1, "year": 2027, "epsEstimate": 2.9588, "epsActual": None},
         {"symbol": "AAPL", "date": "2027-04-28", "hour": "", "quarter": 2, "year": 2027, "epsEstimate": 2.1953, "epsActual": None}],
        today=date(2026, 11, 29), symbol="AAPL",
    )
    assert [(row["date"], row["fiscalQuarter"]) for row in apple] == [("2027-01-27", 1), ("2027-04-28", 2)]


def test_reports_with_results_days_apart_stay_two_reports():
    """Only a report still to come is joined across days: one that has happened keeps the three-day rule."""
    fmp = [{"symbol": "ZED", "date": "2026-11-05", "epsActual": 1.0, "epsEstimated": 0.9}]
    finnhub = [{"symbol": "ZED", "date": "2026-11-12", "hour": "bmo", "quarter": 3, "year": 2026, "epsEstimate": 0.95, "epsActual": 1.1}]
    rows = chart_events.merge_earnings(fmp, finnhub, today=date(2026, 11, 29), symbol="ZED")
    assert [(row["date"], row["epsActual"]) for row in rows] == [("2026-11-05", 1.0), ("2026-11-12", 1.1)]
    # A date to come is not joined across days to a report that already has its results.
    finnhub = [{"symbol": "ZED", "date": "2026-12-09", "hour": "bmo", "quarter": 4, "year": 2026, "epsEstimate": 1.2, "epsActual": None}]
    fmp = [{"symbol": "ZED", "date": "2026-11-29", "epsActual": 1.0, "epsEstimated": 0.9}]
    rows = chart_events.merge_earnings(fmp, finnhub, today=date(2026, 11, 29), symbol="ZED")
    assert [(row["date"], row["upcoming"]) for row in rows] == [("2026-11-29", False), ("2026-12-09", True)]


def test_two_quarters_to_come_are_never_joined_into_one():
    """The next two reports are about 90 days apart: each keeps its own row even when one source has only one of them."""
    fmp = [{"symbol": "ZED", "date": "2027-02-10", "epsActual": None, "epsEstimated": 1.5}]
    finnhub = [  # newest first, as the provider sends them
        {"symbol": "ZED", "date": "2027-02-25", "hour": "amc", "quarter": 1, "year": 2027, "epsEstimate": 1.7, "epsActual": None},
        {"symbol": "ZED", "date": "2027-02-01", "hour": "amc", "quarter": 4, "year": 2026, "epsEstimate": 1.4, "epsActual": None},
    ]
    rows = chart_events.merge_earnings(fmp, finnhub, today=date(2026, 11, 29), symbol="ZED")
    # The first source's date joins the nearer of the two, once.
    assert [(row["date"], row["fiscalQuarter"], row["epsEstimate"]) for row in rows] == [("2027-02-01", 4, 1.5), ("2027-02-25", 1, 1.7)]
