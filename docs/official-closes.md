# Closing prices from the SEC

`scripts/sync-official-closes.mjs`, rules in `lib/official-closes.mjs`, run daily
by `collect.yml`. It gives l3vlup.com a dated closing price for US-listed shares
that may be shown, calculated with and exported. How the site uses it is in that
repository's `docs/price-engine-2026-12.md`.

## The source

The SEC posts [fails-to-deliver data](https://www.sec.gov/data-research/sec-markets-data/fails-deliver-data)
a half month at a time. Each row is a security, a settlement date, the shares
that failed to deliver, and the closing price "on the previous day". We keep the
price and ignore the fails.

**Terms**, read 27 December 2026: information on sec.gov "may be copied or
further distributed ... without the SEC's permission"
([privacy and dissemination policy](https://www.sec.gov/privacy)). It asks to be
cited. It does not guarantee these prices.

## What kind of price

Three things get called a price, and only the first is in these files.

| Kind | What it is | Here |
|---|---|---|
| Reported close | The close the SEC published for a past session | Yes. `otc` 0 for an exchange listing, 1 for a security traded over the counter, whose price can rest on few trades |
| Transaction price | A price from a trade itself, such as the IEX reference prices in `data/market-reference.auto.json` | No |
| Implied price | Worked out from something else, such as a 13F's value divided by its shares | No, and never to be added |

None is a current quote, and the files say so in `priceKinds`. The SEC dates the
**settlement**, not the close, so the session is worked out from the New York
calendar; `dateBasis` says that too. The SEC gives a price only when one is
available and above one cent.

## What it is not

- **Current.** Each half month appears two to four weeks after it ends, so the
  latest close is two to seven weeks old.
- **Complete.** A share with no fails on a day has no row that day. Most have
  one every week.
- **Adjusted.** Splits and dividends are not reflected. A move past 1.4 times,
  up or down, is treated as a possible split: the history starts again there,
  and the first close after it is marked unconfirmed until a second arrives.
- **Everything.** US listings only, matched to the SEC's own ticker file.

## Checked against another source

7,941 closes compared with IEX's for the same share and session: 97.7% within
0.5%, 99.95% within 2%, one further apart than 10%.

## The files

`data/official-closes.auto.json`: the latest close of every symbol.

```json
{ "asOf": "2026-11-27", "periods": ["202611a"], "columns": ["price", "date", "brokenOn", "unconfirmed", "otc"],
  "markets": { "SPY": [["2026-11-27", 100.0]] },
  "symbols": { "ABCD": [100.0, "2026-11-27", 0, 0, 0] } }
```

`brokenOn` is the session of the last possible split, or 0. `unconfirmed` is 1
when the price is that session's. `markets` holds five index funds (SPY, VGK,
EWU, EWJ, ACWI) on every day given, for betas. The SEC's ticker file lists only
SPY, so the other four are named in the code. A run without all five stops, and
held files without all five are read again from the start.

`data/official-closes/<letter>.auto.json`: up to 105 weeks, one close a week.
Each entry is a position in the file's own `calendar`, then the price.

```json
{ "calendar": ["2026-11-20", "2026-11-27"], "symbols": { "ABCD": [[0, 99.0], [1, 100.0]] } }
```

## Running it

The first run reads 49 half months, about 60 MB. After that it reads only what
is new, and most days writes nothing. One unreadable half month stops the run,
because a hole would look like a quiet share.

```bash
node scripts/sync-official-closes.mjs             # what is new
node scripts/sync-official-closes.mjs --rebuild   # two years again
node scripts/sync-official-closes.mjs --out /tmp/x --files a.zip b.zip --symbols company_tickers_exchange.json   # offline
```

If the site shows no prices, check `asOf`: the site stops using a close after
60 days, so a source that has stood still for a month needs a look.
