"""
A copy of skills/deal-slides/lib/face.py in the site's own repository, unchanged
below this paragraph: the two must agree on what is debt. Change it there first.

The balance sheet as the filing prints it, line by line, and the debt on it.

The tag-by-tag reading of debt (DEBT_STRUCTURES in lib/filings.py) knows the
combinations it has been taught. A coverage run over 2,400 companies
(docs/board-books-coverage-2026-12.md) showed what that misses, in both
directions: PepsiCo's two lines are a combination it had not met, so the
valuation pages were left out; Deere tags its long-term line in a way it does
not read, so $15bn of short-term debt was printed as all of it; Berkshire tags
its debt by business, so it read as a company with none.

EDGAR renders every statement of a filing as a small page of its own, in the
order printed, with the tag behind each line, whether the tag is a standard
one, the filer's own, or a line reported by business. This module reads that
page and answers one question with a proof:

  * every line is put under the subtotal it adds up to, working down the page,
    until the whole statement adds up to total liabilities and equity;
  * each line that is borrowing by its name is debt, once;
  * where the statement adds up, nothing is missing from the reading: a line
    that was not taken as debt is there to be named, and a balance sheet with
    no borrowing on it is a company that shows none.

Where the page does not add up, or a line mixes borrowings with something
else, the reading says so and proves nothing. Pure apart from `read`, which
is handed the fetch.
"""

from __future__ import annotations

import html
import re
from dataclasses import dataclass, field

_ROW = re.compile(r'<tr class="(r[a-z]+)">(.*?)</tr>', re.S)
_CELL = re.compile(r'<td (?:colspan="\d+" )?class="([a-z ]+)"[^>]*>(.*?)</td>', re.S)
_TAG = re.compile(r"defref_([A-Za-z0-9\-]+)_([A-Za-z0-9_\-=]+)")
_HEAD = re.compile(r"<th[^>]*>(.*?)</th>", re.S)
_SCALE = {"thousands": 1e3, "millions": 1e6, "billions": 1e9}


def _text(s: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s))).strip()


@dataclass
class Line:
    label: str
    tag: str
    #: as filed, in whole units of the reporting currency
    value: float
    #: the business or class the line is reported by, where it is ("Railroad, Utilities and Energy")
    member: str | None = None
    children: list["Line"] = field(default_factory=list)
    #: the heading the line stands under ("Current liabilities:")
    heading: str = ""


# ── the page ───────────────────────────────────────────────────────────────


def balance_sheet_page(summary: str) -> str | None:
    """The rendered page of the consolidated balance sheet, from a filing's FilingSummary.xml."""
    for rep in re.findall(r"<Report[^>]*>(.*?)</Report>", summary, re.S)[:80]:
        name = re.search(r"<ShortName>(.*?)</ShortName>", rep, re.S)
        page = re.search(r"<HtmlFileName>(.*?)</HtmlFileName>", rep)
        title = _text(name.group(1)) if name else ""
        if page and re.search(r"balance sheet|financial position|financial condition|assets and liabilities", title, re.I) and not re.search(r"parenthe|detail|polic", title, re.I):
            return page.group(1)
    return None


def _date(text: str) -> str | None:
    m = re.search(r"([A-Z][a-z]{2})[a-z]*\.? (\d{1,2}), (\d{4})", text)
    if not m:
        return None
    months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()
    return f"{m.group(3)}-{months.index(m.group(1)) + 1:02d}-{int(m.group(2)):02d}" if m.group(1) in months else None


def lines_of(page: str, date_: str, assets: float | None = None) -> tuple[list[Line], float]:
    """
    Every figure of the statement at one date, in the order printed, and the
    unit it is printed in.

    The unit is settled by `assets`, the total assets the filer tagged: a page
    in two currencies names one scale for both, and Chunghwa Telecom's says
    millions over a column printed in whole Taiwan dollars. The column and the
    unit are the ones that give the tagged figure; without one, nothing is read.
    """
    table = page.split('class="authRefData"')[0]
    top = table.split("</tr>")
    heads = [_text(h) for h in _HEAD.findall(top[0] + (top[1] if len(top) > 1 and "<th" in top[1] else ""))]
    title = heads[0] if heads else ""
    money = re.search(r"\bin (Thousands|Millions|Billions)", re.sub(r"shares in \w+", "", title, flags=re.I), re.I)
    said = _SCALE[money.group(1).lower()] if money else 1.0
    dates = [d for d in (_date(h) for h in heads[1:]) if d]
    for col in (i for i, d in enumerate(dates) if d == date_):
        printed = _printed(table, col)
        total = next((ln.value for ln in printed if ln.tag.split(":")[-1] == "Assets" and ln.member is None), None)
        if assets is None:
            return _scaled(printed, said), said
        for unit in (said, 1.0, 1e3, 1e6, 1e9):
            if total and abs(total * unit - assets) <= 0.0005 * abs(assets):
                return _scaled(printed, unit), unit
    return [], said


