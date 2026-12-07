// Tap Entry on the chart -> the Entry box -> Trade (2026-11-30; box with price and contracts 2026-12-01), end to
// end in the real app.
//
// Ganesh: "When I click the entry give me popup with mid price, no of cons". On the AAPL chart with ROI on, a tap
// on the Entry label box opens a box naming the chart's contract ("AAPL 230 Call Dec 5"), Price prefilled with the
// live mid, Contracts with today's default, and where it goes ("Ticker trader + Webull Margin"). Trade sends one
// limit-buy request (answered by the harness, nothing is traded); Cancel sends nothing; the box greys Trade out
// outside 9:30-3:50 ET and while that ticker and side is already running. A tap away from the label opens nothing.
import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { chartAppOptions, chartCard, noPageErrors } from "./charts-studies-helpers.mjs";

const LINES = '[data-testid="chart-project-roi-lines"]';
const BOX = '[data-testid="chart-entry-trade"]';
const PRICE = '[data-testid="chart-entry-price"]';
const QTY = '[data-testid="chart-entry-qty"]';
const DEST = '[data-testid="chart-entry-dest"]';
const ENTRY = "/api/momx-scanner/ticker-trader/entry";
const SEND = `POST ${ENTRY}`;
const PLAN_KEY = "agx.chartProjectRoi.v1";
// Trades are taken 9:30-3:50 ET on a weekday; the spec runs after hours, so the page's clock is set to
// Wednesday 2026-12-02 10:00 ET (once the chart is drawn) for the Trade itself.
const WEDNESDAY_10AM_ET = new Date("2026-12-02T15:00:00Z");

const READY = { ok: true, bid: 1.05, ask: 1.15, mid: 1.1, quoteAt: "2026-12-02T10:00:00-05:00", live: true, defaultQty: 3,
  busy: false, busyText: "", windowOpen: true, mode: "margin", destination: "Ticker trader + Webull Margin" };

function options(state, extra = {}) {
  const plan = { AAPL: { side: "CALL", both: false, contracts: 1, entrySpot: 0, show: "roi", createdAt: Date.now() - 60_000 } };
  return chartAppOptions({
    ...extra,
    storage: { [PLAN_KEY]: JSON.stringify(plan) },
    fakeReads: { [`GET ${ENTRY}`]: () => (state.entry.status ? state.entry : { json: state.entry }) },
    fakeWrites: { [SEND]: () => ({ json: { ok: true, run: { id: "AAPL-CALL", ticker: "AAPL", side: "CALL", status: "waiting" },
      account: {}, webull: state.webull } }) },
  });
}

// Where on the page the Entry label box is (the chart draws it on a canvas; the hidden tag carries its box).
async function entryPoint(page, chart) {
  await page.waitForFunction((sel) => /\d+,\d+,\d+,\d+/.test(document.querySelector(sel)?.dataset.entryBox || ""),
    `section.oi-finder-chart-card[data-chart-symbol="AAPL"] ${LINES}`, { timeout: 120_000 });
  const [x, y, w, h] = (await chart.locator(LINES).getAttribute("data-entry-box")).split(",").map(Number);
  const pane = await chart.locator(".oi-finder-candle-chart canvas").first().boundingBox();
  return { x: pane.x + x + Math.min(10, w / 2), y: pane.y + y + h / 2, pane };
}

// Tap Entry where it is drawn right now: on a live chart the label moves as the price ticks, so look it up just
// before the tap and tap once more if it moved away under the finger.
async function tapEntry(page, chart) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const point = await entryPoint(page, chart);
    await page.mouse.click(point.x, point.y);
    try { await chart.locator(BOX).waitFor({ state: "visible", timeout: 3_000 }); return chart.locator(BOX); } catch { /* moved: look again */ }
  }
  throw new Error("the Entry tap never opened the box");
}

// The box has read the entry route (the "Reading the live price..." line is gone).
async function readDone(box) {
  await box.locator("small", { hasText: "Reading the live price" }).waitFor({ state: "detached", timeout: 15_000 });
}

const sends = (app) => app.writes.filter((write) => `${write.method} ${write.path}` === SEND);

