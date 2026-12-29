"""
What the proxy says the whole package was worth when the deal was struck.

A merger paid in shares carries, by the SEC's own form, the value of the
exchange ratio on the last trading day before the deal was announced. Filings
put it in one of two ways, and each is read only where it can be trusted:

  a sentence   "Based on the closing price of Realty Income common stock on
               October 27, 2023, the last trading day before public
               announcement ..., the Exchange Ratio represented approximately
               $37.34 in Realty Income common stock for each share of Spirit
               common stock": the day has to be the announcement's, and in the
               same sentence.
  a table      the buyer's price, the target's and the implied value on the
               day before the announcement and again near the mailing. Which
               column is which differs, so a figure is taken only where both
               days give the same number of the buyer's shares: the table
               proves itself.

Nothing is taken that two readings disagree on, or that contradicts the premium
the filing states or the cash alone.
"""
from __future__ import annotations

import re
from datetime import date

IMPLIED_READER = 1

_MONTHS = "January|February|March|April|May|June|July|August|September|October|November|December"
_DATE = re.compile(rf"(?P<m>{_MONTHS})\s+(?P<d>\d{{1,2}}),\s+(?P<y>(?:19|20)\d\d)")
_USD = r"(?:U\.?S\.?\s?)?\$\s?(?P<v>\d{1,3}(?:,\d{3})*\.\d\d|\d{1,3})(?!\d|,\d|\.\d|\s*(?:million|billion))"
_SAYS = re.compile(
    r"(?:exchange\s+ratio|consideration|conversion\s+ratio)\b[^.$]{0,90}?"
    r"\b(?:represent(?:s|ed|ing)?|impli(?:es|ed|ying)|was\s+(?:worth|valued\s+at)|had\s+a|has\s+a|equated\s+to|resulted\s+in|valued)\b"
    r"[^.$]{0,60}?" + _USD + r"(?P<tail>[^$]{0,120})",
    re.I,
)
_WORTH = re.compile(r"(?:(?:implied|total|aggregate|market|per\s+share)\s+value|the\s+value)\s+of\s+(?:the\s+)?(?:[\w.’'-]+\s+){0,6}?(?:consideration|exchange\s+ratio)\b[^.$]{0,160}?\b(?:was|is|were|of|equal(?:s|ed)?|to\s+be)\s+" + r"(?:approximately\s+)?" + _USD + r"(?P<tail>[^$]{0,120})", re.I)
#: what has to follow the figure: whose share it is the value of
_EACH = re.compile(r"^\s*(?:\)|,|in\s+value|in\s+(?:[\w.&'’-]+\s+){1,6}(?:stock|shares|units|ADSs?)|of\s+value|in\s+cash\s+and\s+stock|to\s+be\s+received)?[^.;]{0,30}?\b(?:for\s+each|per|for\s+every|for\s+one)\b", re.I)
_LAST = re.compile(r"(?:last|final|most\s+recent)\s+(?:full\s+)?trading\s+day\s+(?:before|prior\s+to|preceding|immediately)[^.]{0,60}(?:announce|execution|signing)", re.I)
_RANGE = re.compile(r"\brang(?:e|ed|ing)\b|\bhigh\s+of\b|\blow\s+of\b|\bas\s+low\s+as\b|premium\s+(?:of|over)\s*$|counter-?proposal|proposed\s+(?:an?\s+)?|termination\s+fee|illustrative|analys[ie]s", re.I)
_HEAD = re.compile(r"(?:implied|equivalent)[^.$]{0,60}(?:value|price|consideration|per\s+share)|value\s+of\s+(?:the\s+)?merger\s+consideration", re.I)
_RUN = re.compile(_DATE.pattern.replace("?P<m>", "").replace("?P<d>", "").replace("?P<y>", "") + r"(?:\s*\([^)]{1,40}\))?((?:\s*[|:]?\s*\$\s?\d{1,3}(?:,\d{3})*\.\d{2,4}){2,4})(?![\d,]*\d)")


def _dates(s: str) -> list[date]:
    out = []
    for m in _DATE.finditer(s):
        try:
            out.append(date(int(m["y"]), _MONTHS.split("|").index(m["m"]) + 1, int(m["d"])))
        except ValueError:
            continue
    return out


def _sentence(text: str, at: int, end: int) -> str:
    """The sentence a match sits in; a full stop inside a number or an initial does not end one."""
    start = max((m.end() for m in re.finditer(r"(?<![A-Z])(?<!No)(?<!Inc)(?<!Corp)(?<!Co)(?<!Ltd)[.;•]\s+(?=[A-Z(“])", text[max(0, at - 700):at])), default=0)
    return text[max(0, at - 700) + start:end]


