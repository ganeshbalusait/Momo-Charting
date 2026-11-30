"""News and earnings icons under the chart's candles (2026-11-28, Ganesh, from a
TradingView screenshot: "Can we do like this ... news, earnings and news popup
with AI?" -> "Build it, don't need Dividend").

This module is the logic behind GET /api/chart-events. It does no I/O of its
own: the stored-headline rows and the earnings request are handed in.

* News: the headlines the app has already stored for the ticker.
* Earnings: the last few reports and the next one, from the two earnings
  providers the Earnings page already uses (never Schwab). Read once per ticker
  and kept for half a day, on a background thread, so a slow provider can never
  hold a chart.
"""

from __future__ import annotations

import hashlib
import re
import threading
import time
from collections import deque
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

EASTERN = ZoneInfo("America/New_York")

NEWS_LOOKBACK_DAYS = 45
# A busy ticker stores 200-700 headlines a day (NVDA, measured 2026-11-28), so
# "the newest N" only reaches back a few days and no older candle gets an icon.
# So the store is read per hour and NEWS_PER_DAY of each New York day are kept.
#
# 2026-11-29 (Ganesh, on a 5-minute chart: "in TradingView news icon ... when
# the news come with that time icon will come"): the kept headlines used to be
# each day's NEWEST eight, which on a busy ticker are all from the evening, so
# an intraday chart had no icon before the late afternoon. Now a day's
# headlines are picked across its hours, and the last NEWS_RECENT_DAYS days
# (the ones an intraday chart shows) keep NEWS_PER_RECENT_DAY each.
#
# Later the same day, on the result ("so many news" -> "Too many icons"): a
# bolt is drawn only for news that matters (``is_important``): clearly
# positive or negative, a company press release, an 8-K. The other headlines
# still reach the popup's list. A day's important headlines are always kept,
# the rest fill the day up to its cap.
NEWS_PER_DAY = 8
NEWS_RECENT_DAYS = 7
NEWS_PER_RECENT_DAY = 48
# What is read from the store: one row per hour for older days, one per ten
# minutes for the recent ones, plus every press release and 8-K.
NEWS_ROWS_PER_HOUR = 1
NEWS_ROWS_PER_RECENT_SLOT = 1
PRESS_RELEASE_SOURCES = ("pr newswire", "prnewswire", "globenewswire", "globe newswire", "business wire", "businesswire", "access newswire", "accesswire")
NEWS_PER_SYMBOL = NEWS_RECENT_DAYS * NEWS_PER_RECENT_DAY + NEWS_LOOKBACK_DAYS * NEWS_PER_DAY

# Two providers often name the same report a day apart (one dates an
# after-close report on the day, the other on the next morning).
SAME_REPORT_DAYS = 3
# A report still to come is dated by guesswork until the company confirms it,
# and the two providers' guesses can sit a week or more apart (UNH: 20 and 25
# January; AAPL: 27 January and 4 February). No company reports twice in three
# weeks, so two dates to come this close are one report.
SAME_UPCOMING_REPORT_DAYS = 20

EARNINGS_DAYS_AHEAD = 250
EARNINGS_TTL_SECONDS = 12 * 3600.0
EARNINGS_ERROR_TTL_SECONDS = 300.0
# A chart with no earnings in the book yet waits this long for the first read, then asks again (2026-11-30,
# Ganesh: "it should load 1.2 sec"; the headlines take about 0.3 s).
EARNINGS_WAIT_SECONDS = 0.8

TIMING_LABELS = {
    "bmo": "Before market open",
    "amc": "After market close",
    "dmh": "During market hours",
}


def clean_symbol(symbol: object) -> str:
    return str(symbol or "").strip().upper()


def has_earnings(symbol: object) -> bool:
    """A company ticker. An index ($SPX) or a future (/ES) reports nothing."""
    ticker = clean_symbol(symbol)
    return bool(ticker) and ticker[0] not in "$/^" and ":" not in ticker


def _number(row: dict, *keys: str) -> float | None:
    for key in keys:
        value = row.get(key)
        if value in (None, "") or isinstance(value, bool):
            continue
        try:
            return float(value)
        except (TypeError, ValueError):
            continue
    return None


def _report_date(row: object) -> date | None:
    if not isinstance(row, dict):
        return None
    try:
        return date.fromisoformat(str(row.get("date") or row.get("earningsDate") or "")[:10])
    except ValueError:
        return None


def _whole(row: dict, key: str) -> int | None:
    """A fiscal quarter or year as a whole number, else None."""
    value = row.get(key)
    if isinstance(value, bool) or value in (None, ""):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _for_symbol(row: dict, symbol: str) -> bool:
    named = clean_symbol(row.get("symbol") or row.get("ticker"))
    return not symbol or not named or named == symbol