for (const [name, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${name}: tapping Entry opens the box with the live mid and contracts; Trade sends one limit buy`, async () => {
    const state = { entry: READY, webull: { mode: "margin", accounts: [{ account: "margin", orderId: "o1" }], error: "" } };
    await withApp(options(state, viewport ? { viewport } : {}), async (app) => {
      const { page } = app;
      const chart = await chartCard(page, "AAPL");
      const point = await entryPoint(page, chart);
      await page.clock.setFixedTime(WEDNESDAY_10AM_ET);
      // Away from the label: nothing.
      await page.mouse.click(point.pane.x + point.pane.width - 30, point.pane.y + point.pane.height - 30);
      await page.waitForTimeout(400);
      assert.equal(await chart.locator(BOX).count(), 0, "a tap away from Entry opens nothing");

      // On Entry: the contract, the live mid, today's default contracts and where it goes. Cancel sends nothing.
      let box = await tapEntry(page, chart);
      await readDone(box);
      const label = (await box.locator("b").first().innerText()).trim();
      assert.match(label, /^AAPL \d+(\.\d+)? Call [A-Z][a-z]{2} \d{1,2}$/, `the contract label: ${label}`);
      assert.equal(await box.locator(PRICE).inputValue(), "1.10");
      assert.equal(await box.locator(QTY).inputValue(), "3");
      assert.equal((await box.locator(DEST).innerText()).trim(), "Goes to: Ticker trader + Webull Margin");
      assert.equal(await box.locator(".chart-entry-trade-go").isDisabled(), false);
      const shown = await box.boundingBox();
      const area = await chart.locator(".oi-finder-candle-chart").first().boundingBox();
      const inside = shown.x >= area.x - 1 && shown.x + shown.width <= area.x + area.width + 1
        && shown.y >= area.y - 1 && shown.y + shown.height <= area.y + area.height + 1;
      assert.ok(inside, `the box stays inside the chart: box ${JSON.stringify(shown)} chart ${JSON.stringify(area)}`);
      if (viewport) {
        const field = await box.locator(PRICE).boundingBox();
        assert.ok(field.height >= 44, `the Price field is finger-sized on a phone (${field.height}px)`);
      }
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });
      assert.equal(sends(app).length, 0, "Cancel sends nothing");

      // Again: his own price and contracts, then Trade: one request with the chart's contract.
      box = await tapEntry(page, chart);
      await readDone(box);
      await box.locator(PRICE).fill("1.05");
      await box.locator(QTY).fill("1");
      await box.locator(".chart-entry-trade-go").click();
      await box.locator("p", { hasText: "sent." }).waitFor({ state: "visible", timeout: 10_000 });
      const sent = sends(app);
      assert.equal(sent.length, 1);
      const body = JSON.parse(sent[0].body || "{}");
      assert.equal(body.ticker, "AAPL");
      assert.equal(body.side, "CALL");
      assert.equal(body.price, 1.05);
      assert.equal(body.qty, 1);
      assert.match(body.contract, /^AAPL/);
      assert.match(body.expiry, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(body.strike > 0);
      assert.ok(body.stopStock === null || body.stopStock > 0);
      // 2026-12-06 OI stop: the request carries the stop line's own loss (-50%, or -51..-75% when the stop sits
      // 0.5 past a high-OI level), so the robot's option stop sells at the loss the chart shows.
      const stopLine = String(await chart.locator(LINES).getAttribute("data-lines")).split("|").find((item) => item.startsWith("stop:")) || "";
      const shownLoss = stopLine.match(/Stop [\d.]+ {2}−(\d+)%/);
      if (body.stopStock > 0) {
        assert.ok(shownLoss, `the stop line shows its loss: ${stopLine}`);
        assert.ok(body.stopLossPct >= 50 && body.stopLossPct <= 75, `loss ${body.stopLossPct}`);
        // The -50% stop sends 50. An OI stop's loss is worked out again against the price typed in the box (the
        // chart's own percent is against its entry), so it is 50-75 but need not equal the line's number.
        if (/0\.5 under [\d.]+ OI/.test(stopLine)) assert.ok(Number(shownLoss[1]) > 50, stopLine);
        else assert.equal(body.stopLossPct, 50, `request loss vs stop line: ${stopLine}`);
      } else {
        assert.equal(body.stopLossPct, null);
      }
      const text = await box.innerText();
      assert.ok(text.includes(`${label}: limit buy 1 at $1.05 sent. Ticker trader + Webull Margin.`), text);
      assert.equal(await box.locator("p.is-error").count(), 0, "Webull took it: no error line");
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // Webull did not take it: the sent line names only the Ticker trader, Webull's error under it.
      state.webull = { mode: "margin", accounts: [], error: "Webull Margin did not answer; the Ticker trader has it." };
      box = await tapEntry(page, chart);
      await readDone(box);
      await box.locator(".chart-entry-trade-go").click();
      await box.locator("p", { hasText: "sent." }).waitFor({ state: "visible", timeout: 10_000 });
      const failedText = await box.innerText();
      assert.ok(failedText.includes(label + ": limit buy 3 at $1.10 sent. Ticker trader."), failedText);
      assert.ok(!failedText.includes("+ Webull Margin."), "no Webull account is claimed");
      assert.match(await box.locator("p.is-error").innerText(), /Webull Margin did not answer/);
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // Outside the trade window (the server says so): Trade greyed out, with the reason.
      state.entry = { ...READY, windowOpen: false };
      box = await tapEntry(page, chart);
      await readDone(box);
      assert.equal(await box.locator(".chart-entry-trade-go").isDisabled(), true);
      assert.match(await box.locator("p.is-error").innerText(), /Trades are taken 9:30 to 3:50 PM ET\./);
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // Already running for AAPL Call: Trade greyed out, with the server's words.
      state.entry = { ...READY, busy: true, busyText: "Already holding AAPL Call in the Ticker trader: stop it first." };
      box = await tapEntry(page, chart);
      await readDone(box);
      assert.equal(await box.locator(".chart-entry-trade-go").isDisabled(), true);
      assert.match(await box.locator("p.is-error").innerText(), /Already holding AAPL Call in the Ticker trader: stop it first\./);
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // No live quote: the chain's mid stays, with the quote's own time, and Trade is still allowed (the server checks again).
      state.entry = { ...READY, live: false, mid: null, bid: null, ask: null };
      box = await tapEntry(page, chart);
      await readDone(box);
      assert.match(await box.locator('[data-testid="chart-entry-asof"]').innerText(), /^Chain price as of 10:00$/, "READY.quoteAt is 10:00 ET");
      assert.ok(Number(await box.locator(PRICE).inputValue()) > 0, "the chain's mid is in Price");
      assert.equal(await box.locator(".chart-entry-trade-go").isDisabled(), false);
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // The read failed: the chain's mid with no time claimed, and no Webull account claimed.
      state.entry = { status: 503, json: { error: "warming" } };
      box = await tapEntry(page, chart);
      await readDone(box);
      assert.equal((await box.locator('[data-testid="chart-entry-asof"]').innerText()).trim(), "Chain price (not live)");
      assert.equal((await box.locator(DEST).innerText()).trim(), "Goes to: Ticker trader + Webull (per the Bot page switch)");
      assert.ok(Number(await box.locator(PRICE).inputValue()) > 0, "the chain's mid is in Price");
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      assert.equal(sends(app).length, 2, "only the two Trades sent anything");
      assert.equal(await overflowsSideways(page), false);
      noPageErrors(app);
    });
  }, { timeout: 420_000 });
}

// 2026-12-07, his words: "I want to trade even it's pending". His earlier Entry is still waiting for its limit
// (nothing bought): the box says the new Entry replaces it (an info line, not red), Trade stays enabled and sends
// one request. Holding a trade on that ticker and side is still refused: red text, Trade greyed out.
for (const [name, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${name}: a pending Entry is replaced by Trade; a held trade still greys Trade out`, async () => {
    const state = {
      entry: { ...READY, pending: { limit: 1.96, qty: 1, contract: "AAPL  261205C00230000" } },
      webull: { mode: "margin", accounts: ["Margin"], error: null },
    };
    await withApp(options(state, viewport ? { viewport } : {}), async (app) => {
      const { page } = app;
      const chart = await chartCard(page, "AAPL");
      await entryPoint(page, chart);
      await page.clock.setFixedTime(WEDNESDAY_10AM_ET);

      let box = await tapEntry(page, chart);
      await readDone(box);
      const line = box.locator('[data-testid="chart-entry-pending"]');
      assert.equal((await line.innerText()).trim(), "Replaces your pending entry at $1.96 (1).");
      assert.equal(await line.evaluate((el) => el.classList.contains("is-error")), false, "an info line, not red");
      assert.equal(await box.locator("p.is-error").count(), 0);
      const go = box.locator(".chart-entry-trade-go");
      assert.equal((await go.innerText()).trim(), "Trade");
      assert.equal(await go.isDisabled(), false);
      const shown = await box.boundingBox();
      const area = await chart.locator(".oi-finder-candle-chart").first().boundingBox();
      assert.ok(shown.y >= area.y - 1 && shown.y + shown.height <= area.y + area.height + 1,
        `the box with its extra line stays inside the chart: ${JSON.stringify(shown)} ${JSON.stringify(area)}`);
      await box.locator(PRICE).fill("2.75");
      await box.locator(QTY).fill("1");
      await go.click();
      await box.locator("p", { hasText: "sent." }).waitFor({ state: "visible", timeout: 10_000 });
      assert.equal(sends(app).length, 1, "Trade sent exactly one request");
      const body = JSON.parse(sends(app)[0].body || "{}");
      assert.equal(body.price, 2.75);
      assert.equal(body.qty, 1);
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // Holding a trade: red text, Trade greyed out, no pending line, nothing sent.
      state.entry = { ...READY, busy: true, pending: null,
        busyText: "Already holding AAPL Call in the Ticker trader: stop it first." };
      box = await tapEntry(page, chart);
      await readDone(box);
      assert.equal(await box.locator(".chart-entry-trade-go").isDisabled(), true);
      assert.equal((await box.locator("p.is-error").innerText()).trim(),
        "Already holding AAPL Call in the Ticker trader: stop it first.");
      assert.equal(await box.locator('[data-testid="chart-entry-pending"]').count(), 0);
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      assert.equal(sends(app).length, 1, "only the one Trade sent anything");
      assert.equal(await overflowsSideways(page), false);
      noPageErrors(app);
    });
  }, { timeout: 420_000 });
}

