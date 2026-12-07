// Drag a chart target (2026-12-07), end to end in the real app.
//
// Ganesh: "Target also I want move up and down like SL." On the AAPL chart with ROI on, pressing a target label (T1)
// and dragging moves that target line only (the chart does not pan, the phone's price-alert hold does not fire); on
// release it is saved in the ROI plan as "your target" (plan.target + plan.targetKey) and every other target stays
// where it was. When the Ticker trader has a running chart trade for AAPL Call, ONE move-target request carries the
// new target (answered by the harness: nothing is traded, nothing reaches Webull). The card's "↺ auto" puts the auto
// targets back and sends targetStock null. The Stop drag keeps working.
import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { chartAppOptions, chartCard, noPageErrors } from "./charts-studies-helpers.mjs";

const LINES = '[data-testid="chart-project-roi-lines"]';
const NOTE = '[data-testid="chart-stop-note"]';
const LIST = "/api/momx-scanner/ticker-trader";
const MOVE = "/api/momx-scanner/ticker-trader/move-target";
const MOVE_STOP = "/api/momx-scanner/ticker-trader/move-stop";
const SEND = `POST ${MOVE}`;
const SEND_STOP = `POST ${MOVE_STOP}`;
const PLAN_KEY = "agx.chartProjectRoi.v1";
const ALERT_EVENT = "oi-finder-price-alert-draft";
const CARD = 'section.oi-finder-chart-card[data-chart-symbol="AAPL"]';

const RUN = { id: "AAPL-CALL", ticker: "AAPL", side: "CALL", status: "waiting", chart: { entryId: "AAPL-CALL-1765000000", stopStock: 1 } };

function options(state, extra = {}) {
  const plan = { AAPL: { side: "CALL", both: false, contracts: 1, entrySpot: 0, show: "roi", createdAt: Date.now() - 60_000 } };
  return chartAppOptions({
    ...extra,
    storage: { [PLAN_KEY]: JSON.stringify(plan) },
    fakeReads: { [`GET ${LIST}`]: () => ({ json: { runs: state.runs, account: {}, simulated: true } }) },
    fakeWrites: {
      [SEND]: (write) => state.move(JSON.parse(write.body || "{}")),
      [SEND_STOP]: () => ({ json: { ok: true, run: RUN, account: {}, webull: { moved: 0, error: null } } }),
    },
  });
}

// Every committed plan line from the hidden tag: [{key, price, title}].
async function planLines(chart) {
  return String(await chart.locator(LINES).getAttribute("data-lines") || "").split("|").filter(Boolean).map((item) => {
    const [key, price, ...title] = item.split(":");
    return { key, price: Number(price), title: title.join(":") };
  });
}

const isTarget = (line) => line.key !== "entry" && line.key !== "stop";

// The target boxes ("t1=x,y,w,h|...") and the Entry box, on the page (the chart draws them on a canvas). `key`: the
// target to grab; by default the one nearest the Entry line (T1).
async function boxes(page, chart, key = null) {
  await page.waitForFunction((sel) => /=\d+,\d+,\d+,\d+/.test(document.querySelector(sel)?.dataset.targetBoxes || "")
    && /\d+,\d+,\d+,\d+/.test(document.querySelector(sel)?.dataset.entryBox || ""), `${CARD} ${LINES}`, { timeout: 120_000 });
  const pane = await chart.locator(".oi-finder-candle-chart canvas").first().boundingBox();
  const place = (x, y, w, h) => ({ x: pane.x + x + Math.min(10, w / 2), y: pane.y + y + h / 2, box: { x, y, w, h } });
  const targets = Object.fromEntries(String(await chart.locator(LINES).getAttribute("data-target-boxes") || "").split("|").filter(Boolean)
    .map((item) => {
      const [name, numbers] = item.split("=");
      const [x, y, w, h] = numbers.split(",").map(Number);
      return [name, place(x, y, w, h)];
    }));
  const [ex, ey, ew, eh, lineY] = (await chart.locator(LINES).getAttribute("data-entry-box")).split(",").map(Number);
  const lines = await planLines(chart);
  const t1 = lines.find((line) => /^T1 /.test(line.title))?.key;
  const grab = key || t1;
  return { pane, targets, grab, target: targets[grab], entry: { ...place(ex, ey, ew, eh), lineY } };
}

