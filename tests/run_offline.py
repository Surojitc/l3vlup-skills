"""Build every skill workbook against fixture data — no network required."""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from tests.make_fixture import companyfacts  # noqa: E402
from lib import edgar  # noqa: E402

TICKERS = {"FIXA": "0000000001", "FIXB": "0000000002", "FIXC": "0000000003"}

edgar._ticker_map = lambda: TICKERS  # type: ignore[assignment]
edgar.cik_for = lambda t: TICKERS[t.upper()]  # type: ignore[assignment]
edgar.company_facts = lambda cik: companyfacts(  # type: ignore[assignment]
    {"0000000001": "Fixture Industries Inc",
     "0000000002": "Fixture Peer Holdings",
     "0000000003": "Fixture Rival Corp"}.get(cik, "Fixture Co"))
edgar.latest_filings = lambda cik, **k: [  # type: ignore[assignment]
    {"form": "10-K", "filed": "2026-02-14", "period": "2025-12-31",
     "accession": "0000000000-26-000001",
     "url": edgar.filing_url(cik, "0000000000-26-000001"), "primary": "form10k.htm"},
]

from lib import financials  # noqa: E402

# --- regression: comparatives must not shift the axis -----------------------
st = financials.load("FIXA", years=5)
assert st.labels == ["FY2021", "FY2022", "FY2023", "FY2024", "FY2025"], \
    f"fiscal labels wrong: {st.labels}"
rev = [f.value for f in st.annual("revenue")]
assert rev == sorted(rev), f"revenue not monotonic — axis is shuffled: {rev}"
assert abs(rev[-1] - 100e9) < 1, f"latest year is not the latest filing: {rev[-1]:,.0f}"
assert all(f.source for f in st.annual("revenue")), "a revenue year lost its source"
srcs = {f.source.label for f in st.annual("revenue")}
assert srcs == {f"FIXA {l} 10-K" for l in st.labels}, f"source labels drifted: {srcs}"
assert st.annual("d_and_a")[-1].value is not None, "D&A dropped off the axis"
from lib import edgar, lineitems  # noqa: E402

# --- regression: depreciation alone is not D&A (AbbVie 2025, $m) ------------
_year = lambda v: {"units": {"USD": [{"start": "2025-01-01", "end": "2025-12-31", "val": v, "form": "10-K",
                                       "filed": "2026-02-20", "accn": "0000000001-26-000001", "fy": 2025, "fp": "FY"}]}}


def _da(**tags):
    facts = {"facts": {"us-gaap": {k: _year(v) for k, v in tags.items()}}}
    series = edgar.annual_series(facts, lineitems.INCOME["d_and_a"])
    return [o.value for o in edgar.with_amortisation(facts, list(series.values()))]


assert _da(Depreciation=762, AmortizationOfIntangibleAssets=7377) == [8139], "amortisation tagged apart was left out"
assert _da(DepreciationDepletionAndAmortization=8139, Depreciation=762, AmortizationOfIntangibleAssets=7377) == [8139], \
    "a line holding both was added to"
assert _da(Depreciation=2465) == [2465] and _da(AmortizationOfIntangibleAssets=7377) == [], "one part read as the whole"
# FormFactor prints one line for both under the depreciation tag.
_form = {"cik": 1039399, "facts": {"us-gaap": {"Depreciation": _year(38), "AmortizationOfIntangibleAssets": _year(2)}}}
assert [o.value for o in edgar.with_amortisation(_form, list(edgar.annual_series(_form, lineitems.INCOME["d_and_a"]).values()))] == [38], \
    "amortisation counted twice"
# Intuit's tags hold 672 of the 846 its statement prints: no figure, unless one line holds both.
_short = {"cik": 896878, "facts": {"us-gaap": {"Depreciation": _year(187), "AmortizationOfIntangibleAssets": _year(485)}}}
assert edgar.with_amortisation(_short, list(edgar.annual_series(_short, lineitems.INCOME["d_and_a"]).values())) == [], \
    "a sum short of the printed statement was given"

# --- regression: a business sold is not a fall in sales ----------------------
# 2024 as first filed was 100; the 2025 report restates it to 50 without the
# business sold, beside 55 for 2025. Growth is 10%, not a fall of 45%.
_fy = lambda y, v, filed: {"start": f"{y}-01-01", "end": f"{y}-12-31", "val": v, "form": "10-K", "filed": f"{filed + 1}-02-20",
                           "accn": f"k{filed}", "fy": filed, "fp": "FY"}
