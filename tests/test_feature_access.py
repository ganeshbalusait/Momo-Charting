"""Unit: who may use the Webull features and the chart Trade (2026-12-02, Ganesh: "Webull features and trade turn
off the users only allow to me for now, in settings our app give me option to enable the features")."""
from __future__ import annotations

import sqlite3

import pytest

import feature_access


@pytest.fixture
def db(tmp_path, monkeypatch):
    path = tmp_path / "users.db"
    con = sqlite3.connect(path)
    con.execute("create table app_users (id text, email text, display_name text, role text, is_active integer, created_at text)")
    con.executemany("insert into app_users values (?,?,?,?,?,?)", [
        ("1", "owner@example.com", "Owner", "admin", 1, "2026-01-01T00:00:00"),
        ("2", "second-admin@example.com", "Second", "admin", 1, "2026-02-01T00:00:00"),
        ("3", "friend@example.com", "Friend", "user", 1, "2026-03-01T00:00:00"),
        ("4", "gone@example.com", "Gone", "user", 0, "2026-04-01T00:00:00"),
        ("5", "old-admin@example.com", "Old", "admin", 0, "2025-01-01T00:00:00"),
    ])
    con.commit()
    con.close()
    monkeypatch.setattr(feature_access, "DATABASE_PATH", path)
    monkeypatch.setattr(feature_access, "SETTINGS_PATH", tmp_path / "feature_access.json")
    monkeypatch.delenv("AGX_OWNER_EMAIL", raising=False)
    feature_access.clear_cache()
    return path


def test_the_owner_is_the_first_active_admin(db):
    # the same account the app already runs market data on (earliest active admin); a switched-off older admin is not it
    assert feature_access.owner_email() == "owner@example.com"


def test_only_the_owner_may_trade_by_default(db):
    assert feature_access.can_trade("owner@example.com") is True
    assert feature_access.can_trade("OWNER@example.com ") is True
    for email in ("second-admin@example.com", "friend@example.com", "gone@example.com", "", None, "stranger@example.com"):
        assert feature_access.can_trade(email) is False, email


def test_the_owner_can_switch_an_account_on_and_off(db):
    feature_access.set_allowed("friend@example.com", True)
    feature_access.set_allowed("Second-Admin@example.com", True)
    assert feature_access.can_trade("friend@example.com") and feature_access.can_trade("second-admin@example.com")
    feature_access.set_allowed("friend@example.com", False)
    assert feature_access.can_trade("friend@example.com") is False
    assert feature_access.can_trade("second-admin@example.com") is True
    assert feature_access.allowed_emails() == ["second-admin@example.com"]


def test_a_switched_off_account_never_trades_even_if_allowed(db):
    feature_access.set_allowed("gone@example.com", True)
    assert feature_access.can_trade("gone@example.com") is False


def test_the_owner_cannot_be_switched_off_and_unknown_accounts_are_refused(db):
    with pytest.raises(ValueError):
        feature_access.set_allowed("owner@example.com", False)
    with pytest.raises(ValueError):
        feature_access.set_allowed("stranger@example.com", True)
    assert feature_access.can_trade("owner@example.com") is True


def test_accounts_list_for_the_settings_page(db):
    feature_access.set_allowed("friend@example.com", True)
    rows = feature_access.accounts()
    assert [(r["email"], r["role"], r["allowed"], r["isOwner"]) for r in rows] == [
        ("owner@example.com", "admin", True, True),
        ("second-admin@example.com", "admin", False, False),
        ("friend@example.com", "user", True, False),
    ]


def test_what_the_screen_is_told(db):
    assert feature_access.public("owner@example.com") == {"webullTrade": True, "isOwner": True}
    assert feature_access.public("friend@example.com") == {"webullTrade": False, "isOwner": False}


def test_a_broken_settings_file_or_database_falls_back_to_owner_only(db, monkeypatch):
    feature_access.SETTINGS_PATH.write_text("{not json", encoding="utf-8")
    assert feature_access.can_trade("owner@example.com") is True
    assert feature_access.can_trade("friend@example.com") is False
    monkeypatch.setattr(feature_access, "DATABASE_PATH", db.parent / "missing.db")
    feature_access.clear_cache()
    assert feature_access.can_trade("owner@example.com") is False      # no database: nobody, never everybody


def test_an_owner_named_in_the_environment_wins(db, monkeypatch):
    monkeypatch.setenv("AGX_OWNER_EMAIL", "Second-Admin@example.com")
    feature_access.clear_cache()
    assert feature_access.owner_email() == "second-admin@example.com"
    assert feature_access.can_trade("owner@example.com") is False
