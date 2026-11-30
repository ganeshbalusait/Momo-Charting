"""Company financials for the chart's earnings popup (2026-11-29, Ganesh, from a
TradingView screenshot: "I want like this and futures earnings also").

This module is the logic behind GET /api/chart-financials: revenue, net income,
earnings per share, assets and liabilities by fiscal year and by fiscal quarter,
what analysts expected, and the reports still to come.

Where each number comes from:

* SEC filings (free, every US filer): the reported figures of each year (10-K)
  and quarter (10-Q). A 10-Q carries the three months and the year so far;
  there is no fourth-quarter filing, so the fourth quarter is the year minus
  its first three quarters.
* The earnings rows the chart already has (chart_events.merge_earnings): the
  report date and time of day, the EPS the estimate is compared with, the
  estimates, and the next reports.
* Finnhub's last four quarters: EPS against the estimate where the earnings
  rows have none.
* FMP's yearly analyst estimates, for the few big tickers its free plan covers.

No network at import and no I/O of its own: the SEC record, the earnings rows
and the provider request are handed in. Informational only: nothing here feeds
a scanner or a trading decision.
"""

from __future__ import annotations

import statistics
from calendar import monthrange
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable
from urllib.parse import urlencode

import chart_events

ANNUAL_YEARS = 6
FUTURE_YEARS = 3
QUARTERS_SHOWN = 8
UPCOMING_QUARTERS = 2

# A report belongs to the quarter that ended at most this long before it.
REPORT_AFTER_QUARTER_DAYS = 100
# The same, when the provider also names the fiscal quarter (a late filer).
REPORT_AFTER_NAMED_QUARTER_DAYS = 130
# FMP dates a fiscal year a few days off the company's real year end.
SAME_YEAR_END_DAYS = 20

QUARTER_DAYS = (80, 100)
YEAR_DAYS = (350, 380)
ANNUAL_FORMS = ("10-K", "10-KT", "20-F", "40-F")  # as a prefix: also 10-K/A, 20-F/A
# A later figure within this share of the earlier one, written with fewer digits, is the earlier one rounded off.
ROUNDED_COPY_WITHIN = 0.01
# Two quarter ends this far apart are neighbours (a 12-week quarter is 84 days, a 16-week one 112).
NEIGHBOUR_QUARTER_DAYS = (60, 130)
# A company never reports twice this close together: two such dates to come are one report.
SAME_UPCOMING_REPORT_DAYS = 45
# An annual report is at the SEC within about four months of the year end (a 10-K in two
# or three, a foreign company's 20-F in four).
YEAR_REPORT_WAIT_DAYS = 120
SHARE_TAGS = ("WeightedAverageNumberOfDilutedSharesOutstanding",)

REVENUE_TAGS = {
    "us-gaap": (
        "Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax",
        "RevenueFromContractWithCustomerIncludingAssessedTax", "SalesRevenueNet", "RevenuesNetOfInterestExpense",
    ),
    "ifrs-full": ("Revenue", "RevenueFromContractsWithCustomers"),
}
INCOME_TAGS = {
    "us-gaap": ("NetIncomeLoss", "ProfitLoss"),
    "ifrs-full": ("ProfitLossAttributableToOwnersOfParent", "ProfitLoss"),
}
EPS_TAGS = {
    "us-gaap": ("EarningsPerShareDiluted", "EarningsPerShareBasicAndDiluted", "EarningsPerShareBasic"),
    "ifrs-full": ("DilutedEarningsLossPerShare", "BasicAndDilutedEarningsLossPerShare", "BasicEarningsLossPerShare"),
}
ASSET_TAGS = {"us-gaap": ("Assets",), "ifrs-full": ("Assets",)}
LIABILITY_TAGS = {"us-gaap": ("Liabilities",), "ifrs-full": ("Liabilities",)}
# Some companies only tag the balance sheet total and equity: liabilities = total - equity.
TOTAL_TAGS = {"us-gaap": ("LiabilitiesAndStockholdersEquity",), "ifrs-full": ("EquityAndLiabilities",)}
EQUITY_TAGS = {
    "us-gaap": ("StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest", "StockholdersEquity"),
    "ifrs-full": ("Equity",),
}

NUMBER_FIELDS = (
    "revenue", "netIncome", "netMarginPct", "eps", "epsEstimate", "revenueEstimate",
    "epsSurprisePct", "revenueSurprisePct", "assets", "liabilities", "analysts",
)


# ---- small helpers -----------------------------------------------------------


def _day(value: object) -> date | None:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value or "")[:10])
    except ValueError:
        return None


def _num(value: object) -> float | None:
    if value in (None, "") or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number == number and abs(number) != float("inf") else None


def _whole(value: object) -> int | None:
    number = _num(value)
    return int(number) if number is not None and number == int(number) else None


NOT_COMPARABLE = 0.15
NEXT_YEAR_WITHIN_DAYS = 400


def _pct(actual: float | None, estimate: float | None) -> float | None:
    """How far the reported figure is from the estimate, in percent (2 decimals)."""
    if actual is None or estimate in (None, 0):
        return None
    return round((actual - estimate) / abs(estimate) * 100.0, 2)


def _margin(income: float | None, revenue: float | None) -> float | None:
    if income is None or revenue is None or revenue <= 0:
        return None
    return round(income / revenue * 100.0, 1)


def _is_month_end(day: date) -> bool:
    return day.day == monthrange(day.year, day.month)[1]


def _shift_months(day: date, months: int) -> date:
    """The last day of the month ``months`` after ``day``'s month."""
    index = day.year * 12 + (day.month - 1) + months
    year, month = divmod(index, 12)
    return date(year, month + 1, monthrange(year, month + 1)[1])


