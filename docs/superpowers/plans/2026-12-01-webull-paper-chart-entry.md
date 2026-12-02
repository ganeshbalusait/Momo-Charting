# Webull practice trading from the chart Entry — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tapping Entry on a chart opens a popup (live mid price, contracts, destination); Trade starts a
Ticker trader simulation run for the chart's contract and sends the same LIMIT buy to the Webull
practice account chosen by a Bot-page switch (default Margin); every account runs Ganesh's
+100% / 80% / trailing-runner exit on its own fill; the Bot page mirrors both Webull practice
accounts in full and stays in sync with anything he does in Webull's own app.

**Architecture:** The exit rule is one pure module (`momx/runner_exit.py`) used by both the
simulation (`momx/ticker_trader.py`, still broker-free) and the Webull engine
(`momx/webull_paper.py`). The two engines are not wired to each other: `momx_worker.py` calls both
when Trade or Stop is pressed, and each runs its own 10 s / 3 s loop on its own fills. The Webull
engine never blocks a request: routes enqueue, its loop sends, polls Webull (orders + positions) and
applies the rule per account.

**Tech Stack:** Python 3 (momx_worker, pytest), Webull OpenAPI SDK `webull-openapi-python-sdk==3.1.2`
(sandbox host only), React/Vite frontend (node:test), Playwright e2e harness.

**Spec:** `docs/superpowers/specs/2026-12-01-webull-paper-chart-entry-design.md` (approved 2026-12-01).

## Global Constraints

- Webull host is only `api.sandbox.webull.com`; keys only `WEBULL_PAPER_APP_KEY` / `WEBULL_PAPER_APP_SECRET`. No other `webull.com` host string may appear in code.
- `momx/ticker_trader.py` imports no broker code; `test_the_module_has_no_broker_code` keeps all its banned words (`alpaca, schwab, submit_order, place_order, paper_mirror, client_factory, requests, urllib`). Its import whitelist gains only `momx.runner_exit`.
- Options orders: LIMIT, DAY, single leg, `position_intent` BUY_TO_OPEN / SELL_TO_CLOSE, `client_order_id` ≤ 32 chars, a retry reuses the same id.
- Switch modes `off | cash | margin | both`, default `margin` when nothing is saved. Changes apply to new trades only.
- Trade window 9:30 ≤ ET time < 15:50 on weekdays. Everything left sells at 15:50. Sell chase ends 16:00. Unsold alert at 15:58.
- Popup contracts 1–20. Price > 0, 2 decimals.
- Webull read cadence: 3 s while any Webull trade is active, 10 s otherwise while the Bot page was read in the last 60 s, none otherwise.
- Owner (admin) only, like the rest of the Ticker trader.
- Tests never reach Webull or Schwab (live guard); Webull state in `tmp_path`.
- Commit only own paths (`git commit -F msg -- <paths>`), never `--no-verify`, attribution line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. App-code commits carry a release-notes entry (Task 8 adds the trader-facing entry; an earlier commit that touches app code and is refused by the hook adds a short entry of its own).
- No full suites or e2e 09:30–16:00 ET; no momx_worker restart during market hours, and announce it.

## Review Focus

1. **Worker restarts mid-trade** — legs reload from disk; an order saved as `SENDING` is looked up by its `client_order_id` before any re-send, so nothing is sent twice. (Test in Task 4: `test_restart_with_a_sending_order_reads_before_resending`.)
2. **Webull replies with missing or unexpected fields** (position/order shapes are not documented by the SDK) — no crash, no sell larger than the smaller of our count and Webull's position, the card says "Can't read Webull right now". (Task 3: `test_normalizers_survive_unknown_shapes`; Task 4: `test_unknown_position_reply_never_sells_more_than_known`.)
3. **Stale or missing option bid** — no exit decision and no chase price from a quote older than 60 s (`ticker_trader.fresh`). (Task 4: `test_stale_bid_makes_no_decision_and_no_chase`.)
4. **Switch changed while a trade is open** — open Webull trades keep their accounts and keep selling, even with the switch Off. (Task 4: `test_switch_off_mid_trade_still_sells`.)
5. **Simulation and Webull disagree** — the sim never buys (ask stays above the limit) or refuses for cash while Webull fills: Webull still manages its own fill. (Task 4: `test_webull_manages_its_fill_when_the_sim_never_buys`.)

---

## File map

