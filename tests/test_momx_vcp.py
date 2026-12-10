"""VCP list (momx/vcp.py) - unit layer.

The detector on synthetic tapes (a clean three-contraction base, its
breakout, live pace, failure, the rules that reject a base), the plan
numbers the chart draws, RS ranks, the market filter, session pace, and the
list plumbing in momx/board.py, momx/service.py and momx/ema_touch.py
(derived, never saved, Daily / Weekly, verdicts stored by the refresher).
The detector was also run on the real Watchlist (Yahoo daily bars to Dec 4
2026): DAL was the only Daily VCP passing the trend template, as in chat.
"""

from __future__ import annotations

import json
from datetime import date, datetime, timedelta, timezone

import pytest

from momx import board, ema_touch, vcp


def _pin_clock(monkeypatch, at):
    """Read the cache as of ``at``: the refresh is stamped with the test's
    fixed day, and the 3-day staleness check would otherwise compare it with
    the real clock and treat it as old once that day is 3 days past."""
    class _Clock(ema_touch.datetime):
        @classmethod
        def now(cls, tz=None):
            return at if tz is None else at.astimezone(tz)
    monkeypatch.setattr(ema_touch, "datetime", _Clock)

# A 230-day rise from 50 to 100 (trend template passes), then a base:
# 100 -> 86 (-14.7%), 98 -> 92 (-6.9%), 97.5 -> 93.6 (-4.8%), back to 96.
BASE_POINTS = [100, 86, 98, 92, 97.5, 93.6, 96]
BASE_STEPS = [8, 8, 6, 6, 5, 4]


def legs(points, steps):
    out = []
    for (a, b), n in zip(zip(points, points[1:]), steps):
        out += [a + (b - a) * k / n for k in range(1, n + 1)]
    return out


def day_tape(closes, volumes, start=date(2025, 9, 1)):
    assert len(closes) == len(volumes)
    out, day = [], start
    for close, volume in zip(closes, volumes):
        while day.weekday() > 4:
            day += timedelta(days=1)
        out.append({"period": day.isoformat(), "close": round(close, 4), "high": round(close * 1.004, 4),
                    "low": round(close * 0.996, 4), "volume": volume})
        day += timedelta(days=1)
    return out


def setup_tape(extra_closes=(), extra_volumes=(), points=BASE_POINTS, steps=BASE_STEPS, base_volume=None):
    trend = [50.0] + legs([50, 100], [230])
    base = legs(points, steps)
    if base_volume is None:
        # Volume dries up through the base: 900k, then 700k, then 500k.
        third = len(base) // 3
        base_volume = [900_000] * third + [700_000] * third + [500_000] * (len(base) - 2 * third)
    closes = trend + base + list(extra_closes)
    volumes = [1_000_000] * len(trend) + list(base_volume) + list(extra_volumes)
    return day_tape(closes, volumes)


def judge(tape, **kw):
    return vcp.vcp_state(tape, tape[-1]["period"], kw.pop("tf", "Daily"), **kw)


# ---------------------------------------------------------------------------
# the detector
# ---------------------------------------------------------------------------


def test_a_clean_base_is_near_its_pivot_with_three_shrinking_contractions():
    state = judge(setup_tape())
    assert state["status"] == "near" and state["label"] == "Near pivot"
    assert state["trendOk"] is True and all(state["trend"].values())
    assert [c["depthPct"] for c in state["contractions"]] == [14.7, 6.9, 4.8]
    assert state["pivot"] == pytest.approx(97.89, abs=0.01)
    assert state["distancePct"] == pytest.approx(-1.93, abs=0.05)
    assert state["volumeDry"] is True and state["volumeRatio"] < 1
    assert state["breakoutPeriod"] is None and state["baseBars"] >= vcp.PARAMS["Daily"]["min_base"]


def test_the_plan_numbers_follow_the_rules():
    state = judge(setup_tape())
    entry, stop = state["entry"], state["stop"]
    assert entry == pytest.approx(state["pivot"] + 0.01, abs=0.005)
    assert stop < state["pivot"] and stop >= state["pivot"] * 0.92 - 0.01   # never more than 8% under
    assert state["target2R"] == pytest.approx(entry + 2 * (entry - stop), abs=0.02)
    assert state["target20"] == pytest.approx(state["pivot"] * 1.2, abs=0.01)
    assert state["exitMaLabel"] == "50-day" and state["exitMa"] > 0
    assert state["breakoutVolume"] == round(state["avgVolume"] * 1.4)


def test_a_close_over_the_pivot_on_heavy_volume_is_a_breakout():
    state = judge(setup_tape([99.5], [2_000_000]))
    assert state["status"] == "breakout" and state["breakoutPeriod"] == state["period"]
    assert state["breakoutVolumeRatio"] >= 1.4


