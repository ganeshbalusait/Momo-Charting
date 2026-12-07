// Drag the chart's Stop line (2026-12-06), end to end in the real app.
//
// Ganesh: "I want SL i can move below or above in chart, like HOLD the SL to move above or below also. and then it
// will update in Webull and other bot also." On the AAPL chart with ROI on, pressing the Stop label and dragging
// moves the Stop line (the chart does not pan, the phone's price-alert hold does not fire); on release the stop is
// saved in the ROI plan ("your stop") and, when the Ticker trader has a running chart trade for AAPL Call, ONE
// move-stop request carries the new stop (answered by the harness: nothing is traded, nothing reaches Webull).
// No running trade: no request. The worker not restarted yet (404 unknown action): the chart says so.
import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { chartAppOptions, chartCard, noPageErrors } from "./charts-studies-helpers.mjs";

const LINES = '[data-testid="chart-project-roi-lines"]';
const NOTE = '[data-testid="chart-stop-note"]';
const LIST = "/api/momx-scanner/ticker-trader";
const MOVE = "/api/momx-scanner/ticker-trader/move-stop";
const SEND = `POST ${MOVE}`;
const PLAN_KEY = "agx.chartProjectRoi.v1";
const ALERT_EVENT = "oi-finder-price-alert-draft";
const CARD = 'section.oi-finder-chart-card[data-chart-symbol="AAPL"]';

const RUN = { id: "AAPL-CALL", ticker: "AAPL", side: "CALL", status: "waiting", chart: { entryId: "AAPL-CALL-1765000000", stopStock: 1 } };

function options(state, extra = {}, reads = {}) {
  const plan = { AAPL: { side: "CALL", both: false, contracts: 1, entrySpot: 0, show: "roi", createdAt: Date.now() - 60_000 } };
  return chartAppOptions({
    ...extra,
    storage: { [PLAN_KEY]: JSON.stringify(plan) },
    fakeReads: { [`GET ${LIST}`]: () => ({ json: { runs: state.runs, account: {}, simulated: true } }), ...reads },
    fakeWrites: { [SEND]: (write) => state.move(JSON.parse(write.body || "{}")) },
  });
}

// The committed Stop line from the hidden tag: {price, title}.
async function stopLine(chart) {
  const item = String(await chart.locator(LINES).getAttribute("data-lines") || "").split("|").find((line) => line.startsWith("stop:")) || "";
  const [, price, ...title] = item.split(":");
  return { price: Number(price), title: title.join(":") };
}

async function entryLinePrice(chart) {
  const item = String(await chart.locator(LINES).getAttribute("data-lines") || "").split("|").find((line) => line.startsWith("entry:")) || "";
  return Number(item.split(":")[1]);
}

// Where the Stop label box and the Entry label box are on the page (the chart draws them on a canvas).
async function boxes(page, chart) {
  await page.waitForFunction((sel) => /\d+,\d+,\d+,\d+/.test(document.querySelector(sel)?.dataset.stopBox || "")
    && /\d+,\d+,\d+,\d+/.test(document.querySelector(sel)?.dataset.entryBox || ""), `${CARD} ${LINES}`, { timeout: 120_000 });
  const pane = await chart.locator(".oi-finder-candle-chart canvas").first().boundingBox();
  const at = async (name) => {
    const [x, y, w, h, lineY] = (await chart.locator(LINES).getAttribute(name)).split(",").map(Number);
    return { x: pane.x + x + Math.min(10, w / 2), y: pane.y + y + h / 2, box: { x, y, w, h }, lineY };
  };
  return { pane, stop: await at("data-stop-box"), entry: await at("data-entry-box") };
}