def _scaled(lines: list[Line], unit: float) -> list[Line]:
    for ln in lines:
        ln.value *= unit
    return lines


def _printed(table: str, col: int) -> list[Line]:
    """The figures of one column as printed, before their scale."""
    out: list[Line] = []
    member, heading = None, ""
    for kind, body in _ROW.findall(table):
        cells = _CELL.findall(body)
        if not cells or cells[0][0].split()[0] != "pl":
            continue
        label = _text(cells[0][1])
        tag = _TAG.search(cells[0][1])
        name = f"{tag.group(1)}:{tag.group(2)}" if tag else ""
        if kind == "rh" or "=" in name:
            member = re.sub(r"\s*\[(?:Member|Domain|Axis)\]", "", label) or None
            heading = ""
            continue
        values = [c for k, c in cells[1:] if k in ("nump", "num", "text")]
        raw = _text(values[col]) if col < len(values) else ""
        m = re.search(r"\(?-?\d[\d,]*(?:\.\d+)?\)?", raw)
        if not m or not re.search(r"\d", raw):
            if name.endswith("Abstract"):
                heading = label
            continue
        if re.search(r"Shares(?:Issued|Outstanding|Authorized)|CommonShares$|PerShare", name):
            continue  # a count or a price printed inside the statement, not money
        n = float(re.sub(r"[^\d.]", "", m.group(0)))
        out.append(Line(label=label, tag=name, value=-n if m.group(0)[0] in "(-" else n, member=member, heading=heading))
        if re.match(r"total\b", label, re.I):
            heading = ""
    return out


# ── which line is what ─────────────────────────────────────────────────────

_DEBT_WORDS = (
    r"\bdebts?\b|\bborrowings?\b|\bindebtedness\b|\bcommercial paper\b|\bdebentures?\b|\b(?:term|bank|mortgage) loans?\b|\bloans? payable\b|\bcredit (?:facilit|agreement|line)|\blines? of credit\b|\brevolv"
    r"|\bnotes? (?:and (?:loans?|bonds?|debentures?|mortgages?|other borrowings?) )?payable\b|\b(?:senior|subordinated|convertible|exchangeable|secured|unsecured|promissory|medium-term|long-term|short-term|current|equipment) (?:\w+ ){0,3}notes?\b"
    r"|\bbonds? payable\b|\bbonds\b|\bmortgages?\b|\bnotes, (?:net|less|current)|^notes?\b|\bbank overdrafts?\b|\b(?:first|second|junior)[- ]lien\b|\bcurrent (?:portion|maturities|installments?) of (?:long-term|the long-term)|\bmaturities of long-term|\bfinancial liabilities, (?:current|non-?current)|^loans?\b|\bterm loan|\bcollateralized financing"
    r"|\blong-?term obligations?\b(?!.*(?:benefit|closure))|^financial obligations?\b|\breceivables? (?:securiti[sz]ation|facility|financing)|\bsecuriti[sz]ation (?:facility|borrowing)"
    r"|\binterest[- ]bearing (?:loans|liabilities)|\bfinancing obligations?\b|\broyalty financing\b|\bsenior notes\b|\bnon-?recourse"
    # Ormat's project loans are lines called only "Full recourse"; Gemini owes "Related party loans"
    r"|^(?:full |limited )?recourse\b|^(?:related|third)[- ]party loans\b|^other notes\b(?!.*(?:accounts|trade|payable))|\bbond liabilities\b|\bsecuriti[sz]ation obligations?\b|^financing arrangements?\b|^(?:equipment|vehicle) financing\b"
)
DEBT = re.compile(_DEBT_WORDS, re.I)
#: by the tag, where the label is terse ("Due within one year")
DEBT_TAG = re.compile(
    r"^(?:us-gaap|ifrs-full):(?!.*(?:OtherThan|Receivable|Securities(?!Sold)|Issuance))(?:.*(?:Debt|Borrowings|CommercialPaper|NotesPayable|LoansPayable|LinesOfCredit|LineOfCredit|SeniorNotes|LoansAndNotesPayable))(?!.*(?:Related|DueTo))",
)
#: a line that names borrowing and is not: what a broker owes on securities, a deposit, a tax or a trade bill
NOT_DEBT = re.compile(
    r"securities (?:loaned|sold|borrowed|lent)|repurchase|\bdeposits?\b|customer accounts|derivative|receivable|\btax(?:es)?\b|notes? and accounts payable|accounts and notes payable|trade|bills? payable|due to (?:related|affiliate|customer)|discount|issuance costs?|interest payable|accrued interest|"
    r"pension|insurance|policy|noncontrolling|equity|treasury|marketable|investment|available-for-sale|held-to-maturity|allowance",
    re.I,
)
#: a borrowing line that carries something else beside it
MIXED = re.compile(r"(?:accounts payable|accrued|other (?:current )?liabilities|other payables).{0,60}(?:debt|borrowing|notes|loan)|(?:debt|borrowings?|notes|loans?).{0,40}(?:accounts payable|accrued (?!interest)|derivative|other (?:current |non-?current |long-term )?liabilit)", re.I)
#: a name that could be borrowing without saying so
UNSURE = re.compile(r"^(?!.*(?:benefit|pension|retirement|closure|warranty|performance|other long-?term obligation|settlement|client|customer|(?:accounts|notes|trade) and (?:notes|accounts)|at fair value|accrued)).*(?:obligation|facilit|\bnotes?\b(?! \d)|loan|\bcredit\b|repurchase|financing|funding|participation|financial liabilit)", re.I)
LEASE = re.compile(r"\bleases?\b", re.I)
#: funding that is the business itself: a bank's, a broker's or a clearing house's
DEPOSITS = re.compile(r"\bdeposits\b(?! (?:on|and other|received|from tenants))|customer accounts|due to customers", re.I)
#: money put aside for less than a year, by the words on a current asset's line: filers tag it two dozen ways
SET_ASIDE = re.compile(r"\binvestments?\b|\bsecurities\b|\bsecurity\b(?! deposit)|marketable|short-?\s?term (?:\w+ ){0,2}(?:deposits?|funds)|\b(?:time|fixed|term|bank) deposits?\b|certificates? of deposit|treasury (?:bills|bonds|notes)|\bcommercial paper\b|available[- ]for[- ]sale|held[- ]to[- ]maturity", re.I)
NOT_ASIDE = re.compile(r"^(?:total )?cash\b|jackpot|cash equivalents|investment income|accrued|deposits? on\b|held for investment|restricted|pledged|collateral|associat|affiliat|joint venture|equity[- ](?:method|account)|unconsolidated|non-?\s?current|long-?\s?term|receivable|segregated|clients?\b|customers?\b|settlement|\bfilm|content|real estate|\bleases?\b|net investment|advances|\btrust\b|\btax|held for sale|repurchase|borrowed|\bloans?\b|derivative|deferred", re.I)
LOANS_HELD = re.compile(r"\b(?:loans?|finance receivables?|financing receivables?|financing leases?)\b", re.I)