def test_the_open_bar_is_judged_on_its_volume_pace():
    # Half the session gone, 1.0M so far = a 2.0M pace: a live breakout.
    live = judge(setup_tape([99.5], [1_000_000]), pace=0.5)
    assert live["status"] == "breakout-live" and live["live"] is True
    # The same 1.0M on a closed bar is not breakout volume: just testing.
    assert judge(setup_tape([99.5], [1_000_000]))["status"] == "testing"


def test_a_close_over_the_pivot_on_light_volume_is_only_testing():
    state = judge(setup_tape([99.5], [600_000]))
    assert state["status"] == "testing" and state["breakoutPeriod"] is None


def test_a_breakout_that_closes_back_under_the_pivot_has_failed():
    state = judge(setup_tape([99.5, 96.5], [2_000_000, 900_000]))
    assert state["status"] == "failed" and state["breakoutPeriod"] is not None


def test_a_breakout_holding_over_the_pivot_stays_a_breakout_for_a_few_days():
    tape = setup_tape([99.5, 100.5, 101.0], [2_000_000, 1_200_000, 1_000_000])
    assert judge(tape)["status"] == "breakout"
    # Older than the 5-day window it is no longer reported.
    later = setup_tape([99.5] + [100.5 + i * 0.1 for i in range(6)], [2_000_000] + [1_000_000] * 6)
    state = judge(later)
    assert state is None or state["status"] != "breakout"


def test_a_contraction_deeper_than_the_last_is_not_a_vcp():
    # 100 -> 86, 98 -> 90 (8.2%), 97 -> 85 (12.4% - deeper): rejected.
    tape = setup_tape(points=[100, 86, 98, 90, 97, 85, 92], steps=[8, 8, 6, 6, 5, 4])
    assert judge(tape) is None


def test_a_lower_low_is_not_a_vcp():
    # Third low 84.5 undercuts the first (86) by more than 1%.
    tape = setup_tape(points=[100, 86, 98, 92, 96, 84.5, 90], steps=[8, 8, 6, 6, 5, 4])
    assert judge(tape) is None


def test_volume_that_does_not_dry_up_is_not_a_vcp():
    base_len = sum(BASE_STEPS)
    tape = setup_tape(base_volume=[1_600_000] * base_len)
    assert judge(tape) is None


def test_missing_volume_does_not_block_a_base():
    tape = setup_tape()
    for bar in tape:
        bar.pop("volume")
    state = judge(tape)
    assert state["status"] == "near" and state["volumeRatio"] is None and state["volumeDry"] is None


def test_a_base_without_the_trend_template_is_shape_only():
    # The same base after a FALL from 140: the averages sit above price.
    tape = setup_tape()
    fall = [140 - i * 0.18 for i in range(231)]
    for bar, close in zip(tape, fall):
        bar.update(close=close, high=close * 1.004, low=close * 0.996)
    state = judge(tape)
    assert state is not None and state["trendOk"] is False


def test_no_bar_for_the_current_period_answers_nothing():
    tape = setup_tape()
    assert vcp.vcp_state(tape, "2099-01-02", "Daily") is None
    assert vcp.vcp_state(tape[:40], tape[39]["period"], "Daily") is None  # too short


def test_weekly_rules_run_on_weekly_bars():
    weeks, day = [], date(2023, 1, 2)
    closes = [20 + i * 0.5 for i in range(120)] + legs([80, 64, 77, 70, 76, 72, 75], [3, 3, 2, 2, 2, 2])
    for i, close in enumerate(closes):
        weeks.append({"period": (day + timedelta(weeks=i)).isoformat(), "close": close, "high": close * 1.01,
                      # Volume dries up through the base: 4.4M down to 2.0M.
                      "low": close * 0.99, "volume": 5_000_000 if i < 120 else 4_600_000 - (i - 119) * 200_000})
    state = judge(weeks, tf="Weekly")
    assert state is not None and state["timeframe"] == "Weekly" and state["exitMaLabel"] == "10-week"
    assert len(state["contractions"]) >= 2


# ---------------------------------------------------------------------------
# RS, the market filter, session pace
# ---------------------------------------------------------------------------


def test_rs_ranks_put_the_strongest_at_99():
    ranks = vcp.rs_ranks({
        "UP": [10 + i * 0.2 for i in range(260)],
        "FLAT": [50.0] * 260,
        "DOWN": [100 - i * 0.2 for i in range(260)],
        "SHORT": [1.0] * 10,
    })
    assert ranks == {"DOWN": 1, "FLAT": 50, "UP": 99}


