"""Webull P&L journal (2026-12-02, his "I want journal like Webull"): realized P&L per day and per ticker
from Webull's own filled orders, buys and sells matched first in, first out, fees taken off, expired
options a full loss on their expiry day."""
from momx import webull_pnl as p


def order(symbol, side, qty, price, at, fees=0.0, status="FILLED", oid=None):
    return {"id": oid or f"{symbol}-{side}-{at}", "symbol": symbol, "side": side, "qty": qty, "filled": qty if status == "FILLED" else 0,
            "price": price if status == "FILLED" else None, "status": status, "filledAt": at, "at": at, "fees": fees}


# 2026-11-30 (ET): 09:43, 10:44, 13:51 ET as epoch ms strings, like Webull sends them
BUY_AT, SELL1_AT, SELL2_AT = "1796049835657", "1796053495529", "1796064677305"
GOOGL = "GOOGL261130C00287500"


def googl_day():
    # His real trade (Webull shows +$629.70): bought 3 at 0.35, sold 2 at 1.25 and 1 at 4.85; fees $0.30 in all.
    return [order(GOOGL, "SELL", 1, 4.85, SELL2_AT, 0.06), order(GOOGL, "SELL", 2, 1.25, SELL1_AT, 0.10),
            order(GOOGL, "BUY", 3, 0.35, BUY_AT, 0.14)]


def test_his_googl_trade_matches_webull_to_the_cent():
    j = p.journal(googl_day(), today="2026-12-02")
    assert j["days"] == [{"day": "2026-11-30", "pl": 629.70, "fees": 0.30, "byTicker": {"GOOGL": 629.70},
                          "byClass": {"options": 629.70}}]
    [t] = j["trades"]
    assert t["ticker"] == "GOOGL" and t["contract"] == GOOGL and t["kind"] == "CALL" and t["strike"] == 287.5
    assert t["expiry"] == "2026-11-30" and t["qty"] == 3 and t["paid"] == 0.35 and t["sold"] == 2.45
    assert t["pl"] == 629.70 and t["fees"] == 0.30 and t["how"] == "Sold" and t["day"] == "2026-11-30"
    assert t["pct"] == 599.7      # 629.70 on 105.00 paid
    assert t["openedAt"] == "2026-11-30T09:43:55-05:00" and t["closedAt"] == "2026-11-30T13:51:17-05:00"
    assert j["open"] == []


def test_order_of_rows_does_not_matter_and_cancelled_orders_are_skipped():
    rows = list(reversed(googl_day())) + [order("APP261204C00452500", "BUY", 1, None, "1796136766841", status="CANCELLED")]
    assert p.journal(rows, today="2026-12-02")["days"][0]["pl"] == 629.70


def test_same_order_seen_twice_counts_once():
    rows = googl_day() + googl_day()
    assert p.journal(rows, today="2026-12-02")["days"][0]["pl"] == 629.70


def test_first_in_first_out_across_two_buys():
    # buy 1 at 1.00, buy 1 at 2.00, sell 1 at 3.00: the 1.00 lot is the one sold (+200), the 2.00 lot stays open
    rows = [order("SPY261204C00700000", "BUY", 1, 1.00, "1796049835657"),
            order("SPY261204C00700000", "BUY", 1, 2.00, "1796053495529"),
            order("SPY261204C00700000", "SELL", 1, 3.00, "1796064677305")]
    j = p.journal(rows, today="2026-12-02")
    assert j["days"][0]["pl"] == 200.0
    assert j["trades"] == []                       # still holding 1: the round trip is not finished
    [o] = j["open"]
    assert o["contract"] == "SPY261204C00700000" and o["qty"] == 1 and o["paid"] == 2.0


def test_expired_option_is_a_full_loss_on_its_expiry_day():
    # NVDA 136 put bought 3 at 0.83 on Nov 25, expiring Nov 25, never sold
    rows = [order("NVDA261125P00136000", "BUY", 3, 0.83, "1795617119289", 0.14)]
    j = p.journal(rows, today="2026-12-02")
    assert j["days"] == [{"day": "2026-11-25", "pl": -249.14, "fees": 0.14, "byTicker": {"NVDA": -249.14},
                          "byClass": {"options": -249.14}}]
    [t] = j["trades"]
    assert t["how"] == "Expired" and t["sold"] == 0 and t["pl"] == -249.14 and t["pct"] == -100.1
    assert t["closedAt"] is None and t["day"] == "2026-11-25"


