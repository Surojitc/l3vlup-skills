#!/usr/bin/env python3
"""
A deal no rule can value is looked up, not dropped; and a value the filing does
not support is not published.

    python3 scripts/__tests__/precedent-verified.test.py

WHY THIS EXISTS
---------------
In December 2026 the deals paid partly in shares were withheld until their
whole price was known, and 27 of more than $10 billion went with them: Time
Warner, EMC and DirecTV among them. Their announcements give the figures in
plain words. Checking the rest of the file against such announcements then
found values already published that were wrong: Desktop Metal at $1.8 billion on
a share count from before a one-for-ten split, Vimeo at $74 million on its Class
B shares alone, Abington on the 130 million shares of the bank that bought it.

No network. The passages are the filings' own; the sums are worked by hand.
"""

from __future__ import annotations

import copy
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from precedent_transactions import announcement, database, filings, guard, implied, split, total, verified, whole  # noqa: E402

passed = failed = 0


def eq(name, got, want):
    global passed, failed
    ok = got == want
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + ("" if ok else f" — got {got!r}, want {want!r}"))
    passed, failed = passed + ok, failed + (not ok)


def row(**k):
    return {"id": "test-1", "status": "ok", "announced": "2016-10-22", "filed": "2017-01-05", "target": {"name": "Target Corp", "cik": "0000000001"}, "consideration": "cash and stock", "offerPrice": 53.75, "sharesOut": 100.0, "sharesBasis": {"tag": "dei:EntityCommonStockSharesOutstanding", "end": "2016-07-29"}, "netDebt": 200.0, **k}


# ── the curated file ─────────────────────────────────────────────────────────
table = verified.table()
eq("the curated file has entries", len(table) > 100, True)
eq("every entry quotes at least one SEC document", [i for i, e in table.items() if not e.get("sources") or any(not s["url"].startswith("https://www.sec.gov/Archives/edgar/data/") or len(s["says"]) < 5 for s in e["sources"])], [])
known = {"name", "role", "counterpart", "target", "acquirer", "agreed", "perShare", "perShareDate", "perShareLocal", "shares", "classes", "announced", "valueAs", "evAs", "unvalued", "currency", "notItsPrice", "cashPart", "paid", "within", "noEv", "partial", "ebitdaAfter", "note", "sources"}
eq("no entry carries a field nothing reads", sorted({k for e in table.values() for k in e} - known), [])


def digits(e):
    return re.sub(r"[^0-9.]", " ", " ".join(s["says"] for s in e["sources"]).replace(",", "")).split()


# A price, a count or a sum with no quoted number behind it is an assertion.
unquoted = []
for i, e in table.items():
    said = [float(x.strip(".")) for x in digits(e) if x.strip(".") and x.count(".") < 2]
    near = lambda v: any(abs(v - x * m) <= max(0.006, abs(v) * 0.0006) for x in said for m in (1, 1e-6, 1e3, 1e-3))  # noqa: E731
    if e.get("perShare") and not near(e["perShare"]) and not e.get("note"):
        unquoted.append((i, "perShare", e["perShare"]))
    if e.get("shares") and not near(e["shares"]) and not e.get("note"):
        unquoted.append((i, "shares", e["shares"]))
eq("every price and count of an entry is in the words quoted, or its note says how it is made", unquoted, [])
both = [(i, e["counterpart"]) for i, e in table.items() if e.get("counterpart") and (table.get(e["counterpart"]) or {}).get("role")]
eq("no buyer's row points at another row set aside", both, [])

