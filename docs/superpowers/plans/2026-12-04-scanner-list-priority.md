# Scanner List Priority + As-Of Time Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refresh the scanner's big lists in Ganesh's order (Mag7, Watchlist, Liquid Movers, Bull/Bear Breakout) and show each list's "as of" time in the WATCHLISTS picker.

**Architecture:** One tuple change plus a breakout-timeframe fold in `momx/service.py::_priority_rank`. `service.lists()` adds an `asOf` field per list (newest bar time, else build time). The picker renders it through a small pure helper in a new `frontend/src/momxListAsOf.js`.

**Tech Stack:** Python 3 (pytest), React/Vite (node --test), e2e via `tests/e2e/harness.mjs`.

**Spec:** `docs/superpowers/specs/2026-12-04-scanner-list-priority-design.md`

## Global Constraints

- Priority order, exactly: `Mag7`, `Watchlist`, `Liquid Movers`, `Bull Breakout`, `Bear Breakout`, `21 EMA Touch`, `50 EMA Touch`, then the active list, then everything else.
- Breakout lists keep their rank on any timeframe (`Daily` / `Weekly` / `Monthly` Bull/Bear Breakout).
- No change to refresh speeds (`FAST_IDLE_LISTS`, `WATCHLIST_REST_SECONDS`, `UNVIEWED_MIN_DELAY_SECONDS`), to the dropdown order, or to `BOARD_PREWARM_FILE_ORDER`.
- Time format: ET clock, `en-US`, `h:mm AM/PM` (e.g. `11:22 AM`), shown after the count as `· 11:22 AM`.
- Amber when older than 5 minutes (300 s) AND the ET clock is 09:30–16:00 on a weekday; grey otherwise.
- Every layer of tests in the same commit as the code; release-note entry at the TOP of `frontend/public/release-notes.json`, stamped in ET; row in `tests/FEATURE_TESTS.md`.
- Commit only this plan's paths (`git commit -- <paths>`): `MomxScannerPanel.jsx` carries another session's uncommitted edits — do not stage their hunks (use `git add -p` for that file).
- Between 09:30 and 16:00 ET weekdays run only the focused files; full suites and e2e after 16:00 ET. Read ET with node `Intl`, never `TZ=... date`.

## Review Focus

1. A list still building (`asOf` null) → no time shown, the existing "building" tag stays. Test in Task 3.
2. An unparseable `asOf` string → no time, no "Invalid Date". Test in Task 3.
3. Weekend / after close with Friday's tape → grey, never amber. Test in Task 3.
4. Liquid Movers borrowing the Watchlist scan → its `asOf` is the bar time, not the re-label time. Test in Task 2.
5. Phone width: the extra time must not push Rename/Delete off the row. Checked in Task 4's phone e2e.

---

### Task 1: New priority order

**Files:**
- Modify: `momx/service.py` (`LIST_PRIORITY` ~line 1220, `_priority_rank` ~1236, its comment block above)
- Test: `tests/test_momx_service.py` (replace `test_his_list_order_mag7_watchlist_21ema_50ema`), `tests/test_momx_service_parallel.py` (`test_ema_lists_keep_their_priority_on_any_timeframe`)

**Interfaces:**
- Produces: `LIST_PRIORITY = ("Mag7", "Watchlist", "Liquid Movers", "Bull Breakout", "Bear Breakout", "21 EMA Touch Monthly", "50 EMA Touch Daily")`; `_priority_rank(name: str) -> int` unchanged signature.

The two existing tests pin the 11-02 order, which Ganesh replaced today; they are updated to his new order, not weakened.

- [ ] **Step 1: Write the failing tests**

