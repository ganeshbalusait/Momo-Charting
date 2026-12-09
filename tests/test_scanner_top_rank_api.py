"""Integration: the Top 2 (Mag7) / Top 5 (Watchlist) star on the real board route.

The panel reads /api/momx-scanner through api_server's proxy to the scanner
worker, joins rows + rest, and ranks them with frontend/src/momxTopRank.js on
the board's default H/L order. This runs that exact chain: real worker, real
proxy, real JSON, real ranking module (in node).
"""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from momx import ai_filter
from api_harness import running_api
from worker_harness import running_worker

BOARD = "/api/momx-scanner"
ROOT = Path(__file__).resolve().parents[1]
MODULE = (ROOT / "frontend" / "src" / "momxTopRank.js").as_uri()


@pytest.fixture(autouse=True)
def _no_ai_scores(monkeypatch):
    monkeypatch.setattr(ai_filter, "mark_rows", lambda payload, side, now=None: None)


def hl_row(symbol, degree):
    return {"symbol": symbol, "pctChange": 1.0, "scanPass": True, "scanReasons": [],
            "highLow": {"degree": degree, "value": round(degree, 2), "hh": 10, "ll": 9, "bg": "green"}}


def board(list_name, rows, rest=(), direction="bull"):
    symbols = [r["symbol"] for r in [*rows, *rest]]
    return {"generatedAt": "2026-12-08T15:00:00+00:00", "direction": direction, "list": list_name,
            "universe": symbols, "universeCount": len(symbols), "rows": list(rows), "rest": list(rest), "errors": {}}


def rank(payload, list_name, bear):
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed")
    script = (
        f"const m = await import({json.dumps(MODULE)});"
        "const p = JSON.parse(process.argv[1]);"
        "const rows = [...(p.board.rows || []), ...(p.board.rest || [])];"
        "const n = m.topRankSize(p.list);"
        "console.log(JSON.stringify(m.topRankSymbols(rows, { bear: p.bear, n })));"
    )
    arg = json.dumps({"board": payload, "list": list_name, "bear": bear})
    out = subprocess.run([node, "--input-type=module", "-e", script, arg],
                         capture_output=True, text=True, timeout=60, check=True)
    return json.loads(out.stdout.strip())


def test_mag7_bull_and_bear_star_two_from_the_served_board(tmp_path, monkeypatch):
    bull_rows = [hl_row("TSLA", 0.3), hl_row("NVDA", 1.0), hl_row("AVGO", 1.0), hl_row("MSFT", 0.9)]
    bear_rows = [hl_row("AAPL", -0.4), hl_row("META", -1.0), hl_row("TSLA", -1.0), hl_row("AMZN", 0.2)]
    with running_worker(tmp_path, monkeypatch) as worker, running_api(worker_port=worker.port) as api:
        worker.seed_board("Mag7", board("Mag7", bull_rows))
        worker.seed_board("Mag7", board("Mag7", bear_rows, direction="bear"), direction="bear")
        bull_status, bull = api.get(BOARD + "?list=Mag7")
        bear_status, bear = api.get(BOARD + "?list=Mag7&dir=bear")
    assert bull_status == bear_status == 200
    # Ties at the 1.0 cap go A to Z, like the board's own sort.
    assert rank(bull, "Mag7", False) == ["AVGO", "NVDA"]
    assert rank(bear, "Mag7", True) == ["META", "TSLA"]


def test_watchlist_stars_five_including_rows_past_the_first_cut(tmp_path, monkeypatch):
    rows = [hl_row(s, d) for s, d in [("AAA", 0.1), ("BBB", 0.2), ("CCC", 0.3)]]
    rest = [hl_row(s, d) for s, d in [("DDD", 0.95), ("EEE", 0.8), ("FFF", 0.7), ("GGG", -0.2)]]
    with running_worker(tmp_path, monkeypatch) as worker, running_api(worker_port=worker.port) as api:
        worker.seed_board("Watchlist", board("Watchlist", rows, rest))
        status, body = api.get(BOARD + "?list=Watchlist")
    assert status == 200, body
    assert rank(body, "Watchlist", False) == ["DDD", "EEE", "FFF", "CCC", "BBB"]


@pytest.mark.parametrize("list_name", ["Liquid Movers", "Daily Bull Breakout", "Weekly Bear Breakout", "21 EMA Touch Daily", "50 EMA Touch Monthly"])
def test_movers_breakout_and_ema_lists_star_five(tmp_path, monkeypatch, list_name):
    """His ask 2026-12-08: the same star and Top 5 on Liquid Movers, Bull/Bear Breakout and EMA Touch."""
    rows = [hl_row(s, d) for s, d in [("AAA", 0.1), ("BBB", 0.2), ("CCC", 0.3)]]
    rest = [hl_row(s, d) for s, d in [("DDD", 0.95), ("EEE", 0.8), ("FFF", 0.7), ("GGG", -0.2)]]
    with running_worker(tmp_path, monkeypatch) as worker, running_api(worker_port=worker.port) as api:
        worker.seed_board("Watchlist", board(list_name, rows, rest))
        worker.seed_board("Watchlist", board(list_name, rows, rest, direction="bear"), direction="bear")
        status, body = api.get(BOARD + "?list=Watchlist")
        bear_status, bear_body = api.get(BOARD + "?list=Watchlist&dir=bear")
    assert status == bear_status == 200, body
    assert rank(body, list_name, False) == ["DDD", "EEE", "FFF", "CCC", "BBB"]
    assert rank(bear_body, list_name, True) == ["GGG", "AAA", "BBB", "CCC", "FFF"]


def test_other_lists_get_no_star(tmp_path, monkeypatch):
    with running_worker(tmp_path, monkeypatch) as worker, running_api(worker_port=worker.port) as api:
        worker.seed_board("Mag7", board("Mag7", [hl_row("NVDA", 1.0)]))
        status, body = api.get(BOARD + "?list=Mag7")
    assert status == 200
    for name in ("Chips", "Movers", "VCP Daily", "Daily news"):
        assert rank(body, name, False) == [], name
