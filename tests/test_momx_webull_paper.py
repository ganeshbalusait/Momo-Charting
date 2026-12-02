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
        "value": 5062.66, "cash": 5062.66, "buyingPower": 5062.66, "dayPl": 0.0, "openPl": 0.0}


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
    assert rows[0] == {"symbol": "NVDA261120C00104000", "qty": 2, "cost": 1.1, "value": 260.0, "pl": 40.0}
    assert rows[1]["qty"] == 1 and rows[2]["qty"] == 4
    assert wp.read_positions({"positions": [{"symbol": "X", "quantity": 1}]})[0]["symbol"] == "X"


def test_read_order_flat_row_and_nested_orders_shape():
    nested = {"client_order_id": "abc", "orders": [{
        "symbol": "NVDA", "side": "BUY", "quantity": "3", "limit_price": "1.10", "status": "partial filled",
        "filled_quantity": "1", "filled_price": "1.05", "place_time": "2026-12-01T10:00:00Z",
        "legs": [{"symbol": "NVDA", "option_type": "CALL", "strike_price": "104", "option_expire_date": "2026-11-20"}]}]}
    assert wp.read_order(nested) == {"id": "abc", "symbol": "NVDA261120C00104000", "side": "BUY", "qty": 3,
                                     "limit": 1.1, "status": "PARTIAL_FILLED", "filled": 1, "price": 1.05,
                                     "at": "2026-12-01T10:00:00Z"}
    flat = wp.read_order({"client_order_id": "x", "symbol": "AAPL261120C00200000", "side": "SELL", "qty": 2,
                          "status": "FILLED", "filled_quantity": 2, "filled_price": "0"})
    assert flat["id"] == "x" and flat["symbol"] == "AAPL261120C00200000" and flat["filled"] == 2
    assert flat["price"] is None          # a zero fill price means no fill price yet


def test_normalizers_survive_unknown_shapes():
    for doc in ({}, None, [{"x": 1}], "text", 5, {"orders": "no"}, {"account_currency_assets": "no"}):
        balance = wp.read_balance(doc)
        assert set(balance) == {"value", "cash", "buyingPower", "dayPl", "openPl"}
        assert wp.read_positions(doc) == []
        order = wp.read_order(doc)
        assert set(order) == {"id", "symbol", "side", "qty", "limit", "status", "filled", "price", "at"}
    assert wp.read_balance({}) == {"value": None, "cash": None, "buyingPower": None, "dayPl": None, "openPl": None}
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
        if name.startswith("get_") or name in ("place_order", "cancel_order"):
            return lambda *a, **k: self._do(name, *a, **k)
        raise AttributeError(name)


def test_client_reads_through_the_sdk_and_keeps_the_raw_reply():
    fake = _FakeTrade({
        "get_account_list": [{"account_id": "111", "account_class": "INDIVIDUAL_CASH"},
                             {"account_id": "222", "account_class": "INDIVIDUAL_MARGIN"},
                             {"account_id": "333", "account_class": "OTHER"}],
        "get_account_balance": REAL_MARGIN_BALANCE,
        "get_account_position": [{"symbol": "NVDA261120C00104000", "quantity": "1"}],
        "get_order_open": [{"client_order_id": "o1", "status": "SUBMITTED"}],
        "get_order_history": {"orders": [{"client_order_id": "h1", "status": "FILLED"}]},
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
    history = [c for c in fake.calls if c[0] == "get_order_history"][0]
    assert history[1][0] == "222" and history[2]["start_date"] == "2026-12-01" and history[2]["end_date"] == "2026-12-01"


def test_client_place_and_cancel_go_to_the_fake_only():
    fake = _FakeTrade({"place_order": {"client_order_id": "abc"}, "cancel_order": {"client_order_id": "abc"}})
    client = wp.SandboxClient._from_trade(fake)
    order = wp.option_order(LEG, "BUY", 1, 1.0, "abc")
    assert client.place("222", order) == {"client_order_id": "abc"}
    assert fake.calls[-1] == ("place_order", ("222", [order]), {})
    assert client.cancel("222", "abc") == {"client_order_id": "abc"}
    assert fake.calls[-1] == ("cancel_order", ("222", "abc"), {})


def test_open_orders_pages_through_until_a_short_page():
    pages = {None: [{"client_order_id": f"a{i}"} for i in range(wp.PAGE_SIZE)], f"a{wp.PAGE_SIZE - 1}": [{"client_order_id": "b0"}]}
    fake = _FakeTrade({"get_order_open": lambda aid, page_size=None, last_client_order_id=None: pages[last_client_order_id]})
    rows = wp.SandboxClient._from_trade(fake).open_orders("222")
    assert len(rows) == wp.PAGE_SIZE + 1 and rows[-1]["id"] == "b0"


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
        wp.SandboxClient("k", "s")


def test_the_module_talks_only_to_the_sandbox():
    source = Path(wp.__file__).read_text(encoding="utf-8")
    hosts = re.findall(r"[a-z0-9.-]*webull\.com", source, flags=re.IGNORECASE)
    assert hosts, "the sandbox host should be named in the module"
    assert set(hosts) == {"api.sandbox.webull.com"}
