"""The conftest guard against stuck method copies on api_server.STATE (2026-12-10).

A monkeypatch on the shared STATE instance puts the original back as a bound copy in STATE.__dict__,
which hid later class patches and failed two chart route tests only in a full run. The first test
leaves that copy behind on purpose; the second, run next, must see a clean STATE and its class patch.
"""
from __future__ import annotations

from api_harness import api_server

NAME = "_start_oi_finder_chart_refresh"


def test_a_patch_on_the_shared_state_leaves_a_bound_copy_behind(monkeypatch):
    monkeypatch.setattr(api_server.STATE, NAME, lambda *a, **k: None)
    assert NAME in vars(api_server.STATE)


def test_the_next_test_starts_without_it_and_its_class_patch_is_seen(monkeypatch):
    assert NAME not in vars(api_server.STATE)
    seen = []
    monkeypatch.setattr(api_server.DashboardState, NAME, lambda self, target, full_history: seen.append(target))
    api_server.STATE._start_oi_finder_chart_refresh("ZZTOP", False)
    assert seen == ["ZZTOP"]

