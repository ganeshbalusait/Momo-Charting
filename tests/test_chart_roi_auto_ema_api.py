"""Integration (2026-12-03, Ganesh: "I clicked auto and ROI for both sides and it says puts on my app but the web
version says calls ... Fix it", then "Auto, if it ema 9 or 20 ema above or below" -> "20 ema").

The chart's candles go through the real GET /api/oi-finder-chart route over HTTP (the same seeded serve path as
test_chart_fib_swing_api), and the body the browser would receive is fed to the real frontend module
(chartRoiAutoSide.js) under node. Auto compares the price with the 20 EMA of 5-minute candles built from the minute
tape and the server's 5-minute tape: the value must match a plain 20 EMA worked out here from the same candles, and a
screen that had saved Put and one that had saved Call must draw the same side.
"""
from __future__ import annotations

import importlib.util
import json
import subprocess
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from api_harness import running_api

ROOT = Path(__file__).resolve().parents[1]
MODULE = (ROOT / "frontend" / "src" / "chartRoiAutoSide.js").as_uri()
ET = ZoneInfo("America/New_York")
SYMBOL = "EA"

_spec = importlib.util.spec_from_file_location(
    "chart_payload_api", Path(__file__).with_name("test_cov_charts-studies_chart_payload_api.py"),
)
_payload_api = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_payload_api)
ServeState = _payload_api.ServeState
_session_bars = _payload_api._session_bars

NODE = """
const { roiAutoEma, roiAutoSide, roiAutoNote } = await import(process.argv[1]);
let text = ""; for await (const chunk of process.stdin) text += chunk;
const { body, spot } = JSON.parse(text);
const level = roiAutoEma({ liveBars: body.bars, fineBars: body.fineStudyBars });
const sides = ["PUT", "CALL"].map((current) => roiAutoSide({ spot, level, current }));
const note = roiAutoNote({ ticker: body.symbol, spot, level, side: sides[0] });
process.stdout.write(JSON.stringify({ level, sides, note }));
"""


def _payload() -> dict:
    return {
        "symbol": SYMBOL, "source": "fixture",
        "bars": _session_bars(datetime(2026, 11, 16, tzinfo=ET), 2, 1),   # Mon 11-16 and Tue 11-17, 04:00-20:00
        "fineStudyBars": [], "studyBars": [], "dailyBars": [],
        "historyLoading": False, "error": "",
    }


def _frontend(body: dict, spot: float) -> dict:
    run = subprocess.run(["node", "--input-type=module", "-e", NODE, MODULE],
                         input=json.dumps({"body": body, "spot": spot}),
                         capture_output=True, text=True, encoding="utf-8", timeout=120, check=False)
    assert run.returncode == 0, run.stderr
    return json.loads(run.stdout)


def _ema20_of_5m(bars: list[dict]) -> float:
    """A plain 20 EMA of 5-minute closes (each 5-minute bucket's last minute close), seeded with the first close."""
    closes: dict[int, float] = {}
    for bar in sorted(bars, key=lambda row: int(row["time"])):
        closes[int(bar["time"]) // 300 * 300] = float(bar["close"])
    values = [closes[key] for key in sorted(closes)][-400:]
    ema = values[0]
    for close in values[1:]:
        ema = close * 2 / 21 + ema * 19 / 21
    return round(ema, 4)


def test_auto_uses_the_20_ema_of_5_minute_candles_and_both_saved_sides_agree():
    payload = _payload()
    state = ServeState({SYMBOL: payload}, market_newest_epoch=payload["bars"][-1]["time"])
    with running_api(state) as api:
        status, body = api.get(f"/api/oi-finder-chart?symbol={SYMBOL}")
    assert status == 200, body
    assert body["bars"], "the route ships the minute tape the Auto side reads"
    want = _ema20_of_5m(body["bars"])

    above = _frontend(body, round(want * 1.01, 2))
    assert abs(above["level"] - want) < 1e-3, (above["level"], want)
    assert above["sides"] == ["CALL", "CALL"], "saved Put and saved Call both draw the Call"
    assert above["note"] == f"Auto: Call · {SYMBOL} {want * 1.01:.2f} is above the 20 EMA (5m) {above['level']:.2f}"

    below = _frontend(body, round(want * 0.99, 2))
    assert below["sides"] == ["PUT", "PUT"]
    assert "is below the 20 EMA (5m)" in below["note"]

    # Inside 0.05% of the line the saved side is kept on purpose.
    inside = _frontend(body, round(want * 1.0002, 2))
    assert inside["sides"] == ["PUT", "CALL"]


def test_no_candles_means_waiting_not_a_guess():
    payload = {**_payload(), "bars": []}
    state = ServeState({SYMBOL: payload}, market_newest_epoch=int(datetime(2026, 11, 17, 16, tzinfo=ET).timestamp()))
    with running_api(state) as api:
        status, body = api.get(f"/api/oi-finder-chart?symbol={SYMBOL}")
    assert status == 200, body
    out = _frontend({**body, "bars": [], "fineStudyBars": []}, 100.0)
    assert out["level"] == 0 and out["sides"] == [None, None]
    assert out["note"] == "Auto: waiting for the 20 EMA (5m) · Call kept"
