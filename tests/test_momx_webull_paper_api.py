"""Integration: the chart Entry and Webull practice routes (2026-12-01) through the real api_server
proxy to the real worker handler, the real Ticker trader and the real Webull practice engine.

Quotes and Webull are fakes (FakeWebull has the sandbox client's method names); the state files live
in a scratch folder. The engine is driven with engine.work() here, never by its background thread.
Nothing reaches Webull, Schwab or any quote server. Owner only."""
from __future__ import annotations

from datetime import datetime
from urllib.parse import quote as urlquote

import pytest

import momx_worker
from api_harness import running_api, seed_user
from cf_access_auth import ACCESS_EMAIL_HEADER
from momx import ticker_trader
from momx import webull_paper
from test_momx_ticker_trader import CALL
from test_momx_webull_paper import CASH_ID, MARGIN_ID, FakeWebull
from worker_harness import running_worker

OWNER = "owner-webull-paper@example.com"
VIEWER = "viewer-webull-paper@example.com"
ADMIN = {ACCESS_EMAIL_HEADER: OWNER}
USER = {ACCESS_EMAIL_HEADER: VIEWER}
ROUTE = "/api/momx-scanner/ticker-trader"
INFO = f"{ROUTE}/entry?ticker=NVDA&side=CALL&contract={urlquote(CALL)}"
BODY = {"ticker": "NVDA", "side": "CALL", "contract": CALL, "strike": 104, "expiry": "2026-11-20",
        "price": 1.10, "qty": 3, "stopStock": 95.0}


@pytest.fixture(autouse=True, scope="module")
def _accounts():
    seed_user(OWNER, role="admin")
    seed_user(VIEWER, role="user")


class World:
    """One clock and one quote board shared by the Ticker trader and the Webull practice engine."""

    def __init__(self, tmp_path):
        self.now = datetime(2026, 12, 1, 10, 0, 0, tzinfo=ticker_trader.ET)     # a Tuesday
        self.quotes = {"NVDA": {"last": 100.0}, CALL: {"bid": 1.0, "ask": 1.1}}
        self.stale = False
        self.broken = False
        self.trader = ticker_trader.TickerTrader(tmp_path / "momx_ticker_trader", quotes_fetch=self.fetch,
                                                 chain_fetch=self.no_chain, clock=self.clock,
                                                 follow_fetch=lambda entry_id, account=None:
                                                 self.engine.entry_state(entry_id, account=account))
        self.fake = FakeWebull()
        self.engine = webull_paper.WebullPaper(tmp_path / "momx_webull_paper", client=self.fake,
                                               quotes_fetch=self.fetch, clock=self.clock)

    def clock(self):
        return self.now

    def fetch(self, symbols):
        if self.broken:
            raise TimeoutError("quote server did not answer")
        at = self.now.timestamp() - (900 if self.stale else 1)
        return {"asOf": at, "quotes": {s: {**self.quotes[s], "quoteAt": at} for s in symbols if s in self.quotes}}

    @staticmethod
    def no_chain(symbol):
        raise FileNotFoundError(symbol)

    def work(self, seconds=3):
        self.now = datetime.fromtimestamp(self.now.timestamp() + seconds, ticker_trader.ET)
        self.engine.work()

    def places(self, aid=None):
        return self.fake.placed(aid)


@pytest.fixture
def world(tmp_path, monkeypatch):
    made = World(tmp_path)
    monkeypatch.setattr(ticker_trader, "_TRADERS", [made.trader])
    monkeypatch.setattr(webull_paper, "_ENGINES", [made.engine])
    return made


def test_entry_info_gives_the_live_mid_default_contracts_and_destination(tmp_path, monkeypatch, world):
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            status, info = api.get(INFO, headers=ADMIN)
            world.stale = True
            _, stale = api.get(INFO, headers=ADMIN)
            world.stale, world.broken = False, True
            broken_status, broken = api.get(INFO, headers=ADMIN)
            world.broken = False
            world.trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry="2026-11-20", price=1.1,
                                     qty=3, stop_stock=100)
            _, pending = api.get(INFO, headers=ADMIN)
            bad_status, _ = api.get(f"{ROUTE}/entry?ticker=NV1DA&side=CALL&contract=x", headers=ADMIN)
        # The proxy relays a GET refusal's status; the worker's own answer carries the words.
        bad = worker.get(f"{ROUTE}/entry?ticker=NV1DA&side=CALL&contract=x",
                         headers=worker.as_admin(monkeypatch, email=OWNER))[1]
    assert status == 200 and info["ok"] is True
    assert (info["bid"], info["ask"], info["mid"], info["live"]) == (1.0, 1.1, 1.05, True)
    assert info["quoteAt"] == world.now.timestamp() - 1
    assert info["defaultQty"] == 3 and info["busy"] is False and info["busyText"] == "" and info["windowOpen"] is True
    assert info["mode"] == "margin" and info["destination"] == "Ticker trader + Webull Margin"
    assert stale["live"] is False and stale["mid"] == 1.05          # a stale quote is shown, never called live
    assert broken_status == 200 and broken["live"] is False and broken["mid"] is None and broken["bid"] is None
    assert info["pending"] is None
    # 2026-12-07: a run only waiting for its buy is not busy; the box says a new Entry replaces it.
    assert pending["busy"] is False and pending["busyText"] == ""
    assert pending["pending"] == {"limit": 1.1, "qty": 3, "contract": CALL}
    assert bad_status == 400 and "Type a ticker" in bad["error"]


