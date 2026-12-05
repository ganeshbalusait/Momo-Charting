"""VCP - the Volatility Contraction Pattern list (2026-12-05).

Ganesh: "Can we build like this for VCP scanner?" (vcpscanner.com), then "Go"
on the plan: a MomX list next to the EMA Touch and Breakout lists, a Daily /
Weekly dropdown, each member's status (forming -> near pivot -> testing ->
breakout -> failed), and the entry / stop / targets / exit drawn on the chart.

Like the Breakout lists (momx/monthly_breakout.py) the verdicts ride in the
EMA Touch refresher's cache (momx/ema_touch.py): the same Daily and Weekly
bars, now with volume, are judged once per refresh and nothing is fetched
twice. Membership is recomputed from the Watchlist on every read.

THE RULES (Mark Minervini's trend template + VCP, as checked with him in chat
against screener.in's "Mark Minervini setup" and finermarketpoints' guide):

Trend template (on the bar before the one being judged):
  * close above the 50 / 150 / 200-day averages (10 / 30 / 40-week on Weekly),
    50 > 150 > 200, and the 200 rising against a month ago (4 weeks)
  * at least 30% above the 52-week low and within 25% of the 52-week high
  A setup that passes the contractions but not the template is still sent
  (``trendOk: False``) so the panel can show it as "shape only"; it is not a
  list member.

The base (bars before the one being judged):
  * starts at the highest high of the last 65 days (52 weeks), at least 15
    days (4 weeks) back
  * swings: a zig-zag with a 3% (6%) reversal; a contraction is a swing high
    to the next swing low, plus the pullback still open from the last high
  * 2 to 6 contractions, each no deeper than the one before (10% slack),
    the last at most 60% of the first, the first at most 35% (50%), the last
    at most 10% (15%), and each low no lower than the one before (1% slack)
  * volume drying up: the last contraction's average volume below the
    50-day (10-week) average. Bars without volume (a cache written before
    2026-12-05) cannot be judged and do not block the setup.

The pivot is the highest high since the last contraction began. Breakout =
a close above it on at least 1.4x average volume (the live bar is judged on
its pace: volume so far / the share of the session gone). Status, newest
first:
  breakout-live  the open bar is above the pivot on breakout pace
  breakout       a breakout in the last 5 days (2 weeks) still above the pivot
  failed         one of those breakouts has closed back below the pivot
  testing        above the pivot, but not on breakout volume
  near           within 6% under the pivot
  forming        6-12% under the pivot

The plan the chart draws: buy-stop a cent above the pivot; stop at the pivot
less 2x ATR(20), never more than 8% under it; targets 2R and +20%; exit on
the first close under the 50-day (10-week) average, Minervini's rule.

RS is the Watchlist-relative IBD-style score (0.4 x 3 months + 0.2 x 6, 9 and
12 months, ranked 1-99) - shown and sorted on, not a gate: the Watchlist is
already a list of strong stocks, so a market-wide 70 would read differently.

The market filter (SPY / QQQ against their 10-month EMA) is computed once per
refresh and sent with the list; red means breakouts fail more often.
"""

from __future__ import annotations

import os
from typing import Any, Iterable, Mapping, Sequence

LIST_WORD = "VCP"
TIMEFRAMES = ("Daily", "Weekly")
DEFAULT_TIMEFRAME = "Daily"
SETTING_KEY = "vcp"

#: rules per chart; bars counted on that chart.
PARAMS: dict[str, dict[str, float]] = {
    "Daily": {
        "window": 65, "min_base": 15, "zig": 0.03, "max_first": 0.35, "max_last": 0.10,
        "vol_avg": 50, "fast": 50, "mid": 150, "slow": 200, "slope_back": 22, "year": 252,
        "recent": 5,
    },
    "Weekly": {
        "window": 52, "min_base": 4, "zig": 0.06, "max_first": 0.50, "max_last": 0.15,
        "vol_avg": 10, "fast": 10, "mid": 30, "slow": 40, "slope_back": 4, "year": 52,
        "recent": 2,
    },
}
MIN_CONTRACTIONS = 2
MAX_CONTRACTIONS = 6
SHRINK_SLACK = 1.10       # a contraction may be at most 10% deeper than the last
LAST_VS_FIRST = 0.60
LOW_SLACK = 0.01          # a low may be at most 1% under the one before
NEAR_PCT = 6.0
FORMING_PCT = 12.0
BREAKOUT_VOLUME = 1.4
STOP_ATR = 2.0
MAX_STOP_PCT = 8.0
TARGET_PCT = 20.0
STATUS_LABELS = {
    "breakout-live": "Breakout (live)",
    "breakout": "Breakout",
    "failed": "Failed",
    "testing": "Testing pivot",
    "near": "Near pivot",
    "forming": "Forming",
}
#: panel order: what to act on first.
STATUS_ORDER = ("breakout-live", "breakout", "testing", "near", "forming", "failed")
MARKET_SYMBOLS = ("SPY", "QQQ")
MARKET_EMA = 10


