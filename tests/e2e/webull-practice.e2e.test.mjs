// Bot home -> "Webull practice" section (2026-12-01, frontend/src/WebullPractice.jsx): the switch for where
// chart trades go (Off / Cash / Margin / Both, Margin by default), both Webull practice accounts as Webull
// shows them, the app's trades with the simulation under them, today's orders with "Placed in Webull", and the
// red banner when something is unsold at 3:58 PM. The Webull read is canned and the switch's POST is answered
// here, so nothing reaches Webull or the live servers' state.

import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";

const WEBULL_READ = "GET /api/momx-scanner/ticker-trader/webull";
const MODE_WRITE = "POST /api/momx-scanner/ticker-trader/webull-mode";
const DESK_READ = "GET /api/momx-scanner/bot-desk";
const HOME = { "bot.view": "home" };
const SECTION = "[data-testid='bot-view'] [data-testid='bh-root'] [data-testid='webull-practice']";
const tid = (name) => `[data-testid='${name}']`;
const SHOTS = process.env.WEBULL_SHOTS || "";

const order = (id, side, qty, limit, status, extra = {}) => ({
  id, symbol: "NVDA261205C00104000", side, qty, limit, status, filled: 0, price: null, at: "2026-12-01T10:05:12-05:00", ours: true, ...extra });

function view(mode) {
  return {
    mode, keysSet: true, asOf: "2026-12-01T15:58:20-05:00", error: null,
    accounts: [
      { key: "cash", name: "Cash", idTail: "7781", value: 2010.58, cash: 2010.58, buyingPower: 2010.58, dayPl: -12, openPl: 0,
        positions: [], openOrders: [], todayOrders: [order("app-c-1", "BUY", 2, 1.2, "CANCELLED")], error: null, asOf: "2026-12-01T15:58:20-05:00" },
      { key: "margin", name: "Margin", idTail: "4410", value: 5062.66, cash: 3802.1, buyingPower: 7604.2, dayPl: 66, openPl: 24,
        positions: [
          { symbol: "NVDA261205C00104000", qty: 2, cost: 1.2, value: 264, pl: 24, ours: true },
          { symbol: "AAPL261205P00230000", qty: 1, cost: 0.5, value: 40, pl: -10, ours: false, label: "Placed in Webull" },
        ],
        openOrders: [order("app-m-2", "SELL", 2, 1.45, "SUBMITTED")],
        todayOrders: [
          order("app-m-1", "BUY", 3, 1.2, "FILLED", { filled: 3, price: 1.18 }),
          order("app-m-2", "SELL", 2, 1.45, "SUBMITTED"),
          order("wb-9", "BUY", 1, 0.5, "FILLED", { symbol: "AAPL261205P00230000", filled: 1, price: 0.5, ours: false, label: "Placed in Webull" }),
        ], error: null, asOf: "2026-12-01T15:58:20-05:00" },
    ],
    legs: [
      { entryId: "e1", account: "margin", name: "Margin", ticker: "NVDA", side: "CALL", strike: 104, status: "selling", paid: 1.18, filled: 3,
        held: 2, sold: 1, pl: 22, closeReason: null, sim: { status: "open", qty: 3, entry: 1.2, pl: 66 } },
      { entryId: "e3", account: "margin", name: "Margin", ticker: "TSLA", side: "PUT", strike: 340.5, status: "closed", paid: 2, filled: 1,
        held: 0, sold: 0, pl: -12, closeReason: "Closed in Webull", sim: { status: "closed", qty: 1, entry: 2.05, pl: 220 } },
    ],
    unsold: [{ entryId: "e1", account: "margin", name: "Margin", ticker: "NVDA", held: 2, text: "NVDA 104 Call: 2 left in Margin. Check Webull." }],
    // Finished trades (2026-12-02): Your Tickers' tiles and the journal by day.
    history: [
      hist({ entryId: "e3", ticker: "TSLA", side: "PUT", strike: 340.5, paid: 2, filled: 1, pl: -12, closeReason: "Closed in Webull",
        day: "2026-12-01", endedOn: "2026-12-01", openedAt: "2026-12-01T09:45:10-05:00", endedAt: "2026-12-01T11:01:40-05:00" }),
      hist({ entryId: "e0", ticker: "SPY", side: "CALL", strike: 740, paid: 0.5, filled: 2, pl: 50, closeReason: "Sold at +100%",
        day: "2026-11-27", endedOn: "2026-11-27", openedAt: "2026-11-27T09:32:00-05:00", endedAt: "2026-11-27T10:20:00-05:00" }),
      hist({ entryId: "e9", ticker: "LLY", side: "CALL", strike: 900, paid: null, filled: 0, pl: null, status: "cancelled",
        closeReason: "Refused by Webull", buyMessage: "Insufficient buying power",
        day: "2026-11-27", endedOn: "2026-11-27", openedAt: "2026-11-27T09:40:00-05:00", endedAt: "2026-11-27T09:40:02-05:00" }),
    ],
  };
}

