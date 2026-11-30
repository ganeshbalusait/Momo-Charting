"""Size & check (2026-11-30, owner only): his own limits, a pre-trade check list, today's numbers and one phone alert.

The trader buys short-dated options from his phone. This module only does arithmetic and reads saved files:

* NEVER places, changes or cancels an order, never blocks a trade, never calls Schwab or any broker.
* Today's money comes from the owner's REAL Schwab fills as momx/schwab_history.py saved them (read once a day
  after 16:30 ET plus at most one manual refresh an hour), turned into trades by momx/my_insights.pair_trades
  (FIFO per contract, after fees). "Today" is only as fresh as that last read: the reply says when it was
  (today.fromSchwab). Nothing here imports the reader that sends requests.
* Earnings: the app's own earnings calendar without the network: flags._earnings_dates(use_network=False) (his
  reviewed screenshot imports, 45 days) plus the saved market-events copy (momx/market_events.read: the Earnings
  Calendar rows for watchlist tickers, next 7 days).
* Market day: the app's one NYSE table (momx/chart_levels.MARKET_HOLIDAYS / EARLY_CLOSE_DAYS, 2026 and 2027).
  The holiday NAMES below are only labels for those dates. After 2027 the table has to be extended there.

Files (artifacts/trade_check/, or AGX_TRADE_CHECK_DIR):
    limits.json             the owner's limits + savedAt
    plans/<YYYY-MM-DD>.json the day's saved plans (bookkeeping only)
    alert.json              {"day", "sentAt", "attempts", "lastError"}: the one daily-limit push

IV rank rule
------------
For each saved day under artifacts/oi_chain_history/<day>/<HHMM>/<SYMBOL>.json.gz take the LAST saved slot that
holds the symbol. That day's IV is read from the expiry nearest 30 calendar days out among the expiries at least 5
days out: the median `volatility` of the call and the put whose strikes are nearest the underlying price.

The saved chain files (seen 2026-11-29) carry no per-contract `volatility` field: the chain builder uses the ATM
call/put IV to make `expiryExpectedMoves` (move = price x IV x sqrt((DTE - 1) / 365), api_server
_expected_move_for_expiry) and drops it. When the rows have no `volatility`, the day's IV is that same ATM IV read
back out of the expiry's expected move: IV = move / (price x sqrt((DTE - 1) / 365)). The chain's root
`impliedVolatility` is NOT used: it is Schwab's root figure (29.0 for every ticker on 2026-11-29).

`current` = the same reading from the live chain (artifacts/oi_chain_cache/<SYMBOL>.json.gz), else the newest
saved day. rank = round((current - low) / (high - low) x 100) over the saved days with current standing in for
today. Fewer than 10 days or a flat range: rank None with a note. No reading at all: iv None.
Past days never change, so each (symbol, day) reading is cached in memory.
"""
from __future__ import annotations

import gzip
import json
import math
import os
import re
import threading
import time
import uuid
from datetime import date, datetime, timedelta
from pathlib import Path
from statistics import median
from typing import Any, Callable, Iterable

from momx import my_insights, schwab_history

ET = schwab_history.ET

DEFAULTS: dict[str, Any] = {
    "money": 5000.0, "maxLossPerTrade": 150.0, "maxMoneyPerTrade": 500.0, "dailyLossLimit": 300.0,
    "maxTradesPerDay": 3, "windowStart": "09:35", "windowEnd": "11:30", "pauseAfterLossMinutes": 15,
    "stopPct": 50.0, "spreadWarnPct": 6.0, "ivWarnRank": 70,
}
LABELS = {
    "money": "Money", "maxLossPerTrade": "Max loss per trade", "maxMoneyPerTrade": "Max money per trade",
    "dailyLossLimit": "Daily loss limit", "maxTradesPerDay": "Max trades per day", "windowStart": "Window start",
    "windowEnd": "Window end", "pauseAfterLossMinutes": "Pause after a loss", "stopPct": "Stop",
    "spreadWarnPct": "Spread warning", "ivWarnRank": "IV warning rank",
}
INTEGER_FIELDS = ("maxTradesPerDay", "pauseAfterLossMinutes", "ivWarnRank")
SESSION_OPEN, SESSION_CLOSE = 9 * 60 + 30, 16 * 60

