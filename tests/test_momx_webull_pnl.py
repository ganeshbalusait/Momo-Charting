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
                          "byClass": {"options": 629.70}, "byTickerClass": {"GOOGL": {"options": 629.70}}}]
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
    # 2026-12-07 the ticker page: an open position names the Webull orders it came from, to find its app trade
    assert o["orderIds"]


def test_expired_option_is_a_full_loss_on_its_expiry_day():
    # NVDA 136 put bought 3 at 0.83 on Nov 25, expiring Nov 25, never sold
    rows = [order("NVDA261125P00136000", "BUY", 3, 0.83, "1795617119289", 0.14)]
    j = p.journal(rows, today="2026-12-02")
    assert j["days"] == [{"day": "2026-11-25", "pl": -249.14, "fees": 0.14, "byTicker": {"NVDA": -249.14},
                          "byClass": {"options": -249.14}, "byTickerClass": {"NVDA": {"options": -249.14}}}]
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


# ---- 2026-12-07 every chart Entry is its own order: one FIFO book per entry on the same contract ----------
SPY = "SPY261204C00700000"
T1, T2, T3, T4, T5 = "1796049835657", "1796050835657", "1796051835657", "1796052835657", "1796053835657"


def two_entries():
    """e1 buys 1 at 1.00, e2 buys 1 at 2.00 on the same contract; e2 sells at 2.50, then e1 at 1.50."""
    rows = [order(SPY, "BUY", 1, 1.00, T1, 0.05, oid="b1"), order(SPY, "BUY", 1, 2.00, T2, 0.05, oid="b2"),
            order(SPY, "SELL", 1, 2.50, T3, 0.06, oid="s2"), order(SPY, "SELL", 1, 1.50, T4, 0.06, oid="s1")]
    return rows, {"b1": "e1", "s1": "e1", "b2": "e2", "s2": "e2"}


def test_journal_books_per_entry_same_symbol():
    rows, owners = two_entries()
    old = p.journal(rows, today="2026-12-02")
    assert [t["orderIds"] for t in old["trades"]] == [["b1", "b2", "s2", "s1"]]     # one blended trade
    j = p.journal(rows, today="2026-12-02", entry_of=owners)
    by = {t["orderIds"][0]: t for t in j["trades"]}
    assert set(by) == {"b1", "b2"} and j["open"] == [] and j["unmatched"] == 0
    assert (by["b1"]["orderIds"], by["b1"]["paid"], by["b1"]["sold"], by["b1"]["pl"]) == (["b1", "s1"], 1.0, 1.5, 49.89)
    assert (by["b2"]["orderIds"], by["b2"]["paid"], by["b2"]["sold"], by["b2"]["pl"]) == (["b2", "s2"], 2.0, 2.5, 49.89)
    assert j["trades"][0]["orderIds"][0] == "b1"                                 # e1 closed last: newest first


def test_journal_day_total_unchanged_by_entry_books():
    rows, owners = two_entries()
    rows += [order(SPY, "BUY", 2, 1.20, T1, 0.10, oid="his-b"),                     # his own trade, same contract
             order(SPY, "SELL", 2, 1.40, T5, 0.10, oid="his-s"),
             order(GOOGL, "BUY", 3, 0.35, BUY_AT, 0.14, oid="g1"), order(GOOGL, "SELL", 3, 2.00, SELL1_AT, 0.10, oid="g2")]
    old = p.journal(rows, today="2026-12-02")
    new = p.journal(rows, today="2026-12-02", entry_of={**owners, "g1": "e3", "g2": "e3"})
    assert new["days"] == old["days"] and new["unmatched"] == old["unmatched"] == 0
    assert round(sum(t["pl"] for t in new["trades"]), 2) == round(sum(d["pl"] for d in old["days"]), 2)
    assert len(new["trades"]) == 4                  # e1, e2, his own, e3


