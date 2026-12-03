"""Webull practice Journal: today's AI read (2026-12-03, his "Use AI summaries in smart way").

One short read of how the app's Webull trades ended over a range: how many hit the target and how many the stop,
and what the stops have in common. Python works out every number (the AI only words them, and the guard refuses
any number, sign, ticker, link or advice the facts do not hold). The "Look at" line is worked out here, never AI.
At most ONE AI call per ET day, for any account or range; the attempt is saved before the call, so a restart
cannot buy a second one. Pure: no broker code, no network except through chat_ai with the owner's share.
"""
from __future__ import annotations

import json
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any, Callable, Mapping

from momx import ticker_journal

REVIEW_FILE = "journal_review.json"
MIN_REVIEW = 5               # fewer finished app trades in the range: no AI call
COMMON_MIN = 3               # "common to the stops" needs at least this many stops ...
COMMON_SHARE = 0.6           # ... and at least this share of them
REVIEW_SECONDS = ticker_journal.REVIEW_SECONDS
LABEL = "AI read, can be wrong. Only you see this."
RANGES = ("1D", "5D", "1M", "3M", "YTD", "ALL")
RANGE_WORDS = {"1D": "1D", "5D": "5D", "1M": "1M", "3M": "3M", "YTD": "YTD", "ALL": "All"}
ACCOUNT_WORDS = {"cash": "Cash", "margin": "Margin"}
OUTCOME_ORDER = (("target", "Target hit"), ("stop", "Stop loss"), ("be", "Break-even"), ("you", "Stopped by you"),
                 ("webull", "Closed in Webull"), ("expiryDay", "Expiry-day sale"), ("expired", "Expired"),
                 ("other", "Other"))
# the same buckets as the Journal's own tables (frontend/src/webullPnl.js TIME_BUCKETS / HOLD_BUCKETS)
TIME_BUCKETS = (("9:30-10:00 ET", 570, 600), ("10:00-11:00 ET", 600, 660), ("11:00-13:00 ET", 660, 780),
                ("13:00-15:00 ET", 780, 900), ("15:00-16:00 ET", 900, 1440))
HOLD_BUCKETS = (("under 5 min", 0, 5), ("5-15 min", 5, 15), ("15-60 min", 15, 60), ("1-3 hours", 60, 180),
                ("over 3 hours", 180, float("inf")))

SYSTEM = (
    "You write one short factual read of a trader's own Webull PRACTICE trades over one date range, from his journal's "
    "numbers. Use only FACTS. Write 2 or 3 plain sentences, at most 500 characters: first, how many trades reached the "
    "target and how many hit the stop, with each one's net; then what the stops have in common (side, time bought, how "
    "long held, ticker, stock stop or option stop), using only the shares the facts give. If the facts say no one thing "
    "covers most stops, say that. Copy every number exactly as the facts write it, with its sign and %. Write every "
    "number in digits, never in words. Name no stock or company that the facts do not name. No links, no e-mail "
    "addresses. Give no advice and no forecast: never say to buy, sell, hold, enter, exit or wait, never tell him what "
    "to do, and never say what a price will do. Reply with JSON only: {\"summary\": \"...\"}.")


def _d(day: str) -> date:
    return date.fromisoformat(day)