function hist(over) {
  return { account: "margin", name: "Margin", expiry: "2026-12-05", qty: 1, sold: over.filled || 0, status: "closed", buyMessage: null, ...over };
}

function fakes() {
  let mode = "margin";
  return {
    fakeReads: {
      [WEBULL_READ]: () => ({ json: view(mode) }),
      [DESK_READ]: { json: { asOf: "2026-12-01T23:00:00-05:00", accounts: {} } },
    },
    fakeWrites: {
      [MODE_WRITE]: (write) => {
        const asked = JSON.parse(write.body || "{}").mode;
        mode = asked;
        return { json: { ok: true, mode: asked } };
      },
    },
  };
}

const text = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();

for (const [label, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${label}: Webull practice shows both accounts, the trades, the orders and the 3:58 banner; the switch saves Cash`, async () => {
    await withApp({ view: "Bot", ...(viewport ? { viewport } : {}), storage: HOME, ...fakes() }, async (app) => {
      const { page } = app;
      const section = page.locator(SECTION);
      await section.locator(tid("wb-account-margin")).waitFor({ timeout: 60_000 });

      // Both cards mirror Webull's own account value.
      assert.ok((await text(section.locator(tid("wb-account-margin")))).includes("$5,062.66"));
      assert.ok((await text(section.locator(tid("wb-account-cash")))).includes("$2,010.58"));
      assert.ok((await text(section.locator(tid("wb-account-margin")))).includes("as of 3:58:20 PM"));

      // The red banner, above the switch.
      const banner = section.locator(tid("wb-unsold"));
      assert.ok((await text(banner)).includes("NVDA 104 Call: 2 left in Margin. Check Webull."));
      const bannerBox = await banner.boundingBox();
      const switchBox = await section.locator("[role='group'][aria-label='Where chart trades go']").boundingBox();
      assert.ok(bannerBox.y < switchBox.y, "the banner sits above the switch");

      // Trades from the app: Webull's result with the simulation under it.
      const legs = section.locator(tid("wb-leg"));
      assert.equal(await legs.count(), 2);
      const closedRow = await text(legs.nth(1));
      assert.ok(closedRow.includes("Closed in Webull"), closedRow);
      assert.ok(closedRow.includes("Simulation: +$220.00"), closedRow);
      assert.ok((await text(legs.nth(0))).includes("Simulation: +$66.00"));

      // Today's orders: his own Webull order carries the pill; the open sell shows once.
      assert.equal(await section.locator(tid("wb-order")).count(), 4);
      assert.equal(await section.locator(`${tid("wb-order")} ${tid("wb-placed")}`).count(), 1);
      assert.ok((await text(section.locator(tid("wb-placed")))).includes("Placed in Webull"));

      if (SHOTS) {
        await page.screenshot({ path: `${SHOTS}/webull-${label}.png` });
        await legs.nth(0).scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${SHOTS}/webull-${label}-trades.png` });
      }

      // Margin is the default; a tap on Cash sends {mode: "cash"} and Cash stays pressed after the re-read.
      assert.equal(await section.locator(tid("wb-mode-margin")).getAttribute("aria-pressed"), "true");
      // The account chart trades go to comes first and is marked (his "It choose margin ... why I see cash", 2026-12-02).
      const order = () => section.locator(".wb-cards > .wb-card").evaluateAll((els) => els.map((el) => el.dataset.testid));
      assert.deepEqual(await order(), ["wb-account-margin", "wb-account-cash"]);
      assert.equal(await section.locator(tid("wb-target")).count(), 1);
      assert.equal((await text(section.locator(`${tid("wb-account-margin")} ${tid("wb-target")}`))), "Chart trades go here");
      await section.locator(tid("wb-mode-cash")).click();
      await page.waitForFunction((sel) => document.querySelector(sel)?.getAttribute("aria-pressed") === "true",
        `${SECTION} ${tid("wb-mode-cash")}`, { timeout: 15_000 });
      const sent = app.writes.filter((w) => w.path === "/api/momx-scanner/ticker-trader/webull-mode");
      assert.equal(sent.length, 1);
      assert.deepEqual(JSON.parse(sent[0].body), { mode: "cash" });
      await page.waitForTimeout(600);
      assert.equal(await section.locator(tid("wb-mode-cash")).getAttribute("aria-pressed"), "true");
      assert.equal(await section.locator(tid("wb-mode-margin")).getAttribute("aria-pressed"), "false");
      assert.deepEqual(await order(), ["wb-account-cash", "wb-account-margin"]);
      assert.equal(await section.locator(`${tid("wb-account-cash")} ${tid("wb-target")}`).count(), 1);
      assert.equal(await section.locator(tid("wb-target")).count(), 1);
      assert.equal(app.writes.length, 1, "the switch tap is the only write");

      // Your Tickers, as on the Ticker trader page (his "See the ticker trade tab ... same page like that", 2026-12-02):
      // four tiles, then the journal by day, newest first, with Webull's own words for a refused buy.
      const tickers = section.locator(tid("wb-tickers"));
      assert.equal(await text(tickers.locator(tid("wb-dash-win"))), "WIN RATE 50% 1 of 2 won");
      assert.equal(await text(tickers.locator(tid("wb-dash-trades"))), "TRADES 3 2 closed · 1 open");
      assert.equal(await text(tickers.locator(tid("wb-dash-best"))), "BEST TICKER SPY +$50.00 worst TSLA −$12.00");
      assert.deepEqual((await tickers.locator(`${tid("wb-day")} .wb-day-head`).allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim()),
        ["Tue, Dec 1 · −$12.00", "Fri, Nov 27 · +$50.00"]);
      const rows = tickers.locator(tid("wb-trade"));
      assert.equal(await rows.count(), 3);
      const tsla = await text(rows.nth(0));
      for (const bit of ["TSLA · Put", "340.5 Put · exp Dec 5 · Margin", "Dec 1, 9:45 → 11:01 ET", "Closed in Webull · 1 contract", "−$12.00", "−6%"]) {
        assert.ok(tsla.includes(bit), `${bit} in ${tsla}`);
      }
      const refusedTrade = await text(rows.nth(2));
      assert.ok(refusedTrade.includes("Refused by Webull · Webull said: Insufficient buying power"), refusedTrade);
      assert.ok(refusedTrade.includes("$0"), refusedTrade);

      assert.equal(await overflowsSideways(page), false);
      assert.deepEqual(app.pageErrors, []);
    });
  });
}

