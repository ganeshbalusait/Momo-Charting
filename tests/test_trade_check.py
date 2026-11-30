"""Unit: momx/trade_check.py, Size & check (2026-11-30): limits, today's numbers from fixture fills, holding,
earnings, IV rank, market day, plans and the one daily-limit phone alert. Saved files only; the push is faked."""
from __future__ import annotations

import gzip
import json
from datetime import date, datetime
from pathlib import Path

import pytest

from momx import flags, my_insights, schwab_history
from momx import trade_check as tc

ET = tc.ET
TODAY = "2026-12-02"                                     # a Wednesday
NOW = datetime(2026, 12, 2, 10, 30, tzinfo=ET)
AAPL = "AAPL  261205C00230000"
NVDA = "NVDA  261204P00180000"


@pytest.fixture(autouse=True)
def scratch(tmp_path, monkeypatch):
    monkeypatch.setenv("AGX_INSIGHTS_DIR", str(tmp_path / "insights"))
    monkeypatch.setenv("AGX_TRADE_CHECK_DIR", str(tmp_path / "trade_check"))
    monkeypatch.delenv("AGX_TRADE_CHECK_ALERT", raising=False)
    monkeypatch.setattr(flags, "EARNINGS_MANUAL_IMPORT_PATH", tmp_path / "earnings_manual_imports.json")
    monkeypatch.setattr(tc, "artifacts_root", lambda: tmp_path / "artifacts")
    tc._IV_CACHE.clear()
    return tmp_path


_N = {"n": 0}


def fill(at, side, qty, price, symbol=AAPL, order=None, fees=0.0, effect=None, kind="trade"):
    _N["n"] += 1
    und, rest = symbol.split()[0], symbol.split()[-1]
    expiry = f"20{rest[0:2]}-{rest[2:4]}-{rest[4:6]}"
    return {"id": f"f{_N['n']}", "activityId": f"a{_N['n']}", "orderId": order or f"o{_N['n']}", "account": "…5678",
            "at": at, "day": at[:10], "underlying": und, "optionSymbol": symbol, "assetType": "OPTION",
            "putCall": "CALL" if rest[6] == "C" else "PUT", "strike": int(rest[7:]) / 1000, "expiry": expiry,
            "dte": (date.fromisoformat(expiry) - date.fromisoformat(at[:10])).days, "side": side, "positionEffect": effect,
            "quantity": float(qty), "price": float(price), "fees": fees, "multiplier": 100.0, "kind": kind}


def t(day, hh, mm):
    return f"{day}T{hh:02d}:{mm:02d}:00-05:00"


def save_fills(fills):
    schwab_history.save_store({"fills": {f["id"]: f for f in fills}})


# ---------------------------------------------------------------- limits
def test_defaults_are_the_contract_values():
    assert tc.load_limits() == {**tc.DEFAULTS, "savedAt": None}
    assert tc.DEFAULTS == {"money": 5000.0, "maxLossPerTrade": 150.0, "maxMoneyPerTrade": 500.0, "dailyLossLimit": 300.0,
                           "maxTradesPerDay": 3, "windowStart": "09:35", "windowEnd": "11:30", "pauseAfterLossMinutes": 15,
                           "stopPct": 50.0, "spreadWarnPct": 6.0, "ivWarnRank": 70}


def test_money_and_percent_arrive_as_text():
    got = tc.validate_limits({**tc.DEFAULTS, "money": "$5,000", "stopPct": "50%", "maxLossPerTrade": " $ 150 ",
                              "maxTradesPerDay": "3", "windowStart": "9:40"})
    assert got["money"] == 5000.0 and got["stopPct"] == 50.0 and got["maxLossPerTrade"] == 150.0
    assert got["maxTradesPerDay"] == 3 and got["windowStart"] == "09:40"


