// The saved VCP scan, end to end (2026-12-06). Ganesh, away from the PC:
// "Vcp should see" / "I don't see it on app". The scanner worker on the PC
// predates the VCP code and only an admin prompt there can restart it, so its
// lists have no VCP entry. scripts/vcp_snapshot.py saves the two VCP lists to
// /vcp-snapshot.json; the panel offers that file as a "saved scan" until the
// worker serves VCP itself.
// The lists are fixtures (fakeReads) shaped like the OLD worker's reply (no
// VCP entry), and the snapshot file is answered by a route, so nothing here
// depends on the market or on the real file on disk.

import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { STAMP, boardReads, boardReady } from "./scanner-board-fixtures.mjs";

const VIEW = "MomX Scanner";
const PICKER = ".momx-picker[role='dialog'][aria-label='Watchlists']";
const BLOCK = "[data-testid='momx-vcp']";
const SAVED_PICK = "[data-testid='momx-picker-saved'] .momx-picker-saved-pick";

const entry = (name, count, extra = {}) => ({ name, count, builtAt: STAMP, warming: false, builtIn: true, derived: false, ...extra });

function setup(overrides = {}) {
  return {
    status: "near", trendOk: true, rs: 82, pivot: 85.32, entry: 85.33, close: 83.38, distancePct: -2.3, extended: false,
    contractions: [
      { from: "2026-09-24", fromPrice: 85.32, to: "2026-10-09", toPrice: 73.5, depthPct: 13.8 },
      { from: "2026-10-27", fromPrice: 84.9, to: "2026-11-06", toPrice: 79.5, depthPct: 6.4 },
      { from: "2026-11-20", fromPrice: 85.1, to: "2026-11-26", toPrice: 81.3, depthPct: 4.5 },
    ],
    baseStart: "2026-09-24", baseBars: 50, volumeRatio: 0.67, volumeDry: true, avgVolume: 6_400_000,
    breakoutVolume: 8_960_000, todayVolumeRatio: null, breakoutPeriod: null,
    stop: 79.43, stopPct: 6.9, target2R: 97.12, target20: 102.38, exitMa: 80.95, exitMaLabel: "50-day",
    ...overrides,
  };
}

const MARKET = {
  ok: false,
  symbols: {
    SPY: { close: 728.08, ema: 730.75, above: false, period: "2026-12" },
    QQQ: { close: 654.41, ema: 676.6, above: false, period: "2026-12" },
  },
};

// What scripts/vcp_snapshot.py writes: the worker's own two list entries.
function snapshotFile() {
  const list = (tf, setups) => ({
    name: `VCP ${tf}`, count: Object.values(setups).filter((s) => s.trendOk).length, builtIn: true, derived: true,
    vcp: true, saved: true, timeframe: tf, timeframes: ["Daily", "Weekly"], vcpSetups: setups, market: MARKET,
  });
  return {
    savedAt: "2026-12-06T13:09:45+00:00",
    periods: { Monthly: "2026-12", Weekly: "2026-11-30", Daily: "2026-12-04" },
    watchlistCount: 370,
    lists: [
      list("Daily", {
        DAL: setup(),
        WRBY: setup({ trendOk: false, status: "testing", pivot: 18.4, entry: 18.41, close: 18.3, distancePct: -0.5, stop: 16.93, target2R: 21.36, target20: 22.08, exitMa: 17.1 }),
      }),
      list("Weekly", {
        RTX: setup({ trendOk: false, status: "testing", pivot: 180.5, entry: 180.51, close: 179.9, distancePct: -0.3, baseBars: 14, exitMaLabel: "10-week", stop: 166.06, target2R: 209.4, target20: 216.6, exitMa: 170.3 }),
      }),
    ],
  };
}

// The OLD worker's lists: no VCP entry. withVcp = the worker after its restart.
function workerLists({ withVcp = false } = {}) {
  const lists = [entry("Mag7", 10), entry("Watchlist", 370), entry("Monthly Bull Breakout", 2, { derived: true, breakout: "up", timeframe: "Monthly", timeframes: ["Monthly", "Weekly", "Daily"] })];
  if (withVcp) {
    lists.push(entry("VCP Daily", 1, { derived: true, vcp: true, timeframe: "Daily", timeframes: ["Daily", "Weekly"], market: MARKET, vcpSetups: { DAL: setup() } }));
  }
  return { active: "Mag7", maxLists: 6, lists };
}

const storage = { "momx.scanner.activeList": "Mag7", "momx-auto-cards-on": "0" };

