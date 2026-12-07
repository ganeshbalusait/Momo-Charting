# Drag a chart target, and sell at it (2026-12-07)

Ganesh: "Target also I want move up and down like SL." Asked what a running trade should do, he picked
"Also sell at my target": a running chart trade (Ticker trader and Webull practice) sells when the stock reaches the
target he dragged, as well as by today's +100% rule.

Built exactly like the Stop drag (`docs/superpowers/specs/2026-12-06-drag-stop-design.md`, commit 3a7ba04d). Read
that spec and that commit first: same gesture, same hold-still price scale, same note line, same old-worker message.

## What the trader gets

1. On a chart with the ROI plan on (one side shown, not "both"), he presses a target line (T1..T6) or its label and
   drags it up or down, same gesture as the Stop (mouse: press and move, `ns-resize` cursor; phone: hold 200 ms or
   move 4 px). The Stop drag keeps working. A tap on a target does nothing; the Entry tap is untouched.
2. While dragging, that target line, its label and its axis tag follow the finger; the label shows the live stock
   price, ROI and the contract's projected price there, ending "  your target".
3. On release it is saved for that ticker and side as "your target" (one per side). It stays where he dropped it; the
   other targets stay where they were. The card's main target / ROI / profit and the Odds use it. A "↺ auto" on the
   card puts the automatic targets back.
4. A running chart-Entry trade of that ticker and side (waiting or open) takes it as its sell target: when the stock
   reaches it, everything still held is sold. Same one-line note as the Stop: "Target moved to 195.00 in the Ticker
   trader + Webull practice." or the reason it was refused. "↺ auto" on the card removes it from the running trade too
   ("Target removed in the Ticker trader ...": +100% rule only).
5. A chart Entry tapped while "your target" is set sends it with the Entry, so the new trade sells there too. The Entry
   box shows one line "Sells all at your target 195.00." Until the PC restarts, the running worker does not know
   targets: the box adds " (starts after the next PC restart)" when the GET entry reply lacks `targetSell: true`.

## Chart model (frontend/src/chartProjectRoi.js)

- Plan fields: `plan.target` (stock price) and NEW `plan.targetKey` (the key of the target line he dragged: "t1",
  "target", "t3", "t4".."t6", "lvl-<strike>"). Kept per side like `stop` in `projectRoiSwapSide` /
  `projectRoiOtherPlan` (`other.targetKey`). Not carried to other tickers.
- With NO `plan.targetKey`: today's code path, byte-for-byte the same behaviour (the card slider's typed target).
- With `plan.targetKey` and a valid `plan.target`: build every target as if no target was typed (auto), including the
  strike choice (a target drag never changes the contract). Then in the final list, the level whose key is
  `targetKey` is replaced by `levelAt("mine", plan.target, "your target")`. If no level has that key any more (the
  levels changed), "mine" replaces the level nearest to it in price. Sort nearest first, label T1..Tn as today.
  The main `target`, `projectedValue`, `roiPercent`, `profit` use plan.target. Result adds `targetMine: true`,
  `targetKey`, `autoTarget` (the auto main target).
- Valid = on the winning side of the Entry line (call: > entrySpot, put: < entrySpot) and inside
  `projectRoiTargetDragLimits(result)`: call `{min: entrySpot + 0.01, max: round2(spot + 4 * EM)}`, put
  `{min: max(0.01, round2(spot - 4 * EM)), max: entrySpot - 0.01}`; EM missing -> 5% of spot per EM. Invalid: auto
  targets, `targetInvalid: true`, `targetMine: false`.
- Exports: `projectRoiTargetDragLimits(result)`, `projectRoiClampTarget(result, price)` (clamped to the limits, whole
  cents), `projectRoiTargetAt(result, price)` -> `{stock, value, roiPercent, profit}` priced like `levelAt`,
  `PROJECT_ROI_YOUR_TARGET = "your target"`.
- `projectRoiChartLines`: the "mine" line's title ends with "  your target". Its key is "mine"; colors follow its slot
  label as today.

## Drag (App.jsx + chartProjectRoiPrimitive.js + ChartProjectRoiCard.jsx)

- Generalize the Stop drag to "a plan line drag": the primitive's `hitStop` becomes `hitLine(point, {touch})`
  returning the key hit ("stop", a target key, or null; never "entry", never prefixed "c-"/"p-" keys); keep
  `hitStop(point, opts)` as `hitLine(...) === "stop"` for the old tests. `setDragStop(drag)` becomes
  `setDragLine({key, price, title})` (keep `setDragStop` as a wrapper). `hitTest` gives `ns-resize` on any draggable
  line. Overlapping hits: the label box under the point wins, then the nearest line.
- `labelDragRef` api: `hit(point, touch)` returns the key or null; `lineY(key)`, `linePrice(key)`, `move(key, price)`,
  `end(key, price)`. App.jsx stores the key from the press and passes it on; everything else in the claim / hold /
  release logic stays (the commit rule `stopDragCommitPrice` applies to targets too).
- Target `move`: clamp with `projectRoiClampTarget`, price with `projectRoiTargetAt`, title as the drawn line would be.
  Target `end`: `updatePlan({ target: at, targetKey: key === "mine" ? (plan.targetKey) : key })` (dragging "mine" again
  keeps the key it replaced), then send it to a running trade (below).