# ── an entry on its row ──────────────────────────────────────────────────────
verified._table = {"test-1": {"name": "T", "acquirer": "Buyer Inc.", "perShare": 107.5, "perShareDate": "2016-10-21", "announced": {"equity": 10800, "headline": 11000, "headlineIncludesDebt": True}, "sources": [{"url": "u", "says": "$107.50"}]}}
r = row(acquirer="Parent")
verified.apply(r)
once = copy.deepcopy(r)
database.finalize(r)
eq("the whole price read individually values the deal: $107.50 x 100m", r["equityValue"], 10750.0)
eq("the enterprise value adds the net debt on file", r["ev"], 10950.0)
eq("what the companies announced is kept beside it, debt said to be inside", (r["announcedValue"]["headline"], r["announcedValue"]["headlineIncludesDebt"]), (11000, True))
verified.apply(once)
eq("applying an entry twice is applying it once, and the reader's own acquirer is kept", (once["acquirer"], once["beforeVerified"]), ("Buyer Inc.", {"acquirer": "Parent"}))
verified._table = {}
verified.apply(once)
eq("an entry withdrawn gives the reading back", (once["acquirer"], "verified" in once), ("Parent", False))
verified._table = {"test-1": {"name": "T", "role": "buyer", "counterpart": "test-2", "sources": [{"url": "u", "says": "will acquire"}]}}
r = row()
verified.apply(r)
eq("a buyer's own proxy stays on file, is no deal of its own, and points at the one that is", (r["status"], r["counterpartOf"], r["offerPrice"]), ("no-consideration", "test-2", 53.75))
verified._table = {"test-1": {"name": "T", "unvalued": "paid in a new share that had no price", "sources": [{"url": "u", "says": "x"}]}}
r = row()
verified.apply(r)
database.finalize(r)
eq("a deal that cannot be valued is kept, with the reason", (r["status"], r.get("equityValue"), any(f.endswith("paid in a new share that had no price") for f in r["flags"])), ("ok", None, True))
verified._table = {"test-1": {"name": "T", "classes": [{"class": "A", "count": 3.436, "price": 500.0}, {"class": "B", "count": 0.2, "price": 500.0}], "sources": [{"url": "u", "says": "x"}]}}
r = row(consideration="cash")
verified.apply(r)
database.finalize(r)
eq("two classes, each at its price: 3.436m and 0.2m at $500", r["equityValue"], 1818.0)
verified._table = None

# ── the announcement ─────────────────────────────────────────────────────────
TW = "AT&T will acquire Time Warner in a stock-and-cash transaction valued at $107.50 per share. The purchase price implies a total equity value of $85.4 billion and a total transaction value of $108.7 billion, including Time Warner’s net debt."
a = announcement.read([{"u": "u", "x": TW}], 53.75)
eq("the equity value, the headline and the price a share are three figures", (a["equity"]["value"], a["headline"]["value"], a["perShare"]["value"]), (85400.0, 108700.0, 107.5))
eq("and debt is said to be inside the headline", a["headline"]["includesDebt"], True)
eq("the two companies together are not the deal", announcement.read([{"u": "u", "x": "The combined company will have an enterprise value of $36 billion."}]).get("enterprise"), None)
eq("a saving is not the deal", announcement.read([{"u": "u", "x": "The transaction is expected to deliver annual synergies of $500 million."}]).get("headline"), None)
stand = {"announcement": {"perShare": {"value": 107.5, "excerpt": "", "document": "u"}, "equity": {"value": 10800.0, "excerpt": "", "document": "u"}}}
r = row(**copy.deepcopy(stand))
database.finalize(r)
eq("a price and a sum that agree through the share count value the deal", r["equityValue"], 10750.0)
r = row(announcement={"equity": {"value": 40000.0, "excerpt": "", "document": "u"}})
database.finalize(r)
eq("a sum nothing bears out values nothing and is not printed; the reading stays", (r.get("equityValue"), r.get("announcedValue"), r["announcement"]["equity"]["value"]), (None, None, 40000.0))
r = {"equityValue": 3709.9, "ev": 9731.0, "announcedValue": {"equity": 300.0, "enterprise": 10000.0, "stands": False}}
database._keep_borne_out(r)
eq("TerraForm Power: an issue of $300m of shares is not the price", r["announcedValue"], {"enterprise": 10000.0, "stands": False})

# ── the proxy's own value for the package ────────────────────────────────────
v = implied.read("Based on the closing price of Parent common stock on October 21, 2016, the last trading day before the public announcement of the merger, the implied value of the merger consideration was $107.50 per share of Target common stock.", "2016-10-22", 53.75)
eq("the package's value on the last trading day before", (v or {}).get("value"), 107.5)
eq("a banker's product of the buyer's own price is not it", implied.read("the implied value was determined by multiplying the closing sale price of $45.28 per share of Newell common stock on October 21, 2016 by 0.862", "2016-10-22", 21.0), None)

