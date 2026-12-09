"""Integration: an open Webull practice trade on the Bot page opens its chart, and a stop / target dragged there
moves that Webull trade (2026-12-08, his "When I click the open position take me to the chart ... with trade took
entry/target/stop loss. I can move SL or target").

The real chain: a chart Entry through the proxy into the real Ticker trader + Webull practice engine (Webull itself
faked), the Bot page's GET .../webull read, the page's own modules in node (webullPractice.js legRows /
legChartLink / legChartPlan, tickerTrader.js chartRunsFor / moveStopRequest / moveTargetRequest), then the
chart's move-stop and move-target requests back through the proxy, and the Bot page read again.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

from api_harness import running_api
from test_momx_webull_paper import MARGIN_ID
from test_momx_webull_paper_api import ADMIN, BODY, OWNER, ROUTE, _accounts, world  # noqa: F401  (fixtures)
from worker_harness import running_worker

ROOT = Path(__file__).resolve().parents[1]
PRACTICE = (ROOT / "frontend" / "src" / "webullPractice.js").as_uri()
TRADER = (ROOT / "frontend" / "src" / "tickerTrader.js").as_uri()


def page(view: dict, runs: dict | None = None, stop: float | None = None, target: float | None = None) -> dict:
    """What the Bot page and the chart work out, by the app's own modules."""
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed")
    script = (
        f"const w = await import({json.dumps(PRACTICE)});"
        f"const t = await import({json.dumps(TRADER)});"
        "const a = JSON.parse(process.argv[1]);"
        "const rows = w.legRows(a.view);"
        "const link = rows[0] ? rows[0].chart : null;"
        "const plan = w.legChartPlan(undefined, link);"
        "let stop = null, target = null;"
        "if (a.runs && link) {"
        "  const runs = t.chartRunsFor(a.runs, link.ticker, link.side);"
        "  stop = runs.map((r) => t.moveStopRequest(r, { stopStock: a.stop })).filter(Boolean);"
        "  target = runs.map((r) => t.moveTargetRequest(r, a.target)).filter(Boolean);"
        "}"
        "console.log(JSON.stringify({ rows, link, plan, stop, target }));"
    )
    arg = json.dumps({"view": view, "runs": runs, "stop": stop, "target": target})
    out = subprocess.run([node, "--input-type=module", "-e", script, arg],
                         capture_output=True, text=True, timeout=60, check=True)
    return json.loads(out.stdout.strip())


def test_open_trade_opens_its_chart_and_a_dragged_stop_and_target_move_the_webull_trade(tmp_path, monkeypatch, world):
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            status, out = api.post(ROUTE + "/entry", BODY, headers=ADMIN)
            assert status == 200 and out["ok"] is True, out
            world.work()
            world.fake.fill(MARGIN_ID, "BUY", 3, 1.10)
            world.work()
            world.trader.tick()
            _, view = api.get(ROUTE + "/webull", headers=ADMIN)
            _, runs = api.get(ROUTE, headers=ADMIN)
            seen = page(view, runs, stop=97.25, target=106.5)
            moves = [api.post(ROUTE + "/move-stop", body, headers=ADMIN) for body in seen["stop"]]
            moves += [api.post(ROUTE + "/move-target", body, headers=ADMIN) for body in seen["target"]]
            _, after = api.get(ROUTE + "/webull", headers=ADMIN)
    entry_id = out["run"]["chart"]["entryId"]
    # The Bot page's row for the open trade carries the chart link with the trade's own contract and levels.
    [row] = seen["rows"]
    assert row["status"] == "Open" and row["chart"] == seen["link"]
    assert seen["link"] == {"ticker": "NVDA", "side": "CALL", "expiry": "2026-11-20", "strike": 104, "entry": 1.1,
                            "contracts": 3, "stop": 95.0, "target": None,
                            "ruleTarget": 2.2, "optionStop": view["legs"][0]["levels"]["optionStop"], "trailStop": None}
    # 2026-12-08 "Show that also where it hit ?": the buy, to the second, for the simple chart's dot.
    assert [(f["kind"], f["qty"], f["price"], f["label"]) for f in row["fills"]] == [("buy", 3, 1.1, "Bought 3 at $1.10")]
    assert row["ticker"] == "NVDA" and row["open"] is True
    # The simulation shares the fill and the bid: down, so red.
    assert row["simTone"] == "is-down"
    # The chart card's plan is that contract, fill and stop, Call only, ROI on.
    plan = seen["plan"]
    assert (plan["side"], plan["auto"], plan["expiry"], plan["strike"], plan["entry"], plan["contracts"], plan["stop"]) == (
        "CALL", False, "2026-11-20", 104, 1.1, 3, 95.0)
    assert plan["hidden"] is False and plan["fromTrade"] is True
    # The robot's own exits go with it, as the Bot page names them: +100% of the fill and the option stop.
    assert plan["tradeExit"] == {"target": 2.2, "optionStop": view["legs"][0]["levels"]["optionStop"], "trailStop": None}
    # A drag on that chart finds this very order and moves it, in the Ticker trader and in Webull practice.
    assert [b["entryId"] for b in seen["stop"]] == [entry_id] and [b["entryId"] for b in seen["target"]] == [entry_id]
    assert all(code == 200 for code, _ in moves), moves
    assert all(body["webull"]["moved"] == 1 for _, body in moves), moves
    [leg] = after["legs"]
    assert leg["entryId"] == entry_id and leg["stopStock"] == 97.25 and leg["targetStock"] == 106.5
    assert leg["levels"]["stopStock"] == 97.25 and leg["levels"]["targetStock"] == 106.5
    # Nothing was sold or sent to Webull by any of this: only the one buy.
    assert [o["side"] for o in world.places()] == ["BUY"]