IV_TARGET_DAYS = 30
IV_MIN_DAYS_OUT = 5
IV_RANK_MIN_DAYS = 10

PLAN_MAX_CHECKS = 30
PLAN_MAX_TEXT = 300
PLAN_STATUSES = ("ok", "read", "stop")
SYMBOL_RE = re.compile(r"^\$?[A-Z][A-Z0-9.\-]{0,9}$")

ALERT_EVERY_SECONDS = 60.0
ALERT_MAX_ATTEMPTS = 2           # a failed push is tried at most once more that day
ALERT_ENV = "AGX_TRADE_CHECK_ALERT"

HOLIDAY_NAMES = {
    "2026-01-01": "New Year's Day", "2026-01-19": "Martin Luther King Jr. Day", "2026-02-16": "Presidents' Day",
    "2026-04-03": "Good Friday", "2026-05-25": "Memorial Day", "2026-06-19": "Juneteenth",
    "2026-07-03": "Independence Day (observed)", "2026-09-07": "Labor Day", "2026-11-26": "Thanksgiving",
    "2026-12-25": "Christmas",
    "2027-01-01": "New Year's Day", "2027-01-18": "Martin Luther King Jr. Day", "2027-02-15": "Presidents' Day",
    "2027-03-26": "Good Friday", "2027-05-31": "Memorial Day", "2027-06-18": "Juneteenth (observed)",
    "2027-07-05": "Independence Day (observed)", "2027-09-06": "Labor Day", "2027-11-25": "Thanksgiving",
    "2027-12-24": "Christmas (observed)",
}
EARLY_CLOSE_NAMES = {"2026-11-27": "Day after Thanksgiving", "2026-12-24": "Christmas Eve",
                     "2027-11-26": "Day after Thanksgiving"}


class CheckError(ValueError):
    """A request this module refuses, in plain words. status is the HTTP status to answer with."""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.message, self.status = message, status


# ---------------------------------------------------------------- where things live
def root() -> Path:
    override = os.environ.get("AGX_TRADE_CHECK_DIR", "").strip()
    if override:
        return Path(override)
    from config import ARTIFACTS_DIR
    return Path(ARTIFACTS_DIR) / "trade_check"


def artifacts_root() -> Path:
    """Where the chain cache and the chain history live (read only)."""
    from config import ARTIFACTS_DIR
    return Path(ARTIFACTS_DIR)


_FILES = threading.RLock()