@pytest.mark.parametrize("field,value,words", [
    ("money", 99, "Money must be between $100 and $10,000,000"),
    ("money", 10_000_001, "Money must be between"),
    ("money", "a lot", "Money must be a number"),
    ("money", True, "Money must be a number"),
    ("maxLossPerTrade", 9, "Max loss per trade must be between $10 and your money ($5,000)"),
    ("maxLossPerTrade", 5001, "Max loss per trade must be between"),
    ("maxMoneyPerTrade", 6000, "Max money per trade must be between $10 and your money"),
    ("dailyLossLimit", 5, "Daily loss limit must be between $10"),
    ("maxTradesPerDay", 0, "Max trades per day must be a whole number from 1 to 50"),
    ("maxTradesPerDay", 51, "Max trades per day"),
    ("maxTradesPerDay", 2.5, "Max trades per day must be a whole number"),
    ("windowStart", "09:00", "Window start must be a time like 09:35 between 09:30 and 16:00"),
    ("windowEnd", "16:30", "Window end must be a time"),
    ("windowEnd", "nine", "Window end must be a time"),
    ("windowStart", "12:00", "Window start must be earlier than window end"),
    ("pauseAfterLossMinutes", -1, "Pause after a loss must be a whole number of minutes from 0 to 240"),
    ("pauseAfterLossMinutes", 241, "Pause after a loss"),
    ("stopPct", 4, "Stop must be between 5% and 95%"),
    ("stopPct", "96%", "Stop must be between"),
    ("spreadWarnPct", 0.5, "Spread warning must be between 1% and 50%"),
    ("spreadWarnPct", 51, "Spread warning"),
    ("ivWarnRank", 0, "IV warning rank must be a whole number from 1 to 100"),
    ("ivWarnRank", 101, "IV warning rank"),
])
def test_each_field_is_checked_in_plain_words(field, value, words):
    with pytest.raises(tc.CheckError) as caught:
        tc.validate_limits({**tc.DEFAULTS, field: value})
    assert words in caught.value.message and caught.value.status == 400


def test_edges_are_allowed():
    got = tc.validate_limits({**tc.DEFAULTS, "money": 100, "maxLossPerTrade": 100, "maxMoneyPerTrade": 10, "dailyLossLimit": 100,
                              "maxTradesPerDay": 50, "windowStart": "09:30", "windowEnd": "16:00", "pauseAfterLossMinutes": 0,
                              "stopPct": 95, "spreadWarnPct": 1, "ivWarnRank": 100})
    assert got["money"] == 100.0 and got["windowEnd"] == "16:00"


def test_merge_save_and_reset():
    saved = tc.save_limits({"money": "$8,000", "dailyLossLimit": 400}, now=NOW)
    assert saved["money"] == 8000.0 and saved["dailyLossLimit"] == 400.0 and saved["maxTradesPerDay"] == 3
    assert saved["savedAt"] == "2026-12-02T10:30:00-05:00" and tc.load_limits() == saved
    again = tc.save_limits({"maxTradesPerDay": 5}, now=NOW)              # a second partial keeps the first
    assert again["money"] == 8000.0 and again["maxTradesPerDay"] == 5
    with pytest.raises(tc.CheckError):
        tc.save_limits({"maxLossPerTrade": 9000}, now=NOW)               # more than his money: refused, nothing saved
    assert tc.load_limits()["maxLossPerTrade"] == 150.0
    with pytest.raises(tc.CheckError):
        tc.save_limits("money=1", now=NOW)
    reset = tc.reset_limits(now=NOW)
    assert {k: reset[k] for k in tc.DEFAULTS} == tc.DEFAULTS and reset["savedAt"] == "2026-12-02T10:30:00-05:00"
    assert tc.load_limits() == reset


def test_a_broken_stored_copy_gives_the_defaults():
    tc.limits_path().parent.mkdir(parents=True, exist_ok=True)
    tc.limits_path().write_text(json.dumps({"money": 50, "savedAt": "x"}), encoding="utf-8")
    assert tc.load_limits() == tc.defaults()


# ---------------------------------------------------------------- today's numbers
def fixture_fills():
    return [
        # Yesterday: a loss closed yesterday does not count today.
        fill(t("2026-12-01", 10, 0), "BUY", 2, 3.00, order="y1", effect="OPENING"),
        fill(t("2026-12-01", 10, 30), "SELL", 2, 1.00, order="y2", effect="CLOSING"),
        # Today, order 1 filled in two parts (one order, two fills): +$100 after $1.30 fees.
        fill(t(TODAY, 9, 40), "BUY", 1, 2.00, order="b1", effect="OPENING", fees=0.65),
        fill(t(TODAY, 9, 40), "BUY", 1, 2.00, order="b1", effect="OPENING"),
        fill(t(TODAY, 9, 55), "SELL", 2, 2.50, order="s1", effect="CLOSING", fees=0.65),
        # Today, order 2: -$151.30.
        fill(t(TODAY, 10, 5), "BUY", 1, 3.00, symbol=NVDA, order="b2", effect="OPENING", fees=0.65),
        fill(t(TODAY, 10, 20), "SELL", 1, 1.50, symbol=NVDA, order="s2", effect="CLOSING", fees=0.65),
        # Today, order 3 still open.
        fill(t(TODAY, 10, 25), "BUY", 3, 1.20, order="b3", effect="OPENING"),
    ]


