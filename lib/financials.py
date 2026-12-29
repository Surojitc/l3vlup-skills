"""
Statement assembly — filings in, aligned and sourced line items out.

This is the layer the skills call. It hides the tag-preference mess in lineitems.py
and the XBRL plumbing in edgar.py, and hands back a Statements object where every
value is a Fact carrying the filing it came from.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date

from . import edgar, lineitems as L, withheld
from .banker_xlsx import Fact


#: Days after a fiscal year ends for which it is still the latest one a reader can
#: expect: a year, and the longest a 20-F or a late 10-K takes. The website's comps
#: page has the same limit (CURRENT_FOR.annual, lib/current-for.ts in L3vlup).
CURRENT_FOR = 515


@dataclass
class Statements:
    ticker: str
    cik: str
    name: str
    #: Period END DATES, oldest first. The axis is dates because dates are facts.
    ends: list[str]
    #: The filer's own name for each period, e.g. "FY2025". Same order as `ends`.
    labels: list[str]
    rows: dict[str, list[Fact]] = field(default_factory=dict)
    #: The year before each year's revenue, as the same report gives it, so that
    #: growth is not measured across a business the company has since sold.
    prior_revenue: list[Fact] = field(default_factory=list)
    #: Years with no growth to give: the report's prior year is over a hundred
    #: times off the figure first filed, so its amounts are not in one unit.
    growth_unread: set[str] = field(default_factory=set)
    quarters: list[str] = field(default_factory=list)
    q_rows: dict[str, list[Fact]] = field(default_factory=dict)
    missing: list[str] = field(default_factory=list)
    #: Why a line that could be read is not given (lib/withheld.py), one sentence each.
    held: list[str] = field(default_factory=list)

    def annual(self, key: str) -> list[Fact]:
        return self.rows.get(key, [Fact(None) for _ in self.ends])

    def quarterly(self, key: str) -> list[Fact]:
        return self.q_rows.get(key, [Fact(None) for _ in self.quarters])

    def latest(self, key: str) -> Fact:
        vals = [f for f in self.annual(key) if f.value is not None]
        return vals[-1] if vals else Fact(None)

    def in_latest_year(self, key: str) -> Fact:
        """The line in the latest year, or nothing. `latest` reaches back to whichever
        year last had a value, which is no use beside another line: operating income
        for one year plus D&A for another is nobody's EBITDA."""
        vals = self.annual(key)
        return vals[-1] if vals else Fact(None)

    def why_old(self, on: date | None = None) -> str | None:
        """What to say where the latest year that can be read is long past, else None.
        It happens when a company moves to a tag this repo does not read, or stops filing."""
        if not self.ends:
            return None
        end = self.ends[-1]
        if ((on or date.today()) - date.fromisoformat(end)).days <= CURRENT_FOR:
            return None
        return (f"The latest year that can be read ended on {end}, too long ago to be current. "
                "A later report may exist.")

    @property
    def period_labels(self) -> list[tuple[str, bool]]:
        return [(lbl, False) for lbl in self.labels]

    @property
    def years(self) -> list[str]:
        """Backwards-compatible alias: the period axis."""
        return self.ends

    @property
    def fiscal_year_ends(self) -> str:
        """Month the fiscal year ends, for calendarisation notes on comps."""
        if not self.ends:
            return ""
        return date.fromisoformat(self.ends[-1]).strftime("%b")


ALL_KEYS = {**L.INCOME, **L.BALANCE, **L.CASHFLOW}


