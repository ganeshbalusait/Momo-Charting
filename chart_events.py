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

import threading
import time
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

EASTERN = ZoneInfo("America/New_York")

NEWS_LOOKBACK_DAYS = 45
# A busy ticker stores 200-700 headlines a day (NVDA, measured 2026-11-28), so
# "the newest N" only reaches back a few days and no older candle gets an icon.
# The store is read per day (NEWS_ROWS_PER_DAY of each UTC day, a few spare for
# repeats and the UTC / New York day edge) and NEWS_PER_DAY of each New York
# day are kept.
NEWS_ROWS_PER_DAY = 16
NEWS_PER_DAY = 8
NEWS_PER_SYMBOL = 45 * NEWS_PER_DAY

# Two providers often name the same report a day apart (one dates an
# after-close report on the day, the other on the next morning).
SAME_REPORT_DAYS = 3

EARNINGS_TTL_SECONDS = 12 * 3600.0
EARNINGS_ERROR_TTL_SECONDS = 300.0
EARNINGS_WAIT_SECONDS = 1.5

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


def _for_symbol(row: dict, symbol: str) -> bool:
    named = clean_symbol(row.get("symbol") or row.get("ticker"))
    return not symbol or not named or named == symbol


def merge_earnings(fmp_rows: object, finnhub_rows: object, *, today: date, symbol: str = "") -> list[dict]:
    """One row per earnings report, oldest first.

    FMP has the history (four past reports) but no time of day; Finnhub has the
    time of day but only the latest reports. A report both name within
    SAME_REPORT_DAYS is one report: Finnhub's date and time, FMP's numbers
    where Finnhub has none.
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
        })
    for raw in finnhub_rows if isinstance(finnhub_rows, list) else []:
        day = _report_date(raw)
        if day is None or not _for_symbol(raw, ticker):
            continue
        code = str(raw.get("hour") or raw.get("time") or "").strip().lower()
        code = code if code in TIMING_LABELS else "tbd"
        fresh = {
            "day": day,
            "timingCode": code,
            "epsEstimate": _number(raw, "epsEstimate", "epsEstimated"),
            "epsActual": _number(raw, "epsActual", "eps"),
            "revenueEstimate": _number(raw, "revenueEstimate", "revenueEstimated"),
            "revenueActual": _number(raw, "revenueActual", "revenue"),
        }
        match = next((item for item in reports if abs((item["day"] - day).days) <= SAME_REPORT_DAYS), None)
        if match is None:
            reports.append(fresh)
            continue
        match["day"] = day
        match["timingCode"] = code if code != "tbd" else match["timingCode"]
        for key in ("epsEstimate", "epsActual", "revenueEstimate", "revenueActual"):
            if match[key] is None:
                match[key] = fresh[key]

    out: list[dict] = []
    for item in sorted(reports, key=lambda entry: entry["day"]):
        actual, estimate = item["epsActual"], item["epsEstimate"]
        surprise = None
        if actual is not None and estimate not in (None, 0):
            surprise = round((actual - estimate) / abs(estimate) * 100.0, 1)
        out.append({
            "date": item["day"].isoformat(),
            "timingCode": item["timingCode"],
            "timing": TIMING_LABELS.get(item["timingCode"], "Time not confirmed"),
            "epsEstimate": estimate,
            "epsActual": actual,
            "revenueEstimate": item["revenueEstimate"],
            "revenueActual": item["revenueActual"],
            "surprisePct": surprise,
            # A report dated today or later with no result yet is still to come.
            "upcoming": item["day"] >= today and actual is None,
        })
    return out


def fetch_earnings(
    symbol: str,
    request: Callable[[str], Any],
    *,
    fmp_key: str = "",
    finnhub_key: str = "",
    today: date,
) -> list[dict]:
    """Ask both earnings providers for one ticker. One failing is not a failure;
    both failing raises, so the caller retries soon instead of keeping "none"."""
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
                "to": (today + timedelta(days=120)).isoformat(),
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
    return merge_earnings(fmp_rows, finnhub_rows, today=today, symbol=ticker)


class EarningsBook:
    """Earnings per ticker: read once on a background thread, reused for ``ttl``.

    ``get`` waits at most ``wait`` seconds; a slower read answers
    ``pending: True`` and lands in the book for the next call.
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
        self._entries: dict[str, tuple[float, list, str]] = {}
        self._building: dict[str, threading.Event] = {}

    def _run(self, ticker: str, done: threading.Event) -> None:
        rows: list = []
        error = ""
        try:
            answer = self._fetch(ticker)
            rows = answer if isinstance(answer, list) else []
        except Exception as exc:  # noqa: BLE001 - the chart shows no icons, never an error page
            error = f"{type(exc).__name__}: {exc}"
        with self._lock:
            self._entries[ticker] = (time.monotonic(), rows, error)
            self._building.pop(ticker, None)
        done.set()

    def get(self, symbol: object) -> dict:
        ticker = clean_symbol(symbol)
        if not has_earnings(ticker):
            return {"rows": [], "pending": False, "error": ""}
        now = time.monotonic()
        with self._lock:
            entry = self._entries.get(ticker)
            if entry is not None and (now - entry[0]) < (self.error_ttl if entry[2] else self.ttl):
                return {"rows": list(entry[1]), "pending": False, "error": entry[2]}
            done = self._building.get(ticker)
            if done is None:
                done = threading.Event()
                self._building[ticker] = done
                threading.Thread(
                    target=self._run, args=(ticker, done), name=f"chart-earnings-{ticker}", daemon=True
                ).start()
        finished = done.wait(max(0.0, self.wait))
        with self._lock:
            fresh = self._entries.get(ticker)
        if finished and fresh is not None:
            return {"rows": list(fresh[1]), "pending": False, "error": fresh[2]}
        # Still reading: last time's rows if there are any, and say more is coming.
        return {"rows": list(entry[1]) if entry is not None else [], "pending": True, "error": ""}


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


