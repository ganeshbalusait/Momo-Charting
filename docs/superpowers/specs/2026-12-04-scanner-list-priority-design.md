# Scanner list priority + "as of" time in the list picker

Date: 2026-12-04 (ET). Size: small change.

## Why

Ganesh: scanner lists "look stale". He set the order he cares about:
1. Mag7  2. Watchlist  3. Liquid Movers  4. Bull Breakout / Bear Breakout.

## What changes

1. **Refresh priority** (`momx/service.py`, `LIST_PRIORITY` / `_priority_rank`).
   New order: Mag7 → Watchlist → Liquid Movers → Bull Breakout → Bear Breakout
   → 21 EMA Touch → 50 EMA Touch → the list on screen → everything else.
   The breakout lists keep their slot whichever timeframe (Daily / Weekly /
   Monthly) is picked, the same way the EMA lists already do
   (via `monthly_breakout.parse_name`).
2. **"As of" time in the WATCHLISTS picker** (`frontend/src/MomxScannerPanel.jsx`).
   Each row shows when that list's results were built, e.g. `Liquid Movers 230 · 11:22 AM`.
   The server already sends `builtAt` per list (`service.list_entries`); only the
   screen is missing it. Rows still building keep the existing "building" tag.

## Approaches considered

- **Reorder only + as-of time (chosen).** Cheap, no extra laptop load. Honest
  limit: priority only orders the big lists (50+ tickers) when two are due at
  once. It helps Liquid Movers; it does nothing for small lists such as the
  breakouts (29 and 1 tickers), which never wait in that line.
- Reorder and refresh the top four every ~60 s even when off screen (today an
  off-screen list refreshes at most every 5 min). Rejected for now: more load,
  and the Watchlist was slowed to a 30 s rest this morning because the app was
  crawling. Revisit per list if the as-of times prove a list is stale.
- Measure for a session before changing anything. Folded in: the as-of time
  *is* the measurement, visible every day.

## Not doing

- No change to the dropdown's order, to refresh speeds, or to the chart
  pre-load order (`BOARD_PREWARM_FILE_ORDER`).
- No change to which tickers are in any list.

## Calls I made (Ganesh can overrule)

- EMA lists drop to after the breakouts (they were #3 and #4).
- Time shown as an ET clock time in the same style as the header (`11:22 AM`),
  not "3m ago", so it matches the clock he already reads.
- The time turns amber when it is more than 15 minutes old during market
  hours (09:30-16:00 ET), so a stale list stands out without reading every
  time. Plain grey otherwise. (Was 5 minutes; changed after review: the time
  is the newest 5m bar's start and off-screen lists refresh about every 5 min,
  so 5 would have painted healthy lists amber all day.)
- No bar time means no time shown - never the build time, which would label
  a dead feed fresh.

## For the builder

- Check that `builtAt` for Liquid Movers (which borrows the Watchlist's scan)
  is the time of the scan data, not just the time it was re-labelled. If it is
  the borrow time, show the scan time instead, or the picker would say fresh
  when the data is not.
- `MomxScannerPanel.jsx` has uncommitted edits from another session; commit
  only this change's paths.
- Tests (house rule, all three layers): unit for the new rank order including
  breakout timeframe switching; unit for the as-of formatting and amber rule;
  integration over the list-entries route showing `builtAt`; e2e opening the
  picker at desktop and phone width and seeing the times. Add to
  `tests/FEATURE_TESTS.md`. Release-note entry at the top of
  `frontend/public/release-notes.json`. Full suites only outside 09:30-16:00 ET.
