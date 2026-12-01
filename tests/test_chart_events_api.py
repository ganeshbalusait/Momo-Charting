"""Integration (2026-11-28, chart news and earnings icons): the real
GET /api/chart-events and GET /api/ai/headlines over HTTP, with the real
headline store behind them. Only what leaves the PC is faked: the two earnings
providers and the AI model."""

from __future__ import annotations

import time
from datetime import datetime, time as dt_time, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

from agents import ai_endpoints, ai_provider
from api_harness import api_server, running_api

SYMBOL = "ZEVT"  # not a real ticker: nothing else stores headlines for it
BUSY = "ZBSY"  # its own ticker: the scratch database is shared by the tests in a run


def stamp(days_ago: float) -> str:
    return (datetime.now(timezone.utc) - timedelta(days=days_ago)).replace(microsecond=0).isoformat()


class QuietReader:
    """Stands in for the news reader, which loads a model in the live app."""

    def annotate(self, payload):
        return payload


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    ai_endpoints.invalidate()
    for name in ("_chart_news_cache", "_chart_news_building", "_chart_earnings_book", "_chart_tone_book"):
        api_server.STATE.__dict__.pop(name, None)
    monkeypatch.setattr(api_server.STATE, "momx_jev_judge", QuietReader(), raising=False)
    # The SEC leaves the PC: no filings unless a test gives some.
    monkeypatch.setattr(api_server.DashboardState, "_sec_submissions", lambda self, symbol: None)
    monkeypatch.setenv("FMP_API_KEY", "test-only-not-a-key")
    monkeypatch.setenv("FINNHUB_API_KEY", "test-only-not-a-key")
    yield
    ai_endpoints.invalidate()
    for name in ("_chart_news_cache", "_chart_news_building", "_chart_earnings_book", "_chart_tone_book"):
        api_server.STATE.__dict__.pop(name, None)


@pytest.fixture
def stored_headlines():
    api_server.STATE._momx_news().repository.log_catalysts([
        {"symbol": SYMBOL, "headline": "Zevt CEO to testify before Congress", "source": "Benzinga",
         "url": "https://example.com/zevt-1", "published_at": stamp(0.2)},
        {"symbol": SYMBOL, "headline": "Zevt pauses server shipments", "source": "Stocktwits",
         "url": "https://example.com/zevt-2", "published_at": stamp(3)},
        {"symbol": SYMBOL, "headline": "Zevt story from last quarter", "source": "Alpaca",
         "url": "https://example.com/zevt-3", "published_at": stamp(200)},
    ])


@pytest.fixture
def earnings_sources(monkeypatch):
    asked = []

    def request(url):
        asked.append(url)
        if "financialmodelingprep" in url:
            return [
                {"symbol": SYMBOL, "date": "2099-02-24", "epsActual": None, "epsEstimated": 2.87},
                {"symbol": SYMBOL, "date": "2026-11-17", "epsActual": 2.68, "epsEstimated": 2.49},
            ]
        return {"earningsCalendar": [{"symbol": SYMBOL, "date": "2026-11-17", "hour": "amc", "epsActual": 2.68}]}

    monkeypatch.setattr(api_server.DashboardState, "_earnings_calendar_request", staticmethod(request))
    return asked


def events(api, symbol):
    """A slow earnings read answers "pending" and lands for the next call, as the chart re-asks."""
    for _ in range(40):
        status, body = api.get(f"/api/chart-events?symbol={symbol}")
        if not body.get("earningsPending"):
            return status, body
        time.sleep(0.25)
    raise AssertionError("the earnings read never finished")


def test_the_chart_gets_stored_headlines_and_earnings_for_its_ticker(stored_headlines, earnings_sources):
    with running_api() as api:
        status, body = events(api, SYMBOL.lower())
        again_status, again = events(api, SYMBOL)
    assert status == 200 and again_status == 200
    assert body["symbol"] == SYMBOL
    # Newest first; the 200-day-old story is outside the 45 days the chart shows.
    assert [item["headline"] for item in body["news"]] == [
        "Zevt CEO to testify before Congress", "Zevt pauses server shipments",
    ]
    assert body["news"][0]["url"] == "https://example.com/zevt-1" and body["news"][0]["source"] == "Benzinga"
    assert body["news"][0]["tickers"] == [SYMBOL]
    assert body["earningsPending"] is False and body["earningsError"] == ""
    past, upcoming = body["earnings"]
    assert (past["date"], past["timingCode"], past["epsActual"], past["upcoming"]) == ("2026-11-17", "amc", 2.68, False)
    assert past["surprisePct"] == 7.6
    assert (upcoming["date"], upcoming["upcoming"]) == ("2099-02-24", True)
    # The second read reuses the earnings: each provider was asked once.
    assert len(earnings_sources) == 2 and again["earnings"] == body["earnings"]