// The boxes once the chart has settled: the Entry line held still for `stillMs`. A chart that has just opened is still
// fitting its price scale (a study stage arriving re-fits it ~0.4-2.5 s after the ROI boxes first appear; seen
// 2026-12-06 moving the Entry line 6 px a second BEFORE the finger touched), so a "before" taken too early measures the
// chart opening, not the drag. The drag itself holds the scale from the press to the release (App.jsx
// holdPriceScaleForStopDrag), which the mid-drag checks below prove.
async function steadyBoxes(page, chart, stillMs = 1_500, timeoutMs = 20_000) {
  const startedAt = Date.now();
  let last = await boxes(page, chart);
  let stillSince = Date.now();
  while (Date.now() - stillSince < stillMs) {
    assert.ok(Date.now() - startedAt < timeoutMs, `the chart settles (Entry line still moving at ${last.entry.lineY})`);
    await page.waitForTimeout(100);
    const now = await boxes(page, chart);
    if (now.entry.lineY !== last.entry.lineY || now.stop.box.y !== last.stop.box.y) stillSince = Date.now();
    last = now;
  }
  return last;
}

const moves = (app) => app.writes.filter((write) => `${write.method} ${write.path}` === SEND);
const listReads = (app) => app.reads.filter((read) => read.method === "GET" && read.path === LIST);

// Desktop: press the Stop label, move up `dy` px (down when negative), release. Mid-drag, the Entry label has not moved (no pan, no
// re-fit) and the drag price is shown; returns the drag price seen mid-drag.
async function mouseDrag(page, chart, dy) {
  const before = await steadyBoxes(page, chart);
  await page.mouse.move(before.stop.x, before.stop.y);
  await page.mouse.down();
  await page.mouse.move(before.stop.x, before.stop.y - dy, { steps: 8 });
  await page.waitForFunction((sel) => Number(document.querySelector(sel)?.dataset.stopDrag || 0) > 0, `${CARD} ${LINES}`, { timeout: 5_000 });
  const mid = await boxes(page, chart);
  // The Entry LINE (not its box: boxes are stacked and a Stop next to Entry nudges the Entry box) stays put.
  assert.ok(Math.abs(mid.entry.lineY - before.entry.lineY) <= 1, `the chart did not pan or re-fit mid-drag (entry line ${before.entry.lineY} -> ${mid.entry.lineY})`);
  assert.ok(dy > 0 ? mid.stop.box.y < before.stop.box.y : mid.stop.box.y > before.stop.box.y,
    `the Stop label follows the mouse (${before.stop.box.y} -> ${mid.stop.box.y}, moved ${-dy} px)`);
  const dragPrice = Number(await chart.locator(LINES).getAttribute("data-stop-drag"));
  await page.mouse.up();
  return dragPrice;
}

async function committedStop(page, chart, oldPrice) {
  await page.waitForFunction(({ sel, old }) => {
    const item = String(document.querySelector(sel)?.dataset.lines || "").split("|").find((line) => line.startsWith("stop:")) || "";
    const price = Number(item.split(":")[1]);
    return price > 0 && Math.abs(price - old) > 0.004 && / {2}your stop/.test(item);
  }, { sel: `${CARD} ${LINES}`, old: oldPrice }, { timeout: 10_000 });
  return stopLine(chart);
}

async function savedPlanStop(page) {
  return page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) || "{}").AAPL?.stop ?? null, PLAN_KEY);
}

