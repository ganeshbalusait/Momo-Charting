"""Integration: what the Setup column's Skittles pills read reaches the screen
(fix 2026-12-09: two pills in one row shared the React key "skit").

The screen draws one pill per cross time and colour from row.skittles[tf].bg
and the row's gradeFresh.timeline "SKIT <tf> bg <colour>" events. This proves
the live board through api_server's proxy keeps both crosses of one row.
"""
from __future__ import annotations

from api_harness import running_api
from worker_harness import running_worker

AT = "2026-12-09T10:30:00-05:00"
ROW = {
    "symbol": "NVDA", "industry": "Tech", "pctChange": 2.0, "last": 180.0, "scanPass": True,
    "skittles": {"2h": {"bg": "cyan", "value": 60}, "D": {"bg": "lime", "value": 55}},
    "gradeFresh": {"timeline": [
        {"at": "2026-12-09T10:05:00-05:00", "what": "SKIT 2h bg cyan"},
        {"at": "2026-12-09T10:20:00-05:00", "what": "SKIT D bg lime"},
    ]},
}


def test_two_skittles_crosses_on_one_row_reach_the_board(tmp_path, monkeypatch):
    with running_worker(tmp_path, monkeypatch) as worker, running_api(worker_port=worker.port) as api:
        worker.seed_board("Watchlist", {"rows": [ROW], "rest": [], "generatedAt": AT, "list": "Watchlist"})
        status, body = api.get("/api/momx-scanner?list=Watchlist")
    assert status == 200, body
    row = {r["symbol"]: r for r in body["rows"]}["NVDA"]
    assert row["skittles"]["2h"]["bg"] == "cyan" and row["skittles"]["D"]["bg"] == "lime"
    events = [e["what"] for e in row["gradeFresh"]["timeline"]]
    assert events == ["SKIT 2h bg cyan", "SKIT D bg lime"]