_sold = {"facts": {"us-gaap": {"Revenues": {"units": {"USD": [
    _fy(2023, 90, 2023), _fy(2024, 100, 2024), _fy(2024, 50, 2025), _fy(2025, 55, 2025)]}}}}}
_series = edgar.annual_series(_sold, ["Revenues"])
assert [o.value for o in _series.values()] == [90, 100, 55], "the first-filed figures are not the ones shown"
_before = edgar.prior_in_same_report(_sold, _series)
assert {k: o.value for k, o in _before.items()} == {"2025-12-31": 50}, f"the year before is not the same report's: {_before}"
# A report whose prior year is tagged a thousand times too small gives no growth.
_real, _mixed = edgar.company_facts, {"facts": {"us-gaap": {"Revenues": {"units": {"USD": [
    _fy(2024, 4_000_000, 2024), _fy(2024, 4_000, 2025), _fy(2025, 343_000, 2025)]}}}}}
edgar.company_facts = lambda cik: _mixed
_st = financials.load("FIXA", years=5)
edgar.company_facts = _real
assert _st.growth_unread == {"2025-12-31"} and [f.value for f in _st.prior_revenue] == [None, None], _st.prior_revenue

from tests.make_fixture import STALE_TAG, LIVE_TAG  # noqa: E402

# --- regression: an abandoned tag must not win on preference order ----------
tags_used = {f.source.detail.split(":")[1].split(" ")[0]
             for f in st.annual("revenue") if f.source}
assert tags_used == {LIVE_TAG}, \
    f"stale tag {STALE_TAG} won on order instead of coverage: {tags_used}"
print("tag-switch regression: revenue resolved to", LIVE_TAG, "not", STALE_TAG)

print("axis regression: labels", st.labels, "· latest revenue",
      f"{rev[-1] / 1e9:.1f}bn · all sourced")

from skills.company_profile_shim import build as profile_build  # noqa: E402

out = ROOT / "out" / "fixture"
p = profile_build("FIXA", 5, out)
print("company-profile ->", p.relative_to(ROOT))

import openpyxl  # noqa: E402
from lib.banker_xlsx import BAND_FILL, FIRST_BODY_ROW  # noqa: E402

wb = openpyxl.load_workbook(p)
print("  sheets:", wb.sheetnames)
assert wb.sheetnames[0] == "Cover", "the notices must open with the file"
for name in ("Profile", "Income Statement"):
    tab = wb[name]
    at = {str(tab.cell(r, c).value).strip(): r for r in range(1, tab.max_row + 1) for c in (2, 3) if tab.cell(r, c).value}
    g, prior = at["% growth"], at["Prior year, same report"]
    said = [tab.cell(g, c).value for c in range(1, tab.max_column + 1) if str(tab.cell(g, c).value).startswith("=")]
    assert len(said) == 4 and all(f"{prior}-1" in f for f in said), f"{name}: growth is not on the same report's prior year: {said}"
src = wb["Sources"]
n = sum(1 for r in range(FIRST_BODY_ROW, src.max_row + 1) if src.cell(r, 3).value)
print("  sourced figures indexed:", n)
assert n > 0, "no provenance recorded — the audit trail is empty"
ws = wb["Income Statement"]
assert ws.freeze_panes == f"D{FIRST_BODY_ROW}"
assert ws.sheet_view.showGridLines is False
print(f"  chrome ok (freeze D{FIRST_BODY_ROW}, gridlines off)")

# --- masthead and notices ---------------------------------------------------
for name in wb.sheetnames:
    sh = wb[name]
    band = [sh.cell(r, 2).fill.fgColor.rgb for r in (1, 2, 3)]
    assert all(b == BAND_FILL.fgColor.rgb for b in band), f"{name} has no masthead band"
    assert len(sh._images) >= 1 or sh.cell(2, 2).value == "L3VLUP", \
        f"{name} masthead carries no wordmark"
print("  masthead band + wordmark on all", len(wb.sheetnames), "tabs")

cover = wb["Cover"]
text = " ".join(str(cover.cell(r, 2).value or "") for r in range(1, cover.max_row + 1))
for phrase in ("EDUCATIONAL USE ONLY", "NOT INVESTMENT", "NO RELIANCE", "NO WARRANTY",
               "LIMITATION OF LIABILITY", "THIRD-PARTY DATA", "All rights reserved",
               "How to read it", "Where the numbers come from"):
    assert phrase in text, f"cover is missing: {phrase}"
