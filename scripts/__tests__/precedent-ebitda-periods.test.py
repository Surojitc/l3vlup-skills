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
                             reader stopped there

and every LTM was read by period end alone, so a quarter that ended before
the announcement but was filed after it was read as if public: Ortho's EBITDA
at its filing date came from a 10-Q filed a month later. Figures are now read
only as filed on or before the announcement; one that only a later filing
gives is left out, and the row says so (Ortho at its agreement date has no
LTM in the company facts until its 10-K of March 2022).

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
sys.path.insert(0, str(ROOT / "scripts" / "__tests__"))

import precedent_pages  # noqa: E402

from precedent_transactions import database, filings, guard  # noqa: E402

FIX = {f["key"]: f for f in json.loads((ROOT / "scripts" / "__tests__" / "fixtures" / "precedent-ebitda-periods.json").read_text())}
BY = {f["cik"].zfill(10): f for f in FIX.values()}
filings.fetch_json = lambda url: precedent_pages.with_balances(BY[url.split("CIK")[1].split(".json")[0]]["companyfacts"], url.split("CIK")[1].split(".json")[0])  # no network
filings.fetch = precedent_pages.fetch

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

# American Independence, 10-K for 2015 (0000097196-16-000040), filed 6 June
# 2016: operating income $6,510 thousand, D&A $1,605 thousand. Its 10-Q to
# March 2016 was filed on 1 August, after the 28 June announcement, so the
# year is all there is.
f = fin("AMIC")
eq("AMIC: EBITDA $6.510m + $1.605m = $8.1m, both for 2015", ebitda(f), (8.1, "2015-12-31"))
eq("AMIC: revenue is the year's too, $183.3m: the next 10-Q came after the deal was public", (f["ltmRevenue"], f["ltmRevenueEnd"]), (183.3, "2015-12-31"))

# Ortho at its agreement date, 22 December 2021. Its only fiscal-year figures
# in the company facts come from its 10-K for 2021, filed 8 March 2022 (the
# 10-K of March 2021 carries none), so nothing filed by the agreement gives a
# twelve months: no LTM, and the row says the figures came later. The earlier
# readings built $516.1m from that 10-K.
f = fin("ORTHO", "2021-12-22")
eq("Ortho at the agreement: no LTM figure filed by then", (f.get("ltmRevenue"), f.get("ltmEbit"), ebitda(f)), (None, None, (None, None)))
eq("Ortho at the agreement: the figures filed only after it are named", f["filedAfterAnnouncement"], ["ltmRevenue", "ltmEbitda", "ltmEbit"])
o = database.finalize({**copy.deepcopy(FIX["ORTHO"]["stored"]), "announced": "2021-12-22", **{k: f.get(k) for k in filings.FINANCIAL_FIELDS}})
eq("Ortho at the agreement: the row says so", any(x.startswith("not filed by the announcement: LTM revenue, LTM EBITDA, LTM EBIT") for x in o["flags"]), True)
# At the filing date, 11 April 2022: the 10-Q to 3 April 2022 was filed on 10
# May, after it, so the twelve months are the fiscal year to 2 January 2022
# (10-K, 8 March 2022): $173.9m + D&A $328.1m = $502.0m, not the $488.4m the
# file of 7 November built from that later 10-Q.
f = fin("ORTHO")
eq("Ortho at the filing date: the fiscal year, $502.0m to 2 January 2022", ebitda(f), (502.0, "2022-01-02"))

# McAfee, announced 18 August 2010, tagged revenue as SalesRevenueNet in its
# 10-Q of 6 August 2010, but its 10-K for 2009 tagged the year as Revenues
# (SalesRevenueNet's 2009 appears only in the 10-K of February 2011). As filed
# by the announcement, SalesRevenueNet has no year, so Revenues gives the
# twelve months: $1,927.332m + Q1 2010 $502.745m - Q1 2009 $447.709m =
# $1,982.4m to March 2010. The file had $2,002.9m to June, from the 2011 10-K.
f = fin("MCAFEE")
eq("McAfee: revenue from the concept that has a year filed by then, $1,982.4m to March 2010", (f["ltmRevenue"], f["ltmRevenueEnd"], f["revenueTag"]), (1982.4, "2010-03-31", "us-gaap:Revenues"))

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

