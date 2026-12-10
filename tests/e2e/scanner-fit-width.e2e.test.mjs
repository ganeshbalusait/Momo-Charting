// The scanner board fits the screen (2026-12-10, his asks: "all columns need
// to fit it to any desktop/monitors", hide "Record", and for Fresh "give me
// option resize ... its too small for me i cannot see").
//
// Desktop: no Record column, Fresh is a set width with its text wrapping, the
// board is drawn just small enough that nothing scrolls sideways (never below
// the readable 0.75), the frozen Symbol column never slides over Industry, and
// dragging Fresh's edge widens it, saves it, and leaves sort and order alone.
// Phone: the full-size table and its sideways scroll stay as they were.

import assert from "node:assert/strict";

import { PHONE, e2eTest, withApp } from "./harness.mjs";
import { BOARD_STORAGE, boardFor, boardReads, boardReady, liveHeaderKeys } from "./scanner-board-fixtures.mjs";

const VIEW = "MomX Scanner";
const LAPTOP = { width: 1280, height: 800 };
const WIDE = { width: 1536, height: 864 };
const MINUTES_AGO = (m) => new Date(Date.now() - m * 60_000).toISOString();
const LIVE = "table.momx-table:not(.momx-history-table):not(.momx-other-side-table):not(.momx-find-table)";

// A long Fresh story on every row: the text that made Fresh ~660px wide.
function readsWithLongFresh() {
  return {
    ...boardReads(),
    "GET /api/momx-scanner": (read) => {
      const params = new URLSearchParams(read.search);
      const board = boardFor(params.get("list") || "Mag7", params.get("dir") === "bear" ? "bear" : "bull");
      board.rows = board.rows.map((row) => ({
        ...row,
        industry: "Semiconductors and equipment",
        gradeFresh: {
          icons: ["RVOL", "ADX", "SKIT"],
          timeline: [
            { what: "RVOL 5m 3.0", at: MINUTES_AGO(2) },
            { what: "ADX 5m bull cross (ADX 17)", at: MINUTES_AGO(7) },
            { what: "SKIT 2h-G cross up through the daily cloud", at: MINUTES_AGO(9) },
          ],
        },
      }));
      return { json: board };
    },
  };
}

async function boardBox(page) {
  return page.evaluate((live) => {
    const view = document.querySelector(".momx-scanner-view");
    const table = document.querySelector(live);
    const box = table.closest(".momx-table-scroll");
    return { fit: Number(box.dataset.fit), scrollWidth: view.scrollWidth, clientWidth: view.clientWidth };
  }, LIVE);
}

async function freshWidth(page) {
  return page.locator(`${LIVE} th[data-col='fresh']`).evaluate((th) => th.offsetWidth);
}

async function fittedBoard(page) {
  await boardReady(page);
  // The fit runs once the rows are in; wait for its mark.
  await page.waitForFunction((live) => {
    const t = document.querySelector(live);
    return t && t.closest(".momx-table-scroll")?.dataset.fit && t.querySelectorAll("tbody tr.momx-row").length > 0;
  }, LIVE, { timeout: 30_000 });
  await page.waitForTimeout(300); // one more resize pass after the widest row lands
}

