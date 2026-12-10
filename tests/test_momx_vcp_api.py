"""Integration: the VCP list over HTTP.

The real refresh (momx.ema_touch.refresh -> momx.vcp) runs on a faked
Alpaca reply - Daily, Weekly and Monthly bars with volume - and the list is
read, switched Daily -> Weekly and edited through the real scanner worker
(momx_worker.Handler). The chart-pattern route answers with the VCP plan.
Only the Alpaca call is faked. Tickers:
  VCPX - a 230-day rise, then a three-contraction base on drying volume,
         broken today on heavy volume                         -> Breakout
  NEAR - the same base, still under its pivot                  -> Near pivot
  FLAT - a flat tape                                           -> nothing
SPY / QQQ ride along for the market filter (both above their 10-month EMA).
"""
from __future__ import annotations

import json
from datetime import date, timedelta
from types import SimpleNamespace

import pytest

from momx import ema_touch, feed
from worker_harness import running_worker


def _pin_clock(monkeypatch, at):
    """Read the cache as of ``at``: the refresh is stamped with the test's
    fixed day, and the 3-day staleness check would otherwise compare it with
    the real clock and treat it as old once that day is 3 days past."""
    class _Clock(ema_touch.datetime):
        @classmethod
        def now(cls, tz=None):
            return at if tz is None else at.astimezone(tz)
    monkeypatch.setattr(ema_touch, "datetime", _Clock)

LISTS = "/api/momx-scanner/lists"


def _legs(points, steps):
    out = []
    for (a, b), n in zip(zip(points, points[1:]), steps):
        out += [a + (b - a) * k / n for k in range(1, n + 1)]
    return out


BASE = _legs([100, 86, 98, 92, 97.5, 93.6, 96], [8, 8, 6, 6, 5, 4])
TREND = [50.0] + _legs([50, 100], [230])
BASE_VOLUME = [900_000] * 12 + [700_000] * 12 + [500_000] * (len(BASE) - 24)
DAILY = {
    "VCPX": (TREND + BASE + [99.5], [1_000_000] * len(TREND) + BASE_VOLUME + [2_000_000]),
    "NEAR": (TREND + BASE, [1_000_000] * len(TREND) + BASE_VOLUME),
    "FLAT": ([40.0] * len(TREND + BASE), [1_000_000] * len(TREND + BASE)),
}


def _days(n, end=date(2026, 12, 4)):
    out, day = [], end
    while len(out) < n:
        if day.weekday() < 5:
            out.append(day)
        day -= timedelta(days=1)
    return list(reversed(out))


def _alpaca_daily(closes, volumes):
    return [{"t": f"{d.isoformat()}T05:00:00Z", "l": c * 0.996, "h": c * 1.004, "c": c, "v": v}
            for d, c, v in zip(_days(len(closes)), closes, volumes)]


def _alpaca_monthly(start_close):
    return [{"t": f"{2025 + i // 12:04d}-{i % 12 + 1:02d}-01T05:00:00Z", "l": start_close + i - 1,
             "h": start_close + i + 1, "c": start_close + i, "v": 1} for i in range(24)]


class _Reply:
    status_code = 200

    def __init__(self, body):
        self._body = body

    def raise_for_status(self):
        return None

    def json(self):
        return self._body


@pytest.fixture
def vcp_scratch(tmp_path, monkeypatch):
    monkeypatch.setenv("AGX_MOMX_EMA_LISTS", "1")
    monkeypatch.setenv("AGX_MOMX_EMA_TOUCH_PATH", str(tmp_path / "ema_touch.json"))
    monkeypatch.setenv("AGX_MOMX_EMA_TF_PATH", str(tmp_path / "ema_tf.json"))
    monkeypatch.setattr(ema_touch, "start_refresher", lambda universe: None)
    monkeypatch.setattr(feed, "resolve_credentials", lambda: [SimpleNamespace(headers={})])
    ema_touch._CACHE.clear()
    ema_touch._CACHE.update({"symbols": {}})
    ema_touch._CACHE_MTIME = None
    ema_touch._WANTED.clear()
    daily = {sym: _alpaca_daily(*pair) for sym, pair in DAILY.items()}
    monthly = {"SPY": _alpaca_monthly(600.0), "QQQ": _alpaca_monthly(500.0)}

    def fake_get(url, params=None, headers=None, timeout=None):
        assert url == ema_touch.BARS_URL
        wanted = set((params or {}).get("symbols", "").split(","))
        source = {"1Day": daily, "1Month": monthly}.get(params["timeframe"], {})
        return _Reply({"bars": {s: b for s, b in source.items() if s in wanted}})

    monkeypatch.setattr("requests.get", fake_get)
    yield
    ema_touch._CACHE.clear()
    ema_touch._CACHE_MTIME = None


