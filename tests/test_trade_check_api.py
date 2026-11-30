"""Integration: the Size & check routes (2026-11-30) over real HTTP, through the real api_server proxy to the real
worker handler and the real momx/trade_check.py. The owner's Schwab fills, the read state, the saved chains and the
trade-check files all live in a scratch folder. Nothing leaves the PC: no broker, no Schwab, no push. Owner only."""
from __future__ import annotations

import gzip
import json
from datetime import datetime

import pytest

from api_harness import running_api, seed_user
from cf_access_auth import ACCESS_EMAIL_HEADER
from momx import flags, schwab_history
from momx import trade_check as tc
from test_trade_check import DAYS12, PLAN, chain, fill, t, write_chain
from worker_harness import running_worker

OWNER = "owner-trade-check@example.com"
VIEWER = "viewer-trade-check@example.com"
ADMIN = {ACCESS_EMAIL_HEADER: OWNER}
USER = {ACCESS_EMAIL_HEADER: VIEWER}
ROUTE = "/api/momx-scanner/trade-check"
NOW = datetime(2026, 12, 2, 10, 30, tzinfo=tc.ET)
DAY = "2026-12-02"
AAPL = "AAPL  261205C00230000"
LIMIT_KEYS = set(tc.DEFAULTS) | {"savedAt"}


@pytest.fixture(autouse=True, scope="module")
def _accounts():
    seed_user(OWNER, role="admin")
    seed_user(VIEWER, role="user")


@pytest.fixture
def owner_files(tmp_path, monkeypatch):
    monkeypatch.setenv("AGX_INSIGHTS_DIR", str(tmp_path / "insights"))
    monkeypatch.setenv("AGX_TRADE_CHECK_DIR", str(tmp_path / "trade_check"))
    monkeypatch.setattr(flags, "EARNINGS_MANUAL_IMPORT_PATH", tmp_path / "earnings_manual_imports.json")
    monkeypatch.setattr(tc, "artifacts_root", lambda: tmp_path / "artifacts")
    monkeypatch.setattr(tc, "_now", lambda now=None: (now or NOW).astimezone(tc.ET))
    tc._IV_CACHE.clear()
    fills = [fill(t(DAY, 9, 40), "BUY", 1, 4.10, order="a", effect="OPENING", fees=0.65),
             fill(t(DAY, 9, 50), "SELL", 1, 1.00, order="b", effect="CLOSING", fees=0.65),     # -$311.30
             fill(t(DAY, 10, 0), "BUY", 2, 1.50, symbol=AAPL, order="c", effect="OPENING")]     # still held
    schwab_history.save_store({"fills": {f["id"]: f for f in fills}})
    schwab_history.save_state({"lastReadAt": "2026-12-02T10:05:00-05:00", "lastReadDay": DAY,
                               "lastAttemptAt": "2026-12-02T10:05:00-05:00"})
    (tmp_path / "earnings_manual_imports.json").write_text(json.dumps([{"symbol": "AAPL", "date": "2026-12-10"}]), encoding="utf-8")
    art = tmp_path / "artifacts"
    for i, day in enumerate(DAYS12):
        write_chain(art / "oi_chain_history" / day / "1535" / "AAPL.json.gz",
                    chain(200, f"{day}T15:35:00-05:00", {"2026-12-31": 30}, vol=lambda e, s, k, v=20.0 + i: v))
    write_chain(art / "oi_chain_cache" / "AAPL.json.gz", chain(200, "2026-12-02T10:29:00-05:00", {"2026-12-31": 29},
                                                                vol=lambda e, s, k: 31.0))
    return tmp_path


def test_owner_gets_the_contract_shape_through_the_proxy(tmp_path, monkeypatch, owner_files):
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            status, body = api.get(ROUTE + "?symbol=AAPL", headers=ADMIN)
            bare_status, bare = api.get(ROUTE, headers=ADMIN)
            bad_status, _ = api.get(ROUTE + "?symbol=not%20a%20ticker", headers=ADMIN)
        direct_bad = worker.get(ROUTE + "?symbol=not%20a%20ticker", headers={"X-AGX-User": OWNER})
    assert status == 200 and body["ok"] is True and body["asOf"] == "2026-12-02T10:30:00-05:00"
    assert set(body) == {"ok", "asOf", "limits", "defaults", "today", "holding", "earnings", "iv", "market", "plans", "alert"}
    assert set(body["limits"]) == LIMIT_KEYS and body["limits"]["savedAt"] is None and body["defaults"]["money"] == 5000.0
    today = body["today"]
    assert set(today) == {"day", "closedPnl", "trades", "lastLoss", "limitReached", "closed", "fromSchwab"}
    assert today["day"] == DAY and today["closedPnl"] == -311.3 and today["trades"] == 2 and today["limitReached"] is True
    assert today["lastLoss"] == {"at": t(DAY, 9, 50), "symbol": "AAPL", "pnl": -311.3}
    assert today["closed"] == [{"symbol": "AAPL", "contract": "AAPL 230C 12/5", "exitAt": t(DAY, 9, 50), "pnl": -311.3}]
    assert set(today["fromSchwab"]) == {"lastReadAt", "state", "canRefresh", "nextManualAt"}
    assert today["fromSchwab"]["lastReadAt"] == "2026-12-02T10:05:00-05:00" and today["fromSchwab"]["state"] == "ok"
    assert body["holding"] == [{"optionSymbol": AAPL, "quantity": 2.0, "putCall": "CALL", "strike": 230.0, "expiry": "2026-12-05"}]
    assert body["earnings"] == {"date": "2026-12-10", "daysAway": 8}
    assert body["iv"] == {"current": 31.0, "low": 20.0, "high": 31.0, "rank": 100, "days": 13,
                          "note": "IV vs the last 13 saved days (not a full year)"}
    assert body["market"] == {"open": True, "halfDay": False, "closeAt": "16:00", "note": ""}
    assert body["plans"] == [] and body["alert"] == {"sentToday": False, "sentAt": None}
    assert bare_status == 200 and bare["holding"] == [] and bare["earnings"] is None and bare["iv"] is None
    assert bad_status == 400
    assert direct_bad == (400, {"ok": False, "error": "That is not a ticker. Type a symbol like AAPL."})


