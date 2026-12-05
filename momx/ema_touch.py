"""21 / 50 EMA touch - the two derived MomX lists (2026-10-04).

Ganesh: "Create here 2 watchlist - '21 ema touch monthly' and '50 ema touch
monthly'. Add [to] 'all of the following' 21 ema touch and 50 ema touch. Keep
'any of the following' same as 'watchlist 371'." Same day: "can we add one
more drop down, default Monthly, dropdown we can Daily/Weekly?"

So each list is the Watchlist's tickers that pass ONE extra ALL-gate - the
EMA touch on the chosen timeframe - and then the ordinary scan (same ALL
gates, same ANY block) runs on them. Passing the gate IS membership: the
universe is recomputed from the Watchlist on every read, so a ticker joins
when it touches and leaves when it stops (nothing here is a saved copy).

TIMEFRAME is one setting per EMA length (``artifacts/momx_ema_touch_tf.json``,
default Monthly) and is part of the list's NAME ("21 EMA Touch Weekly"), so
History, matched-since stamps and the Jev log never mix timeframes - switching
is switching to another list.

THE GATE = his TOS scan script, verbatim (2026-11-05: "use same as TOS"):
    def ema21 = ExpAverage(close, 21);
    plot scan = low <= ema21 and high >= ema21;
  (and the same with 50), evaluated on the CURRENT bar of the timeframe:
  the EMA includes the current bar's close (so far), and the bar's range
  must straddle it. No uptrend condition (the pre-11-05 rule required one
  and used the last COMPLETED period's EMA; TOS does neither).
"Current period" = the newest period any symbol has a bar for, so after the
close (and over a weekend) Daily shows the last session and Weekly the last
week, the way a scanner would. A symbol with no bar in the current period
does not pass. Fewer than ``2n`` real bars = left out (the EMA's seed still
weighs >2%; TOS loads decades so its seed is negligible, ours would not be).
Back-test (artifacts/backtest_ema_swing.py, OLD rule with uptrend): only the
MONTHLY 50 touch beat a random entry; Weekly/Daily were no better.

DATA: Alpaca SIP bars, split-adjusted (monthly matched Yahoo to the cent on
MSFT/TSLA/BKNG): 1Month since 2015, 1Week ~3 years, 1Day ~14 months. One
batched request per 100 symbols per timeframe, every 10 minutes 04:00-20:00
ET on weekdays (hourly otherwise), by the warmer process only; every other
reader takes the in-memory copy, reloaded from ``artifacts/momx_ema_touch.json``
when another process rewrote it. Reading never touches the network.

AGX_MOMX_EMA_LISTS=0 removes both lists (the test suite does).
"""

from __future__ import annotations

import json
import os
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence
from zoneinfo import ZoneInfo

from config import ARTIFACTS_DIR
from momx import monthly_breakout, vcp

LENGTHS = (21, 50)
#: picker order; name -> (Alpaca timeframe, days of history, period key length)
TIMEFRAMES: dict[str, tuple[str, int | None, int]] = {
    "Monthly": ("1Month", None, 7),     # None = since HISTORY_START
    "Weekly": ("1Week", 365 * 3, 10),
    "Daily": ("1Day", 430, 10),
}
DEFAULT_TIMEFRAME = "Monthly"
BARS_URL = "https://data.alpaca.markets/v2/stocks/bars"
HISTORY_START = "2015-01-01"
BATCH = 100
REFRESH_SECONDS = 600.0
QUIET_REFRESH_SECONDS = 3600.0
#: a cache older than this is not trusted (refresher dead / no data access).
STALE_SECONDS = 3 * 86400.0
#: SIP bars younger than this are refused on the standard data plan.
SIP_DELAY = timedelta(minutes=16)
_ET = ZoneInfo("America/New_York")

_LOCK = threading.Lock()
_CACHE: dict[str, Any] = {"symbols": {}, "fetchedAt": None, "periods": {}}
_CACHE_MTIME: float | None = None
_THREAD: threading.Thread | None = None
_WANTED: set[str] = set()


def enabled() -> bool:
    return os.environ.get("AGX_MOMX_EMA_LISTS", "1").strip() != "0"


def cache_path() -> Path:
    override = os.environ.get("AGX_MOMX_EMA_TOUCH_PATH")
    return Path(override) if override else Path(ARTIFACTS_DIR) / "momx_ema_touch.json"


