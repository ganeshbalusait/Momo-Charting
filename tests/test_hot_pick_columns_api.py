"""Integration: the hot sector's 🔥#1 / 🔥#2 picks reach the screen's two reads
(his ask 2026-12-09: show them in the Setup and Symbol columns).

The Setup tag and the Symbol-column 🔥1 / 🔥2 are drawn from row.hotLeader
{rank, sector, at}. This proves both reads the panel makes carry it intact:
the live board through api_server's proxy, and the History archive written by
the same recorder a build uses.
"""
from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

from api_harness import running_api
from momx import history, service
from worker_harness import running_worker

ET = ZoneInfo("America/New_York")
LIT = "2026-12-09T09:35:49-05:00"


def _row(symbol: str, pct: float, rank: int | None) -> dict:
    return {
        "symbol": symbol, "industry": "Crypto", "pctChange": pct, "last": 20.0, "scanPass": True,
        "hotLeader": {"rank": rank, "sector": "Crypto", "at": LIT, "pct": pct} if rank else None,
        "sectorRotation": {"hot": True, "late": False, "leaders": [{"symbol": "MARA", "pct": pct, "vol": True}]},
    }


ROWS = [_row("MARA", 10.7, 1), _row("CLSK", 8.1, 2), _row("RIOT", 4.3, None)]


def test_live_board_through_the_proxy_keeps_the_picks(tmp_path, monkeypatch):
    with running_worker(tmp_path, monkeypatch) as worker, running_api(worker_port=worker.port) as api:
        worker.seed_board("Watchlist", {"rows": ROWS, "rest": [], "generatedAt": LIT, "list": "Watchlist"})
        status, body = api.get("/api/momx-scanner?list=Watchlist")
    assert status == 200, body
    rows = {r["symbol"]: r for r in body["rows"]}
    assert rows["MARA"]["hotLeader"] == {"rank": 1, "sector": "Crypto", "at": LIT, "pct": 10.7}
    assert rows["CLSK"]["hotLeader"]["rank"] == 2
    assert rows["RIOT"]["hotLeader"] is None


def test_history_archive_keeps_the_picks(tmp_path, monkeypatch):
    with running_worker(tmp_path, monkeypatch) as worker:
        assert history.record_board("Watchlist", {"rows": ROWS}, now_et=datetime(2026, 12, 9, 9, 40, tzinfo=ET),
                                    directory=service.history_dir("bull"))
        status, body = worker.get("/api/momx-scanner/history?list=Watchlist&date=2026-12-09")
    assert status == 200, body
    by = {r["symbol"]: r for r in body["rows"]}
    assert set(by) == {"MARA", "CLSK", "RIOT"}
    lead = lambda r: (r.get("row") or r).get("hotLeader")   # noqa: E731 - row payload or flat row
    assert lead(by["MARA"])["rank"] == 1 and lead(by["MARA"])["at"] == LIT
    assert lead(by["CLSK"])["rank"] == 2
    assert not lead(by["RIOT"])
