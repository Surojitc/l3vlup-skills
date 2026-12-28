"""
What a deal was announced at, in the announcement's own words, and whether the
rest of the row bears it out.

A merger proxy is written for the vote: it prints the cash, the exchange ratio
and a table, and often never says what the whole came to. The release put out
the morning the deal was signed nearly always does, with labels ("a total
equity value of $85.4 billion and a total transaction value of $108.7 billion,
including Time Warner's net debt"). This reads those labels, and keeps three
figures apart that are often taken for one another:

    equity      what the target's holders are paid
    enterprise  that, and the net debt taken on with the company
    headline    the figure the release puts on the deal, and whether it says
                debt is inside it

Nothing read here is used on its own word. `settle` sets each figure beside
what was read somewhere else (the share count on the cover, the price before
the deal and the filing's premium, the net debt on the balance sheet), and a
figure nothing bears out stays on the row as announced and values nothing.
"""
from __future__ import annotations

import re
from collections import Counter

ANNOUNCEMENT_READER = 1
#: filings the target makes around the day, that carry the release
FORMS = ("8-K", "8-K/A", "425", "DEFA14A", "SC TO-C", "6-K")
#: days before and after the agreement within which they are looked for
DAYS = (-3, 7)

#: a US dollar sign: never the one in C$, A$ or HK$, whose sums were taken for US dollars
USD = r"(?<![A-Z])(?<!Cdn)(?<!\bHK\s)(?:USD?\s?)?\$"