def test_entry_trade_starts_the_sim_and_sends_one_buy_to_margin(tmp_path, monkeypatch, world):
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            status, out = api.post(ROUTE + "/entry", BODY, headers=ADMIN)
    assert status == 200 and out["ok"] is True
    run = out["run"]
    assert run["id"] == "NVDA-CALL" and run["status"] == "waiting"
    assert run["chart"]["limit"] == 1.1 and run["chart"]["qty"] == 3 and run["chart"]["contract"] == CALL
    assert out["webull"] == {"mode": "margin", "accounts": ["Margin"], "error": None}
    assert "cash" in out["account"]
    assert world.fake.calls == []                                   # the route never touches the network
    world.work()
    buys = world.places()
    assert [o["side"] for o in buys] == ["BUY"] and len(world.places(MARGIN_ID)) == 1
    assert (buys[0]["order_type"], buys[0]["limit_price"], buys[0]["quantity"]) == ("LIMIT", "1.10", "3")
    legs = world.engine.view()["legs"]
    assert [leg["entryId"] for leg in legs] == [run["chart"]["entryId"]]


HOLDING = "Already holding NVDA Call in the Ticker trader: stop it first."


def test_entry_trade_refused_when_a_run_is_open_sends_nothing_to_webull(tmp_path, monkeypatch, world):
    world.trader.start_chart("NVDA", "CALL", contract=CALL, strike=104, expiry="2026-11-20", price=1.1,
                             qty=1, stop_stock=None)
    world.trader.tick()                                             # bought at the 1.10 ask: a held trade
    assert world.trader.snapshot()["runs"][0]["status"] == "open"
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            busy_status, busy = api.post(ROUTE + "/entry", BODY, headers=ADMIN)
            world.trader.stop("NVDA-CALL")
            world.trader.tick()                                     # the held trade sells at the fresh bid
            world.now = world.now.replace(hour=15, minute=55)
            late_status, late = api.post(ROUTE + "/entry", BODY, headers=ADMIN)
            world.now = world.now.replace(hour=10, minute=0)
            bad_status, bad = api.post(ROUTE + "/entry", dict(BODY, qty=0), headers=ADMIN)
    assert busy_status == 409 and busy == {"ok": False, "error": HOLDING}
    assert late_status == 409 and late["error"] == ticker_trader.WINDOW_TEXT
    assert bad_status == 400 and bad["ok"] is False
    world.work()
    assert world.engine.view()["legs"] == [] and world.places() == []


def test_switch_to_cash_sends_the_next_trade_to_cash(tmp_path, monkeypatch, world):
    """His words: "from our app need switch to cash account then webull take the trade cash account"."""
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            mode_status, switched = api.post(ROUTE + "/webull-mode", {"mode": "cash"}, headers=ADMIN)
            bad_status, bad = api.post(ROUTE + "/webull-mode", {"mode": "real"}, headers=ADMIN)
            _, info = api.get(INFO, headers=ADMIN)
            _, out = api.post(ROUTE + "/entry", BODY, headers=ADMIN)
    assert mode_status == 200 and switched == {"ok": True, "mode": "cash"}
    assert bad_status == 400 and bad["ok"] is False and "off, cash, margin or both" in bad["error"]
    assert world.engine.mode() == "cash"
    assert info["mode"] == "cash" and info["destination"] == "Ticker trader + Webull Cash"
    assert out["webull"] == {"mode": "cash", "accounts": ["Cash"], "error": None}
    world.work()
    assert len(world.places(CASH_ID)) == 1 and world.places(MARGIN_ID) == []


def test_destination_names_every_mode():
    assert momx_worker._webull_destination(None) == "Ticker trader"
    assert momx_worker._webull_destination("off") == "Ticker trader"
    assert momx_worker._webull_destination("cash") == "Ticker trader + Webull Cash"
    assert momx_worker._webull_destination("margin") == "Ticker trader + Webull Margin"
    assert momx_worker._webull_destination("both") == "Ticker trader + Webull Cash and Margin"


def test_entry_trade_without_the_engine_still_starts_the_sim(tmp_path, monkeypatch, world):
    monkeypatch.setattr(webull_paper, "_ENGINES", [])
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            _, info = api.get(INFO, headers=ADMIN)
            status, out = api.post(ROUTE + "/entry", BODY, headers=ADMIN)
            view_status, _ = api.get(ROUTE + "/webull", headers=ADMIN)
            mode_status, _ = api.post(ROUTE + "/webull-mode", {"mode": "cash"}, headers=ADMIN)
            stop_status, _ = api.post(ROUTE + "/stop", {"id": "NVDA-CALL"}, headers=ADMIN)
    assert info["mode"] is None and info["destination"] == "Ticker trader"
    assert status == 200 and out["run"]["status"] == "waiting"
    assert out["webull"] == {"mode": None, "accounts": [], "error": "Webull practice is not running."}
    assert view_status == 503 and mode_status == 503 and stop_status == 200


def test_stop_also_stops_the_webull_trade(tmp_path, monkeypatch, world):
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            _, out = api.post(ROUTE + "/entry", BODY, headers=ADMIN)
            world.work()                                            # the buy goes to Webull Margin
            world.fake.fill(MARGIN_ID, "BUY", 3, 1.10)
            world.work()                                            # Webull's fill is read
            stop_status, stopped = api.post(ROUTE + "/stop", {"id": "NVDA-CALL"}, headers=ADMIN)
            leg = world.engine.view()["legs"][0]
            world.work()                                            # the next pass sells what Webull holds
    # Review 2026-12-03: the Simulation had not read Webull's fill yet, so it keeps following until Webull settles it.
    assert stop_status == 200 and stopped["ok"] is True and stopped["run"]["status"] == "waiting"
    assert stopped["run"]["note"] == "Stopping: cancelling the Webull buy."
    assert leg["entryId"] == out["run"]["chart"]["entryId"] and leg["stopAsked"] is True
    assert "Stop pressed in the app." in [e["text"] for e in leg["events"]]
    sells = [o for o in world.places(MARGIN_ID) if o["side"] == "SELL"]
    assert len(sells) == 1 and sells[0]["quantity"] == "3"


