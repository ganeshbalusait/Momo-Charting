"""Unit: the Ticker trader engine (momx/ticker_trader.py) with fake quotes, a fake
saved chain and a fake clock. Simulated only: the source test at the end proves the
module imports no broker code."""
from __future__ import annotations

import ast
import json
import threading
from datetime import datetime, timedelta
from pathlib import Path

import pytest

from momx import chart_plan, ticker_trader
from momx.ticker_trader import ET, TickerTrader, TraderError

EXPIRY = "2026-11-20"
CALL, PUT = "NVDA  261120C00104000", "NVDA  261120P00096000"


def chain(move=4.0):
    rows = []
    for strike, delta in ((101, 0.42), (102, 0.33), (103, 0.25), (104, 0.19), (105, 0.12), (106, 0.08), (108, 0.04)):
        rows.append({"symbol": f"NVDA  261120C{strike * 1000:08d}", "side": "CALL", "expiry": EXPIRY, "strike": strike,
                     "delta": delta, "gamma": 0.03, "bid": 0.95, "ask": 1.05, "expected_move": move,
                     "days_to_expiration": 7, "open_interest": 5000 if strike == 106 else 100})
    for strike, delta in ((99, -0.42), (98, -0.33), (97, -0.25), (96, -0.19), (95, -0.12), (94, -0.08), (92, -0.04)):
        rows.append({"symbol": f"NVDA  261120P{strike * 1000:08d}", "side": "PUT", "expiry": EXPIRY, "strike": strike,
                     "delta": delta, "gamma": 0.03, "bid": 0.95, "ask": 1.05, "expected_move": move,
                     "days_to_expiration": 7, "open_interest": 5000 if strike == 94 else 100})
    return {"underlyingPrice": 100.0, "scannedAt": "2026-11-13T09:45:00-05:00", "selectedExpiryChainRows": rows,
            "currentAtm": {"expiry": EXPIRY, "expectedMove": move}}


class World:
    """The fake clock, the fake quote feed and the fake saved chains."""

    def __init__(self, tmp_path):
        self.now = datetime(2026, 11, 13, 10, 0, 0, tzinfo=ET)       # a Friday
        self.dir = Path(tmp_path) / "tt"
        self.quotes: dict = {}
        self.age = 1.0              # how old each quote's OWN time (quoteAt) is
        self.reply_age = 1.0        # how old the reply's asOf is
        self.timed = True           # False = a server from before quote times (no quoteAt at all)
        self.during = None          # called while the quote call is in flight
        self.calls: list = []
        self.chains = {"NVDA": chain()}

    def fetch(self, symbols):
        self.calls.append(list(symbols))
        if self.during:
            self.during()
        out = {}
        for name in symbols:
            if name in self.quotes:
                out[name] = dict(self.quotes[name])
                if self.timed:
                    out[name].setdefault("quoteAt", self.now.timestamp() - self.age)
        return {"asOf": self.now.timestamp() - self.reply_age, "quotes": out}

    def chain_of(self, symbol):
        if symbol not in self.chains:
            raise FileNotFoundError(symbol)
        return self.chains[symbol]

    def trader(self):
        return TickerTrader(self.dir, quotes_fetch=self.fetch, chain_fetch=self.chain_of, clock=lambda: self.now)

    def set(self, stock, bid=1.0, ask=1.1, contract=CALL):
        self.quotes["NVDA"] = {"last": stock}
        self.quotes[contract] = {"bid": bid, "ask": ask}

    def step(self, trader, seconds=10):
        self.now += timedelta(seconds=seconds)
        trader.tick()


@pytest.fixture
def world(tmp_path):
    return World(tmp_path)


def run_of(trader, run_id="NVDA-CALL"):
    return next(r for r in trader.snapshot()["runs"] if r["id"] == run_id)


def bought(world, side="CALL", ask=1.1, contract=CALL):
    trader = world.trader()
    world.set(100.0, bid=ask - 0.1, ask=ask, contract=contract)
    trader.start("nvda", side)
    world.step(trader)      # picks the contract from the stock price
    world.step(trader)      # buys at its ask
    return trader


def test_buys_the_charts_contract_at_the_ask_with_the_charts_levels(world):
    trader = bought(world)
    run = run_of(trader)
    trade = run["open"]
    plan = chart_plan.from_chain(world.chains["NVDA"], bear=False, expiry=EXPIRY, strike=104, entry=1.1, spot=100.0,
                                 today="2026-11-13")
    assert run["status"] == "open" and trade["contract"] == CALL and trade["strike"] == 104
    assert trade["entry"] == 1.1 and trade["qty"] == 3 and trade["cost"] == 330.0 and trade["split"] == [1, 1, 1]
    assert (trade["stopStock"], trade["t1"], trade["t2"], trade["t3"]) == (plan["stopStock"], 102.0, 104.0, 106.0)
    assert trade["stopStock"] < 100 and run["balance"] == 9670.0 and run["startBalance"] == 10000.0   # the buy took $330 of cash
    assert all(len(call) == len(set(call)) for call in world.calls) and len(world.calls) == 2   # one batched call per tick


def test_at_most_ten_percent_of_the_account_in_one_trade(world):
    trader = bought(world, ask=4.0)                          # $400 a contract: 2 fit in $1,000
    assert run_of(trader)["open"]["qty"] == 2
    world2 = World(world.dir.parent / "b")
    trader2 = bought(world2, ask=12.0)                       # $1,200 a contract: over 10%, so just one (2026-11-16)
    trade = run_of(trader2)["open"]
    assert trade["qty"] == 1 and trade["cost"] == 1200.0 and trade["split"] == chart_plan.split_contracts(1)
    assert "1 not 3: one contract costs more than 10% of the account" in trade["why"]


@pytest.mark.parametrize("balance, ask, qty", [
    (10000, 1.0, 3), (10000, 4.0, 2), (10000, 10.0, 1), (10000, 12.0, 1), (10000, 100.0, 1), (10000, 100.01, 0),
    (2000, 0.72, 2), (2000, 4.4, 1), (2000, 3.9, 1), (2000, 20.0, 1), (2000, 20.5, 0), (500, 6.0, 0), (2000, 0, 0),
])
def test_size_three_within_ten_percent_else_one_the_account_can_pay_for(balance, ask, qty):
    assert ticker_trader.size_for(balance, ask) == qty


def test_his_lly_morning_a_440_contract_on_a_2000_account_is_bought_once(tmp_path):
    world = World(tmp_path / "lly")
    trader = world.trader()
    world.set(100.0, bid=4.3, ask=4.4)
    trader.start("nvda", "CALL", 2000)
    world.step(trader)
    world.step(trader)
    run = run_of(trader)
    assert run["status"] == "open" and run["open"]["qty"] == 1 and run["open"]["cost"] == 440.0
    assert "Not bought" not in run["note"]


def test_stock_through_the_stop_sells_everything_at_the_bid(world):
    trader = bought(world)
    stop = run_of(trader)["open"]["stopStock"]
    world.set(stop - 0.05, bid=0.5, ask=0.6)
    world.step(trader)
    run = run_of(trader)
    trade = run["trades"][0]
    assert run["open"] is None and run["status"] == "idle"
    # 2026-11-24: the sale says the real loss (the wording changed on purpose; the sale itself is the same).
    assert trade["reason"] == f"Stop: stock traded through {stop:.2f}, sold 3 at $0.50, down 55% from the $1.10 paid."
    assert trade["pl"] == -180.0 and run["balance"] == 9820.0 and trade["balanceAfter"] == 9820.0 and run["wins"] == 0


def test_three_contracts_scale_out_at_t1_t2_t3_and_the_stop_follows(world):
    trader = bought(world)
    world.set(102.1, bid=1.8, ask=1.9)
    world.step(trader)
    trade = run_of(trader)["open"]
    assert trade["held"] == 2 and trade["stopStock"] == 100.0 and trade["stopKind"] == "break-even"
    assert trade["hits"][0]["target"] == "T1" and trade["hits"][0]["sold"] == 1 and trade["hits"][0]["at"]
    world.set(104.2, bid=2.6, ask=2.7)
    world.step(trader)
    trade = run_of(trader)["open"]
    assert trade["held"] == 1 and trade["stopStock"] == 102.0 and trade["stopKind"] == "T1"
    world.set(106.0, bid=3.6, ask=3.7)
    world.step(trader)
    run = run_of(trader)
    trade = run["trades"][0]
    assert trade["reason"] == ("T1 hit: sold 1 at $1.80, stop to break-even. T2 hit: sold 1 at $2.60, stop to T1. "
                               "T3 hit: sold 1 at $3.60.")
    assert trade["pl"] == 470.0 and run["balance"] == 10470.0 and run["wins"] == 1 and run["net"] == 470.0


def test_break_even_stop_after_t1(world):
    trader = bought(world)
    world.set(102.1, bid=1.8, ask=1.9)
    world.step(trader)
    world.set(99.9, bid=1.0, ask=1.1)
    world.step(trader)
    trade = run_of(trader)["trades"][0]
    assert "Break-even stop: stock traded through 100.00, sold 2 at $1.00, down 9% from the $1.10 paid." in trade["reason"]
    assert trade["pl"] == 50.0


def test_two_contracts_are_done_at_t2_and_one_contract_sells_at_t2(world):
    trader = bought(world, ask=4.0)
    world.set(104.5, bid=6.0, ask=6.1)                        # through T1 and T2 in one tick
    world.step(trader)
    run = run_of(trader)
    assert run["open"] is None and [h["sold"] for h in run["trades"][0]["hits"]] == [1, 1]
    assert run["trades"][0]["pl"] == 400.0
    world1 = World(world.dir.parent / "one")
    trader1 = bought(world1, ask=6.0)                        # $600: one contract
    assert run_of(trader1)["open"]["qty"] == 1
    world1.set(102.5, bid=7.0, ask=7.1)
    world1.step(trader1)
    trade = run_of(trader1)["open"]
    assert trade["held"] == 1 and trade["stopKind"] == "break-even" and trade["events"][0]["text"] == "T1 hit: none sold, stop to break-even."
    world1.set(104.0, bid=8.0, ask=8.1)
    world1.step(trader1)
    assert run_of(trader1)["trades"][0]["pl"] == 200.0


def test_puts_are_the_mirror(world):
    trader = bought(world, side="PUT", contract=PUT)
    trade = run_of(trader, "NVDA-PUT")["open"]
    assert trade["contract"] == PUT and (trade["t1"], trade["t2"], trade["t3"]) == (98.0, 96.0, 94.0)
    assert trade["stopStock"] > 100
    world.set(97.9, bid=1.9, ask=2.0, contract=PUT)
    world.step(trader)
    trade = run_of(trader, "NVDA-PUT")["open"]
    assert trade["held"] == 2 and trade["stopStock"] == 100.0
    world.set(100.2, bid=1.0, ask=1.1, contract=PUT)
    world.step(trader)
    assert run_of(trader, "NVDA-PUT")["open"] is None


def test_a_trade_is_not_sold_at_350_it_is_held_overnight_until_a_target_or_stop(world):
    # 2026-12-03 Ganesh: "Don't sell off 3:50 pm. It should be 1. Target hit 2. Stop loss 3. Option expires".
    trader = bought(world)                                    # expires 2026-11-20, bought 2026-11-13
    world.now = datetime(2026, 11, 13, 15, 49, 55, tzinfo=ET)
    world.set(100.5, bid=1.2, ask=1.3)
    world.step(trader, 10)
    run = run_of(trader)
    assert run["open"]["held"] == 3 and not run.get("trades")
    world.now = datetime(2026, 11, 13, 16, 5, 0, tzinfo=ET)   # after the close: held, and the screen says so
    world.step(trader)
    run = run_of(trader)
    assert run["open"]["held"] == 3 and run["note"] == ticker_trader.HELD_NOTE
    assert "15:50" not in run["note"] and "sold at the first" not in run["note"]
    world.now = datetime(2026, 11, 16, 9, 30, 0, tzinfo=ET)   # Monday's open: checked again, nothing hit
    world.set(100.5, bid=1.2, ask=1.3)
    world.step(trader)
    assert run_of(trader)["open"]["held"] == 3
    world.set(90.0, bid=0.4, ask=0.5)                         # the stock goes through the stop
    world.step(trader)
    run = run_of(trader)
    trade = run["trades"][0]
    assert run["open"] is None and trade["reason"].startswith("Stop: stock traded through")


def test_on_its_expiry_day_whatever_is_left_is_sold_at_350(world):
    # Webull turns an in-the-money option left at expiry into 100 shares a contract: sold first.
    trader = bought(world)
    world.now = datetime(2026, 11, 20, 15, 49, 55, tzinfo=ET)
    world.set(100.5, bid=1.2, ask=1.3)
    world.step(trader, 10)
    trade = run_of(trader)["trades"][0]
    assert trade["reason"] == "Expiry day, 3:50 PM: sold 3 at the bid $1.20." and trade["pl"] == 30.0


def test_a_stale_quote_waits_and_never_invents_a_price(world):
    trader = world.trader()
    world.set(100.0)
    world.reply_age = 20.0                                    # the reply itself is old
    trader.start("NVDA", "CALL")
    world.step(trader)
    world.step(trader)
    run = run_of(trader)
    assert run["open"] is None and run["status"] == "waiting" and "no quote under 60 s old" in run["note"]
    world.reply_age = 1.0
    world.step(trader)
    world.step(trader)
    stop = run_of(trader)["open"]["stopStock"]
    world.reply_age = 20.0
    world.set(stop - 1, bid=0.4, ask=0.5)
    world.step(trader)
    assert run_of(trader)["open"]["held"] == 3 and "no quote under 60 s old" in run_of(trader)["note"]
    world.reply_age = 1.0
    world.quotes.pop(CALL)                                    # the stock is fresh but the option has no bid
    world.step(trader)
    run = run_of(trader)
    assert run["open"]["held"] == 3
    assert run["note"] == f"Stop reached at {stop:.2f}: Waiting for a fresh quote on the 104 Call (no quote under 60 s old)"


def test_a_restart_resumes_the_open_trade_without_selling_twice(world):
    trader = bought(world)
    world.set(102.1, bid=1.8, ask=1.9)
    world.step(trader)
    again = world.trader()                                    # the worker restarted
    world.step(again)
    world.step(again)
    trade = run_of(again)["open"]
    assert trade["held"] == 2 and len(trade["sells"]) == 1 and len(trade["hits"]) == 1
    assert run_of(again)["balance"] == 9850.0 and run_of(again)["net"] == 70.0      # $10,000 + $70 - the $220 still held
    saved = json.loads((world.dir / "state.json").read_text(encoding="utf-8"))
    assert saved["runs"]["NVDA-CALL"]["open"]["held"] == 2 and not (world.dir / "state.json.tmp").exists()


def test_market_closed_waits_for_the_open(world):
    world.now = datetime(2026, 11, 13, 8, 0, 0, tzinfo=ET)
    trader = world.trader()
    world.set(100.0)
    trader.start("NVDA", "CALL")
    world.step(trader)
    run = run_of(trader)
    assert run["status"] == "waiting" and run["note"] == "Market closed: buys at the 9:30 open" and world.calls == []
    world.now = datetime(2026, 11, 14, 11, 0, 0, tzinfo=ET)   # Saturday
    world.step(trader)
    assert run_of(trader)["open"] is None and world.calls == []
    world.now = datetime(2026, 11, 16, 9, 30, 0, tzinfo=ET)
    world.step(trader)
    world.step(trader)
    assert run_of(trader)["open"]["boughtAt"].startswith("2026-11-16T09:30")


def test_no_re_entry_until_trade_again_and_reset_starts_fresh(world):
    trader = bought(world)
    world.set(90.0, bid=0.3, ask=0.4)
    world.step(trader)
    world.set(100.0)
    for _ in range(3):
        world.step(trader)
    run = run_of(trader)
    assert run["open"] is None and run["tradeCount"] == 1 and run["balance"] == 9760.0
    trader.again("NVDA-CALL")
    world.step(trader)
    world.step(trader)
    assert run_of(trader)["open"] is not None
    with pytest.raises(TraderError) as refused:
        trader.again("NVDA-CALL")
    assert refused.value.status == 409
    out = trader.reset("NVDA-CALL")
    assert out["balance"] == 10000.0 and out["trades"] == [] and out["open"] is None and out["status"] == "idle"
    world.step(trader)
    assert run_of(trader)["open"] is None


def test_stop_button_sells_at_the_bid_and_stops_the_run(world):
    trader = bought(world)
    world.set(100.4, bid=1.3, ask=1.4)
    asked = len(world.calls)
    out = trader.stop("NVDA-CALL")
    # Stop answers at once and asks for no quote itself: the next tick sells.
    assert len(world.calls) == asked and out["open"]["held"] == 3 and out["stopping"] is True
    assert out["note"] == "Stopping: selling at the next fresh bid"
    world.step(trader)
    out = run_of(trader)
    assert out["status"] == "stopped" and out["open"] is None
    assert out["trades"][0]["reason"] == "Stopped by you: sold 3 at the bid $1.30." and out["balance"] == 10060.0
    world.step(trader)
    assert run_of(trader)["open"] is None and run_of(trader)["tradeCount"] == 1


def test_start_validates_the_ticker_the_side_and_the_saved_chain(world):
    trader = world.trader()
    for ticker, side, text in (("NV1DA", "CALL", "Type a ticker"), ("", "CALL", "Type a ticker"), ("TOOLONGX", "CALL", "Type a ticker"),
                               ("NVDA", "BOTH", "Pick Call or Put"), ("ZZZZ", "CALL", "No saved option chain for ZZZZ")):
        with pytest.raises(TraderError) as refused:
            trader.start(ticker, side)
        assert refused.value.status == 400 and text in refused.value.message
    assert trader.snapshot()["runs"] == []
    with pytest.raises(TraderError) as missing:
        trader.stop("AAPL-CALL")
    assert missing.value.status == 404