| File | Role |
|---|---|
| Create `momx/runner_exit.py` | Pure exit rule: stops before +100%, 80% sale, trailing runner |
| Modify `momx/ticker_trader.py` | Chart-mode runs: `start_chart`, `entry_info`, `_enter`/`_manage` branches |
| Rewrite `momx/webull_paper.py` (draft, not wired) | Sandbox client, reply normalizers, the Webull engine and account view |
| Modify `momx_worker.py` | Start the engine; routes `entry` (GET/POST), `webull` (GET), `webull-mode` (POST); Stop also stops Webull |
| Modify `requirements.txt` | `webull-openapi-python-sdk==3.1.2` |
| Modify `tests/conftest.py` | Autouse guard: no real Webull client in tests |
| Modify `frontend/src/chartEntryTrade.js`, `ChartProjectRoiCard.jsx`, `chartTimeMachine.css` | Entry popup |
| Create `frontend/src/webullPractice.js`, `WebullPractice.jsx`, `webullPractice.css`; modify `BotHome.jsx` | Bot page switch, account cards, trades, orders, red banner |
| Tests | `tests/test_momx_runner_exit.py`, `tests/test_momx_ticker_trader.py`, `tests/test_momx_webull_paper.py`, `tests/test_momx_webull_paper_api.py`, `tests/test_momx_ticker_trader_api.py`, `frontend/src/chartEntryTrade.test.js`, `frontend/src/webullPractice.test.js`, `tests/e2e/chart-entry-trade.e2e.test.mjs`, `tests/e2e/webull-practice.e2e.test.mjs` |

---

### Task 1: The exit rule (`momx/runner_exit.py`)

**Files:** Create `momx/runner_exit.py`; Test `tests/test_momx_runner_exit.py`

**Interfaces — Produces:**
- `new_state() -> dict` → `{"phase": "before", "peak": None, "trailChecks": 0, "stopChecks": 0}`
- `first_sale(held: int) -> int` → `held - max(1, held - floor(0.8 * held))`, i.e. 1→0, 2→1, 3→2, 4→3, 5→4, 10→8.
- `step(state: dict, *, bid: float, entry: float, held: int, side: str, stock: float | None, stop_stock: float | None) -> dict | None` — mutates `state`, returns `None` (nothing to do) or `{"qty": int, "kind": "stock-stop"|"option-stop"|"double"|"trail", "text": str}`. `kind="double"` with `qty=0` is possible (1 contract: no sale, runner starts).
- `trail_stop(state, entry) -> float | None` → `round(state["peak"] - entry, 2)` in the runner phase.

Rule, in order, per call:
1. Phase `before`: stock stop (CALL: `stock <= stop_stock`; PUT: `stock >= stop_stock`; skipped when either is None) → sell all, immediate. Option stop: `bid <= floor(entry*0.5*100)/100` counts `stopChecks`; 2 in a row → sell all; a bid above resets. Then `bid >= 2*entry` → phase `runner`, `peak = bid`, sell `first_sale(held)`.
2. Phase `runner`: `peak = max(peak, bid)`; `bid <= trail_stop` counts `trailChecks`, 2 in a row → sell all; a bid above resets.

Texts (exact):
- `"Up 100%: sold {n} at ${bid:.2f}. The other {k} trail ${stop:.2f} (best bid less the ${entry:.2f} paid)."` (n=0: `"Up 100%: holding 1. Its stop is now break-even ${entry:.2f} and trails the best bid."`)
- `"Trailing stop: the bid ${bid:.2f} is at or under the stop ${stop:.2f} (best bid ${peak:.2f} less ${entry:.2f} paid), sold {n} at ${bid:.2f}."`
- `"Option stop: the bid ${bid:.2f} is down {pct}% from the ${entry:.2f} paid (the stop is 50%), sold {n} at ${bid:.2f}."`
- `"Stock stop: {side_word} stop {stop_stock:.2f} reached with the stock at {stock:.2f}, sold {n} at ${bid:.2f}."`

- [ ] **Step 1: Write the failing tests**

```python
@pytest.mark.parametrize("held,sold", [(1, 0), (2, 1), (3, 2), (4, 3), (5, 4), (10, 8)])
def test_first_sale_keeps_at_least_one(held, sold): assert first_sale(held) == sold

def test_up_100_sells_80_and_starts_the_runner_at_break_even():
    s = new_state(); act = step(s, bid=2.20, entry=1.10, held=3, side="CALL", stock=101, stop_stock=98)
    assert act["qty"] == 2 and act["kind"] == "double" and s["phase"] == "runner"
    assert trail_stop(s, 1.10) == 1.10

def test_trail_moves_up_only_and_needs_two_checks():
    s = new_state(); step(s, bid=2.20, entry=1.10, held=3, side="CALL", stock=None, stop_stock=None)
    assert step(s, bid=3.30, entry=1.10, held=1, side="CALL", stock=None, stop_stock=None) is None
    assert trail_stop(s, 1.10) == 2.20
    assert step(s, bid=2.50, entry=1.10, held=1, side="CALL", stock=None, stop_stock=None) is None
    assert trail_stop(s, 1.10) == 2.20                       # peak stays 3.30
    assert step(s, bid=2.20, entry=1.10, held=1, side="CALL", stock=None, stop_stock=None) is None
    assert s["trailChecks"] == 1
    act = step(s, bid=2.10, entry=1.10, held=1, side="CALL", stock=None, stop_stock=None)
    assert act["kind"] == "trail" and act["qty"] == 1

def test_a_bid_above_the_trail_resets_the_count(): ...   # 1 check, then above, then 1 check → None
def test_one_contract_sells_nothing_at_100_then_trails_from_break_even(): ...  # qty 0, stop 1.10
def test_option_stop_needs_two_checks_before_100(): ...   # bid 0.55 twice from 1.10 → qty all, kind option-stop
def test_put_stock_stop_fires_when_stock_rises_to_it(): ... # side PUT, stock 103 >= stop 103 → stock-stop
def test_old_stops_no_longer_apply_to_the_runner(): ...   # runner phase, stock past stop_stock → None
def test_texts_are_exact(): ...                            # each text above with fixed numbers
```