def test_webull_view_shows_both_accounts_and_the_sim_next_to_each_leg(tmp_path, monkeypatch, world):
    world.engine.set_mode("both")
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            _, out = api.post(ROUTE + "/entry", BODY, headers=ADMIN)
            world.work()                                            # both buys go out, both cards are read
            world.fake.fill(CASH_ID, "BUY", 3, 1.10)
            world.fake.fill(MARGIN_ID, "BUY", 3, 1.10)
            world.work()                                            # Webull filled both, bid 1.00 seen
            world.trader.tick()                                     # the sim follows Webull Margin
            status, view = api.get(ROUTE + "/webull", headers=ADMIN)
    entry_id = out["run"]["chart"]["entryId"]
    assert status == 200 and view["mode"] == "both" and view["keysSet"] is True
    assert [a["name"] for a in view["accounts"]] == ["Cash", "Margin"]
    assert all(a["value"] == 5000.0 for a in view["accounts"])
    assert sorted(leg["name"] for leg in view["legs"]) == ["Cash", "Margin"]
    assert view["history"] == []          # 2026-12-02: finished trades only; both are still open here
    for leg in view["legs"]:
        assert leg["entryId"] == entry_id
        assert leg["sim"] == {"status": "open", "qty": 3, "entry": 1.1, "pl": -30.0, "follows": "Margin"}


def test_sims_cover_waiting_open_and_closed_chart_trades():
    runs = [
        {"chart": {"entryId": "A-1", "qty": 2}, "status": "waiting", "open": None, "trades": [], "openPl": None},
        {"chart": {"entryId": "B-2", "qty": 3}, "status": "open", "openPl": -30.0, "trades": [],
         "open": {"entryId": "B-2", "qty": 3, "held": 1, "entry": 1.1, "pl": 50.0, "followName": "Margin"}},
        {"chart": None, "status": "idle", "open": None, "openPl": None,
         "trades": [{"entryId": "C-3", "qty": 4, "entry": 2.0, "pl": 120.0, "status": "closed"},
                    {"qty": 1, "entry": 1.0, "pl": 5.0, "status": "closed"}]},
    ]
    assert momx_worker._webull_sims(runs) == {
        "A-1": {"status": "waiting", "qty": 2, "entry": None, "pl": None},
        "B-2": {"status": "open", "qty": 3, "entry": 1.1, "pl": 20.0, "follows": "Margin"},
        "C-3": {"status": "closed", "qty": 4, "entry": 2.0, "pl": 120.0, "follows": None},
    }


def test_the_phone_alert_never_raises(monkeypatch):
    from momx import momo_alert, trade_check
    sent = []

    def poster(topic, title, body, tags):
        sent.append(topic)
        raise OSError("ntfy down")

    monkeypatch.setattr(trade_check, "owner_topics", lambda is_admin, configs=None: ["t1", "t2"])
    monkeypatch.setattr(momo_alert, "_default_poster", poster)
    momx_worker._webull_alert("Webull: not sold yet", "NVDA 104 Call: 2 left in Margin. Check Webull.")
    assert sent == ["t1", "t2"]                                     # one failure does not stop the next topic

    def broken(is_admin, configs=None):
        raise RuntimeError("no configs")

    monkeypatch.setattr(trade_check, "owner_topics", broken)
    momx_worker._webull_alert("t", "b")                             # still no exception


def test_viewer_gets_403_on_every_new_route(tmp_path, monkeypatch, world):
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            gets = [api.get(path, headers=USER)[0] for path in (INFO, ROUTE + "/webull")]
            posts = [api.post(ROUTE + path, body, headers=USER)[0]
                     for path, body in (("/entry", BODY), ("/webull-mode", {"mode": "cash"}))]
        # The worker refuses by itself too (no admin header reaches it).
        worker_gets = [worker.get(path)[0] for path in (INFO, ROUTE + "/webull")]
        worker_posts = [worker.post(ROUTE + path, body)[0]
                        for path, body in (("/entry", BODY), ("/webull-mode", {"mode": "cash"}))]
    assert gets == [403, 403] and posts == [403, 403]
    assert worker_gets == [403, 403] and worker_posts == [403, 403]
    assert world.trader.snapshot()["runs"] == [] and world.engine.mode() == "margin"
    assert world.engine.view()["legs"] == []


def test_stop_sells_an_older_webull_leg_after_the_sim_closed_and_a_new_entry_replaced_it(tmp_path, monkeypatch, world):
    """An older chart Entry of the run still holds in Webull while a newer Entry replaced the run's chart. Stop must
    still reach BOTH Webull legs of the run, not just the newest entry. (2026-12-03: the sim now follows Webull and
    cannot close on its own, so the older entry is a leg the run no longer points at.)"""
    older = f"NVDA-CALL-{int(world.now.timestamp()) - 3600}"
    world.engine.open_trade(dict(BODY, entryId=older, price=1.10))
    world.work()
    world.fake.fill(MARGIN_ID, "BUY", 3, 1.10)
    world.work()                                                    # Webull holds 3 of the older entry
    world.now = datetime.fromtimestamp(world.now.timestamp() + 60, ticker_trader.ET)
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            second_status, second = api.post(ROUTE + "/entry", dict(BODY, price=0.90), headers=ADMIN)
            world.work()                                            # second buy goes out, unfilled
            stop_status, _ = api.post(ROUTE + "/stop", {"id": "NVDA-CALL"}, headers=ADMIN)
            legs_after_stop = {leg["entryId"]: leg for leg in world.engine.view()["legs"]}
            world.work()                                            # the next pass cancels and sells
    second_id = second["run"]["chart"]["entryId"]
    assert second_status == 200 and older != second_id and stop_status == 200
    assert legs_after_stop[older]["stopAsked"] is True and legs_after_stop[second_id]["stopAsked"] is True
    sells = [o for o in world.places(MARGIN_ID) if o["side"] == "SELL"]
    assert [o["quantity"] for o in sells] == ["3"]                  # the older leg sells what Webull holds
    second_buy = [o for o in world.places(MARGIN_ID) if o["side"] == "BUY"][1]["client_order_id"]
    assert ("cancel", MARGIN_ID, second_buy) in world.fake.calls     # the newer leg's open buy is cancelled


