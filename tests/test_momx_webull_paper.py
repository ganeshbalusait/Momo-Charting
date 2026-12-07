"""Webull practice (sandbox) client and reply readers (momx/webull_paper.py, 2026-12-01).

Nothing here reaches Webull: the conftest guard refuses to build a real SandboxClient, and the
SDK calls are replaced by a fake trade client. No order is ever placed, previewed or cancelled."""
from __future__ import annotations

import json
import os
import re
from pathlib import Path

import pytest

from momx import webull_paper as wp

# The real sandbox balance reply for INDIVIDUAL_MARGIN on 2026-12-01.
REAL_MARGIN_BALANCE = json.loads(
    '{"total_asset_currency": "USD", "total_net_liquidation_value": "5062.66", "total_market_value": "0.00", '
    '"total_cash_balance": "5062.66", "total_unrealized_profit_loss": "0.00", "total_day_profit_loss": "0.00", '
    '"account_currency_assets": [{"currency": "USD", "net_liquidation_value": "5062.66", "market_value": "0.00", '
    '"cash_balance": "5062.66", "option_buying_power": "5062.66", "day_buying_power": "20250.64", '
    '"overnight_buying_power": "10125.32", "night_trading_buying_power": "5062.66", '
    '"unrealized_profit_loss": "0.00", "day_profit_loss": "0.00"}]}')

LEG = {"ticker": "NVDA", "side": "CALL", "strike": 104, "expiry": "2026-11-20",
       "contract": "NVDA  261120C00104000"}


# ---- small pure helpers -------------------------------------------------------------------------

def test_webull_symbol_strips_padding():
    assert wp.webull_symbol("NVDA  261120C00104000") == "NVDA261120C00104000"
    assert wp.webull_symbol(" spy   261205P00600000 ") == "SPY261205P00600000"
    assert wp.webull_symbol(None) == ""


def test_client_order_id_is_stable_and_32_chars():
    one = wp.client_order_id("e1", "margin", "BUY", 1)
    assert one == wp.client_order_id("e1", "margin", "BUY", 1)
    assert len(one) == 32 and re.fullmatch(r"[0-9a-f]{32}", one)
    assert one != wp.client_order_id("e1", "cash", "BUY", 1)
    assert one != wp.client_order_id("e1", "margin", "BUY", 2)
    assert one != wp.client_order_id("e1", "margin", "SELL", 1)


def test_option_order_buy_and_sell_shape():
    buy = wp.option_order(LEG, "BUY", 3, 1.1, "abc")
    assert buy == {
        "client_order_id": "abc", "combo_type": "NORMAL", "option_strategy": "SINGLE",
        "instrument_type": "OPTION", "market": "US", "symbol": "NVDA",
        "order_type": "LIMIT", "side": "BUY", "quantity": "3", "entrust_type": "QTY",
        "time_in_force": "DAY", "limit_price": "1.10", "position_intent": "BUY_TO_OPEN",
        "legs": [{"side": "BUY", "quantity": "3", "symbol": "NVDA", "strike_price": "104.00",
                  "option_expire_date": "2026-11-20", "instrument_type": "OPTION", "option_type": "CALL",
                  "market": "US"}],
    }
    sell = wp.option_order(dict(LEG, side="PUT"), "SELL", 2, 0.456, "def")
    assert sell["side"] == "SELL" and sell["position_intent"] == "SELL_TO_CLOSE"
    assert sell["limit_price"] == "0.46" and sell["quantity"] == "2"
    assert sell["legs"][0]["side"] == "SELL" and sell["legs"][0]["option_type"] == "PUT"
    assert sell["client_order_id"] == "def"
    with pytest.raises(ValueError):
        wp.option_order(LEG, "SHORT", 1, 1.0, "x")


# ---- reply readers --------------------------------------------------------------------------------

def test_read_balance_from_the_real_sandbox_reply():
    assert wp.read_balance(REAL_MARGIN_BALANCE) == {
        "value": 5062.66, "cash": 5062.66, "buyingPower": 5062.66, "dayPl": 0.0, "openPl": 0.0,
        "marketValue": 0.0, "intradayBp": 20250.64, "overnightBp": 10125.32}


def test_read_balance_falls_back_to_plain_buying_power():
    doc = {"total_net_liquidation_value": "10", "account_currency_assets": [{"buying_power": "7.5"}]}
    assert wp.read_balance(doc)["buyingPower"] == 7.5


def test_read_positions_accepts_the_likely_shapes():
    doc = [
        {"symbol": "NVDA261120C00104000", "quantity": "2", "cost_price": "1.10", "market_value": "260",
         "unrealized_profit_loss": "40"},
        {"instrument": {"symbol": "AAPL  261120C00200000"}, "qty": 1},
        {"legs": [{"symbol": "SPY", "option_type": "PUT", "strike_price": "600", "option_expire_date": "2026-12-05"}],
         "position": "4"},
        {"symbol": "NOQTY"},
        {"quantity": "3"},
        "junk",
    ]
    rows = wp.read_positions(doc)
    assert [r["symbol"] for r in rows] == ["NVDA261120C00104000", "AAPL261120C00200000", "SPY261205P00600000"]
    assert rows[0] == {"symbol": "NVDA261120C00104000", "qty": 2, "cost": 1.1, "value": 260.0, "pl": 40.0,
                       "last": None, "plPct": None, "dayPl": None}
    assert rows[1]["qty"] == 1 and rows[2]["qty"] == 4
    assert wp.read_positions({"positions": [{"symbol": "X", "quantity": 1}]})[0]["symbol"] == "X"


# The sandbox's real positions reply (samples.json, 2026-12-02): the strike is "option_exercise_price" on the leg.
REAL_POSITION = json.loads(
    '[{"currency": "USD", "quantity": "3", "cost": "102.00", "proportion": "1.0000", "legs": [{"symbol": "NVDA", '
    '"cost": "0.34", "instrument_type": "OPTION", "last_price": "0.335", "unrealized_profit_loss": "-1.50", '
    '"day_profit_loss": "-1.64", "option_type": "CALL", "option_expire_date": "2026-12-02", "option_exercise_price": "155", '
    '"option_contract_multiplier": "100"}], "symbol": "NVDA", "option_strategy": "SINGLE", "instrument_type": "OPTION", '
    '"cost_price": "0.34", "last_price": "0.34", "market_value": "100.50", "unrealized_profit_loss": "-1.50", '
    '"unrealized_profit_loss_rate": "-0.0147", "day_profit_loss": "-1.64", "day_realized_profit_loss": "-0.14"}]')


def test_read_positions_from_the_real_sandbox_reply():
    """2026-12-02 ("I want like this position in our app"): the contract is read from the leg's
    option_exercise_price (before, it read as plain "NVDA" and never matched our trade), and Webull's last price,
    open P&L % and day's P&L come through for the positions table."""
    assert wp.read_positions(REAL_POSITION) == [{
        "symbol": "NVDA261202C00155000", "qty": 3, "cost": 0.34, "value": 100.5, "pl": -1.5,
        "last": 0.34, "plPct": -1.47, "dayPl": -1.64}]
    no_top_last = [dict(REAL_POSITION[0], last_price=None)]
    assert wp.read_positions(no_top_last)[0]["last"] == 0.335      # the leg's last price when the row has none


def test_read_order_flat_row_and_nested_orders_shape():
    nested = {"client_order_id": "abc", "orders": [{
        "symbol": "NVDA", "side": "BUY", "quantity": "3", "limit_price": "1.10", "status": "partial filled",
        "filled_quantity": "1", "filled_price": "1.05", "place_time": "2026-12-01T10:00:00Z",
        "filled_time": "2026-12-01T10:00:02Z",
        "legs": [{"symbol": "NVDA", "option_type": "CALL", "strike_price": "104", "option_expire_date": "2026-11-20"}]}]}
    assert wp.read_order(nested) == {"id": "abc", "symbol": "NVDA261120C00104000", "side": "BUY", "qty": 3,
                                     "limit": 1.1, "status": "PARTIAL_FILLED", "filled": 1, "price": 1.05,
                                     "at": "2026-12-01T10:00:00Z", "filledAt": "2026-12-01T10:00:02Z"}
    flat = wp.read_order({"client_order_id": "x", "symbol": "AAPL261120C00200000", "side": "SELL", "qty": 2,
                          "status": "FILLED", "filled_quantity": 2, "filled_price": "0"})
    assert flat["id"] == "x" and flat["symbol"] == "AAPL261120C00200000" and flat["filled"] == 2
    assert flat["price"] is None          # a zero fill price means no fill price yet


def test_normalizers_survive_unknown_shapes():
    for doc in ({}, None, [{"x": 1}], "text", 5, {"orders": "no"}, {"account_currency_assets": "no"}):
        balance = wp.read_balance(doc)
        assert set(balance) == {"value", "cash", "buyingPower", "dayPl", "openPl", "marketValue", "intradayBp", "overnightBp"}
        assert wp.read_positions(doc) == []
        order = wp.read_order(doc)
        assert set(order) == {"id", "symbol", "side", "qty", "limit", "status", "filled", "price", "at", "filledAt"}
    assert wp.read_balance({}) == {"value": None, "cash": None, "buyingPower": None, "dayPl": None, "openPl": None,
                                   "marketValue": None, "intradayBp": None, "overnightBp": None}
    assert wp.read_order({})["filled"] == 0 and wp.read_order({})["id"] is None


def test_sample_of_keeps_the_shape_and_hides_secrets():
    doc = {"account_id": "ABCDEFGH1234", "app_secret": "s", "token": "t", "nested": {"accountId": "ZZ99887766"},
           "rows": [{"n": i} for i in range(20)], "note": "x" * 1000, "total_net_liquidation_value": "5062.66"}
    out = wp.sample_of("balance", doc)
    assert out["kind"] == "balance"
    reply = out["reply"]
    text = json.dumps(out)
    assert "ABCDEFGH" not in text and "ZZ998877" not in text
    assert reply["account_id"].endswith("1234") and reply["nested"]["accountId"].endswith("7766")
    assert "app_secret" not in reply and "token" not in reply
    assert len(reply["rows"]) <= 5 and len(reply["note"]) <= 200
    assert reply["total_net_liquidation_value"] == "5062.66"
    assert doc["account_id"] == "ABCDEFGH1234" and len(doc["rows"]) == 20   # the original is untouched
    assert wp.sample_of("accounts", [{"account_id": "1234567890", "account_class": "INDIVIDUAL_CASH"}])["reply"][0][
        "account_id"].endswith("7890")
    json.dumps(wp.sample_of("odd", object()))                                # always saveable


def test_keys_from_reads_the_env_file(tmp_path, monkeypatch):
    monkeypatch.delenv(wp.KEY_NAME, raising=False)
    monkeypatch.delenv(wp.SECRET_NAME, raising=False)
    env = tmp_path / ".env"
    env.write_text(f'# c\n{wp.KEY_NAME}="kk"\n{wp.SECRET_NAME}=ss\n', encoding="utf-8")
    assert wp.keys_from(env) == ("kk", "ss")
    assert wp.keys_from(tmp_path / "missing.env") == ("", "")


def test_constants():
    assert wp.SANDBOX_HOST == "api.sandbox.webull.com"
    assert wp.ACCOUNTS == (("cash", "INDIVIDUAL_CASH", "Cash"), ("margin", "INDIVIDUAL_MARGIN", "Margin"))


# ---- the client ---------------------------------------------------------------------------------

class _Reply:
    def __init__(self, doc, status=200):
        self._doc, self.status_code = doc, status

    def json(self):
        return self._doc


class _FakeTrade:
    """Stands in for the SDK's TradeClient: account_v2 and order_v3 with scripted replies."""

    def __init__(self, replies=None, raise_on=None):
        self.calls = []
        self.replies = replies or {}
        self.raise_on = raise_on or {}
        self.account_v2 = self
        self.order_v3 = self

    def _do(self, name, *args, **kw):
        self.calls.append((name, args, kw))
        if name in self.raise_on:
            raise self.raise_on[name]
        reply = self.replies.get(name)
        if callable(reply):
            reply = reply(*args, **kw)
        return reply if isinstance(reply, _Reply) else _Reply(reply)

    def __getattr__(self, name):
        if name.startswith(("get_", "list_")) or name in ("place_order", "cancel_order"):
            return lambda *a, **k: self._do(name, *a, **k)
        raise AttributeError(name)


def test_client_reads_through_the_sdk_and_keeps_the_raw_reply():
    fake = _FakeTrade({
        "get_account_list": [{"account_id": "111", "account_class": "INDIVIDUAL_CASH"},
                             {"account_id": "222", "account_class": "INDIVIDUAL_MARGIN"},
                             {"account_id": "333", "account_class": "OTHER"}],
        "get_account_balance": REAL_MARGIN_BALANCE,
        "get_account_position": [{"symbol": "NVDA261120C00104000", "quantity": "1"}],
        "list_order_open": [{"client_order_id": "o1", "status": "SUBMITTED"}],
        "list_order_history": {"orders": [{"client_order_id": "h1", "status": "FILLED"}]},
        "get_order_detail": {"client_order_id": "d1", "orders": [{"status": "FILLED", "filled_quantity": "3"}]},
    })
    client = wp.SandboxClient._from_trade(fake)
    assert client.accounts() == {"INDIVIDUAL_CASH": "111", "INDIVIDUAL_MARGIN": "222", "OTHER": "333"}
    assert client.balance("222")["value"] == 5062.66
    assert client.raw["balance"] is REAL_MARGIN_BALANCE
    assert client.positions("222")[0]["qty"] == 1
    assert client.open_orders("222")[0]["id"] == "o1"
    assert client.today_orders("222", "2026-12-01")[0]["status"] == "FILLED"
    assert client.detail("222", "d1")["filled"] == 3
    history = [c for c in fake.calls if c[0] == "list_order_history"][0]
    assert history[1][0] == "222"
    # The practice server (checked 2026-12-02) refuses "-0500" / "+0000" / "-05:00" with 417
    # OPENAPI_PARAM_ERR "invalid start_time" and takes only UTC with a Z: the ET day in UTC.
    assert history[2]["start_time"] == "2026-12-01T05:00:00.000Z"
    assert history[2]["end_time"] == "2026-12-02T04:59:59.999Z"
    assert not [c for c in fake.calls if c[0] in ("get_order_open", "get_order_history")]


def test_the_day_bounds_are_the_et_day_in_utc_with_a_z_summer_and_winter():
    assert wp._day_bounds("2026-12-01") == ("2026-12-01T05:00:00.000Z", "2026-12-02T04:59:59.999Z")
    assert wp._day_bounds("2026-07-01") == ("2026-07-01T04:00:00.000Z", "2026-07-02T03:59:59.999Z")


def test_the_older_history_call_asks_for_the_day_up_to_the_next_day():
    """The practice server refuses start_date == end_date ("invalid start_date,end_date")."""
    from webull.core.exception.exceptions import ServerException
    gone = ServerException("NOT_FOUND", "no such path", 404, "r")
    fake = _FakeTrade({"get_order_history": [{"client_order_id": "h1"}]}, raise_on={"list_order_history": gone})
    client = wp.SandboxClient._from_trade(fake)
    client.today_orders("222", "2026-12-01")
    older = [c for c in fake.calls if c[0] == "get_order_history"][0]
    assert older[2]["start_date"] == "2026-12-01" and older[2]["end_date"] == "2026-12-02"


def test_open_and_history_fall_back_to_the_older_calls_when_the_new_ones_are_refused():
    """Task 3 review fix 3: list_order_open / list_order_history are the current calls; if the sandbox
    answers 404 to them, the older (deprecated) calls are used."""
    from webull.core.exception.exceptions import ServerException
    gone = ServerException("NOT_FOUND", "no such path", 404, "r")
    fake = _FakeTrade({"get_order_open": [{"client_order_id": "o1"}],
                       "get_order_history": [{"client_order_id": "h1"}]},
                      raise_on={"list_order_open": gone, "list_order_history": gone})
    client = wp.SandboxClient._from_trade(fake)
    assert client.open_orders("222")[0]["id"] == "o1"
    assert client.today_orders("222", "2026-12-01")[0]["id"] == "h1"


def test_client_place_and_cancel_go_to_the_fake_only():
    fake = _FakeTrade({"place_order": {"client_order_id": "abc"}, "cancel_order": {"client_order_id": "abc"}})
    client = wp.SandboxClient._from_trade(fake)
    order = wp.option_order(LEG, "BUY", 1, 1.0, "abc")
    assert client.place("222", order) == {"client_order_id": "abc"}
    assert fake.calls[-1] == ("place_order", ("222", [order]), {})
    assert client.cancel("222", "abc") == {"client_order_id": "abc"}
    assert fake.calls[-1] == ("cancel_order", ("222", "abc"), {})


def test_open_orders_pages_through_until_a_short_page():
    pages = {None: {"orders": [{"client_order_id": f"a{i}"} for i in range(3)], "pagination_key": "k2"},
             "k2": {"orders": [{"client_order_id": "b0"}]}}
    fake = _FakeTrade({"list_order_open": lambda aid, pagination_key=None: pages[pagination_key]})
    rows = wp.SandboxClient._from_trade(fake).open_orders("222")
    assert [r["id"] for r in rows] == ["a0", "a1", "a2", "b0"]


def test_a_417_becomes_a_webull_error():
    from webull.core.exception.exceptions import ServerException
    refusal = ServerException("ORDER_REJECTED", "Insufficient buying power", 417, "req-1")
    client = wp.SandboxClient._from_trade(_FakeTrade(raise_on={"place_order": refusal}))
    with pytest.raises(wp.WebullError) as caught:
        client.place("222", wp.option_order(LEG, "BUY", 1, 1.0, "abc"))
    err = caught.value
    assert (err.status, err.code, err.message) == (417, "ORDER_REJECTED", "Insufficient buying power")
    assert err.refused is True
    assert "Insufficient buying power" in str(err)


def test_other_failures_also_become_webull_errors():
    from webull.core.exception.exceptions import ClientException
    client = wp.SandboxClient._from_trade(_FakeTrade(
        replies={"get_account_balance": _Reply({"message": "nope"}, status=500)},
        raise_on={"get_account_list": ClientException("SDK.HttpError", "connection refused"),
                  "get_account_position": OSError("socket closed")}))
    with pytest.raises(wp.WebullError) as one:
        client.accounts()
    assert one.value.status == 0 and one.value.refused is False and "connection refused" in one.value.message
    with pytest.raises(wp.WebullError) as two:
        client.balance("222")
    assert two.value.status == 500
    with pytest.raises(wp.WebullError) as three:
        client.positions("222")
    assert "socket closed" in three.value.message