_SUM = re.compile(USD + r"\s?(\d{1,3}(?:,\d{3})+|\d{1,4})(\.\d{1,3})?\s?(billion|million|bn|mm|MM|B|M)\b")
_NEAR = r"[^$.;:•]{0,70}"
_EQUITY = r"(?:equity\s+(?:value|purchase\s+price|consideration|valuation)|(?:common\s+)?equity(?=\s+at\b)|common\s+(?:equity|stock|shares)\s+at\b|market\s+value)"
_ENTERPRISE = r"(?:enterprise\s+value|enterprise\s+at\b|total\s+enterprise\s+valu\w+|firm\s+value)"
_HEADLINE = r"(?:valued\s+at|transaction\s+valued?|total\s+(?:transaction\s+)?(?:value|consideration|purchase\s+price)|purchase\s+price|aggregate\s+(?:value|consideration|purchase\s+price|merger\s+consideration)|deal\s+value|total\s+of|transaction\s+worth|(?:acquired?|acquisition|purchase|buy|merger)\b[^$;:•]{0,170}\bfor|or\s+a\s+total\s+of)"
#: words that make the figure some other thing's: the two companies together, a loan, a saving, an earlier deal
_OTHER = re.compile(r"combined\s+(?:\w+\s+)?(?:company|enterprise|equity|organi[sz]ation|entity|business|market|portfolio)|upon\s+(?:merger|closing|completion)|expects?\s+to\s+have|pro\s*-?forma|creat(?:e|es|ing)\s+(?:a|an|the|one|~|approximately|\$)|\bcreates\b|post-?(?:closing|merger)|new\s+company|largest\b|\bhad\s+(?:a|an)\b|will\s+have\s+(?:a|an)\b|synerg|credit\s+facilit|bridge|term\s+loan|commitment|senior\s+notes|termination\s+fee|break-?up|revenue|EBITDA\s+of|assets\s+of|deposits|repurchase|dividend|annual|in\s+\d{4},?\s+(?:the\s+company|we)\s+(?:acquired|sold)|contingent\s+value|milestone|earn-?out|up\s+to\s*(?:approximately\s*)?$|excess\s+of|(?:cash|stock)\s+(?:portion|component|consideration)", re.I)
_WITH_DEBT = re.compile(r"includ\w+\b(?:[^.;]|\.\d){0,90}\b(?:debt|indebtedness|notes|borrowings|liabilities)|inclusive\s+of[^.$]{0,60}(?:debt|indebtedness)|(?:plus|and)\s+(?:the\s+)?assum\w+[^.$]{0,40}(?:debt|indebtedness)", re.I)
_LESS_DEBT = re.compile(r"exclud\w+\b[^.$]{0,50}\b(?:debt|indebtedness)|(?:before|not\s+including|net\s+of)\s+[^.$]{0,30}(?:debt|indebtedness)|plus\s+(?:the\s+assumption\s+of\s+|approximately\s+|net\s+)*(?:\$\s?[\d.,]+\s?\w+\s+(?:of|in)\s+)?(?:net\s+)?(?:debt|indebtedness)|plus\s+(?:net\s+)?debt|net\s+of\s+(?:the\s+)?(?:\w+\s+){0,2}cash", re.I)
_DEBT = re.compile(r"(?:assum\w+|includ\w+|plus|refinanc\w+)[^.$]{0,60}" + USD + r"\s?([\d.,]+)\s?(billion|million|bn|mm)\s+(?:of|in)\s+(?:[\w’'-]+\s+){0,4}?(?:net\s+)?(?:debt|indebtedness)|(?:net\s+)?(?:debt|indebtedness)\s+of\s+(?:approximately\s+|about\s+)?" + USD + r"\s?([\d.,]+)\s?(billion|million|bn|mm)", re.I)
_EACH = re.compile(USD + r"\s?(\d{1,4}(?:,\d{3})*\.\d{2,4}|\d{1,4})(?![\d,.]*\d)(?!\s*(?:billion|million|bn|mm|B\b|M\b))\s*(?:in\s+(?:total\s+)?(?:value|consideration)\s+)?(?:per|for\s+each|a)\s+(?:[A-Z][\w.&’'-]*\s+){0,4}(?:(?:Class\s+A|common|ordinary|outstanding|diluted|fully)\s+){0,3}(?:share|unit|ADS|American)", re.I)
_WHOLE = re.compile(r"value\s+of|valued\s+at|(?:total|aggregate|current|combined)\s+(?:\w+\s+)?(?:value|consideration)|implied\s+(?:\w+\s+)?(?:value|price|purchase|consideration|total)|implies\s+a|represent(?:s|ing)\s+(?:a\s+)?(?:total\s+)?(?:value|consideration|price|purchase)|values?\s+(?:\w+\s+){0,4}at|valuing|equivalent\s+to|worth|purchase\s+price\s+of|consideration\s+(?:valued|of|equal)|price\s+of|or\s+(?:a\s+total\s+of\s+)?(?:approximately\s+)?$|total\s+of", re.I)
_BOTH = re.compile(r"cash|stock|shares|closing\s+price|exchange", re.I)


def millions(n: str, dec: str | None, unit: str) -> float:
    v = float(n.replace(",", "") + (dec or ""))
    return round(v * (1000 if unit.lower() in ("billion", "bn", "b") else 1), 3)


def _sentence(flat: str, s: int, e: int) -> tuple[str, str]:
    """The words of the sentence before and after a figure. A full stop between figures, or in 'Inc.', ends nothing."""
    before = flat[max(0, s - 320):s]
    cut = [m.end() for m in re.finditer(r"(?<!\bInc)(?<!\bCorp)(?<!\bCo)(?<!\bLtd)(?<!U\.S)(?<!\bNo)[.!?]\s+(?=[A-Z“\"(])|[•■●▪§·]", before)]
    before = before[cut[-1]:] if cut else before
    after = flat[e:e + 260]
    m = re.search(r"(?<!\bInc)(?<!\bCorp)(?<!\bCo)(?<!\bLtd)(?<!U\.S)[.!?](?:\s+(?=[A-Z“\"(])|\d?\s*$)|[•■●▪§·]", after)
    return before, after[:m.start()] if m else after


