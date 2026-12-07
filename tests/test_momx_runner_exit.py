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


def test_one_contract_at_100_moves_its_stop_to_30_pct_profit_then_trails_half_the_best_bid():
    # 2026-12-03 his "For 1 cons it reach 100% move SL to 30% profit then use trailing stop to 50%" (QQQ ran to
    # +440% after the old break-even trail sold it at +8%).
    s = new_state()
    act = _go(s, 2.20, held=1)
    assert act["kind"] == "double" and act["qty"] == 0
    assert s["phase"] == "runner" and s["floor"] == 1.43
    assert trail_stop(s, 1.10) == 1.43                   # +30% on $1.10 paid
    assert _go(s, 2.00, held=1) is None                  # runner returned once only
    _go(s, 4.00, held=1)
    assert trail_stop(s, 1.10) == 2.00                   # half of the $4.00 best bid is above the floor
    assert _go(s, 2.00, held=1) is None                  # first check at the stop
    act = _go(s, 2.00, held=1)
    assert act["kind"] == "trail" and act["qty"] == 1


def test_one_contract_floor_sells_when_the_bid_falls_back_to_30_pct_profit():
    s = new_state()
    _go(s, 2.20, held=1)
    _go(s, 2.60, held=1)                                 # half of 2.60 is 1.30, under the 1.43 floor
    assert trail_stop(s, 1.10) == 1.43
    assert _go(s, 1.43, held=1) is None
    act = _go(s, 1.43, held=1)
    assert act["kind"] == "trail" and act["text"] == (
        "Trailing stop: the bid $1.43 is at or under the stop $1.43 (the higher of +30% on the $1.10 paid and half "
        "the best bid $2.60), sold 1 at $1.43.")


def test_todays_qqq_would_have_sold_at_its_30_pct_floor():
    s = new_state()
    step(s, bid=1.04, entry=0.52, held=1, side="CALL", stock=None, stop_stock=None)
    step(s, bid=1.08, entry=0.52, held=1, side="CALL", stock=None, stop_stock=None)
    assert trail_stop(s, 0.52) == 0.68


def test_three_contracts_keep_the_old_runner_trail():
    s = new_state()
    _go(s, 2.20, held=3)
    assert "floor" not in s or s["floor"] is None
    assert trail_stop(s, 1.10) == 1.10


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
    assert act["text"] == ("Up 100%: holding 1. Its stop is now +30% profit $1.43, and it trails at half the best bid "
                           "once that is higher.")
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


# 2026-12-06 OI stop ("set SL 0.5 below here 719.5"): the chart's stop can lose more than 50%, so the option stop
# sells at the chart stop's loss instead, or its fixed -50% sale would fire before the stock reaches the stop.
def test_option_stop_price_is_half_or_the_charts_loss():
    from momx.runner_exit import option_stop_price
    assert option_stop_price(0.81) == 0.40
    assert option_stop_price(0.81, 60) == 0.32
    assert option_stop_price(1.10, 50) == 0.55
    assert option_stop_price(0) is None


def test_a_given_option_stop_replaces_the_50_percent_stop():
    s = new_state()
    for _ in range(3):
        assert step(s, bid=0.38, entry=0.81, held=2, side="CALL", stock=None, stop_stock=None, option_stop=0.32) is None
    assert step(s, bid=0.32, entry=0.81, held=2, side="CALL", stock=None, stop_stock=None, option_stop=0.32) is None
    act = step(s, bid=0.32, entry=0.81, held=2, side="CALL", stock=None, stop_stock=None, option_stop=0.32)
    assert act["kind"] == "option-stop" and act["qty"] == 2
    assert act["text"] == "Option stop: the bid $0.32 is down 60% from the $0.81 paid (the stop is 60%), sold 2 at $0.32."


def test_a_half_option_stop_on_an_odd_cent_fill_still_says_50_percent():
    # 2026-12-06 review: $0.81 paid, half is $0.40 (41/81 = 51%); the stop is still the 50% stop.
    s = new_state()
    act = None
    for _ in range(6):
        act = step(s, bid=0.40, entry=0.81, held=1, side="CALL", stock=None, stop_stock=None, option_stop=0.40) or act
    assert act["kind"] == "option-stop"
    assert "(the stop is 50%)" in act["text"]



