"""Integration: Settings "Restart scanner engine" (2026-12-07) through the real api_server proxy to the real
worker handler and momx/engine_restart.py. The process exit and its timer are faked, so the test engine keeps
running; everything else is the real route. Owner only."""
from __future__ import annotations

import pytest

from api_harness import running_api, seed_user
from cf_access_auth import ACCESS_EMAIL_HEADER
from momx import engine_restart
from worker_harness import running_worker

OWNER = "owner-engine-restart@example.com"
VIEWER = "viewer-engine-restart@example.com"
ADMIN = {ACCESS_EMAIL_HEADER: OWNER}
USER = {ACCESS_EMAIL_HEADER: VIEWER}
STATUS, RESTART = "/api/momx-scanner/engine", "/api/momx-scanner/engine/restart"


@pytest.fixture(autouse=True, scope="module")
def _accounts():
    seed_user(OWNER, role="admin")
    seed_user(VIEWER, role="user")


@pytest.fixture
def ended(monkeypatch):
    """Records the exit instead of ending the test process; the timer fires at once."""
    exits = []

    class NowTimer:
        def __init__(self, delay, fn, args=()):
            self.fn, self.args, self.daemon = fn, args, False

        def start(self):
            self.fn(*self.args)

    real_ask = engine_restart.ask
    monkeypatch.setattr(engine_restart, "ask",
                        lambda who, **kw: real_ask(who, exit_fn=exits.append, locks_fn=list, timer=NowTimer))
    engine_restart._reset_for_tests()
    yield exits
    engine_restart._reset_for_tests()


def test_owner_reads_when_the_engine_started(tmp_path, monkeypatch, ended):
    with running_worker(tmp_path, monkeypatch) as worker, running_api(worker_port=worker.port) as api:
        worker.as_admin(monkeypatch, email=OWNER)
        status, body = api.get(STATUS, headers=ADMIN)
    assert status == 200, body
    assert body["startedAt"] == engine_restart.STARTED_AT and body["restarting"] is False


def test_owner_restarts_it_once_and_the_reply_comes_first(tmp_path, monkeypatch, ended):
    with running_worker(tmp_path, monkeypatch) as worker, running_api(worker_port=worker.port) as api:
        worker.as_admin(monkeypatch, email=OWNER)
        status, body = api.post(RESTART, {}, headers=ADMIN)
        again_status, again = api.post(RESTART, {}, headers=ADMIN)
        _, after = api.get(STATUS, headers=ADMIN)
    assert status == 200, body
    assert body["ok"] is True and body["already"] is False and body["startedAt"] == engine_restart.STARTED_AT
    assert again_status == 200 and again["already"] is True
    assert after["restarting"] is True
    assert ended == [0], "one restart, however many taps"


def test_a_viewer_cannot_restart_or_read_it(tmp_path, monkeypatch, ended):
    with running_worker(tmp_path, monkeypatch) as worker, running_api(worker_port=worker.port) as api:
        worker.as_admin(monkeypatch, email=OWNER)
        post_status, post_body = api.post(RESTART, {}, headers=USER)
        get_status, _ = api.get(STATUS, headers=USER)
        # Straight at the worker with a viewer's name: the worker re-checks too.
        direct_status, _ = worker.post(RESTART, {}, headers={"X-AGX-User": VIEWER})
    assert post_status == 403, post_body
    assert get_status == 403 and direct_status == 403
    assert ended == []