def enabled() -> bool:
    # Same switch as the EMA lists: they share one data feed.
    return os.environ.get("AGX_MOMX_EMA_LISTS", "1").strip() != "0"


def list_name(tf: str | None = None) -> str:
    return f"{LIST_WORD} {tf or timeframe()}"


def timeframe() -> str:
    """The chart the list reads (saved beside the EMA lists'; default Daily)."""
    from momx import ema_touch

    tf = ema_touch.saved_setting(SETTING_KEY)
    return tf if tf in TIMEFRAMES else DEFAULT_TIMEFRAME


def set_timeframe(tf: Any) -> str:
    """Save the list's chart; returns its new name."""
    from momx import ema_touch

    choice = next((t for t in TIMEFRAMES if t.lower() == str(tf or "").strip().lower()), None)
    if choice is None:
        raise ValueError(f"Timeframe must be one of {', '.join(TIMEFRAMES)}.")
    ema_touch.save_setting(SETTING_KEY, choice)
    return list_name(choice)


def current_lists() -> dict[str, str]:
    """Visible list name -> timeframe."""
    return {list_name(): timeframe()} if enabled() else {}


def list_names() -> list[str]:
    return list(current_lists())


def parse_name(name: Any) -> str | None:
    """"vcp weekly" -> "Weekly"; anything else -> None."""
    wanted = str(name or "").strip().lower()
    return next((tf for tf in TIMEFRAMES if wanted == list_name(tf).lower()), None)


def is_derived(name: Any) -> bool:
    return enabled() and parse_name(name) is not None


# ---------------------------------------------------------------------------
# the detector (pure)
# ---------------------------------------------------------------------------


def sma(values: Sequence[float], length: int, end: int | None = None) -> float | None:
    end = len(values) if end is None else end
    if length <= 0 or end < length:
        return None
    return sum(values[end - length:end]) / length


def atr(highs: Sequence[float], lows: Sequence[float], closes: Sequence[float], length: int, end: int) -> float | None:
    if end < length + 1:
        return None
    ranges = [
        max(highs[i] - lows[i], abs(highs[i] - closes[i - 1]), abs(lows[i] - closes[i - 1]))
        for i in range(end - length, end)
    ]
    return sum(ranges) / length


def zigzag(highs: Sequence[float], lows: Sequence[float], reversal: float) -> list[tuple[int, str, float]]:
    """Alternating swing points ``(index, "H"|"L", price)``: a new swing is
    confirmed once price reverses ``reversal`` (a fraction) from the extreme."""
    pivots: list[tuple[int, str, float]] = []
    if not highs:
        return pivots
    mode = None
    hi, hi_i, lo, lo_i = highs[0], 0, lows[0], 0
    for i in range(1, len(highs)):
        if highs[i] > hi:
            hi, hi_i = highs[i], i
        if lows[i] < lo:
            lo, lo_i = lows[i], i
        if mode in (None, "up") and hi_i < i and lows[i] <= hi * (1 - reversal):
            pivots.append((hi_i, "H", hi))
            mode = "down"
            lo, lo_i, hi, hi_i = lows[i], i, highs[i], i
        elif mode in (None, "down") and lo_i < i and highs[i] >= lo * (1 + reversal):
            pivots.append((lo_i, "L", lo))
            mode = "up"
            hi, hi_i, lo, lo_i = highs[i], i, lows[i], i
    return pivots