In `tests/test_momx_service.py`, replace the 11-02 test with:
```python
def test_his_list_order_2026_12_04(monkeypatch):
    """2026-12-04 his order: Mag7, Watchlist, Liquid Movers, Bull/Bear Breakout, then EMA lists."""
    monkeypatch.setattr(service.board, "active_list", lambda path=None: "Movers")
    names = ("Mag7", "Watchlist", "Liquid Movers", "Daily Bull Breakout", "Daily Bear Breakout",
             "21 EMA Touch Monthly", "50 EMA Touch Daily", "Movers")
    ranks = [service._priority_rank(n) for n in names]
    assert ranks == sorted(ranks) and len(set(ranks)) == len(ranks)
    assert "Liquid Movers" not in service.FAST_IDLE_LISTS

def test_breakout_lists_keep_their_rank_on_any_timeframe():
    r = service._priority_rank
    assert r("Daily Bull Breakout") == r("Weekly Bull Breakout") == r("Monthly Bull Breakout") == 3
    assert r("Daily Bear Breakout") == r("Weekly Bear Breakout") == r("Monthly Bear Breakout") == 4
```
In `tests/test_momx_service_parallel.py` change the expected EMA ranks to `5` (21) and `6` (50); Watchlist stays `1`.

Check first that `monthly_breakout.list_name("up", "Daily")` really returns `"Daily Bull Breakout"` (it is the name in Ganesh's picker); use whatever it returns in the test names.

- [ ] **Step 2: Run, expect FAIL**

Run: `.venv\Scripts\python -m pytest tests/test_momx_service.py -k "list_order_2026_12_04 or breakout_lists_keep" tests/test_momx_service_parallel.py -k "ema_lists_keep" -q`
Expected: FAIL (Liquid Movers/breakout ranks wrong, EMA ranks 2/3).

- [ ] **Step 3: Implement**

Set `LIST_PRIORITY` as above; update the comment to cite "2026-12-04 his order". In `_priority_rank`, after the EMA fold, fold breakouts: if `monthly_breakout.parse_name(name)` is `(direction, _)`, set `name = monthly_breakout.WORDS[direction]` (`"Bull Breakout"` / `"Bear Breakout"`). If `parse_name` returns None while the feature is disabled, the name falls through to "the rest", which is fine. Make sure `monthly_breakout` is imported in `service.py` (it is used at ~line 1596).

- [ ] **Step 4: Run, expect PASS** — same command, plus `-k "priority or heavy_gate"` over both files to confirm `test_watchlist_takes_the_heavy_gate_before_the_active_list` still passes.

- [ ] **Step 5: Commit** (held: tasks 1–4 ship in one commit with the release note — see Task 5).

---

### Task 2: `asOf` in the lists route

**Files:**
- Modify: `momx/service.py::lists()` (~line 1608, the `entries.append` dict)
- Test: `tests/test_momx_list_crud.py` (unit), `tests/test_cov_scanner-board_lists_api.py` (integration, `running_api()` pattern already in that file)

**Interfaces:**
- Produces: each entry of `GET /api/momx-scanner/lists` gains `"asOf": str | None` = the payload's `tapeAsOf`, else its `generatedAt`, else `None`. `builtAt` stays as is.

- [ ] **Step 1: Write the failing tests**

Unit: with `service._state("Liquid Movers").payload = {"generatedAt": "2026-12-04T16:30:00+00:00", "tapeAsOf": "2026-12-04T16:22:00+00:00"}`, `service.lists()` entry for `Liquid Movers` has `asOf == "2026-12-04T16:22:00+00:00"`; a payload with only `generatedAt` gives `asOf == generatedAt`; `payload = None` gives `asOf is None`.
Integration: over `running_api()`, `GET /api/momx-scanner/lists` returns every entry with an `asOf` key, and a seeded payload's `tapeAsOf` comes back.

- [ ] **Step 2: Run, expect FAIL** — `.venv\Scripts\python -m pytest tests/test_momx_list_crud.py tests/test_cov_scanner-board_lists_api.py -k as_of -q` → KeyError / missing key.
- [ ] **Step 3: Implement** — one key in the dict.
- [ ] **Step 4: Run, expect PASS** — same command.

---

### Task 3: As-of label helper + picker row

**Files:**
- Create: `frontend/src/momxListAsOf.js`, `frontend/src/momxListAsOf.test.js`
- Modify: `frontend/src/MomxScannerPanel.jsx` (~line 1232, after the `momx-tab-count` span), its stylesheet (where `.momx-tab-count` is defined — grep for it)

**Interfaces:**
- Produces: `listAsOfLabel(asOf: string | null | undefined, nowMs: number) -> { text: string, stale: boolean } | null`

- [ ] **Step 1: Write the failing tests** (`node --test`)
  - `listAsOfLabel(null, now)` → `null`; `listAsOfLabel("garbage", now)` → `null`.
  - `asOf = "2026-12-04T16:22:00Z"`, `now = Date.parse("2026-12-04T16:24:00Z")` (11:24 ET Fri) → `{ text: "11:22 AM", stale: false }`.
  - same `asOf`, `now = Date.parse("2026-12-04T16:30:00Z")` (8 min old, market hours) → `stale: true`.
  - `asOf = "2026-12-04T20:59:00Z"`, `now = Date.parse("2026-12-05T15:00:00Z")` (Saturday) → `stale: false`, `text: "3:59 PM"`.
  - `now` = 08:00 ET weekday, `asOf` 1 h old → `stale: false`.
- [ ] **Step 2: Run, expect FAIL** — `cd frontend; node --test src/momxListAsOf.test.js` → module not found.
- [ ] **Step 3: Implement** with `Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", ... })` for both the label and the market-hours check (weekday + 09:30 ≤ t < 16:00). Holidays are ignored (grey/amber difference only).
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Wire the picker** — render `<span className={"momx-tab-asof" + (label.stale ? " is-stale" : "")}>· {label.text}</span>` when the helper returns a label; `nowMs` from `Date.now()` at render (the picker re-renders when the lists refetch). CSS: grey muted text matching `.momx-tab-count`; `.is-stale` amber using the panel's existing amber variable. Do not shrink the Rename/Delete buttons.
- [ ] **Step 6:** `cd frontend; node --test src/momxListAsOf.test.js src/themeScannerSkin.test.js` → PASS (source-lifting tests need LF line endings in `MomxScannerPanel.jsx`).

---

### Task 4: End-to-end

**Files:**
- Modify: `tests/e2e/scanner-board-lists.e2e.test.mjs`, and the `listsFixture` it imports (add `asOf` to entries)

- [ ] **Step 1: Write the spec** — open the WATCHLISTS picker at desktop width and at 375×812: the `Liquid Movers` row shows `· <h:mm AM/PM>`; a fixture row with `asOf: null` shows no time; at phone width each row's Rename and Delete buttons are fully inside the picker (bounding boxes within `.momx-picker`).
- [ ] **Step 2: Run** after 16:00 ET: `node --test --test-concurrency=1 tests/e2e/scanner-board-lists.e2e.test.mjs` → PASS. (Before 16:00 it skips itself; say so in the handoff.)

---

### Task 5: Ship

**Files:**
- Modify: `frontend/public/release-notes.json` (top entry, ET stamp), `tests/FEATURE_TESTS.md` (feature row naming the three test files)

- [ ] **Step 1:** Release note in trader words, e.g. "Scanner: Liquid Movers and the Breakout lists now refresh right after Mag7 and Watchlist. The list picker shows when each list last updated; the time turns amber if it is more than 5 minutes old during market hours."
- [ ] **Step 2:** `cd frontend; npm run build` → succeeds.
- [ ] **Step 3:** Focused suites (Tasks 1–3 commands) pass; after 16:00 ET also full `pytest`, full `node --test` in `frontend`, and the e2e run.
- [ ] **Step 4:** Smoke-check in the browser at `http://localhost:5173`: open the picker at desktop and phone width; times visible, no console errors.
- [ ] **Step 5: Commit** only this plan's paths (`git add -p frontend/src/MomxScannerPanel.jsx` for our hunk only):
```bash
git commit -m "Scanner: Liquid Movers and Breakouts refresh next after Mag7/Watchlist; picker shows each list's as-of time

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- momx/service.py tests/test_momx_service.py tests/test_momx_service_parallel.py tests/test_momx_list_crud.py tests/test_cov_scanner-board_lists_api.py frontend/src/momxListAsOf.js frontend/src/momxListAsOf.test.js frontend/src/MomxScannerPanel.jsx <stylesheet> tests/e2e/scanner-board-lists.e2e.test.mjs <listsFixture file> frontend/public/release-notes.json tests/FEATURE_TESTS.md
```
- [ ] **Step 6:** The scanner runs in `momx_worker.py`; the new order takes effect when the worker restarts. Ask Ganesh before restarting it (multi-session restart rule).
