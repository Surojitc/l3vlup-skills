"""
A reverse split between the last cover and the deal.

The share count comes from the cover of the last report before the agreement
and the price from the agreement. Where the company combined its shares in
between, the two are in different units: Desktop Metal's 330 million shares of
May 2024 at the $5.50 offered after its one-for-ten split of June made a $1.8
billion company of a $180 million one. The proxy says when the split took
effect and at what ratio, and counts the shares after it.
"""
from __future__ import annotations

import re
from collections import Counter
from datetime import date

SPLIT_READER = 1

_MONTHS = "January February March April May June July August September October November December".split()
_WORDS = {w: i + 1 for i, w in enumerate("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split())} | {"twenty-five": 25, "thirty": 30, "thirty-five": 35, "forty": 40, "fifty": 50, "sixty": 60, "hundred": 100}
_N = r"(\d{1,3}(?:\.\d+)?|" + "|".join(sorted(_WORDS, key=len, reverse=True)) + r")"
#: "1-for-10", "1:15", "one-for-ten", "1 for -12.62"
_UP = re.compile(r"\b(?:1|one)(?:\s*\(\s*1\s*\))?\s*(?:-?\s*for\s*-?|\s*:\s*|\s*-\s*to\s*-\s*)\s*" + _N + r"\b", re.I)
#: "10-for-1", "10-1"
_DOWN = re.compile(r"\b" + _N + r"(?:\s*-?\s*(?:for|to)\s*-?\s*|-|:)(?:1|one)\b(?!\s*[-:]?\s*for)", re.I)
_DATE = re.compile(r"\b(" + "|".join(_MONTHS) + r")\s+(\d{1,2}),?\s+(20\d\d)")


def _number(s: str) -> float | None:
    try:
        return float(s)
    except ValueError:
        return float(_WORDS[s.lower()]) if s.lower() in _WORDS else None


def read(texts: list[str], after: str, until: str) -> dict | None:
    """
    {"ratio", "date", "excerpt"} of a reverse split that took effect after one
    day and by another, or None. A split only proposed, or a clause that says
    what would happen on one, carries no past day and is not read.
    """
    seen: dict[tuple[float, str], str] = {}
    times: Counter = Counter()
    for text in texts:
        flat = re.sub(r"\s+", " ", text)
        for m in re.finditer(r"reverse\s+(?:stock\s+|share\s+)?split|share\s+consolidation", flat, re.I):
            around = flat[max(0, m.start() - 160):m.end() + 260]
            days = []
            for d in _DATE.finditer(around):
                try:
                    days.append(date(int(d.group(3)), _MONTHS.index(d.group(1).capitalize()) + 1, int(d.group(2))).isoformat())
                except ValueError:
                    pass
            days = [d for d in days if after < d <= until]
            if not days or not re.search(r"\beffect(?:ed|uated|ive)\b|became\s+effective|consummated|implemented", around, re.I):
                continue
            found = [_number(x.group(1)) for x in list(_UP.finditer(around)) + list(_DOWN.finditer(around))]
            for n in found:
                if n and 1.5 <= n <= 1000:
                    seen.setdefault((n, days[-1]), around.strip())
                    times[(n, days[-1])] += 1
    if not seen:
        return None
    # The range the holders were asked to allow is printed beside the ratio the
    # board chose; the ratio given most often is the one that happened.
    ranked = Counter()
    for (r, _), n in times.items():
        ranked[r] += n
    best = ranked.most_common(2)
    if len(best) > 1 and best[0][1] == best[1][1]:
        return None
    ratio = best[0][0]
    day = max(((n, d) for (r, d), n in times.items() if r == ratio))[1]
    passage = seen[(ratio, day)]
    return {"ratio": ratio, "date": day, "excerpt": passage}


def restated(count: float, split: dict | None, end: str | None, own: float | None) -> float | None:
    """
    The count after the split, where the split came after the cover's day and
    the filing's own count bears it out: the filing's, where the two agree
    within a tenth, else the cover's combined at the ratio (the count a filing
    prints can be a holder's).
    """
    if not count or not split or (split.get("ratio") or 0) < 3 or not end or not split["date"] > end or not own:
        return None
    after = count / split["ratio"]
    if not 0.6 <= own / after <= 1.7:
        return None
    return own if 0.9 <= own / after <= 1.1 else after
