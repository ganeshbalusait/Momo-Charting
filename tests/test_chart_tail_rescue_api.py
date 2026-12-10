"""Integration: a background tail that lost its memory entry still reaches the trader's chart.

The real save, the real saved file, the real refresh and the real chart route;
only the broker fetch (Schwab) is faked. See tests/test_chart_tail_rescue.py for
the 2026-12-01 measurement this guards.
"""

from __future__ import annotations

import gzip
import json
import time

from api_harness import api_server, running_api

SYMBOL = "ZZEVICT"


def _bars(count: int, newest_epoch: float, step: int) -> list[dict]:
    newest = int(newest_epoch) // step * step
    start = newest - (count - 1) * step
    return [
        {"time": start + i * step, "open": 50.0, "high": 50.5, "low": 49.5, "close": 50.0, "volume": 100}
        for i in range(count)
    ]


def test_an_evicted_charts_background_refresh_is_saved_and_served(tmp_path, monkeypatch):
    state = api_server.STATE
    now = time.time()
    deep = {
        "symbol": SYMBOL,
        "bars": _bars(600, now - 40 * 60, 60),
        "studyBars": _bars(300, now - 40 * 60, 1800),
        "dailyBars": _bars(200, now - 86400, 86400),
        "historyLoading": False,
    }
    tail = {"symbol": SYMBOL, "bars": _bars(90, now, 60), "studyBars": [], "dailyBars": [], "historyLoading": True}

    monkeypatch.setattr(state, "oi_finder_chart_disk_cache_dir", tmp_path)
    monkeypatch.setattr(state, "oi_finder_chart_cache", {})
    monkeypatch.setattr(state, "oi_finder_chart_refreshes", {})
    monkeypatch.setattr(state, "oi_finder_chart_recency_refreshes", {}, raising=False)
    monkeypatch.setattr(state, "_oi_finder_chart_disk_fingerprints", {}, raising=False)
    # Depth checks need 20 years of real candles; this made-up tape stands in for one.
    for name in ("_chart_payload_has_twenty_year_four_hour_archive",
                 "_chart_payload_has_multi_timeframe_depth",
                 "_chart_payload_has_ready_ganesh_signals"):
        monkeypatch.setattr(type(state), name, lambda self, payload: True)
    # The only thing that leaves the PC: the broker fetch behind a tail build.
    # Patched on the class: a patch on the shared STATE leaves the original behind as a bound copy that hides
    # later tests' class patches (it broke test_cov_charts-core_chart_route_api in a full run, 2026-12-10).
    cls = type(state)
    monkeypatch.setattr(cls, "_build_oi_finder_chart_payload", lambda self, *a, **k: dict(tail))
    monkeypatch.setattr(cls, "_upgrade_cached_ganesh_signal_tape", lambda self, *a, **k: None)
    monkeypatch.setattr(cls, "_start_oi_finder_chart_refresh", lambda self, *a, **k: None)

    with running_api() as api:
        # Yesterday's finished chart is on disk; memory no longer holds it (evicted).
        state._save_oi_finder_chart_disk_payload(SYMBOL, deep)
        path = state._oi_finder_chart_disk_path(SYMBOL)
        assert path.exists()
        before = json.loads(gzip.decompress(path.read_bytes()))
        assert before["bars"][-1]["time"] == deep["bars"][-1]["time"]
        assert SYMBOL not in state.oi_finder_chart_cache

        # The pre-warmer's queued tail refresh runs.
        state._refresh_oi_finder_chart_payload(SYMBOL, False)

        # The saved file moved forward to now and kept its history.
        after = json.loads(gzip.decompress(path.read_bytes()))
        assert after["bars"][-1]["time"] == tail["bars"][-1]["time"], "the refresh was thrown away"
        assert after["bars"][0]["time"] == deep["bars"][0]["time"]
        assert not after.get("historyLoading")
        assert state.oi_finder_chart_cache[SYMBOL]["history_ready"] is True

        # And the chart route serves that tape.
        status, body = api.get(f"/api/oi-finder-chart?symbol={SYMBOL}")
        assert status == 200
        assert body["bars"][-1]["time"] >= tail["bars"][-1]["time"]
        assert body["bars"][0]["time"] == deep["bars"][0]["time"]
        assert not body.get("historyLoading")
