"""Webull P&L journal (2026-12-02, his "I want journal like Webull").

Built from Webull's own filled orders of one practice account, so it holds every trade: the ones the chart
Entry sent and the ones he placed in Webull himself. Buys and sells of one contract are matched first in,
first out; Webull's fees come off; an option still bought after its expiry day (and no longer held) is a
full loss on that day, as Webull books it. Checked against his GOOGL 287.5 call of 2026-11-30: +$629.70,
the same as Webull's P&L page. Pure: no network, no files."""
from __future__ import annotations

import re
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any, Iterable, Mapping
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")
_OCC = re.compile(r"^([A-Z.]{1,6})(\d{6})([CP])(\d{8})$")


def _num(value: Any) -> float | None:
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if out == out else None


def _cents(value: float) -> float:
    return round(value + 0.0, 2) + 0.0          # + 0.0 turns -0.0 into 0.0


def fees_of(raw: Any) -> float:
    """Webull's fees on one raw order reply: every `fees[].actual_value` plus a commission, if any."""
    top = raw if isinstance(raw, Mapping) else {}
    nested = top.get("orders")
    inner = nested[0] if isinstance(nested, list) and nested and isinstance(nested[0], Mapping) else {}
    total = 0.0
    for part in (top, inner):
        for fee in part.get("fees") or []:
            if isinstance(fee, Mapping):
                total += _num(fee.get("actual_value")) or 0.0
        commission = part.get("commission")
        if isinstance(commission, Mapping):
            total += _num(commission.get("actual_value")) or 0.0
        elif commission is not None:
            total += _num(commission) or 0.0
    return _cents(total)


def contract_parts(symbol: str) -> dict:
    """OCC "GOOGL261130C00287500" -> ticker, kind CALL/PUT, strike, expiry; a plain symbol is a stock."""
    m = _OCC.match(str(symbol or ""))
    if not m:
        return {"ticker": str(symbol or ""), "kind": "STOCK", "strike": None, "expiry": None, "multiplier": 1}
    root, ymd, cp, strike = m.groups()
    return {"ticker": root, "kind": "CALL" if cp == "C" else "PUT", "strike": int(strike) / 1000,
            "expiry": f"20{ymd[:2]}-{ymd[2:4]}-{ymd[4:]}", "multiplier": 100}


def _when(value: Any) -> datetime | None:
    """Webull's time: epoch ms (string or number) or an ISO time."""
    num = _num(value)
    if num is not None and num > 1e11:
        return datetime.fromtimestamp(num / 1000, timezone.utc).astimezone(ET)
    try:
        out = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return (out if out.tzinfo else out.replace(tzinfo=ET)).astimezone(ET)


def _fills(orders: Iterable[Any]) -> list[dict]:
    seen, out = set(), []
    for row in orders:
        if not isinstance(row, Mapping):
            continue
        qty, price = int(_num(row.get("filled")) or 0), _num(row.get("price"))
        side = str(row.get("side") or "").upper()
        at = _when(row.get("filledAt") or row.get("at"))
        if qty <= 0 or not price or side not in ("BUY", "SELL") or at is None or not row.get("symbol"):
            continue
        key = row.get("id") or (row.get("symbol"), side, qty, price, at.isoformat())
        if key in seen:
            continue
        seen.add(key)
        out.append({"symbol": str(row["symbol"]), "side": side, "qty": qty, "price": price, "at": at,
                    "fees": _num(row.get("fees")) or 0.0, "id": str(row.get("id") or "")})
    out.sort(key=lambda f: (f["at"], 0 if f["side"] == "BUY" else 1))
    return out