// 2026-12-07 bridge, his words: "I want to trade even it's pending" / "Still I see fix it". Until the next PC restart
// the worker is the OLD code: its entry read says busy for a run that only waits for its buy, and it refuses a new
// Entry. The box reads the Ticker trader list, sees the run only waiting, says Trade replaces it and keeps Trade
// on. Trade then sends the run's Stop (the Ticker trader Stop button's request), waits for the run to settle and
// only then sends the Entry; if the old buy filled first, nothing new is sent. The NEW worker answers 409
// "Cancelling your pending ..." while Webull cancels: the box sends the same Entry again until it is taken.
const RUNS = "/api/momx-scanner/ticker-trader";
const STOP = `POST ${RUNS}/stop`;
const OLD_BUSY = { ...READY, busy: true, busyText: "Already in the Ticker trader, stop it first." };
const WAITING = { id: "AAPL-CALL", ticker: "AAPL", side: "CALL", status: "waiting", open: null, stopping: false,
  chart: { limit: 0.15, qty: 2, contract: "AAPL  261205C00230000", follow: true, entryId: "e1" } };
const CANCELLING = "Cancelling your pending $0.15 buy at Webull first, so it cannot fill twice. "
  + "Tap Trade again in a few seconds. If it fills first, it is kept and followed.";