def read(text: str, announced: str, offer: float | None, window: tuple[int, int] = (-9, 3)) -> dict | None:
    """{"value", "date", "how", "excerpt"} from one document's text, or None. `offer` is the cash read, which the whole is never under."""
    text = re.sub(r"\s+", " ", text)
    on = date.fromisoformat(announced)
    least = (offer or 0) * 0.999
    near = lambda d: window[0] <= (d - on).days <= window[1]  # noqa: E731
    found: list[dict] = []
    for m in sorted([*_SAYS.finditer(text), *_WORTH.finditer(text)], key=lambda m: m.start()):
        # "the value of the per share merger consideration ... was approximately $35.58" (Interpublic) has said whose already.
        if not _EACH.match(m["tail"]) and not re.search(r"\bper\s+share\s+(?:merger\s+)?consideration\b[^$]*\b(?:was|is)\s+(?:approximately\s+)?(?:U\.?S\.?\s?)?\$\s?$", m.group(0)[:m.start("v") - m.start()], re.I):
            continue
        s = _sentence(text, m.start(), m.end("v"))
        if _RANGE.search(s) or re.search(r"(?:multiplying|closing\s+(?:sale\s+)?price\s+of|average\s+price\s+of)[^.$]{0,40}\$[^$]*$", s, re.I):
            continue
        days = _dates(s)
        mine = [d for d in days if near(d)]
        if len(days) > len(mine) + 1 and not mine or (not mine and not _LAST.search(s)):
            continue
        if days and not near(days[-1]) and not _LAST.search(s):
            continue
        v = float(m["v"].replace(",", ""))
        if v >= least and v > 0:
            found.append({"value": v, "date": mine[-1].isoformat() if mine else None, "how": "stated", "excerpt": (s + m["tail"][:70]).strip()[-420:]})
    rows = []
    for m in _RUN.finditer(text):
        if not _HEAD.search(text[max(0, m.start() - 900):m.start()]):
            continue
        d = _dates(m.group(0))
        v = [float(x.replace(",", "")) for x in re.findall(r"\$\s?([\d,]+\.\d{2,4})", m.group(0))]
        if d:
            rows.append((m.start(), d[0], v, text[m.start():m.end()]))
    for i, (at, d, v, said) in enumerate(rows):
        if not near(d):
            continue
        # High, low and close of the buyer's day fill the first columns of some tables, and the implied value is then worked on each; only the close is a price.
        spread = len(v) > 2 and v[1] <= v[2] <= v[0] and v[0] / v[1] < 1.12
        if len(v) > 3 and not spread and abs(v[-1] - v[0] - v[2]) > 0.011 or len(v) == 3 and spread or spread and v[1] * 0.985 <= v[-1] <= v[0] * 1.015:
            continue
        for at2, d2, v2, said2 in rows[i + 1:i + 3]:
            if at2 - at > 400 or len(v2) != len(v) or d2 == d:
                continue
            # the buyer's price in one column, the implied value in another: (value - cash) / price is the exchange ratio on both days
            for cash in sorted({0.0, offer or 0.0}):
                fits = []
                for p in range(len(v)):
                    for q in range(len(v)):
                        if p == q or q != len(v) - 1 or p != (2 if spread else 0) or abs(v[p] - v2[p]) / v[p] < 0.004 or cash and v[q] < least or v[q] <= cash:
                            continue
                        a, b = (v[q] - cash) / v[p], (v2[q] - cash) / v2[p]
                        slack = (0.006 / min(v[q] - cash, v2[q] - cash) if v2[q] > cash else 1) + 0.0005
                        if b > 0 and abs(a / b - 1) <= slack and v[q] >= 0.05:  # a value of a cent proves any ratio
                            fits.append((p, q))
                if len(fits) == 1:
                    p, q = fits[0]
                    # The same number of shares on both days with no cash in it: the package is shares alone, and a "cash" figure above it is not of it.
                    found.append({"value": v[q], "date": d.isoformat(), "how": "table", **({"shares": round(v[q] / v[p], 4)} if not cash else {}), "excerpt": f"{said} … {said2}"})
    if not found:
        return None
    best = min(abs((date.fromisoformat(f["date"]) - on).days) if f["date"] else 1 for f in found)
    found = [f for f in found if not f["date"] or abs((date.fromisoformat(f["date"]) - on).days) == best] or found
    tables = [f for f in found if f["how"] == "table"]
    if max(f["value"] for f in found) / min(f["value"] for f in found) > 1.005:
        # Two figures for one day: only the table that proves itself settles it.
        if not tables or max(f["value"] for f in tables) / min(f["value"] for f in tables) > 1.005:
            return None
        found = tables
    return max(found, key=lambda f: (sum(1 for g in found if g["value"] == f["value"]), f["how"] == "table"))
