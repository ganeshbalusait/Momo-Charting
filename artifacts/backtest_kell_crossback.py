"""Back-test of Oliver Kell's "EMA Crossback" as written in the American Compound
article (2026-11-07), on every stock in watchlist.txt, every setup (not hand-picked).

DATA  Yahoo daily bars since 2000 from artifacts/leap_ema_daily_cache (no refetch).
      Survivor bias: only today's watchlist names, so stocks that died are missing.

RULES (article's five steps, made exact; my definitions where it is vague are marked *)
  1 Leader:   10 and 21 EMA both higher than 5 days ago, close > 50-day SMA,
              * stock up >= 25% over the prior 63 trading days (measured at the swing high).
  2 Pullback: * swing high = highest high of the last 25 bars, 3-20 bars ago.
              Pullback low 5%-19% below that high, and the pullback low reached the
              10/21 EMA zone (* low <= 21 EMA x 1.01).
              Quiet: average volume of the last 5 days < 50-day average volume.
  3 Pivot:    * highest high of the pullback bars (after the swing high, before today),
              last 5 of them at most.
  4 Buy:      today closes above the pivot AND above both EMAs, yesterday's close did not.
              Do not chase: skip if today opened more than 3% above the pivot.
              Entry = today's close.
  5 Stop:     just below the pullback low (0.5% under). A gap through the stop fills at the open.
  Exit A:     first close below the 21 EMA.   Exit B: first close below the 50-day.
  One open trade per ticker at a time. Max hold 250 bars.

BASELINE  Buy at the close on every day the ticker passes step 1 (leader) only, same stop
          distance in % as the median setup, same exits. Tells us whether the pullback
          rules add anything over "just own leaders".

SHORT-OPTION VIEW  For each entry: did the stock's HIGH reach +3% / +5% within 5 trading
          days, and the 5-day close change. Compared with the baseline.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
CACHE = HERE / "leap_ema_daily_cache"
OUT = HERE / "kell_crossback_results.json"


def load(sym: str) -> pd.DataFrame | None:
    p = CACHE / f"{sym}.json"
    if not p.exists():
        return None
    res = json.loads(p.read_text())["chart"]["result"][0]
    if res["meta"].get("instrumentType") != "EQUITY":
        return None
    q = res["indicators"]["quote"][0]
    df = pd.DataFrame({k: q[k] for k in ("open", "high", "low", "close", "volume")},
                      index=pd.to_datetime(res["timestamp"], unit="s").normalize()).dropna()
    df = df[~df.index.duplicated(keep="last")]
    # Former SPACs: drop flat placeholder bars at the start.
    flat = (df["high"] == df["low"]) & (df["volume"] <= 0)
    if flat.any():
        df = df[~flat]
    return df if len(df) > 300 else None


def simulate(o, h, l, c, e21, s50, i, stop, exit_kind):
    """Walk from bar i+1. Returns (exit_index, exit_price, reason)."""
    n = len(c)
    for j in range(i + 1, min(n, i + 251)):
        if l[j] <= stop:
            return j, min(o[j], stop), "stop"
        line = e21[j] if exit_kind == "21" else s50[j]
        if c[j] < line:
            return j, c[j], "line"
    j = min(n - 1, i + 250)
    return j, c[j], "open" if j == n - 1 else "max"


def setups(df: pd.DataFrame):
    o, h, l, c, v = (df[k].to_numpy(float) for k in ("open", "high", "low", "close", "volume"))
    cs = df["close"]
    e10 = cs.ewm(span=10, adjust=False).mean().to_numpy()
    e21 = cs.ewm(span=21, adjust=False).mean().to_numpy()
    s50 = cs.rolling(50).mean().to_numpy()
    v5 = pd.Series(v).rolling(5).mean().to_numpy()
    v50 = pd.Series(v).rolling(50).mean().to_numpy()
    n = len(c)
    leader = np.zeros(n, bool)
    sig = []
    for i in range(70, n):
        lead = (e10[i] > e10[i - 5] and e21[i] > e21[i - 5] and c[i] > s50[i])
        leader[i] = lead
        if not lead:
            continue
        lo_w = i - 25
        win_h = h[lo_w:i]
        k = lo_w + int(np.argmax(win_h))           # swing high bar
        back = i - k
        if back < 3 or back > 20:
            continue
        if k < 63 or c[k - 63] <= 0 or h[k] / c[k - 63] - 1 < 0.25:
            continue
        pb = slice(k + 1, i)                        # pullback bars, before today
        pl = l[pb].min()
        depth = 1 - pl / h[k]
        if not (0.05 <= depth <= 0.19):
            continue
        jlow = k + 1 + int(np.argmin(l[pb]))
        if pl > e21[jlow] * 1.01:
            continue
        if not (v5[i - 1] < v50[i - 1]):
            continue
        pivot = h[max(k + 1, i - 5):i].max()
        if not (c[i] > pivot and c[i] > e10[i] and c[i] > e21[i] and c[i - 1] <= pivot):
            continue
        if o[i] > pivot * 1.03:
            continue
        sig.append((i, pl * 0.995))
    return (o, h, l, c, e21, s50), sig, leader


def trades(arrs, sig, exit_kind, dates, sym):
    o, h, l, c, e21, s50 = arrs
    out, busy = [], -1
    for i, stop in sig:
        if i <= busy:
            continue
        j, px, why = simulate(o, h, l, c, e21, s50, i, stop, exit_kind)
        busy = j
        entry = c[i]
        risk = 1 - stop / entry
        f5 = slice(i + 1, min(len(c), i + 6))
        hi5 = h[f5].max() / entry - 1 if f5.stop > f5.start else np.nan
        c5 = c[min(len(c) - 1, i + 5)] / entry - 1
        out.append({"sym": sym, "date": str(dates[i].date()), "year": dates[i].year,
                    "ret": px / entry - 1, "risk": risk, "R": (px / entry - 1) / risk,
                    "bars": j - i, "why": why, "hi5": hi5, "c5": c5})
    return out


def summ(rows):
    if not rows:
        return None
    r = np.array([x["ret"] for x in rows])
    R = np.array([x["R"] for x in rows])
    hi5 = np.array([x["hi5"] for x in rows if not np.isnan(x["hi5"])])
    c5 = np.array([x["c5"] for x in rows])
    return {"n": len(rows), "win": round(float((r > 0).mean() * 100), 1),
            "avg": round(float(r.mean() * 100), 2), "median": round(float(np.median(r) * 100), 2),
            "avgR": round(float(R.mean()), 2), "medR": round(float(np.median(R)), 2),
            "big20": round(float((r >= 0.20).mean() * 100), 1),
            "stopped": round(float(np.mean([x["why"] == "stop" for x in rows]) * 100), 1),
            "avgDays": round(float(np.mean([x["bars"] for x in rows])), 1),
            "risk": round(float(np.median([x["risk"] for x in rows]) * 100), 1),
            "up3in5": round(float((hi5 >= 0.03).mean() * 100), 1),
            "up5in5": round(float((hi5 >= 0.05).mean() * 100), 1),
            "close5": round(float(np.median(c5) * 100), 2)}


def main():
    syms = [s.strip().upper() for s in (ROOT / "watchlist.txt").read_text().split() if s.strip()]
    rows = {"A": [], "B": []}
    base = {"A": [], "B": []}
    used = 0
    for sym in syms:
        df = load(sym)
        if df is None:
            continue
        df = df[df.index >= "2003-01-01"]
        if len(df) < 300:
            continue
        used += 1
        arrs, sig, leader = setups(df)
        for key, kind in (("A", "21"), ("B", "50")):
            rows[key] += trades(arrs, sig, kind, df.index, sym)
        # Baseline: every leader day, stop 6% below the close (≈ median setup risk).
        c = arrs[3]
        bsig = [(i, c[i] * 0.94) for i in np.flatnonzero(leader)]
        for key, kind in (("A", "21"), ("B", "50")):
            base[key] += trades(arrs, bsig, kind, df.index, sym)
    res = {"stocks": used}
    for key in ("A", "B"):
        R, Bs = rows[key], base[key]
        res[key] = {
            "all": summ(R), "base": summ(Bs),
            "2005-2018": summ([x for x in R if 2005 <= x["year"] <= 2018]),
            "2019-2026": summ([x for x in R if x["year"] >= 2019]),
            "base 2019-2026": summ([x for x in Bs if x["year"] >= 2019]),
            "2025-2026": summ([x for x in R if x["year"] >= 2025]),
        }
    a = sorted(rows["A"], key=lambda x: x["ret"])
    res["worst"] = [(x["sym"], x["date"], round(x["ret"] * 100, 1)) for x in a[:5]]
    res["best"] = [(x["sym"], x["date"], round(x["ret"] * 100, 1)) for x in a[-8:]]
    top = sorted(rows["A"], key=lambda x: -x["ret"])
    tot = sum(x["ret"] for x in rows["A"])
    res["share_of_profit_top5pct"] = round(sum(x["ret"] for x in top[: max(1, len(top) // 20)]) / tot * 100, 1) if tot else None
    OUT.write_text(json.dumps(res, indent=1))
    print(json.dumps(res, indent=1))


if __name__ == "__main__":
    main()