def test_a_failing_webull_leg_logs_the_cause_and_answers_in_plain_words(tmp_path, monkeypatch, world, capfd):
    def boom(spec):
        raise RuntimeError("state.json is locked")

    monkeypatch.setattr(world.engine, "open_trade", boom)
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            status, out = api.post(ROUTE + "/entry", BODY, headers=ADMIN)
    logged = capfd.readouterr().out
    # 2026-12-03 "If Webull didn't sell off don't do anything": Webull did not take it, so the sim buys nothing.
    assert status == 200 and out["run"]["status"] == "idle" and out["run"]["open"] is None
    assert out["run"]["note"] == "Webull did not take it: Webull practice could not take this trade. Nothing bought."
    assert out["webull"]["error"] == "Webull practice could not take this trade."
    assert "RuntimeError" not in out["webull"]["error"]
    assert "[webull-paper] open_trade failed: RuntimeError: state.json is locked" in logged


def test_webull_legs_made_before_an_error_are_still_followed(tmp_path, monkeypatch, world, capfd):
    # Review 2026-12-03: open_trade can fail after its legs are live (saving them failed). The Simulation must
    # follow those legs, not say "Nothing bought" while Webull buys.
    real = world.engine.open_trade

    def late_boom(spec):
        real(spec)
        raise OSError("state.json could not be saved")

    monkeypatch.setattr(world.engine, "open_trade", late_boom)
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            status, out = api.post(ROUTE + "/entry", BODY, headers=ADMIN)
            world.work()
            world.fake.fill(MARGIN_ID, "BUY", 3, 1.05)
            world.work()
            world.trader.tick()                                     # the sim follows Webull's fill
            _, snap = api.get(ROUTE, headers=ADMIN)
    capfd.readouterr()
    assert status == 200 and out["webull"]["error"] is None and out["webull"]["accounts"] == ["margin"]
    assert out["run"]["status"] == "waiting"
    run = next(r for r in snap["runs"] if r["id"] == "NVDA-CALL")
    assert run["open"]["qty"] == 3 and run["open"]["entry"] == 1.05 and run["open"]["follow"] == "margin"


def test_webull_stop_stops_one_entry_and_answers_in_plain_words(tmp_path, monkeypatch, world):
    """Final fix wave 3: the per-trade Stop for Webull practice (Bot page), admin only, no network."""
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            _, out = api.post(ROUTE + "/entry", BODY, headers=ADMIN)
            entry_id = out["run"]["chart"]["entryId"]
            world.work()
            world.fake.fill(MARGIN_ID, "BUY", 3, 1.10)
            world.work()
            places_before = len(world.places())
            ok_status, ok = api.post(ROUTE + "/webull-stop", {"entryId": entry_id}, headers=ADMIN)
            places_in_route = len(world.places()) - places_before
            unknown_status, unknown = api.post(ROUTE + "/webull-stop", {"entryId": "nope-1"}, headers=ADMIN)
            bad_status, bad = api.post(ROUTE + "/webull-stop", {}, headers=ADMIN)
            viewer_status, _ = api.post(ROUTE + "/webull-stop", {"entryId": entry_id}, headers=USER)
            monkeypatch.setattr(webull_paper, "_ENGINES", [])
            down_status, down = api.post(ROUTE + "/webull-stop", {"entryId": entry_id}, headers=ADMIN)
        worker_status = worker.post(ROUTE + "/webull-stop", {"entryId": entry_id})[0]
    assert ok_status == 200 and ok == {"ok": True}
    assert places_in_route == 0                                     # the route never talks to Webull
    leg = world.engine.view()["legs"][0]
    assert leg["stopAsked"] is True and world.trader.snapshot()["runs"][0]["status"] != "stopped"
    assert unknown_status == 404 and unknown["ok"] is False and "No Webull practice trade" in unknown["error"]
    assert bad_status == 400 and bad["ok"] is False and bad["error"]
    assert viewer_status == 403 and worker_status == 403
    assert down_status == 503 and down["ok"] is False
    world.work()
    sells = [o for o in world.places(MARGIN_ID) if o["side"] == "SELL"]
    assert len(sells) == 1 and sells[0]["quantity"] == "3"


def test_webull_view_carries_the_pl_journal_from_webull_history(tmp_path, monkeypatch, world):
    """2026-12-02, "I want journal like Webull": his own GOOGL trade of Nov 30, read from Webull's order
    history, reaches the page as the margin journal (+$629.70, the same as Webull's P&L page)."""
    from test_momx_webull_journal_engine import googl_rows

    world.fake.order_history = lambda aid, start, end: [dict(r) for r in googl_rows()] if aid == MARGIN_ID else []
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            api.get(ROUTE + "/webull", headers=ADMIN)              # the page is open: history is read
            world.work()
            status, view = api.get(ROUTE + "/webull", headers=ADMIN)
            denied, _ = api.get(ROUTE + "/webull", headers=USER)
    assert status == 200 and denied in (401, 403)
    margin = view["journal"]["accounts"]["margin"]
    assert [(d["day"], d["pl"]) for d in margin["days"]] == [("2026-11-30", 629.70)]
    assert margin["trades"][0]["ticker"] == "GOOGL" and margin["trades"][0]["how"] == "Sold"
    assert view["journal"]["accounts"]["cash"]["days"] == [] and view["journal"]["error"] is None


PNL_NODE = """
const { pnlBreakdowns, pnlScorecard, pnlPickPeriod, pnlWeekTrades } = await import(process.argv[1]);
let text = ""; for await (const chunk of process.stdin) text += chunk;
const acct = JSON.parse(text);
const out = {};
for (const [name, pick, month] of [["nov30", { kind: "day", key: "2026-11-30" }, "2026-11"], ["dec2", { kind: "day", key: "2026-12-02" }, "2026-12"],
  ["week", { kind: "week", key: "2026-11-30" }, "2026-11"], ["none", null, ""]]) {
  const period = pnlPickPeriod(pick, month);
  out[name] = { tickers: pnlBreakdowns(acct, "ALL", "2026-12-03", period)[3].rows.map((r) => r.label),
    symbols: pnlScorecard(acct, "ALL", "2026-12-03", period).rows.map((r) => r.ticker) };
}
out.week = { ...out.week, list: pnlWeekTrades(acct, "2026-11-30", "2026-11") };
process.stdout.write(JSON.stringify(out));
"""


