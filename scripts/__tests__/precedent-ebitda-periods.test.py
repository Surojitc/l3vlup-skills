#!/usr/bin/env python3
"""
EBITDA for the latest twelve months both of its pieces are filed for, D&A as
the whole line, the prior-year months on the fiscal year's basis, a share
count tagged a thousand times too large, and a check of the debt read.

    python3 scripts/__tests__/precedent-ebitda-periods.test.py

WHY THIS EXISTS
---------------
The review of 22 October 2026 traced 142 EV / EBITDA multiples lost between
the 11 October file and review run 3. 139 were right to go; three were lost
to the reader, and the file of 7 November still lacked two of them:

  New Senior (2021)          operating income tagged in the 10-K for 2020 but
  American Independence      not in the next 10-Q, D&A a quarter later: the
  (AMIC, 2016)               reader matched only each concept's latest twelve
                             months, found none to 31 December, and gave up
  Ortho Clinical (2021)      quarterly D&A under one concept, the year under
                             another: the first concept had no year, and the
                             reader stopped there (the file of 7 November has
                             its EBITDA only because its date is the filing's,
                             not the agreement's)

and a sweep of that file found 324 EBITDA figures built on Depreciation alone,
which leaves out amortisation and depletion (Instructure: $2.7m, so 1,675x),
four built on a D&A that read negative, three share counts tagged with
three zeros too many (Platinum Underwriters valued at $892.8bn), and LTM
figures that subtracted prior-year months first filed on a basis the fiscal
year had since restated (CAI: revenue $269.8m, below its own EBITDA), and net debt read from a
part of the debt the facts tag (New Senior: $116.7m read beside $1,485.0m of
notes payable).

The fixtures are each target's own company facts as EDGAR serves them, cut to
the concepts the reader reads and the four years before the deal. Every figure
below is worked by hand from the filed values in the comment, and each was
checked against the filing's own text.
"""

from __future__ import annotations

import copy
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from precedent_transactions import database, filings, guard  # noqa: E402

FIX = {f["key"]: f for f in json.loads((ROOT / "scripts" / "__tests__" / "fixtures" / "precedent-ebitda-periods.json").read_text())}
BY = {f["cik"].zfill(10): f for f in FIX.values()}
filings.fetch_json = lambda url: BY[url.split("CIK")[1].split(".json")[0]]["companyfacts"]  # no network

passed = failed = 0


def eq(name, got, want):
    global passed, failed
    ok = got == want
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + ("" if ok else f" — got {got!r}, want {want!r}"))
    if ok:
        passed += 1
    else:
        failed += 1


def fin(key: str, asof: str | None = None) -> dict:
    return filings.financials_at(FIX[key]["cik"], asof or FIX[key]["announced"])


def ebitda(f: dict) -> tuple:
    return f.get("ltmEbitda"), f.get("ltmEbitdaEnd")


# ── the pieces meet at the latest twelve months both are filed for ──────────

# New Senior, 10-K for 2020 (0001610114-21-000011): operating income $138,220
# thousand, depreciation and amortisation $66,291 thousand. Its 10-Q for the
# first quarter of 2021 tags D&A ($15,889 thousand) but no operating income.
f = fin("NEW SENIOR")
eq("New Senior: operating income only to 31 December 2020", (f["ltmEbit"], f["ltmEbitEnd"]), (138.2, "2020-12-31"))
eq("New Senior: EBITDA $138.220m + $66.291m = $204.5m, both for 2020", ebitda(f), (204.5, "2020-12-31"))
eq("New Senior: revenue keeps its own twelve months, to March 2021", (f["ltmRevenue"], f["ltmRevenueEnd"]), (329.4, "2021-03-31"))

# American Independence, 10-K for 2015 (0000097196-16-000040): operating
# income $6,510 thousand, D&A $1,605 thousand; the 10-Q to March 2016 tags D&A
# ($280 thousand) and no operating income.
f = fin("AMIC")
eq("AMIC: EBITDA $6.510m + $1.605m = $8.1m, both for 2015", ebitda(f), (8.1, "2015-12-31"))
eq("AMIC: the D&A is the year's, not the twelve months to March", "DepreciationAndAmortization" in f["ebitdaBasis"] and "YTD" not in f["ebitdaBasis"], True)