def merge_earnings(fmp_rows: object, finnhub_rows: object, *, today: date, symbol: str = "") -> list[dict]:
    """One row per earnings report, oldest first.

    FMP has the history (four past reports) but no time of day; Finnhub has the
    time of day but only the latest reports. A report both name within
    SAME_REPORT_DAYS is one report: Finnhub's date and time, FMP's numbers
    where Finnhub has none. A report still to come (no results in either row)
    is one report up to SAME_UPCOMING_REPORT_DAYS apart: Finnhub's date, time
    and fiscal quarter, and the numbers either has.
    """
    ticker = clean_symbol(symbol)
    reports: list[dict] = []
    for raw in fmp_rows if isinstance(fmp_rows, list) else []:
        day = _report_date(raw)
        if day is None or not _for_symbol(raw, ticker):
            continue
        reports.append({
            "day": day,
            "timingCode": "tbd",
            "epsEstimate": _number(raw, "epsEstimated", "epsEstimate"),
            "epsActual": _number(raw, "epsActual", "eps"),
            "revenueEstimate": _number(raw, "revenueEstimated", "revenueEstimate"),
            "revenueActual": _number(raw, "revenueActual", "revenue"),
            "fiscalQuarter": None,
            "fiscalYear": None,
        })
    finnhub_days = [
        day for day in (_report_date(raw) for raw in (finnhub_rows if isinstance(finnhub_rows, list) else [])) if day is not None
    ]

    def to_come(item: dict) -> bool:
        return item["day"] >= today and item["epsActual"] is None and item["revenueActual"] is None

    def same_report(item: dict, fresh: dict) -> bool:
        gap = abs((item["day"] - fresh["day"]).days)
        if gap <= SAME_REPORT_DAYS:
            return True
        if gap > SAME_UPCOMING_REPORT_DAYS or item.get("joined") or not (to_come(item) and to_come(fresh)):
            return False
        # Only the second provider's date nearest to it: its next two quarters are never both joined to one row.
        return gap == min(abs((item["day"] - other).days) for other in finnhub_days)

    for raw in finnhub_rows if isinstance(finnhub_rows, list) else []:
        day = _report_date(raw)
        if day is None or not isinstance(raw, dict):
            continue
        # Finnhub's calendar is asked for this one ticker, but it may file the company under another listing
        # (2026-11-29: GOOG -> GOOGL, TSM -> 2330.TW, JD -> 9618.HK). The date and time are the company's. A
        # foreign listing's figures are in its own currency and per local share, so they are left out.
        foreign = not _for_symbol(raw, ticker) and "." in clean_symbol(raw.get("symbol") or raw.get("ticker"))
        code = str(raw.get("hour") or raw.get("time") or "").strip().lower()
        code = code if code in TIMING_LABELS else "tbd"
        fresh = {
            "day": day,
            "timingCode": code,
            "epsEstimate": None if foreign else _number(raw, "epsEstimate", "epsEstimated"),
            "epsActual": None if foreign else _number(raw, "epsActual", "eps"),
            "revenueEstimate": None if foreign else _number(raw, "revenueEstimate", "revenueEstimated"),
            "revenueActual": None if foreign else _number(raw, "revenueActual", "revenue"),
            # Finnhub names the company's own fiscal quarter (NVDA's October quarter is Q3 of fiscal 2027).
            "fiscalQuarter": _whole(raw, "quarter"),
            "fiscalYear": _whole(raw, "year"),
        }
        near = [item for item in reports if same_report(item, fresh)]
        match = min(near, key=lambda item: abs((item["day"] - day).days)) if near else None
        if match is None:
            fresh["joined"] = True
            reports.append(fresh)
            continue
        if abs((match["day"] - day).days) > SAME_REPORT_DAYS:
            match["joined"] = True
        match["day"] = day
        match["timingCode"] = code if code != "tbd" else match["timingCode"]
        for key in ("epsEstimate", "epsActual", "revenueEstimate", "revenueActual", "fiscalQuarter", "fiscalYear"):
            if match[key] is None:
                match[key] = fresh[key]

    out: list[dict] = []
    for item in sorted(reports, key=lambda entry: entry["day"]):
        actual, estimate = item["epsActual"], item["epsEstimate"]
        surprise = None
        if actual is not None and estimate not in (None, 0):
            surprise = round((actual - estimate) / abs(estimate) * 100.0, 1)
        revenue, revenue_estimate = item["revenueActual"], item["revenueEstimate"]
        revenue_surprise = None
        if revenue is not None and revenue_estimate not in (None, 0):
            revenue_surprise = round((revenue - revenue_estimate) / abs(revenue_estimate) * 100.0, 1)
        out.append({
            "date": item["day"].isoformat(),
            "timingCode": item["timingCode"],
            "timing": TIMING_LABELS.get(item["timingCode"], "Time not confirmed"),
            "epsEstimate": estimate,
            "epsActual": actual,
            "revenueEstimate": item["revenueEstimate"],
            "revenueActual": item["revenueActual"],
            "surprisePct": surprise,
            "fiscalQuarter": item["fiscalQuarter"],
            "fiscalYear": item["fiscalYear"],
            "revenueSurprisePct": revenue_surprise,
            # A report dated today or later with no result yet is still to come.
            "upcoming": item["day"] >= today and actual is None,
        })
    return out


ESTIMATED_NEXT_REPORT_DAYS = 91  # 13 weeks: a quarter later, on the same weekday
SEC_REPORT_LOOKBACK_DAYS = 400
# Two results filings closer than this are one quarter (a preliminary filing, then the report): the later is kept.
SEC_REPORT_SAME_QUARTER_DAYS = 45
# A report is filed within this many days after its quarter ends.
SEC_REPORT_AFTER_PERIOD_DAYS = 75


def _sec_timing(accepted: object) -> str:
    """bmo / dmh / amc from the SEC's acceptance time (UTC), read in New York time."""
    try:
        moment = datetime.fromisoformat(str(accepted or "").replace("Z", "+00:00"))
    except ValueError:
        return "tbd"
    if moment.tzinfo is None:
        return "tbd"
    local = moment.astimezone(EASTERN)
    minutes = local.hour * 60 + local.minute
    return "bmo" if minutes < 9 * 60 + 30 else ("amc" if minutes >= 16 * 60 else "dmh")