def test_today_counts_only_todays_closed_trades_and_opening_orders():
    got = tc.today_numbers(fixture_fills(), tc.DEFAULTS, NOW, {"lastReadAt": "2026-12-02T10:26:00-05:00", "state": "ok",
                                                               "canRefresh": False, "nextManualAt": "2026-12-02T11:26:00-05:00"})
    assert got["day"] == TODAY
    assert got["closedPnl"] == round(98.7 - 151.3, 2) == -52.6
    assert got["trades"] == 3                                            # b1 (two fills), b2, b3 - not y1, not the sells
    assert got["lastLoss"] == {"at": t(TODAY, 10, 20), "symbol": "NVDA", "pnl": -151.3}
    assert got["limitReached"] is False
    assert got["closed"] == [{"symbol": "NVDA", "contract": "NVDA 180P 12/4", "exitAt": t(TODAY, 10, 20), "pnl": -151.3},
                             {"symbol": "AAPL", "contract": "AAPL 230C 12/5", "exitAt": t(TODAY, 9, 55), "pnl": 98.7}]
    assert got["fromSchwab"] == {"lastReadAt": "2026-12-02T10:26:00-05:00", "state": "ok", "canRefresh": False,
                                 "nextManualAt": "2026-12-02T11:26:00-05:00"}


def test_limit_reached_at_exactly_the_limit():
    fills = [fill(t(TODAY, 9, 40), "BUY", 1, 4.00, order="a", effect="OPENING"),
             fill(t(TODAY, 9, 50), "SELL", 1, 1.00, order="b", effect="CLOSING")]       # exactly -$300
    assert tc.today_numbers(fills, tc.DEFAULTS, NOW)["limitReached"] is True
    assert tc.today_numbers(fills, {**tc.DEFAULTS, "dailyLossLimit": 301}, NOW)["limitReached"] is False


def test_no_fills_is_zero_and_no_last_loss():
    got = tc.today_numbers([], tc.DEFAULTS, NOW, None)
    assert (got["closedPnl"], got["trades"], got["lastLoss"], got["limitReached"], got["closed"]) == (0.0, 0, None, False, [])
    assert got["fromSchwab"] == {"lastReadAt": None, "state": "never", "canRefresh": False, "nextManualAt": None}


def test_holding_is_this_symbols_open_positions_only():
    _, open_positions = my_insights.pair_trades(fixture_fills() + [
        fill(t(TODAY, 10, 26), "BUY", 2, 2.0, symbol=NVDA, order="b4", effect="OPENING")], TODAY)
    assert tc.holding_of(open_positions, "AAPL") == [{"optionSymbol": AAPL, "quantity": 3.0, "putCall": "CALL", "strike": 230.0,
                                                      "expiry": "2026-12-05"}]
    assert [h["optionSymbol"] for h in tc.holding_of(open_positions, "NVDA")] == [NVDA]
    assert tc.holding_of(open_positions, "TSLA") == [] and tc.holding_of(open_positions, None) == []


# ---------------------------------------------------------------- earnings
def test_earnings_from_the_saved_calendars(scratch):
    (scratch / "earnings_manual_imports.json").write_text(json.dumps([{"symbol": "AAPL", "date": "2026-12-20"},
                                                                      {"symbol": "OLD", "date": "2026-11-01"}]), encoding="utf-8")
    assert tc.earnings_for("AAPL", NOW, events={"items": []}) == {"date": "2026-12-20", "daysAway": 18}
    events = {"items": [{"kind": "earnings", "symbol": "AAPL", "date": "2026-12-04"},
                        {"kind": "economic", "symbol": None, "date": "2026-12-03"}]}
    assert tc.earnings_for("aapl", NOW, events=events) == {"date": "2026-12-04", "daysAway": 2}   # the nearer one
    assert tc.earnings_for("OLD", NOW, events={"items": []}) is None                             # in the past
    assert tc.earnings_for("MSFT", NOW, events={"items": []}) is None and tc.earnings_for(None, NOW) is None


