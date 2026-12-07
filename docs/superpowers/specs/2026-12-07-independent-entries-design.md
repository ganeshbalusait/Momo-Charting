# Every chart Entry is its own order (2026-12-07)

Ganesh: "Not only same cons it will add different strike or different cons or different mid prize. Same as Webull."
Today one chart Entry per ticker and side can exist (Ticker trader run id `NVDA-CALL`): a second Entry replaces a
pending one or is refused ("Already holding NVDA Call in the Ticker trader: stop it first."). He wants Webull's
behaviour: every Entry is a new, independent order, added next to what is waiting or held. Same or another strike,
another contract count, another limit. Nothing is ever cancelled by a new Entry. Each order has its own fill, stop,
target, exit, P&L and Stop.

Read first: `docs/superpowers/specs/2026-12-01-webull-paper-chart-entry-design.md` (the Entry pipeline),
`2026-12-06-drag-stop-design.md` and `2026-12-07-drag-target-design.md` (the move-stop / move-target contracts kept
here). Pipeline: `frontend/src/EntryTradeBox.jsx` -> `POST /api/momx-scanner/ticker-trader/entry` -> `momx_worker.py`
-> `momx/ticker_trader.py start_chart` + `momx/webull_paper.py open_trade` (Webull PRACTICE sandbox).

## Principle: one entry = one run (smallest change to the money engine)

The Ticker trader's money code (`_realized`, `_invested`, `account()`, `_public`, `_busy/_active/_room`, `tick`
tokens, `_follow`, `_close`, `_webull_sims`) is built on "a run holds at most one open trade and one waiting chart".
We keep that invariant untouched and give **each Entry its own run**. A ticker+side becomes a **group** of runs
("slots"). No account math changes; only how a run is found and named.

## What the trader gets

1. Tap Trade in the Entry box as often as he likes (window 9:30 to 3:50 PM ET, valid input). Every tap is a new
   order, at its own contract, count and limit. Earlier waiting or held orders on that ticker+side are untouched.
2. The box lists what is already running on that ticker and side (one line each) and says the new one is added.
3. Ticker trader page: one card per order, grouped under "NVDA · Call (3)". Each card has its own Stop, P&L, stop and
   target notes.
4. Bot page Webull practice: one row per order (already so; each `entryId` its own leg).
5. Dragging the chart Stop or Target line moves it on **every** running chart order of that ticker+side, with one
   note line saying how many moved.
6. Until the next PC restart the running (old) worker still allows one order per ticker+side; the box says so.

## 1. Run identity (momx/ticker_trader.py)

- Group key: `f"{TICKER}-{SIDE}"` (unchanged string, e.g. `NVDA-CALL`). The group's first slot keeps exactly that id,
  so every existing run, journal scope, review cache and Webull `entryId` stays valid. **No file migration.**
- Slot ids: `NVDA-CALL`, `NVDA-CALL-2`, `NVDA-CALL-3`, ... NEW helper `slot_id(group, n)` (`n == 1` -> group,
  else `f"{group}-{n}"`).
- NEW `_free_slot(name, which) -> run`: under `_lock`, the lowest-numbered slot of the group whose run exists and is
  not `_busy(run)` and not `stopping`, else a new run at the next unused number. Slots are reused, so the saved file
  stays bounded by the most orders ever running at once.
- Every run now **always** carries `ticker` and `side` (already set at creation, 629/697). `_load` back-fills them
  for any run missing them from `id.rpartition("-")` (old ids only). **Nothing parses a run id any more**: replace
  `key.rpartition("-")` at ticker_trader 823 and 894 with `run["ticker"]`, `run["side"]`, and in `momx_worker.py`
  990 / 1019 (`_ms_ticker`, `_mt_ticker`) read the ticker from `_tt.run_of(id)["ticker"]` (NEW read-only accessor
  `run_of(run_id) -> dict | None`, a copy under the lock). Reason: `NVDA-CALL-2`.rpartition gives `NVDA-CALL`.
- `entryId` stays `f"{run_id}-{epoch}"` (`NVDA-CALL-2-1765200000`), bump logic at 700-703 unchanged.
  `webull_paper.stop_run("NVDA-CALL")` matches prefix `NVDA-CALL-` + digits only, so it does **not** stop
  `NVDA-CALL-2-1765...` ("2-1765..." is not all digits). Stop stays per slot with no change to `stop_run`.