def test_a_busy_day_of_headlines_does_not_hide_last_weeks(earnings_sources):
    """NVDA stores hundreds of headlines a day: the newest N alone reached back three days."""
    busy = [
        {"symbol": BUSY, "headline": f"Zevt busy-day story {n}", "source": "Benzinga",
         "url": f"https://example.com/zevt-busy-{n}", "published_at": stamp(0.5 + n / 1000)}
        for n in range(40)
    ]
    older = [{"symbol": BUSY, "headline": "Zevt story from ten days ago", "source": "Alpaca",
              "url": "https://example.com/zevt-old", "published_at": stamp(10)}]
    api_server.STATE._momx_news().repository.log_catalysts(busy + older)
    with running_api() as api:
        status, body = events(api, BUSY)
    assert status == 200
    headlines = [item["headline"] for item in body["news"]]
    assert "Zevt story from ten days ago" in headlines
    # A day in the last week keeps up to 48 (2026-11-29); an older day keeps 8.
    assert 1 <= sum("busy-day" in text for text in headlines) <= 48
    assert headlines[0] == "Zevt busy-day story 0"


def test_a_days_headlines_come_from_all_of_its_hours(earnings_sources):
    """2026-11-29: the chart kept each day's newest eight, all from the evening on a busy ticker, so a
    5-minute chart had no icon on the candles the earlier news came out in."""
    def day(days_ago, label):
        start = (datetime.now(timezone.utc) - timedelta(days=days_ago)).replace(hour=12, minute=0, second=0, microsecond=0)
        return [
            {"symbol": "ZHRS", "headline": f"Zhrs {label} story {hour}h {n}", "source": "Benzinga",
             "url": f"https://example.com/zhrs-{label}-{hour}-{n}",
             "published_at": (start + timedelta(hours=hour, minutes=5 + n)).isoformat()}
            for hour in range(8) for n in range(10)
        ]

    api_server.STATE._momx_news().repository.log_catalysts(day(2, "recent") + day(20, "older"))
    with running_api() as api:
        status, body = events(api, "ZHRS")
    assert status == 200

    def hours(label):
        return {item["publishedAt"][11:13] for item in body["news"] if f" {label} " in item["headline"]}

    assert len(hours("recent")) == 8, "a recent day lost some of its hours"
    assert len(hours("older")) == 8, "an older day lost some of its hours"
    # 80 stored for each day: the recent one keeps one for every ten minutes that had news (two an hour here),
    # the older one 8 (one an hour).
    assert sum(" recent " in item["headline"] for item in body["news"]) == 16
    assert sum(" older " in item["headline"] for item in body["news"]) == 8


def test_a_press_release_and_an_8k_always_reach_the_chart_and_are_marked_for_a_bolt(earnings_sources):
    """2026-11-29 ("Too many icons"): a bolt only for news that matters. A press release or an 8-K buried
    under a busy ten minutes of ordinary stories, or under a bank's note-pricing filings, must still arrive."""
    start = (datetime.now(timezone.utc) - timedelta(days=3)).replace(hour=15, minute=0, second=0, microsecond=0)
    at = lambda seconds: (start + timedelta(seconds=seconds)).isoformat()
    rows = [{"symbol": "ZKEY", "headline": "Zkey Announces New Chip", "source": "PR Newswire", "url": "https://example.com/zkey-pr", "published_at": at(5)},
            {"symbol": "ZKEY", "headline": "8-K filing: Zkey Corp - Current report (2026-11-26, AccNo 0001193125-26-000001)", "source": "SEC EDGAR",
             "url": "https://www.sec.gov/zkey-8k", "summary": "Item 2.02", "published_at": at(10)}]
    rows += [{"symbol": "ZKEY", "headline": f"Zkey ordinary story {n}", "source": "Motley Fool", "url": f"https://example.com/zkey-{n}", "published_at": at(60 + n)}
             for n in range(30)]
    rows += [{"symbol": "ZKEY", "headline": f"424B2 filing: Zkey Corp - Prospectus ({n}, AccNo 0001193125-26-1{n:05d})", "source": "SEC EDGAR",
              "url": f"https://www.sec.gov/zkey-424-{n}", "published_at": at(400 + n)} for n in range(30)]
    api_server.STATE._momx_news().repository.log_catalysts(rows)
    with running_api() as api:
        status, body = events(api, "ZKEY")
    assert status == 200
    marked = {item["headline"]: item["important"] for item in body["news"]}
    assert marked.get("Zkey Announces New Chip") is True
    assert marked.get("8-K filing: earnings results released") is True
    # The ordinary story of that ten minutes arrives for the popup's list, with no bolt; the note filings do not arrive.
    plain = [name for name in marked if "ordinary story" in name]
    assert len(plain) == 1 and marked[plain[0]] is False
    assert not any("424B2" in name or "rospectus" in name for name in marked)


class FakeReader:
    """The news reader (on this PC in the live app): tags what it is given."""

    def annotate(self, payload):
        for item in payload["feed"]:
            if "testify" in item["headline"]:
                item["aiNews"] = {"label": "bearish", "p": 0.97, "provider": "fake"}
            elif "pauses" in item["headline"]:
                item["aiNews"] = {"label": "not_important", "p": None, "offTopic": True, "why": "not about ZEVT"}
        return payload