def step_quarters(end: date, steps: int, month_end: bool) -> date:
    """The quarter end ``steps`` quarters after ``end``: three months for a
    company that closes its books on the last day of a month, thirteen weeks
    for one that closes on a weekday (NVDA, LITE)."""
    if month_end:
        return _shift_months(end, 3 * steps)
    return end + timedelta(days=91 * steps)


def shift_years(end: date, years: int) -> date:
    try:
        return end.replace(year=end.year + years)
    except ValueError:  # 29 February
        return end.replace(year=end.year + years, day=28)


# ---- SEC companyfacts -> periods ---------------------------------------------


def _unit_rows(group: object, tag: str, unit: str) -> list[dict]:
    node = group.get(tag) if isinstance(group, dict) else None
    units = node.get("units") if isinstance(node, dict) else None
    rows = units.get(unit) if isinstance(units, dict) else None
    if not isinstance(rows, list):
        return []
    # Proxy statements (DEF 14A, PRE 14A) repeat the year's figures in their pay tables, often
    # in millions and filed after the annual report (ANET: 3511 for 3,511,400,000). Not a report.
    return [
        row for row in rows
        if isinstance(row, dict) and not str(row.get("form") or "").strip().upper().startswith(("DEF", "PRE"))
    ]


def _digits(value: float) -> int:
    """How many significant digits a figure is written with (58,471,000,000 has five; 58,500,000,000 three)."""
    return len(f"{abs(value):.4f}".replace(".", "").strip("0"))


def _rounded_copy(later: float, earlier: float) -> bool:
    """Is ``later`` only ``earlier`` rounded off? A proxy statement repeats the
    year's profit in round billions months after the annual report (JPM)."""
    if not earlier or later == earlier:
        return False
    return abs(later - earlier) / abs(earlier) < ROUNDED_COPY_WITHIN and _digits(later) < _digits(earlier)


def _newest(rows: list[dict], key: Callable[[dict], Any]) -> dict[Any, dict]:
    """One fact per period: when several filings report the same period, the
    latest filed wins (a restatement), unless it is only the earlier figure
    rounded off."""
    best: dict[Any, dict] = {}
    for row in sorted(rows, key=lambda item: str(item.get("filed") or "")):
        slot = key(row)
        value = _num(row.get("val"))
        if slot is None or value is None:
            continue
        held = best.get(slot)
        if held is None or not _rounded_copy(value, float(held["val"])):
            best[slot] = row
    return best


def _from_annual_report(row: dict) -> bool:
    return str(row.get("form") or "").upper().startswith(ANNUAL_FORMS) or str(row.get("fp") or "").upper() == "FY"


# ---- stock splits ------------------------------------------------------------


def split_events(group: object, per_share_unit: str) -> list[tuple[str, str, float]]:
    """The company's stock splits, read from its own filings:
    [(last filing date before the split, first filing date after it, ratio)].

    After a split a company restates the per-share figures of the periods its
    next reports repeat: the same period, the same tag, a later filing, and the
    EPS is a clean fraction of what it was (NFLX's 2024 went from 19.83 to
    1.98). The same split seen through several periods is one split, its dates
    narrowed. When both filings also give the diluted share count of the
    period, the count must move the other way, else it is a restatement and
    not a split. Same method as long_term.edgar.split_events (which reads
    annual reports only; the quarterly ones date the split to the quarter).
    """
    from long_term import edgar

    shares: dict[tuple, float] = {}
    for tag in SHARE_TAGS:
        for row in _unit_rows(group, tag, "shares"):
            period, count = _period(row), _num(row.get("val"))
            if period is not None and count:
                shares.setdefault((period, str(row.get("filed") or "")), count)
    events: list[list] = []
    for tag in EPS_TAGS["us-gaap"] + EPS_TAGS["ifrs-full"]:
        by_period: dict[tuple, dict[str, float]] = {}
        for row in _unit_rows(group, tag, per_share_unit):
            period, value, filed = _period(row), _num(row.get("val")), str(row.get("filed") or "")
            if period is not None and value is not None and filed:
                by_period.setdefault(period, {})[filed] = value
        for period, filings in by_period.items():
            dates = sorted(filings)
            for before, after in zip(dates, dates[1:]):
                old, new = filings[before], filings[after]
                if min(abs(old), abs(new)) < edgar.SPLIT_MIN_EPS:
                    continue  # cents: rounding alone moves the ratio
                ratio = edgar._clean(new / old)
                if ratio is None or ratio == 1.0:
                    continue
                count_before, count_after = shares.get((period, before)), shares.get((period, after))
                if count_before and count_after and abs((count_after / count_before) * ratio - 1.0) > edgar.SPLIT_TOL:
                    continue
                for event in events:
                    if event[2] == ratio and max(event[0], before) < min(event[1], after):
                        event[0], event[1] = max(event[0], before), min(event[1], after)
                        break
                else:
                    events.append([before, after, ratio])
    return edgar._drop_composites(sorted((low, high, ratio) for low, high, ratio in events))


def _split_factor(events: list[tuple[str, str, float]], filed: object) -> float:
    """What a per-share figure filed on ``filed`` is multiplied by to be on today's share basis."""
    if not events:
        return 1.0
    from long_term import edgar

    return edgar.factor_at(events, str(filed or ""))


def _period(row: dict) -> tuple[date, date] | None:
    start, end = _day(row.get("start")), _day(row.get("end"))
    return (start, end) if start is not None and end is not None and end > start else None


def _length(period: tuple[date, date]) -> int:
    return (period[1] - period[0]).days + 1


