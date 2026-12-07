# Drag the chart's Stop line (2026-12-06)

Ganesh: "I want SL i can move below or above in chart, like HOLD the SL to move above or below also. and then it
will update in Webull and other bot also."

## What the trader gets

1. On a chart with the ROI plan on, he presses on the Stop line or its label and drags it up or down. Desktop: press
   and move with the mouse (cursor `ns-resize` over it). Phone: hold ~200 ms (or move past 4 px) and drag; the chart
   does not pan, the 550 ms price-alert hold does not fire, no crosshair. A tap without a move stays a tap (nothing
   happens on the Stop; the Entry tap is untouched).
2. While dragging, the Stop line, its label and its axis tag follow the finger (no re-fit of the price scale), and the
   label shows the live price and loss ("Stop 189.40  −58% ...").
3. On release, the stop is saved in the ROI plan for that ticker (shared by every chart of the ticker, like the
   target). The loss %, card, odds and the Entry request all follow it. The card's Stop box shows "your stop" with a
   "↺ auto" button that goes back to the automatic (−50% / OI) stop.
4. If that ticker and side has a running Ticker trader run that came from a chart Entry (status waiting or open), the
   new stop is sent to it and to its Webull practice legs; their option stop follows. The chart shows one short
   line under the plan for a few seconds: "Stop moved to 189.40 in the Ticker trader + Webull practice." or the
   reason it was refused. Nothing is sent to Webull as an order: the Webull practice stop lives in the app.

## Rules

- A dragged stop stays on the losing side of the Entry line (call: under it, put: over it) and is never past the
  75% loss point (`OI_STOP_MAX_LOSS`): the drag clamps there. Tighter than −50% is allowed.
- The plan field is `plan.stop` (stock price, or null/absent = auto). Per ticker; not carried to other tickers
  (`roiCarryFrom` unchanged). Kept with the side in `projectRoiSwapSide` / `projectRoiOtherPlan` (`other.stop`),
  so a call stop never becomes a put stop.
- `buildProjectRoi` with a valid `plan.stop`: price the option at that stock price with the same model and frame as
  the OI stop (`optionValueRaw({ side, spot: stopFrom, price: entryTyped ? entry : livePrice, delta, gamma, strike,
  target: stopFrom + (stop - entrySpot) })`), `loss = 1 - valueThere / entry`;
  `stopStock = round2(stop)`, `stopPct = -max(1, ceil(loss * 100))`, `stopValue = floor(valueThere * 100) / 100`,
  `stopPremium = floor(entry * (100 + stopPct)) / 100`, `stopWall = null`, `stopManual = true`. Also return the
  auto values as `autoStopStock` / `autoStopPct`. An invalid saved stop (wrong side of the Entry line, or past 75%)
  falls back to auto with `stopInvalid: true`. Export a pure helper for the drag clamp:
  `projectRoiStopDragLimits(result)` → `{ min, max }` stock prices (call: max = just under entrySpot, min = the 75%
  loss point; put mirrored).
- Labels: when `stopManual`, the stop line title ends with "  your stop" (instead of the OI wall text), the card's
  small text says "your stop · −N%", the odds stop line says "your stop" too.
- Entry request (`chartEntryTrade.js entryStopLossPct`): use the `stopValue` branch whenever `stopValue` is present
  (manual or OI): `clamp(50..75, ceil((1 - stopValue / price) * 100))`; otherwise `clamp(50..75, |stopPct|)`. Never
  a value outside 50..75 (the backends refuse it). A tight manual stop sends 50 (the option stop is only a backstop).

## Contract: move a running trade's stop

`POST /api/momx-scanner/ticker-trader/move-stop` (worker whitelist; api_server already proxies every
`/ticker-trader/` POST for traders). Auth as the other ticker-trader POSTs (`viewer_can_trade`).

Body: `{ "id": "NVDA-CALL", "entryId": "<run.chart.entryId>", "stopStock": 189.4, "stopValue": 0.52 }`
(`stopValue` = the option's model value at the new stop, may be null).

Server (`TickerTrader.move_stop(run_id, entry_id, stop_stock, stop_value, stock_now)` + `WebullPaper.move_stop(entry_id,
stop_stock, stop_value)`):
- 404 `{ok:false, error:"No running chart trade for NVDA Call."}` when the run is missing, not a chart run, or not
  waiting/open; 409 when entryId differs (a newer entry), when the run is stopping, or when the exit is in the
  runner phase ("The +100% trail is in charge now; the stop no longer applies.").
- Side check against a FRESH stock quote read outside the lock (as the GET /entry route does): call needs
  `stopStock < stock`, put `stopStock > stock`; else 409 "NVDA is at 181.90, under that stop: it would sell at once.
  Use Stop to sell now." No fresh quote: 409 "No live NVDA price to check the stop against." Never sells from a move.
- Waiting run: set `run.chart.stopStock`, and `run.chart.stopLossPct` from stopValue against `chart.limit`.
- Open run: set `trade.stopStock`, `trade.stopKind = "moved"`, append `trade.stopMoves` `{at, from, to}` and an
  event "Stop moved to 189.40 by you."; keep `stopStart`. When stopValue is given, `pct = clamp(50..75,
  ceil((1 - stopValue / trade.entry) * 100))` and `trade.stopOption = runner_exit.option_stop_price(entry, pct)`;
  mirror `stopStock` and `stopLossPct` into `run.chart` so the follower's recompute keeps them. Never write
  `trade.stopLossPct` (that is the realised loss of a stop sale).
- Webull legs with that entryId that are active and not selling/runner: `leg.stopStock`, `leg.stopLossPct` (same rule
  against each leg's own `paid`, or the limit before a fill), event "Stop moved to 189.40 in the app.", save.
- Reply 200 `{ok:true, run, account, webull:{moved: n, error: null}}`. Webull failures are caught and reported in
  `webull.error`, not raised.
- The stop label maps `stopKind "moved"` to "Stop" wording; the Ticker trader ladder shows "moved from X" when
  `stopMoves` exist.
- Until the PC restarts, the old worker answers 404 for the unknown action; the chart then says "Moving a running
  stop needs the next PC restart." (only when a run exists, see below).

Chart side: on release, only when the trader can trade (`canTrade`), GET `/api/momx-scanner/ticker-trader` once,
find run `TICKER-SIDE` with `chart` and status waiting/open; if none, nothing more. Otherwise POST move-stop with the
plan's new `stopStock` and `stopValue` and show the reply line.

## Tests (three layers, same commit)

Unit: chartProjectRoi (manual call/put stop pricing, tight stop, clamp limits, invalid fallback, null reset, swap
side keeps stop), chartProjectRoiPrimitive (hit test on box and line, drag override), chartEntryTrade (manual stop
stopLossPct clamps), tickerTrader.js (moved note, move-stop request builder), ticker_trader / webull_paper move_stop
(all refusals, waiting, open, followed, option stop follows, follower recompute keeps it).
Integration: tests/test_momx_ticker_trader_api.py move-stop through running_api + running_worker (fake quotes,
FakeWebull): moved, refused through the price, 404 no run.
End to end: tests/e2e — desktop mouse drag and phone touch hold-drag of the Stop label on AAPL; the plan's stop and
data-lines follow; with a faked GET ticker-trader run and faked POST move-stop, exactly one move-stop request with
the new stopStock; no page errors; phone not clipped.