def test_headlines_come_tagged_positive_or_negative_and_off_topic_ones_are_dropped(stored_headlines, earnings_sources, monkeypatch):
    monkeypatch.setattr(api_server.STATE, "momx_jev_judge", FakeReader(), raising=False)
    with running_api() as api:
        status, body = events(api, SYMBOL)
    assert status == 200
    assert [(item["headline"], item["tone"], item["toneBy"], item["toneP"]) for item in body["news"]] == [
        ("Zevt CEO to testify before Congress", "negative", "ai", 0.97),
    ]


def test_headlines_older_than_the_readers_two_days_are_read_for_the_chart(earnings_sources, monkeypatch):
    """Measured on the live app: the reader alone tagged about 3% of a 45-day chart's headlines."""
    old = "ZOLD"
    api_server.STATE._momx_news().repository.log_catalysts([
        {"symbol": old, "headline": "Zold Corp wins a five-year supply contract", "source": "Benzinga",
         "url": "https://example.com/zold-1", "published_at": stamp(9)},
        {"symbol": old, "headline": "Zold Corp names a new office manager", "source": "Benzinga",
         "url": "https://example.com/zold-2", "published_at": stamp(11)},
    ])

    class TwoDayReader:
        enabled = True

        def annotate(self, payload):
            return payload  # nothing here is from the last two days

        @staticmethod
        def inference(text):
            good = "wins" in text
            return {"positive": 0.96 if good else 0.1, "negative": 0.01, "neutral": 0.03 if good else 0.89}

    monkeypatch.setattr(api_server.STATE, "momx_jev_judge", TwoDayReader(), raising=False)
    api_server.STATE.__dict__.pop("_chart_tone_book", None)
    with running_api() as api:
        status, first = events(api, old)
        assert api_server.STATE.__dict__["_chart_tone_book"].wait(10)
        api_server.STATE.__dict__.pop("_chart_news_cache", None)  # the chart re-reads after a minute
        status, body = events(api, old)
    assert status == 200
    # The first answer never waited for the model.
    assert {item["tone"] for item in first["news"]} <= {"neutral", "positive"}
    assert [(item["headline"], item["tone"], item["toneBy"]) for item in body["news"]] == [
        ("Zold Corp wins a five-year supply contract", "positive", "ai"),
        ("Zold Corp names a new office manager", "neutral", "ai"),
    ]


def test_the_chart_is_told_the_news_reader_is_still_reading_and_gets_the_bolts_seconds_later(earnings_sources, monkeypatch):
    """2026-11-29, Ganesh on his phone: "It takes time to show. Both earnings and news". A bolt needs
    the headline's reading; the first answer had none, and the chart only asked again a minute later."""
    ticker = "ZRDG"
    api_server.STATE._momx_news().repository.log_catalysts([
        {"symbol": ticker, "headline": "Zrdg Corp wins a five-year supply contract", "source": "Benzinga",
         "url": "https://example.com/zrdg-1", "published_at": stamp(9)},
    ])

    class SlowReader:
        enabled = True

        def annotate(self, payload):
            return payload

        @staticmethod
        def inference(text):
            time.sleep(0.2)
            return {"positive": 0.96, "negative": 0.01, "neutral": 0.03}

    monkeypatch.setattr(api_server.STATE, "momx_jev_judge", SlowReader(), raising=False)
    monkeypatch.setattr(api_server.DashboardState, "CHART_NEWS_PENDING_TTL_SECONDS", 0.0)
    with running_api() as api:
        status, first = events(api, ticker)
        assert status == 200 and first["newsPending"] is True
        assert api_server.STATE.__dict__["_chart_tone_book"].wait(10)
        deadline = time.monotonic() + 10
        body = first
        while time.monotonic() < deadline and body["newsPending"]:
            time.sleep(0.1)
            status, body = events(api, ticker)
    assert body["newsPending"] is False
    assert [(item["headline"], item["tone"], item["important"]) for item in body["news"]] == [
        ("Zrdg Corp wins a five-year supply contract", "positive", True),
    ]