# Ortho at its agreement date, 22 December 2021. Operating income: year to
# 3 January 2021 $88.3m + nine months to 3 October 2021 $142.8m - the same
# months a year earlier $47.9m = $183.2m. D&A: the 10-Qs tag
# DepreciationDepletionAndAmortization, which has no year; the 10-K tags the
# year as DepreciationAndAmortization, $325.9m, beside the 10-Q's $246.6m and
# $239.6m: $332.9m. EBITDA $516.1m to 3 October 2021.
f = fin("ORTHO", "2021-12-22")
eq("Ortho at the agreement: EBITDA $183.2m + $332.9m = $516.1m to 3 October 2021", ebitda(f), (516.1, "2021-10-03"))
eq("Ortho at the agreement: from the concept that has the year", "DepreciationAndAmortization)" in f["ebitdaBasis"], True)
# At the filing date, as the file of 7 November has it: $163.6m + $324.8m.
f = fin("ORTHO")
eq("Ortho at the filing date: unchanged, $488.4m to 3 April 2022", ebitda(f), (488.4, "2022-04-03"))

# Hill-Rom: operating income runs to June 2021 ($352.3m), but D&A has no
# twelve months past its fiscal year to September 2020, so both are read
# there: $367.7m + $178.8m (10-K, 0000047518-20-000129) = $546.5m.
f = fin("HILL-ROM")
eq("Hill-Rom: operating income to June 2021 stays on the row", (f["ltmEbit"], f["ltmEbitEnd"]), (352.3, "2021-06-30"))
eq("Hill-Rom: D&A ends first, so EBITDA is the fiscal year's, $546.5m", ebitda(f), (546.5, "2020-09-30"))

# ── D&A is the whole line ───────────────────────────────────────────────────

# Snap One, 10-K for 2023 (0001856430-24-000016): operating income $26,350
# thousand; Depreciation $11,536 thousand and AmortizationOfIntangibleAssets
# $49,589 thousand, which sum to the $61.1m its cost of sales line states.
f = fin("SNAP ONE")
eq("Snap One: EBITDA $26.350m + $11.536m + $49.589m = $87.5m, not $37.9m", ebitda(f), (87.5, "2023-12-29"))
eq("Snap One: the basis names both parts", f["ebitdaBasis"].endswith("(OperatingIncomeLoss + Depreciation+AmortizationOfIntangibleAssets)"), True)

# Jagged Peak, 10-K for 2018 (0001685715-19-000005): operating income $131,479
# thousand; Depreciation $1.9m beside depletion of oil and gas properties
# $220.3m. Depreciation has no twelve months past 2018, so the year it is.
f = fin("JAGGED PEAK")
eq("Jagged Peak: EBITDA $131.479m + $1.9m + $220.3m = $353.7m, not $133.4m", ebitda(f), (353.7, "2018-12-31"))

# Greystone, 10-K for the year to May 2013 (0001072613-13-000384): operating
# income $3,067,607; DepreciationAndAmortization $1,387,987; and a
# DepreciationDepletionAndAmortization of -$174,289, which is no D&A.
f = fin("GREYSTONE")
eq("Greystone: the negative D&A is passed over: $3.068m + $1.388m = $4.5m, not $2.9m", ebitda(f), (4.5, "2013-05-31"))
eq("Greystone: read from the concept that is positive", "DepreciationAndAmortization)" in f["ebitdaBasis"], True)

# Two filers made up to show the guards, one fiscal year each.
def facts(**tags) -> dict:
    return {"entityName": "Made Up Inc", "facts": {"us-gaap": {t: {"units": {"USD": [{"start": "2023-01-01", "end": "2023-12-31", "val": v * 1e6, "form": "10-K", "filed": "2024-02-01", "fy": 2023, "fp": "FY", "accn": "a"}]}} for t, v in tags.items()}}}


def made_up(cf: dict) -> dict:
    real = filings.fetch_json
    filings.fetch_json = lambda url: cf
    try:
        return filings.financials_at("0000000097", "2024-03-01")
    finally:
        filings.fetch_json = real