for (const viewport of [WIDE, LAPTOP]) {
  e2eTest(`desktop ${viewport.width}: no Record, Fresh wraps, and every column is on screen`, async () => {
    await withApp({ view: VIEW, viewport, storage: BOARD_STORAGE, fakeReads: readsWithLongFresh() }, async (app) => {
      const page = app.page;
      await fittedBoard(page);
      const keys = await liveHeaderKeys(page, LIVE);
      assert.ok(!keys.includes("jev"), "Record is hidden");
      assert.ok(keys.includes("fresh") && keys.includes("skittles.M"), "every other column is still there");

      assert.equal(await freshWidth(page), 180);
      const cell = page.locator(`${LIVE} tbody tr.momx-row td[data-col='fresh']`).first();
      const text = await cell.innerText();
      assert.match(text, /ADX 5m bull cross \(ADX 17\)/, "the whole Fresh story is in the cell");
      const lineBox = await cell.evaluate((td) => ({ h: td.scrollHeight, w: td.scrollWidth, cw: td.clientWidth }));
      assert.ok(lineBox.h > 30, "the text wraps onto more lines");
      assert.ok(lineBox.w <= lineBox.cw + 1, "and does not spill past the column");

      const fit = await boardBox(page);
      assert.ok(fit.fit <= 1 && fit.fit >= 0.75, `zoom ${fit.fit} stays readable`);
      if (fit.fit > 0.75) {
        assert.ok(fit.scrollWidth <= fit.clientWidth, `no sideways scroll (${fit.scrollWidth} > ${fit.clientWidth})`);
      }

      // Frozen Industry + Symbol: scrolled sideways, Symbol starts where Industry ends.
      await page.evaluate(() => { document.querySelector(".momx-scanner-view").scrollLeft = 400; });
      await page.waitForTimeout(200);
      const edges = await page.evaluate((live) => {
        const t = document.querySelector(live);
        const ind = t.querySelector("tbody tr.momx-row td[data-col='industry']").getBoundingClientRect();
        const sym = t.querySelector("tbody tr.momx-row td.momx-col-symbol").getBoundingClientRect();
        return { indRight: ind.right, symLeft: sym.left };
      }, LIVE);
      assert.ok(edges.symLeft >= edges.indRight - 1.5, `Symbol (${edges.symLeft}) does not cover Industry (ends ${edges.indRight})`);
      assert.deepEqual(app.pageErrors, []);
    });
  });
}

e2eTest("dragging Fresh's edge widens it, saves it, and changes neither sort nor column order", async () => {
  await withApp({ view: VIEW, viewport: WIDE, storage: BOARD_STORAGE, fakeReads: readsWithLongFresh() }, async (app) => {
    const page = app.page;
    await fittedBoard(page);
    const before = { keys: await liveHeaderKeys(page, LIVE), sorted: await page.locator(`${LIVE} th.is-sorted`).getAttribute("data-col") };
    const handle = page.locator(`${LIVE} th[data-col='fresh'] .momx-col-resize`);
    const box = await handle.boundingBox();
    const { fit } = await boardBox(page);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 6 });
    await page.mouse.up();
    const widened = await freshWidth(page);
    assert.ok(Math.abs(widened - Math.round(180 + 60 / fit)) <= 2, `Fresh is ${widened}px after a 60px drag at zoom ${fit}`);
    assert.equal(await page.evaluate(() => localStorage.getItem("momx.scanner.freshWidth")), String(widened));
    assert.deepEqual(await liveHeaderKeys(page, LIVE), before.keys, "no column moved");
    assert.equal(await page.locator(`${LIVE} th.is-sorted`).getAttribute("data-col"), before.sorted, "the sort did not change");
    const after = await boardBox(page);
    if (after.fit > 0.75) assert.ok(after.scrollWidth <= after.clientWidth, "the board refits around the wider Fresh");
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("a saved Fresh width comes back, and Record shown again from the menu stays shown", async () => {
  const keys = ["industry", "symbol", "setup", "fresh", "pctChange", "price", "spread", "news", "jev", "event"];
  const storage = {
    ...BOARD_STORAGE,
    "momx.scanner.freshWidth": "300",
    "momx.scanner.columnLayout": JSON.stringify({ version: 1, order: keys, hidden: [], seenHidden: ["jev"] }),
  };
  await withApp({ view: VIEW, viewport: WIDE, storage, fakeReads: readsWithLongFresh() }, async (app) => {
    await fittedBoard(app.page);
    assert.equal(await freshWidth(app.page), 300);
    assert.ok((await liveHeaderKeys(app.page, LIVE)).includes("jev"), "his own choice to show Record is kept");
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("phone: the full-size table keeps its sideways scroll, Record hidden there too", async () => {
  await withApp({ view: VIEW, viewport: PHONE, storage: BOARD_STORAGE, fakeReads: readsWithLongFresh() }, async (app) => {
    const page = app.page;
    await fittedBoard(page);
    const fit = await boardBox(page);
    assert.equal(fit.fit, 1, "never shrunk on a phone");
    assert.ok(fit.scrollWidth > fit.clientWidth, "the wide table still pans sideways");
    assert.ok(!(await liveHeaderKeys(page, LIVE)).includes("jev"));
    assert.deepEqual(app.pageErrors, []);
  });
});
