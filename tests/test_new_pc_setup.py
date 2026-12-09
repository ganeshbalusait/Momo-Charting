"""New-PC setup (2026-12-08, his "All changes push it to GitHub so my app will work on any windows machine").

Unit: .gitignore keeps private files (keys, broker logins, trading data, temp files) out of GitHub even with "add
everything". Integration: the real setup script, run with -CheckOnly from a scratch copy of the folder, reports
what a new PC is missing and finds a Python 3.12 when there is one. The full install was run once by hand on a
fresh clone (it downloads packages, so it is not repeated here).
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SETUP = ROOT / "scripts" / "setup_new_pc.ps1"


def ignored(path: str) -> bool:
    return subprocess.run(["git", "-C", str(ROOT), "check-ignore", "-q", "--no-index", path]).returncode == 0


@pytest.mark.parametrize("path", [
    ".env",
    "artifacts/user_tokens/4daacde8.schwab_trading.json",
    "artifacts/user_chart_profiles/owner.json",
    "artifacts/schwab_token.json",
    "artifacts/.schwab_stream_chart_history.json-06c4yb8p.tmp",
    "artifacts/tmpzr19jxp6.tmp",
    "database/trades.db",
    "api_server.out.log",
    "frontend/node_modules/vite/package.json",
    ".venv/Scripts/python.exe",
])
def test_private_and_temporary_files_never_go_to_github(path):
    assert ignored(path), path


@pytest.mark.parametrize("path", [".env.example", "requirements.txt", "requirements-lock.txt", "scripts/setup_new_pc.ps1", "Setup on a new PC.bat",
                                  "docs/NEW_WINDOWS_PC.md", "frontend/pnpm-lock.yaml"])
def test_what_a_new_pc_needs_is_not_ignored(path):
    assert not ignored(path), path


def pins(path: Path) -> dict:
    out = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.split("#", 1)[0].strip()
        if "==" in line:
            name, ver = line.split("==", 1)
            out[name.strip().lower().replace("_", "-")] = ver.strip()
    return out


def test_requirements_match_the_proven_lock():
    """requirements.txt asked for cryptography 49.0.0, which the Webull SDK refuses (<43): a new PC could not install
    the app (found 2026-12-08 on a fresh clone). Every pin must be the version the running app has."""
    asked, locked = pins(ROOT / "requirements.txt"), pins(ROOT / "requirements-lock.txt")
    assert asked and len(locked) > len(asked)
    wrong = {name: (ver, locked.get(name)) for name, ver in asked.items() if locked.get(name) != ver}
    assert wrong == {}, wrong


def run_check(tmp_path: Path, env_extra: dict, path_value: str) -> subprocess.CompletedProcess:
    if not shutil.which("powershell.exe"):
        pytest.skip("Windows PowerShell only")
    (tmp_path / "scripts").mkdir()
    shutil.copy(SETUP, tmp_path / "scripts" / "setup_new_pc.ps1")
    shutil.copy(ROOT / ".env.example", tmp_path / ".env.example")
    (tmp_path / "frontend").mkdir()
    env = {k: v for k, v in os.environ.items() if k.upper() not in ("APP_PYTHON", "PATH")}
    env["PATH"] = path_value
    env.update(env_extra)
    return subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
                           str(tmp_path / "scripts" / "setup_new_pc.ps1"), "-CheckOnly"],
                          capture_output=True, text=True, timeout=120, env=env)


def test_check_only_on_a_bare_pc_says_what_to_install(tmp_path):
    system = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32")
    out = run_check(tmp_path, {}, system + os.pathsep + os.path.join(system, "WindowsPowerShell", "v1.0"))
    assert out.returncode == 2, out.stdout + out.stderr
    assert "MISSING  Python 3.12" in out.stdout and "python.org" in out.stdout
    assert "MISSING  Node 20 or newer" in out.stdout and "nodejs.org" in out.stdout
    assert "MISSING  .env" in out.stdout
    assert not (tmp_path / ".venv").exists() and not (tmp_path / ".env").exists(), "check-only changes nothing"


def test_check_only_finds_python_312_and_node(tmp_path):
    if sys.version_info[:2] != (3, 12):
        pytest.skip("needs the app's Python 3.12")
    if not shutil.which("node"):
        pytest.skip("node is not installed")
    out = run_check(tmp_path, {"APP_PYTHON": sys.executable}, os.environ.get("PATH", ""))
    assert out.returncode == 0, out.stdout + out.stderr
    assert "OK  Python 3.12" in out.stdout and "OK  Node" in out.stdout


def test_start_app_works_without_the_24_7_task():
    text = (ROOT / "scripts" / "start_app.ps1").read_text(encoding="utf-8")
    assert "No 24/7 task on this PC" in text and "npx vite --host 0.0.0.0 --port 5173" in text