def _label(before: str, after: str) -> str | None:
    """equity, enterprise or headline: the label nearest the figure, or None where none is its own."""
    near = []
    for kind, words in (("equity", _EQUITY), ("enterprise", _ENTERPRISE), ("headline", _HEADLINE)):
        for m in re.finditer(words + r"(" + _NEAR + r")$", before, re.I):
            near.append((len(m.group(m.lastindex)), kind != "headline" and 0 or 1, kind))
        for m in re.finditer(words, before, re.I):
            tail = before[m.end():]
            if "$" not in tail and len(tail) <= 70 and not re.search(r"[.;:•]\s", tail):
                near.append((len(tail), 0 if kind != "headline" else 1, kind))
    m = re.match(r"\s*(?:\)|on|in|of|an?|the|total|aggregate|fully[-\s]diluted|implied|-|\s)*(equity|enterprise|transaction|total|purchase)\s+(?:transaction\s+)?(?:value|purchase\s+price|consideration|price|transaction)", after, re.I)
    if m:
        w = m.group(1).lower()
        return {"equity": "equity", "enterprise": "enterprise"}.get(w, "headline")
    return min(near)[2] if near else None


def read(docs: list[dict], offer: float | None = None) -> dict:
    """
    {equity, enterprise, headline, headlineDebt, debt, perShare}, each {"value",
    "times", "excerpt", "document"}, from the documents ({"u": url, "x": text})
    of the days around a deal. A figure is the one most often given under its
    label; two as often given are neither.
    """
    seen: dict[str, Counter] = {k: Counter() for k in ("equity", "enterprise", "headline", "debt", "perShare")}
    first: dict[tuple[str, float], tuple[str, str]] = {}
    debt_in: Counter = Counter()

    def keep(kind: str, value: float, flat: str, s: int, e: int, url: str) -> None:
        seen[kind][value] += 1
        first.setdefault((kind, value), (flat[max(0, s - 220):e + 160].strip(), url))

    told = set()
    for d in docs:
        flat = re.sub(r"\s+", " ", d["x"])
        for m in _SUM.finditer(flat):
            before, after = _sentence(flat, m.start(), m.end())
            # One release is filed two and three times over: a sentence counts once.
            mark = (before[-90:], m.group(0), after[:60])
            if mark in told:
                continue
            told.add(mark)
            kind, value = _label(before, after), millions(m.group(1), m.group(2), m.group(3))
            if not kind or value < 0.5 or _OTHER.search(re.split(r"[;:]\s|\s-+\s", before)[-1][-110:]) or re.match(r"[^.;$]{0,60}(?:upon\s+closing|combined\s+company|pro\s*-?forma|(?:term|debt)\s+(?:loan|financing))", after, re.I) or _OTHER.match(after.lstrip()[:40]):
                continue
            if kind == "headline":
                w = _WITH_DEBT.search(after[:170]) or re.search(r"includ\w+[^$]{0,50}debt[^$]{0,40}$", before, re.I)
                l = _LESS_DEBT.search(after[:120])
                if w and not (l and l.start() < w.start()):
                    debt_in[value] += 1
                elif l:
                    debt_in[value] -= 1
            keep(kind, value, flat, m.start(), m.end(), d["u"])
            for x in _DEBT.finditer(before[-120:] + m.group(0) + after[:200]):
                n, u = (x.group(1), x.group(2)) if x.group(1) else (x.group(3), x.group(4))
                try:
                    owed = millions(n.rstrip(".,"), None, u)
                except ValueError:
                    continue
                if owed != value:
                    keep("debt", owed, flat, m.start(), m.end(), d["u"])
        for m in _EACH.finditer(flat):
            before, after = _sentence(flat, m.start(), m.end())
            value = float(m.group(1).replace(",", ""))
            mark = (before[-90:], m.group(0), after[:60])
            if mark in told or value < 0.05 or offer and value < offer * 0.999 or not _WHOLE.search(before[-110:]) or not _BOTH.search(before + after):
                continue
            told.add(mark)
            # The price itself printed again is only the cash, unless the words around it say it is paid in both.
            if offer and value <= offer * 1.001 and not (re.search(r"\bcash\b", before + after, re.I) and re.search(r"\b(?:stock|shares\s+of)\b[^.]{0,60}\bcash|cash\b[^.]{0,60}\b(?:stock|shares)", before[-160:] + after[:160], re.I) and re.search(r"having\s+a\s+value|valued|total\s+value|combination|mix", before + after, re.I)):
                continue
            if re.search(r"closing\s+(?:stock\s+|share\s+)?price\s+(?:\w+\s+){0,6}(?:of|was)?\s*$|premium\s+(?:to|over)[^$]{0,60}$|earnings|dividend|book\s+value", before[-90:], re.I):
                continue
            keep("perShare", value, flat, m.start(), m.end(), d["u"])
    out: dict = {}
    for kind, counts in seen.items():
        groups: list[list] = []
        for v, n in sorted(counts.items()):
            # "$13.35 billion" and "$13.4 billion" are one figure, twice rounded
            if groups and kind != "perShare" and v <= groups[-1][0][0] * 1.012:
                groups[-1].append((v, n))
            else:
                groups.append([(v, n)])
        ranked = sorted(((sum(n for _, n in g), g) for g in groups), key=lambda t: -t[0])
        if not ranked or len(ranked) > 1 and ranked[1][0] == ranked[0][0]:
            continue
        v = max(ranked[0][1], key=lambda t: (len(f"{t[0]:g}".replace(".", "").rstrip("0")), t[1]))[0]
        text, url = first[(kind, v)]
        out[kind] = {"value": v, "times": ranked[0][0], "excerpt": text, "document": url}
        if kind == "headline":
            n = sum(debt_in[x] for x, _ in ranked[0][1])
            out[kind]["includesDebt"] = True if n > 0 else False if n < 0 else None
    return out


