"""Integration (2026-12-02, Ganesh: "Webull features and trade turn off the users only allow to me for now, in settings
our app give me option to enable the features"): through the real api_server proxy and the real worker handler, the
Ticker trader / chart Trade / Webull routes answer the owner only, until the owner switches an account on in Settings."""
from __future__ import annotations

from pathlib import Path

import pytest

import feature_access
from api_harness import running_api, seed_user
from cf_access_auth import ACCESS_EMAIL_HEADER
from momx import ticker_trader
from test_momx_ticker_trader_api import trader  # noqa: F401 - the fixture: a scratch Ticker trader
from worker_harness import running_worker

OWNER = "owner-access@example.com"
ADMIN2 = "second-admin-access@example.com"
FRIEND = "friend-access@example.com"
ROUTE = "/api/momx-scanner/ticker-trader"
SETTINGS = "/api/settings/feature-access"
H = lambda email: {ACCESS_EMAIL_HEADER: email}  # noqa: E731


@pytest.fixture(autouse=True, scope="module")
def _accounts():
    seed_user(OWNER, role="admin")
    seed_user(ADMIN2, role="admin")
    seed_user(FRIEND, role="user")


def test_only_the_owner_until_switched_on(tmp_path, monkeypatch, trader):  # noqa: F811
    with running_worker(tmp_path, monkeypatch) as worker:
        worker.as_admin(monkeypatch, email=OWNER)        # OWNER is the owner (AGX_OWNER_EMAIL)
        with running_api(worker_port=worker.port) as api:
            owner_status, _ = api.get(ROUTE, headers=H(OWNER))
            admin_status, admin_body = api.get(ROUTE, headers=H(ADMIN2))
            friend_status, _ = api.get(ROUTE, headers=H(FRIEND))
            webull_status, _ = api.get(ROUTE + "/webull", headers=H(ADMIN2))
            start_status, start_body = api.post(ROUTE + "/start", {"ticker": "NVDA", "side": "CALL"}, headers=H(ADMIN2))
            _, me_owner = api.get("/api/auth/status", headers=H(OWNER))
            _, me_admin = api.get("/api/auth/status", headers=H(ADMIN2))
            # the settings list is the owner's alone
            no_status, _ = api.get(SETTINGS, headers=H(ADMIN2))
            list_status, listed = api.get(SETTINGS, headers=H(OWNER))
            # the owner switches the second admin and the friend on
            on_status, after_on = api.post(SETTINGS, {"email": ADMIN2, "allowed": True}, headers=H(OWNER))
            api.post(SETTINGS, {"email": FRIEND, "allowed": True}, headers=H(OWNER))
            admin_on, _ = api.get(ROUTE, headers=H(ADMIN2))
            friend_on, _ = api.get(ROUTE, headers=H(FRIEND))
            _, me_admin_on = api.get("/api/auth/status", headers=H(ADMIN2))
            # and off again
            api.post(SETTINGS, {"email": ADMIN2, "allowed": False}, headers=H(OWNER))
            admin_off, _ = api.get(ROUTE, headers=H(ADMIN2))
            # what is refused
            self_off, self_off_body = api.post(SETTINGS, {"email": OWNER, "allowed": False}, headers=H(OWNER))
            bad, _ = api.post(SETTINGS, {"email": FRIEND, "allowed": "yes"}, headers=H(OWNER))
            unknown, _ = api.post(SETTINGS, {"email": "nobody@example.com", "allowed": True}, headers=H(OWNER))
            not_owner, _ = api.post(SETTINGS, {"email": FRIEND, "allowed": False}, headers=H(ADMIN2))
            saved = feature_access.allowed_emails()                       # the scratch settings file
    assert owner_status == 200
    assert admin_status == 403 and admin_body["error"] == "Webull and Trade are switched off for this account."
    assert friend_status == 403 and webull_status == 403 and start_status == 403, start_body
    assert ticker_trader.current().snapshot()["runs"] == []          # the refused start never reached the trader
    assert me_owner["user"]["features"] == {"webullTrade": True, "isOwner": True}
    assert me_admin["user"]["features"] == {"webullTrade": False, "isOwner": False}
    assert no_status == 403 and list_status == 200 and listed["owner"] == OWNER
    rows = {r["email"]: r for r in listed["accounts"]}
    assert rows[OWNER]["allowed"] and rows[OWNER]["isOwner"] and not rows[ADMIN2]["allowed"] and not rows[FRIEND]["allowed"]
    assert on_status == 200 and {r["email"]: r["allowed"] for r in after_on["accounts"]}[ADMIN2] is True
    assert admin_on == 200 and friend_on == 200
    assert me_admin_on["user"]["features"]["webullTrade"] is True
    assert admin_off == 403
    assert self_off == 400 and self_off_body["error"] == "The owner always has Webull and Trade."
    assert bad == 400 and unknown == 400 and not_owner == 403
    assert saved == [FRIEND]
    assert not Path(feature_access.SETTINGS_PATH).exists() or FRIEND not in Path(feature_access.SETTINGS_PATH).read_text()  # live file untouched
