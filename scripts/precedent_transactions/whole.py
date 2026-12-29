"""
Whether the price read is all a holder is paid.

A deal's equity value is a price times every share, so the price has to be the
whole of what one share receives. Where the consideration includes the buyer's
shares the price read is often the cash alone ($49.00 of CareFusion's package,
beside 0.0777 of a BD share), and until December 2026 the cash was multiplied
out as if it were the price. `whole_price` reads the wording the price stands
in, and answers one of:

  cash     the holders are paid this and nothing else (Activision's $95.00: the
           shares elsewhere in the proxy are not theirs)
  choice   it is one alternative, all in cash, that a holder may choose instead
           of the shares, usually subject to a cap (Nalco's $38.80 or 0.7005 of
           an Ecolab share)
  value    the filing calls it the value of the whole package (Dominion's
           $78.25)
  part     it is paid together with shares
  None     the wording settles nothing, which is a reason to withhold the
           value and never to assume one

Every answer but None carries the passage it rests on. One reading does not
outvote another: where the filing's own sentences disagree, nothing is settled.
"""
from __future__ import annotations

import re
from collections import Counter

#: 2 moves every answer: bump it with any change to what a sentence means
WHOLE_READER = 1

_N = r"(?:\((?:[ivx]+|[a-z]|\d)\)\s*)?"
#: the buyer's paper, as the terms name it
_SHARES = re.compile(
    r"exchange\s+ratio|(?:stock|share|unit|equity)\s+consideration|\bCVRs?\b|contingent\s+(?:value|consideration)|depositary\s+shares"
    r"|(?:\d*\.\d{2,}|\b\d+|\bone|\ba\s+(?:number|fraction)|\bthat\s+number)\)?\s+(?:of\s+(?:an?|one)\s+|of\s+|validly\s+issued,?\s+|fully\s+paid,?\s+|(?:and\s+)?non-?assessable\s+|newly\s+issued\s+|duly\s+authorized,?\s+)*(?:[A-Z][\w.&’'-]*\s+){0,6}(?:(?:Class\s+[A-Z]|common|ordinary|voting|subordinate)\s+){0,3}(?:shares?|units?|stock|ADSs?)\b"
    r"|\bin\s+(?:[A-Z][\w.&’'-]*\s+){1,5}(?:common\s+|ordinary\s+)?(?:stock|shares|units)\b",
)
_PAID = re.compile(r"right\s+to\s+receive|will\s+receive|would\s+receive|entitled\s+to\s+receive|converted\s+into|exchanged\s+for|consideration\s+(?:of|consist)|will\s+be\s+paid", re.I)
#: another security, or another use of a price altogether
_OTHER = re.compile(
    r"preferred|liquidation|accrued\s+and\s+unpaid|accumulated\s+and\s+unpaid|purchase\s+(?:right|a\s+unit|price\s+of)|per\s+unit,\s+subject\s+to\s+adjustment|subscription|private\s+placement|\bPIPE\b|reinvestment|exercise\s+price|\boptions?\b|warrants?\b|partnership\s+unit|closing\s+price\s+of|fractional|fraction\s+of\s+a\s+share\s*$|additional\s+cash\s+consideration|base\s+consideration|mixed\s+election"
    r"|\bproposal\b|\bproposed\b|indication\s+of\s+interest|non-?binding|termination\s+fee|special\s+(?:cash\s+)?(?:distribution|dividend)|terminated|previously\s+announced|hypothetical|illustrat|for\s+example|holds?\s+100\s+shares|if\s+(?:a|an|you)\s+\w+\s+(?:own|hold)",
    re.I,
)
_VALUE_BEFORE = re.compile(
    r"\b(?:implied|aggregate|total|blended|headline)\s+(?:[a-z-]+\s+){0,3}(?:value|consideration|price)(?:\s+(?:of|for|to|per|the|each|holders?|consideration|merger|transaction|share|common|stock|represented|offered|by|be|received|paid)|\s+[A-Z][\w.&’'-]*){0,14}\s+(?:of|is|was|at|to|equal\s+to|approximately)(?:\s+approximately)?\s*$"
)
_VALUE_AFTER = re.compile(r"^\s*(?:per\s+(?:\w+\s+){1,4})?(?:in|of)\s+(?:implied|total|aggregate)\s+(?:value|consideration)", re.I)