v = implied.read("Based on the closing price of Omnicom common stock on December 6, 2024, the last trading day before the public announcement of the signing of the merger agreement, the value of the per share merger consideration payable to holders of IPG common stock upon completion of the merger was approximately $35.58, which is approximately $6.32 more than the closing price of IPG common stock on December 6, 2024.", "2024-12-08", 0.15)
eq("Interpublic: the value of the per share merger consideration", (v or {}).get("value"), 35.58)
UMPQ = "Columbia Common Stock Umpqua Common Stock Implied Value of One Share of Umpqua Common Stock October 11, 2021 $ 39.57 $ 20.91 $ 23.58 December 1, 2021 $ 32.27 $ 18.85 $ 19.23"
v = implied.read(UMPQ, "2021-10-11", 24.05)
eq("a table with one ratio on both days and no cash in it is the whole, whatever other price was read", (v["value"], v["shares"]), (23.58, 0.5959))
from precedent_transactions import filings  # noqa: E402
KBAL = "HNI Common Stock Kimball Common Stock Implied value of the stock consideration March 7, 2023 $ 29.96 $ 7.02 $ 3.90 April 25, 2023 $ 26.17 $ 12.20 $ 3.41"
eq("but not where cash is paid beside it: Kimball's $9.00 and shares", filings.read_implied({"announced": "2023-03-07", "offerPrice": 9.0, "offerBasis": "$9.00 in cash", "wholePrice": {"reads": "part"}}, ["u"], [KBAL])["impliedValue"].get("value"), None)

at = {"status": "ok", "offerPrice": 24.05, "announced": "2015-10-12", "financialsReader": 99}
eq("EMC: accounts closed after the corrected agreement day are read again", [filings.needs_financials_reread({**at, "balanceSheetDate": d}) for d in ("2016-03-31", "2015-06-30")], [True, False])

# ── whose shares, and which ──────────────────────────────────────────────────
stated = {"tag": "stated in the transaction statement"}
r = row(target={"name": "ABINGTON BANCORP, INC./PA"}, acquirer="Susquehanna Bancshares, Inc.", sharesBasis={**stated, "phrase": "129,973,108 shares of Susquehanna common stock outstanding"}, sharesOut=129.973, offerImplied=13.04, offerPrice=13.04)
database.finalize(r)
eq("the buyer's shares never count the target", (r.get("equityValue"), r["sharesOut"]), (None, None))
for name, then, said in (("MARTHA STEWART LIVING OMNIMEDIA INC", None, "MSLO"), ("GENESEE & WYOMING INC", None, "G&W"), ("SOUTH FINANCIAL GROUP INC", None, "TSFG"), ("Change Healthcare Holdings, Inc.", "Emdeon Inc.", "Emdeon"), ("JACKSONVILLE BANCORP INC /FL/", None, "JAXB")):
    eq(f"{said} is the target's own name", database._not_its_count({"target": {"name": name, "nameThen": then}, "sharesBasis": {**stated, "phrase": f"100,000,000 shares of {said} common stock outstanding"}}), None)
eq("a bank named in words is another bank", database._not_its_count({"target": {"name": "NEWALLIANCE BANCSHARES INC"}, "sharesBasis": {**stated, "phrase": "209,071,004 shares of First Niagara common stock outstanding"}}), "First Niagara")
eq("Continental's proxy counts UAL's shares, though Continental is now called United", database._not_its_count({"target": {"name": "UNITED AIRLINES, INC.", "nameThen": "CONTINENTAL AIRLINES INC /DE/"}, "acquirer": "UAL Corporation", "sharesBasis": {**stated, "phrase": "168,452,800 shares of UAL capital stock outstanding"}}), "UAL")