def sec_report_rows(submissions: object, quarters: object, *, today: date, symbol: str = "") -> list[dict]:
    """Past earnings reports from the company's own SEC filings (2026-11-29, Ganesh: "Earnings icon is
    missing" when FMP, the only source of past reports, was out of free calls).

    Each 8-K whose items include 2.02 ("results of operations") is a report, dated the day it was filed and
    timed from the minute the SEC accepted it. Finnhub's free last-four-quarters (``quarters``: period,
    actual, estimate, quarter, year) gives the EPS of the quarter that ended before it. Rows come out in
    Finnhub's calendar shape, newest first, for ``merge_earnings``."""
    recent = ((submissions.get("filings") or {}).get("recent") or {}) if isinstance(submissions, dict) else {}
    forms = recent.get("form") if isinstance(recent, dict) else None
    if not isinstance(forms, list):
        return []

    def column(name: str) -> list:
        values = recent.get(name)
        return values if isinstance(values, list) else []

    filed, items, accepted = column("filingDate"), column("items"), column("acceptanceDateTime")
    oldest = today - timedelta(days=SEC_REPORT_LOOKBACK_DAYS)
    found: list[tuple[date, str]] = []
    for index, form in enumerate(forms):
        if str(form or "").upper() != "8-K":
            continue
        codes = [code.strip() for code in str(items[index] if index < len(items) else "").split(",")]
        day = _report_date({"date": filed[index] if index < len(filed) else ""})
        if "2.02" not in codes or day is None or not oldest <= day <= today:
            continue
        found.append((day, _sec_timing(accepted[index] if index < len(accepted) else "")))
    periods = []
    for row in quarters if isinstance(quarters, list) else []:
        period = _report_date({"date": row.get("period")}) if isinstance(row, dict) else None
        if period is not None:
            periods.append((period, row))
    out: list[dict] = []
    for day, hour in sorted(set(found), reverse=True):
        if out and (date.fromisoformat(out[-1]["date"]) - day).days < SEC_REPORT_SAME_QUARTER_DAYS:
            continue
        near = [(period, row) for period, row in periods if 0 < (day - period).days <= SEC_REPORT_AFTER_PERIOD_DAYS]
        quarter = max(near, key=lambda pair: pair[0])[1] if near else {}
        out.append({
            "symbol": clean_symbol(symbol), "date": day.isoformat(), "hour": hour,
            "quarter": _whole(quarter, "quarter") if quarter else None,
            "year": _whole(quarter, "year") if quarter else None,
            "epsActual": _number(quarter, "actual") if quarter else None,
            "epsEstimate": _number(quarter, "estimate") if quarter else None,
        })
    return out


class EarningsRows(list):
    """Earnings rows from only one of the two providers: ``error`` names the one that failed."""

    def __init__(self, rows: list, *, error: str = "") -> None:
        super().__init__(rows)
        self.error = error


def fetch_earnings(
    symbol: str,
    request: Callable[[str], Any],
    *,
    fmp_key: str = "",
    finnhub_key: str = "",
    today: date,
    past_reports: Callable[[], list] | None = None,
    unlisted_too: bool = True,
) -> list[dict]:
    """Ask both earnings providers for one ticker. One failing is not a failure;
    both failing raises, so the caller retries soon instead of keeping "none".
    ``past_reports`` (sec_report_rows' shape) is asked only when no past report
    came back (FMP out of calls, or a company its free plan does not cover)."""
    ticker = clean_symbol(symbol)
    fmp_rows = finnhub_rows = None
    errors: list[str] = []
    asked = 0
    if fmp_key:
        asked += 1
        try:
            payload = request(
                f"https://financialmodelingprep.com/stable/earnings?{urlencode({'symbol': ticker, 'apikey': fmp_key})}"
            )
            fmp_rows = payload.get("data") if isinstance(payload, dict) else payload
            if not isinstance(fmp_rows, list):
                raise ValueError("unreadable answer")
        except Exception as exc:  # noqa: BLE001 - the other provider may still answer
            fmp_rows = None
            errors.append(f"FMP {type(exc).__name__}")
    if finnhub_key:
        asked += 1
        try:
            window = {
                "from": (today - timedelta(days=400)).isoformat(),
                # 250 days: far enough for the next TWO reports (120 only reached the next one).
                "to": (today + timedelta(days=EARNINGS_DAYS_AHEAD)).isoformat(),
                "symbol": ticker,
                "token": finnhub_key,
            }
            payload = request(f"https://finnhub.io/api/v1/calendar/earnings?{urlencode(window)}")
            finnhub_rows = payload.get("earningsCalendar") if isinstance(payload, dict) else None
            if not isinstance(finnhub_rows, list):
                raise ValueError("unreadable answer")
        except Exception as exc:  # noqa: BLE001
            finnhub_rows = None
            errors.append(f"Finnhub {type(exc).__name__}")
    if asked and len(errors) == asked:
        raise OSError("; ".join(errors))
    calendar = list(finnhub_rows or [])
    rows = merge_earnings(fmp_rows, calendar, today=today, symbol=ticker)
    # FMP gave nothing (out of calls, or a company its free plan does not cover): Finnhub's calendar alone names
    # the latest report at most (LITE that evening), so the earlier ones come from the SEC. Also when no provider
    # lists the company at all (HUT, GLXY): a fund has no results filings, so it still gets nothing.
    # ``unlisted_too`` False (the background pass): a company no provider lists waits for a chart's own read, so
    # the watchlist's ~40 funds cost no SEC and Finnhub calls on every pass.
    if past_reports is not None and (rows or unlisted_too) and (not fmp_rows or not any(not row.get("upcoming") for row in rows)):
        try:
            past = past_reports()
        except Exception:  # noqa: BLE001 - the SEC being slow never costs the providers' rows
            past = []
        if isinstance(past, list) and past:
            calendar += past
            rows = merge_earnings(fmp_rows, calendar, today=today, symbol=ticker)
    # No announced next date (a company that just reported: GAP, ANF, DLTR): an estimated one 13 weeks after the
    # last report, the same weekday, marked "estimated" (Ganesh, 2026-11-29: "Yes, marked estimated").
    reported = [row for row in rows if not row.get("upcoming")]
    if reported and not any(row.get("upcoming") for row in rows):
        guess = date.fromisoformat(max(row["date"] for row in reported)) + timedelta(days=ESTIMATED_NEXT_REPORT_DAYS)
        if guess > today:
            calendar.append({"symbol": ticker, "date": guess.isoformat(), "hour": ""})
            rows = merge_earnings(fmp_rows, calendar, today=today, symbol=ticker)
            for row in rows:
                if row.get("upcoming") and row.get("date") == guess.isoformat():
                    row["estimated"] = True
    if errors and not rows:
        # One provider failed and the other had nothing: that is not "no earnings" (it was kept 12 hours).
        raise OSError("; ".join(errors))
    if errors:
        # One provider's answer: shown, but asked again soon rather than kept for 12 hours.
        return EarningsRows(rows, error="; ".join(errors))
    return rows


