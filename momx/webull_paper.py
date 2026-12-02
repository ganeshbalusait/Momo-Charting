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

import hashlib
import logging
import os
from pathlib import Path
from typing import Any, Callable, Mapping

SANDBOX_HOST = "api.sandbox.webull.com"
KEY_NAME, SECRET_NAME = "WEBULL_PAPER_APP_KEY", "WEBULL_PAPER_APP_SECRET"
# (our key, Webull's account_class, what the screen calls it) for the two practice accounts he asked for.
ACCOUNTS = (("cash", "INDIVIDUAL_CASH", "Cash"), ("margin", "INDIVIDUAL_MARGIN", "Margin"))
PAGE_SIZE = 100             # orders asked for per page
MAX_PAGES = 10              # never page forever on a reply we do not understand
REFUSED = 417               # Webull's HTTP status for an order refused at submit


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
    """The contract a reply row is about: its own OCC parts, else its first leg's, else the plain symbol."""
    legs = row.get("legs")
    leg = legs[0] if isinstance(legs, list) and legs and isinstance(legs[0], Mapping) else {}
    instrument = row.get("instrument") if isinstance(row.get("instrument"), Mapping) else {}
    for part in (row, leg):
        built = _occ(_first(part, "symbol", "underlying_symbol") or _first(row, "symbol", "underlying_symbol"),
                     _first(part, "option_expire_date", "expiry"), _first(part, "option_type"),
                     _first(part, "strike_price", "strike"))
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
    """Account balance -> {value, cash, buyingPower, dayPl, openPl} (keys checked on the sandbox, 2026-12-01)."""
    row = doc if isinstance(doc, Mapping) else {}
    assets = row.get("account_currency_assets")
    first = assets[0] if isinstance(assets, list) and assets and isinstance(assets[0], Mapping) else {}
    return {"value": _num(row.get("total_net_liquidation_value")),
            "cash": _num(row.get("total_cash_balance")),
            "buyingPower": _num(_first(first, "option_buying_power", "buying_power")),
            "dayPl": _num(row.get("total_day_profit_loss")),
            "openPl": _num(row.get("total_unrealized_profit_loss"))}


def read_positions(doc: Any) -> list[dict]:
    """Positions -> [{symbol, qty, cost, value, pl}]; rows without a symbol and a quantity are skipped."""
    out = []
    for row in _rows(doc):
        if not isinstance(row, Mapping):
            continue
        symbol, qty = _row_symbol(row), _int(_first(row, "quantity", "qty", "position"))
        if not symbol or qty is None:
            continue
        out.append({"symbol": symbol, "qty": qty,
                    "cost": _num(_first(row, "cost_price", "avg_cost", "average_price", "cost")),
                    "value": _num(_first(row, "market_value", "value")),
                    "pl": _num(_first(row, "unrealized_profit_loss", "unrealized_pl", "profit_loss"))})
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
            "at": _first(row, "place_time", "create_time", "filled_time", "update_time")}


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


class SandboxClient:
    """Webull's official SDK, pinned to the sandbox host. Every method returns plain data or raises
    WebullError. `raw` keeps the last raw reply of each kind (for samples.json; see sample_of)."""

    def __init__(self, key: str, secret: str, *, token_dir: str | None = None) -> None:
        from webull.core.client import ApiClient
        from webull.trade.trade_client import TradeClient
        api = ApiClient(key, secret, "us")
        api.add_endpoint("us", SANDBOX_HOST)
        if token_dir:
            api.set_token_dir(str(token_dir))      # else the SDK may write conf/token.txt in the current folder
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

    def open_orders(self, account_id: str) -> list[dict]:
        rows = self._pages("openOrders", lambda last: self._trade.order_v3.get_order_open(
            account_id, page_size=PAGE_SIZE, last_client_order_id=last))
        return [read_order(r) for r in rows if isinstance(r, Mapping)]

    def today_orders(self, account_id: str, day: str) -> list[dict]:
        """Every order of that day (yyyy-MM-dd), open or done."""
        rows = self._pages("todayOrders", lambda last: self._trade.order_v3.get_order_history(
            account_id, page_size=PAGE_SIZE, start_date=day, end_date=day, last_client_order_id=last))
        return [read_order(r) for r in rows if isinstance(r, Mapping)]

    def place(self, account_id: str, order: dict) -> dict:
        doc = self._call("place", lambda: self._trade.order_v3.place_order(account_id, [order]))
        return doc if isinstance(doc, dict) else {"reply": doc}

    def detail(self, account_id: str, order_id: str) -> dict:
        return read_order(self._call("detail", lambda: self._trade.order_v3.get_order_detail(account_id, order_id)))

    def cancel(self, account_id: str, order_id: str) -> dict:
        doc = self._call("cancel", lambda: self._trade.order_v3.cancel_order(account_id, order_id))
        return doc if isinstance(doc, dict) else {"reply": doc}


# The engine (WebullPaper, start, current) is built on top of this client in the next step.