e2eTest("desktop: dragging the Stop moves it, saves your stop, and moves a running chart trade's stop once", async () => {
  const state = { runs: [], move: () => ({ json: { ok: true, run: RUN, account: {}, webull: { moved: 1, error: null } } }) };
  await withApp(options(state), async (app) => {
    const { page } = app;
    const chart = await chartCard(page, "AAPL");
    await boxes(page, chart);
    const first = await stopLine(chart);
    const entry = await entryLinePrice(chart);
    assert.ok(first.price > 0 && first.price < entry, `a call stop under the Entry line: ${first.price} < ${entry}`);
    assert.doesNotMatch(first.title, /your stop/);

    // 1) No running trade: the stop moves and is saved; one read of the Ticker trader list, no move-stop request.
    const dragged = await mouseDrag(page, chart, 14);
    let line = await committedStop(page, chart, first.price);
    assert.ok(line.price > first.price && line.price < entry, `moved up toward the Entry line: ${first.price} -> ${line.price}`);
    assert.ok(Math.abs(line.price - dragged) <= 0.02, `the saved stop is where it was dropped (${dragged} vs ${line.price})`);
    assert.match(line.title, /^Stop \d+\.\d\d {2}−\d+% {2}\d+(\.\d+)?C \$\d+\.\d\d {2}your stop$/);
    assert.equal(await savedPlanStop(page), line.price, "the plan keeps his stop");
    await page.waitForTimeout(800);
    assert.equal(listReads(app).length, 1, "the Ticker trader list is read once");
    assert.equal(moves(app).length, 0, "no running trade: nothing is sent");
    assert.equal(await chart.locator(NOTE).count(), 0);

    // 2) A running chart trade for AAPL Call: exactly one move-stop with the new stop, and the line under the plan.
    state.runs = [RUN];
    let previous = line.price;
    await mouseDrag(page, chart, -10);
    line = await committedStop(page, chart, previous);
    assert.ok(line.price < previous, `moved down: ${previous} -> ${line.price}`);
    await chart.locator(NOTE).waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(moves(app).length, 1, "exactly one move-stop request");
    const body = JSON.parse(moves(app)[0].body);
    assert.equal(body.id, "AAPL-CALL");
    assert.equal(body.entryId, RUN.chart.entryId);
    assert.equal(body.stopStock, line.price);
    assert.ok(body.stopValue === null || body.stopValue > 0, `stopValue ${body.stopValue}`);
    assert.equal((await chart.locator(NOTE).innerText()).trim(), `Stop moved to ${line.price.toFixed(2)} in the Ticker trader + Webull practice.`);

    // 3) The worker is not restarted yet: the unknown action's 404 says it needs the restart.
    state.move = () => ({ status: 404, json: { error: "unknown Ticker trader action" } });
    previous = line.price;
    await mouseDrag(page, chart, 8);
    line = await committedStop(page, chart, previous);
    await page.waitForFunction((sel) => /next PC restart/.test(document.querySelector(sel)?.innerText || ""), `${CARD} ${NOTE}`, { timeout: 10_000 });
    assert.equal((await chart.locator(NOTE).innerText()).trim(), "Moving a running stop needs the next PC restart.");
    assert.equal(moves(app).length, 2);

    // A plain click on the Stop (no move) changes nothing and sends nothing.
    const still = await boxes(page, chart);
    await page.mouse.click(still.stop.x, still.stop.y);
    await page.waitForTimeout(600);
    assert.equal((await stopLine(chart)).price, line.price, "a click is not a drag");
    assert.equal(moves(app).length, 2);
    assert.equal(await page.locator('[data-testid="chart-entry-trade"]').count(), 0, "the Stop is not the Entry");

    // 4) 2026-12-07 independent entries: two running chart orders for AAPL Call (NVDA-CALL style slots 1 and 2). One
    // drag moves both: one move-stop each with its own id and entryId, one after another, and one line for both.
    const SECOND = { ...RUN, id: "AAPL-CALL-2", status: "open", open: { mode: "chart" }, chart: { entryId: "AAPL-CALL-2-1765000100", stopStock: 1 } };
    state.runs = [RUN, SECOND];
    state.move = (body) => ({ json: { ok: true, run: body.id === SECOND.id ? SECOND : RUN, account: {}, webull: { moved: 1, error: null } } });
    previous = line.price;
    await mouseDrag(page, chart, -6);
    line = await committedStop(page, chart, previous);
    await page.waitForFunction((sel) => /on all 2 AAPL Call orders/.test(document.querySelector(sel)?.innerText || ""), `${CARD} ${NOTE}`, { timeout: 10_000 });
    assert.equal((await chart.locator(NOTE).innerText()).trim(),
      `Stop moved to ${line.price.toFixed(2)} on all 2 AAPL Call orders in the Ticker trader + Webull practice.`);
    assert.equal(moves(app).length, 4, "two move-stop requests for two orders");
    const both = moves(app).slice(2).map((write) => JSON.parse(write.body));
    assert.deepEqual(both.map((b) => [b.id, b.entryId, b.stopStock]),
      [["AAPL-CALL", RUN.chart.entryId, line.price], ["AAPL-CALL-2", SECOND.chart.entryId, line.price]]);

    // One of them refused: the line says how many moved and why the other did not.
    state.move = (body) => (body.id === SECOND.id
      ? { status: 409, json: { ok: false, error: "A newer Entry is running on AAPL Call." } }
      : { json: { ok: true, run: RUN, account: {}, webull: { moved: 1, error: null } } });
    previous = line.price;
    await mouseDrag(page, chart, 6);
    line = await committedStop(page, chart, previous);
    await page.waitForFunction((sel) => /on 1 of 2 AAPL Call orders/.test(document.querySelector(sel)?.innerText || ""), `${CARD} ${NOTE}`, { timeout: 10_000 });
    assert.equal((await chart.locator(NOTE).innerText()).trim(),
      `Stop moved to ${line.price.toFixed(2)} on 1 of 2 AAPL Call orders. Not moved: A newer Entry is running on AAPL Call.`);
    assert.equal(moves(app).length, 6);
    noPageErrors(app);
  });
}, { timeout: 300_000 });