def _names(count):
    """Letters-only test tickers: AAA, AAB, ..."""
    return ["A" + chr(65 + i // 26) + chr(65 + i % 26) for i in range(count)]


def test_the_limit_is_1000():
    # 2026-12-02: 10, then 25 ("I want more"), then 1000 ("Raise the limit to 1000").
    assert ticker_trader.MAX_RUNS == 1000
    assert ticker_trader.full_text() == "The Ticker trader runs at most 1,000 tickers at once. Stop one to add another."


def test_at_most_max_runs(world, monkeypatch):
    monkeypatch.setattr(ticker_trader, "MAX_RUNS", 3)        # the rule, at a size a test can fill
    trader = world.trader()
    names = _names(4)
    for name in names:
        world.chains[name] = chain()
    for name in names[:-1]:
        trader.start(name, "CALL")
    with pytest.raises(TraderError) as full:
        trader.start(names[-1], "CALL")
    assert full.value.status == 409 and len(trader.snapshot()["runs"]) == 3 and trader.snapshot()["maxRuns"] == 3


def test_finished_tickers_do_not_fill_the_limit(world, monkeypatch):
    """2026-12-02 (his chart Entry popup: "The Ticker trader runs at most 10 tickers at once" with all 10 tickers
    finished): only tickers buying or holding count toward the limit; finished and stopped ones keep their history."""
    monkeypatch.setattr(ticker_trader, "MAX_RUNS", 5)
    top = ticker_trader.MAX_RUNS
    trader = world.trader()
    names = _names(top + 2)
    first, extra, last = names[0], names[top], names[top + 1]
    for name in names:
        world.chains[name] = chain()
    for name in names[:top]:
        trader.start(name, "CALL")
    trader.stop(f"{first}-CALL")                 # one finished: a slot is free
    assert trader.snapshot()["activeRuns"] == top - 1
    trader.start(extra, "CALL")
    assert len(trader.snapshot()["runs"]) == top + 1 and trader.snapshot()["activeRuns"] == top
    with pytest.raises(TraderError) as full:     # all running: still refused
        trader.start(last, "CALL")
    assert full.value.status == 409
    assert full.value.message == "The Ticker trader runs at most 5 tickers at once. Stop one to add another."
    contract = f"{last}    261120C00104000"
    with pytest.raises(TraderError) as chart_full:
        start_on_chart(trader, ticker=last, contract=contract)
    assert chart_full.value.message == full.value.message
    trader.stop(f"{names[1]}-CALL")              # the chart Entry may use a freed slot too
    assert start_on_chart(trader, ticker=last, contract=contract)["status"] == "waiting"
    # all running again: Trade again on a finished ticker would go one over, so it is refused the same way
    for tap in (lambda: trader.again(f"{first}-CALL"), lambda: trader.start(first, "CALL")):
        with pytest.raises(TraderError) as again:
            tap()
        assert again.value.message == full.value.message
    assert run_of(trader, f"{first}-CALL")["status"] == "stopped"


def test_prices_are_read_in_batches_and_a_failed_batch_holds_only_its_own_runs(world, monkeypatch):
    """With up to 1,000 tickers (2026-12-02) one price call could pass the price server's 400-symbol cap: the
    symbols go in batches of QUOTE_BATCH, and a batch that fails or comes back old holds only its own runs."""
    assert ticker_trader.QUOTE_BATCH == 380                    # under the price server's 400 per call
    monkeypatch.setattr(ticker_trader, "QUOTE_BATCH", 2)
    trader = world.trader()
    start_on_chart(trader)                                                       # NVDA Call, limit $1.10
    start_on_chart(trader, side="PUT", contract=PUT, strike=96, stop_stock=102.5)
    world.set(100.0, bid=1.0, ask=1.1)
    world.quotes[PUT] = {"bid": 1.0, "ask": 1.1}
    real = world.fetch

    def fetch(symbols):
        if PUT in symbols:
            raise TimeoutError("slow batch")
        return real(symbols)

    trader._quotes_fetch = fetch
    world.step(trader)
    assert sorted(map(sorted, world.calls)) == [sorted(["NVDA", CALL])]          # the batch with the Put failed
    assert run_of(trader)["status"] == "open" and run_of(trader, "NVDA-PUT")["status"] == "waiting"
    trader._quotes_fetch = real
    world.calls.clear()
    world.step(trader)
    # each run's stock and contract stay in one batch, so one never comes without the other
    assert sorted(map(sorted, world.calls)) == sorted([sorted(["NVDA", CALL]), sorted(["NVDA", PUT])])
    assert run_of(trader, "NVDA-PUT")["status"] == "open"


def test_a_batch_read_late_in_the_tick_still_counts(world, monkeypatch):
    """Review 2026-12-02: batches read one after another came back seconds after the tick began and were judged
    against the tick's start, so the same runs never got a price. Each reply is judged by when it came back."""
    monkeypatch.setattr(ticker_trader, "QUOTE_BATCH", 2)
    monkeypatch.setattr(ticker_trader, "QUOTE_WORKERS", 1)    # one at a time: the second batch comes back 16 s in
    trader = world.trader()
    start_on_chart(trader)
    start_on_chart(trader, side="PUT", contract=PUT, strike=96, stop_stock=102.5)
    world.set(100.0, bid=1.0, ask=1.1)
    world.quotes[PUT] = {"bid": 1.0, "ask": 1.1}
    world.now += timedelta(seconds=10)

    def slow():
        world.now += timedelta(seconds=8)
    world.during = slow
    trader.tick(world.now)
    assert len(world.calls) == 2
    assert run_of(trader)["status"] == "open" and run_of(trader, "NVDA-PUT")["status"] == "open"


def test_a_broken_price_reply_holds_only_its_own_batch(world, monkeypatch):
    monkeypatch.setattr(ticker_trader, "QUOTE_BATCH", 2)
    trader = world.trader()
    start_on_chart(trader)
    start_on_chart(trader, side="PUT", contract=PUT, strike=96, stop_stock=102.5)
    world.set(100.0, bid=1.0, ask=1.1)
    world.quotes[PUT] = {"bid": 1.0, "ask": 1.1}
    real = world.fetch
    trader._quotes_fetch = lambda symbols: ["an error page"] if PUT in symbols else real(symbols)
    world.step(trader)                                         # no crash
    assert run_of(trader)["status"] == "open" and run_of(trader, "NVDA-PUT")["status"] == "waiting"
    trader._quotes_fetch = lambda symbols: "oops"              # one batch only, still no crash
    world.step(trader)


def test_the_page_read_stays_quick_with_1000_tickers(world):
    """Review 2026-12-02: the page read worked the account out again for every ticker (16 s at 1,000 tickers, past
    the page's 15 s wait). It is worked out once per read now."""
    import time as clock
    trader = world.trader()
    closed = [{"id": f"t{i}", "pl": 10.0, "cost": 100.0} for i in range(3)]
    for i in range(1000):
        trader._runs[f"R{i}-CALL"] = {"id": f"R{i}-CALL", "ticker": f"R{i}", "side": "CALL", "status": "idle",
                                      "createdAt": "2026-11-12T10:00:00-05:00", "open": None, "trades": list(closed), "pick": None}
    started = clock.perf_counter()
    doc = trader.snapshot()
    assert clock.perf_counter() - started < 4.0
    assert len(doc["runs"]) == 1000 and doc["runs"][0]["account"] == doc["account"]


def test_the_module_has_no_broker_code():
    """Simulated only: nothing here can place an order."""
    path = Path(ticker_trader.__file__)
    source = path.read_text(encoding="utf-8")
    imported = set()
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Import):
            imported |= {a.name for a in node.names}
        elif isinstance(node, ast.ImportFrom):
            imported.add(node.module or "")
            imported |= {f"{node.module}.{a.name}" for a in node.names}
    allowed = {"__future__", "__future__.annotations", "json", "math", "os", "re", "threading", "time", "datetime",
               "datetime.datetime", "pathlib", "pathlib.Path", "typing", "typing.Any", "typing.Callable", "typing.Mapping",
               "zoneinfo", "zoneinfo.ZoneInfo", "momx", "momx.chart_plan", "momx.option_track",
               "momx.option_track._default_plan_chain", "momx.option_track.OPTION_QUOTES_URL",
               "momx.option_track._http_json",
               # The journal (2026-11-13); its own source test (test_momx_ticker_journal.py) holds it to no broker code.
               "momx.ticker_journal",
               # The chart Entry exit rule (2026-12-01): pure logic, no I/O (tests/test_momx_runner_exit.py).
               "momx.runner_exit"}
    assert imported <= allowed, imported - allowed
    low = source.lower()
    for word in ("alpaca", "schwab", "submit_order", "place_order", "paper_mirror", "client_factory", "requests", "urllib"):
        assert word not in low, word


# ---- 2026-11-13 review: a $0.00 bid, the expiry exit, the quote's own time, the lock ----

def test_a_real_zero_bid_is_a_price_the_expiry_day_sale_books_the_loss(world):
    trader = bought(world)
    world.now = datetime(2026, 11, 20, 15, 50, 5, tzinfo=ET)  # its expiry day
    world.set(100.2, bid=0.0, ask=0.02)                       # worthless, but a real market
    world.step(trader)
    run = run_of(trader)
    trade = run["trades"][0]
    assert run["open"] is None and trade["reason"] == "Expiry day, 3:50 PM: sold 3 at the bid $0.00."
    assert trade["pl"] == -330.0 and run["balance"] == 9670.0 and trade["sells"][0]["price"] == 0.0


def test_a_zero_bid_sells_at_the_stop_and_at_a_target_too(world):
    trader = bought(world)
    stop = run_of(trader)["open"]["stopStock"]
    world.set(stop - 0.05, bid=0.0, ask=0.05)
    world.step(trader)
    assert run_of(trader)["trades"][0]["reason"] == f"Stop: stock traded through {stop:.2f}, sold 3 at $0.00, down 100% from the $1.10 paid."
    world2 = World(world.dir.parent / "z")
    trader2 = bought(world2)
    world2.set(102.1, bid=0.0, ask=0.05)
    world2.step(trader2)
    # 2026-11-24: a $0.00 bid at T1's stock price is still a real price, but the option is down 100%, so the option
    # stop sells all 3 there (before, T1 sold one at $0.00 and two were kept).
    # 2026-11-25 (changed on purpose): the option stop needs the bid under it on two checks in a row, so the first
    # check sells nothing (not at T1 either) and the second sells all 3.
    assert run_of(trader2)["open"]["held"] == 3 and run_of(trader2)["open"]["hits"] == []
    world2.step(trader2)
    assert run_of(trader2)["open"] is None
    trade = run_of(trader2)["trades"][0]
    assert trade["hits"] == [] and trade["bid"] == 0.0 and trade["sells"][0]["qty"] == 3 and trade["sells"][0]["price"] == 0.0
    assert trade["reason"] == "Option stop: the option's bid $0.00 is down 100% from the $1.10 paid (the stop is 50%), sold 3 at $0.00."
    # A zero bid with NO ask is not a market: nothing sells.
    world3 = World(world.dir.parent / "n")
    trader3 = bought(world3)
    world3.set(90.0, bid=0.0, ask=0.0)
    world3.step(trader3)
    assert run_of(trader3)["open"]["held"] == 3


def test_an_expired_contract_with_no_quote_is_closed_worthless(world):
    trader = bought(world)                                    # expires 2026-11-20
    world.quotes.pop(CALL)
    world.now = datetime(2026, 11, 20, 15, 59, 0, tzinfo=ET)  # expiry day, still trading: it waits
    world.step(trader)
    assert run_of(trader)["open"]["held"] == 3
    world.now = datetime(2026, 11, 20, 16, 0, 5, tzinfo=ET)   # expiry day after 16:00, no quote
    world.step(trader)
    run = run_of(trader)
    trade = run["trades"][0]
    assert run["open"] is None and run["status"] == "idle"
    assert trade["reason"] == "Expired worthless: closed 3 at $0.00." and trade["pl"] == -330.0
    assert run["balance"] == 9670.0 and trade["status"] == "closed"


def test_an_expired_contract_is_closed_days_later_with_the_market_shut(world):
    trader = bought(world)
    world.quotes.clear()                                      # no quote at all, not even the stock
    world.now = datetime(2026, 11, 21, 11, 0, 0, tzinfo=ET)   # the Saturday after expiry
    world.step(trader)
    run = run_of(trader)
    assert run["open"] is None and run["trades"][0]["reason"] == "Expired worthless: closed 3 at $0.00."
    assert run["balance"] == 9670.0
    # An old server (no quote times) or a failing quote call never keeps it open either.
    world2 = World(world.dir.parent / "old")
    trader2 = bought(world2)
    world2.timed = False
    world2.now = datetime(2026, 11, 23, 10, 0, 0, tzinfo=ET)
    world2.step(trader2)
    assert run_of(trader2)["open"] is None and "Expired worthless" in run_of(trader2)["trades"][0]["reason"]


def test_an_expired_contract_in_the_money_is_closed_at_its_intrinsic_value(world):
    trader = bought(world)
    world.quotes.pop(CALL)
    world.quotes["NVDA"] = {"last": 107.0}
    world.now = datetime(2026, 11, 23, 9, 45, 0, tzinfo=ET)   # the Monday after expiry
    world.step(trader)
    run = run_of(trader)
    trade = run["trades"][0]
    assert trade["reason"] == ("Expired in the money: no quote, closed 3 at its intrinsic value $3.00 "
                               "(NVDA at 107.00, strike 104).")
    assert trade["pl"] == 570.0 and run["balance"] == 10570.0
    world2 = World(world.dir.parent / "put")
    trader2 = bought(world2, side="PUT", contract=PUT)        # the 96 Put
    world2.quotes.pop(PUT)
    world2.quotes["NVDA"] = {"last": 95.0}
    world2.now = datetime(2026, 11, 23, 9, 45, 0, tzinfo=ET)
    world2.step(trader2)
    assert "intrinsic value $1.00" in run_of(trader2, "NVDA-PUT")["trades"][0]["reason"]


def test_yesterdays_closing_quote_is_never_bought_at_the_open(world):
    """Armed before the open: at 09:30 the reply is stamped "now" but the option's
    own quote time is still yesterday's close. It waits for today's first quote."""
    world.now = datetime(2026, 11, 13, 8, 0, 0, tzinfo=ET)
    trader = world.trader()
    world.set(100.0)
    trader.start("NVDA", "CALL")
    yesterday = datetime(2026, 11, 12, 16, 0, 0, tzinfo=ET).timestamp()
    world.quotes[CALL]["quoteAt"] = yesterday
    world.now = datetime(2026, 11, 13, 9, 30, 0, tzinfo=ET)
    for _ in range(4):
        world.step(trader)
    run = run_of(trader)
    assert run["open"] is None and run["status"] == "waiting"
    assert run["note"] == "Waiting for today's first quote on the 104 Call"
    world.quotes[CALL]["quoteAt"] = datetime(2026, 11, 13, 9, 29, 59, tzinfo=ET).timestamp()   # a pre-open quote
    world.step(trader)
    assert run_of(trader)["open"] is None
    world.quotes[CALL].pop("quoteAt")                         # today's first real quote
    world.step(trader)
    assert run_of(trader)["open"]["entry"] == 1.1


def test_a_holidays_frozen_quotes_are_never_traded(world):
    world.now = datetime(2026, 11, 16, 9, 30, 0, tzinfo=ET)   # a weekday with no market: nothing quotes all day
    trader = world.trader()
    frozen = datetime(2026, 11, 13, 16, 0, 0, tzinfo=ET).timestamp()
    world.quotes["NVDA"] = {"last": 100.0, "quoteAt": frozen}
    world.quotes[CALL] = {"bid": 1.0, "ask": 1.1, "quoteAt": frozen}
    trader.start("NVDA", "CALL")
    for _ in range(6):
        world.step(trader)
    run = run_of(trader)
    assert run["open"] is None and run["note"] == "Waiting for today's first quote on NVDA"
    world.quotes["NVDA"] = {"last": 100.0, "quoteAt": None}   # a stock quote with no time is taken as it is
    for _ in range(3):
        world.step(trader)
    run = run_of(trader)
    assert run["open"] is None and run["note"] == "Waiting for today's first quote on the 104 Call"


def test_a_quote_older_than_60_seconds_is_not_used_to_buy_or_sell(world):
    trader = world.trader()
    world.set(100.0)
    trader.start("NVDA", "CALL")
    world.step(trader)
    world.age = 61.0
    world.step(trader)
    run = run_of(trader)
    assert run["open"] is None and "no quote under 60 s old" in run["note"]
    world.age = 59.0
    world.step(trader)
    world.step(trader)
    stop = run_of(trader)["open"]["stopStock"]
    world.set(stop - 1, bid=0.4, ask=0.5)
    world.age = 61.0
    world.step(trader)
    assert run_of(trader)["open"]["held"] == 3
    world.quotes["NVDA"]["quoteAt"] = world.now.timestamp() + 9   # the stock fresh, the option 61 s old
    world.step(trader)
    run = run_of(trader)
    assert run["open"]["held"] == 3
    assert run["note"] == f"Stop reached at {stop:.2f}: Waiting for a fresh quote on the 104 Call (no quote under 60 s old)"
    world.age = 1.0
    world.quotes["NVDA"].pop("quoteAt")
    world.step(trader)
    assert run_of(trader)["open"] is None and run_of(trader)["trades"][0]["pl"] == -210.0
    assert trader.snapshot()["quoteSeconds"] == 60.0


def test_a_server_without_quote_times_never_trades(world):
    world.timed = False
    trader = world.trader()
    world.set(100.0)
    trader.start("NVDA", "CALL")
    for _ in range(4):
        world.step(trader)
    run = run_of(trader)
    assert run["open"] is None and run["note"] == "Waiting for quote times (restart needed)"
    world.timed = True
    world.step(trader)
    world.step(trader)
    stop = run_of(trader)["open"]["stopStock"]
    world.timed = False
    world.set(stop - 1, bid=0.4, ask=0.5)
    world.step(trader)
    run = run_of(trader)
    assert run["open"]["held"] == 3 and run["note"] == "Waiting for quote times (restart needed)"


def _from_another_thread(call):
    """Run `call` on another thread; (finished within 2 s, its result)."""
    box = {}
    thread = threading.Thread(target=lambda: box.update(out=call()), daemon=True)
    thread.start()
    thread.join(2.0)
    return not thread.is_alive(), box.get("out")


def test_the_page_and_the_buttons_are_not_blocked_while_quotes_are_fetched(world):
    trader = bought(world)
    seen = []
    world.during = lambda: seen.append(_from_another_thread(trader.snapshot)[0])
    world.set(100.4, bid=1.3, ask=1.4)
    world.step(trader)
    assert seen == [True]                                     # the read answered during the quote call
    seen.clear()
    world.during = lambda: seen.append(_from_another_thread(lambda: trader.stop("NVDA-CALL"))[0])
    world.step(trader)                                        # Stop pressed mid-call: it returns at once ...
    assert seen == [True]
    run = run_of(trader)                                      # ... and that same tick sells at the fresh bid
    assert run["status"] == "stopped" and run["trades"][0]["reason"] == "Stopped by you: sold 3 at the bid $1.30."


def test_a_run_reset_or_stopped_while_quotes_are_fetched_is_left_alone(world):
    trader = world.trader()
    world.set(100.0)
    trader.start("NVDA", "CALL")
    world.step(trader)                                        # picked: the next tick would buy
    world.during = lambda: _from_another_thread(lambda: trader.stop("NVDA-CALL"))
    world.step(trader)
    run = run_of(trader)
    assert run["open"] is None and run["status"] == "stopped" and run["tradeCount"] == 0
    world.during = None
    trader2 = bought(World(world.dir.parent / "r"))
    w2 = World(world.dir.parent / "r")
    w2.now = world.now
    held = bought(w2)
    stop = run_of(held)["open"]["stopStock"]
    w2.set(stop - 1, bid=0.4, ask=0.5)
    w2.during = lambda: _from_another_thread(lambda: held.reset("NVDA-CALL"))
    w2.step(held)
    run = run_of(held)                                        # reset mid-call: the old trade is not sold into the fresh account
    assert run["open"] is None and run["trades"] == [] and run["balance"] == 10000.0 and run["status"] == "idle"
    assert trader2 is not None


def test_the_quote_call_has_its_own_short_timeout(monkeypatch):
    from momx import option_track
    asked = {}

    def fake(url, timeout=40.0):
        asked.update(url=url, timeout=timeout)
        return {"asOf": 0, "quotes": {}}

    monkeypatch.setattr(option_track, "_http_json", fake)
    ticker_trader._default_quotes([CALL, "NVDA"])
    assert asked["timeout"] == 5.0 == ticker_trader.FETCH_SECONDS
    assert asked["url"] == option_track.OPTION_QUOTES_URL + "NVDA%20%20261120C00104000,NVDA"


# ---- account size (2026-11-13: "So I Change it 10k,5k, 2k or 100K", "What ever I want") ----

def test_the_account_size_is_picked_at_start_and_defaults_to_10000(world):
    trader = world.trader()
    run = trader.start("nvda", "CALL", 5000)
    assert run["balance"] == 5000.0 and run["startBalance"] == 5000.0 and run["net"] == 0
    world.chains["AMD"] = chain()
    other = trader.start("amd", "CALL")
    assert other["balance"] == 5000.0 and other["startBalance"] == 5000.0       # the same account, not a second one
    assert trader.start("nvda", "PUT", "2500.4")["startBalance"] == 5000.0       # a later ticker cannot change the size
    fresh = TickerTrader(world.dir.parent / "fresh", quotes_fetch=world.fetch, chain_fetch=world.chain_of, clock=lambda: world.now)
    assert fresh.start("nvda", "CALL")["startBalance"] == 10000.0               # no size named: $10,000
    whole = TickerTrader(world.dir.parent / "whole", quotes_fetch=world.fetch, chain_fetch=world.chain_of, clock=lambda: world.now)
    assert whole.start("nvda", "CALL", "2500.4")["startBalance"] == 2500.0      # whole dollars
    again = world.trader()                                                     # saved and reloaded
    assert run_of(again)["startBalance"] == 5000.0


def test_bad_account_sizes_are_refused_with_a_plain_message(world):
    trader = world.trader()
    for bad in (499, 1_000_001, "abc", "", True, float("nan"), -5000):
        with pytest.raises(TraderError) as err:
            trader.start("nvda", "CALL", bad)
        assert err.value.status == 400 and "Account size" in err.value.message
    assert trader.snapshot()["runs"] == []
    trader.start("nvda", "CALL", 500)
    trader.reset("NVDA-CALL", 1_000_000)
    with pytest.raises(TraderError) as err:
        trader.reset("NVDA-CALL", 100)
    assert err.value.status == 400 and run_of(trader)["startBalance"] == 1_000_000.0


def test_reset_starts_fresh_at_the_new_size_and_net_follows_it(world):
    trader = bought(world)
    trader.reset("NVDA-CALL", 2000)
    run = run_of(trader)
    assert run["balance"] == 2000.0 and run["startBalance"] == 2000.0 and run["net"] == 0
    assert run["open"] is None and run["trades"] == [] and run["status"] == "idle"
    assert "fresh $2,000" in run["note"]
    trader.reset("NVDA-CALL")                       # no size: keeps the account's own starting size
    assert run_of(trader)["startBalance"] == 2000.0


def test_a_state_file_from_before_sizes_still_loads_at_10000(world):
    world.dir.mkdir(parents=True)
    won = {"id": "NVDA-CALL-1-1", "day": "2026-11-12", "status": "closed", "pl": 250.0, "qty": 3, "entry": 1.0}
    old = {"id": "NVDA-CALL", "ticker": "NVDA", "side": "CALL", "status": "idle", "balance": 10250.0,
           "open": None, "trades": [won], "pick": None}
    (world.dir / "state.json").write_text(json.dumps({"version": 1, "runs": {"NVDA-CALL": old}}), encoding="utf-8")
    run = run_of(world.trader())
    assert run["startBalance"] == 10000.0 and run["net"] == 250.0 and run["balance"] == 10250.0


def test_the_ten_percent_cap_follows_the_account_size(tmp_path):
    small = World(tmp_path / "a")
    trader = small.trader()
    small.set(100.0, bid=5.9, ask=6.0)
    trader.start("nvda", "CALL", 500)                # $600 a contract: more than the whole $500 account
    small.step(trader)
    small.step(trader)
    run = run_of(trader)
    assert run["open"] is None and run["status"] == "idle"
    assert "one contract costs $600, more than the $500 cash left in the account" in run["note"]
    fits = World(tmp_path / "b")
    trader2 = fits.trader()
    fits.set(100.0, bid=1.4, ask=1.5)
    trader2.start("nvda", "CALL", 2000)
    fits.step(trader2)
    fits.step(trader2)
    assert run_of(trader2)["open"]["qty"] == 1


# ---- one account for every ticker (2026-11-16: "why each trade 2k ?", "2k account reset but it will reduce
# amount so I know how my account size in real loss or profit") ----

AMD_CALL = "AMD   261120C00104000"


def amd_chain():
    doc = chain()
    for row in doc["selectedExpiryChainRows"]:
        row["symbol"] = row["symbol"].replace("NVDA ", "AMD  ")
    return doc


def two_tickers(tmp_path, size=2000, nvda_ask=0.72, amd_ask=4.4):
    world = World(tmp_path / "shared")
    world.chains["AMD"] = amd_chain()
    trader = world.trader()
    world.set(100.0, bid=nvda_ask - 0.02, ask=nvda_ask)
    world.quotes["AMD"] = {"last": 100.0}
    world.quotes[AMD_CALL] = {"bid": amd_ask - 0.1, "ask": amd_ask}
    trader.start("nvda", "CALL", size)
    world.step(trader)
    world.step(trader)
    trader.start("amd", "CALL")
    world.step(trader)
    world.step(trader)
    return world, trader


def test_every_ticker_spends_from_the_same_account_and_a_buy_takes_the_cash_down(tmp_path):
    world, trader = two_tickers(tmp_path)                    # his morning: a $144 trade, then a $440 one, on $2,000
    nvda, amd = run_of(trader), run_of(trader, "AMD-CALL")
    assert nvda["open"]["qty"] == 2 and nvda["open"]["cost"] == 144.0
    assert amd["open"]["qty"] == 1 and amd["open"]["cost"] == 440.0
    account = trader.snapshot()["account"]
    assert account["startBalance"] == 2000.0 and account["cash"] == 1416.0 and account["invested"] == 584.0
    assert account["openTrades"] == 2 and account["realized"] == 0.0
    # Both runs show the same account: its cash and its starting size.
    assert nvda["balance"] == amd["balance"] == 1416.0 and nvda["startBalance"] == amd["startBalance"] == 2000.0
    assert nvda["account"] == amd["account"] == account


def test_the_account_value_follows_the_open_trades_last_bid_and_a_sale_puts_the_money_back(tmp_path):
    world, trader = two_tickers(tmp_path)
    world.step(trader)                                       # holding: each open trade now carries its bid
    account = trader.snapshot()["account"]
    # 2 x $0.70 bid + 1 x $4.30 bid = $570 for what cost $584: the account is worth $14 less.
    assert account["openValue"] == 570.0 and account["value"] == 1986.0 and account["net"] == -14.0
    # Each ticker's own open profit at that bid (2026-11-18 "show pnl next to tickers"): the two add up to the account's.
    nvda, amd = run_of(trader), run_of(trader, "AMD-CALL")
    assert nvda["openPl"] == -4.0 and amd["openPl"] == -10.0 and nvda["net"] == amd["net"] == 0
    assert nvda["liveNet"] == -4.0 and amd["liveNet"] == -10.0
    trader.stop("AMD-CALL")
    world.step(trader)                                       # sold 1 at the $4.30 bid: -$10
    account = trader.snapshot()["account"]
    amd = run_of(trader, "AMD-CALL")
    assert amd["trades"][0]["pl"] == -10.0 and amd["net"] == -10.0 and run_of(trader)["net"] == 0
    assert amd["openPl"] is None and amd["liveNet"] == -10.0                    # sold: nothing open, the loss is banked
    assert account["cash"] == 1846.0 and account["invested"] == 144.0 and account["realized"] == -10.0
    assert amd["trades"][0]["balanceAfter"] == 1990.0        # the account after that trade, open trades at cost


def test_two_trades_cannot_spend_the_same_cash(tmp_path):
    # $600 account: the first trade takes $440, so the second ($440 again) no longer fits the $160 left.
    world, trader = two_tickers(tmp_path, size=600, nvda_ask=4.4, amd_ask=4.4)
    assert run_of(trader)["open"]["cost"] == 440.0
    amd = run_of(trader, "AMD-CALL")
    assert amd["open"] is None and amd["status"] == "idle"
    assert amd["note"] == "Not bought: one contract costs $440, more than the $160 cash left in the account."
    assert trader.snapshot()["account"]["cash"] == 160.0


def test_fewer_contracts_when_the_cash_left_is_short_and_the_trade_says_so(tmp_path):
    # $1,000 account: $920 is tied up. 10% would allow 2 x $0.45, but only $80 cash is left: one.
    world = World(tmp_path / "short")
    world.chains["AMD"] = amd_chain()
    trader = world.trader()
    world.set(100.0, bid=9.1, ask=9.2)                       # one $920 contract (over 10%: bought once)
    world.quotes["AMD"] = {"last": 100.0}
    world.quotes[AMD_CALL] = {"bid": 0.4, "ask": 0.45}
    trader.start("nvda", "CALL", 1000)
    world.step(trader)
    world.step(trader)
    trader.start("amd", "CALL")
    world.step(trader)
    world.step(trader)
    amd = run_of(trader, "AMD-CALL")["open"]
    assert amd["qty"] == 1 and "1 not 3: that is all the cash left in the account buys." in amd["why"]
    assert run_of(trader)["open"]["cost"] == 920.0 and trader.snapshot()["account"]["cash"] == 35.0


def test_reset_starts_the_whole_account_fresh_for_every_ticker(tmp_path):
    world, trader = two_tickers(tmp_path)
    out = trader.reset("AMD-CALL", 5000)
    assert out["id"] == "AMD-CALL" and out["balance"] == 5000.0
    for run in trader.snapshot()["runs"]:
        assert run["open"] is None and run["trades"] == [] and run["status"] == "idle" and "fresh $5,000" in run["note"]
    account = trader.snapshot()["account"]
    assert account["startBalance"] == account["cash"] == account["value"] == 5000.0 and account["net"] == 0
    assert trader.reset(None, 2000) is None and trader.snapshot()["account"]["cash"] == 2000.0   # from the list page
    with pytest.raises(TraderError) as err:
        trader.reset("ZZZ-CALL", 2000)
    assert err.value.status == 404
    again = world.trader()                                   # saved and reloaded
    assert again.snapshot()["account"]["startBalance"] == 2000.0


def test_his_file_from_this_morning_becomes_one_2000_account(world):
    """Two runs saved with $2,000 each (SPY Put open at $144, LLY idle): one $2,000 account, $1,856 cash."""
    world.dir.mkdir(parents=True)
    held = {"id": "NVDA-PUT-1-1", "day": "2026-11-13", "ticker": "NVDA", "side": "PUT", "contract": PUT, "strike": 96, "expiry": EXPIRY,
            "qty": 2, "held": 2, "split": [1, 1, 0], "entry": 0.72, "entrySpot": 100.0, "cost": 144.0, "pl": 0.0, "status": "open",
            "stopStock": 104.0, "stopStart": 104.0, "stopKind": "stop", "t1": 98.0, "t2": 96.0, "t3": 94.0,
            "hits": [], "sells": [], "events": [], "targets": []}
    runs = {
        "NVDA-PUT": {"id": "NVDA-PUT", "ticker": "NVDA", "side": "PUT", "status": "open", "balance": 2000.0, "startBalance": 2000.0,
                     "createdAt": "2026-11-13T09:30:00-05:00", "open": held, "trades": [], "pick": None},
        "AMD-CALL": {"id": "AMD-CALL", "ticker": "AMD", "side": "CALL", "status": "idle", "balance": 2000.0, "startBalance": 2000.0,
                     "createdAt": "2026-11-13T09:36:00-05:00", "open": None, "trades": [], "pick": None},
    }
    (world.dir / "state.json").write_text(json.dumps({"version": 1, "runs": runs}), encoding="utf-8")
    account = world.trader().snapshot()["account"]
    assert account["startBalance"] == 2000.0 and account["cash"] == 1856.0 and account["invested"] == 144.0


# ---- 2026-11-24: the option stop. The stock stop is a delta/gamma guess with no time decay and no spread in
# ---- it, so the "option -50%" stop sold NVDA at -63% and AVGO at -92%. The option's own bid is checked too.

@pytest.mark.parametrize("paid,level", [(0.70, 0.35), (0.66, 0.33), (0.65, 0.32), (1.10, 0.55), (0.29, 0.14), (0.01, 0.0)])
def test_the_option_stop_is_the_highest_cent_that_is_down_half_or_more(paid, level):
    assert ticker_trader.option_stop({"entry": paid}) == level
    assert level <= paid * 0.5 + 1e-9                         # never a price that is down less than 50%
    assert ticker_trader.option_stop({"entry": paid, "stopOption": 0.2}) == 0.2      # the level saved at the buy wins
    assert ticker_trader.option_stop({}) is None


def test_the_option_down_half_is_sold_while_the_stock_is_still_above_its_stop(world):
    trader = bought(world)                                    # 3 at the ask $1.10
    trade = run_of(trader)["open"]
    assert trade["stopOption"] == 0.55 and trade["stopStock"] < 99.9
    world.set(99.9, bid=0.56, ask=0.66)                       # down 49%: still held
    world.step(trader)
    assert run_of(trader)["open"]["held"] == 3 and run_of(trader)["note"] == "In a trade: holding 3 of 3"
    world.set(99.9, bid=0.55, ask=0.65)                       # down 50% on the bid, the stock nowhere near its stop
    world.step(trader)
    # 2026-11-25 (changed on purpose): one check under the stop sells nothing; the note says what happens next.
    run = run_of(trader)
    assert run["open"]["held"] == 3 and run["trades"] == [] and run["open"]["stopChecks"] == 1
    assert run["note"] == ("The option's bid $0.55 is down 50% from the $1.10 paid, at the 50% option stop: "
                           "sold if the next price check says the same. Holding 3 of 3.")
    world.step(trader)                                        # the second check in a row: sold
    run = run_of(trader)
    sold = run["trades"][0]
    assert "stopChecks" not in sold
    assert run["open"] is None and run["status"] == "idle"
    assert sold["reason"] == "Option stop: the option's bid $0.55 is down 50% from the $1.10 paid (the stop is 50%), sold 3 at $0.55."
    assert sold["stopFired"] == "option" and sold["stopLossPct"] == 50 and sold["pl"] == -165.0 and sold["plPct"] == -50.0
    assert sold["hits"] == [] and sold["stopKind"] == "stop" and sold["stopStock"] == sold["stopStart"]


def test_his_nvda_morning_is_sold_near_half_not_at_minus_63(tmp_path):
    # 2026-11-19: 162.5 Call bought at $0.70 with NVDA at 155.74; the stock stop (153.02) was reached an hour later
    # with the bid at $0.26 (-63%). The option's own bid passes $0.35 long before the stock gets there.
    world = World(tmp_path)
    trader = bought(world, ask=0.70)
    stop = run_of(trader)["open"]["stopStock"]
    for bid in (0.52, 0.41, 0.37):
        world.set(stop + 0.8, bid=bid, ask=bid + 0.02)
        world.step(trader)
        assert run_of(trader)["open"]["held"] == 3
    world.set(stop + 0.5, bid=0.34, ask=0.36)
    world.step(trader)
    assert run_of(trader)["open"]["held"] == 3                # 2026-11-25 (changed on purpose): the first check under $0.35
    world.step(trader)                                        # the second in a row sells
    sold = run_of(trader)["trades"][0]
    assert sold["sells"] == [{"at": sold["closedAt"], "qty": 3, "price": 0.34, "pl": -108.0}]
    assert sold["reason"] == "Option stop: the option's bid $0.34 is down 51% from the $0.70 paid (the stop is 50%), sold 3 at $0.34."
    assert sold["plPct"] == -51.4


def test_the_option_stop_needs_no_stock_price(world):
    trader = bought(world)
    world.quotes.pop("NVDA")                                  # the stock's quote is missing this check
    world.quotes[CALL] = {"bid": 0.4, "ask": 0.5}
    world.step(trader)
    # 2026-11-25 (changed on purpose): two checks in a row. The first says so even with no stock price.
    assert run_of(trader)["note"].startswith("The option's bid $0.40 is down 64% from the $1.10 paid, at the 50% option stop")
    world.step(trader)
    sold = run_of(trader)["trades"][0]
    assert sold["stopFired"] == "option" and sold["reason"].startswith("Option stop: the option's bid $0.40 is down 64% from the $1.10 paid")


def test_the_stock_stop_says_the_real_loss_and_is_named_when_both_fire(world):
    trader = bought(world)
    stop = run_of(trader)["open"]["stopStock"]
    world.set(stop - 0.05, bid=0.4, ask=0.5)
    world.step(trader)
    sold = run_of(trader)["trades"][0]
    assert sold["reason"] == f"Stop: stock traded through {stop:.2f}, sold 3 at $0.40, down 64% from the $1.10 paid."
    assert sold["stopFired"] == "stock" and sold["stopLossPct"] == 64


def test_the_option_stop_keeps_working_after_t1_and_leaves_the_break_even_move_alone(world):
    trader = bought(world)
    world.set(102.1, bid=1.8, ask=1.9)                        # T1: one sold, stop to break-even
    world.step(trader)
    trade = run_of(trader)["open"]
    assert trade["held"] == 2 and trade["stopKind"] == "break-even" and trade["stopStock"] == trade["entrySpot"]
    world.set(100.6, bid=0.5, ask=0.6)                        # the stock is above break-even, the option is down 55%
    world.step(trader)
    assert run_of(trader)["open"]["held"] == 2                # 2026-11-25 (changed on purpose): the first of two checks
    world.step(trader)
    sold = run_of(trader)["trades"][0]
    assert sold["reason"] == ("T1 hit: sold 1 at $1.80, stop to break-even. "
                              "Option stop: the option's bid $0.50 is down 55% from the $1.10 paid (the stop is 50%), sold 2 at $0.50.")
    assert sold["stopFired"] == "option" and sold["pl"] == 70.0 - 120.0


def test_the_option_stop_fires_before_a_target_reached_on_the_same_check(world):
    trader = bought(world)
    world.set(102.1, bid=0.3, ask=0.4)                        # T1's stock price, but the option is down 73%
    world.step(trader)
    # 2026-11-25 (changed on purpose): the first check under the stop sells nothing, and T1 does not sell at that bid either.
    held = run_of(trader)["open"]
    assert held["held"] == 3 and held["hits"] == [] and held["stopKind"] == "stop"
    world.step(trader)
    sold = run_of(trader)["trades"][0]
    assert sold["hits"] == [] and sold["stopFired"] == "option" and sold["sells"][0]["qty"] == 3


def test_a_put_is_sold_on_its_own_bid_too(world):
    trader = bought(world, side="PUT", contract=PUT)
    world.set(100.1, bid=0.5, ask=0.6, contract=PUT)
    world.step(trader)
    assert run_of(trader, "NVDA-PUT")["open"]["held"] == 3    # 2026-11-25 (changed on purpose): the first of two checks
    world.step(trader)
    sold = run_of(trader, "NVDA-PUT")["trades"][0]
    assert sold["reason"] == "Option stop: the option's bid $0.50 is down 55% from the $1.10 paid (the stop is 50%), sold 3 at $0.50."


def test_a_trade_saved_before_the_option_stop_gets_it_from_its_entry(world):
    trader = bought(world)
    state = json.loads((world.dir / "state.json").read_text(encoding="utf-8"))
    state["runs"]["NVDA-CALL"]["open"].pop("stopOption")      # a file written by the old engine
    (world.dir / "state.json").write_text(json.dumps(state), encoding="utf-8")
    again = world.trader()
    world.set(100.0, bid=0.55, ask=0.65)
    world.step(again)
    world.step(again)                                         # 2026-11-25 (changed on purpose): two checks in a row
    assert run_of(again)["trades"][0]["stopFired"] == "option"


def test_a_dead_quote_is_said_out_loud_and_never_reads_as_in_a_trade(world):
    trader = bought(world)
    world.set(100.0, bid=0.9, ask=1.0)
    world.step(trader)
    world.quotes.pop(CALL)                                    # the option's quote is gone: no bid, nothing to check
    world.step(trader)
    run = run_of(trader)
    assert run["note"] == "In a trade: holding 3 of 3" and run["quoteDead"] is False     # one missed check is not dead
    for _ in range(12):                                       # two minutes with no usable bid
        world.step(trader)
    run = run_of(trader)
    assert run["quoteDead"] is True and run["open"]["held"] == 3 and run["open"]["bid"] == 0.9
    assert run["note"] == "No live price on the 104 Call for 2 min: the option stop cannot be checked. Still holding 3 of 3."
    stop = run["open"]["stopStock"]
    world.quotes["NVDA"] = {"last": stop - 0.5}               # the stock stop is reached and there is still no bid
    world.step(trader)
    run = run_of(trader)
    assert run["open"]["held"] == 3 and run["quoteDead"] is True
    assert run["note"] == (f"Stop reached at {stop:.2f}, but there has been no live price on the 104 Call for 2 min, "
                           "so nothing can be sold. Still holding 3.")
    world.quotes[CALL] = {"bid": 0.2, "ask": 0.3}             # the quote is back: sold at the real bid, the loss said
    world.step(trader)
    run = run_of(trader)
    assert run["quoteDead"] is False and run["open"] is None
    assert run["trades"][0]["reason"] == f"Stop: stock traded through {stop:.2f}, sold 3 at $0.20, down 82% from the $1.10 paid."
    assert "quietSince" not in run["trades"][0]


def test_a_quote_that_comes_back_clears_the_dead_quote_warning(world):
    trader = bought(world)
    world.quotes.pop(CALL)
    for _ in range(14):
        world.step(trader)
    assert run_of(trader)["quoteDead"] is True
    world.quotes[CALL] = {"bid": 0.9, "ask": 1.0}
    world.step(trader)
    run = run_of(trader)
    assert run["quoteDead"] is False and run["note"] == "In a trade: holding 3 of 3" and "quietSince" not in run["open"]


def test_an_old_quote_counts_as_dead_too_and_a_fresh_one_with_no_bid_is_called_that(world):
    trader = bought(world)
    stop = run_of(trader)["open"]["stopStock"]
    world.quotes["NVDA"] = {"last": stop - 0.5, "quoteAt": None}
    world.quotes[CALL] = {"ask": 0.3, "bid": None}            # a fresh quote with an ask and no bid at all
    world.step(trader)
    assert run_of(trader)["note"] == f"Stop reached at {stop:.2f}: No buyer is bidding on the 104 Call right now: waiting for a bid"
    # 2026-11-25: the sentence names the side that is really missing. A bid with no ask is "no seller", never "no buyer".
    world.quotes[CALL] = {"bid": 0.2, "ask": 0.0}
    world.step(trader)
    assert run_of(trader)["note"] == (f"Stop reached at {stop:.2f}: No seller is asking a price on the 104 Call right now: "
                                      "waiting for a full quote")
    world.quotes[CALL] = {"bid": None, "ask": None}           # a fresh quote with neither side
    world.step(trader)
    assert run_of(trader)["note"] == f"Stop reached at {stop:.2f}: No price on the 104 Call right now: waiting for one"
    world.quotes.pop(CALL)                                    # no quote at all (what the quote route really sends): no reason claimed
    world.step(trader)
    note = run_of(trader)["note"]
    assert note == f"Stop reached at {stop:.2f}: Waiting for a fresh quote on the 104 Call (no quote under 60 s old)"
    assert "buyer" not in note and "seller" not in note and run_of(trader)["open"]["held"] == 3
    world.quotes[CALL] = {"bid": 0.2, "ask": 0.3, "quoteAt": world.now.timestamp() - 100}    # a quote that stopped updating
    for _ in range(13):
        world.step(trader)
    run = run_of(trader)
    assert run["open"]["held"] == 3 and run["quoteDead"] is True and "no live price on the 104 Call for 2 min" in run["note"]


# ---- 2026-11-25 (round 2): two checks in a row, the entry guard, the dead-quote note with no stock price ----

def test_one_bad_quote_followed_by_a_normal_one_does_not_sell(world):
    trader = bought(world)                                    # 3 at $1.10: the option stop is a bid of $0.55
    assert ticker_trader.OPTION_STOP_CHECKS == 2
    world.set(100.0, bid=0.2, ask=1.0)                        # one bad tick on a thin option
    world.step(trader)
    run = run_of(trader)
    assert run["open"]["held"] == 3 and run["open"]["stopChecks"] == 1 and run["trades"] == []
    world.set(100.0, bid=0.95, ask=1.05)                      # the next quote is normal again
    world.step(trader)
    run = run_of(trader)
    assert run["open"]["held"] == 3 and "stopChecks" not in run["open"] and run["note"] == "In a trade: holding 3 of 3"
    assert run["trades"] == [] and run["balance"] == 9670.0
    world.set(100.0, bid=0.3, ask=1.0)                        # a second bad tick later is the FIRST of a new pair
    world.step(trader)
    assert run_of(trader)["open"]["held"] == 3 and run_of(trader)["open"]["stopChecks"] == 1
    world.set(100.0, bid=0.31, ask=1.0)                       # and the one right after it sells, at this check's bid
    world.step(trader)
    sold = run_of(trader)["trades"][0]
    assert sold["reason"] == "Option stop: the option's bid $0.31 is down 72% from the $1.10 paid (the stop is 50%), sold 3 at $0.31."
    assert sold["stopFired"] == "option" and sold["stopLossPct"] == 72 and "stopChecks" not in sold


def test_a_check_with_no_bid_neither_counts_nor_clears_the_option_stop_count(world):
    trader = bought(world)
    world.set(100.0, bid=0.5, ask=0.6)
    world.step(trader)
    assert run_of(trader)["open"]["stopChecks"] == 1
    world.quotes.pop(CALL)                                    # no quote on this check: nothing to judge
    world.step(trader)
    assert run_of(trader)["open"]["held"] == 3 and run_of(trader)["open"]["stopChecks"] == 1
    world.set(100.0, bid=0.5, ask=0.6)                        # the next usable bid is still under the stop: sold
    world.step(trader)
    assert run_of(trader)["trades"][0]["stopFired"] == "option"


def test_the_stock_stop_still_sells_on_one_check_and_a_pending_option_check_does_not_block_it(world):
    trader = bought(world)
    stop = run_of(trader)["open"]["stopStock"]
    world.set(stop + 0.5, bid=0.5, ask=0.6)                   # the option stop's first check
    world.step(trader)
    assert run_of(trader)["open"]["stopChecks"] == 1
    world.set(stop - 0.05, bid=0.9, ask=1.0)                  # the stock goes through its stop: sold at once, by the stock stop
    world.step(trader)
    sold = run_of(trader)["trades"][0]
    assert sold["stopFired"] == "stock" and "stopChecks" not in sold
    assert sold["reason"] == f"Stop: stock traded through {stop:.2f}, sold 3 at $0.90, down 18% from the $1.10 paid."


def _armed(world, bid, ask):
    trader = world.trader()
    world.set(100.0, bid=bid, ask=ask)
    trader.start("nvda", "CALL")
    world.step(trader)      # picks the contract
    world.step(trader)      # would buy at its ask
    return trader


def test_a_contract_whose_bid_is_already_at_the_option_stop_is_not_bought(world):
    trader = _armed(world, bid=0.10, ask=0.20)                # the buyers are already 50% under the asking price
    run = run_of(trader)
    assert run["open"] is None and run["status"] == "idle" and run["trades"] == [] and run["tradeCount"] == 0
    assert run["note"] == ("Not bought: the 104 Call's buyers ($0.10) are already 50% under the asking price ($0.20), "
                           "so it would be sold at a loss at once.")
    account = trader.snapshot()["account"]
    assert account["cash"] == 10000.0 and account["invested"] == 0.0 and account["openTrades"] == 0
    world.step(trader)                                        # not bought means not bought: no retry by itself
    assert run_of(trader)["open"] is None and run_of(trader)["status"] == "idle"
    world.set(100.0, bid=0.15, ask=0.20)                      # a normal spread; he taps Trade again
    trader.again("NVDA-CALL")
    world.step(trader)
    world.step(trader)
    assert run_of(trader)["open"]["entry"] == 0.2 and run_of(trader)["open"]["stopOption"] == 0.1


def test_a_zero_bid_contract_is_not_bought(world):
    trader = _armed(world, bid=0.0, ask=0.20)
    run = run_of(trader)
    assert run["open"] is None and run["status"] == "idle"
    assert run["note"] == ("Not bought: nobody is bidding on the 104 Call ($0.00 against the $0.20 asking price), "
                           "so it would be sold at a loss at once.")


@pytest.mark.parametrize("bid, ask, buys", [(0.11, 0.20, True), (0.10, 0.20, False), (0.56, 1.10, True), (0.55, 1.10, False),
                                            (0.33, 0.65, True), (0.32, 0.65, False), (0.0, 0.01, False)])
def test_the_entry_guard_is_exactly_the_option_stop_for_that_buy(tmp_path, bid, ask, buys):
    trader = _armed(World(tmp_path), bid=bid, ask=ask)
    run = run_of(trader)
    assert (run["open"] is not None) is buys
    if buys:
        assert run["open"]["stopOption"] < bid                # so the first check after the buy cannot fire the option stop
    else:
        assert run["note"].startswith("Not bought: ") and "sold at a loss at once" in run["note"]


def test_a_quote_with_an_asking_price_and_no_bid_is_not_bought_and_waits(world):
    trader = world.trader()
    world.quotes["NVDA"] = {"last": 100.0}
    world.quotes[CALL] = {"ask": 1.1}                         # not a shape today's quote route sends; never bought blind
    trader.start("nvda", "CALL")
    world.step(trader)
    world.step(trader)
    run = run_of(trader)
    assert run["open"] is None and run["status"] == "waiting"
    assert run["note"] == "Waiting for a buyer's price on the 104 Call: its quote has an asking price only"
    world.quotes[CALL] = {"bid": 1.0, "ask": 1.1}
    world.step(trader)
    assert run_of(trader)["open"]["entry"] == 1.1


def test_with_every_quote_gone_the_dead_quote_note_still_shows(world):
    """Round 1 answered "Waiting for a fresh quote on NVDA" first, so the loud note never showed with the stock missing too."""
    trader = bought(world)
    world.set(100.0, bid=0.9, ask=1.0)
    world.step(trader)
    world.quotes.clear()                                      # the option AND the stock stop quoting
    world.step(trader)
    run = run_of(trader)
    assert run["quoteDead"] is False and run["note"] == "Waiting for a fresh quote on NVDA (no quote under 60 s old)"
    for _ in range(12):                                       # two minutes of nothing
        world.step(trader)
    run = run_of(trader)
    assert run["quoteDead"] is True and run["open"]["held"] == 3 and run["open"]["bid"] == 0.9
    assert run["note"] == ("No live price on the 104 Call for 2 min, and none on NVDA either: neither stop can be checked. "
                           "Still holding 3 of 3.")
    account = trader.snapshot()["account"]
    assert account["oldPriceTrades"] == 1 and account["openTrades"] == 1 and run["account"]["oldPriceTrades"] == 1
    world.quotes["NVDA"] = {"last": 100.0}                    # the stock comes back, the option does not
    world.step(trader)
    assert run_of(trader)["note"] == "No live price on the 104 Call for 2 min: the option stop cannot be checked. Still holding 3 of 3."
    world.quotes[CALL] = {"bid": 0.9, "ask": 1.0}             # the option is back: nothing is marked old any more
    world.step(trader)
    assert run_of(trader)["quoteDead"] is False and trader.snapshot()["account"]["oldPriceTrades"] == 0


def test_the_dead_quote_clock_starts_again_each_day(world):
    trader = bought(world)
    world.quotes.pop(CALL)
    world.now = datetime(2026, 11, 13, 15, 59, 0, tzinfo=ET)
    world.step(trader)                                        # no bid at 15:59: nothing is due, it is held
    assert run_of(trader)["open"]["held"] == 3
    world.now = datetime(2026, 11, 16, 9, 30, 0, tzinfo=ET)   # Monday's open
    world.step(trader)
    run = run_of(trader)
    assert run["quoteDead"] is False and run["open"]["held"] == 3
    assert not run["note"].startswith("Left open from an earlier day")


# ---- 2026-12-01: chart Entry runs (his exact contract, his limit price, his exit rule: momx/runner_exit.py) ----

from momx import runner_exit  # noqa: E402


def start_on_chart(trader, price=1.10, qty=3, stop_stock=97.5, ticker="NVDA", side="CALL", contract=CALL, strike=104):
    return trader.start_chart(ticker, side, contract=contract, strike=strike, expiry=EXPIRY, price=price, qty=qty,
                              stop_stock=stop_stock)


def chart_bought(world, price=1.10, qty=3, ask=1.10, stop_stock=97.5):
    trader = world.trader()
    start_on_chart(trader, price=price, qty=qty, stop_stock=stop_stock)
    world.set(100.0, bid=round(ask - 0.1, 2), ask=ask)
    world.step(trader)
    assert run_of(trader)["status"] == "open"
    return trader


def test_start_chart_waits_then_buys_at_the_ask_when_it_reaches_the_limit(world):
    chains_asked = []
    world.chain_of = lambda symbol: chains_asked.append(symbol) or chain()
    trader = world.trader()
    out = start_on_chart(trader, price=1.10, qty=3)
    started = int(world.now.timestamp())
    assert out["status"] == "waiting" and out["id"] == "NVDA-CALL"
    assert out["chart"] == {"entryId": f"NVDA-CALL-{started}", "contract": CALL, "strike": 104.0, "expiry": EXPIRY,
                            "limit": 1.1, "qty": 3, "stopStock": 97.5}
    assert trader.chart_run("NVDA-CALL") == out["chart"] and trader.chart_run("AAPL-CALL") is None
    world.set(100, bid=1.1, ask=1.2)
    world.step(trader)
    run = run_of(trader)
    assert run["status"] == "waiting" and run["open"] is None
    assert run["note"] == "Waiting: the ask $1.20 is above your $1.10 limit."
    world.set(100, bid=1.0, ask=1.08)
    world.step(trader)
    run = run_of(trader)
    trade = run["open"]
    assert run["status"] == "open" and trade["entry"] == 1.08 and trade["qty"] == 3 and trade["held"] == 3
    assert trade["mode"] == "chart" and trade["entryId"] == f"NVDA-CALL-{started}" and trade["limit"] == 1.1
    assert trade["contract"] == CALL and trade["strike"] == 104.0 and trade["expiry"] == EXPIRY
    assert trade["exit"] == runner_exit.new_state() and trade["split"] == [3] and trade["targets"] == []
    assert (trade["t1"], trade["t2"], trade["t3"]) == (None, None, None) and trade["stopStock"] == 97.5
    assert trade["stopOption"] == ticker_trader.option_stop({"entry": 1.08}) and trade["cost"] == 324.0
    assert trade["why"] == "From the chart: bought 3 at the ask $1.08 (your limit $1.10)."
    assert run["balance"] == 10000.0 - 324.0
    # The contract is given: no saved chain is read, and each tick asks for the contract and the ticker in one call.
    assert chains_asked == [] and len(world.calls) == 2 and all(set(c) == {CALL, "NVDA"} for c in world.calls)


HOLDING = "Already holding NVDA Call in the Ticker trader: stop it first."


# ---- 2026-12-07 every chart Entry is its own order: one Entry = one run ("slot") of the ticker+side group ----
# His words: "Not only same cons it will add different strike or different cons or different mid prize. Same as
# Webull." A new Entry never replaces, refuses or cancels what is waiting or held on that ticker and side.

def test_entry_next_to_held_trade_is_added(world):
    trader = chart_bought(world)                             # a chart trade is open (bought) on NVDA-CALL
    out = start_on_chart(trader, price=1.5)
    assert out["id"] == "NVDA-CALL-2" and out["status"] == "waiting" and out["chart"]["limit"] == 1.5
    assert (out["ticker"], out["side"]) == ("NVDA", "CALL")
    assert out["chart"]["entryId"].startswith("NVDA-CALL-2-") and "replaced" not in out
    held = run_of(trader)
    assert held["status"] == "open" and held["open"]["limit"] == 1.1 and held["open"]["held"] == 3
    page = World(world.dir.parent / "page")
    trader2 = bought(page)                                   # a Ticker-page trade is open on NVDA-CALL
    out = start_on_chart(trader2)
    assert out["id"] == "NVDA-CALL-2" and out["status"] == "waiting"
    assert "chart" not in run_of(trader2) and "mode" not in run_of(trader2)["open"]


def test_second_chart_entry_adds_a_slot_not_a_replace(world):
    trader = world.trader()
    first = start_on_chart(trader, price=1.96, qty=1)["chart"]
    asked = []
    out = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=2.75, qty=2,
                             stop_stock=96.0, replace=lambda old, why: asked.append((old, why)) or "held")
    chart = out["chart"]
    assert asked == []                                       # the replace argument is accepted and never used
    assert out["id"] == "NVDA-CALL-2" and chart["entryId"] == f"NVDA-CALL-2-{int(world.now.timestamp())}"
    assert (chart["limit"], chart["qty"], chart["stopStock"]) == (2.75, 2, 96.0)
    assert out["status"] == "waiting" and out["open"] is None and "replaced" not in out
    assert out["note"] == "Buying at your $2.75 limit or better on the next price update"
    assert trader.chart_run("NVDA-CALL") == first and run_of(trader)["status"] == "waiting"
    assert "replaced" not in run_of(trader)
    # Another strike, another count, another limit: a third order.
    other = "NVDA  261120C00105000"
    third = start_on_chart(trader, price=1.20, qty=1, contract=other, strike=105)
    assert third["id"] == "NVDA-CALL-3" and third["chart"]["contract"] == other
    assert [r["id"] for r in trader.snapshot()["runs"]] == ["NVDA-CALL", "NVDA-CALL-2", "NVDA-CALL-3"]
    # Each limit buys its own: the ask 2.70 reaches only the $2.75 order.
    world.set(100, bid=2.6, ask=2.7)
    world.quotes[other] = {"bid": 1.5, "ask": 1.6}
    world.step(trader)
    assert run_of(trader, "NVDA-CALL-2")["open"]["entry"] == 2.7
    assert run_of(trader, "NVDA-CALL-2")["open"]["entryId"] == chart["entryId"]
    assert run_of(trader)["status"] == "waiting" and run_of(trader, "NVDA-CALL-3")["status"] == "waiting"


