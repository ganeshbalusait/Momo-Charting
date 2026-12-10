// H/L is the live board's firm default sort (his rule 2026-12-09: "Until other
// columns are sort then H/L sort default, make it hard"). An old saved
// "no sort" opens on H/L, and a column tapped past its two directions goes
// back to H/L instead of leaving the board unsorted. Desktop and phone.

import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { BOARD_STORAGE, boardFor, boardReads, boardReady } from "./scanner-board-fixtures.mjs";

const VIEW = "MomX Scanner";
// What a board left on "no sort" saved before this fix.
const OLD_NO_SORT = { ...BOARD_STORAGE, "momx.scanner.sort.v1:live:bull": JSON.stringify({ key: null, direction: "none" }) };

function readsWithSpread() {
  return {
    ...boardReads(),
    "GET /api/momx-scanner": (read) => {
      const params = new URLSearchParams(read.search);
      const board = boardFor(params.get("list") || "Mag7", params.get("dir") === "bear" ? "bear" : "bull");
      // A different H/L for every row, in an order unlike the feed's own.
      const degrees = [-0.6, 0.9, 0.1, 0.5, -0.2, 0.75, 0.3, -0.9, 0.6, 0.0];
      board.rows = board.rows.map((row, i) => {
        const d = degrees[i % degrees.length];
        return { ...row, highLow: { value: d, degree: d, bg: d > 0.5 ? "dark_green" : d > 0 ? "green" : d < -0.5 ? "dark_red" : d < 0 ? "red" : "gray" } };
      });
      return { json: board };
    },
  };
}

async function hlValues(page) {
  return page.locator("tr.momx-row").evaluateAll((rows) => rows
    .map((tr) => tr.querySelector(".momx-hl-block"))
    .filter(Boolean)
    .map((b) => Number(b.closest("td").title)));
}
const isDesc = (v) => v.every((x, i) => i === 0 || v[i - 1] >= x);
const header = (page, key) => page.locator(`th[data-col='${key}']`).first();

async function checkFirmDefault(app) {
  await boardReady(app.page);
  await app.page.locator("tr.momx-row .momx-hl-block").first().waitFor({ timeout: 10_000 });
  // The old saved "no sort" opens on H/L, high first.
  assert.equal(await header(app.page, "highLow").getAttribute("aria-sort"), "descending");
  const opened = await hlValues(app.page);
  assert.ok(opened.length >= 3 && isDesc(opened), "opens H/L high first: " + opened.join(","));
  // %Chg: high, low, then back to H/L - never unsorted.
  const pct = header(app.page, "pctChange");
  await pct.click();
  assert.equal(await pct.getAttribute("aria-sort"), "descending");
  await pct.click();
  assert.equal(await pct.getAttribute("aria-sort"), "ascending");
  await pct.click();
  assert.equal(await pct.getAttribute("aria-sort"), "none");
  assert.equal(await header(app.page, "highLow").getAttribute("aria-sort"), "descending");
  assert.ok(isDesc(await hlValues(app.page)), "back on H/L high first");
  // H/L itself only flips between its two directions.
  const hl = header(app.page, "highLow");
  await hl.click();
  assert.equal(await hl.getAttribute("aria-sort"), "ascending");
  await hl.click();
  assert.equal(await hl.getAttribute("aria-sort"), "descending");
  assert.deepEqual(app.pageErrors, []);
}

e2eTest("desktop: no column sorted means H/L high first, even after tapping a column three times", async () => {
  await withApp({ view: VIEW, storage: OLD_NO_SORT, fakeReads: readsWithSpread() }, checkFirmDefault);
});

e2eTest("phone: same firm H/L default, nothing cut off", async () => {
  await withApp({ view: VIEW, viewport: PHONE, storage: OLD_NO_SORT, fakeReads: readsWithSpread() }, async (app) => {
    await checkFirmDefault(app);
    assert.equal(await overflowsSideways(app.page), false);
  });
});