- [ ] **Step 2: Run, expect FAIL** — `.venv/Scripts/python.exe -m pytest tests/test_momx_runner_exit.py -q -p no:cacheprovider` → `ModuleNotFoundError: momx.runner_exit`.
- [ ] **Step 3: Implement `momx/runner_exit.py`** (stdlib `math` only; no I/O, no clock).
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `momx/runner_exit.py tests/test_momx_runner_exit.py` — "Exit rule for chart trades: 80% at +100%, trailing runner".

---

### Task 2: Chart-mode runs in the Ticker trader

**Files:** Modify `momx/ticker_trader.py`; Test `tests/test_momx_ticker_trader.py` (use `World`, `bought`, `run_of`)

**Interfaces — Consumes:** Task 1 `new_state`, `step`, `trail_stop`.
**Produces:**
- `TickerTrader.start_chart(self, ticker, side, *, contract: str, strike: float, expiry: str, price: float, qty: int, stop_stock: float | None) -> dict` — returns `_public(run)`; run gets `run["chart"] = {"entryId", "contract", "strike", "expiry", "limit", "qty", "stopStock"}` and status `waiting`. `entryId = f"{run_id}-{int(now.timestamp())}"`.
  - `TraderError(409, "Already in the Ticker trader, stop it first.")` if that TICKER-SIDE run is `open` or `waiting`.
  - `TraderError(409, "Trades are taken 9:30 to 3:50 PM ET.")` when `not buying_open(now)`.
  - `TraderError(400, ...)` for bad ticker/side/contract, price ≤ 0, qty outside 1–20.
  - Does not need a saved chain (the contract is given).
- `TickerTrader.entry_info(self, ticker, side) -> dict` → `{"busy": bool, "busyText": str, "windowOpen": bool, "account": self.account()}`.
- `TickerTrader.default_qty(self, price: float) -> int` → `size_for(self._equity(), price, self._cash())`.
- `TickerTrader.chart_run(self, run_id) -> dict | None` → the run's `chart` dict (for the worker's Stop).
- Chart trade dict = today's keys plus `mode: "chart"`, `entryId`, `limit`, `exit: runner_exit.new_state()`, `t1/t2/t3: None`, `targets: []`.

Behaviour:
- `_enter` for a chart run: no `chart_pick`, no chain, no first-tick pick. Fresh ask ≤ limit → buy at that ask, `qty = min(chart qty, cash fit)`; cash fit 0 → `_idle(run, "Not enough cash in the simulation for 1 contract at ${ask}.")`. Ask above → stays waiting, note `"Waiting: the ask ${ask} is above your ${limit} limit."`. At 15:50 still waiting → `_idle(run, "Your ${limit} limit was not reached by 3:50 PM.")`.
- `why` text: `"From the chart: bought {qty} at the ask ${ask} (your limit ${limit})."`
- `_manage` for `mode == "chart"`: keep the `full` block (Stop / 15:50 / earlier day) and expiry; then `runner_exit.step(...)` with `stop_stock=trade["stopStock"]`, `stock=run["stock"]`; sell `act["qty"]` via `_sell` with `act["text"]`; close when `held == 0`. Skip today's stock stop, option stop and T1–T3 loop for chart trades. Note `"In a trade: holding H of Q, trailing at $S"` in runner phase.
- Ticker-page runs (no `chart`) are unchanged; `again()` on a chart run clears `chart` (normal run).