# ── a reverse split in between ───────────────────────────────────────────────
DM = "On June 7, 2024, the Board approved a 1-for-10 reverse stock split of Desktop Metal’s Class A Common Stock. The Reverse Stock Split became effective on June 10, 2024. "
sp = split.read([DM], "2024-05-07", "2024-08-14")
eq("the ratio and the day", (sp["ratio"], sp["date"]), (10.0, "2024-06-10"))
eq("a split before the cover changes nothing", split.read([DM], "2024-07-01", "2024-08-14"), None)
eq("a clause about splits that may come is not one", split.read(["The price will be adjusted for any stock split, reverse stock split or dividend effective before the closing."], "2024-05-07", "2024-08-14"), None)
eq("10-for-1 is said of the same thing", split.read(["Markforged’s 10-for-1 reverse stock split effective September 19, 2024"], "2024-08-07", "2024-10-30")["ratio"], 10.0)
r = row(consideration="cash", offerPrice=5.5, sharesOut=330.396, statedShares=33.261, reverseSplit=sp, announced="2024-07-02", filed="2024-08-14", sharesBasis={"tag": "dei:EntityCommonStockSharesOutstanding", "end": "2024-05-07"}, netDebt=47.0)
database.finalize(r)
eq("Desktop Metal: $5.50 x 33.261m, not x 330.396m", (r["equityValue"], r["ev"]), (182.9, 229.9))
eq("a holder's few shares are not the count after the split", round(split.restated(33.722, {"ratio": 10.0, "date": "2022-12-29"}, "2022-11-01", 2.552), 4), 3.3722)
eq("without a split, a smaller count is a part", split.restated(194.894, None, "2022-12-31", 14.052), None)

# ── a price that is no offer ─────────────────────────────────────────────────
r = row(consideration="cash", offerPrice=105.29, offerBasis="per share price of $105.29")
database.finalize(r)
eq("what executives' awards are valued at is not an offer", (r.get("equityValue"), r["status"]), (None, "ok"))

# ── a listed class is not the company ────────────────────────────────────────
r = row(consideration="cash", offerPrice=12.0, sharesOut=25.014, netDebt=105.9, sharesBasis={"tag": "stated in the transaction statement", "phrase": "25,014,166 shares of Class A Common Stock", "classes": ["Class A"], "excluded": [{"class": "Class B", "why": "cancelled for no consideration: ..."}]})
database.finalize(r)
eq("Class B cancelled for nothing stands for partnership units bought beside it: kept, and out of the samples", (r["equityValue"], "multiples" in r["doubt"]), (300.2, True))

# ── a figure read that is not this deal's price ──────────────────────────────
Q = [{"url": "u", "says": "will receive $41.50 in cash"}]
WRONG = {"consideration": "cash", "offerPrice": 72.5, "offerBasis": "$72.50 in cash", "premium1Day": 0.2, "unaffectedDate": "2013-02-13"}


def corrected(**entry) -> dict:
    verified._table = {"test-1": {"name": "T", "notItsPrice": "what an earlier deal paid", "paid": "cash", "sources": Q, **entry}}
    r = row(**WRONG)
    verified.apply(r)
    return database.finalize(r)