def test_market_filter_is_red_when_either_index_is_under_its_10_month_ema():
    def months(closes):
        return [{"period": f"2025-{i + 1:02d}" if i < 12 else f"2026-{i - 11:02d}", "close": c} for i, c in enumerate(closes)]

    rising = months([100 + i for i in range(14)])
    dipped = months([100 + i for i in range(13)] + [90])
    green = vcp.market_filter({"SPY": rising, "QQQ": rising})
    assert green["ok"] is True and green["symbols"]["SPY"]["above"] is True
    red = vcp.market_filter({"SPY": rising, "QQQ": dipped})
    assert red["ok"] is False and red["symbols"]["QQQ"]["above"] is False
    assert vcp.market_filter({}) is None


def test_session_pace():
    et_noon = datetime(2026, 12, 8, 17, 0, tzinfo=timezone.utc)      # Tue 12:00 ET
    pace = vcp.session_pace(et_noon, "2026-12-08", "2026-12-07")
    assert 0.3 < pace["Daily"] < 0.6 and 0.2 < pace["Weekly"] < 0.4
    after_close = datetime(2026, 12, 8, 22, 0, tzinfo=timezone.utc)
    assert vcp.session_pace(after_close, "2026-12-08", "2026-12-07")["Daily"] == 1.0
    weekend = datetime(2026, 12, 5, 15, 0, tzinfo=timezone.utc)      # Saturday
    assert vcp.session_pace(weekend, "2026-12-04", "2026-11-30") == {"Daily": 1.0, "Weekly": 1.0}


# ---------------------------------------------------------------------------
# list plumbing
# ---------------------------------------------------------------------------


@pytest.fixture
def lists_on(tmp_path, monkeypatch):
    monkeypatch.setenv("AGX_MOMX_EMA_LISTS", "1")
    cache = tmp_path / "momx_ema_touch.json"
    monkeypatch.setenv("AGX_MOMX_EMA_TOUCH_PATH", str(cache))
    monkeypatch.setenv("AGX_MOMX_EMA_TF_PATH", str(tmp_path / "momx_ema_touch_tf.json"))
    ema_touch._CACHE.clear()
    ema_touch._CACHE.update({"symbols": {}})
    ema_touch._CACHE_MTIME = None
    universe = tmp_path / "universe.json"
    universe.write_text(json.dumps({"lists": {"Watchlist": ["AAA", "BBB", "CCC", "DDD"]}}))
    near = judge(setup_tape())
    broke = judge(setup_tape([99.5], [2_000_000]))
    shape = dict(near, trendOk=False)
    cache.write_text(json.dumps({
        "fetchedAt": datetime.now(timezone.utc).isoformat(),
        "market": {"ok": False, "symbols": {"SPY": {"close": 728.08, "ema": 731.07, "above": False}}},
        "symbols": {
            "AAA": {vcp.cache_key("Daily"): near, vcp.cache_key("Weekly"): None},
            "BBB": {vcp.cache_key("Daily"): None, vcp.cache_key("Weekly"): near},
            "CCC": {vcp.cache_key("Daily"): shape},
            "DDD": {vcp.cache_key("Daily"): broke},
        },
    }))
    yield universe
    ema_touch._CACHE.clear()
    ema_touch._CACHE_MTIME = None


def test_list_members_pass_the_trend_template_breakouts_first(lists_on):
    assert "VCP Daily" in board.list_names(lists_on)
    assert board.load_universe("VCP Daily", path=lists_on) == ["DDD", "AAA"]
    details = vcp.details(["AAA", "BBB", "CCC", "DDD"], "VCP Daily")
    assert list(details) == ["DDD", "AAA", "CCC"]          # shape-only last, not a member
    assert details["CCC"]["trendOk"] is False


def test_vcp_list_is_never_saved_and_refuses_edits(lists_on):
    board.set_active_list("VCP Daily", path=lists_on)
    assert "VCP Daily" not in json.loads(lists_on.read_text())["lists"]
    assert board.active_list(path=lists_on) == "VCP Daily"
    for call in (
        lambda: board.add_symbols("ZZZ", "VCP Daily", path=lists_on),
        lambda: board.rename_list("VCP Daily", "Mine", path=lists_on),
        lambda: board.delete_list("VCP Daily", path=lists_on),
    ):
        with pytest.raises(board.UnknownListError, match="volatility contraction pattern"):
            call()
    assert board.is_builtin("VCP Weekly") and board.is_derived("vcp daily")