function bridgeOptions(state, extra = {}) {
  const plan = { AAPL: { side: "CALL", both: false, contracts: 1, entrySpot: 0, show: "roi", createdAt: Date.now() - 60_000 } };
  return chartAppOptions({
    ...extra,
    storage: { [PLAN_KEY]: JSON.stringify(plan) },
    fakeReads: {
      [`GET ${ENTRY}`]: async () => {
        // entryDelayMs: the read is slow (the phone over the tunnel, 2-4 s); entryStatus: the read fails.
        if (state.entryDelayMs) await new Promise((resolve) => setTimeout(resolve, state.entryDelayMs));
        return state.entryStatus ? { status: state.entryStatus, json: { ok: false, error: "Bad Gateway" } } : { json: state.entry };
      },
      [`GET ${RUNS}`]: () => {
        // After the Stop: the run stays "stopping" for one read, then settles the way the fixture says.
        if (state.run.stopping && (state.stoppingReads += 1) >= 2) {
          state.run = state.settle === "filled"
            ? { ...state.run, status: "open", stopping: true, open: { held: 2, entry: 0.15, mode: "chart" } }
            : { ...state.run, status: "stopped", stopping: false };
        }
        return { json: { runs: [state.run], account: {} } };
      },
    },
    fakeWrites: {
      [STOP]: () => { state.run = { ...state.run, stopping: true }; state.stoppingReads = 0; return { json: { ok: true, run: state.run } }; },
      [SEND]: async () => {
        // sendDelayMs: the Entry request stays on its way that long (Cancel pressed meanwhile).
        if (state.sendDelayMs) await new Promise((resolve) => setTimeout(resolve, state.sendDelayMs));
        return state.entryReplies.length ? state.entryReplies.shift()
          : { json: { ok: true, run: { id: "AAPL-CALL", status: "waiting" }, account: {}, webull: state.webull } };
      },
    },
  });
}