def kind_of(ln: Line) -> str:
    """debt | debt+lease | mixed | lease | deposits | other, for one liability line."""
    # What a line is shown net of says nothing about what it is: "Notes payable,
    # net of current maturities and debt issuance costs" (Churchill Downs).
    # Nor does a note in brackets of what the line includes: KapStone's $1,462m
    # is "Long-term debt (Includes $317,846 ... receivables credit facility)".
    # Gelesis's notes are "including due to related party" in the same way.
    bare = re.sub(r"\s*\((?:which )?includ(?:es|ing)\b[^()]*\)|,? including (?:amounts )?due to related part(?:y|ies)\b.*$", "", ln.label, flags=re.I) or ln.label
    label = re.sub(r"\s*[,(]?\s*\b(?:net of|less|including)\b(?=.*(?:issuance|discount|premium|financing costs)).*$", "", bare, flags=re.I) or bare
    if re.search(r"\bwarehouse\b|\bfloor ?-?plan\b", label, re.I):
        return "other"  # repaid by the loan or the car it funds when that is sold, never the company's own capital
    if re.search(r"^(?:trade )?accounts payable\b", label, re.I) and not re.search(r"\bdebts?\b|borrowing|\bnotes?\b|\bloans?\b|\bcredit\b|\bcommercial paper\b", label, re.I):
        return "other"  # suppliers, whatever the tag (O2Micro), and the cheques not yet cashed beside them (PetSmart's "and bank overdraft")
    if re.search(r"\b(?:compensation|incentives?|bonus(?:es)?)\b", label, re.I) and not re.search(r"\bdebts?\b|borrowing|\bnotes?\b|\bloans?\b", label, re.I):
        return "other"  # owed to employees: Ann's "Current portion of long-term performance compensation"
    if re.search(r"^(?:total )?other (?:long-?term|non-?current) (?:liabilities|obligations?)\b(?!.*(?:\bdebts?\b|borrowing|\bnotes?\b|\bloans?\b))", label, re.I):
        return "other"  # what is left once the borrowing has its own lines, whatever the tag: Vivint's held deferred pay and a fee owed to lenders to its customers
    if re.search(r"\bjackpots?\b|\blicen[cs](?:e|ing) agreements?\b|\bacquisition payables?\b|\bbook overdrafts?\b|^accrued (?:\w+ ){0,2}interest\b|^interest on\b", label, re.I):
        return "other"  # prizes owed to players (IGT), software rights, the price of a business, cheques not yet cashed (Humana), and interest due
    if re.search(r"financial liabilities of special purpose entit", label, re.I):
        return "other"  # settled from assets held against it: Temple-Inland's $2,140m stood beside $2,474m of them
    if re.search(r"\bperformance bonds?\b|guaranty funds?|margin deposits", label, re.I):
        return "other"  # what a clearing house holds for its members (CME), which does not make it a bank
    if re.search(r"\b(?:debts?|borrowings?|loans|financing) and derivative", label, re.I):
        return "mixed"  # Novartis's current line, and Ultrapar's loans
    if re.search(r"\b(?:debt|borrowings?|loans?|notes?)\b(?: payable)?,? (?:and|including|plus) (?:related )?accrued interest\b", label, re.I) and not re.search(r"receivable|deposit", label, re.I):
        return "debt"  # one line for what was borrowed and the interest on it
    if ln.tag.split(":")[-1] in ("LiabilitiesNoncurrent", "LiabilitiesCurrent", "NoncurrentLiabilities", "CurrentLiabilities"):
        return "other"  # EchoStar calls every liability due after a year "long-term obligations"
    if re.search(r"^us-gaap:LiabilitiesOtherThan", ln.tag) or re.search(r"^(?:us-gaap|ifrs-full):Other\w*Liabilities", ln.tag) and not re.search(r"\bdebt\b|borrowing|\bnotes?\b|\bloans?\b|\bbonds?\b", label, re.I):
        return "other"  # Exxon's "Long-term obligations" are its other liabilities by its own tag
    if re.search(r":LongTermLiabilitiesExcluding", ln.tag):
        return "other"  # Watsco's subtotal of its borrowings and its leases
    if re.search(r"^us-gaap:(?:Finance|Operating|Capital)Lease(?:Liability|Obligations)", ln.tag) and not re.search(r"\bdebt\b|borrowing|\bnotes?\b|\bloans?\b", label, re.I):
        return "lease"  # Caesars' financing obligations to the owners of its buildings
    if re.search(r"^leases? and other financ", label, re.I):
        return "lease"
    if re.search(r"^(?:(?:non-?)?current )?financial liabilities\b(?!.*fair value)", label, re.I):
        return "mixed"  # an IFRS filer's whole heading: borrowings, leases and derivatives together (SAP, Unilever, Korea Electric)
    if re.search(r"^(?:commercial paper|short-?term (?:debt|borrowings?)) and .{0,40}repurchase", label, re.I):
        return "debt"  # Apple's name for its short-term funding in 2020
    if re.search(r"^repurchase and loan agreements\b|^loan and repurchase agreements\b", label, re.I):
        return "debt"  # how Front Yard Residential borrowed on its houses: $1,621m, and all it owed
    if re.search(r"\breceivables? (?:securiti[sz]ation|facility|financing)|\bnotes? payable\b.{0,20}net (?:of )?(?:debt|discount)", label, re.I):
        return "debt"
    if re.search(r"^other long-?term obligations?\b", label, re.I) and not DEBT_TAG.search(ln.tag):
        return "other"
    if NOT_DEBT.search(label) and not re.search(r"\bdebt\b.{0,30}\(?net of|net of.{0,40}discount|less.{0,30}(?:discount|issuance)|unamortized", label, re.I):
        if re.search(r"^deposits\b|\bdeposits$|customer accounts|due to customers|deposits (?:by|from)", label, re.I):
            return "deposits"
        return "other"
    # A company's own tag says what its label leaves to the heading above:
    # Caterpillar's "Financial Products", under "Short-term borrowings".
    named = bool(DEBT.search(label)) or bool(re.search(r":(?!.*(?:OtherThan|Royalt|Derivative|Receivable|Issuance|Interest|Warrant)).*(?:Long-?[Tt]erm-?[Dd]ebt|Short-?[Tt]erm-?(?:[Dd]ebt|[Bb]orrowing)|CommercialPaper)", ln.tag))
    if not named and not DEBT_TAG.search(ln.tag):
        return "lease" if LEASE.search(label) else "other"
    if LEASE.search(label) and not DEBT.search(label):
        return "lease"  # by its label: Watsco tags "Current portion of lease liabilities" as debt and leases
    if LEASE.search(label) and re.search(r"operating lease", label, re.I) and not re.search(r"debt|borrow|notes|loan", label, re.I):
        return "lease"
    if MIXED.search(label):
        return "mixed"
    return "debt+lease" if LEASE.search(label) else "debt"