def test_a_picked_calendar_day_or_week_filters_the_journal_tables(tmp_path, monkeypatch, world):
    """2026-12-03, "why I see Google also when I choose it from calendar like Dec 2nd ... or week show fix it": the
    journal the real GET /webull route serves, read by the real screen module (webullPnl.js) under node. GOOGL's Nov 30
    trade shows on Nov 30 and its week, not on a picked Dec 2; with nothing picked the whole range shows it."""
    import json
    import subprocess
    from pathlib import Path

    from test_momx_webull_journal_engine import googl_rows

    world.fake.order_history = lambda aid, start, end: [dict(r) for r in googl_rows()] if aid == MARGIN_ID else []
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            api.get(ROUTE + "/webull", headers=ADMIN)
            world.work()
            status, view = api.get(ROUTE + "/webull", headers=ADMIN)
    assert status == 200
    module = (Path(__file__).resolve().parents[1] / "frontend" / "src" / "webullPnl.js").as_uri()
    run = subprocess.run(["node", "--input-type=module", "-e", PNL_NODE, module], input=json.dumps(view["journal"]["accounts"]["margin"]),
                         capture_output=True, text=True, encoding="utf-8", timeout=60, check=False)
    assert run.returncode == 0, run.stderr
    out = json.loads(run.stdout)
    assert out["nov30"] == {"tickers": ["GOOGL"], "symbols": ["GOOGL"]}
    assert out["dec2"] == {"tickers": [], "symbols": []}, "no GOOGL on a picked Dec 2"
    assert out["week"]["tickers"] == ["GOOGL"] and out["week"]["list"]["total"] == "+$629.70"
    assert out["none"] == {"tickers": ["GOOGL"], "symbols": ["GOOGL"]}


def test_a_trade_is_held_past_350_and_overnight_in_the_sim_and_in_webull(tmp_path, monkeypatch, world):
    """2026-12-03 Ganesh: "Don't sell off 3:50 pm. It should be 1. Target hit 2. Stop loss 3. Option expires"."""
    world.now = datetime(2026, 11, 17, 10, 0, 0, tzinfo=ticker_trader.ET)    # a Tuesday; expires Friday 11-20
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            _, out = api.post(ROUTE + "/entry", BODY, headers=ADMIN)
            world.work()                                            # the buy goes out
            world.fake.fill(MARGIN_ID, "BUY", 3, 1.10)
            world.work()                                            # Webull filled 3
            world.trader.tick()                                     # the sim follows Webull's fill
            world.now = world.now.replace(hour=15, minute=50, second=5)
            world.work()
            world.trader.tick()
            world.now = world.now.replace(hour=16, minute=5, second=0)
            world.work()
            world.trader.tick()
            status, view = api.get(ROUTE + "/webull", headers=ADMIN)
            _, sim = api.get(ROUTE, headers=ADMIN)
    entry_id = out["run"]["chart"]["entryId"]
    assert status == 200 and [o["side"] for o in world.places(MARGIN_ID)] == ["BUY"]     # no sell sent
    leg = next(l for l in view["legs"] if l["entryId"] == entry_id)
    assert leg["status"] == "open" and leg["held"] == 3 and leg["sellAll"] is False
    assert view["unsold"] == [] and view["history"] == []
    run = next(r for r in sim["runs"] if r["id"] == "NVDA-CALL")
    assert run["open"]["held"] == 3 and run["open"]["entry"] == 1.1 and not run.get("trades")
    assert run["note"] == "In a trade: 3 of 3 held in Webull Margin."


def test_the_sim_does_nothing_until_webull_sells_then_shows_webulls_numbers(tmp_path, monkeypatch, world):
    """2026-12-03 Ganesh: "If Webull didn't sell off don't do anything. Sync up with Webull"."""
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            _, out = api.post(ROUTE + "/entry", BODY, headers=ADMIN)
            world.quotes[CALL] = {"bid": 1.0, "ask": 1.05}         # under his limit: the old sim bought here
            world.trader.tick()
            _, before = api.get(ROUTE + "/webull", headers=ADMIN)
            world.work()                                            # the buy goes out
            world.fake.fill(MARGIN_ID, "BUY", 3, 1.02)
            world.work()
            world.trader.tick()
            world.quotes["NVDA"] = {"last": 90.0}                   # through the 95 stock stop
            world.quotes[CALL] = {"bid": 0.50, "ask": 0.55}
            world.work()                                            # Webull's sale goes out...
            for _ in range(3):
                world.trader.tick()
            _, unsold = api.get(ROUTE, headers=ADMIN)               # ...but has not filled: the sim still holds
            world.fake.fill(MARGIN_ID, "SELL", 3, 0.50)
            world.work()
            world.trader.tick()
            _, view = api.get(ROUTE + "/webull", headers=ADMIN)
            _, sim = api.get(ROUTE, headers=ADMIN)
    entry_id = out["run"]["chart"]["entryId"]
    assert out["run"]["status"] == "waiting" and out["run"]["note"] == "Waiting for Webull to take the buy."
    assert next(l for l in before["legs"] if l["entryId"] == entry_id)["sim"]["status"] == "waiting"
    held = next(r for r in unsold["runs"] if r["id"] == "NVDA-CALL")
    assert held["open"]["held"] == 3 and held["open"]["entry"] == 1.02 and not held.get("trades")
    leg = next(l for l in view["legs"] if l["entryId"] == entry_id)
    assert leg["pl"] == -156.0 and leg["sim"] == {"status": "closed", "qty": 3, "entry": 1.02, "pl": -156.0, "follows": "Margin"}
    run = next(r for r in sim["runs"] if r["id"] == "NVDA-CALL")
    assert run["open"] is None and run["trades"][-1]["reason"].startswith("Webull Margin sold 3 at $0.50.")
    assert not any("sold 3 at" in e["text"] for e in leg["events"] if e["text"].startswith("Stock stop"))


