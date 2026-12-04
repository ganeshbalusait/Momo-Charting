// Tap any call or put in the option chain -> the Entry box -> Trade (2026-12-04), end to end in the real app.
//
// Ganesh: "Yes and not only entry lablel, from any strike like Webull option chain?". On the Chain tab a tap on
// a call cell (Mark, Vol, OI, Delta or ROI) opens the chart's Entry box for that call; a tap on a put cell opens
// it for that put. Price starts at the live mid, Contracts at today's default, and Trade sends one limit buy
// (answered by the harness: nothing is traded). The strike button still opens its price alert, not the box.
// The chain read is the options fixture (spot $100, strikes 80-120), so contracts are exact.
import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { CHAIN_READS, chartStorage, sleep } from "./options-fixtures.mjs";

const CHAIN = "#charts-oi-option-chain";
const PHONE_CHAIN = '[data-testid="mobile-full-option-chain"]';
const BOX = '[data-testid="chain-entry-trade"]';
const PRICE = '[data-testid="chart-entry-price"]';
const QTY = '[data-testid="chart-entry-qty"]';
const DEST = '[data-testid="chart-entry-dest"]';
const ENTRY = "/api/momx-scanner/ticker-trader/entry";
const SEND = `POST ${ENTRY}`;
// Trades are taken 9:30-3:50 ET on a weekday; the spec runs after hours, so the page clock is set to
// Wednesday 2026-12-02 10:00 ET once the chain is drawn.
const WEDNESDAY_10AM_ET = new Date("2026-12-02T15:00:00Z");

const READY = { ok: true, bid: 1.05, ask: 1.15, mid: 1.1, quoteAt: "2026-12-02T10:00:00-05:00", live: true, defaultQty: 2,
  busy: false, busyText: "", windowOpen: true, mode: "margin", destination: "Ticker trader + Webull Margin" };

async function options(extra = {}) {
  return {
    view: "Charts & OI", storage: await chartStorage(), ...extra,
    fakeReads: { ...CHAIN_READS, [`GET ${ENTRY}`]: () => ({ json: READY }) },
    fakeWrites: { [SEND]: () => ({ json: { ok: true, run: { id: "SPY-PUT", status: "waiting" }, account: {},
      webull: { mode: "margin", accounts: [{ account: "margin", orderId: "o1" }], error: "" } } }) },
  };
}

const sends = (app) => app.writes.filter((write) => `${write.method} ${write.path}` === SEND);

// The Chain tab's open expiry, on the page (desktop) or the phone's full chain.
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

for (const [name, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${name}: tap a call or a put in the chain -> its Entry box; Trade sends one limit buy for that contract`, async () => {
    await withApp(await options(viewport ? { viewport } : {}), async (app) => {
      const { page } = app;
      const open = await openChain(page, Boolean(viewport));
      await page.clock.setFixedTime(WEDNESDAY_10AM_ET);

      // The strike button keeps its price alert: no Entry box.
      await rowAt(page, open, 103).locator(".tos-strike-alert").click();
      await sleep(400);
      assert.equal(await page.locator(BOX).count(), 0, "the strike opens its price alert, not the trade box");
      await page.keyboard.press("Escape");

      // A call: its Mark cell. The box names the 103 call, live mid and today's default contracts.
      await rowAt(page, open, 103).locator("td.call-value.option-mark").click();
      let box = page.locator(BOX);
      await box.waitFor({ state: "visible", timeout: 10_000 });
      await readDone(box);
      // The page's ticker (the fixture answers whatever ticker the page has open).
      const callLabel = (await box.locator("b").first().innerText()).trim();
      const ticker = /^([A-Z.]+) 103 Call [A-Z][a-z]{2} \d{1,2}$/.exec(callLabel)?.[1];
      assert.ok(ticker, `the 103 call label: ${callLabel}`);
      assert.match(await box.getAttribute("data-contract"), new RegExp(`^${ticker} +\\d{6}C00103000$`));
      assert.equal(await box.locator(PRICE).inputValue(), "1.10");
      assert.equal(await box.locator(QTY).inputValue(), "2");
      assert.equal((await box.locator(DEST).innerText()).trim(), "Goes to: Ticker trader + Webull Margin");
      const shown = await box.boundingBox();
      const view = page.viewportSize();
      assert.ok(shown.x >= 0 && shown.y >= 0 && shown.x + shown.width <= view.width && shown.y + shown.height <= view.height,
        `the box is fully on screen: ${JSON.stringify(shown)} in ${JSON.stringify(view)}`);
      if (viewport) {
        assert.ok((await box.locator(PRICE).boundingBox()).height >= 44, "finger-sized Price field on a phone");
        assert.equal(await overflowsSideways(page), false);
      }
      await box.locator(".chart-entry-trade-close").click();
      await box.waitFor({ state: "detached", timeout: 10_000 });
      assert.equal(sends(app).length, 0, "Cancel sends nothing");

      // A put: its OI cell on the 97 row. His own price and contracts, then Trade.
      await rowAt(page, open, 97).locator("td.put-value").nth(1).click();
      box = page.locator(BOX);
      await box.waitFor({ state: "visible", timeout: 10_000 });
      await readDone(box);
      assert.match((await box.locator("b").first().innerText()).trim(), new RegExp(`^${ticker} 97 Put [A-Z][a-z]{2} \\d{1,2}$`));
      await box.locator(PRICE).fill("0.95");
      await box.locator(QTY).fill("3");
      await box.locator(".chart-entry-trade-go").click();
      await box.locator("p", { hasText: "sent." }).waitFor({ state: "visible", timeout: 10_000 });
      const sent = sends(app);
      assert.equal(sent.length, 1, "one limit buy");
      const body = JSON.parse(sent[0].body || "{}");
      assert.equal(body.ticker, ticker);
      assert.equal(body.side, "PUT");
      assert.equal(body.strike, 97);
      assert.equal(body.price, 0.95);
      assert.equal(body.qty, 3);
      assert.match(body.contract, new RegExp(`^${ticker} +\\d{6}P00097000$`));
      assert.match(body.expiry, /^\d{4}-\d{2}-\d{2}$/);
      assert.equal(body.stopStock, null, "a chain trade has no chart stop: the option stop and the trail sell");
      const getRead = app.reads.find((read) => read.path === ENTRY && /side=PUT/.test(read.search));
      assert.ok(getRead, "the box read the live mid for the put");
      await box.locator(".chart-entry-trade-close").click();
      assert.deepEqual(app.pageErrors, []);
    });
  });
}