class EarningsBook:
    """Earnings per ticker: read once on a background thread, reused for ``ttl``.

    ``get`` waits at most ``wait`` seconds; a slower read answers
    ``pending: True`` and lands in the book for the next call.

    2026-11-29: the server's background pass over the watchlist reads with
    ``fetch`` (Finnhub only: FMP's free plan allows 250 calls a day) and
    ``partial=True``. Such an entry serves the pass, but a chart's own read
    (no ``fetch``) reads it again in full. A failed re-read keeps the rows
    already shown and only reports the error.
    """

    def __init__(
        self,
        fetch: Callable[[str], list],
        *,
        ttl: float = EARNINGS_TTL_SECONDS,
        wait: float = EARNINGS_WAIT_SECONDS,
        error_ttl: float = EARNINGS_ERROR_TTL_SECONDS,
    ) -> None:
        self._fetch = fetch
        self.ttl = float(ttl)
        self.wait = float(wait)
        self.error_ttl = float(error_ttl)
        self._lock = threading.Lock()
        # ticker -> (when, rows, error, partial)
        self._entries: dict[str, tuple[float, list, str, bool]] = {}
        self._building: dict[str, threading.Event] = {}

    def _run(self, ticker: str, done: threading.Event, fetch: Callable[[str], list] | None = None, partial: bool = False) -> None:
        rows: list = []
        error = ""
        try:
            answer = (fetch or self._fetch)(ticker)
            rows = list(answer) if isinstance(answer, list) else []
            error = str(getattr(answer, "error", "") or "")
        except Exception as exc:  # noqa: BLE001 - the chart shows no icons, never an error page
            error = f"{type(exc).__name__}: {exc}"
        with self._lock:
            before = self._entries.get(ticker)
            if error and before is not None and before[1] and len(rows) < len(before[1]):
                # A rate limit or an outage must not wipe the earnings already on the chart (one provider's
                # rows replace them only when they are at least as many).
                rows, partial = list(before[1]), before[3]
            self._entries[ticker] = (time.monotonic(), rows, error, partial)
            self._building.pop(ticker, None)
        done.set()

    def has_fresh(self, symbol: object) -> bool:
        ticker = clean_symbol(symbol)
        with self._lock:
            entry = self._entries.get(ticker)
            return entry is not None and (time.monotonic() - entry[0]) < (self.error_ttl if entry[2] else self.ttl)

    def get(self, symbol: object, fetch: Callable[[str], list] | None = None, partial: bool = False) -> dict:
        ticker = clean_symbol(symbol)
        if not has_earnings(ticker):
            return {"rows": [], "pending": False, "error": ""}
        now = time.monotonic()
        with self._lock:
            entry = self._entries.get(ticker)
            fresh = entry is not None and (now - entry[0]) < (self.error_ttl if entry[2] else self.ttl)
            # A chart's own read wants the full answer, not the background pass's Finnhub-only one.
            if fresh and (partial or not entry[3]):
                return {"rows": list(entry[1]), "pending": False, "error": entry[2]}
            done = self._building.get(ticker)
            if done is None:
                done = threading.Event()
                self._building[ticker] = done
                threading.Thread(
                    target=self._run, args=(ticker, done, fetch if partial else None, partial),
                    name=f"chart-earnings-{ticker}", daemon=True,
                ).start()
        if entry is not None and entry[1]:
            # Rows are already in the book (the background pass's dates, or last read's): shown at once, and the
            # full read lands for the chart's next ask (2026-11-30: the chart waited up to 1.5 s for it).
            return {"rows": list(entry[1]), "pending": True, "error": ""}
        finished = done.wait(max(0.0, self.wait))
        with self._lock:
            latest = self._entries.get(ticker)
        if finished and latest is not None:
            return {"rows": list(latest[1]), "pending": False, "error": latest[2]}
        # Still reading: last time's rows if there are any, and say more is coming.
        return {"rows": list(entry[1]) if entry is not None else [], "pending": True, "error": ""}


