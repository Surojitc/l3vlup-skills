#!/usr/bin/env python3
"""
EBITDA for the latest twelve months both of its pieces are filed for, D&A as
the whole line, and a share count tagged a thousand times too large.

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
four built on a D&A that read negative, and three share counts tagged with
three zeros too many (Platinum Underwriters valued at $892.8bn).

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

# ── which rows are due, and what they cost ──────────────────────────────────

stored = {k: copy.deepcopy(FIX[k]["stored"]) for k in FIX}
eq("every fixture row was read at version 5", {k: r["financialsReader"] for k, r in stored.items()}, {k: 5 for k in stored})
eq("all of them are due at version 6", all(filings.needs_financials_reread(r) for r in stored.values()), True)
asks = {k for k, r in stored.items() if filings._facts_due(r)}
# Operating income and no EBITDA: New Senior, AMIC, Hill-Rom, Snap One, Jagged
# Peak. EBITDA on Depreciation alone: CAI. EBITDA below operating income (the
# negative D&A): Greystone. Platinum's count needs only the row; Ortho's
# EBITDA is on the whole D&A line.
eq("the company facts are asked for only where version 6 can change them", asks, {"NEW SENIOR", "AMIC", "HILL-ROM", "SNAP ONE", "JAGGED PEAK", "CAI", "GREYSTONE"})
eq("a row read at version 5 with an EBITDA on the whole D&A line is stamped, no request", filings._facts_due(stored["ORTHO"]), False)
eq("nor is its document read again for the share count", filings._shares_due(stored["ORTHO"]), False)

# The stamping pass changes only the version on Ortho, and scales Platinum.
o = filings.reread_financials(copy.deepcopy(stored["ORTHO"]))
eq("Ortho stamped: the version moves, nothing else", ({k: v for k, v in o.items() if k != "financialsReader"}, o["financialsReader"]), ({k: v for k, v in stored["ORTHO"].items() if k != "financialsReader"}, filings.FINANCIALS_READER))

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