def _near(a: float | None, b: float | None, lo: float, hi: float) -> bool:
    return bool(a and b and b > 0 and lo <= a / b <= hi)


#: a figure given for each depositary share: 'US$0.1884 per Share or US$3.767 per ADS'
_PER_ADS = re.compile(r"^\s*(?:in\s+\w+\s+)?(?:per|for\s+each|an?)\s+(?:[A-Z][\w.&’'-]*\s+){0,4}(?:ADS|American)", re.I)
#: a sum paid in cash and nothing beside it: 'a total of $80 million in cash (subject to possible adjustment)'
_CASH_ALONE = re.compile(r"^\s*(?:\w+\s+)?in\s+(?:aggregate\s+)?cash\b(?!\s*(?:and|plus|&)\b)", re.I)


def _follows(reading: dict, words: re.Pattern) -> bool:
    """Whether `words` come straight after the figure in the passage it was read from."""
    v = reading.get("value")
    for m in re.finditer(r"\$\s?(\d[\d,]*(?:\.\d+)?)\s?(?:(billion|million|bn|mm)\b)?", reading.get("excerpt") or "", re.I):
        n = float(m.group(1).replace(",", "")) * (1000 if (m.group(2) or "").lower() in ("billion", "bn") else 1)
        if v is not None and abs(n - v) < 0.0051 and words.search(reading["excerpt"][m.end():]):
            return True
    return False