def test_a_followed_pending_entry_without_webull_running_gets_a_second_order_next_to_it(world):
    trader = world.trader()
    trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.96, qty=1,
                       stop_stock=None, follow=True)
    out = start_on_chart(trader, price=2.75)
    assert out["id"] == "NVDA-CALL-2" and trader.chart_run("NVDA-CALL")["limit"] == 1.96


def test_entries_in_the_same_second_get_their_own_entry_ids(world):
    trader = world.trader()
    ids = [start_on_chart(trader, price=p)["chart"]["entryId"] for p in (1.0, 1.1, 1.2)]
    assert len(set(ids)) == 3
    # A slot reused in the same second its last Entry was made still gets a new entry id.
    trader.stop("NVDA-CALL")
    again = start_on_chart(trader, price=1.3)
    assert again["id"] == "NVDA-CALL" and again["chart"]["entryId"] not in ids


def test_max_runs_counts_orders(world, monkeypatch):
    monkeypatch.setattr(ticker_trader, "MAX_RUNS", 2)
    trader = world.trader()
    start_on_chart(trader, price=1.96)
    assert start_on_chart(trader, price=2.75)["id"] == "NVDA-CALL-2"       # two orders: two busy runs
    with pytest.raises(TraderError) as full:
        start_on_chart(trader, side="PUT", contract=PUT, strike=96)
    assert full.value.status == 409 and full.value.message == ticker_trader.full_text()
    assert trader.snapshot()["activeRuns"] == 2