#: how an election is scaled back, which is arithmetic on the terms and not the terms
_SCALING = re.compile(r"\bpro\s?rat\w*\s+(?:factor|amount|portion)|multipl|product\s+of|(?:election|elections)\s+(?:has|have|had)\s+been\s+made|did\s+not\s+make|made\s+(?:a|an|no|the)\s+(?:\w+\s+)?election|cash\s+remaining|as\s+a\s+result\s+of\s+the\s+(?:\w+\s+)?proration", re.I)
#: a value on another day than the deal's, or of another price than the one agreed
_NOT_AGREED = re.compile(r"\b(?:proposals?|proposed|indication|non-?binding|hypothetical|illustrative|minimum|customary|practicable|would\s+have\s+represented|aggregate\s+(?:purchase\s+price|consideration\s+of)|current\s+multiples|termination|terminate|initial\s+offer)\b", re.I)
#: whose shares are being paid for: "each share of Pivotal Class A Common Stock"
_WHOSE = re.compile(r"\bshares?\s+of\s+((?:[A-Z][\w&’'.-]*\s+){1,5}?)(?:(?:Class\s+\w+|[Vv]oting|[Cc]ommon|[Oo]rdinary|[Rr]estricted)\s+)+(?:[Ss]tock|[Ss]hares?)")
_ANYONE = {"the", "company", "our", "class", "common", "seller", "target", "corp", "inc", "holdings", "group", "capital", "bank", "financial", "trust", "of", "and", "united", "american", "first", "national"}


#: what a name may carry that says nothing of whose it is: its legal form, and the words round it in the sentence
_FORM = re.compile(r"(?:the|of|and|&|each|all|such|new|old|former|legacy|outstanding|issued|unrestricted|voting|non-?voting|class|series|[a-z]|inc|corp(?:oration)?|co(?:mpany)?|ltd|limited|plc|llc|lp|l\.p|n\.?v|s\.?a|holdings?|group|bancorp\w*|bancshares|bankshares|financial|bank)\.?", re.I)