def test_a_finished_trade_has_no_chart_link_but_shows_where_it_bought_and_sold(tmp_path, monkeypatch, world):
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            api.post(ROUTE + "/entry", BODY, headers=ADMIN)
            world.work()
            world.fake.fill(MARGIN_ID, "BUY", 3, 1.10)
            world.work()
            entry = world.engine.view()["legs"][0]["entryId"]
            world.engine.stop_entry(entry)
            for _ in range(4):
                world.work()
                for order in world.places(MARGIN_ID):
                    if order["side"] == "SELL":
                        world.fake.fill(MARGIN_ID, "SELL", 3, 1.0)
            _, view = api.get(ROUTE + "/webull", headers=ADMIN)
    seen = page(view)
    assert seen["rows"], view
    assert all(r["status"] != "Open" for r in seen["rows"]), seen["rows"]
    assert all(r["chart"] is None for r in seen["rows"])
    # Its simple chart still opens (2026-12-08 "Show that also where it hit ?"): the buy, and the sell with why it sold.
    [row] = seen["rows"]
    assert row["ticker"] == "NVDA" and row["open"] is False
    fills = [(f["kind"], f["qty"], f["price"], f["why"], f["tone"]) for f in row["fills"]]
    assert fills == [("buy", 3, 1.1, "", "buy"), ("sell", 3, 1.0, "You pressed Stop", "down")], row["fills"]
    assert row["fills"][0]["at"] <= row["fills"][1]["at"]
    # 2026-12-08 "Sold I don't see the percentage": the sell line says how far from the $1.10 paid (1.00 -> -9%)
    assert re.search(r"^Sold 3 at \$1\.00 \(\D*9%\) .*You pressed Stop$", row["fills"][1]["label"]), row["fills"][1]["label"]
    assert row["fills"][0]["label"] == "Bought 3 at $1.10"
    # 2026-12-08 evening "I dont see the entry, exit & stop loss": the row carries the numbers its lines are drawn from.
    levels = view["legs"][0]["levels"]
    assert row["chartLevels"]["stopStock"] == levels["stopStock"] and row["chartLevels"]["stopStock"] > 0, row["chartLevels"]
    assert row["chartLevels"]["optionStop"] == levels["optionStop"]
    assert row["chartLevels"]["side"] == "CALL"  # which way the option levels sit from the entry
    # 2026-12-08 "Add the percentage also for target/SL": the option stop says how far it is from the $1.10 paid.
    texts = [item["text"] for item in row["levels"]]
    want = round(abs(levels["optionStop"] - 1.1) / 1.1 * 100)
    # the number only: the node pipe's minus sign arrives in the console code page on Windows
    stops = [re.search(r"\(\D*(\d+)%\)$", t) for t in texts if t.startswith("Option stop $")]
    assert stops and stops[0] and abs(int(stops[0].group(1)) - want) <= 1, texts