# ---------------------------------------------------------------- IV
def chain(price, scanned, expiries, vol=None, moves=None):
    """expiries: {expiry: dte}. Rows for strikes price-5, price, price+5 on both sides."""
    rows = []
    for expiry, dte in expiries.items():
        for strike in (price - 5, price, price + 5):
            for side in ("CALL", "PUT"):
                row = {"symbol": f"X{expiry}{side}{strike}", "side": side, "expiry": expiry, "days_to_expiration": dte,
                       "strike": float(strike)}
                if vol is not None:
                    row["volatility"] = vol(expiry, side, strike)
                rows.append(row)
    return {"symbol": "AAPL", "underlyingPrice": float(price), "scannedAt": scanned, "impliedVolatility": 29.0,
            "selectedExpiryChainRows": rows, "expiryExpectedMoves": moves or {}}


def test_iv_reading_uses_the_nearest_strikes_of_the_expiry_nearest_30_days():
    # 12-24 (22 days) is nearer 30 than 01-16 (45 days); the call and put at the 200 strike nearest $200 give 30 and 34.
    c = chain(200, "2026-12-02T15:00:00-05:00", {"2026-12-04": 2, "2026-12-24": 22, "2027-01-16": 45},
              vol=lambda e, s, k: {"2026-12-24": {"CALL": 30.0, "PUT": 34.0}}.get(e, {}).get(s, 99.0) if k == 200 else 77.0)
    assert tc.iv_reading(c) == 32.0
    # 01-08 is 37 days: |37 - 30| = 7 beats |22 - 30| = 8.
    c2 = chain(200, "2026-12-02T15:00:00-05:00", {"2026-12-24": 22, "2027-01-08": 37},
               vol=lambda e, s, k: (40.0 if e == "2027-01-08" else 20.0) if k == 200 else 77.0)
    assert tc.iv_reading(c2) == 40.0


def test_iv_reading_skips_expiries_under_5_days():
    c = chain(200, "2026-12-02T15:00:00-05:00", {"2026-12-04": 2, "2026-12-07": 5},
              vol=lambda e, s, k: (10.0 if e == "2026-12-04" else 25.0))
    assert tc.iv_reading(c) == 25.0
    assert tc.iv_reading(chain(200, "x", {"2026-12-04": 2}, vol=lambda e, s, k: 10.0)) is None


def test_iv_reading_falls_back_to_the_expected_move():
    # The saved files carry no per-row volatility: move = price * IV * sqrt((dte - 1) / 365).
    import math
    move = 200 * 0.25 * math.sqrt(21 / 365)
    c = chain(200, "2026-12-02T15:00:00-05:00", {"2026-12-24": 22}, moves={"2026-12-24": round(move, 4)})
    assert tc.iv_reading(c) == pytest.approx(25.0, abs=0.01)
    assert tc.iv_reading(chain(200, "x", {"2026-12-24": 22})) is None    # neither: no reading
    assert tc.iv_reading({"underlyingPrice": 0}) is None and tc.iv_reading(None) is None