def _letters(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


#: places two banks of one state share, which say nothing of which it is
_PLACES = {"Virginia", "Carolina", "Georgia", "Florida", "Tennessee", "Kentucky", "Pennsylvania", "Jersey", "York", "England", "Ohio", "Michigan", "Indiana", "Illinois", "Wisconsin", "Texas", "California", "Washington", "Oregon", "Maryland", "Louisiana", "Alabama", "Mississippi", "Missouri", "North", "South", "East", "West", "Northern", "Southern", "Eastern", "Western"}


def _initials(word: str, whole: str) -> bool:
    """Whether a short word in capitals is made of the name's letters, taken in order and from its first."""
    if not (word.isupper() and 2 <= len(word) <= 5):
        return False
    at = 0
    for n, c in enumerate(_letters(word)):
        at = whole.find(c, at) + 1
        if not at or not n and at != 1:
            return False
    return True


def _defined_as_another(word: str, whole: str, texts) -> bool:
    """Whether the document gives a short name to a company other than the target: Virginia Community Bankshares, Inc. ("VCB"). One it never defines says nothing."""
    given = []
    for t in texts:
        for m in re.finditer(r"[(“\"]" + re.escape(word) + r"[)”\"]", t):
            before = re.search(r"([^()]{4,90})\([^()]{0,60}$", t[max(0, m.start() - 150):m.end() - 1])
            if before:
                given.append(before.group(1))
    named = [[w for w in re.findall(r"[A-Z][A-Za-z]{2,}", g) if w.lower() not in _ANYONE and w not in _PLACES and not _FORM.fullmatch(w)] for g in given]
    named = [n for n in named if n]
    return bool(named) and not any(_letters(w) in whole for n in named for w in n)


def _anothers(sentence: str, target: str | None, texts: list[str] | tuple = ()) -> bool:
    """
    Whether the shares paid for are some other company's. A proxy describes
    deals its filer has done or its subsidiary is doing: $3.11 was paid for
    Southern Community's shares in Capital Bank's filing, and $15.00 for
    Pivotal's in VMware's. A name that shares a word with the target's and
    adds one of its own is another company (Carolina Trust, bought earlier by
    Carolina Financial). An abbreviation is the target's where its letters run
    through the target's name in order, as BHI's do through Baker Hughes Inc,
    and otherwise has the benefit of the doubt (WMB is Williams) unless the
    document gives it to another company, as it gives VCB to Virginia
    Community Bankshares in Bay Banks of Virginia's sale.
    """
    if not target:
        return False
    whole = _letters(target)
    said = [m.group(1).strip() for m in _WHOSE.finditer(sentence)]
    if not said:
        return False
    for name in said:
        words = [re.sub(r"[’']s?$", "", w) for w in re.findall(r"[A-Za-z0-9&’'-]+", name)]
        if all(w.lower() in _ANYONE for w in words) and any(w.lower() in ("company", "seller", "target", "our") for w in words):
            return False
        # Every word the name carries has to be the target's: in its name, its initials, or a legal form.
        if any(_letters(w) and w.lower() not in _ANYONE and (len(_letters(w)) > 2 and _letters(w) in whole or _initials(w, whole)) for w in words) and all(
            _letters(w) in whole or _initials(w, whole) or w in _PLACES or _FORM.fullmatch(w) for w in words
        ):
            return False
        if len(words) == 1 and words[0].isupper() and len(words[0]) <= 5 and not _defined_as_another(words[0], whole, texts):
            return False
    return True


def _money(offer: float) -> re.Pattern:
    forms = {f"{offer:,.2f}", f"{offer:.2f}"} if abs(offer * 100 - round(offer * 100)) < 1e-6 else {f"{offer:,.3f}", f"{offer:,.4f}", f"{offer:g}"}
    if offer == int(offer):
        forms.add(f"{offer:.0f}")
    return re.compile(r"\$\s?(?:" + "|".join(sorted(map(re.escape, forms), key=len, reverse=True)) + r")(?!\d|,\d|\.\d|\s+(?:million|billion))")


def _sentence(text: str, start: int, end: int) -> tuple[str, str]:
    """What stands before and after the price in its own sentence (a full stop inside a number or 'Inc.' does not end one)."""
    before, after = text[max(0, start - 700):start], text[end:end + 450]
    stop = re.compile(r"(?<!\bInc)(?<!\bCorp)(?<!\bLtd)(?<!\bCo)(?<!\bNo)(?<!\bU\.S)(?<!\bvs)(?<!\b[A-Z])[.?!][”\"’)]?\s+(?=[A-Z“\"•(])")
    cuts = list(stop.finditer(before))
    if cuts:
        before = before[cuts[-1].end():]
    cut = stop.search(after)
    return before, after[:cut.start()] if cut else after


def _reads(before: str, after: str) -> str | None:
    """What one sentence says of the price between `before` and `after`."""
    whole = f"{before} $ {after}"
    if _VALUE_BEFORE.search(before) or _VALUE_AFTER.match(after):
        # "the implied value of the stock consideration of $4.75" is a part of it
        if re.search(r"(?:stock|share|cash|unit|equity)\s+(?:consideration|portion|component)[^$]{0,40}$", before, re.I) and not re.search(r"merger\s+consideration[^$]{0,40}$", before, re.I):
            return None
        return None if _NOT_AGREED.search(whole) else "value"
    paid = list(_PAID.finditer(before))
    if not paid or _OTHER.search(whole) or _SCALING.search(whole):
        return None
    lead = before[paid[-1].end():]
    # "converted into the right to receive": the words between are the terms
    shares_before, shares_after = _SHARES.search(lead), _SHARES.search(after)
    if not re.search(r"\bcash\b|without\s+interest", lead + after[:160], re.I):
        return None
    if not shares_before and not shares_after:
        # Bullets and "a combination of" say that more follows than was read.
        if re.search(r"combination|\bboth\b|\beither\b|election|\b(?:i|a|1|x)\)\s*$|•", lead + after[:60], re.I) or re.search(r"\b(?:stock|shares|units)\b(?!\s*(?:held|owned|of\s+(?:Company|common)))", after, re.I):
            return None
        return "cash"
    joins = []
    if shares_after:
        between = after[:shares_after.start()]
        joins.append("or" if re.search(r"\bor\b", between) and not re.search(r"\b(?:and|plus|together\s+with)\b\s*" + _N + r"\S*\s*$|\bplus\b", between) else "and" if re.search(r"\b(?:and|plus|together\s+with)\b|[;•]", between) else "?")
    if shares_before:
        between = lead[shares_before.end():]
        joins.append("and" if re.search(r"\b(?:and|plus|together\s+with)\b(?:(?!\bor\b).)*$", between, re.S) else "or" if re.search(r"\bor\b", between) else "?")
    if "and" in joins:
        # "8.00 in cash and 1.5274 shares; or 1.8716 shares; or $43.50 in cash":
        # what the price itself is joined to is what counts, and it is the last.
        return "part" if "or" not in joins else None
    if re.match(r"[^.;]{0,120}?[;,]?\s+(?:and|plus)\s+(?:\((?:ii|b|y|2)\)\s*|one\s|\d*\.\d)", after):
        return None
    if joins and set(joins) == {"or"} and re.search(r"elect|\beither\b|option\s+of|choice|choose|\bor\b", whole, re.I):
        return "choice"
    return None


def whole_price(texts: list[str], offer: float | None, target: str | None = None) -> dict | None:
    """{"reads": cash | choice | value | part, "excerpt": the passage, "seen": how often each was read}, or None where the wording does not settle it."""
    if not offer:
        return None
    rx, seen, first = _money(offer), Counter(), {}
    flats = [re.sub(r"\s+", " ", t) for t in texts]
    for flat in flats:
        for m in rx.finditer(flat):
            before, after = _sentence(flat, m.start(), m.end())
            kind = _reads(before, after)
            if kind and not _anothers(before + after, target, flats):
                seen[kind] += 1
                first.setdefault(kind, (before[-320:] + m.group(0) + after[:320]).strip())
    if not seen:
        return None
    # Paid with shares in any sentence that says so: an election between cash,
    # shares and a mixture prints its cash price in the first alone.
    top, n = seen.most_common(1)[0]
    if top != "part" and seen["part"] and not (top == "choice" and n >= 3 * seen["part"]):
        return None
    if len(seen) > 1 and top == "part" and n < 3 * (sum(seen.values()) - n):
        return None
    if {"cash", "choice"} <= set(seen) and n < 3 * (sum(seen.values()) - n):
        return None
    if {"cash", "value"} <= set(seen):
        return None
    return {"reads": top, "excerpt": first[top], "seen": dict(seen)}
