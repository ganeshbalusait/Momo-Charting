"""Webull PRACTICE (paper) trading for chart Entry trades (2026-12-01, his "use it for both account").

PRACTICE ONLY. The one host this module can reach is Webull's sandbox, api.sandbox.webull.com,
with the sandbox keys WEBULL_PAPER_APP_KEY / WEBULL_PAPER_APP_SECRET from .env. There is no
setting, argument or key that points it at the real-money host.

This half: the sandbox client (Webull's official SDK, pinned to the sandbox) and the readers that
turn Webull's replies into plain rows. Webull does not document its position and order reply
fields, so every reader is tolerant: unknown shapes give empty rows or None fields, never an error.
The engine (orders, sync with Webull, exit per account) is the other half of this module.
"""
from __future__ import annotations

import copy
import hashlib
import logging
import math
import os
import re
import sys
import threading
import time
from datetime import date, datetime, time as dtime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Mapping
from zoneinfo import ZoneInfo

from momx import runner_exit, ticker_journal, webull_pnl, webull_review
from momx.ticker_trader import _default_quotes, fresh

log = logging.getLogger(__name__)
ET = ZoneInfo("America/New_York")

SANDBOX_HOST = "api.sandbox.webull.com"
KEY_NAME, SECRET_NAME = "WEBULL_PAPER_APP_KEY", "WEBULL_PAPER_APP_SECRET"
# (our key, Webull's account_class, what the screen calls it) for the two practice accounts he asked for.
ACCOUNTS = (("cash", "INDIVIDUAL_CASH", "Cash"), ("margin", "INDIVIDUAL_MARGIN", "Margin"))
PAGE_SIZE = 100             # orders asked for per page
MAX_PAGES = 10              # never page forever on a reply we do not understand
REFUSED = 417               # Webull's HTTP status for an order refused at submit
TOKEN_CHECK_SECONDS = 30    # the SDK waits up to this long for its token when the client is built (its default is 300)
_OCC = re.compile(r"^[A-Z.]{1,6}\d{6}[CP]\d{8}$")


class WebullError(Exception):
    """Webull said no, or could not be reached. status 0 = no HTTP answer; 417 = order refused."""

    def __init__(self, status: int | None, code: Any = "", message: Any = "") -> None:
        self.status = int(status or 0)
        self.code = str(code or "")
        self.message = str(message or "")[:300]
        super().__init__(str(self))

    @property
    def refused(self) -> bool:
        return self.status == REFUSED

    def __str__(self) -> str:
        what = "Webull refused" if self.refused else (f"Webull said {self.status}" if self.status else "Webull not reached")
        return f"{what}: {self.message or self.code or 'no reason given'}"


# ---- small pure helpers ---------------------------------------------------------------------------

def _num(value: Any) -> float | None:
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if out == out else None


def _target_price(value: Any) -> float | None:
    """His dragged target in whole cents (2026-12-07), or None: not a number, a yes/no, infinite, or not over 0."""
    out = None if isinstance(value, bool) else _num(value)
    if out is None or not math.isfinite(out) or round(out, 2) <= 0:
        return None
    return round(out, 2)


def _int(value: Any) -> int | None:
    out = _num(value)
    return int(out) if out is not None else None


def _first(row: Mapping, *names: str) -> Any:
    for name in names:
        value = row.get(name)
        if value not in (None, ""):
            return value
    return None


def webull_symbol(contract: Any) -> str:
    """Schwab's OCC symbol has the ticker padded with spaces; Webull's has none."""
    return "".join(str(contract or "").split()).upper()


def _occ(ticker: Any, expiry: Any, kind: Any, strike: Any) -> str:
    """An OCC symbol from its parts ("NVDA", "2026-11-20", "CALL", 104 -> "NVDA261120C00104000"), "" if any is missing."""
    price, day = _num(strike), "".join(ch for ch in str(expiry or "") if ch.isdigit())
    if not ticker or price is None or len(day) not in (6, 8) or not kind:
        return ""
    return f"{webull_symbol(ticker)}{day[-6:]}{'P' if str(kind).upper().startswith('P') else 'C'}{round(price * 1000):08d}"


def _row_symbol(row: Mapping) -> str:
    """The contract a reply row is about: its symbol when that already is an OCC symbol, else its own OCC
    parts, else its first leg's, else the plain symbol."""
    plain = webull_symbol(row.get("symbol"))
    if _OCC.match(plain):
        return plain
    legs = row.get("legs")
    leg = legs[0] if isinstance(legs, list) and legs and isinstance(legs[0], Mapping) else {}
    instrument = row.get("instrument") if isinstance(row.get("instrument"), Mapping) else {}
    for part in (row, leg):
        built = _occ(_first(part, "symbol", "underlying_symbol") or _first(row, "symbol", "underlying_symbol"),
                     _first(part, "option_expire_date", "expiry"), _first(part, "option_type"),
                     _first(part, "strike_price", "strike", "option_exercise_price"))   # positions say option_exercise_price
        if built:
            return built
    return webull_symbol(_first(row, "symbol") or instrument.get("symbol") or leg.get("symbol"))


def _rows(doc: Any) -> list:
    """The list of rows in a reply: the reply itself, or the first list under a usual key."""
    if isinstance(doc, list):
        return doc
    if isinstance(doc, Mapping):
        for name in ("orders", "data", "items", "list", "positions", "holdings", "records"):
            if isinstance(doc.get(name), list):
                return doc[name]
    return []


def client_order_id(entry_id: Any, account: str, kind: str, attempt: int) -> str:
    """Webull's id for our order: 32 hex characters, the same every time for the same order,
    so a retry after a crash can never send it twice."""
    return hashlib.sha1(f"{entry_id}|{account}|{kind}|{attempt}".encode()).hexdigest()[:32]


def option_order(leg: Mapping, kind: str, qty: int, price: float, order_id: str) -> dict:
    """One single-leg LIMIT DAY option order in Webull's shape (checked with Webull's preview on
    both practice accounts, 2026-12-01). kind = "BUY" (to open) or "SELL" (to close)."""
    if kind not in ("BUY", "SELL"):
        raise ValueError(f"kind must be BUY or SELL, not {kind!r}")
    count = str(int(qty))
    ticker = str(leg["ticker"]).upper()
    return {
        "client_order_id": order_id, "combo_type": "NORMAL", "option_strategy": "SINGLE",
        "instrument_type": "OPTION", "market": "US", "symbol": ticker,
        "order_type": "LIMIT", "side": kind, "quantity": count, "entrust_type": "QTY",
        "time_in_force": "DAY", "limit_price": f"{float(price):.2f}",
        "position_intent": "BUY_TO_OPEN" if kind == "BUY" else "SELL_TO_CLOSE",
        "legs": [{"side": kind, "quantity": count, "symbol": ticker,
                  "strike_price": f"{float(leg['strike']):.2f}", "option_expire_date": str(leg["expiry"]),
                  "instrument_type": "OPTION",
                  "option_type": "PUT" if str(leg.get("side") or "").upper().startswith("P") else "CALL",
                  "market": "US"}],
    }


# ---- reply readers --------------------------------------------------------------------------------

def read_balance(doc: Any) -> dict:
    """Account balance -> {value, cash, buyingPower (options), dayPl, openPl, marketValue, intradayBp, overnightBp}
    (keys checked on the sandbox, 2026-12-01; the last three for the Webull-style box, 2026-12-02)."""
    row = doc if isinstance(doc, Mapping) else {}
    assets = row.get("account_currency_assets")
    first = assets[0] if isinstance(assets, list) and assets and isinstance(assets[0], Mapping) else {}
    return {"value": _num(row.get("total_net_liquidation_value")),
            "cash": _num(row.get("total_cash_balance")),
            "buyingPower": _num(_first(first, "option_buying_power", "buying_power")),
            "dayPl": _num(row.get("total_day_profit_loss")),
            "openPl": _num(row.get("total_unrealized_profit_loss")),
            "marketValue": _num(_first(row, "total_market_value", "market_value")),
            "intradayBp": _num(_first(first, "day_buying_power")),
            "overnightBp": _num(_first(first, "overnight_buying_power"))}


def read_positions(doc: Any) -> list[dict]:
    """Positions -> [{symbol, qty, cost, value, pl, last, plPct, dayPl}]; rows without a symbol and a quantity are
    skipped. last / plPct / dayPl (2026-12-02) are Webull's last price, open P&L % and day's P&L for the positions table."""
    out = []
    for row in _rows(doc):
        if not isinstance(row, Mapping):
            continue
        symbol, qty = _row_symbol(row), _int(_first(row, "quantity", "qty", "position"))
        if not symbol or qty is None:
            continue
        legs = row.get("legs")
        leg = legs[0] if isinstance(legs, list) and legs and isinstance(legs[0], Mapping) else {}
        rate = _num(_first(row, "unrealized_profit_loss_rate"))
        out.append({"symbol": symbol, "qty": qty,
                    "cost": _num(_first(row, "cost_price", "avg_cost", "average_price", "cost")),
                    "value": _num(_first(row, "market_value", "value")),
                    "pl": _num(_first(row, "unrealized_profit_loss", "unrealized_pl", "profit_loss")),
                    "last": _num(_first(row, "last_price")) if _num(_first(row, "last_price")) is not None else _num(_first(leg, "last_price")),
                    "plPct": round(rate * 100, 2) if rate is not None else None,
                    "dayPl": _num(_first(row, "day_profit_loss")) if _num(_first(row, "day_profit_loss")) is not None else _num(_first(leg, "day_profit_loss"))})
    return out


def read_order(doc: Any) -> dict:
    """One order (detail reply with orders[0], or a flat row) -> {id, symbol, side, qty, limit, status,
    filled, price, at}. Fill data is on the order, not the leg; a zero fill price means none yet."""
    top = doc if isinstance(doc, Mapping) else {}
    nested = top.get("orders")
    inner = nested[0] if isinstance(nested, list) and nested and isinstance(nested[0], Mapping) else {}
    row = {**top, **inner}
    status = str(row.get("status") or "").strip().upper().replace(" ", "_")
    price = _num(_first(row, "filled_price", "avg_filled_price"))
    return {"id": _first(row, "client_order_id", "order_id"),
            "symbol": _row_symbol(row) or None,
            "side": str(row["side"]).upper() if row.get("side") else None,
            "qty": _int(_first(row, "quantity", "total_quantity", "qty")),
            "limit": _num(row.get("limit_price")),
            "status": status or None,
            "filled": _int(_first(row, "filled_quantity", "filled_qty")) or 0,
            "price": price if price and price > 0 else None,
            "at": _first(row, "place_time", "create_time", "filled_time", "update_time"),
            "filledAt": _first(row, "filled_time", "fill_time", "last_filled_time")}


_SECRET_WORDS = ("secret", "token", "app_key", "appkey", "signature", "authorization", "password")
_ACCOUNT_WORDS = ("account_id", "accountid", "account_number", "accountnumber", "account_no")


def sample_of(kind: str, doc: Any) -> dict:
    """A trimmed copy of a raw reply that is safe to save (samples.json): secrets dropped, account
    ids cut to their last 4 characters, lists cut to 5 rows, long text cut to 200 characters."""
    def trim(value: Any, depth: int = 0) -> Any:
        if depth > 8:
            return "..."
        if isinstance(value, Mapping):
            out = {}
            for name, item in value.items():
                low = str(name).lower()
                if any(word in low for word in _SECRET_WORDS):
                    continue
                if any(word in low for word in _ACCOUNT_WORDS) and not isinstance(item, (Mapping, list)):
                    out[str(name)] = "..." + str(item)[-4:]
                    continue
                out[str(name)] = trim(item, depth + 1)
            return out
        if isinstance(value, (list, tuple)):
            return [trim(item, depth + 1) for item in list(value)[:5]]
        if isinstance(value, str):
            return value[:200]
        if value is None or isinstance(value, (bool, int, float)):
            return value
        return str(value)[:200]
    return {"kind": str(kind), "reply": trim(doc)}


def keys_from(env_path: Path | None = None) -> tuple[str, str]:
    """The sandbox keys: the process environment first, else the app's .env file (read fresh, so keys
    pasted while the app runs are seen without a restart)."""
    key, secret = os.environ.get(KEY_NAME, "").strip(), os.environ.get(SECRET_NAME, "").strip()
    if key and secret:
        return key, secret
    path = env_path or Path(__file__).resolve().parents[1] / ".env"
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return "", ""
    found = {}
    for line in lines:
        if "=" in line and not line.lstrip().startswith("#"):
            name, value = line.split("=", 1)
            found[name.strip()] = value.strip().strip('"').strip("'")
    return found.get(KEY_NAME, ""), found.get(SECRET_NAME, "")


# ---- the sandbox client ---------------------------------------------------------------------------