def write_chain(path: Path, doc: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(path, "wt", encoding="utf-8") as handle:
        json.dump(doc, handle)


def seed_history(art: Path, ivs: dict[str, float], symbol="AAPL"):
    for day, iv in ivs.items():
        # an earlier slot with a different value: the LAST slot of the day wins
        write_chain(art / "oi_chain_history" / day / "0935" / f"{symbol}.json.gz",
                    chain(200, f"{day}T09:35:00-05:00", {"2026-12-31": 30}, vol=lambda e, s, k: 999.0))
        write_chain(art / "oi_chain_history" / day / "1535" / f"{symbol}.json.gz",
                    chain(200, f"{day}T15:35:00-05:00", {"2026-12-31": 30}, vol=lambda e, s, k, v=iv: v))


DAYS12 = ["2026-11-13", "2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-23", "2026-11-24",
          "2026-11-25", "2026-11-27", "2026-11-30", "2026-12-01"]


def test_iv_rank_with_enough_days(scratch):
    art = scratch / "artifacts"
    seed_history(art, {d: 20.0 + i for i, d in enumerate(DAYS12)})       # 20 .. 31
    write_chain(art / "oi_chain_cache" / "AAPL.json.gz", chain(200, "2026-12-02T10:29:00-05:00", {"2026-12-31": 29},
                                                                vol=lambda e, s, k: 28.0))
    got = tc.iv_rank("AAPL", NOW)
    assert got == {"current": 28.0, "low": 20.0, "high": 31.0, "rank": round((28 - 20) / 11 * 100), "days": 13,
                   "note": "IV vs the last 13 saved days (not a full year)"}
    # with no live chain the newest saved day is current
    (art / "oi_chain_cache" / "AAPL.json.gz").unlink()
    tc._IV_CACHE.clear()
    got = tc.iv_rank("AAPL", NOW)
    assert got["current"] == 31.0 and got["rank"] == 100 and got["days"] == 12


def test_iv_rank_too_few_days_flat_and_none(scratch):
    art = scratch / "artifacts"
    seed_history(art, {d: 20.0 + i for i, d in enumerate(DAYS12[:4])})
    got = tc.iv_rank("AAPL", NOW)
    assert got == {"current": 23.0, "low": 20.0, "high": 23.0, "rank": None, "days": 4,
                   "note": "Only 4 days saved; IV rank needs 10."}
    seed_history(art, {d: 30.0 for d in DAYS12}, symbol="MSFT")
    flat = tc.iv_rank("MSFT", NOW)
    assert flat["rank"] is None and flat["days"] == 12 and "has not moved" in flat["note"]
    assert tc.iv_rank("TSLA", NOW) is None and tc.iv_rank(None, NOW) is None


def test_past_days_are_cached(scratch, monkeypatch):
    art = scratch / "artifacts"
    seed_history(art, {d: 20.0 + i for i, d in enumerate(DAYS12)})
    tc.iv_rank("AAPL", NOW)
    reads = []
    real = tc._read_chain
    monkeypatch.setattr(tc, "_read_chain", lambda path: reads.append(path) or real(path))
    tc.iv_rank("AAPL", NOW)
    assert reads == []


# ---------------------------------------------------------------- market day
def test_market_day_open_half_day_holiday_weekend():
    assert tc.market_day(NOW) == {"open": True, "halfDay": False, "closeAt": "16:00", "note": ""}
    assert tc.market_day(datetime(2026, 11, 26, 10, tzinfo=ET)) == {"open": False, "halfDay": False, "closeAt": "16:00",
                                                                    "note": "Thanksgiving: market closed"}
    half = tc.market_day(datetime(2026, 11, 27, 10, tzinfo=ET))
    assert half == {"open": True, "halfDay": True, "closeAt": "13:00",
                    "note": "Day after Thanksgiving: market closes at 1:00 PM ET"}
    assert tc.market_day(datetime(2026, 12, 24, 10, tzinfo=ET))["halfDay"] is True
    assert tc.market_day(datetime(2026, 12, 5, 10, tzinfo=ET))["note"] == "Weekend: market closed"
    assert tc.market_day(datetime(2027, 3, 26, 10, tzinfo=ET))["note"] == "Good Friday: market closed"


def test_every_app_holiday_has_a_name():
    from momx import chart_levels
    assert set(chart_levels.MARKET_HOLIDAYS) <= set(tc.HOLIDAY_NAMES)
    assert set(chart_levels.EARLY_CLOSE_DAYS) <= set(tc.EARLY_CLOSE_NAMES)


# ---------------------------------------------------------------- plans
PLAN = {"symbol": "aapl", "contract": "AAPL 230C 12/5", "qty": 2, "entry": 1.25, "stop": "0.62", "lossAtStop": 126,
        "checks": [{"key": "window", "status": "ok", "text": "Inside your 09:35-11:30 window"},
                   {"key": "spread", "status": "read", "text": "Spread 7% (over your 6%)"}]}


def test_plan_saved_and_listed_newest_first():
    first = tc.save_plan(PLAN, now=NOW)
    assert first["symbol"] == "AAPL" and first["qty"] == 2 and first["stop"] == 0.62 and first["lossAtStop"] == 126.0
    assert first["at"] == "2026-12-02T10:30:00-05:00" and len(first["id"]) == 12 and first["checks"] == PLAN["checks"]
    second = tc.save_plan({**PLAN, "symbol": "NVDA"}, now=datetime(2026, 12, 2, 10, 45, tzinfo=ET))
    assert [p["id"] for p in tc.load_plans(TODAY)] == [second["id"], first["id"]]
    assert tc.load_plans("2026-12-01") == []
    saved = json.loads(tc.plans_path(TODAY).read_text(encoding="utf-8"))
    assert saved["day"] == TODAY and len(saved["plans"]) == 2


@pytest.mark.parametrize("change,words", [
    ({"symbol": "not a ticker"}, "Symbol must be a ticker"),
    ({"contract": ""}, "Contract must be a short text"),
    ({"contract": "x" * 81}, "Contract must be"),
    ({"qty": 0}, "Quantity must be a whole number"),
    ({"qty": 1.5}, "Quantity must be a whole number"),
    ({"qty": True}, "Quantity"),
    ({"entry": 0}, "Entry must be more than $0"),
    ({"entry": "abc"}, "Entry must be a number"),
    ({"stop": -1}, "Stop must be a price"),
    ({"lossAtStop": None}, "Loss at stop must be a number"),
    ({"checks": "ok"}, "Checks must be a list"),
    ({"checks": [{"key": "k", "status": "ok", "text": "t"}] * 31}, "at most 30 checks"),
    ({"checks": [{"key": "k", "status": "maybe", "text": "t"}]}, "ok, read or stop"),
    ({"checks": [{"key": "k", "status": "ok", "text": "x" * 301}]}, "at most 300 characters"),
    ({"checks": [{"key": "", "status": "ok", "text": "t"}]}, "short key"),
])
def test_plan_validation(change, words):
    with pytest.raises(tc.CheckError) as caught:
        tc.save_plan({**PLAN, **change}, now=NOW)
    assert words in caught.value.message
    assert not tc.plans_path(TODAY).exists()


# ---------------------------------------------------------------- the phone alert
def losing_store():
    return {"fills": {f["id"]: f for f in [fill(t(TODAY, 9, 40), "BUY", 1, 4.10, order="a", effect="OPENING"),
                                            fill(t(TODAY, 9, 50), "SELL", 1, 1.00, order="b", effect="CLOSING")]}}   # -$310


STATUS = {"lastReadAt": "2026-12-02T10:05:00-05:00", "state": "ok", "canRefresh": False, "nextManualAt": None}


class Poster:
    def __init__(self, fail=False):
        self.calls, self.fail = [], fail

    def __call__(self, topic, title, body, tags):
        self.calls.append((topic, title, body, tags))
        if self.fail:
            raise OSError("ntfy down")


def test_alert_sends_once_and_not_again_after_a_restart():
    poster = Poster()
    got = tc.check_alert(NOW, poster=poster, topics=["topic-1"], store=losing_store(), status=STATUS)
    assert got["sent"] is True and len(poster.calls) == 1
    topic, title, body, _ = poster.calls[0]
    assert topic == "topic-1"
    assert body == ("Daily loss limit reached: −$310 of your $300 (Schwab, read 10:05 AM). "
                    "The check starts fresh tomorrow.")
    assert tc.alert_status(NOW) == {"sentToday": True, "sentAt": "2026-12-02T10:30:00-05:00"}
    tc._IV_CACHE.clear()                                                  # "restart": only the file remains
    again = tc.check_alert(datetime(2026, 12, 2, 10, 31, tzinfo=ET), poster=poster, topics=["topic-1"],
                           store=losing_store(), status=STATUS)
    assert again == {"sent": False, "reason": "already sent"} and len(poster.calls) == 1
    # next day: fresh (and the fills are yesterday's, so nothing to send)
    assert tc.alert_status(datetime(2026, 12, 3, 10, tzinfo=ET)) == {"sentToday": False, "sentAt": None}


def test_alert_does_nothing_under_the_limit_on_a_weekend_without_a_topic_or_when_off(monkeypatch):
    poster = Poster()
    under = {"fills": {f["id"]: f for f in [fill(t(TODAY, 9, 40), "BUY", 1, 2.0, order="a", effect="OPENING"),
                                             fill(t(TODAY, 9, 50), "SELL", 1, 1.0, order="b", effect="CLOSING")]}}
    assert tc.check_alert(NOW, poster=poster, topics=["t"], store=under, status=STATUS)["reason"] == "under the limit"
    saturday = datetime(2026, 12, 5, 10, 30, tzinfo=ET)
    assert tc.check_alert(saturday, poster=poster, topics=["t"], store=losing_store(), status=STATUS)["reason"] == "market closed"
    assert tc.check_alert(datetime(2026, 12, 2, 9, 0, tzinfo=ET), poster=poster, topics=["t"], store=losing_store(),
                          status=STATUS)["reason"] == "market closed"
    assert tc.check_alert(NOW, poster=poster, topics=[], store=losing_store(), status=STATUS) == {"sent": False, "reason": "no topic"}
    assert not tc.alert_path().exists()                                   # no topic: nothing recorded
    monkeypatch.setenv("AGX_TRADE_CHECK_ALERT", "0")
    assert tc.check_alert(NOW, poster=poster, topics=["t"], store=losing_store(), status=STATUS) == {"sent": False, "reason": "off"}
    assert tc.start(lambda email: True) is None                           # no thread when off
    assert poster.calls == []


def test_a_failed_push_is_tried_once_more_then_given_up():
    bad = Poster(fail=True)
    first = tc.check_alert(NOW, poster=bad, topics=["t"], store=losing_store(), status=STATUS)
    assert first["sent"] is False and first["reason"] == "push failed"
    assert tc.alert_status(NOW) == {"sentToday": False, "sentAt": None}
    second = tc.check_alert(NOW, poster=bad, topics=["t"], store=losing_store(), status=STATUS)
    assert second["reason"] == "push failed"
    third = tc.check_alert(NOW, poster=Poster(), topics=["t"], store=losing_store(), status=STATUS)
    assert third == {"sent": False, "reason": "gave up"} and len(bad.calls) == 2
    saved = json.loads(tc.alert_path().read_text(encoding="utf-8"))
    assert saved["attempts"] == 2 and saved["sentAt"] is None and saved["lastError"] == "OSError"


def test_owner_topics_are_the_admin_accounts_only():
    configs = {"owner@example.com": {"ntfyTopic": "own"}, "viewer@example.com": {"ntfyTopic": "view"},
               "_default": {"ntfyTopic": "dflt"}, "admin2@example.com": {"ntfyTopic": ""}}
    admins = {"owner@example.com", "admin2@example.com"}
    assert tc.owner_topics(lambda e: e in admins, configs) == ["own"]
    assert tc.owner_topics(None, configs) == []


def test_the_alert_reads_the_saved_fills_and_limits_by_itself():
    save_fills(list(losing_store()["fills"].values()))
    tc.save_limits({"dailyLossLimit": 400}, now=NOW)
    poster = Poster()
    assert tc.check_alert(NOW, poster=poster, topics=["t"], status=STATUS)["reason"] == "under the limit"
    tc.save_limits({"dailyLossLimit": 310}, now=NOW)
    assert tc.check_alert(NOW, poster=poster, topics=["t"], status=STATUS)["sent"] is True
    assert "of your $310" in poster.calls[0][2]


# ---------------------------------------------------------------- the whole reply
def test_build_shape_with_and_without_a_symbol(scratch):
    save_fills(fixture_fills())
    tc.save_plan(PLAN, now=NOW)
    seed_history(scratch / "artifacts", {d: 20.0 + i for i, d in enumerate(DAYS12[:3])})
    got = tc.build("aapl", NOW)
    assert set(got) == {"ok", "asOf", "limits", "defaults", "today", "holding", "earnings", "iv", "market", "plans", "alert"}
    assert got["ok"] is True and got["asOf"] == "2026-12-02T10:30:00-05:00"
    assert got["defaults"] == tc.defaults() and got["today"]["closedPnl"] == -52.6
    assert [h["optionSymbol"] for h in got["holding"]] == [AAPL] and got["iv"]["days"] == 3 and got["iv"]["rank"] is None
    assert got["market"]["open"] is True and len(got["plans"]) == 1 and got["alert"] == {"sentToday": False, "sentAt": None}
    bare = tc.build(None, NOW)
    assert bare["holding"] == [] and bare["earnings"] is None and bare["iv"] is None
    with pytest.raises(tc.CheckError) as caught:
        tc.build("AAPL; DROP", NOW)
    assert caught.value.status == 400 and "not a ticker" in caught.value.message


def test_this_module_never_reaches_a_broker():
    source = Path(tc.__file__).read_text(encoding="utf-8")
    for banned in ("run_read", "request_manual", "run_daily_if_due", "schwab_transport", "place_order", "cancel_order",
                   "urlopen", "import requests", "schwab_client", "alpaca"):
        assert banned not in source, banned
