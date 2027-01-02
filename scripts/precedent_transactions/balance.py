"""
Net debt at a deal's balance sheet: proved, or withheld with the reason.

The first reader took debt from two short lists of tags and read a missing tag
as nil. Electronic Arts tags its $1,884m as SeniorNotes, so its row said net
cash of $1,518m; 816 of the 2,646 rows with an enterprise value in December
2026 had no debt in them at all, and nothing told the ones that owe nothing
from the ones whose tag was not on the list.

The balance sheet the filing prints settles it (face.py). Where its liabilities
add up line by line, the borrowing on it is the debt, and a page with none is a
company that owes none. Where it cannot be read or does not add up, the tags
stand only if they give both sides of the debt. Otherwise there is no net debt,
and no enterprise value is made without one.
"""

from __future__ import annotations

import re

from . import face as X

_CURRENT = ("LongTermDebtCurrent", "DebtCurrent", "ShortTermBorrowings", "LongTermDebtAndCapitalLeaseObligationsCurrent", "CommercialPaper", "NotesPayableCurrent")
_WHOLE = ("DebtLongtermAndShorttermCombinedAmount", "LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities", "DebtAndCapitalLeaseObligations")
#: Debt liabilities outside the lists above, in $: evidence that the tags do
#: not give the whole, never added, because which concept is the total differs
#: from filer to filer (NotesPayable is New Senior's whole $1,485m of mortgage
#: debt beside a $116.7m LongTermDebt footnote figure; elsewhere it is one note
#: among many). Asset concepts named like debt (MortgageLoansOnRealEstate), a
#: facility's capacity and an instrument's face amount are not on the list.
_OTHER = ("LongTermDebt", "NotesPayable", "NotesAndLoansPayable", "LoansPayable", "LongTermNotesPayable", "SecuredDebt", "UnsecuredDebt", "SecuredLongTermDebt", "UnsecuredLongTermDebt",
          "SeniorNotes", "SeniorLongTermNotes", "ConvertibleNotesPayable", "ConvertibleLongTermNotesPayable", "LongTermLineOfCredit", "LineOfCredit", "OtherLongTermDebt", "OtherLongTermDebtNoncurrent")
_LONG = ("LongTermDebtNoncurrent", "LongTermDebtAndCapitalLeaseObligations")
_CASH = ("CashAndCashEquivalentsAtCarryingValue", "CashAndCashEquivalents", "Cash", "CashAndDueFromBanks")
_CASH_AND_RESTRICTED = ("CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalentsIncludingDisposalGroupAndDiscontinuedOperations")
_RESTRICTED = ("RestrictedCashAndCashEquivalents", "RestrictedCash")
_INVESTED = ("ShortTermInvestments", "MarketableSecuritiesCurrent", "AvailableForSaleSecuritiesDebtSecuritiesCurrent", "AvailableForSaleSecuritiesCurrent")

#: what a business development company holds, at fair value
_OWNED = ("InvestmentOwnedAtFairValue", "InvestmentOwnedFairValue")
#: how the reason starts where the company's trade, and not a failed reading, is why there is no net debt (guard.py)
TRADES = ("a bank:", "an insurer:", "a lender:", "a broker:", "an investment company:")


def _page(fl, get, end: str) -> X.Face | None:
    """The printed balance sheet at `end`, from the first filing that carried it."""
    row = fl.at("Assets", end) or fl.at("LiabilitiesAndStockholdersEquity", end)
    if not row or not row.get("accn"):
        return None
    base = f"https://www.sec.gov/Archives/edgar/data/{int(fl.cik)}/{row['accn'].replace('-', '')}"
    try:
        page = X.balance_sheet_page(get(f"{base}/FilingSummary.xml", accept="text/xml").decode("utf-8", "ignore"))
        if not page or not page.endswith(".htm"):
            return None
        html = get(f"{base}/{page}", accept="text/html").decode("utf-8", "ignore")
    except Exception as e:  # noqa: BLE001
        if "404" in str(e):  # EDGAR rendered no statements for this filing
            return None
        raise  # the row keeps what it has and is asked again
    try:
        lines, unit = X.lines_of(html, end, row["val"])
        return X.face_of(lines, unit, end) if lines else None
    except (ValueError, IndexError, KeyError, ZeroDivisionError):
        return None


def trade_of(sic: str | None, x: X.Face | None, owned: float = 0.0) -> str | None:
    """Why net debt does not describe a company whose borrowings are its trade, or None (the rule of lib/filings.py finances)."""
    code = int(sic) if str(sic or "").isdigit() else 0
    share = lambda v: v / x.assets if x and x.assets else 0.0  # noqa: E731
    if 6020 <= code <= 6036 or code == 6712 or x and share(x.deposits) > 0.1 and 6000 <= code < 6800 and not 6500 <= code < 6600:
        return "a bank: its deposits and borrowings fund its loans"
    if 6300 <= code <= 6399 and code != 6324:
        return "an insurer: its investments back what it owes policyholders"
    repo = sum(ln.value for ln in x.rest if "repurchase" in ln.label.lower()) if x else 0.0
    # Warehouse lines fund the mortgages a lender is about to sell (Guild Holdings: $1,224m, beside $340m of notes).
    warehouse = 6000 <= code < 6200 and x is not None and share(sum(ln.value for ln in x.rest if "warehouse" in ln.label.lower())) > 0.1
    if warehouse or 6000 <= code < 6200 and (share(x.lending) > 0.3 if x else code in (6111, 6141, 6153, 6159, 6162)) or code == 6798 and x and (share(x.lending) > 0.5 or share(repo) > 0.1):
        return "a lender: its borrowings fund its loans"
    if code == 6211 and x and any(ln.value > 0.02 * x.assets and re.search(r"repurchase|payables? to (?:customers|broker|clients)|securities sold|sold,? (?:but )?not yet purchased|collateralized financings", ln.label, re.I) for ln in x.rest + [ln for ln, _s in x.debt]):
        return "a broker: its borrowings fund its clients' and its own positions"
    if not code and share(owned) > 0.5:  # a business development company has no industry code
        return "an investment company: its borrowings fund the loans and shares it holds"
    return None


