"""The Webull practice engine keeps Webull's order history for the P&L journal (2026-12-02, his "I want
journal like Webull"): read once in full in 30-day windows, then only the last few days every 2 minutes
while the Bot page is open; kept in journal.json; a failed read keeps what was read before."""
from __future__ import annotations

import json

from momx import webull_paper as wp
from test_momx_webull_paper import CASH_ID, MARGIN_ID, FakeWebull, _FakeTrade, make

GOOGL = "GOOGL261130C00287500"


def googl_rows():
    # his real trade of 2026-11-30 in the margin practice account (Webull shows +$629.70)
    return [{"id": "s2", "symbol": GOOGL, "side": "SELL", "qty": 1, "filled": 1, "price": 4.85, "status": "FILLED",
             "filledAt": "1796064677305", "fees": 0.06},
            {"id": "s1", "symbol": GOOGL, "side": "SELL", "qty": 2, "filled": 2, "price": 1.25, "status": "FILLED",
             "filledAt": "1796053495529", "fees": 0.10},
            {"id": "b1", "symbol": GOOGL, "side": "BUY", "qty": 3, "filled": 3, "price": 0.35, "status": "FILLED",
             "filledAt": "1796049835657", "fees": 0.14}]


class HistoryWebull(FakeWebull):
    def __init__(self):
        super().__init__()
        self.history = {CASH_ID: [], MARGIN_ID: googl_rows()}
        self.history_down = False

    def order_history(self, aid, start, end):
        self.calls.append(("order_history", aid, start, end))
        if self.history_down:
            raise wp.WebullError(0, "SDK.HttpError", "timed out")
        return [dict(r) for r in self.history[aid]]


def make_history(tmp_path):
    eng, _fake, clock, quotes, alerts = make(tmp_path)
    fake = HistoryWebull()
    eng._client = fake
    return eng, fake, clock


def reads(fake):
    return [c for c in fake.calls if c[0] == "order_history"]


def test_client_reads_a_range_of_days_with_webull_fees():
    raw = {"client_order_id": "b1", "orders": [{"symbol": "GOOGL", "side": "BUY", "status": "FILLED", "filled_quantity": "3",
           "filled_price": "0.35", "filled_time": "1796049835657", "legs": [{"symbol": "GOOGL", "option_type": "CALL",
           "option_expire_date": "2026-11-30", "strike_price": "287.50"}],
           "fees": [{"type": "REGULATORY_FEE", "actual_value": "0.06"}, {"type": "CLEARING_FEE", "actual_value": "0.08"}]}]}
    fake = _FakeTrade({"list_order_history": {"orders": [raw]}})
    client = wp.SandboxClient._from_trade(fake)
    [row] = client.order_history("222", "2026-11-01", "2026-11-30")
    assert (row["id"], row["symbol"], row["side"], row["filled"], row["price"], row["fees"]) == ("b1", GOOGL, "BUY", 3, 0.35, 0.14)
    call = [c for c in fake.calls if c[0] == "list_order_history"][0]
    assert call[2]["start_time"] == "2026-11-01T04:00:00.000Z"      # Nov 1 is still summer time
    assert call[2]["end_time"] == "2026-12-01T04:59:59.999Z"


def test_the_older_history_call_gets_the_range_up_to_the_next_day():
    from webull.core.exception.exceptions import ServerException
    gone = ServerException("NOT_FOUND", "no such path", 404, "r")
    fake = _FakeTrade({"get_order_history": [{"client_order_id": "h1"}]}, raise_on={"list_order_history": gone})
    wp.SandboxClient._from_trade(fake).order_history("222", "2026-11-01", "2026-11-30")
    older = [c for c in fake.calls if c[0] == "get_order_history"][0]
    assert older[2]["start_date"] == "2026-11-01" and older[2]["end_date"] == "2026-12-01"


def test_windows_cover_the_range_in_30_day_steps():
    assert wp._windows("2026-10-01", "2026-12-01") == [("2026-10-01", "2026-10-30"), ("2026-10-31", "2026-11-29"),
                                                       ("2026-11-30", "2026-12-01")]
    assert wp._windows("2026-12-01", "2026-12-01") == [("2026-12-01", "2026-12-01")]


def test_first_read_is_in_full_then_only_the_last_days(tmp_path):
    eng, fake, clock = make_history(tmp_path)
    eng.view()
    eng.work()
    margin = [c for c in reads(fake) if c[1] == MARGIN_ID]
    assert [(c[2], c[3]) for c in margin] == wp._windows(wp.JOURNAL_START, "2026-12-01")
    j = eng.view()["journal"]
    m = j["accounts"]["margin"]
    assert m["days"] == [{"day": "2026-11-30", "pl": 629.70, "fees": 0.30, "byTicker": {"GOOGL": 629.70},
                          "byClass": {"options": 629.70}, "byTickerClass": {"GOOGL": {"options": 629.70}}}]
    assert m["trades"][0]["pl"] == 629.70 and m["since"] == "2026-11-30" and m["readThrough"] == "2026-12-01"
    assert j["accounts"]["cash"]["days"] == [] and j["error"] is None and j["asOf"]
    saved = json.loads((tmp_path / wp.JOURNAL_FILE).read_text(encoding="utf-8"))
    assert set(saved["accounts"]["margin"]["orders"]) == {"b1", "s1", "s2"}

    fake.calls.clear()
    clock.step(60)
    eng.view()
    eng.work()
    assert reads(fake) == []                                     # within 2 minutes: no new read
    clock.step(61)
    eng.view()
    eng.work()
    assert [(c[2], c[3]) for c in reads(fake) if c[1] == MARGIN_ID] == [("2026-11-28", "2026-12-01")]


def test_nobody_looking_means_no_history_reads(tmp_path):
    eng, fake, clock = make_history(tmp_path)
    eng.work()
    clock.step(200)
    eng.work()
    assert reads(fake) == []


def test_a_failed_read_keeps_what_was_read_and_says_so(tmp_path):
    eng, fake, clock = make_history(tmp_path)
    eng.view()
    eng.work()
    fake.history_down = True
    fake.history[MARGIN_ID] = []
    clock.step(130)
    eng.view()
    eng.work()
    j = eng.view()["journal"]
    assert j["accounts"]["margin"]["days"][0]["pl"] == 629.70
    assert j["accounts"]["margin"]["readThrough"] == "2026-12-01"
    assert "Could not read Webull's order history" in j["error"]


def test_journal_survives_a_restart(tmp_path):
    eng, fake, clock = make_history(tmp_path)
    eng.view()
    eng.work()
    again = wp.WebullPaper(tmp_path, client=FakeWebull(), clock=clock)
    assert again.view()["journal"]["accounts"]["margin"]["days"][0]["pl"] == 629.70


def test_an_option_still_in_positions_is_not_written_off(tmp_path):
    eng, fake, clock = make_history(tmp_path)
    fake.history[MARGIN_ID] = [{"id": "b9", "symbol": "NVDA261125P00136000", "side": "BUY", "qty": 3, "filled": 3,
                                "price": 0.83, "status": "FILLED", "filledAt": "1795617119289", "fees": 0.14}]
    fake.pos[MARGIN_ID]["NVDA261125P00136000"] = 3
    eng.view()
    eng.work()
    m = eng.view()["journal"]["accounts"]["margin"]
    assert m["days"] == [] and m["open"][0]["contract"] == "NVDA261125P00136000"


def test_a_client_without_history_gives_an_empty_journal(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.view()
    eng.work()
    j = eng.view()["journal"]
    assert j["accounts"]["margin"]["days"] == [] and j["accounts"]["margin"]["readThrough"] is None