def test_the_sdk_writes_no_log_file(tmp_path, monkeypatch):
    """TradeClient._init_logger would add a stdout handler and webull_trade_sdk.log in the current folder."""
    from webull.trade.trade_client import TradeClient

    class FakeApi:
        _stream_logger_set = None
        _file_logger_set = None
        calls = []

        def set_stream_logger(self, **kw):
            self.calls.append("stream")

        def set_file_logger(self, path, **kw):
            self.calls.append("file")
            Path(path).write_text("log", encoding="utf-8")

    monkeypatch.chdir(tmp_path)
    api = FakeApi()
    wp._quiet_sdk(api)
    TradeClient._init_logger(None, api)
    assert api.calls == []
    assert not (tmp_path / "webull_trade_sdk.log").exists()
    assert os.listdir(tmp_path) == []


def test_tests_cannot_build_a_real_client():
    with pytest.raises(RuntimeError):
        wp.SandboxClient("k", "s", token_dir="x")


def test_the_client_must_be_told_where_its_token_file_goes():
    """Task 3 review fix 1: with no token folder the SDK writes conf/token.txt wherever the app runs."""
    import ast  # the conftest guard replaces __init__ in tests, so its signature is read from the source
    tree = ast.parse(Path(wp.__file__).read_text(encoding="utf-8"))
    cls = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == "SandboxClient")
    init = next(n for n in cls.body if isinstance(n, ast.FunctionDef) and n.name == "__init__")
    names = [arg.arg for arg in init.args.kwonlyargs]
    assert "token_dir" in names
    assert init.args.kw_defaults[names.index("token_dir")] is None   # keyword-only, no default
    for empty in ("", None, "  "):
        with pytest.raises(ValueError):
            wp._token_folder(empty)
    assert wp._token_folder(Path("x")) == "x"


def test_an_occ_symbol_is_used_as_it_is():
    """Task 3 review fix 4: a row whose symbol is already a full OCC symbol keeps it, even beside OCC parts."""
    row = {"symbol": "NVDA261120C00104000", "option_expire_date": "2026-11-20", "option_type": "CALL",
           "strike_price": "104", "quantity": "2"}
    assert wp.read_positions([row])[0]["symbol"] == "NVDA261120C00104000"
    assert wp.read_order({"symbol": "SPY261205P00600000", "strike_price": "600"})["symbol"] == "SPY261205P00600000"


def test_the_module_talks_only_to_the_sandbox():
    source = Path(wp.__file__).read_text(encoding="utf-8")
    hosts = re.findall(r"[a-z0-9.-]*webull\.com", source, flags=re.IGNORECASE)
    assert hosts, "the sandbox host should be named in the module"
    assert set(hosts) == {"api.sandbox.webull.com"}


# ==== the engine (Task 4) =========================================================================
# FakeWebull has SandboxClient's method names; nothing here reaches Webull or any quote server.

from datetime import datetime, timedelta  # noqa: E402
from zoneinfo import ZoneInfo  # noqa: E402

ET = ZoneInfo("America/New_York")
CASH_ID, MARGIN_ID = "C00001111", "M00002222"
CONTRACT = "NVDA  261120C00104000"
SYM = "NVDA261120C00104000"
SPEC = {"entryId": "e1", "ticker": "NVDA", "side": "CALL", "contract": CONTRACT, "strike": 104,
        "expiry": "2026-11-20", "price": 1.05, "qty": 3, "stopStock": 100.0}


class FakeWebull:
    def __init__(self):
        self.ids = {"INDIVIDUAL_CASH": CASH_ID, "INDIVIDUAL_MARGIN": MARGIN_ID}
        self.calls = []
        self.orders = {}
        self.pos = {CASH_ID: {}, MARGIN_ID: {}}
        self.pos_doc = {}
        self.outside = {CASH_ID: [], MARGIN_ID: []}
        self.raw = {}
        self.refuse = None              # refuse the next place (one time)
        self.refuse_sells = None        # refuse every SELL with this message
        self.cancel_mode = None         # None, "ignore" (accepted, never applied) or "refuse" (a 4xx)
        self.accounts_down = False
        self.today_down = False

    def accounts(self):
        self.calls.append(("accounts",))
        if self.accounts_down:
            raise wp.WebullError(0, "SDK.HttpError", "connection refused")
        return dict(self.ids)

    def balance(self, aid):
        self.calls.append(("balance", aid))
        self.raw["balance"] = {"total_net_liquidation_value": "5000"}
        return {"value": 5000.0, "cash": 4000.0, "buyingPower": 3000.0, "dayPl": 12.5, "openPl": -3.0}

    def positions(self, aid):
        self.calls.append(("positions", aid))
        doc = self.pos_doc.get(aid)
        if doc is None:
            doc = [{"symbol": s, "quantity": q} for s, q in self.pos[aid].items() if q]
        self.raw["positions"] = doc
        return wp.read_positions(doc)

    def open_orders(self, aid):
        self.calls.append(("open_orders", aid))
        return [dict(o) for (a, _), o in self.orders.items() if a == aid and o["status"] in ("SUBMITTED", "PARTIAL_FILLED")]

    def today_orders(self, aid, day):
        self.calls.append(("today_orders", aid, day))
        if self.today_down:
            raise wp.WebullError(0, "SDK.HttpError", "timed out")
        return [dict(o) for (a, _), o in self.orders.items() if a == aid] + [dict(o) for o in self.outside[aid]]

    def place(self, aid, order):
        self.calls.append(("place", aid, order))
        if self.refuse:
            msg, self.refuse = self.refuse, None
            raise wp.WebullError(417, "ORDER_REJECTED", msg)
        if self.refuse_sells and order["side"] == "SELL":
            raise wp.WebullError(417, "ORDER_REJECTED", self.refuse_sells)
        leg = order["legs"][0]
        sym = wp._occ(order["symbol"], leg["option_expire_date"], leg["option_type"], leg["strike_price"])
        self.orders[(aid, order["client_order_id"])] = {
            "id": order["client_order_id"], "symbol": sym, "side": order["side"], "qty": int(order["quantity"]),
            "limit": float(order["limit_price"]), "status": "SUBMITTED", "filled": 0, "price": None, "at": None}
        return {"client_order_id": order["client_order_id"]}

    def detail(self, aid, oid):
        self.calls.append(("detail", aid, oid))
        order = self.orders.get((aid, oid))
        if order is None:
            raise wp.WebullError(404, "NOT_FOUND", "order not found")
        return dict(order)

    def cancel(self, aid, oid):
        self.calls.append(("cancel", aid, oid))
        if self.cancel_mode == "refuse":
            raise wp.WebullError(400, "CANCEL_FAILED", "Order cannot be cancelled now")
        if self.cancel_mode == "ignore":
            return {}
        order = self.orders[(aid, oid)]
        if order["status"] != "FILLED":
            order["status"] = "CANCELLED"
        return {}

    # ---- scripting helpers
    def placed(self, aid=None, side=None):
        return [c[2] for c in self.calls if c[0] == "place" and aid in (None, c[1]) and side in (None, c[2]["side"])]

    def last(self, aid, side):
        return self.orders[(aid, self.placed(aid, side)[-1]["client_order_id"])]

    def fill(self, aid, side, n, price):
        order = self.last(aid, side)
        order["filled"] += n
        order["price"] = price
        order["status"] = "FILLED" if order["filled"] >= order["qty"] else "PARTIAL_FILLED"
        self.pos[aid][order["symbol"]] = self.pos[aid].get(order["symbol"], 0) + (n if side == "BUY" else -n)

    def kinds(self):
        return [c[0] for c in self.calls]

    def fill_id(self, aid, oid, n, price):
        order = self.orders[(aid, oid)]
        order["filled"] += n
        order["price"] = price
        order["status"] = "FILLED" if order["filled"] >= order["qty"] else "PARTIAL_FILLED"
        self.pos[aid][order["symbol"]] = self.pos[aid].get(order["symbol"], 0) + (n if order["side"] == "BUY" else -n)

    def lag(self, aid, qty, value=None, cost=None):
        """Webull's position reply shows qty (late, or after his own close), whatever the fills say."""
        row = {"symbol": SYM, "quantity": qty}
        if value is not None:
            row["market_value"] = value
        if cost is not None:
            row["cost_price"] = cost
        self.pos_doc[aid] = [row] if qty else []

    def cancels(self):
        return [c for c in self.calls if c[0] == "cancel"]


class Clock:
    def __init__(self, h=10, m=0):
        self.now = datetime(2026, 12, 1, h, m, tzinfo=ET)

    def __call__(self):
        return self.now

    def step(self, seconds):
        self.now += timedelta(seconds=seconds)

    def at(self, h, m, s=0):
        self.now = self.now.replace(hour=h, minute=m, second=s)


class Quotes:
    def __init__(self, clock):
        self.clock, self.bid, self.stock, self.stale, self.asked = clock, None, 105.0, False, []
        self.untimed_stock = False

    def __call__(self, symbols):
        self.asked.append(list(symbols))
        ts = self.clock.now.timestamp() - (600 if self.stale else 0)
        quotes = {"NVDA": {"bid": self.stock, "ask": self.stock, "last": self.stock, "quoteAt": ts}}
        if self.untimed_stock:
            del quotes["NVDA"]["quoteAt"]
        if self.bid is not None:
            quotes[CONTRACT] = {"bid": self.bid, "ask": round(self.bid + 0.05, 2), "last": self.bid, "quoteAt": ts}
        return {"asOf": self.clock.now.timestamp(), "quotes": quotes}


def make(tmp_path, mode="margin"):
    fake, clock = FakeWebull(), Clock()
    quotes, alerts = Quotes(clock), []
    eng = wp.WebullPaper(tmp_path, client=fake, quotes_fetch=quotes, alert=lambda t, b: alerts.append((t, b)), clock=clock)
    eng.set_mode(mode)
    return eng, fake, clock, quotes, alerts


def tick(eng, clock, seconds=3):
    clock.step(seconds)
    eng.work()


def leg_of(eng, account="margin", entry="e1"):
    return next(l for l in eng.view()["legs"] if l["account"] == account and l["entryId"] == entry)


def texts(leg):
    return [e["text"] for e in leg["events"]]


def bought(tmp_path, n=3, price=1.00, mode="margin", account=MARGIN_ID):
    """Open the trade, send the buy and have Webull fill n of it."""
    eng, fake, clock, quotes, alerts = make(tmp_path, mode)
    eng.open_trade(SPEC)
    eng.work()
    fake.fill(account, "BUY", n, price)
    tick(eng, clock)
    return eng, fake, clock, quotes, alerts


def test_mode_defaults_to_margin_and_is_saved(tmp_path):
    eng = wp.WebullPaper(tmp_path, client=FakeWebull(), clock=Clock())
    assert eng.mode() == "margin"
    assert eng.set_mode("Both") == "both"
    doc = json.loads((tmp_path / "mode.json").read_text(encoding="utf-8"))
    assert doc["mode"] == "both" and doc["savedAt"].startswith("2026-12-01T10:00")
    assert wp.WebullPaper(tmp_path, client=FakeWebull(), clock=Clock()).mode() == "both"


def test_bad_mode_is_refused(tmp_path):
    eng = wp.WebullPaper(tmp_path, client=FakeWebull(), clock=Clock())
    with pytest.raises(ValueError):
        eng.set_mode("real")
    assert eng.mode() == "margin"


@pytest.mark.parametrize("mode,ids,names", [("margin", [MARGIN_ID], ["Margin"]), ("cash", [CASH_ID], ["Cash"]),
                                            ("both", [CASH_ID, MARGIN_ID], ["Cash", "Margin"]), ("off", [], [])])
def test_open_trade_sends_one_buy_per_chosen_account(tmp_path, mode, ids, names):
    eng, fake, clock, quotes, alerts = make(tmp_path, mode)
    out = eng.open_trade(SPEC)
    assert out == {"mode": mode, "accounts": names, "error": None}
    assert fake.calls == []                       # open_trade never touches the network
    if ids:                                       # saved before anything is sent
        assert json.loads((tmp_path / "state.json").read_text(encoding="utf-8"))["legs"][0]["buy"]["status"] == "SENDING"
    eng.work()
    buys = [c for c in fake.calls if c[0] == "place"]
    assert [c[1] for c in buys] == ids
    for _, _, order in buys:
        assert (order["side"], order["quantity"], order["limit_price"], order["order_type"]) == ("BUY", "3", "1.05", "LIMIT")
    assert eng.open_trade(SPEC)["accounts"] == names        # the same entry twice makes no second leg
    eng.work()
    assert len([c for c in fake.calls if c[0] == "place"]) == len(ids)


