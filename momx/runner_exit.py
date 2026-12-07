"""Exit rule for chart Entry trades: sell 80% at +100%, then trail the runner.

One contract (2026-12-03, his "For 1 cons it reach 100% move SL to 30% profit then use trailing stop to 50%"):
nothing can be sold at +100%, so the stop moves to +30% profit on what was paid, and trails at half the best bid
once that is higher. More contracts keep the runner trail of "best bid less what was paid".

Pure logic: no I/O, no clock. Money is compared in whole cents.
"""


def _c(x):
    return int(round(float(x) * 100))


def new_state():
    return {"phase": "before", "peak": None, "trailChecks": 0, "stopChecks": 0}


def first_sale(held):
    held = int(held)
    return held - max(1, held - held * 4 // 5)


FLOOR_PROFIT = 1.30      # one contract: the stop at +100% moves to +30% profit
TRAIL_SHARE = 0.50       # ... and trails at half the best bid once that is higher


def _stop_c(state, entry):
    """The runner's stop in cents."""
    if state.get("floor") is not None:
        return max(_c(state["floor"]), int(_c(state["peak"]) * TRAIL_SHARE))
    return _c(state["peak"]) - _c(entry)


def trail_stop(state, entry):
    if state.get("phase") != "runner" or state.get("peak") is None:
        return None
    return round(_stop_c(state, entry) / 100, 2)


def option_stop_price(paid, loss_pct=None):
    """The bid at or under which the option stop sells, in whole cents: half the price paid, or the chart stop's
    loss (2026-12-06 OI stop, 50-75%) so the option stop never sells before the stock reaches the chart's stop."""
    paid_c = _c(paid or 0)
    if paid_c <= 0:
        return None
    if loss_pct is None:
        return (paid_c // 2) / 100
    return max(1, int(paid_c * (100 - int(loss_pct)) // 100)) / 100     # never $0.00 (a 3c option at 67%)


def option_stop_pct(paid_c, stop_c):
    """The loss an option stop was set at: the first whole percent from 50 to 75 whose cents (option_stop_price's rule)
    are this stop, so $0.54 on $1.37 reads the 60% it came from, not the 61% it works out to; else the plain loss."""
    for pct in range(50, 76):
        if max(1, paid_c * (100 - pct) // 100) == stop_c:
            return pct
    return int(round((paid_c - stop_c) / paid_c * 100))


def _target_sale(bid, held, side, stock, target_stock, verb):
    """His dragged target (2026-12-07, "Also sell at my target"): everything still held is sold once the stock reaches
    it. Only on a stock price: no price, no target sale (the option rules still run)."""
    if target_stock is None or stock is None or held <= 0:
        return None
    if not (stock >= target_stock if side == "CALL" else stock <= target_stock):
        return None
    word = "Call" if side == "CALL" else "Put"
    return {"qty": held, "kind": "target", "text": (
        f"Your target: {word} target {target_stock:.2f} reached with the stock at {stock:.2f}, "
        f"{verb} {held} at ${bid:.2f}.")}


def step(state, *, bid, entry, held, side, stock, stop_stock, verb="sold", option_stop=None, target_stock=None):
    """One check of the rule. verb: "sold" where the sale is booked at once (the Simulation); "selling" where
    it is only decided and the broker still has to fill it (Webull, 2026-12-03: never claim a sale it did not make).
    option_stop: the option stop's bid (option_stop_price); None is half the entry, as before.
    target_stock (2026-12-07): his dragged target; None is today's rule exactly."""
    bid_c, entry_c = _c(bid), _c(entry)
    stop_at_c = _c(option_stop) if option_stop is not None and option_stop > 0 else entry_c // 2
    held = int(held)

    if state["phase"] == "runner":
        target = _target_sale(bid, held, side, stock, target_stock, verb)
        if target:
            return target           # the runner's rest goes at his target, before the trail is even counted
        if state["peak"] is None or bid_c > _c(state["peak"]):
            state["peak"] = bid
        stop_c = _stop_c(state, entry)
        if bid_c <= stop_c:
            state["trailChecks"] += 1
        else:
            state["trailChecks"] = 0
        if state["trailChecks"] >= 2 and held > 0 and state.get("floor") is not None:
            return {"qty": held, "kind": "trail", "text": (
                f"Trailing stop: the bid ${bid:.2f} is at or under the stop ${stop_c / 100:.2f} "
                f"(the higher of +30% on the ${entry:.2f} paid and half the best bid ${state['peak']:.2f}), "
                f"{verb} {held} at ${bid:.2f}.")}
        if state["trailChecks"] >= 2 and held > 0:
            return {"qty": held, "kind": "trail", "text": (
                f"Trailing stop: the bid ${bid:.2f} is at or under the stop ${stop_c / 100:.2f} "
                f"(best bid ${state['peak']:.2f} less ${entry:.2f} paid), {verb} {held} at ${bid:.2f}.")}
        return None

    # phase "before"
    if stock is not None and stop_stock is not None and held > 0:
        hit = stock <= stop_stock if side == "CALL" else stock >= stop_stock
        if hit:
            word = "Call" if side == "CALL" else "Put"
            return {"qty": held, "kind": "stock-stop", "text": (
                f"Stock stop: {word} stop {stop_stock:.2f} reached with the stock at {stock:.2f}, "
                f"{verb} {held} at ${bid:.2f}.")}

    # after the stock stop (a stop always outranks a target), before the option-stop count and the +100% step
    target = _target_sale(bid, held, side, stock, target_stock, verb)
    if target:
        return target

    if bid_c <= stop_at_c:
        state["stopChecks"] += 1
    else:
        state["stopChecks"] = 0
    if state["stopChecks"] >= 2 and held > 0:
        pct = int(round((entry - bid) / entry * 100))
        stop_pct = option_stop_pct(entry_c, stop_at_c)
        return {"qty": held, "kind": "option-stop", "text": (
            f"Option stop: the bid ${bid:.2f} is down {pct}% from the ${entry:.2f} paid "
            f"(the stop is {stop_pct}%), {verb} {held} at ${bid:.2f}.")}

    if bid_c >= 2 * entry_c:
        state["phase"] = "runner"
        state["peak"] = bid
        state["trailChecks"] = 0
        state["stopChecks"] = 0
        if held <= 0:
            return None
        n = first_sale(held)
        k = held - n
        stop = (bid_c - entry_c) / 100
        if n == 0:
            state["floor"] = round(round(entry_c * FLOOR_PROFIT) / 100, 2)
            text = (f"Up 100%: holding {k}. Its stop is now +30% profit ${state['floor']:.2f}, and it trails at "
                    f"half the best bid once that is higher.")
        else:
            text = (f"Up 100%: {verb} {n} at ${bid:.2f}. The other {k} trail ${stop:.2f} "
                    f"(best bid less the ${entry:.2f} paid).")
        return {"qty": n, "kind": "double", "text": text}
    return None