def load(ticker: str, *, years: int = 5, quarters: int = 0,
         keys: list[str] | None = None) -> Statements:
    """
    Pull `years` fiscal years (and optionally `quarters` quarters) of filing data.

    Only keys present in the filings come back populated. Anything the filer did
    not tag is listed in `.missing` so the caller can say so on the face of the
    workbook rather than quietly printing a blank.
    """
    cik = edgar.cik_for(ticker)
    facts = edgar.company_facts(cik)
    name = edgar.company_name(facts) or ticker

    wanted = keys or list(ALL_KEYS)
    annual: dict[str, dict[int, edgar.Observation]] = {}
    for key in wanted:
        tags = ALL_KEYS.get(key)
        if not tags:
            continue
        annual[key] = edgar.annual_series(
            facts, tags, unit_kind=L.unit_kind_for(key), flow=L.is_flow(key), years=years,
        )
        if key == "d_and_a":
            annual[key] = {o.end: o for o in edgar.with_amortisation(facts, list(annual[key].values()))}

    # Judged on revenue and operating income too, whatever the caller asked for.
    judged = dict(annual)
    for key in ("revenue", "operating_income"):
        if key not in judged:
            judged[key] = edgar.annual_series(facts, ALL_KEYS[key], unit_kind=L.unit_kind_for(key),
                                              flow=L.is_flow(key), years=years)
    held = withheld.held(cik, name, judged)

    # The axis is whatever revenue reports; revenue is the one line every operating
    # filer tags. Fall back to the union of all series if a filer is exotic.
    axis = sorted(annual.get("revenue", {}))
    if not axis:
        seen: set[str] = set()
        for s in annual.values():
            seen |= set(s)
        axis = sorted(seen)
    axis = axis[-years:]

    labels_map = edgar.fiscal_labels(facts, axis) if axis else {}
    st = Statements(ticker=ticker.upper(), cik=cik, name=name, ends=axis,
                    labels=[labels_map.get(e, e) for e in axis])
    st.held = list(dict.fromkeys(why for key, why in held.items() if key in annual))
    for key, series in annual.items():
        if key in held:
            series = {}
        st.rows[key] = edgar.to_facts(st.ticker, cik, series, axis, labels_map)
        # A held line was tagged: `held` says why it is not here.
        if not series and key not in held:
            st.missing.append(key)

    before = {} if "revenue" in held else edgar.prior_in_same_report(
        facts, annual.get("revenue", {}), unit_kind=L.unit_kind_for("revenue"))
    first = dict(zip(axis[1:], axis))
    for end in list(before):
        filed = annual["revenue"][first[end]].value if end in first and first[end] in annual["revenue"] else 0
        if filed and not 0.01 < abs(before[end].value / filed) < 100:
            st.growth_unread.add(end)
            del before[end]
    st.prior_revenue = edgar.to_facts(st.ticker, cik, before, axis, labels_map)

    if quarters:
        q_obs: dict[str, list[edgar.Observation]] = {}
        for key in wanted:
            tags = ALL_KEYS.get(key)
            if not tags:
                continue
            q_obs[key] = edgar.quarterly_series(
                facts, tags, unit_kind=L.unit_kind_for(key),
                flow=L.is_flow(key), quarters=quarters,
            )
            if key == "d_and_a":
                q_obs[key] = edgar.with_amortisation(facts, q_obs[key])
        ends = sorted({o.end for o in q_obs.get("revenue", [])})[-quarters:]
        if not ends:
            allends: set[str] = set()
            for obs in q_obs.values():
                allends |= {o.end for o in obs}
            ends = sorted(allends)[-quarters:]
        st.quarters = ends
        for key, obs in q_obs.items():
            if key in held:
                obs = []
            by_end = {o.end: o for o in obs}
            st.q_rows[key] = [
                Fact(by_end[e].value, by_end[e].source(st.ticker, cik)) if e in by_end
                else Fact(None)
                for e in ends
            ]

    return st


def quarter_labels(st: Statements) -> list[tuple[str, bool]]:
    """Turn period-end dates into FQ-style labels an analyst reads at a glance."""
    out = []
    for e in st.quarters:
        y, m = int(e[:4]), int(e[5:7])
        out.append((f"Q{(m - 1) // 3 + 1} {y}", False))
    return out


def net_debt(st: Statements) -> list[Fact]:
    """Short-term debt + long-term debt − cash − short-term investments, per year."""
    out = []
    for i, _ in enumerate(st.ends):
        parts = [
            (st.annual("short_term_debt")[i], 1),
            (st.annual("long_term_debt")[i], 1),
            (st.annual("cash")[i], -1),
            (st.annual("short_term_investments")[i], -1),
        ]
        vals = [(f, sign) for f, sign in parts if f.value is not None]
        if not any(sign > 0 for _, sign in vals):
            out.append(Fact(None))
            continue
        src = next((f.source for f, _ in vals if f.source), None)
        out.append(Fact(sum(f.value * sign for f, sign in vals), src))
    return out
