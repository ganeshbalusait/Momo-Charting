"""Integration: what the Setup column's squeeze-flame pills read reaches the screen
(fix 2026-12-10: two flame pills in one row shared the React key "chartsqz").

The screen draws one 🔥 pill per candle time from row.chartSqueeze
({timeframe, at, seenAt[, goneAt]}). This proves the live board through
api_server's proxy keeps every flame of one row, so the screen can draw both.
"""
from __future__ import annotations

from api_harness import running_api
from worker_harness import running_worker

AT = "2026-12-10T09:40:00-05:00"
FLAMES = [
    {"timeframe": "1h", "at": "2026-12-10T09:00:00-05:00", "seenAt": "2026-12-10T09:05:00-05:00"},
    {"timeframe": "4h", "at": "2026-12-10T08:00:00-05:00", "seenAt": "2026-12-10T09:05:00-05:00"},
]
ROW = {"symbol": "MU", "industry": "Semis", "pctChange": 3.5, "last": 765.0, "scanPass": True, "chartSqueeze": FLAMES}


def test_two_chart_squeeze_flames_on_one_row_reach_the_board(tmp_path, monkeypatch):
    with running_worker(tmp_path, monkeypatch) as worker, running_api(worker_port=worker.port) as api:
        worker.seed_board("Watchlist", {"rows": [ROW], "rest": [], "generatedAt": AT, "list": "Watchlist"})
        status, body = api.get("/api/momx-scanner?list=Watchlist")
    assert status == 200, body
    row = {r["symbol"]: r for r in body["rows"]}["MU"]
    assert row["chartSqueeze"] == FLAMES
