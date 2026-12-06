"""The saved VCP scan (scripts/vcp_snapshot.py, 2026-12-06).

Ganesh, away from the PC: "Vcp should see". The scanner worker on the PC was
started before the VCP code and only an admin prompt there can restart it, so
the script runs the same refresh in its own process and saves the two VCP list
entries for the app to show until the worker serves them itself.

Unit: where the file goes and how it is written (whole or not at all), and
that main() never points the refresh at the app's own cache.
Integration: the saved entries equal what the real scanner worker sends for
VCP Daily and VCP Weekly over HTTP, from the same refresh on the same faked
Alpaca reply (the fixture and tickers of tests/test_momx_vcp_api.py).
"""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

from momx import ema_touch
from test_momx_vcp_api import DAILY, _seed_watchlist, vcp_scratch  # noqa: F401 - vcp_scratch is a fixture
from worker_harness import running_worker

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "vcp_snapshot.py"
SPEC = importlib.util.spec_from_file_location("vcp_snapshot", SCRIPT)
snapshot = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(snapshot)

LISTS = "/api/momx-scanner/lists"
SAME = ("vcp", "timeframe", "timeframes", "vcpSetups", "market", "count", "builtIn", "derived")


# ---- unit ----------------------------------------------------------------

@pytest.fixture
def main_env(monkeypatch):
    """main() sets the cache paths and changes folder for the whole process;
    recording them first means pytest puts them back after each test."""
    for name in ("AGX_MOMX_EMA_TOUCH_PATH", "AGX_MOMX_EMA_TF_PATH", "AGX_MOMX_EMA_LISTS"):
        monkeypatch.setenv(name, "set-by-the-test")
    monkeypatch.chdir(Path.cwd())


def test_the_file_goes_to_public_and_to_dist_only_when_a_build_exists(tmp_path):
    (tmp_path / "frontend").mkdir()
    assert snapshot.targets(tmp_path) == [tmp_path / "frontend" / "public" / "vcp-snapshot.json"]
    (tmp_path / "frontend" / "dist").mkdir()
    assert snapshot.targets(tmp_path) == [
        tmp_path / "frontend" / "public" / "vcp-snapshot.json",
        tmp_path / "frontend" / "dist" / "vcp-snapshot.json",
    ]


def test_write_replaces_each_file_whole_and_leaves_no_temporary(tmp_path):
    paths = [tmp_path / "public" / "vcp-snapshot.json", tmp_path / "dist" / "vcp-snapshot.json"]
    paths[1].parent.mkdir()
    paths[1].write_text("old", encoding="utf-8")
    written = snapshot.write({"savedAt": "x", "lists": [{"name": "VCP Daily"}]}, paths)
    assert written == paths
    for path in paths:
        assert json.loads(path.read_text(encoding="utf-8")) == {"savedAt": "x", "lists": [{"name": "VCP Daily"}]}
    assert sorted(p.name for p in tmp_path.rglob("*") if p.is_file()) == ["vcp-snapshot.json", "vcp-snapshot.json"]


def test_main_points_the_refresh_at_a_scratch_cache_never_the_apps_own(tmp_path, monkeypatch, main_env):
    seen = {}

    def fake_build():
        seen["cache"] = Path(snapshot.os.environ["AGX_MOMX_EMA_TOUCH_PATH"])
        seen["setting"] = Path(snapshot.os.environ["AGX_MOMX_EMA_TF_PATH"])
        return {"savedAt": "now", "periods": {}, "lists": [{"name": "VCP Daily", "vcpSetups": {"DAL": {"trendOk": True}}, "market": None}]}

    monkeypatch.setattr(snapshot, "build", fake_build)
    monkeypatch.setattr(snapshot, "targets", lambda root=None: [tmp_path / "out.json"])
    assert snapshot.main([]) == 0
    live = (snapshot.ROOT / "artifacts").resolve()
    for path in (seen["cache"], seen["setting"]):
        assert live not in path.resolve().parents, path
        assert str(path) != "set-by-the-test"
    assert json.loads((tmp_path / "out.json").read_text(encoding="utf-8"))["savedAt"] == "now"