- Card: a "↺ auto" for your target (where the card shows the target) clears `target` and `targetKey` and sends
  `targetStock: null` to a running trade. Existing target reset controls must also clear `targetKey`.

## Contract: move a running trade's target

`POST /api/momx-scanner/ticker-trader/move-target` (worker whitelist next to "move-stop"; api_server already proxies
every `/ticker-trader/` POST). Body `{ "id": "NVDA-CALL", "entryId": "<run.chart.entryId>", "targetStock": 195.0 }`;
`targetStock: null` removes it.

Server `TickerTrader.move_target(run_id, entry_id, target_stock, stock_now)` + `WebullPaper.move_target(entry_id,
target_stock)`:
- 404 "No running chart trade for NVDA Call." / 409 newer entryId ("... reload the chart and move the target again.")
  / 409 stopping — exactly as move_stop. Allowed in the runner phase too (the target sells the rest).
- 400 "The new target is not a price." for anything but a positive number or null.
- A price (not null) is checked against a FRESH stock quote read outside the lock (`stock_now`, as move-stop):
  no quote -> 409 "No live NVDA price to check the target against."; call needs `target > stock`, put
  `target < stock`, else 409 "NVDA is at 195.40, already past that target: it would sell at once. Use Stop to sell
  now." A move never sells.
- Waiting run: `chart.targetStock` = price (or removed). Open trade: `trade.targetStock`, `trade.targetMoves` append
  `{at, from, to}`, event "Target moved to 195.00 by you." / "Target removed by you: the +100% rule only.", and mirror
  into `chart.targetStock`.
- Webull legs of that entryId that are active and not `sellAll` / `stopAsked`: `leg.targetStock`, event "Target moved
  to 195.00 in the app." / "Target removed in the app."; returns how many moved. Nothing is sent to Webull.
- Reply 200 `{ok:true, run, account, webull:{moved, error}}` exactly like move-stop.
- `start_chart(..., target_stock=None)`: the Entry body's optional `targetStock` (validated: positive, call above /
  put below the run's stop if one is given; else 400 "The target is not a price."). Saved as `chart.targetStock`,
  copied to the open trade when bought (wherever `stopStock` is copied) and to the Webull practice legs the Entry
  creates (wherever their `stopStock` is set). The replace path (today's d47ffc6d) carries the new one.
- GET `ticker-trader/entry` reply adds `"targetSell": true` (capability flag for the chart).

## Exit rule (momx/runner_exit.py)

`step(..., target_stock=None)`: when `target_stock` is set, `held > 0` and the stock (not None) reached it (call
`stock >= target`, put `stock <= target`): sell all held, kind "target", text
"Your target: {Call|Put} target {t:.2f} reached with the stock at {s:.2f}, {verb} {held} at ${bid:.2f}." Checked in
the "runner" phase first (sells the rest), and in "before" right after the stock stop (before the option-stop count
and the +100% step). Both callers pass it: `TickerTrader._manage_chart` (`trade.targetStock`) and
`WebullPaper._decide` (`leg.targetStock`). In the Ticker trader the "target" kind is a normal sale (not a stop:
no stopFired). Webull's journal summary (`_exit_summary` near line 609) maps kind "target" to label "Target hit",
detail "your target 195.00 hit".

## Ticker trader screen (frontend/src/tickerTrader.js)

`targetNote(trade)`: "sells all at 195.00 (your target)" when `trade.targetStock` (or the waiting run's
`chart.targetStock`) is set, else "". Shown where the stop note is shown for chart trades. `MOVE_TARGET_URL`,
`MOVE_TARGET_RESTART = "Moving a running target needs the next PC restart."`, `moveTargetRequest(run, targetStock)`,
`moveTargetText(status, body, targetStock)` mirroring the move-stop helpers ("Target moved to 195.00 in the Ticker
trader + Webull practice." / "Target removed in the Ticker trader + Webull practice.").

## Tests (three layers, same commit)

Unit: chartProjectRoi (dragged T1 / T2 / T3 / lvl / runner stays put and the others stay; drag "mine" again keeps
targetKey; missing key -> nearest; invalid side -> auto + targetInvalid; no targetKey = old behaviour; strike
unchanged by a drag; swap side keeps each side's target; limits and clamp), chartProjectRoiPrimitive (hitLine on a
target box / line, stop still hit, entry never, prefixed keys never; drag override of a target), chartEntryTrade
(targetStock sent only when targetMine; Entry box line incl. restart suffix), tickerTrader.js (targetNote,
request/text helpers), runner_exit (call/put target hit sells all, runner phase sells the rest, not reached = no
sale, None = old behaviour, stock None = no target sale), ticker_trader move_target (all refusals, waiting, open,
clear, runner allowed) + start_chart target + open trade copies it + sells at it, webull_paper move_target and leg
sells at target + journal summary.
Integration: move-target through running_api + running_worker (moved, refused past the price, 404 no run, cleared),
Entry with targetStock reaches the run and the Webull legs.
End to end: tests/e2e/chart-target-drag.e2e.test.mjs — desktop mouse drag and phone hold-drag of a target label on
AAPL; data-lines show the moved target and the others unchanged; with a faked GET ticker-trader run and faked POST
move-target exactly one request with the new targetStock and the note shown; "↺ auto" sends null; Stop drag still
works; no page errors; phone not clipped. (Runs after 16:00 ET.)