def _seed_watchlist(tmp_path):
    (tmp_path / "worker" / "universe.json").write_text(json.dumps({"lists": {"Watchlist": list(DAILY)}}))


def test_refresh_fills_the_vcp_list_over_http(tmp_path, monkeypatch, vcp_scratch):
    from datetime import datetime, timezone

    with running_worker(tmp_path, monkeypatch) as worker:
        _seed_watchlist(tmp_path)
        _pin_clock(monkeypatch, datetime(2026, 12, 5, 15, 0, tzinfo=timezone.utc))
        summary = ema_touch.refresh(list(DAILY), now=datetime(2026, 12, 5, 15, 0, tzinfo=timezone.utc))
        status, body = worker.get(LISTS)
        board_status, board = worker.get("/api/momx-scanner?list=VCP%20Daily")
    assert status == 200, body
    assert summary["vcp:Daily"] == 2
    entry = {item["name"]: item for item in body["lists"]}["VCP Daily"]
    assert entry["vcp"] is True and entry["timeframes"] == ["Daily", "Weekly"] and entry["derived"] is True
    assert list(entry["vcpSetups"]) == ["VCPX", "NEAR"]                 # breakout first
    broke, near = entry["vcpSetups"]["VCPX"], entry["vcpSetups"]["NEAR"]
    assert (broke["status"], broke["breakoutPeriod"]) == ("breakout", "2026-12-04")
    assert near["status"] == "near" and near["pivot"] == pytest.approx(97.89, abs=0.01)
    assert near["stop"] < near["entry"] < near["target2R"] and near["volumeDry"] is True
    assert entry["market"]["ok"] is True and set(entry["market"]["symbols"]) == {"SPY", "QQQ"}
    assert entry["count"] == 2
    assert board_status == 200 and board["list"] == "VCP Daily"


def test_dropdown_switches_to_weekly_and_bad_choices_are_refused(tmp_path, monkeypatch, vcp_scratch):
    with running_worker(tmp_path, monkeypatch) as worker:
        _seed_watchlist(tmp_path)
        ema_touch.refresh(list(DAILY))
        worker.post("/api/momx-scanner/lists/active", {"list": "VCP Daily"})
        status, switched = worker.post("/api/momx-scanner/ema-timeframe", {"vcp": True, "timeframe": "Weekly"})
        bad_status, bad = worker.post("/api/momx-scanner/ema-timeframe", {"vcp": True, "timeframe": "Monthly"})
        _, body = worker.get(LISTS)
    assert status == 200 and switched["ok"] is True, switched
    assert (switched["list"], switched["previous"], switched["active"]) == ("VCP Weekly", "VCP Daily", "VCP Weekly")
    assert bad_status == 200 and bad["ok"] is False and "Daily, Weekly" in bad["error"]
    names = [item["name"] for item in body["lists"]]
    assert "VCP Weekly" in names and "VCP Daily" not in names


def test_vcp_list_refuses_edits_over_http(tmp_path, monkeypatch, vcp_scratch):
    with running_worker(tmp_path, monkeypatch) as worker:
        _seed_watchlist(tmp_path)
        ema_touch.refresh(list(DAILY))
        add_status, add = worker.post("/api/momx-scanner/universe/add", {"text": "ZZZ", "list": "VCP Daily"})
        del_status, deleted = worker.post("/api/momx-scanner/lists/delete", {"list": "VCP Daily"})
    assert add_status == 400 and "volatility contraction pattern" in add.get("error", ""), add
    assert del_status == 400 and "volatility contraction pattern" in deleted.get("error", ""), deleted