r = corrected(perShare=41.5)
eq("the price paid takes its place, on the row and in the value", (r["offerPrice"], r["offerBasis"], r["equityValue"], r["ev"]), (41.5, "will receive $41.50 in cash", 4150.0, 4350.0))
eq("and a premium chosen to fit the wrong price goes with it", (r.get("premium1Day"), r.get("unaffectedPrice")), (None, None))
r = corrected(announced={"equity": 35.9}, valueAs="announced")
eq("a deal announced only as a whole is valued on that, with no price a share", (r["status"], r.get("offerPrice"), r["equityValue"]), ("ok", None, 35.9))
verified._table = {"test-1": {"name": "T", "currency": "CAD", "perShare": 31.3255, "perShareLocal": {"currency": "CAD", "value": 43.0, "date": "2022-09-27"}, "sources": Q}}
r = row(consideration="cash", offerPrice=43.0, offerCurrency="CAD", offerImplied=43.0, premium1Day=0.67, unaffectedPriceStated=25.75)
verified.apply(r)
database.finalize(r)
eq("a price in other money is carried in the US dollars a filing gives, and its premium stands", (r["offerPrice"], r.get("offerCurrency"), r.get("offerImplied"), r["equityValue"], r["premium1Day"], r["unaffectedPrice"]), (31.3255, None, None, 3132.6, 0.67, 18.76))
r = corrected(unvalued="holders kept shares nobody priced", cashPart=16.5, paid="cash and stock")
eq("the cash part is shown as a part: no value is drawn from it", (r["offerPrice"], r["offerUnresolved"], r.get("equityValue"), r.get("ev")), (16.5, "holders kept shares nobody priced", None, None))
r = corrected(unvalued="paid in shares nobody priced", paid="stock")
eq("with neither, the deal is kept without a price, and says why", (r["status"], r.get("offerPrice"), r.get("equityValue"), "no equity value: paid in shares nobody priced" in r["flags"]), ("ok", None, None, True))
eq("the run log prints it", "no price" in database.line(r), True)
r = corrected(role="not a deal", unvalued="the company sold shares of its own")
eq("where nobody bought the company it is no deal, and the filing stays on file", (r["status"], r.get("equityValue")), ("no-consideration", None))
verified._table = {}
verified.apply(r)
eq("and all of it comes off again with the entry", (r["status"], r["offerPrice"], r["consideration"], r["premium1Day"]), ("ok", 72.5, "cash", 0.2))
verified._table = None

# ── both companies' proxies ──────────────────────────────────────────────────
a, b = row(id="a", target={"name": "Avago Technologies LTD", "cik": "1"}, acquirer="Broadcom Corporation"), row(id="b", target={"name": "BROADCOM CORP", "cik": "2"}, acquirer="Pavonia Limited")
eq("two filings of one deal are seen", database.both_sides({"a": a, "b": b}), 1)
for r in (a, b):
    r["offerImplied"] = 54.5
    database.finalize(r)
eq("and neither is valued until someone says which was bought", (a.get("equityValue"), b.get("equityValue")), (None, None))
c, d = row(id="c", target={"name": "Midcoast Energy Partners, L.P.", "cik": "3"}, acquirer="Mep GP"), row(id="d", target={"name": "STONEGATE MORTGAGE CORP", "cik": "4"}, acquirer="Home Point Financial Corporation")
eq("two deals of one day at one price are two deals", database.both_sides({"c": c, "d": d}), 0)

# ── the guard lets an individual correction through, and says so ────────────────
prev = {"a": row(id="a", sharesOut=130.0)}
cur = {"a": row(id="a", sharesOut=None, verified={"shares": 20.2}, beforeVerified={"sharesOut": 130.0})}
guard.protect(prev, cur)
eq("a count withdrawn by an individual reading stays withdrawn, with the cause", (cur["a"]["sharesOut"], "precedent-verified" in cur["a"]["revisions"][-1]["cause"]), (None, True))
prev, cur = {"a": row(id="a", verified={"note": "one"})}, {"a": row(id="a", netDebt=None, verified={"note": "two"})}
guard.protect(prev, cur)
eq("a reworded note excuses nothing else lost from the row", cur["a"]["netDebt"], 200.0)

# ── an entry put on, taken off and put on again ───────────────────────────────
verified._table = {"test-1": {"name": "T", "agreed": "2016-10-20", "sources": [{"url": "u", "says": "s"}]}}
r = row(); verified.apply(r); verified.seal(r)
eq("the agreement's day is corrected, and what was read is kept", (r["announced"], r["beforeVerified"]["announced"]), ("2016-10-20", "2016-10-22"))
r["announced"] = "2016-10-21"; verified.undo(r)
eq("a day read again since is not put back to the older reading", r["announced"], "2016-10-21")
r = row(); verified.apply(r); verified.seal(r); verified.undo(r)
eq("and one not read again is", (r["announced"], "beforeVerified" in r, "verifiedLeft" in r), ("2016-10-22", False, False))