def net_debt(fl, get, end: str, sic: str | None = None) -> dict:
    """
    {"netDebt", "debt", "cash", "basis", "proof"} in $m at one balance sheet
    date, or {"why"}. `fl.at(tag, end)` gives the value a filing of the day
    tagged at a date; `get` is the fetch.
    """
    x = _page(fl, get, end)
    val = lambda tags: next(((t, float(r["val"])) for t in tags for r in [fl.at(t, end)] if r), None)  # noqa: E731
    trade = trade_of(sic, x, (val(_OWNED) or ("", 0.0))[1])
    if trade:
        return {"why": trade}
    cash = val(_CASH)
    if cash is None:
        both = val(_CASH_AND_RESTRICTED)
        if both is None:
            return {"why": f"cash is not tagged at {end}"}
        held = val(_RESTRICTED)
        cash = (both[0], both[1] - held[1]) if held and held[1] <= both[1] else both
    # A lone "Cash" tag can be the cash in a note (MoneyGram's $2,143m is its customers'): the printed line is the company's.
    if x is not None and cash[0] != _CASH[0] and x.printed and not any(abs(ln.value - cash[1]) <= x.unit for ln in x.printed):
        own = next((ln for ln in x.printed if re.match(r"(?:total )?cash,?(?: and| &)? (?:cash |short-term )?equivalents", ln.label, re.I)), None)
        cash = ("cash and cash equivalents as printed", own.value) if own else cash
    # The page says what is set aside where its current assets add up; the tags speak for a page that does not.
    invested = val(_INVESTED)
    aside = x.set_aside(invested[1] if invested else None) if x is not None else None
    if aside is not None:
        invested = (" + ".join(ln.label for ln in aside), sum(ln.value for ln in aside)) if aside else None
    whole, current, longer = val(_WHOLE), [(t, float(fl.at(t, end)["val"])) for t in _CURRENT if fl.at(t, end)], val(_LONG)
    if x is not None and x.proved:
        debt = x.total
        basis = " + ".join(f"{ln.label} {ln.value / 1e6:,.1f}" for ln, _s in x.debt) or "no borrowing on the balance sheet"
        # What falls due within a year can sit inside accrued liabilities, with only the rest on a line of its own.
        hidden = next((v for t, v in current if t in ("LongTermDebtCurrent", "LongTermDebtAndCapitalLeaseObligationsCurrent") and v > 0), 0.0)
        if x.debt and hidden and not any(s == "current" for _ln, s in x.debt) and all(abs(ln.value - hidden) > x.unit for ln, _s in x.debt) and longer and abs(longer[1] - x.total) <= 2 * x.unit * (len(x.debt) + 1):
            debt += hidden
            basis += f" + current maturities {hidden / 1e6:,.1f}, inside another line"
        # Debt told only in the notes stands inside another line of the page.
        if not x.debt and whole and whole[1] > 0:
            debt, basis = whole[1], whole[0]
        proof = "the balance sheet as printed"
    elif whole and whole[1] >= max([v for _t, v in current] + [longer[1] if longer else 0.0]):
        debt, basis, proof = whole[1], whole[0], "the company's own total"
    elif longer and current:
        # One current total holds the others; two of its parts are added.
        by = dict(current)
        short = by.get("DebtCurrent")
        if short is None:
            short = by.get("LongTermDebtCurrent", by.get("LongTermDebtAndCapitalLeaseObligationsCurrent", 0.0)) + by.get("ShortTermBorrowings", by.get("CommercialPaper", 0.0))
        debt, basis, proof = longer[1] + short, " + ".join([*by, longer[0]]), "tags for both sides of the debt"
        if x is not None and x.debt and x.total > 1.05 * debt:
            return {"why": f"the balance sheet at {end} prints {x.total / 1e6:,.1f} of borrowing and the tags give {debt / 1e6:,.1f}"}
    else:
        seen = "could not be read" if x is None else "does not add up line by line"
        return {"why": f"the balance sheet at {end} {seen} and the tags do not give the whole of the debt"}
    if proof != "the balance sheet as printed":
        more = max(((v, t) for t in _OTHER + _CURRENT for v in [float((fl.at(t, end) or {"val": 0})["val"])]), default=(0.0, ""))
        if more[0] > 1.25 * debt + 10e6:
            return {"why": f"{more[1]} of {more[0] / 1e6:,.1f} is tagged at {end} beside the {debt / 1e6:,.1f} of debt the other tags give"}
    net = debt - cash[1] - (invested[1] if invested else 0.0)
    return {"netDebt": round(net / 1e6, 1), "debt": round(debt / 1e6, 1), "cash": round((debt - net) / 1e6, 1), "proof": proof,
            "basis": f"{basis} - {cash[0]}" + (f" - {invested[0]}" if invested else "")}
