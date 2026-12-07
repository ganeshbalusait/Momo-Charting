"""Ticker trader (2026-11-13): he types a ticker, picks Call or Put, and the app
trades it by the chart's plan in ONE SIMULATED account shared by every ticker.

One account (2026-11-16, his "why each trade 2k ?" and "2k account reset but it will
reduce amount so I know how my account size in real loss or profit"): every ticker
spends from the same cash. A buy takes its cost out of the cash, a sale puts the
proceeds back, so the account reads like a real one. Only the starting size is
stored; cash = start + every trade's profit or loss - what the open trades cost.
Reset starts the whole account fresh at a size he picks.

His words (2026-11-12): "I will type the ticker and you trade start with 10k
fresh account entry and target and exit you have to pick it from charts" and
"I have to choose tickers and call or puts, default call".

SIMULATED ONLY. Nothing in this module can place an order: it has no broker
client and imports none. It only READS quotes through the same read path the
paper bots use (one batched call per tick for every run) and the option chain
the app last saved. Buys are scored at the option's ASK, sells at its BID (a real
$0.00 bid counts), only from a quote whose OWN time (quoteAt) is no older than
QUOTE_SECONDS and not before today's 9:30 open; otherwise it waits and says so.
The quote call runs outside the lock, so the page and the Stop button never wait on it.

The numbers are the chart's own (momx/chart_plan.py, the tested port of the
chart's Project ROI card): the contract the chart would pick for that side, the
stop where the option is down 50%, and T1 / T2 / T3.

    size     3 contracts, fewer when 3 would cost more than 10% of the account;
             when 10% is too small for even one, ONE contract is still bought as
             long as the account can pay for it (2026-11-16: LLY at $440 a contract
             was skipped on his $2,000 account, "Bot is not taking trade properly")
    stop     the stock trades through the stop -> everything is sold
    option   the option's own BID is down 50% from the price paid -> everything is sold
    stop     (2026-11-24: the stock stop is a delta/gamma guess with no time decay and no
             spread in it; NVDA sold at -63% and AVGO at -92% while it waited for the
             stock). Checked on the bid it can really be sold at, at every quote check, and
             it sells only when the bid is at or under the stop on OPTION_STOP_CHECKS checks
             in a row, so one bad quote on a thin option cannot sell the trade (the paper
             bots' own stop rule: two checks in a row).
             With no live bid for DEAD_QUOTE_SECONDS the screen says so: it cannot be checked.
    no buy   a contract whose bid is ALREADY at or under that option stop when it would be
             bought (a spread that wide, or a $0.00 bid) is not bought: the option stop
             would sell it at a loss with no price move at all.
    targets  one contract at each (2 contracts: T1 and T2; 1 contract: T2);
             the stop moves to break-even after T1 and to T1 after T2
    hold     (2026-12-03 Ganesh: "Don't sell off 3:50 pm. It should be 1. Target hit 2. Stop loss
             3. Option expires") nothing is sold at 15:50: an open trade is held overnight and the
             targets and stops are checked again from the 9:30 open. Only on the contract's own
             expiry day is what is left sold at 15:50 (Webull would turn an in-the-money option
             left at the close into 100 shares a contract, which the account cannot carry).
    expiry   a contract past its expiry with no quote is closed at $0.00
             ("Expired worthless"), or at its intrinsic value when in the money
    re-entry never by itself: "Trade again" starts the next one
"""
from __future__ import annotations

import json
import math
import os
import re
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Mapping
from zoneinfo import ZoneInfo

from momx import chart_plan, runner_exit, ticker_journal

ET = ZoneInfo("America/New_York")
START_BALANCE = 10_000.0
#: The account sizes he may pick (2026-11-13: "10k, 5k, 2k or 100K", "What ever I want").
MIN_SIZE = 500.0
MAX_SIZE = 1_000_000.0
CONTRACTS = 3
#: The most one trade may cost, as a share of the account's balance.
MAX_TRADE_SHARE = 0.10
#: The most tickers buying or holding at once. Finished and stopped tickers keep their history and do not count
#: (2026-12-02: all 10 slots held finished trades, so his chart Entry popup refused a new NVDA Put).
#: 1,000 since 2026-12-02 (10, then 25 for "I want more", then "Raise the limit to 1000"); each trade is still at
#: most 10% of the account and never more than the cash left, so the cash, not this number, limits what is bought.
MAX_RUNS = 1000
#: 2026-12-07 every chart Entry is its own order (his "Same as Webull"): each Entry is its own run ("slot") of the
#: ticker+side group, NVDA-CALL, NVDA-CALL-2, ... At most this many orders buying or holding on one ticker and side
#: (guards a stuck button or a loop; MAX_RUNS still counts every order).
MAX_ENTRIES_PER_SIDE = 20
#: A chart Entry's clientKey (one per tap) answers a repeat of the same tap with the same run for this long, never a
#: second order; at most CLIENT_KEYS kept.
CLIENT_KEY_SECONDS = 120.0
CLIENT_KEYS = 200
CLIENT_KEY_MAX = 40
#: Symbols per price call. The price server reads at most 400 per call (api_server /api/option-quotes); with up to
#: MAX_RUNS tickers (two symbols each) the symbols go in batches, up to QUOTE_WORKERS read side by side. Batches are
#: kept as large as the server allows so a full trader makes few calls (the data feed's request limit is shared).
QUOTE_BATCH = 380
QUOTE_WORKERS = 4


def full_text() -> str:
    return f"The Ticker trader runs at most {MAX_RUNS:,} tickers at once. Stop one to add another."
#: A quote whose OWN time (quoteAt, the exchange's) is older than this is never used for a
#: fill, the stop or a target. 60 s, not 15: outside the busiest names an option's quote
#: changes less often than every 15 s.
QUOTE_SECONDS = 60.0
#: The quote REPLY itself (its asOf) must be this recent.
REPLY_SECONDS = 15.0
#: The quote call's own timeout: it runs outside the lock, and a slow server costs one tick.
FETCH_SECONDS = 5.0
NO_TIMES_NOTE = "Waiting for quote times (restart needed)"
TICK_SECONDS = 10.0
#: The option stop: everything is sold when the option's bid is down this share of the price paid.
OPTION_STOP_SHARE = chart_plan.STOP_LOSS_SHARE
#: The bid must be at or under the option stop on this many quote checks in a row before it sells, so one bad
#: quote on a thin option cannot stop a trade out (the paper bots' own stop rule: two checks, 20 s, in a row).
OPTION_STOP_CHECKS = 2
#: An open trade with no usable bid for this long has a dead quote: neither stop can sell and the
#: option stop cannot even be checked, so the note says it plainly instead of "In a trade".
DEAD_QUOTE_SECONDS = 120.0
OPEN_MINUTE = 9 * 60 + 30
CLOSE_OUT_MINUTE = 15 * 60 + 50
END_MINUTE = 16 * 60
STATE_FILE = "state.json"
TICKER_RE = re.compile(r"^[A-Z.]{1,6}$")
CLOSED_NOTE = "Market closed: buys at the 9:30 open"
HELD_NOTE = "Market closed: held overnight. The target and stops are checked again from 9:30."
EXPIRY_SALE = "Expiry day, 3:50 PM"
#: Chart Entry runs (2026-12-01): his contract count, and the rest of an OCC symbol after the ticker.
MIN_CHART_QTY, MAX_CHART_QTY = 1, 20
OCC_RE = re.compile(r"^\s*\d{6}([CP])\d{8}$")
BUSY_TEXT = "Already in the Ticker trader, stop it first."
#: Webull practice is off in this process but the pending Entry went to it: its buy cannot be cancelled from here.
NO_WEBULL_REPLACE_TEXT = "Your pending Entry went to Webull practice, which is not running: stop it first."
WINDOW_TEXT = "Trades are taken 9:30 to 3:50 PM ET."


def holding_text(ticker: str, side: str) -> str:
    """The refusal when the ticker and side hold a trade. 2026-12-07: a chart Entry is never refused with it any more
    (every Entry is its own order); kept for an older box and for tests."""
    return f"Already holding {ticker} {str(side).title()} in the Ticker trader: stop it first."


def slot_id(group: str, n: int) -> str:
    """2026-12-07: the run id of order `n` in a ticker+side group: the first keeps the group's own id (NVDA-CALL), so
    every older run, journal scope and Webull entryId stays valid; then NVDA-CALL-2, NVDA-CALL-3, ..."""
    return group if n == 1 else f"{group}-{n}"


def side_cap_text(ticker: str, side: str) -> str:
    return f"{ticker} {str(side).title()} already has {MAX_ENTRIES_PER_SIDE} orders running. Stop one first."


def clean_client_key(value: Any) -> str:
    """A chart Entry tap's own key (2026-12-07), or "" when none was sent."""
    if value is None or value == "":
        return ""
    key = str(value).strip() if isinstance(value, str) else ""
    if not key or len(key) > CLIENT_KEY_MAX:
        raise TraderError(400, "The Entry's tap key is not valid.")
    return key


def _what(run: Mapping | None, key: str) -> str:
    """ "NVDA Call" for a move's texts: the run's own ticker and side (2026-12-07: "NVDA-CALL-2".rpartition gives
    NVDA-CALL). With no run, the old id-shaped guess for a plain group id, else "that ticker"."""
    if run is not None and run.get("ticker") and run.get("side") in ("CALL", "PUT"):
        return f"{run['ticker']} {str(run['side']).title()}"
    ticker, _, side = key.rpartition("-")
    return f"{ticker} {side.title()}" if ticker and side in ("CALL", "PUT") else "that ticker"


def cancelling_text(limit: Any) -> str:
    """Review 2026-12-07: the pending Entry's buy is already at Webull, where it can fill at any moment. It is being
    cancelled first; the new Entry goes in only once Webull settles it (never two buys on one ticker and side)."""
    price = _num(limit)
    was = f"${price:.2f} " if price else ""
    return (f"Cancelling your pending {was}buy at Webull first, so it cannot fill twice. "
            f"Tap Trade again in a few seconds. If it fills first, it is kept and followed.")


def _contract_words(chart: Mapping, side: str) -> str:
    """ "667.5 Call 2026-12-07": a chart Entry's contract as a trader says it."""
    strike = _num(chart.get("strike"))
    if not strike:
        return str(chart.get("contract") or "").strip()
    return f"{strike:g} {str(side).title()} {chart.get('expiry') or ''}".strip()


class TraderError(Exception):
    """A request this trader refuses, with the HTTP status to answer it with."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status, self.message = status, message


def _num(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None


def _pos(value: Any) -> float | None:
    out = _num(value)
    return out if out is not None and out > 0 else None


def _open_epoch(now: datetime) -> float:
    return now.replace(hour=OPEN_MINUTE // 60, minute=OPEN_MINUTE % 60, second=0, microsecond=0).timestamp()


def fresh(quote: Any, now: datetime) -> bool:
    """This quote is today's and live: it carries its own time (quoteAt, epoch
    seconds), that time is not before today's 9:30 ET open and it is no older than
    QUOTE_SECONDS. A reply stamped "now" around yesterday's closing quote is not fresh."""
    if not isinstance(quote, Mapping):
        return False
    at = _num(quote.get("quoteAt"))
    if at is None or at <= 0:
        return False
    return at >= _open_epoch(now) and -120 <= now.timestamp() - at <= QUOTE_SECONDS


def _stock_fresh(quote: Any, now: datetime) -> bool:
    """The stock's quote passes the same check when it carries a time; one the
    server could put no time on is taken as it is (the reply itself is recent)."""
    if not isinstance(quote, Mapping):
        return False
    return fresh(quote, now) if quote.get("quoteAt") is not None else True


def _live_ask(quote: Any, now: datetime) -> float | None:
    return _pos(quote.get("ask")) if fresh(quote, now) else None