# ── what an entry can say about the value ─────────────────────────────────────
src = [{"url": "u", "says": "s"}]
v = lambda e, **k: (setattr(verified, "_table", {"test-1": {"name": "T", "sources": src, **e}}), (r := row(**k)), verified.apply(r), database.finalize(r))[1]  # noqa: E731
r = v({"perShare": 50.0, "noEv": "its notes are not in the net debt read"})
eq("an enterprise value whose debt is known to be partial is withheld, and the equity value stands", (r["equityValue"], r.get("ev"), any("no enterprise value: its notes" in f for f in r["flags"])), (5000.0, None, True))
r = v({"perShare": 50.0, "partial": "the listed shares alone"})
eq("an equity value of some of the owners says so, and its multiples are in doubt", ("the equity value counts the listed shares alone" in r["flags"], "multiples" in r["doubt"]), (True, True))
r = v({"notItsPrice": "for twenty shares", "perShare": 0.1884, "paid": "cash"}, offerPrice=3.767)
eq("a price per depositary share gives way to the price a share", (r["offerPrice"], r["equityValue"]), (0.1884, 18.8))
r = v({"notItsPrice": "what staff paid", "paid": "stock", "unvalued": "the buyer has never traded"})
eq("with nothing to put in its place the deal stands unvalued", (r["status"], r.get("offerPrice"), r.get("equityValue")), ("ok", None, None))
r = v({"perShare": 50.0}, sharesBasis={"tag": "stated in the transaction statement", "phrase": "100,000,000 shares of Class A common stock outstanding"})
eq("a price read individually does not silence the note that Class A alone is counted", any("Class A shares alone" in f for f in r["flags"]), True)
r = v({"acquirer": "Target Corp II, Inc."}, acquirer="Target Corp II, Inc.")
eq("a buyer named individually stands though its name extends the target's", (r["acquirer"], any("acquirer-side" in f for f in r["flags"])), ("Target Corp II, Inc.", False))
verified._table = None

# ── what the announcement's figures are figures of ────────────────────────────
say = lambda value, excerpt, **k: {"value": value, "times": 1, "excerpt": excerpt, "document": "u", **k}  # noqa: E731
r = row(offerPrice=0.1884, sharesOut=757.685, unaffectedPriceStated=2.99, premium1Day=0.26, announcement={"perShare": say(3.767, "the right to receive US$0.1884 per Share or US$3.767 per ADS, in cash")})
eq("a price per depositary share is never multiplied by a count of shares", (announcement.settle(copy.deepcopy(r)) or {}).get("perShare"), None)
eq("and is divided where the ratio is known", (announcement.settle({**copy.deepcopy(r), "adsRatio": 20, "unaffectedPriceStated": 0.1495}) or {}).get("perShare"), 0.1883)
r = row(offerPrice=1.05, sharesOut=76.211, announcement={"equity": say(80.0, "shareholders will receive a total of $80 million in cash (subject to possible adjustment) and will own 49.9% of the combined company")})
eq("cash that adds up to the cash announced is not the whole package", (announcement.settle(r) or {}).get("stands"), False)
r = row(offerPrice=5.6, sharesOut=169.433, statedTotal={"value": 6.24, "date": "2016-10-21", "cash": 5.6, "ratio": 0.0636, "buyerPrice": 9.99}, announcement={"perShare": say(9.99, "values the company at $9.99 per share"), "equity": say(1800.0, "or approximately $1.8 billion in equity value")})
database.finalize(r)
eq("the package's own value is not taken for the buyer's share price", r["equityValue"], 1692.6)
r = row(consideration="cash", announcement={"enterprise": say(420000.0, "an enterprise value of $420 billion"), "equity": say(5400.0, "an equity value of $5.4 billion")})
database.finalize(r)
eq("an announced figure unlike the row's is kept for review and not printed", (r["announcedDiffers"], "enterprise" in (r.get("announcedValue") or {})), ({"enterprise": 420000.0}, False))

# ── whose price, and whose money ──────────────────────────────────────────────
doc = ("At the effective time each share of Green Dot common stock will be converted into the right to receive $8.11 in cash and 0.2215 shares of New CommerceOne common stock. "
       "This table shows the implied value of one share of New CommerceOne Common Stock, which was calculated by subtracting the cash consideration of $8.11 per share from the closing price of Green Dot Class A Common Stock on those dates and dividing the result by the Exchange Ratio of 0.2215. "
       "November 21, 2025 $11.80 $16.66 ")