def test_per_side_cap_20_refuses_21st(world):
    assert ticker_trader.MAX_ENTRIES_PER_SIDE == 20
    trader = world.trader()
    ids = [start_on_chart(trader, price=1.0, qty=1)["id"] for _ in range(20)]
    assert ids[0] == "NVDA-CALL" and ids[-1] == "NVDA-CALL-20" and len(set(ids)) == 20
    with pytest.raises(TraderError) as cap:
        start_on_chart(trader, price=1.0, qty=1)
    assert cap.value.status == 409 and cap.value.message == "NVDA Call already has 20 orders running. Stop one first."
    assert start_on_chart(trader, side="PUT", contract=PUT, strike=96)["id"] == "NVDA-PUT"   # the other side is free
    trader.stop("NVDA-CALL-7")
    assert start_on_chart(trader, price=1.0, qty=1)["id"] == "NVDA-CALL-7"                  # one stopped: room again


def test_free_slot_reuses_lowest_idle_slot(world):
    trader = world.trader()
    for price in (1.0, 1.1, 1.2):
        start_on_chart(trader, price=price)
    trader.stop("NVDA-CALL-3")
    trader.stop("NVDA-CALL-2")
    run = trader._runs["NVDA-CALL-2"]
    run.update(quoteDead=True, stock=99.0, stockAt="2026-11-13T09:59:00-05:00")
    out = start_on_chart(trader, price=1.4)
    assert out["id"] == "NVDA-CALL-2" and out["status"] == "waiting" and out["chart"]["limit"] == 1.4
    assert out["stopping"] is False and out["pick"] is None
    assert not trader._runs["NVDA-CALL-2"].get("quoteDead") and "stock" not in out and "stockAt" not in out
    assert out["note"] == "Buying at your $1.40 limit or better on the next price update"
    assert start_on_chart(trader, price=1.5)["id"] == "NVDA-CALL-3"
    assert start_on_chart(trader, price=1.6)["id"] == "NVDA-CALL-4"
    assert ticker_trader.slot_id("NVDA-CALL", 1) == "NVDA-CALL" and ticker_trader.slot_id("NVDA-CALL", 5) == "NVDA-CALL-5"