def _flows(
    group: object, tags: tuple[str, ...], unit: str, *, larger: bool, splits: list[tuple[str, str, float]] | None = None,
) -> tuple[dict, dict]:
    """(quarters, years) of one income-statement figure: {period end: (value, period start)}.

    Several tags can carry the figure (a company changes its revenue tag over
    the years, and some tag one period twice). ``larger`` keeps the bigger
    value for a period two tags both report (revenue: one of them is usually a
    part of the other); otherwise the first tag listed wins.

    About twelve months is a fiscal year only when an annual report says so:
    some companies put "the last twelve months" in every 10-Q (AMZN), and
    those are not years. ``splits`` (per-share figures only) puts every value
    on today's share basis.
    """
    quarters: dict[date, tuple[float, date]] = {}
    years: dict[date, tuple[float, date]] = {}
    for tag in tags:
        tagged = _unit_rows(group, tag, unit)
        fiscal_years = {_period(row) for row in tagged if _from_annual_report(row)}
        for period, row in _newest(tagged, _period).items():
            days = _length(period)
            if QUARTER_DAYS[0] <= days <= QUARTER_DAYS[1]:
                book = quarters
            elif YEAR_DAYS[0] <= days <= YEAR_DAYS[1]:
                if period not in fiscal_years:
                    continue  # twelve months so far, from a quarterly report
                book = years
            else:
                continue  # the year so far (6 or 9 months)
            value = float(row["val"])
            factor = _split_factor(splits or [], row.get("filed"))
            if factor != 1.0:
                value = round(value * factor, 4)
            held = book.get(period[1])
            if held is None or (larger and abs(value) > abs(held[0])):
                book[period[1]] = (value, period[0])
    return quarters, years


def _instants(group: object, tags: tuple[str, ...], unit: str) -> dict[date, float]:
    out: dict[date, float] = {}
    for tag in tags:
        for end, row in _newest(_unit_rows(group, tag, unit), lambda item: _day(item.get("end"))).items():
            out.setdefault(end, float(row["val"]))
    return out


def _add_fourth_quarters(
    quarters: dict, years: dict, *, digits: int | None = None, accept: Callable[[date, float], bool] | None = None,
) -> None:
    """The fourth quarter = the year minus its first three (only when all three are there)."""
    for year_end, (total, year_start) in years.items():
        if any(abs((end - year_end).days) <= 10 for end in quarters):
            continue  # the company tagged its fourth quarter itself
        inside = [end for end in quarters if year_start + timedelta(days=60) < end < year_end - timedelta(days=60)]
        if len(inside) != 3:
            continue
        value = total - sum(quarters[end][0] for end in inside)
        value = round(value, digits) if digits is not None else value
        if accept is not None and not accept(year_end, value):
            continue
        quarters[year_end] = (value, max(inside) + timedelta(days=1))


def _one_share_basis(eps: float, income: float | None, year_eps: float | None, year_income: float | None) -> bool:
    """Does a fourth-quarter EPS worked out as "the year minus three quarters"
    fit the profit of that quarter? It does not when the year and its quarters
    were filed on two share counts (a split the record does not show): then
    the EPS has the wrong sign or implies a share count nowhere near the
    year's. With no profit figures to check against, it is taken as it is."""
    if income is None or not year_eps or not year_income:
        return True
    if abs(eps) < 0.05 or abs(year_eps) < 0.05:
        return True  # cents: too small to judge
    if (eps > 0) != (income > 0):
        return False
    return 0.5 <= (income / eps) / (year_income / year_eps) <= 2.0


def _fiscal_years(group: object, tags: tuple[str, ...], unit: str, year_ends: list[date]) -> dict[date, int]:
    """Each fiscal year's number, from the company's own annual report: the
    ``fy`` of the first annual filing that reported that year (a later 10-K
    repeats the year as a comparison, under its own later ``fy``)."""
    first: dict[date, tuple[str, int]] = {}
    for tag in tags:
        for row in _unit_rows(group, tag, unit):
            period = _period(row)
            fiscal_year = _whole(row.get("fy"))
            form = str(row.get("form") or "").upper()
            filed = str(row.get("filed") or "")
            if period is None or fiscal_year is None or not form.startswith(ANNUAL_FORMS):
                continue
            if not YEAR_DAYS[0] <= _length(period) <= YEAR_DAYS[1]:
                continue
            filed_day = _day(filed)
            # Its own report comes within months of the year end, never a year later.
            if filed_day is None or not 0 <= (filed_day - period[1]).days <= 250:
                continue
            held = first.get(period[1])
            if held is None or filed < held[0]:
                first[period[1]] = (filed, fiscal_year)
    known = {end: fiscal_year for end, (_filed, fiscal_year) in first.items()}
    offsets = [fiscal_year - end.year for end, fiscal_year in known.items()]
    usual = statistics.mode(offsets) if offsets else 0
    return {end: known.get(end, end.year + usual) for end in year_ends}


def _currency(facts: dict, namespace: str) -> str:
    """The currency the company reports in: the one most of its revenue and profit facts carry."""
    group = facts.get(namespace) or {}
    counts: dict[str, int] = {}
    for tag in REVENUE_TAGS[namespace] + INCOME_TAGS[namespace]:
        node = group.get(tag)
        units = node.get("units") if isinstance(node, dict) else None
        for unit, rows in (units.items() if isinstance(units, dict) else []):
            if "/" in str(unit) or not isinstance(rows, list):
                continue
            counts[str(unit)] = counts.get(str(unit), 0) + len(rows)
    if not counts:
        return ""
    # The most used one, also under US-GAAP tags: BABA files in yuan and adds a
    # dollar "convenience translation" of the latest year beside it.
    return max(counts, key=lambda unit: (counts[unit], unit == "USD"))