class ToneBook:
    """Older headlines read for the chart, on one background thread.

    The app's news reader only reads headlines from the last two days (it
    exists for the live MomX News column), so on a 45-day chart almost every
    headline came back untagged (measured 2026-11-29: about 3% tagged). This
    reads the rest with the same local model: ``infer(text)`` returns
    {"positive", "negative", "neutral"} probabilities. ``get`` never waits: a
    headline not read yet answers None and is queued; it is there on a later
    call. Kept in memory only (a restart re-reads, about 15 ms a headline).

    Two lanes (2026-11-29 review): headlines of a chart the trader opened
    (newest request first, never refused) are read before the server's
    background pass over the watchlist (oldest first, at most
    ``back_backlog`` waiting). Readings are kept under a short hash of the
    text, so ``limit`` readings fit in a few tens of MB.
    """

    def __init__(
        self, infer: Callable[[str], dict], *, limit: int = 200000, backlog: int = 4000, back_backlog: int = 1500,
    ) -> None:
        self._infer = infer
        self.limit = int(limit)
        self.backlog = int(backlog)
        self.back_backlog = int(back_backlog)
        self._lock = threading.Lock()
        self._done: dict[str, dict | None] = {}
        self._front: list[tuple[str, str]] = []
        self._back: deque[tuple[str, str]] = deque()
        self._queued: set[str] = set()
        self._in_front: set[str] = set()
        self._worker: threading.Thread | None = None
        self.errors = 0

    @staticmethod
    def _key(text: str) -> str:
        norm = " ".join(str(text or "").split()).casefold()
        return hashlib.blake2b(norm.encode("utf-8"), digest_size=12).hexdigest() if norm else ""

    def _run(self) -> None:
        while True:
            with self._lock:
                if self._front:
                    key, text = self._front.pop()  # newest request first
                    self._in_front.discard(key)
                elif self._back:
                    key, text = self._back.popleft()
                else:
                    self._worker = None
                    return
                if key in self._done:
                    continue
            reading = None
            try:
                scores = self._infer(text)
                best = max(("positive", "negative", "neutral"), key=lambda name: float(scores.get(name) or 0.0))
                label = {"positive": "bullish", "negative": "bearish", "neutral": "not_important"}[best]
                reading = {"label": label, "p": round(float(scores[best]), 3)}
            except Exception:  # noqa: BLE001 - an unreadable headline stays untagged
                self.errors += 1
            with self._lock:
                self._queued.discard(key)
                self._done[key] = reading
                if len(self._done) > self.limit:
                    for stale in list(self._done)[: len(self._done) - self.limit]:
                        self._done.pop(stale, None)

    def get(self, text: str, *, background: bool = False, queue: bool = True) -> dict | None:
        """The raw reading {"label": bullish|bearish|not_important, "p"}, or None if not read yet."""
        key = self._key(text)
        if not key:
            return None
        with self._lock:
            if key in self._done:
                return self._done[key]
            if not queue:
                return None
            if background:
                if key not in self._queued and len(self._back) < self.back_backlog:
                    self._queued.add(key)
                    self._back.append((key, str(text)))
            elif len(self._front) < self.backlog and key not in self._in_front:
                # A headline waiting in the background lane moves up when a chart asks for it.
                self._queued.add(key)
                self._in_front.add(key)
                self._front.append((key, str(text)))
            if self._worker is None and (self._front or self._back):
                self._worker = threading.Thread(target=self._run, name="chart-news-tone", daemon=True)
                self._worker.start()
        return None

    def has_read(self, text: str) -> bool:
        """Has this headline been read (even if the reading failed)?"""
        key = self._key(text)
        with self._lock:
            return not key or key in self._done

    def is_queued(self, text: str) -> bool:
        """Is this headline waiting for (or being given) a reading?"""
        key = self._key(text)
        with self._lock:
            return bool(key) and key in self._queued

    def backlog_size(self, *, background: bool = True) -> int:
        with self._lock:
            return len(self._back) if background else len(self._front)

    def wait(self, timeout: float = 10.0) -> bool:
        """Block until the backlog is read (tests)."""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            with self._lock:
                if self._worker is None and not self._front and not self._back:
                    return True
            time.sleep(0.01)
        return False

def _published(row: dict) -> str:
    return str(row.get("published_at") or row.get("publishedAt") or row.get("created_at") or row.get("storedAt") or "")


def _sort_key(stamp: str) -> float:
    try:
        parsed = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
    except ValueError:
        return 0.0
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.timestamp()


TONES = ("positive", "negative", "neutral")


def tone_of(reading: object, stored_sentiment: object = "") -> dict:
    """Is this headline good or bad news for the stock? (2026-11-29, Ganesh:
    "news is bullish or bearish ... I mean news is positive or negative".)

    ``reading`` is the app's news reader's verdict on the headline
    (item["aiNews"] / item["jev"]: label bullish / bearish / not_important,
    already demoted to not_important when it is unsure or the story is about
    several companies). Where the reader has not read the headline (it only
    reads the last two days), the headline's stored keyword score is used, and
    only its clear cases.

    Returns {"tone", "toneBy", "toneP"}: toneBy says who decided ("ai" the
    reader, "keywords" the stored score, "" nobody: neutral by default).
    """
    if isinstance(reading, dict):
        label = str(reading.get("label") or "").strip().lower()
        if label in ("bullish", "bearish"):
            try:
                confidence = round(float(reading.get("p")), 3)
            except (TypeError, ValueError):
                confidence = None
            return {"tone": "positive" if label == "bullish" else "negative", "toneBy": "ai", "toneP": confidence}
        if label == "not_important":
            return {"tone": "neutral", "toneBy": "ai", "toneP": None}
    stored = str(stored_sentiment or "").strip().lower()
    if stored == "negative":
        return {"tone": "negative", "toneBy": "keywords", "toneP": None}
    if stored in ("positive", "strong"):
        return {"tone": "positive", "toneBy": "keywords", "toneP": None}
    return {"tone": "neutral", "toneBy": "", "toneP": None}