const posts = (app, key) => app.writes.filter((write) => `${write.method} ${write.path}` === key);

for (const [name, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${name}: a pending Entry is replaced on the old worker (Stop, wait, send) and on the new one (retry)`, async () => {
    const state = { entry: OLD_BUSY, run: { ...WAITING }, settle: "stopped", stoppingReads: 0, entryReplies: [],
      webull: { mode: "margin", accounts: [{ account: "margin", orderId: "o2" }], error: "" } };
    await withApp(bridgeOptions(state, viewport ? { viewport } : {}), async (app) => {
      const { page } = app;
      const chart = await chartCard(page, "AAPL");
      await entryPoint(page, chart);
      await page.clock.setFixedTime(WEDNESDAY_10AM_ET);

      // Old worker, the run only waits: the info line, no red text, Trade on.
      let box = await tapEntry(page, chart);
      await readDone(box);
      const line = box.locator('[data-testid="chart-entry-pending"]');
      await line.waitFor({ state: "visible", timeout: 10_000 });
      assert.equal((await line.innerText()).trim(), "Replaces your pending entry at $0.15 (2).");
      assert.equal(await box.locator("p.is-error").count(), 0, "no red busy text for a pending run");
      let go = box.locator(".chart-entry-trade-go");
      assert.equal(await go.isDisabled(), false);
      await box.locator(PRICE).fill("0.20");
      await box.locator(QTY).fill("1");
      await go.click();
      await box.locator('[data-testid="chart-entry-replacing"]', { hasText: "Cancelling your pending $0.15 buy" })
        .waitFor({ state: "visible", timeout: 10_000 });
      assert.equal((await go.innerText()).trim(), "Replacing…");
      assert.equal(await go.isDisabled(), true, "no second tap while it replaces");
      await box.locator("p", { hasText: "sent." }).waitFor({ state: "visible", timeout: 20_000 });
      assert.equal(posts(app, STOP).length, 1, "one Stop for the pending run");
      assert.equal(JSON.parse(posts(app, STOP)[0].body).id, "AAPL-CALL");
      assert.equal(sends(app).length, 1, "one Entry, after the run stopped");
      assert.ok(app.writes.indexOf(posts(app, STOP)[0]) < app.writes.indexOf(sends(app)[0]), "the Stop went first");
      const body = JSON.parse(sends(app)[0].body || "{}");
      assert.equal(body.price, 0.2);
      assert.equal(body.qty, 1);
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // Old worker, the old buy fills while it is cancelled: nothing new is sent, and he is told.
      state.run = { ...WAITING };
      state.settle = "filled";
      box = await tapEntry(page, chart);
      await readDone(box);
      await box.locator('[data-testid="chart-entry-pending"]').waitFor({ state: "visible", timeout: 10_000 });
      go = box.locator(".chart-entry-trade-go");
      await go.click();
      const problem = box.locator('[data-testid="chart-entry-problem"]');
      await problem.waitFor({ state: "visible", timeout: 20_000 });
      assert.match((await problem.innerText()).trim(), /^Your \$0\.15 buy filled before it could be cancelled.*Nothing new sent\./);
      assert.equal(await go.isDisabled(), true, "holding now: Trade stays off");
      assert.equal(posts(app, STOP).length, 2);
      assert.equal(sends(app).length, 1, "no Entry after the old buy filled");
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // Holding on the old worker: still red and off, and no Stop is ever sent from the box.
      state.run = { ...WAITING, status: "open", open: { held: 2, entry: 0.15, mode: "chart" } };
      box = await tapEntry(page, chart);
      await readDone(box);
      assert.equal(await box.locator(".chart-entry-trade-go").isDisabled(), true);
      assert.match(await box.locator("p.is-error").innerText(), /Already in the Ticker trader, stop it first/);
      assert.equal(await box.locator('[data-testid="chart-entry-pending"]').count(), 0);
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // New worker: 409 "Cancelling your pending ..." then taken: one tap, two Entry requests, no Stop.
      state.entry = { ...READY, pending: { limit: 0.15, qty: 2, contract: "AAPL  261205C00230000" } };
      state.entryReplies = [{ status: 409, json: { ok: false, error: CANCELLING } }];
      box = await tapEntry(page, chart);
      await readDone(box);
      assert.equal((await box.locator('[data-testid="chart-entry-pending"]').innerText()).trim(),
        "Replaces your pending entry at $0.15 (2).");
      go = box.locator(".chart-entry-trade-go");
      await go.click();
      const waiting = box.locator('[data-testid="chart-entry-replacing"]', { hasText: "Sending yours as soon as Webull confirms" });
      await waiting.waitFor({ state: "visible", timeout: 10_000 });
      assert.ok(!(await waiting.innerText()).includes("Tap Trade again"), "the box retries on its own");
      await box.locator("p", { hasText: "sent." }).waitFor({ state: "visible", timeout: 20_000 });
      assert.equal(sends(app).length, 3, "two Entry requests for this tap (1 before + 2)");
      assert.equal(sends(app)[1].body, sends(app)[2].body, "the same Entry sent again");
      assert.equal(posts(app, STOP).length, 2, "no Stop from the box on the new worker");
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // New worker, Cancel while it waits: no further request.
      state.entryReplies = [{ status: 409, json: { ok: false, error: CANCELLING } },
        { status: 409, json: { ok: false, error: CANCELLING } }];
      box = await tapEntry(page, chart);
      await readDone(box);
      await box.locator(".chart-entry-trade-go").click();
      await box.locator('[data-testid="chart-entry-replacing"]').waitFor({ state: "visible", timeout: 10_000 });
      const before = sends(app).length;
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });
      await page.waitForTimeout(3_000);
      assert.equal(sends(app).length, before, "Cancel stopped the retries");

      // Review fix: new worker, Cancel while the Entry is on its way and the server takes it: the box waits for
      // the answer and shows the order as sent (never closes silently over a live order).
      state.entryReplies = [];
      state.sendDelayMs = 2_000;
      box = await tapEntry(page, chart);
      await readDone(box);
      await box.locator(".chart-entry-trade-go").click();
      await page.waitForTimeout(300);
      await box.locator(".chart-entry-trade-close").click();
      await box.locator('[data-testid="chart-entry-replacing"]', { hasText: "Waiting for the answer to the request already sent" })
        .waitFor({ state: "visible", timeout: 5_000 });
      await box.locator("p", { hasText: "sent." }).waitFor({ state: "visible", timeout: 10_000 });
      state.sendDelayMs = 0;
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // Review fix: new worker, busy because Webull already bought while the run still says "waiting": a hold.
      // Red text, Trade off, no pending line and never a Stop from the box.
      const stopsBefore = posts(app, STOP).length;
      state.entry = { ...READY, busy: true, pending: null, busyText: "Already holding AAPL Call in the Ticker trader: stop it first." };
      state.run = { ...WAITING };
      box = await tapEntry(page, chart);
      await readDone(box);
      assert.equal(await box.locator(".chart-entry-trade-go").isDisabled(), true);
      assert.match(await box.locator("p.is-error").innerText(), /Already holding AAPL Call/);
      assert.equal(await box.locator('[data-testid="chart-entry-pending"]').count(), 0);
      assert.equal(posts(app, STOP).length, stopsBefore);
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // Review fix: old worker, its Stop already on its way (Ticker trader page) and the buy fills: Trade says the
      // Stop sells it, not "you hold it now", and sends nothing.
      state.entry = OLD_BUSY;
      state.run = { ...WAITING, stopping: true };
      state.stoppingReads = 0;
      state.settle = "filled";
      const sendsBefore = sends(app).length;
      box = await tapEntry(page, chart);
      await readDone(box);
      await box.locator('[data-testid="chart-entry-pending"]').waitFor({ state: "visible", timeout: 10_000 });
      await box.locator(".chart-entry-trade-go").click();
      const sold = box.locator('[data-testid="chart-entry-problem"]');
      await sold.waitFor({ state: "visible", timeout: 20_000 });
      assert.match((await sold.innerText()).trim(), /the Stop sent for it sells it/);
      assert.equal(posts(app, STOP).length, stopsBefore, "no second Stop");
      assert.equal(sends(app).length, sendsBefore, "nothing new sent");
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      assert.equal(await overflowsSideways(page), false);
      noPageErrors(app);
    });
  }, { timeout: 420_000 });
}

// 2026-12-07 ABNB ("See the error it's not fixed it yet"): Trade tapped while the box still read the Ticker trader
// went out blind and the running worker refused it "Already in the Ticker trader, stop it first."
for (const [name, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${name}: Trade waits for a slow read; a busy refusal of a waiting run still replaces it`, async () => {
    const state = { entry: OLD_BUSY, run: { ...WAITING }, settle: "stopped", stoppingReads: 0, entryReplies: [],
      entryDelayMs: 3_000, webull: { mode: "margin", accounts: [{ account: "margin", orderId: "o3" }], error: "" } };
    await withApp(bridgeOptions(state, viewport ? { viewport } : {}), async (app) => {
      const { page } = app;
      const chart = await chartCard(page, "AAPL");
      await entryPoint(page, chart);
      await page.clock.setFixedTime(WEDNESDAY_10AM_ET);

      // Slow read: Trade says Checking… and is off until the box knows the run only waits.
      let box = await tapEntry(page, chart);
      let go = box.locator(".chart-entry-trade-go");
      assert.equal((await go.innerText()).trim(), "Checking…");
      assert.equal(await go.isDisabled(), true, "no blind Trade while reading");
      await box.locator('[data-testid="chart-entry-pending"]').waitFor({ state: "visible", timeout: 15_000 });
      assert.equal((await go.innerText()).trim(), "Trade");
      assert.equal(await go.isDisabled(), false);
      assert.equal(sends(app).length, 0);
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // The read fails, the running worker refuses the Entry as busy: the fresh list shows the run only waits, so
      // the box stops it, waits and sends the Entry again. One tap, one Stop, two Entry requests.
      state.entryDelayMs = 0;
      state.entryStatus = 502;
      state.entryReplies = [{ status: 409, json: { ok: false, error: "Already in the Ticker trader, stop it first." } }];
      box = await tapEntry(page, chart);
      go = box.locator(".chart-entry-trade-go");
      await go.waitFor({ state: "visible" });
      await page.waitForFunction((el) => el && !el.disabled && el.textContent.trim() === "Trade", await go.elementHandle(), { timeout: 15_000 });
      await go.click();
      await box.locator("p", { hasText: "sent." }).waitFor({ state: "visible", timeout: 25_000 });
      assert.equal(posts(app, STOP).length, 1, "one Stop for the waiting run");
      assert.equal(sends(app).length, 2, "refused once, then sent after the run stopped");
      assert.equal(sends(app)[0].body, sends(app)[1].body);
      assert.ok(app.writes.indexOf(posts(app, STOP)[0]) < app.writes.indexOf(sends(app)[1]), "the Stop went before the resend");
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // Same refusal for a HELD run: no Stop, the refusal is shown.
      state.run = { ...WAITING, status: "open", open: { held: 2, entry: 0.15, mode: "chart" } };
      state.entryReplies = [{ status: 409, json: { ok: false, error: "Already in the Ticker trader, stop it first." } }];
      box = await tapEntry(page, chart);
      go = box.locator(".chart-entry-trade-go");
      await page.waitForFunction((el) => el && !el.disabled && el.textContent.trim() === "Trade", await go.elementHandle(), { timeout: 15_000 });
      await go.click();
      const problem = box.locator('[data-testid="chart-entry-problem"]');
      await problem.waitFor({ state: "visible", timeout: 15_000 });
      assert.match(await problem.innerText(), /Already in the Ticker trader, stop it first/);
      assert.equal(posts(app, STOP).length, 1, "never a Stop on a held run");
      assert.equal(sends(app).length, 3);
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      assert.equal(await overflowsSideways(page), false);
      noPageErrors(app);
    });
  }, { timeout: 300_000 });
}