- Trade ids `f"{run_id}-{n}-{epoch}"` stay per slot; unique because the slot id is unique.
- `MAX_RUNS = 1000` unchanged: it already counts busy runs, now = busy orders. NEW `MAX_ENTRIES_PER_SIDE = 20`
  busy slots per group: 409 `f"{ticker} {Side} already has 20 orders running. Stop one first."` (guards a stuck
  button or a loop; a slot number above 20 can still exist after reuse gaps, the cap counts busy ones).
- Saved file: `{"version": 2, ...}` unchanged; the runs dict simply holds more ids. An old worker reading the new file
  (no downgrade planned) would see extra runs and still run them per id.

### start_chart (637-728)

- Remove the one-per-ticker+side gates: no `holding_text` refusal (675-676), no `replace(...)` call, no
  `cancelling_text`, no `NO_WEBULL_REPLACE_TEXT`, no `run["replaced"]` record (685-722). The `replace` parameter is
  accepted and ignored for one release (the worker stops passing it), then removed.
- Kept checks, in order: input validation, target-already-passed (663-669), `WINDOW_TEXT`, `_room(None)` (a new busy
  run), the per-side cap. Then `run = self._free_slot(name, which)`, `run["chart"] = {...}`, `status="waiting"`,
  `armedAt`, note "Waiting for Webull to take the buy." / "Buying at your $X limit or better on the next price
  update" (unchanged texts). A reused slot gets `pick=None, stopping=False`, its old `quoteDead`, `stock`, `stockAt`,
  `note` cleared.
- NEW optional body field `clientKey` (string <= 40 chars, from the box): the worker keeps the last 200
  `clientKey -> run id` for 120 s; a repeat returns 200 with that run and `"repeat": true`, never a second order.
  Guards a double tap or a retried POST on a money path.
- Constants kept for tests and the old frontend path: `BUSY_TEXT`, `holding_text`, `cancelling_text`,
  `NO_WEBULL_REPLACE_TEXT` (no longer raised by `start_chart`). `holding_text` still used by Ticker-page `start`.

### Other run actions

- `start(ticker, side, size)` (Ticker page "Trade", non-chart) keeps the group's first slot `NVDA-CALL` and today's
  refusal when it is busy. Out of scope.
- `stop(run_id)`, `again(run_id)`, `note`, `review`, `set_follow`, `_follow`, `tick`, `_close`, `_arm`: per run as
  today, now per order. No change.
- `move_stop` / `move_target`: unchanged contract, per run id and its `entryId`; texts use `run["ticker"]`,
  `run["side"]`. The 409 "A newer Entry is running ..." can now only happen for a reused slot (correct: that order
  is gone).
- `entry_info(ticker, side)` (757-776) returns:
  `{"busy": false, "busyText": "", "pending": null, "entries": [...], "independent": true, "windowOpen", "account"}`.
  `entries` = every busy run of the group, oldest `armedAt` first:
  `{"id", "entryId", "status": "waiting"|"open"|"stopping", "contract", "strike", "expiry", "limit", "qty",
  "held", "entry", "stopStock", "targetStock"}` (from `open` when bought, else `chart`). No Webull fetch here any more
  (it only decided busy). `busy`/`pending` stay in the reply, always false/null, so nothing old breaks.
- Journal (`ticker_journal.scope_runs` 301-309): scope `NVDA-CALL` now means the **group**: runs whose `ticker`
  and `side` match (`all` unchanged). `scope_label` unchanged ("NVDA Call"). Cards keep `runId` (the slot).
  Reviews cached per group scope per day (same key string as today). So the journal shows all orders of the side.

## 2. Webull practice (momx/webull_paper.py): independent legs on one contract

Already per `entryId`: `open_trade`, client order ids, `_decide`, `_rules`, stops, targets, `stop_entry`,
`move_stop`, `move_target`, `entry_state`, `view`. The worker stops calling `replace_entry` (kept for old tests,
unused). What changes is every place that reconciles **by symbol** inside one account, where several legs now share
Webull's single netted position. Rule for all of them: **one fixed order, oldest leg first (by `createdAt`, then
`entryId`)**, and **no inference while any leg of the group is unsettled**.