- [ ] **Step 1: Write the failing tests** (names and core asserts):
  - `test_start_chart_waits_then_buys_at_the_ask_when_it_reaches_the_limit` — `start_chart(... price=1.10, qty=3)`; `world.set(100, bid=1.1, ask=1.2)`; step → still waiting, exact note; `world.set(100, bid=1.0, ask=1.08)`; step → open, `entry == 1.08`, `qty == 3`, `mode == "chart"`, `len(world.calls)` shows no chain fetch.
  - `test_start_chart_refuses_a_second_run_for_the_same_ticker_side` — 409 + exact text.
  - `test_start_chart_refuses_outside_the_trade_window` — clock 15:51 → 409 exact text.
  - `test_start_chart_checks_price_and_contracts` — qty 0 / 21 / price 0 → 400.
  - `test_chart_trade_sells_80_at_double_and_trails_the_rest` — buy at 1.10 ×3, bid 2.20 → 2 sold, held 1; bid 3.30, then 2.20, 2.10 → closed by trail, `pl` exact.
  - `test_chart_trade_ignores_t1_t2_t3` — stock through t1 of the chain plan → no sale.
  - `test_unfilled_chart_limit_goes_idle_at_350`.
  - `test_chart_trade_still_sells_everything_at_350` and `..._on_stop`.
  - `test_entry_info_reports_busy_and_window`, `test_default_qty_matches_size_for`.
  - Update `test_the_module_has_no_broker_code`: whitelist adds `"momx.runner_exit"` (and `from momx import runner_exit` form); banned words unchanged.
- [ ] **Step 2: Run, expect FAIL** — `pytest tests/test_momx_ticker_trader.py -q -p no:cacheprovider` → `AttributeError: start_chart`.
- [ ] **Step 3: Implement** in `momx/ticker_trader.py` (validation helpers next to `clean_size`, L260-284; `_enter` branch at the top of L705; `_manage` branch right after the `full` block L847-852).
- [ ] **Step 4: Run the whole file, expect PASS** (old tests unchanged and green).
- [ ] **Step 5: Commit** `momx/ticker_trader.py tests/test_momx_ticker_trader.py`.

---

### Task 3: Webull sandbox client and reply readers

**Files:** Rewrite top half of `momx/webull_paper.py`; Modify `requirements.txt`, `tests/conftest.py`; Test `tests/test_momx_webull_paper.py`