# Belo, 10-K for 2012 (0001193125-13-093743), filed 6 March 2013, tags the
# year's depreciation, $30,103 thousand in its text, as $30,103: with the 10-Q
# to March 2013 the twelve months of D&A read -$0.456m, which is no D&A.
f = fin("BELO")
eq("Belo: operating income $229.6m stands", (f.get("ltmEbit"), f.get("ltmEbitEnd")), (229.6, "2013-03-31"))
eq("Belo: the negative D&A is passed over, and no EBITDA is made from it", ebitda(f), (None, None))

# Greystone, announced 18 June 2013: its 10-K for the year to May 2013 (with a
# DepreciationDepletionAndAmortization of -$174,289) was filed in September,
# after it. The LTM is to February 2013 as filed by then: operating income
# $2.937m + $1.664m - $1.597m = $3.004m; D&A $1.166m + $0.996m - $0.867m =
# $1.295m.
f = fin("GREYSTONE")
eq("Greystone: EBITDA $3.004m + $1.295m = $4.3m to February 2013", ebitda(f), (4.3, "2013-02-28"))

# Two filers made up to show the guards, one fiscal year each.
def facts(**tags) -> dict:
    return {"entityName": "Made Up Inc", "facts": {"us-gaap": {t: {"units": {"USD": [{"start": "2023-01-01", "end": "2023-12-31", "val": v * 1e6, "form": "10-K", "filed": "2024-02-01", "fy": 2023, "fp": "FY", "accn": "a"}]}} for t, v in tags.items()}}}


def made_up(cf: dict, asof: str = "2024-03-01") -> dict:
    real = filings.fetch_json
    filings.fetch_json = lambda url: cf
    try:
        return filings.financials_at("0000000097", asof)
    finally:
        filings.fetch_json = real


# Depreciation of $50m beside a utility segment's D&A of $30m: the segment's
# concept is a fallback, never read before a usual one for the same year.
f = made_up(facts(OperatingIncomeLoss=100.0, Depreciation=50.0, UtilitiesOperatingExpenseDepreciationAndAmortization=30.0))
eq("a utility segment's D&A is never read before Depreciation: $100m + $50m", (f["ltmEbitda"], f["ebitdaBasis"].endswith("+ Depreciation)")), (150.0, True))
# A part of revenue that runs to a later quarter never replaces the total.
# Revenues: the year 2023 $100m, the first quarter of 2024 $27m, with no first
# quarter of 2023 beside it, so its twelve months fall back to the year.
# Contract revenue, a part: $30m, $9m and $8m, twelve months to March 2024 of
# $31m, later, but $9m against $27m for the quarter both tag.
def obs(start, end, v, form="10-Q", filed="2024-05-01"):
    return {"start": start, "end": end, "val": v * 1e6, "form": form, "filed": filed, "accn": form + end}
cf = {"entityName": "Part Inc", "facts": {"us-gaap": {
    "Revenues": {"units": {"USD": [obs("2023-01-01", "2023-12-31", 100.0, "10-K", "2024-02-01"), obs("2024-01-01", "2024-03-31", 27.0)]}},
    "RevenueFromContractWithCustomerExcludingAssessedTax": {"units": {"USD": [obs("2023-01-01", "2023-12-31", 30.0, "10-K", "2024-02-01"), obs("2023-01-01", "2023-03-31", 8.0, "10-Q", "2023-05-01"), obs("2024-01-01", "2024-03-31", 9.0)]}},
}}}
f = made_up(cf, "2024-06-01")
eq("a part with a later twelve months never replaces the total: Revenues' $100m for 2023", (f["ltmRevenue"], f["ltmRevenueEnd"], f["revenueTag"]), (100.0, "2023-12-31", "us-gaap:Revenues"))