Group = active legs with the same `(account, symbol)`. A leg is **unsettled** when its buy was sent and Webull's
order detail has not yet been read as FILLED/CANCELLED/REJECTED, or its `filled`/`sold` changed on this pass
(`moved`).

- A. `_sync_positions` (1840-1889):
  - Pool share stays oldest first (so a shortfall lands on the newest legs, consistent with D/C below).
  - **Group-level hold**: if any leg of the group is unsettled or in `moved`, no leg of that group counts a
    `shortChecks` / `extraChecks` this pass (reset `shortSince`/`extraSince`). Fixes a fill lag on leg A making leg B
    look "Closed in Webull".
  - Sale cap: `leg["webullQty"]` becomes `min(_held(leg), count - sum(_selling(other) for other legs in group))`
    (what Webull holds that no other leg is already selling), not the oldest-first pool share. A later leg is never
    held back by an earlier leg that simply holds.
  - Cost fallback stays `len(legs) == 1` only (Webull's cost is blended). Two legs with no fill price: leg event
    "No fill price from Webull yet: P&L waits for it." (never the blended cost).
  - Mark stays blended (same contract, same mark: correct).
- B. `_maybe_shown_again` / `_undo_unless_his` (1891-1930): skip the whole group while any leg of it is unsettled
  (a new leg's unread fill is never "extra").
- C. `_closed_in_webull` (1970-2018): short legs are processed **newest first** (sort the `short` list at 1349-1352
  by `createdAt` descending), so his outside SELLs close the newest order first, the same leg the pool marked short.
  Event text unchanged.
- D. `_cross_check` (1531-1573): `others` adds, for each other active leg on the symbol that is unsettled, its full
  buy `qty`; if any such leg exists, return `"unread"` (wait a pass) instead of claiming. `paid` from the position
  cost only when the group has this one leg.
- E. Journal (`momx/webull_pnl.py journal` 92-185): FIFO books keyed `(symbol, owner)` instead of `symbol`, where
  `owner = entry_of(order_id)` (NEW optional argument: our order id -> `entryId`, from `_our_ids` legs; his own
  orders -> `""`). One journal trade per order, its own buy price, `tag_outcomes` (686-701) then maps exactly one
  `entryId`. Day totals must be equal to the old symbol-only books (test). Called without `entry_of`: today's
  behaviour byte for byte.
- F. `_card_view` "ours" by symbol (2190-2202): unchanged, cosmetic; noted.
- Stops: the worker's Ticker-trader Stop calls `stop_run(run id)` as today (per slot, see 1). The Bot page Stop is
  `stop_entry(entryId)`. No "stop all on ticker" exists anywhere.

## 3. Chart Stop drag, Target drag, Stop button

Recommendation (he draws one Stop and one Target line per ticker+side): **a drag applies to every running chart
order of that ticker+side** (status waiting or open, not stopping, `open.mode == "chart"` when open).

- `frontend/src/tickerTrader.js`: NEW `chartRunsFor(doc, ticker, side)` -> array: runs with `run.ticker === T`,
  `run.side === SIDE` (fields, not id), same filters as `chartRunFor` today. `chartRunFor` stays as
  `chartRunsFor(...)[0] || null` for old callers.
- `ChartProjectRoiCard.jsx sendRunningStop` / `sendRunningTarget`: one POST per run (existing `MOVE_STOP_URL` /
  `MOVE_TARGET_URL`, `moveStopRequest(run, ...)` / `moveTargetRequest(run, ...)`, its own `entryId`;
  `stopValue` only for runs whose contract equals the card's contract, as today). Sequential, not parallel (the
  worker serializes anyway). Works against the old worker too (its single run).
- NEW `movedManyText(kind, ok, total, price, firstError)` in `tickerTrader.js`:
  - all ok, one: today's text unchanged ("Stop moved to 180.00 in the Ticker trader + Webull practice.").
  - all ok, many: `"Stop moved to 180.00 on all 3 NVDA Call orders in the Ticker trader + Webull practice."`
    (Target: "Target moved to 195.00 on all 3 ..."; removal: "Target removed on all 3 NVDA Call orders ...").
  - some failed: `"Stop moved to 180.00 on 2 of 3 NVDA Call orders. Not moved: <first error text>"`.
  - none ok: the first error text (today's behaviour).
- The Ticker trader card's **Stop** button stops that one order (`{id: run.id}`), never the group. No "Stop all"
  button in this change.

## 4. Entry box (EntryTradeBox.jsx + chartEntryTrade.js)

With `info.independent === true` (new worker):
- Trade is disabled only by: window closed (`WINDOW_TEXT`), bad input, a send in flight. Never by busy/pending/held.
- Above the button, when `info.entries.length > 0`:
  - header `"Already running on NVDA Call: 2 orders. This one is added; nothing is cancelled."`
  - one line per entry: `"Waiting · 190C Dec 19 · 2 @ $3.10"` / `"Holding · 185C Dec 19 · 1 @ $2.85"` /
    `"Stopping · ..."`. NEW `entryRunningLines(info, side)` in `chartEntryTrade.js`.
- Remove from the new path: "Replaces your pending entry ..." (`pendingLineText`), the "Cancelling your pending"
  409 retry loop, "Replacing…" label, `held` lock, `cancelPendingRun` (dead code, deleted), `REPLACE_*` constants.
- After a successful send: `entryDoneText` + `" (order #2)"` (slot number from the returned run id; nothing for slot
  1). The button reads **"Place another"**; it needs a fresh tap and sends a new `clientKey`. The box re-reads GET
  entry so the list includes the new order.
- `clientKey`: `crypto.randomUUID().slice(0, 36)` made per tap, reused on a network retry of the same tap.

## 5. Ticker trader page (TickerTrader.jsx + tickerTrader.js)

- Rows: `splitRuns` / `sortRuns` unchanged (still per run = per order). NEW `groupRuns(runs)` ->
  `[{key: "NVDA-CALL", ticker, side, runs: [...]}]`, ordered by the newest activity in the group. Active list shows
  a group header `"NVDA · Call (3)"` (count of busy orders; no count when 1), then one `RunRow` per order titled
  `"NVDA · Call · 190C Dec 19"` and, when the group has more than one order, `" · #2"`.
- `RunView` stays per run (its own OPEN TRADE card, Stop, notes, tiles). The per-run CASH/NET/WINS tiles stay.
- `tickersDashboard` counts orders (`open += 1` per open run already counts orders); `perTicker` keyed by
  `ticker` unchanged. `runningCount` = busy orders; label "3 orders running".
- Journal scope buttons: one per group (`id: group.key`, label "NVDA Call"), not per slot.
- "Trade again" on an idle slot: unchanged (re-arms that slot as a Ticker-page run).

## 6. Until the next PC restart (old worker still running)

The rebuilt frontend goes live at once; the worker runs old code until the PC restarts (S4U, cannot be restarted
from here). The box tells them apart by `info.independent`.

Old worker (no `independent` in GET entry):
- No order on the side (`busy` false, no `pending`, no waiting run in the list): the Entry goes through as today.
- Any waiting or held order on that side: Trade disabled with
  `"NVDA Call already has an order running. A second order next to it starts after the next PC restart."`
  (NEW `SECOND_ORDER_RESTART_TEXT`, replaces `addRestartText` / `BUSY_REFUSED_TEXT` in the box). Reason: the old
  worker would **replace** a waiting order, which he does not want.
- A 409 "Already ..." reply (race) shows the same text.
- Chart drags: `chartRunsFor` finds the old single run by `ticker`/`side` fields: works unchanged.
- Ticker trader page: groups of one: looks as today.

## 7. Worker (momx_worker.py)

- `entry` action (1057-1118): keep `_ENTRY_LOCK` (one Entry at a time, still worth it for the cash cap); comment
  updated: serializes Entries, no longer "never two buys on one ticker and side". Call `start_chart` without
  `replace=`; pass `clientKey`. Then `open_trade({entryId: run.chart.entryId, ...})` and `set_follow` as today.
- GET entry (550-593): passes `entries`, `independent` through.
- move-stop / move-target (984-1039): ticker from `_tt.run_of(id)`; 404 text unchanged when missing.
- `_webull_sims` (302-322): unchanged (per run, now per order).

## Tests (three layers, same commit; add the feature row to tests/FEATURE_TESTS.md)

Unit, Python (`tests/test_momx_ticker_trader.py`):
- `test_second_chart_entry_adds_a_slot_not_a_replace` (waiting `NVDA-CALL` + new Entry -> `NVDA-CALL-2`, first chart
  untouched, no `replaced`).
- `test_entry_next_to_held_trade_is_added` (open on slot 1, Entry -> slot 2 waiting).
- `test_same_contract_two_entries_fill_and_close_independently` (two slots, one contract, different limits; stop,
  target, sale per slot; account cash/invested/realized equal the sum).
- `test_free_slot_reuses_lowest_idle_slot`, `test_per_side_cap_20_refuses_21st`, `test_max_runs_counts_orders`.
- `test_entry_info_lists_entries_and_never_busy`, `test_client_key_repeat_returns_same_run`.
- `test_move_stop_and_target_on_slot_two_use_run_fields_not_id` (ticker "BRK-B" and `NVDA-CALL-2`).
- `test_stop_one_slot_leaves_the_other`, `test_load_backfills_ticker_side`, `test_journal_scope_is_the_group`.
Unit, Python (`tests/test_momx_webull_paper.py`, `tests/test_momx_webull_pnl.py`):
- `test_two_legs_same_contract_fill_lag_is_not_a_close` (A fills, position lags: B never "Closed in Webull").
- `test_outside_close_takes_newest_leg_first`, `test_unread_new_fill_does_not_undo_inferred_close`,
  `test_cross_check_waits_while_other_leg_unsettled`, `test_sale_cap_not_held_back_by_holding_leg`,
  `test_no_blended_cost_fallback_with_two_legs`, `test_stop_run_slot_one_does_not_stop_slot_two`.
- `test_journal_books_per_entry_same_symbol` and `test_journal_day_total_unchanged_by_entry_books`.
Unit, JS (`frontend/src/chartEntryTrade.test.js`, `tickerTrader.test.js`):
- `entryRunningLines`, `SECOND_ORDER_RESTART_TEXT` on old reply, no block when `independent`, "Place another",
  `chartRunsFor` by fields, `movedManyText` (all / some / none), `groupRuns`, group header count.
Integration (`running_worker()` + `running_api()`, Webull faked; `tests/test_momx_ticker_trader_api.py`,
`tests/test_momx_webull_paper_api.py`):
- `test_entry_twice_same_contract_makes_two_orders_and_two_webull_legs`.
- `test_entry_different_strike_and_qty_next_to_held`.
- `test_get_entry_lists_running_orders_independent_true`.
- `test_move_stop_each_slot_by_id_through_api`, `test_stop_slot_two_keeps_slot_one_and_its_leg`.
- `test_client_key_repeat_through_api_is_one_order`.
E2E (`tests/e2e/*.e2e.test.mjs`, desktop + 375x812):
- NEW `chart-entry-independent.e2e.test.mjs`: Entry, Entry again (same contract), Entry at another strike: three
  POSTs, box lists 2 then 3 orders, no "Replaces" text, "Place another".
- `chart-entry-trade`: old-worker reply (no `independent`) with a waiting run shows `SECOND_ORDER_RESTART_TEXT`.
- `chart-stop-drag` / `chart-target-drag`: two running orders -> two POSTs, note "on all 2 NVDA Call orders".
- `ticker-trader`: group header "NVDA · Call (2)", two cards, Stop on one posts only its id.
- `ticker-journal`: scope `NVDA-CALL` shows both slots. `options-chain-entry-trade`: no busy block.
Update (do not weaken) the existing tests that pin replace/refuse: the replace tests become "adds a slot"; the old-
worker tests keep their replies and assert the new restart text.

## Release note (top of frontend/public/release-notes.json, ET stamp)

"Chart Entry works like Webull: every Entry is its own order. Same or another strike, another count, another
price: it is added next to what is waiting or held, never cancels anything, and has its own stop, target and Stop.
Dragging the chart Stop or Target moves it on every running order of that ticker and side. Until the next PC
restart only one order per ticker and side can run; the box says so."

## Open risks

- Webull nets one position per contract: per-order truth for outside closes (his Webull app) is a rule (newest
  first), not a fact. Only our own orders give exact per-order fills.
- The Webull P&L journal by order changes per-trade numbers he has already seen (day totals unchanged).
- Cash cap is per Entry against the shared account: many small orders can use all cash; no per-ticker exposure cap
  beyond 20 orders per side.
- A chart drag moves all orders; he cannot drag one order's stop alone (only from the Ticker trader card in a later
  change).
- The old worker must not see a POST that relies on independence; the box gate on `independent` is the only guard
  until the PC restarts.
