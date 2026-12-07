// Every Entry is its own order (2026-12-07), end to end in the real app.
//
// Ganesh: "Not only same cons it will add different strike or different cons or different mid prize. Same as Webull."
// With the worker that takes many orders per ticker and side (its entry read says `independent: true` and lists the
// orders already running), the Entry box never greys Trade out for them: it lists them ("Already running on SPY Call:
// 2 orders. This one is added; nothing is cancelled.") and every Trade is a new order. After a send the button reads
// "Place another"; tapping it sends another order with a new client key. Here: an Entry, the same contract again at
// another price and count, then another strike from the chain: three POSTs (answered by the harness: nothing is
// traded), the list grows 1 -> 2 -> 3, and no "Replaces" text anywhere. The option chain opens the same box, so it is
// driven from there (spot $100 fixture, strikes 80-120).
import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { CHAIN_READS, chartStorage, sleep } from "./options-fixtures.mjs";

const CHAIN = "#charts-oi-option-chain";
const PHONE_CHAIN = '[data-testid="mobile-full-option-chain"]';
const BOX = '[data-testid="chain-entry-trade"]';
const PRICE = '[data-testid="chart-entry-price"]';
const QTY = '[data-testid="chart-entry-qty"]';
const RUNNING = '[data-testid="chart-entry-running"]';
const RUNNING_LINE = '[data-testid="chart-entry-running-line"]';
const ENTRY = "/api/momx-scanner/ticker-trader/entry";
const SEND = `POST ${ENTRY}`;
const STOP = "POST /api/momx-scanner/ticker-trader/stop";
// Trades are taken 9:30-3:50 ET on a weekday; the page clock is set to Wednesday 2026-12-02 10:00 ET.
const WEDNESDAY_10AM_ET = new Date("2026-12-02T15:00:00Z");

const READY = { ok: true, bid: 1.05, ask: 1.15, mid: 1.1, quoteAt: "2026-12-02T10:00:00-05:00", live: true, defaultQty: 2,
  busy: false, busyText: "", pending: null, independent: true, windowOpen: true, mode: "margin",
  destination: "Ticker trader + Webull Margin" };

// The fake worker: every POST is a new order (slot 1, 2, 3 ...), listed in the next GET entry read.
async function options(state, extra = {}) {
  return {
    view: "Charts & OI", storage: await chartStorage(), ...extra,
    fakeReads: { ...CHAIN_READS, [`GET ${ENTRY}`]: () => ({ json: { ...READY, entries: state.entries } }) },
    fakeWrites: {
      [STOP]: () => ({ json: { ok: true } }),
      [SEND]: (write) => {
        const body = JSON.parse(write.body || "{}");
        const group = `${body.ticker}-${body.side}`;
        const id = state.entries.length ? `${group}-${state.entries.length + 1}` : group;
        state.entries = [...state.entries, { id, entryId: `${id}-1765000000`, status: "waiting", contract: body.contract,
          strike: body.strike, expiry: body.expiry, limit: body.price, qty: body.qty, held: null, entry: null,
          stopStock: body.stopStock ?? null, targetStock: null }];
        return { json: { ok: true, run: { id, ticker: body.ticker, side: body.side, status: "waiting" }, account: {},
          webull: { mode: "margin", accounts: [{ account: "margin", orderId: `o${state.entries.length}` }], error: "" } } };
      },
    },
  };
}

const sends = (app) => app.writes.filter((write) => `${write.method} ${write.path}` === SEND);
const sentBody = (app, i) => JSON.parse(sends(app)[i].body || "{}");

async function openChain(page, phone) {
  let root = CHAIN;
  if (phone) {
    await page.locator('[data-testid="mobile-primary-options"]').click();
    root = PHONE_CHAIN;
  }
  await page.locator(`${root} > header`, { hasText: "Spot $100" }).waitFor({ timeout: 90_000 });
  const tab = page.locator(`${root} .charts-oi-chain-view-tabs [role="tab"]`, { hasText: /^Chain$/ });
  if (await tab.count()) await tab.first().click();
  const open = `${root} .charts-oi-expiry-accordion .charts-oi-expiry-item.is-open`;
  await page.locator(`${open} tr.is-atm`).first().waitFor({ state: "visible", timeout: 30_000 });
  return open;
}

const rowAt = (page, open, strike) => page.locator(`${open} tbody tr`, {
  has: page.locator(".tos-strike-alert b", { hasText: new RegExp(`^${strike}$`) }) }).first();

async function readDone(box) {
  await box.locator("small", { hasText: "Reading the live price" }).waitFor({ state: "detached", timeout: 15_000 });
}

// The box's list once it shows `n` orders.
async function listShows(box, n) {
  await box.locator(RUNNING, { hasText: `${n} ${n === 1 ? "order" : "orders"}.` }).waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(await box.locator(RUNNING_LINE).count(), n);
}