def test_one_tickers_slow_headline_checks_do_not_hold_up_another_chart(earnings_sources, monkeypatch, tmp_path):
    """2026-11-30, Ganesh's FDX sheet said "Loading the headlines..." for over a minute: the real news reader
    ran its per-headline checks inside the lock every chart shares, so charts waited on each other."""
    import threading

    import news_jev
    from http_client import ApiClient

    slow, quick = "ZSLW", "ZQCK"  # tickers of their own: the scratch database is shared by the tests
    api_server.STATE._momx_news().repository.log_catalysts([
        {"symbol": slow, "headline": f"Zslw story {n}", "source": "Benzinga",
         "url": f"https://example.com/zslw-{n}", "published_at": stamp(0.1 + n / 100)} for n in range(4)
    ] + [{"symbol": quick, "headline": "Zqck quick story", "source": "Benzinga",
          "url": "https://example.com/zqck-quick", "published_at": stamp(0.1)}])
    monkeypatch.setenv("AGX_JEV_NEWS", "1")
    reader = news_jev.JevNewsJudge(tmp_path / "jev.json", key="test-only-not-a-key", post=lambda body, key: {},
                                   background=True, clock=time.time)
    reader._start = lambda: None  # nothing is sent to the AI service; the headlines just stay queued
    monkeypatch.setattr(api_server.STATE, "momx_jev_judge", reader, raising=False)
    real = news_jev.off_topic
    entered = threading.Event()

    def off_topic(item):
        if item.get("symbol") == slow:
            entered.set()
            time.sleep(0.5)  # a slow check on each of this ticker's headlines: 2 s in all
        return real(item)

    monkeypatch.setattr(news_jev, "off_topic", off_topic)
    with running_api() as api:
        other = ApiClient(api.base_url)
        busy = threading.Thread(target=lambda: other.get(f"/api/chart-events?symbol={slow}"))
        busy.start()
        assert entered.wait(10)
        started = time.monotonic()
        status, body = api.get(f"/api/chart-events?symbol={quick}")
        took = time.monotonic() - started
        busy.join(15)
    assert status == 200 and [item["headline"] for item in body["news"]] == ["Zqck quick story"]
    assert took < 1.0, f"the chart waited {took:.1f} s on another ticker's headlines"


def test_a_watchlist_chart_answers_within_a_second_while_its_full_earnings_read_runs(monkeypatch):
    """2026-11-30, Ganesh: "check all the tickers showing news and earning it should be load 1.2 sec". The
    background pass has put the ticker's dates in the book; the chart's full read (FMP, SEC) is slow."""
    import threading

    ticker = "ZFST"  # its own ticker: the scratch database is shared by the tests
    api_server.STATE._momx_news().repository.log_catalysts([
        {"symbol": ticker, "headline": f"Zfst story {n}", "source": "Benzinga",
         "url": f"https://example.com/zfst-{n}", "published_at": stamp(n / 3)} for n in range(30)
    ])
    release = threading.Event()

    def request(url):
        if "financialmodelingprep" in url:
            release.wait(10)  # the full read's slow provider
            return [{"symbol": ticker, "date": "2026-11-17", "epsActual": 2.68, "epsEstimated": 2.49}]
        return {"earningsCalendar": [{"symbol": ticker, "date": "2026-11-17", "hour": "amc", "epsActual": 2.68}]}

    monkeypatch.setattr(api_server.DashboardState, "_earnings_calendar_request", staticmethod(request))
    state = api_server.STATE
    with running_api() as api:
        state._earnings_book_for_chart().get(ticker, fetch=state._chart_earnings_fetch_finnhub, partial=True)
        started = time.monotonic()
        status, body = api.get(f"/api/chart-events?symbol={ticker}")
        took = time.monotonic() - started
        release.set()
        for _ in range(40):
            _, later = api.get(f"/api/chart-events?symbol={ticker}")
            if not later["earningsPending"]:
                break
            time.sleep(0.25)
    assert status == 200 and took < 1.0, f"the chart took {took:.2f} s"
    assert len(body["news"]) == 30 and [row["date"] for row in body["earnings"]][:1] == ["2026-11-17"]
    assert body["earningsPending"] is True                    # the full read lands on the chart's next ask
    assert later["earningsPending"] is False and later["earnings"][0]["epsEstimate"] == 2.49  # FMP's estimate


def test_the_chart_headline_read_uses_the_ticker_index(monkeypatch):
    """2026-11-30: UPPER(symbol) = ? scanned all 253,000 stored headlines (0.58 s a chart, 0.05 s with the index)."""
    import sqlite3

    repository = api_server.STATE._momx_news().repository
    seen = []
    monkeypatch.setattr(repository, "_read_only_frame", lambda sql, params=(): seen.append((sql, params)) or __import__("pandas").DataFrame())
    repository.get_catalyst_days_for_symbol("zevt", lookback_days=45, per_hour=1, recent_per_slot=1, recent_days=7)
    repository.get_catalyst_days_for_symbol("zevt", lookback_days=45)
    assert [params[0] for _, params in seen] == ["ZEVT", "ZEVT"]
    with sqlite3.connect(repository.db_path) as connection:
        for sql, params in seen:
            plan = " ".join(str(row[-1]) for row in connection.execute("EXPLAIN QUERY PLAN " + sql, params))
            assert "(symbol=?" in plan, plan


def test_a_ticker_finnhub_files_under_another_listing_gets_its_e_icon(monkeypatch):
    """2026-11-29 sweep: GOOG came back as GOOGL's rows, and FMP was out of calls (429): no E icon for 12 h."""
    def request(url):
        if "financialmodelingprep" in url:
            raise OSError("HTTP Error 429: Too Many Requests")
        return {"earningsCalendar": [
            {"symbol": "ZGLL", "date": "2099-02-02", "hour": "amc", "quarter": 4, "year": 2098, "epsEstimate": 3.2277, "epsActual": None},
        ]}

    monkeypatch.setattr(api_server.DashboardState, "_earnings_calendar_request", staticmethod(request))
    with running_api() as api:
        status, body = events(api, "ZGL")
    assert status == 200
    assert [(row["date"], row["timingCode"], row["epsEstimate"], row["upcoming"]) for row in body["earnings"]] == [
        ("2099-02-02", "amc", 3.2277, True),
    ]


