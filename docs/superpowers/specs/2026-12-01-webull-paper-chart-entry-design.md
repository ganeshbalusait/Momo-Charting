# Webull practice trading from the chart Entry — design

Date: 2026-12-01. Owner: Ganesh (trader, not a developer). Status: approved by Ganesh 2026-12-01 ("from our app take the trade to webull default account and
i see the trade in webull").

**Success test (his words):** a trade taken from the chart Entry in our app shows up in Webull's own
app, in the default practice account (Margin). Accounts read through the API on 2026-12-01 21:13 ET:
INDIVIDUAL_MARGIN ending NO5B, $5,062.66; INDIVIDUAL_CASH ending IV09, $2,010.58 (both no
positions). He confirms these are the practice accounts he sees in the Webull app.

## Intent and why

Ganesh trades short-dated OTM options. The app already has a **simulated** Ticker trader
(`momx/ticker_trader.py`, Bot > Ticker) and, since 2026-11-30, tapping the **Entry** label on a
chart starts a Ticker trader run. He now wants the same trades to be placed in his **Webull
practice (paper) accounts**, with Webull's real account size and P&L visible inside our app, and a
new exit rule of his own. The point is to see, in a real broker's practice account, whether
trading the chart's entry with his exit rule makes money, without leaving the app.

His words (2026-12-01):
- "in our app webull account also margin and cash account and want to see same PNL and account size in our app"
- "to take the trade same as ticker trade from the chart entry"
- "If I take 1 cons. If it reach 100% SL move to BE"
- "If I take 3 cons, then 80% sell to 100% remaining move to BE and then move 20% trailing stop 100%"
- "When I click the entry give me popup with mid price, no of cons"
- "In our app use the switch in bot I can choose" / "Default margin"

## Goals

1. **Webull account cards** on the Bot page for the two practice accounts, Cash and Margin, showing
   Webull's own numbers: account value (net liquidation), cash, buying power, today's P&L, open
   positions. Read from Webull, refreshed while the page is open. Shown whatever the switch says.
2. **A switch on the Bot page**: Webull practice = Off / Cash / Margin / Both. **Default: Margin.**
   Saved on the server; it decides where new chart-Entry trades go. His words (2026-12-01):
   "default margin, from our app need switch to cash account then webull take the trade cash
   account" — set it to Cash in our app and the next trade is placed in the Webull Cash account.
3. **Chart Entry popup**: tapping Entry opens a box with the chart's contract
   (e.g. "NVDA 104 Call Dec 5"), **Price** prefilled with the contract's **mid** ((bid+ask)/2,
   editable), **Contracts** (editable, default below), and a line naming where it goes
   ("Ticker trader + Webull Margin"). Cancel does nothing; Trade starts it.
4. **The trade**: the Ticker trader starts a run for that exact contract with a LIMIT buy at the
   popup price for the popup quantity; the same order goes to the chosen Webull account(s).
5. **His exit rule** for trades started this way (both in the Ticker trader and on Webull):
   - Before the option is up 100%: today's stops stay (option down 50% on two checks in a row,
     and the chart's stock stop).
   - When the option's bid reaches **+100%** of the price paid:
     sell **floor(80% of contracts)**, but always keep at least 1 (1 contract: sell 0;
     2: sell 1; 3: sell 2; 4: sell 3; 5: sell 4; 10: sell 8).
   - From then on the remaining contracts (the runner) have a **trailing stop one entry price below
     the option's best bid seen**: stop = highest bid − entry. At +100% that is break-even; at
     +200% it locks +100%; it only ever moves up. The old stops no longer apply to the runner.
   - Everything left is sold at 15:50 ET (as today). His Stop button sells everything (as today).
6. **Webull's numbers are the truth** for Webull: each trade shows Webull's real fill prices and
   P&L per account next to the Ticker trader's simulated numbers, so any gap is visible.

## Non-goals

- No real-money Webull trading. Only the sandbox host `api.sandbox.webull.com` and the sandbox
  keys `WEBULL_PAPER_APP_KEY` / `WEBULL_PAPER_APP_SECRET` (already in `.env`, verified working
  2026-12-01: 5 practice accounts listed; preview of an AAPL call LIMIT order accepted on
  INDIVIDUAL_CASH and INDIVIDUAL_MARGIN).