def range_start(rng: str, today: str) -> str:
    """The first day of a range ("" = from the start); the same days as webullPnl.js rangeStart."""
    if rng == "1D":
        return today
    if rng == "5D":
        day, count = _d(today), 0
        while True:
            if day.weekday() < 5:
                count += 1
            if count == 5:
                return day.isoformat()
            day -= timedelta(days=1)
    if rng in ("1M", "3M"):
        back = 1 if rng == "1M" else 3
        t = _d(today)
        y, m = divmod(t.year * 12 + (t.month - 1) - back, 12)
        last = (date(y + (m + 1) // 12, (m + 1) % 12 + 1, 1) - timedelta(days=1)).day
        return date(y, m + 1, min(t.day, last)).isoformat()
    if rng == "YTD":
        return f"{today[:4]}-01-01"
    return ""


def _end_day(leg: Mapping) -> str:
    return str(leg.get("endedOn") or leg.get("day") or "")


def _minute(stamp: Any) -> int | None:
    try:
        t = datetime.fromisoformat(str(stamp))
    except ValueError:
        return None
    return t.hour * 60 + t.minute


def _held_minutes(row: Mapping) -> float | None:
    try:
        return (datetime.fromisoformat(str(row["endedAt"])) - datetime.fromisoformat(str(row["openedAt"]))).total_seconds() / 60
    except (KeyError, TypeError, ValueError):
        return None


def _bucket(value: float | None, buckets: tuple) -> str | None:
    if value is None:
        return None
    return next((name for name, lo, hi in buckets if lo <= value < hi), None)


def review_rows(legs: list, account: str, start: str, end: str, outcome: Callable, levels: Callable) -> tuple[list, int]:
    """Finished app trades of one account that ended in [start, end]: (rows, cancelled buys). A row carries the
    outcome key, P&L, side, ticker, time bought, minutes held and which stop was hit."""
    rows, cancelled = [], 0
    for leg in legs:
        if leg.get("account") != account or leg.get("status") not in ("closed", "cancelled"):
            continue
        day = _end_day(leg)
        if not day or (start and day < start) or day > end:
            continue
        out = outcome(leg) or {}
        if out.get("key") == "cancelled":
            cancelled += 1
            continue
        lv = levels(leg) or {}
        rows.append({"key": out.get("key") or "other", "estimated": "estimated" in str(out.get("detail") or ""),
                     "pl": round(float(leg.get("pl") or 0.0), 2), "side": str(leg.get("side") or ""),
                     "ticker": str(leg.get("ticker") or ""), "bought": _bucket(_minute(leg.get("openedAt")), TIME_BUCKETS),
                     "held": _bucket(_held_minutes(leg), HOLD_BUCKETS), "stopKind": lv.get("stopHit")})
    return rows, cancelled


def _share(n: int, of: int) -> str:
    return f"{n} of {of} ({round(n / of * 100)}%)"


def _groups(rows: list) -> list[tuple[str, str, list]]:
    """(what, value, rows) for every side, time bought, hold, ticker and stop kind present."""
    out = []
    for what, field, word in (("side", "side", lambda v: v), ("time bought", "bought", lambda v: f"bought {v}"),
                              ("hold", "held", lambda v: f"held {v}"), ("ticker", "ticker", lambda v: v),
                              ("stop kind", "stopKind", lambda v: f"{v} stop")):
        for value in sorted({r[field] for r in rows if r.get(field)}):
            out.append((what, word(value), [r for r in rows if r.get(field) == value]))
    return out


def common_to_stops(rows: list) -> tuple[str, int, int] | None:
    """The one side / time / hold / ticker / stop kind that covers most stops: (words, n, stops), or None."""
    stops = [r for r in rows if r["key"] == "stop"]
    best = None
    for _what, words, group in _groups(stops):
        n = len(group)
        if n >= COMMON_MIN and n / len(stops) >= COMMON_SHARE and (best is None or n > best[1]):
            best = (words, n, len(stops))
    return best


def facts(rows: list, cancelled: int, account: str, rng: str, start: str, end: str) -> list[str]:
    """The numbers the AI may use, every share and total worked out here."""
    money = ticker_journal.money
    n = len(rows)
    won = sum(1 for r in rows if round(r["pl"] * 100) > 0)
    lost = sum(1 for r in rows if round(r["pl"] * 100) < 0)
    lines = [f"Journal: Webull practice {ACCOUNT_WORDS.get(account, account)}, {RANGE_WORDS.get(rng, rng)}, app trades "
             f"that ended {start or 'from the start'} to {end}.",
             f"Finished trades: {n}. Won: {won}. Lost: {lost}. Net: {money(sum(r['pl'] for r in rows))}."
             + (f" Cancelled buys: {cancelled}, not counted." if cancelled else "")]
    for key, word in OUTCOME_ORDER:
        group = [r for r in rows if r["key"] == key]
        if group:
            lines.append(f"{word}: {_share(len(group), n)} trades, net {money(sum(r['pl'] for r in group))}.")
    # the lines the read must have come first; the group lines fill what is left of the cap (review 2026-12-03)
    stops = [r for r in rows if r["key"] == "stop"]
    if stops:
        common = common_to_stops(rows)
        lines.append(f"Common to the stops: {common[0]}, {_share(common[1], common[2])} of the stops." if common
                     else "No one side, time bought, hold, ticker or stop kind covers most stops.")
    guessed = sum(1 for r in rows if r["estimated"])
    if guessed:
        lines.append(f"Price estimated on {guessed} trades closed in Webull.")
    for key, word in (("stop", "Stops"), ("target", "Targets")):
        group = [r for r in rows if r["key"] == key]
        for _what, words, part in _groups(group):
            if len(lines) >= ticker_journal.MAX_FACTS:
                break
            lines.append(f"{word}, {words}: {_share(len(part), len(group))}, net {money(sum(r['pl'] for r in part))}.")
    return lines[:ticker_journal.MAX_FACTS]


def look_line(rows: list) -> str | None:
    """The plain "Look at" line (no AI): the one thing most stops share, when there is one."""
    common = common_to_stops(rows)
    if not common:
        return None
    return f"Look at: {common[0]}, {common[1]} of the {common[2]} stops."


def public(entry: Any) -> dict | None:
    if not isinstance(entry, Mapping) or entry.get("status") != "done" or not isinstance(entry.get("text"), str):
        return None
    return {"text": entry["text"], "label": LABEL, "asOf": entry.get("asOf"), "trades": entry.get("trades"),
            "account": entry.get("account"), "range": entry.get("range")}


def skip_reason(real: bool) -> str:
    """Why the AI is not asked at all ("" = ask it). Nothing is recorded."""
    from momx import chat_ai
    if not chat_ai.enabled():
        return "The AI is off."
    if real:
        if chat_ai.resting("owner"):
            return "The AI is not answering right now."
        from momx import chat_limits
        if not chat_limits.LIMITS.ai_call_allowed("owner"):
            return "Today's AI allowance is used up."
    return ""


def write(lines: list, label: str, ask: Callable | None, known: frozenset) -> str | None:
    """Ask the AI ONCE; the paragraph only if every guard passes, else None."""
    from momx import chat_ai, chat_summary
    user = json.dumps({"journal": label, "FACTS": lines}, separators=(",", ":"))
    out = chat_ai._bounded(ask or chat_ai._default_ask, SYSTEM, user, chat_summary.SCHEMA, REVIEW_SECONDS,
                           "owner", rest=False)
    data = out.get("data") if isinstance(out, Mapping) and out.get("ok") else None
    if not isinstance(data, Mapping):
        return None
    return chat_summary.guarded(data.get("summary"), lines, [], "", known, counts=True) or None


def read(directory: Path, today: str) -> dict | None:
    """Today's entry, or None (another day's is not today's)."""
    doc = ticker_journal.read_json(Path(directory) / REVIEW_FILE, {})
    return doc.get("entry") if doc.get("day") == today and isinstance(doc.get("entry"), dict) else None


def save(directory: Path, today: str, entry: dict) -> None:
    ticker_journal.write_json(Path(directory) / REVIEW_FILE, {"day": today, "entry": entry})