def test_open_trade_refuses_a_bad_spec_and_after_350(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    assert eng.open_trade(dict(SPEC, qty=0))["error"]
    assert eng.open_trade(dict(SPEC, price="x"))["error"]
    clock.at(15, 50)
    assert eng.open_trade(SPEC)["error"]
    assert eng.view()["legs"] == []


def test_open_trade_without_keys_says_so_and_sends_nothing(tmp_path, monkeypatch):
    monkeypatch.setattr(wp, "keys_from", lambda env_path=None: ("", ""))
    eng = wp.WebullPaper(tmp_path, clock=Clock())
    out = eng.open_trade(SPEC)
    assert out == {"mode": "margin", "accounts": [], "error": "Webull keys are not set"}
    eng.view()
    eng.work()                                   # would raise RuntimeError (conftest) if it built a client
    view = eng.view()
    assert view["keysSet"] is False and view["legs"] == [] and view["error"] == "Webull keys are not set"


def test_the_engine_builds_its_client_with_its_own_token_folder(tmp_path, monkeypatch):
    """Task 3 review fix 1/2: the default client is built on the engine's pass (not in open_trade or view),
    with the engine's own folder for the SDK's token file."""
    built = []

    class Built(FakeWebull):
        def __init__(self, key, secret, *, token_dir):
            super().__init__()
            built.append((key, secret, token_dir))
    monkeypatch.setattr(wp, "keys_from", lambda env_path=None: ("k", "s"))
    monkeypatch.setattr(wp, "SandboxClient", Built)
    clock = Clock()
    eng = wp.WebullPaper(tmp_path, clock=clock, quotes_fetch=Quotes(clock))
    eng.open_trade(SPEC)
    eng.view()
    assert built == []
    eng.work()
    assert built == [("k", "s", str(tmp_path))]
    eng.work()
    assert len(built) == 1


def test_the_first_reply_of_each_kind_is_kept_as_a_sample(tmp_path):
    """Task 3 review fix 5: samples.json keeps the FIRST raw reply of each kind, trimmed by sample_of."""
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    fake.pos[MARGIN_ID][SYM] = 2
    tick(eng, clock)
    doc = json.loads((tmp_path / "samples.json").read_text(encoding="utf-8"))
    assert doc["positions"] == wp.sample_of("positions", [{"symbol": SYM, "quantity": 3}])


def test_each_account_uses_its_own_fill_price_and_count(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path, "both")
    eng.open_trade(SPEC)
    eng.work()
    fake.fill(MARGIN_ID, "BUY", 3, 1.05)
    fake.fill(CASH_ID, "BUY", 2, 1.10)
    tick(eng, clock)
    assert (leg_of(eng, "margin")["paid"], leg_of(eng, "margin")["held"]) == (1.05, 3)
    assert (leg_of(eng, "cash")["paid"], leg_of(eng, "cash")["held"]) == (1.10, 2)
    quotes.bid = 2.10
    tick(eng, clock)
    margin_sells = fake.placed(MARGIN_ID, "SELL")
    assert [(o["quantity"], o["limit_price"]) for o in margin_sells] == [("2", "2.10")]
    assert fake.placed(CASH_ID, "SELL") == []
    quotes.bid = 2.20
    tick(eng, clock)
    assert [(o["quantity"], o["limit_price"]) for o in fake.placed(CASH_ID, "SELL")] == [("1", "2.20")]
    assert len(fake.placed(MARGIN_ID, "SELL")) == 1


def test_partial_buy_is_cancelled_before_the_sale(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path, n=2)
    buy_id = fake.placed(MARGIN_ID, "BUY")[0]["client_order_id"]
    quotes.bid = 2.00
    tick(eng, clock)
    acts = [(c[0], c[2] if c[0] == "cancel" else c[2]["side"]) for c in fake.calls if c[0] in ("cancel", "place")]
    assert acts[-2:] == [("cancel", buy_id), ("place", "SELL")]
    assert fake.placed(MARGIN_ID, "SELL")[0]["quantity"] == "1"      # 80% of the 2 filled
    assert leg_of(eng)["buy"]["cancelAsked"] is True


def test_chase_reprices_every_30s_bid_bid_minus5_minus10(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 2.00
    eng.stop_entry("e1")
    tick(eng, clock)
    for _ in range(4):
        tick(eng, clock, 30)        # older than 30 s: cancelled
        tick(eng, clock, 3)         # Webull says cancelled: sent again, cheaper
    sells = fake.placed(MARGIN_ID, "SELL")
    assert [o["limit_price"] for o in sells] == ["2.00", "2.00", "1.95", "1.90", "1.90"]
    assert all(o["quantity"] == "3" for o in sells)
    assert len({o["client_order_id"] for o in sells}) == 5
    assert len([c for c in fake.calls if c[0] == "cancel"]) == 4


def test_chase_never_goes_below_a_cent():
    assert wp.sell_price(0.04, 4) == 0.01 and wp.sell_price(0.06, 3) == 0.01 and wp.sell_price(0.50, 2) == 0.50


def test_cancelled_in_webull_stops_managing(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)
    eng.work()
    fake.last(MARGIN_ID, "BUY")["status"] = "CANCELLED"      # he cancels it in Webull's app
    tick(eng, clock)
    leg = leg_of(eng)
    assert (leg["status"], leg["closeReason"]) == ("cancelled", "Cancelled in Webull")
    assert "Cancelled in Webull." in texts(leg)
    fake.calls.clear()
    quotes.bid = 5.0
    tick(eng, clock)
    assert [c for c in fake.calls if c[0] in ("detail", "place", "cancel")] == []


def test_closed_in_webull_is_recorded_at_webulls_price(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 1.30
    fake.pos[MARGIN_ID][SYM] = 0
    fake.outside[MARGIN_ID].append({"id": "his-1", "symbol": SYM, "side": "SELL", "qty": 3, "status": "FILLED",
                                    "filled": 3, "price": 1.40, "at": "2026-12-01 10:00:05"})
    tick(eng, clock)
    assert leg_of(eng)["held"] == 3                 # one read is not enough
    tick(eng, clock, 10)
    leg = leg_of(eng)
    assert (leg["status"], leg["closeReason"], leg["held"]) == ("closed", "Closed in Webull", 0)
    assert "Closed in Webull: 3 at $1.40." in texts(leg)
    assert leg["pl"] == 120.0
    assert fake.placed(MARGIN_ID, "SELL") == []


def test_partly_closed_in_webull_manages_the_rest(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 1.30
    fake.pos[MARGIN_ID][SYM] = 1
    fake.outside[MARGIN_ID].append({"id": "his-1", "symbol": SYM, "side": "SELL", "qty": 2, "status": "FILLED",
                                    "filled": 2, "price": 1.40})
    tick(eng, clock)
    tick(eng, clock, 10)
    leg = leg_of(eng)
    assert (leg["status"], leg["held"]) == ("open", 1)
    assert "Closed in Webull: 2 at $1.40." in texts(leg)
    eng.stop_entry("e1")
    tick(eng, clock)
    assert [o["quantity"] for o in fake.placed(MARGIN_ID, "SELL")] == ["1"]


def test_sell_cancelled_in_webull_is_sent_again(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 2.00
    eng.stop_entry("e1")
    tick(eng, clock)
    first = fake.placed(MARGIN_ID, "SELL")[0]["client_order_id"]
    fake.last(MARGIN_ID, "SELL")["status"] = "CANCELLED"     # he cancels our sell in Webull
    tick(eng, clock)
    assert "Sell cancelled in Webull: sending it again." in texts(leg_of(eng))
    sells = fake.placed(MARGIN_ID, "SELL")
    assert len(sells) == 2 and sells[1]["client_order_id"] != first and sells[1]["quantity"] == "3"
    assert leg_of(eng)["sells"][1]["attempt"] == 2
    assert not [c for c in fake.calls if c[0] == "cancel"]


def test_never_sells_more_than_webull_holds(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    fake.pos[MARGIN_ID][SYM] = 2
    quotes.bid = 1.20
    eng.stop_entry("e1")
    tick(eng, clock)
    assert [o["quantity"] for o in fake.placed(MARGIN_ID, "SELL")] == ["2"]
    tick(eng, clock)
    assert sum(int(o["quantity"]) for o in fake.placed(MARGIN_ID, "SELL")) == 2


def test_unknown_position_reply_never_sells_more_than_known(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    fake.pos_doc[MARGIN_ID] = {"weird": [{"thing": 1}]}   # a reply we cannot read
    for _ in range(3):
        tick(eng, clock)
    assert not [t for t in texts(leg_of(eng)) if t.startswith("Closed in Webull")]
    assert leg_of(eng)["held"] == 3
    quotes.bid = 1.20
    eng.stop_entry("e1")
    tick(eng, clock)
    tick(eng, clock)
    assert [o["quantity"] for o in fake.placed(MARGIN_ID, "SELL")] == ["3"]


def test_unknown_position_reply_uses_the_last_known_count(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path, n=1)       # Webull showed 1 held
    fake.fill(MARGIN_ID, "BUY", 2, 1.00)
    fake.pos_doc[MARGIN_ID] = {"weird": [{"thing": 1}]}
    quotes.bid = 1.20
    eng.stop_entry("e1")
    tick(eng, clock)
    assert [o["quantity"] for o in fake.placed(MARGIN_ID, "SELL")] == ["1"]


def test_everything_sells_at_350_and_nothing_is_sent_after_4(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path, "both")
    eng.open_trade(SPEC)
    eng.work()
    fake.fill(MARGIN_ID, "BUY", 3, 1.00)
    tick(eng, clock)
    quotes.bid = 1.20
    clock.at(15, 50)
    eng.work()
    cash_buy = fake.placed(CASH_ID, "BUY")[0]["client_order_id"]
    assert ("cancel", CASH_ID, cash_buy) in fake.calls
    assert [(o["quantity"], o["limit_price"]) for o in fake.placed(MARGIN_ID, "SELL")] == [("3", "1.20")]
    tick(eng, clock)
    assert leg_of(eng, "cash")["status"] == "cancelled"
    clock.at(16, 0)
    fake.calls.clear()
    for _ in range(15):
        tick(eng, clock, 30)
    assert [c for c in fake.calls if c[0] in ("place", "cancel")] == []
    assert leg_of(eng, "margin")["held"] == 3


def test_unsold_at_358_alerts_once_and_shows_in_view(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    assert eng.view()["unsold"] == []
    clock.at(15, 58)
    eng.work()
    tick(eng, clock)
    tick(eng, clock)
    assert alerts == [("Webull: not sold yet", "NVDA 104 Call: 3 left in Margin. Check Webull.")]
    unsold = eng.view()["unsold"]
    assert len(unsold) == 1 and unsold[0]["held"] == 3 and unsold[0]["account"] == "margin"
    assert unsold[0]["text"] == "NVDA 104 Call: 3 left in Margin. Check Webull."


def before_expiry(tmp_path, day):
    """The engine on an earlier ET day (SPEC's contract expires 2026-11-20)."""
    eng, fake, clock, quotes, alerts = make(tmp_path)
    clock.now = datetime(2026, 11, day, 10, 0, tzinfo=ET)
    return eng, fake, clock, quotes, alerts


def test_a_held_trade_is_not_sold_at_350_before_its_expiry_day(tmp_path):
    # 2026-12-03 Ganesh: "Don't sell off 3:50 pm. It should be 1. Target hit 2. Stop loss 3. Option expires".
    eng, fake, clock, quotes, alerts = before_expiry(tmp_path, 17)     # a Tuesday; expires Friday
    eng.open_trade(SPEC)
    eng.work()
    fake.fill(MARGIN_ID, "BUY", 3, 1.00)
    tick(eng, clock)
    quotes.bid = 1.20
    clock.at(15, 50)
    eng.work()
    tick(eng, clock)
    leg = leg_of(eng)
    assert fake.placed(MARGIN_ID, "SELL") == [] and leg["sellAll"] is False and leg["held"] == 3
    assert "3:50 PM sell-off" not in (leg.get("reason") or "")
    clock.at(15, 58)
    eng.work()
    tick(eng, clock)
    assert alerts == [] and eng.view()["unsold"] == []    # held on purpose: no "not sold yet" warning
    clock.now = datetime(2026, 11, 18, 9, 30, 5, tzinfo=ET)  # next morning: the stop is checked again
    quotes.stock = 99.0
    eng.work()
    assert [o["quantity"] for o in fake.placed(MARGIN_ID, "SELL")] == ["3"]


def test_at_350_the_rest_of_an_open_buy_is_cancelled_but_what_is_held_is_kept(tmp_path):
    eng, fake, clock, quotes, alerts = before_expiry(tmp_path, 17)
    eng.open_trade(SPEC)
    eng.work()
    fake.fill(MARGIN_ID, "BUY", 1, 1.00)                 # 1 of 3 bought
    tick(eng, clock)
    quotes.bid = 1.20
    clock.at(15, 50)
    eng.work()
    buy = fake.placed(MARGIN_ID, "BUY")[0]["client_order_id"]
    assert ("cancel", MARGIN_ID, buy) in fake.calls and fake.placed(MARGIN_ID, "SELL") == []
    leg = leg_of(eng)
    assert leg["held"] == 1 and leg["sellAll"] is False and leg["buy"]["cancelAsked"] is True


def test_on_its_expiry_day_what_is_held_is_sold_at_350(tmp_path):
    eng, fake, clock, quotes, alerts = before_expiry(tmp_path, 20)     # expires today
    eng.open_trade(SPEC)
    eng.work()
    fake.fill(MARGIN_ID, "BUY", 3, 1.00)
    tick(eng, clock)
    quotes.bid = 1.20
    clock.at(15, 50)
    eng.work()
    leg = leg_of(eng)
    assert [(o["quantity"], o["limit_price"]) for o in fake.placed(MARGIN_ID, "SELL")] == [("3", "1.20")]
    assert leg["reason"] == "Expiry day, 3:50 PM" and leg["sellAll"] is True


def test_a_failing_alert_never_breaks_the_loop(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)

    def boom(title, body):
        raise RuntimeError("push down")
    eng._alert = boom
    clock.at(15, 58)
    eng.work()
    assert len(eng.view()["unsold"]) == 1


def test_stop_entry_cancels_the_buy_and_sells_what_is_held(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path, n=1)
    buy_id = fake.placed(MARGIN_ID, "BUY")[0]["client_order_id"]
    quotes.bid = 1.10
    eng.stop_entry("e1")
    tick(eng, clock)
    acts = [(c[0], c[2] if c[0] == "cancel" else c[2]["side"]) for c in fake.calls if c[0] in ("cancel", "place")]
    assert acts[-2:] == [("cancel", buy_id), ("place", "SELL")]
    assert [(o["quantity"], o["limit_price"]) for o in fake.placed(MARGIN_ID, "SELL")] == [("1", "1.10")]
    fake.fill(MARGIN_ID, "SELL", 1, 1.10)
    tick(eng, clock)
    leg = leg_of(eng)
    assert (leg["status"], leg["held"], leg["closeReason"]) == ("closed", 0, "Stopped in the app")
    assert leg["pl"] == 10.0


def test_stop_entry_before_any_fill_cancels_the_buy(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)
    eng.work()
    eng.stop_entry("e1")
    tick(eng, clock)
    tick(eng, clock)
    assert leg_of(eng)["status"] == "cancelled" and fake.placed(MARGIN_ID, "SELL") == []


def test_restart_with_a_sending_order_reads_before_resending(tmp_path):
    clock = Clock()
    first = wp.WebullPaper(tmp_path, client=FakeWebull(), clock=clock)
    first.open_trade(SPEC)                       # saved as SENDING; the "crash" comes before the send
    buy_id = wp.client_order_id("e1", "margin", "BUY", 1)

    fake = FakeWebull()
    again = wp.WebullPaper(tmp_path, client=fake, clock=clock, quotes_fetch=Quotes(clock))
    again.work()
    order_calls = [c for c in fake.calls if c[0] in ("detail", "place")]
    assert [c[0] for c in order_calls][:2] == ["detail", "place"]       # read first, then sent once
    assert [c[0] for c in order_calls].count("place") == 1
    assert order_calls[0][2] == buy_id and order_calls[1][2]["client_order_id"] == buy_id

    # It had reached Webull before the crash: read, and not sent twice.
    (tmp_path / "x").mkdir()
    clock2 = Clock()
    wp.WebullPaper(tmp_path / "x", client=FakeWebull(), clock=clock2).open_trade(SPEC)
    fake2 = FakeWebull()
    fake2.orders[(MARGIN_ID, buy_id)] = {"id": buy_id, "symbol": SYM, "side": "BUY", "qty": 3, "limit": 1.05,
                                         "status": "SUBMITTED", "filled": 0, "price": None}
    third = wp.WebullPaper(tmp_path / "x", client=fake2, clock=clock2, quotes_fetch=Quotes(clock2))
    third.work()
    assert "place" not in fake2.kinds() and "detail" in fake2.kinds()
    assert leg_of(third)["buy"]["status"] == "SUBMITTED"


def test_a_send_that_was_not_answered_is_read_before_it_is_sent_again(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)
    real = fake.place

    def lost(aid, order):
        fake.calls.append(("place", aid, order))
        raise wp.WebullError(0, "SDK.HttpError", "timed out")
    fake.place = lost
    eng.work()
    assert leg_of(eng)["buy"]["status"] == "SENDING"
    fake.place = real
    fake.calls.clear()
    tick(eng, clock)
    sequence = [c[0] for c in fake.calls if c[0] in ("detail", "place")]
    assert sequence[:2] == ["detail", "place"] and sequence.count("place") == 1
    assert leg_of(eng)["buy"]["status"] == "SUBMITTED"


def test_stale_bid_makes_no_decision_and_no_chase(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid, quotes.stale = 2.50, True
    tick(eng, clock)
    tick(eng, clock)
    assert fake.placed(MARGIN_ID, "SELL") == [] and leg_of(eng)["exit"]["phase"] == "before"
    quotes.stale, quotes.bid = False, 2.00
    tick(eng, clock)                                 # the rule's own sale: 2 at the double
    assert len(fake.placed(MARGIN_ID, "SELL")) == 1
    quotes.stale = True
    fake.calls.clear()
    tick(eng, clock, 30)
    tick(eng, clock, 30)
    assert [c for c in fake.calls if c[0] in ("place", "cancel")] == []


def test_switch_off_mid_trade_still_sells(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    eng.set_mode("off")
    quotes.bid = 2.00
    tick(eng, clock)
    assert [o["quantity"] for o in fake.placed(MARGIN_ID, "SELL")] == ["2"]


def test_webull_manages_its_fill_when_the_sim_never_buys(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 2.00
    tick(eng, clock)
    assert [o["quantity"] for o in fake.placed(MARGIN_ID, "SELL")] == ["2"]
    sim = {"status": "waiting", "filled": 0, "note": "The Ticker trader has not bought."}
    leg = next(l for l in eng.view({"e1": sim})["legs"] if l["account"] == "margin")
    assert leg["sim"] == sim
    assert "Up 100%: selling 2 at $2.00." in " ".join(texts(leg))


def test_a_refused_order_is_shown_and_not_retried(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    fake.refuse = "Insufficient buying power"
    eng.open_trade(SPEC)
    eng.work()
    leg = leg_of(eng)
    assert leg["buy"]["status"] == "REFUSED"
    assert any("Insufficient buying power" in t for t in texts(leg))
    tick(eng, clock)
    tick(eng, clock)
    assert len(fake.placed()) == 1
    assert leg_of(eng)["status"] == "cancelled"


def test_view_marks_orders_placed_in_webull_and_reads_only_when_wanted(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.work()
    tick(eng, clock, 10)
    assert fake.calls == []                                   # nobody looking, nothing open: no reads
    fake.outside[MARGIN_ID].append({"id": "his-9", "symbol": "AAPL", "side": "BUY", "qty": 5, "status": "FILLED",
                                    "filled": 5, "price": 200.0})
    eng.view()
    eng.work()
    reads = set(fake.kinds())
    assert {"balance", "positions", "open_orders", "today_orders"} <= reads
    assert ("balance", CASH_ID) in fake.calls and ("balance", MARGIN_ID) in fake.calls
    view = eng.view()
    margin = next(a for a in view["accounts"] if a["key"] == "margin")
    assert (margin["name"], margin["idTail"], margin["value"], margin["error"]) == ("Margin", "2222", 5000.0, None)
    his = next(o for o in margin["todayOrders"] if o["id"] == "his-9")
    assert his["ours"] is False and his["label"] == "Placed in Webull"
    assert view["asOf"] and view["keysSet"] is True and view["mode"] == "margin"

    fake.calls.clear()
    tick(eng, clock, 5)
    assert "balance" not in fake.kinds()                     # every 10 s while the page is open
    tick(eng, clock, 5)
    assert "balance" in fake.kinds()

    eng.open_trade(SPEC)
    eng.work()
    fake.calls.clear()
    tick(eng, clock, 3)                                       # an open trade: every 3 s
    assert "balance" in fake.kinds()
    ours = next(o for o in next(a for a in eng.view()["accounts"] if a["key"] == "margin")["todayOrders"]
                if o["side"] == "BUY" and o["id"] != "his-9")
    assert ours["ours"] is True and "label" not in ours

    eng.stop_entry("e1")
    tick(eng, clock)
    tick(eng, clock)
    assert leg_of(eng)["status"] == "cancelled"
    clock.step(61)
    eng.work()
    fake.calls.clear()
    tick(eng, clock, 10)
    tick(eng, clock, 10)
    assert fake.calls == []                                   # page closed a minute ago, nothing open


def test_start_keeps_one_engine(tmp_path, monkeypatch):
    monkeypatch.setattr(wp, "_ENGINES", [])
    clock = Clock()
    one = wp.start(tmp_path, run=False, client=FakeWebull(), clock=clock, quotes_fetch=Quotes(clock))
    assert wp.start(tmp_path) is one and wp.current() is one


def test_a_client_factory_is_given_the_engine_folder(tmp_path):
    seen = []

    def factory(*, token_dir):
        seen.append(token_dir)
        return FakeWebull()
    clock = Clock()
    eng = wp.WebullPaper(tmp_path, client=factory, clock=clock, quotes_fetch=Quotes(clock))
    eng.open_trade(SPEC)
    assert seen == []
    eng.work()
    assert seen == [str(tmp_path)]


# ==== Task 4 fix round 1 (review: money safety) ===================================================

def test_a_position_lagging_a_buy_fill_is_not_closed_in_webull(tmp_path):
    """Finding 1: the buy fills 1 then 3, Webull's position still shows 1 for two passes, then 3."""
    eng, fake, clock, quotes, alerts = bought(tmp_path, n=1)
    fake.fill(MARGIN_ID, "BUY", 2, 1.00)
    fake.lag(MARGIN_ID, 1)
    tick(eng, clock)
    tick(eng, clock)
    fake.pos_doc.clear()                              # Webull catches up: 3
    tick(eng, clock)
    leg = leg_of(eng)
    assert leg["held"] == 3 and leg["outside"] == 0
    assert not [t for t in texts(leg) if t.startswith("Closed in Webull")]


def test_a_shortfall_must_last_10_seconds(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    fake.lag(MARGIN_ID, 1)
    for _ in range(3):
        tick(eng, clock)                              # 3 reads in 6 s: not yet
    assert leg_of(eng)["held"] == 3
    tick(eng, clock, 4)                               # 10 s after the first short read
    assert leg_of(eng)["held"] == 1


def test_entry_state_says_a_guessed_close_is_not_final_and_a_shown_again_one_has_no_pl(tmp_path):
    # Review 2026-12-03: the Simulation closed for good on a close the engine only guessed, and kept its P&L
    # after the engine undid it.
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    assert eng.entry_state("e1")["final"] is True
    quotes.bid = 0.80
    fake.lag(MARGIN_ID, 0)                            # Webull's position read shows none of the 3
    tick(eng, clock)
    tick(eng, clock)
    tick(eng, clock, 10)
    state = eng.entry_state("e1")
    assert (state["held"], state["active"], state["final"]) == (0, False, False)
    assert state["closes"][0]["estimated"] is True and state["pl"] is not None
    fake.pos_doc.clear()                              # it was only a slow read: Webull shows the 3 again
    tick(eng, clock)
    tick(eng, clock, 10)
    state = eng.entry_state("e1")
    assert (state["held"], state["active"], state["closes"], state["pl"]) == (3, True, [], 0.0)


def test_entry_state_stays_on_the_account_asked_for(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path, "both")
    eng.open_trade(SPEC)
    eng.work()
    fake.fill(CASH_ID, "BUY", 2, 0.98)
    fake.fill(MARGIN_ID, "BUY", 3, 1.00)
    tick(eng, clock)
    assert eng.entry_state("e1")["account"] == "margin"
    assert eng.entry_state("e1", account="cash")["account"] == "cash"
    assert eng.entry_state("e1", account="nope") is None


def test_entry_state_gives_each_sale_its_order_id(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 1.20
    eng.stop_entry("e1")
    tick(eng, clock)
    fake.fill(MARGIN_ID, "SELL", 3, 1.20)
    tick(eng, clock)
    sale = eng.entry_state("e1")["sales"][0]
    assert sale["id"] and sale["id"] == leg_of(eng)["sells"][0]["id"]


def test_contracts_webull_shows_again_are_managed_again(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path, n=1)
    fake.fill(MARGIN_ID, "BUY", 2, 1.00)
    fake.lag(MARGIN_ID, 1)
    tick(eng, clock)
    tick(eng, clock)
    tick(eng, clock, 10)
    assert leg_of(eng)["held"] == 1                   # a long lag looked like his close
    fake.pos_doc.clear()
    tick(eng, clock)
    assert leg_of(eng)["held"] == 1                   # one read is not enough to undo it either
    tick(eng, clock, 10)
    leg = leg_of(eng)
    assert leg["held"] == 3 and leg["outside"] == 0 and leg["status"] == "open"
    assert "Webull shows them again: managing 2 again." in texts(leg)
    quotes.bid = 1.20
    eng.stop_entry("e1")
    tick(eng, clock)
    assert [o["quantity"] for o in fake.placed(MARGIN_ID, "SELL")] == ["3"]


def test_a_forced_sale_without_a_fresh_bid_waits_then_uses_the_last_bid(tmp_path):
    """Finding 2: Stop with a stale bid: one waiting note, then after 10 s the last known bid."""
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 1.20
    tick(eng, clock)
    quotes.stale = True
    eng.stop_entry("e1")
    tick(eng, clock)
    assert fake.placed(MARGIN_ID, "SELL") == [] and leg_of(eng)["waiting"] is True
    tick(eng, clock, 5)
    assert texts(leg_of(eng)).count("Waiting for a fresh bid to sell 3.") == 1
    tick(eng, clock, 5)
    assert [(o["quantity"], o["limit_price"]) for o in fake.placed(MARGIN_ID, "SELL")] == [("3", "1.20")]


def test_a_forced_sale_with_no_bid_ever_uses_webulls_position_price(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    fake.lag(MARGIN_ID, 3, value="390")              # Webull values the 3 at $390: $1.30 each
    eng.stop_entry("e1")
    tick(eng, clock)
    assert fake.placed(MARGIN_ID, "SELL") == []
    tick(eng, clock, 10)
    assert [(o["quantity"], o["limit_price"]) for o in fake.placed(MARGIN_ID, "SELL")] == [("3", "1.30")]


def test_a_forced_sale_with_no_price_at_all_keeps_waiting(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    eng.stop_entry("e1")
    for _ in range(5):
        tick(eng, clock, 10)
    assert fake.placed(MARGIN_ID, "SELL") == [] and leg_of(eng)["waiting"] is True


def test_the_exit_rule_never_uses_an_old_bid(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 1.50
    tick(eng, clock)                                  # last bid 1.50 (fresh)
    quotes.bid, quotes.stale = 2.50, True            # a double, but stale
    for _ in range(4):
        tick(eng, clock, 10)
    assert fake.placed(MARGIN_ID, "SELL") == [] and leg_of(eng)["exit"]["phase"] == "before"


def test_a_cancel_webull_never_applies_is_asked_again(tmp_path):
    """Finding 3: Webull accepts the cancel but the order stays open."""
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 2.00
    eng.stop_entry("e1")
    tick(eng, clock)
    fake.cancel_mode = "ignore"
    tick(eng, clock, 30)
    assert len(fake.cancels()) == 1
    for _ in range(9):
        tick(eng, clock)                              # 27 s: not yet
    assert len(fake.cancels()) == 1
    tick(eng, clock)                                  # 30 s after asking
    assert len(fake.cancels()) == 2
    fake.cancel_mode = None
    tick(eng, clock, 30)                              # asked again and applied
    tick(eng, clock)
    sells = fake.placed(MARGIN_ID, "SELL")
    assert len(sells) == 2 and sells[1]["limit_price"] == "2.00" and sells[1]["quantity"] == "3"


def test_a_refused_cancel_is_shown_and_asked_again(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 2.00
    eng.stop_entry("e1")
    tick(eng, clock)
    fake.cancel_mode = "refuse"
    tick(eng, clock, 30)
    assert any(t.startswith("Webull would not cancel: Order cannot be cancelled now") for t in texts(leg_of(eng)))
    tick(eng, clock, 30)
    assert len(fake.cancels()) == 2
    fake.cancel_mode = None
    tick(eng, clock, 30)
    tick(eng, clock)
    assert len(fake.placed(MARGIN_ID, "SELL")) == 2


def test_a_refused_sell_during_a_sell_off_is_sent_again_at_the_next_step(tmp_path):
    """Finding 4: Stop / 3:50 keeps trying, every 30 s and cheaper, up to 10 tries, then says so."""
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 2.00
    fake.refuse_sells = "Order rejected"
    eng.stop_entry("e1")
    tick(eng, clock)
    assert leg_of(eng)["sells"][0]["status"] == "REFUSED"
    tick(eng, clock)
    assert len(fake.placed(MARGIN_ID, "SELL")) == 1      # not every pass
    tick(eng, clock, 30)
    sells = fake.placed(MARGIN_ID, "SELL")
    assert len(sells) == 2 and sells[1]["limit_price"] == "2.00" and sells[1]["quantity"] == "3"
    tick(eng, clock, 30)
    assert fake.placed(MARGIN_ID, "SELL")[2]["limit_price"] == "1.95"
    for _ in range(12):
        tick(eng, clock, 30)
    assert len(fake.placed(MARGIN_ID, "SELL")) == 10
    leg = leg_of(eng)
    assert "Webull keeps refusing the sale: check Webull." in texts(leg) and leg["stuck"] is True
    unsold = eng.view()["unsold"]
    assert len(unsold) == 1 and unsold[0]["held"] == 3       # shown before 3:58
    for _ in range(4):
        tick(eng, clock, 30)
    assert len(fake.placed(MARGIN_ID, "SELL")) == 10
    tick(eng, clock, 30)                                     # 5 minutes after the 10th: one more try
    assert len(fake.placed(MARGIN_ID, "SELL")) == 11


def test_a_refused_80_percent_sale_is_not_lost(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 2.00
    fake.refuse = "Order rejected"                   # the first sell only
    tick(eng, clock)
    assert leg_of(eng)["sells"][0]["status"] == "REFUSED"
    tick(eng, clock)
    assert len(fake.placed(MARGIN_ID, "SELL")) == 1   # backs off 30 s
    tick(eng, clock, 30)
    sells = fake.placed(MARGIN_ID, "SELL")
    assert [o["quantity"] for o in sells] == ["2", "2"]


def test_a_sell_webull_ends_is_sent_again(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 2.00
    eng.stop_entry("e1")
    tick(eng, clock)
    fake.last(MARGIN_ID, "SELL")["status"] = "REJECTED"
    tick(eng, clock)
    tick(eng, clock, 30)
    sells = fake.placed(MARGIN_ID, "SELL")
    assert len(sells) == 2 and sells[1]["quantity"] == "3"


def test_the_358_warning_goes_out_even_when_webull_is_down(tmp_path):
    """Finding 5: the unsold check needs no network."""
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    down, clock2, sent = FakeWebull(), Clock(), []
    down.accounts_down = True
    again = wp.WebullPaper(tmp_path, client=down, clock=clock2, quotes_fetch=Quotes(clock2),
                           alert=lambda t, b: sent.append((t, b)))
    clock2.at(15, 58)
    again.work()
    again.work()
    assert sent == [("Webull: not sold yet", "NVDA 104 Call: 3 left in Margin. Check Webull.")]


def test_the_client_itself_refuses_to_be_built_under_pytest(tmp_path):
    """Finding 6: the guard is in SandboxClient, not only in tests/conftest.py. A fresh interpreter (no
    conftest) that has imported pytest gets a RuntimeError before any SDK import or network call."""
    import subprocess
    import sys
    code = ("import pytest, sys\n"
            "from momx import webull_paper as wp\n"
            "try:\n"
            "    wp.SandboxClient('k', 's', token_dir=sys.argv[1])\n"
            "except RuntimeError as exc:\n"
            "    print('REFUSED', exc)\n"
            "print('webull.core' in sys.modules)\n")
    env = {k: v for k, v in os.environ.items() if k != "WEBULL_ALLOW_REAL_IN_TESTS"}
    out = subprocess.run([sys.executable, "-c", code, str(tmp_path)], capture_output=True, text=True, env=env,
                         cwd=str(Path(wp.__file__).resolve().parents[1]), timeout=120)
    assert "REFUSED" in out.stdout, out.stdout + out.stderr
    assert out.stdout.strip().endswith("False")       # the SDK was not even imported
    assert os.listdir(tmp_path) == []


def test_an_untimed_stock_quote_is_not_used(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid, quotes.stock, quotes.untimed_stock = 1.10, 90.0, True    # under the 100 stop, but no time
    tick(eng, clock)
    tick(eng, clock)
    assert fake.placed(MARGIN_ID, "SELL") == []


def test_an_open_sell_bigger_than_webulls_position_is_resent_smaller(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 2.00
    eng.stop_entry("e1")
    tick(eng, clock)                                  # sell 3 open
    fake.lag(MARGIN_ID, 1)                            # he closed 2 in Webull himself
    fake.outside[MARGIN_ID].append({"id": "his-1", "symbol": SYM, "side": "SELL", "qty": 2, "status": "FILLED",
                                    "filled": 2, "price": 1.90})
    tick(eng, clock)
    assert fake.cancels() == []                       # one lagging read is not enough
    tick(eng, clock)
    tick(eng, clock, 10)                              # confirmed: Closed in Webull 2, the sell is too big
    assert len(fake.cancels()) == 1
    tick(eng, clock)
    sells = fake.placed(MARGIN_ID, "SELL")
    assert [o["quantity"] for o in sells] == ["3", "1"]


# ==== Task 4 fix round 2 ==========================================================================

def two_legs(tmp_path):
    """Two entries on the same contract in Margin: e1 and e2 (each buy 3)."""
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)
    eng.open_trade(dict(SPEC, entryId="e2"))
    eng.work()
    ids = [o["client_order_id"] for o in fake.placed(MARGIN_ID, "BUY")]
    return eng, fake, clock, quotes, alerts, ids


def test_two_legs_on_one_contract_do_not_take_each_others_contracts(tmp_path):
    """Round 2 A: e1 had 1 closed in Webull (no proof); then e2 buys 2. Webull's 3 are e1's 1 + e2's 2."""
    eng, fake, clock, quotes, alerts, (e1, e2) = two_legs(tmp_path)
    fake.fill_id(MARGIN_ID, e1, 2, 1.00)
    tick(eng, clock)
    fake.lag(MARGIN_ID, 1)
    tick(eng, clock)
    tick(eng, clock, 10)
    assert leg_of(eng, entry="e1")["held"] == 1
    fake.pos_doc.clear()
    fake.pos[MARGIN_ID][SYM] = 1
    fake.fill_id(MARGIN_ID, e2, 2, 1.00)              # Webull now holds 3: 1 + 2
    for seconds in (3, 3, 10, 10, 10):
        tick(eng, clock, seconds)
    one, two = leg_of(eng, entry="e1"), leg_of(eng, entry="e2")
    assert (one["held"], two["held"]) == (1, 2)
    assert not [t for t in texts(one) + texts(two) if t.startswith(("Webull shows them again", "Closed in Webull: 2"))]
    assert two["outside"] == 0


def test_a_stale_position_after_our_own_sell_does_not_undo_a_close(tmp_path):
    """Round 2 A: positions are read before order details; right after our sell fills, the position
    can still show the contracts we just sold."""
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    fake.lag(MARGIN_ID, 2)
    tick(eng, clock)
    tick(eng, clock, 10)
    assert leg_of(eng)["held"] == 2                   # 1 closed in Webull, no proof (no order of his seen)
    quotes.bid = 1.20
    eng.stop_entry("e1")
    tick(eng, clock)
    assert [o["quantity"] for o in fake.placed(MARGIN_ID, "SELL")] == ["2"]
    fake.fill(MARGIN_ID, "SELL", 2, 1.20)
    tick(eng, clock)                                  # the position read still shows 2
    fake.lag(MARGIN_ID, 0)
    for seconds in (3, 10, 10):
        tick(eng, clock, seconds)
    leg = leg_of(eng)
    assert not [t for t in texts(leg) if t.startswith("Webull shows them again")]
    assert len(fake.placed(MARGIN_ID, "SELL")) == 1 and leg["held"] == 0 and leg["status"] == "closed"


def test_a_close_with_webulls_own_order_as_proof_is_never_undone(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    fake.lag(MARGIN_ID, 1)
    fake.outside[MARGIN_ID].append({"id": "his-1", "symbol": SYM, "side": "SELL", "qty": 2, "status": "FILLED",
                                    "filled": 2, "price": 1.40})
    tick(eng, clock)
    tick(eng, clock, 10)
    leg = leg_of(eng)
    assert leg["held"] == 1 and leg["outsideCloses"][0]["evidence"] is True
    fake.lag(MARGIN_ID, 3)                            # he bought 2 back himself
    for seconds in (3, 10, 10):
        tick(eng, clock, seconds)
    leg = leg_of(eng)
    assert leg["held"] == 1 and not [t for t in texts(leg) if t.startswith("Webull shows them again")]


def test_stuck_is_cleared_when_stop_is_pressed(tmp_path):
    """Round 2 B: the rule's own sale refused 10 times (every 30 s) is stuck; Stop starts fresh."""
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 2.00
    fake.refuse_sells = "Order rejected"
    tick(eng, clock)
    for _ in range(12):
        tick(eng, clock, 30)
    assert len(fake.placed(MARGIN_ID, "SELL")) == 10 and leg_of(eng)["stuck"] is True
    fake.refuse_sells = None
    eng.stop_entry("e1")
    tick(eng, clock)
    leg = leg_of(eng)
    assert leg["stuck"] is False and leg["refusals"] == 0
    assert [o["quantity"] for o in fake.placed(MARGIN_ID, "SELL")][-1] == "3"


def test_a_forced_sale_uses_webulls_price_when_the_last_bid_is_old(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 1.20
    tick(eng, clock)
    quotes.stale = True
    tick(eng, clock, 70)                              # the last bid is now over a minute old
    fake.lag(MARGIN_ID, 3, value="390")
    eng.stop_entry("e1")
    tick(eng, clock)
    tick(eng, clock, 10)
    assert [o["limit_price"] for o in fake.placed(MARGIN_ID, "SELL")] == ["1.30"]


def test_a_silly_position_price_is_not_used(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    fake.lag(MARGIN_ID, 3, value="39000")            # $130 a contract for one bought at $1.00: not believed
    eng.stop_entry("e1")
    for _ in range(4):
        tick(eng, clock, 10)
    assert fake.placed(MARGIN_ID, "SELL") == [] and leg_of(eng)["waiting"] is True


def test_every_leg_on_a_contract_gets_webulls_price(tmp_path):
    eng, fake, clock, quotes, alerts, (e1, e2) = two_legs(tmp_path)
    fake.fill_id(MARGIN_ID, e1, 1, 1.00)
    fake.fill_id(MARGIN_ID, e2, 1, 1.00)
    fake.lag(MARGIN_ID, 2, value="260")
    tick(eng, clock)
    assert leg_of(eng, entry="e1")["mark"] == 1.30 and leg_of(eng, entry="e2")["mark"] == 1.30


def test_a_cancel_webull_keeps_refusing_is_noted_once(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 2.00
    eng.stop_entry("e1")
    tick(eng, clock)
    fake.cancel_mode = "refuse"
    for _ in range(5):
        tick(eng, clock, 30)
    words = texts(leg_of(eng))
    assert len(fake.cancels()) == 5
    assert len([t for t in words if t.startswith("Webull would not cancel")]) == 1
    assert len([t for t in words if t.startswith("Webull has not cancelled it yet")]) <= 1


def test_start_runs_the_loop_thread(tmp_path, monkeypatch):
    import threading
    monkeypatch.setattr(wp, "_ENGINES", [])
    clock = Clock()
    engine = wp.start(tmp_path, client=FakeWebull(), clock=clock, quotes_fetch=Quotes(clock))
    assert engine is wp.current()
    assert any(t.name == "momx-webull-paper" and t.daemon and t.is_alive() for t in threading.enumerate())


def test_stop_run_stops_every_active_leg_of_that_run_only(tmp_path):
    """Stop on a Ticker trader run sells every Webull leg of it, even an older entry the run no longer points at.
    Entry ids are "<run id>-<epoch>"; NVDA-CALL must not catch NVDA-CALLX-... or NVDA-PUT-..."""
    eng, fake, clock, quotes, alerts = make(tmp_path)
    for entry in ("NVDA-CALL-100", "NVDA-CALL-200", "NVDA-PUT-300", "NVDA-CALLX-400"):
        eng.open_trade(dict(SPEC, entryId=entry))
    eng.work()
    eng.stop_run("NVDA-CALL")
    eng.stop_run("NVDA-CALL")                     # a second Stop adds nothing
    stopped = {l["entryId"]: l["stopAsked"] for l in eng.view()["legs"]}
    assert stopped == {"NVDA-CALL-100": True, "NVDA-CALL-200": True, "NVDA-PUT-300": False, "NVDA-CALLX-400": False}
    for leg in eng.view()["legs"]:
        assert texts(leg).count("Stop pressed in the app.") == (1 if leg["stopAsked"] else 0)
    eng.stop_run("")                              # no run id stops nothing
    eng.stop_run(None)
    assert sum(l["stopAsked"] for l in eng.view()["legs"]) == 2


def test_stop_run_sells_an_older_leg_that_is_still_held(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(dict(SPEC, entryId="NVDA-CALL-100"))
    eng.work()
    fake.fill(MARGIN_ID, "BUY", 3, 1.00)
    tick(eng, clock)
    eng.open_trade(dict(SPEC, entryId="NVDA-CALL-200"))   # a newer entry replaced the run's chart
    tick(eng, clock)
    quotes.bid = 1.10
    eng.stop_run("NVDA-CALL")
    tick(eng, clock)
    sells = fake.placed(MARGIN_ID, "SELL")
    assert [o["quantity"] for o in sells] == ["3"]          # the held older leg sells all 3
    legs = {l["entryId"]: l for l in eng.view()["legs"]}
    assert legs["NVDA-CALL-200"]["stopAsked"] is True


# ==== Task 4 fix round 3 (proof of his own closes) ================================================

def his_sell(fake, n, price=1.40, oid="his-1", at=None, side="SELL"):
    fake.outside[MARGIN_ID].append({"id": oid, "symbol": SYM, "side": side, "qty": n, "status": "FILLED",
                                    "filled": n, "price": price, "at": at})


def confirm(eng, clock):
    tick(eng, clock)
    tick(eng, clock, 10)


def test_one_order_of_his_proves_only_its_own_contracts(tmp_path):
    """He sells 1 of 3 himself (proven by his order). Later the position lags by 1 more: the same order
    cannot prove that too, so when Webull shows it again it is managed again."""
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    his_sell(fake, 1)
    fake.lag(MARGIN_ID, 2)
    confirm(eng, clock)
    leg = leg_of(eng)
    assert leg["held"] == 2 and leg["outsideCloses"][0]["evidence"] is True
    assert leg["outsideCloses"][0]["orders"] == [{"id": "his-1", "qty": 1, "price": 1.40}]
    fake.lag(MARGIN_ID, 1)                            # Webull lags; no new order of his
    confirm(eng, clock)
    leg = leg_of(eng)
    assert leg["held"] == 1 and leg["outsideCloses"][-1]["evidence"] is False
    fake.lag(MARGIN_ID, 2)                            # Webull shows it again
    confirm(eng, clock)
    leg = leg_of(eng)
    assert leg["held"] == 2 and "Webull shows them again: managing 1 again." in texts(leg)


def test_a_wrongly_closed_last_contract_is_still_watched_and_sold(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    his_sell(fake, 2)
    fake.lag(MARGIN_ID, 1)
    confirm(eng, clock)
    fake.lag(MARGIN_ID, 0)                            # lags on the last one
    confirm(eng, clock)
    assert (leg_of(eng)["held"], leg_of(eng)["status"]) == (0, "closed")
    fake.lag(MARGIN_ID, 1)
    confirm(eng, clock)
    leg = leg_of(eng)
    assert (leg["held"], leg["status"], leg["closeReason"]) == (1, "open", None)
    quotes.bid = 1.20
    eng.stop_entry("e1")
    tick(eng, clock)
    assert [o["quantity"] for o in fake.placed(MARGIN_ID, "SELL")] == ["1"]


def test_an_order_from_before_the_trade_is_no_proof(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    his_sell(fake, 2, at="2026-12-01 09:45:00")      # before this trade opened at 10:00
    fake.lag(MARGIN_ID, 1)
    confirm(eng, clock)
    leg = leg_of(eng)
    assert leg["held"] == 1 and [c["evidence"] for c in leg["outsideCloses"]] == [False]


def test_proof_covers_only_what_his_order_filled(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 1.30
    tick(eng, clock)
    his_sell(fake, 1, at="2026-12-01 10:00:10")
    fake.lag(MARGIN_ID, 1)                            # 2 gone, his order shows 1
    confirm(eng, clock)
    closes = leg_of(eng)["outsideCloses"]
    assert [(c["n"], c["evidence"], c["price"]) for c in closes] == [(1, True, 1.40), (1, False, 1.30)]


def test_contracts_he_bought_back_himself_are_not_taken_over(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    fake.lag(MARGIN_ID, 2)
    confirm(eng, clock)                               # 1 closed, no proof
    his_sell(fake, 1, oid="his-b", side="BUY", at=clock.now.strftime("%Y-%m-%d %H:%M:%S"))
    fake.lag(MARGIN_ID, 3)
    for seconds in (3, 10, 10):
        tick(eng, clock, seconds)
    leg = leg_of(eng)
    assert leg["held"] == 2 and not [t for t in texts(leg) if t.startswith("Webull shows them again")]


def test_quick_reads_do_not_undo_a_close(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    fake.lag(MARGIN_ID, 2)
    confirm(eng, clock)
    fake.lag(MARGIN_ID, 3)
    for _ in range(3):
        tick(eng, clock)                              # 3 reads in 6 s
    assert leg_of(eng)["held"] == 2
    tick(eng, clock, 4)                               # 10 s after the first
    assert leg_of(eng)["held"] == 3


def test_stuck_clears_when_a_later_sale_fills(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 2.00
    fake.refuse_sells = "Order rejected"
    eng.stop_entry("e1")
    tick(eng, clock)
    for _ in range(9):
        tick(eng, clock, 30)
    assert leg_of(eng)["stuck"] is True
    fake.refuse_sells = None
    tick(eng, clock, 300)                             # the 5-minute try goes through
    fake.fill(MARGIN_ID, "SELL", 1, 1.90)
    tick(eng, clock)
    leg = leg_of(eng)
    assert leg["stuck"] is False and leg["refusals"] == 0


# ==== final fix wave (whole-branch review) ========================================================

def test_nothing_is_sent_at_night_or_on_saturday(tmp_path):
    """1: an unsold leg sends nothing outside 9:30-16:00 ET on weekdays, even with a last bid in hand."""
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 1.20
    tick(eng, clock)
    quotes.stale = True
    eng.stop_entry("e1")
    tick(eng, clock)                                  # waiting for a fresh bid
    clock.now = datetime(2026, 12, 2, 0, 1, tzinfo=ET)                # 00:01 the next night
    fake.calls.clear()
    for _ in range(4):
        tick(eng, clock, 10)
    assert [c for c in fake.calls if c[0] in ("place", "cancel")] == []
    assert eng.pause() == wp.SLOW_SECONDS
    clock.now = datetime(2026, 12, 5, 10, 0, tzinfo=ET)               # Saturday, quotes look fresh
    quotes.stale = False
    for _ in range(4):
        tick(eng, clock, 10)
    assert [c for c in fake.calls if c[0] in ("place", "cancel")] == []
    assert eng.pause() == wp.SLOW_SECONDS


def test_a_buy_never_sent_by_day_end_is_cancelled(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)                              # saved, never sent (the worker was down)
    clock.now = datetime(2026, 12, 2, 10, 0, tzinfo=ET)
    eng.work()
    leg = eng._legs[0]                                # yesterday's leg (view lists today's and open ones)
    assert "place" not in fake.kinds()
    assert leg["buy"]["status"] == "CANCELLED" and leg["status"] == "cancelled"
    assert "Not sent: day ended." in texts(leg) and leg["closeReason"] == "Not sent: day ended"


def test_a_fill_priced_later_is_priced_and_managed(tmp_path):
    """2: Webull reports the fill before its price; the price is read when it comes."""
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)
    eng.work()
    fake.fill(MARGIN_ID, "BUY", 3, None)
    quotes.bid = 2.20
    tick(eng, clock)
    assert leg_of(eng)["held"] == 3 and leg_of(eng)["paid"] is None and fake.placed(MARGIN_ID, "SELL") == []
    fake.last(MARGIN_ID, "BUY")["price"] = 1.00       # the price arrives
    tick(eng, clock)
    assert leg_of(eng)["paid"] == 1.00
    assert [o["quantity"] for o in fake.placed(MARGIN_ID, "SELL")] == ["2"]       # the 80% sale at +120%
    fake.fill(MARGIN_ID, "SELL", 2, None)
    tick(eng, clock)
    assert leg_of(eng)["held"] == 1 and leg_of(eng)["pl"] in (None, 0.0)
    fake.last(MARGIN_ID, "SELL")["price"] = 2.20
    tick(eng, clock)
    assert leg_of(eng)["pl"] == 240.0


def test_a_fill_never_priced_uses_webulls_cost(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)
    eng.work()
    fake.fill(MARGIN_ID, "BUY", 3, None)
    fake.lag(MARGIN_ID, 3, cost="1.02")
    tick(eng, clock)
    assert leg_of(eng)["paid"] == 1.02


def test_a_resend_refused_as_a_duplicate_is_read_again(tmp_path):
    """4: the first send timed out but reached Webull; the re-send is refused as a duplicate; the order
    is read again and kept (SUBMITTED), not marked refused."""
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)
    real_place, real_detail, state = fake.place, fake.detail, {"places": 0, "details": 0}

    def place(aid, order):
        state["places"] += 1
        if state["places"] == 1:
            real_place(aid, order)                    # it reached Webull...
            raise wp.WebullError(0, "SDK.HttpError", "timed out")    # ...but the answer was lost
        fake.calls.append(("place", aid, order))
        raise wp.WebullError(417, "DUPLICATE", "client_order_id already used")

    def detail(aid, oid):
        state["details"] += 1
        if state["details"] == 1:                     # Webull does not show it yet
            fake.calls.append(("detail", aid, oid))
            raise wp.WebullError(404, "NOT_FOUND", "order not found")
        return real_detail(aid, oid)
    fake.place, fake.detail = place, detail
    eng.work()
    tick(eng, clock)
    leg = leg_of(eng)
    assert leg["buy"]["status"] == "SUBMITTED" and leg["status"] == "buying"
    assert not [t for t in texts(leg) if t.startswith("Webull refused")]


def test_stop_before_the_buy_is_sent_sends_nothing(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)
    eng.stop_entry("e1")
    eng.work()
    tick(eng, clock)
    assert "place" not in fake.kinds() and leg_of(eng)["status"] == "cancelled"


def test_a_failed_358_alert_is_tried_again_a_minute_later(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    tries = []

    def push(title, body):
        tries.append(body)
        if len(tries) == 1:
            raise RuntimeError("push down")
    eng._alert = push
    clock.at(15, 58)
    eng.work()
    tick(eng, clock)
    assert len(tries) == 1                            # not every pass
    tick(eng, clock, 60)
    assert len(tries) == 2
    tick(eng, clock, 60)
    assert len(tries) == 2                            # sent: once is enough


def test_a_contract_for_another_root_is_refused(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    out = eng.open_trade(dict(SPEC, ticker="SPX", contract="SPXW  261120C05000000", strike=5000))
    assert out["accounts"] == [] and "SPXW" in out["error"] and "SPX" in out["error"]
    assert eng.view()["legs"] == []


def test_cards_refresh_every_10s_when_nobody_is_looking(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)
    eng.work()
    fake.calls.clear()
    for _ in range(3):
        tick(eng, clock)                              # 9 s: trade open, page not open
    assert "balance" not in fake.kinds() and fake.kinds().count("detail") == 3
    tick(eng, clock, 1)
    assert fake.kinds().count("balance") == 2


def test_his_old_sale_is_no_proof_for_a_late_shortfall(tmp_path):
    """6: the proof floor is the shortfall's own time (less slack), not only the trade's opening."""
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    tick(eng, clock, 200)
    his_sell(fake, 1, at="2026-12-01 10:00:01")      # long before this shortfall
    fake.lag(MARGIN_ID, 2)
    confirm(eng, clock)
    assert [c["evidence"] for c in leg_of(eng)["outsideCloses"]] == [False]


def test_a_close_waits_while_todays_orders_cannot_be_read(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    his_sell(fake, 1)
    fake.lag(MARGIN_ID, 2)
    fake.today_down = True
    confirm(eng, clock)
    tick(eng, clock)
    assert leg_of(eng)["held"] == 3                   # no guess while Webull's orders are unreadable
    fake.today_down = False
    tick(eng, clock)
    leg = leg_of(eng)
    assert leg["held"] == 2 and [c["evidence"] for c in leg["outsideCloses"]] == [True]


def test_a_closed_leg_is_not_watched_after_4(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    fake.lag(MARGIN_ID, 0)
    confirm(eng, clock)
    assert leg_of(eng)["status"] == "closed"
    clock.at(16, 0)
    fake.calls.clear()
    tick(eng, clock)
    assert "positions" not in fake.kinds()


def test_a_buy_back_is_judged_by_its_fill_time(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    fake.lag(MARGIN_ID, 2)
    confirm(eng, clock)                               # 1 closed, no proof
    fake.outside[MARGIN_ID].append({"id": "his-b", "symbol": SYM, "side": "BUY", "qty": 1, "status": "FILLED",
                                    "filled": 1, "price": 1.1, "at": "2026-12-01 09:40:00",
                                    "filledAt": clock.now.strftime("%Y-%m-%d %H:%M:%S")})
    fake.lag(MARGIN_ID, 3)
    for seconds in (3, 10, 10):
        tick(eng, clock, seconds)
    assert leg_of(eng)["held"] == 2


# ==== safer restarts (re-review of the final fix wave) ============================================

def lost_send(fake):
    """The first place reaches Webull but its answer is lost."""
    real = fake.place

    def place(aid, order):
        real(aid, order)
        fake.place = real
        raise wp.WebullError(0, "SDK.HttpError", "timed out")
    fake.place = place


def test_a_sent_buy_from_yesterday_is_read_not_dropped(tmp_path):
    """1: sent at 15:49, answer lost, app down until the next morning; Webull filled it."""
    eng, fake, clock, quotes, alerts = make(tmp_path)
    clock.at(15, 49)
    eng.open_trade(SPEC)
    lost_send(fake)
    eng.work()
    assert leg_of(eng)["buy"]["status"] == "SENDING" and leg_of(eng)["buy"]["sentAt"]
    fake.fill(MARGIN_ID, "BUY", 3, 1.00)
    clock.now = datetime(2026, 12, 2, 8, 0, tzinfo=ET)             # before the open: read only
    fake.calls.clear()
    eng.work()
    leg = leg_of(eng)
    assert ("detail", MARGIN_ID, wp.client_order_id("e1", "margin", "BUY", 1)) in fake.calls
    assert "place" not in fake.kinds() and leg["held"] == 3 and leg["status"] == "open"
    clock.at(15, 50)
    quotes.bid = 1.20
    eng.work()
    assert [(o["quantity"], o["limit_price"]) for o in fake.placed(MARGIN_ID, "SELL")] == [("3", "1.20")]


def test_a_sent_buy_webull_never_got_is_dropped_next_day_without_resending(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)

    def lost(aid, order):
        fake.calls.append(("place", aid, order))
        raise wp.WebullError(0, "SDK.HttpError", "timed out")     # never reached Webull
    real, fake.place = fake.place, lost
    eng.work()
    fake.place = real
    clock.now = datetime(2026, 12, 2, 10, 0, tzinfo=ET)
    fake.calls.clear()
    eng.work()
    leg = leg_of(eng)
    assert "place" not in fake.kinds()
    assert leg["buy"]["status"] == "CANCELLED" and leg["status"] == "cancelled"
    assert leg["closeReason"] == "Not sent: day ended"


def test_a_never_sent_buy_from_yesterday_shows_today(tmp_path):
    """7: a dropped trade is listed on the day it was dropped."""
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)
    clock.now = datetime(2026, 12, 2, 10, 0, tzinfo=ET)
    eng.work()
    leg = leg_of(eng)
    assert leg["status"] == "cancelled" and "Not sent: day ended." in texts(leg)


def test_a_refused_resend_whose_check_fails_stays_sending(tmp_path):
    """2: the re-send is refused and the follow-up read fails too: no verdict, try again next pass."""
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)
    real_place, real_detail, state = fake.place, fake.detail, {"n": 0}

    def place(aid, order):
        fake.calls.append(("place", aid, order))
        state["n"] += 1
        if state["n"] == 1:
            raise wp.WebullError(0, "SDK.HttpError", "timed out")
        raise wp.WebullError(417, "DUPLICATE", "client_order_id already used")

    def detail(aid, oid):
        fake.calls.append(("detail", aid, oid))
        if state["n"] <= 1:
            raise wp.WebullError(404, "NOT_FOUND", "order not found")
        raise wp.WebullError(0, "SDK.HttpError", "timed out")
    fake.place, fake.detail = place, detail
    eng.work()
    tick(eng, clock)
    leg = leg_of(eng)
    assert leg["buy"]["status"] == "SENDING" and not [t for t in texts(leg) if t.startswith("Webull refused")]


def test_a_found_order_clears_the_send_error(tmp_path):
    """3"""
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)
    lost_send(fake)
    eng.work()
    assert leg_of(eng)["error"]
    tick(eng, clock)
    assert "error" not in leg_of(eng) or not leg_of(eng)["error"]


def test_a_bid_from_an_earlier_day_is_not_used(tmp_path):
    """5: Stop with no fresh bid next morning: yesterday's last bid is not a price."""
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 1.20
    tick(eng, clock)
    quotes.stale = True
    clock.now = datetime(2026, 12, 2, 10, 0, tzinfo=ET)
    eng.stop_entry("e1")
    for _ in range(4):
        tick(eng, clock, 10)
    assert fake.placed(MARGIN_ID, "SELL") == [] and leg_of(eng)["waiting"] is True


def test_the_no_bid_wait_starts_again_each_session(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    eng.stop_entry("e1")
    quotes.stale = True
    clock.at(15, 59, 50)
    eng.work()                                        # the wait starts at 15:59:50
    clock.now = datetime(2026, 12, 2, 9, 30, tzinfo=ET)
    quotes.bid = 1.10
    fake.lag(MARGIN_ID, 3, value="330")              # Webull's price $1.10
    eng.work()
    assert fake.placed(MARGIN_ID, "SELL") == []       # a new 10 s wait, not yesterday's
    tick(eng, clock, 10)
    assert [o["limit_price"] for o in fake.placed(MARGIN_ID, "SELL")] == ["1.10"]


def test_weekend_trades_are_refused(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    clock.now = datetime(2026, 12, 5, 10, 0, tzinfo=ET)            # Saturday
    out = eng.open_trade(SPEC)
    assert out["accounts"] == [] and "9:30 AM and 3:50 PM ET" in out["error"]


def test_an_unsent_sell_from_yesterday_goes_out_at_todays_bid(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    leg = eng._legs[0]
    leg["sellAll"], leg["keep"] = True, 0
    leg["sells"].append(wp._order("SELL", 3, 1.50, wp.client_order_id("e1", "margin", "SELL", 1), 1))
    eng._save()                                       # saved, then the app stopped before sending it
    clock.now = datetime(2026, 12, 2, 10, 0, tzinfo=ET)
    quotes.bid = 0.90
    eng.work()
    assert [(o["quantity"], o["limit_price"]) for o in fake.placed(MARGIN_ID, "SELL")] == [("3", "0.90")]


def test_a_position_cost_far_above_the_limit_is_not_used(tmp_path):
    """6"""
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)                              # limit 1.05
    eng.work()
    fake.fill(MARGIN_ID, "BUY", 3, None)
    fake.lag(MARGIN_ID, 3, cost="1.20")              # over 1.05 x 1.05
    tick(eng, clock)
    assert leg_of(eng)["paid"] is None


# ==== a lost Webull answer is checked, not dropped =================================================

def sent_yesterday(tmp_path, filled=True):
    """A 15:49 buy whose answer was lost; Webull filled it (or not); the app comes back next morning."""
    eng, fake, clock, quotes, alerts = make(tmp_path)
    clock.at(15, 49)
    eng.open_trade(SPEC)
    lost_send(fake)
    eng.work()
    if filled:
        fake.fill(MARGIN_ID, "BUY", 3, 1.00)
    clock.now = datetime(2026, 12, 2, 9, 31, tzinfo=ET)
    return eng, fake, clock, quotes, alerts


def empty_detail(fake):
    def detail(aid, oid):
        fake.calls.append(("detail", aid, oid))
        return wp.read_order({"orders": []})            # 200, but no order in it
    fake.detail = detail


def test_an_empty_answer_with_the_order_in_the_list_is_followed(tmp_path):
    eng, fake, clock, quotes, alerts = sent_yesterday(tmp_path)
    empty_detail(fake)
    eng.work()
    leg = leg_of(eng)
    assert leg["buy"]["status"] == "FILLED" and leg["held"] == 3 and leg["status"] == "open"
    assert len(fake.placed(MARGIN_ID, "BUY")) == 1


def test_an_empty_answer_with_the_position_held_is_followed(tmp_path):
    eng, fake, clock, quotes, alerts = sent_yesterday(tmp_path)
    empty_detail(fake)
    fake.today_orders = lambda aid, day: []              # not in Webull's lists either
    fake.lag(MARGIN_ID, 3, cost="1.00")                 # ...but Webull holds the 3
    eng.work()
    leg = leg_of(eng)
    assert leg["status"] == "open" and leg["held"] == 3 and leg["paid"] == 1.00
    assert len(fake.placed(MARGIN_ID, "BUY")) == 1      # never sent twice
    clock.at(15, 50)
    quotes.bid = 1.20
    eng.work()
    assert [(o["quantity"], o["limit_price"]) for o in fake.placed(MARGIN_ID, "SELL")] == [("3", "1.20")]


def test_an_unclear_answer_keeps_the_order_and_says_so(tmp_path):
    eng, fake, clock, quotes, alerts = sent_yesterday(tmp_path, filled=False)

    def detail(aid, oid):
        fake.calls.append(("detail", aid, oid))
        raise wp.WebullError(400, "BAD_REQUEST", "bad request")
    fake.detail = detail
    fake.orders.clear()                                  # nothing in the lists, no position
    eng.work()
    leg = leg_of(eng)
    assert leg["buy"]["status"] == "SENDING" and leg["status"] == "buying"
    assert leg["error"] == "Webull did not confirm this order — check it in Webull"
    assert len(fake.placed(MARGIN_ID, "BUY")) == 1


def test_not_found_but_in_webulls_list_is_followed(tmp_path):
    eng, fake, clock, quotes, alerts = sent_yesterday(tmp_path)

    def detail(aid, oid):
        fake.calls.append(("detail", aid, oid))
        raise wp.WebullError(404, "NOT_FOUND", "order not found")
    fake.detail = detail
    eng.work()
    leg = leg_of(eng)
    assert leg["buy"]["status"] == "FILLED" and leg["held"] == 3


def test_not_found_and_not_held_is_dropped(tmp_path):
    eng, fake, clock, quotes, alerts = sent_yesterday(tmp_path, filled=False)
    fake.orders.clear()
    eng.work()
    leg = leg_of(eng)
    assert leg["status"] == "cancelled" and leg["closeReason"] == "Not sent: day ended"


def test_a_duplicate_id_refusal_means_webull_has_it(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)
    lost_send(fake)
    eng.work()                                            # reached Webull, answer lost
    real_detail = fake.detail

    def hidden(aid, oid):
        fake.calls.append(("detail", aid, oid))
        raise wp.WebullError(404, "NOT_FOUND", "order not found")   # Webull does not show it yet
    fake.detail = hidden
    real_place = fake.place

    def dup(aid, order):
        fake.calls.append(("place", aid, order))
        raise wp.WebullError(417, "ORDER_REJECTED", "client_order_id already exists")
    fake.place = dup
    tick(eng, clock)
    leg = leg_of(eng)
    assert leg["buy"]["status"] == "SENDING" and leg["status"] == "buying"
    assert not [t for t in texts(leg) if t.startswith("Webull refused")]
    places = len([c for c in fake.calls if c[0] == "place"])
    tick(eng, clock)                                      # not sent again and again
    assert len([c for c in fake.calls if c[0] == "place"]) == places
    fake.detail, fake.place = real_detail, real_place
    fake.fill(MARGIN_ID, "BUY", 3, 1.00)
    tick(eng, clock)
    assert leg_of(eng)["buy"]["status"] == "FILLED" and leg_of(eng)["held"] == 3


def test_an_unconfirmed_order_at_358_is_in_the_red_banner_and_alert(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    clock.at(15, 49)
    eng.open_trade(SPEC)
    eng.work()

    def detail(aid, oid):
        fake.calls.append(("detail", aid, oid))
        raise wp.WebullError(400, "BAD_REQUEST", "bad request")
    fake.detail = detail
    eng._legs[0]["buy"].update(status="SENDING", recheck=True)
    clock.now = datetime(2026, 12, 2, 15, 58, tzinfo=ET)
    fake.today_orders = lambda aid, day: []
    fake.pos_doc[MARGIN_ID] = []
    eng.work()
    tick(eng, clock)                                      # the next pass sees it unresolved
    view = eng.view()
    assert [u["entryId"] for u in view["unsold"]] == ["e1"]
    assert "did not confirm" in view["unsold"][0]["text"]
    assert alerts and "did not confirm" in alerts[-1][1]


# 2026-12-02 (his "See the ticker trade tab, same thing I want same page like that ... journal, ticker boxes, trade
# activities"): finished Webull trades are kept 90 days and sent as "history" for the page's journal and ticker tiles.
def test_a_finished_trade_is_in_the_history_with_its_times_and_result_and_survives_a_restart(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    fake.pos[MARGIN_ID][SYM] = 0
    fake.outside[MARGIN_ID].append({"id": "his-1", "symbol": SYM, "side": "SELL", "qty": 3, "status": "FILLED",
                                    "filled": 3, "price": 1.40, "at": "2026-12-01 10:00:05"})
    tick(eng, clock)
    tick(eng, clock, 10)
    assert leg_of(eng)["status"] == "closed"
    view = eng.view()
    assert len(view["history"]) == 1
    row = view["history"][0]
    assert (row["entryId"], row["account"], row["name"], row["ticker"], row["side"], row["strike"]) == \
        ("e1", "margin", "Margin", "NVDA", "CALL", 104)
    assert (row["status"], row["closeReason"], row["filled"], row["paid"], row["pl"]) == ("closed", "Closed in Webull", 3, 1.0, 120.0)
    assert row["expiry"] == "2026-11-20" and row["day"] == "2026-12-01" and row["endedOn"] == "2026-12-01"
    assert row["openedAt"].startswith("2026-12-01T10:00") and row["endedAt"].startswith("2026-12-01T10:00")
    assert "events" not in row and "exit" not in row and "buy" not in row     # a short row, not the whole record
    assert "buyMessage" in row                                               # Webull's words when it refused the buy
    # The next day it is no longer in "legs" (today's trades) but still in the history, after a restart too.
    clock.now = clock.now + timedelta(days=1)
    again = wp.WebullPaper(tmp_path, client=fake, quotes_fetch=quotes, alert=lambda t, b: None, clock=clock)
    view = again.view()
    assert view["legs"] == []
    assert [r["entryId"] for r in view["history"]] == ["e1"]


def test_finished_trades_are_kept_90_days_then_dropped(tmp_path):
    assert wp.KEEP_DAYS == 90
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    fake.pos[MARGIN_ID][SYM] = 0
    fake.outside[MARGIN_ID].append({"id": "his-1", "symbol": SYM, "side": "SELL", "qty": 3, "status": "FILLED",
                                    "filled": 3, "price": 0.80, "at": "2026-12-01 10:00:05"})
    tick(eng, clock)
    tick(eng, clock, 10)
    assert eng.view()["history"][0]["status"] == "closed"
    clock.now = clock.now + timedelta(days=90)
    assert len(wp.WebullPaper(tmp_path, client=fake, clock=clock).view()["history"]) == 1
    clock.now = clock.now + timedelta(days=1)
    assert wp.WebullPaper(tmp_path, client=fake, clock=clock).view()["history"] == []


def test_an_active_trade_is_not_in_the_history(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    assert eng.view()["history"] == []


# ---- 2026-12-03 "If Webull didn't sell off don't do anything. Sync up with Webull" ----
# 12-02: the exit rule wrote "sold 3 at $0.17" but Webull's position rows were not read as this contract, so the
# engine took Webull's count as 0 and dropped every sale without a word.

def test_a_position_webull_has_not_shown_yet_is_still_sold_at_the_apps_own_count(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    fake.pos_doc[MARGIN_ID] = [{"symbol": "NVDA", "quantity": 3}]      # a row the engine cannot match (12-02)
    eng.open_trade(SPEC)
    eng.work()
    fake.fill(MARGIN_ID, "BUY", 3, 1.00)
    tick(eng, clock)
    assert leg_of(eng)["held"] == 3 and not leg_of(eng).get("posSeen")
    quotes.bid, quotes.stock = 1.20, 99.0                                # the stock goes through the 100.00 stop
    tick(eng, clock)
    tick(eng, clock)
    assert [o["quantity"] for o in fake.placed(MARGIN_ID, "SELL")] == ["3"]


def test_a_sale_webull_cannot_take_is_never_dropped_silently(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    tick(eng, clock)
    assert leg_of(eng)["posSeen"] is True
    fake.lag(MARGIN_ID, 1)                                               # Webull now shows 1 of the 3
    quotes.bid, quotes.stock = 1.20, 99.0
    for _ in range(2):
        tick(eng, clock)
    said = [t for t in texts(leg_of(eng)) if t.startswith("Not sent:")]
    assert said == ["Not sent: Webull shows 1 of the 3 the app holds. Selling what Webull shows."]


def test_the_exit_rule_says_selling_until_webull_fills_it(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid, quotes.stock = 1.20, 99.0
    tick(eng, clock)
    words = texts(leg_of(eng))
    assert "Stock stop: Call stop 100.00 reached with the stock at 99.00, selling 3 at $1.20." in words
    assert not any("sold 3 at" in t for t in words)                      # nothing is sold until Webull says so
    fake.fill(MARGIN_ID, "SELL", 3, 1.20)
    tick(eng, clock)
    assert "Sold 3 at $1.20." in texts(leg_of(eng))


def test_entry_state_tells_the_simulation_what_webull_did(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path, "both")
    assert eng.entry_state("e1") is None
    eng.open_trade(SPEC)
    eng.work()
    state = eng.entry_state("e1")
    assert (state["account"], state["status"], state["active"], state["filled"]) == ("margin", "buying", True, 0)
    fake.fill(CASH_ID, "BUY", 2, 0.98)                    # only Cash filled: the sim follows Cash
    tick(eng, clock)
    state = eng.entry_state("e1")
    assert (state["account"], state["name"], state["filled"], state["paid"], state["held"]) == ("cash", "Cash", 2, 0.98, 2)
    fake.fill(MARGIN_ID, "BUY", 3, 1.00)                  # Margin filled too: Margin is followed
    quotes.bid = 1.20
    tick(eng, clock)
    assert eng.entry_state("e1")["account"] == "margin"
    eng.stop_entry("e1")
    tick(eng, clock)
    fake.fill(MARGIN_ID, "SELL", 3, 1.20)
    tick(eng, clock)
    state = eng.entry_state("e1")
    assert state["sales"] == [{"qty": 3, "price": 1.2, "at": state["sales"][0]["at"], "id": state["sales"][0]["id"]}]
    assert state["sales"][0]["at"] and state["final"] is True
    assert (state["held"], state["pl"], state["active"], state["closeReason"]) == (0, 60.0, False, "Stopped in the app")


# ---- 2026-12-03 "Just show here 1. Targets and stop loss ... 2. Journal, we know how much target hit or stop loss hit,
# BE or order cancelled. All the details needed" ----

def ended(eng):
    return eng.view()["history"][0]


def test_a_live_leg_shows_its_target_and_stops(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    levels = leg_of(eng)["levels"]
    assert levels == {"target": 2.0, "optionStop": 0.5, "stopPct": 50, "stopStock": 100.0, "trailStop": None,
                      "targetHit": False, "stopHit": None}
    quotes.bid = 2.00
    tick(eng, clock)
    levels = leg_of(eng)["levels"]
    assert (levels["targetHit"], levels["trailStop"]) == (True, 1.0)


def test_a_stop_loss_ends_as_stop_loss_with_its_reason(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid, quotes.stock = 1.20, 99.0
    tick(eng, clock)
    assert leg_of(eng)["levels"]["stopHit"] == "stock"
    fake.fill(MARGIN_ID, "SELL", 3, 1.20)
    tick(eng, clock)
    row = ended(eng)
    assert row["outcome"] == {"key": "stop", "label": "Stop loss", "detail": "Stock stop 100.00 reached"}
    assert row["levels"]["stopHit"] == "stock"


def test_an_option_stop_says_so(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 0.45
    tick(eng, clock)
    tick(eng, clock)
    fake.fill(MARGIN_ID, "SELL", 3, 0.45)
    tick(eng, clock)
    assert ended(eng)["outcome"] == {"key": "stop", "label": "Stop loss",
                                     "detail": "Option stop: the bid fell to half the $1.00 paid ($0.50)"}


def test_a_target_hit_then_trailed_ends_as_target_hit(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 2.00
    tick(eng, clock)
    fake.fill(MARGIN_ID, "SELL", 2, 2.00)
    tick(eng, clock)
    quotes.bid = 1.00                                    # at the trail stop (best bid 2.00 less 1.00 paid)
    tick(eng, clock)
    tick(eng, clock)
    fake.fill(MARGIN_ID, "SELL", 1, 1.00)
    tick(eng, clock)
    assert ended(eng)["outcome"] == {"key": "target", "label": "Target hit",
                                     "detail": "+100% target $2.00 hit; the rest sold on the trailing stop"}


def test_stopped_by_him_near_what_he_paid_is_break_even(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 1.01
    eng.stop_entry("e1")
    tick(eng, clock)
    fake.fill(MARGIN_ID, "SELL", 3, 1.01)
    tick(eng, clock)
    assert ended(eng)["outcome"] == {"key": "be", "label": "Break-even", "detail": "Closed within 1% of the $300.00 paid"}


def test_stopped_by_him_away_from_what_he_paid_says_stopped_by_you(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 1.40
    eng.stop_entry("e1")
    tick(eng, clock)
    fake.fill(MARGIN_ID, "SELL", 3, 1.40)
    tick(eng, clock)
    assert ended(eng)["outcome"] == {"key": "you", "label": "Stopped by you", "detail": "Stop pressed in the app"}


def test_a_buy_that_never_filled_is_cancelled(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)
    eng.work()
    eng.stop_entry("e1")
    tick(eng, clock)
    tick(eng, clock)
    row = ended(eng)
    assert row["status"] == "cancelled"
    assert row["outcome"] == {"key": "cancelled", "label": "Cancelled", "detail": "Stopped in the app"}


def test_an_old_leg_with_no_exit_list_reads_its_events():
    leg = {"status": "closed", "filled": 3, "paid": 1.0, "pl": -150.0, "closeReason": "Exit rule", "stopStock": 100.0,
           "exit": wp.runner_exit.new_state(),
           "events": [{"text": "Bought 3 at $1.00."}, {"text": "Option stop: the bid $0.50 is down 50% from ..."}]}
    assert wp.leg_outcome(leg)["key"] == "stop"
    assert wp.leg_outcome({**leg, "status": "open"}) is None


def test_journal_trades_say_how_the_app_trade_ended_or_that_he_made_it():
    legs = [{"entryId": "e1", "account": "margin", "status": "closed", "filled": 3, "paid": 1.0, "pl": -150.0,
             "closeReason": "Exit rule", "stopStock": 100.0, "exits": ["option-stop"], "exit": {"phase": "before"},
             "buy": {"id": "b1"}, "sells": [{"id": "s1"}], "events": []}]
    trades = [{"contract": "X", "orderIds": ["b1", "s1"]}, {"contract": "Y", "orderIds": ["h1", "h2"]}]
    out = wp.tag_outcomes(trades, legs, "margin")
    assert out[0]["outcome"]["key"] == "stop" and out[0]["entryId"] == "e1"
    assert out[1]["outcome"] is None


def test_journal_trades_carry_the_app_trades_target_and_stop():
    # 2026-12-07 his "When I click on this tickers it should show me ... target and stop loss": each journal trade the
    # app made carries the levels it traded with; his own Webull trade has none.
    legs = [{"entryId": "e1", "account": "margin", "status": "closed", "filled": 3, "paid": 1.0, "pl": 90.0,
             "closeReason": "Exit rule", "stopStock": 100.0, "targetStock": 120.0, "exits": ["target"],
             "exit": {"phase": "before"}, "buy": {"id": "b1"}, "sells": [{"id": "s1"}], "events": []}]
    trades = [{"contract": "X", "orderIds": ["b1", "s1"]}, {"contract": "Y", "orderIds": ["h1"]}]
    out = wp.tag_outcomes(trades, legs, "margin")
    assert out[0]["levels"]["target"] == 2.0 and out[0]["levels"]["optionStop"] == 0.5
    assert out[0]["levels"]["stopStock"] == 100.0 and out[0]["levels"]["targetStock"] == 120.0
    assert out[0]["levels"]["targetStockHit"] is True
    assert out[1]["levels"] is None and out[1]["entryId"] is None


def test_journal_open_positions_are_tied_to_the_app_trade_too():
    legs = [{"entryId": "e9", "account": "margin", "status": "open", "filled": 2, "paid": 1.5, "stopStock": 50.0,
             "exits": [], "exit": {"phase": "before"}, "buy": {"id": "b9"}, "sells": [], "events": []}]
    out = wp.tag_outcomes([{"contract": "Z", "orderIds": ["b9"]}], legs, "margin")
    assert out[0]["entryId"] == "e9" and out[0]["outcome"]["key"] == "open"
    assert out[0]["levels"]["target"] == 3.0 and out[0]["levels"]["stopStock"] == 50.0


def test_one_contract_at_double_moves_its_stop_to_30_pct_profit_in_webull(tmp_path):
    # 2026-12-03 his "For 1 cons it reach 100% move SL to 30% profit then use trailing stop to 50%".
    eng, fake, clock, quotes, alerts = bought(tmp_path, n=1)
    quotes.bid = 2.00
    tick(eng, clock)
    assert fake.placed(MARGIN_ID, "SELL") == []
    assert leg_of(eng)["levels"]["trailStop"] == 1.30 and leg_of(eng)["levels"]["targetHit"] is True
    quotes.bid = 1.30
    tick(eng, clock)
    tick(eng, clock)
    assert [(o["quantity"], o["limit_price"]) for o in fake.placed(MARGIN_ID, "SELL")] == [("1", "1.30")]



# ---- 2026-12-06 OI stop: the chart's stop loss (stopLossPct) moves Webull practice's option stop too ----

def test_a_leg_with_the_charts_60_percent_stop_sells_at_60_not_half(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path, "margin")
    eng.open_trade({**SPEC, "stopStock": None, "stopLossPct": 60})
    eng.work()
    fake.fill(MARGIN_ID, "BUY", 3, 1.00)
    tick(eng, clock)
    assert leg_of(eng)["levels"]["optionStop"] == 0.40
    assert leg_of(eng)["levels"]["stopPct"] == 60
    quotes.bid = 0.45                                       # under half: the old stop sold here
    tick(eng, clock)
    tick(eng, clock)
    assert not any("Option stop" in t for t in texts(leg_of(eng)))
    quotes.bid = 0.40
    tick(eng, clock)
    tick(eng, clock)
    assert "Option stop: the bid $0.40 is down 60% from the $1.00 paid (the stop is 60%), selling 3 at $0.40." in texts(leg_of(eng))
    fake.fill(MARGIN_ID, "SELL", 3, 0.40)
    tick(eng, clock)
    assert ended(eng)["outcome"]["detail"] == "Option stop: the bid fell 60% under the $1.00 paid ($0.40)"


def test_a_bad_stop_loss_is_refused_before_anything_goes_to_webull(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path, "margin")
    out = eng.open_trade({**SPEC, "stopLossPct": 90})
    assert out["error"] == "The stop loss must be a whole percent from 50 to 75."


# ---- 2026-12-06 drag the chart's Stop line: the Webull practice legs of that Entry take the moved stop ----
# The stop lives in the app (no stop order at Webull), so moving it changes the leg and sends nothing.

def test_move_stop_moves_both_legs_of_that_entry_and_their_option_stop(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path, "both")
    eng.open_trade(dict(SPEC, entryId="e2"))
    eng.open_trade(SPEC)
    eng.work()
    fake.fill(MARGIN_ID, "BUY", 3, 1.00)                       # e1's Margin filled at $1.00, Cash still buying at $1.05
    tick(eng, clock)
    calls = len(fake.calls)
    assert eng.move_stop("e1", 102.456, 0.40) == 2
    margin, cash, other = leg_of(eng, "margin"), leg_of(eng, "cash"), leg_of(eng, "margin", "e2")
    assert (margin["stopStock"], margin["stopLossPct"]) == (102.46, 60)          # 1 - 0.40 / 1.00 paid
    assert (cash["stopStock"], cash["stopLossPct"]) == (102.46, 62)              # 1 - 0.40 / 1.05 limit = 61.9%
    assert margin["levels"]["optionStop"] == 0.40 and margin["levels"]["stopStock"] == 102.46
    assert texts(margin)[-1] == "Stop moved to 102.46 in the app." and texts(cash)[-1] == "Stop moved to 102.46 in the app."
    assert other["stopStock"] == 100.0 and "Stop moved" not in " ".join(texts(other))      # only that entry
    assert len(fake.calls) == calls                            # nothing went to Webull
    assert eng.move_stop("e1", 102.0, None) == 2
    assert (leg_of(eng, "margin")["stopStock"], leg_of(eng, "margin")["stopLossPct"]) == (102.0, 60)   # no value: kept
    assert eng.move_stop("nope", 102.0, 0.40) == 0
    again = wp.WebullPaper(tmp_path, client=fake, quotes_fetch=quotes, clock=clock)      # saved: a restart keeps it
    assert leg_of(again, "cash")["stopStock"] == 102.0 and leg_of(again, "cash")["stopLossPct"] == 62


def test_the_moved_stop_is_the_one_that_sells(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)        # stock stop 100.00, stock at 105
    quotes.bid = 1.20
    eng.move_stop("e1", 104.0, None)
    quotes.stock = 104.0
    tick(eng, clock)
    assert "Stock stop: Call stop 104.00 reached with the stock at 104.00, selling 3 at $1.20." in texts(leg_of(eng))


def test_move_stop_never_raises_a_legs_option_stop_to_its_bid_or_over_it(tmp_path):
    """Review 2026-12-06: a move never sells. Paid $2.00 with a 75% stop ($0.50), bid $0.85: a 50% stop ($1.00) would
    sell on the next checks, so the leg keeps its option stop and only the stock stop moves."""
    eng, fake, clock, quotes, alerts = make(tmp_path, "margin")
    eng.open_trade({**SPEC, "price": 2.00, "stopLossPct": 75})
    eng.work()
    fake.fill(MARGIN_ID, "BUY", 3, 2.00)
    tick(eng, clock)
    quotes.bid = 0.85
    tick(eng, clock)
    assert leg_of(eng)["levels"]["optionStop"] == 0.50
    assert eng.move_stop("e1", 102.0, 1.00) == 1                   # 1 - 1.00 / 2.00 = 50%
    leg = leg_of(eng)
    assert leg["stopStock"] == 102.0 and leg["stopLossPct"] == 75 and leg["levels"]["optionStop"] == 0.50
    assert "Option stop kept at $0.50: the bid $0.85 is already under the new one." in texts(leg)
    for _ in range(3):
        tick(eng, clock)
    leg = leg_of(eng)
    assert not any("Option stop:" in t for t in texts(leg)) and leg["status"] not in ("closed", "selling")
    assert not [c for c in fake.calls if c[0] == "place" and c[2]["side"] == "SELL"]


def test_move_stop_moves_a_legs_option_stop_when_the_bid_is_well_over_it(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path, "margin")
    eng.open_trade({**SPEC, "price": 2.00, "stopLossPct": 75})
    eng.work()
    fake.fill(MARGIN_ID, "BUY", 3, 2.00)
    quotes.bid = 1.90
    tick(eng, clock)
    assert eng.move_stop("e1", 102.0, 1.00) == 1
    leg = leg_of(eng)
    assert leg["stopLossPct"] == 50 and leg["levels"]["optionStop"] == 1.00
    assert not any("Option stop kept" in t for t in texts(leg))


def test_move_stop_skips_legs_that_are_selling_finished_or_trailing(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    eng.stop_entry("e1")                                       # Stop pressed: it is selling
    assert eng.move_stop("e1", 104.0, 0.40) == 0 and leg_of(eng)["stopStock"] == 100.0
    eng2, fake2, clock2, quotes2, _ = bought(Path(tmp_path) / "runner", n=1)
    quotes2.bid = 2.00                                         # +100%: the trail is in charge
    tick(eng2, clock2)
    assert eng2.entry_state("e1")["phase"] == "runner"
    assert eng2.move_stop("e1", 104.0, None) == 0 and leg_of(eng2)["stopStock"] == 100.0
    eng3, fake3, clock3, quotes3, _ = make(Path(tmp_path) / "cancelled")
    eng3.open_trade(SPEC)
    eng3.stop_entry("e1")
    eng3.work()
    tick(eng3, clock3)
    assert eng3.move_stop("e1", 104.0, None) == 0
    assert eng.entry_state("e1")["phase"] == "before"


# ---- 2026-12-07: a new chart Entry replaces a pending one ("I want to trade even it's pending") ----------------------
REPLACED = "Replaced by your new Entry at $2.75."


def test_replace_entry_with_the_buy_at_webull_only_cancels_it_and_says_wait(tmp_path):
    # Review 2026-12-07: a buy at Webull can fill before the app reads it, so the new Entry must wait for Webull.
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)
    eng.work()                                              # the buy is at Webull, nothing filled
    buy_id = fake.placed(MARGIN_ID, "BUY")[0]["client_order_id"]
    assert eng.replace_entry("e1", REPLACED) == wp.REPLACE_CANCELLING
    assert eng.replace_entry("e1", REPLACED) == wp.REPLACE_CANCELLING      # asked twice: said once
    assert [t for t in texts(leg_of(eng)) if t.startswith("Cancelling this buy at Webull")] != []
    assert leg_of(eng)["stopAsked"] is False and leg_of(eng)["sellAll"] is False
    tick(eng, clock)
    tick(eng, clock)
    leg = leg_of(eng)
    assert ("cancel", MARGIN_ID, buy_id) in fake.calls and fake.placed(MARGIN_ID, "SELL") == []
    assert (leg["status"], leg["closeReason"]) == ("cancelled", "Replaced by your new Entry at $2.75")
    assert wp.leg_outcome(leg)["detail"] == "Replaced by your new Entry at $2.75"
    assert eng.replace_entry("e1", REPLACED) == wp.REPLACE_DONE            # settled with nothing bought: go


def test_a_fill_webull_made_before_the_app_read_it_is_kept_not_sold_and_replace_is_then_refused(tmp_path):
    # Review 2026-12-07 (META 1.96): Webull filled the pending buy, the app has not read it yet, he taps Entry.
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)
    eng.work()
    fake.fill(MARGIN_ID, "BUY", 3, 1.00)                    # at Webull; the app still shows filled 0
    assert leg_of(eng)["filled"] == 0
    assert eng.replace_entry("e1", REPLACED) == wp.REPLACE_CANCELLING     # never "replaced" while it is at Webull
    tick(eng, clock)
    tick(eng, clock)
    leg = leg_of(eng)
    assert leg["filled"] == 3 and leg["keep"] == 3 and leg["sellAll"] is False and leg["status"] == "open"
    assert fake.placed(MARGIN_ID, "SELL") == []             # the late fill is kept, never dumped at market
    assert eng.replace_entry("e1", REPLACED) == wp.REPLACE_HELD
    assert eng.entry_state("e1")["filled"] == 3


def test_replace_entry_before_the_buy_is_sent_sends_nothing(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)
    assert eng.replace_entry("e1", REPLACED) == wp.REPLACE_DONE
    leg = leg_of(eng)
    assert (leg["status"], leg["closeReason"]) == ("cancelled", "Replaced by your new Entry at $2.75")
    assert REPLACED in texts(leg)
    eng.work()
    tick(eng, clock)
    assert "place" not in fake.kinds() and leg_of(eng)["status"] == "cancelled"


def test_a_buy_the_pass_is_about_to_send_is_not_sent_once_replaced(tmp_path):
    # Review 2026-12-07: replace lands while a pass already holds this leg as busy, before its send.
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)
    attach, seen = eng._attach, []

    def attach_then_replace(leg, ids, now):
        attach(leg, ids, now)
        seen.append(eng.replace_entry("e1", REPLACED))
    eng._attach = attach_then_replace
    eng.work()
    tick(eng, clock)
    assert seen[0] == wp.REPLACE_DONE and "place" not in fake.kinds()
    assert leg_of(eng)["status"] == "cancelled"


def test_replace_entry_is_refused_once_a_leg_bought_and_changes_nothing(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path, n=1)        # 1 of 3 filled: a trade, not a pending buy
    before = leg_of(eng)
    assert eng.replace_entry("e1", REPLACED) == wp.REPLACE_HELD
    leg = leg_of(eng)
    assert leg["stopAsked"] is False and not leg.get("replaced") and leg["events"] == before["events"]
    tick(eng, clock)
    assert fake.cancels() == [] and leg_of(eng)["status"] != "cancelled"


def test_replace_entry_with_both_accounts_refuses_when_either_bought(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path, mode="both")
    eng.open_trade(SPEC)
    eng.work()
    fake.fill(CASH_ID, "BUY", 1, 1.00)
    tick(eng, clock)
    assert eng.replace_entry("e1", REPLACED) == wp.REPLACE_HELD
    assert all(not l["stopAsked"] and not l.get("replaced") for l in eng.view()["legs"])


def test_replace_entry_touches_only_that_entry_and_an_unknown_one_is_fine(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)
    eng.open_trade(dict(SPEC, entryId="e2"))
    assert eng.replace_entry("e1", REPLACED) == wp.REPLACE_DONE
    assert leg_of(eng, entry="e1")["status"] == "cancelled" and leg_of(eng, entry="e2")["status"] == "buying"
    assert eng.replace_entry("nope", REPLACED) == wp.REPLACE_DONE and eng.replace_entry("", REPLACED) == wp.REPLACE_DONE


# ---- 2026-12-07 drag a chart target ("Also sell at my target"): the Webull practice legs of that Entry sell all ----
# they hold once the stock reaches his target. The target lives in the app (no order at Webull), so moving it sends
# nothing; only the exit rule's next check on a fresh stock price sells.

def test_open_trade_takes_his_target_and_refuses_a_bad_one(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path, "margin")
    eng.open_trade({**SPEC, "targetStock": 106.456})
    assert leg_of(eng)["targetStock"] == 106.46
    eng.open_trade(dict(SPEC, entryId="e2"))
    assert leg_of(eng, entry="e2").get("targetStock") is None          # none: the +100% rule only, as before
    out = eng.open_trade({**SPEC, "entryId": "e3", "targetStock": "x"})
    assert out["error"] == "The target is not a price."
    assert not [l for l in eng.view()["legs"] if l["entryId"] == "e3"]


def test_move_target_moves_every_live_leg_of_that_entry_and_sends_nothing(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path, "both")
    eng.open_trade(dict(SPEC, entryId="e2"))
    eng.open_trade(SPEC)
    eng.work()
    fake.fill(MARGIN_ID, "BUY", 3, 1.00)
    tick(eng, clock)
    calls = len(fake.calls)
    assert eng.move_target("e1", 106.456) == 2
    margin, cash, other = leg_of(eng, "margin"), leg_of(eng, "cash"), leg_of(eng, "margin", "e2")
    assert margin["targetStock"] == 106.46 and cash["targetStock"] == 106.46
    assert texts(margin)[-1] == "Target moved to 106.46 in the app." and texts(cash)[-1] == texts(margin)[-1]
    assert other.get("targetStock") is None and "Target moved" not in " ".join(texts(other))
    assert eng.move_target("e1", None) == 2
    assert leg_of(eng, "margin").get("targetStock") is None
    assert texts(leg_of(eng, "cash"))[-1] == "Target removed in the app."
    assert eng.move_target("e1", 107.0) == 2
    assert eng.move_target("nope", 107.0) == 0 and eng.move_target("e1", "x") == 0 and eng.move_target("e1", 0) == 0
    assert len(fake.calls) == calls                            # nothing went to Webull
    again = wp.WebullPaper(tmp_path, client=fake, quotes_fetch=quotes, clock=clock)      # saved: a restart keeps it
    assert leg_of(again, "cash")["targetStock"] == 107.0


def test_the_moved_target_sells_all_the_leg_holds(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)        # stock at 105, 3 held at $1.00
    quotes.bid = 1.40
    assert eng.move_target("e1", 106.0) == 1
    tick(eng, clock)
    assert not [c for c in fake.calls if c[0] == "place" and c[2]["side"] == "SELL"]      # a move never sells
    quotes.stock = 106.2
    tick(eng, clock)
    leg = leg_of(eng)
    assert "Your target: Call target 106.00 reached with the stock at 106.20, selling 3 at $1.40." in texts(leg)
    sells = [c[2] for c in fake.calls if c[0] == "place" and c[2]["side"] == "SELL"]
    assert len(sells) == 1 and sells[0]["quantity"] == "3"
    fake.fill(MARGIN_ID, "SELL", 3, 1.40)
    tick(eng, clock)
    assert ended(eng)["outcome"] == {"key": "target", "label": "Target hit", "detail": "your target 106.00 hit"}
    assert eng.move_target("e1", 107.0) == 0                   # finished: nothing to move


def test_move_target_in_the_runner_phase_sells_the_rest_there_and_says_so(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    quotes.bid = 2.00
    tick(eng, clock)
    fake.fill(MARGIN_ID, "SELL", 2, 2.00)
    tick(eng, clock)
    assert eng.entry_state("e1")["phase"] == "runner"
    assert eng.move_target("e1", 106.0) == 1                   # allowed in the trail: the rest sells at it
    quotes.stock, quotes.bid = 106.0, 2.10
    tick(eng, clock)
    assert "Your target: Call target 106.00 reached with the stock at 106.00, selling 1 at $2.10." in texts(leg_of(eng))
    fake.fill(MARGIN_ID, "SELL", 1, 2.10)
    tick(eng, clock)
    assert ended(eng)["outcome"] == {"key": "target", "label": "Target hit",
                                     "detail": "+100% target $2.00 hit; the rest sold at your target 106.00"}


def test_move_target_skips_legs_that_are_selling_or_already_sold_out(tmp_path):
    eng, fake, clock, quotes, alerts = bought(tmp_path)
    eng.stop_entry("e1")                                       # Stop pressed: it is selling
    assert eng.move_target("e1", 106.0) == 0 and leg_of(eng).get("targetStock") is None
    eng2, fake2, clock2, quotes2, _ = bought(Path(tmp_path) / "stopped")
    quotes2.bid, quotes2.stock = 0.90, 99.0                    # the stock stop decided the sale
    tick(eng2, clock2)
    assert any(t.startswith("Stock stop:") for t in texts(leg_of(eng2)))
    assert eng2.move_target("e1", 106.0) == 0


# ---- review 2026-12-07: a leg that fills with the stock already past his target never sells at once ----
# The target is judged once, on the first fresh stock price after the fill: past it, it is taken away with a note (the
# +100% rule only); short of it, the stock reaching it later sells all, as before.

def test_a_leg_that_fills_with_the_stock_past_his_target_drops_it_and_sells_nothing(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path, "margin")
    eng.open_trade({**SPEC, "targetStock": 104.5})             # NVDA at 105.00 by the time Webull fills
    eng.work()
    fake.fill(MARGIN_ID, "BUY", 3, 1.00)
    quotes.bid = 1.10
    tick(eng, clock)
    tick(eng, clock)
    leg = leg_of(eng)
    assert leg["targetStock"] is None and leg["held"] == 3
    assert ("Your target 104.50 taken away: NVDA was already at 105.00 when the buy filled, past it. The +100% rule "
            "only; drag a new target to set one.") in texts(leg)
    assert not [c for c in fake.calls if c[0] == "place" and c[2]["side"] == "SELL"]
    assert "targetStock" not in leg["levels"]
    assert eng.entry_state("e1")["targetStock"] is None       # the Ticker trader's copy follows it


def test_a_leg_with_no_fresh_stock_at_the_fill_judges_his_target_on_the_first_fresh_price(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path, "margin")
    eng.open_trade({**SPEC, "targetStock": 106.0})
    eng.work()
    fake.fill(MARGIN_ID, "BUY", 3, 1.00)
    quotes.bid, quotes.stale = 1.10, True
    tick(eng, clock)
    quotes.stale, quotes.stock = False, 106.5                  # first fresh price: already past 106.00
    tick(eng, clock)
    leg = leg_of(eng)
    assert leg["targetStock"] is None
    assert not [c for c in fake.calls if c[0] == "place" and c[2]["side"] == "SELL"]


def test_a_target_the_stock_was_short_of_at_the_fill_sells_all_when_reached_and_the_journal_marks_it(tmp_path):
    eng, fake, clock, quotes, alerts = make(tmp_path, "margin")
    eng.open_trade({**SPEC, "targetStock": 106.0})
    eng.work()
    fake.fill(MARGIN_ID, "BUY", 3, 1.00)
    quotes.bid = 1.10
    tick(eng, clock)
    levels = leg_of(eng)["levels"]
    assert (levels["targetStock"], levels["targetStockHit"], levels["targetHit"]) == (106.0, False, False)
    quotes.stock, quotes.bid = 106.0, 1.60
    tick(eng, clock)
    assert "Your target: Call target 106.00 reached with the stock at 106.00, selling 3 at $1.60." in texts(leg_of(eng))
    fake.fill(MARGIN_ID, "SELL", 3, 1.60)
    tick(eng, clock)
    row = ended(eng)
    assert row["outcome"] == {"key": "target", "label": "Target hit", "detail": "your target 106.00 hit"}
    # the journal row agrees with itself: his own target marked hit; the +100% option target was not reached
    assert (row["levels"]["targetStock"], row["levels"]["targetStockHit"], row["levels"]["targetHit"]) == (
        106.0, True, False)


# ==== 2026-12-07 every chart Entry is its own order: independent legs on one contract ===============
# Several legs can now share Webull's one netted position. Rule: one fixed order (oldest leg first), and no
# inference while another leg of the same contract is unsettled (its fill moved this pass, or its buy is
# at Webull and was not read on this pass).

def held_legs(tmp_path, first=3, second=3):
    """e1 then e2 on the same contract in Margin, both bought (e1 at 1.00, e2 at 1.20); Webull shows both."""
    eng, fake, clock, quotes, alerts, (e1, e2) = two_legs(tmp_path)
    fake.fill_id(MARGIN_ID, e1, first, 1.00)
    fake.fill_id(MARGIN_ID, e2, second, 1.20)
    tick(eng, clock)
    return eng, fake, clock, quotes, alerts, (e1, e2)


def unread(fake, oid, error):
    """Webull's detail for this one order does not answer while error[0] is set."""
    real = fake.detail

    def detail(aid, order_id):
        if order_id == oid and error[0] is not None:
            fake.calls.append(("detail", aid, order_id))
            raise error[0]
        return real(aid, order_id)
    fake.detail = detail


def test_two_legs_same_contract_fill_lag_is_not_a_close(tmp_path):
    """e2 holds 3; e1's buy then fills one at a time over 16 s while Webull's position still shows only e2's 3.
    Oldest first gives e1 its share, so e2 looked short on every read and was "Closed in Webull"."""
    eng, fake, clock, quotes, alerts, (e1, e2) = two_legs(tmp_path)
    fake.fill_id(MARGIN_ID, e2, 3, 1.20)
    tick(eng, clock)
    fake.lag(MARGIN_ID, 3)
    for seconds in (3, 3, 10):
        fake.fill_id(MARGIN_ID, e1, 1, 1.00)
        tick(eng, clock, seconds)
    fake.pos_doc.clear()                              # Webull catches up: 6
    for seconds in (3, 10, 10):
        tick(eng, clock, seconds)
    one, two = leg_of(eng, entry="e1"), leg_of(eng, entry="e2")
    assert (one["held"], two["held"]) == (3, 3) and (one["outside"], two["outside"]) == (0, 0)
    assert not [t for t in texts(one) + texts(two) if t.startswith("Closed in Webull")]


def test_a_long_lag_with_no_fill_moving_is_still_a_close_with_two_legs(tmp_path):
    """The hold is only while a leg's fill moves or is unread: a real shortfall still closes (newest leg)."""
    eng, fake, clock, quotes, alerts, ids = held_legs(tmp_path)
    fake.lag(MARGIN_ID, 4)
    confirm(eng, clock)
    one, two = leg_of(eng, entry="e1"), leg_of(eng, entry="e2")
    assert (one["held"], two["held"]) == (3, 1) and two["outside"] == 2


def test_his_close_hidden_by_a_newer_fill_is_still_found_on_the_newest_leg(tmp_path):
    """Review 2026-12-07: e1 holds 3 and he sells them in Webull (count 0). Within the 2 reads / 10 s, e2's buy fills
    3, so the group is held and Webull then shows 3. Oldest first, e2's share is 0 and it never got posSeen: no leg
    was ever short, both rows showed 3 while Webull held 3. Once e2's fill has stood POS_LAG_SECONDS next to a seen
    leg, it counts as seen: the shortfall lands on e2 (newest first), proven by his order."""
    eng, fake, clock, quotes, alerts, (e1, e2) = two_legs(tmp_path)
    fake.fill_id(MARGIN_ID, e1, 3, 1.00)
    tick(eng, clock)
    tick(eng, clock)
    assert leg_of(eng, entry="e1")["posSeen"] is True
    fake.pos[MARGIN_ID][SYM] = 0                      # he sold e1's 3 in the Webull app
    his_sell(fake, 3, price=1.50)
    tick(eng, clock)                                  # one short read
    fake.fill_id(MARGIN_ID, e2, 3, 1.10)              # e2 fills: Webull holds 3
    tick(eng, clock)
    for seconds in (3, 10, 10, 30, 30, 10):
        tick(eng, clock, seconds)
    one, two = leg_of(eng, entry="e1"), leg_of(eng, entry="e2")
    assert (one["held"], two["held"]) == (3, 0) and two["outside"] == 3
    assert "Closed in Webull: 3 at $1.50." in texts(two) and not [t for t in texts(one) if "Closed" in t]


def test_a_newer_legs_fill_lag_under_pos_lag_seconds_is_not_a_close(tmp_path):
    """Review 2026-12-07: e1 holds 3 (seen). e2 fills 3 while Webull still shows only e1's 3 for 40 s: e2 is not
    counted as seen before POS_LAG_SECONDS, so no "Closed in Webull"."""
    eng, fake, clock, quotes, alerts, (e1, e2) = two_legs(tmp_path)
    fake.fill_id(MARGIN_ID, e1, 3, 1.00)
    tick(eng, clock)
    tick(eng, clock)
    fake.lag(MARGIN_ID, 3)
    fake.fill_id(MARGIN_ID, e2, 3, 1.10)
    for seconds in (3, 10, 10, 10, 7):
        tick(eng, clock, seconds)
    fake.pos_doc.clear()                              # Webull catches up: 6
    for seconds in (3, 10, 10):
        tick(eng, clock, seconds)
    one, two = leg_of(eng, entry="e1"), leg_of(eng, entry="e2")
    assert (one["held"], two["held"]) == (3, 3) and (one["outside"], two["outside"]) == (0, 0)
    assert not [t for t in texts(one) + texts(two) if t.startswith("Closed in Webull")]


def test_outside_close_takes_newest_leg_first(tmp_path):
    """He sold 4 of the 6 in Webull, one order of his for 2 seen: that proof goes to the newest leg first."""
    eng, fake, clock, quotes, alerts, ids = held_legs(tmp_path)
    his_sell(fake, 2, price=1.50)
    fake.lag(MARGIN_ID, 2)
    confirm(eng, clock)
    one, two = leg_of(eng, entry="e1"), leg_of(eng, entry="e2")
    assert (one["held"], two["held"]) == (2, 0)
    assert two["outsideCloses"][0] == {**two["outsideCloses"][0], "n": 2, "evidence": True,
                                       "orders": [{"id": "his-1", "qty": 2, "price": 1.5}]}
    assert [c["evidence"] for c in two["outsideCloses"]] == [True, False]
    assert [c["evidence"] for c in one["outsideCloses"]] == [False]
    assert "Closed in Webull: 3 at $1.50." in texts(two) and "Closed in Webull: 1." in texts(one)


def test_unread_new_fill_does_not_undo_inferred_close(tmp_path):
    """e1 had 2 closed in Webull (inferred). e2's buy then fills 2 at Webull, but its order cannot be read:
    Webull's 3 are not e1's 2 coming back."""
    eng, fake, clock, quotes, alerts, (e1, e2) = two_legs(tmp_path)
    fake.fill_id(MARGIN_ID, e1, 3, 1.00)
    tick(eng, clock)
    fake.lag(MARGIN_ID, 1)
    confirm(eng, clock)
    assert leg_of(eng, entry="e1")["held"] == 1
    error = [wp.WebullError(0, "SDK.HttpError", "timed out")]
    unread(fake, e2, error)
    fake.pos_doc.clear()
    fake.pos[MARGIN_ID][SYM] = 1
    fake.fill_id(MARGIN_ID, e2, 2, 1.10)              # Webull now holds 3: e1's 1 + e2's 2 (not read yet)
    for seconds in (3, 10, 10):
        tick(eng, clock, seconds)
    one = leg_of(eng, entry="e1")
    assert one["held"] == 1 and not [t for t in texts(one) if t.startswith("Webull shows them again")]
    error[0] = None                                   # e2's order reads again
    for seconds in (3, 10, 10):
        tick(eng, clock, seconds)
    one, two = leg_of(eng, entry="e1"), leg_of(eng, entry="e2")
    assert (one["held"], two["held"]) == (1, 2) and two["outside"] == 0
    assert not [t for t in texts(one) + texts(two) if t.startswith("Webull shows them again")]
    assert texts(one).count("Closed in Webull: 2.") == 1 and not [t for t in texts(two) if "Closed" in t]


def test_cross_check_waits_while_other_leg_unsettled(tmp_path):
    """e1's buy from yesterday never reached Webull. Today e2 buys 3 and Webull holds them before e2's order
    is read: e1 must not claim e2's 3. Once e2 is read, e1 is dropped as never sent."""
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.open_trade(SPEC)

    def lost(aid, order):
        fake.calls.append(("place", aid, order))
        raise wp.WebullError(0, "SDK.HttpError", "timed out")     # never reached Webull
    real, fake.place = fake.place, lost
    eng.work()
    fake.place = real
    clock.now = datetime(2026, 12, 2, 10, 0, tzinfo=ET)
    e1 = wp.client_order_id("e1", "margin", "BUY", 1)
    error = [wp.WebullError(0, "SDK.HttpError", "timed out")]
    unread(fake, e1, error)
    eng.open_trade(dict(SPEC, entryId="e2"))
    eng.work()                                        # e1 not read (wait); e2's buy goes out
    e2 = wp.client_order_id("e2", "margin", "BUY", 1)
    fake.fill_id(MARGIN_ID, e2, 3, 1.00)
    error[0] = wp.WebullError(404, "NOT_FOUND", "order not found")
    tick(eng, clock)
    one, two = leg_of(eng, entry="e1"), leg_of(eng, entry="e2")
    assert one["held"] == 0 and one["buy"]["status"] == "SENDING" and two["held"] == 3
    assert not [t for t in texts(one) if "it holds" in t]
    tick(eng, clock)
    one, two = leg_of(eng, entry="e1"), leg_of(eng, entry="e2")
    assert (one["status"], one["closeReason"], one["held"]) == ("cancelled", "Not sent: day ended", 0)
    assert two["held"] == 3 and len(fake.placed(MARGIN_ID, "BUY")) == 2


def test_sale_cap_not_held_back_by_holding_leg(tmp_path):
    """Webull shows 4 of the 6 (he sold 2, not yet confirmed). Stop on e2: e2 sells its 3, not the 1 that
    oldest-first sharing would leave it; e1 only holds and sells nothing."""
    eng, fake, clock, quotes, alerts, ids = held_legs(tmp_path)
    fake.lag(MARGIN_ID, 4)
    quotes.bid = 1.30
    eng.stop_entry("e2")
    tick(eng, clock)
    assert [(o["quantity"], o["client_order_id"]) for o in fake.placed(MARGIN_ID, "SELL")] == [
        ("3", wp.client_order_id("e2", "margin", "SELL", 1))]
    assert leg_of(eng, entry="e2")["heldBack"] is None


def test_two_forced_sales_in_one_pass_never_sell_more_than_webull_holds(tmp_path):
    eng, fake, clock, quotes, alerts, ids = held_legs(tmp_path)
    fake.lag(MARGIN_ID, 4)
    quotes.bid = 1.30
    eng.stop_entry("e1")
    eng.stop_entry("e2")
    tick(eng, clock)
    sells = fake.placed(MARGIN_ID, "SELL")
    assert [o["quantity"] for o in sells] == ["3", "1"] and sum(int(o["quantity"]) for o in sells) == 4
    assert "Not sent: Webull shows 1 of the 3 the app holds. Selling what Webull shows." in texts(
        leg_of(eng, entry="e2"))


def test_no_blended_cost_fallback_with_two_legs(tmp_path):
    eng, fake, clock, quotes, alerts, (e1, e2) = two_legs(tmp_path)
    fake.fill_id(MARGIN_ID, e1, 3, None)
    fake.fill_id(MARGIN_ID, e2, 3, None)
    fake.lag(MARGIN_ID, 6, cost="1.02")
    tick(eng, clock)
    tick(eng, clock)
    for entry in ("e1", "e2"):
        leg = leg_of(eng, entry=entry)
        assert leg["paid"] is None
        assert texts(leg).count("No fill price from Webull yet: P&L waits for it.") == 1
        assert not [t for t in texts(leg) if t.startswith("Using Webull's cost")]


def test_stop_run_slot_one_does_not_stop_slot_two(tmp_path):
    """Ticker trader slots: NVDA-CALL, NVDA-CALL-2. Stop on slot 1 never stops slot 2's entry, and back."""
    eng, fake, clock, quotes, alerts = make(tmp_path)
    for entry in ("NVDA-CALL-1765200000", "NVDA-CALL-2-1765200100", "NVDA-CALL-3-1765200200"):
        eng.open_trade(dict(SPEC, entryId=entry))
    eng.stop_run("NVDA-CALL")
    stopped = {l["entryId"]: l["stopAsked"] for l in eng.view()["legs"]}
    assert stopped == {"NVDA-CALL-1765200000": True, "NVDA-CALL-2-1765200100": False,
                       "NVDA-CALL-3-1765200200": False}
    eng.stop_run("NVDA-CALL-2")
    stopped = {l["entryId"]: l["stopAsked"] for l in eng.view()["legs"]}
    assert stopped == {"NVDA-CALL-1765200000": True, "NVDA-CALL-2-1765200100": True,
                       "NVDA-CALL-3-1765200200": False}


def test_the_journal_books_each_entry_on_its_own(tmp_path):
    """Two entries on one contract: the Bot page journal has one trade per entry, each with its own buy."""
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.view()                                        # the Bot page is open: history is read
    eng.open_trade(SPEC)
    eng.open_trade(dict(SPEC, entryId="e2"))
    eng.work()
    e1, e2 = (o["client_order_id"] for o in fake.placed(MARGIN_ID, "BUY"))
    fake.fill_id(MARGIN_ID, e1, 3, 1.00)
    fake.fill_id(MARGIN_ID, e2, 3, 2.00)
    tick(eng, clock)
    quotes.bid = 2.50
    eng.stop_entry("e2")
    tick(eng, clock)
    fake.fill(MARGIN_ID, "SELL", 3, 2.50)
    tick(eng, clock)
    stamp = str(int(clock.now.timestamp() * 1000))
    fake.order_history = lambda aid, a, b: [{**o, "at": stamp} for (acct, _), o in fake.orders.items()
                                            if acct == aid and o["filled"]]
    eng.view()
    tick(eng, clock)
    j = eng.view()["journal"]["accounts"]["margin"]
    [trade] = j["trades"]
    assert (trade["entryId"], trade["paid"], trade["sold"], trade["pl"]) == ("e2", 2.0, 2.5, 150.0)
    [still] = j["open"]
    assert (still["qty"], still["paid"]) == (3, 1.0)


def test_the_journal_puts_his_outside_sale_on_the_entry_made_last_even_if_it_filled_first(tmp_path):
    """Review 2026-12-07: A is made first and fills after B. His own sale in Webull comes off B in the journal, the
    same leg the engine's newest-first order marks "Closed in Webull" (made order, not fill order)."""
    eng, fake, clock, quotes, alerts = make(tmp_path)
    eng.view()
    eng.open_trade(SPEC)                                          # A: made first
    clock.step(5)
    eng.open_trade(dict(SPEC, entryId="e2", price=1.25))          # B: made 5 s later
    eng.work()
    a_id, b_id = (o["client_order_id"] for o in fake.placed(MARGIN_ID, "BUY"))
    fake.fill_id(MARGIN_ID, b_id, 3, 1.20)                        # B fills first
    tick(eng, clock)
    fake.fill_id(MARGIN_ID, a_id, 3, 1.00)                        # A fills later
    tick(eng, clock)
    assert [l["entryId"] for l in eng._newest_first(eng._same_contract(eng._legs[0]) + [eng._legs[0]])][0] == "e2"
    base = int(clock.now.timestamp() * 1000)
    at = {b_id: base, a_id: base + 60_000}
    his = {**fake.orders[(MARGIN_ID, a_id)], "id": "his-1", "side": "SELL", "price": 1.50, "at": str(base + 120_000)}
    fake.order_history = lambda aid, a, b: ([{**o, "at": str(at[o["id"]])} for (acct, _), o in fake.orders.items()
                                             if acct == aid and o["filled"]] + ([his] if aid == MARGIN_ID else []))
    eng.view()
    tick(eng, clock)
    j = eng.view()["journal"]["accounts"]["margin"]
    [trade] = j["trades"]
    assert (trade["paid"], trade["sold"], trade["orderIds"]) == (1.2, 1.5, [b_id, "his-1"])
    [still] = j["open"]
    assert (still["qty"], still["paid"]) == (3, 1.0)