def journal(orders: Iterable[Any], *, today: str, held: Iterable[str] = ()) -> dict:
    """One account's orders (read_order rows plus "fees") -> {days, trades, open, unmatched}.

    days: oldest first, only days with realized P&L: {day, pl, fees, byTicker, byClass (options/stocks)}.
    trades: finished round trips (bought, then flat again), newest first: {contract, ticker, kind, strike,
      expiry, qty, paid (average buy), sold (average sell; 0 when it expired), pl, pct, fees, openedAt,
      closedAt, day (the day it ended), how ("Sold" / "Expired")}.
    open: what is still held by Webull's orders: {contract, ticker, kind, strike, expiry, qty, paid, openedAt}.
    unmatched: sells with no buy on record (left out, never guessed)."""
    held_set = {str(s) for s in held}
    days: dict[str, dict] = {}
    trades: list[dict] = []
    unmatched = 0
    books: dict[str, dict] = {}

    def book(day: str, ticker: str, kind: str, pl: float, fees: float) -> None:
        d = days.setdefault(day, {"day": day, "pl": 0.0, "fees": 0.0, "byTicker": defaultdict(float),
                                  "byClass": defaultdict(float)})
        d["pl"] += pl
        d["fees"] += fees
        d["byTicker"][ticker] += pl
        d["byClass"]["stocks" if kind == "STOCK" else "options"] += pl

    def finish(symbol: str, b: dict, day: str, closed_at: datetime | None, how: str) -> None:
        parts = contract_parts(symbol)
        paid, sold_qty = b["cost"] / (b["qty"] * parts["multiplier"]), b["soldQty"]
        trade = {"contract": symbol, "ticker": parts["ticker"], "kind": parts["kind"], "strike": parts["strike"],
                 "expiry": parts["expiry"], "qty": b["qty"], "paid": _cents(paid),
                 "sold": _cents(b["proceeds"] / (sold_qty * parts["multiplier"])) if sold_qty else 0,
                 "pl": _cents(b["pl"]), "pct": round(b["pl"] / b["cost"] * 100, 1) if b["cost"] else None,
                 "fees": _cents(b["fees"]), "openedAt": b["openedAt"].isoformat(timespec="seconds"),
                 "closedAt": closed_at.isoformat(timespec="seconds") if closed_at else None, "day": day, "how": how,
                 # the Webull orders it was built from (2026-12-03: joined to the app's own trade and how it ended)
                 "orderIds": list(dict.fromkeys(i for i in b["ids"] if i))}
        trades.append(trade)

    for fill in _fills(orders):
        symbol, parts = fill["symbol"], contract_parts(fill["symbol"])
        mult = parts["multiplier"]
        b = books.get(symbol)
        if fill["side"] == "BUY":
            if b is None:
                b = books[symbol] = {"lots": [], "qty": 0, "cost": 0.0, "proceeds": 0.0, "soldQty": 0, "pl": 0.0,
                                     "fees": 0.0, "openedAt": fill["at"], "ids": []}
            b["lots"].append([fill["qty"], fill["price"], fill["fees"] / fill["qty"]])
            b["ids"].append(fill["id"])
            b["qty"] += fill["qty"]
            b["cost"] += fill["qty"] * fill["price"] * mult
            continue
        if b is None or not b["lots"]:
            unmatched += 1
            continue
        left, pl, fees = fill["qty"], -fill["fees"], fill["fees"]
        while left and b["lots"]:
            lot = b["lots"][0]
            take = min(left, lot[0])
            pl += take * (fill["price"] - lot[1]) * mult - take * lot[2]
            fees += take * lot[2]
            lot[0] -= take
            left -= take
            if not lot[0]:
                b["lots"].pop(0)
        sold = fill["qty"] - left
        b["ids"].append(fill["id"])
        if left:
            unmatched += 1                          # sold more than the orders show bought: the rest is left out
        day = fill["at"].date().isoformat()
        b["proceeds"] += sold * fill["price"] * mult
        b["soldQty"] += sold
        b["pl"] += pl
        b["fees"] += fees
        book(day, parts["ticker"], parts["kind"], pl, fees)
        if not b["lots"]:
            finish(symbol, b, day, fill["at"], "Sold")
            del books[symbol]

    still_open = []
    for symbol, b in books.items():
        parts = contract_parts(symbol)
        mult = parts["multiplier"]
        if parts["expiry"] and parts["expiry"] < today and symbol not in held_set:
            pl = -sum(q * (price * mult + fee) for q, price, fee in b["lots"])
            fees = sum(q * fee for q, _price, fee in b["lots"])
            b["pl"] += pl
            b["fees"] += fees
            book(parts["expiry"], parts["ticker"], parts["kind"], pl, fees)
            finish(symbol, b, parts["expiry"], None, "Expired")
            continue
        qty = sum(q for q, _p, _f in b["lots"])
        cost = sum(q * price for q, price, _f in b["lots"])
        still_open.append({"contract": symbol, "ticker": parts["ticker"], "kind": parts["kind"], "strike": parts["strike"],
                           "expiry": parts["expiry"], "qty": qty, "paid": _cents(cost / qty) if qty else None,
                           "openedAt": b["openedAt"].isoformat(timespec="seconds")})

    out_days = []
    for day in sorted(days):
        d = days[day]
        out_days.append({"day": day, "pl": _cents(d["pl"]), "fees": _cents(d["fees"]),
                         "byTicker": {k: _cents(v) for k, v in sorted(d["byTicker"].items())},
                         "byClass": {k: _cents(v) for k, v in sorted(d["byClass"].items())}})
    trades.sort(key=lambda t: (t["day"], t["closedAt"] or "", t["openedAt"]), reverse=True)
    still_open.sort(key=lambda o: o["openedAt"], reverse=True)
    return {"days": out_days, "trades": trades, "open": still_open, "unmatched": unmatched}