def test_a_stopping_slot_is_never_reused(world):
    webull = WebullState()
    trader = TickerTrader(world.dir, quotes_fetch=world.fetch, chain_fetch=world.chain_of, clock=lambda: world.now,
                          follow_fetch=webull)
    out = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3,
                             stop_stock=97.5, follow=True)
    webull.by_id[out["chart"]["entryId"]] = leg_state(filled=0, paid=None, status="buying")
    trader.stop("NVDA-CALL")                                 # its Webull buy is still being cancelled
    assert run_of(trader)["stopping"] is True
    assert start_on_chart(trader, price=1.2)["id"] == "NVDA-CALL-2"


def test_a_ticker_page_buy_waiting_keeps_its_slot_and_a_chart_entry_is_added(world):
    trader = world.trader()
    trader.start("NVDA", "CALL")                             # waiting for its pick; nothing bought
    out = start_on_chart(trader, price=1.5)
    assert out["id"] == "NVDA-CALL-2" and out["chart"]["limit"] == 1.5 and "replaced" not in out
    first = run_of(trader)
    assert first["status"] == "waiting" and "chart" not in first


def test_same_contract_two_entries_fill_and_close_independently(world):
    trader = world.trader()
    one = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3,
                             stop_stock=97.5)
    two = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.05, qty=2,
                             stop_stock=98.5, target_stock=101.0, stock_now=100.0)
    assert (one["id"], two["id"]) == ("NVDA-CALL", "NVDA-CALL-2")
    world.set(100.0, bid=1.0, ask=1.10)
    world.step(trader)                                       # only the $1.10 limit is reached
    assert run_of(trader)["open"]["entry"] == 1.10 and run_of(trader, "NVDA-CALL-2")["status"] == "waiting"
    world.set(100.0, bid=0.95, ask=1.05)
    world.step(trader)                                       # now the $1.05 one buys, at its own price
    a, b = run_of(trader)["open"], run_of(trader, "NVDA-CALL-2")["open"]
    assert (a["entry"], a["qty"], a["stopStock"]) == (1.10, 3, 97.5)
    assert (b["entry"], b["qty"], b["stopStock"], b["targetStock"]) == (1.05, 2, 98.5, 101.0)
    assert a["id"] != b["id"] and a["entryId"] != b["entryId"]
    account = trader.account()
    assert account["invested"] == 330.0 + 210.0 and account["openTrades"] == 2
    world.set(101.0, bid=1.5, ask=1.6)
    world.step(trader)                                       # his target on order 2 only: it sells, order 1 holds
    assert run_of(trader, "NVDA-CALL-2")["open"] is None
    done_b = run_of(trader, "NVDA-CALL-2")["trades"][0]
    assert done_b["pl"] == 90.0 and done_b["reason"].endswith("sold 2 at $1.50.")
    assert run_of(trader)["open"]["held"] == 3
    world.set(98.0, bid=1.2, ask=1.3)
    world.step(trader)                                       # 98.00 is over order 1's 97.50 stop: still held
    assert run_of(trader)["open"]["held"] == 3
    trader.stop("NVDA-CALL")
    world.step(trader)
    done_a = run_of(trader)["trades"][0]
    assert done_a["pl"] == 30.0 and run_of(trader)["status"] == "stopped"
    account = trader.account()
    assert account["realized"] == 120.0 and account["invested"] == 0.0 and account["cash"] == 10120.0
    assert run_of(trader)["net"] == 30.0 and run_of(trader, "NVDA-CALL-2")["net"] == 90.0


def test_stop_one_slot_leaves_the_other(world):
    trader = world.trader()
    start_on_chart(trader, price=1.10)
    start_on_chart(trader, price=1.10)
    world.set(100.0, bid=1.0, ask=1.10)
    world.step(trader)
    assert run_of(trader)["status"] == "open" and run_of(trader, "NVDA-CALL-2")["status"] == "open"
    trader.stop("NVDA-CALL-2")
    world.set(100.4, bid=1.3, ask=1.4)
    world.step(trader)
    assert run_of(trader, "NVDA-CALL-2")["status"] == "stopped" and run_of(trader, "NVDA-CALL-2")["open"] is None
    assert run_of(trader)["status"] == "open" and run_of(trader)["open"]["held"] == 3


def test_entry_info_lists_entries_and_never_busy(world):
    trader = world.trader()
    info = trader.entry_info("nvda", "call")
    assert info == {"busy": False, "busyText": "", "pending": None, "entries": [], "independent": True,
                    "windowOpen": True, "account": trader.account()}
    one = start_on_chart(trader, price=1.96, qty=1)
    world.now += timedelta(seconds=5)
    two = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.80, qty=2,
                             stop_stock=97.0, target_stock=103.0)
    start_on_chart(trader, side="PUT", contract=PUT, strike=96, stop_stock=None)       # the other side: not listed
    world.set(100, bid=1.8, ask=1.9)
    world.step(trader)                                       # order 1 ($1.96) buys at 1.90; order 2 ($1.80) waits
    info = trader.entry_info("NVDA", "CALL")
    assert info["busy"] is False and info["busyText"] == "" and info["pending"] is None and info["independent"] is True
    assert info["entries"] == [
        {"id": "NVDA-CALL", "entryId": one["chart"]["entryId"], "status": "open", "contract": CALL, "strike": 104.0,
         "expiry": EXPIRY, "limit": 1.96, "qty": 1, "held": 1, "entry": 1.9, "stopStock": 97.5, "targetStock": None},
        {"id": "NVDA-CALL-2", "entryId": two["chart"]["entryId"], "status": "waiting", "contract": CALL,
         "strike": 104.0, "expiry": EXPIRY, "limit": 1.8, "qty": 2, "held": 0, "entry": None, "stopStock": 97.0,
         "targetStock": 103.0}]
    trader.stop("NVDA-CALL")
    assert [e["status"] for e in trader.entry_info("NVDA", "CALL")["entries"]] == ["stopping", "waiting"]
    world.step(trader)                                       # order 1 sold: no longer listed
    assert [e["id"] for e in trader.entry_info("NVDA", "CALL")["entries"]] == ["NVDA-CALL-2"]
    world.now = datetime(2026, 11, 13, 15, 51, 0, tzinfo=ET)
    assert trader.entry_info("NVDA", "PUT")["windowOpen"] is False


def test_entry_info_lists_a_ticker_page_buy_too(world):
    trader = world.trader()
    trader.start("NVDA", "CALL")
    entries = trader.entry_info("NVDA", "CALL")["entries"]
    assert entries == [{"id": "NVDA-CALL", "entryId": None, "status": "waiting", "contract": None, "strike": None,
                        "expiry": None, "limit": None, "qty": None, "held": 0, "entry": None, "stopStock": None,
                        "targetStock": None}]


def test_client_key_repeat_returns_same_run(world):
    trader = world.trader()
    first = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3,
                               stop_stock=97.5, client_key="tap-1")
    assert first["id"] == "NVDA-CALL" and "repeat" not in first
    again = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3,
                               stop_stock=97.5, client_key="tap-1")
    assert again["repeat"] is True and again["id"] == "NVDA-CALL"
    assert again["chart"]["entryId"] == first["chart"]["entryId"]
    assert [r["id"] for r in trader.snapshot()["runs"]] == ["NVDA-CALL"]
    other = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3,
                               stop_stock=97.5, client_key="tap-2")
    assert other["id"] == "NVDA-CALL-2" and "repeat" not in other
    # After 120 s the key is forgotten: the same key is a new order.
    world.now += timedelta(seconds=121)
    late = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3,
                              stop_stock=97.5, client_key="tap-1")
    assert late["id"] == "NVDA-CALL-3" and "repeat" not in late
    # A refused Entry is not remembered: its retry is judged again.
    world.now = datetime(2026, 11, 13, 15, 55, 0, tzinfo=ET)
    with pytest.raises(TraderError):
        trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3,
                           stop_stock=97.5, client_key="tap-late")
    with pytest.raises(TraderError):
        trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3,
                           stop_stock=97.5, client_key="tap-late")
    with pytest.raises(TraderError) as long_key:
        trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3,
                           stop_stock=97.5, client_key="x" * 41)
    assert long_key.value.status == 400


def test_client_key_repeat_is_answered_before_the_market_checks(world):
    # Review 2026-12-07: a retried tap whose order was already made gets that order back, even when the stock has since
    # passed its target or the buy window has closed; the repeat is never judged against the market again.
    trader = world.trader()
    first = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=1,
                               stop_stock=97.5, target_stock=103.0, stock_now=100.0, client_key="tap-t")
    again = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=1,
                               stop_stock=97.5, target_stock=103.0, stock_now=103.5, client_key="tap-t")
    assert again["repeat"] is True and again["chart"]["entryId"] == first["chart"]["entryId"]
    world.now = world.now.replace(hour=15, minute=49, second=30)
    late = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=1,
                              stop_stock=97.5, client_key="tap-w")
    world.now += timedelta(seconds=90)                                  # 15:51: the window is shut
    assert trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=1,
                              stop_stock=97.5, client_key="tap-w")["chart"]["entryId"] == late["chart"]["entryId"]
    assert [r["id"] for r in trader.snapshot()["runs"]] == ["NVDA-CALL", "NVDA-CALL-2"]


def test_client_key_repeat_still_caught_after_its_slot_is_reused(world):
    # Review 2026-12-07: tap A fills and closes, tap B reuses A's slot, then A's tap is retried within 120 s: it is a
    # repeat of A (A's entryId), never a second buy.
    trader = world.trader()
    first = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.96, qty=1,
                               stop_stock=97.5, client_key="tap-a")
    world.set(100, bid=1.8, ask=1.9)
    world.step(trader)                                                   # A buys
    trader.stop("NVDA-CALL")
    world.step(trader)                                                   # A sold: the slot is idle
    assert run_of(trader)["status"] != "waiting" and not run_of(trader)["open"]
    second = start_on_chart(trader, price=1.50, qty=1)                    # B reuses NVDA-CALL
    assert second["id"] == "NVDA-CALL" and second["chart"]["entryId"] != first["chart"]["entryId"]
    again = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.96, qty=1,
                               stop_stock=97.5, client_key="tap-a")
    assert again["repeat"] is True and again["chart"]["entryId"] == first["chart"]["entryId"]
    assert [r["id"] for r in trader.snapshot()["runs"]] == ["NVDA-CALL"]
    assert run_of(trader)["chart"]["entryId"] == second["chart"]["entryId"]   # B's order untouched


def test_client_keys_are_capped_at_200(world):
    trader = world.trader()
    trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=1,
                       stop_stock=None, client_key="first")
    for n in range(200):
        trader._remember_key(f"k{n}", "NVDA-CALL")
    assert len(trader._client_keys) == 200 and "first" not in trader._client_keys


def test_run_of_is_a_copy_or_none(world):
    trader = world.trader()
    start_on_chart(trader, price=1.1)
    start_on_chart(trader, price=1.2)
    got = trader.run_of("NVDA-CALL-2")
    assert (got["ticker"], got["side"], got["chart"]["limit"]) == ("NVDA", "CALL", 1.2)
    got["chart"]["limit"] = 9.0
    assert trader.chart_run("NVDA-CALL-2")["limit"] == 1.2
    assert trader.run_of("AAPL-CALL") is None and trader.run_of(None) is None


def test_load_backfills_ticker_side(world):
    world.dir.mkdir(parents=True)
    (world.dir / "state.json").write_text(json.dumps({"version": 2, "account": {"startBalance": 10000.0}, "runs": {
        "NVDA-CALL": {"id": "NVDA-CALL", "status": "idle", "open": None, "trades": []},
        "BRK.B-PUT": {"id": "BRK.B-PUT", "status": "idle", "open": None, "trades": []},
        "AMD-CALL-2": {"id": "AMD-CALL-2", "ticker": "AMD", "side": "CALL", "status": "idle", "open": None,
                       "trades": []}}}), encoding="utf-8")
    trader = world.trader()
    got = {r["id"]: (r["ticker"], r["side"]) for r in trader.snapshot()["runs"]}
    assert got == {"NVDA-CALL": ("NVDA", "CALL"), "BRK.B-PUT": ("BRK.B", "PUT"), "AMD-CALL-2": ("AMD", "CALL")}


def test_journal_scope_is_the_group(world):
    trader = world.trader()
    for price in (1.10, 1.10):
        start_on_chart(trader, price=price, qty=1)
    world.set(100.0, bid=1.0, ask=1.10)
    world.step(trader)
    trader.stop("NVDA-CALL")
    trader.stop("NVDA-CALL-2")
    world.set(100.4, bid=1.3, ask=1.4)
    world.step(trader)
    doc = trader.journal("NVDA-CALL")
    assert doc["scope"] == "NVDA-CALL" and doc["label"] == "NVDA Call"
    assert sorted(t["runId"] for t in doc["trades"]) == ["NVDA-CALL", "NVDA-CALL-2"]
    assert trader.journal("NVDA-CALL-2")["scope"] == "NVDA-CALL"          # a slot's id opens its whole group
    assert len(trader.journal("all")["trades"]) == 2
    with pytest.raises(TraderError):
        trader.journal("NVDA-PUT")
    from momx import ticker_journal
    runs = [{"id": "NVDA-CALL", "ticker": "NVDA", "side": "CALL"}, {"id": "NVDA-CALL-2", "ticker": "NVDA", "side": "CALL"},
            {"id": "NVDA-PUT", "ticker": "NVDA", "side": "PUT"}]
    key, chosen = ticker_journal.scope_runs(runs, "NVDA-CALL")
    assert key == "NVDA-CALL" and [r["id"] for r in chosen] == ["NVDA-CALL", "NVDA-CALL-2"]