// The boxes once the chart has settled: the Entry line held still for `stillMs` (see chart-stop-drag.e2e).
async function steadyBoxes(page, chart, key = null, stillMs = 1_500, timeoutMs = 20_000) {
  const startedAt = Date.now();
  let last = await boxes(page, chart, key);
  let stillSince = Date.now();
  while (Date.now() - stillSince < stillMs) {
    assert.ok(Date.now() - startedAt < timeoutMs, `the chart settles (Entry line still moving at ${last.entry.lineY})`);
    await page.waitForTimeout(100);
    const now = await boxes(page, chart, key);
    if (now.entry.lineY !== last.entry.lineY || now.target?.box.y !== last.target?.box.y) stillSince = Date.now();
    last = now;
  }
  return last;
}

const moves = (app) => app.writes.filter((write) => `${write.method} ${write.path}` === SEND);
const stopMoves = (app) => app.writes.filter((write) => `${write.method} ${write.path}` === SEND_STOP);
const listReads = (app) => app.reads.filter((read) => read.method === "GET" && read.path === LIST);

// Desktop: press a target label, move up `dy` px (down when negative), release. Mid-drag the Entry line has not moved
// (no pan, no re-fit) and the drag price is shown; returns {key, dragPrice}.
async function mouseDrag(page, chart, dy, key = null) {
  const before = await steadyBoxes(page, chart, key);
  assert.ok(before.target, `a ${before.grab} box to grab`);
  await page.mouse.move(before.target.x, before.target.y);
  await page.mouse.down();
  await page.mouse.move(before.target.x, before.target.y - dy, { steps: 8 });
  await page.waitForFunction((sel) => Number(document.querySelector(sel)?.dataset.targetDrag || 0) > 0, `${CARD} ${LINES}`, { timeout: 5_000 });
  const mid = await boxes(page, chart, before.grab);
  assert.ok(Math.abs(mid.entry.lineY - before.entry.lineY) <= 1, `the chart did not pan or re-fit mid-drag (entry line ${before.entry.lineY} -> ${mid.entry.lineY})`);
  assert.equal(String(await chart.locator(LINES).getAttribute("data-target-drag-key")), before.grab, "the pressed target is the one dragged");
  const dragPrice = Number(await chart.locator(LINES).getAttribute("data-target-drag"));
  await page.mouse.up();
  return { key: before.grab, dragPrice };
}

// "your target" committed somewhere other than `oldPrice`.
async function committedTarget(page, chart, oldPrice) {
  await page.waitForFunction(({ sel, old }) => {
    const item = String(document.querySelector(sel)?.dataset.lines || "").split("|").find((line) => line.startsWith("mine:")) || "";
    const price = Number(item.split(":")[1]);
    return price > 0 && Math.abs(price - old) > 0.004 && / {2}your target$/.test(item);
  }, { sel: `${CARD} ${LINES}`, old: oldPrice }, { timeout: 10_000 });
  return (await planLines(chart)).find((line) => line.key === "mine");
}

async function savedPlan(page) {
  return page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) || "{}").AAPL || {}, PLAN_KEY);
}

