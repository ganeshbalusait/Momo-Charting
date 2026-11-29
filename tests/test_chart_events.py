"""Chart news and earnings icons (2026-11-28): the logic behind /api/chart-events
and the AI headline bullets. No network: the earnings request and the AI
provider are handed in."""

from __future__ import annotations

import threading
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