- No change to Ticker trader runs started from the Ticker trader page (they keep T1/T2/T3).
- No Robinhood, no Schwab order placement.
- No stops held inside Webull (Webull has no trailing stop for options and no 80/20 split).

## Anti-goals (failure even if it "works")

- Any path, setting or key that could send an order to the real-money host.
- A Webull order sent twice (a retry after a crash or a slow reply must reuse the same
  `client_order_id`).
- Selling more on Webull than Webull actually holds (a buy that never filled must not be "sold").
- The Ticker trader's lock, the page or his buttons waiting on Webull's network.
- A stop or 3:50 sale that sits unfilled on Webull with nobody noticing.
- The existing simulated Ticker trader, its tests and its "no broker code" source test breaking.

## Constraints

- Ticker trader stays broker-free: `tests/test_momx_ticker_trader.py::test_the_module_has_no_broker_code`
  must still pass. Webull code lives in `momx/webull_paper.py`; momx_worker hands the trader a
  sender object it calls on each buy and sale.
- Runs inside `momx_worker.py` (scanner worker), reached through the api_server proxy
  (`/api/momx-scanner/ticker-trader/...`). Owner (admin) only, like the rest of the Ticker trader.
- Webull official SDK `webull-openapi-python-sdk` 3.1.2 (installed in `.venv` on 2026-12-01; must be
  added to requirements). Options orders: LIMIT, DAY, single leg, `position_intent`
  BUY_TO_OPEN / SELL_TO_CLOSE; Webull says options do not take MARKET orders.
- Order status from Webull: PENDING, SUBMITTED, PARTIAL_FILLED, FILLED, CANCELLED, FAILED; HTTP 417
  for refusals at submit. Fill data (`filled_quantity`, `filled_price`) is on the order.
- Three test layers for every feature (unit, integration through `running_worker`/`running_api`
  with Webull faked, end-to-end on desktop and phone), release note, `tests/FEATURE_TESTS.md` row.
  Tests never reach Webull (the live guard refuses anything leaving the PC).
- Backend restart of momx_worker is needed to load it; not during market hours.

## Approaches

1. **The app decides, Webull copies; Webull's numbers are the truth.** (chosen by Ganesh,
   2026-12-01: "Go with 1")
   The Ticker trader watches prices and makes every decision (limit buy, 80% at +100%, trailing
   stop, 3:50). Each decision goes to Webull as a LIMIT order. Sells not filled after ~30 s are
   re-priced to the new bid. Cards and trades show Webull's real fills next to the simulation.
2. **Webull first**: nothing counts until Webull confirms a fill. Always matches, but stalls when
   Webull is slow or refuses, and does nothing with the switch Off. Not chosen.
3. **Stops held inside Webull**: survive the PC being off, but Webull cannot trail an option stop
   or split 80/20, so his rule cannot be built. Dropped.

## Decided details

- **Which contract**: the chart's own plan contract (strike, expiry, side) from the ROI card,
  not the Ticker trader's 0.20-delta pick. (My call: "from the chart entry" means the contract
  the chart shows.)
- **Buy in the simulation**: a limit at the popup price; the Ticker trader buys when the live ask
  is at or under it (recorded at that ask), and waits otherwise until 15:50, his Stop, or Cancel.
- **Default contracts in the popup**: what the Ticker trader's sizing gives today for that price
  on its account (3, fewer for 10% of the account, 1 when even one is over 10% but affordable);
  he can type 1-20. The same number goes to the Ticker trader and each chosen Webull account.
- **Webull buys**: LIMIT DAY at the popup price, same quantity, in each chosen account, sent when
  he presses Trade (not when the simulation fills).
- **Three accounts, one rule** (Ganesh, 2026-12-01: "1 ok"): the Ticker trader, Webull Cash and
  Webull Margin each run the exit rule on **their own fill price and their own filled contract
  count**. "Entry" for +100% and for the trailing stop is the price that account actually paid
  (Webull's `filled_price`; the sim's recorded ask). The 80% split uses that account's filled
  quantity. A partial Webull fill is managed as the quantity filled; when a sale comes due, the
  unfilled rest of the buy is cancelled first. If the sim never buys, Webull still manages what
  Webull filled; if Webull never fills, the open buy is cancelled at 15:50 or on Stop. The accounts
  may sell at slightly different moments; that is expected and shown.