def settings_path() -> Path:
    override = os.environ.get("AGX_MOMX_EMA_TF_PATH")
    return Path(override) if override else Path(ARTIFACTS_DIR) / "momx_ema_touch_tf.json"


# ---------------------------------------------------------------------------
# names and the timeframe setting
# ---------------------------------------------------------------------------


def list_name(length: int, tf: str | None = None) -> str:
    return f"{int(length)} EMA Touch {tf or timeframe(length)}"


def parse_name(name: Any) -> tuple[int, str] | None:
    """"21 ema touch weekly" -> (21, "Weekly"); anything else -> None."""
    wanted = str(name or "").strip().lower()
    for length in LENGTHS:
        for tf in TIMEFRAMES:
            if wanted == list_name(length, tf).lower():
                return length, tf
    return None


_SETTINGS: dict[str, Any] = {"key": None, "saved": {}}


def saved_setting(name: str) -> str:
    """One saved value from the timeframe file ("" when unset).

    Read on every list-document read (many per build), so re-parsed only
    when the file changes. Also holds the breakout lists' chart
    (momx/monthly_breakout.py, keys "breakout:up" / "breakout:down").
    """
    path = settings_path()
    try:
        stat = path.stat()
        key = (str(path), stat.st_mtime_ns, stat.st_size)
    except OSError:
        key = (str(path), None, None)
    if key != _SETTINGS["key"]:
        try:
            saved = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            saved = {}
        _SETTINGS.update(key=key, saved=saved if isinstance(saved, Mapping) else {})
    return str(_SETTINGS["saved"].get(str(name)) or "")


def save_setting(key: str, value: str) -> None:
    path = settings_path()
    try:
        saved = json.loads(path.read_text(encoding="utf-8"))
        saved = dict(saved) if isinstance(saved, Mapping) else {}
    except (OSError, ValueError):
        saved = {}
    saved[str(key)] = value
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    temporary.write_text(json.dumps(saved), encoding="utf-8")
    os.replace(temporary, path)
    # Two saves inside one timestamp tick would otherwise read back stale.
    _SETTINGS["key"] = None


def timeframe(length: int) -> str:
    tf = saved_setting(str(int(length)))
    return tf if tf in TIMEFRAMES else DEFAULT_TIMEFRAME


def set_timeframe(length: Any, tf: Any) -> str:
    """Save the timeframe for one EMA length; returns the list's new name."""
    try:
        n = int(length)
    except (TypeError, ValueError):
        raise ValueError(f"Unknown EMA length {length!r}.") from None
    if n not in LENGTHS:
        raise ValueError(f"Unknown EMA length {length!r}.")
    choice = next((t for t in TIMEFRAMES if t.lower() == str(tf or "").strip().lower()), None)
    if choice is None:
        raise ValueError(f"Timeframe must be one of {', '.join(TIMEFRAMES)}.")
    save_setting(str(n), choice)
    return list_name(n, choice)


def current_lists() -> dict[str, int]:
    """Visible list name -> EMA length, in picker order."""
    return {list_name(n): n for n in LENGTHS} if enabled() else {}


def list_names() -> list[str]:
    return list(current_lists())


def is_derived(name: Any) -> bool:
    """Any timeframe's name, current or not - none may ever be saved/edited."""
    return enabled() and parse_name(name) is not None


# ---------------------------------------------------------------------------
# the gate (pure)
# ---------------------------------------------------------------------------


def ema(values: Sequence[float], length: int) -> list[float]:
    """thinkorswim ExpAverage: alpha 2/(n+1), seeded with the first value."""
    alpha = 2.0 / (length + 1.0)
    out: list[float] = []
    for value in values:
        out.append(value if not out else out[-1] + alpha * (value - out[-1]))
    return out


def _drop_placeholder_lead(bars: list[Mapping[str, Any]]) -> list[Mapping[str, Any]]:
    """Skip the flat bars Alpaca serves before a SPAC/new listing traded.

    2026-11-04: OUST had 39 months at a flat $253.90 (low == close, same close
    month after month) before trading began in 2020-09; BBAI, DJT and GRAB the
    same. They seeded the EMA with a price that never traded. Only a LEADING
    run of two or more such bars is dropped; a flat bar later on is kept.
    """
    k = 0
    while (k + 1 < len(bars)
           and float(bars[k]["close"]) == float(bars[k + 1]["close"])
           and float(bars[k]["low"]) == float(bars[k]["close"])):
        k += 1
    # k is the LAST bar of the flat run (its next bar differs), so drop it too.
    return list(bars[k + 1:]) if k >= 1 else list(bars)


