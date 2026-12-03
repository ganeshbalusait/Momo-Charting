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


def step(state, *, bid, entry, held, side, stock, stop_stock, verb="sold"):
    """One check of the rule. verb: "sold" where the sale is booked at once (the Simulation); "selling" where
    it is only decided and the broker still has to fill it (Webull, 2026-12-03: never claim a sale it did not make)."""
    bid_c, entry_c = _c(bid), _c(entry)
    held = int(held)

    if state["phase"] == "runner":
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

    if bid_c <= entry_c // 2:
        state["stopChecks"] += 1
    else:
        state["stopChecks"] = 0
    if state["stopChecks"] >= 2 and held > 0:
        pct = int(round((entry - bid) / entry * 100))
        return {"qty": held, "kind": "option-stop", "text": (
            f"Option stop: the bid ${bid:.2f} is down {pct}% from the ${entry:.2f} paid "
            f"(the stop is 50%), {verb} {held} at ${bid:.2f}.")}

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
