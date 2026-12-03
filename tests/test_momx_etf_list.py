"""momx/etf_list.py - "use only stocks": no rule fires on an ETF (2026-09-27)."""
from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

from momx import etf_list, market_turn, momox_aplus, option_track, strategy

NASDAQ = "Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares\n" + "\n".join(
    [f"S{i}|Stock {i}|Q|N|N|100|N|N" for i in range(1200)]
    + ["IBIT|iShares Bitcoin Trust ETF|G|N|N|100|Y|N", "TQQQ|ProShares UltraPro QQQ|G|N|N|100|Y|N",
       "AAPL|Apple Inc. - Common Stock|Q|N|N|40|N|N"]) + "\nFile Creation Time: x||||||\n"
OTHER = "ACT Symbol|Security Name|Exchange|CQS Symbol|ETF|Round Lot Size|Test Issue|NASDAQ Symbol\n" + "\n".join(
    [f"O{i}|Other {i}|N|O{i}|N|100|N|O{i}" for i in range(1200)]
    + ["DRAM|Roundhill Memory ETF|Z|DRAM|Y|100|N|DRAM", "UMAC|Unusual Machines, Inc. Common Stock|A|UMAC|N|100|N|UMAC"])


def seeded(tmp_path, monkeypatch):
    monkeypatch.setenv("AGX_MOMX_ETF_PATH", str(tmp_path / "etf.json"))
    monkeypatch.setenv("AGX_MOMX_ETF_REFRESH", "0")
    assert etf_list.refresh(fetch=lambda url: NASDAQ if "nasdaqlisted" in url else OTHER)


def test_official_flag_not_the_industry_label(tmp_path, monkeypatch):
    seeded(tmp_path, monkeypatch)
    assert etf_list.is_etf("IBIT") is True and etf_list.is_etf("DRAM") is True and etf_list.is_etf("tqqq") is True
    assert etf_list.is_etf("AAPL") is False and etf_list.is_etf("UMAC") is False
    assert etf_list.is_etf("ZZZQ") is None          # not listed = unknown, not excluded


def test_the_list_file_is_not_checked_on_disk_for_every_headline(tmp_path, monkeypatch):
    """2026-11-30: a chart's headlines ran off_topic on each of hundreds of headlines, and each call checked the
    list's file on disk twice (security_name, is_etf): about 3 s of PLTR's chart load."""
    seeded(tmp_path, monkeypatch)
    from pathlib import Path

    checks = []
    real_stat = Path.stat

    def counted(self, *args, **kwargs):
        if self.name == "etf.json":
            checks.append(1)
        return real_stat(self, *args, **kwargs)

    assert etf_list.is_etf("IBIT") is True                     # loaded once
    monkeypatch.setattr(Path, "stat", counted)
    for _ in range(500):
        assert etf_list.security_name("AAPL") == "Apple Inc. - Common Stock" and etf_list.is_etf("AAPL") is False
    assert len(checks) <= 1


def test_a_new_download_is_used_at_once(tmp_path, monkeypatch):
    seeded(tmp_path, monkeypatch)
    assert etf_list.is_etf("NEWX") is None
    assert etf_list.refresh(fetch=lambda url: (NASDAQ + "NEWX|New Fund ETF|G|N|N|100|Y|N\n") if "nasdaqlisted" in url else OTHER)
    assert etf_list.is_etf("NEWX") is True


def test_a_bad_download_keeps_the_old_copy(tmp_path, monkeypatch):
    seeded(tmp_path, monkeypatch)
    assert etf_list.refresh(fetch=lambda url: "<html>error</html>") is False
    assert etf_list.is_etf("IBIT") is True


def test_mark_stamps_only_etf_rows(tmp_path, monkeypatch):
    seeded(tmp_path, monkeypatch)
    payload = {"rows": [{"symbol": "IBIT", "industry": "Crypto"}, {"symbol": "AAPL"}], "rest": [{"symbol": "DRAM", "industry": "Semis"}]}
    etf_list.mark(payload)
    assert payload["rows"][0]["etf"] is True and "etf" not in payload["rows"][1] and payload["rest"][0]["etf"] is True