def test_the_webull_view_shows_target_stops_and_how_each_trade_ended(tmp_path, monkeypatch, world):
    # 2026-12-03 "Just show here 1. Targets and stop loss ... 2. Journal, we know how much target hit or stop loss
    # hit, BE or order cancelled."
    monkeypatch.setenv("AGX_OWNER_EMAIL", OWNER)
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            _, out = api.post(ROUTE + "/entry", BODY, headers=ADMIN)
            world.work()
            world.fake.fill(MARGIN_ID, "BUY", 3, 1.10)
            world.work()
            _, live = api.get(ROUTE + "/webull", headers=ADMIN)
            world.quotes["NVDA"] = {"last": 94.0}                  # through his 95.00 stock stop
            world.work()
            world.fake.fill(MARGIN_ID, "SELL", 3, 1.00)
            world.work()
            _, done = api.get(ROUTE + "/webull", headers=ADMIN)
    leg = live["legs"][0]
    assert leg["levels"] == {"target": 2.2, "optionStop": 0.55, "stopPct": 50, "stopStock": 95.0, "trailStop": None,
                             "targetHit": False, "stopHit": None}
    assert leg["outcome"] is None
    row = next(h for h in done["history"] if h["entryId"] == out["run"]["chart"]["entryId"])
    assert row["outcome"] == {"key": "stop", "label": "Stop loss", "detail": "Stock stop 95.00 reached"}
    assert row["levels"]["stopHit"] == "stock"
    # the Journal's AI read: nothing asked yet; the owner may ask; the app trades it would cover per range
    assert done["journalReview"]["status"] is None and done["journalReview"]["canAsk"] is True
    assert done["journalReview"]["ranges"]["margin"]["1D"]["count"] == 1


def test_the_journal_ai_read_is_one_call_a_day_for_the_owner_only(tmp_path, monkeypatch, world):
    # 2026-12-03 "Use AI summaries in smart way": POST webull-journal-review, owner only, one AI call per ET day.
    import json as _json

    from momx import chat_ai
    from test_momx_webull_journal_review import GOOD, SIX
    calls = []

    def ask(system, user, schema):
        calls.append(_json.loads(user))
        return {"ok": True, "data": {"summary": GOOD}}

    monkeypatch.setattr(chat_ai, "_default_ask", ask)
    monkeypatch.setitem(chat_ai._REST, "until", 0.0)
    monkeypatch.setenv("AGX_CHAT_AI", "1")
    monkeypatch.setenv("AGX_OWNER_EMAIL", OWNER)
    world.engine._legs = [dict(l) for l in SIX]
    world.now = datetime(2026, 12, 3, 16, 30, tzinfo=ticker_trader.ET)
    url = ROUTE + "/webull-journal-review"
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            first = api.post(url, {"account": "margin", "range": "5D"}, headers=ADMIN)
            second = api.post(url, {"account": "cash", "range": "ALL"}, headers=ADMIN)
            bad = api.post(url, {"account": "margin", "range": "2W"}, headers=ADMIN)
            viewer = api.post(url, {"account": "margin", "range": "5D"}, headers=USER)
            monkeypatch.setattr(webull_paper, "_ENGINES", [])
            down = api.post(url, {"account": "margin", "range": "5D"}, headers=ADMIN)
    assert first[0] == 200 and first[1]["status"] == "done" and first[1]["review"]["text"] == GOOD
    assert first[1]["look"] == "Look at: CALL, 3 of the 4 stops." and first[1]["cached"] is False
    assert second[0] == 200 and second[1]["cached"] is True and len(calls) == 1
    assert calls[0]["FACTS"][1] == "Finished trades: 6. Won: 2. Lost: 4. Net: +$60.00. Cancelled buys: 1, not counted."
    assert bad[0] == 400 and "range" in bad[1]["error"]
    assert viewer[0] == 403
    assert down[0] == 503
    saved = _json.loads((world.engine.directory / "journal_review.json").read_text(encoding="utf-8"))
    assert saved["day"] == "2026-12-03" and saved["entry"]["status"] == "done"


def test_a_one_contract_entry_sells_at_its_30_pct_floor_after_doubling(tmp_path, monkeypatch, world):
    # 2026-12-03 his "For 1 cons it reach 100% move SL to 30% profit then use trailing stop to 50%".
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            api.post(ROUTE + "/entry", dict(BODY, qty=1), headers=ADMIN)
            world.work()
            world.fake.fill(MARGIN_ID, "BUY", 1, 1.10)
            world.work()
            world.quotes[CALL] = {"bid": 2.20, "ask": 2.30}
            world.work()
            _, mid = api.get(ROUTE + "/webull", headers=ADMIN)
            world.quotes[CALL] = {"bid": 1.43, "ask": 1.50}
            world.work()
            world.work()
    assert mid["legs"][0]["levels"]["trailStop"] == 1.43
    sells = [o for o in world.places(MARGIN_ID) if o["side"] == "SELL"]
    assert [(o["quantity"], o["limit_price"]) for o in sells] == [("1", "1.43")]


