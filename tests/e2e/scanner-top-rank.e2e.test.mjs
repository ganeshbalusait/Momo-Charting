// MomX Scanner Top 2 / Top 5 star (his ask 2026-12-08: "mag7 top2 and
// watchlist top5"; later Liquid Movers, Bull/Bear Breakout, EMA Touch: top 5). A gold star next to the ticker while it sits in the top N
// of the board's default H/L order, and a "Top N" column right after Symbol
// with today's count. Label only: nothing is hidden or re-sorted.
//
// Fixture H/L: NVDA 0.7, AAPL 0.7, SPY -0.3 (bull); SPY -0.3, AAPL 0.7 (bear).
// Bull top 2 = AAPL, NVDA (tie A to Z). Bear top 2 = SPY, AAPL.

import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { boardReads, boardReady, emaList, listsFixture, liveHeaderKeys } from "./scanner-board-fixtures.mjs";

const VIEW = "MomX Scanner";
const MAIN = "table.momx-table:not(.momx-history-table):not(.momx-other-side-table)";

// The star and the count show 09:00-16:00 ET only, so every page here reads a
// fixed clock: Tue 2026-12-08 10:00 ET (15:00 UTC), unless a test says otherwise.
const AT_10 = Date.UTC(2026, 11, 8, 15, 0, 0);
const AT_0850 = Date.UTC(2026, 11, 8, 13, 50, 0);