def settle(row: dict) -> dict | None:
    """
    What the row says the deal was announced at: {"equity", "enterprise",
    "headline", "headlineIncludesDebt", "perShare", "stands", "because"}, and
    "wholeStands", the enterprise value where it too is borne out. The passages
    and documents are on the reading itself (`announcement`). "stands" is whether something read elsewhere bears it out, and
    "because" says what; only then may it value the deal. A figure read by a
    person (verified.py) stands on that.
    """
    read = row.get("verified") or {}
    if read.get("announced"):
        return {**read["announced"], "wholeStands": read["announced"].get("enterprise") or (read["announced"].get("headline") if read["announced"].get("headlineIncludesDebt") else None), "stands": True, "because": "read individually in the filings", "sources": read["sources"]}
    a = {k: v for k, v in (row.get("announcement") or {}).items() if isinstance(v, dict) and k != "held"}
    if not a or row["announcement"].get("held"):
        return None
    say = lambda k: (a.get(k) or {}).get("value")  # noqa: E731
    equity, enterprise, headline, debt, each = (say(k) for k in ("equity", "enterprise", "headline", "debt", "perShare"))
    with_debt = (a.get("headline") or {}).get("includesDebt")
    shares, owed = row.get("sharesOut") or row.get("statedShares"), row.get("netDebt")
    if each and _follows(a["perShare"], _PER_ADS):
        # Taomee's $3.767 is for twenty shares: a price per ADS is never set against a count of shares.
        each = round(each / row["adsRatio"], 4) if row.get("adsRatio") else None
    before, premium, offer = row.get("unaffectedPriceStated"), row.get("premium1Day"), row.get("offerPrice") or 0
    whole = enterprise or (headline if with_debt else None)
    paid = equity or (headline if headline and with_debt is None or with_debt is False else None) or (round(headline - debt, 1) if headline and with_debt and debt else None) or (round(enterprise - debt, 1) if enterprise and debt else None)
    stands, because, whole_offer = False, None, False
    mixed = row.get("consideration") in ("cash and stock", "stock")
    if each and mixed and each >= offer * 0.999:
        # An equity value counts options and awards the cover count does not, so it runs a little above.
        if shares and _near(paid, each * shares, 0.95, 1.15):
            stands, because = True, "the price, the share count on the cover and the sum announced agree"
        elif before and premium is not None and abs(each / before - 1 - premium) <= 0.02:
            stands, because = True, "the proxy's own premium is measured to it"
        elif shares and owed is not None and _near(whole, each * shares + owed, 0.92, 1.12):
            stands, because = True, "the price, the share count and the net debt filed make the enterprise value announced"
    # The cash alone times the count is the sum announced as cash (Endo's $80m, beside 49.9% of the combined company): no value of the whole.
    cash_alone = mixed and any(_follows(a[k], _CASH_ALONE) for k in ("equity", "headline") if a.get(k))
    if not stands and not cash_alone and shares and offer and _near(paid, offer * shares, *((0.97, 1.08) if mixed else (0.95, 1.15))):
        # On a package with shares in it this says more: the price read is the whole of it, not the cash alone.
        whole_offer = mixed
        stands, because = True, "the offer, over the share count on the cover, makes the sum announced"
    if not stands or whole_offer:
        each = offer if whole_offer else None
    if not stands:
        if equity and enterprise and debt and enterprise != equity and _near(enterprise, equity + debt, 0.97, 1.03):
            stands, because = True, "the equity value and the net debt announced make the enterprise value announced"
        elif equity and enterprise and owed is not None and _near(enterprise, equity + owed, 0.94, 1.06) and enterprise != equity:
            stands, because = True, "the equity value announced and the net debt filed make the enterprise value announced"
        elif paid and shares and before and premium is not None and _near(paid / shares, before * (1 + premium), 0.95, 1.12):
            stands, because = True, "the sum announced, over the share count on the cover, is the price the proxy's premium gives"
    if not (equity or enterprise or headline or each):
        return None
    # The enterprise value is borne out only with the equity value: where the two and the debt announced add up, the debt filed does, or one sentence gives both.
    said = (a.get("enterprise") or a.get("headline") or {}).get("excerpt") or ""
    if stands and whole and paid and whole > 0:
        sums = [x for x in (debt, owed) if x is not None and _near(whole, paid + x, 0.94, 1.06)]
        figure = re.escape(f"{paid / 1000:g}" if paid >= 1000 else f"{paid:g}")
        both = bool(equity) and whole != equity and bool(re.search(r"\$\s?" + figure + r"(?!\d)", said)) and 0.3 <= whole / equity <= 5
        out_whole = whole if sums or both else None
    else:
        out_whole = None
    out = {"equity": equity or (paid if stands else None), "enterprise": enterprise, "headline": headline, "headlineIncludesDebt": with_debt if headline else None, "perShare": each if stands else None, "wholeStands": out_whole, "stands": stands, "because": because}
    return {k: v for k, v in out.items() if v is not None}