def test_start_chart_refuses_outside_the_trade_window(world):
    trader = world.trader()
    for when in (datetime(2026, 11, 13, 15, 51, 0, tzinfo=ET), datetime(2026, 11, 13, 9, 29, 0, tzinfo=ET),
                 datetime(2026, 11, 14, 11, 0, 0, tzinfo=ET)):
        world.now = when
        with pytest.raises(TraderError) as shut:
            start_on_chart(trader)
        assert shut.value.status == 409 and shut.value.message == "Trades are taken 9:30 to 3:50 PM ET."
    assert trader.snapshot()["runs"] == []


@pytest.mark.parametrize("change", [
    {"qty": 0}, {"qty": 21}, {"qty": 2.5}, {"qty": "x"}, {"price": 0}, {"price": -1}, {"price": "abc"}, {"price": None},
    {"contract": ""}, {"contract": None}, {"contract": "AAPL  261120C00104000"}, {"contract": "NVDA  261120P00104000"},
    {"strike": 0}, {"strike": None}, {"expiry": "11/20/2026"}, {"expiry": ""}, {"stop_stock": -3}, {"stop_stock": "x"},
    {"ticker": "NV1DA"}, {"side": "BOTH"},
])
def test_start_chart_checks_price_and_contracts(world, change):
    trader = world.trader()
    args = {"ticker": "NVDA", "side": "CALL", "contract": CALL, "strike": 104, "expiry": EXPIRY, "price": 1.1, "qty": 3,
            "stop_stock": 97.5, **change}
    ticker, side = args.pop("ticker"), args.pop("side")
    with pytest.raises(TraderError) as bad:
        trader.start_chart(ticker, side, **args)
    assert bad.value.status == 400 and bad.value.message
    assert trader.snapshot()["runs"] == []


def test_start_chart_takes_twenty_contracts_and_no_stock_stop(world):
    trader = world.trader()
    out = start_on_chart(trader, qty=20, stop_stock=None)
    assert out["chart"]["qty"] == 20 and out["chart"]["stopStock"] is None


def test_chart_trade_sells_80_at_double_and_trails_the_rest(world):
    trader = chart_bought(world, price=1.10, qty=3, ask=1.10)
    world.set(100.5, bid=2.20, ask=2.30)
    world.step(trader)
    run = run_of(trader)
    trade = run["open"]
    assert trade["held"] == 1 and trade["sells"][0]["qty"] == 2 and trade["sells"][0]["price"] == 2.2
    assert trade["events"][-1]["text"] == "Up 100%: sold 2 at $2.20. The other 1 trail $1.10 (best bid less the $1.10 paid)."
    assert run["note"] == "In a trade: holding 1 of 3, trailing at $1.10"
    world.set(101.0, bid=3.30, ask=3.40)
    world.step(trader)
    assert run_of(trader)["note"] == "In a trade: holding 1 of 3, trailing at $2.20"
    world.set(100.8, bid=2.20, ask=2.30)
    world.step(trader)
    assert run_of(trader)["open"]["held"] == 1                # one check at the trail: not sold yet
    world.set(100.7, bid=2.10, ask=2.20)
    world.step(trader)
    run = run_of(trader)
    trade = run["trades"][0]
    assert run["open"] is None and run["status"] == "idle" and trade["pl"] == 320.0
    assert trade["sells"][-1] == {"at": trade["closedAt"], "qty": 1, "price": 2.1, "pl": 100.0}
    assert trade["reason"].endswith("Trailing stop: the bid $2.10 is at or under the stop $2.20 "
                                    "(best bid $3.30 less $1.10 paid), sold 1 at $2.10.")
    assert run["balance"] == 10320.0


def test_one_chart_contract_sells_nothing_at_double_and_trails(world):
    trader = chart_bought(world, price=1.10, qty=1, ask=1.10)
    world.set(100.5, bid=2.20, ask=2.30)
    world.step(trader)
    trade = run_of(trader)["open"]
    assert trade["held"] == 1 and trade["sells"] == []
    # 2026-12-03 his "For 1 cons it reach 100% move SL to 30% profit then use trailing stop to 50%"
    assert trade["events"][-1]["text"] == ("Up 100%: holding 1. Its stop is now +30% profit $1.43, and it trails at "
                                           "half the best bid once that is higher.")
    world.set(100.5, bid=1.40, ask=1.50)                      # back under the +30% floor: sold on the second check
    world.step(trader)
    world.step(trader)
    trade = run_of(trader)["trades"][0]
    assert [s["price"] for s in trade["sells"]] == [1.40] and trade["pl"] == 30.0


def test_chart_trade_ignores_t1_t2_t3(world):
    trader = chart_bought(world)
    world.set(106.5, bid=1.5, ask=1.6)                        # past every target the chain's plan would have
    world.step(trader)
    run = run_of(trader)
    assert run["open"]["held"] == 3 and run["open"]["sells"] == [] and run["open"]["hits"] == []
    assert run["note"] == "In a trade: holding 3 of 3"


def test_chart_trade_stock_stop_and_option_stop(world):
    trader = chart_bought(world, stop_stock=97.5)
    world.set(97.4, bid=0.9, ask=1.0)
    world.step(trader)
    trade = run_of(trader)["trades"][0]
    assert trade["reason"] == "Stock stop: Call stop 97.50 reached with the stock at 97.40, sold 3 at $0.90."
    assert trade["stopFired"] == "stock" and trade["pl"] == -60.0
    world2 = World(world.dir.parent / "opt")
    trader2 = chart_bought(world2, stop_stock=None)
    world2.set(100.0, bid=0.55, ask=0.65)
    world2.step(trader2)
    assert run_of(trader2)["open"]["held"] == 3                # one check at half: not sold yet
    world2.step(trader2)
    trade = run_of(trader2)["trades"][0]
    assert trade["reason"] == "Option stop: the bid $0.55 is down 50% from the $1.10 paid (the stop is 50%), sold 3 at $0.55."
    assert trade["stopFired"] == "option"


def test_unfilled_chart_limit_goes_idle_at_350(world):
    trader = world.trader()
    start_on_chart(trader, price=1.10)
    world.set(100, bid=1.2, ask=1.3)
    world.step(trader)
    assert run_of(trader)["status"] == "waiting"
    world.now = datetime(2026, 11, 13, 15, 49, 55, tzinfo=ET)
    world.step(trader, 10)
    run = run_of(trader)
    assert run["status"] == "idle" and run["open"] is None and run["trades"] == []
    assert run["note"] == "Your $1.10 limit was not reached by 3:50 PM."


def test_chart_trade_is_held_past_350_and_sold_at_350_on_its_expiry_day(world):
    trader = chart_bought(world)
    world.now = datetime(2026, 11, 13, 15, 49, 55, tzinfo=ET)
    world.set(100.5, bid=1.2, ask=1.3)
    world.step(trader, 10)
    assert run_of(trader)["open"]["held"] == 3
    world.now = datetime(2026, 11, 20, 15, 49, 55, tzinfo=ET)  # its expiry day
    world.step(trader, 10)
    trade = run_of(trader)["trades"][0]
    assert trade["reason"] == "Expiry day, 3:50 PM: sold 3 at the bid $1.20." and trade["pl"] == 30.0


def test_chart_trade_still_sells_everything_on_stop(world):
    trader = chart_bought(world)
    world.set(100.4, bid=1.3, ask=1.4)
    trader.stop("NVDA-CALL")
    world.step(trader)
    run = run_of(trader)
    assert run["status"] == "stopped" and run["trades"][0]["reason"] == "Stopped by you: sold 3 at the bid $1.30."


def test_chart_qty_is_capped_by_the_cash_and_no_cash_goes_idle(world):
    trader = world.trader()
    trader.reset(size=500)
    start_on_chart(trader, price=2.0, qty=5)
    world.set(100, bid=1.9, ask=2.0)
    world.step(trader)
    assert run_of(trader)["open"]["qty"] == 2                 # $500 buys two $200 contracts
    world2 = World(world.dir.parent / "poor")
    trader2 = world2.trader()
    trader2.reset(size=500)
    start_on_chart(trader2, price=6.0, qty=1)
    world2.set(100, bid=5.9, ask=6.0)
    world2.step(trader2)
    run = run_of(trader2)
    assert run["status"] == "idle" and run["open"] is None
    assert run["note"] == "Not enough cash in the simulation for 1 contract at $6.00."


def test_trade_again_after_a_chart_trade_is_a_normal_run(world):
    trader = chart_bought(world)
    world.set(100.4, bid=1.3, ask=1.4)
    trader.stop("NVDA-CALL")
    world.step(trader)
    out = trader.again("NVDA-CALL")
    assert out["status"] == "waiting" and "chart" not in out and trader.chart_run("NVDA-CALL") is None
    # And a chart Entry may start again on the same ticker once the run is no longer open or waiting.
    trader.stop("NVDA-CALL")
    assert start_on_chart(trader, price=1.4)["chart"]["limit"] == 1.4


def test_entry_info_reports_window_and_is_never_busy(world):
    """2026-12-07 every Entry is its own order: busy and pending stay in the reply (always False / None) so an older
    box still reads it; a held trade is listed in entries, never a block."""
    trader = world.trader()
    start_on_chart(trader, price=1.96, qty=1)
    world.set(100, bid=1.8, ask=1.9)
    world.step(trader)                                   # bought: it holds a trade
    info = trader.entry_info("NVDA", "CALL")
    assert info["busy"] is False and info["busyText"] == "" and info["pending"] is None
    assert [e["status"] for e in info["entries"]] == ["open"]
    assert trader.entry_info("NVDA", "PUT")["entries"] == []
    world.now = datetime(2026, 11, 13, 15, 51, 0, tzinfo=ET)
    assert trader.entry_info("NVDA", "PUT")["windowOpen"] is False


def test_default_qty_matches_size_for(world):
    trader = world.trader()
    for price in (0.5, 1.1, 4.0, 12.0, 150.0):
        assert trader.default_qty(price) == ticker_trader.size_for(10000.0, price, 10000.0)
    trader.reset(size=2000)
    assert trader.default_qty(4.4) == 1 and trader.default_qty(0.72) == 2


# ---- 2026-12-03 "If Webull didn't sell off don't do anything. Sync up with Webull" ----
# A chart Entry that went to Webull: the Simulation never buys or sells on its own quotes; it shows what Webull did.

class WebullState:
    """What webull_paper.WebullPaper.entry_state(entryId) answers, set by each test."""

    def __init__(self):
        self.by_id: dict = {}
        self.asked: list = []

    def __call__(self, entry_id, account=None):
        self.asked.append((entry_id, account))
        state = self.by_id.get(entry_id)
        return state.get(account, state.get("*")) if isinstance(state, dict) and "*" in state else state


def leg_state(filled=3, paid=1.00, held=None, sales=(), closes=(), status="open", reason=None, pl=None, bid=None,
              active=True, name="Margin", final=True):
    held = filled - sum(s["qty"] for s in sales) - sum(c["qty"] for c in closes) if held is None else held
    return {"account": name.lower(), "name": name, "status": status, "active": active, "filled": filled, "paid": paid,
            "held": held, "sales": list(sales), "closes": list(closes), "pl": pl, "closeReason": reason,
            "lastBid": bid, "bidAt": None, "final": final}


def follower(world):
    webull = WebullState()
    trader = TickerTrader(world.dir, quotes_fetch=world.fetch, chain_fetch=world.chain_of, clock=lambda: world.now,
                          follow_fetch=webull)
    out = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3,
                             stop_stock=97.5, follow=True)
    return trader, webull, out["chart"]["entryId"]


def test_a_chart_trade_sent_to_webull_buys_only_when_webull_fills_at_webulls_price(world):
    trader, webull, entry = follower(world)
    world.set(100.0, bid=1.0, ask=1.05)                      # the ask is under his limit: the old sim bought here
    world.step(trader)
    run = run_of(trader)
    assert run["status"] == "waiting" and run["open"] is None and run["note"] == "Waiting for Webull to take the buy."
    webull.by_id[entry] = leg_state(filled=0, paid=None, status="buying")
    world.step(trader)
    assert run_of(trader)["note"] == "Waiting for Webull Margin to fill your $1.10 buy."
    webull.by_id[entry] = leg_state(filled=3, paid=1.02, bid=1.0)
    world.step(trader)
    trade = run_of(trader)["open"]
    assert (trade["qty"], trade["held"], trade["entry"], trade["cost"]) == (3, 3, 1.02, 306.0)
    assert trade["follow"] == "margin" and trade["events"][0]["text"] == "Webull Margin bought 3 at $1.02."


def test_the_sim_does_not_sell_until_webull_sells_then_books_webulls_sale(world):
    trader, webull, entry = follower(world)
    webull.by_id[entry] = leg_state(filled=3, paid=1.00)
    world.step(trader)
    world.set(90.0, bid=0.40, ask=0.45)                      # through the stock stop and the 50% option stop
    for _ in range(3):
        world.step(trader)
    run = run_of(trader)
    assert run["open"]["held"] == 3 and not run.get("trades")      # Webull has not sold: nothing happens
    webull.by_id[entry] = leg_state(filled=3, paid=1.00, sales=[{"qty": 3, "price": 0.55, "at": "2026-11-13T10:01:00-05:00"}],
                                    status="closed", active=False, reason="Exit rule", pl=-135.0)
    world.step(trader)
    run = run_of(trader)
    trade = run["trades"][0]
    assert run["open"] is None and trade["pl"] == -135.0 and trade["sells"][0]["price"] == 0.55
    assert trade["reason"] == "Webull Margin sold 3 at $0.55. Webull Margin: Exit rule."
    assert trader.account()["realized"] == -135.0


def test_a_part_sale_and_a_close_in_webulls_own_app_are_followed(world):
    trader, webull, entry = follower(world)
    webull.by_id[entry] = leg_state(filled=3, paid=1.00, sales=[{"qty": 2, "price": 2.00, "at": None}], pl=200.0)
    world.step(trader)
    trade = run_of(trader)["open"]
    assert trade["held"] == 1 and trade["pl"] == 200.0 and [s["qty"] for s in trade["sells"]] == [2]
    webull.by_id[entry] = leg_state(filled=3, paid=1.00, sales=[{"qty": 2, "price": 2.00, "at": None}],
                                    closes=[{"qty": 1, "price": 0.01, "at": None, "estimated": True}],
                                    status="closed", active=False, reason="Closed in Webull", pl=101.0)
    world.step(trader)
    trade = run_of(trader)["trades"][0]
    assert trade["pl"] == 101.0 and [s["qty"] for s in trade["sells"]] == [2, 1]
    assert "Closed in Webull: 1 at $0.01 (price estimated)." in trade["reason"]


def test_webull_never_buying_means_the_sim_buys_nothing(world):
    trader, webull, entry = follower(world)
    world.set(100.0, bid=1.0, ask=1.05)
    webull.by_id[entry] = leg_state(filled=0, paid=None, status="cancelled", active=False, reason="Not filled by 3:50 PM")
    world.step(trader)
    run = run_of(trader)
    assert run["status"] == "idle" and run["open"] is None and not run.get("trades")
    assert run["note"] == "Webull did not buy it: Not filled by 3:50 PM. Nothing bought."


def test_webull_not_taking_the_trade_means_the_sim_buys_nothing(world):
    trader, webull, entry = follower(world)
    trader.set_follow("NVDA-CALL", entry, None, "Webull practice keys are not set.")
    world.set(100.0, bid=1.0, ask=1.05)
    world.step(trader)
    run = run_of(trader)
    assert run["status"] == "idle" and run["open"] is None
    assert run["note"] == "Webull did not take it: Webull practice keys are not set. Nothing bought."


def test_stop_on_a_follower_waits_for_webulls_sale(world):
    trader, webull, entry = follower(world)
    webull.by_id[entry] = leg_state(filled=3, paid=1.00)
    world.step(trader)
    world.set(100.0, bid=1.2, ask=1.3)
    trader.stop("NVDA-CALL")
    world.step(trader)
    run = run_of(trader)
    assert run["open"]["held"] == 3 and run["note"] == "Stopping: Webull is selling."
    webull.by_id[entry] = leg_state(filled=3, paid=1.00, sales=[{"qty": 3, "price": 1.15, "at": None}],
                                    status="closed", active=False, reason="Stopped in the app", pl=45.0)
    world.step(trader)
    run = run_of(trader)
    assert run["status"] == "stopped" and run["trades"][0]["pl"] == 45.0


def test_a_close_webull_only_seems_to_show_is_not_final_until_webull_settles_it(world):
    # Review 2026-12-03: Webull's position read can lag; the engine guesses "Closed in Webull" and undoes the guess
    # when the contracts show again. The Simulation must not close for good on the guess.
    trader, webull, entry = follower(world)
    webull.by_id[entry] = leg_state(filled=3, paid=1.00)
    world.step(trader)
    guess = {"qty": 3, "price": 0.80, "at": "2026-11-13T10:05:00-05:00", "estimated": True}
    webull.by_id[entry] = leg_state(filled=3, paid=1.00, closes=[guess], status="closed", active=False,
                                    reason="Closed in Webull", pl=-60.0, final=False)
    world.step(trader)
    run = run_of(trader)
    assert run["open"] is not None and not run.get("trades")
    assert run["note"] == "Webull Margin shows it closed (price estimated): checking it until 4 PM."
    webull.by_id[entry] = leg_state(filled=3, paid=1.00, pl=0.0)             # Webull shows the 3 again
    world.step(trader)
    trade = run_of(trader)["open"]
    assert (trade["held"], trade["pl"], trade["sells"]) == (3, 0.0, [])
    assert trade["events"][-1]["text"] == "Webull Margin shows 3 again: that close is undone."
    webull.by_id[entry] = leg_state(filled=3, paid=1.00, sales=[{"qty": 3, "price": 1.40, "at": None, "id": "s1"}],
                                    status="closed", active=False, reason="Trailing stop", pl=120.0)
    world.step(trader)
    trade = run_of(trader)["trades"][0]
    assert trade["pl"] == 120.0 and [s["price"] for s in trade["sells"]] == [1.40]