e2eTest("phone: holding the Stop and dragging it moves it without panning or a price alert; one move-stop", async () => {
  const state = { runs: [RUN], move: () => ({ json: { ok: true, run: RUN, account: {}, webull: { moved: 2, error: null } } }) };
  await withApp(options(state, { viewport: PHONE }), async (app) => {
    const { page } = app;
    const chart = await chartCard(page, "AAPL");
    const before = await steadyBoxes(page, chart);
    const first = await stopLine(chart);
    await page.evaluate((name) => {
      window.__alertDrafts = 0;
      window.addEventListener(name, () => { window.__alertDrafts += 1; });
    }, ALERT_EVENT);
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
    const { x, y } = before.stop;
    await touch("touchStart", x, y);
    await page.waitForTimeout(300);            // the hold
    for (let step = 1; step <= 10; step += 1) {
      await touch("touchMove", x, y - step * 2);
      await page.waitForTimeout(30);
    }
    await page.waitForFunction((sel) => Number(document.querySelector(sel)?.dataset.stopDrag || 0) > 0, `${CARD} ${LINES}`, { timeout: 5_000 });
    const mid = await boxes(page, chart);
    assert.ok(Math.abs(mid.entry.lineY - before.entry.lineY) <= 1, `no pan mid-drag (entry line ${before.entry.lineY} -> ${mid.entry.lineY})`);
    // Past the 550 ms price-alert hold while still pressed: no alert.
    await page.waitForTimeout(500);
    await touch("touchEnd", x, y - 20);
    const line = await committedStop(page, chart, first.price);
    assert.ok(line.price > first.price, `moved up: ${first.price} -> ${line.price}`);
    assert.equal(await savedPlanStop(page), line.price);
    await chart.locator(NOTE).waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(moves(app).length, 1, "exactly one move-stop request");
    assert.equal(JSON.parse(moves(app)[0].body).stopStock, line.price);
    assert.equal((await chart.locator(NOTE).innerText()).trim(), `Stop moved to ${line.price.toFixed(2)} in the Ticker trader + Webull practice.`);
    assert.equal(await page.evaluate(() => window.__alertDrafts), 0, "the price-alert hold never fired");
    // The line under the plan is not clipped on a phone.
    const note = await chart.locator(NOTE).boundingBox();
    const area = await chart.locator(".oi-finder-candle-chart").first().boundingBox();
    assert.ok(note.x >= area.x - 1 && note.x + note.width <= area.x + area.width + 1 && note.x + note.width <= PHONE.width,
      `the note fits: ${JSON.stringify(note)} in ${JSON.stringify(area)}`);
    assert.equal(await overflowsSideways(page), false);
    noPageErrors(app);
  });
}, { timeout: 300_000 });