# Depreciation of $50m beside a utility segment's D&A of $30m: the segment's
# concept is a fallback, never read before a usual one for the same year.
f = made_up(facts(OperatingIncomeLoss=100.0, Depreciation=50.0, UtilitiesOperatingExpenseDepreciationAndAmortization=30.0))
eq("a utility segment's D&A is never read before Depreciation: $100m + $50m", (f["ltmEbitda"], f["ebitdaBasis"].endswith("+ Depreciation)")), (150.0, True))
# EBITDA above revenue on different twelve months says so.
r = database.finalize({"id": "y", "status": "ok", "offerPrice": 10.0, "consideration": "cash", "sharesOut": 10.0, "netDebt": 50.0, "target": {"name": "Y Inc", "cik": "1"}, "filed": "2024-02-01", "announced": "2024-01-01", "acquirerBasis": "x",
                       "ltmRevenue": 40.0, "ltmRevenueEnd": "2023-09-30", "ltmEbitda": 45.0, "ltmEbitdaEnd": "2022-12-31"})
eq("EBITDA above revenue on different periods: the flag names both", any("(EBITDA to 2022-12-31, revenue to 2023-09-30: the periods differ)" in x for x in r["flags"]), True)

# ── a share count with three zeros too many ─────────────────────────────────

# Platinum's 10-Q cover (0001171500-14-000039) tags 24,827,245,000 shares; the
# proxy states 24,836,879 issued and outstanding (1,000.4 times smaller).
f = fin("PLATINUM")
eq("Platinum: the company facts' count as tagged", f["sharesOut"], 24827.245)
p = filings.reread_financials(copy.deepcopy(FIX["PLATINUM"]["stored"]))
eq("Platinum: read in thousands, 24.827m shares", p["sharesOut"], 24.827)
eq("Platinum: the basis says why", (p["sharesBasis"]["tag"], p["sharesBasis"].get("scaled", "")[:39]), ("dei:EntityCommonStockSharesOutstanding", "the tagged count, 24,827,245,000, is 99"))
p = database.finalize(p)
eq("Platinum: equity value $35.96 x 24.827m = $892.8m, not $892.8bn", p["equityValue"], 892.8)

base = {"status": "ok", "offerPrice": 3.0, "sharesBasis": {"tag": "dei:EntityCommonStockSharesOutstanding"}}
r = {**base, "sharesOut": 186.209, "statedShares": 0.186}
filings.scale_by_stated(r)
eq("Antero Midstream: a stated count from a table in thousands never scales a right tagged count", r["sharesOut"], 186.209)
r = {**base, "sharesOut": 4814.563, "statedShares": 4.815}
filings.scale_by_stated(r)
eq("a tagged count under ten billion is left alone, whatever the statement says", r["sharesOut"], 4814.563)
r = {**base, "sharesOut": 24827.245, "statedShares": 24.837, "sharesBasis": {"tag": filings.STATED}}
filings.scale_by_stated(r)
eq("a count the statement itself gives is never scaled", r["sharesOut"], 24827.245)
r = {**base, "sharesOut": 24827.245, "statedShares": 20.0}
filings.scale_by_stated(r)
eq("a ratio off 1,000 (1,241x) is not three zeros", r["sharesOut"], 24827.245)

# ── the prior-year months on the fiscal year's basis ───────────────────────

# CAI International moved its rail business to discontinued operations in its
# 10-K for 2020 (0001388430-21-000004), which states the year's revenue at
# $294,013 thousand and the first quarter of 2020 at $69,113 thousand on that
# basis. Its 10-Q for the first quarter of 2021 (0001388430-21-000007): $80,800
# thousand. LTM $294.013m + $80.800m - $69.113m = $305.7m. The 10-Q of May 2020
# had stated the quarter at $105,022 thousand with rail, and subtracting it gave
# $269.8m, below the EBITDA of $294.1m read the same way.
f = fin("CAI")
eq("CAI: revenue $294.013m + $80.800m - $69.113m = $305.7m", (f["ltmRevenue"], f["ltmRevenueEnd"]), (305.7, "2021-03-31"))
# Operating income: $149,291 + $48,763 - $32,388 (the 10-K's first quarter,
# not the $16,032 first filed) = $165.666m. Depreciation: the 10-K tags no
# quarters, so the 10-Q's own comparative, $27,259 (not $27,314 first filed):
# $110,650 + $28,766 - $27,259 = $112.157m. EBITDA $277.8m, below revenue.
eq("CAI: operating income $165.7m", f["ltmEbit"], 165.7)
eq("CAI: EBITDA $165.666m + $112.157m = $277.8m, not $294.1m", ebitda(f), (277.8, "2021-03-31"))
c = database.finalize({**copy.deepcopy(FIX["CAI"]["stored"]), **{k: v for k, v in f.items() if k in filings.FINANCIAL_FIELDS and k != "sharesOut"}})
eq("CAI: no longer flagged for an EBITDA above its revenue", any("exceeds LTM revenue" in x for x in c["flags"]), False)