def test_the_follower_stays_on_the_account_it_bought_in(world):
    # Review 2026-12-03: with both accounts on, Cash can fill first; Margin filling later must not swap the trade.
    trader, webull, entry = follower(world)
    webull.by_id[entry] = {"*": leg_state(filled=2, paid=1.00, name="Cash"),
                           "margin": leg_state(filled=3, paid=1.05, name="Margin")}
    world.step(trader)
    trade = run_of(trader)["open"]
    assert (trade["follow"], trade["qty"], trade["entry"]) == ("cash", 2, 1.00)
    webull.by_id[entry] = {"*": leg_state(filled=3, paid=1.05, name="Margin"), "cash": leg_state(filled=2, paid=1.00, name="Cash")}
    world.step(trader)
    trade = run_of(trader)["open"]
    assert webull.asked[-1] == (entry, "cash")
    assert (trade["follow"], trade["followName"], trade["qty"], trade["entry"]) == ("cash", "Cash", 2, 1.00)


def test_each_webull_sale_and_close_is_written_once_in_time_order(world):
    # Review 2026-12-03: a close in Webull's own app, then a sale by the engine, logged the close twice.
    trader, webull, entry = follower(world)
    close = {"qty": 1, "price": 0.90, "at": "2026-11-13T10:00:00-05:00", "estimated": False}
    sale = {"qty": 2, "price": 1.50, "at": "2026-11-13T10:05:00-05:00", "id": "wb-s1"}
    webull.by_id[entry] = leg_state(filled=3, paid=1.00, closes=[close], pl=-10.0)
    world.step(trader)
    webull.by_id[entry] = leg_state(filled=3, paid=1.00, closes=[close], sales=[sale], pl=90.0)
    world.step(trader)
    world.step(trader)
    trade = run_of(trader)["open"]
    texts = [e["text"] for e in trade["events"][1:]]
    assert texts == ["Closed in Webull: 1 at $0.90.", "Webull Margin sold 2 at $1.50."]
    assert [(s["qty"], s["price"]) for s in trade["sells"]] == [(1, 0.90), (2, 1.50)]


def test_stop_while_webull_is_still_buying_waits_for_webull_to_settle_the_buy(world):
    # Review 2026-12-03: Stop before the fill. Webull may fill before its cancel lands; the sim must see that.
    trader, webull, entry = follower(world)
    webull.by_id[entry] = leg_state(filled=0, paid=None, status="buying")
    world.step(trader)
    trader.stop("NVDA-CALL")
    run = run_of(trader)
    assert run["status"] == "waiting" and run["note"] == "Stopping: cancelling the Webull buy."
    webull.by_id[entry] = leg_state(filled=1, paid=1.05)                     # it filled 1 before the cancel
    world.step(trader)
    run = run_of(trader)
    assert run["open"]["qty"] == 1 and run["stopping"] is True
    webull.by_id[entry] = leg_state(filled=1, paid=1.05, sales=[{"qty": 1, "price": 1.10, "at": None, "id": "s1"}],
                                    status="closed", active=False, reason="Stopped in the app", pl=5.0)
    world.step(trader)
    assert run_of(trader)["status"] == "stopped" and run_of(trader)["trades"][0]["pl"] == 5.0


def test_stop_while_webull_is_still_buying_and_nothing_fills_buys_nothing(world):
    trader, webull, entry = follower(world)
    webull.by_id[entry] = leg_state(filled=0, paid=None, status="buying")
    world.step(trader)
    trader.stop("NVDA-CALL")
    webull.by_id[entry] = leg_state(filled=0, paid=None, status="cancelled", active=False, reason="Stopped in the app")
    world.step(trader)
    run = run_of(trader)
    assert run["status"] == "stopped" and run["open"] is None and not run.get("trades")
    assert run["note"] == "Stopped. Webull's buy was cancelled: nothing bought."


def test_a_webull_fill_with_no_price_yet_is_not_called_nothing_bought(world):
    trader, webull, entry = follower(world)
    webull.by_id[entry] = leg_state(filled=3, paid=None, status="open", active=False)
    world.step(trader)
    run = run_of(trader)
    assert run["status"] == "waiting" and run["note"] == "Webull Margin bought 3: waiting for its price."


def test_a_follower_with_webull_practice_not_running(world):
    # Review 2026-12-03: with no engine the follower waited for ever and Stop could not end an open one.
    trader, webull, entry = follower(world)
    trader.follow_with(None)
    world.step(trader)
    run = run_of(trader)
    assert run["status"] == "idle" and run["note"] == "Webull practice is not running: nothing bought."
    trader, webull, entry = follower(world)
    webull.by_id[entry] = leg_state(filled=3, paid=1.00)
    world.step(trader)
    trader.follow_with(None)
    world.step(trader)
    assert run_of(trader)["note"] == "Waiting for Webull's numbers."
    trader.stop("NVDA-CALL")
    run = run_of(trader)
    assert run["status"] == "stopped" and run["open"] is None
    assert run["trades"][0]["reason"].endswith("Stopped here: Webull practice is not running, so check Webull for these 3.")


def test_a_taken_entry_webull_no_longer_knows_buys_nothing(world):
    trader, webull, entry = follower(world)
    trader.set_follow("NVDA-CALL", entry, ["margin"])
    world.step(trader)
    run = run_of(trader)
    assert run["status"] == "idle" and run["note"] == "Webull has no record of this buy: nothing bought."


def test_a_sim_only_chart_trade_still_trades_on_its_own(world):
    trader = world.trader()
    start_on_chart(trader)                                   # Webull off: no follow
    world.set(100.0, bid=1.0, ask=1.05)
    world.step(trader)
    assert run_of(trader)["open"]["entry"] == 1.05


# ---- 2026-12-06 OI stop: the chart sends the stop's loss (stopLossPct 51-75); the option stop sells at that loss ----

def test_start_chart_keeps_the_charts_stop_loss_and_checks_it(world):
    trader = world.trader()
    out = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3,
                             stop_stock=97.0, stop_loss_pct=60)
    assert out["chart"]["stopLossPct"] == 60
    for bad in (40, 80, "x", 60.5):
        with pytest.raises(ticker_trader.TraderError):
            ticker_trader.clean_stop_loss_pct(bad)
    assert ticker_trader.clean_stop_loss_pct(None) is None
    assert ticker_trader.clean_stop_loss_pct(50) == 50 and ticker_trader.clean_stop_loss_pct("75") == 75


def test_a_chart_trade_with_a_60_percent_stop_holds_past_half_and_sells_at_60(world):
    trader = world.trader()
    trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3,
                       stop_stock=None, stop_loss_pct=60)
    world.set(100.0, bid=1.0, ask=1.10)
    world.step(trader)
    trade = run_of(trader)["open"]
    assert trade["stopOption"] == 0.44
    world.set(100.0, bid=0.55, ask=0.65)                       # half: the old stop sold here
    world.step(trader)
    world.step(trader)
    assert run_of(trader)["open"]["held"] == 3
    world.set(100.0, bid=0.44, ask=0.50)
    world.step(trader)
    world.step(trader)
    trade = run_of(trader)["trades"][0]
    assert trade["reason"] == "Option stop: the bid $0.44 is down 60% from the $1.10 paid (the stop is 60%), sold 3 at $0.44."
    assert trade["stopFired"] == "option"


def test_a_followed_webull_fill_uses_the_charts_stop_loss(world):
    webull = WebullState()
    trader = TickerTrader(world.dir, quotes_fetch=world.fetch, chain_fetch=world.chain_of, clock=lambda: world.now,
                          follow_fetch=webull)
    out = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3,
                             stop_stock=97.5, stop_loss_pct=60, follow=True)
    webull.by_id[out["chart"]["entryId"]] = leg_state(filled=3, paid=1.00, bid=1.0)
    world.set(100.0, bid=1.0, ask=1.05)
    world.step(trader)
    assert run_of(trader)["open"]["stopOption"] == 0.40


# ---- 2026-12-06 drag the chart's Stop line: move a running chart trade's stock stop (move_stop) ----
# His "HOLD the SL to move above or below ... then it will update in Webull and other bot also". The route reads a
# fresh stock price outside the lock (stock_now) and hands it in; a move never sells by itself.

def entry_of(trader, run_id="NVDA-CALL"):
    return run_of(trader, run_id)["chart"]["entryId"]


def test_move_stop_on_a_waiting_chart_run_changes_the_stop_the_buy_will_use(world):
    trader = world.trader()
    start_on_chart(trader, price=1.10, stop_stock=97.5)
    out = trader.move_stop("NVDA-CALL", entry_of(trader), 98.456, 0.40, 100.0)
    assert out["status"] == "waiting" and out["chart"]["stopStock"] == 98.46
    assert out["chart"]["stopLossPct"] == 64                  # (1 - 0.40 / 1.10) = 63.6% -> 64
    out = trader.move_stop("NVDA-CALL", entry_of(trader), 98.0, None, 100.0)
    assert out["chart"]["stopStock"] == 98.0 and out["chart"]["stopLossPct"] == 64     # no value: the option stop stays
    world.set(100.0, bid=1.0, ask=1.10)
    world.step(trader)
    trade = run_of(trader)["open"]
    assert (trade["stopStart"], trade["stopStock"], trade["stopKind"]) == (98.0, 98.0, "stop")
    assert trade["stopOption"] == runner_exit.option_stop_price(1.10, 64)


def test_move_stop_on_an_open_chart_trade_moves_the_stock_stop_and_the_option_stop(world):
    trader = chart_bought(world, price=1.10, ask=1.10, stop_stock=97.5)
    world.step(trader, 5)
    stamp = world.now.replace(microsecond=0).isoformat()
    out = trader.move_stop("NVDA-CALL", entry_of(trader), 98.5, 0.52, 100.0)
    trade = out["open"]
    assert (trade["stopStart"], trade["stopStock"], trade["stopKind"]) == (97.5, 98.5, "moved")
    assert trade["stopMoves"] == [{"at": stamp, "from": 97.5, "to": 98.5}]
    assert trade["events"][-1] == {"at": stamp, "text": "Stop moved to 98.50 by you."}
    assert trade["stopOption"] == runner_exit.option_stop_price(1.10, 53)       # (1 - 0.52 / 1.10) = 52.7% -> 53
    assert "stopLossPct" not in trade                         # that field is the loss a stop sale took
    assert out["chart"]["stopStock"] == 98.5 and out["chart"]["stopLossPct"] == 53
    out = trader.move_stop("NVDA-CALL", entry_of(trader), 99.0, 0.05, 100.0)    # a 95% loss is held at 75
    assert out["open"]["stopOption"] == runner_exit.option_stop_price(1.10, 75)
    assert [m["to"] for m in out["open"]["stopMoves"]] == [98.5, 99.0] and out["open"]["stopMoves"][1]["from"] == 98.5
    out = trader.move_stop("NVDA-CALL", entry_of(trader), 98.9, 1.05, 100.0)    # a 5% loss sends 50
    assert out["open"]["stopOption"] == runner_exit.option_stop_price(1.10, 50) and out["chart"]["stopLossPct"] == 50
    # the moved stop is the one that sells, worded as a plain Stop
    world.set(98.9, bid=0.9, ask=1.0)
    world.step(trader)
    done = run_of(trader)["trades"][0]
    assert done["reason"].startswith("Stop moved to 98.50 by you. Stop moved to 99.00 by you.")
    assert done["reason"].endswith("Stock stop: Call stop 98.90 reached with the stock at 98.90, sold 3 at $0.90.")
    assert done["stopFired"] == "stock" and done["stopStart"] == 97.5 and done["stopStock"] == 98.9


def test_move_stop_on_a_put_needs_the_stop_over_the_stock(world):
    trader = world.trader()
    start_on_chart(trader, side="PUT", contract=PUT, strike=96, stop_stock=102.0)
    entry = entry_of(trader, "NVDA-PUT")
    with pytest.raises(TraderError) as refused:
        trader.move_stop("NVDA-PUT", entry, 101.0, None, 101.5)
    assert refused.value.status == 409
    assert refused.value.message == ("NVDA is at 101.50, over that stop: it would sell at once. Use Stop to sell now.")
    out = trader.move_stop("NVDA-PUT", entry, 101.0, None, 100.0)
    assert out["chart"]["stopStock"] == 101.0


def test_move_stop_refusals_change_nothing(world):
    trader = chart_bought(world, stop_stock=97.5)
    entry = entry_of(trader)
    before = json.dumps(run_of(trader)["open"], sort_keys=True)

    def refused(*args):
        with pytest.raises(TraderError) as caught:
            trader.move_stop(*args)
        return caught.value.status, caught.value.message

    assert refused("AAPL-CALL", entry, 98.0, None, 100.0) == (404, "No running chart trade for AAPL Call.")
    assert refused("NVDA-CALL", "NVDA-CALL-1", 98.0, None, 100.0) == (
        409, "A newer Entry is running on NVDA Call: reload the chart and move the stop again.")
    assert refused("NVDA-CALL", entry, 100.0, None, 100.0) == (
        409, "NVDA is at 100.00, under that stop: it would sell at once. Use Stop to sell now.")
    assert refused("NVDA-CALL", entry, 101.0, None, 100.0)[0] == 409
    assert refused("NVDA-CALL", entry, 98.0, None, None) == (409, "No live NVDA price to check the stop against.")
    assert refused("NVDA-CALL", entry, "x", None, 100.0) == (400, "The new stop is not a price.")
    assert refused("NVDA-CALL", entry, 0, None, 100.0) == (400, "The new stop is not a price.")
    assert refused("NVDA-CALL", entry, 98.0, -1, 100.0) == (400, "The stop's option value is not a price.")
    assert json.dumps(run_of(trader)["open"], sort_keys=True) == before
    trader.stop("NVDA-CALL")
    assert refused("NVDA-CALL", entry, 98.0, None, 100.0) == (409, "This trade is stopping: its stop can no longer move.")
    world.step(trader)                                         # sold: the run is no longer waiting or open
    assert refused("NVDA-CALL", entry, 98.0, None, 100.0) == (404, "No running chart trade for NVDA Call.")


def test_move_stop_refuses_a_ticker_page_run_and_the_runner_phase(world):
    page = bought(world)                                       # a Ticker-page run: T1/T2 move its stop, not him
    with pytest.raises(TraderError) as caught:
        page.move_stop("NVDA-CALL", "NVDA-CALL-1", 98.0, None, 100.0)
    assert (caught.value.status, caught.value.message) == (404, "No running chart trade for NVDA Call.")
    world2 = World(world.dir.parent / "runner")
    trader = chart_bought(world2, price=1.10, qty=3, ask=1.10)
    world2.set(100.5, bid=2.20, ask=2.30)                      # +100%: the trail is in charge
    world2.step(trader)
    with pytest.raises(TraderError) as caught:
        trader.move_stop("NVDA-CALL", entry_of(trader), 99.0, None, 100.5)
    assert (caught.value.status, caught.value.message) == (409, "The +100% trail is in charge now; the stop no longer applies.")


def test_move_stop_on_a_followed_trade_survives_webulls_fill_update(world):
    trader, webull, entry = follower(world)
    webull.by_id[entry] = leg_state(filled=2, paid=1.00, bid=1.0)
    world.step(trader)
    out = trader.move_stop("NVDA-CALL", entry, 98.0, 0.40, 100.0)
    assert out["open"]["stopStock"] == 98.0 and out["open"]["stopOption"] == 0.40 and out["chart"]["stopLossPct"] == 60
    webull.by_id[entry] = leg_state(filled=3, paid=1.10, bid=1.0)       # Webull fills the rest at a new average
    world.step(trader)
    trade = run_of(trader)["open"]
    assert trade["stopStock"] == 98.0 and trade["stopKind"] == "moved"
    assert trade["stopOption"] == runner_exit.option_stop_price(1.10, 60)    # the follower's recompute keeps 60%
    webull.by_id[entry] = {**leg_state(filled=3, paid=1.10, bid=2.3), "phase": "runner"}
    with pytest.raises(TraderError) as caught:
        trader.move_stop("NVDA-CALL", entry, 98.5, None, 100.0)
    assert caught.value.status == 409 and "trail is in charge" in caught.value.message


def chart_bought_at_75(world, price=2.00, bid=0.85):
    """A chart trade paid $2.00 with a 75% option stop ($0.50), its bid since fallen to `bid`."""
    trader = world.trader()
    trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=price, qty=3,
                       stop_stock=97.5, stop_loss_pct=75)
    world.set(100.0, bid=round(price - 0.1, 2), ask=price)
    world.step(trader)
    assert run_of(trader)["open"]["stopOption"] == 0.50
    world.set(100.0, bid=bid, ask=round(bid + 0.1, 2))
    world.step(trader)
    assert run_of(trader)["open"]["bid"] == bid and run_of(trader)["status"] == "open"
    return trader


def test_move_stop_never_raises_the_option_stop_to_the_bid_or_over_it(world):
    """Review 2026-12-06: a move never sells. A 50% option stop ($1.00 on $2.00 paid) is over the $0.85 bid, so it
    would sell on the next checks: the old option stop stays and only the stock stop moves."""
    trader = chart_bought_at_75(world)
    stamp = world.now.replace(microsecond=0).isoformat()
    out = trader.move_stop("NVDA-CALL", entry_of(trader), 98.0, 1.00, 100.0)      # 1 - 1.00 / 2.00 = 50%
    trade = out["open"]
    assert trade["stopStock"] == 98.0 and trade["stopOption"] == 0.50
    assert out["chart"]["stopStock"] == 98.0 and out["chart"]["stopLossPct"] == 75     # only what was applied
    assert {"at": stamp, "text": "Option stop kept at $0.50: the bid $0.85 is already under the new one."} in trade["events"]
    world.set(100.0, bid=0.85, ask=0.95)
    world.step(trader, 3)
    run = run_of(trader)
    assert run["status"] == "open" and run["open"]["held"] == 3 and not run["trades"]


def test_move_stop_still_moves_the_option_stop_when_the_bid_is_well_over_it(world):
    trader = chart_bought_at_75(world, bid=1.90)
    out = trader.move_stop("NVDA-CALL", entry_of(trader), 98.0, 1.00, 100.0)
    assert out["open"]["stopOption"] == 1.00 and out["chart"]["stopLossPct"] == 50
    assert not any("Option stop kept" in e["text"] for e in out["open"]["events"])


def test_move_stop_on_a_followed_trade_keeps_the_option_stop_over_webulls_bid(world):
    webull = WebullState()
    trader = TickerTrader(world.dir, quotes_fetch=world.fetch, chain_fetch=world.chain_of, clock=lambda: world.now,
                          follow_fetch=webull)
    out = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=2.00, qty=3,
                             stop_stock=97.5, stop_loss_pct=75, follow=True)
    entry = out["chart"]["entryId"]
    webull.by_id[entry] = leg_state(filled=3, paid=2.00, bid=1.90)
    world.step(trader)
    webull.by_id[entry] = leg_state(filled=3, paid=2.00, bid=0.85)    # the leg's own bid, newer than the trade's
    out = trader.move_stop("NVDA-CALL", entry, 98.0, 1.00, 100.0)
    assert out["open"]["stopStock"] == 98.0 and out["open"]["stopOption"] == 0.50
    assert out["chart"]["stopLossPct"] == 75
    assert out["open"]["events"][-1]["text"] == "Option stop kept at $0.50: the bid $0.85 is already under the new one."


