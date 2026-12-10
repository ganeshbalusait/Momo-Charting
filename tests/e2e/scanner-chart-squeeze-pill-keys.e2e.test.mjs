// Two chart squeeze flames in one row (one 🔥 pill per candle time) show as two
// pills, and React no longer warns "Encountered two children with the same
// key, chartsqz" - each pill has its own key now (fix 2026-12-10).

import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { BOARD_STORAGE, boardFor, boardReads, boardReady } from "./scanner-board-fixtures.mjs";

const VIEW = "MomX Scanner";
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();

function readsWithTwoFlames() {
  return {
    ...boardReads(),
    "GET /api/momx-scanner": (read) => {
      const params = new URLSearchParams(read.search);
      const board = boardFor(params.get("list") || "Mag7", params.get("dir") === "bear" ? "bear" : "bull");
      board.rows = board.rows.map((row) => (row.symbol === "NVDA"
        ? { ...row, chartSqueeze: [
          { timeframe: "1h", at: ago(10), seenAt: ago(9) },
          { timeframe: "2h", at: ago(40), seenAt: ago(39) }] }
        : row));
      return { json: board };
    },
  };
}

const keyWarnings = (app) => app.consoleErrors.filter((text) => /same key/.test(text));

for (const [name, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${name}: two squeeze-flame pills on one row, no duplicate-key warning`, async () => {
    await withApp({ view: VIEW, ...(viewport ? { viewport } : {}), storage: BOARD_STORAGE, fakeReads: readsWithTwoFlames() }, async (app) => {
      await boardReady(app.page);
      const nvda = app.page.locator("tr.momx-row").filter({ has: app.page.locator("[data-testid='momx-symbol-link']", { hasText: /^NVDA$/ }) });
      const pills = nvda.locator("[data-testid='momx-strategy-tag-chartsqz']");
      await pills.nth(1).waitFor({ timeout: 15_000 });
      assert.equal(await pills.count(), 2);
      const texts = await pills.allInnerTexts();
      assert.match(texts[0], /^🔥1h /);
      assert.match(texts[1], /^🔥2h /);
      assert.deepEqual(keyWarnings(app), []);
      assert.deepEqual(app.pageErrors, []);
      if (viewport) assert.equal(await overflowsSideways(app.page), false);
    });
  });
}