def news_items(rows: object, limit: int = NEWS_PER_SYMBOL, per_day: int = NEWS_PER_DAY) -> list[dict]:
    """Stored headline rows -> what the chart reads: newest first, one per story,
    at most ``per_day`` for any one New York day."""
    items: list[dict] = []
    for row in rows if isinstance(rows, (list, tuple)) else []:
        if not isinstance(row, dict):
            continue
        headline = " ".join(str(row.get("headline") or "").split())
        stamp = _published(row)
        if not headline or not _sort_key(stamp):
            continue
        items.append({
            "headline": headline,
            "url": str(row.get("url") or ""),
            "source": str(row.get("source") or ""),
            "publishedAt": stamp,
        })
    items.sort(key=lambda item: _sort_key(item["publishedAt"]), reverse=True)
    seen: set[str] = set()
    days: dict[str, int] = {}
    out: list[dict] = []
    for item in items:
        key = item["headline"].casefold()
        if key in seen:
            continue
        seen.add(key)
        day = datetime.fromtimestamp(_sort_key(item["publishedAt"]), EASTERN).date().isoformat()
        if days.get(day, 0) >= max(int(per_day), 1):
            continue
        days[day] = days.get(day, 0) + 1
        out.append(item)
        if len(out) >= max(int(limit), 1):
            break
    return out


def build_payload(symbol: object, news_rows: object, earnings: dict, *, news_error: str = "") -> dict:
    ticker = clean_symbol(symbol)
    return {
        "symbol": ticker,
        "news": news_items(news_rows),
        "newsLookbackDays": NEWS_LOOKBACK_DAYS,
        "newsError": news_error,
        "earnings": list(earnings.get("rows") or []),
        "earningsPending": bool(earnings.get("pending")),
        "earningsError": str(earnings.get("error") or ""),
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