def test_with_fmp_out_of_calls_the_last_report_comes_from_the_sec(monkeypatch):
    """2026-11-29, Ganesh on GOOGL's daily chart: "Earnings icon is missing"."""
    def request(url):
        if "financialmodelingprep" in url:
            raise OSError("HTTP Error 429: Too Many Requests")
        if "/stock/earnings" in url:
            return [{"period": "2026-09-30", "actual": 2.87, "estimate": 2.29, "quarter": 3, "year": 2026, "symbol": "ZSEC"}]
        return {"earningsCalendar": [{"symbol": "ZSEC", "date": "2099-02-02", "hour": "amc", "epsEstimate": 3.2277}]}

    filed = (datetime.now(timezone.utc) - timedelta(days=30)).date()
    period = filed - timedelta(days=28)
    # Filed 4:05 PM New York time (after the close), in UTC as the SEC writes it: 20:05Z only in summer time,
    # 21:05Z in winter (it failed from 2026-12-01 when "30 days ago" crossed the Nov 1 clock change).
    accepted = datetime.combine(filed, dt_time(16, 5), ZoneInfo("America/New_York")).astimezone(timezone.utc)
    asked_sec = []

    def submissions(self, symbol):
        asked_sec.append(symbol)
        return {"filings": {"recent": {
            "form": ["8-K"], "filingDate": [filed.isoformat()], "items": ["2.02,9.01"],
            "acceptanceDateTime": [accepted.strftime("%Y-%m-%dT%H:%M:%S.000Z")], "accessionNumber": ["0000-1"],
        }}}

    def quarters(url):
        if "/stock/earnings" in url:
            return [{"period": period.isoformat(), "actual": 2.87, "estimate": 2.29, "quarter": 3, "year": 2026, "symbol": "ZSEC"}]
        return request(url)

    monkeypatch.setattr(api_server.DashboardState, "_earnings_calendar_request", staticmethod(quarters))
    monkeypatch.setattr(api_server.DashboardState, "_sec_submissions", submissions)
    with running_api() as api:
        status, body = events(api, "ZSEC")
    assert status == 200 and asked_sec == ["ZSEC"]
    assert [(row["date"], row["timingCode"], row["epsActual"], row["epsEstimate"], row["upcoming"]) for row in body["earnings"]] == [
        (filed.isoformat(), "amc", 2.87, 2.29, False), ("2099-02-02", "amc", None, 3.2277, True),
    ]


def test_a_leveraged_etf_chart_shows_its_stocks_news_and_earnings(stored_headlines, earnings_sources, monkeypatch):
    """2026-11-29, Ganesh chose "The stock's": AAPU's chart shows AAPL's bolt and E icons (nobody writes news
    about the ETF). The app's own ETF -> stock list (the options side's) says which stock."""
    monkeypatch.setitem(api_server.DEFAULT_OPTION_UNDERLYING_MAP, "ZEVU", SYMBOL)
    with running_api() as api:
        status, etf = events(api, "ZEVU")
        _status, stock = events(api, SYMBOL)
    assert status == 200
    assert etf["symbol"] == "ZEVU" and etf["eventsFor"] == SYMBOL and stock["eventsFor"] == SYMBOL
    assert [item["headline"] for item in etf["news"]] == [item["headline"] for item in stock["news"]]
    assert etf["earnings"] == stock["earnings"] and etf["earnings"]
    assert etf["eventsInverse"] is False and stock["eventsInverse"] is False


def test_an_inverse_etf_is_said_to_move_opposite_its_stock(stored_headlines, earnings_sources, monkeypatch):
    """2026-11-29 review: TSLQ (-2x TSLA) was described as following TSLA, with TSLA's good news shown as good."""
    assert "TSLQ" in api_server.CHART_EVENTS_INVERSE
    monkeypatch.setitem(api_server.DEFAULT_OPTION_UNDERLYING_MAP, "ZEVQ", SYMBOL)
    monkeypatch.setattr(api_server, "CHART_EVENTS_INVERSE", {"ZEVQ"})
    with running_api() as api:
        status, body = events(api, "ZEVQ")
    assert status == 200 and (body["eventsFor"], body["eventsInverse"]) == (SYMBOL, True)


