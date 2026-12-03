"""Integration (2026-12-03, Ganesh: "I clicked auto and ROI for both sides and it says puts on my app but the web
version says calls ... Fix it").

The chart's candles go through the real GET /api/oi-finder-chart route over HTTP (the same seeded serve path as
test_chart_fib_swing_api), and the body the browser would receive is fed to the real frontend module
(chartRoiAutoSide.js) under node. Before 9:30 the Auto side now compares the price with the LAST session's 9:30 open
from those candles, so a screen that had saved Put and one that had saved Call draw the same side.

Review of the same day: the open must not depend on the chart's timeframe. The same body is built into 5m, 1h, 4h and
daily candles by the real chartAggregation.js, and every timeframe must find the same open (a 1h / 4h / daily chart
has no 9:30 candle, and the daily candle's open here is set apart from the 9:30 open on purpose).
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

AGGREGATION = (ROOT / "frontend" / "src" / "chartAggregation.js").as_uri()

NODE = """
const { roiAutoOpen, roiAutoSide, roiAutoNote } = await import(process.argv[1]);
let text = ""; for await (const chunk of process.stdin) text += chunk;
const { body, now, spot } = JSON.parse(text);
const found = roiAutoOpen({ liveBars: body.bars, fineBars: body.fineStudyBars, chartBars: body.bars, dailyBars: body.dailyBars, now: new Date(now) });
const sides = ["PUT", "CALL"].map((current) => roiAutoSide({ spot, open: found.open, current }));
const note = roiAutoNote({ ticker: body.symbol, spot, open: found.open, openDay: found.today ? "" : found.day, side: sides[0] });
process.stdout.write(JSON.stringify({ found, sides, note }));
"""


TIMEFRAMES_NODE = """
const { roiAutoOpen, roiAutoSide } = await import(process.argv[1]);
const { buildChartDisplayBars } = await import(process.argv[2]);
let text = ""; for await (const chunk of process.stdin) text += chunk;
const { body, now, spot } = JSON.parse(text);
const out = {};
for (const minutes of [5, 60, 240, 1440]) {
  const chartBars = buildChartDisplayBars({ studyBars: body.studyBars, fineStudyBars: body.fineStudyBars, liveBars: body.bars,
    dailyBars: body.dailyBars, aggregationMinutes: minutes });
  const found = roiAutoOpen({ liveBars: body.bars, fineBars: body.fineStudyBars, chartBars, dailyBars: body.dailyBars, now: new Date(now) });
  out[minutes] = { open: found.open, day: found.day, candles: chartBars.length,
    sides: ["PUT", "CALL"].map((current) => roiAutoSide({ spot, open: found.open, current })) };
}
process.stdout.write(JSON.stringify(out));
"""


def _daily() -> list[dict]:
    """Daily candles to Tuesday 2026-11-17, at midnight UTC of their date like the real tape; opens set apart."""
    rows = []
    for day in range(10, 18):
        date = datetime(2026, 11, day, tzinfo=ZoneInfo("UTC"))
        if date.weekday() < 5:
            rows.append({"time": int(date.timestamp()), "open": 500.0 + day, "high": 520, "low": 480, "close": 505, "volume": 1})
    return rows


def _payload() -> dict:
    return {
        "symbol": SYMBOL, "source": "fixture",
        "bars": _session_bars(datetime(2026, 11, 16, tzinfo=ET), 2, 1),   # Mon 11-16 and Tue 11-17, 04:00-20:00
        "fineStudyBars": [], "studyBars": [], "dailyBars": _daily(),
        "historyLoading": False, "error": "",
    }


def _frontend(body: dict, now: str, spot: float) -> dict:
    run = subprocess.run(["node", "--input-type=module", "-e", NODE, MODULE],
                         input=json.dumps({"body": body, "now": now, "spot": spot}),
                         capture_output=True, text=True, encoding="utf-8", timeout=120, check=False)
    assert run.returncode == 0, run.stderr
    return json.loads(run.stdout)


def _open_at(bars: list[dict], when: datetime) -> float:
    stamp = int(when.timestamp())
    return next(float(b["open"]) for b in bars if int(b["time"]) == stamp)


def test_before_the_open_both_saved_sides_draw_the_same_side_from_the_last_session():
    payload = _payload()
    state = ServeState({SYMBOL: payload}, market_newest_epoch=payload["bars"][-1]["time"])
    with running_api(state) as api:
        status, body = api.get(f"/api/oi-finder-chart?symbol={SYMBOL}")
    assert status == 200, body
    assert body["bars"] and body["dailyBars"], "the route ships both tapes the Auto side reads"
    tuesday_open = _open_at(body["bars"], datetime(2026, 11, 17, 9, 30, tzinfo=ET))

    # Wednesday 08:00 ET, before the bell: Tuesday's 9:30 candle is the open (it wins over Tuesday's daily candle).
    above = _frontend(body, "2026-11-18T08:00:00-05:00", round(tuesday_open * 1.01, 2))
    assert above["found"] == {"open": tuesday_open, "day": "2026-11-17", "today": False}
    assert above["sides"] == ["CALL", "CALL"], "saved Put and saved Call both draw the Call"
    assert above["note"].startswith(f"Auto: Call · {SYMBOL} ") and "the last session's open" in above["note"] and above["note"].endswith("(Nov 17)")
    below = _frontend(body, "2026-11-18T08:00:00-05:00", round(tuesday_open * 0.99, 2))
    assert below["sides"] == ["PUT", "PUT"]

    # Saturday, with only the daily tape: Friday has no candles here, so the newest session is Tuesday's daily candle.
    weekend = _frontend({**body, "bars": []}, "2026-11-21T12:00:00-05:00", 600.0)
    assert weekend["found"] == {"open": 517.0, "day": "2026-11-17", "today": False}
    assert weekend["sides"] == ["CALL", "CALL"]

    # Tuesday noon, in the session: today's own 9:30 open, named as today's.
    today = _frontend(body, "2026-11-17T12:00:00-05:00", round(tuesday_open * 1.01, 2))
    assert today["found"] == {"open": tuesday_open, "day": "2026-11-17", "today": True}
    assert "today's open" in today["note"] and "(Nov" not in today["note"]


def test_every_timeframe_finds_the_same_open_and_side():
    """A phone on 1h and the web on 5m: same ticker, same moment, same open, same side."""
    payload = _payload()
    state = ServeState({SYMBOL: payload}, market_newest_epoch=payload["bars"][-1]["time"])
    with running_api(state) as api:
        status, body = api.get(f"/api/oi-finder-chart?symbol={SYMBOL}")
    assert status == 200, body
    tuesday_open = _open_at(body["bars"], datetime(2026, 11, 17, 9, 30, tzinfo=ET))
    assert tuesday_open != 517.0, "the daily candle's open is set apart from the 9:30 open"
    for now in ("2026-11-17T22:00:00-05:00", "2026-11-18T08:00:00-05:00"):
        run = subprocess.run(["node", "--input-type=module", "-e", TIMEFRAMES_NODE, MODULE, AGGREGATION],
                             input=json.dumps({"body": body, "now": now, "spot": round(tuesday_open * 1.004, 2)}),
                             capture_output=True, text=True, encoding="utf-8", timeout=120, check=False)
        assert run.returncode == 0, run.stderr
        out = json.loads(run.stdout)
        for minutes, got in out.items():
            assert got["candles"] > 0, (minutes, got)
            assert got["open"] == tuesday_open and got["day"] == "2026-11-17", (now, minutes, got)
            assert got["sides"] == ["CALL", "CALL"], (now, minutes, got)
