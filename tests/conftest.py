"""Keep the test suite away from the live trading database.

`config.DATABASE_PATH` is a module constant with no environment override, and
`database/repository.py` does `from config import DATABASE_PATH`, so the value
is bound when THAT module is first imported. Any test that constructs
`DashboardState` therefore opens the real `database/trades.db` - 795MB of live
trading history that the running server holds open during market hours.

Two things go wrong when that happens:

* Contention. Collection fails outright with "database is locked" while the
  backend is serving, which is how this suite behaved on 2026-08-21.
* Data loss. This repository has a 2026-08-10 incident where the live
  trades.db was truncated by an out-of-band operation. A test process that can
  reach the file at all is one bug away from repeating it.

Rebinding here is early enough because pytest imports conftest before any test
module, so `repository.py` picks up the scratch path at its own import time.
Each session gets a fresh empty file; `initialize()` builds the schema from
scratch, which is what the suite expects.
"""

from __future__ import annotations

import pathlib
import tempfile

import pytest

import config

_SCRATCH_DIR = pathlib.Path(tempfile.mkdtemp(prefix="agx-test-db-"))
config.DATABASE_PATH = _SCRATCH_DIR / "trades.db"

# Same hazard, second instance (2026-08-31, found within HOURS of the feature
# shipping): momx/service.py:_build_once records scan matches to the REAL
# artifacts/momx_history/ archive, and test_momx_service.py drives _build_once
# with fixture boards - so every test run planted JD/BILI/BUD/DHI/TQQQ into
# the archive the trader reads as "what the scan matched today". Fabricated
# history on a trading surface is worse than a crash: it looks like evidence.
# Rebind the accessor for the whole suite so no test, present or future, can
# reach the live archive. service.history_dir is THE single path accessor by
# design (writer and reader share it), which is what makes one rebind enough.
# An attribute rebind was the first attempt and it FAILED silently:
# test_momx_service.py calls importlib.reload(service), which rebuilds the
# module globals and restores the real accessor mid-suite. The env var is
# read inside history_dir() on every call, so it survives any reload.
import os as _os

_os.environ["AGX_MOMX_HISTORY_DIR"] = str(_SCRATCH_DIR / "momx_history")
# Third instance, same shape: _build_once also feeds momx/grade_log.py, whose
# tape and events are the scanner grade's trade record. Fixture boards must
# never land in the real artifacts/momx_grade_tape or momx_grade_events.
_os.environ["AGX_MOMX_GRADE_DIR"] = str(_SCRATCH_DIR / "momx_grade")
# The persister can finish after a test's monkeypatch has been restored. Its
# fallback must still be a session scratch directory, never the live boards.
_os.environ["MOMX_BOARD_CACHE_DIR"] = str(_SCRATCH_DIR / "momx_board_cache")
# API imports otherwise parse the account's entire multi-million-bar stream
# archive during collection. Tests use their own files; leave live history
# and the running trading app's memory/IO budget alone.
_os.environ["AGX_STREAM_HISTORY_PATH"] = str(_SCRATCH_DIR / "stream_history.json.gz")
_os.environ["AGX_NEWS_MODEL"] = "disabled"  # no real neural workloads from API fixtures
# Fourth: the AI news reader (momx/news_catalyst.py) runs off the same build
# and would spend REAL news + AI calls on fixture boards. Off for the suite.
_os.environ["AGX_CATALYST_READER"] = "0"
_os.environ["AGX_SECTOR_ROTATION"] = "0"  # same reason: no real daily-bar fetches
# Options-only gate (momx/optionable.py): fixture tickers (AAA, NVDA stubs) have no
# option chain in the scratch store; the gate has its own tests with it switched on.
_os.environ["AGX_MOMX_OPTIONS_ONLY"] = "0"
_os.environ["AGX_MOMX_OPTION_TRACK"] = "0"  # no real chain calls from fixture boards
_os.environ["AGX_MOMX_ETF_REFRESH"] = "0"  # no listing-directory download in tests
# The monthly EMA touch lists (momx/ema_touch.py) would add two names to every
# fixture universe document and start an Alpaca refresher; their own tests switch them on.
_os.environ["AGX_MOMX_EMA_LISTS"] = "0"
# The TOS/Alpaca toolbar choice (momx/feed.py set_data_source): no test may read
# the trader's real artifacts/momx_data_source.json (the suite would behave
# differently once he unticks TOS) or write it (it would flip the live scanner).
_os.environ["AGX_MOMX_DATA_SOURCE_PATH"] = str(_SCRATCH_DIR / "momx_data_source.json")
# Long Term screen (long_term/service.py): no nightly EDGAR/Finnhub refresher in tests,
# and its store lives in the scratch folder, never artifacts/long_term.
_os.environ["AGX_LONG_TERM_REFRESH"] = "0"
_os.environ["AGX_LONG_TERM_DIR"] = str(_SCRATCH_DIR / "long_term")
# My Trading (2026-11-11): the owner's real Schwab fills live in artifacts/insights.
# No test may read or write them, and no test starts the daily Schwab read.
_os.environ["AGX_INSIGHTS_DIR"] = str(_SCRATCH_DIR / "insights")
_os.environ["AGX_MY_INSIGHTS"] = "0"


