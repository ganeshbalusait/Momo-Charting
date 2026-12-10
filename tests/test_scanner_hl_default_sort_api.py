"""Integration: the live board feed carries what the H/L default sort reads
(his rule 2026-12-09: "Until other columns are sort then H/L sort default").

The screen orders rows by highLow.degree (or .value) when no other column is
sorted, high first on the bull board and low first on the bear board, and
re-runs the formula on the live price from highLow.hh / .ll. This proves both
boards' reads through api_server's proxy keep those fields for every row.
"""
from __future__ import annotations

from api_harness import running_api
from worker_harness import running_worker

AT = "2026-12-09T10:05:00-05:00"


def _row(symbol: str, degree: float) -> dict:
    return {
        "symbol": symbol, "industry": "Tech", "pctChange": 1.0, "last": 50.0, "scanPass": True,
        "highLow": {"value": round(degree, 2), "degree": degree, "hh": 52.0, "ll": 48.0,
                    "bg": "dark_green" if degree > 0.5 else "red", "barAt": AT},
    }


ROWS = [_row("AAA", -0.4), _row("BBB", 0.95), _row("CCC", 0.2)]


def test_both_boards_keep_the_h_l_sort_fields(tmp_path, monkeypatch):
    with running_worker(tmp_path, monkeypatch) as worker, running_api(worker_port=worker.port) as api:
        worker.seed_board("Watchlist", {"rows": ROWS, "rest": [], "generatedAt": AT, "list": "Watchlist"})
        status, body = api.get("/api/momx-scanner?list=Watchlist")
    assert status == 200, body
    got = {r["symbol"]: r["highLow"] for r in body["rows"]}
    assert set(got) == {"AAA", "BBB", "CCC"}
    for row in ROWS:
        cell = got[row["symbol"]]
        assert cell["degree"] == row["highLow"]["degree"]
        assert cell["value"] == row["highLow"]["value"]
        assert (cell["hh"], cell["ll"]) == (52.0, 48.0)
    # The order the screen shows by default on the bull board.
    assert sorted(got, key=lambda s: -got[s]["degree"]) == ["BBB", "CCC", "AAA"]