def test_switching_to_weekly_renames_the_list(lists_on):
    assert vcp.set_timeframe("weekly") == "VCP Weekly"
    assert vcp.list_names() == ["VCP Weekly"]
    assert board.load_universe("VCP Weekly", path=lists_on) == ["BBB"]
    with pytest.raises(ValueError, match="Daily, Weekly"):
        vcp.set_timeframe("Monthly")


def test_switched_off_means_no_list(lists_on, monkeypatch):
    monkeypatch.setenv("AGX_MOMX_EMA_LISTS", "0")
    assert "VCP Daily" not in board.list_names(lists_on)
    assert vcp.market() is None


def test_service_lists_carry_setups_market_and_dropdown(lists_on, monkeypatch):
    from momx import service

    monkeypatch.setattr(board, "universe_path", lambda: lists_on)
    entry = {e["name"]: e for e in service.lists()["lists"]}["VCP Daily"]
    assert entry["vcp"] is True and entry["timeframe"] == "Daily" and entry["timeframes"] == ["Daily", "Weekly"]
    assert list(entry["vcpSetups"]) == ["DDD", "AAA", "CCC"]
    assert entry["market"]["ok"] is False and entry["count"] == 2 and entry["derived"] is True


def test_service_dropdown_switches_the_list(lists_on, monkeypatch):
    from momx import service

    monkeypatch.setattr(board, "universe_path", lambda: lists_on)
    monkeypatch.setattr(service, "start_warmer", lambda: None)
    monkeypatch.setattr(service, "refresh_now", lambda name=None: None)
    board.set_active_list("VCP Daily", path=lists_on)
    result = service.set_vcp_timeframe("Weekly")
    assert result == {"ok": True, "list": "VCP Weekly", "previous": "VCP Daily", "active": "VCP Weekly"}
    assert service.set_vcp_timeframe("Hourly")["ok"] is False


def test_refresh_stores_vcp_verdicts_volume_and_the_market_filter(lists_on, monkeypatch):
    tape = setup_tape()
    months = [{"period": f"2026-{i:02d}" if i <= 12 else "", "close": 100.0 + i, "high": 101.0 + i,
               "low": 99.0 + i, "volume": 1} for i in range(1, 13)]
    months = [{"period": f"2025-{i:02d}", "close": 90.0 + i, "high": 91.0 + i, "low": 89.0 + i, "volume": 1}
              for i in range(1, 13)] + months
    seen = {}

    def fake_fetch(symbols, tf, now):
        seen[tf] = list(symbols)
        if tf == "Daily":
            return {"AAA": tape}
        if tf == "Monthly":
            return {"SPY": months, "QQQ": months}
        return {}

    monkeypatch.setattr(ema_touch, "_fetch", fake_fetch)
    _pin_clock(monkeypatch, datetime(2026, 12, 5, 15, 0, tzinfo=timezone.utc))
    summary = ema_touch.refresh(["AAA"], now=datetime(2026, 12, 5, 15, 0, tzinfo=timezone.utc))
    assert "SPY" in seen["Daily"] and "QQQ" in seen["Daily"]       # the market filter's tickers ride along
    assert summary["vcp:Daily"] == 1
    saved = json.loads(ema_touch.cache_path().read_text())
    assert saved["symbols"]["AAA"][vcp.cache_key("Daily")]["status"] == "near"
    assert saved["market"]["ok"] is True
    assert vcp.market()["symbols"]["SPY"]["above"] is True


def test_fetch_keeps_volume(monkeypatch):
    from momx import feed

    class Response:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return {"bars": {"AAA": [{"t": "2026-12-04T05:00:00Z", "o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 12345}]}}

    class Credential:
        headers = {}

    import requests

    monkeypatch.setattr(feed, "resolve_credentials", lambda: [Credential()])
    monkeypatch.setattr(requests, "get", lambda *a, **k: Response())
    rows = ema_touch._fetch(["AAA"], "Daily", datetime(2026, 12, 5, tzinfo=timezone.utc))
    assert rows["AAA"][0]["volume"] == 12345


def test_one_bad_tape_does_not_sink_the_vcp_refresh(lists_on, monkeypatch):
    # Prices the EMA gate can read, a volume only the VCP detector reads - and chokes on.
    bad = [dict(bar, volume="x") for bar in setup_tape()]

    def fake_fetch(symbols, tf, now):
        return {"AAA": bad, "BBB": setup_tape()} if tf == "Daily" else {}

    monkeypatch.setattr(ema_touch, "_fetch", fake_fetch)
    ema_touch.refresh(["AAA", "BBB"], now=datetime(2026, 12, 5, 15, 0, tzinfo=timezone.utc))
    saved = json.loads(ema_touch.cache_path().read_text())["symbols"]
    assert saved["AAA"][vcp.cache_key("Daily")] is None
