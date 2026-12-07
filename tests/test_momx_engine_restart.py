"""Restart the scanner engine from the app (2026-12-07): the engine's side."""
import threading

import pytest

from momx import engine_restart


class FakeTimer:
    made = []

    def __init__(self, delay, fn, args=()):
        self.delay, self.fn, self.args, self.started, self.daemon = delay, fn, args, False, False
        FakeTimer.made.append(self)

    def start(self):
        self.started = True

    def fire(self):
        self.fn(*self.args)


@pytest.fixture(autouse=True)
def _fresh():
    engine_restart._reset_for_tests()
    FakeTimer.made = []
    yield
    engine_restart._reset_for_tests()


def test_status_says_when_this_engine_started():
    st = engine_restart.status()
    assert st["ok"] is True and st["startedAt"] == engine_restart.STARTED_AT and st["restarting"] is False
    assert isinstance(st["pid"], int)


def test_ask_answers_first_then_ends_after_the_delay():
    exits = []
    reply = engine_restart.ask("owner@example.com", exit_fn=exits.append, locks_fn=list, timer=FakeTimer)
    assert reply["ok"] is True and reply["already"] is False and reply["restarting"] is True
    assert exits == [], "nothing ends before the reply is sent"
    (t,) = FakeTimer.made
    assert t.started and t.daemon and t.delay == engine_restart.DELAY_SECONDS
    t.fire()
    assert exits == [0]


def test_a_second_tap_schedules_nothing_more():
    engine_restart.ask("a", exit_fn=lambda c: None, locks_fn=list, timer=FakeTimer)
    again = engine_restart.ask("a", exit_fn=lambda c: None, locks_fn=list, timer=FakeTimer)
    assert again["already"] is True and again["restarting"] is True
    assert len(FakeTimer.made) == 1


def test_it_waits_for_a_save_in_progress_then_ends_holding_the_locks():
    save = threading.RLock()
    order = []
    exits = []

    def saving():
        with save:
            order.append("save started")
            ready.set()
            release.wait(2)
            order.append("save done")

    ready, release = threading.Event(), threading.Event()
    writer = threading.Thread(target=saving)
    writer.start()
    ready.wait(2)
    engine_restart.ask("a", exit_fn=lambda c: (order.append("exit"), exits.append(c)), locks_fn=lambda: [save],
                       timer=FakeTimer, wait=5)
    finisher = threading.Thread(target=FakeTimer.made[0].fire)
    finisher.start()
    finisher.join(0.3)
    assert exits == [], "it does not end while a save is writing"
    release.set()
    finisher.join(3)
    writer.join(3)
    assert order == ["save started", "save done", "exit"]
    assert save.acquire(blocking=False) is False, "the finisher keeps the lock until the process ends"


def test_a_stuck_save_does_not_stop_the_restart():
    stuck = threading.Lock()
    stuck.acquire()
    exits = []
    engine_restart.ask("a", exit_fn=exits.append, locks_fn=lambda: [stuck], timer=FakeTimer, wait=0.05)
    FakeTimer.made[0].fire()
    assert exits == [0]


def test_save_locks_are_the_trader_and_webull_locks(monkeypatch):
    from momx import ticker_trader, webull_paper

    class Holder:
        def __init__(self):
            self._lock = threading.RLock()

    tt, wb = Holder(), Holder()
    monkeypatch.setattr(ticker_trader, "current", lambda: tt)
    monkeypatch.setattr(webull_paper, "current", lambda: wb)
    assert engine_restart._save_locks() == [tt._lock, wb._lock]
    monkeypatch.setattr(webull_paper, "current", lambda: None)
    assert engine_restart._save_locks() == [tt._lock]