def test_move_stop_on_an_open_followed_trade_moves_the_sim_and_every_webull_leg(tmp_path, monkeypatch, world):
    """2026-12-06 drag the chart's Stop line: the open trade (following Webull Margin) and its Webull leg both take
    the new stop and its option stop; the moved stop is what Webull practice then sells on. With no live stock price
    the move is refused; a Webull failure is reported in the reply, not raised."""
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            _, out = api.post(ROUTE + "/entry", BODY, headers=ADMIN)
            entry = out["run"]["chart"]["entryId"]
            world.work()
            world.fake.fill(MARGIN_ID, "BUY", 3, 1.00)
            world.work()
            world.trader.tick()                                     # the sim reads Webull's fill
            world.stale = True
            no_price = api.post(ROUTE + "/move-stop", {"id": "NVDA-CALL", "entryId": entry, "stopStock": 98.0},
                                headers=ADMIN)
            world.stale = False
            status, moved = api.post(ROUTE + "/move-stop", {"id": "NVDA-CALL", "entryId": entry, "stopStock": 98.0,
                                                             "stopValue": 0.40}, headers=ADMIN)
            leg = world.engine.view()["legs"][0]

            def broken(*args, **kwargs):
                raise OSError("disk full")
            world.engine.move_stop = broken
            failed_status, failed = api.post(ROUTE + "/move-stop", {"id": "NVDA-CALL", "entryId": entry,
                                                                     "stopStock": 98.5}, headers=ADMIN)
            del world.engine.move_stop
            world.quotes["NVDA"] = {"last": 98.0}                   # the moved stop is reached
            world.quotes[CALL] = {"bid": 0.90, "ask": 0.95}
            world.work()
    assert no_price == (409, {"ok": False, "error": "No live NVDA price to check the stop against."})
    assert status == 200 and moved["webull"] == {"moved": 1, "error": None}
    trade = moved["run"]["open"]
    assert (trade["stopStart"], trade["stopStock"], trade["stopKind"], trade["stopOption"]) == (95.0, 98.0, "moved", 0.40)
    assert trade["stopMoves"][0]["from"] == 95.0 and trade["events"][-1]["text"] == "Stop moved to 98.00 by you."
    assert (leg["stopStock"], leg["stopLossPct"], leg["levels"]["optionStop"]) == (98.0, 60, 0.40)
    assert failed_status == 200 and failed["webull"] == {"moved": 0, "error": "Webull practice could not move the stop."}
    assert failed["run"]["open"]["stopStock"] == 98.5
    sells = [o for o in world.places(MARGIN_ID) if o["side"] == "SELL"]
    assert len(sells) == 1 and sells[0]["quantity"] == "3"


# ---- 2026-12-07: "I want to trade even it's pending" ---------------------------------------------------------------
def test_a_second_entry_cancels_the_pending_webull_buy_first_then_replaces_it(tmp_path, monkeypatch, world):
    # Review 2026-12-07: the 1.05 buy is at Webull, where it can fill before the app reads it. The first tap only
    # cancels it (409, plain words); once Webull says cancelled, the next tap replaces it. Never two live buys.
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            first_status, first = api.post(ROUTE + "/entry", dict(BODY, price=1.05, qty=1), headers=ADMIN)
            world.work()                                            # the 1.05 buy goes to Webull Margin
            _, info = api.get(INFO, headers=ADMIN)
            wait_status, wait = api.post(ROUTE + "/entry", dict(BODY, price=1.10, qty=2), headers=ADMIN)
            placed_while_waiting = list(world.places(MARGIN_ID))
            world.work()                                            # the old buy is cancelled at Webull
            world.work()
            status, out = api.post(ROUTE + "/entry", dict(BODY, price=1.10, qty=2), headers=ADMIN)
            world.work()                                            # the new buy is sent
            _, view = api.get(ROUTE + "/webull", headers=ADMIN)
    assert first_status == 200 and info["busy"] is False and info["pending"] == {"limit": 1.05, "qty": 1, "contract": CALL}
    assert wait_status == 409 and wait == {"ok": False, "error": ticker_trader.cancelling_text(1.05)}
    assert [o["limit_price"] for o in placed_while_waiting] == ["1.05"]       # nothing new sent while it waits
    assert status == 200 and out["ok"] is True
    old_id, new_id = first["run"]["chart"]["entryId"], out["run"]["chart"]["entryId"]
    runs = world.trader.snapshot()["runs"]
    assert len(runs) == 1 and runs[0]["status"] == "waiting" and new_id != old_id
    assert (runs[0]["chart"]["limit"], runs[0]["chart"]["qty"]) == (1.1, 2)
    assert out["run"]["replaced"]["text"] == "Replaced your pending $1.05 entry with $1.10."
    assert out["webull"] == {"mode": "margin", "accounts": ["Margin"], "error": None}
    legs = {leg["entryId"]: leg for leg in view["legs"] + view.get("history", [])}
    old = next(l for l in world.engine._legs if l["entryId"] == old_id)
    assert old["status"] == "cancelled" and old["closeReason"] == "Replaced by your new Entry at $1.10"
    assert new_id in legs and legs[new_id]["status"] == "buying"
    buys = world.places(MARGIN_ID)
    assert [(o["side"], o["limit_price"], o["quantity"]) for o in buys] == [("BUY", "1.05", "1"), ("BUY", "1.10", "2")]
    assert [c[0] for c in world.fake.calls].count("cancel") == 1


def test_a_fill_webull_made_before_the_app_read_it_is_followed_not_dumped(tmp_path, monkeypatch, world):
    # Review 2026-12-07 (META 1.96): Webull filled the pending buy; the app has not read it when he taps Entry.
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            _, first = api.post(ROUTE + "/entry", dict(BODY, qty=1), headers=ADMIN)
            world.work()
            world.fake.fill(MARGIN_ID, "BUY", 1, 1.10)              # at Webull, not read yet
            status, out = api.post(ROUTE + "/entry", dict(BODY, price=1.50), headers=ADMIN)
            world.work()                                            # the fill is read: kept
            world.work()
            world.trader.tick()                                     # the run follows the OLD entry's fill
            again_status, again = api.post(ROUTE + "/entry", dict(BODY, price=1.50), headers=ADMIN)
    old_id = first["run"]["chart"]["entryId"]
    assert status == 409 and out["error"] == ticker_trader.cancelling_text(1.10)
    assert [(o["side"], o["limit_price"]) for o in world.places(MARGIN_ID)] == [("BUY", "1.10")]   # one buy, no sale
    assert [l["entryId"] for l in world.engine._legs] == [old_id]
    leg = world.engine._legs[0]
    assert leg["filled"] == 1 and leg["keep"] == 1 and leg["sellAll"] is False and leg["status"] == "open"
    run = world.trader.snapshot()["runs"][0]
    assert run["chart"]["entryId"] == old_id and run["status"] == "open" and run["open"]["entryId"] == old_id
    assert again_status == 409 and again == {"ok": False, "error": HOLDING}