def sec_periods(company_facts: object) -> dict:
    """An SEC companyfacts record -> the company's fiscal years and quarters.

    Returns {"name", "currency", "annual", "quarterly"}; each row has
    periodEnd (a date), revenue, netIncome, eps (diluted, as filed), assets and
    liabilities, any of them None; an annual row also has fiscalYear. Never
    raises: a company with odd tags gives what can be given, an unreadable
    record gives empty lists.
    """
    empty = {"name": "", "currency": "", "annual": [], "quarterly": []}
    if not isinstance(company_facts, dict):
        return empty
    facts = company_facts.get("facts")
    if not isinstance(facts, dict):
        return empty
    try:
        return _sec_periods(str(company_facts.get("entityName") or ""), facts)
    except Exception:  # noqa: BLE001 - an odd record shows nothing, never an error page
        return {**empty, "name": str(company_facts.get("entityName") or "")}


def _sec_periods(name: str, facts: dict) -> dict:
    def weight(namespace: str) -> int:
        group = facts.get(namespace)
        if not isinstance(group, dict):
            return 0
        return sum(1 for tag in REVENUE_TAGS[namespace] + INCOME_TAGS[namespace] if tag in group)

    namespace = max(("us-gaap", "ifrs-full"), key=weight)
    if not weight(namespace):
        return {"name": name, "currency": "", "annual": [], "quarterly": []}
    group = facts[namespace]
    unit = _currency(facts, namespace)
    per_share = f"{unit}/shares"

    revenue_q, revenue_y = _flows(group, REVENUE_TAGS[namespace], unit, larger=True)
    income_q, income_y = _flows(group, INCOME_TAGS[namespace], unit, larger=False)
    eps_q, eps_y = _flows(group, EPS_TAGS[namespace], per_share, larger=False, splits=split_events(group, per_share))
    _add_fourth_quarters(revenue_q, revenue_y)
    _add_fourth_quarters(income_q, income_y)

    def fits(year_end: date, eps: float) -> bool:
        income, year_income = income_q.get(year_end), income_y.get(year_end)
        return _one_share_basis(
            eps, income[0] if income else None, eps_y[year_end][0], year_income[0] if year_income else None,
        )

    _add_fourth_quarters(eps_q, eps_y, digits=2, accept=fits)

    assets = _instants(group, ASSET_TAGS[namespace], unit)
    liabilities = _instants(group, LIABILITY_TAGS[namespace], unit)
    totals = _instants(group, TOTAL_TAGS[namespace], unit)
    equity = _instants(group, EQUITY_TAGS[namespace], unit)

    def balance(end: date) -> tuple[float | None, float | None]:
        owed = liabilities.get(end)
        if owed is None and end in totals and end in equity:
            owed = totals[end] - equity[end]
        return assets.get(end, totals.get(end)), owed

    def rows(revenue: dict, income: dict, eps: dict) -> list[dict]:
        out = []
        for end in sorted(set(revenue) | set(income) | set(eps)):
            total_assets, owed = balance(end)
            out.append({
                "periodEnd": end,
                "revenue": revenue[end][0] if end in revenue else None,
                "netIncome": income[end][0] if end in income else None,
                "eps": round(eps[end][0], 2) if end in eps else None,
                "assets": total_assets,
                "liabilities": owed,
            })
        return out

    annual = rows(revenue_y, income_y, eps_y)
    numbers = _fiscal_years(
        group, REVENUE_TAGS[namespace] + INCOME_TAGS[namespace], unit, [row["periodEnd"] for row in annual],
    )
    for row in annual:
        row["fiscalYear"] = numbers[row["periodEnd"]]
    return {"name": name, "currency": unit, "annual": annual, "quarterly": rows(revenue_q, income_q, eps_q)}


# ---- fiscal labels -----------------------------------------------------------


