"""GET /api/news-feed must not scrape while the phone waits (2026-10-05: 75 s)."""
from __future__ import annotations

import threading
import time

import pandas as pd

import api_server
from api_server import DashboardState


def _state(scrape_seconds: float):
    state = DashboardState.__new__(DashboardState)
    calls = []

    def scrape(symbols=None):
        calls.append(symbols)
        time.sleep(scrape_seconds)
        return {"message": "refreshed", "sources": [{"label": "X", "status": "ok"}]}

    state._refresh_catalyst_information = scrape
    state._recent_catalysts_or_empty = lambda limit=200, force=False: pd.DataFrame([{"symbol": "AAPL", "headline": "Apple stored"}])
    state._latest_catalysts_or_empty = lambda force=False: pd.DataFrame()
    state.momx_jev_judge = type("J", (), {"annotate": lambda self, payload: None})()
    return state, calls


def test_get_returns_stored_rows_at_once_and_refreshes_in_the_background():
    state, calls = _state(scrape_seconds=1.0)
    started = time.monotonic()
    first = state.load_news(scrape_now=False)
    assert time.monotonic() - started < 0.5                       # did not wait for the 1 s scrape
    assert first["catalysts"][0]["headline"] == "Apple stored"
    for _ in range(40):                                          # the background scrape lands
        if getattr(state, "_news_feed_last_refresh", None):
            break
        time.sleep(0.05)
    assert calls == [None]
    second = state.load_news(scrape_now=False)                   # fresh: no second scrape
    assert second["newsFeedMeta"]["sources"][0]["status"] == "ok"
    assert calls == [None]