def test_the_rules_skip_etf_rows():
    now = datetime(2026, 9, 28, 10, 0, tzinfo=ZoneInfo("America/New_York"))
    etf = {"symbol": "DRAM", "etf": True, "industry": "Semis", "grade": {"letter": "A+"},
           "m5": {"gapGo": {"goAt": now.timestamp() - 1200}}, "adx": {"30m": {"plus": 30, "minus": 10}},
           "momoxAPlus": {"at": "x"}}
    assert strategy.evaluate(etf, now) == {"v2": False, "v3": False, "daily2": False}
    assert momox_aplus.is_etf(etf) is True
    assert option_track.fired(etf, False, now) == []
    assert option_track.fired(dict(etf, etf=False), False, now)[:1] == ["go"]


def test_cash_indexes_count_as_etfs_so_no_rule_trades_them():
    """Ganesh 2026-10-11: SPX on the Watchlist - "It's a etf", "don't trade SPX bot"."""
    from momx import etf_list
    for symbol in ("SPX", "$SPX", "NDX", "RUT", "VIX"):
        assert etf_list.is_etf(symbol) is True
    payload = {"rows": [{"symbol": "SPX"}, {"symbol": "AAPL"}], "rest": []}
    etf_list.mark(payload)
    assert payload["rows"][0].get("etf") is True
    assert not payload["rows"][1].get("etf")


def test_the_bot_trades_spy_and_qqq_but_no_other_etf_or_index():
    """Ganesh 2026-10-11: "Trade spy/qqq in etf in bot" / "don't trade SPX bot"."""
    from momx import option_track
    assert option_track._etf_excluded({"symbol": "SPY", "etf": True}) is False
    assert option_track._etf_excluded({"symbol": "QQQ", "etf": True}) is False
    assert option_track._etf_excluded({"symbol": "SPX", "etf": True}) is True
    assert option_track._etf_excluded({"symbol": "SOXL", "etf": True}) is True
    assert option_track._etf_excluded({"symbol": "AAPL"}) is False


def test_a_stuck_lock_never_freezes_the_readers(tmp_path, monkeypatch):
    """2026-12-03 18:00 ET: Long Term sat on "Loading Long Term..." - the server's ETF-list lock was held and never
    let go, and 219 threads (Long Term, news, AGX Flow, LEAP OI) waited on it for ever. Readers take no lock now."""
    import threading
    import time

    seeded(tmp_path, monkeypatch)
    assert etf_list.is_etf("IBIT") is True                # list read once
    etf_list._LOCK.acquire()                              # someone holds the lock and never lets go
    try:
        answers = {}

        def read():
            answers["etf"] = etf_list.is_etf("IBIT")
            answers["stock"] = etf_list.is_etf("AAPL")
            answers["name"] = etf_list.security_name("AAPL")
            etf_list.mark({"rows": [{"symbol": "DRAM"}]})
            answers["done"] = True

        t0 = time.monotonic()
        reader = threading.Thread(target=read, daemon=True)
        reader.start()
        reader.join(timeout=3)
        assert answers.get("done"), "a reader waited on the held lock"
        assert time.monotonic() - t0 < 3
        assert answers["etf"] is True and answers["stock"] is False
        assert answers["name"] == "Apple Inc. - Common Stock"
    finally:
        etf_list._LOCK.release()


def test_a_stuck_lock_still_lets_a_new_download_be_read(tmp_path, monkeypatch):
    """A fresh download is picked up even while the lock is held (the file check needs no lock)."""
    seeded(tmp_path, monkeypatch)
    assert etf_list.is_etf("NEWETF") is None
    etf_list._LOCK.acquire()
    try:
        other = NASDAQ.replace("AAPL|Apple", "NEWETF|New Fund ETF|G|N|N|100|Y|N\nAAPL|Apple")
        assert etf_list.refresh(fetch=lambda url: other if "nasdaqlisted" in url else OTHER)
        assert etf_list.is_etf("NEWETF") is True
    finally:
        etf_list._LOCK.release()