def test_the_oi_option_stop_is_never_zero_and_its_text_says_the_sent_loss():
    # 2026-12-06 2nd review: a 3c option at a 67% stop floors to $0.00 (then the half stop sold first); it is 1c now.
    # $1.37 paid at 60% sells at $0.54, which reads 61% recomputed; the text says the 60% that was set.
    from momx.runner_exit import option_stop_price
    assert option_stop_price(0.03, 67) == 0.01
    assert option_stop_price(1.37, 60) == 0.54
    s = new_state()
    act = None
    for _ in range(6):
        act = step(s, bid=0.54, entry=1.37, held=1, side="CALL", stock=None, stop_stock=None, option_stop=0.54) or act
    assert "(the stop is 60%)" in act["text"]


# ---- 2026-12-07 drag a chart target ("Target also I want move up and down like SL", "Also sell at my target"): ----
# a running chart trade sells everything still held when the stock reaches his target, as well as by the +100% rule.

def test_a_call_target_reached_sells_all_held():
    s = new_state()
    act = step(s, bid=1.60, entry=1.10, held=3, side="CALL", stock=195.0, stop_stock=180.0, target_stock=195.0)
    assert act == {"qty": 3, "kind": "target", "text": (
        "Your target: Call target 195.00 reached with the stock at 195.00, sold 3 at $1.60.")}
    assert s["phase"] == "before"


def test_a_put_target_reached_sells_all_held_and_says_selling_for_webull():
    s = new_state()
    act = step(s, bid=1.40, entry=1.10, held=2, side="PUT", stock=94.5, stop_stock=103.0, verb="selling",
               target_stock=95.0)
    assert act["kind"] == "target" and act["qty"] == 2
    assert act["text"] == "Your target: Put target 95.00 reached with the stock at 94.50, selling 2 at $1.40."


def test_a_target_not_reached_sells_nothing_and_the_old_rules_still_run():
    s = new_state()
    assert step(s, bid=1.30, entry=1.10, held=3, side="CALL", stock=194.99, stop_stock=None, target_stock=195.0) is None
    assert step(s, bid=1.30, entry=1.10, held=3, side="PUT", stock=95.01, stop_stock=None, target_stock=95.0) is None
    act = step(s, bid=2.20, entry=1.10, held=3, side="CALL", stock=190.0, stop_stock=None, target_stock=195.0)
    assert act["kind"] == "double" and act["qty"] == 2              # +100% before the target: today's rule


def test_the_runner_phase_sells_the_rest_at_the_target_first():
    s = new_state()
    step(s, bid=2.20, entry=1.10, held=3, side="CALL", stock=190.0, stop_stock=None, target_stock=195.0)
    assert s["phase"] == "runner"
    assert step(s, bid=2.50, entry=1.10, held=1, side="CALL", stock=194.0, stop_stock=None, target_stock=195.0) is None
    act = step(s, bid=2.60, entry=1.10, held=1, side="CALL", stock=195.2, stop_stock=None, target_stock=195.0)
    assert act == {"qty": 1, "kind": "target", "text": (
        "Your target: Call target 195.00 reached with the stock at 195.20, sold 1 at $2.60.")}


def test_the_stock_stop_comes_before_the_target_and_the_target_before_the_option_stop():
    s = new_state()
    act = step(s, bid=0.50, entry=1.10, held=2, side="CALL", stock=97.0, stop_stock=98.0, target_stock=96.0)
    assert act["kind"] == "stock-stop"                              # a broken dragged target can never outrank the stop
    s = new_state()
    s["stopChecks"] = 1
    act = step(s, bid=0.50, entry=1.10, held=2, side="CALL", stock=196.0, stop_stock=None, target_stock=195.0)
    assert act["kind"] == "target" and s["stopChecks"] == 1


def test_no_target_or_no_stock_price_is_todays_rule_exactly():
    for target, stock in ((None, 300.0), (195.0, None)):
        s, old = new_state(), new_state()
        for bid in (1.30, 0.55, 0.55, 2.20, 3.00, 1.50, 1.40):
            got = step(s, bid=bid, entry=1.10, held=3, side="CALL", stock=stock, stop_stock=None, target_stock=target)
            want = step(old, bid=bid, entry=1.10, held=3, side="CALL", stock=stock, stop_stock=None)
            assert got == want and s == old
    s = new_state()
    assert step(s, bid=1.60, entry=1.10, held=0, side="CALL", stock=200.0, stop_stock=None, target_stock=195.0) is None
