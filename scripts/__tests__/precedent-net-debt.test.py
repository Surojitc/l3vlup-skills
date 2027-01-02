#!/usr/bin/env python3
"""
Net debt at a deal: proved on the balance sheet the target printed, or withheld
with the reason, and no enterprise value made without it.

    python3 scripts/__tests__/precedent-net-debt.test.py

WHY THIS EXISTS
---------------
In December 2026, 816 of the 2,646 deals with an enterprise value had no debt
in it: the reader looked for a few tags and took a missing one as nil.
Electronic Arts read as net cash of $1,518m beside $1,884m of senior notes, AES
as net cash of $1,758m beside $30.8bn of debt. Every figure below is worked by
hand from the lines of the balance sheet itself, recorded as EDGAR rendered it.
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(ROOT / "scripts" / "__tests__"))

import precedent_pages  # noqa: E402
from precedent_transactions import database, filings  # noqa: E402

filings.fetch_json = lambda url: precedent_pages.FACTS[url.split("CIK")[1].split(".json")[0]]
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


def nd(cik: str, asof: str, sic: str | None = None) -> dict:
    return filings.financials_at(cik, asof, sic)


PAGE = "the balance sheet as printed"
for name, cik, asof, sic, want in (
    ("Electronic Arts, June 2025: notes $400m + $1,484m, cash $1,518m, short-term investments $112m", "0000712515", "2025-09-28", "7372", 400 + 1484 - 1518 - 112),
    ("AES, September 2025: recourse $1,442m + $4,804m, non-recourse $2,944m + $21,659m, cash $1,758m", "0000874761", "2026-03-01", "4991", 1442 + 4804 + 2944 + 21659 - 1758),
    ("Kenvue, June 2025: loans and notes $1,553m + long-term debt $7,057m, cash $1,070m", "0001944048", "2025-11-02", "2844", 1553 + 7057 - 1070),
    ("New Senior, March 2021: debt $1,485.0m, cash $24.7m, never the $116.7m footnote", "0001610114", "2021-06-28", None, 1460.2),
    ("Farmer Brothers, December 2025: the revolver $21.3m, cash $4.2m", "0000034563", "2026-03-03", None, 17.1),
    ("L3, June 2018: $581m + $3,319m, cash $1,366m", "0001039101", "2018-10-12", None, 581 + 3319 - 1366),
):
    f = nd(cik, asof, sic)
    eq(name, (f["netDebt"], f["netDebtProof"], f["netDebtWhy"]), (float(want), PAGE, None))

f = nd("0001124140", "2025-11-19", "8071")
eq("Exact Sciences, September 2025: convertible notes $2,325.6m less cash and marketable securities of $1,003.1m", (f["netDebt"], f["netDebtBasis"].endswith("- Marketable securities")), (1322.5, True))

# WGL's page is not proved; its tags give both sides, commercial paper included.
f = nd("0001103601", "2017-01-25")
eq("WGL: long-term debt $1,444.3m + commercial paper $331.4m - cash $5.6m", (f["netDebt"], f["netDebtProof"]), (1770.1, "tags for both sides of the debt"))

f = nd("0000028412", "2025-10-05", "6021")
eq("Comerica: a bank has no net debt", (f["netDebt"], f["netDebtWhy"]), (None, "a bank: its deposits and borrowings fund its loans"))
f = nd("0001465740", "2026-03-27", "6798")
eq("Two Harbors: a mortgage REIT is a lender, though its code is a REIT's", (f["netDebt"], f["netDebtWhy"]), (None, "a lender: its borrowings fund its loans"))
from precedent_transactions import balance, face  # noqa: E402

fund = face.Face(date="2021-06-30", unit=1e3, assets=1000e6)
eq("a business development company has no industry code: told by what it owns", balance.trade_of(None, fund, 960e6), "an investment company: its borrowings fund the loans and shares it holds")
dealer = face.Face(date="2012-09-30", unit=1e3, assets=8586e6, rest=[face.Line("Payable to customers", "", 461e6)])
eq("a broker's financing carries its clients' positions (Knight Capital)", balance.trade_of("6211", dealer), "a broker: its borrowings fund its clients' and its own positions")
eq("an adviser under the same code with a term loan has a net debt (Greenhill)", balance.trade_of("6211", fund), None)
eq("a manufacturer with a stake in another is not one", (balance.trade_of("3559", fund, 960e6), balance.trade_of(None, fund, 200e6)), (None, None))
# Three pages that print no borrowing read as owing some, found on 2 January 2027: PetSmart's 10-Q for November 2014 says it had none.
kind = lambda label, tag="": face.kind_of(face.Line(label, tag, 1e6))  # noqa: E731
eq("suppliers and uncashed cheques are not borrowing (PetSmart), nor suppliers under a borrowing tag (O2Micro)", [kind("Accounts payable and bank overdraft"), kind("Accounts payable", "us-gaap:NotesAndLoansPayableCurrent")], ["other", "other"])
eq("pay owed to employees is not borrowing (Ann)", kind("Current portion of long-term performance compensation"), "other")
D = "us-gaap:OtherLongTermDebtNoncurrent"
eq("what is left over is not borrowing under a borrowing tag (Vivint, NRC)", [kind("Other long-term obligations", D), kind("Other long-term liabilities", D), kind("Other long-term debt", D), kind("Other long-term liabilities and notes payable", D) != "other"], ["other", "other", "debt", True])
eq("nor prizes (IGT), licences (CCC), a purchase price, uncashed cheques (Humana) or interest due", [kind(x, D) for x in ("Jackpot liabilities, current portion", "Current portion of long-term licensing agreement—Net", "Other Short Term Acquisition Payable", "Book overdraft", "Accrued mortgage interest", "Interest on related party loan payable")], ["other"] * 6)
eq("nor what an entity settles from assets held for it (Temple-Inland)", kind("Nonrecourse Financial Liabilities of Special Purpose Entities", D), "other")
eq("money raised against future royalties is, the long-term part as much as the current (Insmed), and a royalty owed is not", [kind("Current portion of royalty financing agreement"), kind("Royalty financing agreement"), kind("Royalties payable")], ["debt", "debt", "other"])
eq("a loan with its interest still is, and so are non-recourse debt and a financial liability by itself (Homeinns)", [kind("Note payable and accrued interest"), kind("Non-recourse debt"), kind("Financial liability, current portion", "us-gaap:ConvertibleNotesPayableCurrent")], ["debt"] * 3)
eq("a bank overdraft on its own line is, and so is what falls due of long-term debt", [kind("Bank overdraft"), kind("Current portion of long-term debt")], ["debt", "debt"])
eq("a line of suppliers and borrowing together is still mixed", kind("Accounts payable and short-term debt"), "mixed")
f = nd("0000890801", "2010-08-18")
eq("McAfee, 2010: no page to read and one side tagged, so nothing is said", (f["netDebt"], f["netDebtWhy"]), (None, "the balance sheet at 2010-06-30 could not be read and the tags do not give the whole of the debt"))


# ── what a row says without one ─────────────────────────────────────────────
def row(**kw) -> dict:
    return database.finalize({"id": "x", "status": "ok", "offerPrice": 10.0, "consideration": "cash", "sharesOut": 10.0, "target": {"name": "X Inc", "cik": "1"}, "filed": "2024-02-01", "announced": "2024-01-01",
                              "acquirerBasis": "x", "ltmRevenue": 50.0, "ltmEbitda": 10.0, "ltmEbit": 8.0, **kw})


r = row(netDebt=None, netDebtWhy="a bank: its deposits and borrowings fund its loans", ev=100.0, evLtmRev=2.0)
eq("no net debt: the equity value stands, with no enterprise value or multiple left from before", [r.get(k) for k in ("equityValue", "ev", "evLtmRev", "evLtmEbitda", "evLtmEbit")], [100.0, None, None, None, None])
eq("and the row says why", ("no enterprise value: a bank: its deposits and borrowings fund its loans" in r["flags"], "multiples" in r["doubt"]), (True, True))
r = row(netDebt=0.0)
eq("a net debt of nil that was read is a figure: EV $100m, 10.0x EBITDA", (r["ev"], r["evLtmEbitda"], r["flags"]), (100.0, 10.0, []))


# ── two filings of one deal ─────────────────────────────────────────────────
def lent(own: dict, theirs: dict) -> tuple:
    deal = {"status": "ok", "offerPrice": 10.0, "consideration": "cash", "target": {"name": "X Inc", "cik": "1"}, "acquirer": "Buyer Inc", "announced": "2010-01-01"}
    rows = database.dedupe({"a": {**deal, "id": "a", "source": "DEFM14A", "filed": "2010-02-01", "premium1Day": 0.2, "netDebt": None, **own}, "b": {**deal, "id": "b", "source": "SC 13E3", "filed": "2010-01-15", "ltmRevenue": 50.0, "netDebt": -262.5, "netDebtBasis": "x", **theirs}})
    main = next(r for r in rows.values() if r["status"] == "ok")
    return main["id"], main.get("ltmRevenue"), main.get("netDebt")


proved = {"netDebtProof": PAGE}
eq("an earlier filing's proved net debt fills a gap", lent({}, proved), ("a", 50.0, -262.5))
eq("one nobody proved does not, though its revenue does", lent({}, {}), ("a", 50.0, None))
eq("nor does any where this filing's own reading said why there is none", lent({"netDebtWhy": "a bank: x"}, proved), ("a", 50.0, None))


# ── a request that fails is not an answer ───────────────────────────────────
def down(url, accept="text/html", **_kw):
    raise RuntimeError("HTTP Error 503: Service Unavailable")


filings.fetch = down
stored = {"id": "ea", "status": "ok", "offerPrice": 210.0, "announced": "2025-09-28", "target": {"cik": "0000712515", "sic": "7372"}, "netDebt": -1518.0, "financialsReader": 6}
again = filings.reread_financials(dict(stored))
eq("EDGAR down: the row keeps what it had and is still due", (again["netDebt"], again["financialsReader"], filings.needs_financials_reread(again)), (-1518.0, 6, True))
filings.fetch = precedent_pages.fetch
again = filings.reread_financials({**stored, "netDebtCheck": {"kind": "larger"}})
eq("read again: corrected, and the old check of the old figure is gone", (again["netDebt"], "netDebtCheck" in again, filings.needs_financials_reread(again)), (254.0, False, False))

borrower = filings.reread_financials({**stored, "netDebt": 254.0, "filledFrom": {"netDebt": "dg", "premium1Day": "dg"}, "premium1Day": 0.2})
eq("what the row now reads for itself is no longer called borrowed", borrower["filledFrom"], {"premium1Day": "dg"})

# KapStone's proxy named $1.36bn of net debt beside the $79.1m read, and Neff's buyer $690m beside $219.6m: each a line whose own words hid it.
from precedent_transactions import face  # noqa: E402

line = lambda label, tag: face.kind_of(face.Line(label, tag, 1.0, None))  # noqa: E731
eq("a note in brackets does not say what the line is: KapStone's $1,462m", line("Long-term debt (Includes $317,846 at September 30, 2017, associated with the receivables credit facility)", "us-gaap:LongTermNotesAndLoans"), "debt")
eq("a second lien loan is borrowed: Neff's $458m", line("Second lien loan, net of debt issue costs and original issue discount", "us-gaap:JuniorSubordinatedNotes"), "debt")
eq("notes owed partly to a related party are notes: Gelesis", line("Convertible promissory notes held at fair value, including due to related party of $17,100", "x:ConvertiblePromissoryNoteHeldAtFairValueIncludingDueToRelatedPartyCurrent"), "debt")
eq("Front Yard borrows on its houses under repurchase and loan agreements", line("Repurchase and loan agreements", "aamc:SecuredDebtRepurchaseAgreementsAndLoanAgreements"), "debt")
eq("receivables are still not debt", line("Payable to customers (including receivables collected)", "x:PayableToCustomers"), "other")

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