eq("a buyer's price worked back from the target's own proves no value (Green Dot)", total.stated_total([doc], 8.11, "2025-11-23", "Green Dot Corp"), None)
plain = doc.replace("calculated by subtracting the cash consideration of $8.11 per share from the closing price of Green Dot Class A Common Stock on those dates and dividing the result by the Exchange Ratio of 0.2215", "the closing price on that day, and the implied value of the merger consideration")
eq("the same table with a price of the buyer's own is read", (total.stated_total([plain], 8.11, "2025-11-23", "Green Dot Corp") or {}).get("value"), 11.8)
eq("but not where the sum is the target's own price before the news", total.stated_total([plain], 8.11, "2025-11-23", "Green Dot Corp", own=11.8), None)
for money, want in (("$5.2 billion", True), ("US$5.2 billion", True), ("C$5.2 billion", False), ("A$5.2 billion", False), ("HK$5.2 billion", False), ("Cdn$5.2 billion", False)):
    eq(f"{money} is{'' if want else ' not'} read as US dollars", bool(announcement._SUM.search("valued at " + money)), want)
r = row(consideration="cash", offerPrice=50.0, offerCurrency="CAD", announcement={"equity": say(5000.0, "an equity value of $5.0 billion")})
database.finalize(r)
eq("a deal priced in other money takes no value from a sum announced, though its arithmetic agrees", (announcement.settle(copy.deepcopy(r))["stands"], r.get("equityValue")), (True, None))
eq("Carolina Trust is not Carolina Financial", whole._anothers("each share of Carolina Trust common stock will be converted into the right to receive", "CAROLINA FINANCIAL CORP"), True)
eq("Carolina Financial is", whole._anothers("each share of Carolina Financial common stock will be converted into the right to receive", "CAROLINA FINANCIAL CORP"), False)
VCB = ["its acquisition of Virginia Community Bankshares, Inc. (“VCB”) in December 2019"]
eq("a short name the document gives another company is that company's", whole._anothers("each share of VCB common stock was converted into the right to receive either", "BAY BANKS OF VIRGINIA INC", VCB), True)
eq("one it never explains has the benefit of the doubt", whole._anothers("each share of WMB common stock will be converted", "WILLIAMS COMPANIES INC"), False)

# ── a correction outlives the name the company went by ────────────────────────
verified._table = {"test-1": {"name": "T", "target": {"name": "Right Co", "cik": "0000000002"}, "sources": src}}
r = row(target={"name": "Filer Co", "cik": "0000000001"}); verified.apply(r); verified.seal(r)
r["target"]["nameThen"] = "Older Right Co"  # as filings.read_announcement leaves it
verified.apply(r)
eq("a name read later does not make the corrected target a fresh reading", (r["target"], r["filedBy"], r["beforeVerified"]["target"]["name"]), ({"name": "Right Co", "cik": "0000000002", "nameThen": "Older Right Co"}, "Filer Co", "Filer Co"))
verified._table = {}
verified.apply(r)
eq("and with the entry gone the filer is back, without the other company's name", r["target"], {"name": "Filer Co", "cik": "0000000001"})
verified._table = None

# ── a run changes no published value on a reading nobody has seen ─────────────
READ = {"equity": say(5100.0, "an equity value of $5.1 billion"), "enterprise": say(5300.0, "an enterprise value of $5.3 billion"), "debt": say(200.0, "$200 million of net debt")}


def reading(published: bool, said: dict) -> dict:
    r = row(consideration="cash and stock", offerPrice=20.0, target={"name": "T Co", "cik": "0000000001"})
    r.pop("announcement", None)
    keep, real, budget = database._baseline, filings.read_announcement, filings.time.sleep
    database._baseline = {"test-1": copy.deepcopy(r)} if published else {"other": {}}
    filings.read_announcement = lambda x: x.update(announcement={**copy.deepcopy(said), "reader": announcement.ANNOUNCEMENT_READER})
    try:
        filings.reread_stale_announcements({"test-1": r}, ["test-1"], lambda rows: None)
    finally:
        database._baseline, filings.read_announcement = keep, real
    return database.finalize(r)


