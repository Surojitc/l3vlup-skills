# The Research Index collector (December 2026)

`scripts/sync-research-index.mjs` reads the RSS or Atom feed of each publisher
in `data/research-sources.json` and writes `data/research-index.auto.json`,
which l3vlup.com reads over `DATA_BASE_URL` for `/research`.

## What it keeps

For each item: the title, the link and the date the feed gives (or a date the
publisher wrote into the URL), plus when the collector first saw it. Nothing
else is parsed out of a feed, so no description, body, image or PDF can be kept
or shown. The site renders each title as a link to the publisher's own page.

## What it refuses

- A registry entry that breaks a rule in `registryProblems` (`lib/research-index.mjs`).
- A host `lib/restricted-hosts.mjs` does not call `allowed` (mckinsey.com is
  excluded for this reason).
- A feed path the host's `robots.txt` disallows for every agent.
- An item whose link leaves the source's own hosts, or is not https.
- A run where fewer than half the feeds answered or that ends under 40 items:
  nothing is written and the step fails (it is `continue-on-error` in
  `collect.yml`; the open-data contract is the second check).

## The window

Each run merges with the last published file: 400 days, 60 newest per source.
The window is long on purpose: the site opens a dated record to every reader
at six months old, to Plus at three and to Pro the day it is published, so
the file has to hold a year of history for the open view to have anything in
it.

## Investor days

One source, `sec-investor-days`, is not a feed. It runs three phrases ("investor
day presentation", "analyst day presentation", "capital markets day") through
SEC EDGAR full-text search over the window, keeps only the 8-K cover documents
filed under Item 7.01 by a company that one of the managers in
`data/funds.auto.json` holds (about thirteen hundred tickers), one filing per
company in any 30 days, and links to the filing's index on sec.gov. The phrase is
read from the cover document because the exhibits are too often a press release
that merely mentions an investor day. Nothing is downloaded; the requests carry
the SEC contact User-Agent (`SEC_USER_AGENT`, as the letters scripts do), a
second apart, at most nine a run. About thirty a year.

## Private markets and venture (21 December 2026)

Twenty-three firm and writer feeds on private equity, private credit and
venture were added, each read once with this collector's parser and its
robots.txt checked first. Where a feed mixes research with portfolio news or
press releases, its `include` pattern keeps the research (Sequoia, Greylock,
Insight Partners, StepStone, Golub Capital). USV's feed also carries partners'
posts on their own sites, so its hosts are usv.com alone and those posts are
dropped rather than listed twice. Firms that refuse automated requests
(Blackstone, Carlyle, Ares, PitchBook and others) are not read at all; the site
can carry their reports as hand-curated picks.

## Adding or removing a source

Add an entry to `data/research-sources.json` with its lenses (the vocabulary
is `lib/research-index.ts` in the site repository), `basis` and `checkedOn`,
then `node scripts/sync-research-index.mjs --only <id> --dry-run` and
`node scripts/__tests__/research-index.test.mjs`. A publisher that asks to be
removed is removed the same day. The rights entry is `research-index-feeds` in
`lib/rights-register.json`.

The first live run (20 December 2026) read 43 of 43 feeds after two moved
hosts were corrected (Petition to petition11.com, Concoda to conks.plumbing):
596 items.