// 2026-12-02: Ganesh's phone was on Bot -> Paper 5 -> Trades and the Webull section was not there; then his
// "Remove paper trade 3 and 5". The Bot page is the panel row, the title and Webull practice, even when an old
// saved choice says Trades, and the Paper 3 / Paper 5 numbers are not even read.
for (const [label, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${label}: the Bot page is Webull practice only, no Paper 3 / Paper 5, even with Trades remembered`, async () => {
    await withApp({ view: "Bot", ...(viewport ? { viewport } : {}), storage: { ...HOME, "bot.homeSection": "trades", "bot.deskAccount": "paper5" },
      ...fakes() }, async (app) => {
      const { page } = app;
      const root = page.locator("[data-testid='bot-view'] [data-testid='bh-root']");
      const section = page.locator(SECTION);
      await section.locator(tid("wb-account-margin")).waitFor({ timeout: 60_000 });
      assert.ok((await text(section.locator(tid("wb-account-margin")))).includes("$5,062.66"));
      assert.ok((await text(section.locator(tid("wb-account-cash")))).includes("$2,010.58"));
      const words = await text(root);
      for (const gone of ["Paper 3", "Paper 5", "Rules bot", "AI bot", "Journal", "Learned", "Scorecard"]) {
        assert.ok(!words.includes(gone), `the Bot page still says ${gone}`);
      }
      assert.equal(await root.locator(".bh-sections, [aria-label='Which bot']").count(), 0);
      assert.deepEqual(await root.locator("[data-testid='bh-panels'] button").allInnerTexts(), ["Bot", "Paper", "Ticker", "Research", "Ask"]);
      assert.equal(app.reads.filter((r) => r.path === "/api/momx-scanner/bot-desk").length, 0, "Paper 3 / 5 numbers are not read");
      assert.equal(await overflowsSideways(page), false);
      assert.deepEqual(app.writes, []);
      assert.deepEqual(app.pageErrors, []);
    });
  });
}

e2eTest("a failed Webull read says so in plain words and keeps the switch shut", async () => {
  await withApp({ view: "Bot", storage: HOME, fakeReads: {
    [WEBULL_READ]: { status: 503, json: { error: "worker not running" } },
    [DESK_READ]: { json: { asOf: "2026-12-01T23:00:00-05:00", accounts: {} } },
  } }, async (app) => {
    const section = app.page.locator(SECTION);
    await section.locator(tid("wb-read-error")).waitFor({ timeout: 60_000 });
    assert.match(await text(section.locator(tid("wb-read-error"))), /^Can't read Webull right now \(\d{1,2}:\d{2}\)\.$/);
    assert.equal(await section.locator(tid("wb-mode-margin")).isDisabled(), true);
    assert.equal(await section.locator(".bh-state.is-cannot").count(), 0, "no red wall");
    assert.deepEqual(app.writes, []);
    assert.deepEqual(app.pageErrors, []);
  });
});

e2eTest("without Webull keys the cards say the keys are not set", async () => {
  await withApp({ view: "Bot", storage: HOME, fakeReads: {
    [WEBULL_READ]: { json: { ...view("margin"), keysSet: false, error: "Webull keys are not set", legs: [], unsold: [] } },
    [DESK_READ]: { json: { asOf: "2026-12-01T23:00:00-05:00", accounts: {} } },
  } }, async (app) => {
    const section = app.page.locator(SECTION);
    await section.locator(tid("wb-nokeys")).waitFor({ timeout: 60_000 });
    assert.equal(await text(section.locator(tid("wb-nokeys"))), "Webull practice keys are not set.");
    assert.equal(await section.locator(tid("wb-account-margin")).count(), 0);
    assert.deepEqual(app.pageErrors, []);
  });
});

const STOP_WRITE = "POST /api/momx-scanner/ticker-trader/webull-stop";

for (const [label, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${label}: Stop on a live Webull trade sends its entry id; finished trades say why they ended`, async () => {
    let stopped = false;
    const refused = { entryId: "e4", account: "cash", name: "Cash", ticker: "AMD", side: "CALL", strike: 150, status: "cancelled", paid: null,
      filled: 0, held: 0, sold: 0, pl: null, closeReason: "Refused by Webull", buy: { status: "REFUSED", message: "Insufficient buying power" },
      events: [], sim: null };
    const read = () => {
      const v = view("margin");
      v.legs = [...v.legs, refused];
      if (stopped) v.legs[0] = { ...v.legs[0], stopAsked: true, sellAll: true };
      return { json: v };
    };
    await withApp({ view: "Bot", ...(viewport ? { viewport } : {}), storage: HOME,
      fakeReads: { [WEBULL_READ]: read, [DESK_READ]: { json: { asOf: "2026-12-01T23:00:00-05:00", accounts: {} } } },
      fakeWrites: { [STOP_WRITE]: () => { stopped = true; return { json: { ok: true } }; } } }, async (app) => {
      const { page } = app;
      const section = page.locator(SECTION);
      await section.locator(tid("wb-leg")).first().waitFor({ timeout: 60_000 });
      const legs = section.locator(tid("wb-leg"));
      assert.equal(await legs.count(), 3);
      // Only the live NVDA leg offers Stop.
      assert.equal(await section.locator(tid("wb-leg-stop")).count(), 1);
      assert.equal(await legs.nth(0).locator(tid("wb-leg-stop")).count(), 1);
      const refusedRow = await text(legs.nth(2));
      assert.ok(refusedRow.includes("Refused by Webull"), refusedRow);
      assert.ok(refusedRow.includes("Webull said: Insufficient buying power"), refusedRow);

      await legs.nth(0).locator(tid("wb-leg-stop")).click();
      await page.waitForFunction((sel) => !document.querySelector(sel), `${SECTION} ${tid("wb-leg-stop")}`, { timeout: 15_000 });
      const sent = app.writes.filter((w) => w.path === "/api/momx-scanner/ticker-trader/webull-stop");
      assert.equal(sent.length, 1);
      assert.deepEqual(JSON.parse(sent[0].body), { entryId: "e1" });
      assert.ok((await text(legs.nth(0))).includes("Selling all"));
      assert.equal(app.writes.length, 1);
      assert.equal(await overflowsSideways(page), false);
      assert.deepEqual(app.pageErrors, []);
    });
  });
}

e2eTest("a refused Stop says why in plain words and keeps the button", async () => {
  await withApp({ view: "Bot", storage: HOME,
    fakeReads: { [WEBULL_READ]: { json: view("margin") }, [DESK_READ]: { json: { asOf: "2026-12-01T23:00:00-05:00", accounts: {} } } },
    fakeWrites: { [STOP_WRITE]: { json: { ok: false, error: "That trade is already finished." } } } }, async (app) => {
    const section = app.page.locator(SECTION);
    await section.locator(tid("wb-leg-stop")).waitFor({ timeout: 60_000 });
    await section.locator(tid("wb-leg-stop")).click();
    await section.locator(tid("wb-stop-error")).waitFor({ timeout: 15_000 });
    assert.equal(await text(section.locator(tid("wb-stop-error"))), "That trade is already finished.");
    assert.equal(await section.locator(tid("wb-leg-stop")).isDisabled(), false);
    assert.deepEqual(app.pageErrors, []);
  });
});