def test_the_watchlist_is_warmed_so_a_tapped_chart_has_its_news_and_earnings_ready(monkeypatch):
    # 2026-11-29: "It should work on all our watchlist tickers?" - every ticker's headlines are read
    # and its earnings asked for in the background after a restart, one at a time.
    news, earnings = [], []

    def build(self, symbol, background=False):
        assert background is True  # the pass waits behind the trader's own charts
        news.append(symbol)
        return []

    monkeypatch.setattr(api_server.DashboardState, "_chart_news_build", build)
    monkeypatch.setattr(api_server.DashboardState, "_chart_events_watchlist", lambda self: ["SPY", "AAPL", "aapl", "SPY", "ZWRM", "FRSH"])
    # FRSH was read by a chart a moment ago: the pass leaves it alone.
    api_server.STATE.__dict__["_chart_news_cache"] = {"FRSH": (time.monotonic(), [], False)}

    class Book:
        def has_fresh(self, symbol):
            return symbol == "FRSH"

        def get(self, symbol, fetch=None, partial=False):
            # The warm-up asks Finnhub only: FMP's free plan allows 250 calls a day, not 370 every restart.
            assert fetch is not None and partial is True
            earnings.append(symbol)
            if symbol == "AAPL":
                raise OSError("provider down")  # one bad ticker never stops the rest
            return {"rows": [], "pending": False, "error": ""}

    api_server.STATE.__dict__["_chart_earnings_book"] = Book()
    api_server.STATE._chart_news_warm(delay=0, pause=0, rounds=1)
    assert news == ["SPY", "AAPL", "ZWRM"]
    assert earnings == ["SPY", "AAPL", "ZWRM"]
    # With no Finnhub key the pass leaves earnings to the chart's own read (it would cache nothing for 12 h).
    news.clear(), earnings.clear()
    api_server.STATE.__dict__["_chart_news_cache"] = {}
    monkeypatch.delenv("FINNHUB_API_KEY")
    api_server.STATE._chart_news_warm(delay=0, pause=0, rounds=1)
    assert news == ["SPY", "AAPL", "ZWRM", "FRSH"] and earnings == []


def test_the_background_pass_reads_only_the_last_week_and_a_chart_reads_the_rest(monkeypatch):
    """2026-11-29 review: reading every headline of 370 tickers (~110k) every half hour kept a core busy all day."""
    ticker = "ZWEK"
    api_server.STATE._momx_news().repository.log_catalysts([
        {"symbol": ticker, "headline": "Zwek wins a contract this week", "source": "Benzinga",
         "url": "https://example.com/zwek-1", "published_at": stamp(2)},
        {"symbol": ticker, "headline": "Zwek wins a contract last month", "source": "Benzinga",
         "url": "https://example.com/zwek-2", "published_at": stamp(20)},
    ])
    read = []

    class Reader:
        enabled = True

        def annotate(self, payload):
            return payload

        @staticmethod
        def inference(text):
            read.append(text.split(".")[0])
            return {"positive": 0.9, "negative": 0.05, "neutral": 0.05}

    monkeypatch.setattr(api_server.STATE, "momx_jev_judge", Reader(), raising=False)
    api_server.STATE._chart_news_build(ticker, background=True)
    assert api_server.STATE.__dict__["_chart_tone_book"].wait(10)
    assert read == ["Zwek wins a contract this week"]
    api_server.STATE._chart_news_build(ticker)
    assert api_server.STATE.__dict__["_chart_tone_book"].wait(10)
    assert read == ["Zwek wins a contract this week", "Zwek wins a contract last month"]


def test_a_stored_8k_reaches_the_chart_in_plain_words(earnings_sources):
    filer = "ZFIL"
    api_server.STATE._momx_news().repository.log_catalysts([
        {"symbol": filer, "source": "SEC EDGAR", "via": "SEC EDGAR live", "published_at": stamp(1),
         "headline": f"8-K filing: Zfil Corp - Current report ({stamp(1)[:10]}, AccNo 0001193125-26-480257)",
         "url": "https://www.sec.gov/Archives/edgar/data/1/000119312526480257/0001193125-26-480257-index.htm",
         "summary": "Filed: 2026-11-27 AccNo: 0001193125-26-480257 Size: 141 KB Item 4.02: Non-Reliance on Previously Issued "
                    "Financial Statements Item 9.01: Financial Statements and Exhibits"},
        {"symbol": filer, "source": "SEC EDGAR", "via": "SEC EDGAR live", "published_at": stamp(1.1),
         "headline": f"424B2 filing: Zfil Corp - Prospectus ({stamp(1.1)[:10]}, AccNo 0001193125-26-480999)",
         "url": "https://www.sec.gov/Archives/edgar/data/1/x-index.htm", "summary": "Filed"},
    ])
    with running_api() as api:
        status, body = events(api, filer)
    assert status == 200
    assert [(item["headline"], item["tone"], item["toneBy"], item["source"]) for item in body["news"]] == [
        ("8-K filing: past financial statements can no longer be relied on", "negative", "filing", "SEC EDGAR"),
    ]
    assert body["news"][0]["url"].startswith("https://www.sec.gov/Archives/")


def test_a_broken_news_reader_still_gives_the_headlines(stored_headlines, earnings_sources, monkeypatch):
    class Broken:
        def annotate(self, payload):
            raise RuntimeError("model missing")

    monkeypatch.setattr(api_server.STATE, "momx_jev_judge", Broken(), raising=False)
    with running_api() as api:
        status, body = events(api, SYMBOL)
    assert status == 200 and len(body["news"]) == 2
    assert {item["tone"] for item in body["news"]} == {"neutral"}