**Interfaces — Produces:**
- Constants: `SANDBOX_HOST = "api.sandbox.webull.com"`, `KEY_NAME`, `SECRET_NAME`, `ACCOUNTS = (("cash", "INDIVIDUAL_CASH", "Cash"), ("margin", "INDIVIDUAL_MARGIN", "Margin"))`.
- `webull_symbol(contract: str) -> str` — Schwab OCC with spaces → no spaces (`"NVDA  261120C00104000"` → `"NVDA261120C00104000"`).
- `client_order_id(entry_id, account, kind, attempt) -> str` — sha1 hex, 32 chars.
- `option_order(leg: dict, kind: "BUY"|"SELL", qty: int, price: float, order_id: str) -> dict` — the shape verified by preview on 2026-12-01 (keep the draft's `option_order` fields).
- `class SandboxClient(key, secret)`: `accounts() -> {account_class: account_id}`, `balance(aid) -> dict`, `positions(aid) -> list[dict]`, `open_orders(aid) -> list[dict]`, `today_orders(aid, day: str) -> list[dict]`, `place(aid, order) -> dict`, `detail(aid, order_id) -> dict`, `cancel(aid, order_id) -> dict`. Every method returns plain data or raises `WebullError(status, code, message)` (wrap the SDK's `ServerException`: 417 = refusal). Before building `TradeClient`, set the SDK logger so no `webull_trade_sdk.log` is written into the worker's folder (inspect `TradeClient._init_logger`; test asserts no such file appears in `tmp_path` cwd).
- Normalizers (pure, tolerant of unknown keys; record the raw reply of the first call of each kind to `samples.json` in the engine directory, secrets never included):
  - `read_balance(doc) -> {"value", "cash", "buyingPower", "dayPl", "openPl"}` from `total_net_liquidation_value`, `total_cash_balance`, `account_currency_assets[0].option_buying_power` (else `buying_power`), `total_day_profit_loss`, `total_unrealized_profit_loss` (verified keys, 2026-12-01).
  - `read_positions(doc) -> [{"symbol", "qty", "cost", "value", "pl"}]` — accept `symbol` or `instrument.symbol` or `legs[0].symbol`; `quantity`/`qty`/`position`; skip rows without symbol+qty.
  - `read_order(doc) -> {"id", "symbol", "side", "qty", "limit", "status", "filled", "price", "at"}` — accept the draft's `orders[0]` shape and a flat row.
- `keys_from(env_path=None)`.
- `requirements.txt`: `webull-openapi-python-sdk==3.1.2`.
- `tests/conftest.py`: autouse `_no_real_webull` — monkeypatch `momx.webull_paper.SandboxClient.__init__` to raise `RuntimeError("tests may not build a real Webull client")`; tests use a `FakeWebull` with the same method names.

- [ ] **Step 1: Failing tests:** `test_webull_symbol_strips_padding`, `test_client_order_id_is_stable_and_32_chars`, `test_option_order_buy_and_sell_shape` (exact dict for a BUY 3 @ 1.10 and SELL_TO_CLOSE), `test_read_balance_from_the_real_sandbox_reply` (the 2026-12-01 Margin reply → value 5062.66), `test_normalizers_survive_unknown_shapes` (`{}`, `None`, `[{"x":1}]` → empty/None fields, no exception), `test_the_module_talks_only_to_the_sandbox` (source: every `[a-z.]*webull\.com` match equals `api.sandbox.webull.com`), `test_a_417_becomes_a_webull_error` (fake SDK raising `ServerException`), `test_tests_cannot_build_a_real_client`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Remove the draft's `WebullPaper` class body for now if it conflicts; Task 4 replaces it.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `momx/webull_paper.py requirements.txt tests/conftest.py tests/test_momx_webull_paper.py`.

---

### Task 4: The Webull engine (orders, sync, exit per account, chase, alerts)

**Files:** `momx/webull_paper.py` (engine half); Test `tests/test_momx_webull_paper.py`

**Interfaces — Consumes:** Task 1 (`new_state`, `step`, `trail_stop`), Task 3 client + normalizers, `ticker_trader.fresh`, `ticker_trader._default_quotes` (via injection).
**Produces:**
- `class WebullPaper(directory: Path, *, client=None, quotes_fetch=None, alert=None, clock=None)` — `client` is a built client or factory; `alert(title, body)` sends the phone push.
- `mode() -> str`, `set_mode(mode) -> str` (ValueError on other values; saved as `{"mode", "savedAt"}` in `mode.json`; missing file → `"margin"`).
- `open_trade(spec: dict) -> dict` — spec `{entryId, ticker, side, contract, strike, expiry, price, qty, stopStock}`; creates one leg per account of the current mode; returns `{"mode", "accounts": ["Margin"], "error": str|None}` (`keysSet` false → error `"Webull keys are not set"`, no legs). Never touches the network.
- `stop_entry(entry_id) -> None` — every leg of that entry: open buy → cancel; held → sell (chase).
- `work(now=None) -> None` — one loop pass (the thread calls it every 3 s when legs are active, else 10 s; account refresh only when `view()` was called within 60 s or legs are active).
- `view(sims: dict | None = None) -> dict` — `{"mode", "keysSet", "asOf", "accounts": [{"key","name","idTail","value","cash","buyingPower","dayPl","openPl","positions","openOrders","todayOrders","error"}], "legs": [...], "unsold": [...], "error"}`; order rows carry `"ours": bool`, label `"Placed in Webull"` when not ours; `sims` maps entryId → sim summary, attached to legs.
- Module `start(directory, **kw) -> WebullPaper` (singleton + daemon thread), `current()`.

Leg (saved in `state.json`, written before every send): `{entryId, account, accountId, ticker, side, contract, symbol, strike, expiry, stopStock, limit, qty, status: "buying"|"open"|"selling"|"closed"|"cancelled", buy: order, sells: [order], filled, paid, held, exit: runner_exit state, events: [{at, text}], pl, closeReason}`; order `{id, kind, qty, limit, status: "SENDING"|"SUBMITTED"|...|"REFUSED", filled, price, attempt, sentAt, cancelAsked: bool}`.

Behaviour per `work()`:
1. **Send** queued orders (`SENDING`): save, then `place`. A restart finds `SENDING`: `detail()` first; not found → place again with the same id.
2. **Read** each active leg's own orders (`detail`) and, per account with active legs, `positions()`.
3. **Sync with Webull** (spec "in real time"):
   - Buy `CANCELLED` and `cancelAsked` false → filled 0: leg `cancelled`, event `"Cancelled in Webull."`; filled > 0: keep managing the filled part.
   - Webull position for `symbol` below `held` with no own sell fill to explain it → `held` drops to the position, event `"Closed in Webull: {n} at ${p}."` (price from today's non-own SELL order for that symbol, else the last bid); `held == 0` → leg `closed`, `closeReason "Closed in Webull"`.
   - Own sell `CANCELLED` with `cancelAsked` false → event `"Sell cancelled in Webull: sending it again."`, next chase step.
   - Sell size is always `min(held, position qty, held - qty already selling)`.
4. **Exit per account**: bid from `quotes_fetch([contract])`, only if `fresh(quote, now)`; `paid` = Webull `filled_price`; `runner_exit.step(leg["exit"], bid=…, entry=paid, held=held, side, stock, stop_stock)`; a sale cancels an open buy first (`cancelAsked=True`), then sends a SELL LIMIT at the bid. Stock price from the same quotes call (ticker symbol).
5. **15:50**: everything held is sold, open buys cancelled. **Chase**: an unfilled sell older than 30 s is cancelled (`cancelAsked=True`) and re-sent with `attempt+1`: attempts 1–2 at the bid, 3 at bid − 0.05, 4+ at bid − 0.10, never below 0.01. Nothing is sent at or after 16:00.
6. **15:58**: any leg with `held > 0` → `unsold` entry in `view()` and `alert("Webull: not sold yet", "NVDA 104 Call: 2 left in Margin. Check Webull.")`, once per leg per day.

- [ ] **Step 1: Failing tests** with `FakeWebull` (records calls, scripted fills, positions) and a fake clock/quotes:
  - `test_mode_defaults_to_margin_and_is_saved`, `test_bad_mode_is_refused`
  - `test_open_trade_sends_one_buy_per_chosen_account` (margin → 1 place on margin id; both → 2; off → 0)
  - `test_open_trade_without_keys_says_so_and_sends_nothing`
  - `test_each_account_uses_its_own_fill_price_and_count` (Margin fills 3 @ 1.05, Cash 2 @ 1.10; bid 2.10 → Margin sells 2, Cash not yet; bid 2.20 → Cash sells 1)
  - `test_partial_buy_is_cancelled_before_the_sale` (order: cancel buy then place sell for the filled qty)
  - `test_chase_reprices_every_30s_bid_bid_minus5_minus10` (exact limits 2.00, 2.00, 1.95, 1.90 with bid 2.00; new id each time)
  - `test_cancelled_in_webull_stops_managing`, `test_closed_in_webull_is_recorded_at_webulls_price`, `test_partly_closed_in_webull_manages_the_rest`, `test_sell_cancelled_in_webull_is_sent_again`
  - `test_never_sells_more_than_webull_holds`, `test_unknown_position_reply_never_sells_more_than_known`
  - `test_everything_sells_at_350_and_nothing_is_sent_after_4`
  - `test_unsold_at_358_alerts_once_and_shows_in_view`
  - `test_stop_entry_cancels_the_buy_and_sells_what_is_held`
  - `test_restart_with_a_sending_order_reads_before_resending`
  - `test_stale_bid_makes_no_decision_and_no_chase`
  - `test_switch_off_mid_trade_still_sells`
  - `test_webull_manages_its_fill_when_the_sim_never_buys`
  - `test_a_refused_order_is_shown_and_not_retried` (417 → `REFUSED`, event with Webull's message)
  - `test_view_marks_orders_placed_in_webull_and_reads_only_when_wanted` (no account reads before `view()`; after, reads every 10 s; with active legs every 3 s)
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Network calls happen outside the engine lock; the lock only guards state.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `momx/webull_paper.py tests/test_momx_webull_paper.py`.

---

### Task 5: Worker wiring and routes

**Files:** Modify `momx_worker.py` (startup ~L1027-1036; GET near L450-462; POST tuple L783 and branch L775); Test `tests/test_momx_webull_paper_api.py`, update `tests/test_momx_ticker_trader_api.py` (L400 test)

**Interfaces — Consumes:** Task 2 (`start_chart`, `entry_info`, `default_qty`, `chart_run`), Task 4 (`WebullPaper`, `start`, `current`).
**Produces (all admin only, via the existing api_server proxy, no proxy change):**
- `GET /api/momx-scanner/ticker-trader/entry?ticker=NVDA&side=CALL&contract=...` → `{"ok": true, "bid", "ask", "mid", "quoteAt", "live": bool, "defaultQty", "busy", "busyText", "windowOpen", "mode", "destination": "Ticker trader + Webull Margin"}` (quote read outside any lock; `live:false` when the read fails or is not fresh).
- `POST /api/momx-scanner/ticker-trader/entry` body `{ticker, side, contract, strike, expiry, price, qty, stopStock}` → `start_chart` then `open_trade` → `{"ok": true, "run", "account", "webull": {"mode", "accounts", "error"}}`; TraderError → its status and text, Webull never called.
- `POST .../ticker-trader/stop` (existing): also `webull_paper.current().stop_entry(chart.entryId)` when the run has `chart`.
- `GET /api/momx-scanner/ticker-trader/webull` → `view(sims)` where `sims[entryId] = {status, qty, entry, pl}` from the trader's runs.
- `POST /api/momx-scanner/ticker-trader/webull-mode` `{mode}` → `{"ok": true, "mode"}`; bad value → 400.
- Startup: `webull_paper.start(Path(ARTIFACTS_DIR)/"momx_webull_paper", quotes_fetch=ticker_trader._default_quotes, alert=<owner_topics + momo_alert._default_poster, never raises>)` next to `ticker_trader.start`, in its own try/except printing `[webull-paper] not started: ...`.

- [ ] **Step 1: Failing integration tests** (copy the `trader` fixture pattern; install a `WebullPaper(tmp_path/..., client=FakeWebull(...), quotes_fetch=fetch, clock=...)` into `webull_paper._ENGINES`; go through `running_worker` + `running_api(worker_port=...)` with `ADMIN` headers):
  - `test_entry_info_gives_the_live_mid_default_contracts_and_destination`
  - `test_entry_trade_starts_the_sim_and_sends_one_buy_to_margin` (after `engine.work()`: one place on the margin id, LIMIT 1.10 ×3)
  - `test_entry_trade_refused_when_a_run_is_open_sends_nothing_to_webull`
  - `test_switch_to_cash_sends_the_next_trade_to_cash` (his words)
  - `test_stop_also_stops_the_webull_trade`
  - `test_webull_view_shows_both_accounts_and_the_sim_next_to_each_leg`
  - `test_viewer_gets_403_on_every_new_route`
  - Update `test_the_charts_entry_tap_request_starts_the_trade_through_the_proxy`: the real `entryTradeRequest` now returns the Task 6 body and posts to `/entry`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pytest tests/test_momx_webull_paper_api.py tests/test_momx_ticker_trader_api.py -q -p no:cacheprovider` → PASS.
- [ ] **Step 5: Commit** worker + both test files.

---

### Task 6: Chart Entry popup

**Files:** Modify `frontend/src/chartEntryTrade.js`, `frontend/src/chartEntryTrade.test.js`, `frontend/src/ChartProjectRoiCard.jsx` (L230 tap, L256-280 request + dialog), `frontend/src/chartTimeMachine.css` (near L77); Test `tests/e2e/chart-entry-trade.e2e.test.mjs`

**Interfaces — Produces (chartEntryTrade.js):**
- `ENTRY_URL = "/api/momx-scanner/ticker-trader/entry"`
- `entryContractLabel(ticker, result) -> string` → `"NVDA 104 Call Dec 5"`
- `entryTradeRequest(ticker, plan, result, form) -> {ticker, side, contract, strike, expiry, price, qty, stopStock} | null` (null when the plan is hidden, there is no `result.contract`, price ≤ 0 or qty outside 1–20)
- `chainMid(result) -> number | null` (bid/ask mid of `result.contract`, else `result.askEntry`)
- `tradeWindowOpen(nowMs) -> boolean` (weekday, 9:30 ≤ ET < 15:50, built on `marketSession.etParts`)
- `entryBlock(info, nowMs) -> string` → `""`, `"Trades are taken 9:30 to 3:50 PM ET."`, or `info.busyText`
- `entryDestination(mode) -> string` → off `"Ticker trader only"`, margin `"Ticker trader + Webull Margin"`, cash `"… + Webull Cash"`, both `"… + Webull Cash and Margin"`

Popup (inside the existing `data-testid="chart-entry-trade"` box): title = contract label; `Price` input (`data-testid="chart-entry-price"`, step 0.01) prefilled with the live mid from GET `/entry` (chain mid first, replaced when the live read returns; when `live:false` a `<small>` "Chain price as of 10:41" stays); `Contracts` input (`data-testid="chart-entry-qty"`, 1–20, default `defaultQty`); `Goes to: …` line (`data-testid="chart-entry-dest"`); block text in `p.is-error`; Trade disabled while blocked or busy. Trade POSTs the request to `ENTRY_URL`; done text: `"{label}: limit buy {qty} at ${price} sent. Ticker trader{ + Webull Margin}."`; Webull error is shown under it.

- [ ] **Step 1: Failing unit tests** in `chartEntryTrade.test.js`: label, request shape (deepEqual for an NVDA call), null cases (hidden plan, no contract, qty 0/21, price 0), `tradeWindowOpen` (Mon 9:29 false, 9:30 true, 15:49 true, 15:50 false, Sat false), `entryDestination` four modes, `entryBlock`.
- [ ] **Step 2: Run** `cd frontend && node --test src/chartEntryTrade.test.js` → FAIL.
- [ ] **Step 3: Implement the module, then the card and CSS** (inputs ≥ 44px tall on phone; box stays inside the chart at 375px).
- [ ] **Step 4: Run unit tests → PASS.**
- [ ] **Step 5: Update the e2e spec** (fakeReads `GET /api/momx-scanner/ticker-trader/entry` → live mid 1.10, defaultQty 3, mode margin; fakeWrites `POST …/entry`): desktop + PHONE — popup shows label, price 1.10, contracts 3, "Ticker trader + Webull Margin"; typing 1.05 and 1 → one write with `price: 1.05, qty: 1`; `windowOpen:false` → Trade disabled + text; `busy:true` → busy text; Cancel → no write; no sideways overflow; `pageErrors` empty. Run outside market hours.
- [ ] **Step 6: Commit** the four frontend files + e2e spec.

---

### Task 7: Bot page — Webull switch, account cards, trades, orders, banner

**Files:** Create `frontend/src/webullPractice.js`, `frontend/src/webullPractice.test.js`, `frontend/src/WebullPractice.jsx`, `frontend/src/webullPractice.css`; Modify `frontend/src/BotHome.jsx` (render after `.bh-top`, L358; update the "Read-only" comment L6); Test `tests/e2e/webull-practice.e2e.test.mjs`

**Interfaces — Consumes:** Task 5 GET `/webull`, POST `/webull-mode`.
**Produces (webullPractice.js):** `WEBULL_URL`, `WEBULL_MODE_URL`, `WEBULL_MODES = [["off","Off"],["cash","Cash"],["margin","Margin"],["both","Both"]]`, `webullPollMs(view) -> 3000 | 10000`, `accountTiles(account) -> [{label, value, tone}]` (Account value, Cash, Buying power, Today P&L, Open P&L), `positionRows(account)`, `orderRows(account) -> [{key, title, sub, status, tone, placedInWebull: bool}]`, `legRows(view) -> [{key, title ("NVDA 104 Call · Margin"), paid, held, sold, pl, tone, status ("Open"|"Selling"|"Closed"|"Cancelled in Webull"|"Closed in Webull"), sim ("Simulation: +$66.00" or "Simulation: not bought")}]`, `unsoldBanner(view) -> string`.

Screen: `<section className="wb" data-testid="webull-practice">` with heading "Webull practice", the switch (`bh-seg`, `role="group" aria-label="Where chart trades go"`, buttons `aria-pressed`, `data-testid="wb-mode-{key}"`), red banner (`.bh-state is-cannot`, `data-testid="wb-unsold"`) when `unsold` is not empty, two cards (`data-testid="wb-account-cash"` / `-margin`) with tiles, positions and "as of" time, "Trades from the app" rows, "Today's orders" rows with "Placed in Webull" pill for orders not ours, plain-words error ("Can't read Webull right now (10:41).") instead of a red wall. Poll with `webullPollMs`, skipped when `document.hidden`; a switch tap POSTs and re-reads.

- [ ] **Step 1: Failing unit tests** for every helper above (fixture view with both accounts, one own leg closed in Webull, one order placed in Webull, one unsold).
- [ ] **Step 2: Run** `cd frontend && node --test src/webullPractice.test.js` → FAIL.
- [ ] **Step 3: Implement helpers, component, CSS (dark, `bh` tokens), BotHome mount.**
- [ ] **Step 4: Unit tests PASS; `botHome.test.js` still PASS.**
- [ ] **Step 5: E2E spec** `webull-practice.e2e.test.mjs` (fakeReads GET `/webull` fixture; fakeWrites POST `/webull-mode`): desktop + PHONE — both cards show 5,062.66 and 2,010.58; Margin pressed by default; tapping Cash sends `{mode:"cash"}` and Cash becomes pressed; banner text; "Placed in Webull" pill; "Closed in Webull" row; no sideways overflow; `pageErrors` empty.
- [ ] **Step 6: Commit** the five frontend files + spec.

---

### Task 8: Ship — notes, docs, build, suites, restart

**Files:** `frontend/public/release-notes.json` (top entry), `tests/FEATURE_TESTS.md` (one row), `docs/superpowers/specs/...` (only if a ruling changed it)

- [ ] **Step 1:** Release note at the top of `releases`, ET-stamped, trader words: heading "Chart Entry trades go to Webull practice"; items: the popup (live mid, contracts, where it goes); the Bot page switch (Margin by default, Cash/Both/Off); the exit (80% at +100%, the rest trails one entry price below the best bid); both Webull accounts mirrored and in sync with Webull's app.
- [ ] **Step 2:** `tests/FEATURE_TESTS.md` row in the existing 4-column format naming the unit files (runner_exit, ticker_trader, webull_paper, chartEntryTrade, webullPractice), integration (`test_momx_webull_paper_api.py`, `test_momx_ticker_trader_api.py`) and e2e (`chart-entry-trade`, `webull-practice`).
- [ ] **Step 3:** `cd frontend && npm run build` → success.
- [ ] **Step 4 (outside 09:30–16:00 ET only):** full suites — `pytest tests -q -p no:cacheprovider`, `node --test src/*.test.js` in frontend, `node --test --test-concurrency=1 "tests/e2e/*.e2e.test.mjs"`. Record pass counts and any pre-existing failures by name.
- [ ] **Step 5:** Install the SDK pin in `.venv` if needed (`pip install -r requirements.txt`), commit all with `git commit -F msg -- <paths>`.
- [ ] **Step 6 (outside market hours, announced to other sessions):** restart momx_worker; confirm `[webull-paper]` started and GET `/ticker-trader/webull` shows both accounts with Webull's numbers (read-only check).
- [ ] **Step 7 (Ganesh, next market day):** he taps Entry on a chart, Trade 1 contract; confirm the order appears in the Webull app's Margin practice account, then cancel it in Webull and confirm our Bot page shows "Cancelled in Webull" within ~5 s. Check `samples.json` field names against the normalizers; fix any mismatch with a test first.
