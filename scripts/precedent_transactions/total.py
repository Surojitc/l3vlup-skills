"""
The value of a package of cash and shares, where the filing prints it and the
terms reproduce it.

A proxy that pays $53.75 in cash and 1.434 of an AT&T share nearly always says
what the two come to on the last day before the deal: in a sentence ("the
implied value was $107.50, based on AT&T's closing price of $37.49 on October
21, 2016"), or in a table of the two share prices beside an "equivalent value".
The wordings are endless and the arithmetic is one, so this reads the
arithmetic: a printed total is taken only where

    cash + exchange ratio x the buyer's share price = the total

to the cent, with all four printed, the cash and the ratio paid together in the
terms for this company's own shares, and the day printed beside the buyer's
price. Nothing is worked out that the filing does not print.

Tribune's $36.95 is why the day and the terms both matter: $35.00 + 0.23 x
$8.50 is $36.95 to the cent, and $36.95 is Sinclair's own share price.
"""
from __future__ import annotations

import re
from collections import Counter
from datetime import date

from . import announcement, whole

TOTAL_READER = 1
#: how far before the agreement (and after it) a day may be and still be the deal's
BEFORE, AFTER = 14, 1

_MONTHS = "January February March April May June July August September October November December".split()
_DAY = re.compile(r"\b(" + "|".join(_MONTHS) + r")\s+(\d{1,2}),?\s+(20\d\d)\b")
_USD = re.compile(announcement.USD + r"\s?(\d{1,4}(?:,\d{3})*\.\d{1,4})(?!\d)(?!\s*(?:million|billion))")
_RATIO = re.compile(r"(?<![\d.,$])(\d{0,2}\.\d{2,6})(?![\d%])")
_UNIT = re.compile(r"^\)?\s*(?:\([^)]{0,60}\)\s*)?(?:(?:of|an?|one|validly|issued|fully|paid|and|non-?assessable|newly|duly|authorized|the|exchange|ratio)[,\s]+|\(the [^)]{0,60}\)\s*){0,10}(?:[A-Z][\w.&’'-]*[,\s]+){0,7}(?:(?:Class\s+\w+|common|ordinary|voting|subordinate|series\s+\w+)\s+){0,3}(?:shares?|units?|stock|ADSs?)\b")
_CASH = re.compile(r"\bcash\b", re.I)
_WORTH = re.compile(r"valu|equivalent|consideration|represent|worth", re.I)


def _day(m: re.Match) -> date | None:
    try:
        return date(int(m.group(3)), _MONTHS.index(m.group(1)) + 1, int(m.group(2)))
    except ValueError:
        return None


def terms(texts: list[str], offer: float | None, target: str | None = None, alone_too: bool = True) -> tuple[float, float] | None:
    """(cash, exchange ratio) as the sentences that say what a share is converted into give them; cash is 0.0 for shares alone. None where they do not agree."""
    both, alone, moving = Counter(), Counter(), Counter()
    money = whole._money(offer) if offer else None
    for flat in texts:
        for m in _RATIO.finditer(flat):
            if not _UNIT.match(flat[m.end():m.end() + 220]):
                continue
            k = float(m.group(1))
            if not 0.005 < k < 30:
                continue
            before, after = whole._sentence(flat, m.start(), m.end())
            paid = list(whole._PAID.finditer(before)) or list(re.finditer(r"exchange\s+(?:ratio|for)", before, re.I))
            if not paid or re.search(r"\bproposal|\bproposed\b|non-?binding|\boptions?\b|warrants?\b|preferred|terminated|counter", before + after, re.I) or whole._anothers(before, target, texts):
                continue
            lead, tail = before[paid[-1].end():], after[:260]
            # A ratio that moves with the buyer's price (Zynga: 0.0406 at $156.50 or less, 0.0350 at $181.88 or more) is not the ratio at signing.
            if re.search(r"(?:greater|less|more|higher|lower)\s+than|exceeds|equal\s+to\s+or|or\s+(?:less|more|above|below)\b|\bcollar|\bfloor\b|minimum|maximum", before[-400:] + after, re.I):
                moving[k] += 1
                continue
            if money and (money.search(lead[-300:]) or money.search(tail)) and _CASH.search(lead + tail):
                both[k] += 1
            elif not _CASH.search(re.sub(r"cash\s+(?:in\s+lieu|instead)|in\s+lieu[^.]{0,60}cash|cash[^.]{0,30}fractional|fractional[^.]{0,80}cash", "", lead + tail, flags=re.I)) and "$" not in lead + tail:
                alone[k] += 1
    pick = both or (alone if alone_too else None)
    if not pick:
        return None
    (k, n), *rest = pick.most_common(2)
    if rest and rest[0][1] * 2 > n:
        return None
    # The ratio of a fixed-ratio deal is never most often met beside a condition.
    if moving[k] > pick[k] or sum(moving.values()) > 2 * sum(pick.values()):
        return None
    return (offer if both else 0.0), k


