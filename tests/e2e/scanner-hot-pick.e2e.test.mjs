// Hot sector picks 🔥#1 / 🔥#2 (his ask 2026-12-09): the sector's two strongest
// names, fixed when it lit, show as a Setup-column tag ("🔥#1 Technology") and
// as 🔥1 in front of the symbol - on the desktop table and the phone cards.
// A name that is not a pick shows neither.

import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { BOARD_STORAGE, boardFor, boardReads, boardReady } from "./scanner-board-fixtures.mjs";

const VIEW = "MomX Scanner";
const CARDS_STORAGE = { ...BOARD_STORAGE, "momx.scanner.phoneView": "cards" };
const LIT = new Date(Date.now() - 30 * 60_000).toISOString();

function readsWithPick() {
  return {
    ...boardReads(),
    "GET /api/momx-scanner": (read) => {
      const params = new URLSearchParams(read.search);
      const board = boardFor(params.get("list") || "Mag7", params.get("dir") === "bear" ? "bear" : "bull");
      board.rows = board.rows.map((row) => (row.symbol === "NVDA"
        ? { ...row, hotLeader: { rank: 1, sector: "Technology", at: LIT, pct: 3.1 } }
        : row));
      return { json: board };
    },
  };
}

const rowOf = (page, symbol) => page.locator("tr.momx-row").filter({ has: page.locator("[data-testid='momx-symbol-link']", { hasText: new RegExp("^" + symbol + "$") }) });

e2eTest("desktop: 🔥1 before the symbol and 🔥#1 in the Setup column, only on the pick", async () => {
  await withApp({ view: VIEW, storage: BOARD_STORAGE, fakeReads: readsWithPick() }, async (app) => {
    await boardReady(app.page);
    const nvda = rowOf(app.page, "NVDA");
    const mark = nvda.locator("[data-testid='momx-hot-pick']");
    await mark.waitFor({ timeout: 10_000 });
    assert.equal((await mark.innerText()).trim(), "🔥1");
    assert.match(await mark.getAttribute("title"), /^🔥#1 of today's hot Technology sector \(picked when it lit at \d{2}:\d{2} ET\)/);
    const tag = nvda.locator("[data-testid='momx-strategy-tag-hotlead']");
    assert.equal((await tag.innerText()).trim(), "🔥#1 Technology");
    const aapl = rowOf(app.page, "AAPL");
    assert.equal(await aapl.locator("[data-testid='momx-hot-pick']").count(), 0);
    assert.equal(await aapl.locator("[data-testid='momx-strategy-tag-hotlead']").count(), 0);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("phone table: 🔥1 before the symbol, nothing cut off", async () => {
  await withApp({ view: VIEW, viewport: PHONE, storage: BOARD_STORAGE, fakeReads: readsWithPick() }, async (app) => {
    await boardReady(app.page);
    const mark = rowOf(app.page, "NVDA").locator("[data-testid='momx-hot-pick']");
    await mark.waitFor({ timeout: 10_000 });
    assert.equal((await mark.innerText()).trim(), "🔥1");
    assert.equal(await rowOf(app.page, "AAPL").locator("[data-testid='momx-hot-pick']").count(), 0);
    assert.equal(await overflowsSideways(app.page), false);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("phone cards: the pick's card shows 🔥1 next to the symbol, on screen", async () => {
  await withApp({ view: VIEW, viewport: PHONE, storage: CARDS_STORAGE, fakeReads: readsWithPick() }, async (app) => {
    await boardReady(app.page);
    const card = app.page.locator("[data-testid='momx-phone-card'][data-symbol='NVDA']");
    await card.waitFor({ timeout: 10_000 });
    const mark = card.locator("[data-testid='momx-hot-pick']");
    assert.equal((await mark.innerText()).trim(), "🔥1");
    const box = await mark.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= PHONE.width, "the mark is on screen");
    assert.equal(await app.page.locator("[data-testid='momx-phone-card'][data-symbol='AAPL'] [data-testid='momx-hot-pick']").count(), 0);
    assert.equal(await overflowsSideways(app.page), false);
    assert.deepEqual(app.pageErrors, []);
  });
});