# ── adding up ──────────────────────────────────────────────────────────────


def tree(lines: list[Line], unit: float) -> list[Line]:
    """
    The lines with every subtotal holding the lines it is the sum of.

    Working down the page: a line equal to the sum of the lines straight above
    it is their total and takes them in. Two at least, or one repeated under a
    total's name; figures are rounded where they are printed, so each line may
    be half a unit out.
    """
    stack: list[Line] = []
    for ln in lines:
        run, took = 0.0, None
        # A small line can equal the two above it by chance; a line called a
        # total, or a large one, does not.
        named = bool(re.search(r"\btotal\b|^(?:non-?)?current liabilities(?:$| before\b)", ln.label, re.I))
        for k in range(1, len(stack) + 1):
            run += stack[-k].value
            slack = unit * (0.5 * (k + 1) + 0.01) if unit > 1 else 1.01
            if abs(run - ln.value) <= slack and ln.value and (k > 1 and (named or abs(ln.value) >= 2000 * unit) or (re.search(r"\btotal\b", ln.label, re.I) and stack[-1].value == ln.value)):
                # The longest run that adds up: a nil or offsetting pair above belongs to the total too.
                took = k
                if re.search(r"\btotal\b", ln.label, re.I) is None:
                    break
        if took:
            ln.children = stack[-took:]
            del stack[-took:]
        stack.append(ln)
    return stack