def trend_template(highs, lows, closes, end: int, p: Mapping[str, float]) -> dict | None:
    """Minervini's trend template on bar ``end - 1``; None when history is short."""
    slow, back, year = int(p["slow"]), int(p["slope_back"]), int(p["year"])
    if end < max(slow + back, year // 2):
        return None
    c = closes[end - 1]
    fast, mid, slow_now = sma(closes, int(p["fast"]), end), sma(closes, int(p["mid"]), end), sma(closes, slow, end)
    slow_then = sma(closes, slow, end - back)
    span = min(year, end)
    year_high, year_low = max(highs[end - span:end]), min(lows[end - span:end])
    checks = {
        "aboveAverages": c > mid and c > slow_now and c > fast,
        "stacked": fast > mid > slow_now,
        "slowRising": slow_now > slow_then,
        "offLow30": c >= year_low * 1.30,
        "nearHigh25": c >= year_high * 0.75,
    }
    return {
        "pass": all(checks.values()),
        "checks": checks,
        "fast": round(fast, 4),
        "mid": round(mid, 4),
        "slow": round(slow_now, 4),
        "yearHigh": round(year_high, 4),
        "yearLow": round(year_low, 4),
    }


def detect_base(highs, lows, volumes, end: int, p: Mapping[str, float]) -> dict | None:
    """The VCP base in bars ``[.., end)``, or None.

    Returns ``{"start", "contractions": [(from, fromPrice, to, toPrice, depth)],
    "pivot", "volumeRatio"}`` with indexes into the full arrays.
    """
    window, min_base = int(p["window"]), int(p["min_base"])
    start = max(0, end - window)
    if end - start < min_base + 1:
        return None
    top = max(range(start, end), key=lambda i: (highs[i], i))
    if end - top < min_base:
        return None
    swings = [(i + top, kind, price) for i, kind, price in zigzag(highs[top:end], lows[top:end], p["zig"])]
    if not swings or swings[0][0] != top:
        swings = [(top, "H", highs[top])] + [s for s in swings if s[0] != top]
    contractions = []
    for a, b in zip(swings, swings[1:]):
        if a[1] == "H" and b[1] == "L":
            contractions.append((a[0], a[2], b[0], b[2], (a[2] - b[2]) / a[2]))
    last = swings[-1]
    if last[1] == "H" and last[0] < end - 1:
        low_i = min(range(last[0] + 1, end), key=lambda i: (lows[i], -i))
        depth = (last[2] - lows[low_i]) / last[2]
        if depth > p["zig"] / 2:
            contractions.append((last[0], last[2], low_i, lows[low_i], depth))
    if not MIN_CONTRACTIONS <= len(contractions) <= MAX_CONTRACTIONS:
        return None
    depths = [c[4] for c in contractions]
    if depths[0] > p["max_first"] or depths[-1] > p["max_last"]:
        return None
    if any(depths[i] > depths[i - 1] * SHRINK_SLACK for i in range(1, len(depths))):
        return None
    if depths[-1] > depths[0] * LAST_VS_FIRST:
        return None
    contraction_lows = [c[3] for c in contractions]
    if any(contraction_lows[i] < contraction_lows[i - 1] * (1 - LOW_SLACK) for i in range(1, len(contraction_lows))):
        return None
    last_from = contractions[-1][0]
    pivot = max(highs[last_from:end])
    ratio = None
    usable = [v for v in volumes[max(0, end - int(p["vol_avg"])):end] if v]
    tail = [v for v in volumes[last_from:end] if v]
    if len(usable) >= int(p["vol_avg"]) // 2 and tail:
        average = sum(usable) / len(usable)
        ratio = (sum(tail) / len(tail)) / average if average else None
    if ratio is not None and ratio >= 1.0:
        return None
    return {"start": top, "contractions": contractions, "pivot": pivot, "volumeRatio": ratio}


def _volume_ok(volumes, i: int, p, pace: float) -> tuple[bool, float | None]:
    avg = sma([v or 0 for v in volumes], int(p["vol_avg"]), i)
    v = volumes[i]
    if not avg or v is None:
        # No volume to judge: a close over the pivot stays "testing".
        return False, None
    ratio = (v / max(pace, 0.05)) / avg
    return ratio >= BREAKOUT_VOLUME, round(ratio, 2)


def vcp_state(bars: Sequence[Mapping[str, Any]], period: str, tf: str = "Daily",
              pace: float = 1.0, rs: int | None = None) -> dict | None:
    """One symbol's VCP verdict on the bar for ``period`` (the newest period
    any symbol has). ``bars`` ascending with ``period``, ``high``, ``low``,
    ``close`` and (optionally) ``volume``. ``pace`` is the share of the newest
    bar's session already traded (1.0 = closed). None = no setup."""
    from momx.ema_touch import _drop_placeholder_lead  # same SPAC flat-lead fix

    p = PARAMS.get(tf)
    if p is None:
        return None
    rows = _drop_placeholder_lead([b for b in bars if str(b.get("period")) <= period])
    rows = [b for b in rows if b.get("high") is not None and b.get("low") is not None and b.get("close") is not None]
    if not rows or str(rows[-1].get("period")) != period:
        return None  # no bar for the current period: halted / delisted / stale
    highs = [float(b["high"]) for b in rows]
    lows = [float(b["low"]) for b in rows]
    closes = [float(b["close"]) for b in rows]
    volumes = [float(b["volume"]) if b.get("volume") is not None else None for b in rows]
    n = len(rows)
    live = pace < 1.0
    recent = int(p["recent"])

    event = None  # (index, base, volume ratio)
    for b in range(max(1, n - recent), n):
        base = detect_base(highs, lows, volumes, b, p)
        if base is None or closes[b] <= base["pivot"] or closes[b - 1] > base["pivot"]:
            continue
        ok, ratio = _volume_ok(volumes, b, p, pace if b == n - 1 else 1.0)
        if ok:
            event = (b, base, ratio)
            break

    if event is not None:
        b, base, breakout_ratio = event
        pivot = base["pivot"]
        if b == n - 1:
            status = "breakout-live" if live else "breakout"
        elif any(c < pivot for c in closes[b + 1:]):
            status = "failed"
        else:
            status = "breakout"
        ref = b
    else:
        base = detect_base(highs, lows, volumes, n - 1, p)
        if base is None:
            return None
        pivot = base["pivot"]
        # Today undercut the last contraction's low: the base broke down.
        if closes[-1] < base["contractions"][-1][3]:
            return None
        distance = (closes[-1] / pivot - 1) * 100
        if distance > 0:
            status = "testing"
        elif distance >= -NEAR_PCT:
            status = "near"
        elif distance >= -FORMING_PCT:
            status = "forming"
        else:
            return None
        breakout_ratio = None
        b = None
        ref = n - 1

    template = trend_template(highs, lows, closes, ref, p)
    if template is None:
        return None
    avg_volume = sma([v or 0 for v in volumes], int(p["vol_avg"]), ref)
    today_ratio = None
    if avg_volume and volumes[-1] is not None:
        today_ratio = round((volumes[-1] / max(pace, 0.05)) / avg_volume, 2)
    entry = round(pivot + 0.01, 2)
    true_range = atr(highs, lows, closes, 20, ref) or 0.0
    stop = max(pivot - STOP_ATR * true_range, pivot * (1 - MAX_STOP_PCT / 100))
    risk = entry - stop
    exit_ma = sma(closes, int(p["fast"]))
    periods = [str(r["period"]) for r in rows]
    close = closes[-1]
    return {
        "status": status,
        "label": STATUS_LABELS[status],
        "timeframe": tf,
        "period": period,
        "live": live,
        "trendOk": bool(template["pass"]),
        "trend": template["checks"],
        "rs": rs,
        "pivot": round(pivot, 4),
        "entry": entry,
        "close": round(close, 4),
        "distancePct": round((close / pivot - 1) * 100, 2),
        "extended": close > pivot * 1.05,
        "contractions": [
            {"from": periods[a], "fromPrice": round(hp, 4), "to": periods[z], "toPrice": round(lp, 4),
             "depthPct": round(depth * 100, 1)}
            for a, hp, z, lp, depth in base["contractions"]
        ],
        "baseStart": periods[base["start"]],
        "baseBars": ref - base["start"],
        "volumeRatio": round(base["volumeRatio"], 2) if base["volumeRatio"] is not None else None,
        "volumeDry": None if base["volumeRatio"] is None else base["volumeRatio"] < 1.0,
        "avgVolume": round(avg_volume) if avg_volume else None,
        "breakoutVolume": round(avg_volume * BREAKOUT_VOLUME) if avg_volume else None,
        "todayVolumeRatio": today_ratio,
        "breakoutPeriod": periods[b] if b is not None else None,
        "breakoutVolumeRatio": breakout_ratio,
        "stop": round(stop, 2),
        "stopPct": round(risk / entry * 100, 2) if entry else None,
        "target2R": round(entry + 2 * risk, 2),
        "target20": round(pivot * (1 + TARGET_PCT / 100), 2),
        "exitMa": round(exit_ma, 4) if exit_ma else None,
        "exitMaLabel": "50-day" if tf == "Daily" else "10-week",
    }


def rs_ranks(closes_by_symbol: Mapping[str, Sequence[float]]) -> dict[str, int]:
    """IBD-style weighted 12-month return, ranked 1-99 across the given symbols."""
    scores: dict[str, float] = {}
    for sym, closes in closes_by_symbol.items():
        if len(closes) < 64:
            continue
        def back(k: int) -> float:
            k = min(k, len(closes) - 1)
            return closes[-1] / closes[-1 - k] - 1 if closes[-1 - k] else 0.0
        scores[sym] = 0.4 * back(63) + 0.2 * back(126) + 0.2 * back(189) + 0.2 * back(252)
    ordered = sorted(scores, key=lambda s: scores[s])
    if len(ordered) == 1:
        return {ordered[0]: 99}
    return {s: 1 + round(i / (len(ordered) - 1) * 98) for i, s in enumerate(ordered)}


def market_filter(monthly_by_symbol: Mapping[str, Sequence[Mapping[str, Any]]]) -> dict | None:
    """SPY / QQQ's latest close against the 10-month EMA of completed months."""
    from momx.ema_touch import ema

    out: dict[str, Any] = {}
    for sym in MARKET_SYMBOLS:
        rows = [r for r in (monthly_by_symbol.get(sym) or []) if r.get("close") is not None]
        if len(rows) < MARKET_EMA + 2:
            continue
        completed = [float(r["close"]) for r in rows[:-1]]
        level = ema(completed, MARKET_EMA)[-1]
        close = float(rows[-1]["close"])
        out[sym] = {"close": round(close, 2), "ema": round(level, 2), "above": close > level,
                    "period": str(rows[-1]["period"])}
    if not out:
        return None
    return {"ok": all(v["above"] for v in out.values()), "symbols": out}


def session_pace(now: Any, latest_daily: str, latest_weekly: str) -> dict[str, float]:
    """Share of the newest Daily / Weekly bar already traded (1.0 = closed)."""
    from datetime import date, timedelta
    from zoneinfo import ZoneInfo

    et = now.astimezone(ZoneInfo("America/New_York"))
    minutes = (et.hour * 60 + et.minute) - (9 * 60 + 30) - 16  # SIP bars are 16 minutes late
    day = 1.0 if minutes >= 390 else max(0.05, minutes / 390) if minutes > 0 else 0.05
    today = et.date().isoformat()
    daily = day if latest_daily == today and et.weekday() < 5 else 1.0
    weekly = 1.0
    try:
        monday = date.fromisoformat(latest_weekly[:10])
    except ValueError:
        monday = None
    if monday is not None and monday <= et.date() < monday + timedelta(days=7) and et.weekday() < 5:
        weekly = min(1.0, max(0.05, (et.weekday() + (day if latest_daily == today else 0.0)) / 5))
        if et.weekday() == 4 and day >= 1.0:
            weekly = 1.0
    return {"Daily": daily, "Weekly": weekly}


# ---------------------------------------------------------------------------
# reading (never blocks, never raises)
# ---------------------------------------------------------------------------


def cache_key(tf: str) -> str:
    return f"vcp:{tf}"


def _rank(state: Mapping[str, Any]) -> tuple:
    status = str(state.get("status") or "")
    order = STATUS_ORDER.index(status) if status in STATUS_ORDER else len(STATUS_ORDER)
    return (0 if state.get("trendOk") else 1, order, -(state.get("rs") or 0))


def details(symbols: Iterable[str], name: str) -> dict[str, dict]:
    """``{symbol: verdict}`` for every Watchlist ticker with a VCP on the
    list's chart, trend template or not, in panel order."""
    from momx import ema_touch

    tf = parse_name(name)
    if not enabled() or tf is None:
        return {}
    states = ema_touch.cached_states(symbols, cache_key(tf))
    found = {s: state for s, state in states.items() if isinstance(state, Mapping) and state.get("status")}
    return {s: found[s] for s in sorted(found, key=lambda s: _rank(found[s]))}


def members(symbols: Iterable[str], name: str) -> list[str]:
    """The list's tickers: a VCP that passes the trend template, best first."""
    return [s for s, state in details(symbols, name).items() if state.get("trendOk")]


def market(name: str | None = None) -> dict | None:
    """The market filter from the last refresh (None when unknown/stale)."""
    from momx import ema_touch

    if not enabled():
        return None
    return ema_touch.cached_meta("market")


__all__ = [
    "DEFAULT_TIMEFRAME",
    "PARAMS",
    "STATUS_LABELS",
    "TIMEFRAMES",
    "cache_key",
    "current_lists",
    "detect_base",
    "details",
    "enabled",
    "is_derived",
    "list_name",
    "list_names",
    "market",
    "market_filter",
    "members",
    "parse_name",
    "rs_ranks",
    "session_pace",
    "set_timeframe",
    "timeframe",
    "trend_template",
    "vcp_state",
    "zigzag",
]