# American Independence restated its first quarter of 2015 in the 10-Q for the
# first quarter of 2016 ($39,435 thousand), after its 10-K for 2015 had stated
# it at $43,557 thousand, the basis of that year's $183,266 thousand. The year
# less its own first quarter, plus the new quarter's $29,402 thousand:
# $183.266m - $43.557m + $29.402m = $169.1m. The 10-Q's comparative would put
# the year and the subtraction on two bases ($173.2m).
f = fin("AMIC")
eq("AMIC: revenue $169.1m, the first quarter subtracted on the year's own basis", (f["ltmRevenue"], f["ltmRevenueEnd"]), (169.1, "2016-03-31"))

# L3's 10-K for 2017 (0001140361-18-009565) tags its four quarters of
# operating income: $236m, $292m, $229m and $263m of the year's $1,020m. Its
# 10-Q of October 2018 restates the nine months of 2017 to $763m; the 10-Q of
# October 2017 had filed $628m. On the year's basis the nine months are $1,020m
# - $263m = $757m, and LTM to September 2018 is $1,020m + $844m - $757m.
f = fin("L3")
eq("L3: operating income $1,020m + $844m - $757m = $1,107m, not $1,236m", (f["ltmEbit"], f["ltmEbitEnd"]), (1107.0, "2018-09-28"))

# Steel Connect's 10-K for fiscal 2021 (0001628280-21-020879) states revenue of
# $613,766 thousand with IWCO in it; its 10-Q of June 2022 restates the nine
# months to April 2021 without IWCO ($178,552 thousand) and a later 10-K
# restates the year. The year was filed before the restatement, so the months
# subtracted are as filed with it, $477,766 thousand (10-Q of June 2021):
# $613.766m + $150.223m - $477.766m = $286.2m (the comparative would give $585.4m).
f = fin("STEEL CONNECT")
eq("Steel Connect: a year restated later is read against the months as filed with it, $286.2m", (f["ltmRevenue"], f["ltmRevenueEnd"]), (286.2, "2022-04-30"))

# Sanara MedTech moved a business to discontinued operations in its third
# quarter of 2025. Its 10-K for 2025 (0001493152-26-012352), on the new basis
# and never restated, states operating income of $7,304,538; the 10-Q of August
# 2026 states the first half of 2026 at $4,426,958 and restates the first half
# of 2025 to $3,312,839 (first filed as -$2,111,377).
f = fin("SANARA")
eq("Sanara: $7.305m + $4.427m - $3.313m = $8.4m, not $13.8m", (f["ltmEbit"], f["ltmEbitEnd"]), (8.4, "2026-06-30"))

# ── the debt read for net debt, against what else the facts tag ─────────────

# New Senior: net debt was read from a LongTermDebt of $116.7m (a footnote
# figure, at 31 December 2020) less cash of $24.7m at 31 March 2021, $92.0m.
# The check is made at the date of the debt read: the 10-K for 2020
# (0001610114-21-000011) tags NotesPayable of $1,486,164 thousand at 31
# December 2020, its mortgage notes.
f = fin("NEW SENIOR")
eq("New Senior: net debt as read is unchanged, $92.0m", f["netDebt"], 92.0)
eq("New Senior: the larger debt tagged at the date of the debt read is recorded", f["netDebtCheck"], {"kind": "larger", "tag": "NotesPayable", "value": 1486.2, "read": 116.7, "end": "2020-12-31"})
n = database.finalize({**copy.deepcopy(FIX["NEW SENIOR"]["stored"]), **{k: f.get(k) for k in filings.FINANCIAL_FIELDS}})
# EV $9.10 x 83.82m = $762.8m + $92.0m = $854.8m; the gap, $1,486.2m - $116.7m
# = $1,369.5m, is 160% of it.
eq("New Senior: its EV is flagged as uncertain, multiples in doubt", (any(x.startswith("net debt may be partial: NotesPayable of 1,486.2") for x in n["flags"]), "multiples" in n["doubt"], n["ev"]), (True, True, 854.8))