def leaves(ln: Line) -> list[Line]:
    if not ln.children:
        return [ln]
    parts = [x for c in ln.children for x in leaves(c)]
    # "Total long-term debt" over "Outstanding" and "Debt fair value
    # adjustments" (Kinder Morgan) is debt whatever its parts are called.
    if kind_of(ln) == "debt" and any(kind_of(x) != "debt" or x.value < 0 for x in parts):
        return [Line(ln.label, ln.tag, ln.value, ln.member, [], ln.heading)]
    return parts


@dataclass
class Face:
    """What the printed balance sheet says about borrowing at one date."""

    date: str
    unit: float
    #: the debt lines, each once, with "current", "noncurrent" or None beside it
    debt: list[tuple[Line, str | None]] = field(default_factory=list)
    leases: list[Line] = field(default_factory=list)
    mixed: list[Line] = field(default_factory=list)
    deposits: float = 0.0
    #: loans and finance receivables among the assets
    lending: float = 0.0
    assets: float = 0.0
    #: the statement adds up from its lines to total liabilities and equity
    adds_up: bool = False
    #: lines are reported by business and together make up the total
    by_member: bool = False
    #: every liability line that was not taken as debt, largest first
    rest: list[Line] = field(default_factory=list)

    #: the current assets, each once, where they add up to the total printed for them
    current: list[Line] | None = None
    #: the asset lines as printed, for a balance sheet that does not divide them into current and not
    printed: list[Line] = field(default_factory=list)

    def set_aside(self, tagged: float | None = None) -> list[Line] | None:
        """
        The short-term investments among the current assets, or None where the
        page does not list its current assets or they do not add up.

        A line is one by its words, or failing any, by holding the figure the
        filer tags as short-term investments (`tagged`). A tagged figure no
        line prints is inside another one. Where the other assets could hold
        it (Rio Tinto's $547m, RTX's $707m) it counts; where they could not,
        it is in cash equivalents (AST SpaceMobile's $2,500m), and is not
        counted twice.
        """
        if self.current is None:
            # No current assets to look among: a tagged figure stands unless no asset line could hold it. MoneyGram's is
            # part of its settlement assets, which are owed to the people whose money they are.
            holds = lambda ln: abs(ln.value - tagged) <= self.unit or ln.value > tagged and re.search(r"\bother\b|invest|securities", ln.label, re.I)  # noqa: E731
            return [] if tagged and self.printed and not re.search(r"current", " ".join(ln.label for ln in self.printed), re.I) and not any(holds(ln) for ln in self.printed) else None
        rows = [ln for ln in self.current if ln.value > 0]
        plain = lambda ln: re.sub(r"\(.*|,? of which.*|, (?:including|net of|pledged).*", "", ln.label)  # noqa: E731
        found = [ln for ln in rows if SET_ASIDE.search(ln.label) and not NOT_ASIDE.search(plain(ln)) and not re.search(r"Noncurrent|LongTerm|EquityMethod|Associates|Restricted|:CashEquivalents", ln.tag)]
        if not found and tagged:
            found = [ln for ln in rows if abs(ln.value - tagged) <= self.unit and not re.search(r"^cash|cash equivalents|receivable|inventor|prepaid|held for sale", ln.label, re.I)][:1]
        if not found and tagged:
            found = [Line(f"short-term investments inside {ln.label}", ln.tag, tagged) for ln in rows if ln.value >= tagged and re.search(r"financial assets|\bother\b.*\bassets\b", ln.label, re.I)][:1]
        return found

    @property
    def total(self) -> float:
        return sum(ln.value for ln, _s in self.debt)

    @property
    def proved(self) -> bool:
        return self.adds_up and not self.mixed

    @property
    def leases_included(self) -> bool:
        return any(kind_of(ln) == "debt+lease" for ln, _s in self.debt)