// Review 2026-12-06: a finger held on the Stop and lifted without moving up or down is not a drag. Nothing is saved
// (no "your stop", the plan keeps no stop), the Ticker trader is not read and no move-stop is sent.
e2eTest("phone: holding the Stop and lifting without a move saves nothing and sends nothing", async () => {
  const state = { runs: [RUN], move: () => ({ json: { ok: true, run: RUN, account: {}, webull: { moved: 1, error: null } } }) };
  await withApp(options(state, { viewport: PHONE }), async (app) => {
    const { page } = app;
    const chart = await chartCard(page, "AAPL");
    const before = await boxes(page, chart);
    const first = await stopLine(chart);
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
    const { x, y } = before.stop;
    await touch("touchStart", x, y);
    await page.waitForTimeout(400);            // past the 200 ms hold that arms the drag, short of the price alert
    await touch("touchEnd", x, y);
    // A sideways swipe on the Stop is not a stop move either.
    await touch("touchStart", x, y);
    for (let step = 1; step <= 6; step += 1) {
      await touch("touchMove", x + step * 4, y);
      await page.waitForTimeout(30);
    }
    await touch("touchEnd", x + 24, y);
    await page.waitForTimeout(1_000);
    const line = await stopLine(chart);
    assert.equal(line.price, first.price, "the stop did not move");
    assert.doesNotMatch(line.title, /your stop/, "nothing was saved as his stop");
    assert.equal(await savedPlanStop(page), null, "the plan keeps no stop");
    assert.equal(String(await chart.locator(LINES).getAttribute("data-stop-drag") || ""), "", "no drag left showing");
    assert.equal(listReads(app).length, 0, "the Ticker trader is not read");
    assert.equal(moves(app).length, 0, "no move-stop is sent");
    assert.equal(await chart.locator(NOTE).count(), 0);
    noPageErrors(app);
  });
}, { timeout: 300_000 });

// Review 2026-12-06: with the Stop dragged up against the Entry line, a click on the Entry label still opens the
// Entry box; the Stop line running under it does not take the press.
const ENTRY = "/api/momx-scanner/ticker-trader/entry";
const ENTRY_READY = { ok: true, bid: 1.05, ask: 1.15, mid: 1.1, quoteAt: "2026-12-02T10:00:00-05:00", live: true, defaultQty: 3,
  busy: false, busyText: "", windowOpen: true, mode: "margin", destination: "Ticker trader + Webull Margin" };
e2eTest("desktop: with the Stop dragged next to Entry, a click on Entry still opens the Entry box", async () => {
  const state = { runs: [], move: () => ({ json: { ok: true, run: RUN, account: {}, webull: { moved: 0, error: null } } }) };
  await withApp(options(state, {}, { [`GET ${ENTRY}`]: () => ({ json: ENTRY_READY }) }), async (app) => {
    const { page } = app;
    const chart = await chartCard(page, "AAPL");
    const before = await boxes(page, chart);
    const first = await stopLine(chart);
    const entry = await entryLinePrice(chart);
    // Far past the Entry line: the stop stops a cent under it.
    await mouseDrag(page, chart, Math.round(before.stop.box.y - before.entry.box.y) + 60);
    const line = await committedStop(page, chart, first.price);
    assert.ok(entry - line.price <= 0.011, `the stop sits against the Entry line: ${line.price} vs ${entry}`);
    let opened = false;
    for (let attempt = 0; attempt < 3 && !opened; attempt += 1) {
      const at = await boxes(page, chart);
      await page.mouse.click(at.entry.x, at.entry.y);
      try { await chart.locator('[data-testid="chart-entry-trade"]').waitFor({ state: "visible", timeout: 3_000 }); opened = true; } catch { /* moved: look again */ }
    }
    assert.ok(opened, "the Entry click opened the Entry box");
    assert.equal((await stopLine(chart)).price, line.price, "the Entry click did not move the stop");
    assert.equal(String(await chart.locator(LINES).getAttribute("data-stop-drag") || ""), "", "the Entry click was not a stop drag");
    noPageErrors(app);
  });
}, { timeout: 300_000 });