def touch_state(bars: Sequence[Mapping[str, Any]], length: int, period: str) -> dict | None:
    """The gate for one symbol, one EMA length, one timeframe - TOS verbatim.

    ``bars`` are that timeframe's bars (``period`` sortable key, ``low``,
    ``high``, ``close``), ascending; ``period`` is the current period. The
    EMA runs over every close up to and including the current bar, and the
    gate is ``low <= ema and high >= ema`` on the current bar. Returns
    ``None`` when the EMA is not settled (fewer than ``2 * length`` bars),
    else ``{"level", "low", "high", "touched", "pass"}``.
    """
    rows = _drop_placeholder_lead([b for b in bars if str(b.get("period")) <= period])
    if len(rows) < max(2 * length, 2):
        return None
    level = ema([float(b["close"]) for b in rows], length)[-1]
    current = rows[-1] if str(rows[-1].get("period")) == period else None
    low = float(current["low"]) if current is not None else None
    raw_high = current.get("high") if current is not None else None
    # A bar without a high (an old cache row) cannot be judged; never a hit.
    high = float(raw_high) if raw_high is not None else None
    touched = low is not None and high is not None and low <= level <= high
    return {
        "level": round(level, 4),
        "low": low,
        "high": high,
        "touched": bool(touched),
        "pass": bool(touched),
    }


# ---------------------------------------------------------------------------
# reading (never blocks, never raises)
# ---------------------------------------------------------------------------


def _reload_from_disk() -> None:
    global _CACHE_MTIME
    path = cache_path()
    try:
        mtime = path.stat().st_mtime
    except OSError:
        return
    if mtime == _CACHE_MTIME:
        return
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return
    if isinstance(document, Mapping) and isinstance(document.get("symbols"), Mapping):
        with _LOCK:
            _CACHE.clear()
            _CACHE.update(document)
            _CACHE_MTIME = mtime


def _fresh(fetched_at: Any) -> bool:
    try:
        stamp = datetime.fromisoformat(str(fetched_at))
    except ValueError:
        return False
    return (datetime.now(timezone.utc) - stamp).total_seconds() <= STALE_SECONDS


def touchers(symbols: Iterable[str], length: int, tf: str | None = None) -> list[str]:
    """The given symbols (in their order) that pass the gate.

    Uses the last refresh. A symbol never fetched is simply not a member yet;
    it is queued so the next refresh reads it.
    """
    universe = [str(s) for s in symbols or []]
    if not enabled() or not universe:
        return []
    _reload_from_disk()
    key = f"{int(length)}:{tf or timeframe(length)}"
    with _LOCK:
        table = _CACHE.get("symbols") or {}
        missing = [s for s in universe if s not in table]
        if missing:
            _WANTED.update(missing)
        if not _fresh(_CACHE.get("fetchedAt")):
            return []
        return [s for s in universe if ((table.get(s) or {}).get(key) or {}).get("pass")]


def cached_states(symbols: Iterable[str], key: str) -> dict[str, Any]:
    """``{symbol: table[symbol][key]}`` in the given order, from the last refresh.

    Shared with momx/monthly_breakout.py, whose verdicts ride in this cache
    (one monthly fetch feeds both). Same rules as :func:`touchers`: a symbol
    never fetched is queued; a stale cache answers nothing.
    """
    universe = [str(s) for s in symbols or []]
    if not enabled() or not universe:
        return {}
    _reload_from_disk()
    with _LOCK:
        table = _CACHE.get("symbols") or {}
        missing = [s for s in universe if s not in table]
        if missing:
            _WANTED.update(missing)
        if not _fresh(_CACHE.get("fetchedAt")):
            return {}
        return {s: (table.get(s) or {}).get(key) for s in universe if s in table}


