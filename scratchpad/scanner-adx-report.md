# Scanner ADX — review fix round (2026-09-22)

Branch `claude/scanner-adx`, on top of dba6cf2. The report this was meant to
append to was not present in the worktree, so this file starts here.

## 1. PERF — `adx_cell` ran on the whole tape (blocking)

`momx/columns.py` now computes the cell on the last `ADX_TAIL_BARS = 300` bars.
Two cuts were needed, not one:

- slice the raw sequence BEFORE `_rows()` — `_rows` walks every element, so
  coercing 13,000 bars only to discard 12,700 was itself ~19 ms of a 24 ms
  call;
- slice again after `_rows()`, which covers the pandas/other-iterable path.

Micro-benchmark (generated random tapes, 5m 6,600 bars + 30m 13,000 bars,
best of 3 x 20 reps, `.venv` python):

| | per symbol (both tapes) | 5m/6600 | 30m/13000 |
|---|---|---|---|
| before | **111.9 ms** | 48.6 ms | 88.5 ms |
| after  | **2.72 ms**  | 1.32 ms | 1.41 ms |

~109 ms per symbol saved, i.e. ~39 s off a 358-symbol build's ADX work
(the review's estimate of +8-9 s was for the measured live 110-124 ms; either
way the column is now free).

### Correction to the review's evidence

The review said tails of 200/300/500 were "bit-identical" to the full tape.
They are **not** bit-identical in raw floats — the truncated Wilders recursion
differs by up to **9.6e-12** at tail 300 and **~2e-7** at tail 200 (six random
4,000-13,000 bar tapes). What *is* identical, field for field on all six tapes
at all three tails, is the **published cell** (rounded to `ADX_DIGITS = 2`).
That is why the constant is 300 and not 200: 300 keeps the error ~5 orders of
magnitude inside the published precision, so no cross / rising / strong
comparison can flip on it short of an exact tie. Both numbers are in the
comment on the constant.

## 2. CRITICAL — the timeline entry re-fired on a forming bar (blocking)

`momx/grade_log.py` compared `cross` against the previous SCAN. The last bar is
still forming and the study is recomputed on it every scan, so the cell goes
bull -> None -> bull as H/L/C move, and the edge test read the second bull as a
new cross.

Fixed with a per-bar latch: `_Symbol.adx_logged[tf] = (barAt, cross)`, cleared
on a day roll. `columns.adx_cell` now publishes `barAt` — the `time` of the
same row the study was computed on, so it can never drift from the reading it
labels. `current["adx"]` was removed from the scan-diff dict (now dead).

If `barAt` is None (old row, timeless tape) the latch degrades to "once per
cross value", which is still never worse than the old edge test.

## 3. IMPORTANT — ADX off History snapshots (blocking for file size)

`momx/history.py`: `GRADE_STRIPPED_FIELDS = ("sqzRaw", "adx")`. The durable
copy is untouched — it is written on each recorded grade/pattern event
(`grade_log.py` `_event`), which is what the track record reads.
`frontend/src/MomxGradeWhy.jsx` now distinguishes the two cases: no `adx` key
at all -> "No ADX reading saved for this History row."; an `adx` object with
nothing readable -> the old "No ADX reading for this row."

## 4. Minor — `session_window` on a market holiday

Comment only, no code change: it is a clock reading, display-only, and events
only ever log through `_in_session`, so a holiday produces no events for a
holiday window to mislabel.

## Tests

Added to `tests/test_momx_adx.py`:
- `test_adx_cell_on_the_last_300_bars_equals_the_whole_tape` (generated
  2,000-bar series, full-tape cell vs tail-300 cell, all fields)
- `test_adx_cell_carries_the_bar_time_it_was_computed_on`
- `test_a_cross_flickering_on_a_forming_bar_is_logged_once` (15 scans of ONE
  forming bar, cross wobbling in and out -> exactly one line)
- `test_the_next_bar_may_cross_again_and_does_log` (bar rolls -> a second line)
- `test_a_cross_without_a_bar_time_still_latches_once`

`tests/test_momx_scanner_history.py`: the graded fixture row now carries `adx`;
the stored snapshot must not have it, the live payload row must.

Results (`.venv` python -m pytest):
- focused five files: **311 passed**
- `tests/ -k "momx or indicator or grade or history"`: **955 passed, 5 skipped,
  2 failed** — the two known fixture-pinned failures
  (`test_repository.py::test_scanner_history_keeps_quarter_hour_symbol_occurrences`,
  `test_dashboard_summary.py::test_quick_pass_is_deduped_independently_of_the_history_pass`,
  both pinned to 2026-07-10), left alone.
- frontend `node --test` (momxGrade, momxColumnLayout, momxHistory, momxFilters,
  strikeReach): **250 passed, 0 failed**
- `npm run build`: clean (2,223 modules, 31.6 s).

## Not done / limits

- No browser smoke test: the rules for this round forbid the vite dev server
  and live heavy endpoints, so the why-panel wording change and the Fresh
  timeline were verified by unit test and production build only.
- The perf numbers are on generated tapes of the stated sizes, not on a live
  358-symbol build.
- The +336 B/row / +8.5 MB/day History figure is the review's measurement,
  carried over, not re-measured here.
