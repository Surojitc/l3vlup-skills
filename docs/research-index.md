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

Each run merges with the last published file: 120 days, 25 newest per source.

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