# Farmer Brothers at 31 December 2025: no debt read at the date (net debt is
# cash alone, -$4.2m), beside LongTermLineOfCredit of $21.3m.
f = fin("FARMER BROTHERS")
eq("Farmer Brothers: the revolver tagged at the date is recorded", (f["netDebt"], f["netDebtCheck"]["tag"], f["netDebtCheck"]["value"], f["netDebtCheck"]["read"]), (-4.2, "LongTermLineOfCredit", 21.3, 0.0))
eq("Ortho, L3, Sanara: no debt tagged at the date beyond what is read", [fin(k)["netDebtCheck"] for k in ("ORTHO", "L3", "SANARA")], [None, None, None])
# Steel Connect reads LongTermDebt of $10.5m beside $361.0m current: a
# LongTermDebt smaller than the current piece cannot hold it.
eq("Steel Connect: nothing counted twice", fin("STEEL CONNECT")["netDebtCheck"], None)

def chk(**kw) -> dict:
    row = {"id": "x", "status": "ok", "offerPrice": 10.0, "consideration": "cash", "sharesOut": 10.0, "netDebt": 50.0, "target": {"name": "X Inc", "cik": "1"}, "filed": "2024-02-01", "announced": "2024-01-01", "acquirerBasis": "x"}
    return database.finalize({**row, **kw})

# EV $100m + $50m = $150m; a tenth of it is $15m.
r = chk(netDebtCheck={"kind": "larger", "tag": "NotesPayable", "value": 70.0, "read": 50.0, "end": "2023-12-31"})
eq("a larger debt $20m above the debt read, over a tenth of EV: flagged", (any("net debt may be partial" in x for x in r["flags"]), "multiples" in r["doubt"]), (True, True))
r = chk(netDebtCheck={"kind": "larger", "tag": "NotesPayable", "value": 64.0, "read": 50.0, "end": "2023-12-31"})
eq("$14m above it, under a tenth: not flagged", r["flags"], [])
r = chk(netDebtCheck={"kind": "doubled", "tag": "LongTermDebtCurrent", "value": 16.0, "read": 50.0, "end": "2023-12-31"})
eq("current debt of $16m that may be counted twice, over a tenth: flagged", any("may count 16.0 of current debt twice" in x for x in r["flags"]), True)

# ── which rows are due, and what they cost ──────────────────────────────────

stored = {k: copy.deepcopy(FIX[k]["stored"]) for k in FIX}
eq("every fixture row was read at version 5", {k: r["financialsReader"] for k, r in stored.items()}, {k: 5 for k in stored})
eq("every one is due at version 6, and asks for its company facts", {k for k, r in stored.items() if filings.needs_financials_reread(r) and filings._facts_due(r)}, set(stored))
eq("none has a document read again for its share count (read at 5)", {k for k, r in stored.items() if filings._shares_due(r)}, set())
eq("a fresh 404 marker still waits its six months, and the row is stamped", filings._facts_due({**stored["ORTHO"], "companyFactsMissing": "2099-01-01"}), False)

# Ortho read again at the filing date: the facts give what they gave.
o = filings.reread_financials(copy.deepcopy(stored["ORTHO"]))
eq("Ortho read again: revenue, EBITDA, EBIT and net debt as before", tuple(o[k] for k in ("ltmRevenue", "ltmEbitda", "ltmEbit", "netDebt")), tuple(stored["ORTHO"][k] for k in ("ltmRevenue", "ltmEbitda", "ltmEbit", "netDebt")))

# ── the guard records what moved, under the reader's version ────────────────

cur = {k: filings.reread_financials(copy.deepcopy(r)) for k, r in stored.items()}
rep = guard.protect(copy.deepcopy(stored), cur)
rev = {(k, x["field"]): (x["from"], x["to"], x["cause"]) for k, r in cur.items() for x in r.get("revisions") or []}
cause = f"financialsReader 5 to {filings.FINANCIALS_READER}"
eq("guard: New Senior's EBITDA recorded as gained under the reader", rev.get(("NEW SENIOR", "ltmEbitda")), (None, 204.5, cause))
eq("guard: Snap One's EBITDA recorded as gained under the reader", rev.get(("SNAP ONE", "ltmEbitda")), (None, 87.5, cause))
eq("guard: Greystone's EBITDA recorded as revised under the reader", rev.get(("GREYSTONE", "ltmEbitda")), (2.9, 4.5, cause))
eq("guard: Platinum's count recorded as revised under the reader", rev.get(("PLATINUM", "sharesOut")), (24827.245, 24.827, cause))
eq("guard: nothing put back", (rep["keptPrior"], rep["restoredRows"]), ([], []))

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