# ---- SEC filings in plain words (2026-11-29) ---------------------------------
# The app stores every filing as "8-K filing: Block, Inc. - Current report
# (2026-11-27, AccNo 0001193125-26-480257)" - unique per filing, which the store
# needs, but it tells a trader nothing. What an 8-K is ABOUT is in the stored
# summary as SEC item codes ("Item 2.02: Results of Operations ..."). On the
# chart each filing reads as what happened.

FILING_RE = re.compile(r"^(?P<form>[A-Za-z0-9 /\-]+?) filing: (?P<company>.+?)(?: - (?P<description>.+?))? \((?P<day>\d{4}-\d{2}-\d{2})")
ITEM_RE = re.compile(r"Item (\d{1,2}\.\d{2})")

# 8-K item -> (what it means, tone). Tone only where the event itself is bad
# news for shareholders whatever the details; everything else is neutral (an
# earnings release can be good or bad, the code does not say which).
EIGHT_K_ITEMS: dict[str, tuple[str, str]] = {
    "1.01": ("signed a major agreement", "neutral"),
    "1.02": ("a major agreement was ended", "neutral"),
    "1.03": ("bankruptcy or receivership", "negative"),
    "1.05": ("cybersecurity incident", "negative"),
    "2.01": ("completed buying or selling a business", "neutral"),
    "2.02": ("earnings results released", "neutral"),
    "2.03": ("took on new debt", "neutral"),
    "2.04": ("a debt came due early", "negative"),
    "2.05": ("restructuring or layoff costs", "neutral"),
    "2.06": ("wrote down the value of assets", "negative"),
    "3.01": ("delisting notice or listing rule failure", "negative"),
    "3.02": ("sold shares privately", "neutral"),
    "3.03": ("changed shareholder rights", "neutral"),
    "4.01": ("changed its auditor", "neutral"),
    "4.02": ("past financial statements can no longer be relied on", "negative"),
    "5.01": ("change of control", "neutral"),
    "5.02": ("director or top officer change", "neutral"),
    "5.03": ("changed its bylaws or fiscal year", "neutral"),
    "5.07": ("shareholder vote results", "neutral"),
    "7.01": ("public disclosure (Reg FD)", "neutral"),
    "8.01": ("other event", "neutral"),
}
# The items that say least come last in the line, and exhibits (9.01) never show.
_ITEM_ORDER = {code: rank for rank, code in enumerate(
    ["1.03", "4.02", "3.01", "1.05", "2.04", "2.06", "2.02", "1.01", "1.02", "2.01", "5.01", "5.02", "2.05", "2.03",
     "3.02", "3.03", "4.01", "5.03", "5.07", "7.01", "8.01"])}

FORM_PLAIN = {
    "10-Q": "Quarterly report filed (10-Q)",
    "10-K": "Annual report filed (10-K)",
    "6-K": "Foreign company report (6-K)",
    "3": "New insider reported their holdings (Form 3)",
    "4": "Insider bought or sold shares (Form 4)",
    "S-1": "Registered to sell new shares (S-1)",
    "S-3": "Shelf registration to sell securities (S-3)",
    "424B5": "Prospectus for a share or debt sale (424B5)",
    "DEF 14A": "Proxy statement for the shareholder meeting",
    "SCHEDULE 13D": "Large holder with plans for the company reported a stake (13D)",
    "SCHEDULE 13G": "Large passive holder reported a stake (13G)",
}
# Pricing supplements for a bank's structured notes: thousands a week on bank
# tickers, never news about the bank.
FORMS_DROPPED = ("424B2", "424B3")


def filing_headline(headline: object, summary: object = "") -> dict | None:
    """A stored SEC filing headline in plain words.

    Returns None for a headline that is not a stored filing, else
    {"headline", "tone", "day", "drop"}: ``drop`` is True for filings that are
    never news about the company (structured-note pricing supplements).
    """
    match = FILING_RE.match(" ".join(str(headline or "").split()))
    if not match:
        return None
    form = match.group("form").strip().upper()
    amended = form.endswith("/A")
    base = form[:-2] if amended else form
    day = match.group("day")
    if base in FORMS_DROPPED:
        return {"headline": "", "tone": "neutral", "day": day, "drop": True}
    tone = "neutral"
    if base == "8-K":
        codes = sorted({code for code in ITEM_RE.findall(str(summary or "")) if code in EIGHT_K_ITEMS},
                       key=lambda code: _ITEM_ORDER.get(code, 99))
        if codes:
            labels = [EIGHT_K_ITEMS[code][0] for code in codes[:3]]
            text = "8-K filing: " + "; ".join(labels)
            if any(EIGHT_K_ITEMS[code][1] == "negative" for code in codes):
                tone = "negative"
        else:
            text = "8-K filing: company announcement"
    else:
        text = FORM_PLAIN.get(base)
        if not text:
            description = " ".join(str(match.group("description") or "").split())
            text = f"{base} filing" + (f": {description}" if description else "")
    if amended:
        text += " (amended)"
    return {"headline": text, "tone": tone, "day": day, "drop": False}


