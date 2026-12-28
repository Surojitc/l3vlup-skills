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

## Publishers with no feed (21 December 2026)

EQT, Hamilton Lane, Bessemer, Ares and First Round's Review publish steadily and offer no RSS; Oaktree publishes its memos on one dated listing. Two readers stand in for a feed, so new work arrives without anyone adding links by hand:

- **`sitemap`** (`eqt-thinq`, `hamilton-lane-insights`, `bessemer-atlas`, `ares-perspectives`, `first-round-review`). The sitemap the publisher serves for search engines is read and URLs under the source's research `path` are kept. A URL not examined before is new: its page is requested once, for its title and publication date (`article:published_time`, JSON-LD `datePublished`, else the first `<time datetime>`), at most six a source a run, a second apart, each path checked against robots.txt. A sitemap's `lastmod` orders which new pages are read first and is never a date: Hamilton Lane and Bessemer restamp it in bulk. A page with no publication date is not kept. The ids of the pages examined are in `data/research-discovery.auto.json`, so none is requested twice; a source's first run marks its archive seen and reads only the newest six.
- **`listing`** (`oaktree-memos`). One page with every memo, each link paired with the `<time datetime>` above it. No memo page is requested.

Not automated, and curated by hand on the site instead (`data/research-index.curated.json` there): Blackstone and Carlyle refuse automated requests (403), and KKR's sitemap is stale (its 2027 outlook and December papers are missing from it). First Round's main site (www.firstround.com) disallows AI agents by name and is linked only, never read; the Review is a separate host whose robots.txt allows it.

## Free posts only: Substack and Beehiiv (26 December 2026)

A writer's plain RSS feed lists paid posts beside free ones, so a reader
following a title often met a paywall (SemiAnalysis had no free post among its
last 25; Net Interest one). Two methods read only what the writer has made free:

- **`substack`** (33 publications). The publication's own archive endpoint,
  `/api/v1/archive?sort=new&limit=25` (the endpoint refuses more than 25),
  which its archive page reads and which robots.txt on every Substack host
  allows. Each post carries an `audience`; only `everyone` is kept, and only
  newsletter and thread posts. A publication whose recent posts are all paid
  has answered with nothing to list, not failed. The read is authoritative for
  its source: a paid post collected by the old feed-based run drops out on the
  next run (`mergeItems`' `authoritative` set). Where the canonical domain is
  not the Substack host (BIG is thebignewsletter.com, Mostly Metrics is
  mostlymetrics.com), the archive is read on the substack.com host and both
  are listed in `hosts`.
- **`beehiiv`** (`zest-equity`). The publication's sitemap, read as `sitemap`
  is, under `^/p/`; each new post page is kept only when it carries
  `"audience":"free"`. A premium post, or a page that says nothing, is dropped.
  A Beehiiv `/feed` sits behind a bot challenge and is not used.

The item kept is the same title, link and date as every other method; no body,
description or image. Sixteen sources were added with this change (ten
Substack publications, five blogs read from their RSS, one Beehiiv), among
them Farnam Street, Abnormal Returns, Klement on Investing, Quant Seeker,
BIG, Interconnects, One Useful Thing, Import AI and The VC Corner. The Diff
and Commoncog were left out: their feeds mix paid posts with free ones and
expose no audience field.

**28 December 2026: Mostly Metrics retired from collection.** Its Substack
archive stopped in July 2025, so every post aged out of the 400-day window,
and the publication now runs on Beehiiv at mostlymetrics.com, where the post
pages sit behind a bot challenge. The collector never passes a challenge, so
it cannot read a post's free mark and would keep nothing. The writer stays on
the site's writers list as someone to follow, with no feed.