def test_chart_pattern_route_sends_the_vcp_plan(tmp_path, monkeypatch, vcp_scratch):
    with running_worker(tmp_path, monkeypatch) as worker:
        _seed_watchlist(tmp_path)
        ema_touch.refresh(list(DAILY))
        status, body = worker.get("/api/momx-scanner/chart-pattern?symbol=NEAR")
    assert status == 200 and body["ok"] is True, body
    plan = body["vcp"]["Daily"]
    assert plan["status"] == "near" and len(plan["contractions"]) == 3
    assert {"entry", "stop", "target2R", "target20", "exitMa", "baseStart"} <= set(plan)
    assert body["vcp"]["Weekly"] is None


# ---- the Long Term page's VCP view (2026-12-06) ---------------------------
# Ganesh: "Vcp scanner move to long term next to peter" / "Move it to long term
# and use our watchlist tickers". The Long Term page reads the same lists reply
# through the app server (api_server proxies /api/momx-scanner to the worker)
# and switches Daily / Weekly with the same POST, without touching the MomX
# board's own list.

def _seed_watchlist_for_both():
    """running_api() points MOMX_UNIVERSE_PATH (read by the worker, which runs
    in this same process) at its own scratch file: seed the Watchlist there."""
    import os
    from pathlib import Path

    path = Path(os.environ["MOMX_UNIVERSE_PATH"])
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"lists": {"Watchlist": list(DAILY)}}))


def test_long_term_reads_the_watchlist_vcp_list_through_the_app_server(tmp_path, monkeypatch, vcp_scratch):
    from api_harness import running_api

    with running_worker(tmp_path, monkeypatch) as worker, running_api(worker_port=worker.port) as api:
        _seed_watchlist_for_both()
        ema_touch.refresh(list(DAILY))
        status, body = api.get(LISTS)
    assert status == 200, body
    entries = {item["name"]: item for item in body["lists"]}
    vcp_entry = entries["VCP Daily"]
    # What VcpPanel.jsx reads (vcp.js vcpFromLists): the VCP entry and the Watchlist's size.
    assert vcp_entry["vcp"] is True and vcp_entry["timeframe"] == "Daily"
    assert list(vcp_entry["vcpSetups"]) == ["VCPX", "NEAR"]
    assert set(vcp_entry["vcpSetups"]) <= set(DAILY), "only Watchlist tickers are scanned"
    assert vcp_entry["market"]["ok"] is True
    assert "asOf" in vcp_entry and "builtAt" in vcp_entry
    assert entries["Watchlist"]["count"] == len(DAILY)
    # What each Long Term VCP card shows (vcp.js vcpGroups / vcpCard) comes through the app server.
    for setup in vcp_entry["vcpSetups"].values():
        for field in ("status", "trendOk", "close", "distancePct", "pivot", "entry", "stop", "stopPct",
                      "target2R", "target20", "exitMa", "exitMaLabel", "contractions", "baseBars",
                      "volumeRatio", "breakoutVolume", "rs"):
            assert field in setup, field
        assert isinstance(setup["trendOk"], bool)


def test_long_term_weekly_switch_goes_through_the_app_server_and_leaves_the_momx_list_alone(tmp_path, monkeypatch, vcp_scratch):
    from api_harness import running_api

    with running_worker(tmp_path, monkeypatch) as worker, running_api(worker_port=worker.port) as api:
        _seed_watchlist_for_both()
        ema_touch.refresh(list(DAILY))
        worker.post("/api/momx-scanner/lists/active", {"list": "Watchlist"})
        status, switched = api.post("/api/momx-scanner/ema-timeframe", {"vcp": True, "timeframe": "Weekly"})
        _, body = api.get(LISTS)
        back_status, back = api.post("/api/momx-scanner/ema-timeframe", {"vcp": True, "timeframe": "Daily"})
        _, again = api.get(LISTS)
    assert status == 200 and switched["ok"] is True, switched
    assert switched["list"] == "VCP Weekly"
    assert switched["active"] == "Watchlist", "the MomX board stays on its own list"
    weekly = [item for item in body["lists"] if item.get("vcp")]
    assert [(item["name"], item["timeframe"]) for item in weekly] == [("VCP Weekly", "Weekly")]
    assert body["active"] == "Watchlist"
    assert back_status == 200 and back["ok"] is True and back["list"] == "VCP Daily"
    assert [item["name"] for item in again["lists"] if item.get("vcp")] == ["VCP Daily"]