def cached_meta(key: str) -> Any:
    """A top-level value of the last refresh (e.g. the VCP market filter);
    None when there is none or the cache is stale."""
    if not enabled():
        return None
    _reload_from_disk()
    with _LOCK:
        if not _fresh(_CACHE.get("fetchedAt")):
            return None
        return _CACHE.get(key)


def peek_symbol(symbol: str) -> dict | None:
    """One symbol's cached row, or None - never queues it for fetching."""
    if not enabled():
        return None
    _reload_from_disk()
    with _LOCK:
        if not _fresh(_CACHE.get("fetchedAt")):
            return None
        row = (_CACHE.get("symbols") or {}).get(str(symbol))
        return dict(row) if isinstance(row, Mapping) else None


def detail(symbol: str) -> dict:
    """``{"21:Monthly": {...}, ...}`` for one symbol, for display/debug."""
    _reload_from_disk()
    with _LOCK:
        return dict((_CACHE.get("symbols") or {}).get(str(symbol).upper()) or {})


# ---------------------------------------------------------------------------
# refreshing (warmer process only)
# ---------------------------------------------------------------------------


def _fetch(symbols: list[str], tf: str, now: datetime) -> dict[str, list[dict]]:
    import requests

    from momx import feed

    alpaca_tf, days, key_len = TIMEFRAMES[tf]
    start = HISTORY_START if days is None else (now - timedelta(days=days)).date().isoformat()
    end = (now - SIP_DELAY).isoformat()
    out: dict[str, list[dict]] = {}
    credentials = feed.resolve_credentials()
    for offset in range(0, len(symbols), BATCH):
        chunk = symbols[offset:offset + BATCH]
        for credential in credentials:
            params = {
                "symbols": ",".join(chunk), "timeframe": alpaca_tf, "start": start,
                "end": end, "adjustment": "split", "feed": "sip", "limit": 10000,
            }
            got: dict[str, list[dict]] = {}
            ok = True
            while True:
                response = requests.get(BARS_URL, params=params, headers=credential.headers, timeout=30)
                if response.status_code in (401, 403):
                    ok = False
                    break
                response.raise_for_status()
                body = response.json() or {}
                for sym, bars in (body.get("bars") or {}).items():
                    got.setdefault(sym, []).extend(bars or [])
                token = body.get("next_page_token")
                if not token:
                    break
                params["page_token"] = token
            if ok:
                for sym, bars in got.items():
                    out[sym] = [
                        # volume (2026-12-05) is for the VCP list's dry-up and breakout rules.
                        {"period": str(b["t"])[:key_len], "low": b["l"], "high": b.get("h"), "close": b["c"],
                         "volume": b.get("v")}
                        for b in bars if b.get("t") and b.get("c") is not None
                    ]
                break
    return out


def refresh(symbols: Iterable[str] | None = None, now: datetime | None = None) -> dict:
    """Fetch every timeframe and rewrite the cache. Returns a short summary."""
    now = now or datetime.now(timezone.utc)
    with _LOCK:
        wanted = sorted(set(symbols or []) | _WANTED | set((_CACHE.get("symbols") or {}).keys()))
    if not wanted:
        return {"symbols": 0}
    # The VCP list's market filter reads SPY / QQQ's monthly bars.
    wanted = sorted(set(wanted) | set(vcp.MARKET_SYMBOLS)) if vcp.enabled() else wanted
    table: dict[str, dict] = {sym: {} for sym in wanted}
    periods: dict[str, str] = {}
    summary: dict[str, Any] = {"symbols": len(wanted)}
    fetched: dict[str, dict[str, list[dict]]] = {}
    for tf in TIMEFRAMES:
        bars = fetched[tf] = _fetch(wanted, tf, now)
        latest = max((rows[-1]["period"] for rows in bars.values() if rows), default="")
        # The period before it, for the breakout lists' "confirmed" bar.
        previous = max((r["period"] for rows in bars.values() for r in rows[-2:] if r["period"] < latest), default="")
        periods[tf] = latest
        key = monthly_breakout.cache_key(tf)
        for sym in wanted:
            rows = bars.get(sym) or []
            for n in LENGTHS:
                table[sym][f"{n}:{tf}"] = touch_state(rows, n, latest) if latest else None
            # The Breakout / Breakdown lists read the same bars, every timeframe.
            try:
                table[sym][key] = (
                    monthly_breakout.breakout_state(rows, latest, None if tf == "Monthly" else previous)
                    if latest else None
                )
            except Exception:  # noqa: BLE001 - one bad tape must not sink the refresh
                table[sym][key] = None
        for direction in ("up", "down"):
            summary[f"breakout:{direction}:{tf}" if tf != "Monthly" else f"breakout:{direction}"] = sum(
                1 for v in table.values() if (v.get(key) or {}).get(direction)
            )
        for n in LENGTHS:
            summary[f"{n}:{tf}"] = sum(1 for v in table.values() if (v.get(f"{n}:{tf}") or {}).get("pass"))
    market = _vcp_verdicts(table, fetched, periods, now, summary)
    document = {"fetchedAt": now.isoformat(), "periods": periods, "symbols": table, "market": market}
    path = cache_path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
        temporary.write_text(json.dumps(document), encoding="utf-8")
        os.replace(temporary, path)
    except OSError:
        pass
    global _CACHE_MTIME
    with _LOCK:
        _CACHE.clear()
        _CACHE.update(document)
        _WANTED.difference_update(wanted)
        try:
            _CACHE_MTIME = path.stat().st_mtime
        except OSError:
            _CACHE_MTIME = None
    summary["periods"] = periods
    return summary