def test_main_keeps_the_old_file_when_no_bars_came_back(tmp_path, monkeypatch, main_env):
    out = tmp_path / "out.json"
    out.write_text('{"keep": true}', encoding="utf-8")
    monkeypatch.setattr(snapshot, "build", lambda: {"savedAt": "now", "periods": {}, "lists": [
        {"name": "VCP Daily", "vcpSetups": {}, "market": None}, {"name": "VCP Weekly", "vcpSetups": {}, "market": None}]})
    monkeypatch.setattr(snapshot, "targets", lambda root=None: [out])
    assert snapshot.main([]) == 1
    assert json.loads(out.read_text(encoding="utf-8")) == {"keep": True}


def test_main_tries_again_after_a_dropped_connection(tmp_path, monkeypatch, main_env):
    calls = []

    def flaky():
        calls.append(1)
        if len(calls) == 1:
            raise ConnectionResetError(10054, "reset by the remote host")
        return {"savedAt": "now", "periods": {}, "lists": [{"name": "VCP Daily", "vcpSetups": {"DAL": {"trendOk": True}}, "market": None}]}

    monkeypatch.setattr(snapshot, "build", flaky)
    monkeypatch.setattr(snapshot, "targets", lambda root=None: [tmp_path / "out.json"])
    monkeypatch.setattr("time.sleep", lambda seconds: None)
    assert snapshot.main([]) == 0
    assert len(calls) == 2


# ---- integration -----------------------------------------------------------

def test_saved_scan_equals_the_workers_vcp_lists_over_http(tmp_path, monkeypatch, vcp_scratch):  # noqa: F811
    with running_worker(tmp_path, monkeypatch) as worker:
        _seed_watchlist(tmp_path)
        # The Watchlist comes from the worker's own list file, as on the PC.
        document = snapshot.build()
        status, daily_body = worker.get(LISTS)
        switch_status, switched = worker.post("/api/momx-scanner/ema-timeframe", {"vcp": True, "timeframe": "Weekly"})
        _, weekly_body = worker.get(LISTS)
    assert status == 200 and switch_status == 200 and switched["ok"] is True, (daily_body, switched)
    assert document["watchlistCount"] == len(DAILY)
    assert document["periods"]["Daily"] == "2026-12-04"
    saved = {item["name"]: item for item in document["lists"]}
    assert list(saved) == ["VCP Daily", "VCP Weekly"]
    live_daily = {item["name"]: item for item in daily_body["lists"]}["VCP Daily"]
    live_weekly = {item["name"]: item for item in weekly_body["lists"]}["VCP Weekly"]
    for key in SAME:
        assert saved["VCP Daily"][key] == live_daily[key], key
        assert saved["VCP Weekly"][key] == live_weekly[key], key
    # The setups themselves, so a match of two empty lists cannot pass.
    assert list(saved["VCP Daily"]["vcpSetups"]) == ["VCPX", "NEAR"]
    assert saved["VCP Daily"]["count"] == 2 and saved["VCP Daily"]["market"]["ok"] is True
    assert all(item["saved"] is True for item in document["lists"])
    # It went through the same refresh: the cache it wrote is the test's scratch file.
    assert Path(ema_touch.cache_path()).parent == tmp_path


def test_saved_scan_written_by_main_reads_back_as_the_same_entries(tmp_path, monkeypatch, vcp_scratch):  # noqa: F811
    with running_worker(tmp_path, monkeypatch):
        _seed_watchlist(tmp_path)
        document = snapshot.build()
    out = tmp_path / "frontend" / "public" / "vcp-snapshot.json"
    snapshot.write(document, [out])
    back = json.loads(out.read_text(encoding="utf-8"))
    assert back["lists"] == json.loads(json.dumps(document["lists"], default=str))
    assert back["savedAt"] == document["savedAt"]


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(pytest.main([__file__, "-q"]))