print("  cover carries all notices, colour key and copyright")

from skills.comps_shim import build as comps_build  # noqa: E402

c = comps_build("FIXA", ["FIXB", "FIXC"], out)
print("comps-set-builder ->", c.relative_to(ROOT))
wbc = openpyxl.load_workbook(c)
print("  sheets:", wbc.sheetnames)
cs = wbc["Comps"]
labels = [cs.cell(r, 2).value for r in range(7, cs.max_row + 1) if cs.cell(r, 2).value]
for need in ("Enterprise value", "EV / EBITDA", "EV / NTM EBITDA"):
    assert any(need in str(x) for x in labels), f"missing row: {need}"
med = [cs.cell(r, 4).value for r in range(7, cs.max_row + 1)
       if str(cs.cell(r, 2).value or "").endswith("median")]
assert med and all(str(v).startswith("=IFERROR(MEDIAN") for v in med), "median rows not formulas"
print("  median rows are live formulas:", len(med))
srcc = wbc["Sources"]
print("  sourced figures indexed:", sum(1 for r in range(8, srcc.max_row + 1) if srcc.cell(r, 3).value))
print("\nALL OFFLINE CHECKS PASSED")


# --- the economic backdrop's fetcher waits between attempts (20-22 Nov 2026) --
import urllib.error as _ue  # noqa: E402
from email.message import Message as _Msg  # noqa: E402
from scripts import sync_econ as _econ  # noqa: E402


def _fake(answers):
    calls = []

    class _R:
        def __init__(self, body): self.body = body
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def read(self): return self.body

    def urlopen(req, timeout=None):
        calls.append(req.full_url)
        a = answers[len(calls) - 1]
        if isinstance(a, bytes):
            return _R(a)
        code, retry_after = a
        h = _Msg()
        if retry_after:
            h["Retry-After"] = retry_after
        raise _ue.HTTPError(req.full_url, code, "x", h, None)
    return urlopen, calls


_real = _econ.urllib.request.urlopen
try:
    _econ._waited[0] = 0.0
    slept = []
    _econ.urllib.request.urlopen, calls = _fake([(404, None), (429, "7"), b"ok"])
    assert _econ.get("https://imf.invalid/x", sleep=slept.append) == b"ok", "a 404 then a 429 then an answer must succeed"
    assert slept == [5.0, 7.0], f"waits: back off 5s, then honour Retry-After 7: {slept}"
    slept = []
    _econ.urllib.request.urlopen, calls = _fake([(403, None), b"never"])
    try:
        _econ.get("https://imf.invalid/x", sleep=slept.append)
        raise AssertionError("a 403 must not be retried")
    except RuntimeError:
        pass
    assert len(calls) == 1 and slept == [], "a refusal is asked once, with no wait"
    slept = []
    _econ.urllib.request.urlopen, calls = _fake([(503, None)] * 4)
    try:
        _econ.get("https://imf.invalid/x", sleep=slept.append)
        raise AssertionError("four 503s must fail")
    except RuntimeError:
        pass
    assert len(calls) == 4 and slept == [5.0, 10.0, 20.0], f"four attempts, three waits, doubling: {slept}"
    assert _econ._wait(0, "99999") == 120.0, "Retry-After is capped at two minutes"
    # The whole run's waiting is capped: 47s spent above (5 + 7, then 5 + 10 + 20), so 133s remain.
    slept = []
    _econ.urllib.request.urlopen, calls = _fake([(429, "120"), (429, "120"), (429, "120"), (429, "120")])
    try:
        _econ.get("https://imf.invalid/y", sleep=slept.append)
        raise AssertionError("four 429s must fail")
    except RuntimeError:
        pass
    assert slept == [120.0, 13.0] and len(calls) == 3, f"waits stop at the run's budget: {slept}, {len(calls)} calls"
    slept = []
    _econ.urllib.request.urlopen, calls = _fake([(503, None), b"late"])
    try:
        _econ.get("https://imf.invalid/z", sleep=slept.append)
        raise AssertionError("with the budget spent a 503 is final")
    except RuntimeError:
        pass
    assert len(calls) == 1 and slept == [], "once the budget is spent nothing waits and nothing is asked twice"
    assert _econ._waited[0] == _econ.WAIT_BUDGET, f"the run waited exactly its budget: {_econ._waited[0]}"