def test_two_entry_taps_at_once_leave_one_live_buy_followed_by_the_run(tmp_path, monkeypatch, world):
    # Review 2026-12-07: phone + desktop tap Entry together. Tap B must not slip between A's replace and A's
    # Webull legs, or A's buy goes live with nothing following or stopping it.
    import threading
    import time as _time
    original, out_b = world.engine.open_trade, {}
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            def tap_b():
                out_b["status"], out_b["body"] = api.post(ROUTE + "/entry", dict(BODY, price=1.20, qty=2), headers=ADMIN)
            b = threading.Thread(target=tap_b)

            def open_trade_a_late(spec):
                if not b.is_alive() and "status" not in out_b and not b.ident:
                    b.start()
                    _time.sleep(1.0)                                # B arrives while A is mid-route
                return original(spec)
            monkeypatch.setattr(world.engine, "open_trade", open_trade_a_late)
            status_a, out_a = api.post(ROUTE + "/entry", dict(BODY, price=1.05, qty=1), headers=ADMIN)
            b.join(timeout=30)
            world.work()
            world.work()
    assert status_a == 200 and out_b["status"] == 200
    run = world.trader.snapshot()["runs"][0]
    live = [l for l in world.engine._legs if webull_paper._active(l)]
    assert [l["entryId"] for l in live] == [run["chart"]["entryId"]] == [out_b["body"]["run"]["chart"]["entryId"]]
    assert [(o["side"], o["limit_price"]) for o in world.places(MARGIN_ID)] == [("BUY", "1.20")]
    old = next(l for l in world.engine._legs if l["entryId"] == out_a["run"]["chart"]["entryId"])
    assert old["status"] == "cancelled"


def test_a_second_entry_is_refused_once_webull_bought_the_pending_one(tmp_path, monkeypatch, world):
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            _, first = api.post(ROUTE + "/entry", dict(BODY, qty=1), headers=ADMIN)
            world.work()
            world.fake.fill(MARGIN_ID, "BUY", 1, 1.10)
            world.work()                                            # Webull's fill is read; the sim has not ticked
            _, info = api.get(INFO, headers=ADMIN)
            status, out = api.post(ROUTE + "/entry", dict(BODY, price=1.50), headers=ADMIN)
    assert info["busy"] is True and info["busyText"] == HOLDING and info["pending"] is None
    assert status == 409 and out == {"ok": False, "error": HOLDING}
    run = world.trader.snapshot()["runs"][0]
    assert run["chart"]["entryId"] == first["run"]["chart"]["entryId"] and run["chart"]["limit"] == 1.1
    assert [l["entryId"] for l in world.engine._legs] == [first["run"]["chart"]["entryId"]]
    assert world.engine._legs[0]["stopAsked"] is False


def test_an_entry_with_his_target_reaches_the_run_and_the_webull_leg_which_sells_there(tmp_path, monkeypatch, world):
    """2026-12-07 drag a target: the GET entry reply says this worker sells at a target; the Entry's targetStock
    reaches the Ticker trader's run and the Webull practice leg; a target moved on the open followed trade moves both,
    and when the stock reaches it Webull practice sends one sale of all 3. A bad target is refused before anything
    goes to Webull."""
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            _, info = api.get(INFO, headers=ADMIN)
            bad = api.post(ROUTE + "/entry", {**BODY, "targetStock": 90.0}, headers=ADMIN)     # under the 95 stop
            places_after_bad = len(world.places())
            _, out = api.post(ROUTE + "/entry", {**BODY, "targetStock": 104.0}, headers=ADMIN)
            entry = out["run"]["chart"]["entryId"]
            leg_start = dict(world.engine.view()["legs"][0])
            world.work()
            world.fake.fill(MARGIN_ID, "BUY", 3, 1.00)
            world.work()
            world.trader.tick()                                     # the sim reads Webull's fill
            opened = world.trader.chart_run("NVDA-CALL")
            status, moved = api.post(ROUTE + "/move-target", {"id": "NVDA-CALL", "entryId": entry,
                                                               "targetStock": 102.0}, headers=ADMIN)
            world.quotes[CALL] = {"bid": 1.40, "ask": 1.45}
            world.work()
            no_sale = [o for o in world.places(MARGIN_ID) if o["side"] == "SELL"]
            world.quotes["NVDA"] = {"last": 102.0}                  # his moved target is reached
            world.work()
    assert info["targetSell"] is True
    assert bad == (400, {"ok": False, "error": "The target is not a price."}) and places_after_bad == 0
    assert out["run"]["chart"]["targetStock"] == 104.0
    assert (leg_start["entryId"], leg_start["targetStock"]) == (entry, 104.0)
    assert opened["targetStock"] == 104.0
    assert status == 200 and moved["webull"] == {"moved": 1, "error": None}
    trade = moved["run"]["open"]
    assert trade["targetStock"] == 102.0 and trade["events"][-1]["text"] == "Target moved to 102.00 by you."
    assert trade["targetMoves"] == [{"at": trade["targetMoves"][0]["at"], "from": 104.0, "to": 102.0}]
    assert no_sale == []                                        # the move itself sold nothing
    leg = world.engine.view()["legs"][0]
    assert leg["targetStock"] == 102.0
    assert "Your target: Call target 102.00 reached with the stock at 102.00, selling 3 at $1.40." in [
        e["text"] for e in leg["events"]]
    sells = [o for o in world.places(MARGIN_ID) if o["side"] == "SELL"]
    assert len(sells) == 1 and sells[0]["quantity"] == "3"
