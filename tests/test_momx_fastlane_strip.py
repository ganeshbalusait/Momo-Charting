"""The scanner strip's own rule (Ganesh, 2026-12-01):

"Rvol showing only from timeframes 1hr/2hr/4hr. small timeframes no needed. rvol >=1"
and "remove banner LOST".
"""

from __future__ import annotations

from momx import fastlane, momo_alert

UNIVERSE = ["AAA", "BBB", "CCC"]


def row(symbol, passed=False, **rvol):
    cells = {"5m": 0.2, "15m": 0.2, "30m": 0.2, "1h": 0.2, "2h": 0.2, "4h": 0.2, "D": 0.2}
    cells.update({key.replace("_", ""): value for key, value in rvol.items()})
    return {"symbol": symbol, "scanPass": passed, "pctChange": 1.0,
            "rvol": {key: {"value": value} for key, value in cells.items()}}


def board(*rows):
    return {"list": "Watchlist", "universe": UNIVERSE, "rows": list(rows)}


def chips(events):
    return [(e["type"], e["symbol"], e.get("timeframe")) for e in events]


def test_the_rule_is_one_two_and_four_hours_at_one_or_more():
    assert fastlane.STRIP_RVOL_TIMEFRAMES == ("1h", "2h", "4h")
    assert fastlane.STRIP_RVOL_THRESHOLD == 1.0


def test_small_timeframes_never_make_a_chip_however_loud():
    before = board(row("AAA"))
    now = board(row("AAA", **{"5m": 9.0, "15m": 8.0, "30m": 7.0, "D": 6.0}))
    assert fastlane.strip_events(before, now) == []


def test_each_of_1h_2h_4h_makes_a_chip_on_reaching_exactly_one():
    before = board(row("AAA"), row("BBB"), row("CCC"))
    now = board(row("AAA", **{"1h": 1.0}), row("BBB", **{"2h": 1.0}), row("CCC", **{"4h": 2.5}))
    assert chips(fastlane.strip_events(before, now)) == [
        ("rvol_spike", "AAA", "1h"), ("rvol_spike", "BBB", "2h"), ("rvol_spike", "CCC", "4h"),
    ]


def test_just_under_one_makes_no_chip():
    assert fastlane.strip_events(board(row("AAA")), board(row("AAA", **{"1h": 0.99, "2h": 0.99, "4h": 0.99}))) == []


def test_a_ticker_that_stays_at_or_above_one_is_not_news_again():
    held = board(row("AAA", **{"1h": 1.4}))
    assert fastlane.strip_events(held, board(row("AAA", **{"1h": 1.8}))) == []


def test_no_lost_chip_and_new_matches_still_show():
    before = board(row("AAA", True), row("BBB", False))
    now = board(row("AAA", False), row("BBB", True))
    assert chips(fastlane.strip_events(before, now)) == [("new_match", "BBB", None)]


def test_a_cold_start_makes_no_chips():
    assert fastlane.strip_events(None, board(row("AAA", True, **{"1h": 3.0}))) == []


def test_phone_alerts_keep_their_own_timeframes_and_default_level():
    # The strip rule must not leak into Momo alerts or the library default.
    assert fastlane.DEFAULT_RVOL_TIMEFRAMES == ("5m", "15m", "30m")
    assert fastlane.DEFAULT_RVOL_THRESHOLD == 2.0
    assert "4h" not in momo_alert.ALERT_TIMEFRAMES