def fiscal_position(period_end: date, year_ends: list[tuple[date, int]]) -> tuple[int, int] | None:
    """(fiscal year, quarter 1-4) of a quarter end, from its distance to the
    nearest known fiscal year end. NVDA's year ends late January, so its
    quarter ending 2026-10-25 is Q3 of fiscal 2027."""
    if not year_ends:
        return None
    nearest, fiscal_year = min(year_ends, key=lambda item: abs((period_end - item[0]).days))
    quarters_after = round((period_end - nearest).days / 91.3125)
    return fiscal_year + -(-quarters_after // 4), (quarters_after - 1) % 4 + 1


def _calendar_position(period_end: date) -> tuple[int, int]:
    return period_end.year, (period_end.month - 1) // 3 + 1


def _quarter_label(fiscal_year: int, quarter: int) -> str:
    return f"Q{quarter} FY{fiscal_year}"


# ---- joining the earnings rows -------------------------------------------------


def _has_results(row: dict) -> bool:
    return _num(row.get("epsActual")) is not None or _num(row.get("revenueActual")) is not None


def _earnings_rows(rows: object, today: date) -> tuple[list[dict], list[dict]]:
    """(past reports, reports to come), each oldest first."""
    past: list[dict] = []
    upcoming: list[dict] = []
    for row in rows if isinstance(rows, (list, tuple)) else []:
        day = _day(row.get("date")) if isinstance(row, dict) else None
        if day is None:
            continue
        item = {**row, "day": day}
        if row.get("upcoming") or (day >= today and not _has_results(row)):
            if day >= today:
                upcoming.append(item)
        elif day <= today:
            past.append(item)
    past.sort(key=lambda item: item["day"])
    upcoming.sort(key=lambda item: item["day"])
    return past, upcoming


def _before_report(day: date) -> date:
    """With no filing to go by: the last month end at least two weeks before the report."""
    return _shift_months(day - timedelta(days=14), -1)


def _timing(report: dict | None) -> tuple[str, str]:
    code = str((report or {}).get("timingCode") or "tbd").strip().lower()
    code = code if code in chart_events.TIMING_LABELS else "tbd"
    return code, chart_events.TIMING_LABELS.get(code, "Time not confirmed")


def build_quarterly(sec: dict, earnings: object, finnhub_quarters: object = None, *, today: date, symbol: str = "") -> list[dict]:
    """Every known quarter, oldest first: the filed ones, a reported one whose
    10-Q is not at the SEC yet, then the reports to come (estimate rows). Not
    cut to the last eight here (the yearly EPS needs them all)."""
    ticker = chart_events.clean_symbol(symbol)
    year_ends = [(row["periodEnd"], row["fiscalYear"]) for row in sec.get("annual") or []]

    def position(end: date, report: dict | None = None) -> tuple[int, int]:
        named = (_whole((report or {}).get("fiscalYear")), _whole((report or {}).get("fiscalQuarter")))
        found = fiscal_position(end, year_ends)
        if found is not None:
            return found
        if named[0] is not None and named[1] in (1, 2, 3, 4):
            return named  # type: ignore[return-value]
        return _calendar_position(end)

    quarters: list[dict] = []
    for row in sorted(sec.get("quarterly") or [], key=lambda item: item["periodEnd"]):
        fiscal_year, quarter = position(row["periodEnd"])
        quarters.append({**row, "fiscalYear": fiscal_year, "fiscalQuarter": quarter, "report": None, "estimate": False})

    known_ends = [row["periodEnd"] for row in quarters] or [end for end, _year in year_ends]
    month_end = all(_is_month_end(end) for end in known_ends[-4:]) if known_ends else True

    def named_steps(report: dict, last: dict) -> int | None:
        fiscal_year, quarter = _whole(report.get("fiscalYear")), _whole(report.get("fiscalQuarter"))
        if fiscal_year is None or quarter not in (1, 2, 3, 4):
            return None
        return 4 * (fiscal_year - last["fiscalYear"]) + (quarter - last["fiscalQuarter"])

    def end_after(last: dict, steps: int) -> date:
        """The quarter end ``steps`` quarters after ``last``. A company that
        closes on a weekday has the same quarter a year later end 52 weeks
        after it (COST: 12, 12, 12 and 16 weeks), so that is used when last
        year's quarter is known; else thirteen weeks a quarter."""
        plain = step_quarters(last["periodEnd"], steps, month_end)
        if month_end or steps < 1:
            return plain
        index = last["fiscalYear"] * 4 + (last["fiscalQuarter"] - 1) + steps - 4
        year_before = next((
            row["periodEnd"] for row in quarters if row["fiscalYear"] * 4 + (row["fiscalQuarter"] - 1) == index
        ), None)
        if year_before is None:
            return plain
        # KO closes three quarters on a Friday and the year on 31 December.
        later = _shift_months(year_before, 12) if _is_month_end(year_before) else year_before + timedelta(days=364)
        return later if abs((later - plain).days) <= 30 else plain

    def empty_slot(report: dict) -> date | None:
        """The quarter end of a report that matches no known quarter: stepped
        from the quarter before it (or back from the first one), and only when
        no quarter sits there already. None for a report that fits nowhere."""
        day = report["day"]
        if not quarters:
            return _before_report(day)
        earlier = [row for row in quarters if row["periodEnd"] <= day]
        end = None
        if earlier:
            last = earlier[-1]
            steps = named_steps(report, last)
            if steps is not None and 1 <= steps <= 4:
                end = end_after(last, steps)
                if not 0 <= (day - end).days <= REPORT_AFTER_NAMED_QUARTER_DAYS:
                    end = None
            if end is None:
                steps = 0
                while end_after(last, steps + 1) <= day:
                    steps += 1
                end = end_after(last, steps) if steps else None
        else:
            end = quarters[0]["periodEnd"]
            steps = 0
            while end > day:
                steps += 1
                end = step_quarters(quarters[0]["periodEnd"], -steps, month_end)
        if end is None or (day - end).days > REPORT_AFTER_NAMED_QUARTER_DAYS:
            return None
        if any(abs((row["periodEnd"] - end).days) < NEIGHBOUR_QUARTER_DAYS[0] for row in quarters):
            return None  # that quarter is known and has its report already
        return end

    past, upcoming = _earnings_rows(earnings, today)
    for report in past:
        day = report["day"]
        target = None
        fiscal_year, quarter = _whole(report.get("fiscalYear")), _whole(report.get("fiscalQuarter"))
        if fiscal_year is not None and quarter is not None:
            target = next((
                row for row in quarters
                if (row["fiscalYear"], row["fiscalQuarter"]) == (fiscal_year, quarter) and row["report"] is None
                and 0 <= (day - row["periodEnd"]).days <= REPORT_AFTER_NAMED_QUARTER_DAYS
            ), None)
        if target is None:
            near = [
                row for row in quarters
                if row["report"] is None and 0 <= (day - row["periodEnd"]).days <= REPORT_AFTER_QUARTER_DAYS
            ]
            target = max(near, key=lambda row: row["periodEnd"]) if near else None
        if target is None and _has_results(report):
            # Reported, but its 10-Q is not at the SEC (not yet, or the record has a hole
            # there, as XOM's did): the quarter comes from the earnings row.
            end = empty_slot(report)
            if end is None:
                continue  # a report that fits no quarter
            fiscal_year, quarter = position(end, report)
            target = {
                "periodEnd": end, "revenue": None, "netIncome": None, "eps": None, "assets": None, "liabilities": None,
                "fiscalYear": fiscal_year, "fiscalQuarter": quarter, "report": None, "estimate": False,
            }
            quarters.append(target)
            quarters.sort(key=lambda row: row["periodEnd"])
        if target is not None:
            target["report"] = report

    # Finnhub's last four quarters: EPS against the estimate where the earnings rows have none.
    extra: dict[tuple[int, int], dict] = {}
    for row in finnhub_quarters if isinstance(finnhub_quarters, (list, tuple)) else []:
        if not isinstance(row, dict):
            continue
        named = chart_events.clean_symbol(row.get("symbol"))
        if ticker and named and named != ticker:
            continue  # a foreign listing of the same company, in another currency
        key = (_whole(row.get("year")), _whole(row.get("quarter")))
        if None not in key and _num(row.get("actual")) is not None:
            extra.setdefault(key, row)  # type: ignore[arg-type]

    out: list[dict] = []
    for row in quarters:
        report = row["report"] or {}
        eps, basis, eps_estimate = _num(report.get("epsActual")), "adjusted", _num(report.get("epsEstimate"))
        if eps is None:
            other = extra.get((row["fiscalYear"], row["fiscalQuarter"]))
            if other is not None:
                eps, eps_estimate = _num(other.get("actual")), _num(other.get("estimate"))
        if eps is None:
            eps, basis, eps_estimate = row["eps"], "gaap" if row["eps"] is not None else "", None
        # One rule for the card and the board: the revenue the estimate is compared with
        # (the earnings row's) when there is one, else the filed figure. COST's filings add
        # membership fees that analysts' revenue leaves out.
        reported_revenue = _num(report.get("revenueActual"))
        revenue = reported_revenue if reported_revenue is not None else row["revenue"]

        revenue_estimate = _num(report.get("revenueEstimate"))
        code, timing = _timing(row["report"])
        out.append({
            "label": _quarter_label(row["fiscalYear"], row["fiscalQuarter"]),
            "fiscalYear": row["fiscalYear"], "fiscalQuarter": row["fiscalQuarter"],
            "periodEnd": row["periodEnd"].isoformat(), "estimate": False,
            "reportDate": report["day"].isoformat() if report else None, "timingCode": code, "timing": timing,
            "revenue": revenue, "netIncome": row["netIncome"], "netMarginPct": _margin(row["netIncome"], revenue),
            "eps": eps, "epsBasis": basis, "epsEstimate": eps_estimate, "revenueEstimate": revenue_estimate,
            "epsSurprisePct": _pct(eps, eps_estimate) if basis == "adjusted" else None,
            "revenueSurprisePct": _pct(revenue, revenue_estimate),
            "assets": row["assets"], "liabilities": row["liabilities"], "analysts": None,
        })

    # The reports to come continue the pattern: the quarters after the last reported one.
    last = quarters[-1] if quarters else None
    coming: list[dict] = []
    for report in upcoming:
        if coming and (report["day"] - _day(coming[-1]["reportDate"])).days < SAME_UPCOMING_REPORT_DAYS:
            # Two providers dating the same report differently (UNH: 20 and 25 January):
            # one row, with what the first copy lacks taken from the second.
            for field in ("epsEstimate", "revenueEstimate"):
                if coming[-1][field] is None:
                    coming[-1][field] = _num(report.get(field))
            if coming[-1]["timingCode"] == "tbd":
                coming[-1]["timingCode"], coming[-1]["timing"] = _timing(report)
            continue
        if len(coming) >= UPCOMING_QUARTERS:
            break
        if last is not None:
            steps = named_steps(report, last)
            steps = steps if steps is not None and 1 <= steps <= 4 else 1
            end = end_after(last, steps)
            fiscal_year, quarter = last["fiscalYear"], last["fiscalQuarter"]
            for _ in range(steps):
                fiscal_year, quarter = (fiscal_year + 1, 1) if quarter == 4 else (fiscal_year, quarter + 1)
        else:
            end = _before_report(report["day"])
            fiscal_year, quarter = position(end, report)
        code, timing = _timing(report)
        coming.append({
            "label": _quarter_label(fiscal_year, quarter), "fiscalYear": fiscal_year, "fiscalQuarter": quarter,
            "periodEnd": end.isoformat(), "estimate": True,
            "reportDate": report["day"].isoformat(), "timingCode": code, "timing": timing,
            # The app's guess (a quarter after the last report), not a date the company announced (2026-11-29).
            "estimatedDate": report.get("estimated") is True,
            "revenue": None, "netIncome": None, "netMarginPct": None, "eps": None, "epsBasis": "",
            "epsEstimate": _num(report.get("epsEstimate")), "revenueEstimate": _num(report.get("revenueEstimate")),
            "epsSurprisePct": None, "revenueSurprisePct": None, "assets": None, "liabilities": None, "analysts": None,
        })
        last = {"periodEnd": end, "fiscalYear": fiscal_year, "fiscalQuarter": quarter}
    for row in out:
        row.setdefault("estimatedDate", False)  # every row has every field the screen reads
    return out + coming


def recent_run(quarters: list[dict]) -> list[dict]:
    """The unbroken run of the most recent reported quarters: a quarter with
    its neighbour missing ends it, so two quarters half a year apart are never
    shown side by side as if nothing lay between them."""
    run: list[dict] = []
    for row in reversed(quarters):
        if run:
            gap = (_day(run[0]["periodEnd"]) - _day(row["periodEnd"])).days
            if not NEIGHBOUR_QUARTER_DAYS[0] <= gap <= NEIGHBOUR_QUARTER_DAYS[1]:
                break
        run.insert(0, row)
    return run


# ---- fiscal years ------------------------------------------------------------


def _fmp_years(rows: object, symbol: str) -> list[dict]:
    ticker = chart_events.clean_symbol(symbol)
    out = []
    for row in rows if isinstance(rows, (list, tuple)) else []:
        day = _day(row.get("date")) if isinstance(row, dict) else None
        named = chart_events.clean_symbol(row.get("symbol")) if isinstance(row, dict) else ""
        if day is None or (ticker and named and named != ticker):
            continue
        analysts = [count for count in (_whole(row.get("numAnalystsEps")), _whole(row.get("numAnalystsRevenue"))) if count]
        out.append({
            "day": day, "eps": _num(row.get("epsAvg")), "revenue": _num(row.get("revenueAvg")),
            "analysts": max(analysts) if analysts else None,
        })
    return sorted(out, key=lambda item: item["day"])


def _same_scale(pairs: list[tuple[float | None, float | None]], *, unknown: bool, within: float = 2.0) -> bool:
    """Are the estimates in the same units as the filed figures? A foreign
    company files in its own currency and per ordinary share, while a provider
    may quote dollars or per US-listed share: such estimates are left out.
    ``unknown`` is the answer when no year has both figures to compare."""
    ratios = [estimate / actual for actual, estimate in pairs if actual and estimate and actual > 0 and estimate > 0]
    if not ratios:
        return unknown
    return 1.0 / within <= statistics.median(ratios) <= within


def build_annual(
    sec: dict, quarterly: list[dict], fmp_estimates: object = None, *, symbol: str = "", today: date | None = None,
) -> list[dict]:
    """The last six reported fiscal years, then up to three years of estimates."""
    reported = sorted(sec.get("annual") or [], key=lambda row: row["periodEnd"])[-ANNUAL_YEARS:]
    estimates = _fmp_years(fmp_estimates, symbol)

    def estimate_for(end: date) -> dict | None:
        near = [item for item in estimates if abs((item["day"] - end).days) <= SAME_YEAR_END_DAYS]
        return min(near, key=lambda item: abs((item["day"] - end).days)) if near else None

    use_eps = use_revenue = True
    if estimates:
        # Checked for every company (BABA's estimates are in yuan beside dollar figures
        # when the wrong currency is read). A dollar company with no year to compare is
        # taken as it comes; its filed EPS is GAAP and the estimate adjusted, which can
        # honestly differ a few times over, so that band is wider.
        dollars = str(sec.get("currency") or "USD") == "USD"
        matched = [(row, estimate_for(row["periodEnd"])) for row in reported]
        use_revenue = _same_scale([(row["revenue"], item["revenue"]) for row, item in matched if item], unknown=dollars)
        use_eps = _same_scale(
            [(row["eps"], item["eps"]) for row, item in matched if item], unknown=dollars, within=5.0 if dollars else 2.0,
        )

    out: list[dict] = []
    for row in reported:
        fiscal_year = row["fiscalYear"]
        adjusted = {
            item["fiscalQuarter"]: item["eps"] for item in quarterly
            if item["fiscalYear"] == fiscal_year and not item["estimate"] and item["epsBasis"] == "adjusted" and item["eps"] is not None
        }
        # The EPS the company filed for the year. Four provider quarters added up are
        # shown only when there is no filed figure (AAPL files 8.98; the sum said 8.93).
        if row["eps"] is not None:
            eps, basis = row["eps"], "gaap"
        elif len(adjusted) == 4:
            eps, basis = round(sum(adjusted.values()), 2), "adjusted"
        else:
            eps, basis = None, ""
        expected = estimate_for(row["periodEnd"]) or {}
        eps_estimate = expected.get("eps") if use_eps else None
        revenue_estimate = expected.get("revenue") if use_revenue else None
        # An estimate far from the filed figure was made for another company shape (GE and T
        # restate old years without the businesses they spun off): not the same measure.
        if revenue_estimate is not None and row["revenue"] and abs(row["revenue"] - revenue_estimate) > NOT_COMPARABLE * abs(revenue_estimate):
            revenue_estimate = None
        out.append({
            "label": f"FY{fiscal_year}", "fiscalYear": fiscal_year, "periodEnd": row["periodEnd"].isoformat(), "estimate": False,
            "revenue": row["revenue"], "netIncome": row["netIncome"], "netMarginPct": _margin(row["netIncome"], row["revenue"]),
            "eps": eps, "epsBasis": basis, "epsEstimate": eps_estimate, "revenueEstimate": revenue_estimate,
            "epsSurprisePct": _pct(eps, eps_estimate) if basis == "adjusted" else None,
            "revenueSurprisePct": _pct(row["revenue"], revenue_estimate),
            "assets": row["assets"], "liabilities": row["liabilities"], "analysts": None,
        })

    if not reported:
        return out  # with no filed year there is nothing to number the coming years from
    last = reported[-1]
    # A year that ended long ago is not a year to come, even when its report is not in
    # the SEC record (TSM's FY2025, eleven months after it ended). A year that has only
    # just ended is still waiting for its annual report, and stays an estimate until then.
    ahead = [
        item for item in estimates
        if (item["day"] - last["periodEnd"]).days > SAME_YEAR_END_DAYS
        and (today is None or (today - item["day"]).days <= YEAR_REPORT_WAIT_DAYS)
    ]
    # Years to come must follow the last filed year one by one: with a year missing from the
    # SEC record (TSM's FY2025) FY2026 would sit right after FY2024 as if nothing were skipped.
    in_step: list[dict] = []
    previous = last["periodEnd"]
    for item in ahead:
        if (item["day"] - previous).days > NEXT_YEAR_WITHIN_DAYS:
            break
        in_step.append(item)
        previous = item["day"]
    for item in in_step[:FUTURE_YEARS]:
        eps_estimate = item["eps"] if use_eps else None
        revenue_estimate = item["revenue"] if use_revenue else None
        if eps_estimate is None and revenue_estimate is None:
            continue
        fiscal_year = last["fiscalYear"] + max(1, round((item["day"] - last["periodEnd"]).days / 365.25))
        out.append({
            "label": f"FY{fiscal_year}", "fiscalYear": fiscal_year, "periodEnd": item["day"].isoformat(), "estimate": True,
            "revenue": None, "netIncome": None, "netMarginPct": None, "eps": None, "epsBasis": "",
            "epsEstimate": eps_estimate, "revenueEstimate": revenue_estimate,
            "epsSurprisePct": None, "revenueSurprisePct": None, "assets": None, "liabilities": None, "analysts": item["analysts"],
        })
    return out


# ---- the whole answer --------------------------------------------------------


def _now_iso(now: datetime | None = None) -> str:
    return (now or datetime.now(timezone.utc)).astimezone(timezone.utc).replace(microsecond=0).isoformat()


def unavailable(symbol: object, reason: str, *, pending: bool = False, now: datetime | None = None) -> dict:
    return {
        "symbol": chart_events.clean_symbol(symbol), "available": False, "pending": bool(pending), "reason": reason,
        "name": "", "currency": "", "annual": [], "quarterly": [], "sources": [], "asOf": _now_iso(now),
    }


def not_a_company(symbol: object) -> str:
    """Why a ticker can have no financials at all, or "" for a company ticker."""
    ticker = chart_events.clean_symbol(symbol)
    if not ticker:
        return "Name a ticker, for example NVDA."
    if ticker[0] == "/":
        return f"No company financials for {ticker}: it is a future, not a company."
    if ticker[0] in "$^" or ":" in ticker:
        return f"No company financials for {ticker}: it is an index, not a company."
    return ""


def build_financials(
    symbol: object,
    *,
    facts: object = None,
    earnings: object = None,
    finnhub_quarters: object = None,
    fmp_estimates: object = None,
    today: date,
    now: datetime | None = None,
) -> dict:
    """The whole /api/chart-financials answer from what was read. Never raises."""
    ticker = chart_events.clean_symbol(symbol)
    reason = not_a_company(ticker)
    if reason:
        return unavailable(ticker, reason, now=now)
    sec = sec_periods(facts)
    foreign = bool(sec["currency"]) and sec["currency"] != "USD"
    # The earnings providers quote US dollars per US-listed share: beside a
    # foreign company's own-currency filings that would mix two currencies in
    # one table, so a foreign filer gets its fiscal years only.
    quarterly_all = [] if foreign else build_quarterly(sec, earnings, finnhub_quarters, today=today, symbol=ticker)
    annual = build_annual(sec, quarterly_all, fmp_estimates, symbol=ticker, today=today)
    reported = recent_run([row for row in quarterly_all if not row["estimate"]])[-QUARTERS_SHOWN:]
    coming = [row for row in quarterly_all if row["estimate"]][:UPCOMING_QUARTERS]
    quarterly = reported + coming
    shown = [row for row in annual + quarterly if any(row.get(field) is not None for field in NUMBER_FIELDS)]
    if not shown:
        return unavailable(
            ticker,
            f"No company filings for {ticker}: a fund, an index or a future reports no earnings.",
            now=now,
        )
    quarterly = [row for row in quarterly if row in shown]
    sources: list[str] = []
    if sec["annual"] or sec["quarterly"]:
        sources.append("SEC filings")
    finnhub_used = any(_whole(row.get("fiscalQuarter")) is not None for row in (earnings or []) if isinstance(row, dict)) \
        or bool(finnhub_quarters)
    fmp_used = any(row["estimate"] or row["analysts"] is not None or row["revenueEstimate"] is not None for row in annual) \
        or any(_whole(row.get("fiscalQuarter")) is None for row in (earnings or []) if isinstance(row, dict))
    if not foreign and finnhub_used:
        sources.append("Finnhub")
    if fmp_used:
        sources.append("FMP")
    return {
        "symbol": ticker, "available": True, "pending": False, "reason": "",
        "name": sec["name"], "currency": sec["currency"] or "USD",
        "annual": annual, "quarterly": quarterly, "sources": sources, "asOf": _now_iso(now),
    }


def fetch_financials(
    symbol: object,
    *,
    company_facts: Callable[[str], Any],
    earnings_rows: Callable[[str], Any],
    request: Callable[[str], Any],
    fmp_key: str = "",
    finnhub_key: str = "",
    today: date,
    now: datetime | None = None,
) -> dict:
    """Read everything for one ticker and build the answer.

    ``company_facts(ticker)`` gives the SEC companyfacts record, or None when
    the SEC has none for the ticker (a fund). ``earnings_rows(ticker)`` gives
    the chart's earnings rows. ``request(url)`` asks a provider for JSON. A
    provider of extras (Finnhub's last four quarters, FMP's yearly estimates)
    that refuses or times out only removes what it would have added. The SEC
    failing (not "no record": an outage) raises, and so does
    ``earnings_rows`` failing: the caller then tries again soon instead of
    keeping an answer with no report dates and no estimates for hours.
    """
    ticker = chart_events.clean_symbol(symbol)
    reason = not_a_company(ticker)
    if reason:
        return unavailable(ticker, reason, now=now)
    facts = company_facts(ticker)
    earnings = earnings_rows(ticker)
    finnhub_quarters = fmp_estimates = None
    if finnhub_key:
        try:
            answer = request(f"https://finnhub.io/api/v1/stock/earnings?{urlencode({'symbol': ticker, 'token': finnhub_key})}")
            finnhub_quarters = answer if isinstance(answer, list) else None
        except Exception:  # noqa: BLE001
            finnhub_quarters = None
    if fmp_key:
        try:
            query = {"symbol": ticker, "period": "annual", "limit": 10, "apikey": fmp_key}
            answer = request(f"https://financialmodelingprep.com/stable/analyst-estimates?{urlencode(query)}")
            fmp_estimates = answer if isinstance(answer, list) else None
        except Exception:  # noqa: BLE001 - the free plan refuses most tickers (HTTP 402)
            fmp_estimates = None
    return build_financials(
        ticker, facts=facts, earnings=earnings, finnhub_quarters=finnhub_quarters, fmp_estimates=fmp_estimates,
        today=today, now=now,
    )