e2eTest("desktop: dragging a target moves only it, saves your target, and moves a running chart trade's target once", async () => {
  const state = { runs: [], move: () => ({ json: { ok: true, run: RUN, account: {}, webull: { moved: 1, error: null } } }) };
  await withApp(options(state), async (app) => {
    const { page } = app;
    const chart = await chartCard(page, "AAPL");
    await boxes(page, chart);
    const first = await planLines(chart);
    const entry = first.find((line) => line.key === "entry").price;
    const targets = first.filter(isTarget);
    assert.ok(targets.length >= 2 && targets.every((line) => line.price > entry), `call targets over the Entry line: ${JSON.stringify(targets)}`);
    assert.ok(!targets.some((line) => /your target/.test(line.title)));

    // 1) No running trade: T1 moves up and is saved; the other targets stay; one read of the list, no move-target.
    const t1 = targets.find((line) => /^T1 /.test(line.title));
    const { key, dragPrice } = await mouseDrag(page, chart, 12);
    assert.equal(key, t1.key);
    let mine = await committedTarget(page, chart, t1.price);
    assert.ok(mine.price > t1.price, `moved up: ${t1.price} -> ${mine.price}`);
    assert.ok(Math.abs(mine.price - dragPrice) <= 0.02, `saved where it was dropped (${dragPrice} vs ${mine.price})`);
    assert.match(mine.title, /^T\d \d+\.\d\d {2}[+−]\d+% {2}\d+(\.\d+)?C \$\d+\.\d\d {2}your target$/);
    const after = (await planLines(chart)).filter(isTarget);
    assert.deepEqual(after.filter((line) => line.key !== "mine").map((line) => [line.key, line.price]).sort(),
      targets.filter((line) => line.key !== t1.key).map((line) => [line.key, line.price]).sort(), "the other targets did not move");
    const plan = await savedPlan(page);
    assert.equal(plan.target, mine.price, "the plan keeps his target");
    assert.equal(plan.targetKey, t1.key, "and which line it replaced");
    await page.waitForTimeout(800);
    assert.equal(listReads(app).length, 1, "the Ticker trader list is read once");
    assert.equal(moves(app).length, 0, "no running trade: nothing is sent");

    // 2) A running chart trade for AAPL Call: dragging "your target" again sends exactly one move-target.
    state.runs = [RUN];
    const previous = mine.price;
    await mouseDrag(page, chart, -6, "mine");
    mine = await committedTarget(page, chart, previous);
    assert.equal((await savedPlan(page)).targetKey, t1.key, "dragging your target again keeps the key it replaced");
    await chart.locator(NOTE).waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(moves(app).length, 1, "exactly one move-target request");
    const body = JSON.parse(moves(app)[0].body);
    assert.deepEqual(body, { id: "AAPL-CALL", entryId: RUN.chart.entryId, targetStock: mine.price });
    assert.equal((await chart.locator(NOTE).innerText()).trim(), `Target moved to ${mine.price.toFixed(2)} in the Ticker trader + Webull practice.`);

    // 3) The Stop drag still works next to it, and leaves his target alone.
    const stop = (await planLines(chart)).find((line) => line.key === "stop");
    const [sx, sy, sw, sh] = (await chart.locator(LINES).getAttribute("data-stop-box")).split(",").map(Number);
    const pane = await chart.locator(".oi-finder-candle-chart canvas").first().boundingBox();
    await page.mouse.move(pane.x + sx + Math.min(10, sw / 2), pane.y + sy + sh / 2);
    await page.mouse.down();
    await page.mouse.move(pane.x + sx + Math.min(10, sw / 2), pane.y + sy + sh / 2 - 10, { steps: 8 });
    await page.mouse.up();
    await page.waitForFunction(({ sel, old }) => {
      const item = String(document.querySelector(sel)?.dataset.lines || "").split("|").find((line) => line.startsWith("stop:")) || "";
      return / {2}your stop/.test(item) && Math.abs(Number(item.split(":")[1]) - old) > 0.004;
    }, { sel: `${CARD} ${LINES}`, old: stop.price }, { timeout: 10_000 });
    assert.equal((await planLines(chart)).find((line) => line.key === "mine")?.price, mine.price, "the stop drag did not move his target");
    await page.waitForTimeout(800);
    assert.equal(stopMoves(app).length, 1, "the stop drag sent its own move-stop");
    assert.equal(moves(app).length, 1, "and no move-target");

    // 4) "↺ auto" on the card: the auto targets are back, and the running trade's target is removed (targetStock null).
    await chart.locator('button[aria-label="ROI call side"]').click();
    await chart.locator('[data-testid="chart-roi-target-auto"]').click();
    await page.waitForFunction((sel) => !/(^|\|)mine:/.test(document.querySelector(sel)?.dataset.lines || ""), `${CARD} ${LINES}`, { timeout: 10_000 });
    assert.deepEqual((await planLines(chart)).filter(isTarget).map((line) => [line.key, line.price]).sort(),
      targets.map((line) => [line.key, line.price]).sort(), "the auto targets are back");
    const reset = await savedPlan(page);
    assert.equal(reset.target ?? null, null);
    assert.equal(reset.targetKey ?? null, null);
    await page.waitForFunction((sel) => /Target removed/.test(document.querySelector(sel)?.innerText || ""), `${CARD} ${NOTE}`, { timeout: 10_000 });
    assert.equal(moves(app).length, 2);
    assert.equal(JSON.parse(moves(app)[1].body).targetStock, null);
    assert.equal((await chart.locator(NOTE).innerText()).trim(), "Target removed in the Ticker trader + Webull practice.");

    // A plain click on a target (no move) changes nothing and sends nothing.
    const still = await boxes(page, chart);
    const before = await planLines(chart);
    await page.mouse.click(still.target.x, still.target.y);
    await page.waitForTimeout(600);
    assert.deepEqual(await planLines(chart), before, "a click is not a drag");
    assert.equal(moves(app).length, 2);
    assert.equal(await page.locator('[data-testid="chart-entry-trade"]').count(), 0, "a target is not the Entry");

    // 5) 2026-12-07 independent entries: two running chart orders for AAPL Call. One target drag moves both: one
    // move-target each with its own id and entryId, and one line for both.
    const SECOND = { ...RUN, id: "AAPL-CALL-2", chart: { entryId: "AAPL-CALL-2-1765000100", stopStock: 1 } };
    state.runs = [RUN, SECOND];
    state.move = (body) => ({ json: { ok: true, run: body.id === SECOND.id ? SECOND : RUN, account: {}, webull: { moved: 1, error: null } } });
    const again = await mouseDrag(page, chart, 12);
    assert.equal(again.key, t1.key);
    mine = await committedTarget(page, chart, t1.price);
    await page.waitForFunction((sel) => /on all 2 AAPL Call orders/.test(document.querySelector(sel)?.innerText || ""), `${CARD} ${NOTE}`, { timeout: 10_000 });
    assert.equal((await chart.locator(NOTE).innerText()).trim(),
      `Target moved to ${mine.price.toFixed(2)} on all 2 AAPL Call orders in the Ticker trader + Webull practice.`);
    assert.equal(moves(app).length, 4, "two move-target requests for two orders");
    assert.deepEqual(moves(app).slice(2).map((write) => JSON.parse(write.body)),
      [{ id: "AAPL-CALL", entryId: RUN.chart.entryId, targetStock: mine.price },
        { id: "AAPL-CALL-2", entryId: SECOND.chart.entryId, targetStock: mine.price }]);
    noPageErrors(app);
  });
}, { timeout: 300_000 });

