"""Restart the scanner engine from the app (2026-12-07).

Ganesh: "Don't restart the pc required restart the app". New scanner-engine code (the chart Trade, the Ticker
trader, Webull practice, the scanner boards) only runs after the engine process on :3010 restarts. It is started
at boot by a task Claude cannot stop, so the owner gets a button: the engine answers, waits until no Ticker trader
or Webull practice save is half way through, then ends itself. The PC watchdog (scripts/scanner_watchdog.ps1)
sees port 3010 closed on its next pass (every 15 s) and starts a fresh engine with the new code.

Nothing here places, changes or cancels an order. Saved runs and Webull legs are read back by the new engine.
"""
from __future__ import annotations

import os
import sys
import threading
import time
from datetime import datetime, timezone
from typing import Callable, Iterable

#: How long the engine waits after answering, so the reply reaches the phone before the port closes.
DELAY_SECONDS = 1.5
#: How long to wait for a Ticker trader / Webull practice save in progress. Saves are atomic (a temp file then
#: a rename), so even past this the files on disk stay whole; at worst the last change is lost.
LOCK_WAIT_SECONDS = 10.0

STARTED_AT = datetime.now(timezone.utc).isoformat(timespec="seconds")

_guard = threading.Lock()
_asked: dict | None = None


def status() -> dict:
    """What the Settings card shows: when this engine started, and whether a restart is on its way."""
    return {"ok": True, "startedAt": STARTED_AT, "pid": os.getpid(), "restarting": _asked is not None}


def _save_locks() -> list:
    """The locks every Ticker trader and Webull practice save holds while it writes."""
    locks = []
    try:
        from momx import ticker_trader
        if ticker_trader.current() is not None:
            locks.append(ticker_trader.current()._lock)
    except Exception:  # noqa: BLE001 - a missing trader must not block the restart
        pass
    try:
        from momx import webull_paper
        if webull_paper.current() is not None:
            locks.append(webull_paper.current()._lock)
    except Exception:  # noqa: BLE001
        pass
    return locks


def _finish(exit_fn: Callable[[int], None], locks_fn: Callable[[], Iterable], wait: float) -> None:
    for lock in locks_fn():
        try:
            lock.acquire(timeout=wait)    # held until the process ends: no save starts after this
        except Exception:  # noqa: BLE001
            pass
    print("[engine-restart] ending now; the watchdog starts the new engine", flush=True)
    try:
        sys.stdout.flush()
        sys.stderr.flush()
    except Exception:  # noqa: BLE001
        pass
    exit_fn(0)


def ask(who: object, *, exit_fn: Callable[[int], None] | None = None, locks_fn: Callable[[], Iterable] | None = None,
        delay: float = DELAY_SECONDS, wait: float = LOCK_WAIT_SECONDS, timer=threading.Timer) -> dict:
    """Schedule the restart. A second tap while one is on its way changes nothing."""
    global _asked
    with _guard:
        if _asked is not None:
            return {**status(), "already": True}
        _asked = {"by": str(who or ""), "at": time.time()}
    print(f"[engine-restart] asked by {who or 'unknown'}; ending in {delay:.1f} s", flush=True)
    t = timer(delay, _finish, args=(exit_fn or os._exit, locks_fn or _save_locks, wait))
    t.daemon = True
    t.start()
    return {**status(), "already": False}


def _reset_for_tests() -> None:
    global _asked
    with _guard:
        _asked = None