- **Webull sells**: LIMIT DAY at the option's current bid, for no more than that account's filled
  quantity minus what is sold or selling. A buy still open when a sale is due is cancelled first.
- **Chasing an unfilled sell** (Ganesh, 2026-12-01: "2 ok"): every 30 s an unfilled sell is
  cancelled and re-sent at the new bid; after 2 misses at the bid it goes 5¢ under the bid, then
  10¢ under. Anything still unsold at 15:58 ET shows a red banner on the Bot page and sends a phone
  alert (the app's existing phone push).
- **Webull is followed in real time, including his own actions there** (Ganesh, 2026-12-01,
  replacing his earlier "3 no": "everything real time trade. if i cancel the trade or close the
  trade in webull account it should see in our app"):
  - In his words: "simple word, our app and webull should be sync."
  - The app follows its orders and that account's positions live. My call: read open orders and
    positions every 3 s while a Webull trade is open, every 10 s otherwise while the Bot page is
    open. (The SDK has a gRPC trade-event push, `webull/trade/events`, but whether the sandbox serves
    it is unproven; polling is simple, testable and fast enough. Push can be added later.) Target: a
    change in Webull shows in our app within ~5 s.
  - He cancels our buy in Webull: the app marks that account's trade "Cancelled in Webull" and stops
    managing it.
  - He closes (sells) the position in Webull, fully or partly: the app records that sale at Webull's
    fill price as "Closed in Webull", manages only what is left, and never sends a sell for
    contracts Webull no longer holds (each sell is capped by Webull's live position for that
    contract, not only by the app's own count).
  - He cancels one of our pending sells in Webull: the app shows it and, since a sale was due,
    re-sends it on the next chase step (my call: the rule keeps protecting the position; he stops
    that by closing the position or pressing Stop in our app).
  - My call: his action in Webull affects only that Webull account's trade; the Ticker trader
    simulation and the other Webull account keep their own rule.
  - "sync, both account, trades, pnl everthing": both accounts (Cash and Margin) are mirrored in
    full on the Bot page, whatever the switch says: account value, cash, buying power, today's
    P&L, open positions with their P&L, open orders, and today's orders (filled, cancelled,
    rejected), including trades he places himself in Webull. Trades he places himself are shown
    and labelled "Placed in Webull" but are not managed by the app's exit rule (my call: the app
    only manages trades it started, so it never sells something he chose to hold).
- **Popup price** (my call): fetched fresh for that contract when the popup opens; falls back to
  the chart's saved chain with an "as of" time if the live read fails.
- **Trade outside hours** (my call): the Trade button is greyed out before 9:30 and after 15:50 ET,
  with a plain note why.
- **One run per ticker and side** (my call): if a Ticker trader run for that TICKER-SIDE is open or
  waiting, the popup says "Already in the Ticker trader, stop it first" and Trade is greyed out.
- **Trailing stop timing** (my call): the runner sells when the bid is at or under the trailing
  stop on 2 checks in a row, like today's option stop; the "best bid" is the highest bid seen on
  the trader's checks.
- **Stock stop for chart trades** (my call): the ROI card plan's stop is used; T1/T2/T3 are not
  required for chart trades (they exit by his rule, not by targets).
- **Switch changes mid-trade**: they affect new trades only. Sells for a trade already bought on
  Webull always go out, even after the switch is turned Off.
- **Account cards**: refreshed every 10 s while the Bot page is open (3 s for an open trade's rows) (Webull reads only), showing
  "as of" time; a failed read says so in plain words, no red wall.

## Left to the builder

- Exact screen layout of the cards and switch on the Bot page (dark look, phone width).
- File and function names beyond `momx/webull_paper.py`.
- How the per-trade Webull rows are drawn in the Ticker trader / Bot trade rows.
- Rate limiting of Webull reads.