#: the buyer's price got by taking the cash off the target's own and dividing by the ratio (Green Dot's $16.66 for a private bank): the sum then proves nothing
_WORKED_BACK = re.compile(r"subtract\w*[^.]{0,300}\bdivid\w+|\bdivid\w+[^.]{0,300}exchange\s+ratio", re.I)


def _beside(flat: str, at: int, end: int, lo: int, hi: int) -> date | None:
    """The day a price at `at` is of: in a table the day that opens its row, in a sentence the nearest one; None where two are as near."""
    days = [(m.start(), m.end(), _day(m)) for m in _DAY.finditer(flat, max(0, lo - 200), min(len(flat), hi + 200))]
    row = [d for s, e, d in days if e <= at and re.fullmatch(r"[\s$\d.,()xA-Z-]*", flat[e:at])]
    if row:
        return row[-1]
    near = sorted(((at - e if e <= at else s - end), d) for s, e, d in days if d)
    near = [(n, d) for n, d in near if n <= 170]
    if not near or len(near) > 1 and near[1][1] != near[0][1] and near[1][0] < near[0][0] + 12:
        return None
    return near[0][1]


def stated_total(texts: list[str], offer: float | None, announced: str | None, target: str | None = None, alone_too: bool = True, own: float | None = None) -> dict | None:
    """{"value", "date", "cash", "ratio", "buyerPrice", "excerpt"} of the total nearest the agreement, or None. `own` is the target's price before the news, which is no value of what it was offered."""
    if not announced:
        return None
    flats = [re.sub(r"\s+", " ", t) for t in texts]
    paid = terms(flats, offer, target, alone_too)
    if not paid:
        return None
    cash, k = paid
    signed = date.fromisoformat(announced[:10])
    found: dict[date, Counter] = {}
    shown: dict[tuple[date, float], dict] = {}
    for flat in flats:
        sums = [(m.start(), m.end(), float(m.group(1).replace(",", ""))) for m in _USD.finditer(flat)]
        for i, (at, end, price) in enumerate(sums):
            total = cash + k * price
            # below a dollar it is as likely a par value ($0.001), and rounding leaves the arithmetic proving little
            if price == offer or price < 1 or total < 0.5:
                continue
            for s, e, v in sums[max(0, i - 6):i + 7]:
                if v == price or abs(v - total) > 0.0055 + 1e-9 or not (s - end < 420 and at - e < 420):
                    continue
                lo, hi = min(at, s), max(end, e)
                if v == own or _WORKED_BACK.search(re.sub(r"(?<=\d)\.(?=\d)", "", flat[max(0, lo - 900):hi + 300])):
                    continue
                day = _beside(flat, at, end, lo, hi)
                if not day or not -BEFORE <= (day - signed).days <= AFTER or not _WORTH.search(flat[max(0, lo - 700):hi + 200]):
                    continue
                found.setdefault(day, Counter())[v] += 1
                shown.setdefault((day, v), {"value": v, "date": day.isoformat(), "cash": cash, "ratio": k, "buyerPrice": price, "excerpt": flat[max(0, lo - 220):hi + 120].strip()})
    if not cash:
        # With no cash to pin the sum, one small price can meet it by accident (Montpelier Re's $2.18 a share of something else).
        found = {d: Counter({v: n for v, n in c.items() if n > 1 or shown[(d, v)]["buyerPrice"] >= 3}) for d, c in found.items()}
        found = {d: c for d, c in found.items() if c}
    if not found:
        return None
    day = min(found, key=lambda d: (abs((d - signed).days), d > signed))
    values = found[day].most_common()
    if len(values) > 1 and max(v for v, _ in values) > 1.01 * min(v for v, _ in values):
        return None
    return shown[(day, values[0][0])]
