"""The Bot page's Webull account Detail (2026-12-08, his "I want detail like Webull in our Webull bot"), end to end
through the real route: the engine reads Webull's order history (his real GOOGL trade, +$629.70 on 2026-11-30) into
the margin journal, the route serves it with the account, and the page's own module (webullAccountDetail.js, run in
node) turns that into the account value line and the Asset Allocation / Total Market Value rings."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from api_harness import running_api
from test_momx_webull_paper import MARGIN_ID
from test_momx_webull_paper_api import ADMIN, OWNER, ROUTE, _accounts, world  # noqa: F401  (fixtures)
from worker_harness import running_worker

ROOT = Path(__file__).resolve().parents[1]
DETAIL = (ROOT / "frontend" / "src" / "webullAccountDetail.js").as_uri()


def detail(account: dict, journal: dict, range_: str, today: str) -> dict:
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed")
    script = (
        f"const d = await import({json.dumps(DETAIL)});"
        "const a = JSON.parse(process.argv[1]);"
        "console.log(JSON.stringify({ series: d.accountValueSeries(a.account, a.journal, a.range, a.today),"
        " rings: d.accountAllocation(a.account) }));"
    )
    arg = json.dumps({"account": account, "journal": journal, "range": range_, "today": today})
    out = subprocess.run([node, "--input-type=module", "-e", script, arg], capture_output=True, text=True, timeout=60, check=True)
    return json.loads(out.stdout.strip())


def test_account_detail_value_line_and_rings_from_the_webull_view(tmp_path, monkeypatch, world):
    from test_momx_webull_journal_engine import googl_rows

    world.fake.order_history = lambda aid, start, end: [dict(r) for r in googl_rows()] if aid == MARGIN_ID else []
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            api.get(ROUTE + "/webull", headers=ADMIN)   # the page is open: history is read
            world.work()
            status, view = api.get(ROUTE + "/webull", headers=ADMIN)
    assert status == 200, view
    account = next(a for a in view["accounts"] if a["key"] == "margin")
    journal = view["journal"]["accounts"]["margin"]
    assert [(d["day"], d["pl"]) for d in journal["days"]] == [("2026-11-30", 629.70)]

    seen = detail(account, journal, "1M", "2026-12-08")
    series = seen["series"]
    points = {p["day"]: p["value"] for p in series["points"]}
    # today's point is the account's own value
    assert points["2026-12-08"] == account["value"]
    # the GOOGL day: the close before Nov 30 is $629.70 lower (the day's profit stepped back out)
    if "2026-11-27" in points:
        assert round(points["2026-11-30"] - points["2026-11-27"], 2) == 629.70, points
    # weekdays only, oldest first, never before the journal starts
    days = [p["day"] for p in series["points"]]
    assert days == sorted(days) and all(d >= str(journal.get("since") or days[0])[:10] for d in days)
    assert series["last"] == account["value"] and series["high"] >= series["low"]

    # Asset Allocation: the account's cash, its option and stock positions; Total Market Value: long / short
    rings = seen["rings"]
    alloc = {p["key"]: p["value"] for p in rings["allocation"]}
    assert alloc["cash"] == account["cash"]
    assert [p["key"] for p in rings["allocation"]] == ["cash", "option", "stocks", "other"]
    assert [p["key"] for p in rings["market"]] == ["long", "short"]
    held = sum(p["value"] for p in account["positions"] if p.get("value") is not None)
    assert round(alloc["option"] + alloc["stocks"], 2) == round(held, 2)
