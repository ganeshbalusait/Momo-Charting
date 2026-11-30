# Chart news and earnings icons on every watchlist ticker (short design)

2026-11-29. Ganesh: "fix all the tickers earnings and news icon all".

## Why
After the watchlist pass (commits 4e8376be..ef220c61) a sweep of all 370
watchlist tickers still found charts with no E icon or no news bolt. He
wants every ticker's chart to carry its news and earnings like TradingView.

## What the sweep found (2026-11-29 evening)
1. Foreign filers (TSM, ASML, SPOT, NIO, SHEL, NOK, INFY, BUD, HSBC, CCJ ...)
   have no past E: only FMP has their history and FMP's free 250/day was used
   up that evening. Comes back when FMP resets. No code change; re-check.
2. Just-reported companies (GAP, ANF, DLTR, KSS, BBWI, AMC, LUNR ...) have no
   upcoming E: the next date is not announced yet.
3. HUT, GLXY (US SEC filers), CRML, NASA, ANT: no provider lists them.
4. Leveraged single-stock ETFs (AAPU, PALU, QBTX, SNOU, OKLL, RDTL, MSFU,
   TSLQ, CONL ...) have no news and no earnings of their own.

## Decisions (Ganesh, 2026-11-29)
- Leveraged ETF charts show the underlying stock's news and E icons
  ("The stock's"). The popup / card says whose they are.
- A company with no announced next date gets an estimated E ("Yes, marked
  estimated"): last report + 91 days, moved off a weekend, drawn faded and
  labelled "estimated date" in its card; replaced once a provider gives a date.

## Approaches considered
- ETFs: (a) map ETF -> stock with the app's existing DEFAULT_OPTION_UNDERLYING_MAP
  (chosen: already curated, used by the options side); (b) parse fund names
  from a provider (no free source; guesswork). Leave empty: rejected by Ganesh.
- Estimated date: (a) last report + 91 days (chosen: TradingView-like, needs no
  source); (b) same quarter last year + 364 days (needs a year of history,
  missing for many); (c) only real dates: rejected by Ganesh.
- HUT/GLXY: ask the SEC for past reports even when no provider lists the
  company (only when the SEC knows the ticker as a company; funds have no
  2.02 filings so give nothing).

## Goals / non-goals
- Goal: every watchlist company or leveraged ETF shows a news bolt and E icons
  when any free source has them.
- Non-goal: earnings for funds / index ETFs (QQQ, SOXL, GLD ...): they do not
  report. Non-goal: a 6-K reader for foreign filers (FMP covers them).
- Anti-goal: an estimated date shown as if confirmed; an ETF's icons shown as
  if the ETF's own; more FMP calls (250/day).

## Left to the builder
Where the ETF mapping is applied (server, one place for news and earnings);
the payload field naming the underlying; the exact faded style.
