import assert from "node:assert/strict";
import { test } from "node:test";

import { listAsOfLabel } from "./momxListAsOf.js";

// 2026-12-04 ("lists look stale"): the WATCHLISTS picker shows when each
// list's data is from, and turns the time amber when it is more than five
// minutes old during market hours.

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

test("more than 5 minutes old in market hours turns amber", () => {
  assert.deepEqual(
    listAsOfLabel("2026-12-04T16:22:00Z", Date.parse("2026-12-04T16:30:00Z")),
    { text: "11:22 AM", stale: true },
  );
});

test("exactly 5 minutes old is not yet amber", () => {
  assert.equal(listAsOfLabel("2026-12-04T16:22:00Z", Date.parse("2026-12-04T16:27:00Z")).stale, false);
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