def test_a_regular_user_is_refused_everywhere(tmp_path, monkeypatch, owner_files):
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            got = api.get(ROUTE, headers=USER)
            limits = api.post(ROUTE + "/limits", {"limits": {"money": 9000}}, headers=USER)
            reset = api.post(ROUTE + "/limits/reset", {}, headers=USER)
            plan = api.post(ROUTE + "/plan", PLAN, headers=USER)
        # The worker refuses by itself too.
        direct = worker.get(ROUTE)
        direct_post = worker.post(ROUTE + "/limits", {"limits": {"money": 9000}}, headers={"X-AGX-User": VIEWER})
    for status, body in (limits, reset, plan, direct, direct_post):
        assert status == 403 and body == {"error": "admin only"}
    assert got[0] == 403                    # api_server's GET proxy replaces the worker's error body: see the xfail below
    assert not (owner_files / "trade_check").exists()


def test_limits_round_trip_a_plain_400_and_reset(tmp_path, monkeypatch, owner_files):
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            saved = api.post(ROUTE + "/limits", {"limits": {"money": "$8,000", "dailyLossLimit": "400", "stopPct": "40%"}}, headers=ADMIN)
            _, after = api.get(ROUTE, headers=ADMIN)
            refused = api.post(ROUTE + "/limits", {"limits": {"maxLossPerTrade": 9000}}, headers=ADMIN)
            shapeless = api.post(ROUTE + "/limits", {"money": 1}, headers=ADMIN)
            listed = worker.post(ROUTE + "/limits", ["money"], headers={"X-AGX-User": OWNER})
            _, kept = api.get(ROUTE, headers=ADMIN)
            reset = api.post(ROUTE + "/limits/reset", {}, headers=ADMIN)
            _, after_reset = api.get(ROUTE, headers=ADMIN)
    assert saved[0] == 200 and saved[1]["ok"] is True and set(saved[1]["limits"]) == LIMIT_KEYS
    assert (saved[1]["limits"]["money"], saved[1]["limits"]["dailyLossLimit"], saved[1]["limits"]["stopPct"]) == (8000.0, 400.0, 40.0)
    assert saved[1]["limits"]["savedAt"] == "2026-12-02T10:30:00-05:00" and after["limits"] == saved[1]["limits"]
    assert after["today"]["limitReached"] is False                       # -$311.30 is inside the new $400
    assert refused[0] == 400 and refused[1] == {"ok": False, "error": "Max loss per trade must be between $10 and your money ($8,000)."}
    assert shapeless[0] == 400 and shapeless[1]["error"] == "The limits must be sent as a set of named values."
    assert listed[0] == 400 and listed[1]["ok"] is False
    assert kept["limits"] == saved[1]["limits"]                          # the refused saves changed nothing
    assert reset[0] == 200 and {k: reset[1]["limits"][k] for k in tc.DEFAULTS} == tc.DEFAULTS
    assert after_reset["limits"] == reset[1]["limits"] and after_reset["today"]["limitReached"] is True


def test_a_saved_plan_shows_on_the_next_read(tmp_path, monkeypatch, owner_files):
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            status, saved = api.post(ROUTE + "/plan", PLAN, headers=ADMIN)
            bad = api.post(ROUTE + "/plan", {**PLAN, "qty": 0}, headers=ADMIN)
            _, body = api.get(ROUTE + "?symbol=AAPL", headers=ADMIN)
    assert status == 200 and saved["ok"] is True
    plan = saved["plan"]
    assert set(plan) == {"symbol", "contract", "qty", "entry", "stop", "lossAtStop", "checks", "id", "at"}
    assert plan["symbol"] == "AAPL" and plan["at"] == "2026-12-02T10:30:00-05:00"
    assert bad[0] == 400 and "Quantity must be a whole number" in bad[1]["error"]
    assert body["plans"] == [plan]
    on_disk = json.loads((owner_files / "trade_check" / "plans" / f"{DAY}.json").read_text(encoding="utf-8"))
    assert on_disk["plans"] == [plan]


@pytest.mark.xfail(strict=True, reason=(
    "api_server's GET proxy for /api/momx-scanner/* answers a worker error with {'error': exc.reason} "
    "('Bad Request', 'Forbidden') instead of the worker's own body, so the plain sentence of a 400 is lost on GET. "
    "The POST proxy already forwards the body. Fix in api_server.py (not editable in this change)."))
def test_the_get_proxy_passes_the_plain_400_sentence_on(tmp_path, monkeypatch, owner_files):
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)
        with running_api(worker_port=worker.port) as api:
            status, body = api.get(ROUTE + "?symbol=not%20a%20ticker", headers=ADMIN)
    assert status == 400 and body == {"ok": False, "error": "That is not a ticker. Type a symbol like AAPL."}