def _live_bid(quote: Any, now: datetime) -> float | None:
    """The bid to sell at: any number from 0.00 up, on a fresh quote with a live ask.
    None = no usable quote. Test the answer with "is None": $0.00 is a real bid."""
    if not fresh(quote, now) or not _pos(quote.get("ask")):
        return None
    bid = _num(quote.get("bid"))
    return bid if bid is not None and bid >= 0 else None


def _waiting(quote: Any, now: datetime, what: str, selling: bool = False) -> str:
    """Why there is no usable quote on `what`, in his words. `selling` = a price to sell at is wanted:
    a fresh quote with one side missing names the side that IS missing (no buyer / no seller).
    With no quote at all the engine cannot know why, so it claims no reason: today's quote route
    (api_server.option_quotes) leaves a contract out of its reply when either side is missing."""
    if isinstance(quote, Mapping) and not fresh(quote, now):
        at = _num(quote.get("quoteAt"))
        if at is None or at < _open_epoch(now):
            return f"Waiting for today's first quote on {what}"
    elif selling and isinstance(quote, Mapping):
        bid = _num(quote.get("bid"))
        has_bid, has_ask = bid is not None and bid >= 0, bool(_pos(quote.get("ask")))
        if has_ask and not has_bid:
            return f"No buyer is bidding on {what} right now: waiting for a bid"
        if has_bid and not has_ask:
            return f"No seller is asking a price on {what} right now: waiting for a full quote"
        return f"No price on {what} right now: waiting for one"
    return f"Waiting for a fresh quote on {what} (no quote under {QUOTE_SECONDS:.0f} s old)"


def option_stop(trade: Mapping) -> float | None:
    """The option price at or under which the option stop sells: the highest whole cent that is
    down OPTION_STOP_SHARE or more from the price paid ($0.70 paid -> $0.35, $0.65 -> $0.32).
    Worked out from the entry for a trade bought before this stop existed."""
    saved = _num(trade.get("stopOption"))
    if saved is not None and saved >= 0:
        return saved
    entry = _pos(trade.get("entry"))
    return math.floor(entry * (1 - OPTION_STOP_SHARE) * 100 + 1e-6) / 100 if entry else None


def entry_refusal(what: str, bid: float, ask: float) -> str | None:
    """Why this contract is not bought at `ask`, or None when it may be: its bid is already at or under the
    option stop for that buy, so the trade would be sold at a loss with no price move at all."""
    paid = {"entry": round(ask, 2)}
    limit = option_stop(paid)
    if limit is None or bid > limit + 1e-9:
        return None
    if bid <= 0:
        return (f"Not bought: nobody is bidding on {what} ($0.00 against the ${ask:.2f} asking price), "
                f"so it would be sold at a loss at once.")
    return (f"Not bought: {what}'s buyers (${bid:.2f}) are already {loss_pct(paid, bid)}% under the asking price "
            f"(${ask:.2f}), so it would be sold at a loss at once.")


def loss_pct(trade: Mapping, price: float) -> int | None:
    """How far `price` is under the price paid, in whole percent (63 = down 63%). Negative = above it."""
    entry = _pos(trade.get("entry"))
    return int(round((1 - price / entry) * 100)) if entry else None


def _against_paid(trade: Mapping, price: float) -> str:
    """"down 63% from the $0.70 paid" for a sale note: the real result of this sale."""
    pct = loss_pct(trade, price)
    if pct is None:
        return "sold"
    paid = f"the ${float(trade['entry']):.2f} paid"
    return f"down {pct}% from {paid}" if pct > 0 else f"up {-pct}% from {paid}" if pct < 0 else f"level with {paid}"


def _quiet_seconds(trade: Mapping, now: datetime) -> float:
    """How long this open trade has had no usable bid, counted inside today's session only."""
    try:
        since = datetime.fromisoformat(str(trade.get("quietSince") or ""))
    except ValueError:
        return 0.0
    return max(0.0, now.timestamp() - max(since.timestamp(), _open_epoch(now)))


def expired(trade: Mapping, now: datetime) -> bool:
    """The contract's expiry day has passed, or it is that day after 16:00 ET."""
    day = str(trade.get("expiry") or "")[:10]
    if len(day) != 10:
        return False
    today = now.date().isoformat()
    return today > day or (today == day and now.hour * 60 + now.minute >= END_MINUTE)


def _stock_price(quote: Any) -> float | None:
    """The stock's price from one live quote: the last trade, else the bid/ask middle."""
    if not isinstance(quote, Mapping):
        return None
    last = _pos(quote.get("last"))
    if last:
        return last
    bid, ask = _pos(quote.get("bid")), _pos(quote.get("ask"))
    return (bid + ask) / 2 if bid and ask else None


def expiry_day(trade: Mapping, now: datetime) -> bool:
    """Today is the contract's expiry day (or later): what is left is sold from 15:50."""
    day = str(trade.get("expiry") or "")[:10]
    return len(day) == 10 and now.date().isoformat() >= day


def buying_open(now: datetime) -> bool:
    """Options are trading and there is still time before the 15:50 close."""
    minute = now.hour * 60 + now.minute
    return now.weekday() < 5 and OPEN_MINUTE <= minute < CLOSE_OUT_MINUTE


def session_open(now: datetime) -> bool:
    minute = now.hour * 60 + now.minute
    return now.weekday() < 5 and OPEN_MINUTE <= minute < END_MINUTE


def clean_ticker(value: Any) -> str:
    name = str(value or "").strip().upper()
    if not TICKER_RE.match(name):
        raise TraderError(400, "Type a ticker: letters only, up to 6 (for example NVDA).")
    return name


def clean_side(value: Any) -> str:
    name = str(value if value is not None else "CALL").strip().upper()
    if name not in ("CALL", "PUT"):
        raise TraderError(400, "Pick Call or Put.")
    return name


def clean_size(value: Any, default: float = START_BALANCE) -> float:
    """The account size he picked, in whole dollars: $500 to $1,000,000. None = default."""
    if value is None:
        return float(default)
    amount = None if isinstance(value, str) and not value.strip() else _num(value)
    if amount is None:
        raise TraderError(400, "Account size must be a number of dollars (for example 10000).")
    amount = float(round(amount))
    if not MIN_SIZE <= amount <= MAX_SIZE:
        raise TraderError(400, f"Account size must be between ${MIN_SIZE:,.0f} and ${MAX_SIZE:,.0f}.")
    return amount


def clean_contract(value: Any, ticker: str, side: str) -> str:
    """The chart's own contract: its symbol starts with the ticker. An OCC-style symbol must carry this side's letter."""
    name = str(value or "").strip().upper() if isinstance(value, str) else ""
    if not name or not name.startswith(ticker):
        raise TraderError(400, f"The chart sent no {ticker} contract to trade.")
    occ = OCC_RE.match(name[len(ticker):])
    if occ and occ.group(1) != side[0]:
        raise TraderError(400, f"That contract is not a {side.title()}.")
    return name


def clean_expiry(value: Any) -> str:
    day = str(value or "").strip()[:10]
    try:
        datetime.strptime(day, "%Y-%m-%d")
    except ValueError:
        raise TraderError(400, "The contract's expiry date is missing.") from None
    return day


def clean_strike(value: Any) -> float:
    strike = _pos(value)
    if strike is None:
        raise TraderError(400, "The contract's strike is missing.")
    return float(strike)


def clean_limit(value: Any) -> float:
    """His limit price for the buy, in whole cents, above $0.00."""
    price = _pos(value)
    if price is None or round(price, 2) <= 0:
        raise TraderError(400, "Type a price above $0.00.")
    return round(price, 2)


def clean_qty(value: Any) -> int:
    count = _num(value)
    if count is None or count != int(count) or not MIN_CHART_QTY <= count <= MAX_CHART_QTY:
        raise TraderError(400, f"Contracts must be a whole number from {MIN_CHART_QTY} to {MAX_CHART_QTY}.")
    return int(count)


def clean_stop_loss_pct(value: Any) -> int | None:
    """The chart stop's loss, a whole percent from 50 to 75 (2026-12-06 OI stop), or None (the 50% option stop)."""
    if value is None or value == "":
        return None
    number = _num(value)
    if number is None or number != int(number) or not 50 <= number <= 75:
        raise TraderError(400, "The stop loss must be a whole percent from 50 to 75.")
    return int(number)


def chart_option_stop(paid: float, chart: Mapping | None) -> float | None:
    """A chart trade's option stop: at the chart stop's loss when the chart sent one, else half the price paid."""
    pct = _num((chart or {}).get("stopLossPct"))
    if pct is None:
        return option_stop({"entry": round(paid, 2)})
    return runner_exit.option_stop_price(round(paid, 2), int(pct))


def stop_loss_from_value(value: float | None, paid: Any) -> int | None:
    """A moved stop's option-stop loss (2026-12-06 drag the Stop line): the option's model value at the new stock stop
    against the price paid (or the limit before a fill), rounded up and held to 50..75 (the range both backends take);
    the chart's entryStopLossPct rule. None when there is no value or no price."""
    price = _pos(paid)
    if value is None or not price:
        return None
    return min(75, max(50, math.ceil((1 - float(value) / price) * 100 - 1e-9)))


def clean_stop_stock(value: Any) -> float | None:
    """The chart's stock stop, or None (then only the option stop and the trail can sell)."""
    if value is None:
        return None
    stop = _pos(value)
    if stop is None:
        raise TraderError(400, "The chart's stock stop is not a price.")
    return round(stop, 2)


def clean_target_stock(value: Any, side: str, stop: float | None) -> float | None:
    """His dragged target sent with a chart Entry (2026-12-07), or None (the +100% rule only, as before). A target on
    the losing side of his own stop (a call's at or under it, a put's at or over it) is not a target."""
    if value is None:
        return None
    target = _pos(value)
    target = round(target, 2) if target is not None else None
    if not target or (stop is not None and ((target <= stop) if side == "CALL" else (target >= stop))):
        raise TraderError(400, "The target is not a price.")
    return target


def target_passed(target: float, side: str, stock: float) -> bool:
    """True when the stock is already at or past his target (a call's at or over it, a put's at or under it): the
    exit rule would sell all on its next check. Review 2026-12-07: an Entry's target is checked the way a move is."""
    return (stock >= target) if side == "CALL" else (stock <= target)


