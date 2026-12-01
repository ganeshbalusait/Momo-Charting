"""A background tail refresh must not be thrown away when its memory entry was evicted.

Measured 2026-12-01 08:55 ET on the live backend: the chart memory was full
(140 of 140), 193 tail refreshes ran in 15 minutes over 92 symbols, and for 62
of those symbols the saved file never advanced. The pre-warmer read 94 of 120
charts "behind" and re-did them every 15 minutes; the wasted builds held the
backend so the smallest request stalled 3-4 seconds.

Cause: _touch_chart_tail seeds memory from the saved file with cached_at 0.0,
so that entry is the first one the cap evicts. By the time the queued tail ran
the entry was gone, the tail landed as a bare 2-day tape with historyLoading
set, and the save refuses such a payload.
"""

from __future__ import annotations

import time
import unittest
from unittest.mock import patch

import api_server


def spaced_bars(count: int, newest_epoch: float, step: int, price: float = 100.0) -> list[dict]:
    newest = int(newest_epoch) // step * step
    start = newest - (count - 1) * step
    return [
        {"time": start + index * step, "open": price, "high": price,
         "low": price, "close": price, "volume": 10}
        for index in range(count)
    ]


def minute_bars(count: int, newest_epoch: float, price: float = 100.0) -> list[dict]:
    return spaced_bars(count, newest_epoch, 60, price)


class TailRescueTestCase(unittest.TestCase):
    # No saved chart file exists for this symbol on any machine.
    SYMBOL = "ZZEVICT"

    def setUp(self) -> None:
        self.state = api_server.STATE
        saved = {
            "oi_finder_chart_cache": self.state.oi_finder_chart_cache,
            "oi_finder_chart_refreshes": self.state.oi_finder_chart_refreshes,
            "oi_finder_chart_recency_refreshes": getattr(
                self.state, "oi_finder_chart_recency_refreshes", {}
            ),
        }
        for name, value in saved.items():
            self.addCleanup(setattr, self.state, name, value)
        self.state.oi_finder_chart_cache = {}
        self.state.oi_finder_chart_refreshes = {}
        self.state.oi_finder_chart_recency_refreshes = {}
        self.now = time.time()
        # The saved file: a deep, ready tape that stops 40 minutes ago.
        self.disk = {
            "symbol": self.SYMBOL,
            "bars": minute_bars(600, self.now - 40 * 60),
            # 30-minute study candles and one daily candle per day, as a real file holds.
            "studyBars": spaced_bars(300, self.now - 40 * 60, 1800),
            "dailyBars": spaced_bars(200, self.now - 86400, 86400),
            "historyLoading": False,
            "mtfSignals": [{"time": 1, "label": "CALL"}],
        }
        # What a tail build returns with nothing to land on: a short tape to now.
        self.tail = {
            "symbol": self.SYMBOL,
            "bars": minute_bars(90, self.now),
            "studyBars": [],
            "dailyBars": [],
            "historyLoading": True,
        }
        self.saves: list[dict] = []

    def run_tail(self, *, disk, ready: bool = True, full_history: bool = False) -> None:
        state = self.state
        with patch.object(state, "_build_oi_finder_chart_payload", return_value=dict(self.tail)), \
             patch.object(state, "_load_oi_finder_chart_disk_payload", return_value=disk), \
             patch.object(state, "_chart_payload_has_twenty_year_four_hour_archive", return_value=ready), \
             patch.object(state, "_chart_payload_has_multi_timeframe_depth", return_value=ready), \
             patch.object(state, "_chart_payload_has_ready_ganesh_signals", return_value=ready), \
             patch.object(state, "_upgrade_cached_ganesh_signal_tape", return_value=None), \
             patch.object(state, "_save_oi_finder_chart_disk_payload",
                          side_effect=lambda symbol, payload: self.saves.append(payload)):
            state._refresh_oi_finder_chart_payload(self.SYMBOL, full_history)

    def test_a_tail_whose_memory_entry_was_evicted_lands_on_the_saved_tape_and_is_saved(self):
        self.assertNotIn(self.SYMBOL, self.state.oi_finder_chart_cache)  # evicted
        self.run_tail(disk=self.disk)
        self.assertEqual(len(self.saves), 1, "the refreshed chart must be saved, not thrown away")
        saved = self.saves[0]
        self.assertFalse(saved.get("historyLoading"))
        # The deep history is kept and the tape now reaches the present.
        self.assertGreaterEqual(len(saved["bars"]), 600)
        self.assertEqual(saved["bars"][0]["time"], self.disk["bars"][0]["time"])
        self.assertEqual(saved["bars"][-1]["time"], self.tail["bars"][-1]["time"])
        self.assertGreaterEqual(len(saved["studyBars"]), 300)
        # The daily history is kept (weekend rows in this made-up tape are folded away
        # by the one-candle-per-trading-day rule; the tail alone carries none).
        self.assertGreater(len(saved["dailyBars"]), 100)
        entry = self.state.oi_finder_chart_cache[self.SYMBOL]
        self.assertTrue(entry["history_ready"])

    def test_a_bare_memory_entry_left_by_an_earlier_lost_tail_is_repaired(self):
        self.state.oi_finder_chart_cache[self.SYMBOL] = {
            "cached_at": time.monotonic(),
            "payload": dict(self.tail, bars=minute_bars(60, self.now - 20 * 60)),
            "history_ready": False,
        }
        self.run_tail(disk=self.disk)
        self.assertEqual(len(self.saves), 1)
        self.assertGreaterEqual(len(self.saves[0]["bars"]), 600)
        self.assertTrue(self.state.oi_finder_chart_cache[self.SYMBOL]["history_ready"])

    def test_a_saved_file_that_is_not_ready_is_never_promoted(self):
        self.run_tail(disk=self.disk, ready=False)
        self.assertEqual(self.saves, [], "a partial file must not be made 'ready' by a tail pass")
        self.assertFalse(self.state.oi_finder_chart_cache[self.SYMBOL]["history_ready"])

    def test_no_saved_file_behaves_as_before(self):
        self.run_tail(disk=None)
        self.assertEqual(self.saves, [])
        self.assertFalse(self.state.oi_finder_chart_cache[self.SYMBOL]["history_ready"])

    def test_a_ready_memory_entry_never_reads_the_disk(self):
        self.state.oi_finder_chart_cache[self.SYMBOL] = {
            "cached_at": time.monotonic(), "payload": dict(self.disk), "history_ready": True,
        }
        with patch.object(self.state, "_chart_ready_disk_entry",
                          side_effect=AssertionError("disk read on the hot path")):
            self.run_tail(disk=self.disk)
        self.assertEqual(len(self.saves), 1)


class ChartNewsWarmClockTestCase(unittest.TestCase):
    """The news / earnings pre-read thread died on its first pass (2026-12-01 02:41):
    its market-hours test passed the zone's name where a zone was needed."""

    def test_the_market_hours_test_answers_instead_of_raising(self):
        from datetime import datetime
        from zoneinfo import ZoneInfo

        et = ZoneInfo("America/New_York")
        self.assertIn(api_server._chart_warm_market_hours(), (True, False))
        self.assertTrue(api_server._chart_warm_market_hours(datetime(2026, 12, 1, 10, 0, tzinfo=et)))
        self.assertFalse(api_server._chart_warm_market_hours(datetime(2026, 12, 1, 8, 0, tzinfo=et)))
        self.assertFalse(api_server._chart_warm_market_hours(datetime(2026, 12, 5, 10, 0, tzinfo=et)))  # Saturday


if __name__ == "__main__":
    unittest.main()