def test_an_index_gets_news_but_no_earnings_request(earnings_sources):
    with running_api() as api:
        status, body = api.get("/api/chart-events?symbol=%24SPX")
    assert status == 200
    assert body["earnings"] == [] and body["earningsPending"] is False
    assert earnings_sources == []


def test_earnings_providers_down_still_gives_the_headlines(stored_headlines, monkeypatch):
    def request(url):
        raise OSError("provider down")

    monkeypatch.setattr(api_server.DashboardState, "_earnings_calendar_request", staticmethod(request))
    with running_api() as api:
        status, body = events(api, SYMBOL)
    assert status == 200
    assert len(body["news"]) == 2
    assert body["earnings"] == [] and "OSError" in body["earningsError"]


class FakeProvider:
    name = "fake"

    def __init__(self):
        self.calls = []

    def available(self):
        return True

    def complete(self, *, system, user, max_tokens=2000, schema=None):
        self.calls.append(user)
        return {"ok": True, "data": {"bullets": [
            {"text": "The CEO will testify to Congress.", "tone": "negative"},
            {"text": "Server shipments are paused.", "tone": "neutral"},
        ]}}


def settled(api, path):
    for _ in range(40):
        status, body = api.get(path)
        if not body.get("pending"):
            return status, body
        time.sleep(0.25)
    raise AssertionError(f"{path} never finished building")


def test_the_popup_bullets_are_written_from_the_stored_headlines(stored_headlines, monkeypatch):
    provider = FakeProvider()
    monkeypatch.setattr(ai_provider, "get_provider", lambda *args, **kwargs: provider)
    with running_api() as api:
        status, body = settled(api, f"/api/ai/headlines?symbol={SYMBOL}")
        settled(api, f"/api/ai/headlines?symbol={SYMBOL}")
    assert status == 200 and body["available"] is True
    assert body["bullets"] == ["The CEO will testify to Congress.", "Server shipments are paused."]
    assert body["bulletTones"] == ["negative", "neutral"]
    assert body["headlinesConsidered"] == 2
    # One model call for the two reads, and it was shown the stored headlines.
    assert len(provider.calls) == 1
    assert "Zevt CEO to testify before Congress" in provider.calls[0]


def test_with_no_ai_key_the_popup_says_the_summary_is_off(stored_headlines, monkeypatch):
    monkeypatch.setattr(ai_provider, "get_provider", lambda *args, **kwargs: None)
    with running_api() as api:
        status, body = settled(api, f"/api/ai/headlines?symbol={SYMBOL}")
    assert status == 200
    assert body["available"] is False and body["bullets"] == [] and "off" in body["reason"]


def test_a_stale_headline_list_is_answered_at_once_and_refreshed_behind(stored_headlines, earnings_sources, monkeypatch):
    """2026-11-29 ("I don't see now"): rebuilding NVDA's list took seconds every minute, and the chart's news
    bolt waited on it. An old list is now handed back straight away while a fresh one is built behind it."""
    import threading

    monkeypatch.setattr(api_server.DashboardState, "CHART_NEWS_TTL_SECONDS", 0.0)
    state = api_server.STATE
    first = state.chart_news_rows(SYMBOL)
    assert [item["headline"] for item in first][:1] == ["Zevt CEO to testify before Congress"]

    state._momx_news().repository.log_catalysts([
        {"symbol": SYMBOL, "headline": "Zevt brand new headline", "source": "Benzinga", "url": "https://example.com/zevt-new", "published_at": stamp(0.01)},
    ])
    gate = threading.Event()
    real = state._momx_news().repository.get_catalyst_days_for_symbol

    def slow(*args, **kwargs):
        gate.wait(10)
        return real(*args, **kwargs)

    monkeypatch.setattr(state._momx_news().repository, "get_catalyst_days_for_symbol", slow)
    started = time.monotonic()
    stale = state.chart_news_rows(SYMBOL)
    assert time.monotonic() - started < 2, "the old list was not answered at once"
    assert [item["headline"] for item in stale] == [item["headline"] for item in first]
    gate.set()
    for _ in range(80):
        if state.chart_news_rows(SYMBOL)[0]["headline"] == "Zevt brand new headline":
            break
        time.sleep(0.1)
    assert state.chart_news_rows(SYMBOL)[0]["headline"] == "Zevt brand new headline"