def size_for(balance: float, ask: float, cash: float | None = None) -> int:
    """3 contracts, fewer when 3 would cost more than 10% of the account (`balance`) or more
    than the `cash` left in it. When 10% does not cover even one, one contract is bought if
    the cash can pay for it; 0 = it cannot."""
    if not ask or ask <= 0:
        return 0
    cost = ask * 100
    cash = balance if cash is None else cash
    fits = max(0, min(CONTRACTS, int((balance * MAX_TRADE_SHARE + 1e-9) // cost), int((cash + 1e-9) // cost)))
    return fits or (1 if cash + 1e-9 >= cost else 0)


def _held_cost(trade: Any) -> float:
    """What the contracts still held in this open trade cost."""
    if not isinstance(trade, Mapping):
        return 0.0
    return (_num(trade.get("entry")) or 0.0) * 100 * int(_num(trade.get("held")) or 0)


def chart_pick(chain: Any, side: str, spot: float, today: str) -> dict | None:
    """The contract the chart's Project ROI card picks for this side: the chain's
    own expiry while it still trades (else the nearest), the 0.20-delta OTM strike."""
    if not isinstance(chain, Mapping):
        return None
    rows = chain.get("selectedExpiryChainRows")
    live = chart_plan.expiries(rows, today)
    if not live:
        return None
    atm = chain.get("currentAtm") if isinstance(chain.get("currentAtm"), Mapping) else {}
    wanted = str(atm.get("expiry") or "")[:10]
    expiry = wanted if any(e["expiry"] == wanted for e in live) else live[0]["expiry"]
    picked = chart_plan.chain_entry(rows, spot, side, expiry)
    row = chart_plan.find_row(rows, side, expiry, picked["strike"]) if picked else None
    if not row or not row.get("symbol"):
        return None
    return {"contract": str(row["symbol"]), "strike": picked["strike"], "expiry": expiry}


def _default_chain(symbol: str) -> Any:
    from momx.option_track import _default_plan_chain
    return _default_plan_chain(symbol)


def _default_quotes(symbols: list) -> Any:
    # The paper bots' own read path, with this trader's short timeout. Contracts and
    # tickers are letters, digits, dots and spaces: only the space needs escaping.
    from momx.option_track import OPTION_QUOTES_URL, _http_json
    return _http_json(OPTION_QUOTES_URL + ",".join(str(s) for s in symbols).replace(" ", "%20"), timeout=FETCH_SECONDS)


class TickerTrader:
    def __init__(self, directory: Path, quotes_fetch: Callable[[list], Any] | None = None,
                 chain_fetch: Callable[[str], Any] | None = None,
                 clock: Callable[[], datetime] | None = None,
                 follow_fetch: Callable[[str], Mapping | None] | None = None) -> None:
        self.directory = Path(directory)
        # 2026-12-03 ("If Webull didn't sell off don't do anything. Sync up with Webull"): a chart Entry that went to
        # Webull practice follows Webull. follow_fetch(entryId) is webull_paper's entry_state: no network, its state.
        self._follow_fetch = follow_fetch
        self._quotes_fetch = quotes_fetch or _default_quotes
        self._chain_fetch = chain_fetch or _default_chain
        self._clock = clock or (lambda: datetime.now(ET))
        self._lock = threading.RLock()
        self._runs: dict[str, dict] = {}
        self._account: dict = {"startBalance": START_BALANCE}
        # 2026-12-07: a chart Entry tap's clientKey -> (run id, entryId, epoch), kept CLIENT_KEY_SECONDS, in memory only
        self._client_keys: dict[str, tuple] = {}
        self._load()
        # The journal's notes (per trade) and today's AI reviews (per run, and "all"): momx/ticker_journal.py.
        self._notes: dict = ticker_journal.read_json(self.directory / ticker_journal.NOTES_FILE, {})
        self._reviews: dict = ticker_journal.read_json(self.directory / ticker_journal.REVIEWS_FILE, {})
        self._reviewing: set[str] = set()

    # ---- file -----------------------------------------------------------
    def _load(self) -> None:
        try:
            doc = json.loads((self.directory / STATE_FILE).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        runs = doc.get("runs") if isinstance(doc, Mapping) else None
        if isinstance(runs, Mapping):
            self._runs = {str(k): v for k, v in runs.items() if isinstance(v, dict)}
        account = doc.get("account") if isinstance(doc, Mapping) else None
        if isinstance(account, Mapping) and _pos(account.get("startBalance")):
            self._account = {**account, "startBalance": float(_pos(account["startBalance"]))}
        elif self._runs:
            # A file from before the one account: each run had its own. The newest run's size is the account's.
            newest = max(self._runs.values(), key=lambda r: str(r.get("createdAt") or ""))
            self._account = {"startBalance": float(_pos(newest.get("startBalance")) or START_BALANCE)}
        for key, run in self._runs.items():
            run.pop("balance", None)
            run.pop("startBalance", None)
            if not run.get("ticker") or not run.get("side"):
                # 2026-12-07: nothing reads a run id for its ticker any more; a run saved without them (old ids only,
                # "NVDA-CALL") gets them from its id once, here.
                ticker, _, side = key.rpartition("-")
                run["ticker"], run["side"] = run.get("ticker") or ticker, run.get("side") or side

    def _save(self) -> None:
        self.directory.mkdir(parents=True, exist_ok=True)
        path = self.directory / STATE_FILE
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_text(json.dumps({"version": 2, "account": self._account, "runs": self._runs}, indent=1), encoding="utf-8")
        os.replace(tmp, path)

    # ---- the one account ------------------------------------------------
    def _start_size(self) -> float:
        return float(_pos(self._account.get("startBalance")) or START_BALANCE)

    def _realized(self) -> float:
        total = 0.0
        for run in self._runs.values():
            total += sum(_num(t.get("pl")) or 0.0 for t in run.get("trades") or [] if isinstance(t, Mapping))
            if isinstance(run.get("open"), Mapping):
                total += _num(run["open"].get("pl")) or 0.0
        return total

    def _invested(self) -> float:
        return sum(_held_cost(run.get("open")) for run in self._runs.values())

    def _equity(self) -> float:
        """The account with every open trade counted at what it cost: the start plus all profit and loss so far."""
        return round(self._start_size() + self._realized(), 2)

    def _cash(self) -> float:
        return round(self._equity() - self._invested(), 2)

    def account(self) -> dict:
        """What the screen shows: the cash left, what the open trades cost, and the account's value
        with each open trade at its last bid (at its cost until a bid has been seen)."""
        with self._lock:
            start, cash, worth, count, old = self._start_size(), self._cash(), 0.0, 0, 0
            for run in self._runs.values():
                trade = run.get("open")
                if not isinstance(trade, Mapping):
                    continue
                count += 1
                old += 1 if run.get("quoteDead") else 0
                bid = _num(trade.get("bid"))
                price = bid if bid is not None and bid >= 0 else (_num(trade.get("entry")) or 0.0)
                worth += price * 100 * int(_num(trade.get("held")) or 0)
            value = round(cash + worth, 2)
            return {"startBalance": start, "cash": cash, "invested": round(self._invested(), 2), "openValue": round(worth, 2),
                    "value": value, "net": round(value - start, 2), "realized": round(self._realized(), 2), "openTrades": count,
                    # Open trades whose option has had no live price for DEAD_QUOTE_SECONDS: they are counted above
                    # at an OLD bid, so the screen marks the account's value and open profit as not live.
                    "oldPriceTrades": old,
                    "resetAt": self._account.get("resetAt")}

    # ---- helpers --------------------------------------------------------
    def _chain(self, ticker: str) -> Any:
        try:
            chain = self._chain_fetch(ticker)
        except Exception:  # noqa: BLE001 - no saved chain
            return None
        return chain if isinstance(chain, Mapping) and chain.get("selectedExpiryChainRows") else None

    @staticmethod
    def _note(run: dict, text: str, stamp: str) -> bool:
        if run.get("note") == text:
            return False
        run["note"], run["noteAt"] = text, stamp
        return True

    @staticmethod
    def _busy(run: Mapping) -> bool:
        """Buying (waiting for its price) or holding a trade: the tickers that count toward MAX_RUNS."""
        return bool(run.get("open")) or run.get("status") == "waiting"

    def _active(self) -> int:
        return sum(1 for r in self._runs.values() if self._busy(r))

    def _room(self, run: Mapping | None) -> None:
        """Refuse a start that would make more than MAX_RUNS tickers buying or holding."""
        if (run is None or not self._busy(run)) and self._active() >= MAX_RUNS:
            raise TraderError(409, full_text())

    def _run(self, run_id: Any) -> dict:
        run = self._runs.get(str(run_id or ""))
        if run is None:
            raise TraderError(404, "That ticker is not in the Ticker trader.")
        return run

    def _group(self, name: str, which: str) -> list[dict]:
        """2026-12-07: every run (order) of this ticker and side, by its own fields, never by its id."""
        return [r for r in self._runs.values() if r.get("ticker") == name and r.get("side") == which]

    def _free_slot(self, name: str, which: str, stamp: str) -> dict:
        """2026-12-07: the run a new chart Entry goes in (under the lock): the lowest-numbered slot of the group that
        is neither buying, holding nor stopping, else a new run at the next unused number. Slots are reused, so the
        saved file stays bounded by the most orders ever running at once."""
        group = f"{name}-{which}"
        n = 1
        while True:
            key = slot_id(group, n)
            run = self._runs.get(key)
            if run is None:
                run = {"id": key, "ticker": name, "side": which, "status": "idle",
                       "createdAt": stamp, "open": None, "trades": [], "pick": None}
                self._runs[key] = run
                return run
            if not self._busy(run) and not run.get("stopping"):
                return run
            n += 1

    def _remember_key(self, key: str, run_id: str, entry_id: Any = None) -> None:
        if not key:
            return
        self._client_keys.pop(key, None)
        self._client_keys[key] = (run_id, entry_id, self._clock().timestamp())
        while len(self._client_keys) > CLIENT_KEYS:
            self._client_keys.pop(next(iter(self._client_keys)))

    def _repeat_of(self, key: str) -> dict | None:
        """The answer to a repeat of this tap (2026-12-07), or None: a key seen in the last CLIENT_KEY_SECONDS is
        always a repeat (the screen view of the run it went to, marked "repeat"), never a second order.
        Review 2026-12-07: the run's chart may already belong to a newer Entry that reused the slot after this tap's
        order closed; the reply then carries this tap's own entryId, so the worker reads that order's Webull state."""
        if not key:
            return None
        now = self._clock().timestamp()
        for old in [k for k, v in self._client_keys.items() if now - v[2] > CLIENT_KEY_SECONDS]:
            self._client_keys.pop(old, None)
        seen = self._client_keys.get(key)
        if not seen:
            return None
        run = self._runs.get(seen[0])
        out = self._public(run) if run is not None else {"id": seen[0], "chart": None}
        chart = out.get("chart")
        if seen[1] and (not isinstance(chart, Mapping) or chart.get("entryId") != seen[1]):
            out["chart"] = {"entryId": seen[1]}
        out["repeat"] = True
        return out

    def run_of(self, run_id: Any) -> dict | None:
        """A copy of one run (2026-12-07: the worker reads a run's ticker here, never from its id), or None."""
        with self._lock:
            run = self._runs.get(str(run_id or ""))
            return json.loads(json.dumps(run)) if run is not None else None

    # ---- his buttons ----------------------------------------------------
    def start(self, ticker: Any, side: Any = "CALL", size: Any = None) -> dict:
        name, which, amount = clean_ticker(ticker), clean_side(side), clean_size(size)
        if self._chain(name) is None:
            raise TraderError(400, f"No saved option chain for {name}. Open its chart once, then try again.")
        with self._lock:
            now = self._clock()
            stamp = now.replace(microsecond=0).isoformat()
            run_id = f"{name}-{which}"
            run = self._runs.get(run_id)
            self._room(run)
            if run is None:
                if not self._runs and size is not None:
                    self._account = {"startBalance": amount, "resetAt": stamp}      # the very first ticker may name the size
                run = {"id": run_id, "ticker": name, "side": which, "status": "idle",
                       "createdAt": stamp, "open": None, "trades": [], "pick": None}
                self._runs[run_id] = run
            if not run.get("open") and run.get("status") != "waiting":
                self._arm(run, now, stamp)
            self._save()
            return self._public(run)

    def start_chart(self, ticker: Any, side: Any, *, contract: Any, strike: Any, expiry: Any, price: Any, qty: Any,
                    stop_stock: Any, follow: bool = False, stop_loss_pct: Any = None,
                    replace: Callable[[str, str], bool] | None = None, target_stock: Any = None,
                    stock_now: Any = None, client_key: Any = None) -> dict:
        """His chart Entry tap (2026-12-01): a run for the chart's exact contract, bought when its live ask is at or
        under his limit `price`, `qty` contracts (fewer only when the cash is short), sold by his exit rule
        (momx/runner_exit.py) instead of T1/T2/T3. No saved chain is needed: the contract is given.

        2026-12-07 every Entry is its own order (his "Same as Webull"): each Entry gets its own run, a slot of the
        ticker+side group (NVDA-CALL, NVDA-CALL-2, ...; _free_slot), next to whatever is waiting or held there.
        Nothing is replaced, refused for being busy or cancelled. `replace` is accepted and ignored for one release
        (an older worker passes it). At most MAX_ENTRIES_PER_SIDE orders run on one ticker and side.
        `client_key` (one per tap): a repeat of the same tap within CLIENT_KEY_SECONDS answers the run it already
        made, marked "repeat", and never makes a second order.

        `target_stock` (2026-12-07 drag a target): his dragged target, sold at by runner_exit; None = the +100% rule
        only. `stock_now` (review 2026-12-07): a fresh stock price read outside the lock, or None; a target the stock
        is already past is refused, as a move is (it would sell the moment it buys). With no price it is taken and the
        buy checks it (_check_target)."""
        name, which = clean_ticker(ticker), clean_side(side)
        symbol = clean_contract(contract, name, which)
        chart = {"contract": symbol, "strike": clean_strike(strike), "expiry": clean_expiry(expiry),
                 "limit": clean_limit(price), "qty": clean_qty(qty), "stopStock": clean_stop_stock(stop_stock)}
        loss = clean_stop_loss_pct(stop_loss_pct)
        if loss is not None:
            chart["stopLossPct"] = loss          # the option stop sells at this loss (2026-12-06 OI stop)
        target = clean_target_stock(target_stock, which, chart["stopStock"])
        key = clean_client_key(client_key)
        if key:
            # Review 2026-12-07: a repeat is answered before anything that reads the market (target, window, caps):
            # a retried tap always gets back the order it already made, never a refusal that hides a live order.
            with self._lock:
                seen = self._repeat_of(key)
            if seen is not None:
                return seen
        price = _pos(stock_now) if target is not None else None
        if price and target_passed(target, which, price):
            raise TraderError(409, f"{name} is at {price:.2f}, already past your target {target:.2f}: it would sell as "
                                   "soon as it buys. Move the target or take it away.")
        if target is not None:
            chart["targetStock"] = target        # absent, not None: a run without one is byte-for-byte as before
        with self._lock:
            seen = self._repeat_of(key)          # a twin tap that got in between the two locks
            if seen is not None:
                return seen
            now = self._clock()
            stamp = now.replace(microsecond=0).isoformat()
            if not buying_open(now):
                raise TraderError(409, WINDOW_TEXT)
            self._room(None)                     # a new order is always one more run buying or holding
            if sum(1 for r in self._group(name, which) if self._busy(r)) >= MAX_ENTRIES_PER_SIDE:
                raise TraderError(409, side_cap_text(name, which))
            run = self._free_slot(name, which, stamp)
            run_id = run["id"]
            old_id = str((run.get("chart") or {}).get("entryId") or "") if isinstance(run.get("chart"), Mapping) else ""
            number = int(now.timestamp())
            old_number = old_id.rpartition("-")[2]
            if old_number.isdigit() and int(old_number) >= number:
                number = int(old_number) + 1            # a reused slot in the same second still gets its own id
            run["chart"] = {"entryId": f"{run_id}-{number}", **chart}
            if follow:
                # Sent to Webull: set before the lock is let go, so no tick can buy on its own quotes first.
                run["chart"]["follow"] = True
            for stale in ("replaced", "quoteDead", "stock", "stockAt"):
                run.pop(stale, None)             # a reused slot starts clean; a new one has none of these
            run.update(status="waiting", pick=None, stopping=False, armedAt=stamp)
            self._note(run, "Waiting for Webull to take the buy." if follow else
                       f"Buying at your ${chart['limit']:.2f} limit or better on the next price update", stamp)
            self._remember_key(key, run_id, run["chart"]["entryId"])
            self._save()
            return self._public(run)

    def follow_with(self, fetch: Callable[[str], Mapping | None] | None) -> None:
        """Where a followed chart Entry reads Webull's state (momx_worker wires webull_paper's entry_state)."""
        with self._lock:
            self._follow_fetch = fetch

    def set_follow(self, run_id: Any, entry_id: Any, accounts: Any, why: Any = "") -> dict | None:
        """After Webull practice answered the Entry: it took the trade (accounts) and the run keeps following it, or
        it did not, and the run buys nothing (his "If Webull didn't sell off don't do anything")."""
        with self._lock:
            run = self._runs.get(str(run_id or ""))
            chart = run.get("chart") if run else None
            if not isinstance(chart, dict) or chart.get("entryId") != entry_id or not chart.get("follow"):
                return None
            if accounts:
                if not chart.get("followTaken"):
                    chart["followTaken"] = True
                    self._save()
                return self._public(run)
            chart["follow"] = False
            chart["followRefused"] = True
            stamp = self._clock().replace(microsecond=0).isoformat()
            if run.get("status") == "waiting" and not run.get("open"):
                reason = str(why or "").strip().rstrip(".") or "no Webull account took it"
                self._idle(run, f"Webull did not take it: {reason}. Nothing bought.", stamp)
            self._save()
            return self._public(run)

    def entry_info(self, ticker: Any, side: Any) -> dict:
        """What the chart's Entry box needs before he taps Trade: what already runs on this ticker and side, is the
        trade window open, and the account.
        2026-12-07 every Entry is its own order: `entries` lists each order buying, holding or stopping on this ticker
        and side (oldest first), and a new Entry is added next to them, so nothing here blocks it. `busy` / `pending`
        stay in the reply, always False / None, so an older box still reads it; `independent` tells the box apart from
        an older worker. No Webull read here any more (it only decided busy)."""
        name, which = clean_ticker(ticker), clean_side(side)
        with self._lock:
            runs = [r for r in self._group(name, which) if self._busy(r)]
            runs.sort(key=lambda r: str(r.get("armedAt") or r.get("createdAt") or ""))
            entries = []
            for run in runs:
                trade = run.get("open") if isinstance(run.get("open"), Mapping) else None
                chart = run.get("chart") if isinstance(run.get("chart"), Mapping) else {}
                where = trade or chart
                entries.append({
                    "id": run["id"], "entryId": where.get("entryId") or chart.get("entryId"),
                    "status": "stopping" if run.get("stopping") else "open" if trade else "waiting",
                    "contract": where.get("contract"), "strike": _num(where.get("strike")), "expiry": where.get("expiry"),
                    "limit": _num(where.get("limit")) if trade else _num(chart.get("limit")),
                    "qty": where.get("qty"), "held": int(_num((trade or {}).get("held")) or 0),
                    "entry": _num((trade or {}).get("entry")), "stopStock": _num(where.get("stopStock")),
                    "targetStock": _num(where.get("targetStock"))})
            return {"busy": False, "busyText": "", "pending": None, "entries": entries, "independent": True,
                    "windowOpen": buying_open(self._clock()), "account": self.account()}

    def default_qty(self, price: Any) -> int:
        """The contracts the Ticker trader's own sizing gives at this price today (the Entry box's default)."""
        with self._lock:
            return size_for(self._equity(), _pos(price) or 0.0, self._cash())

    def chart_run(self, run_id: Any) -> dict | None:
        """The chart Entry details of this run (a copy), or None for a Ticker-page run or no run."""
        with self._lock:
            run = self._runs.get(str(run_id or ""))
            chart = run.get("chart") if run else None
            return dict(chart) if isinstance(chart, Mapping) else None

    def stock_now(self, ticker: Any) -> float | None:
        """A fresh stock price for a stop move, read OUTSIDE the lock (as the chart Entry box's GET reads its quote),
        or None: no reply, a broken reply, or a quote that is not today's live one."""
        name = str(ticker or "").strip().upper()
        if not name:
            return None
        try:
            doc = self._quotes_fetch([name])
        except Exception:  # noqa: BLE001 - no price: the move is refused, nothing else happens
            return None
        quotes = doc.get("quotes") if isinstance(doc, Mapping) else None
        quote = quotes.get(name) if isinstance(quotes, Mapping) else None
        if not isinstance(quote, Mapping) or not _stock_fresh(quote, self._clock()):
            return None
        price = _stock_price(quote)
        return round(price, 2) if price else None

    def move_stop(self, run_id: Any, entry_id: Any, stop_stock: Any, stop_value: Any, stock_now: Any) -> dict:
        """He dragged the chart's Stop line (2026-12-06): a running chart Entry (waiting or open) takes the new stock
        stop, and its option stop follows the option's value there (stop_value, may be None). `stock_now` is a fresh
        stock price read outside the lock; a stop the stock is already through is refused, never sold from here."""
        stop = _pos(stop_stock)
        if stop is None or round(stop, 2) <= 0:
            raise TraderError(400, "The new stop is not a price.")
        stop = round(stop, 2)
        value = None
        if stop_value is not None and stop_value != "":
            value = _num(stop_value)
            if value is None or value < 0:
                raise TraderError(400, "The stop's option value is not a price.")
        with self._lock:
            key = str(run_id or "")
            run = self._runs.get(key)
            what = _what(run, key)                 # 2026-12-07: the run's own ticker and side, never its id
            chart = run.get("chart") if run else None
            trade = run.get("open") if run else None
            if (not isinstance(chart, dict) or run.get("status") not in ("waiting", "open")
                    or (trade and trade.get("mode") != "chart")):
                raise TraderError(404, f"No running chart trade for {what}.")
            ticker, side = run["ticker"], run["side"]
            if str(entry_id or "") != str((trade or chart).get("entryId") or ""):
                raise TraderError(409, f"A newer Entry is running on {what}: reload the chart and move the stop again.")
            if run.get("stopping"):
                raise TraderError(409, "This trade is stopping: its stop can no longer move.")
            bid = None
            if trade:
                phase = (trade.get("exit") or {}).get("phase") if isinstance(trade.get("exit"), Mapping) else None
                bid = _num(trade.get("bid"))
                if trade.get("follow") and self._follow_fetch is not None:
                    state = self._fetch_follow(trade.get("entryId"), trade.get("follow"))
                    phase = (state or {}).get("phase") or phase
                    leg_bid = _num((state or {}).get("lastBid"))
                    bid = leg_bid if leg_bid is not None and leg_bid > 0 else bid   # the leg's own bid enforces
                if phase == "runner":
                    raise TraderError(409, "The +100% trail is in charge now; the stop no longer applies.")
            price = _pos(stock_now)
            if not price:
                raise TraderError(409, f"No live {ticker} price to check the stop against.")
            if (stop >= price) if side == "CALL" else (stop <= price):
                where = "under" if side == "CALL" else "over"
                raise TraderError(409, f"{ticker} is at {price:.2f}, {where} that stop: it would sell at once. "
                                       "Use Stop to sell now.")
            stamp = self._clock().replace(microsecond=0).isoformat()
            if trade:
                was = _num(trade.get("stopStock"))
                trade.update(stopStock=stop, stopKind="moved")
                trade.setdefault("stopMoves", []).append({"at": stamp, "from": was, "to": stop})
                trade.setdefault("events", []).append({"at": stamp, "text": f"Stop moved to {stop:.2f} by you."})
                loss = stop_loss_from_value(value, trade.get("entry"))
                new = runner_exit.option_stop_price(float(trade["entry"]), loss) if loss is not None else None
                if new is not None and bid is not None and bid > 0 and new >= bid - 1e-9:
                    # Review 2026-12-06: a move never sells. An option stop at or over the bid would sell on the next
                    # checks, so the old one stays (only the stock stop moves) and the chart keeps the old loss.
                    old = option_stop(trade)
                    trade["events"].append({"at": stamp, "text": f"Option stop kept at ${(old or 0):.2f}: the bid "
                                                                 f"${bid:.2f} is already under the new one."})
                elif new is not None:
                    trade["stopOption"] = new
                    chart["stopLossPct"] = loss      # the follower's recompute (_follow) reads the chart's loss
                chart["stopStock"] = stop            # never trade["stopLossPct"]: that is the loss a stop sale took
            else:
                loss = stop_loss_from_value(value, chart.get("limit"))
                chart["stopStock"] = stop
                if loss is not None:
                    chart["stopLossPct"] = loss
            self._save()
            return self._public(run)

    def move_target(self, run_id: Any, entry_id: Any, target_stock: Any, stock_now: Any) -> dict:
        """He dragged a chart target line (2026-12-07, "Target also I want move up and down like SL", "Also sell at my
        target"): a running chart Entry (waiting or open) sells all it still holds once the stock reaches it; None
        takes it away (the +100% rule only, as before). Allowed in the +100% trail too: there it sells the rest.
        `stock_now` is a fresh stock price read outside the lock; a target the stock is already past is refused, so a
        move never sells from here: only runner_exit.step sells, on its next fresh stock price."""
        target = None
        if target_stock is not None:
            target = _pos(target_stock)
            target = round(target, 2) if target is not None else None
            if not target:
                raise TraderError(400, "The new target is not a price.")
        with self._lock:
            key = str(run_id or "")
            run = self._runs.get(key)
            what = _what(run, key)                 # 2026-12-07: the run's own ticker and side, never its id
            chart = run.get("chart") if run else None
            trade = run.get("open") if run else None
            if (not isinstance(chart, dict) or run.get("status") not in ("waiting", "open")
                    or (trade and trade.get("mode") != "chart")):
                raise TraderError(404, f"No running chart trade for {what}.")
            ticker, side = run["ticker"], run["side"]
            if str(entry_id or "") != str((trade or chart).get("entryId") or ""):
                raise TraderError(409, f"A newer Entry is running on {what}: reload the chart and move the target again.")
            if run.get("stopping"):
                raise TraderError(409, "This trade is stopping: its target can no longer move.")
            if target is not None:
                price = _pos(stock_now)
                if not price:
                    raise TraderError(409, f"No live {ticker} price to check the target against.")
                if target_passed(target, side, price):
                    raise TraderError(409, f"{ticker} is at {price:.2f}, already past that target: it would sell at "
                                           "once. Use Stop to sell now.")
            stamp = self._clock().replace(microsecond=0).isoformat()
            if trade:
                was = _num(trade.get("targetStock"))
                trade.setdefault("targetMoves", []).append({"at": stamp, "from": was, "to": target})
                text = (f"Target moved to {target:.2f} by you." if target is not None else
                        "Target removed by you: the +100% rule only.")
                trade.setdefault("events", []).append({"at": stamp, "text": text})
            for where in (chart, trade) if trade else (chart,):
                if target is None:
                    where.pop("targetStock", None)     # absent, as a run that never had one
                else:
                    where["targetStock"] = target      # the chart copy: the waiting buy takes it, the screen shows it
            if trade:
                # review 2026-12-07: checked just now against a fresh price, so the stock reaching it later is a sale
                if target is None:
                    trade.pop("targetArmed", None)
                else:
                    trade["targetArmed"] = True
            self._save()
            return self._public(run)

    def _arm(self, run: dict, now: datetime, stamp: str) -> None:
        run.pop("chart", None)          # Trade again (or a Ticker-page start) is a normal run, never a chart one
        run.update(status="waiting", pick=None, stopping=False, armedAt=stamp)
        self._note(run, "Buying on the next price update" if buying_open(now) else CLOSED_NOTE, stamp)

    def again(self, run_id: Any) -> dict:
        with self._lock:
            run = self._run(run_id)
            if run.get("open"):
                raise TraderError(409, "A trade is still open on this ticker.")
            now = self._clock()
            self._room(run)
            if run.get("status") != "waiting":
                self._arm(run, now, now.replace(microsecond=0).isoformat())
                self._save()
            return self._public(run)

    def stop(self, run_id: Any) -> dict:
        with self._lock:
            run = self._run(run_id)
            stamp = self._clock().replace(microsecond=0).isoformat()
            trade, chart = run.get("open"), run.get("chart")
            following = self._following(run)
            if following and (self._follow_fetch is None
                              or self._fetch_follow((trade or chart or {}).get("entryId"), (trade or {}).get("follow")) is None):
                # Review 2026-12-03: no Webull practice to answer, so nothing here can ever sell or settle it.
                if trade:
                    run["stopping"] = True
                    trade["events"].append({"at": stamp, "text": "Stopped here: Webull practice is not running, so "
                                                                 f"check Webull for these {int(trade['held'])}."})
                    self._close(run, trade, stamp)
                else:
                    run.update(status="stopped", pick=None, stopping=False)
                    self._note(run, "Stopped. Tap Trade again to start.", stamp)
            elif trade:
                run["stopping"] = True
                self._note(run, "Stopping: Webull is selling." if trade.get("follow")
                           else "Stopping: selling at the next fresh bid", stamp)
            elif following:
                # Review 2026-12-03: Webull may fill before its cancel lands; keep following until Webull settles it.
                run["stopping"] = True
                self._note(run, "Stopping: cancelling the Webull buy.", stamp)
            else:
                run.update(status="stopped", pick=None, stopping=False)
                self._note(run, "Stopped. Tap Trade again to start.", stamp)
            self._save()
            # No quote call here: the loop's next tick sells at the fresh bid.
            return self._public(run)

    def reset(self, run_id: Any = None, size: Any = None) -> dict | None:
        """Start the ONE account fresh at `size` (its own starting size when none is given): every ticker's
        open trade and history are cleared. `run_id` only says which run's screen asked (it is answered back)."""
        with self._lock:
            asked = self._run(run_id) if run_id not in (None, "", ticker_journal.ALL) else None
            amount = clean_size(size, self._start_size())
            stamp = self._clock().replace(microsecond=0).isoformat()
            gone = [str(t.get("id")) for r in self._runs.values() for t in r.get("trades") or [] if isinstance(t, Mapping)]
            if any(k in self._notes for k in gone):
                # The history is cleared, so are its notes.
                for k in gone:
                    self._notes.pop(k, None)
                ticker_journal.write_json(self.directory / ticker_journal.NOTES_FILE, self._notes)
            # Today's AI review spoke about the cleared history: drop it for this run and for "all",
            # so the next review is written from the fresh account (2026-11-13 review).
            # Marked "tried", not removed, so a reset cannot buy a second AI call the same day.
            entries = self._today_reviews(self._clock().date().isoformat())
            if entries:
                for k in list(entries):
                    entries[k] = {"status": "tried", "at": stamp, "why": "reset"}
                ticker_journal.write_json(self.directory / ticker_journal.REVIEWS_FILE, self._reviews)
            self._account = {"startBalance": amount, "resetAt": stamp}
            for run in self._runs.values():
                run.update(status="idle", open=None, trades=[], pick=None, stopping=False)
                self._note(run, f"Reset: fresh ${amount:,.0f}. Tap Trade again to start.", stamp)
            self._save()
            return self._public(asked) if asked is not None else None

    # ---- read -----------------------------------------------------------
    def _public(self, run: Mapping, account: Mapping | None = None) -> dict:
        """One run for the screen. `balance` is the shared account's cash, `startBalance` its starting
        size, `net` this ticker's own profit or loss so far. `account`: worked out once by the caller for many runs."""
        out = json.loads(json.dumps(run))
        account = dict(account) if account is not None else self.account()
        out["startBalance"], out["balance"], out["account"] = account["startBalance"], account["cash"], account
        trades = out.get("trades") or []
        held = out.get("open") if isinstance(out.get("open"), Mapping) else {}
        out["net"] = round(sum(_num(t.get("pl")) or 0.0 for t in trades) + (_num(held.get("pl")) or 0.0), 2)
        # The open trade's contracts still held, at their last bid (2026-11-18 "Bot trade show pnl next to tickers").
        # None until a bid has been seen; the account card counts them the same way (account()).
        bid, entry, left = _num(held.get("bid")), _num(held.get("entry")), int(_num(held.get("held")) or 0)
        out["openPl"] = round((bid - entry) * 100 * left, 2) if held and bid is not None and bid >= 0 and entry and left > 0 else None
        out["liveNet"] = round(out["net"] + (out["openPl"] or 0.0), 2)
        out["tradeCount"] = len(trades)
        # True = the open trade has had no usable bid for DEAD_QUOTE_SECONDS: its last bid is old and no stop can sell.
        out["quoteDead"] = bool(out.get("quoteDead")) and bool(held)
        out["wins"] = sum(1 for t in trades if (t.get("pl") or 0) > 0)
        return out

    def snapshot(self) -> dict:
        with self._lock:
            now = self._clock()
            account = self.account()        # once, not once per ticker (16 s at 1,000 tickers, review 2026-12-02)
            return {"runs": [self._public(r, account) for r in self._runs.values()], "maxRuns": MAX_RUNS, "activeRuns": self._active(), "account": account,
                    "startBalance": START_BALANCE, "minSize": MIN_SIZE, "maxSize": MAX_SIZE, "contracts": CONTRACTS, "maxTradeShare": MAX_TRADE_SHARE,
                    "quoteSeconds": QUOTE_SECONDS,
                    "marketOpen": session_open(now), "asOf": now.replace(microsecond=0).isoformat(),
                    "simulated": True}

    # ---- journal, notes and the AI review (momx/ticker_journal.py) --------
    def _today_reviews(self, day: str) -> dict:
        """Today's reviews only: a new ET day starts with none (each run may have one again)."""
        if self._reviews.get("day") != day or not isinstance(self._reviews.get("entries"), dict):
            self._reviews = {"day": day, "entries": {}}
        return self._reviews["entries"]

    def journal(self, scope: Any = ticker_journal.ALL) -> dict:
        with self._lock:
            now = self._clock()
            runs = json.loads(json.dumps(list(self._runs.values())))
            notes = json.loads(json.dumps(self._notes))
            reviews = dict(self._today_reviews(now.date().isoformat()))
            start = self._start_size()
        try:
            return ticker_journal.build(runs, scope, notes, reviews, now, account_start=start)
        except KeyError:
            raise TraderError(404, "That ticker is not in the Ticker trader.") from None

    def save_note(self, trade_id: Any, text: Any) -> dict:
        """His note on one closed trade: plain text, at most ticker_journal.NOTE_MAX characters. Empty clears it."""
        key = str(trade_id or "").strip()
        try:
            clean = ticker_journal.clean_note(text)
        except ValueError as exc:
            raise TraderError(400, str(exc)) from None
        with self._lock:
            known = {str(t.get("id")) for r in self._runs.values() for t in r.get("trades") or [] if isinstance(t, Mapping)}
            if not key or key not in known:
                raise TraderError(404, "That trade is not in the Ticker trader journal.")
            stamp = self._clock().replace(microsecond=0).isoformat()
            if clean:
                self._notes[key] = {"text": clean, "at": stamp}
            else:
                self._notes.pop(key, None)
            ticker_journal.write_json(self.directory / ticker_journal.NOTES_FILE, self._notes)
            return {"id": key, "text": clean, "at": stamp if clean else None}

    def review(self, scope: Any = ticker_journal.ALL, ask: Callable | None = None, known: frozenset = frozenset()) -> dict:
        """Today's AI review for one run (or all runs). The AI is asked at most once per run per ET day: a cached
        paragraph, or a recorded attempt that failed, answers every later ask. Skipped (not recorded) when there is
        nothing to review or the AI is off, resting or over the day's allowance. `ask` = a test's stand-in."""
        with self._lock:
            now = self._clock()
            runs = json.loads(json.dumps(list(self._runs.values())))
            start = self._start_size()
            try:
                key, _ = ticker_journal.scope_runs(runs, scope)
            except KeyError:
                raise TraderError(404, "That ticker is not in the Ticker trader.") from None
            held = self._today_reviews(now.date().isoformat()).get(key)
            if held:
                return {"review": ticker_journal.public_review(held), "status": held.get("status"), "cached": True}
            if key in self._reviewing:
                return {"review": None, "status": "writing", "cached": False}
            self._reviewing.add(key)
        try:
            doc = ticker_journal.build(runs, key, {}, {}, now, account_start=start)
            why = ticker_journal.skip_reason(doc, real=ask is None)
            if why:
                return {"review": None, "status": "skipped", "why": why, "cached": False}
            try:
                entry = ticker_journal.write_review(doc, ask, known, now)
            except Exception:  # noqa: BLE001 - the AI was asked: still one try today
                entry = {"status": "tried", "at": now.replace(microsecond=0).isoformat()}
            with self._lock:
                self._today_reviews(now.date().isoformat())[key] = entry
                ticker_journal.write_json(self.directory / ticker_journal.REVIEWS_FILE, self._reviews)
            return {"review": ticker_journal.public_review(entry), "status": entry["status"], "cached": False}
        finally:
            with self._lock:
                self._reviewing.discard(key)

    # ---- the loop -------------------------------------------------------
    @staticmethod
    def _token(run: Mapping) -> tuple:
        """What a tick planned for this run: it is applied only if this still matches."""
        trade = run.get("open")
        return ("open", trade.get("id")) if trade else ("waiting", run.get("armedAt"))

    @staticmethod
    def _batches(groups: list) -> list:
        """Each run's symbols (its stock and its contract) stay in one batch, so one never comes without the other;
        a symbol two runs share may be asked in both their batches."""
        batches: list = []
        current: list = []
        for group in groups:
            names = [n for n in dict.fromkeys(group) if n not in current]
            if current and len(current) + len(names) > QUOTE_BATCH:
                batches.append(current)
                current, names = [], list(dict.fromkeys(group))
            current += names
        if current:
            batches.append(current)
        return batches

    def _read_quotes(self, groups: list) -> dict:
        """The prices for each run's symbols (`groups`), read in batches of up to QUOTE_BATCH, QUOTE_WORKERS at a
        time. Each reply is judged by when IT came back (a batch read late in the tick is not old): one that fails,
        is broken, or is older than REPLY_SECONDS adds nothing, and only the runs in it wait for the next tick."""
        batches = self._batches(groups)

        def one(batch: list) -> Mapping:
            try:
                doc = self._quotes_fetch(batch)
                received = self._clock().timestamp()
                if not isinstance(doc, Mapping) or not isinstance(doc.get("quotes"), Mapping):
                    return {}
                seen = _num(doc.get("asOf"))
                fresh = seen is not None and -5 <= received - seen <= REPLY_SECONDS
                return doc["quotes"] if fresh else {}
            except Exception:  # noqa: BLE001 - no price from this batch this tick
                return {}

        if len(batches) <= 1:
            return dict(one(batches[0])) if batches else {}
        parts: list = [{}] * len(batches)
        left = list(enumerate(batches))
        guard = threading.Lock()

        def work() -> None:
            while True:
                with guard:
                    if not left:
                        return
                    i, batch = left.pop(0)
                parts[i] = one(batch)

        threads = [threading.Thread(target=work, daemon=True) for _ in range(min(QUOTE_WORKERS, len(batches)))]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        out: dict = {}
        for part in parts:
            out.update(part)
        return out

    def tick(self, now: datetime | None = None) -> None:
        # 1. Under the lock: what to ask for. 2. Lock released: the quote call (short
        # timeout), so the page's read and his buttons never wait on it. 3. Under the
        # lock again: apply to each run found again by id, unless it changed meanwhile.
        with self._lock:
            now = now or self._clock()
            stamp = now.replace(microsecond=0).isoformat()
            changed = False
            want: list[list[str]] = []          # each run's symbols, kept together
            plan: list[tuple] = []
            for run in self._runs.values():
                if self._following(run):
                    try:
                        changed |= self._follow(run, stamp)
                    except Exception as exc:  # noqa: BLE001 - one run never stops the others
                        changed |= self._note(run, f"Waiting for Webull: {type(exc).__name__}", stamp)
                    continue
                trade = run.get("open")
                if trade:
                    if session_open(now) or expired(trade, now):
                        want.append([trade["contract"], run["ticker"]])
                        plan.append((run["id"], self._token(run)))
                    else:
                        if run.get("quoteDead"):
                            run["quoteDead"] = False        # the market is shut: no quote is expected, the note below says why
                            changed = True
                        changed |= self._note(run, HELD_NOTE, stamp)
                elif run.get("status") == "waiting":
                    chart = run.get("chart") if isinstance(run.get("chart"), Mapping) else None
                    if buying_open(now):
                        group = [run["ticker"]]
                        if chart:
                            group.append(chart["contract"])
                        elif run.get("pick"):
                            group.append(run["pick"]["contract"])
                        want.append(group)
                        plan.append((run["id"], self._token(run)))
                    elif chart:
                        # His limit was never reached inside the window: the order is let go, never carried to tomorrow.
                        changed |= self._idle(run, f"Your ${float(chart['limit']):.2f} limit was not reached by 3:50 PM.", stamp)
                    else:
                        changed |= self._note(run, CLOSED_NOTE, stamp)
            if changed:
                self._save()
        if not plan:
            return
        quotes = self._read_quotes(want)
        timed = True
        rows = [q for q in quotes.values() if isinstance(q, Mapping)]
        if rows and not any("quoteAt" in q for q in rows):
            # A server from before quote times: nothing says how old these prices are.
            quotes, timed = {}, False
        with self._lock:
            changed = False
            for run_id, token in plan:
                run = self._runs.get(run_id)
                if run is None or self._token(run) != token or (not run.get("open") and run.get("status") != "waiting"):
                    continue        # reset, stopped, removed or already handled while the quotes were fetched
                try:
                    if not timed and not (run.get("open") and expired(run["open"], now)):
                        changed |= self._note(run, NO_TIMES_NOTE, stamp)
                    elif run.get("open"):
                        changed |= self._manage(run, quotes, now, stamp)
                    else:
                        changed |= self._enter(run, quotes, now, stamp)
                except Exception as exc:  # noqa: BLE001 - one run never stops the others
                    changed |= self._note(run, f"Waiting: {type(exc).__name__}", stamp)
            if changed:
                self._save()

    @staticmethod
    def _following(run: Mapping) -> bool:
        trade, chart = run.get("open"), run.get("chart")
        if isinstance(trade, Mapping):
            return bool(trade.get("follow"))
        return run.get("status") == "waiting" and isinstance(chart, Mapping) and bool(chart.get("follow"))

    def _fetch_follow(self, entry_id: Any, account: Any = None) -> Mapping | None:
        """Webull's state for this entry; pinned to the account the trade bought in once it has one (review
        2026-12-03: with both accounts on, Cash and Margin fill at different times)."""
        if not self._follow_fetch or not entry_id:
            return None
        state = (self._follow_fetch(entry_id, account) if isinstance(account, str) and account
                 else self._follow_fetch(entry_id))
        return state if isinstance(state, Mapping) else None

    def _follow(self, run: dict, stamp: str) -> bool:
        """A chart Entry that went to Webull: copy what Webull did. Bought only when Webull filled, at Webull's
        price and count; sold only when Webull sold, at Webull's prices; closed when Webull's trade ended for
        good. Never a buy or a sale on the Simulation's own quotes."""
        trade, chart = run.get("open"), run.get("chart") or {}
        entry_id = (trade or {}).get("entryId") or chart.get("entryId")
        stopping = bool(run.get("stopping"))
        if self._follow_fetch is None and trade is None:
            if stopping:
                run.update(status="stopped", pick=None, stopping=False)
                return self._note(run, "Stopped. Tap Trade again to start.", stamp)
            return self._idle(run, "Webull practice is not running: nothing bought.", stamp)
        state = self._fetch_follow(entry_id, (trade or {}).get("follow"))
        if state is None:
            if trade:
                return self._note(run, "Waiting for Webull's numbers.", stamp)
            if chart.get("followTaken"):
                return self._idle(run, "Webull has no record of this buy: nothing bought.", stamp)
            return self._note(run, "Waiting for Webull to take the buy.", stamp)
        name = str(state.get("name") or "")
        filled, paid = int(_num(state.get("filled")) or 0), _pos(state.get("paid"))
        if trade is None:
            if filled > 0 and not paid:
                return self._note(run, f"Webull {name} bought {filled}: waiting for its price.", stamp)
            if filled <= 0:
                if state.get("active"):
                    if stopping:
                        return self._note(run, "Stopping: cancelling the Webull buy.", stamp)
                    return self._note(run, f"Waiting for Webull {name} to fill your ${float(chart['limit']):.2f} buy.", stamp)
                if stopping:
                    run.update(status="stopped", pick=None, stopping=False)
                    return self._note(run, "Stopped. Webull's buy was cancelled: nothing bought.", stamp)
                reason = str(state.get("closeReason") or "not filled").rstrip(".")
                return self._idle(run, f"Webull did not buy it: {reason}. Nothing bought.", stamp)
            number = len(run.get("trades") or []) + 1
            trade = run["open"] = {
                "id": f"{run['id']}-{number}-{int(datetime.fromisoformat(stamp).timestamp())}", "day": stamp[:10],
                "ticker": run["ticker"], "side": run["side"], "contract": chart["contract"],
                "strike": float(chart["strike"]), "expiry": chart["expiry"], "qty": filled, "held": filled,
                "split": [filled], "entry": round(paid, 2), "entrySpot": None, "cost": round(paid * 100 * filled, 2),
                "boughtAt": stamp, "stopStart": _num(chart.get("stopStock")), "stopStock": _num(chart.get("stopStock")),
                "stopKind": "stop", "stopOption": chart_option_stop(paid, chart),
                "t1": None, "t2": None, "t3": None, "targets": [], "expectedMove": None, "chainAt": None,
                "hits": [], "sells": [], "events": [{"at": stamp, "text": f"Webull {name} bought {filled} at ${paid:.2f}."}],
                "status": "open", "pl": 0.0, "mode": "chart", "entryId": entry_id, "limit": _num(chart.get("limit")),
                "exit": None, "follow": state.get("account") or True, "followName": name, "logged": [],
                "why": f"From the chart, sent to Webull {name}: Webull bought {filled} at ${paid:.2f} "
                       f"(your limit ${float(chart['limit']):.2f}). This follows Webull's own fills.",
            }
            if _pos(chart.get("targetStock")):
                # 2026-12-07 his dragged target, shown here; the Webull leg is the one that sells at it
                trade["targetStock"] = _pos(chart.get("targetStock"))
            run.update(status="open", pick=None)
            if not stopping:
                self._note(run, f"In a trade: {filled} x {float(chart['strike']):g} {run['side'].title()} (follows Webull {name})", stamp)
        changed = False
        if "targetStock" in state and not _pos(state.get("targetStock")) and trade.get("targetStock"):
            # review 2026-12-07: the Webull leg sells at his target and judged it at its fill; the stock was already
            # past it, so the leg took it away. The copy shown here goes too (the leg's own note says why).
            trade.pop("targetStock", None)
            if isinstance(run.get("chart"), dict):
                run["chart"].pop("targetStock", None)
            trade["events"].append({"at": stamp, "text": f"Webull {name} took your target away: {run['ticker']} was "
                                                         "already past it when the buy filled."})
            changed = True
        if filled > 0 and paid and (filled != trade["qty"] or round(paid, 2) != trade["entry"]):
            trade.update(qty=filled, entry=round(paid, 2), cost=round(paid * 100 * filled, 2),
                         stopOption=chart_option_stop(paid, chart))
            trade["events"].append({"at": stamp, "text": f"Webull {name}: {filled} bought in all at ${paid:.2f}."})
            changed = True
        # Each sale and close keyed once (review 2026-12-03: matching by list position logged a close twice), in time order.
        sells = [{"qty": int(x["qty"]), "price": round(float(x["price"]), 2), "at": x.get("at") or stamp, "kind": "sale",
                  "key": f"sale:{x.get('id') or i}"}
                 for i, x in enumerate(state.get("sales") or []) if _pos(x.get("qty")) and _num(x.get("price")) is not None]
        sells += [{"qty": int(x["qty"]), "price": round(float(x["price"]), 2), "at": x.get("at") or stamp, "kind": "close",
                   "estimated": bool(x.get("estimated")), "key": f"close:{x.get('at') or i}:{int(x['qty'])}"}
                  for i, x in enumerate(state.get("closes") or []) if _pos(x.get("qty")) and _num(x.get("price")) is not None]
        sells.sort(key=lambda x: str(x["at"]))
        logged = trade.setdefault("logged", [])
        if not logged and trade["sells"] and len(trade["events"]) > 1:
            logged.extend(x["key"] for x in sells[:len(trade["sells"])])       # a trade saved before the keys
        keys = {x["key"] for x in sells}
        for key in [k for k in logged if k.startswith("close:") and k not in keys]:
            # the engine undid a close it had only guessed: Webull shows the contracts again
            logged.remove(key)
            trade["events"].append({"at": stamp, "text": f"Webull {name} shows {key.rsplit(':', 1)[-1]} again: that close is undone."})
            changed = True
        for sale in sells:
            if sale["key"] in logged:
                continue
            logged.append(sale["key"])
            text = (f"Webull {name} sold {sale['qty']} at ${sale['price']:.2f}." if sale["kind"] == "sale" else
                    f"Closed in Webull: {sale['qty']} at ${sale['price']:.2f}"
                    + (" (price estimated)." if sale.get("estimated") else "."))
            trade["events"].append({"at": stamp, "text": text})
            changed = True
        booked = [{"at": x["at"], "qty": x["qty"], "price": x["price"],
                   "pl": round((x["price"] - trade["entry"]) * 100 * x["qty"], 2)} for x in sells]
        if booked != trade["sells"]:
            trade["sells"] = booked
            changed = True
        pl = _num(state.get("pl"))
        pl = round(pl, 2) if pl is not None else round(sum(x["pl"] for x in booked), 2)
        held = max(0, int(_num(state.get("held")) or 0))
        if (trade["pl"], trade["held"]) != (pl, held):
            trade.update(pl=pl, held=held)
            changed = True
        bid = _num(state.get("lastBid"))
        if bid is not None and bid >= 0 and trade.get("bid") != round(bid, 2):
            trade.update(bid=round(bid, 2), bidAt=state.get("bidAt") or stamp)
            changed = True
        if not state.get("active") and held == 0:
            if state.get("final") is False:
                # Review 2026-12-03: a close the engine only guessed from Webull's position read; it is undone if
                # Webull shows the contracts again before 4 PM, so the trade stays open until then.
                return self._note(run, f"Webull {name} shows it closed (price estimated): checking it until 4 PM.",
                                  stamp) or changed
            reason = str(state.get("closeReason") or "Closed").rstrip(".")
            trade["events"].append({"at": stamp, "text": f"Webull {name}: {reason}."})
            trade.pop("logged", None)
            self._close(run, trade, stamp)
            trade["reason"] = " ".join(e["text"] for e in trade["events"][1:])
            return True
        if not stopping:
            changed |= self._note(run, f"In a trade: {held} of {trade['qty']} held in Webull {name}.", stamp)
        return changed

    def _idle(self, run: dict, why: str, stamp: str) -> bool:
        run.update(status="idle", pick=None)
        self._note(run, why, stamp)
        return True

    def _enter_chart(self, run: dict, chart: Mapping, quotes: Mapping, now: datetime, stamp: str) -> bool:
        """A chart Entry run: his contract, bought at its live ask once that ask is at or under his limit."""
        ticker, side = run["ticker"], run["side"]
        strike, limit = float(chart["strike"]), float(chart["limit"])
        quote = quotes.get(chart["contract"])
        ask = _live_ask(quote, now)
        what = f"the {strike:g} {side.title()}"
        if not ask:
            return self._note(run, _waiting(quote, now, what), stamp)
        if round(ask * 100) > round(limit * 100):
            return self._note(run, f"Waiting: the ask ${ask:.2f} is above your ${limit:.2f} limit.", stamp)
        cash = self._cash()
        qty = min(int(chart["qty"]), int((cash + 1e-9) // (ask * 100)))
        if qty < 1:
            return self._idle(run, f"Not enough cash in the simulation for 1 contract at ${ask:.2f}.", stamp)
        spot = _stock_price(quotes.get(ticker)) if _stock_fresh(quotes.get(ticker), now) else None
        stop = _num(chart.get("stopStock"))
        number = len(run.get("trades") or []) + 1
        run["open"] = {
            "id": f"{run['id']}-{number}-{int(now.timestamp())}", "day": now.date().isoformat(), "ticker": ticker,
            "side": side, "contract": chart["contract"], "strike": strike, "expiry": chart["expiry"],
            "qty": qty, "held": qty, "split": [qty],
            "entry": round(ask, 2), "entrySpot": round(spot, 2) if spot else None, "cost": round(ask * 100 * qty, 2),
            "boughtAt": stamp, "stopStart": stop, "stopStock": stop, "stopKind": "stop",
            "stopOption": chart_option_stop(ask, chart),
            "t1": None, "t2": None, "t3": None, "targets": [], "expectedMove": None, "chainAt": None,
            "hits": [], "sells": [], "events": [], "status": "open", "pl": 0.0,
            "mode": "chart", "entryId": chart["entryId"], "limit": limit, "exit": runner_exit.new_state(),
            "why": f"From the chart: bought {qty} at the ask ${ask:.2f} (your limit ${limit:.2f}).",
        }
        if _pos(chart.get("targetStock")):
            run["open"]["targetStock"] = _pos(chart.get("targetStock"))    # 2026-12-07 his dragged target sells all
            self._check_target(run, run["open"], spot, stamp)              # already past at the buy: taken away
        run.update(status="open", pick=None)
        if spot:
            run.update(stock=round(spot, 2), stockAt=stamp)
        self._note(run, f"In a trade: {qty} x {strike:g} {side.title()}", stamp)
        return True

    def _enter(self, run: dict, quotes: Mapping, now: datetime, stamp: str) -> bool:
        if isinstance(run.get("chart"), Mapping):
            return self._enter_chart(run, run["chart"], quotes, now, stamp)
        ticker, side = run["ticker"], run["side"]
        spot = _stock_price(quotes.get(ticker)) if _stock_fresh(quotes.get(ticker), now) else None
        if not spot:
            return self._note(run, _waiting(quotes.get(ticker), now, ticker), stamp)
        chain = self._chain(ticker)
        if chain is None:
            return self._idle(run, f"Not bought: no saved option chain for {ticker}.", stamp)
        day = now.date().isoformat()
        pick = chart_pick(chain, side, spot, day)
        if pick is None:
            return self._idle(run, f"Not bought: the chart has no 0.20-delta {side.title()} for {ticker} in the saved option chain.", stamp)
        if not run.get("pick") or run["pick"].get("contract") != pick["contract"]:
            run["pick"] = pick
            self._note(run, f"Picked the {pick['strike']:g} {side.title()} ({pick['expiry']}): waiting for its live ask", stamp)
            return True
        quote = quotes.get(pick["contract"])
        ask = _live_ask(quote, now)
        what = f"the {pick['strike']:g} {side.title()}"
        if not ask:
            return self._note(run, _waiting(quote, now, what), stamp)
        # The entry guard (2026-11-25): a bid already at or under the option stop for this buy is not bought.
        bid = _num(quote.get("bid"))
        if bid is None or bid < 0:
            return self._note(run, f"Waiting for a buyer's price on {what}: its quote has an asking price only", stamp)
        refused = entry_refusal(what, bid, ask)
        if refused:
            return self._idle(run, refused, stamp)
        plan = chart_plan.from_chain(chain, bear=side == "PUT", expiry=pick["expiry"], strike=pick["strike"],
                                     entry=ask, spot=spot, today=day)
        levels = [(plan or {}).get(k) for k in ("stopStock", "t1", "t2", "t3")]
        if not plan or any(not _pos(v) for v in levels):
            return self._idle(run, "Not bought: the chart has no stop or targets for this contract (the saved option chain has no expected move).", stamp)
        balance, cash = self._equity(), self._cash()
        qty = size_for(balance, ask, cash)
        if qty < 1:
            return self._idle(run, f"Not bought: one contract costs ${ask * 100:,.0f}, more than the ${cash:,.0f} cash left in the account.", stamp)
        by_share = min(CONTRACTS, int((balance * MAX_TRADE_SHARE + 1e-9) // (ask * 100)))
        number = len(run.get("trades") or []) + 1
        run["open"] = {
            "id": f"{run['id']}-{number}-{int(now.timestamp())}", "day": day, "ticker": ticker, "side": side,
            "contract": pick["contract"], "strike": pick["strike"], "expiry": pick["expiry"],
            "qty": qty, "held": qty, "split": chart_plan.split_contracts(qty),
            "entry": round(ask, 2), "entrySpot": plan["entrySpot"], "cost": round(ask * 100 * qty, 2), "boughtAt": stamp,
            "stopStart": plan["stopStock"], "stopStock": plan["stopStock"], "stopKind": "stop",
            "stopOption": option_stop({"entry": round(ask, 2)}),
            "t1": plan["t1"], "t2": plan["t2"], "t3": plan["t3"],
            "targets": [{"label": t["label"], "stock": t["stock"], "reason": t["reason"]} for t in plan["targets"]],
            "expectedMove": plan.get("expectedMove"), "chainAt": plan.get("chainAt"),
            "hits": [], "sells": [], "events": [], "status": "open", "pl": 0.0,
            "why": f"You picked {side.title()}. Bought {qty} at the ask ${ask:.2f} with {ticker} at {plan['entrySpot']:.2f}."
                   + ("" if qty == CONTRACTS else
                      f" 1 not {CONTRACTS}: one contract costs more than 10% of the account, so the bot bought just one."
                      if by_share < 1 else
                      f" {qty} not {CONTRACTS}: that is all the cash left in the account buys."
                      if qty < by_share else
                      f" {qty} not {CONTRACTS}: 10% of the account is the most for one trade."),
        }
        run.update(status="open", pick=None, stock=round(spot, 2), stockAt=stamp)
        self._note(run, f"In a trade: {qty} x {pick['strike']:g} {side.title()}", stamp)
        return True

    def _sell(self, run: dict, trade: dict, qty: int, bid: float, text: str, stamp: str) -> None:
        gain = round((bid - trade["entry"]) * 100 * qty, 2)
        trade["held"] -= qty
        trade["pl"] = round(trade["pl"] + gain, 2)
        trade["sells"].append({"at": stamp, "qty": qty, "price": round(bid, 2), "pl": gain})
        trade["events"].append({"at": stamp, "text": text})

    def _close(self, run: dict, trade: dict, stamp: str) -> None:
        trade.update(status="closed", closedAt=stamp, held=0,
                     reason=" ".join(e["text"] for e in trade["events"]),
                     plPct=round(trade["pl"] / trade["cost"] * 100, 1) if trade.get("cost") else None,
                     balanceAfter=self._equity())
        run.setdefault("trades", []).append(trade)
        trade.pop("quietSince", None)
        trade.pop("stopChecks", None)
        stopped = bool(run.get("stopping"))
        run.update(open=None, status="stopped" if stopped else "idle", stopping=False, quoteDead=False)
        self._note(run, ("Stopped. " if stopped else "Trade closed. ") + "Tap Trade again for the next one.", stamp)

    def _expire(self, run: dict, trade: dict, quotes: Mapping, stamp: str) -> None:
        """The contract is past its expiry and has no quote: it can never be sold, so
        the rest is closed here. Worth its intrinsic value when in the money (from the
        stock's price now, else the last one seen), otherwise $0.00."""
        held = int(trade["held"])
        stock = _stock_price(quotes.get(run["ticker"])) or _pos(run.get("stock"))
        strike = _num(trade.get("strike"))
        value = 0.0
        if stock and strike is not None:
            value = round(max(0.0, (strike - stock) if trade["side"] == "PUT" else (stock - strike)), 2)
        if value > 0:
            text = (f"Expired in the money: no quote, closed {held} at its intrinsic value ${value:.2f} "
                    f"({run['ticker']} at {stock:.2f}, strike {strike:g}).")
        elif stock:
            text = f"Expired worthless: closed {held} at $0.00."
        else:
            text = f"Expired worthless: closed {held} at $0.00 (no {run['ticker']} price to check)."
        self._sell(run, trade, held, value, text, stamp)
        self._close(run, trade, stamp)

    def _manage(self, run: dict, quotes: Mapping, now: datetime, stamp: str) -> bool:
        trade, ticker = run["open"], run["ticker"]
        quote = quotes.get(trade["contract"])
        # None = no usable quote. $0.00 is a real bid (a worthless option still sells).
        bid = _live_bid(quote, now)
        if bid is None and expired(trade, now):
            self._expire(run, trade, quotes, stamp)
            return True
        stock = _stock_price(quotes.get(ticker)) if _stock_fresh(quotes.get(ticker), now) else None
        changed = False
        if stock:
            run.update(stock=round(stock, 2), stockAt=stamp)
            changed = True
        held = int(trade["held"])
        what = f"the {_num(trade.get('strike')) or 0:g} {str(trade['side']).title()}"
        if bid is not None:
            trade.update(bid=round(bid, 2), bidAt=stamp)
            changed |= trade.pop("quietSince", None) is not None
        elif not trade.get("quietSince") or str(trade["quietSince"])[:10] != stamp[:10]:
            trade["quietSince"] = stamp
            changed = True
        quiet = 0.0 if bid is not None else _quiet_seconds(trade, now)
        dead = quiet >= DEAD_QUOTE_SECONDS
        if bool(run.get("quoteDead")) != dead:
            run["quoteDead"] = dead
            changed = True

        def no_bid(lead: str) -> bool:
            """Something is due but there is no bid to sell at. A short gap waits; a dead quote says so."""
            if dead:
                text = (f"{lead}, but there has been no live price on {what} for {int(quiet // 60)} min, "
                        f"so nothing can be sold. Still holding {held}.")
            else:
                text = f"{lead}: {_waiting(quote, now, what, selling=True)}"
            return self._note(run, text, stamp) or changed

        minute = now.hour * 60 + now.minute
        # Sold in full whatever the stock does: his Stop button, or 15:50 on the contract's expiry day. Any other
        # day nothing is sold at 15:50: the trade is held overnight until a target, a stop or expiry (2026-12-03).
        full = ("Stopped by you" if run.get("stopping") else
                EXPIRY_SALE if minute >= CLOSE_OUT_MINUTE and expiry_day(trade, now) else "")
        if full:
            if bid is None:
                return no_bid(full)
            self._sell(run, trade, held, bid, f"{full}: sold {held} at the bid ${bid:.2f}.", stamp)
            self._close(run, trade, stamp)
            return True
        if trade.get("mode") == "chart":
            return self._manage_chart(run, trade, bid, stock, dead, quiet, what, changed, stamp)
        call = trade["side"] != "PUT"
        stop = float(trade["stopStock"])
        if stock and ((stock <= stop) if call else (stock >= stop)):
            if bid is None:
                return no_bid(f"Stop reached at {stop:.2f}")
            kind = {"break-even": "Break-even stop", "T1": "Stop at T1"}.get(trade.get("stopKind"), "Stop")
            trade.update(stopFired="stock", stopLossPct=loss_pct(trade, bid))
            self._sell(run, trade, held, bid, f"{kind}: stock traded through {stop:.2f}, sold {held} at ${bid:.2f}, "
                                              f"{_against_paid(trade, bid)}.", stamp)
            self._close(run, trade, stamp)
            return True
        # The option stop (2026-11-24): the option itself, at the bid it can really be sold at, is down 50% from the
        # price paid. It needs no stock price, and it comes before a target reached on the same check. It sells only
        # when the bid is at or under the stop on OPTION_STOP_CHECKS checks in a row (2026-11-25): one bad quote
        # followed by a normal one sells nothing. A check with no usable bid neither counts nor clears the count.
        limit = option_stop(trade)
        if bid is not None and limit is not None:
            if bid <= limit + 1e-9:
                checks = int(_num(trade.get("stopChecks")) or 0) + 1
                if checks >= OPTION_STOP_CHECKS:
                    trade.update(stopFired="option", stopLossPct=loss_pct(trade, bid))
                    self._sell(run, trade, held, bid, f"Option stop: the option's bid ${bid:.2f} is {_against_paid(trade, bid)} "
                                                      f"(the stop is 50%), sold {held} at ${bid:.2f}.", stamp)
                    self._close(run, trade, stamp)
                    return True
                trade["stopChecks"] = checks
                self._note(run, f"The option's bid ${bid:.2f} is {_against_paid(trade, bid)}, at the 50% option stop: "
                                f"sold if the next price check says the same. Holding {held} of {trade['qty']}.", stamp)
                return True
            if trade.pop("stopChecks", None) is not None:
                changed = True
        if not stock:
            if dead:
                # Neither price is coming in: the loud note, never the quiet "Waiting for a fresh quote on NVDA".
                return self._note(run, f"No live price on {what} for {int(quiet // 60)} min, and none on {ticker} either: "
                                       f"neither stop can be checked. Still holding {trade['held']} of {trade['qty']}.", stamp) or changed
            return self._note(run, _waiting(quotes.get(ticker), now, ticker), stamp) or changed
        while len(trade["hits"]) < 3 and trade["held"] > 0:
            index = len(trade["hits"])
            label = f"T{index + 1}"
            level = float(trade[label.lower()])
            if not ((stock >= level) if call else (stock <= level)):
                break
            lot = min(int(trade["split"][index]), int(trade["held"]))
            if lot > 0 and bid is None:
                return no_bid(f"{label} reached at {level:.2f}")
            move = ""
            if index == 0:
                trade.update(stopStock=trade["entrySpot"], stopKind="break-even")
                move = ", stop to break-even"
            elif index == 1:
                trade.update(stopStock=trade["t1"], stopKind="T1")
                move = ", stop to T1"
            trade["hits"].append({"target": label, "at": stamp, "stock": round(stock, 2), "sold": lot,
                                  "price": round(bid, 2) if lot > 0 else None})
            if lot > 0:
                self._sell(run, trade, lot, bid, f"{label} hit: sold {lot} at ${bid:.2f}{move}.", stamp)
            else:
                trade["events"].append({"at": stamp, "text": f"{label} hit: none sold{move}."})
            changed = True
            if trade["held"] <= 0:
                self._close(run, trade, stamp)
                return True
        if dead:
            # Nothing is due on the stock, but with no bid the option stop cannot be checked: never a quiet "In a trade".
            return self._note(run, f"No live price on {what} for {int(quiet // 60)} min: the option stop cannot be checked. "
                                   f"Still holding {trade['held']} of {trade['qty']}.", stamp) or changed
        changed |= self._note(run, f"In a trade: holding {trade['held']} of {trade['qty']}", stamp)
        return changed

    def _manage_chart(self, run: dict, trade: dict, bid: float | None, stock: float | None, dead: bool, quiet: float,
                      what: str, changed: bool, stamp: str) -> bool:
        """A chart Entry trade after the full-sale checks: his exit rule (momx/runner_exit.py) on the live bid. The stock
        stop is checked only on a fresh stock price. No T1/T2/T3 and no 0.20-delta stop here."""
        if bid is None:
            if dead:
                return self._note(run, f"No live price on {what} for {int(quiet // 60)} min: the stops cannot be checked. "
                                       f"Still holding {trade['held']} of {trade['qty']}.", stamp) or changed
            return self._note(run, self._chart_note(trade), stamp) or changed
        state = trade.get("exit") if isinstance(trade.get("exit"), dict) else runner_exit.new_state()
        before = json.dumps(state, sort_keys=True)
        changed |= self._check_target(run, trade, stock, stamp)
        act = runner_exit.step(state, bid=bid, entry=float(trade["entry"]), held=int(trade["held"]),
                               side="PUT" if trade["side"] == "PUT" else "CALL",
                               stock=round(stock, 2) if stock else None, stop_stock=_num(trade.get("stopStock")),
                               option_stop=option_stop(trade),
                               target_stock=_pos(trade.get("targetStock")) if trade.get("targetArmed") else None)
        trade["exit"] = state
        changed |= json.dumps(state, sort_keys=True) != before
        if act:
            if act["kind"] in ("stock-stop", "option-stop"):
                trade.update(stopFired="stock" if act["kind"] == "stock-stop" else "option", stopLossPct=loss_pct(trade, bid))
            if int(act["qty"]) > 0:
                self._sell(run, trade, int(act["qty"]), bid, act["text"], stamp)
            else:
                trade["events"].append({"at": stamp, "text": act["text"]})
            changed = True
            if trade["held"] <= 0:
                self._close(run, trade, stamp)
                return True
        return self._note(run, self._chart_note(trade), stamp) or changed

    @staticmethod
    def _check_target(run: dict, trade: dict, stock: float | None, stamp: str) -> bool:
        """Review 2026-12-07: his target is judged once, on the first fresh stock price after the buy. Already past it
        (the stock ran through it before the ask came down): taken away with a note, never sold at once (a move is
        refused for the same reason). Short of it: armed, and runner_exit sells all once the stock gets there. Until
        then it is not handed to runner_exit at all. True when the trade changed."""
        target = _pos(trade.get("targetStock"))
        if not target or trade.get("targetArmed") or not stock:
            return False
        if target_passed(target, "PUT" if trade["side"] == "PUT" else "CALL", stock):
            trade.pop("targetStock", None)
            if isinstance(run.get("chart"), dict):
                run["chart"].pop("targetStock", None)     # the chart's copy too: the screen shows no target it lost
            trade.setdefault("events", []).append({"at": stamp, "text": (
                f"Your target {target:.2f} taken away: {trade['ticker']} was already at {stock:.2f} when it bought, "
                "past it. The +100% rule only; drag a new target to set one.")})
        else:
            trade["targetArmed"] = True
        return True

    @staticmethod
    def _chart_note(trade: Mapping) -> str:
        note = f"In a trade: holding {trade['held']} of {trade['qty']}"
        trail = runner_exit.trail_stop(trade.get("exit") or {}, float(trade["entry"]))
        return note + (f", trailing at ${trail:.2f}" if trail is not None else "")


_TRADERS: list[TickerTrader] = []


def start(directory: Path) -> TickerTrader:
    """Start the one trader and its loop thread (momx_worker). Idempotent."""
    if not _TRADERS:
        trader = TickerTrader(Path(directory))
        _TRADERS.append(trader)

        def loop() -> None:
            while True:
                try:
                    trader.tick()
                except Exception:  # noqa: BLE001
                    pass
                time.sleep(TICK_SECONDS)

        threading.Thread(target=loop, name="momx-ticker-trader", daemon=True).start()
    return _TRADERS[0]


def current() -> TickerTrader | None:
    return _TRADERS[0] if _TRADERS else None