# LongTermDebt of $50m, which by its definition holds current maturities, beside
# LongTermDebtCurrent of $10m, with no non-current concept and no balance sheet
# to read: which of the two is the whole cannot be told, so there is no net debt.
def bs(v, end="2023-12-31"):
    return {"units": {"USD": [{"end": end, "val": v * 1e6, "form": "10-K", "filed": "2024-02-01", "accn": "k"}]}}
cf = facts(OperatingIncomeLoss=10.0)
cf["facts"]["us-gaap"].update(Assets=bs(100.0), LongTermDebt=bs(50.0), LongTermDebtCurrent=bs(10.0), CashAndCashEquivalentsAtCarryingValue=bs(5.0))
f = made_up(cf)
eq("one side of the debt tagged and no page: withheld, with the reason", (f["netDebt"], f["netDebtWhy"]), (None, "the balance sheet at 2023-12-31 could not be read and the tags do not give the whole of the debt"))
cf["facts"]["us-gaap"]["LongTermDebtNoncurrent"] = bs(40.0)
f = made_up(cf)
eq("both sides tagged: $40m + $10m - $5m = $45m", (f["netDebt"], f["netDebtProof"]), (45.0, "tags for both sides of the debt"))
cf["facts"]["us-gaap"]["SeniorNotes"] = bs(90.0)
f = made_up(cf)
eq("a larger debt tagged beside them: withheld", (f["netDebt"], f["netDebtWhy"]), (None, "SeniorNotes of 90.0 is tagged at 2023-12-31 beside the 50.0 of debt the other tags give"))

# A bank's revenue below its own net interest income is its fees alone: 1st
# Constitution's $0.5m beside $58.5m. The concept's name does not tell: TCF
# tags its fees as Revenues.
def bank(sic="6022", **tags):
    real = filings.fetch_json
    filings.fetch_json = lambda url: facts(**tags)
    try:
        f = filings.financials_at("0000000097", "2024-03-01", sic)
    finally:
        filings.fetch_json = real
    return f.get("ltmRevenue"), f.get("revenueTag"), f.get("ltmRevenueWhy")
WHY = "the 0.5 tagged as revenue is less than the net interest income of 58.5, so it is only the fees"
eq("a bank's fees are not its revenue", bank(RevenueFromContractWithCustomerExcludingAssessedTax=0.5, InterestIncomeExpenseNet=58.5), (None, None, WHY))
eq("nor where they are tagged Revenues", bank(Revenues=0.5, InterestIncomeExpenseNet=58.5), (None, None, WHY))
eq("a bank that tags the whole keeps it", bank(Revenues=80.0, InterestIncomeExpenseNet=58.5), (80.0, "us-gaap:Revenues", None))
eq("as does one that lends nothing itself", bank(Revenues=58.0), (58.0, "us-gaap:Revenues", None))
eq("and a company that is no bank, with interest on idle cash", bank("2834", Revenues=0.5, InterestIncomeExpenseNet=58.5), (0.5, "us-gaap:Revenues", None))
told = database.finalize({"id": "a", "status": "ok", "offerPrice": 10.0, "sharesOut": 10.0, "target": {"name": "A Bank"}, "filed": "2024-03-01", "ltmRevenue": None, "ltmRevenueWhy": WHY})
eq("and the row says so", "no LTM revenue: " + WHY in told["flags"], True)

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

# L3, announced 12 October 2018: its 10-Q to September was filed on 25
# October, so the twelve months are to June 2018. The 10-K for 2017
# (0001140361-18-009565) tags the quarters of 2017: $236m and $292m of
# operating income in the first half, $528m on the year's basis. The 10-Q of
# July 2017 had first filed $565m, and the 10-Q of July 2018 restates it to
# $531m. LTM $1,020m + $572m - $528m = $1,064m.
f = fin("L3")
eq("L3: operating income $1,020m + $572m - $528m = $1,064m, on the year's own quarters", (f["ltmEbit"], f["ltmEbitEnd"]), (1064.0, "2018-06-29"))