r = reading(False, READ)
eq("on a deal new in this run the reading values it", (r.get("equityValue"), "held" in r["announcement"]), (5100.0, False))
r = reading(True, READ)
eq("on one already published it is held, with what it would change", (r.get("equityValue"), r["announcement"]["held"].get("equityValue")), (None, [None, 5100.0]))
r = reading(True, {"headline": say(9.0, "valued at $9 million")})
eq("a reading that moves nothing is not held", "held" in r["announcement"], False)

# ── one deal read twice keeps its row from one write to the next ──────────────
verified._table = {i: {"name": "T", "unvalued": "holders took a share of a new company", "notItsPrice": "what staff paid", "paid": "stock", "sources": src} for i in ("a-1", "a-2")}
pair = {i: row(id=i, offerPrice=None, consideration="stock", filed="2016-12-01", source="DEFM14A") for i in ("a-1", "a-2")}
held_by = []
for _ in range(4):
    for r in pair.values():
        verified.apply(r)
    database.dedupe(pair)
    pair = {i: database.finalize(r) for i, r in pair.items()}
    held_by.append([i for i, r in pair.items() if r["status"] == "ok"])
verified._table = None
eq("two proxies of one day with no price a share do not trade places", len({tuple(x) for x in held_by}), 1)

# ── only the SEC is read ──────────────────────────────────────────────────────
for url in ("https://example.com/a.htm", "http://www.sec.gov/a.htm", "https://sec.gov.example.com/a.htm", "file:///etc/hosts"):
    try:
        filings._get(url)
        got = "read"
    except ValueError:
        got = "refused"
    eq(f"{url} is not read", got, "refused")

try:
    filings._StayAtTheSec().redirect_request(filings.urllib.request.Request("https://www.sec.gov/a.htm"), None, 302, "Found", {}, "https://example.com/a.htm")
    got = "followed"
except ValueError:
    got = "refused"
eq("nor is an address the SEC's page redirects to elsewhere", got, "refused")

# ── the published file ───────────────────────────────────────────────────────
rows = {r["id"]: r for r in json.loads((ROOT / "data" / "precedent-transactions.auto.json").read_text())["transactions"]}
eq("every entry has its row", sorted(set(table) - set(rows)), [])
eq("Time Warner is valued, at what was announced", 80000 <= (rows["0001193125-17-005295"].get("equityValue") or 0) <= 86000, True)
wrong = {i: e for i, e in table.items() if e.get("notItsPrice")}
eq("every entry that sets a price aside says what the holders are paid with", [i for i, e in wrong.items() if e.get("paid") not in ("cash", "stock", "cash and stock")], [])
eq("and none of those deals still shows the figure set aside", [i for i in wrong if (rows[i].get("beforeVerified") or {}).get("offerPrice") == rows[i].get("offerPrice")], [])
eq("Kraft is not valued on Heinz's price", (rows["0001193125-15-210645"]["offerPrice"], rows["0001193125-15-210645"].get("equityValue")), (16.5, None))
eq("Hutchison Telecom's HK$2.20 is about 28 US cents", rows["0001104659-10-014145"]["offerPrice"], round(2.2 / 7.7593, 4))
eq("and so is every other price in other money: none is left at the figure its filing prints in that money", [i for i, e in table.items() if e.get("perShareLocal") and rows[i]["offerPrice"] == e["perShareLocal"]["value"]], [])
eq("and where no rate is stated the price keeps its currency and the deal has no dollar value", [i for i, e in table.items() if e.get("currency") and not e.get("perShareLocal") and not (rows[i].get("offerCurrency") == e["currency"] and rows[i].get("equityValue") is None)], [])
eq("no entry's value is outside what the companies announced by more than a fifth", [(i, rows[i]["equityValue"], table[i]["announced"]["equity"]) for i in table if (table[i].get("announced") or {}).get("equity") and rows[i].get("equityValue") and not 0.8 <= rows[i]["equityValue"] / table[i]["announced"]["equity"] <= 1.25 and not table[i].get("note")], [])

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