def off_topic(reading: object) -> bool:
    """The reader found the headline is not about this ticker at all."""
    return isinstance(reading, dict) and reading.get("offTopic") is True


LAW_FIRM_ADVERT = re.compile(
    r"investigat|class action|shareholder|investor alert|investors? (?:who|with|to)|deadline|lawsuit|law (?:firm|offices)|LLP|LLC is|fair deal|securities fraud|lead plaintiff",
    re.IGNORECASE,
)


def is_press_release(source: object) -> bool:
    name = str(source or "").strip().lower()
    return any(name.startswith(wire) for wire in PRESS_RELEASE_SOURCES)


def is_important(item: dict) -> bool:
    """Does this headline get a bolt on the chart? (2026-11-29, Ganesh: "Too
    many icons".) Yes for clearly positive or negative news, a company press
    release and an 8-K; no for the rest, which the popup still lists."""
    if item.get("tone") in ("positive", "negative"):
        return True
    headline = str(item.get("headline") or "")
    if item.get("filing"):
        return headline.startswith("8-K")
    # A press release counts when it is the company's own: tagged with this
    # ticker alone (a release that only mentions the company carries the
    # issuer's ticker too), and not a law firm's advert for a lawsuit.
    return (
        is_press_release(item.get("source"))
        and len(item.get("tickers") or []) <= 1
        and not LAW_FIRM_ADVERT.search(headline)
    )


# Words that are in every finance headline: never a company's name.
_NOT_A_NAME = frozenset("""
the and for with from that this why how what when will its his her has have had are was were not but you your our all new now
stock stocks shares share market markets today week month year price target analyst analysts says said after before over under
buy sell hold rally drop falls fall rises rise jumps slips gains loses earnings revenue quarter report reports ceo inc corp company
nasdaq dow jones futures investors investor billion million trillion still could should would may might into than more most best
""".split())
_WORD = re.compile(r"[A-Za-z][A-Za-z&'.-]{2,}")
NAME_MIN_HEADLINES = 4
NAME_SHARE = 0.4


def name_words(items: object, symbol: str) -> list[str]:
    """What the company is called in headlines, learned from the stories
    tagged with this ticker alone: the words in at least 40% of them (at
    least four such stories). NVDA -> ["nvidia"]. [] when it cannot tell."""
    ticker = str(symbol or "").strip().upper()
    own = [
        str(item.get("headline") or "") for item in (items if isinstance(items, (list, tuple)) else [])
        if isinstance(item, dict) and [str(name).upper() for name in (item.get("tickers") or [])] == [ticker]
        and not item.get("filing") and not str(item.get("source") or "").upper().startswith("SEC")
    ]
    if len(own) < NAME_MIN_HEADLINES:
        return []
    counts: dict[str, int] = {}
    for headline in own:
        words = {word.casefold().removesuffix("'s").strip(".-'") for word in _WORD.findall(headline)}
        for word in words:
            if len(word) >= 3 and word not in _NOT_A_NAME and word != ticker.casefold():
                counts[word] = counts.get(word, 0) + 1
    need = max(NAME_MIN_HEADLINES, int(len(own) * NAME_SHARE + 0.999))
    return sorted((word for word, count in counts.items() if count >= need), key=lambda word: (-counts[word], word))[:3]


def about_the_stock(item: dict, symbol: str, names: list[str]) -> bool:
    """False for a story tagged with other companies too whose headline names
    neither this ticker nor its company (2026-11-29: NVDA's list led with
    "Great News for Tesla Investors"). A filing always stays, and so does
    every story when the company's name could not be learned."""
    if not names or item.get("filing") or len(item.get("tickers") or []) <= 1:
        return True
    text = str(item.get("headline") or "").casefold()
    ticker = str(symbol or "").strip().casefold()
    if ticker and re.search(rf"(?<![a-z0-9]){re.escape(ticker)}(?![a-z0-9])", text):
        return True
    return any(name in text for name in names)


