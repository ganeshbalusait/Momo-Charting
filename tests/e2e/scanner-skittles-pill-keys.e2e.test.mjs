// Two Skittles crosses in one row (his 2026-10-10 "one pill per cross time
// and colour") show as two pills, and React no longer warns "Encountered two
// children with the same key, skit" - each pill has its own key now.

import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { BOARD_STORAGE, boardFor, boardReads, boardReady } from "./scanner-board-fixtures.mjs";

const VIEW = "MomX Scanner";
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();

function readsWithTwoPills() {
  return {
    ...boardReads(),
    "GET /api/momx-scanner": (read) => {
      const params = new URLSearchParams(read.search);
      const board = boardFor(params.get("list") || "Mag7", params.get("dir") === "bear" ? "bear" : "bull");
      board.rows = board.rows.map((row) => (row.symbol === "NVDA"
        ? { ...row,
          skittles: { ...(row.skittles || {}), "2h": { bg: "cyan", value: 60 }, D: { bg: "lime", value: 55 } },
          gradeFresh: { ...(row.gradeFresh || {}), timeline: [
            { at: ago(20), what: "SKIT 2h bg cyan" }, { at: ago(5), what: "SKIT D bg lime" }] } }
        : row));
      return { json: board };
    },
  };
}

const keyWarnings = (app) => app.consoleErrors.filter((text) => /same key/.test(text));

for (const [name, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${name}: two Skittles pills on one row, no duplicate-key warning`, async () => {
    await withApp({ view: VIEW, ...(viewport ? { viewport } : {}), storage: BOARD_STORAGE, fakeReads: readsWithTwoPills() }, async (app) => {
      await boardReady(app.page);
      const nvda = app.page.locator("tr.momx-row").filter({ has: app.page.locator("[data-testid='momx-symbol-link']", { hasText: /^NVDA$/ }) });
      const pills = nvda.locator("[data-testid='momx-strategy-tag-skit']");
      await pills.nth(1).waitFor({ timeout: 15_000 });
      assert.equal(await pills.count(), 2);
      const texts = await pills.allInnerTexts();
      assert.match(texts[0], /^SKIT↑ D-Y /);
      assert.match(texts[1], /^SKIT↑ 2h-C /);
      assert.deepEqual(keyWarnings(app), []);
      assert.deepEqual(app.pageErrors, []);
      if (viewport) assert.equal(await overflowsSideways(app.page), false);
    });
  });
}