finally:
    _econ.urllib.request.urlopen = _real
print("PASS  sync_econ.get backs off, honours Retry-After, never retries a refusal and never waits past the run's budget")

# --- how old, and whose year -------------------------------------------------
# A comps sheet took each line's own latest year, so Deere's operating income of one
# year stood beside its D&A of another, and Wells Fargo's 2019 beside today's price.
import importlib.util as _ilu  # noqa: E402
from datetime import date as _date  # noqa: E402
from lib.banker_xlsx import Fact as _Fact  # noqa: E402

_spec = _ilu.spec_from_file_location("comps_build_rules", ROOT / "skills/comps-set-builder/build.py")
_comps = _ilu.module_from_spec(_spec)
_spec.loader.exec_module(_comps)


def _st(end, **rows):
    st = financials.Statements("T", "1", "T", ends=["2024-12-31", end], labels=["FY1", "FY2"])
    st.rows = {k: [_Fact(v) for v in vs] for k, vs in rows.items()}
    return st


assert _st("2025-07-31").why_old(_date(2026, 12, 28)) is None, "515 days is still the latest year"
assert "2025-07-31" in _st("2025-07-31").why_old(_date(2026, 12, 29)), "516 days is not"
_now = _date.today().isoformat()
half = _st(_now, operating_income=[5, None], d_and_a=[1, 2], long_term_debt=[90, None], short_term_debt=[10, 12])
assert _comps._line(half, "operating_income").value is None and _comps._line(half, "d_and_a").value == 2, "one year for both lines"
assert half.latest("operating_income").value == 5, "the earlier year is still on the record"
assert _comps._debt(half).value is None, "half the debt is not the debt"
assert _comps._debt(_st(_now, long_term_debt=[90, 80], short_term_debt=[10, 12])).value == 92
assert _comps._debt(_st(_now, long_term_debt=[90, 80])).value == 80, "a filer that never tagged the other is read as before"
gone = _st("2019-12-31", revenue=[1, 2], long_term_debt=[3, 4])
assert _comps._line(gone, "revenue").value is None and _comps._debt(gone).value is None, "an old year is left blank"
print("PASS  comps: one latest year for every line, nothing from a year long past, and never half the debt")

# ------------------------------------------------------- figures left out
from lib import withheld as _withheld  # noqa: E402


def _series(**lines):
    return {k: {e: edgar.Observation(tag="x", taxonomy="us-gaap", unit="USD", start=None, end=e, value=v * 1e6, form="10-K", filed="2026-02-20", accession="a", fy=None, fp="FY", frame=None)
                for e, v in vs.items()} for k, vs in lines.items()}


_ABBV = {"revenue": {"2025-12-31": 61160}, "operating_income": {"2025-12-31": 15075}}
assert list(_withheld.held("1551152", "AbbVie", _series(**_ABBV, d_and_a={"2025-12-31": 762}))) == ["d_and_a"], "depreciation alone is left out"
assert _withheld.held("1551152", "AbbVie", _series(**_ABBV, d_and_a={"2025-12-31": 8139})) == {}, "the printed figure stands"
assert list(_withheld.held("1551152", "AbbVie", _series(**_ABBV, d_and_a={"2019-12-31": 464}))) == ["d_and_a"], "an older year does not stand in"
assert "d_and_a" not in _withheld.held("2488", "AMD", _series(operating_income={"2025-12-27": 3694}, d_and_a={"2025-12-27": 3004})), "a year end rounded to the month end still matches"
assert list(_withheld.held("1060391", "Republic", _series(revenue={"2025-12-31": 19027}))) == ["revenue"]
assert _withheld.held("1060391", "Republic", _series(revenue={"2025-12-31": 16591})) == {}
assert set(_withheld.held("773840", "Honeywell", _series(revenue={"2025-12-31": 37442}))) == set(_withheld.OPERATING), "a restated year takes operating income with it"
assert _withheld.held("773840", "Honeywell", _series(revenue={"2026-12-31": 1})) == {}, "and only that year"
assert _withheld.held("320193", "Apple", _series(revenue={"2026-09-26": 1})) == {}
print("PASS  figures known not to be the printed ones are left out, with the reason")