def _vcp_verdicts(table: dict, fetched: Mapping[str, Mapping[str, list]], periods: Mapping[str, str],
                  now: datetime, summary: dict) -> dict | None:
    """The VCP list's verdicts (momx/vcp.py) on the Daily and Weekly bars just
    fetched, plus the market filter; returns the filter. Never raises."""
    try:
        daily = fetched.get("Daily") or {}
        ranks = vcp.rs_ranks({s: [float(r["close"]) for r in rows] for s, rows in daily.items() if rows})
        pace = vcp.session_pace(now, periods.get("Daily", ""), periods.get("Weekly", ""))
    except Exception:  # noqa: BLE001
        ranks, pace = {}, {"Daily": 1.0, "Weekly": 1.0}
    for tf in vcp.TIMEFRAMES:
        key, latest, bars = vcp.cache_key(tf), periods.get(tf, ""), fetched.get(tf) or {}
        for sym in table:
            try:
                table[sym][key] = (
                    vcp.vcp_state(bars.get(sym) or [], latest, tf, pace.get(tf, 1.0), ranks.get(sym))
                    if latest else None
                )
            except Exception:  # noqa: BLE001 - one bad tape must not sink the refresh
                table[sym][key] = None
        summary[f"vcp:{tf}"] = sum(1 for v in table.values() if (v.get(key) or {}).get("trendOk"))
    try:
        return vcp.market_filter(fetched.get("Monthly") or {})
    except Exception:  # noqa: BLE001
        return None


def _interval(now: datetime) -> float:
    et = now.astimezone(_ET)
    if et.weekday() < 5 and 4 <= et.hour < 20:
        return REFRESH_SECONDS
    return QUIET_REFRESH_SECONDS


def _loop(universe: Any) -> None:
    while True:
        started = time.monotonic()
        try:
            refresh(universe())
        except Exception:  # noqa: BLE001 - a refresher must never die
            pass
        wait = _interval(datetime.now(timezone.utc))
        # Wake early when a reader queued a symbol we have never fetched.
        while time.monotonic() - started < wait:
            time.sleep(15.0)
            with _LOCK:
                if _WANTED:
                    break


def start_refresher(universe: Any) -> None:
    """Start the background refresher once. ``universe()`` -> symbols to read."""
    global _THREAD
    if not enabled():
        return
    with _LOCK:
        if _THREAD is not None and _THREAD.is_alive():
            return
        _THREAD = threading.Thread(target=_loop, args=(universe,), name="momx-ema-touch", daemon=True)
        thread = _THREAD
    thread.start()


__all__ = [
    "DEFAULT_TIMEFRAME",
    "LENGTHS",
    "TIMEFRAMES",
    "cache_path",
    "cached_meta",
    "cached_states",
    "peek_symbol",
    "save_setting",
    "saved_setting",
    "current_lists",
    "detail",
    "ema",
    "enabled",
    "is_derived",
    "list_name",
    "list_names",
    "parse_name",
    "refresh",
    "set_timeframe",
    "start_refresher",
    "timeframe",
    "touch_state",
    "touchers",
]