def test_journal_day_total_unchanged_while_one_entry_is_still_held():
    """Review 2026-12-07: e2 sells while e1 still holds (or e1 is carried overnight). The day's realized P&L stays
    Webull's own first-in-first-out on the contract (+$150), not e2's own buy price (+$50)."""
    rows = [order(SPY, "BUY", 1, 1.00, T1, oid="b1"), order(SPY, "BUY", 1, 2.00, T2, oid="b2"),
            order(SPY, "SELL", 1, 2.50, T3, oid="s2")]
    owners = {"b1": "e1", "b2": "e2", "s2": "e2"}
    old = p.journal(rows, today="2026-12-02")
    new = p.journal(rows, today="2026-12-02", entry_of=owners)
    assert old["days"][0]["pl"] == 150.0 and new["days"] == old["days"]
    [t] = new["trades"]
    assert (t["orderIds"], t["pl"]) == (["b2", "s2"], 50.0)                    # the order's own trade: its own buy
    next_day = "1796136235657"                                                  # e1 sold the next day at 1.50
    rows2 = rows + [order(SPY, "SELL", 1, 1.50, next_day, oid="s1")]
    old2 = p.journal(rows2, today="2026-12-02")
    new2 = p.journal(rows2, today="2026-12-02", entry_of={**owners, "s1": "e1"})
    assert len(old2["days"]) == 2 and new2["days"] == old2["days"]


def test_his_outside_sale_takes_the_entry_made_last_not_the_one_filled_last():
    """Review 2026-12-07: A was made first but filled after B. His own Webull sale comes off B (made last), as the
    engine's newest-first leg order books it, when the entries' made order is given."""
    rows = [order(SPY, "BUY", 1, 1.20, T1, oid="bB"), order(SPY, "BUY", 1, 1.00, T2, oid="bA"),
            order(SPY, "SELL", 1, 1.50, T3, oid="his-1")]
    owners = {"bA": "A", "bB": "B"}
    j = p.journal(rows, today="2026-12-02", entry_of=owners, entry_rank={"A": 1, "B": 2})
    [t] = j["trades"]
    assert t["orderIds"] == ["bB", "his-1"] and t["paid"] == 1.2
    [still] = j["open"]
    assert still["paid"] == 1.0
    # without the made order: by first fill, as before
    [t0] = p.journal(rows, today="2026-12-02", entry_of=owners)["trades"]
    assert t0["orderIds"] == ["bA", "his-1"]


def test_his_own_sale_of_an_entry_contract_closes_the_newest_entry_first():
    """He sold 1 in Webull himself ("Closed in Webull"): it comes off the newest entry, as the engine books it."""
    rows = [order(SPY, "BUY", 1, 1.00, T1, oid="b1"), order(SPY, "BUY", 1, 2.00, T2, oid="b2"),
            order(SPY, "SELL", 1, 2.50, T3, oid="his-1")]
    j = p.journal(rows, today="2026-12-02", entry_of={"b1": "e1", "b2": "e2"})
    [t] = j["trades"]
    assert (t["orderIds"], t["pl"]) == (["b2", "his-1"], 50.0) and j["unmatched"] == 0
    [still] = j["open"]
    assert (still["qty"], still["paid"]) == (1, 1.0)


def test_entry_of_may_be_a_function_and_his_own_orders_keep_one_book():
    rows = googl_day()
    assert p.journal(rows, today="2026-12-02", entry_of=lambda oid: "") == p.journal(rows, today="2026-12-02")


def test_each_day_books_every_tickers_pl_by_class():
    # 2026-12-07 the ticker page: a day's P&L per ticker split into shares and options (selling 5 of 10 shares is shares)
    rows = [order("AAPL", "BUY", 10, 200.0, BUY_AT), order("AAPL", "SELL", 5, 210.0, SELL1_AT),
            order("AAPL261204C00250000", "BUY", 1, 1.0, BUY_AT), order("AAPL261204C00250000", "SELL", 1, 1.2, SELL2_AT)]
    j = p.journal(rows, today="2026-12-02")
    [d] = j["days"]
    assert d["byTicker"] == {"AAPL": 70.0}
    assert d["byTickerClass"] == {"AAPL": {"options": 20.0, "stocks": 50.0}}

