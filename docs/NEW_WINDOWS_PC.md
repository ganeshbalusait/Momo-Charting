# Running the app on a new Windows PC

GitHub has all of the app's code. It does **not** have your keys, logins or trading data, on purpose: the GitHub
repo is public, so anything there can be read by anyone. Those you bring over yourself.

## 1. Install two programs (once)

- **Python 3.12**: https://www.python.org/downloads/ (tick *Add python.exe to PATH* in the installer),
  or in PowerShell: `winget install Python.Python.3.12`
- **Node.js LTS (20 or newer)**: https://nodejs.org/, or `winget install OpenJS.NodeJS.LTS`

Also install **Git** (https://git-scm.com/download/win) if you want to download with `git clone`.

## 2. Download the app

Either `git clone https://github.com/ganeshbalusait/Momo-Charting.git`, or on GitHub press
*Code → Download ZIP* and unzip it. Use a folder path without odd characters, e.g. `C:\Trading\Momo-Charting`.

## 3. Double-click `Setup on a new PC.bat`

It checks Python and Node, installs everything the app uses, makes a `.env` settings file and builds the app.
It takes a few minutes the first time. If it says something is MISSING, install that and run it again.

## 4. Put your keys in `.env`

Open `.env` in Notepad and fill in your keys (Schwab, Alpaca, Webull, AI). Copy them from your old PC's `.env`
or your password manager. **Never put `.env` on GitHub, in email or in chat.** `docs/SETUP.md` explains where each
key comes from.

## 5. Sign in to Schwab once

Schwab logins belong to one PC, so the new PC signs in once: follow *TOS / Schwab market data* step 3 in
`docs/SETUP.md`, or use Settings → Schwab in the app.

## 6. Start it

Double-click `Start Trading App.bat`. The first start takes up to about three minutes; the app then opens at
http://127.0.0.1:5173/.

## What does not come over

- Your saved trades, scanner history and journals live in local files (`database/`, `artifacts/`). Copy those
  folders from the old PC if you want the history; the app also works without them and starts fresh.
- The 24/7 "keep running" task and the public website tunnel are set up separately (`RUN_24_7.md`).
- The app needs only one PC running it; on your phone, open the app's web address instead.