def test_option_still_held_after_expiry_date_is_not_written_off():
    rows = [order("NVDA261125P00136000", "BUY", 3, 0.83, "1795617119289")]
    j = p.journal(rows, today="2026-12-02", held={"NVDA261125P00136000"})
    assert j["days"] == [] and j["trades"] == [] and len(j["open"]) == 1


def test_option_expiring_today_is_open_until_tomorrow():
    rows = [order("NVDA261202P00136000", "BUY", 1, 0.50, "1796136766841")]
    j = p.journal(rows, today="2026-12-02")
    assert j["days"] == [] and len(j["open"]) == 1


def test_partial_sells_on_two_days_split_the_pl_by_day_and_one_trade_row():
    rows = [order("TSLA261204C00400000", "BUY", 2, 1.00, "1796049835657"),            # Nov 30
            order("TSLA261204C00400000", "SELL", 1, 2.00, "1796064677305"),           # Nov 30
            order("TSLA261204C00400000", "SELL", 1, 0.50, "1796136766841")]           # Dec 1
    j = p.journal(rows, today="2026-12-02")
    assert [(d["day"], d["pl"]) for d in j["days"]] == [("2026-11-30", 100.0), ("2026-12-01", -50.0)]
    [t] = j["trades"]
    assert t["day"] == "2026-12-01" and t["pl"] == 50.0 and t["sold"] == 1.25 and t["qty"] == 2


def test_stock_uses_one_share_not_100():
    rows = [order("AAPL", "BUY", 10, 200.0, "1796049835657"), order("AAPL", "SELL", 10, 201.5, "1796064677305")]
    j = p.journal(rows, today="2026-12-02")
    assert j["days"][0]["pl"] == 15.0 and j["days"][0]["byClass"] == {"stocks": 15.0}
    assert j["trades"][0]["kind"] == "STOCK" and j["trades"][0]["strike"] is None


def test_sell_with_no_buy_on_record_is_left_out_not_guessed():
    rows = [order("ARM261113C00205000", "SELL", 1, 2.85, "1796064677305")]
    j = p.journal(rows, today="2026-12-02")
    assert j["days"] == [] and j["trades"] == [] and j["unmatched"] == 1


def test_days_are_oldest_first_and_trades_newest_first():
    rows = googl_day() + [order("NVDA261125P00136000", "BUY", 3, 0.83, "1795617119289", 0.14)]
    j = p.journal(rows, today="2026-12-02")
    assert [d["day"] for d in j["days"]] == ["2026-11-25", "2026-11-30"]
    assert [t["day"] for t in j["trades"]] == ["2026-11-30", "2026-11-25"]


def test_fees_of_a_raw_reply_row():
    raw = {"orders": [{"fees": [{"type": "REGULATORY_FEE", "actual_value": "0.02"}, {"type": "CLEARING_FEE", "actual_value": "0.03"}],
                       "commission": {"actual_value": "0.65"}}]}
    assert p.fees_of(raw) == 0.70
    assert p.fees_of({"orders": [{"fees": [], "commission": {}}]}) == 0.0
    assert p.fees_of({}) == 0.0


def test_each_trade_names_the_webull_orders_it_was_built_from():
    # 2026-12-03 "Journal ... target hit or stop loss hit": the engine joins a journal trade to the app's own trade
    # (and how it ended) by these order ids.
    rows = [order(GOOGL, "BUY", 3, 0.35, BUY_AT, oid="b1"), order(GOOGL, "SELL", 2, 1.25, SELL1_AT, oid="s1"),
            order(GOOGL, "SELL", 1, 4.85, SELL2_AT, oid="s2")]
    [t] = p.journal(rows, today="2026-12-02")["trades"]
    assert t["orderIds"] == ["b1", "s1", "s2"]
    rows = [order("NVDA261125P00136000", "BUY", 3, 0.83, "1795617119289", oid="b9")]
    assert p.journal(rows, today="2026-12-02")["trades"][0]["orderIds"] == ["b9"]