def _day_bounds(day: str) -> tuple[str, str]:
    """An ET day as Webull's start and end times. The practice server (checked 2026-12-02) takes only
    UTC with a Z ("2026-12-01T05:00:00.000Z") and refuses "-0500", "+0000" and "-05:00" (417)."""
    start = datetime.fromisoformat(str(day)[:10]).replace(tzinfo=ET)
    end = start + timedelta(days=1) - timedelta(seconds=1)
    return (start.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S") + ".000Z",
            end.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S") + ".999Z")


def _windows(start_day: str, end_day: str) -> list[tuple[str, str]]:
    """start..end (ET days, both included) in JOURNAL_WINDOW_DAYS steps."""
    start, end, out = date.fromisoformat(start_day), date.fromisoformat(end_day), []
    while start <= end:
        stop = min(end, start + timedelta(days=JOURNAL_WINDOW_DAYS - 1))
        out.append((start.isoformat(), stop.isoformat()))
        start = stop + timedelta(days=1)
    return out


def _next_day(day: str) -> str:
    """The practice server refuses start_date == end_date on the older history call."""
    return (datetime.fromisoformat(str(day)[:10]) + timedelta(days=1)).date().isoformat()


def _quiet_sdk(api: Any) -> None:
    """Stop TradeClient._init_logger from adding a stdout handler and writing webull_trade_sdk.log into
    the worker's folder: it only does that when the api client says no logger is set yet."""
    api._stream_logger_set = True
    api._file_logger_set = True
    logging.getLogger("webull").setLevel(logging.WARNING)


def _as_webull_error(exc: Exception) -> WebullError:
    """The SDK's ServerException (HTTP answer, 417 = refused) or ClientException (no answer), or anything else."""
    if isinstance(exc, WebullError):
        return exc
    if hasattr(exc, "get_http_status"):
        return WebullError(exc.get_http_status(), exc.get_error_code(), exc.get_error_msg())
    if hasattr(exc, "error_code"):
        return WebullError(0, exc.error_code, getattr(exc, "error_msg", ""))
    return WebullError(0, type(exc).__name__, str(exc) or type(exc).__name__)


def _refuse_in_tests() -> None:
    """No test can build a real client, wherever its file lives: the conftest guard covers only tests/.
    WEBULL_ALLOW_REAL_IN_TESTS=1 is the one way past it, and nothing sets it."""
    if "pytest" in sys.modules and os.environ.get("WEBULL_ALLOW_REAL_IN_TESTS") != "1":
        raise RuntimeError("tests may not build a real Webull client")


def _token_folder(token_dir: Any) -> str:
    """The folder for the SDK's token file. Required: with none the SDK writes conf/token.txt wherever
    the app happens to run."""
    folder = str(token_dir or "").strip()
    if not folder:
        raise ValueError("SandboxClient needs token_dir: the folder for Webull's token file")
    return folder


class SandboxClient:
    """Webull's official SDK, pinned to the sandbox host. Every method returns plain data or raises
    WebullError. `raw` keeps the last raw reply of each kind (for samples.json; see sample_of).

    Building it is slow and talks to the sandbox: TradeClient asks for its token settings and the SDK's
    TokenManager may poll for the token for up to TOKEN_CHECK_SECONDS (the SDK's own default is 300 s).
    So it is built only on the engine's own thread (WebullPaper.work), never in a route or under a lock,
    and token_dir (required) keeps its token file in the engine's folder."""

    def __init__(self, key: str, secret: str, *, token_dir: str) -> None:
        _refuse_in_tests()                          # before any SDK import or network call
        folder = _token_folder(token_dir)
        from webull.core.client import ApiClient
        from webull.trade.trade_client import TradeClient
        api = ApiClient(key, secret, "us", token_check_duration_seconds=TOKEN_CHECK_SECONDS)
        api.add_endpoint("us", SANDBOX_HOST)
        api.set_token_dir(folder)
        _quiet_sdk(api)
        self.raw: dict[str, Any] = {}
        try:
            self._trade = TradeClient(api)          # asks the sandbox for its token settings
        except Exception as exc:  # noqa: BLE001
            raise _as_webull_error(exc) from exc

    @classmethod
    def _from_trade(cls, trade: Any) -> "SandboxClient":
        """A client around an already built trade client (tests hand in a fake)."""
        client = object.__new__(cls)
        client.raw = {}
        client._trade = trade
        return client

    def _call(self, kind: str, fn: Callable[[], Any]) -> Any:
        try:
            res = fn()
            status = int(getattr(res, "status_code", 0) or 0)
            if not 200 <= status < 300:
                raise WebullError(status, "", str(getattr(res, "text", "") or "")[:200])
            doc = res.json()
        except Exception as exc:  # noqa: BLE001 - every failure reaches the engine as one error type
            raise _as_webull_error(exc) from exc
        self.raw[kind] = doc
        return doc

    def _pages(self, kind: str, fetch: Callable[[str | None], Any]) -> list:
        rows: list = []
        last = None
        for _ in range(MAX_PAGES):
            page = _rows(self._call(kind, lambda: fetch(last)))
            rows.extend(page)
            tail = page[-1] if page and isinstance(page[-1], Mapping) else {}
            following = read_order(tail)["id"]
            if len(page) < PAGE_SIZE or not following or following == last:
                break
            last = following
        return rows

    def accounts(self) -> dict:
        """{account_class: account_id} for every account on these keys."""
        rows = _rows(self._call("accounts", self._trade.account_v2.get_account_list))
        return {str(r["account_class"]): str(r["account_id"]) for r in rows
                if isinstance(r, Mapping) and r.get("account_class") and r.get("account_id")}

    def balance(self, account_id: str) -> dict:
        return read_balance(self._call("balance", lambda: self._trade.account_v2.get_account_balance(account_id)))

    def positions(self, account_id: str) -> list[dict]:
        return read_positions(self._call("positions", lambda: self._trade.account_v2.get_account_position(account_id)))

    def _keyed_pages(self, kind: str, fetch: Callable[[str | None], Any]) -> list:
        """The current SDK calls page with a pagination_key that the reply hands back (none on the last page)."""
        rows: list = []
        key, seen = None, set()
        for _ in range(MAX_PAGES):
            doc = self._call(kind, lambda: fetch(key))
            rows.extend(_rows(doc))
            following = _first(doc, "pagination_key", "next_pagination_key") if isinstance(doc, Mapping) else None
            if not following or following in seen:
                break
            seen.add(following)
            key = str(following)
        return rows

    def _newer_or_older(self, newer: Callable[[], list], older: Callable[[], list]) -> list:
        """The current call first; the older (deprecated) one only when the sandbox says the new path is not there."""
        try:
            return newer()
        except WebullError as exc:
            if exc.status not in (400, 404, 405):
                raise
        return older()

    def open_orders(self, account_id: str) -> list[dict]:
        rows = self._newer_or_older(
            lambda: self._keyed_pages("openOrders", lambda key: self._trade.order_v3.list_order_open(
                account_id, pagination_key=key)),
            lambda: self._pages("openOrders", lambda last: self._trade.order_v3.get_order_open(
                account_id, page_size=PAGE_SIZE, last_client_order_id=last)))
        return [read_order(r) for r in rows if isinstance(r, Mapping)]

    def order_history(self, account_id: str, start_day: str, end_day: str) -> list[dict]:
        """Every order from start_day to end_day (ET days, both included), each with Webull's fees: the P&L journal."""
        start, end = _day_bounds(start_day)[0], _day_bounds(end_day)[1]
        rows = self._newer_or_older(
            lambda: self._keyed_pages("history", lambda key: self._trade.order_v3.list_order_history(
                account_id, start_time=start, end_time=end, pagination_key=key)),
            lambda: self._pages("history", lambda last: self._trade.order_v3.get_order_history(
                account_id, page_size=PAGE_SIZE, start_date=start_day, end_date=_next_day(end_day),
                last_client_order_id=last)))
        return [{**read_order(r), "fees": webull_pnl.fees_of(r)} for r in rows if isinstance(r, Mapping)]

    def today_orders(self, account_id: str, day: str) -> list[dict]:
        """Every order of that day (yyyy-MM-dd, an ET day), open or done."""
        start, end = _day_bounds(day)
        rows = self._newer_or_older(
            lambda: self._keyed_pages("todayOrders", lambda key: self._trade.order_v3.list_order_history(
                account_id, start_time=start, end_time=end, pagination_key=key)),
            lambda: self._pages("todayOrders", lambda last: self._trade.order_v3.get_order_history(
                account_id, page_size=PAGE_SIZE, start_date=day, end_date=_next_day(day), last_client_order_id=last)))
        return [read_order(r) for r in rows if isinstance(r, Mapping)]

    def place(self, account_id: str, order: dict) -> dict:
        doc = self._call("place", lambda: self._trade.order_v3.place_order(account_id, [order]))
        return doc if isinstance(doc, dict) else {"reply": doc}

    def detail(self, account_id: str, order_id: str) -> dict:
        return read_order(self._call("detail", lambda: self._trade.order_v3.get_order_detail(account_id, order_id)))

    def cancel(self, account_id: str, order_id: str) -> dict:
        doc = self._call("cancel", lambda: self._trade.order_v3.cancel_order(account_id, order_id))
        return doc if isinstance(doc, dict) else {"reply": doc}


# ==== the engine ==================================================================================
# Sends the chart Entry's LIMIT buy to the chosen practice account(s), follows Webull (his own cancels
# and closes in Webull's app included), runs his exit rule per account on that account's own fill,
# chases unfilled sells and warns at 15:58. From 15:50 the rest of an open buy is cancelled; what is held
# is kept overnight (2026-12-03 Ganesh: "Don't sell off 3:50 pm. It should be 1. Target hit 2. Stop loss
# 3. Option expires") and sold at 15:50 only on its expiry day, before Webull exercises it into shares. One thread calls work(); the
# routes call open_trade / stop_entry / set_mode / view, which never touch the network. Network calls
# happen outside the lock; the lock only guards the saved state.

MODES = ("off", "cash", "margin", "both")
DEFAULT_MODE = "margin"
MODE_FILE, STATE_FILE, SAMPLES_FILE = "mode.json", "state.json", "samples.json"
NO_KEYS = "Webull keys are not set"
FAST_SECONDS = 3.0           # a pass every 3 s while a Webull trade is open
SLOW_SECONDS = 10.0          # else every 10 s (account cards only while the Bot page is open)
VIEW_SECONDS = 60.0          # the Bot page counts as open for 60 s after its last view()
CHASE_SECONDS = 30.0         # an unfilled sell older than this is cancelled and re-priced
CLIENT_RETRY_SECONDS = 60.0  # after a failed client build
CLOSE_CHECKS = 2             # reads in a row that must show fewer contracts before "Closed in Webull"
CLOSE_SECONDS = 10.0         # ... and for at least this long (Webull's position can lag a fill)
# Review 2026-12-07: a newer leg on a contract an older leg was already seen in counts as seen in Webull's position
# once its own fill has stood this long, even if the oldest-first share never reached it (his close of the older
# leg's contracts hidden by this leg's fill). Shorter lags are taken for a late position.
POS_LAG_SECONDS = 60.0
NO_BID_SECONDS = 10.0        # a forced sale (Stop / 3:50) waits this long for a fresh bid, then uses the last price
MAX_REFUSALS = 10            # a sale Webull refuses this many times stops and says so
STUCK_RETRY_SECONDS = 300.0  # ... but a forced sale (Stop / 3:50) still tries once every 5 minutes
PRICE_FRESH_SECONDS = 60.0   # a last bid (or Webull's position price) older than this is not preferred
REBUY_SLACK_SECONDS = 60.0   # his own buy this long before we saw a close still counts as "after" it
ALERT_RETRY_SECONDS = 60.0   # a 3:58 PM push that failed is tried again after this long
DAY_ENDED = "Not sent: day ended"
#: replace_entry's answers (2026-12-07): replaced / its buy is being cancelled at Webull first / it holds a trade.
REPLACE_DONE, REPLACE_CANCELLING, REPLACE_HELD = "replaced", "cancelling", "held"
OPEN_AT, SELL_OFF_AT, ALERT_AT, CLOSE_AT = dtime(9, 30), dtime(15, 50), dtime(15, 58), dtime(16, 0)
DONE = frozenset({"FILLED", "CANCELLED", "REJECTED", "FAILED", "EXPIRED", "REFUSED"})
KEEP_DAYS = 90               # finished legs kept in state.json this many days (2026-12-02: 5 -> 90 for the journal)
HISTORY_MAX = 500            # finished legs sent to the page as "history", newest first
HISTORY_FIELDS = ("entryId", "account", "name", "ticker", "side", "strike", "expiry", "contract", "day",
                  "openedAt", "endedOn", "endedAt", "qty", "filled", "paid", "sold", "pl", "status", "closeReason")
MAX_EVENTS = 80
# The P&L journal (2026-12-02, "I want journal like Webull"): Webull's own order history, kept in JOURNAL_FILE.
JOURNAL_FILE = "journal.json"
JOURNAL_START = "2026-01-01"  # first orders: Cash 2026-07-31, Margin 2026-10-23 (read 2026-12-02)
JOURNAL_WINDOW_DAYS = 30      # one history read covers at most this many days
JOURNAL_OVERLAP_DAYS = 3      # later reads go back this far before the last day read (late fills, his own trades)
JOURNAL_SECONDS = 120.0       # history is read again at most this often, and only while the Bot page is open
_ROW_KEYS = ("orders", "data", "items", "list", "positions", "holdings", "records")


def sell_price(bid: float, attempt: int) -> float:
    """The chase: tries 1-2 at the bid, 3 at bid - 0.05, 4 and later at bid - 0.10; never under $0.01."""
    cents = int(round(float(bid) * 100)) - (0 if attempt <= 2 else 5 if attempt == 3 else 10)
    return max(1, cents) / 100


def _status_word(raw: Any) -> str:
    word = str(raw or "").strip().upper().replace(" ", "_")
    if "CANCEL" in word and not word.startswith("PENDING"):
        return "CANCELLED"
    return word


def _transient(exc: WebullError) -> bool:
    """No answer, busy or not signed in: try again later. Any other HTTP answer is a real no."""
    return exc.status in (0, 401, 403, 408, 429) or exc.status >= 500


def _not_found(exc: WebullError) -> bool:
    """Webull said plainly that it has no such order (HTTP 404 or a NOT_FOUND-type code)."""
    code = exc.code.upper()
    return exc.status == 404 or "NOT_FOUND" in code or "NOT_EXIST" in code


def _duplicate(exc: WebullError) -> bool:
    """A refusal because the client_order_id was used already: the first send got there."""
    text = f"{exc.code} {exc.message}".lower()
    return "duplicate" in text or ("already" in text and any(w in text for w in ("exist", "used", "submitted")))


UNCONFIRMED = "Webull did not confirm this order \u2014 check it in Webull"


def _unconfirmed_leg(leg: Mapping) -> bool:
    """An order whose earlier send Webull has neither confirmed nor plainly denied."""
    return bool(leg.get("error") == UNCONFIRMED
                and any(o["status"] == "SENDING" and o.get("recheck") for o in _orders(leg)))


def _unpriced(order: Mapping) -> bool:
    """Filled, but Webull has not given the fill price yet (or, for a sell, it is not booked yet)."""
    if int(order.get("filled") or 0) <= 0:
        return False
    if not order.get("price"):
        return True
    return order.get("kind") == "SELL" and int(order.get("bookedQty") or 0) < int(order["filled"])


def _done(order: Mapping) -> bool:
    return order.get("status") in DONE


def _orders(leg: Mapping) -> list:
    return [leg["buy"], *leg["sells"]]


def _held(leg: Mapping) -> int:
    return max(0, int(leg["filled"]) - int(leg["sold"]) - int(leg["outside"]))


def _selling(leg: Mapping) -> int:
    return sum(max(0, int(o["qty"]) - int(o["filled"])) for o in leg["sells"] if not _done(o))


def _unproven(leg: Mapping) -> int:
    """Contracts marked "Closed in Webull" without his own order in Webull to prove it."""
    return sum(int(c.get("n") or 0) for c in leg.get("outsideCloses") or [] if not c.get("evidence"))


def in_session(now: datetime) -> bool:
    """Orders go out only Monday-Friday, 9:30 AM to 4:00 PM ET."""
    return now.weekday() < 5 and OPEN_AT <= now.time() < CLOSE_AT


# ---- 2026-12-03 his "Targets and stop loss ... Journal, we know how much target hit or stop loss hit, BE or order
# cancelled": the levels the exit rule works to, and how a finished leg ended. ----
EXIT_PREFIXES = (("Stock stop:", "stock-stop"), ("Option stop:", "option-stop"), ("Up 100%:", "double"),
                 ("Trailing stop:", "trail"), ("Your target:", "target"))
BREAK_EVEN_SHARE = 0.01      # closed within 1% of what was paid = break-even


def _exits(leg: Mapping) -> list:
    """The exit-rule steps this leg took; a leg saved before 2026-12-03 has them only in its events."""
    if leg.get("exits") is not None:
        return list(leg["exits"])
    out = []
    for event in leg.get("events") or []:
        text = str((event or {}).get("text") or "")
        out += [kind for prefix, kind in EXIT_PREFIXES if text.startswith(prefix)]
    return out


def _half(paid: float) -> float:
    return (int(round(float(paid) * 100)) // 2) / 100       # runner_exit's option stop, in whole cents


def _option_stop(leg: Mapping, paid: float) -> float:
    """The leg's option stop: half the price paid, or the chart stop's loss (2026-12-06 OI stop)."""
    pct = _num(leg.get("stopLossPct"))
    return _half(paid) if pct is None else runner_exit.option_stop_price(paid, int(pct))


def leg_levels(leg: Mapping) -> dict | None:
    """The +100% target, the 50% option stop, the stock stop and the trail, and which of them was hit."""
    paid = _num(leg.get("paid"))
    if not paid:
        return None
    exits = _exits(leg)
    state = leg.get("exit") or {}
    stop = next((k for k in reversed(exits) if k in ("stock-stop", "option-stop")), None)
    pct = _num(leg.get("stopLossPct"))
    out = {"target": round(2 * paid, 2), "optionStop": _option_stop(leg, paid), "stopPct": int(pct) if pct is not None else 50,
           "stopStock": _num(leg.get("stopStock")),
           "trailStop": runner_exit.trail_stop(state, paid) if isinstance(state, Mapping) else None,
           "targetHit": "double" in exits or state.get("phase") == "runner",
           "stopHit": stop.split("-")[0] if stop else None}
    mine = _num(leg.get("targetStock"))
    if mine is not None:
        # review 2026-12-07: his own dragged target beside the +100% one, marked hit when it sold the leg, so the
        # Journal row's levels agree with its "Target hit: your target ... hit" outcome. Absent when he set none.
        out.update(targetStock=mine, targetStockHit="target" in exits)
    return out


def leg_outcome(leg: Mapping) -> dict | None:
    """How a finished leg ended: {key, label, detail}; None while it is still live."""
    status = leg.get("status")
    if status not in ("closed", "cancelled"):
        return None
    reason = str(leg.get("closeReason") or leg.get("reason") or "").strip()
    if status == "cancelled" or int(leg.get("filled") or 0) <= 0:
        return {"key": "cancelled", "label": "Cancelled", "detail": reason or "The buy was not filled"}
    exits, paid = _exits(leg), _num(leg.get("paid")) or 0.0
    # 2026-12-07 his dragged target ("Also sell at my target"): the leg's target when it sold (it cannot move after)
    level = _num(leg.get("targetStock"))
    mine = f"your target {level:.2f}" if level is not None else "your target"
    if "double" in exits:
        detail = f"+100% target ${2 * paid:.2f} hit"
        rest = ("; the rest sold on the trailing stop" if "trail" in exits else
                f"; the rest sold at {mine}" if "target" in exits else "")
        return {"key": "target", "label": "Target hit", "detail": detail + rest}
    if "target" in exits:
        return {"key": "target", "label": "Target hit", "detail": f"{mine} hit"}
    cost = paid * 100 * int(leg.get("filled") or 0)
    pl = _num(leg.get("pl"))
    if cost and pl is not None and abs(pl) <= cost * BREAK_EVEN_SHARE:
        return {"key": "be", "label": "Break-even", "detail": f"Closed within 1% of the ${cost:,.2f} paid"}
    stop = next((k for k in reversed(exits) if k in ("stock-stop", "option-stop")), None)
    if stop == "stock-stop":
        level = _num(leg.get("stopStock"))
        return {"key": "stop", "label": "Stop loss",
                "detail": f"Stock stop {level:.2f} reached" if level is not None else "Stock stop reached"}
    if stop == "option-stop":
        pct = _num(leg.get("stopLossPct"))
        if pct is not None and int(pct) != 50:
            return {"key": "stop", "label": "Stop loss",
                    "detail": f"Option stop: the bid fell {int(pct)}% under the ${paid:.2f} paid (${_option_stop(leg, paid):.2f})"}
        return {"key": "stop", "label": "Stop loss",
                "detail": f"Option stop: the bid fell to half the ${paid:.2f} paid (${_half(paid):.2f})"}
    if reason == "Stopped in the app":
        return {"key": "you", "label": "Stopped by you", "detail": "Stop pressed in the app"}
    if reason == "Closed in Webull":
        guessed = _unproven(leg) > 0
        return {"key": "webull", "label": "Closed in Webull",
                "detail": "Sold in Webull's own app" + (" (price estimated)" if guessed else "")}
    if reason.startswith("Expiry day"):
        return {"key": "expiryDay", "label": "Expiry-day sale", "detail": "Sold at 3:50 PM on its expiry day"}
    if "xpired" in reason:
        return {"key": "expired", "label": "Expired", "detail": reason}
    return {"key": "other", "label": reason or "Closed", "detail": ""}


def tag_outcomes(trades: list, legs: list, account: str) -> list:
    """Journal trades (or open positions) with how the app trade that made them ended and the target / stop it traded
    with (matched on Webull's order ids); outcome and levels None when no app trade made them (his own Webull trade)."""
    owner = {}
    for leg in legs:
        if leg.get("account") != account:
            continue
        for order in [leg.get("buy") or {}, *(leg.get("sells") or [])]:
            if order.get("id"):
                owner[str(order["id"])] = leg
    out = []
    for trade in trades:
        leg = next((owner[i] for i in trade.get("orderIds") or [] if str(i) in owner), None)
        out.append({**trade, "entryId": leg.get("entryId") if leg else None,
                    "outcome": (leg_outcome(leg) or {"key": "open", "label": "Still open", "detail": ""}) if leg else None,
                    # 2026-12-07 his "show me when I took the trade ... target and stop loss": the levels it traded with
                    "levels": leg_levels(leg) if leg else None})
    return out


def _watched(leg: Mapping, now: datetime) -> bool:
    """Active, or closed today (before 4 PM) on a "Closed in Webull" we only inferred: Webull may still show it."""
    return _active(leg) or (_unproven(leg) > 0 and leg.get("day") == now.date().isoformat()
                            and now.time() < CLOSE_AT)


def _occ_root(contract: Any) -> str:
    match = re.match(r"^([A-Z.]{1,6})\d{6}[CP]\d{8}$", webull_symbol(contract))
    return match.group(1) if match else ""


def _epoch(value: Any) -> float | None:
    """A reply's time as epoch seconds (epoch s or ms, or ISO text; text without a zone is ET), else None."""
    if value in (None, ""):
        return None
    number = _num(value)
    if number is not None:
        return number / 1000 if number > 1e11 else number
    try:
        when = datetime.fromisoformat(str(value).strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return (when if when.tzinfo else when.replace(tzinfo=ET)).timestamp()


def _buy_off(leg: Mapping) -> bool:
    """Its open buy must not be sent (again): Stop / 3:50 (sellAll) or a new Entry replacing it (2026-12-07)."""
    return bool(leg.get("sellAll") or leg.get("replaced"))


def _active(leg: Mapping) -> bool:
    return leg.get("status") not in ("closed", "cancelled")


def _unsettled(leg: Mapping, read: set | None = None) -> bool:
    """2026-12-07: its buy is at Webull, not finished, and its fills are not known on this pass (sent with no
    answer yet, or its order detail not read on this pass). `read`: the order ids read on this pass; None
    (no pass reads yet) counts every sent, unfinished buy as unsettled."""
    buy = leg["buy"]
    if not buy.get("sentAt") or _done(buy):
        return False
    return buy["status"] == "SENDING" or read is None or buy["id"] not in read


def _et_day(ts: Any) -> str:
    """The ET date (YYYY-MM-DD) of a timestamp; "" when there is none."""
    try:
        return datetime.fromtimestamp(float(ts), ET).date().isoformat() if ts else ""
    except (TypeError, ValueError, OverflowError, OSError):
        return ""


def _strike_text(strike: Any) -> str:
    return f"{float(strike):g}"


def _expiry_due(leg: Mapping, day: str) -> bool:
    """The contract expires on this ET day (YYYY-MM-DD) or already has: what is held is sold from 15:50."""
    expiry = "".join(ch for ch in str(leg.get("expiry") or "") if ch.isdigit())[:8]
    return len(expiry) == 8 and expiry <= day.replace("-", "")


def _unsold_text(leg: Mapping) -> str:
    word = "Put" if leg["side"] == "PUT" else "Call"
    if _held(leg) <= 0 and _unconfirmed_leg(leg):
        kind = next((o["kind"] for o in _orders(leg) if o["status"] == "SENDING"), "BUY")
        return (f"{leg['ticker']} {_strike_text(leg['strike'])} {word}: Webull did not confirm the "
                f"{'buy' if kind == 'BUY' else 'sell'} in {leg['name']}. Check Webull.")
    return f"{leg['ticker']} {_strike_text(leg['strike'])} {word}: {_held(leg)} left in {leg['name']}. Check Webull."


def _positions_known(client: Any, rows: Any) -> bool:
    """Whether a positions reply was understood. An unknown shape reads as no rows, which must not be
    taken as "he closed everything": only an empty list (or a usual key holding an empty list) is."""
    if not isinstance(rows, list):
        return False
    raw = getattr(client, "raw", None)
    doc = raw.get("positions") if isinstance(raw, Mapping) else None
    if doc is None:
        return True
    found = _rows(doc)
    if len(found) > len(rows):
        return False
    if found or isinstance(doc, list):
        return True
    if isinstance(doc, Mapping):
        return not doc or any(isinstance(doc.get(name), list) for name in _ROW_KEYS)
    return False


def _clean_spec(spec: Any) -> dict:
    if not isinstance(spec, Mapping):
        raise ValueError("The trade details are missing.")
    out = {}
    for name in ("entryId", "ticker", "contract", "expiry"):
        text = str(spec.get(name) or "").strip()
        if not text:
            raise ValueError(f"The trade is missing its {name}.")
        out[name] = text
    out["ticker"] = out["ticker"].upper()
    side = str(spec.get("side") or "").strip().upper()
    if side not in ("CALL", "PUT", "C", "P"):
        raise ValueError("The trade's side must be Call or Put.")
    out["side"] = "PUT" if side.startswith("P") else "CALL"
    strike, price = _num(spec.get("strike")), _num(spec.get("price"))
    if strike is None or strike <= 0:
        raise ValueError("The trade's strike is not a price.")
    if price is None or price <= 0:
        raise ValueError("The trade's limit price is not a price.")
    qty = _num(spec.get("qty"))
    if qty is None or qty != int(qty) or not 1 <= qty <= 20:
        raise ValueError("Contracts must be a whole number from 1 to 20.")
    out.update(strike=strike, price=round(price, 2), qty=int(qty), stopStock=_num(spec.get("stopStock")))
    target = spec.get("targetStock")
    if target is not None:
        # 2026-12-07 his dragged target, sold at by the exit rule (the Ticker trader checked it against the stop)
        out["targetStock"] = _target_price(target)
        if out["targetStock"] is None:
            raise ValueError("The target is not a price.")
    loss = spec.get("stopLossPct")
    if loss is None or loss == "":
        out["stopLossPct"] = None
    else:
        number = _num(loss)
        if number is None or number != int(number) or not 50 <= number <= 75:
            raise ValueError("The stop loss must be a whole percent from 50 to 75.")
        out["stopLossPct"] = int(number)
    return out


def _order(kind: str, qty: int, limit: float, order_id: str, attempt: int) -> dict:
    return {"id": order_id, "kind": kind, "qty": int(qty), "limit": round(float(limit), 2), "status": "SENDING",
            "filled": 0, "price": None, "attempt": int(attempt), "sentAt": None, "cancelAsked": False}


class WebullPaper:
    """The Webull practice engine. `client` is a built client (SandboxClient's method names) or a factory
    called as factory(token_dir=<this folder>) on the engine's own thread; None builds SandboxClient from
    the .env keys. `alert(title, body)` sends the phone push."""

    def __init__(self, directory: Path, *, client: Any = None, quotes_fetch: Callable[[list], Any] | None = None,
                 alert: Callable[[str, str], Any] | None = None, clock: Callable[[], datetime] | None = None) -> None:
        self.directory = Path(directory)
        self._given = client is not None
        self._client = client if client is not None and hasattr(client, "place") else None
        self._factory = client if client is not None and self._client is None else None
        self._quotes_fetch = quotes_fetch or _default_quotes
        self._alert = alert
        self._clock = clock or (lambda: datetime.now(ET))
        self._lock = threading.RLock()
        self._pass = threading.Lock()
        self._ids: dict | None = None
        self._cards: dict[str, dict] = {}
        self._error: str | None = None
        self._client_failed_at: float | None = None
        self._viewed_at: float | None = None
        self._refreshed_at: float | None = None
        self._samples = ticker_journal.read_json(self.directory / SAMPLES_FILE, {})
        self._legs: list[dict] = self._load()
        doc = ticker_journal.read_json(self.directory / JOURNAL_FILE, {})
        self._history: dict = doc.get("accounts") if isinstance(doc, dict) and isinstance(doc.get("accounts"), dict) else {}
        self._history_read_at: float | None = None
        self._history_error: str | None = None

    # ---- files ----------------------------------------------------------------------------------
    def _load(self) -> list[dict]:
        doc = ticker_journal.read_json(self.directory / STATE_FILE, {})
        legs = [leg for leg in doc.get("legs") or [] if isinstance(leg, dict) and isinstance(leg.get("buy"), dict)]
        today = self._clock().astimezone(ET).date()
        kept = []
        for leg in legs:
            try:
                age = (today - datetime.fromisoformat(str(leg.get("day"))).date()).days
            except ValueError:
                age = 0
            if _active(leg) or age <= KEEP_DAYS:
                kept.append(leg)
            for order in _orders(leg):
                if order.get("status") == "SENDING":
                    order["recheck"] = True      # it may have reached Webull before the restart: read first
        return kept

    def _save(self) -> None:
        with self._lock:
            ticker_journal.write_json(self.directory / STATE_FILE, {"legs": self._legs})

    def _sample(self, client: Any, kind: str) -> None:
        """samples.json: the first reply of each kind (the first one with rows, when an earlier one was empty)."""
        raw = getattr(client, "raw", None)
        if not isinstance(raw, Mapping) or kind not in raw:
            return
        held = self._samples.get(kind)
        if held is not None and held.get("reply") not in ([], {}, None):
            return
        sample = sample_of(kind, raw[kind])
        if held == sample:
            return
        self._samples[kind] = sample
        try:
            ticker_journal.write_json(self.directory / SAMPLES_FILE, self._samples)
        except OSError:
            pass

    def _event(self, leg: dict, text: str, now: datetime) -> None:
        leg["events"].append({"at": now.isoformat(timespec="seconds"), "text": text})
        del leg["events"][:-MAX_EVENTS]

    # ---- mode and keys --------------------------------------------------------------------------
    def mode(self) -> str:
        doc = ticker_journal.read_json(self.directory / MODE_FILE, {})
        return doc.get("mode") if doc.get("mode") in MODES else DEFAULT_MODE

    def set_mode(self, mode: Any) -> str:
        word = str(mode or "").strip().lower()
        if word not in MODES:
            raise ValueError("Webull practice must be off, cash, margin or both.")
        with self._lock:
            ticker_journal.write_json(self.directory / MODE_FILE, {
                "mode": word, "savedAt": self._clock().astimezone(ET).isoformat(timespec="seconds")})
        return word

    def keys_set(self) -> bool:
        if self._given:
            return True
        key, secret = keys_from()
        return bool(key and secret)

    # ---- what the routes call (no network) ------------------------------------------------------
    def open_trade(self, spec: dict) -> dict:
        mode = self.mode()
        chosen = [acct for acct in ACCOUNTS if mode in (acct[0], "both")]
        out = {"mode": mode, "accounts": [], "error": None}
        if not chosen:
            return out
        if not self.keys_set():
            out["error"] = NO_KEYS
            return out
        try:
            clean = _clean_spec(spec)
        except ValueError as exc:
            out["error"] = str(exc)
            return out
        root = _occ_root(clean["contract"])
        if root and root != clean["ticker"]:
            out["error"] = (f"This contract is for {root}, not {clean['ticker']}: Webull practice only takes "
                            f"a contract of the chart's own ticker.")
            return out
        now = self._clock().astimezone(ET)
        if now.weekday() >= 5 or not OPEN_AT <= now.time() < SELL_OFF_AT:
            out["error"] = "Webull practice trades are sent between 9:30 AM and 3:50 PM ET."
            return out
        with self._lock:
            for key, _cls, name in chosen:
                out["accounts"].append(name)
                if any(l["entryId"] == clean["entryId"] and l["account"] == key for l in self._legs):
                    continue
                buy = _order("BUY", clean["qty"], clean["price"], client_order_id(clean["entryId"], key, "BUY", 1), 1)
                leg = {"entryId": clean["entryId"], "account": key, "name": name, "accountId": None,
                       "day": now.date().isoformat(), "openedAt": now.isoformat(timespec="seconds"),
                       "ticker": clean["ticker"], "side": clean["side"], "contract": clean["contract"],
                       "symbol": webull_symbol(clean["contract"]), "strike": clean["strike"],
                       "expiry": clean["expiry"], "stopStock": clean["stopStock"], "targetStock": clean.get("targetStock"),
                       "stopLossPct": clean["stopLossPct"], "limit": clean["price"],
                       "qty": clean["qty"], "status": "buying", "buy": buy, "sells": [], "filled": 0, "paid": None,
                       "held": 0, "keep": 0, "sold": 0, "outside": 0, "realized": 0.0, "attempt": 1,
                       "exit": runner_exit.new_state(), "events": [], "pl": None, "closeReason": None,
                       "reason": None, "webullQty": None, "posSeen": False, "shortChecks": 0, "lastBid": None,
                       "stopAsked": False, "sellAll": False, "webullClosed": False, "alerted": None,
                       "outsideCloses": [], "shortSince": None, "filledSeen": None, "mark": None,
                       "noBidSince": None, "waiting": False, "refusals": 0, "retryAt": None, "stuck": False,
                       "soldSeen": 0, "extraChecks": 0, "extraSince": None, "markTs": None, "lastBidTs": None}
                self._event(leg, f"Buy {clean['qty']} at ${clean['price']:.2f} limit going to Webull {name}.", now)
                self._legs.append(leg)
            self._save()                     # saved before anything is sent
        return out

    def stop_entry(self, entry_id: Any) -> int:
        """Stop in the app: every leg of that entry cancels its open buy and sells what it holds (chased).
        Returns how many legs were newly stopped (no network here; the next pass acts)."""
        wanted = str(entry_id)
        return self._stop_where(lambda leg: leg["entryId"] == wanted)

    def replace_entry(self, entry_id: Any, why: Any) -> str:
        """A new chart Entry on the same ticker and side while this one only waits for its buy (2026-12-07, "I want to
        trade even it's pending"). No network here: the app's own copy of the legs, under the lock.

        REPLACE_HELD: a leg of it bought, holds, sells or has an unproven close: a trade (Stop is the way out); nothing
        changes. REPLACE_DONE: every live leg's buy never reached Webull: dropped here, never sent (`why` is its
        reason); the new Entry may go. REPLACE_CANCELLING (review 2026-12-07): a buy is at Webull, where it can fill
        before the next pass reads it. Only the rest of that buy is cancelled (never a sale: a late fill is KEPT and
        managed by the exit rule, and the Ticker trader keeps following this entry); the new Entry must wait until
        Webull settles it, so Webull never buys twice on one ticker and side."""
        wanted = str(entry_id or "")
        if not wanted:
            return REPLACE_DONE
        text = str(why or "").strip() or "Replaced by your new Entry."
        now = self._clock().astimezone(ET)
        with self._lock:
            legs = [leg for leg in self._legs if leg["entryId"] == wanted]
            if any(int(leg["filled"]) > 0 or _held(leg) > 0 or _selling(leg) > 0 or _unproven(leg) > 0 for leg in legs):
                return REPLACE_HELD
            out, changed = REPLACE_DONE, False
            for leg in legs:
                if not _active(leg):
                    continue
                buy = leg["buy"]
                if not leg.get("replaced"):
                    leg["replaced"] = text.rstrip(".")
                    changed = True
                if buy["status"] == "SENDING" and not buy.get("sentAt") and not buy.get("recheck"):
                    buy["status"], buy["cancelAsked"] = "CANCELLED", True          # never sent: nothing at Webull
                    self._event(leg, text, now)
                    self._derive(leg, now)
                    changed = True
                elif not _done(buy):
                    if not leg.get("replacing"):
                        leg["replacing"] = True
                        self._event(leg, "Cancelling this buy at Webull for your new Entry; anything it buys first is kept.", now)
                        changed = True
                    out = REPLACE_CANCELLING
            if changed:
                self._save()
            return out

    def move_stop(self, entry_id: Any, stop_stock: Any, stop_value: Any = None) -> int:
        """He dragged the chart's Stop line (2026-12-06): every live leg of THAT entry (not an older one of the run)
        takes the new stock stop, and its option stop follows the option's value there (stop_value, may be None)
        against the leg's own price paid, or its limit before a fill. A leg already selling (Stop / sell-off) or
        trailing after +100% keeps its stop. The stop lives in the app: nothing is sent to Webull. Returns how many
        legs moved."""
        wanted = str(entry_id or "")
        stop = _num(stop_stock)
        if not wanted or stop is None or stop <= 0:
            return 0
        stop = round(stop, 2)
        value = _num(stop_value)
        now = self._clock().astimezone(ET)
        with self._lock:
            moved = 0
            for leg in self._legs:
                if (leg["entryId"] != wanted or not _active(leg) or leg.get("sellAll") or leg.get("stopAsked")
                        or (leg.get("exit") or {}).get("phase") == "runner"):
                    continue
                leg["stopStock"] = stop
                paid = _num(leg.get("paid"))
                price = paid or _num(leg.get("limit"))
                kept = None
                if value is not None and value >= 0 and price:
                    loss = min(75, max(50, math.ceil((1 - value / price) * 100 - 1e-9)))
                    bid = _num(leg.get("lastBid"))
                    # Review 2026-12-06: a move never sells. On a filled leg, an option stop at or over its own last
                    # bid would sell on the next checks: the old option stop stays and only the stock stop moves.
                    if (paid and bid is not None and bid > 0
                            and runner_exit.option_stop_price(paid, loss) >= bid - 1e-9):
                        kept = f"Option stop kept at ${_option_stop(leg, paid):.2f}: the bid ${bid:.2f} is already under the new one."
                    else:
                        leg["stopLossPct"] = loss
                self._event(leg, f"Stop moved to {stop:.2f} in the app.", now)
                if kept:
                    self._event(leg, kept, now)
                moved += 1
            if moved:
                self._save()
            return moved

    def move_target(self, entry_id: Any, target_stock: Any) -> int:
        """He dragged a chart target line (2026-12-07, "Also sell at my target"): every live leg of THAT entry takes
        it, and the exit rule sells all the leg still holds once the stock reaches it; None takes it away (the +100%
        rule only). Allowed in the +100% trail (there it sells the rest). A leg already selling everything (Stop /
        sell-off, or a stop, trail or target sale decided) keeps what it has. The target lives in the app: nothing is
        sent to Webull and nothing is sold here. Returns how many legs moved."""
        wanted = str(entry_id or "")
        target = _target_price(target_stock) if target_stock is not None else None
        if not wanted or (target_stock is not None and target is None):
            return 0
        now = self._clock().astimezone(ET)
        with self._lock:
            moved = 0
            for leg in self._legs:
                if (leg["entryId"] != wanted or not _active(leg) or leg.get("sellAll") or leg.get("stopAsked")
                        or any(k in ("stock-stop", "option-stop", "trail", "target") for k in _exits(leg))):
                    continue
                leg["targetStock"] = target
                # review 2026-12-07: a filled leg's new target was just checked against a fresh price by the Ticker
                # trader, so the stock reaching it is a sale; a leg not filled yet is judged at its fill (_check_target)
                if target is not None and leg["paid"]:
                    leg["targetArmed"] = True
                else:
                    leg.pop("targetArmed", None)
                self._event(leg, f"Target moved to {target:.2f} in the app." if target is not None else
                            "Target removed in the app.", now)
                moved += 1
            if moved:
                self._save()
            return moved

    def has_entry(self, entry_id: Any) -> bool:
        wanted = str(entry_id or "")
        with self._lock:
            return bool(wanted) and any(leg["entryId"] == wanted for leg in self._legs)

    def entry_state(self, entry_id: Any, account: Any = None, prefer: tuple = ("margin", "cash")) -> dict | None:
        """What Webull did for one chart Entry, for the Simulation to follow (2026-12-03 "Sync up with Webull").
        One leg: that account's when one is asked for (the Simulation stays on the account it bought in), else the
        first preferred account that bought something, else the first still live, else the first.
        No network: the engine's own state. None when no leg has this entry (in that account).
        final = False while the leg's end is a "Closed in Webull" only inferred, which can still be undone."""
        wanted = str(entry_id or "")
        with self._lock:
            legs = [l for l in self._legs if wanted and l["entryId"] == wanted
                    and (not account or l["account"] == account)]
            if not legs:
                return None
            order = {key: i for i, key in enumerate(prefer)}
            legs.sort(key=lambda l: order.get(l["account"], len(order)))
            leg = (next((l for l in legs if l["filled"] > 0), None) or next((l for l in legs if _active(l)), None)
                   or legs[0])
            sales = [{"qty": int(o["filled"]), "price": o["price"], "at": o.get("filledAt") or o.get("sentAt"), "id": o.get("id")}
                     for o in leg["sells"] if int(o.get("filled") or 0) > 0 and o.get("price")]
            for sale in sales:
                if isinstance(sale["at"], (int, float)):
                    sale["at"] = datetime.fromtimestamp(sale["at"], ET).isoformat(timespec="seconds")
            closes = [{"qty": int(c["n"]), "price": c["price"], "estimated": not c.get("evidence"),
                       "at": datetime.fromtimestamp(c["at"], ET).isoformat(timespec="seconds") if c.get("at") else None}
                      for c in leg.get("outsideCloses") or [] if c.get("price") is not None]
            return {"account": leg["account"], "name": leg["name"], "status": leg["status"], "active": _active(leg),
                    "filled": int(leg["filled"]), "paid": leg["paid"], "held": _held(leg), "sales": sales,
                    "closes": closes, "closeReason": leg.get("closeReason") or leg.get("reason"),
                    # nothing sold or closed (a guessed close undone included): no P&L yet
                    "pl": leg["pl"] if (leg.get("sold") or leg.get("outside")) else (0.0 if leg["paid"] else leg["pl"]),
                    "lastBid": leg.get("lastBid"), "bidAt": leg.get("bidAt"),
                    # the exit rule's phase: "runner" once +100% put the trail in charge (a stop move is refused)
                    "phase": (leg.get("exit") or {}).get("phase"),
                    # review 2026-12-07: his target as this leg holds it (None once taken away at the fill)
                    "targetStock": _num(leg.get("targetStock")),
                    "final": _active(leg) or not _watched(leg, self._clock().astimezone(ET))}

    def _review_inputs(self, account: str, rng: str, today: str) -> tuple[list, int, str]:
        start = webull_review.range_start(rng, today)
        rows, cancelled = webull_review.review_rows(self._legs, account, start, today, leg_outcome, leg_levels)
        return rows, cancelled, start

    def journal_review(self, account: Any, rng: Any, ask: Callable | None = None, known: frozenset = frozenset()) -> dict:
        """Today's AI read of the Journal (2026-12-03, "Use AI summaries in smart way"): at most ONE AI call per ET
        day for any account or range; the attempt is saved before the call; a bad reply is not retried that day.
        status: done / tried / writing / few (too few trades) / skipped (AI off, resting or allowance used)."""
        account, rng = str(account or "").lower(), str(rng or "").upper()
        if account not in webull_review.ACCOUNT_WORDS:
            raise ValueError("Which account? Cash or Margin.")
        if rng not in webull_review.RANGES:
            raise ValueError("Which range? 1D, 5D, 1M, 3M, YTD or All.")
        now = self._clock().astimezone(ET).replace(microsecond=0)
        today = now.date().isoformat()
        with self._lock:
            held = webull_review.read(self.directory, today)
            rows, cancelled, start = self._review_inputs(account, rng, today)
            look = webull_review.look_line(rows)
            if getattr(self, "_review_busy", False):
                return {"status": "writing", "review": None, "cached": False, "why": None, "look": look}
            if held:
                return {"status": held.get("status"), "review": webull_review.public(held), "cached": True,
                        "why": None, "look": look}
            if len(rows) < webull_review.MIN_REVIEW:
                return {"status": "few", "review": None, "cached": False, "look": look,
                        "why": f"The AI read needs {webull_review.MIN_REVIEW} finished app trades in this range; "
                               f"this range has {len(rows)}."}
            why = webull_review.skip_reason(real=ask is None)
            if why:
                return {"status": "skipped", "why": why, "review": None, "cached": False, "look": look}
            entry = {"status": "tried", "at": now.isoformat(), "account": account, "range": rng, "trades": len(rows)}
            webull_review.save(self.directory, today, entry)      # before the call: a restart cannot buy a second one
            self._review_busy = True
            lines = webull_review.facts(rows, cancelled, account, rng, start, today)
        try:
            text = webull_review.write(lines, f"Webull practice {webull_review.ACCOUNT_WORDS[account]} {rng}", ask, known)
        except Exception:  # noqa: BLE001 - "tried" is already saved: nothing shows, no retry today
            text = None
        finally:
            with self._lock:
                self._review_busy = False
        if text:
            clock = f"{now.hour % 12 or 12}:{now.minute:02d} {'AM' if now.hour < 12 else 'PM'} ET"
            entry = {**entry, "status": "done", "text": text,
                     "asOf": f"written {clock} from {len(rows)} app {'trade' if len(rows) == 1 else 'trades'}, "
                             f"{webull_review.ACCOUNT_WORDS[account]} {webull_review.RANGE_WORDS[rng]}"}
            with self._lock:
                webull_review.save(self.directory, today, entry)
        return {"status": entry["status"], "review": webull_review.public(entry), "cached": False, "why": None,
                "look": look}

    def stop_run(self, run_id: Any) -> None:
        """Stop on a Ticker trader run: every active leg of every chart Entry of that run (entry ids are
        "<run id>-<epoch>"), including an older entry the run no longer points at."""
        name = str(run_id or "").strip()
        if not name:
            return
        prefix = name + "-"
        self._stop_where(lambda leg: str(leg["entryId"]).startswith(prefix)
                         and str(leg["entryId"])[len(prefix):].isdigit())

    def _stop_where(self, match: Callable[[dict], bool]) -> int:
        now = self._clock().astimezone(ET)
        with self._lock:
            hit = 0
            for leg in self._legs:
                if match(leg) and (_active(leg) or _unproven(leg) > 0) and not leg["stopAsked"]:
                    leg["stopAsked"] = True
                    hit += 1
                    self._event(leg, "Stop pressed in the app.", now)
            if hit:
                self._save()
            return hit

    # ---- the loop -------------------------------------------------------------------------------
    def pause(self) -> float:
        with self._lock:
            now = self._clock().astimezone(ET)
            if not in_session(now):
                return SLOW_SECONDS
            return FAST_SECONDS if any(_watched(l, now) for l in self._legs) else SLOW_SECONDS

    def _refresh_due(self, ts: float, busy: bool) -> bool:
        looking = self._viewed_at is not None and ts - self._viewed_at <= VIEW_SECONDS
        if not (busy or looking):
            return False
        every = FAST_SECONDS if busy and looking else SLOW_SECONDS    # nobody looking: cards every 10 s
        return self._refreshed_at is None or ts - self._refreshed_at >= every - 0.5

    def _rules(self, now: datetime) -> None:
        """A buy never sent by the end of its day is dropped. Once per leg: Stop pressed, 15:50 with nothing
        bought, or 15:50 on the contract's expiry day -> sell everything held, cancel the open buy. Any other
        day at 15:50 only the rest of the open buy is cancelled (_decide); what is held is kept overnight."""
        today = now.date().isoformat()
        for leg in self._legs:
            if not _active(leg):
                continue
            dropped = False
            for order in _orders(leg):          # never sent (no sentAt): nothing at Webull to read
                if (order["status"] == "SENDING" and not order.get("sentAt")
                        and str(order.get("day") or leg.get("day") or today) < today):
                    self._drop_unsent(leg, order, now)
                    dropped = True
            if dropped:
                self._derive(leg, now)
        for leg in self._legs:
            if not _active(leg) or leg["sellAll"]:
                continue
            if leg["stopAsked"]:
                reason = "Stopped in the app"
            elif now.time() >= SELL_OFF_AT and leg["filled"] <= 0:
                reason = "Not filled by 3:50 PM"
                self._event(leg, "3:50 PM: nothing bought, cancelling the buy.", now)
            elif now.time() >= SELL_OFF_AT and _expiry_due(leg, today):
                reason = "Expiry day, 3:50 PM"
                self._event(leg, "3:50 PM on its expiry day: selling what is held and cancelling any open buy.", now)
            else:
                continue
            leg["sellAll"], leg["keep"], leg["reason"] = True, 0, reason
            leg["stuck"], leg["refusals"], leg["retryAt"], leg["attempt"] = False, 0, None, 1

    def _get_client(self, ts: float) -> Any:
        if self._client is not None:
            return self._client
        if self._client_failed_at is not None and ts - self._client_failed_at < CLIENT_RETRY_SECONDS:
            return None
        try:
            if self._factory is not None:
                client = self._factory(token_dir=str(self.directory))
            else:
                key, secret = keys_from()
                if not (key and secret):
                    self._error = NO_KEYS
                    return None
                client = SandboxClient(key, secret, token_dir=str(self.directory))
        except Exception as exc:  # noqa: BLE001 - shown on the Bot page, tried again in a minute
            self._error = f"Could not connect to Webull practice: {exc}"
            self._client_failed_at = ts
            return None
        self._client, self._error, self._client_failed_at = client, None, None
        return client

    def _get_ids(self, client: Any) -> dict | None:
        if self._ids is not None:
            return self._ids
        try:
            classes = client.accounts()
        except WebullError as exc:
            self._error = f"Could not read the Webull accounts: {exc}"
            return None
        self._sample(client, "accounts")
        self._ids = {key: str(classes[cls]) for key, cls, _ in ACCOUNTS if classes.get(cls)}
        self._error = None if self._ids else "No Webull practice accounts on these keys."
        return self._ids

    def work(self, now: datetime | None = None) -> None:
        """One pass: send, read, follow Webull, run the exit rule, chase, 15:50 / 15:58."""
        with self._pass:
            now = (now or self._clock()).astimezone(ET)
            ts = now.timestamp()
            with self._lock:
                self._rules(now)
                busy = [l for l in self._legs if _watched(l, now)]
                refresh = self._refresh_due(ts, bool(busy))
                alerts = self._late_check(now)
            self._send_alerts(alerts)            # needs no network: goes out even when Webull is down
            if not busy and not refresh:
                return
            client = self._get_client(ts)
            if client is None:
                return
            ids = self._get_ids(client)
            if ids is None:
                return
            can_send = in_session(now)          # never at night, on weekends, or at stale prices
            with self._lock:
                for leg in busy:
                    self._attach(leg, ids, now)

            # 1. queued sends (and a restart's SENDING orders, read first; outside the session only read)
            for leg in busy:
                for order in _orders(leg):
                    if order["status"] == "SENDING" and (can_send or order.get("recheck")):
                        self._send(client, leg, order, now, read_only=not can_send)

            # 2. reads: positions first (so a fill seen in an order is never older than the position)
            accounts = {l["account"] for l in busy if l.get("accountId")}
            if refresh:
                accounts |= set(ids)
            positions = {key: self._read_positions(client, ids[key]) for key in sorted(accounts) if key in ids}
            today: dict[str, list | None] = {}
            if refresh:
                self._refresh(client, ids, positions, today, now)
                self._read_history(client, ids, now)
            details = []
            for leg in busy:
                aid = leg.get("accountId")
                for order in _orders(leg) if aid else []:
                    if order["status"] == "SENDING" or (order["status"] in DONE and not _unpriced(order)):
                        continue                 # a filled order is read until Webull gives its price
                    try:
                        details.append((leg, order, client.detail(aid, order["id"])))
                        self._sample(client, "detail")
                    except WebullError:
                        continue

            # 3. follow Webull
            with self._lock:
                for leg, order, reply in details:
                    self._apply(leg, order, reply, now)
                read = {order["id"] for _leg, order, reply in details      # a reply _apply understood
                        if isinstance(reply, Mapping) and (_status_word(reply.get("status")) or reply.get("id"))}
                short, again = self._sync_positions(busy, positions, now, read)
                short = self._newest_first(short)  # 2026-12-07: his sales in Webull close the newest order first
            for leg in short + [l for l, _ in again]:
                if leg["account"] not in today:
                    today[leg["account"]] = self._read_today(client, ids[leg["account"]], now)
            with self._lock:
                ours = self._our_ids()
                for leg in short:
                    if today.get(leg["account"]) is None:
                        continue                 # his orders unreadable: decide on a later pass, no guess
                    self._closed_in_webull(leg, today.get(leg["account"]), ours, now)
                for leg, count in again:
                    self._undo_unless_his(leg, count, today.get(leg["account"]), ours, now)

            # 4-5. the exit rule per account, 15:50, the chase
            quotes = self._quotes([l for l in busy if _held(l) > 0 or _selling(l) > 0])
            cancels: list = []
            sends: list = []
            with self._lock:
                for leg in busy:
                    self._decide(leg, quotes, now, can_send, cancels, sends)
                self._save()
            for leg, order in cancels:
                self._cancel(client, leg, order, now)
            for leg, order in sends:
                self._send(client, leg, order, now)

            # 6. what is left (the 15:58 warning is checked at the start of every pass)
            with self._lock:
                for leg in busy:
                    self._derive(leg, now)
                self._save()

    def _late_check(self, now: datetime) -> list:
        """From 15:58: one warning per leg per day for anything still held. Needs no network. A leg counts
        as warned only once the push went out; a failed push is tried again ALERT_RETRY_SECONDS later."""
        if now.time() < ALERT_AT:
            return []
        day, ts, alerts = now.date().isoformat(), now.timestamp(), []
        for leg in self._legs:
            if not (_active(leg) and ((_held(leg) > 0 and _expiry_due(leg, day)) or _unconfirmed_leg(leg)))                     or leg.get("alerted") == day:
                continue
            if ts - float(leg.get("alertTriedAt") or 0) < ALERT_RETRY_SECONDS:
                continue
            leg["alertTriedAt"] = ts
            alerts.append((leg, day, "Webull: not sold yet", _unsold_text(leg)))
        if alerts:
            self._save()
        return alerts

    def _send_alerts(self, alerts: list) -> None:
        for leg, day, title, body in alerts:
            try:
                if self._alert:
                    self._alert(title, body)
            except Exception:  # noqa: BLE001 - a failed push never stops the loop; tried again later
                log.warning("webull practice: the 3:58 PM alert could not be sent", exc_info=True)
                continue
            with self._lock:
                leg["alerted"] = day
                self._save()

    # ---- pass steps -----------------------------------------------------------------------------
    def _attach(self, leg: dict, ids: Mapping, now: datetime) -> None:
        if leg.get("accountId"):
            return
        aid = ids.get(leg["account"])
        if aid:
            leg["accountId"], leg["idTail"] = aid, aid[-4:]
            return
        buy = leg["buy"]
        if buy["status"] == "SENDING" and not buy.get("sentAt"):
            buy["status"], buy["message"] = "REFUSED", f"No Webull {leg['name']} practice account on these keys."
            leg["reason"] = "No Webull account"
            self._event(leg, buy["message"], now)
            self._derive(leg, now)

    def _send(self, client: Any, leg: dict, order: dict, now: datetime, *, read_only: bool = False) -> None:
        """Send one order. One with an earlier send whose answer was lost is read first and never sent twice;
        one sent on an earlier day that Webull does not have is dropped, never sent again. read_only
        (outside the session): only that read."""
        aid = leg.get("accountId")
        if not aid:
            return
        word = "buy" if order["kind"] == "BUY" else "sell"
        if order["kind"] == "BUY" and _buy_off(leg) and not order.get("recheck"):
            with self._lock:              # Stop / 3:50 / a replacing Entry came first: this buy is never sent
                order["status"], order["cancelAsked"] = "CANCELLED", True
                self._save()
            return
        if order.get("recheck"):
            verdict, reply = self._read_sent(client, aid, order)
            if verdict == "wait":
                return
            if verdict == "found":
                self._found(leg, order, reply, now)       # it reached Webull before: never send it twice
                return
            earlier = bool(order.get("sentAt")) and _et_day(order["sentAt"]) < now.date().isoformat()
            if earlier or order.get("exists") or (order["kind"] == "BUY" and _buy_off(leg)):
                # no re-send follows: drop it only on Webull's plain "no such order", and only when
                # neither its order lists nor its positions show it
                seen = self._cross_check(client, aid, leg, order, now)
                if seen == "followed":
                    return
                if seen == "none" and verdict == "missing" and not order.get("exists"):
                    with self._lock:
                        if earlier:       # sent on an earlier day and Webull does not have it
                            self._drop_unsent(leg, order, now)
                        else:             # not at Webull, and Stop / 3:50 came first: never sent
                            order["status"], order["cancelAsked"], order["recheck"] = "CANCELLED", True, False
                        self._derive(leg, now)
                        self._save()
                    return
                self._unconfirmed(leg, now)
                return
            if read_only:
                return
        resend = bool(order.get("sentAt"))
        with self._lock:
            if order["kind"] == "BUY" and not resend and (order["status"] != "SENDING" or _buy_off(leg)):
                # review 2026-12-07: a replacing Entry (or Stop) dropped it while this pass was on its way here
                if order["status"] == "SENDING":
                    order["status"], order["cancelAsked"] = "CANCELLED", True
                self._derive(leg, now)
                self._save()
                return
            order["sentAt"], order["recheck"] = now.timestamp(), True
            self._save()                  # written before every send
        try:
            client.place(aid, option_order(leg, order["kind"], order["qty"], order["limit"], order["id"]))
            self._sample(client, "place")
        except WebullError as exc:
            if _duplicate(exc):
                # "already used": the first send got there. Follow it; never sent again, never REFUSED.
                verdict, reply = self._read_sent(client, aid, order)
                if verdict == "found":
                    self._found(leg, order, reply, now)
                    return
                with self._lock:
                    order["exists"] = True
                self._unconfirmed(leg, now)
                return
            if resend and not _transient(exc):
                # A re-send after a lost answer: Webull may refuse it because the first one got there.
                try:
                    reply = client.detail(aid, order["id"])
                except WebullError as check:
                    if _transient(check):         # no answer either way: still SENDING, read again next pass
                        with self._lock:
                            leg["error"] = str(check)
                            self._save()
                        return
                    reply = None
                if isinstance(reply, Mapping) and reply.get("id"):
                    self._found(leg, order, reply, now)
                    return
            with self._lock:
                if _transient(exc):
                    leg["error"] = str(exc)          # still SENDING: read, then sent again, next pass
                else:
                    msg = exc.message or exc.code or "no reason given"
                    order["status"], order["message"], order["recheck"] = "REFUSED", msg, False
                    self._event(leg, f"Webull refused the {word}: {msg}", now)
                    if order["kind"] == "BUY":
                        leg["reason"] = "Refused by Webull"
                    else:                            # still due: sent again (and capped), see _sell_refused
                        self._sell_refused(leg, order, now)
                self._save()
            return
        with self._lock:
            order["status"], order["recheck"] = "SUBMITTED", False
            leg.pop("error", None)
            self._event(leg, f"Sent to Webull: {word} {order['qty']} at ${order['limit']:.2f}"
                             + (f" (try {order['attempt']})." if order["kind"] == "SELL" else "."), now)
            self._save()

    def _read_sent(self, client: Any, aid: str, order: dict) -> tuple:
        """Webull's detail for an order sent before: ("found", reply), ("missing", None) only on a plain
        "no such order", ("wait", None) on no answer, else ("unclear", None)."""
        try:
            reply = client.detail(aid, order["id"])
        except WebullError as exc:
            if _transient(exc):
                return "wait", None
            return ("missing" if _not_found(exc) else "unclear"), None
        if isinstance(reply, Mapping) and reply.get("id"):
            return "found", reply
        return "unclear", None

    def _cross_check(self, client: Any, aid: str, leg: dict, order: dict, now: datetime) -> str:
        """Before giving up on an order: Webull's order lists (the day it was sent and today) and, for a buy,
        its position in the contract. "followed" when either shows it, "none" when both were read and
        neither does, "unread" when they could not be read."""
        days = sorted({_et_day(order.get("sentAt")), now.date().isoformat()} - {""})
        unread = False
        for day in days:
            try:
                rows = client.today_orders(aid, day)
            except WebullError:
                unread = True
                continue
            for row in rows or []:
                if isinstance(row, Mapping) and row.get("id") == order["id"]:
                    self._found(leg, order, row, now)
                    return "followed"
        if order["kind"] != "BUY":
            return "unread" if unread else "none"
        with self._lock:
            # 2026-12-07: another leg's buy on this contract is at Webull with its fills not known: Webull's
            # position may hold its contracts. Wait a pass rather than claim them.
            if any(_unsettled(l) for l in self._same_contract(leg)):
                return "unread"
        rows, _known = self._read_positions(client, aid)
        if rows is None:
            return "unread"
        rows = [r for r in rows if isinstance(r, Mapping) and r.get("symbol") == leg["symbol"]]
        have = sum(int(r.get("qty") or 0) for r in rows)
        with self._lock:
            group = self._same_contract(leg)
            others = sum(_held(l) for l in group)
            n = min(int(order["qty"]) - int(order["filled"]), have - others - _held(leg))
            if n <= 0:
                return "unread" if unread else "none"
            order["filled"] = int(order["filled"]) + n
            order["status"] = "FILLED" if order["filled"] >= int(order["qty"]) else "SUBMITTED"
            order["recheck"] = False
            leg["filled"] += n
            if not leg["sellAll"]:
                leg["keep"] += n
            cost = next((_num(r.get("cost")) for r in rows if _num(r.get("cost"))), None)
            if (leg.get("paid") is None and cost and not group      # 2026-12-07: a cost over 2+ legs is blended
                    and cost <= float(leg.get("limit") or 0) * 1.05):
                leg["paid"] = order["price"] = round(cost, 2)
            leg.pop("error", None)
            self._event(leg, f"Webull did not confirm the buy, but it holds {n}: following them.", now)
            self._derive(leg, now)
            self._save()
        return "followed"

    def _unconfirmed(self, leg: dict, now: datetime) -> None:
        """Kept as sent, read again next pass; shown on the row and, from 15:58, in the red banner."""
        with self._lock:
            if leg.get("error") != UNCONFIRMED:
                leg["error"] = UNCONFIRMED
                self._event(leg, UNCONFIRMED + ".", now)
            self._save()

    def _drop_unsent(self, leg: dict, order: dict, now: datetime) -> None:
        """An order from an earlier day that never reached Webull: never sent now. A buy ends the trade
        ("Not sent: day ended"); a sell is made again by the exit rule at today's price."""
        order["status"], order["cancelAsked"], order["recheck"] = "CANCELLED", True, False
        if order["kind"] == "BUY":
            leg["reason"] = DAY_ENDED
            self._event(leg, DAY_ENDED + ".", now)
        else:
            self._event(leg, "A sell from an earlier day never reached Webull: selling at today's price.", now)

    def _found(self, leg: dict, order: dict, reply: Mapping, now: datetime) -> None:
        with self._lock:
            leg.pop("error", None)
            order["recheck"] = False
            order["sentAt"] = order.get("sentAt") or now.timestamp()
            order["status"] = "SUBMITTED"
            self._apply(leg, order, reply, now)
            self._save()

    def _cancel(self, client: Any, leg: dict, order: dict, now: datetime) -> None:
        try:
            client.cancel(leg["accountId"], order["id"])
            self._sample(client, "cancel")
        except WebullError as exc:
            with self._lock:
                if _transient(exc):
                    order["cancelAsked"] = False      # asked again next pass
                else:                                 # shown once per reason; asked again CHASE_SECONDS later
                    why = exc.message or exc.code
                    if order.get("cancelError") != why:
                        order["cancelError"] = why
                        self._event(leg, f"Webull would not cancel: {why}", now)
                self._save()

    def _read_positions(self, client: Any, aid: str) -> tuple[list | None, bool]:
        try:
            rows = client.positions(aid)
        except WebullError:
            return None, False
        known = _positions_known(client, rows)
        self._sample(client, "positions")
        return rows, known

    def _read_today(self, client: Any, aid: str, now: datetime) -> list | None:
        try:
            rows = client.today_orders(aid, now.date().isoformat())
        except WebullError:
            return None
        self._sample(client, "todayOrders")
        return rows

    def _refresh(self, client: Any, ids: Mapping, positions: Mapping, today: dict, now: datetime) -> None:
        cards = {}
        for key, _cls, name in ACCOUNTS:
            with self._lock:
                card = dict(self._cards.get(key) or self._blank_card(key, name))
            aid = ids.get(key)
            if not aid:
                card["error"] = f"No Webull {name} practice account on these keys."
                cards[key] = card
                continue
            card["idTail"], errors = aid[-4:], []
            try:
                card.update(client.balance(aid))
                self._sample(client, "balance")
            except WebullError as exc:
                errors.append(exc)
            rows, _known = positions.get(key, (None, False))
            if rows is None:
                errors.append("positions not read")
            else:
                card["positions"] = list(rows)
            try:
                card["openOrders"] = list(client.open_orders(aid))
                self._sample(client, "openOrders")
            except WebullError as exc:
                errors.append(exc)
            rows = self._read_today(client, aid, now)
            if rows is None:
                errors.append("today's orders not read")
            else:
                card["todayOrders"] = today[key] = list(rows)
            card["error"] = f"Could not read all of Webull {name} just now ({errors[0]})." if errors else None
            card["asOf"] = now.isoformat(timespec="seconds")
            cards[key] = card
        with self._lock:
            self._cards.update(cards)
            self._refreshed_at = now.timestamp()

    def _read_history(self, client: Any, ids: Mapping, now: datetime) -> None:
        """The P&L journal's orders: the first time from JOURNAL_START, then from JOURNAL_OVERLAP_DAYS before
        the last day read; at most every JOURNAL_SECONDS and only while the Bot page is open. A failed read
        keeps what was read before and is shown on the page."""
        fetch = getattr(client, "order_history", None)
        ts = now.timestamp()
        looking = self._viewed_at is not None and ts - self._viewed_at <= VIEW_SECONDS
        if fetch is None or not looking:
            return
        if self._history_read_at is not None and ts - self._history_read_at < JOURNAL_SECONDS - 0.5:
            return
        self._history_read_at = ts
        today = now.date().isoformat()
        got: dict[str, list] = {}
        errors = []
        for key, _cls, name in ACCOUNTS:
            aid = ids.get(key)
            if not aid:
                continue
            with self._lock:
                last = (self._history.get(key) or {}).get("readThrough")
            start = (date.fromisoformat(last) - timedelta(days=JOURNAL_OVERLAP_DAYS)).isoformat() if last else JOURNAL_START
            rows: list = []
            try:
                for a, b in _windows(start, today):
                    rows.extend(fetch(aid, a, b))
            except WebullError as exc:
                errors.append(f"{name}: {exc}")
                continue
            got[key] = rows
        with self._lock:
            for key, rows in got.items():
                acct = self._history.setdefault(key, {"orders": {}, "readThrough": None})
                for row in rows:
                    if isinstance(row, Mapping):
                        oid = row.get("id") or f"{row.get('symbol')}|{row.get('side')}|{row.get('at')}"
                        acct["orders"][str(oid)] = dict(row)
                acct["readThrough"] = today
            self._history_error = ("Could not read Webull's order history just now (" + "; ".join(errors) + ")."
                                   if errors else None)
            doc = copy.deepcopy({"accounts": self._history})
        if got:
            try:
                ticker_journal.write_json(self.directory / JOURNAL_FILE, doc)
            except OSError:
                pass

    def _review_view(self, today: str) -> dict:
        """Today's AI read as saved (no AI call), and the plain "Look at" line per account for 5D."""
        held = webull_review.read(self.directory, today)
        status = "writing" if getattr(self, "_review_busy", False) else (held or {}).get("status")
        # per account and range: the app trades the read would cover and the plain "Look at" line (no AI)
        ranges = {}
        for account in webull_review.ACCOUNT_WORDS:
            ranges[account] = {}
            for rng in webull_review.RANGES:
                rows, _c, _s = self._review_inputs(account, rng, today)
                ranges[account][rng] = {"count": len(rows), "look": webull_review.look_line(rows)}
        return {"day": today, "status": status, "review": webull_review.public(held),
                "account": (held or {}).get("account"), "range": (held or {}).get("range"),
                "trades": (held or {}).get("trades"), "minTrades": webull_review.MIN_REVIEW, "label": webull_review.LABEL,
                "ranges": ranges}

    def _journal_view(self, today: str) -> dict:
        """Per account: webull_pnl.journal of the kept orders, plus readThrough and since (first day with a fill)."""
        accounts = {}
        for key, _cls, _name in ACCOUNTS:
            acct = self._history.get(key) or {}
            orders = list((acct.get("orders") or {}).values())
            held = {p.get("symbol") for p in (self._cards.get(key) or {}).get("positions") or [] if p.get("symbol")}
            # 2026-12-07: our orders booked per entry (several entries can share one contract); his own: ""
            entry_of = {o["id"]: leg["entryId"] for leg in self._legs if leg.get("account") == key
                        for o in _orders(leg) if o.get("id")}
            # Review 2026-12-07: "the newest entry" for his own sale is the leg made last, as _newest_first picks it
            # (opened, then made order), never the one whose buy happened to fill last
            entry_rank = {leg["entryId"]: (_epoch(leg.get("openedAt")) or 0.0, i) for i, leg in enumerate(self._legs)
                          if leg.get("account") == key}
            j = webull_pnl.journal(orders, today=today, held=held, entry_of=entry_of, entry_rank=entry_rank)
            j = {**j, "trades": tag_outcomes(j["trades"], self._legs, key), "open": tag_outcomes(j["open"], self._legs, key)}
            days = [d["day"] for d in j["days"]] + [t["openedAt"][:10] for t in j["trades"] + j["open"]]
            accounts[key] = {**j, "readThrough": acct.get("readThrough"), "since": min(days) if days else None}
        return {"accounts": accounts, "error": self._history_error,
                "asOf": datetime.fromtimestamp(self._history_read_at, ET).isoformat(timespec="seconds")
                if self._history_read_at else None}

    def _apply(self, leg: dict, order: dict, reply: Mapping, now: datetime) -> None:
        """One order as Webull sees it: new fills, and how it ended."""
        status = _status_word(reply.get("status"))
        if not status and not reply.get("id"):
            return                                   # a reply we do not understand changes nothing
        filled, price = int(reply.get("filled") or 0), _num(reply.get("price"))
        new = filled - int(order["filled"])
        if new <= 0 and price and int(order["filled"]) > 0 and order.get("price") != price:
            self._priced(leg, order, price, now)      # the price came after the fill
        if new <= 0 and order["kind"] == "SELL":
            self._book_sale(leg, order)               # the price paid may have come since
        if new > 0:
            order["filled"] = filled
            order["filledAt"] = now.isoformat(timespec="seconds")
            if price:
                order["price"] = price
            at = f" at ${price:.2f}" if price else ""
            if order["kind"] == "BUY":
                leg["filled"] += new
                if price:
                    leg["paid"] = price
                if not leg["sellAll"]:
                    leg["keep"] += new
                self._event(leg, f"Bought {new}{at}.", now)
            else:
                leg["sold"] += new
                leg["stuck"], leg["refusals"] = False, 0
                self._event(leg, f"Sold {new}{at}.", now)
                self._book_sale(leg, order)
        was_done = _done(order)
        if status:
            order["status"] = status
        if not status or status not in DONE or was_done:
            return
        if order["kind"] == "BUY":
            if status == "CANCELLED" and not order["cancelAsked"]:
                if leg["filled"] == 0:
                    leg["reason"] = "Cancelled in Webull"
                    self._event(leg, "Cancelled in Webull.", now)
                else:
                    self._event(leg, f"Rest of the buy cancelled in Webull: managing the {leg['filled']} bought.", now)
            elif status not in ("FILLED", "CANCELLED"):
                self._event(leg, f"Webull ended the buy: {status.lower().replace('_', ' ')}.", now)
                if leg["filled"] == 0:
                    leg["reason"] = "Ended by Webull"
            return
        if status == "FILLED":
            leg["attempt"], leg["refusals"] = 1, 0
        elif status == "CANCELLED":
            leg["attempt"] = int(order["attempt"]) + 1
            if not order["cancelAsked"]:
                self._event(leg, "Sell cancelled in Webull: sending it again.", now)
        else:                                        # rejected / failed / expired: still due
            self._event(leg, f"Webull ended the sell: {status.lower().replace('_', ' ')}.", now)
            self._sell_refused(leg, order, now)

    def _priced(self, leg: dict, order: dict, price: float, now: datetime) -> None:
        """Webull's price for a fill read earlier without one (or a corrected average)."""
        order["price"] = price
        if order["kind"] == "BUY":
            if leg.get("paid") != price:
                leg["paid"] = price          # Webull's filled_price is the order's average over its fills
                self._event(leg, f"Webull's fill price: ${price:.2f}.", now)
                for sell in leg["sells"]:
                    self._book_sale(leg, sell)
        else:
            self._book_sale(leg, order)

    @staticmethod
    def _book_sale(leg: dict, order: dict) -> None:
        """Add the realized P&L of a sell's filled contracts not booked yet (needs both prices)."""
        price, paid = order.get("price"), leg.get("paid")
        booked, filled = int(order.get("bookedQty") or 0), int(order.get("filled") or 0)
        if price and paid and filled > booked:
            leg["realized"] += (price - paid) * (filled - booked) * 100
            order["bookedQty"] = filled

    def _sell_refused(self, leg: dict, order: dict, now: datetime) -> None:
        """A sell Webull refused or ended stays due and is sent again CHASE_SECONDS later, one step cheaper.
        After MAX_REFUSALS it is "stuck": the rule's own sales stop; a forced sale (Stop / 3:50) still tries
        once every STUCK_RETRY_SECONDS. Stop or 3:50 clears it (_rules)."""
        leg["refusals"] = int(leg.get("refusals") or 0) + 1
        leg["attempt"] = int(order["attempt"]) + 1
        leg["retryAt"] = now.timestamp() + CHASE_SECONDS
        if leg["refusals"] >= MAX_REFUSALS:
            leg["retryAt"] = now.timestamp() + STUCK_RETRY_SECONDS
            if not leg.get("stuck"):
                leg["stuck"] = True
                self._event(leg, "Webull keeps refusing the sale: check Webull.", now)

    def _sync_positions(self, busy: list, positions: Mapping, now: datetime, read: set | None = None) -> list:
        """Webull's own count for each contract, shared out over every leg on that contract in that account.
        Returns the legs whose shortfall has shown on CLOSE_CHECKS reads in a row over at least
        CLOSE_SECONDS, with no new fill in between (Webull's position can lag a fill). A close we only
        inferred (no order of his seen) comes back when Webull shows more than all the legs hold, on the
        same 2 reads / 10 s, on a pass with no new fill of ours.
        2026-12-07 (every Entry its own order): several legs can share Webull's one position in a contract.
        While any leg of that contract is unsettled (its fill moved this pass, or its buy is at Webull and was
        not read on this pass: `read` holds the order ids read), no leg of it counts a short or extra read.
        A leg's sale cap is what Webull holds that no other leg is already selling."""
        short, again, ts, groups, moved = [], [], now.timestamp(), {}, set()
        members: dict = {}
        for leg in busy:
            if leg.get("accountId") and _active(leg):
                members.setdefault((leg["account"], leg["symbol"]), []).append(leg)
        for leg in busy:
            if leg["filled"] <= 0 or not leg.get("accountId"):
                continue
            if leg.get("filledSeen") != leg["filled"] or int(leg.get("soldSeen") or 0) != leg["sold"]:
                moved.add(id(leg))
                if leg.get("filledSeen") != leg["filled"] and len(members.get((leg["account"], leg["symbol"]), [])) > 1:
                    leg["fillMovedAt"] = ts       # review 2026-12-07: when a leg sharing a contract last filled
            leg["filledSeen"], leg["soldSeen"] = leg["filled"], leg["sold"]
            rows, known = positions.get(leg["account"], (None, False))
            if rows is None or not known:            # unknown: keep the last known count, decide nothing
                leg["shortChecks"], leg["shortSince"], leg["extraChecks"], leg["extraSince"] = 0, None, 0, None
                continue
            groups.setdefault((leg["account"], leg["symbol"]), []).append(leg)
        for (account, symbol), legs in groups.items():
            rows = [r for r in positions[account][0] if isinstance(r, Mapping) and r.get("symbol") == symbol]
            count = sum(int(r.get("qty") or 0) for r in rows)
            value = sum(_num(r.get("value")) or 0 for r in rows)
            costs = [_num(r.get("cost")) for r in rows if _num(r.get("cost"))]
            # 2026-12-07: the whole contract (bought legs and legs only buying) waits while any leg is unsettled
            group = list({id(l): l for l in legs + members.get((account, symbol), [])}.values())
            hold = len(group) > 1 and any(id(l) in moved or _unsettled(l, read) for l in group)
            for leg in legs:
                if count > 0 and value > 0:          # Webull's market value is in dollars
                    leg["mark"], leg["markTs"] = round(value / (count * 100), 2), ts
                if (leg.get("paid") is None and costs and len(legs) == 1 and not hold
                        and costs[0] <= float(leg.get("limit") or 0) * 1.05):
                    leg["paid"] = round(costs[0], 2)      # no fill price from the order: Webull's cost
                    self._event(leg, f"Using Webull's cost ${leg['paid']:.2f} as the price paid.", now)
                    for sell in leg["sells"]:
                        self._book_sale(leg, sell)
                elif leg.get("paid") is None and costs and len(legs) > 1 and not leg.get("noCostNoted"):
                    leg["noCostNoted"] = True             # Webull's cost blends every leg: never used for one
                    self._event(leg, "No fill price from Webull yet: P&L waits for it.", now)
            again += self._maybe_shown_again(legs, count - sum(_held(l) for l in legs),
                                             hold or any(id(l) in moved for l in legs), now)
            pool, seen_older = count, False
            for leg in legs:
                held = _held(leg)
                mine = max(0, min(held, pool))
                pool -= mine
                # 2026-12-07: the shortfall is still shared oldest first (poolQty, so it lands on the newest
                # legs); the sale cap is what Webull holds that no other leg on the contract is selling
                leg["poolQty"], leg["webullCount"] = mine, count
                leg["webullQty"] = max(0, min(held, count - sum(_selling(o) for o in self._same_contract(leg))))
                if mine > 0:
                    leg["posSeen"] = True
                elif (seen_older and not leg["posSeen"] and not hold and id(leg) not in moved
                      and ts - float(leg.get("fillMovedAt") or 0.0) >= POS_LAG_SECONDS):
                    leg["posSeen"] = True             # review 2026-12-07: seen next to an older seen leg
                seen_older = seen_older or bool(leg["posSeen"])
                if held > mine and leg["posSeen"] and id(leg) not in moved and not hold:
                    leg["shortChecks"] += 1
                    leg["shortSince"] = leg.get("shortSince") or ts
                    if leg["shortChecks"] >= CLOSE_CHECKS and ts - leg["shortSince"] >= CLOSE_SECONDS:
                        short.append(leg)
                else:
                    leg["shortChecks"], leg["shortSince"] = 0, None
        return short, again

    def _maybe_shown_again(self, legs: list, extra: int, moved: bool, now: datetime) -> list:
        """[(leg, count)] to undo once the extra count has shown on 2 reads over 10 s (no new fill of ours)."""
        ts = now.timestamp()
        loose = [l for l in legs if _unproven(l) > 0]
        if extra <= 0 or not loose or moved:
            for leg in legs:
                leg["extraChecks"], leg["extraSince"] = 0, None
            return []
        for leg in loose:
            leg["extraChecks"] = int(leg.get("extraChecks") or 0) + 1
            leg["extraSince"] = leg.get("extraSince") or ts
        if not all(l["extraChecks"] >= CLOSE_CHECKS and ts - l["extraSince"] >= CLOSE_SECONDS for l in loose):
            return []
        out = []
        for leg in loose:
            count = min(extra, _unproven(leg))
            if count > 0:
                out.append((leg, count))
                extra -= count
            leg["extraChecks"], leg["extraSince"] = 0, None
        return out

    def _undo_unless_his(self, leg: dict, count: int, today: list | None, ours: set, now: datetime) -> None:
        """Undo an inferred close, unless he bought that contract himself in Webull after it (then the
        extra contracts are his, not ours). Today's orders not read: decide on a later pass."""
        if today is None:
            return
        since = max((float(c.get("at") or 0) for c in leg.get("outsideCloses") or [] if not c.get("evidence")),
                    default=0.0) - REBUY_SLACK_SECONDS
        for row in today:
            if (isinstance(row, Mapping) and row.get("symbol") == leg["symbol"] and row.get("id") not in ours
                    and str(row.get("side") or "").upper() == "BUY" and int(row.get("filled") or 0) > 0):
                at = _epoch(row.get("filledAt") or row.get("at"))
                if at is None or at >= since:
                    if not leg.get("rebuyNoted"):
                        leg["rebuyNoted"] = True
                        self._event(leg, "Webull shows more of this contract, but you bought them yourself "
                                         "in Webull: they are not managed here.", now)
                    return
        self._shown_again(leg, count, now)

    def _shown_again(self, leg: dict, count: int, now: datetime) -> None:
        """Webull shows contracts we had marked "Closed in Webull" without proof: undo that (latest first).
        A close backed by his own order in Webull is never undone."""
        closes, left = leg.setdefault("outsideCloses", []), count
        for close in reversed(closes):
            if left <= 0:
                break
            if close.get("evidence"):
                continue
            take = min(left, int(close["n"]))
            if close.get("price") and leg["paid"]:
                leg["realized"] -= (close["price"] - leg["paid"]) * take * 100
            close["n"] -= take
            left -= take
        leg["outsideCloses"] = [c for c in closes if int(c["n"]) > 0]
        undone = count - left
        leg["outside"] -= undone
        if not leg["sellAll"]:
            leg["keep"] += undone
        leg["webullClosed"] = False
        if leg.get("reason") == "Closed in Webull":
            leg["reason"] = None
        if leg.get("closeReason") == "Closed in Webull":
            leg["closeReason"] = None
        self._event(leg, f"Webull shows them again: managing {undone} again.", now)

    def _our_ids(self) -> set:
        return {o["id"] for leg in self._legs for o in _orders(leg)}

    def _same_contract(self, leg: Mapping) -> list:
        """2026-12-07: the other active legs on this leg's contract in its account (Webull nets them into one
        position)."""
        return [l for l in self._legs if l is not leg and _active(l) and l["account"] == leg["account"]
                and l.get("symbol") == leg.get("symbol")]

    def _newest_first(self, legs: list) -> list:
        """2026-12-07: newest leg first (opened later; same second: made later), so his own sales in Webull
        close the newest order first, the same leg the oldest-first share left short."""
        made = {id(l): i for i, l in enumerate(self._legs)}
        return sorted(legs, key=lambda l: (_epoch(l.get("openedAt")) or 0.0, made.get(id(l), -1)), reverse=True)

    def _used_outside(self) -> dict:
        """How many contracts of each of his Webull orders already prove an earlier close."""
        used: dict = {}
        for leg in self._legs:
            for close in leg.get("outsideCloses") or []:
                for row in close.get("orders") or []:
                    used[row["id"]] = used.get(row["id"], 0) + int(row["qty"])
        return used

    def _closed_in_webull(self, leg: dict, today: list | None, ours: set, now: datetime) -> None:
        """Record contracts gone from Webull's position. A part is proven (never undone) only by his own
        SELL orders on that contract, filled after this trade opened (when their time can be read), each
        order's filled contracts counting once; the rest is inferred and comes back if Webull shows it."""
        held = _held(leg)
        # 2026-12-07: its oldest-first share of Webull's count (webullQty is now the sale cap); same for one leg
        count = held - int(leg.get("poolQty", leg["webullQty"]) or 0)
        seen = leg.get("shortSince")
        leg["shortChecks"], leg["shortSince"] = 0, None
        if count <= 0:
            return
        # his sale must come after the trade opened and not long before Webull's count first fell
        floors = [f for f in (_epoch(leg.get("openedAt")),
                              float(seen) - CLOSE_SECONDS - REBUY_SLACK_SECONDS if seen else None) if f is not None]
        used, floor, found = self._used_outside(), max(floors) if floors else None, []
        for i, row in enumerate(today or []):
            if (not isinstance(row, Mapping) or row.get("symbol") != leg["symbol"] or not row.get("id")
                    or row.get("id") in ours or str(row.get("side") or "").upper() != "SELL"):
                continue
            price, at = _num(row.get("price")), _epoch(row.get("filledAt") or row.get("at"))
            free = int(row.get("filled") or 0) - used.get(row["id"], 0)
            if not price or free <= 0 or (at is not None and floor is not None and at < floor):
                continue
            found.append((at or 0.0, i, str(row["id"]), free, price))
        orders, left = [], count
        for _at, _i, oid, free, price in sorted(found, reverse=True):     # newest first
            if left <= 0:
                break
            take = min(left, free)
            orders.append({"id": oid, "qty": take, "price": price})
            left -= take
        proven = count - left
        proven_price = round(sum(o["qty"] * o["price"] for o in orders) / proven, 2) if proven else None
        guess_price = leg.get("lastBid") or proven_price
        parts = []
        if proven:
            parts.append({"n": proven, "price": proven_price, "evidence": True, "orders": orders,
                          "at": now.timestamp()})
        if left:
            parts.append({"n": left, "price": guess_price, "evidence": False, "orders": [], "at": now.timestamp()})
        for part in parts:
            if part["price"] and leg["paid"]:
                leg["realized"] += (part["price"] - leg["paid"]) * part["n"] * 100
        leg["outside"] += count
        leg.setdefault("outsideCloses", []).extend(parts)
        shown = proven_price or guess_price
        self._event(leg, f"Closed in Webull: {count} at ${shown:.2f}." if shown else f"Closed in Webull: {count}.", now)
        leg["keep"] = min(leg["keep"], _held(leg))
        if _held(leg) == 0:
            leg["reason"], leg["webullClosed"] = "Closed in Webull", True

    def _quotes(self, legs: list) -> Mapping:
        if not legs:
            return {}
        symbols = list(dict.fromkeys([l["contract"] for l in legs] + [l["ticker"] for l in legs]))
        try:
            doc = self._quotes_fetch(symbols) or {}
        except Exception:  # noqa: BLE001 - no quote: no decision and no chase this pass
            return {}
        quotes = doc.get("quotes") if isinstance(doc, Mapping) else None
        return quotes if isinstance(quotes, Mapping) else {}

    def _check_target(self, leg: dict, stock: float | None, now: datetime) -> None:
        """Review 2026-12-07: his target is judged once, on the first fresh stock price after the fill. Already past
        it (the stock ran through it before Webull filled the buy): taken away with a note, never sold at once (the
        Ticker trader refuses such a move for the same reason). Short of it: armed, and the exit rule sells all once
        the stock gets there. Until then the exit rule is not given it."""
        target = _num(leg.get("targetStock"))
        if target is None or leg.get("targetArmed") or not stock:
            return
        if (stock >= target) if leg["side"] == "CALL" else (stock <= target):
            leg["targetStock"] = None
            self._event(leg, f"Your target {target:.2f} taken away: {leg['ticker']} was already at {stock:.2f} when the "
                             "buy filled, past it. The +100% rule only; drag a new target to set one.", now)
        else:
            leg["targetArmed"] = True

    def _decide(self, leg: dict, quotes: Mapping, now: datetime, can_send: bool, cancels: list, sends: list) -> None:
        quote = quotes.get(leg["contract"])
        bid = _num(quote.get("bid")) if fresh(quote, now) else None
        bid = bid if bid and bid > 0 else None
        if bid:
            leg["lastBid"], leg["bidAt"], leg["lastBidTs"] = bid, now.isoformat(timespec="seconds"), now.timestamp()
        stock_quote = quotes.get(leg["ticker"])
        stock = _num(stock_quote.get("last")) if fresh(stock_quote, now) else None   # no time on it: not used
        if leg["paid"] and leg["keep"] > 0:
            self._check_target(leg, stock, now)

        # the exit rule, on this account's own fill price and count; only on a fresh bid
        if bid and leg["paid"] and leg["keep"] > 0 and not leg["sellAll"]:
            step = runner_exit.step(leg["exit"], bid=bid, entry=leg["paid"], held=leg["keep"], side=leg["side"],
                                    stock=stock, stop_stock=leg["stopStock"], verb="selling",
                                    option_stop=_option_stop(leg, leg["paid"]),
                                    target_stock=_num(leg.get("targetStock")) if leg.get("targetArmed") else None)
            if step:
                self._event(leg, step["text"], now)
                leg.setdefault("exits", []).append(step["kind"])
                if step["qty"] > 0:
                    leg["keep"] = max(0, leg["keep"] - int(step["qty"]))
                    leg["reason"] = leg.get("reason") or "Exit rule"

        ts = now.timestamp()
        held, selling = _held(leg), _selling(leg)
        due = held - leg["keep"] - selling

        # the price a sale goes out at: the fresh bid; a forced sale (Stop / 3:50) with no fresh bid for
        # NO_BID_SECONDS uses the last bid seen, else Webull's own price for the position, else waits
        price = bid
        if bid:
            leg["noBidSince"], leg["waiting"] = None, False
        elif leg["sellAll"] and held > 0:
            since = leg.get("noBidSince")
            if not can_send or _et_day(since) != now.date().isoformat():
                since = None                     # the wait starts again each session
            leg["noBidSince"] = since or (ts if can_send else None)
            if not leg.get("waiting"):
                leg["waiting"] = True
                self._event(leg, f"Waiting for a fresh bid to sell {held}.", now)
            if leg["noBidSince"] and ts - leg["noBidSince"] >= NO_BID_SECONDS:
                price = self._fallback_price(leg, ts)

        buy = leg["buy"]
        buy_over = now.time() >= SELL_OFF_AT          # buys end at 15:50; what is held is kept
        if not _done(buy) and not buy["cancelAsked"] and (due > 0 or leg["sellAll"] or leg["webullClosed"] or buy_over
                                                          or leg.get("replacing")):
            if buy["status"] == "SENDING" and not buy.get("sentAt") and not buy.get("recheck"):
                buy["status"], buy["cancelAsked"] = "CANCELLED", True      # never sent: nothing to ask Webull
            elif buy["status"] != "SENDING" and can_send:
                self._ask_cancel(leg, buy, ts, cancels)
                self._event(leg, "Cancelling the rest of the buy." if leg["filled"] else "Cancelling the buy.", now)
        if not can_send:
            return
        for order in _orders(leg):               # a cancel Webull has not applied 30 s later is asked again
            if (not _done(order) and order["status"] != "SENDING" and order["cancelAsked"]
                    and ts - float(order.get("cancelAskedAt") or ts) >= CHASE_SECONDS):
                self._ask_cancel(leg, order, ts, cancels)
                if not order.get("reasked"):
                    order["reasked"] = True
                    self._event(leg, "Webull has not cancelled it yet: asking again.", now)
        # Webull's own count caps a sale only once Webull has shown this contract (posSeen). Before that a 0 means the
        # position was not read as this contract (12-02: every sale was dropped that way), not that Webull holds none:
        # the app's own count is used and a real "none" comes back as Webull's refusal.
        cap = leg["webullQty"] if leg["webullQty"] is not None and leg.get("posSeen") else held
        others = self._same_contract(leg)
        if others and leg["webullQty"] is not None and leg.get("posSeen") and leg.get("webullCount") is not None:
            # 2026-12-07: another leg on this contract may have sent a sale earlier in this same pass
            cap = max(0, min(cap, int(leg["webullCount"]) - sum(_selling(o) for o in others)))
        for order in leg["sells"]:
            if _done(order) or order["status"] == "SENDING" or order["cancelAsked"]:
                continue
            if leg["webullClosed"] and held == 0:
                self._ask_cancel(leg, order, ts, cancels)
            elif selling > held:                 # only after "Closed in Webull" was confirmed
                self._ask_cancel(leg, order, ts, cancels)
                self._event(leg, "Webull holds fewer than the open sell: sending it again, smaller.", now)
            elif price and order.get("sentAt") and ts - order["sentAt"] >= CHASE_SECONDS:
                self._ask_cancel(leg, order, ts, cancels)
                self._event(leg, f"Sell not filled in {int(CHASE_SECONDS)} s: cancelling it to re-price.", now)
        if due <= 0 or not price or (leg.get("stuck") and not leg["sellAll"]) or ts < float(leg.get("retryAt") or 0):
            return
        qty = min(due, cap - selling)        # never more than Webull holds, nor than is not already selling
        short = (cap, held) if due > max(0, qty) and cap < held else None
        if short and leg.get("heldBack") != list(short):
            self._event(leg, f"Not sent: Webull shows {cap} of the {held} the app holds. Selling what Webull shows.", now)
        leg["heldBack"] = list(short) if short else None     # said once per count, never a silent skip
        if qty <= 0:
            return
        attempt = int(leg["attempt"])
        order = _order("SELL", qty, sell_price(price, attempt),
                       client_order_id(leg["entryId"], leg["account"], "SELL", len(leg["sells"]) + 1), attempt)
        order["day"] = now.date().isoformat()
        leg["sells"].append(order)
        sends.append((leg, order))

    @staticmethod
    def _fallback_price(leg: Mapping, ts: float) -> float | None:
        """A forced sale's price with no fresh bid: a last bid under a minute old; else Webull's own price for
        the position when recent and believable (1/100 to 10 times what was paid); else an older last bid;
        else none (keep waiting)."""
        bid, bid_ts = leg.get("lastBid"), float(leg.get("lastBidTs") or 0)
        if _et_day(bid_ts) != _et_day(ts):
            bid = None                           # a bid from an earlier day is not a price
        if bid and ts - bid_ts <= PRICE_FRESH_SECONDS:
            return bid
        mark, paid = leg.get("mark"), leg.get("paid")
        if (mark and paid and paid / 100 <= mark <= paid * 10
                and ts - float(leg.get("markTs") or 0) <= PRICE_FRESH_SECONDS):
            return mark
        return bid or None

    def _ask_cancel(self, leg: dict, order: dict, ts: float, cancels: list) -> None:
        order["cancelAsked"], order["cancelAskedAt"] = True, ts
        cancels.append((leg, order))

    def _derive(self, leg: dict, now: datetime | None = None) -> None:
        held = _held(leg)
        leg["held"] = held
        buy_open = not _done(leg["buy"])
        sells_open = any(not _done(o) for o in leg["sells"])
        if held > 0:
            status = "selling" if sells_open or held > leg["keep"] else "open"
        elif buy_open:
            status = "buying"
        elif sells_open:
            status = "selling"
        else:
            status = "closed" if leg["filled"] > 0 else "cancelled"
        leg["status"] = status
        if leg["paid"] and (leg["sold"] or leg["outside"]):
            leg["pl"] = round(leg["realized"], 2)
        if status in ("closed", "cancelled") and not leg.get("closeReason"):
            leg["closeReason"] = (leg.get("reason") or (leg.get("replaced") if status == "cancelled" else None)
                                  or ("Sold" if status == "closed" else "Not filled"))
        if status in ("closed", "cancelled") and not leg.get("endedOn"):
            ended = (now or self._clock()).astimezone(ET)
            leg["endedOn"] = ended.date().isoformat()
            leg["endedAt"] = ended.isoformat(timespec="seconds")

    # ---- the screen -----------------------------------------------------------------------------
    def _blank_card(self, key: str, name: str) -> dict:
        aid = (self._ids or {}).get(key)
        return {"key": key, "name": name, "idTail": aid[-4:] if aid else None, "value": None, "cash": None,
                "buyingPower": None, "dayPl": None, "openPl": None, "positions": [], "openOrders": [],
                "todayOrders": [], "error": None, "asOf": None}

    def _card_view(self, key: str, name: str, ours: set) -> dict:
        card = copy.deepcopy(self._cards.get(key) or self._blank_card(key, name))
        mine = {l["symbol"] for l in self._legs if l["account"] == key and (_active(l) or _held(l) > 0)}
        for group in ("openOrders", "todayOrders"):
            for row in card[group]:
                row["ours"] = row.get("id") in ours
                if not row["ours"]:
                    row["label"] = "Placed in Webull"
        for row in card["positions"]:
            row["ours"] = row.get("symbol") in mine
            if not row["ours"]:
                row["label"] = "Placed in Webull"
        return card

    def view(self, sims: dict | None = None) -> dict:
        """Both practice accounts in full, this app's Webull trades (legs) and what is still unsold after 15:58.
        Reads nothing from Webull: it marks the page as open, so the loop keeps the cards fresh."""
        keys_set, mode = self.keys_set(), self.mode()
        now = self._clock().astimezone(ET)
        with self._lock:
            self._viewed_at = now.timestamp()
            ours = self._our_ids()
            today = now.date().isoformat()
            legs = []
            for leg in self._legs:
                if not (_active(leg) or today in (leg.get("day"), leg.get("endedOn"))):
                    continue
                row = copy.deepcopy(leg)
                row["trailStop"] = runner_exit.trail_stop(leg["exit"], leg["paid"]) if leg["paid"] else None
                row["levels"], row["outcome"] = leg_levels(leg), leg_outcome(leg)
                row["sim"] = (sims or {}).get(leg["entryId"])
                legs.append(row)
            # Finished trades of the last KEEP_DAYS, short rows, newest first: the page's journal and ticker tiles.
            done = [leg for leg in self._legs if not _active(leg)]
            done.sort(key=lambda l: (str(l.get("endedAt") or l.get("endedOn") or l.get("day") or ""),
                                     str(l.get("openedAt") or "")), reverse=True)
            history = [{**{k: copy.deepcopy(leg.get(k)) for k in HISTORY_FIELDS},
                        "buyMessage": (leg.get("buy") or {}).get("message"),
                        "levels": leg_levels(leg), "outcome": leg_outcome(leg)} for leg in done[:HISTORY_MAX]]
            late = now.time() >= ALERT_AT
            unsold = [{"entryId": l["entryId"], "account": l["account"], "name": l["name"], "ticker": l["ticker"],
                       "contract": l["contract"], "held": _held(l), "text": _unsold_text(l),
                       "stuck": bool(l.get("stuck"))}
                      for l in self._legs if _active(l) and ((_held(l) > 0 and ((late and _expiry_due(l, today))
                                                                                 or l.get("stuck")))
                                                             or (late and _unconfirmed_leg(l)))]
            return {"mode": mode, "keysSet": keys_set,
                    "asOf": datetime.fromtimestamp(self._refreshed_at, ET).isoformat(timespec="seconds")
                    if self._refreshed_at else None,
                    "accounts": [self._card_view(key, name, ours) for key, _cls, name in ACCOUNTS],
                    "legs": legs, "history": history, "journal": self._journal_view(today), "unsold": unsold,
                    "journalReview": self._review_view(today),
                    "error": NO_KEYS if not keys_set else self._error}


_ENGINES: list[WebullPaper] = []


def start(directory: Path, *, run: bool = True, **kw: Any) -> WebullPaper:
    """Start the one engine and its loop thread (momx_worker). Idempotent. The Webull client is built on
    that thread, never in a route. run=False makes the engine without its thread (tests)."""
    if not _ENGINES:
        engine = WebullPaper(Path(directory), **kw)
        _ENGINES.append(engine)
        if not run:
            return engine

        def loop() -> None:
            while True:
                time.sleep(engine.pause())
                try:
                    engine.work()
                except Exception:  # noqa: BLE001 - the loop never dies
                    log.warning("webull practice: a pass failed", exc_info=True)

        threading.Thread(target=loop, name="momx-webull-paper", daemon=True).start()
    return _ENGINES[0]


def current() -> WebullPaper | None:
    return _ENGINES[0] if _ENGINES else None