# Steel Connect, announced 12 June 2022, moved IWCO to discontinued
# operations in its 10-Q of 14 June 2022, after the announcement. As filed by
# the announcement, the year to July 2021 ($613,766 thousand, 10-K of October
# 2021) and the six months to January 2022 and 2021 ($246,051 and $325,981
# thousand, 10-Q of March 2022) all include IWCO: $613.766m + $246.051m -
# $325.981m = $533.8m. The restatement filed two days later is not read.
f = fin("STEEL CONNECT")
eq("Steel Connect: a restatement filed after the announcement is not read: $533.8m to January 2022", (f["ltmRevenue"], f["ltmRevenueEnd"]), (533.8, "2022-01-31"))

# Sanara MedTech moved a business to discontinued operations in its third
# quarter of 2025. Its 10-K for 2025 (0001493152-26-012352), on the new basis
# and never restated, states operating income of $7,304,538; the 10-Q of 12 May
# 2026 states the first quarter of 2026 at $2,646,581 and restates the first
# quarter of 2025 to $825,530 (first filed as -$2,080,029). The 10-Q to June
# was filed after the 29 July announcement.
f = fin("SANARA")
eq("Sanara: $7.305m + $2.647m - $0.826m = $9.1m to March 2026", (f["ltmEbit"], f["ltmEbitEnd"]), (9.1, "2026-03-31"))

# ── the check on rows whose debt an earlier reader took from tags alone ──────
# (what replaced it is in precedent-net-debt.test.py)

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
eq("every one is due at version 7, and asks for its company facts", {k for k, r in stored.items() if filings.needs_financials_reread(r) and filings._facts_due(r)}, set(stored))
eq("none has a document read again for its share count (read at 5)", {k for k, r in stored.items() if filings._shares_due(r)}, set())
eq("a fresh 404 marker still waits its six months, and the row is stamped", filings._facts_due({**stored["ORTHO"], "companyFactsMissing": "2099-01-01"}), False)

# Ortho read again at the filing date: as filed by then, the fiscal year.
o = filings.reread_financials(copy.deepcopy(stored["ORTHO"]))
eq("Ortho read again: EBITDA $502.0m and EBIT $173.9m to 2 January 2022", (o["ltmEbitda"], o["ltmEbit"], o["ltmEbitdaEnd"]), (502.0, 173.9, "2022-01-02"))

# ── the guard records what moved, under the reader's version ────────────────

cur = {k: filings.reread_financials(copy.deepcopy(r)) for k, r in stored.items()}
rep = guard.protect(copy.deepcopy(stored), cur)
rev = {(k, x["field"]): (x["from"], x["to"], x["cause"]) for k, r in cur.items() for x in r.get("revisions") or []}
cause = f"financialsReader 5 to {filings.FINANCIALS_READER}"
eq("guard: New Senior's EBITDA recorded as gained under the reader", rev.get(("NEW SENIOR", "ltmEbitda")), (None, 204.5, cause))
eq("guard: Snap One's EBITDA recorded as gained under the reader", rev.get(("SNAP ONE", "ltmEbitda")), (None, 87.5, cause))
eq("guard: Greystone's EBITDA recorded as revised under the reader", rev.get(("GREYSTONE", "ltmEbitda")), (2.9, 4.3, cause))
eq("guard: Belo's EBITDA recorded as withdrawn under the reader", rev.get(("BELO", "ltmEbitda")), (229.1, None, cause))
eq("guard: Ortho's EBITDA recorded as revised under the reader", rev.get(("ORTHO", "ltmEbitda")), (488.4, 502.0, cause))
eq("guard: Platinum's count recorded as revised under the reader", rev.get(("PLATINUM", "sharesOut")), (24827.245, 24.827, cause))
eq("guard: nothing put back", (rep["keptPrior"], rep["restoredRows"]), ([], []))

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