#: where equity (or what ranks just above it) begins, by the tag of the line
_WITH_MINORITY = ("StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest", "PartnersCapitalIncludingPortionAttributableToNoncontrollingInterest", "Equity")
_TOTAL_EQUITY = _WITH_MINORITY + ("StockholdersEquity", "PartnersCapital", "MembersEquity")
_CLOSING = re.compile(r"liabilities.*(?:equity|deficit|capital)|equity.*liabilities", re.I)
_EQUITY_LINE = re.compile(r"^(?:CommonStock|PreferredStock|AdditionalPaidIn|RetainedEarnings|CommonStocks|TemporaryEquity|RedeemableNoncontrolling|MinorityInterest|StockholdersEquity|IssuedCapital|Equity$|EquityAttributable|SharePremium|TreasuryS|AccumulatedOther|NoncontrollingInterests$|PartnersCapital|LimitedPartners|GeneralPartner|MembersEquity|MembersCapital|CommitmentsAndContingencies)")
_OWED_TAG = re.compile(r"Liabilit|Debt|Payable|Borrow|Deposit|Notes|Accrued|Unearned|Losses|Reinsurance|Loans")


def _is_total_liabilities(ln: Line) -> bool:
    return ln.tag.split(":")[-1] == "Liabilities" or bool(re.fullmatch(r"total liabilities", ln.label, re.I))


def _is_subtotal(ln: Line) -> bool:
    if DEBT.search(ln.label) and re.match(r"total\b", ln.label, re.I) and not ln.tag.endswith(("LiabilitiesNoncurrent", "LiabilitiesCurrent")):
        return False  # "Total debt due within one year" is a line of borrowing whatever is above it
    return not ln.children and (bool(re.match(r"total\b", ln.label, re.I)) or ln.tag.split(":")[-1] in ("LiabilitiesCurrent", "LiabilitiesNoncurrent", "CurrentLiabilities", "NoncurrentLiabilities"))


def _agree(lines: list[Line], target: float, unit: float) -> bool:
    """Whether the lines sum to the target, each allowed the half unit it was rounded by."""
    slack = unit * (0.5 * (len(lines) + 1) + 0.01) if unit > 1 else 2.0
    return bool(lines) and abs(sum(x.value for x in lines) - target) <= slack


_EQUITY_NAME = re.compile(r"\b(?:perpetual|equity|share capital|share premium|retained earnings|reserves?|treasury shares|non-?controlling|minority)\b", re.I)


def _is_owed(ln: Line) -> bool:
    """Whether a line is something owed, by its tag or its name: not equity, not an asset printed out of place."""
    tag = ln.tag.split(":")[-1]
    if not ln.value or _EQUITY_LINE.search(tag) or _EQUITY_NAME.search(ln.label) or re.search(r"Receivable|Assets", tag):
        return False
    return bool(_OWED_TAG.search(tag)) or kind_of(ln) != "other"


def _owed(roots: list[Line], target: float, unit: float) -> list[Line]:
    """
    The liabilities among the roots: all of them, or, where equity was printed
    first, the run at the end that makes the total. What is left out must not
    be owed. Intuit's "Current liabilities before customer fund deposits" was
    not read as a subtotal, so its parts, a short-term debt line among them,
    were passed over and the page still added up without them.
    """
    for k in range(len(roots)):
        if k and _is_owed(roots[k - 1]):
            break
        if _agree(roots[k:], target, unit) and not any(_is_subtotal(x) for x in roots[k:]):
            return roots[k:]
    return roots


def _side(ln: Line, under: set[int]) -> str | None:
    if id(ln) in under or re.search(r"\bcurrent (?:portion|maturit|install|debt|borrow|liab)|short-term|due within|within one year", ln.label, re.I) and not re.search(r"non-?current|less(?:,)? current|excluding current|net of current|including current", ln.label, re.I):
        return "current"
    if re.search(r"including (?:the )?current", ln.label, re.I):
        return None
    return "noncurrent"