def test_each_earnings_row_carries_its_fiscal_quarter_and_revenue_surprise(monkeypatch):
    """2026-11-29: the earnings popup labels a report "Q3 FY2027" and shows the revenue beat, and the
    second upcoming report (about six months out) is asked for too."""
    asked = []

    def request(url):
        asked.append(url)
        if "financialmodelingprep" in url:
            return [
                {"symbol": SYMBOL, "date": "2026-11-17", "epsActual": 2.68, "epsEstimated": 2.49,
                 "revenueActual": 115844000000, "revenueEstimated": 109280400000},
                {"symbol": SYMBOL, "date": "2026-08-26", "epsActual": 2.22, "epsEstimated": 2.09},
            ]
        return {"earningsCalendar": [
            {"symbol": SYMBOL, "date": "2099-05-18", "hour": "", "quarter": 1, "year": 2100, "epsEstimate": 3.3784, "epsActual": None},
            {"symbol": SYMBOL, "date": "2099-02-23", "hour": "amc", "quarter": 4, "year": 2099, "epsEstimate": 2.9375, "epsActual": None},
            {"symbol": SYMBOL, "date": "2026-11-17", "hour": "amc", "quarter": 3, "year": 2027, "epsEstimate": 2.5252, "epsActual": 2.68},
        ]}

    monkeypatch.setattr(api_server.DashboardState, "_earnings_calendar_request", staticmethod(request))
    with running_api() as api:
        status, body = events(api, SYMBOL)
    assert status == 200
    rows = {row["date"]: row for row in body["earnings"]}
    assert list(rows) == ["2026-08-26", "2026-11-17", "2099-02-23", "2099-05-18"]
    assert (rows["2026-11-17"]["fiscalQuarter"], rows["2026-11-17"]["fiscalYear"], rows["2026-11-17"]["revenueSurprisePct"]) == (3, 2027, 6.0)
    assert (rows["2026-08-26"]["fiscalQuarter"], rows["2026-08-26"]["fiscalYear"], rows["2026-08-26"]["revenueSurprisePct"]) == (None, None, None)
    assert [(row["fiscalQuarter"], row["fiscalYear"], row["upcoming"]) for row in body["earnings"][2:]] == [(4, 2099, True), (1, 2100, True)]
    # Every field the chart already read is still there.
    assert {"date", "timingCode", "timing", "epsEstimate", "epsActual", "revenueEstimate", "revenueActual", "surprisePct", "upcoming"} <= set(rows["2026-11-17"])
    # The second provider is asked 250 days ahead (it was 120).
    from datetime import date
    from urllib.parse import parse_qs, urlparse

    window = parse_qs(urlparse(next(url for url in asked if "finnhub" in url)).query)
    assert (date.fromisoformat(window["to"][0]) - date.fromisoformat(window["from"][0])).days == 400 + 250


def test_one_report_to_come_dated_by_two_providers_days_apart_is_one_icon(monkeypatch):
    """2026-11-29 review (UNH): one provider said 20 January, the other 25 January. The chart
    drew two E icons for the one report."""
    def request(url):
        if "financialmodelingprep" in url:
            return [
                {"symbol": SYMBOL, "date": "2099-01-20", "epsActual": None, "epsEstimated": 2.28},
                {"symbol": SYMBOL, "date": "2026-10-13", "epsActual": 4.69, "epsEstimated": 4.14},
            ]
        return {"earningsCalendar": [
            {"symbol": SYMBOL, "date": "2099-04-19", "hour": "", "quarter": 1, "year": 2099, "epsEstimate": 8.2565, "epsActual": None},
            {"symbol": SYMBOL, "date": "2099-01-25", "hour": "amc", "quarter": 4, "year": 2098, "epsEstimate": 2.2901, "epsActual": None},
        ]}

    monkeypatch.setattr(api_server.DashboardState, "_earnings_calendar_request", staticmethod(request))
    with running_api() as api:
        status, body = events(api, SYMBOL)
    assert status == 200
    assert [(row["date"], row["timingCode"], row["fiscalQuarter"], row["epsEstimate"], row["upcoming"]) for row in body["earnings"]] == [
        ("2026-10-13", "tbd", None, 4.14, False), ("2099-01-25", "amc", 4, 2.28, True), ("2099-04-19", "tbd", 1, 8.2565, True),
    ]


def test_the_news_reader_is_warmed_after_a_restart_so_the_first_tap_is_not_the_slow_one(monkeypatch):
    # 2026-11-29, Ganesh: "I don't see news" - the popup sat on "Loading the headlines" because his
    # tap was the first headline read since the restart (the reader takes up to 40 s to load).
    asked = []
    monkeypatch.setattr(api_server.DashboardState, "_chart_news_build", lambda self, symbol, background=False: asked.append(symbol) or [])
    monkeypatch.setattr(api_server.DashboardState, "_chart_events_watchlist", lambda self: [])
    monkeypatch.delenv("FINNHUB_API_KEY", raising=False)
    api_server.STATE._chart_news_warm(delay=0, pause=0, rounds=1)
    assert asked == ["SPY"]
    # A failing read must never take the warm-up thread's caller down.
    monkeypatch.setattr(api_server.DashboardState, "_chart_news_build", lambda self, symbol, background=False: 1 / 0)
    monkeypatch.setattr(api_server.DashboardState, "_chart_events_watchlist", lambda self: 1 / 0)
    api_server.STATE._chart_news_warm(delay=0, pause=0, rounds=1)