def test_only_one_background_scrape_at_a_time():
    state, calls = _state(scrape_seconds=0.5)
    threads = [threading.Thread(target=state.load_news, kwargs={"scrape_now": False}) for _ in range(5)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    time.sleep(0.7)
    assert len(calls) == 1


def test_the_refresh_button_still_scrapes_now():
    state, calls = _state(scrape_seconds=0.0)
    state.load_news(["AAPL"])
    assert calls == [["AAPL"]]


# 2026-12-04, "check why app is very slow like chatting and other things?" / "Do it now": GET /api/news-feed took
# 27-31 s on the busy laptop because every call re-read, re-labelled and re-packed hundreds of headlines. The rows
# are now kept for NEWS_FEED_ROWS_FRESH_SECONDS; an older copy is served at once while ONE rebuild runs behind it.
def _no_scrape_due(state):
    """The last scrape just ran, so no background scrape lands mid-test (new headlines have their own test)."""
    state._news_feed_last_refresh = {"message": "refreshed", "sources": []}
    state._news_feed_last_refresh_at = time.monotonic()


def _counting_state():
    state, calls = _state(scrape_seconds=0.0)
    reads = []

    def recent(limit=200, force=False):
        reads.append(force)
        time.sleep(0.3)  # the slow part
        return pd.DataFrame([{"symbol": "AAPL", "headline": f"Apple read {len(reads)}"}])

    state._recent_catalysts_or_empty = recent
    _no_scrape_due(state)
    return state, reads


def test_a_second_news_read_inside_the_fresh_window_reuses_the_rows():
    assert DashboardState.NEWS_FEED_ROWS_FRESH_SECONDS == 30.0
    state, reads = _counting_state()
    first = state.load_news(scrape_now=False)
    started = time.monotonic()
    second = state.load_news(scrape_now=False)
    assert time.monotonic() - started < 0.2
    assert len(reads) == 1
    assert second["catalysts"] == first["catalysts"]


def test_old_rows_are_served_at_once_while_one_rebuild_runs(monkeypatch):
    state, reads = _counting_state()
    state.load_news(scrape_now=False)
    state._news_feed_rows_at -= DashboardState.NEWS_FEED_ROWS_FRESH_SECONDS + 1  # the copy is now old
    started = time.monotonic()
    served = [state.load_news(scrape_now=False) for _ in range(3)]
    assert time.monotonic() - started < 0.2, "nobody waits on the rebuild"
    assert all(page["catalysts"][0]["headline"] == "Apple read 1" for page in served)
    for _ in range(40):
        if len(reads) >= 2 and not state._news_feed_rows_building:
            break
        time.sleep(0.05)
    assert len(reads) == 2, "one rebuild, not one per request"
    assert state.load_news(scrape_now=False)["catalysts"][0]["headline"] == "Apple read 2"


def test_the_refresh_button_reads_fresh_rows_and_updates_the_kept_copy():
    state, reads = _counting_state()
    state.load_news(scrape_now=False)
    state.load_news(None, scrape_now=True)
    assert reads == [False, True]
    assert state.load_news(scrape_now=False)["catalysts"][0]["headline"] == "Apple read 2"
    assert len(reads) == 2


def _gated_state():
    """Reads that wait on a gate, so a slow background rebuild can be held mid-read."""
    state, calls = _state(scrape_seconds=0.0)
    reads = []
    gate = threading.Event()
    gate.set()

    def recent(limit=200, force=False):
        reads.append(force)
        label = f"read {len(reads)} force={force}"
        if not force:
            gate.wait(5)
        return pd.DataFrame([{"symbol": "AAPL", "headline": label}])

    state._recent_catalysts_or_empty = recent
    _no_scrape_due(state)
    return state, reads, gate


def _wait_rebuild(state):
    for _ in range(100):
        if not state._news_feed_rows_building:
            return
        time.sleep(0.02)


def test_a_slow_rebuild_never_overwrites_the_refresh_buttons_newer_rows():
    # Review 2026-12-04: the background rebuild read old rows, the refresh button stored new ones, then the
    # slower rebuild finished and put the old rows back.
    state, reads, gate = _gated_state()
    state.load_news(scrape_now=False)
    state._news_feed_rows_at -= DashboardState.NEWS_FEED_ROWS_FRESH_SECONDS + 1
    gate.clear()
    state.load_news(scrape_now=False)  # starts the rebuild, held mid-read
    for _ in range(50):
        if len(reads) >= 2:
            break
        time.sleep(0.02)
    pressed = state.load_news(None, scrape_now=True)
    gate.set()
    _wait_rebuild(state)
    shown = state.load_news(scrape_now=False)["catalysts"][0]["headline"]
    assert shown == pressed["catalysts"][0]["headline"] == "read 3 force=True"


def test_headlines_from_a_finished_background_scrape_show_on_the_next_rebuild():
    # Review 2026-12-04: the reset after a scrape was lost to a rebuild already running, and the rebuild re-read
    # the news store's old 30 s copy. Now the next rebuild after a scrape reads the store fresh.
    state, reads, gate = _gated_state()
    state.load_news(scrape_now=False)
    state._news_feed_rows_at -= DashboardState.NEWS_FEED_ROWS_FRESH_SECONDS + 1
    gate.clear()
    state.load_news(scrape_now=False)  # a rebuild is running
    for _ in range(50):
        if len(reads) >= 2:
            break
        time.sleep(0.02)
    state._news_feed_rows_mark_new_headlines()  # what the background scrape does when it lands
    gate.set()
    _wait_rebuild(state)
    state.load_news(scrape_now=False)  # served old rows, starts the fresh rebuild
    _wait_rebuild(state)
    assert reads[-1] is True, reads
    assert state.load_news(scrape_now=False)["catalysts"][0]["headline"].endswith("force=True")


def test_a_rebuild_started_during_the_refresh_read_does_not_store_over_it(monkeypatch):
    # Re-review 2026-12-04: a rebuild that began while the refresh button's read was running captured the same
    # generation and could still put older rows back.
    state, reads, gate = _gated_state()
    state.load_news(scrape_now=False)
    real_read = state._news_feed_rows_read
    started = {}

    def refresh_read(force):
        if force:  # mid-read of the refresh button, a poll starts a background rebuild held on the gate
            state._news_feed_rows_at -= DashboardState.NEWS_FEED_ROWS_FRESH_SECONDS + 1
            gate.clear()
            state.load_news(scrape_now=False)
            started["yes"] = True
        return real_read(force)

    monkeypatch.setattr(state, "_news_feed_rows_read", refresh_read)
    pressed = state.load_news(None, scrape_now=True)
    gate.set()
    _wait_rebuild(state)
    assert started
    assert state._news_feed_rows[0][0]["headline"] == pressed["catalysts"][0]["headline"]


def test_a_rebuild_thread_that_cannot_start_does_not_freeze_the_feed(monkeypatch):
    state, reads = _counting_state()
    state.load_news(scrape_now=False)
    state._news_feed_rows_at -= DashboardState.NEWS_FEED_ROWS_FRESH_SECONDS + 1

    class NoThread:
        def __init__(self, *a, **k):
            pass

        def start(self):
            raise RuntimeError("can't start new thread")

    monkeypatch.setattr(api_server.threading, "Thread", NoThread)
    state.load_news(scrape_now=False)
    assert state._news_feed_rows_building is False


# 2026-12-04 "do it now": after the kept rows, each News Feed open still spent seconds turning ~4 MB of headlines
# into JSON and zipping it. The packed reply is now kept and re-sent until the rows or the scrape status change.
def _packer():
    packs = []

    def pack(payload):
        packs.append(payload)
        return f"packed {len(packs)}".encode(), "gzip"

    return packs, pack


def test_the_packed_news_reply_is_reused_while_nothing_changed():
    state, reads = _counting_state()
    packs, pack = _packer()
    first = state.news_feed_packed_body(state.load_news(scrape_now=False), True, pack)
    second = state.news_feed_packed_body(state.load_news(scrape_now=False), True, pack)
    assert first == second == (b"packed 1", "gzip")
    assert len(packs) == 1


def test_new_rows_or_a_new_scrape_status_are_packed_again():
    state, reads = _counting_state()
    packs, pack = _packer()
    state.news_feed_packed_body(state.load_news(scrape_now=False), True, pack)
    state.load_news(None, scrape_now=True)  # the refresh button: new rows
    assert state.news_feed_packed_body(state.load_news(scrape_now=False), True, pack)[0] == b"packed 2"
    state._news_feed_last_refresh = {"message": "refreshed", "sources": [{"label": "Y", "status": "ok"}]}
    assert state.news_feed_packed_body(state.load_news(scrape_now=False), True, pack)[0] == b"packed 3"


def test_a_plain_reader_and_a_gzip_reader_each_get_their_own_packing():
    state, reads = _counting_state()
    packs, pack = _packer()
    payload = state.load_news(scrape_now=False)
    state.news_feed_packed_body(payload, True, pack)
    state.news_feed_packed_body(payload, False, pack)
    state.news_feed_packed_body(payload, True, pack)
    state.news_feed_packed_body(payload, False, pack)
    assert len(packs) == 2


def test_a_packed_copy_for_old_rows_is_dropped_when_new_rows_are_packed():
    # Review nit 2026-12-04: a reader that asked once without gzip kept ~4 MB of old headlines pinned.
    state, reads = _counting_state()
    packs, pack = _packer()
    state.news_feed_packed_body(state.load_news(scrape_now=False), False, pack)
    state.load_news(None, scrape_now=True)
    state.news_feed_packed_body(state.load_news(scrape_now=False), True, pack)
    assert list(state._news_feed_packed) == [True]