# The MomX volume correction reads Schwab. Feed tests drive the tape with a
# fake Alpaca transport AND a historical ``now``, and Schwab will serve real
# bars for a historical window -- which overwrote fixture volumes and failed
# three tests for reasons unrelated to their subject. No test may depend on
# the live market, so the correction is off for the whole suite; its own
# behaviour is tested directly against the pure functions.
try:
    from momx import feed as _momx_feed

    _momx_feed.SCHWAB_VOLUME_ENABLED = False
    # The background TOS refresher thread must never run under tests.
    _momx_feed.TOS_REFRESHER_ENABLED = False
    # ...nor poll the real api_server running on this machine.
    _momx_feed.STREAM_LIVE_ENABLED = False
except Exception:  # pragma: no cover - momx optional in some test runs
    pass


@pytest.fixture(autouse=True)
def _reset_schwab_gate():
    """Give every test a clean Schwab gate.

    data.schwab_rate_limit.GATE is a process-wide singleton by design, so
    without this one test arming a cooldown (or filling the rate window) makes
    every later Schwab call raise SchwabUnavailable. That surfaced as four
    unrelated tests failing in a full run while passing in isolation.
    """
    from data.schwab_rate_limit import GATE
    GATE.reset()
    # Same shape: momx/feed.py's TOS budget is a process-wide 60s window, so
    # one test spending it would leave later TOS-mode tests "queued".
    try:
        from momx import feed as _feed
        _feed._tos_reset()
    except Exception:  # pragma: no cover - momx optional in some test runs
        _feed = None
    yield
    GATE.reset()
    if _feed is not None:
        _feed._tos_reset()


#: The Ask chat's background threads: the "more" job (owner AI summary, momx/chat_why.start) and Google News fills.
_CHAT_THREAD_PREFIXES = ("chat-more", "chat-google")


def _finish_chat_threads(timeout: float = 20.0) -> None:
    import threading
    import time as _time
    deadline = _time.monotonic() + timeout
    for thread in list(threading.enumerate()):
        if thread.name.startswith(_CHAT_THREAD_PREFIXES) and thread.is_alive():
            thread.join(max(0.0, deadline - _time.monotonic()))


@pytest.fixture(autouse=True)
def _chat_background_work_ends_with_its_test():
    """Let a test's own Ask background work finish before the next test starts (2026-11-20).

    An owner question starts a background job that asks the (faked) AI for a summary a few seconds later. In a full run
    that job outlived its test and called the NEXT test's fake AI: test_momx_chat_predict_api's owner case and
    test_momx_chat_tools' "a sure match asks no AI" failed only in a group, with "an AI call was made". Each test now
    starts with no leftover chat thread and waits for its own before it ends."""
    _finish_chat_threads()
    yield
    _finish_chat_threads()


@pytest.fixture(autouse=True)
def _no_real_alpaca_keys_in_tests(monkeypatch):
    """No test may reach Alpaca with the real .env keys (2026-10-04). The owner Alpaca
    client now falls through to ANY working .env key (a dead Settings key no longer blanks
    the premarket fill), so a DashboardState built without a fake client fetched REAL
    candles. Tests that exercise the key choice monkeypatch _owner_alpaca_key_candidates
    themselves, which overrides this."""
    import sys
    module = sys.modules.get("api_server")
    if module is not None and hasattr(module, "_owner_alpaca_key_candidates"):
        monkeypatch.setattr(module, "_owner_alpaca_key_candidates", lambda: [])
    yield