def _read_json(path: Path, default):
    with _FILES:
        try:
            doc = json.loads(Path(path).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return default
    return doc if isinstance(doc, type(default)) else default


def _write_json(path: Path, doc) -> None:
    path = Path(path)
    text = json.dumps(doc, indent=1, default=str)
    with _FILES:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_text(text, encoding="utf-8", newline="\n")
        for attempt in range(5):                 # a virus scanner may hold the file a moment
            try:
                tmp.replace(path)
                return
            except PermissionError:
                if attempt == 4:
                    raise
                time.sleep(0.05 * (attempt + 1))


def _now(now: datetime | None) -> datetime:
    return (now or datetime.now(ET)).astimezone(ET)


def _iso(moment: datetime) -> str:
    return moment.astimezone(ET).replace(microsecond=0).isoformat()


def _finite(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


# ---------------------------------------------------------------- limits
def _money_text(v: float) -> str:
    return f"${v:,.0f}" if float(v).is_integer() else f"${v:,.2f}"


def parse_number(value, field: str) -> float:
    """A number from 5000, "5000", "$5,000" or "50%". Raises CheckError naming the field."""
    label = LABELS.get(field, field)
    if isinstance(value, bool) or value is None:
        raise CheckError(f"{label} must be a number.")
    if isinstance(value, (int, float)):
        number = float(value)
    else:
        text = re.sub(r"[\s$,%]", "", str(value))
        try:
            number = float(text)
        except ValueError:
            raise CheckError(f"{label} must be a number.") from None
    if not math.isfinite(number):
        raise CheckError(f"{label} must be a number.")
    return number


def _whole(value, field: str) -> int:
    number = parse_number(value, field)
    if not number.is_integer():
        raise CheckError(f"{LABELS[field]} must be a whole number.")
    return int(number)


def _hhmm(value, field: str) -> str:
    match = re.fullmatch(r"(\d{1,2}):(\d{2})", str(value or "").strip())
    minute = int(match.group(1)) * 60 + int(match.group(2)) if match and int(match.group(2)) < 60 else None
    if minute is None or not SESSION_OPEN <= minute <= SESSION_CLOSE:
        raise CheckError(f"{LABELS[field]} must be a time like 09:35 between 09:30 and 16:00 ET.")
    return f"{minute // 60:02d}:{minute % 60:02d}"


def validate_limits(raw: dict) -> dict:
    """The full, checked set of limits (savedAt not included). Each failure is a CheckError naming the field."""
    if not isinstance(raw, dict):
        raise CheckError("The limits must be sent as a set of named values.")
    out: dict[str, Any] = {}
    money = parse_number(raw.get("money"), "money")
    if not 100 <= money <= 10_000_000:
        raise CheckError("Money must be between $100 and $10,000,000.")
    out["money"] = round(money, 2)
    for field in ("maxLossPerTrade", "maxMoneyPerTrade", "dailyLossLimit"):
        number = parse_number(raw.get(field), field)
        if not 10 <= number <= money:
            raise CheckError(f"{LABELS[field]} must be between $10 and your money ({_money_text(out['money'])}).")
        out[field] = round(number, 2)
    trades = _whole(raw.get("maxTradesPerDay"), "maxTradesPerDay")
    if not 1 <= trades <= 50:
        raise CheckError("Max trades per day must be a whole number from 1 to 50.")
    out["maxTradesPerDay"] = trades
    out["windowStart"] = _hhmm(raw.get("windowStart"), "windowStart")
    out["windowEnd"] = _hhmm(raw.get("windowEnd"), "windowEnd")
    if out["windowStart"] >= out["windowEnd"]:
        raise CheckError("Window start must be earlier than window end.")
    pause = _whole(raw.get("pauseAfterLossMinutes"), "pauseAfterLossMinutes")
    if not 0 <= pause <= 240:
        raise CheckError("Pause after a loss must be a whole number of minutes from 0 to 240.")
    out["pauseAfterLossMinutes"] = pause
    stop = parse_number(raw.get("stopPct"), "stopPct")
    if not 5 <= stop <= 95:
        raise CheckError("Stop must be between 5% and 95%.")
    out["stopPct"] = round(stop, 2)
    spread = parse_number(raw.get("spreadWarnPct"), "spreadWarnPct")
    if not 1 <= spread <= 50:
        raise CheckError("Spread warning must be between 1% and 50%.")
    out["spreadWarnPct"] = round(spread, 2)
    rank = _whole(raw.get("ivWarnRank"), "ivWarnRank")
    if not 1 <= rank <= 100:
        raise CheckError("IV warning rank must be a whole number from 1 to 100.")
    out["ivWarnRank"] = rank
    return out


def defaults() -> dict:
    return {**DEFAULTS, "savedAt": None}


def limits_path() -> Path:
    return root() / "limits.json"


def load_limits() -> dict:
    """The stored limits over the defaults. A stored copy that no longer passes the checks gives the defaults."""
    stored = _read_json(limits_path(), {})
    try:
        checked = validate_limits({**DEFAULTS, **{k: v for k, v in stored.items() if k in DEFAULTS}})
    except CheckError:
        return defaults()
    return {**checked, "savedAt": stored.get("savedAt") if stored else None}


def save_limits(partial, now: datetime | None = None) -> dict:
    """Merge `partial` over the stored limits, check the result, save it. Raises CheckError."""
    if not isinstance(partial, dict):
        raise CheckError("The limits must be sent as a set of named values.")
    current = load_limits()
    merged = {k: current[k] for k in DEFAULTS}
    merged.update({k: v for k, v in partial.items() if k in DEFAULTS})
    checked = {**validate_limits(merged), "savedAt": _iso(_now(now))}
    _write_json(limits_path(), checked)
    return checked


def reset_limits(now: datetime | None = None) -> dict:
    saved = {**DEFAULTS, "savedAt": _iso(_now(now))}
    _write_json(limits_path(), saved)
    return saved


# ---------------------------------------------------------------- today's numbers from the saved fills
def _short_date(day: str | None) -> str:
    try:
        d = date.fromisoformat(str(day)[:10])
    except (TypeError, ValueError):
        return ""
    return f"{d.month}/{d.day}"


def contract_text(underlying, strike, put_call, expiry) -> str:
    """'AAPL 230C 12/5'."""
    side = "C" if str(put_call or "").upper().startswith("C") else "P" if put_call else ""
    strike_text = f"{float(strike):g}" if _finite(strike) else "?"
    return " ".join(p for p in (str(underlying or "").upper(), f"{strike_text}{side}", _short_date(expiry)) if p)


def _from_schwab(status: dict | None) -> dict:
    status = status or {}
    return {"lastReadAt": status.get("lastReadAt"), "state": str(status.get("state") or "never"),
            "canRefresh": bool(status.get("canRefresh")), "nextManualAt": status.get("nextManualAt")}


def opening_orders_on(fills: Iterable[dict], day: str) -> int:
    """Opening BUY orders on `day`: partial fills of one order count once; closing orders and expiries do not."""
    count = 0
    for order in my_insights.orders_from_fills(fills):
        if order.get("side") != "BUY" or order.get("kind") in my_insights.EVENT_KINDS:
            continue
        if str(order.get("positionEffect") or "OPENING").upper() != "OPENING":
            continue
        if str(order.get("at") or "")[:10] == day:
            count += 1
    return count


def today_numbers(fills: list[dict], limits: dict, now: datetime | None = None, status: dict | None = None,
                  trades: list[dict] | None = None) -> dict:
    now = _now(now)
    day = now.date().isoformat()
    if trades is None:
        trades, _ = my_insights.pair_trades(fills, day)
    closed = [t for t in trades if str(t.get("exitAt") or "")[:10] == day and not t.get("valueUnknown")
              and _finite(t.get("pnl"))]
    closed.sort(key=lambda t: (str(t.get("exitAt") or ""), t["id"]), reverse=True)
    pnl = round(sum(t["pnl"] for t in closed), 2)
    loss = next((t for t in closed if t["pnl"] < 0), None)
    return {
        "day": day, "closedPnl": float(pnl), "trades": opening_orders_on(fills, day),
        "lastLoss": {"at": loss["exitAt"], "symbol": loss["underlying"], "pnl": float(loss["pnl"])} if loss else None,
        "limitReached": pnl <= -float(limits["dailyLossLimit"]),
        "closed": [{"symbol": t["underlying"], "contract": contract_text(t["underlying"], t["strike"], t["putCall"], t["expiry"]),
                    "exitAt": t["exitAt"], "pnl": float(t["pnl"])} for t in closed],
        "fromSchwab": _from_schwab(status),
    }


def holding_of(open_positions: list[dict], symbol: str | None) -> list[dict]:
    if not symbol:
        return []
    want = symbol.lstrip("$").upper()
    return [{"optionSymbol": p.get("optionSymbol"), "quantity": p.get("quantity"), "putCall": p.get("putCall"),
             "strike": p.get("strike"), "expiry": p.get("expiry")}
            for p in open_positions if str(p.get("underlying") or "").lstrip("$").upper() == want]


# ---------------------------------------------------------------- earnings (saved calendars only)
def earnings_for(symbol: str | None, now: datetime | None = None, events: dict | None = None,
                 manual: dict | None = None) -> dict | None:
    if not symbol:
        return None
    now = _now(now)
    today = now.date()
    want = symbol.lstrip("$").upper()
    found: list[date] = []
    if manual is None:
        try:
            from momx import flags
            manual = flags._earnings_dates(today, flags.EARNINGS_CALENDAR_HORIZON_DAYS, use_network=False)
        except Exception:  # noqa: BLE001 - a missing calendar is "unknown", never an error
            manual = {}
    when = manual.get(want)
    if isinstance(when, date):
        found.append(when)
    if events is None:
        try:
            from momx import market_events
            events = market_events.read(now)
        except Exception:  # noqa: BLE001
            events = {}
    for item in (events or {}).get("items") or []:
        if not isinstance(item, dict) or item.get("kind") != "earnings" or str(item.get("symbol") or "").upper() != want:
            continue
        try:
            found.append(date.fromisoformat(str(item.get("date"))[:10]))
        except ValueError:
            continue
    ahead = sorted(d for d in found if d >= today)
    if not ahead:
        return None
    return {"date": ahead[0].isoformat(), "daysAway": (ahead[0] - today).days}


# ---------------------------------------------------------------- IV from saved chains
_IV_CACHE: dict[tuple, tuple] = {}
_IV_LOCK = threading.Lock()


def _chain_day(chain: dict, fallback: str | None) -> date | None:
    stamp = str(chain.get("scannedAt") or "")
    try:
        return datetime.fromisoformat(stamp).astimezone(ET).date()
    except ValueError:
        pass
    try:
        return date.fromisoformat(str(fallback)[:10])
    except (TypeError, ValueError):
        return None


def _rows(chain: dict) -> list[dict]:
    rows = chain.get("selectedExpiryChainRows")
    if not isinstance(rows, list) or not rows:
        rows = list(chain.get("callRows") or []) + list(chain.get("putRows") or [])
    return [r for r in rows if isinstance(r, dict)]


def iv_reading(chain: dict | None, day: str | None = None) -> float | None:
    """One chain's IV in percent by the rule at the top of this file, or None."""
    if not isinstance(chain, dict):
        return None
    price = chain.get("underlyingPrice")
    if not _finite(price) or price <= 0:
        return None
    chain_day = _chain_day(chain, day)
    by_expiry: dict[str, dict] = {}
    for row in _rows(chain):
        expiry = str(row.get("expiry") or "")[:10]
        if not expiry or not _finite(row.get("strike")):
            continue
        dte = row.get("days_to_expiration")
        if not _finite(dte):
            try:
                dte = (date.fromisoformat(expiry) - chain_day).days if chain_day else None
            except ValueError:
                dte = None
        if dte is None:
            continue
        held = by_expiry.setdefault(expiry, {"dte": int(dte), "CALL": [], "PUT": []})
        side = str(row.get("side") or row.get("putCall") or "").upper()
        if side in ("CALL", "PUT"):
            held[side].append(row)
    candidates = [(e, v) for e, v in by_expiry.items() if v["dte"] >= IV_MIN_DAYS_OUT]
    if not candidates:
        return None
    expiry, held = min(candidates, key=lambda item: (abs(item[1]["dte"] - IV_TARGET_DAYS), item[1]["dte"]))
    values = []
    for side in ("CALL", "PUT"):
        if not held[side]:
            continue
        nearest = min(held[side], key=lambda r: abs(float(r["strike"]) - price))
        vol = nearest.get("volatility")
        if _finite(vol) and vol > 0:
            values.append(float(vol))
    if values:
        return round(median(values), 2)
    move = (chain.get("expiryExpectedMoves") or {}).get(expiry) if isinstance(chain.get("expiryExpectedMoves"), dict) else None
    remaining = held["dte"] - 1
    if _finite(move) and move > 0 and remaining > 0:
        return round(move / (price * math.sqrt(remaining / 365.0)) * 100.0, 2)
    return None


def _read_chain(path: Path) -> dict | None:
    try:
        with gzip.open(path, "rt", encoding="utf-8") as handle:
            doc = json.load(handle)
    except (OSError, ValueError, EOFError):
        return None
    return doc if isinstance(doc, dict) else None


def _cached_file_reading(key: tuple, path: Path, day: str | None) -> float | None:
    try:
        mtime = path.stat().st_mtime
    except OSError:
        return None
    with _IV_LOCK:
        held = _IV_CACHE.get(key)
        if held and held[0] == (str(path), mtime):
            return held[1]
    value = iv_reading(_read_chain(path), day)
    with _IV_LOCK:
        _IV_CACHE[key] = ((str(path), mtime), value)
    return value


def saved_day_readings(symbol: str, artifacts: Path | None = None) -> dict[str, float]:
    """{day: IV} from the last saved slot of each day that holds the symbol."""
    history = Path(artifacts or artifacts_root()) / "oi_chain_history"
    name = f"{symbol.upper()}.json.gz"
    out: dict[str, float] = {}
    try:
        days = sorted(p for p in history.iterdir() if p.is_dir() and re.fullmatch(r"\d{4}-\d{2}-\d{2}", p.name))
    except OSError:
        return out
    for folder in days:
        try:
            slots = sorted((s for s in folder.iterdir() if s.is_dir() and s.name.isdigit()), reverse=True)
        except OSError:
            continue
        path = next((s / name for s in slots if (s / name).is_file()), None)
        if path is None:
            continue
        value = _cached_file_reading(("day", str(history), symbol.upper(), folder.name), path, folder.name)
        if value is not None:
            out[folder.name] = value
    return out


def iv_rank(symbol: str | None, now: datetime | None = None, artifacts: Path | None = None) -> dict | None:
    if not symbol:
        return None
    now = _now(now)
    sym = symbol.lstrip("$").upper()
    base = Path(artifacts or artifacts_root())
    history = saved_day_readings(sym, base)
    live = _cached_file_reading(("live", str(base), sym), base / "oi_chain_cache" / f"{sym}.json.gz", now.date().isoformat())
    if live is not None:
        current = live
        history[now.date().isoformat()] = live          # the live chain stands in for today's saved copy
    elif history:
        current = history[max(history)]
    else:
        return None
    values = list(history.values())
    low, high, days = min(values), max(values), len(values)
    out = {"current": round(current, 1), "low": round(low, 1), "high": round(high, 1), "rank": None, "days": days}
    if days < IV_RANK_MIN_DAYS:
        out["note"] = f"Only {days} day{'s' if days != 1 else ''} saved; IV rank needs {IV_RANK_MIN_DAYS}."
    elif high - low < 1e-9:
        out["note"] = f"IV has not moved over the last {days} saved days, so there is no rank."
    else:
        out["rank"] = int(max(0, min(100, round((current - low) / (high - low) * 100))))
        out["note"] = f"IV vs the last {days} saved days (not a full year)"
    return out


# ---------------------------------------------------------------- market day
def market_day(now: datetime | None = None) -> dict:
    from momx import chart_levels
    now = _now(now)
    day = now.date().isoformat()
    if now.weekday() >= 5:
        return {"open": False, "halfDay": False, "closeAt": "16:00", "note": "Weekend: market closed"}
    if day in chart_levels.MARKET_HOLIDAYS:
        return {"open": False, "halfDay": False, "closeAt": "16:00",
                "note": f"{HOLIDAY_NAMES.get(day, 'Market holiday')}: market closed"}
    if day in chart_levels.EARLY_CLOSE_DAYS:
        minute = chart_levels.close_minute(day)
        clock = f"{minute // 60:02d}:{minute % 60:02d}"
        return {"open": True, "halfDay": True, "closeAt": clock,
                "note": f"{EARLY_CLOSE_NAMES.get(day, 'Early close')}: market closes at {minute // 60 - 12}:{minute % 60:02d} PM ET"}
    return {"open": True, "halfDay": False, "closeAt": "16:00", "note": ""}


def in_session(now: datetime | None = None) -> bool:
    """A trading day between 09:30 and its close, ET."""
    now = _now(now)
    info = market_day(now)
    if not info["open"]:
        return False
    hour, minute = (int(x) for x in info["closeAt"].split(":"))
    return SESSION_OPEN <= now.hour * 60 + now.minute < hour * 60 + minute


# ---------------------------------------------------------------- plans (bookkeeping only)
def plans_path(day: str) -> Path:
    return root() / "plans" / f"{day}.json"


def load_plans(day: str) -> list[dict]:
    doc = _read_json(plans_path(day), {})
    plans = [p for p in doc.get("plans") or [] if isinstance(p, dict)]
    return sorted(plans, key=lambda p: str(p.get("at") or ""), reverse=True)


def _plan_price(value, label: str, allow_zero: bool = True) -> float:
    try:
        number = parse_number(value, label)
    except CheckError:
        raise CheckError(f"{label} must be a number.") from None
    if number < 0 or (not allow_zero and number == 0) or number > 1_000_000:
        raise CheckError(f"{label} must be a price of $0 or more." if allow_zero else f"{label} must be more than $0.")
    return round(number, 4)


def validate_plan(body) -> dict:
    if not isinstance(body, dict):
        raise CheckError("The plan must be sent as a set of named values.")
    symbol = str(body.get("symbol") or "").strip().upper()
    if not SYMBOL_RE.fullmatch(symbol):
        raise CheckError("Symbol must be a ticker like AAPL.")
    contract = body.get("contract")
    if not isinstance(contract, str) or not contract.strip() or len(contract) > 80:
        raise CheckError("Contract must be a short text like AAPL 230C 12/5.")
    qty = body.get("qty")
    if isinstance(qty, str) and qty.strip().isdigit():
        qty = int(qty.strip())
    if isinstance(qty, bool) or not isinstance(qty, (int, float)) or not float(qty).is_integer() or not 1 <= qty <= 10_000:
        raise CheckError("Quantity must be a whole number of contracts, 1 or more.")
    entry = _plan_price(body.get("entry"), "Entry", allow_zero=False)
    stop = _plan_price(body.get("stop"), "Stop")
    try:
        loss = parse_number(body.get("lossAtStop"), "lossAtStop")
    except CheckError:
        raise CheckError("Loss at stop must be a number of dollars.") from None
    checks = body.get("checks")
    if checks is None:
        checks = []
    if not isinstance(checks, list):
        raise CheckError("Checks must be a list.")
    if len(checks) > PLAN_MAX_CHECKS:
        raise CheckError(f"A plan can hold at most {PLAN_MAX_CHECKS} checks.")
    clean = []
    for item in checks:
        if not isinstance(item, dict):
            raise CheckError("Each check must have a key, a status and a text.")
        key, status, text = item.get("key"), item.get("status"), item.get("text")
        if not isinstance(key, str) or not key.strip() or len(key) > 40:
            raise CheckError("Each check needs a short key.")
        if status not in PLAN_STATUSES:
            raise CheckError("Each check's status must be ok, read or stop.")
        if not isinstance(text, str) or len(text) > PLAN_MAX_TEXT:
            raise CheckError(f"Each check's text must be at most {PLAN_MAX_TEXT} characters.")
        clean.append({"key": key.strip(), "status": status, "text": text})
    return {"symbol": symbol, "contract": contract.strip(), "qty": int(qty), "entry": entry, "stop": stop,
            "lossAtStop": round(loss, 2), "checks": clean}


def save_plan(body, now: datetime | None = None) -> dict:
    plan = validate_plan(body)
    now = _now(now)
    plan = {**plan, "id": uuid.uuid4().hex[:12], "at": _iso(now)}
    day = now.date().isoformat()
    with _FILES:
        doc = _read_json(plans_path(day), {})
        plans = [p for p in doc.get("plans") or [] if isinstance(p, dict)]
        plans.append(plan)
        _write_json(plans_path(day), {"day": day, "plans": plans})
    return plan


# ---------------------------------------------------------------- the daily-limit phone alert
def alert_path() -> Path:
    return root() / "alert.json"


def alert_status(now: datetime | None = None) -> dict:
    state = _read_json(alert_path(), {})
    today = _now(now).date().isoformat()
    sent = state.get("day") == today and bool(state.get("sentAt"))
    return {"sentToday": sent, "sentAt": state.get("sentAt") if sent else None}


def _dollars(v: float) -> str:
    return f"${abs(v):,.0f}"


def _read_clock(stamp, now: datetime) -> str:
    try:
        at = datetime.fromisoformat(str(stamp)).astimezone(ET)
    except (TypeError, ValueError):
        return ""
    clock = at.strftime("%I:%M %p").lstrip("0")
    return clock if at.date() == now.date() else f"{at.strftime('%b')} {at.day}, {clock}"


def alert_message(closed_pnl: float, limit: float, last_read_at, now: datetime) -> tuple[str, str]:
    read = _read_clock(last_read_at, now)
    source = f"Schwab, read {read}" if read else "Schwab"
    body = (f"Daily loss limit reached: −{_dollars(closed_pnl)} of your {_dollars(limit)} ({source}). "
            "The check starts fresh tomorrow.")
    return "AGX daily loss limit", body


def owner_topics(is_admin: Callable[[str], bool] | None, configs: dict | None = None) -> list[str]:
    """The phone topics of the admin accounts, found the way Momo Alerts find them (momo_alert.all_user_configs)."""
    from momx import momo_alert
    if is_admin is None:
        return []
    configs = momo_alert.all_user_configs() if configs is None else configs
    topics: list[str] = []
    for email, config in configs.items():
        if email == momo_alert.DEFAULT_USER:
            continue
        topic = str((config or {}).get("ntfyTopic") or "").strip()
        try:
            owner = bool(is_admin(email))
        except Exception:  # noqa: BLE001
            owner = False
        if topic and owner and topic not in topics:
            topics.append(topic)
    return topics


def alert_enabled() -> bool:
    return os.environ.get(ALERT_ENV, "1").strip().lower() not in ("0", "false", "off", "no")


def check_alert(now: datetime | None = None, *, is_admin: Callable[[str], bool] | None = None,
                poster: Callable[[str, str, str, str], None] | None = None, topics: list[str] | None = None,
                store: dict | None = None, status: dict | None = None, limits: dict | None = None) -> dict:
    """One pass. Sends at most ONE push per ET day when today's closed P&L is at or past the daily loss limit."""
    if not alert_enabled():
        return {"sent": False, "reason": "off"}
    now = _now(now)
    if not in_session(now):
        return {"sent": False, "reason": "market closed"}
    day = now.date().isoformat()
    # Only the alert thread calls this, so the file is read, the push sent OUTSIDE the file lock (a 6 s ntfy
    # timeout must not hold up the page's reads), and the result written back.
    state = _read_json(alert_path(), {})
    if state.get("day") != day:
        state = {"day": day, "sentAt": None, "attempts": 0}
    if state.get("sentAt"):
        return {"sent": False, "reason": "already sent"}
    if int(state.get("attempts") or 0) >= ALERT_MAX_ATTEMPTS:
        return {"sent": False, "reason": "gave up"}
    limits = limits or load_limits()
    store = store if store is not None else schwab_history.load_store()
    status = status if status is not None else schwab_history.status(now)
    numbers = today_numbers(list((store.get("fills") or {}).values()), limits, now, status)
    if not numbers["limitReached"]:
        return {"sent": False, "reason": "under the limit", "closedPnl": numbers["closedPnl"]}
    topics = owner_topics(is_admin) if topics is None else topics
    if not topics:
        return {"sent": False, "reason": "no topic"}
    title, body = alert_message(numbers["closedPnl"], float(limits["dailyLossLimit"]), status.get("lastReadAt"), now)
    if poster is None:
        from momx import momo_alert
        poster = momo_alert._default_poster
    delivered, error = 0, None
    for topic in topics:
        try:
            poster(topic, title, body, "warning")
            delivered += 1
        except Exception as exc:  # noqa: BLE001 - a push is best effort; the page shows the limit anyway
            error = type(exc).__name__
    state["attempts"] = int(state.get("attempts") or 0) + 1
    if delivered:
        state["sentAt"] = _iso(now)
        state.pop("lastError", None)
    else:
        state["lastError"] = error or "push failed"
    _write_json(alert_path(), state)
    return {"sent": bool(delivered), "reason": "sent" if delivered else "push failed", "text": body}


_LOOP: dict[str, Any] = {"thread": None}


def start(is_admin: Callable[[str], bool]) -> threading.Thread | None:
    """The worker's quiet alert thread: one pass every 60 s. Idempotent; off with AGX_TRADE_CHECK_ALERT=0."""
    if not alert_enabled():
        return None
    held = _LOOP.get("thread")
    if held is not None and held.is_alive():
        return held

    def loop() -> None:
        while True:
            try:
                check_alert(is_admin=is_admin)
            except Exception as exc:  # noqa: BLE001 - never take the worker down
                print(f"[trade-check-alert] {type(exc).__name__}: {exc}", flush=True)
            time.sleep(ALERT_EVERY_SECONDS)

    thread = threading.Thread(target=loop, name="trade-check-alert", daemon=True)
    _LOOP["thread"] = thread
    thread.start()
    return thread


# ---------------------------------------------------------------- the GET reply
def clean_symbol(raw) -> str | None:
    text = str(raw or "").strip().upper()
    if not text:
        return None
    if not SYMBOL_RE.fullmatch(text):
        raise CheckError("That is not a ticker. Type a symbol like AAPL.")
    return text


def build(symbol=None, now: datetime | None = None, artifacts: Path | None = None) -> dict:
    """GET /api/momx-scanner/trade-check. Reads saved files only."""
    symbol = clean_symbol(symbol)
    now = _now(now)
    day = now.date().isoformat()
    limits = load_limits()
    store = schwab_history.load_store()
    fills = list((store.get("fills") or {}).values())
    trades, open_positions = my_insights.pair_trades(fills, day)
    return {
        "ok": True, "asOf": _iso(now), "limits": limits, "defaults": defaults(),
        "today": today_numbers(fills, limits, now, schwab_history.status(now), trades=trades),
        "holding": holding_of(open_positions, symbol),
        "earnings": earnings_for(symbol, now),
        "iv": iv_rank(symbol, now, artifacts),
        "market": market_day(now),
        "plans": load_plans(day),
        "alert": alert_status(now),
    }