for (const [name, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${name}: Entry, the same contract again, then another strike: three orders, nothing replaced`, async () => {
    const state = { entries: [] };
    await withApp(await options(state, viewport ? { viewport } : {}), async (app) => {
      const { page } = app;
      const open = await openChain(page, Boolean(viewport));
      await page.clock.setFixedTime(WEDNESDAY_10AM_ET);

      // 1) The 103 call, nothing running yet: no list, Trade on. One order.
      await rowAt(page, open, 103).locator("td.call-value.option-mark").click();
      let box = page.locator(BOX);
      await box.waitFor({ state: "visible", timeout: 10_000 });
      await readDone(box);
      const ticker = /^([A-Z.]+) 103 Call /.exec((await box.locator("b").first().innerText()).trim())?.[1];
      assert.ok(ticker, "the 103 call's ticker");
      assert.equal(await box.locator(RUNNING).count(), 0);
      let go = box.locator(".chart-entry-trade-go");
      assert.equal((await go.innerText()).trim(), "Trade");
      assert.equal(await go.isDisabled(), false);
      await go.click();
      await box.locator('[data-testid="chart-entry-sent"]', { hasText: "sent." }).waitFor({ state: "visible", timeout: 10_000 });
      assert.ok(!(await box.locator('[data-testid="chart-entry-sent"]').innerText()).includes("(order #"), "the first order has no number");
      // The box stays open: "Place another", and the fresh read lists the order just sent.
      assert.equal((await go.innerText()).trim(), "Place another");
      await listShows(box, 1);
      assert.equal((await box.locator(RUNNING).locator("p").innerText()).trim(),
        `Already running on ${ticker} Call: 1 order. This one is added; nothing is cancelled.`);
      assert.match((await box.locator(RUNNING_LINE).first().innerText()).trim(), /^Waiting · 103C [A-Z][a-z]{2} \d{1,2} · 2 @ \$1\.10$/);

      // 2) The same contract again at his own price and count: a second order, never a replace.
      await box.locator(PRICE).fill("1.25");
      await box.locator(QTY).fill("4");
      assert.equal(await go.isDisabled(), false, "an order already running never greys Trade out");
      await go.click();
      await box.locator('[data-testid="chart-entry-sent"]', { hasText: "(order #2)" }).waitFor({ state: "visible", timeout: 10_000 });
      await listShows(box, 2);
      assert.equal(sends(app).length, 2);
      assert.equal(sentBody(app, 1).contract, sentBody(app, 0).contract, "same contract");
      assert.deepEqual([sentBody(app, 1).price, sentBody(app, 1).qty], [1.25, 4]);
      assert.notEqual(sentBody(app, 1).clientKey, sentBody(app, 0).clientKey, "a new client key per tap");
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // 3) Another strike (the 105 call): the box opens listing both orders, Trade is on, and a third order goes.
      await rowAt(page, open, 105).locator("td.call-value.option-mark").click();
      box = page.locator(BOX);
      await box.waitFor({ state: "visible", timeout: 10_000 });
      await readDone(box);
      await listShows(box, 2);
      go = box.locator(".chart-entry-trade-go");
      assert.equal(await go.isDisabled(), false);
      assert.equal(await box.locator("p.is-error").count(), 0);
      if (viewport) {
        const shown = await box.boundingBox();
        const view = page.viewportSize();
        assert.ok(shown.x >= 0 && shown.x + shown.width <= view.width, `the box with its list fits the phone: ${JSON.stringify(shown)}`);
        assert.equal(await overflowsSideways(page), false);
      }
      await go.click();
      await box.locator('[data-testid="chart-entry-sent"]', { hasText: "(order #3)" }).waitFor({ state: "visible", timeout: 10_000 });
      await listShows(box, 3);
      assert.equal(sends(app).length, 3, "three Trades, three orders");
      assert.equal(sentBody(app, 2).strike, 105);
      assert.equal(new Set([0, 1, 2].map((i) => sentBody(app, i).clientKey)).size, 3);
      assert.ok(!(await box.innerText()).includes("Replaces"), "nothing is replaced");
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });

      // An order that bought is listed as Holding, and still never greys Trade out.
      state.entries = state.entries.map((entry, i) => (i === 0 ? { ...entry, status: "open", held: 2, entry: 1.1 } : entry));
      await rowAt(page, open, 103).locator("td.call-value.option-mark").click();
      box = page.locator(BOX);
      await box.waitFor({ state: "visible", timeout: 10_000 });
      await readDone(box);
      await sleep(200);
      assert.match((await box.locator(RUNNING_LINE).first().innerText()).trim(), /^Holding · 103C [A-Z][a-z]{2} \d{1,2} · 2 @ \$1\.10$/);
      assert.equal(await box.locator(".chart-entry-trade-go").isDisabled(), false);
      await box.locator(".chart-entry-trade-close").click();

      assert.equal(app.writes.filter((write) => `${write.method} ${write.path}` === STOP).length, 0, "the box never sends a Stop");
      assert.deepEqual(app.pageErrors, []);
    });
  }, { timeout: 300_000 });
}