def _across_the_day(items: list[dict], cap: int) -> list[dict]:
    """``cap`` of one day's headlines (newest first in, newest first out), taken
    in turns from each hour so every part of the day keeps some. When a turn
    has more hours left than room, the hours taken are spread evenly over the
    day (not the newest ones: that left a busy older day with evening news
    only)."""
    if cap <= 0:
        return []
    if len(items) <= cap:
        return items
    hours: dict[int, list[dict]] = {}
    for item in items:
        hours.setdefault(int(_sort_key(item["publishedAt"]) // 3600), []).append(item)
    queues = [hours[hour] for hour in sorted(hours, reverse=True)]
    kept: list[dict] = []
    turn = 0
    while len(kept) < cap:
        waiting = [queue for queue in queues if turn < len(queue)]
        if not waiting:
            break
        room = cap - len(kept)
        if len(waiting) > room:
            step = len(waiting) / room
            waiting = [waiting[int(index * step)] for index in range(room)]
        kept.extend(queue[turn] for queue in waiting)
        turn += 1
    kept.sort(key=lambda item: _sort_key(item["publishedAt"]), reverse=True)
    return kept


def news_items(
    rows: object, limit: int = NEWS_PER_SYMBOL, per_day: int = NEWS_PER_DAY, *,
    recent_per_day: int = 0, recent_days: int = NEWS_RECENT_DAYS, now: datetime | None = None, symbol: str = "",
) -> list[dict]:
    """Stored headline rows -> what the chart reads: newest first, one per story,
    at most ``per_day`` for any one New York day, picked across that day's
    hours. With ``recent_per_day``, each of the last ``recent_days`` New York
    days keeps that many instead. A row may carry the news reader's verdict
    ("aiNews") and the stored keyword score ("sentiment"): each headline comes
    out with its tone, and a headline the reader found is not about the ticker
    is left out."""
    items: list[dict] = []
    for row in rows if isinstance(rows, (list, tuple)) else []:
        if not isinstance(row, dict):
            continue
        headline = " ".join(str(row.get("headline") or "").split())
        stamp = _published(row)
        if not headline or not _sort_key(stamp):
            continue
        reading = row.get("aiNews")
        filing = filing_headline(headline, row.get("summary")) if str(row.get("source") or "").upper().startswith("SEC") else None
        if row.get("filing") is True:
            # Already rewritten (the server keeps the finished list and passes it through here again).
            filing = {"headline": headline, "tone": row.get("tone") or "neutral", "drop": False}
        if filing is not None:
            if filing["drop"]:
                continue
            # The reader read the raw "8-K filing: ..." line, which says nothing: the item codes decide.
            headline = filing["headline"]
            row = {**row, "tone": filing["tone"], "toneBy": "filing" if filing["tone"] != "neutral" else "", "toneP": None}
        elif off_topic(reading):
            continue
        items.append({
            "important": False,
            "headline": headline,
            "filing": filing is not None,
            "url": str(row.get("url") or ""),
            "source": str(row.get("source") or ""),
            "publishedAt": stamp,
            # The tickers the story is tagged with, this chart's first (TradingView shows their logos).
            "tickers": [str(name).strip().upper() for name in (row.get("tickers") or []) if str(name or "").strip()][:3],
            # A row that already went through here (the server keeps the finished list) keeps its tone.
            **({"tone": row["tone"], "toneBy": str(row.get("toneBy") or ""), "toneP": row.get("toneP")}
               if row.get("tone") in TONES else tone_of(reading, row.get("sentiment"))),
        })
    if symbol:
        # Stories about other companies that only carry this ticker's tag are left out.
        names = name_words(items, symbol)
        items = [item for item in items if about_the_stock(item, symbol, names)]
    items.sort(key=lambda item: _sort_key(item["publishedAt"]), reverse=True)
    seen: set[str] = set()
    by_day: dict[str, list[dict]] = {}
    for item in items:
        day = datetime.fromtimestamp(_sort_key(item["publishedAt"]), EASTERN).date().isoformat()
        # Filings read the same every time ("Insider bought or sold shares"): one a day is kept, not one ever.
        key = item["headline"].casefold() + (f"|{day}" if item.get("filing") else "")
        if key in seen:
            continue
        seen.add(key)
        item["important"] = is_important(item)
        by_day.setdefault(day, []).append(item)
    today = (now or datetime.now(timezone.utc)).astimezone(EASTERN).date()
    first_recent = (today - timedelta(days=max(int(recent_days), 1) - 1)).isoformat()
    out: list[dict] = []
    for day in sorted(by_day, reverse=True):
        cap = int(recent_per_day) if int(recent_per_day) > 0 and day >= first_recent else int(per_day)
        cap = max(cap, 1)
        marked = _across_the_day([item for item in by_day[day] if item["important"]], cap)
        plain = _across_the_day([item for item in by_day[day] if not item["important"]], cap - len(marked))
        out.extend(sorted(marked + plain, key=lambda item: _sort_key(item["publishedAt"]), reverse=True))
        if len(out) >= max(int(limit), 1):
            break
    return out[:max(int(limit), 1)]


def digest_rows(items: object, limit: int = 20, *, recent_days: int = NEWS_RECENT_DAYS, now: datetime | None = None) -> list[dict]:
    """The headlines the AI summary is written from: the last week's, the
    news that matters first (``important``), then the rest, newest first in
    each. A busy ticker's newest twenty are mostly market wrap-ups and other
    companies' stories that only mention it (2026-11-29). With nothing in the
    last week, the newest headlines there are."""
    rows = [item for item in items if isinstance(item, dict) and item.get("headline")] if isinstance(items, (list, tuple)) else []
    cutoff = ((now or datetime.now(timezone.utc)) - timedelta(days=max(int(recent_days), 1))).timestamp()
    recent = [item for item in rows if _sort_key(str(item.get("publishedAt") or "")) >= cutoff]
    pool = recent or rows
    pool = sorted(pool, key=lambda item: _sort_key(str(item.get("publishedAt") or "")), reverse=True)
    return ([item for item in pool if item.get("important")] + [item for item in pool if not item.get("important")])[:max(int(limit), 1)]


def build_payload(symbol: object, news_rows: object, earnings: dict, *, news_error: str = "") -> dict:
    ticker = clean_symbol(symbol)
    return {
        "symbol": ticker,
        # The server hands in its finished list: this pass only cleans a raw one, it never cuts a day again.
        "news": news_items(news_rows, recent_per_day=NEWS_PER_RECENT_DAY, symbol=ticker),
        "newsLookbackDays": NEWS_LOOKBACK_DAYS,
        "newsError": news_error,
        "earnings": list(earnings.get("rows") or []),
        "earningsPending": bool(earnings.get("pending")),
        "earningsError": str(earnings.get("error") or ""),
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