def test_stock_now_reads_a_fresh_stock_price_or_none(world):
    trader = world.trader()
    world.quotes["NVDA"] = {"last": 101.25}
    assert trader.stock_now("NVDA") == 101.25
    world.age = 600                                            # a quote ten minutes old is not live
    assert trader.stock_now("NVDA") is None
    world.age = 1
    world.quotes.pop("NVDA")
    assert trader.stock_now("NVDA") is None

    def broken(symbols):
        raise TimeoutError("no answer")
    trader._quotes_fetch = broken
    assert trader.stock_now("NVDA") is None


def test_entry_info_reads_no_webull_state_any_more(world):
    """2026-12-07 every Entry is its own order: Webull's state only decided busy, so entry_info no longer asks it."""
    trader, webull, entry = follower(world)
    webull.by_id[entry] = leg_state(filled=1, paid=1.05)
    webull.asked.clear()
    info = trader.entry_info("NVDA", "CALL")
    assert info["busy"] is False and info["pending"] is None and webull.asked == []
    assert [(e["entryId"], e["status"]) for e in info["entries"]] == [(entry, "waiting")]


# ---- 2026-12-07 drag a chart target: a running chart trade sells all it holds at his target (move_target) ----
# His "Target also I want move up and down like SL" and "Also sell at my target". Like move_stop: the route reads a
# fresh stock price outside the lock (stock_now) and hands it in; a move never sells by itself, only runner_exit does.

def test_move_target_on_a_waiting_chart_run_is_the_target_the_bought_trade_sells_at(world):
    trader = world.trader()
    start_on_chart(trader, price=1.10, stop_stock=97.5)
    out = trader.move_target("NVDA-CALL", entry_of(trader), 102.456, 100.0)
    assert out["status"] == "waiting" and out["chart"]["targetStock"] == 102.46
    assert out["chart"]["stopStock"] == 97.5                    # the stop is not touched
    out = trader.move_target("NVDA-CALL", entry_of(trader), None, None)       # removed: no price is needed
    assert "targetStock" not in out["chart"]
    out = trader.move_target("NVDA-CALL", entry_of(trader), 102.0, 100.0)
    world.set(100.0, bid=1.0, ask=1.10)
    world.step(trader)
    trade = run_of(trader)["open"]
    assert trade["targetStock"] == 102.0 and "targetMoves" not in trade
    world.set(101.9, bid=1.5, ask=1.6)
    world.step(trader)
    assert run_of(trader)["open"]["held"] == 3                 # not reached: nothing sold
    world.set(102.0, bid=1.6, ask=1.7)
    world.step(trader)
    done = run_of(trader)["trades"][0]
    assert done["reason"].endswith("Your target: Call target 102.00 reached with the stock at 102.00, sold 3 at $1.60.")
    assert "stopFired" not in done and done["pl"] == round((1.60 - 1.10) * 100 * 3, 2)


def test_move_target_on_an_open_chart_trade_records_the_move_and_sells_there(world):
    trader = chart_bought(world, price=1.10, ask=1.10, stop_stock=97.5)
    world.step(trader, 5)
    stamp = world.now.replace(microsecond=0).isoformat()
    out = trader.move_target("NVDA-CALL", entry_of(trader), 103.0, 100.0)
    trade = out["open"]
    assert trade["targetStock"] == 103.0 and out["chart"]["targetStock"] == 103.0
    assert trade["targetMoves"] == [{"at": stamp, "from": None, "to": 103.0}]
    assert trade["events"][-1] == {"at": stamp, "text": "Target moved to 103.00 by you."}
    assert (trade["stopStock"], trade["stopKind"]) == (97.5, "stop") and trade["held"] == 3
    out = trader.move_target("NVDA-CALL", entry_of(trader), 101.5, 100.0)
    assert out["open"]["targetMoves"][1] == {"at": stamp, "from": 103.0, "to": 101.5}
    world.set(101.6, bid=1.4, ask=1.5)
    world.step(trader)
    done = run_of(trader)["trades"][0]
    assert done["reason"].startswith("Target moved to 103.00 by you. Target moved to 101.50 by you.")
    assert done["reason"].endswith("Your target: Call target 101.50 reached with the stock at 101.60, sold 3 at $1.40.")
    assert "stopFired" not in done and done["held"] == 0


def test_move_target_removed_is_the_plus_100_rule_only(world):
    trader = chart_bought(world, price=1.10, ask=1.10)
    trader.move_target("NVDA-CALL", entry_of(trader), 101.0, 100.0)
    stamp = world.now.replace(microsecond=0).isoformat()
    out = trader.move_target("NVDA-CALL", entry_of(trader), None, None)
    trade = out["open"]
    assert "targetStock" not in trade and "targetStock" not in out["chart"]
    assert trade["targetMoves"][-1] == {"at": stamp, "from": 101.0, "to": None}
    assert trade["events"][-1]["text"] == "Target removed by you: the +100% rule only."
    world.set(105.0, bid=1.5, ask=1.6)
    world.step(trader, 3)
    assert run_of(trader)["open"]["held"] == 3                 # past the old target: nothing sold


def test_move_target_on_a_put_needs_the_target_under_the_stock(world):
    trader = world.trader()
    start_on_chart(trader, side="PUT", contract=PUT, strike=96, stop_stock=102.0)
    entry = entry_of(trader, "NVDA-PUT")
    with pytest.raises(TraderError) as refused:
        trader.move_target("NVDA-PUT", entry, 98.0, 97.5)
    assert (refused.value.status, refused.value.message) == (
        409, "NVDA is at 97.50, already past that target: it would sell at once. Use Stop to sell now.")
    assert trader.move_target("NVDA-PUT", entry, 97.0, 97.5)["chart"]["targetStock"] == 97.0


def test_move_target_refusals_change_nothing(world):
    trader = chart_bought(world, stop_stock=97.5)
    entry = entry_of(trader)
    before = json.dumps(run_of(trader)["open"], sort_keys=True)

    def refused(*args):
        with pytest.raises(TraderError) as caught:
            trader.move_target(*args)
        return caught.value.status, caught.value.message

    assert refused("AAPL-CALL", entry, 103.0, 100.0) == (404, "No running chart trade for AAPL Call.")
    assert refused("NVDA-CALL", "NVDA-CALL-1", 103.0, 100.0) == (
        409, "A newer Entry is running on NVDA Call: reload the chart and move the target again.")
    assert refused("NVDA-CALL", entry, 100.0, 100.0) == (
        409, "NVDA is at 100.00, already past that target: it would sell at once. Use Stop to sell now.")
    assert refused("NVDA-CALL", entry, 99.0, 100.0)[0] == 409
    assert refused("NVDA-CALL", entry, 103.0, None) == (409, "No live NVDA price to check the target against.")
    for bad in ("x", 0, -1, True, "", float("nan")):
        assert refused("NVDA-CALL", entry, bad, 100.0) == (400, "The new target is not a price.")
    assert json.dumps(run_of(trader)["open"], sort_keys=True) == before
    trader.stop("NVDA-CALL")
    assert refused("NVDA-CALL", entry, 103.0, 100.0) == (409, "This trade is stopping: its target can no longer move.")
    world.step(trader)
    assert refused("NVDA-CALL", entry, 103.0, 100.0) == (404, "No running chart trade for NVDA Call.")
    page = bought(World(world.dir.parent / "page"))            # a Ticker-page run: its T1/T2/T3 are not his to drag
    with pytest.raises(TraderError) as caught:
        page.move_target("NVDA-CALL", "NVDA-CALL-1", 103.0, 100.0)
    assert caught.value.status == 404


def test_move_target_in_the_runner_phase_sells_the_rest_there(world):
    trader = chart_bought(world, price=1.10, qty=3, ask=1.10)
    world.set(100.5, bid=2.20, ask=2.30)                       # +100%: 2 sold, the runner trails
    world.step(trader)
    assert run_of(trader)["open"]["held"] == 1 and run_of(trader)["open"]["exit"]["phase"] == "runner"
    out = trader.move_target("NVDA-CALL", entry_of(trader), 102.0, 100.5)
    assert out["open"]["targetStock"] == 102.0
    world.set(102.1, bid=2.60, ask=2.70)
    world.step(trader)
    done = run_of(trader)["trades"][0]
    assert done["reason"].endswith("Your target: Call target 102.00 reached with the stock at 102.10, sold 1 at $2.60.")


def test_start_chart_takes_his_target_and_checks_it_against_the_stop(world):
    trader = world.trader()
    out = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3,
                             stop_stock=97.5, target_stock=103.456)
    assert out["chart"]["targetStock"] == 103.46
    assert "targetStock" not in start_on_chart(World(world.dir.parent / "none").trader())["chart"]   # none: today's
    for side, contract, stop, bad in (("CALL", CALL, 97.5, 97.5), ("CALL", CALL, 97.5, 90.0), ("PUT", PUT, 102.0, 102.0),
                                      ("PUT", PUT, 102.0, 110.0), ("CALL", CALL, None, "x"), ("CALL", CALL, None, 0),
                                      ("CALL", CALL, None, True)):
        fresh = World(world.dir.parent / f"bad-{side}-{bad}").trader()
        with pytest.raises(TraderError) as caught:
            fresh.start_chart("NVDA", side, contract=contract, strike=104 if side == "CALL" else 96, expiry=EXPIRY,
                              price=1.10, qty=3, stop_stock=stop, target_stock=bad)
        assert (caught.value.status, caught.value.message) == (400, "The target is not a price.")
        assert fresh.snapshot()["runs"] == []
    no_stop = World(world.dir.parent / "nostop").trader()
    assert no_stop.start_chart("NVDA", "PUT", contract=PUT, strike=96, expiry=EXPIRY, price=1.10, qty=3,
                               stop_stock=None, target_stock=95.0)["chart"]["targetStock"] == 95.0


def test_each_entry_carries_its_own_target(world):
    trader = world.trader()
    trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3, stop_stock=97.5,
                       target_stock=103.0)
    out = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.20, qty=3,
                             stop_stock=97.5, target_stock=104.0)
    assert out["chart"]["targetStock"] == 104.0
    out = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.30, qty=3,
                             stop_stock=97.5)
    assert "targetStock" not in out["chart"]                   # his newest Entry had none: the +100% rule only
    assert [trader.chart_run(r).get("targetStock") for r in ("NVDA-CALL", "NVDA-CALL-2")] == [103.0, 104.0]


def test_move_stop_and_target_on_slot_two_use_run_fields_not_id(world):
    """2026-12-07: "NVDA-CALL-2".rpartition("-") is ("NVDA-CALL", "2"): the texts and checks read the run's own
    ticker and side. BRK.B (a dot ticker) the same."""
    world.chains["BRK.B"] = chain()
    trader = world.trader()
    brk = "BRK.B 261120C00104000"
    for _ in range(2):
        trader.start_chart("BRK.B", "CALL", contract=brk, strike=104, expiry=EXPIRY, price=1.10, qty=1,
                           stop_stock=97.5)
    entry = trader.chart_run("BRK.B-CALL-2")["entryId"]
    out = trader.move_stop("BRK.B-CALL-2", entry, 98.0, None, 100.0)
    assert out["id"] == "BRK.B-CALL-2" and out["chart"]["stopStock"] == 98.0
    assert trader.chart_run("BRK.B-CALL")["stopStock"] == 97.5
    out = trader.move_target("BRK.B-CALL-2", entry, 103.0, 100.0)
    assert out["chart"]["targetStock"] == 103.0 and "targetStock" not in trader.chart_run("BRK.B-CALL")
    for move, args in ((trader.move_stop, (entry, 100.5, None, 100.0)), (trader.move_target, (entry, 99.0, 100.0))):
        with pytest.raises(TraderError) as caught:
            move("BRK.B-CALL-2", *args)
        assert caught.value.message.startswith("BRK.B is at 100.00")
    with pytest.raises(TraderError) as stale:
        trader.move_stop("BRK.B-CALL-2", "BRK.B-CALL-2-1", 98.0, None, 100.0)
    assert stale.value.message == "A newer Entry is running on BRK.B Call: reload the chart and move the stop again."
    with pytest.raises(TraderError) as gone:
        trader.move_target("BRK.B-CALL-3", entry, 103.0, 100.0)
    assert (gone.value.status, gone.value.message) == (404, "No running chart trade for that ticker.")


def test_a_followed_webull_fill_carries_the_charts_target(world):
    webull = WebullState()
    trader = TickerTrader(world.dir, quotes_fetch=world.fetch, chain_fetch=world.chain_of, clock=lambda: world.now,
                          follow_fetch=webull)
    out = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3,
                             stop_stock=97.5, follow=True, target_stock=103.0)
    entry = out["chart"]["entryId"]
    webull.by_id[entry] = leg_state(filled=3, paid=1.00, bid=1.0)
    world.step(trader)
    assert run_of(trader)["open"]["targetStock"] == 103.0
    out = trader.move_target("NVDA-CALL", entry, 104.0, 100.0)
    assert out["open"]["targetStock"] == 104.0 and out["chart"]["targetStock"] == 104.0
    webull.by_id[entry] = leg_state(filled=3, paid=1.05, bid=1.0)      # Webull's fill update keeps the moved target
    world.step(trader)
    assert run_of(trader)["open"]["targetStock"] == 104.0


# ---- review 2026-12-07: an Entry's target the stock is already past never sells the moment it buys ----
# move_target refuses such a target ("it would sell at once"); the Entry path keeps the same rule: start_chart refuses
# it against a fresh price, and a buy that fills with the stock already past it drops the target instead of selling.

def test_start_chart_refuses_a_target_the_stock_is_already_past(world):
    for side, contract, strike, stop, target, now in (("CALL", CALL, 104, 98.0, 101.5, 102.0),
                                                      ("CALL", CALL, 104, 98.0, 102.0, 102.0),
                                                      ("PUT", PUT, 96, 104.0, 99.0, 98.5)):
        fresh = World(world.dir.parent / f"past-{side}-{target}").trader()
        with pytest.raises(TraderError) as caught:
            fresh.start_chart("NVDA", side, contract=contract, strike=strike, expiry=EXPIRY, price=1.10, qty=3,
                              stop_stock=stop, target_stock=target, stock_now=now)
        assert (caught.value.status, caught.value.message) == (
            409, f"NVDA is at {now:.2f}, already past your target {target:.2f}: it would sell as soon as it buys. "
                 "Move the target or take it away.")
        assert fresh.snapshot()["runs"] == []
    ok = World(world.dir.parent / "past-ok").trader()
    assert ok.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3, stop_stock=98.0,
                          target_stock=103.0, stock_now=102.0)["chart"]["targetStock"] == 103.0
    # no fresh price at the tap: taken, the buy checks it
    none = World(world.dir.parent / "past-none").trader()
    assert none.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3, stop_stock=98.0,
                            target_stock=101.5, stock_now=None)["chart"]["targetStock"] == 101.5


def test_a_buy_with_the_stock_already_past_his_target_drops_it_and_sells_nothing(world):
    trader = world.trader()
    trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3, stop_stock=98.0,
                       target_stock=101.5, stock_now=100.0)
    world.set(102.0, bid=1.0, ask=1.10)                         # NVDA ran past 101.50 before the ask came down
    world.step(trader)
    trade = run_of(trader)["open"]
    assert trade["held"] == 3 and "targetStock" not in trade
    assert trade["events"][-1]["text"] == ("Your target 101.50 taken away: NVDA was already at 102.00 when it bought, "
                                           "past it. The +100% rule only; drag a new target to set one.")
    world.step(trader, 3)
    assert run_of(trader)["open"]["held"] == 3                 # nothing sold at once
    world.set(103.0, bid=1.2, ask=1.3)
    world.step(trader)
    assert run_of(trader)["open"]["held"] == 3


def test_a_buy_without_a_live_stock_price_checks_his_target_on_the_first_fresh_one(world):
    trader = world.trader()
    trader.start_chart("NVDA", "PUT", contract=PUT, strike=96, expiry=EXPIRY, price=1.10, qty=3, stop_stock=104.0,
                       target_stock=99.0)
    world.set(98.0, bid=1.0, ask=1.10, contract=PUT)
    world.quotes["NVDA"]["quoteAt"] = world.now.timestamp() - 3600          # the stock quote is an hour old
    world.step(trader)
    trade = run_of(trader, "NVDA-PUT")["open"]
    assert trade["held"] == 3 and trade["targetStock"] == 99.0             # bought; the target is not judged yet
    world.set(98.0, bid=1.0, ask=1.10, contract=PUT)                        # a fresh 98.00: already past 99.00
    world.step(trader)
    trade = run_of(trader, "NVDA-PUT")["open"]
    assert trade["held"] == 3 and "targetStock" not in trade
    assert trade["events"][-1]["text"].startswith("Your target 99.00 taken away: NVDA was already at 98.00")


def test_a_target_the_stock_was_short_of_at_the_buy_still_sells_when_reached(world):
    trader = world.trader()
    trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3, stop_stock=98.0,
                       target_stock=101.5, stock_now=100.0)
    world.set(100.0, bid=1.0, ask=1.10)
    world.step(trader)
    assert run_of(trader)["open"]["targetStock"] == 101.5
    world.set(101.5, bid=1.5, ask=1.6)
    world.step(trader)
    done = run_of(trader)["trades"][0]
    assert done["reason"].endswith("Your target: Call target 101.50 reached with the stock at 101.50, sold 3 at $1.50.")


def test_a_followed_trade_drops_the_target_its_webull_leg_took_away_at_the_fill(world):
    webull = WebullState()
    trader = TickerTrader(world.dir, quotes_fetch=world.fetch, chain_fetch=world.chain_of, clock=lambda: world.now,
                          follow_fetch=webull)
    out = trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry=EXPIRY, price=1.10, qty=3,
                             stop_stock=97.5, follow=True, target_stock=103.0)
    entry = out["chart"]["entryId"]
    webull.by_id[entry] = {**leg_state(filled=3, paid=1.00, bid=1.0), "targetStock": 103.0}
    world.step(trader)
    assert run_of(trader)["open"]["targetStock"] == 103.0
    webull.by_id[entry] = {**leg_state(filled=3, paid=1.00, bid=1.0), "targetStock": None}
    world.step(trader)
    run = run_of(trader)
    assert "targetStock" not in run["open"] and "targetStock" not in run["chart"]
    assert run["open"]["events"][-1]["text"] == ("Webull Margin took your target away: NVDA was already past it when "
                                                 "the buy filled.")