// Answer the static file, then reload so the panel's first read gets it.
async function serveSnapshot(app, body = snapshotFile()) {
  await app.context.route("**/vcp-snapshot.json", (route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify(body),
  }));
  await app.page.reload({ waitUntil: "domcontentloaded" });
  await boardReady(app.page);
}

async function openPicker(page) {
  await page.locator(".momx-listbtn").click();
  const picker = page.locator(PICKER);
  await picker.waitFor({ timeout: 10_000 });
  return picker;
}

const rowTexts = async (page) => (await page.locator(`${BLOCK} [data-testid='momx-vcp-row']`).allInnerTexts())
  .map((text) => text.replace(/\s+/g, " ").trim());

const vcpBoardReads = (reads) => reads.filter((read) => read.path === "/api/momx-scanner" && /list=VCP/.test(read.search));

e2eTest("while the scanner has no VCP list, the picker offers the saved scan and it shows every setup", async () => {
  await withApp({ view: VIEW, storage, fakeReads: boardReads({ lists: () => workerLists() }) }, async (app) => {
    await serveSnapshot(app);
    const picker = await openPicker(app.page);
    // The server's lists are unchanged; the saved scan sits apart from them.
    assert.deepEqual(await picker.locator(".momx-picker-name").allInnerTexts(), ["Mag7", "Watchlist", "Monthly Bull Breakout"]);
    const pick = picker.locator(SAVED_PICK);
    assert.equal((await pick.locator(".momx-picker-saved-name").innerText()).trim(), "VCP Daily");
    assert.equal((await pick.locator(".momx-picker-saved-count").innerText()).trim(), "1");
    assert.match(await pick.locator(".momx-picker-saved-asof").innerText(), /saved scan · Fri close/);
    await pick.click();
    await picker.waitFor({ state: "detached", timeout: 10_000 });

    assert.equal((await app.page.locator(".momx-listbtn-name").innerText()).trim(), "VCP Daily");
    assert.equal((await app.page.locator(".momx-listbtn [data-testid='momx-listbtn-saved']").innerText()).trim().toLowerCase(), "saved");
    // Cyan, never the amber of "building" (a skin rule on .momx-tab-state once turned it amber).
    assert.equal(await app.page.locator("[data-testid='momx-listbtn-saved']").evaluate((el) => getComputedStyle(el).color), "rgb(34, 211, 238)");
    const block = app.page.locator(BLOCK);
    await block.waitFor({ timeout: 10_000 });
    const note = block.locator("[data-testid='momx-vcp-saved']");
    assert.match(await note.innerText(), /Saved scan — bars to Fri Dec 4 close, saved Sun Dec 6 8:09 AM ET/);
    assert.match(await note.innerText(), /takes its place by itself once the scanner restarts/);
    assert.equal((await block.locator("[data-testid='momx-vcp-market']").innerText()).trim(), "Market filter: RED");
    const rows = await rowTexts(app.page);
    assert.equal(rows.length, 2);
    assert.match(rows[0], /^DAL Near pivot .*85\.33 pivot 85\.32 .*79\.43 .*97\.12 2R · \+20% 102\.38 close < 50-day 80\.95/);
    assert.match(rows[1], /^WRBY Testing pivot/);
    assert.equal(await block.locator("tbody.is-shape [data-testid='momx-vcp-row']").count(), 1);
    // The board under it is put away: no scanner rows, no Mag7 board under a VCP label.
    assert.equal(await app.page.locator("tr.momx-row").count(), 0);
    // Neither Live nor History is on screen, so neither tab reads as selected.
    assert.equal(await app.page.locator(".momx-seg .momx-segbtn.is-active").count(), 0);
    assert.deepEqual(await app.page.locator(".momx-seg [role='tab']").evaluateAll((tabs) => tabs.map((t) => t.getAttribute("aria-selected"))), ["false", "false"]);
    // Nothing asked the scanner for a list it does not have.
    assert.deepEqual(vcpBoardReads(app.reads), []);

    // Daily -> Weekly is local: the saved file holds both, nothing is sent.
    const dropdown = app.page.locator("[data-testid='momx-ema-tf']");
    assert.equal(await dropdown.inputValue(), "Daily");
    assert.deepEqual(await dropdown.locator("option").allInnerTexts(), ["Daily", "Weekly"]);
    await dropdown.selectOption("Weekly");
    await app.page.waitForFunction(() => document.querySelector(".momx-listbtn-name")?.textContent.trim() === "VCP Weekly", null, { timeout: 10_000 });
    const weekly = await rowTexts(app.page);
    assert.equal(weekly.length, 1);
    assert.match(weekly[0], /^RTX Testing pivot .*close < 10-week 170\.30/);
    assert.match(await block.locator(".momx-breakout-note").innerText(), /Weekly VCP/);
    assert.deepEqual(app.writes.filter((write) => write.path === "/api/momx-scanner/ema-timeframe"), []);

    // Picking a real list closes the saved scan and the board comes back.
    const again = await openPicker(app.page);
    assert.match(await again.locator(SAVED_PICK).getAttribute("class"), /is-active/);
    await again.locator(".momx-picker-list li").filter({ hasText: /^Mag7/ }).locator(".momx-picker-pick").click();
    await app.page.waitForFunction(() => document.querySelector(".momx-listbtn-name")?.textContent.trim() === "Mag7", null, { timeout: 10_000 });
    await app.page.locator("tr.momx-row").first().waitFor({ timeout: 15_000 });
    assert.equal(await app.page.locator(BLOCK).count(), 0);
    assert.equal(await app.page.locator("[data-testid='momx-listbtn-saved']").count(), 0);
    assert.deepEqual(vcpBoardReads(app.reads), []);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("once the scanner serves VCP itself, the saved scan is not offered", async () => {
  await withApp({ view: VIEW, storage, fakeReads: boardReads({ lists: () => workerLists({ withVcp: true }) }) }, async (app) => {
    await serveSnapshot(app);
    const picker = await openPicker(app.page);
    assert.deepEqual(await picker.locator(".momx-picker-name").allInnerTexts(), ["Mag7", "Watchlist", "Monthly Bull Breakout", "VCP Daily"]);
    assert.equal(await picker.locator("[data-testid='momx-picker-saved']").count(), 0);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("an open saved scan hands over to the live VCP list when the scanner restarts", async () => {
  let restarted = false;
  await withApp({ view: VIEW, storage, fakeReads: boardReads({ lists: () => workerLists({ withVcp: restarted }) }) }, async (app) => {
    await serveSnapshot(app);
    const picker = await openPicker(app.page);
    await picker.locator(SAVED_PICK).click();
    await app.page.locator(`${BLOCK} [data-testid='momx-vcp-saved']`).waitFor({ timeout: 10_000 });
    restarted = true;
    // The next lists poll carries VCP Daily: the live list opens in its place.
    await app.page.waitForFunction(() => !document.querySelector("[data-testid='momx-vcp-saved']")
      && document.querySelector(".momx-listbtn-name")?.textContent.trim() === "VCP Daily", null, { timeout: 45_000 });
    assert.equal(await app.page.locator("[data-testid='momx-listbtn-saved']").count(), 0);
    await app.page.locator(BLOCK).waitFor({ timeout: 10_000 });
    await app.page.waitForFunction(() => document.querySelectorAll("[data-testid='momx-vcp-row']").length === 1, null, { timeout: 10_000 });
    assert.ok(vcpBoardReads(app.reads).length > 0, "the live VCP board is read from the scanner");
    assert.deepEqual(app.pageErrors, []);
  });
}, { timeout: 240_000 });

e2eTest("a missing file (the preview server answers index.html) offers nothing and breaks nothing", async () => {
  await withApp({ view: VIEW, storage, fakeReads: boardReads({ lists: () => workerLists() }) }, async (app) => {
    await app.context.route("**/vcp-snapshot.json", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><html></html>" }));
    await app.page.reload({ waitUntil: "domcontentloaded" });
    await boardReady(app.page);
    const picker = await openPicker(app.page);
    assert.equal(await picker.locator("[data-testid='momx-picker-saved']").count(), 0);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("on a phone the saved scan fits the screen", async () => {
  await withApp({ view: VIEW, viewport: PHONE, storage, fakeReads: boardReads({ lists: () => workerLists() }) }, async (app) => {
    await serveSnapshot(app);
    const picker = await openPicker(app.page);
    const pickBox = await picker.locator(SAVED_PICK).boundingBox();
    assert.ok(pickBox && pickBox.x >= 0 && pickBox.x + pickBox.width <= PHONE.width + 1, `saved pick at ${JSON.stringify(pickBox)}`);
    await picker.locator(SAVED_PICK).click();
    const note = app.page.locator(`${BLOCK} [data-testid='momx-vcp-saved']`);
    await note.waitFor({ timeout: 10_000 });
    for (const selector of [`${BLOCK} [data-testid='momx-vcp-saved']`, `${BLOCK} [data-testid='momx-vcp-market']`, "[data-testid='momx-ema-tf']", ".momx-listbtn"]) {
      const box = await app.page.locator(selector).first().boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= PHONE.width + 1, `${selector} at ${JSON.stringify(box)} is cut off`);
    }
    const ticker = await app.page.locator(`${BLOCK} [data-testid='momx-vcp-ticker']`).first().boundingBox();
    assert.ok(ticker && ticker.x >= 0 && ticker.x + ticker.width <= PHONE.width, "the first ticker is on screen");
    assert.equal(await overflowsSideways(app.page), false);
    await app.page.screenshot({ path: process.env.E2E_SHOT_DIR ? `${process.env.E2E_SHOT_DIR}/vcp-saved-phone.png` : undefined });
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("adding a list while the saved scan is open opens the new list and says so", async () => {
  let created = false;
  const lists = () => {
    const doc = workerLists();
    if (created) doc.lists.push({ ...entry("Momentum", 0), builtIn: false });
    return doc;
  };
  const fakeWrites = { "POST /api/momx-scanner/lists/create": () => {
    created = true;
    return { json: { ok: true, list: "Momentum", created: true, universe: [], universeCount: 0 } };
  } };
  await withApp({ view: VIEW, storage, fakeReads: boardReads({ lists }), fakeWrites }, async (app) => {
    await serveSnapshot(app);
    let picker = await openPicker(app.page);
    await picker.locator(SAVED_PICK).click();
    await app.page.locator(`${BLOCK} [data-testid='momx-vcp-saved']`).waitFor({ timeout: 10_000 });
    picker = await openPicker(app.page);
    await picker.locator(".momx-picker-new input[aria-label='New list name']").fill("Momentum");
    await picker.getByRole("button", { name: "Add list" }).click();
    await app.page.locator(".momx-banner.is-notice", { hasText: "Created Momentum." }).waitFor({ timeout: 10_000 });
    await app.page.waitForFunction(() => document.querySelector(".momx-listbtn-name")?.textContent.trim() === "Momentum", null, { timeout: 10_000 });
    assert.equal(await app.page.locator("[data-testid='momx-vcp-saved']").count(), 0);
    assert.equal(await app.page.locator("[data-testid='momx-listbtn-saved']").count(), 0);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("a saved Weekly scan hands over to the live list on Weekly too", async () => {
  let restarted = false;
  let tf = "Daily";
  const lists = () => {
    const doc = workerLists({ withVcp: restarted });
    if (restarted && tf === "Weekly") {
      const vcpEntry = doc.lists.find((item) => item.vcp);
      Object.assign(vcpEntry, { name: "VCP Weekly", timeframe: "Weekly", count: 0, vcpSetups: { RTX: setup({ trendOk: false, status: "testing", exitMaLabel: "10-week" }) } });
    }
    doc.active = restarted ? `VCP ${tf}` : "Mag7";
    return doc;
  };
  const fakeWrites = { "POST /api/momx-scanner/ema-timeframe": () => {
    tf = "Weekly";
    return { json: { ok: true, list: "VCP Weekly", previous: "VCP Daily", active: "VCP Weekly" } };
  } };
  await withApp({ view: VIEW, storage, fakeReads: boardReads({ lists }), fakeWrites }, async (app) => {
    await serveSnapshot(app);
    const picker = await openPicker(app.page);
    await picker.locator(SAVED_PICK).click();
    await app.page.locator("[data-testid='momx-ema-tf']").selectOption("Weekly");
    await app.page.waitForFunction(() => document.querySelector(".momx-listbtn-name")?.textContent.trim() === "VCP Weekly", null, { timeout: 10_000 });
    assert.equal(app.writes.length, 0, "switching the saved scan sends nothing");
    restarted = true;
    // The worker comes back serving VCP Daily (its own saved chart): the app opens it and asks for Weekly.
    await app.page.waitForFunction(() => !document.querySelector("[data-testid='momx-vcp-saved']")
      && document.querySelector(".momx-listbtn-name")?.textContent.trim() === "VCP Weekly", null, { timeout: 60_000 });
    const sent = app.writes.filter((write) => write.path === "/api/momx-scanner/ema-timeframe");
    assert.equal(sent.length, 1);
    assert.deepEqual(JSON.parse(sent[0].body), { vcp: true, timeframe: "Weekly" });
    assert.equal(await app.page.locator("[data-testid='momx-listbtn-saved']").count(), 0);
    assert.deepEqual(app.pageErrors, []);
  });
}, { timeout: 240_000 });