@pytest.fixture(autouse=True)
def _no_real_webull(monkeypatch):
    """No test may build a real Webull client (momx/webull_paper.py, 2026-12-01). Even with made-up keys the SDK
    asks the sandbox for its token settings the moment it is built (seen 2026-12-01: a 401 from the sandbox).
    Tests use a fake with the same method names (or SandboxClient._from_trade around a fake trade client)."""
    from momx import webull_paper

    def refused(self, *args, **kwargs):
        raise RuntimeError("tests may not build a real Webull client")
    monkeypatch.setattr(webull_paper.SandboxClient, "__init__", refused)
    yield


@pytest.fixture(autouse=True)
def _no_real_schwab_for_long_oi(monkeypatch):
    """The Ask chat's long-dated OI answer (momx/long_oi.py, 2026-11-16) is the one chat answer that asks Schwab. No
    test may reach the real one through it: tests that run every chat tool on a made-up ticker would otherwise send a
    real chain request. A test that means to exercise the real door sets long_oi.fetch itself, which overrides this."""
    from momx import long_oi

    def refused(ticker, today):
        raise long_oi.Unavailable("Schwab is not reached in tests.")
    monkeypatch.setattr(long_oi, "fetch", refused)
    long_oi.reset()
    from momx import leap_oi_scanner                       # the LEAP OI Scanner page reads through long_oi too
    leap_oi_scanner.reset()
    yield
    long_oi.reset()
    leap_oi_scanner.reset()


@pytest.fixture(autouse=True)
def _no_real_schwab_for_agx_flow(monkeypatch):
    """AGX Flow (momx/agx_flow.py, 2026-11-17) asks Schwab for option chains. No test may reach the real one through
    it. A test that means to exercise it sets agx_flow.fetch itself, which overrides this."""
    from momx import agx_flow

    def refused(ticker, today):
        raise agx_flow.Unavailable("Schwab is not reached in tests.")
    monkeypatch.setattr(agx_flow, "fetch", refused)
    monkeypatch.setattr(agx_flow, "PACE_SECONDS", 0.0)      # the real pace is 1.5 s between Schwab requests
    from momx import board_filter                           # both boards drop ETFs: a fixed set, never the downloaded list
    monkeypatch.setattr(board_filter, "is_etf", lambda symbol: str(symbol).upper() in {"SPY", "QQQ", "IWM", "TQQQ", "MSTU"})
    agx_flow.reset()
    yield
    agx_flow.wait_idle(5)
    agx_flow.reset()


@pytest.fixture(autouse=True)
def _guard_coverage_tests(request):
    """The coverage tests written 2026-11-04 (tests/test_cov_*.py) run under the
    live guards for every test, not just inside a harness: no connection may
    leave the PC or reach the live servers, and no live file may change. See
    tests/live_guard.py. Older suites keep their own fakes and are not wrapped."""
    if not request.node.path.name.startswith("test_cov_"):
        yield
        return
    from live_guard import network_guard, write_guard
    with network_guard(), write_guard():
        yield


@pytest.fixture(autouse=True)
def _no_stuck_method_copies_on_the_app_state():
    """Clear method copies a test's patch left on the shared app state (2026-12-10).

    monkeypatch.setattr(api_server.STATE, "<method>", fake) puts the original back as a BOUND method in
    STATE's own __dict__ when the test ends. That copy then hides every later patch made on DashboardState
    itself: test_chart_tail_rescue_api left the real _start_oi_finder_chart_refresh there, so
    test_cov_charts-core_chart_route_api's recorder never saw the cold-ticker build and failed only in a
    full run. Before each test, a bound copy of the class's own method is dropped (the method is unchanged).
    It runs at the start, not the end, because monkeypatch's own undo runs after this fixture's teardown."""
    import sys
    module = sys.modules.get("api_server")
    state = getattr(module, "STATE", None) if module is not None else None
    own = getattr(state, "__dict__", None)
    if own:
        cls = type(state)
        for name, value in list(own.items()):
            func = getattr(value, "__func__", None)
            if func is not None and getattr(value, "__self__", None) is state and cls.__dict__.get(name) is func:
                own.pop(name, None)
    yield
