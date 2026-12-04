import assert from "node:assert/strict";
import { test } from "node:test";

import { listAsOfLabel } from "./momxListAsOf.js";

// 2026-12-04 ("lists look stale"): the WATCHLISTS picker shows when each
// list's data is from, and turns the time amber when its newest bar is more
// than 15 minutes old during market hours (about two missed refreshes).

test("a list still building shows no time", () => {
  assert.equal(listAsOfLabel(null, Date.parse("2026-12-04T16:24:00Z")), null);
  assert.equal(listAsOfLabel(undefined, Date.parse("2026-12-04T16:24:00Z")), null);
});

test("an unreadable time shows no time, never 'Invalid Date'", () => {
  assert.equal(listAsOfLabel("garbage", Date.parse("2026-12-04T16:24:00Z")), null);
});

test("a fresh list in market hours: ET clock time, grey", () => {
  // 11:22 ET data read at 11:24 ET on a Friday.
  assert.deepEqual(
    listAsOfLabel("2026-12-04T16:22:00Z", Date.parse("2026-12-04T16:24:00Z")),
    { text: "11:22 AM", stale: false },
  );
});

test("a healthy off-screen list is not amber", () => {
  // The time is the newest 5m bar's START, and a list off screen refreshes
  // about every 5 minutes: an 11:15 bar read at 11:26 is the normal case.
  assert.deepEqual(
    listAsOfLabel("2026-12-04T16:15:00Z", Date.parse("2026-12-04T16:26:00Z")),
    { text: "11:15 AM", stale: false },
  );
});

test("exactly 15 minutes old is not yet amber", () => {
  assert.equal(listAsOfLabel("2026-12-04T16:15:00Z", Date.parse("2026-12-04T16:30:00Z")).stale, false);
});

test("more than 15 minutes old in market hours turns amber", () => {
  // Two missed refreshes: something is wrong with this list.
  assert.deepEqual(
    listAsOfLabel("2026-12-04T16:15:00Z", Date.parse("2026-12-04T16:31:00Z")),
    { text: "11:15 AM", stale: true },
  );
});

test("Friday's close read on Saturday stays grey", () => {
  assert.deepEqual(
    listAsOfLabel("2026-12-04T20:59:00Z", Date.parse("2026-12-05T15:00:00Z")),
    { text: "3:59 PM", stale: false },
  );
});

test("an hour old before the open stays grey", () => {
  // 07:00 ET data read at 08:00 ET on a weekday.
  assert.equal(listAsOfLabel("2026-12-04T12:00:00Z", Date.parse("2026-12-04T13:00:00Z")).stale, false);
});

test("after the 16:00 close stays grey", () => {
  assert.equal(listAsOfLabel("2026-12-04T20:00:00Z", Date.parse("2026-12-04T21:30:00Z")).stale, false);
});
