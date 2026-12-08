// MomX Scanner Top 2 / Top 5 star (his ask 2026-12-08: "mag7 top2 and
// watchlist top5"). A gold star next to the ticker while it sits in the top N
// of the board's default H/L order, and a "Top N" column right after Symbol
// with today's count. Label only: nothing is hidden or re-sorted.
//
// Fixture H/L: NVDA 0.7, AAPL 0.7, SPY -0.3 (bull); SPY -0.3, AAPL 0.7 (bear).
// Bull top 2 = AAPL, NVDA (tie A to Z). Bear top 2 = SPY, AAPL.

import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { boardReads, boardReady, liveHeaderKeys } from "./scanner-board-fixtures.mjs";

const VIEW = "MomX Scanner";
const MAIN = "table.momx-table:not(.momx-history-table):not(.momx-other-side-table)";

function etDay() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

// Today's count, as the page saved it earlier in the session: NVDA came into
// the Mag7 bull top 2 twice and is out now.
function seededTracker() {
  const now = Date.now();
  return JSON.stringify({
    day: etDay(),
    boards: { "Mag7|bull": { lastMs: now - 5_000, syms: { NVDA: { entries: 2, heldMs: 90_000, inSince: null } } } },
  });
}

const storage = (list, extra = {}) => ({
  "momx.scanner.activeList": list, "momx-auto-cards-on": "0", "momx.scanner.direction": "bull", ...extra,
});

async function starred(page) {
  return page.locator(`${MAIN} tbody tr.momx-row`).evaluateAll((rows) => rows
    .filter((tr) => tr.querySelector("[data-testid='momx-top-star']"))
    .map((tr) => tr.querySelector("[data-testid='momx-symbol-link']").textContent.trim()).sort());
}

e2eTest("Mag7: the top 2 by H/L get the star, Top 2 sits after Symbol and shows today's count", async () => {
  await withApp({ view: VIEW, storage: storage("Mag7", { "momx.topRank.v1": seededTracker() }), fakeReads: boardReads() }, async (app) => {
    await boardReady(app.page);
    await app.page.locator(`${MAIN} [data-testid='momx-top-star']`).first().waitFor({ timeout: 15_000 });
    assert.deepEqual(await starred(app.page), ["AAPL", "NVDA"]);
    const keys = await liveHeaderKeys(app.page, MAIN);
    assert.equal(keys[keys.indexOf("symbol") + 1], "topRank", keys.join(","));
    assert.equal((await app.page.locator(`${MAIN} thead th[data-col='topRank']`).innerText()).trim(), "Top 2");
    const nvda = app.page.locator(`${MAIN} tbody tr.momx-row`, { has: app.page.locator("[data-testid='momx-symbol-link']", { hasText: /^NVDA$/ }) });
    assert.equal((await nvda.locator("[data-testid='momx-toprank-cell']").innerText()).trim(), "2×");
    assert.match(await nvda.locator("[data-testid='momx-toprank-cell']").getAttribute("title"), /2 times today/);
    assert.equal(app.writes.length, 0, "a label only: nothing is sent to the server");
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("Mag7 BEAR stars the lowest H/L among the scan matches; unticked, the whole list", async () => {
  await withApp({ view: VIEW, storage: storage("Mag7", { "momx.scanner.direction": "bear" }), fakeReads: boardReads() }, async (app) => {
    await boardReady(app.page);
    await app.page.locator(`${MAIN} [data-testid='momx-top-star']`).first().waitFor({ timeout: 15_000 });
    // Scan matches only (ticked by default): only SPY passes the bear scan.
    assert.deepEqual(await starred(app.page), ["SPY"]);
    await app.page.locator("label", { hasText: "Scan matches only" }).locator("input[type='checkbox']").uncheck();
    await app.page.waitForFunction((sel) => document.querySelectorAll(`${sel} tbody tr.momx-row [data-testid='momx-top-star']`).length === 2, MAIN, { timeout: 15_000 });
    // SPY -0.3 is the lowest; AAPL 0.7 is next, the two of a two-ticker list.
    assert.deepEqual(await starred(app.page), ["AAPL", "SPY"]);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("Watchlist reads Top 5; a list without a top has no star and no column", async () => {
  await withApp({ view: VIEW, storage: storage("Watchlist"), fakeReads: boardReads() }, async (app) => {
    await boardReady(app.page);
    await app.page.locator(`${MAIN} thead th[data-col='topRank']`).waitFor({ timeout: 15_000 });
    assert.equal((await app.page.locator(`${MAIN} thead th[data-col='topRank']`).innerText()).trim(), "Top 5");
    assert.deepEqual(await starred(app.page), ["AAPL", "NVDA"], "every ranked row of a 3-ticker list is in a top 5");
    assert.deepEqual(app.pageErrors, []);
  });
  await withApp({ view: VIEW, storage: storage("Swing"), fakeReads: boardReads() }, async (app) => {
    await boardReady(app.page);
    assert.equal(await app.page.locator(`${MAIN} thead th[data-col='topRank']`).count(), 0);
    assert.equal(await app.page.locator(`${MAIN} [data-testid='momx-top-star']`).count(), 0);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("on a phone the star and the Top 2 column are on screen next to the ticker", async () => {
  await withApp({ view: VIEW, viewport: PHONE, storage: storage("Mag7"), fakeReads: boardReads() }, async (app) => {
    await boardReady(app.page);
    const star = app.page.locator(`${MAIN} [data-testid='momx-top-star']`).first();
    await star.waitFor({ timeout: 15_000 });
    const head = app.page.locator(`${MAIN} thead th[data-col='topRank']`);
    await head.scrollIntoViewIfNeeded();
    for (const el of [star, head]) {
      const box = await el.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= PHONE.width, JSON.stringify(box));
    }
    assert.equal(await overflowsSideways(app.page), false);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("phone cards show the star too", async () => {
  await withApp({ view: VIEW, viewport: PHONE, storage: storage("Mag7", { "momx.scanner.phoneView": "cards" }), fakeReads: boardReads() }, async (app) => {
    await boardReady(app.page);
    const cards = app.page.locator("[data-testid='momx-phone-board'] [data-testid='momx-phone-card']");
    await cards.first().waitFor({ timeout: 15_000 });
    await app.page.locator("[data-testid='momx-phone-board'] [data-testid='momx-top-star']").first().waitFor({ timeout: 15_000 });
    const withStar = await cards.evaluateAll((els) => els.filter((c) => c.querySelector("[data-testid='momx-top-star']")).map((c) => c.dataset.symbol).sort());
    assert.deepEqual(withStar, ["AAPL", "NVDA"]);
    assert.deepEqual(app.pageErrors, []);
  });
});