def _copy(lines: list[Line]) -> list[Line]:
    return [Line(ln.label, ln.tag, ln.value, ln.member, [], ln.heading) for ln in lines]


def _whole(after: list[Line], assets: float, unit: float) -> tuple[list[Line], float]:
    """
    The lines owed and their sum where equity is printed among them or before
    them and no line totals the liabilities (Sanofi; a utility that opens with
    its capitalisation): every line down to total liabilities and equity, less
    the ones that are equity. Nothing where the statement does not add up.
    """
    close = next((i for i, ln in enumerate(after) if abs(ln.value - assets) <= 1.01 * unit and (_CLOSING.search(ln.label) or ln.tag.endswith(("LiabilitiesAndStockholdersEquity", "EquityAndLiabilities")))), None)
    if not close:
        return [], 0.0
    roots = tree(after[:close], unit)
    parts = [x for r in roots for x in leaves(r)]
    if not _agree(parts, assets, unit) or any(_is_subtotal(x) for x in parts):
        return [], 0.0
    # What stands under a total of equity is equity whatever it is called:
    # Ambev's "Carrying value adjustments".
    held: set[int] = set()

    def under(ln: Line, equity: bool) -> None:
        equity = equity or ln.tag.split(":")[-1] in _TOTAL_EQUITY and not DEBT.search(ln.label)
        if equity and not ln.children:
            held.add(id(ln))
        for c in ln.children:
            under(c, equity)

    for r in roots:
        under(r, False)
    owed = [x for x in parts if id(x) not in held and not _EQUITY_LINE.search(x.tag.split(":")[-1]) and not _EQUITY_NAME.search(x.label)]
    total = sum(x.value for x in owed)
    # Where the page totals its liabilities, that is what the lines must make.
    said = next((ln.value for ln in after[:close] if _is_total_liabilities(ln)), None)
    if total <= 0 or said is not None and abs(total - abs(said)) > unit * (0.5 * (len(owed) + 1) + 0.01) + 1:
        return [], 0.0
    return owed, total


def _current_assets(lines: list[Line], unit: float) -> list[Line] | None:
    """The lines a page's total of current assets is the sum of, or None."""
    def find(rows: list[Line]) -> Line | None:
        for ln in rows:
            if ln.children and (ln.tag.split(":")[-1] in ("AssetsCurrent", "CurrentAssets") or re.fullmatch(r"total current assets", ln.label.strip(), re.I)):
                return ln
            got = find(ln.children)
            if got:
                return got
        return None

    total = find(tree(_copy(lines), unit))
    rows = leaves(total) if total else []
    return rows if rows and not any(re.match(r"total\b", ln.label, re.I) for ln in rows) else None


