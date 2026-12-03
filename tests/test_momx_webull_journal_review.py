"""Webull practice Journal: today's AI read (2026-12-03, his "Use AI summaries in smart way").

The facts are worked out in Python; the AI is asked at most once per ET day (any account, any range), the attempt is
saved before the call, and a bad reply shows nothing and is not retried that day. The AI is always a stand-in here.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from momx import chat_ai, webull_paper as wp, webull_review as wr

ET = ZoneInfo("America/New_York")
TODAY = "2026-12-03"


class Ask:
    """A stand-in for the AI: counts calls, answers a fixed paragraph (or refuses / raises)."""

    def __init__(self, text=None, ok=True, boom=False, during=None):
        self.text, self.ok, self.boom, self.during, self.calls = text, ok, boom, during, []

    def __call__(self, system, user, schema):
        self.calls.append(json.loads(user))
        if self.during:
            self.during()
        if self.boom:
            raise RuntimeError("down")
        return {"ok": True, "data": {"summary": self.text or GOOD}} if self.ok else {"ok": False, "error": "quota"}


GOOD = ("Of 6 finished trades, 2 of 6 (33%) reached the target with net +$240.00 and 4 of 6 (67%) hit the stop "
        "with net -$180.00. Common to the stops: CALL, 3 of 4 (75%) of the stops.")


def leg(entry, key, pl, *, side="CALL", ticker="NVDA", day=TODAY, opened="10:05", ended="10:20", account="margin",
        stop=None, status="closed", filled=1):
    """A finished leg as the engine keeps it, with the exit steps that give its outcome."""
    exits = {"target": ["double", "trail"], "stop": [stop or "option-stop"], "be": [], "you": []}.get(key, [])
    return {"entryId": entry, "account": account, "ticker": ticker, "side": side, "status": status, "filled": filled,
            "paid": 1.0, "pl": pl, "stopStock": 100.0, "exits": exits, "exit": {"phase": "before"},
            "closeReason": {"you": "Stopped in the app", "webull": "Closed in Webull"}.get(key, "Exit rule"),
            "day": day, "endedOn": day, "openedAt": f"{day}T{opened}:00-05:00", "endedAt": f"{day}T{ended}:00-05:00",
            "events": [], "outsideCloses": []}


SIX = [leg("t1", "target", 140.0, opened="10:05", ended="11:30"), leg("t2", "target", 100.0, side="PUT", ticker="AMD"),
       leg("s1", "stop", -50.0, opened="09:35", ended="09:38"), leg("s2", "stop", -40.0, opened="09:40", ended="09:42"),
       leg("s3", "stop", -50.0, side="PUT", ticker="AMD", stop="stock-stop"), leg("s4", "stop", -40.0, opened="09:50", ended="09:52"),
       leg("c1", "cancelled", None, status="cancelled", filled=0)]


def rows_of(legs, account="margin", start="2026-11-27", end=TODAY):
    return wr.review_rows(legs, account, start, end, wp.leg_outcome, wp.leg_levels)


class Clock:
    def __init__(self):
        self.now = datetime(2026, 12, 3, 16, 30, tzinfo=ET)

    def __call__(self):
        return self.now


def engine(tmp_path, legs=SIX):
    clock = Clock()
    eng = wp.WebullPaper(tmp_path / "momx_webull_paper", client=object(), quotes_fetch=lambda s: {}, clock=clock)
    eng._legs = [dict(l) for l in legs]
    return eng, clock


@pytest.fixture(autouse=True)
def ai_on(monkeypatch):
    monkeypatch.setenv("AGX_CHAT_AI", "1")
    monkeypatch.setitem(chat_ai._REST, "until", 0.0)


# ---------------------------------------------------------------- the numbers
@pytest.mark.parametrize("rng,want", [("1D", TODAY), ("5D", "2026-11-27"), ("1M", "2026-11-03"), ("3M", "2026-09-03"),
                                      ("YTD", "2026-01-01"), ("ALL", "")])
def test_range_start_gives_the_same_days_as_the_journal_screen(rng, want):
    assert wr.range_start(rng, TODAY) == want
    assert wr.range_start("1M", "2026-03-31") == "2026-02-28"      # the JS clamps to the month's last day too


def test_facts_count_each_ending_and_what_the_stops_share(tmp_path):
    rows, cancelled = rows_of(SIX)
    assert cancelled == 1 and len(rows) == 6
    lines = wr.facts(rows, cancelled, "margin", "5D", "2026-11-27", TODAY)
    assert lines[0] == "Journal: Webull practice Margin, 5D, app trades that ended 2026-11-27 to 2026-12-03."
    assert lines[1] == "Finished trades: 6. Won: 2. Lost: 4. Net: +$60.00. Cancelled buys: 1, not counted."
    assert "Target hit: 2 of 6 (33%) trades, net +$240.00." in lines
    assert "Stop loss: 4 of 6 (67%) trades, net -$180.00." in lines
    assert "Stops, CALL: 3 of 4 (75%), net -$130.00." in lines
    assert "Stops, bought 9:30-10:00 ET: 3 of 4 (75%), net -$130.00." in lines
    assert "Stops, held under 5 min: 3 of 4 (75%), net -$130.00." in lines
    assert "Stops, option stop: 3 of 4 (75%), net -$130.00." in lines
    assert "Common to the stops: CALL, 3 of 4 (75%) of the stops." in lines
    assert wr.look_line(rows) == "Look at: CALL, 3 of the 4 stops."


def test_no_common_thread_is_said_plainly_and_gives_no_look_line():
    legs = [leg("s1", "stop", -50.0), leg("s2", "stop", -50.0, side="PUT", ticker="AMD", opened="13:00", ended="14:30",
                                           stop="stock-stop")]
    rows, _ = rows_of(legs)
    assert "No one side, time bought, hold, ticker or stop kind covers most stops." in wr.facts(rows, 0, "margin", "1D", TODAY, TODAY)
    assert wr.look_line(rows) is None


def test_rows_keep_to_the_account_and_the_range():
    legs = SIX + [leg("o1", "stop", -10.0, account="cash"), leg("o2", "stop", -10.0, day="2026-11-20")]
    rows, _ = rows_of(legs)
    assert len(rows) == 6


# ---------------------------------------------------------------- the one call a day
def test_one_ai_read_a_day_for_any_account_or_range_and_saved_before_the_call(tmp_path):
    eng, clock = engine(tmp_path)
    seen = []
    ask = Ask(during=lambda: seen.append(wr.read(eng.directory, TODAY)))
    out = eng.journal_review("margin", "5D", ask=ask)
    assert seen == [{"status": "tried", "at": "2026-12-03T16:30:00-05:00", "account": "margin", "range": "5D",
                     "trades": 6}]
    assert out["status"] == "done" and out["cached"] is False and out["review"]["text"] == GOOD
    assert out["review"]["asOf"] == "written 4:30 PM ET from 6 app trades, Margin 5D"
    assert out["look"] == "Look at: CALL, 3 of the 4 stops."
    assert ask.calls[0]["FACTS"][1].startswith("Finished trades: 6.")
    again = eng.journal_review("cash", "ALL", ask=ask)
    assert again["status"] == "done" and again["cached"] is True and again["review"]["range"] == "5D"
    assert len(ask.calls) == 1
    assert eng._review_view(TODAY)["review"]["text"] == GOOD          # shown after a reload, no AI call
    clock.now += timedelta(days=1)
    assert eng._review_view("2026-12-04")["review"] is None
    eng.journal_review("margin", "ALL", ask=ask)
    assert len(ask.calls) == 2


@pytest.mark.parametrize("ask", [
    Ask("You should buy more calls before 10:00."),                         # advice
    Ask("Of 6 finished trades, net +$9,999.00."),                            # a number the facts do not have
    Ask("Of 6 finished trades, TSLA did best."),                              # a ticker the facts do not name
    Ask(ok=False), Ask(boom=True),                                           # the AI refused or broke
])
def test_a_failed_or_unsafe_reply_shows_nothing_and_is_not_retried_that_day(tmp_path, ask):
    eng, _ = engine(tmp_path)
    out = eng.journal_review("margin", "5D", ask=ask, known=frozenset({"NVDA", "AMD", "TSLA"}))
    assert out["status"] == "tried" and out["review"] is None
    assert eng.journal_review("margin", "5D", ask=ask)["status"] == "tried"
    assert len(ask.calls) == 1


def test_too_few_trades_or_ai_off_asks_nothing_and_records_nothing(tmp_path, monkeypatch):
    eng, _ = engine(tmp_path, SIX[:3])
    ask = Ask()
    out = eng.journal_review("margin", "5D", ask=ask)
    assert out["status"] == "few" and out["why"] == "The AI read needs 5 finished app trades in this range; this range has 3."
    eng, _ = engine(tmp_path / "b")
    monkeypatch.setenv("AGX_CHAT_AI", "0")
    assert eng.journal_review("margin", "5D", ask=ask) == {"status": "skipped", "why": "The AI is off.", "review": None,
                                                           "cached": False, "look": "Look at: CALL, 3 of the 4 stops."}
    assert ask.calls == [] and wr.read(eng.directory, TODAY) is None
    monkeypatch.setenv("AGX_CHAT_AI", "1")
    assert eng.journal_review("margin", "5D", ask=ask)["status"] == "done"


def test_a_bad_account_or_range_is_refused(tmp_path):
    eng, _ = engine(tmp_path)
    with pytest.raises(ValueError):
        eng.journal_review("both", "5D", ask=Ask())
    with pytest.raises(ValueError):
        eng.journal_review("margin", "2W", ask=Ask())


def test_the_real_path_uses_the_owner_share_and_does_not_rest_the_ai(tmp_path, monkeypatch):
    seen = []
    monkeypatch.setattr(chat_ai, "_bounded", lambda ask, system, user, schema, seconds, scope="owner", rest=True:
                        seen.append((ask, scope, rest)) or {"ok": True, "data": {"summary": GOOD}})
    eng, _ = engine(tmp_path)
    eng.journal_review("margin", "5D")
    assert seen == [(chat_ai._default_ask, "owner", False)]


# ---------------------------------------------------------------- review fixes (2026-12-03)
@pytest.mark.parametrize("reply", [
    "Of 6 trades, 2 won and 4 lost, for a net of +$60.00.",
    "The stop loss was hit on 4 of 6 (67%) trades, net -$180.00.",
    "4 stop losses netted -$180.00 while 2 targets netted +$240.00.",
    "Of the 6 trades, 4 were losses.",
])
def test_natural_wording_of_counts_next_to_lost_or_loss_is_kept(tmp_path, reply):
    # The guard read "4 lost" as a move needing -4 in the facts, so the day's only read was thrown away.
    eng, _ = engine(tmp_path)
    out = eng.journal_review("margin", "5D", ask=Ask(reply))
    assert out["status"] == "done" and out["review"]["text"] == reply


def test_a_money_number_with_the_wrong_direction_is_still_refused(tmp_path):
    eng, _ = engine(tmp_path)
    assert eng.journal_review("margin", "5D", ask=Ask("The 2 targets lost $240.00."))["status"] == "tried"


def test_the_common_thread_survives_a_wide_range_with_many_tickers():
    legs = [leg(f"s{i}", "stop", -10.0, ticker=f"T{i:02d}"[:3] + chr(65 + i % 26), opened="09:35", ended="09:37")
            for i in range(30)] + [leg(f"t{i}", "target", 50.0, ticker=f"U{i:02d}", side="PUT") for i in range(30)]
    rows, _ = rows_of(legs)
    lines = wr.facts(rows, 0, "margin", "ALL", "", TODAY)
    assert len(lines) == 60
    assert "Common to the stops: CALL, 30 of 30 (100%) of the stops." in lines


def test_a_second_ask_while_the_read_is_being_written_says_writing(tmp_path):
    eng, _ = engine(tmp_path)
    seen = []
    ask = Ask(during=lambda: seen.append((eng.journal_review("cash", "ALL", ask=ask)["status"],
                                         eng._review_view(TODAY)["status"])))
    assert eng.journal_review("margin", "5D", ask=ask)["status"] == "done"
    assert seen == [("writing", "writing")] and len(ask.calls) == 1


def test_the_view_gives_each_account_and_range_its_count_and_look_line(tmp_path):
    eng, _ = engine(tmp_path)
    ranges = eng._review_view(TODAY)["ranges"]
    assert ranges["margin"]["5D"] == {"count": 6, "look": "Look at: CALL, 3 of the 4 stops."}
    assert ranges["cash"]["5D"] == {"count": 0, "look": None}
