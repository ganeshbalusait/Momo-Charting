import pytest

from momx.runner_exit import first_sale, new_state, step, trail_stop


def _go(s, bid, held=1, side="CALL", stock=None, stop_stock=None, entry=1.10):
    return step(s, bid=bid, entry=entry, held=held, side=side, stock=stock, stop_stock=stop_stock)


@pytest.mark.parametrize("held,sold", [(1, 0), (2, 1), (3, 2), (4, 3), (5, 4), (10, 8)])
def test_first_sale_keeps_at_least_one(held, sold):
    assert first_sale(held) == sold


def test_new_state_shape():
    assert new_state() == {"phase": "before", "peak": None, "trailChecks": 0, "stopChecks": 0}


def test_up_100_sells_80_and_starts_the_runner_at_break_even():
    s = new_state()
    act = step(s, bid=2.20, entry=1.10, held=3, side="CALL", stock=101, stop_stock=98)
    assert act["qty"] == 2 and act["kind"] == "double" and s["phase"] == "runner"
    assert trail_stop(s, 1.10) == 1.10


def test_trail_moves_up_only_and_needs_two_checks():
    s = new_state()
    _go(s, 2.20, held=3)
    assert _go(s, 3.30) is None
    assert trail_stop(s, 1.10) == 2.20
    assert _go(s, 2.50) is None
    assert trail_stop(s, 1.10) == 2.20  # peak stays 3.30
    assert _go(s, 2.20) is None
    assert s["trailChecks"] == 1
    act = _go(s, 2.10)
    assert act["kind"] == "trail" and act["qty"] == 1


def test_a_bid_above_the_trail_resets_the_count():
    s = new_state()
    _go(s, 2.20, held=3)
    assert _go(s, 1.10, held=1) is None
    assert s["trailChecks"] == 1
    assert _go(s, 1.50, held=1) is None
    assert s["trailChecks"] == 0
    assert _go(s, 1.10, held=1) is None
    assert s["trailChecks"] == 1


def test_one_contract_sells_nothing_at_100_then_trails_from_break_even():
    s = new_state()
    act = _go(s, 2.20, held=1)
    assert act["kind"] == "double" and act["qty"] == 0
    assert s["phase"] == "runner"
    assert trail_stop(s, 1.10) == 1.10
    assert _go(s, 2.00, held=1) is None  # runner returned once only


def test_option_stop_needs_two_checks_before_100():
    s = new_state()
    assert _go(s, 0.55, held=4) is None
    assert s["stopChecks"] == 1
    act = _go(s, 0.55, held=4)
    assert act["kind"] == "option-stop" and act["qty"] == 4


def test_option_stop_count_resets_on_a_bid_above():
    s = new_state()
    _go(s, 0.55, held=4)
    assert _go(s, 0.80, held=4) is None
    assert s["stopChecks"] == 0
    assert _go(s, 0.55, held=4) is None


def test_call_stock_stop_sells_all_immediately():
    s = new_state()
    act = _go(s, 1.00, held=3, side="CALL", stock=97.5, stop_stock=98)
    assert act["kind"] == "stock-stop" and act["qty"] == 3


def test_put_stock_stop_fires_when_stock_rises_to_it():
    s = new_state()
    assert _go(s, 1.00, held=2, side="PUT", stock=102.9, stop_stock=103) is None
    act = _go(s, 1.00, held=2, side="PUT", stock=103, stop_stock=103)
    assert act["kind"] == "stock-stop" and act["qty"] == 2


def test_stock_stop_skipped_when_a_value_is_missing():
    s = new_state()
    assert _go(s, 1.00, held=2, stock=None, stop_stock=98) is None
    assert _go(s, 1.00, held=2, stock=90, stop_stock=None) is None


def test_old_stops_no_longer_apply_to_the_runner():
    s = new_state()
    _go(s, 2.20, held=3)
    assert _go(s, 1.50, held=1, stock=50, stop_stock=98) is None


def test_money_compares_in_whole_cents():
    s = new_state()
    # 0.1+0.2-style float noise: 1.15*2 = 2.3 exactly in cents
    act = _go(s, 2.30, held=2, entry=1.15)
    assert act["kind"] == "double"
    s = new_state()
    assert _go(s, 0.57, held=2, entry=1.15) is None  # stop is 0.57 -> check 1
    assert s["stopChecks"] == 1


def test_nothing_to_sell_returns_none():
    s = new_state()
    assert _go(s, 2.20, held=0) is None


def test_texts_are_exact():
    s = new_state()
    act = step(s, bid=2.20, entry=1.10, held=3, side="CALL", stock=None, stop_stock=None)
    assert act["text"] == "Up 100%: sold 2 at $2.20. The other 1 trail $1.10 (best bid less the $1.10 paid)."
    s = new_state()
    act = _go(s, 2.20, held=1)
    assert act["text"] == "Up 100%: holding 1. Its stop is now break-even $1.10 and trails the best bid."
    s = new_state()
    _go(s, 2.20, held=3)
    _go(s, 3.30)
    _go(s, 2.00)
    act = _go(s, 2.00)
    assert act["text"] == ("Trailing stop: the bid $2.00 is at or under the stop $2.20 "
                           "(best bid $3.30 less $1.10 paid), sold 1 at $2.00.")
    s = new_state()
    _go(s, 0.55, held=4)
    act = _go(s, 0.55, held=4)
    assert act["text"] == ("Option stop: the bid $0.55 is down 50% from the $1.10 paid "
                           "(the stop is 50%), sold 4 at $0.55.")
    s = new_state()
    act = _go(s, 1.00, held=3, side="CALL", stock=97.5, stop_stock=98)
    assert act["text"] == "Stock stop: Call stop 98.00 reached with the stock at 97.50, sold 3 at $1.00."
    s = new_state()
    act = _go(s, 1.00, held=2, side="PUT", stock=103, stop_stock=103)
    assert act["text"] == "Stock stop: Put stop 103.00 reached with the stock at 103.00, sold 2 at $1.00."