e2eTest("phone: holding a target and dragging it moves it without panning or a price alert; one move-target", async () => {
  const state = { runs: [RUN], move: () => ({ json: { ok: true, run: RUN, account: {}, webull: { moved: 2, error: null } } }) };
  await withApp(options(state, { viewport: PHONE }), async (app) => {
    const { page } = app;
    const chart = await chartCard(page, "AAPL");
    const before = await steadyBoxes(page, chart);
    const first = (await planLines(chart)).find((line) => line.key === before.grab);
    await page.evaluate((name) => {
      window.__alertDrafts = 0;
      window.addEventListener(name, () => { window.__alertDrafts += 1; });
    }, ALERT_EVENT);
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
    const { x, y } = before.target;
    await touch("touchStart", x, y);
    await page.waitForTimeout(300);            // the hold
    for (let step = 1; step <= 10; step += 1) {
      await touch("touchMove", x, y - step * 2);
      await page.waitForTimeout(30);
    }
    await page.waitForFunction((sel) => Number(document.querySelector(sel)?.dataset.targetDrag || 0) > 0, `${CARD} ${LINES}`, { timeout: 5_000 });
    const mid = await boxes(page, chart, before.grab);
    assert.ok(Math.abs(mid.entry.lineY - before.entry.lineY) <= 1, `no pan mid-drag (entry line ${before.entry.lineY} -> ${mid.entry.lineY})`);
    // Past the 550 ms price-alert hold while still pressed: no alert.
    await page.waitForTimeout(500);
    await touch("touchEnd", x, y - 20);
    const mine = await committedTarget(page, chart, first.price);
    assert.ok(mine.price > first.price, `moved up: ${first.price} -> ${mine.price}`);
    assert.equal((await savedPlan(page)).target, mine.price);
    await chart.locator(NOTE).waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(moves(app).length, 1, "exactly one move-target request");
    assert.equal(JSON.parse(moves(app)[0].body).targetStock, mine.price);
    assert.equal((await chart.locator(NOTE).innerText()).trim(), `Target moved to ${mine.price.toFixed(2)} in the Ticker trader + Webull practice.`);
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

// The worker not restarted yet: the unknown action's 404 says moving a running target needs the restart.
e2eTest("desktop: a worker without move-target says it needs the next PC restart", async () => {
  const state = { runs: [RUN], move: () => ({ status: 404, json: { error: "unknown Ticker trader action" } }) };
  await withApp(options(state), async (app) => {
    const { page } = app;
    const chart = await chartCard(page, "AAPL");
    await boxes(page, chart);
    const t1 = (await planLines(chart)).find((line) => /^T1 /.test(line.title));
    await mouseDrag(page, chart, 10);
    await committedTarget(page, chart, t1.price);
    await page.waitForFunction((sel) => /next PC restart/.test(document.querySelector(sel)?.innerText || ""), `${CARD} ${NOTE}`, { timeout: 10_000 });
    assert.equal((await chart.locator(NOTE).innerText()).trim(), "Moving a running target needs the next PC restart.");
    assert.equal(moves(app).length, 1);
    noPageErrors(app);
  });
}, { timeout: 300_000 });