def face_of(lines: list[Line], unit: float, date_: str) -> Face | None:
    """The debt on a statement's lines, and whether they add up."""
    whole = [ln for ln in lines if ln.member is None]
    split = [ln for ln in lines if ln.member is not None]
    i_assets = next((i for i, ln in enumerate(whole) if ln.tag.split(":")[-1] in ("Assets",) or re.fullmatch(r"total assets", ln.label, re.I)), None)
    if i_assets is None:
        return None
    assets = whole[i_assets].value
    face = Face(date=date_, unit=unit, assets=assets)
    face.current = _current_assets(whole[:i_assets] if i_assets >= 3 else whole, unit)
    face.printed = whole[:i_assets] if i_assets >= 3 else []
    # The liabilities: the lines up to total liabilities, or, where none is
    # printed, up to where equity begins. An IFRS statement may print equity
    # first, or put assets last.
    first = i_assets >= len(whole) - 3
    after, before = (whole[:i_assets], []) if first else (whole[i_assets + 1:], whole[:i_assets])
    end = next((i for i, ln in enumerate(after) if _is_total_liabilities(ln)), None)
    equity = next((ln.value for t in _TOTAL_EQUITY for ln in after if ln.tag.split(":")[-1] == t), None)
    begins = next((i for i, ln in enumerate(after) if _EQUITY_LINE.search(ln.tag.split(":")[-1])), None)
    if end is not None:
        rows, target = after[:end], after[end].value
    elif begins and equity is not None:
        rows, target = after[:begins], assets - equity
        if not any(ln.tag.split(":")[-1] in _WITH_MINORITY for ln in after):
            target -= next((ln.value for ln in after if ln.tag.endswith("MinorityInterest")), 0.0)
        # What ranks between the two (a minority's right to be bought out) is neither.
        target -= sum(ln.value for ln in after[begins:] if re.match(r"Redeemable|TemporaryEquity", ln.tag.split(":")[-1]))
    else:
        rows, target = [], 0.0
    if not rows or not _agree([x for r in tree(_copy(rows), unit) for x in leaves(r)], abs(target), unit) and not split:
        whole_rows, whole_target = _whole(_copy(after), assets, unit)
        if whole_rows:
            rows, target = whole_rows, whole_target
    if not rows:
        return None
    # A British balance sheet prints what is owed in brackets, down to net assets.
    if target < 0:
        rows = [Line(ln.label, ln.tag, -ln.value, ln.member, [], ln.heading) for ln in rows]
        target = -target
    own = [x for r in _owed(tree(rows, unit), target, unit) for x in leaves(r)]
    # A subtotal none of the lines above adds up to still hides its parts, so a
    # statement that closes only by counting one is not read line by line.
    face.adds_up = _agree(own, target, unit) and not any(_is_subtotal(x) for x in own)
    use = own
    if not face.adds_up and split:
        # Lines reported by business: with the undivided ones they must make up
        # total liabilities, or they are something else (what consolidated
        # entities hold, already inside the lines above).
        extra: list[Line] = []
        groups: dict[str, list[Line]] = {}
        for ln in split:
            groups.setdefault(ln.member or "", []).append(ln)
        for g in groups.values():
            at = next((i for i, ln in enumerate(g) if ln.tag.split(":")[-1] == "Assets" or re.fullmatch(r"total assets", ln.label, re.I)), None)
            stop = next((i for i, ln in enumerate(g) if _is_total_liabilities(ln)), None)
            tail = g[(at + 1 if at is not None else 0):(stop if stop is not None else len(g))]
            if at is None:
                tail = [ln for ln in tail if _OWED_TAG.search(ln.tag) and not re.search(r"Receivable|Assets|Securities|Prepaid", ln.tag)]
            extra += [x for r in tree(list(tail), unit) for x in leaves(r)]
        # A subtotal of undivided and divided lines together closes over neither
        # alone, so a line called a total is not counted as one of its parts.
        parts = [x for x in own if not _is_subtotal(x)]
        # And a line printed undivided and again by business is one line.
        again = {x.tag for x in extra}
        for keep in (parts, [x for x in parts if x.tag not in again]):
            if extra and _agree(keep + extra, target, unit):
                face.adds_up = face.by_member = True
                use = keep + extra
                break

    current = next((ln for ln in rows if ln.tag.split(":")[-1] in ("LiabilitiesCurrent", "CurrentLiabilities") or re.fullmatch(r"total current liabilities", ln.label, re.I)), None)
    under = {id(x) for x in leaves(current)} if current is not None and current.children else set()
    under |= {id(x) for x in use if re.search(r"^current liabilities", x.heading, re.I)}
    for ln in use:
        k = kind_of(ln)
        if k in ("debt", "debt+lease") and ln.value > 0:
            face.debt.append((ln, _side(ln, under)))
        elif k == "mixed" and ln.value > 0:
            face.mixed.append(ln)
        elif k == "lease":
            face.leases.append(ln)
        elif k == "deposits":
            face.deposits += ln.value
        if k in ("other", "lease", "deposits"):
            face.rest.append(ln)
    if face.debt:
        # Beside borrowings with a line of their own, the heading holds what is left: derivatives and puts (Brookfield).
        aside = [ln for ln in face.mixed if re.match(r"(?:(?:non-?)?current )?financial liabilities\b", ln.label, re.I)]
        face.mixed = [ln for ln in face.mixed if ln not in aside]
        face.rest += aside
    face.rest.sort(key=lambda x: -abs(x.value))
    held = [x for r in tree([Line(ln.label, ln.tag, ln.value) for ln in before], unit) for x in leaves(r)] if before else []
    face.lending = sum(x.value for x in held + [ln for ln in split if re.search(r"Receivable|Loans", ln.tag)] if x.value > 0 and LOANS_HELD.search(x.label) and not re.search(r"payable|held for sale|right-of-use|prepaid|trade|\baccounts and\b", x.label, re.I))
    return face


def read(get, base: str, date_: str, assets: float | None = None) -> Face | None:
    """The face of the balance sheet in the filing at `base` (its folder on EDGAR), or None where it is not rendered or does not carry the total assets tagged."""
    try:
        page = balance_sheet_page(get(f"{base}/FilingSummary.xml", accept="text/xml").decode("utf-8", "ignore"))
        if not page or not page.endswith(".htm"):
            return None
        lines, unit = lines_of(get(f"{base}/{page}", accept="text/html").decode("utf-8", "ignore"), date_, assets)
        return face_of(lines, unit, date_) if lines else None
    except Exception:  # noqa: BLE001 - a page that cannot be read proves nothing; the tags stand alone
        return None
