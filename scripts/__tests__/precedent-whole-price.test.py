#!/usr/bin/env python3
"""
A deal is valued at everything a share is paid, or not at all.

    python3 scripts/__tests__/precedent-whole-price.test.py

WHY THIS EXISTS
---------------
Until December 2026 the cash part of a cash-and-share offer was multiplied by
the share count as if it were the price: Celgene stood at $50.00 a share, the
cash beside one Bristol-Myers share, where its proxy values the package at
$102.43. Some 477 deals with an enterprise value included shares. The passages
below are the filings' own; every value is worked by hand.
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from precedent_transactions import database, total, whole  # noqa: E402

passed = failed = 0


def eq(name, got, want):
    global passed, failed
    ok = got == want
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + ("" if ok else f" — got {got!r}, want {want!r}"))
    if ok:
        passed += 1
    else:
        failed += 1


def reads(text, offer, target=None):
    r = whole.whole_price([text], offer, target)
    return r and r["reads"]


# ── the wording ────────────────────────────────────────────────────────────
eq("CareFusion: cash and 0.0777 of a share is a part", reads("each share of CareFusion common stock will be converted into the right to receive $49.00 in cash, and 0.0777 of a share of BD common stock.", 49.0, "CAREFUSION Corp"), "part")
eq("Wolverine: the shares first, then the cash", reads("will be converted into the right to receive both (i) 1.0152 shares of Horizon common stock (the “exchange ratio”), and (ii) $14.00 in cash (the “cash consideration”).", 14.0), "part")
eq("Nalco: shares or cash, at the holder's election", reads("will be converted into the right to receive at the election of the stockholder, either 0.7005 shares of Ecolab common stock or $38.80 in cash, without interest.", 38.8), "choice")
eq("Chart: cash and nothing beside it", reads("will be converted automatically into the right to receive $210.00 in cash, without interest and subject to any applicable withholding taxes (the “Merger Consideration”).", 210.0), "cash")
eq("Dominion: the value the filing gives the package", reads("Goldman Sachs calculated an implied value for the merger consideration of $78.25 by adding (i) $77.86 and (ii) the cash consideration of $0.39.", 78.25), "value")
eq("Aratana: the value of the stock part is not the package's", reads("the implied value of the stock consideration of $4.75 per share was within the range.", 4.75), None)
eq("Grubhub: a value at the proxy's own date is not the price agreed", reads("on 20 April 2021, the last practicable trading day before the date of the proxy statement, the implied value of the merger consideration is $74.37.", 74.37), None)
eq("Rite Aid: an amount paid on top is not the price", reads("an amount in cash equal to $0.1832 per share, without interest, which we refer to as the additional cash consideration, will be paid for each share or one share of stock.", 0.1832), None)
eq("Skechers: the cash of a mixed election is not the price", reads("will be converted into the right to receive either (i) $63.00 in cash, or (ii) (x) $57.00 in cash, without interest (the “Mixed Election Cash Consideration”), and (y) one unit of Parent.", 57.0), None)
eq("VEREIT: the redemption of a preferred share is not the price", reads("each share of Series F Preferred Stock will be converted into the right to receive $25.00 in cash plus all accumulated and unpaid distributions, without interest.", 25.0), None)
eq("VMware: what Pivotal's holders are paid is not VMware's price", reads("each share of Pivotal Class A Common Stock will be converted into the right to receive $15.00 in cash, without interest.", 15.0, "VMWARE LLC"), None)
eq("Pivotal: and is Pivotal's", reads("each share of Pivotal Class A Common Stock will be converted into the right to receive $15.00 in cash, without interest.", 15.0, "Pivotal Software, Inc."), "cash")
eq("two sentences that disagree settle nothing", reads("Each share will be converted into the right to receive $20.00 in cash, without interest. Each share will be converted into the right to receive $20.00 in cash and 0.5000 shares of Parent common stock.", 20.0), None)
eq("a price that is never mentioned settles nothing", reads("The merger is subject to conditions.", 20.0), None)


# ── the value ──────────────────────────────────────────────────────────────
def deal(**over):
    row = {"id": "t", "status": "ok", "target": {"name": "Target Co", "cik": "1"}, "acquirer": "Buyer Co", "acquirerBasis": "Buyer Co", "source": "DEFM14A", "dealType": "public merger", "filed": "2019-02-01", "announced": "2019-01-03",
           "offerPrice": 50.0, "offerReader": 7, "consideration": "cash and stock", "sharesOut": 100.0, "netDebt": 1000.0, "ltmRevenue": 5000.0, "ltmEbitda": 1000.0}
    return database.finalize({**row, **over})


def value(d):
    return d.get("equityValue"), d.get("ev")


why = lambda d: next((f for f in d["flags"] if f.startswith("no equity value")), None)  # noqa: E731

d = deal(offerImplied=102.43, offerImpliedDate="2019-01-02", offerImpliedMethod="stated")
eq("the package the filing values: $102.43 x 100m, plus $1,000m", value(d), (10243.0, 11243.0))
eq("and says what the price is, and of which day", "the whole package as the filing values it on 2019-01-02" in d["equityValueBasis"], True)
eq("a package's multiples stay out of the medians", "multiples" in d["doubt"], True)
d = deal(wholePrice={"reads": "part"})
eq("the cash part alone: no equity value, no enterprise value, no multiple", (value(d), d.get("evLtmEbitda"), d.get("evLtmRev")), ((None, None), None, None))
eq("with the reason", why(d), "no equity value: the filing pays this in cash together with shares, and no value for the two near the agreement was found in it")
eq("nothing read is not permission to assume", value(deal()), (None, None))
eq("a price below what the shares traded at is part of one", value(deal(unaffectedPriceStated=80.0, wholePrice={"reads": "value"})), (None, None))
for k in ("cash", "choice", "value"):
    eq(f"a price the wording shows whole ({k}) stands: $50 x 100m", value(deal(wholePrice={"reads": k})), (5000.0, 6000.0))
eq("a price the filing's own premium is measured to stands: $50 is 25% over $40", value(deal(unaffectedPriceStated=40.0, premium1Day=0.25)), (5000.0, 6000.0))
eq("one it does not reproduce does not: $50 is not 60% over $40", value(deal(unaffectedPriceStated=40.0, premium1Day=0.60)), (None, None))

# ANSYS: $390.19 on 21 December 2023, before the leak; $367.57 on 12 January 2024, the last close before the agreement of the 15th.
parts = [{"part": "stated value", "value": 390.19, "date": "2023-12-21"}, {"part": "stated value", "value": 367.57, "date": "2024-01-12"}, {"part": "stated value", "value": 120.0, "date": "2024-01-15", "of": "stock"}]
d = deal(announced="2024-01-15", filed="2024-04-17", offerPrice=197.0, offerImplied=390.19, offerImpliedDate="2023-12-21", offerComponents=parts)
eq("of two values, the one at signing: $367.57 x 100m", d["equityValue"], 36757.0)
eq("and never the value of the stock alone, however near", "2024-01-12" in d["equityValueBasis"], True)
d = deal(offerImplied=60.0, offerImpliedDate="2018-11-26")
eq("a package valued only 38 days before the agreement has no value at signing", (value(d), why(d)), ((None, None), "no equity value: the filing values the package only on 2018-11-26, 38 days from the agreement"))
eq("an all-cash deal is as it was", value(deal(consideration="cash")), (5000.0, 6000.0))
held = next(iter(database.HELD))
eq("a row found wrong on reading has no value, and says why", why(deal(id=held, offerImplied=87.89)), f"no equity value: {database.HELD[held]}")

# ── a total the filing prints and the terms reproduce ──────────────────────
TERMS = "Each Allergan ordinary share will be converted into the right to receive $120.30 in cash and 0.8660 of a share of AbbVie common stock. "


def read(text, offer, signed, target="Target Co", alone=True):
    t = total.stated_total([text], offer, signed, target, alone)
    return t and (t["value"], t["date"], t["buyerPrice"])


eq("Allergan: $120.30 + 0.8660 x $78.78 = $188.52, printed with its day", read(TERMS + "The scheme consideration has an implied value of $188.52 per share, based on the closing price of $78.78 on June 21, 2019.", 120.30, "2019-06-25"), (188.52, "2019-06-21", 78.78))
eq("a total a cent and more out is not one", read(TERMS + "The scheme consideration has an implied value of $188.60 per share, based on the closing price of $78.78 on June 21, 2019.", 120.30, "2019-06-25"), None)
eq("nor is one with no buyer's price beside it", read(TERMS + "The scheme consideration has an implied value of $188.52 per share.", 120.30, "2019-06-25"), None)
eq("nor one of another month", read(TERMS + "The scheme consideration has an implied value of $188.52 per share, based on the closing price of $78.78 on May 21, 2019.", 120.30, "2019-06-25"), None)
TABLE = "Each share will be converted into the right to receive $145.00 in cash and 0.8378 of a share of CVS Health common stock. Implied Per Share Value of Merger Consideration October 25, 2017 $ 75.53 $ 160.12 $ 208.28 December 1, 2017 $ 75.12 $ 181.31 $ 207.94 February 8, 2018 $ 70.55 $ 178.00 $ 204.11"
eq("Aetna: of three rows of a table, the one before the agreement", read(TABLE, 145.0, "2017-12-03"), (207.94, "2017-12-01", 75.12))
eq("Forest: a table's row alone, $26.04 + 0.3306 x $191.88", read("will be converted into the right to receive $26.04 in cash and 0.3306 of an Actavis ordinary share. Equivalent value February 14, 2014 $ 71.39 $ 191.88 $ 89.48", 26.04, "2014-02-17"), (89.48, "2014-02-14", 191.88))
eq("ITC Holdings: shares of a buyer abroad", read("will be converted into the right to receive $22.57 in cash and 0.7520 of a Fortis common share. The merger consideration of US$45.05 as of February 5, 2016 based on a Fortis common share price of US$29.89.", 22.57, "2016-02-09"), (45.05, "2016-02-05", 29.89))
ALONE = "Each share will be converted into the right to receive 0.735 shares of SLB common stock. Equivalent Per Share Value April 1, 2024 $ 55.22 $ 35.40 $ 40.59"
eq("ChampionX: shares alone, 0.735 x $55.22", read(ALONE, 37.8, "2024-04-02"), (40.59, "2024-04-01", 55.22))
eq("and not where the filing pays cash too, which that total would leave out", read(ALONE, 37.8, "2024-04-02", alone=False), None)
eq("Zynga: a ratio that moves with the buyer's price is no ratio", read("will be converted into the right to receive $3.50 in cash and 0.0350 shares of Take-Two common stock if the price is greater than $181.88. The implied value was $9.26 based on the closing price of $164.60 on January 7, 2022.", 3.5, "2022-01-09"), None)
d = deal(announced="2019-06-25", filed="2019-09-16", offerPrice=120.3, wholePrice={"reads": "part"}, statedTotal={"value": 188.52, "date": "2019-06-21", "cash": 120.3, "ratio": 0.866, "buyerPrice": 78.78})
eq("the total is what the deal is valued at: $188.52 x 100m", (d["equityValue"], "($120.3 + 0.866 of the buyer's share at $78.78)" in d["equityValueBasis"]), (18852.0, True))
d = deal(wholePrice={"reads": "part"}, unaffectedPriceStated=80.0, statedTotal={"value": 60.0, "date": "2019-01-02", "cash": 50.0, "ratio": 0.5, "buyerPrice": 20.0})
eq("a total well below what the shares traded at is not this deal's", value(d), (None, None))

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