// Today's count, as the page saved it a moment ago: NVDA came into the Mag7
// bull top 2 twice and has been in since 09:58 (2 minutes before the clock).
function seededTracker() {
  const now = AT_10;
  return JSON.stringify({
    day: "2026-12-08",
    boards: { "Mag7|bull": { lastMs: now - 5_000, syms: { NVDA: { entries: 2, heldMs: 90_000, inSince: now - 120_000 } } } },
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
  await withApp({ view: VIEW, clockAt: AT_10, storage: storage("Mag7", { "momx.topRank.v1": seededTracker() }), fakeReads: boardReads() }, async (app) => {
    await boardReady(app.page);
    await app.page.locator(`${MAIN} [data-testid='momx-top-star']`).first().waitFor({ timeout: 15_000 });
    assert.deepEqual(await starred(app.page), ["AAPL", "NVDA"]);
    const keys = await liveHeaderKeys(app.page, MAIN);
    assert.equal(keys[keys.indexOf("symbol") + 1], "topRank", keys.join(","));
    assert.equal((await app.page.locator(`${MAIN} thead th[data-col='topRank']`).innerText()).trim(), "Top 2");
    const nvda = app.page.locator(`${MAIN} tbody tr.momx-row`, { has: app.page.locator("[data-testid='momx-symbol-link']", { hasText: /^NVDA$/ }) });
    assert.equal((await nvda.locator("[data-testid='momx-toprank-cell']").innerText()).trim(), "2× 2m00s");
    assert.match(await nvda.locator("[data-testid='momx-toprank-cell']").getAttribute("title"), /2 times today, holding 2m00s/);
    assert.equal(app.writes.length, 0, "a label only: nothing is sent to the server");
    assert.deepEqual(app.pageErrors, []);
  });
});

// His ask 2026-12-08: "start at 9 ... when market open 9:30 if I see same
// ticker I can trade". At 09:10 ET (premarket) the count already runs.
e2eTest("no star at 08:50 ET; at 09:10 ET premarket the star shows and Top 2 already counts", async () => {
  await withApp({ view: VIEW, clockAt: AT_0850, storage: storage("Mag7"), fakeReads: boardReads() }, async (app) => {
    await boardReady(app.page);
    await app.page.locator(`${MAIN} thead th[data-col='topRank']`).waitFor({ timeout: 15_000 });
    await app.page.waitForTimeout(1500);
    assert.equal(await app.page.locator(`${MAIN} [data-testid='momx-top-star']`).count(), 0, "08:50: no star yet");
    assert.deepEqual(await app.page.locator(`${MAIN} [data-testid='momx-toprank-cell']`).allInnerTexts().then((t) => t.filter((x) => x.trim())), []);
    // Tue 2026-12-08 09:10 ET = 14:10 UTC. Real timers keep running.
    await app.page.clock.setFixedTime(new Date(Date.UTC(2026, 11, 8, 14, 10, 0)));
    await app.page.locator(`${MAIN} [data-testid='momx-top-star']`).first().waitFor({ timeout: 30_000 });
    assert.deepEqual(await starred(app.page), ["AAPL", "NVDA"]);
    const nvda = app.page.locator(`${MAIN} tbody tr.momx-row`, { has: app.page.locator("[data-testid='momx-symbol-link']", { hasText: /^NVDA$/ }) });
    const cell = nvda.locator("[data-testid='momx-toprank-cell']");
    await app.page.waitForFunction((el) => /^1×/.test(el.textContent.trim()), await cell.elementHandle(), { timeout: 30_000 });
    assert.match(await cell.getAttribute("title"), /in the top 2 now/);
    assert.equal(app.writes.length, 0);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("Mag7 BEAR stars the lowest H/L among the scan matches; unticked, the whole list", async () => {
  await withApp({ view: VIEW, clockAt: AT_10, storage: storage("Mag7", { "momx.scanner.direction": "bear" }), fakeReads: boardReads() }, async (app) => {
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
  await withApp({ view: VIEW, clockAt: AT_10, storage: storage("Watchlist"), fakeReads: boardReads() }, async (app) => {
    await boardReady(app.page);
    await app.page.locator(`${MAIN} thead th[data-col='topRank']`).waitFor({ timeout: 15_000 });
    assert.equal((await app.page.locator(`${MAIN} thead th[data-col='topRank']`).innerText()).trim(), "Top 5");
    assert.deepEqual(await starred(app.page), ["AAPL", "NVDA"], "every ranked row of a 3-ticker list is in a top 5");
    assert.deepEqual(app.pageErrors, []);
  });
  await withApp({ view: VIEW, clockAt: AT_10, storage: storage("Swing"), fakeReads: boardReads() }, async (app) => {
    await boardReady(app.page);
    assert.equal(await app.page.locator(`${MAIN} thead th[data-col='topRank']`).count(), 0);
    assert.equal(await app.page.locator(`${MAIN} [data-testid='momx-top-star']`).count(), 0);
    assert.deepEqual(app.pageErrors, []);
  });
});

// His ask 2026-12-08: "Liquid movers, Bull/bear breakout, EMA touches scanner -
// build same as mag7/watchlist star and top5".
const listEntry = (name) => ({ name, count: 3, builtAt: "2026-12-08T15:00:00+00:00", warming: false, builtIn: true });
for (const [list, entry] of [
  ["Liquid Movers", listEntry("Liquid Movers")],
  ["Daily Bull Breakout", listEntry("Daily Bull Breakout")],
  ["Daily Bear Breakout", listEntry("Daily Bear Breakout")],
  ["21 EMA Touch Daily", emaList("Daily")],
]) {
  e2eTest(`${list} reads Top 5 after Symbol with the star`, async () => {
    const reads = boardReads({ lists: () => listsFixture({ extra: [entry], active: list }) });
    await withApp({ view: VIEW, clockAt: AT_10, storage: storage(list), fakeReads: reads }, async (app) => {
      await boardReady(app.page);
      await app.page.locator(`${MAIN} thead th[data-col='topRank']`).waitFor({ timeout: 15_000 });
      assert.equal((await app.page.locator(`${MAIN} thead th[data-col='topRank']`).innerText()).trim(), "Top 5");
      const keys = await liveHeaderKeys(app.page, MAIN);
      assert.equal(keys[keys.indexOf("symbol") + 1], "topRank", keys.join(","));
      await app.page.locator(`${MAIN} [data-testid='momx-top-star']`).first().waitFor({ timeout: 15_000 });
      assert.deepEqual(await starred(app.page), ["AAPL", "NVDA"], "every ranked match of a 3-ticker list is in a top 5");
      assert.ok(app.reads.some((r) => r.path === "/api/momx-scanner" && new URLSearchParams(r.search).get("list") === list), "read the chosen list");
      assert.equal(app.writes.length, 0);
      assert.deepEqual(app.pageErrors, []);
    });
  });
}

e2eTest("on a phone Liquid Movers shows the star and Top 5 on screen", async () => {
  const reads = boardReads({ lists: () => listsFixture({ extra: [listEntry("Liquid Movers")], active: "Liquid Movers" }) });
  await withApp({ view: VIEW, clockAt: AT_10, viewport: PHONE, storage: storage("Liquid Movers"), fakeReads: reads }, async (app) => {
    await boardReady(app.page);
    const star = app.page.locator(`${MAIN} [data-testid='momx-top-star']`).first();
    await star.waitFor({ timeout: 15_000 });
    const head = app.page.locator(`${MAIN} thead th[data-col='topRank']`);
    await head.scrollIntoViewIfNeeded();
    assert.equal((await head.innerText()).trim(), "Top 5");
    for (const el of [star, head]) {
      const box = await el.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= PHONE.width, JSON.stringify(box));
    }
    assert.equal(await overflowsSideways(app.page), false);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("on a phone the star and the Top 2 column are on screen next to the ticker", async () => {
  await withApp({ view: VIEW, clockAt: AT_10, viewport: PHONE, storage: storage("Mag7"), fakeReads: boardReads() }, async (app) => {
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
  await withApp({ view: VIEW, clockAt: AT_10, viewport: PHONE, storage: storage("Mag7", { "momx.scanner.phoneView": "cards" }), fakeReads: boardReads() }, async (app) => {
    await boardReady(app.page);
    const cards = app.page.locator("[data-testid='momx-phone-board'] [data-testid='momx-phone-card']");
    await cards.first().waitFor({ timeout: 15_000 });
    await app.page.locator("[data-testid='momx-phone-board'] [data-testid='momx-top-star']").first().waitFor({ timeout: 15_000 });
    const withStar = await cards.evaluateAll((els) => els.filter((c) => c.querySelector("[data-testid='momx-top-star']")).map((c) => c.dataset.symbol).sort());
    assert.deepEqual(withStar, ["AAPL", "NVDA"]);
    assert.deepEqual(app.pageErrors, []);
  });
});
