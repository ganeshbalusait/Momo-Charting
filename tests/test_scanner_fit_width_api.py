"""Integration: the board feed behind the fitted scanner table (2026-12-10).

His asks: every column fits the screen, Record is hidden, and the Fresh column
can be resized. All three are drawn by the screen: hiding Record and setting
Fresh's width change no data. This proves the board read through api_server's
proxy still carries the Fresh story in full (it now wraps inside the column
instead of widening the board) and every other row field, so showing Record
again from the column menu brings it straight back.
"""
from __future__ import annotations

from api_harness import running_api
from worker_harness import running_worker

AT = "2026-12-10T09:47:00-05:00"
LONG_FRESH = {
    "icons": ["RVOL", "ADX"],
    "timeline": [
        {"what": "RVOL 5m 3.0", "at": "2026-12-10T09:47:00-05:00"},
        {"what": "ADX 5m bull cross (ADX 17)", "at": "2026-12-10T09:42:00-05:00"},
    ],
}


def _row(symbol: str) -> dict:
    return {
        "symbol": symbol, "industry": "Semis", "pctChange": 2.5, "last": 120.0, "scanPass": True,
        "gradeFresh": LONG_FRESH, "similarRecord": {"winPct": 44, "k": 9, "base": 40},
        "highLow": {"value": 0.8, "degree": 0.8, "hh": 121.0, "ll": 110.0, "bg": "dark_green", "barAt": AT},
    }


def test_the_board_keeps_the_fresh_story_and_the_record_fields(tmp_path, monkeypatch):
    rows = [_row("AVGO"), _row("MU")]
    with running_worker(tmp_path, monkeypatch) as worker, running_api(worker_port=worker.port) as api:
        worker.seed_board("Watchlist", {"rows": rows, "rest": [], "generatedAt": AT, "list": "Watchlist"})
        status, body = api.get("/api/momx-scanner?list=Watchlist")
    assert status == 200, body
    got = {row["symbol"]: row for row in body["rows"]}
    assert set(got) == {"AVGO", "MU"}
    for symbol in got:
        assert got[symbol]["gradeFresh"] == LONG_FRESH          # the whole story, nothing cut
        assert got[symbol]["similarRecord"] == {"winPct": 44, "k": 9, "base": 40}  # Record's data is still sent
        assert got[symbol]["industry"] == "Semis" and got[symbol]["pctChange"] == 2.5
