# Collector operations: what runs, what red means, how to recover

Written 5 December 2026, after a two-week audit of every scheduled run on
`main` (20 November to 5 December). The audit's findings, and the pull
requests that fix them, are at the end.

## The alert

A red run is the only alert this repository has: GitHub emails the owner.
So a run must be red when something is wrong, and green otherwise. A run
that is always red is no alert at all, because a new failure looks like
yesterday's. **Data health** is the one view from outside every collector.
It runs once a day, checks what `main` holds against each producer's
freshness horizon, and checks what the live site serves.

### Since 22 December 2026: one incident issue

From 18 November Data health was red every day, so the open-data outage that
began around 16 December sent the same email as the known IEX block and went
unread for days. The alert is now an issue labelled `data-incident`, kept by
`scripts/data-incident.mjs` and decided by `lib/incidents.mjs`:

- **What it covers.** Every required source past its own horizon (each
  file's `maxAgeHours` in `scripts/publication-contracts.mjs`, else its
  cadence's), even when its collector reports success; a degraded 13F
  source; the live 13F pages lagging `main`; the board-check record; a
  tracker source read against its terms; a watched scheduled workflow with no
  success on `main` for 36 hours or no completed run for longer than its
  schedule allows; and a dataset held back from publication in the latest
  `collect.yml` or `build-samples.yml` run (their health job's "Say whether a
  dataset was held back" step). Warnings stay in the run summary and never
  reach the issue.
- **When it speaks.** It opens the issue when something unacknowledged goes
  wrong, comments only when a problem appears or is resolved, and edits the
  body silently on a day nothing changed. GitHub emails watchers on the open
  and on each comment, so watch the repository (at least Issues).
- **When it closes.** Only when a later check of `main` and the live site
  finds nothing active. A problem it could not re-examine (the Actions API
  did not answer, or the check itself died) is carried, marked as not
  re-checked, never read as fixed.
- **Known problems.** `lib/sources/incident-acknowledgements.json` holds
  `{ key, reason, until, owner }`; the key is printed beside each problem in
  the issue (a trailing `*` matches a prefix). An acknowledged problem is
  listed in amber and neither alerts nor turns the run red; once `until`
  passes it is active again and says it was acknowledged and is still not
  fixed. The IEX block is acknowledged to 31 January 2027.
- **The run** stays red while anything unacknowledged is active. Its token
  holds `contents: read`, `actions: read` and `issues: write`, on that job
  alone (approved 22 December 2026), and the script refuses any API call
  outside its own list.

## The workflows

| Workflow | When (UTC) | Writes | Red means |
|---|---|---|---|
| Collect and build (`build-samples.yml`) | daily 06:30 and 14:15 (whichever starts first); Saturday 17:00 | the tracker feed, board checks, slug registry, archive, deadline ledger, Workday shard record, econ backdrop, risk premiums | collection failed, a required source is stale, or the board-check record is not whole |
| Collect open data (`collect.yml`) | daily 06:00 (board books included); Monday 07:00 adds the macro chartbook and the precedents | calendar, deal tape, 13F, the SEC's closing prices (`docs/official-closes.md`, new twice a month), precedents and merger index (weekly, preliminary proxies from the last nine months included) | a source is stale or publication failed |
| Publish collected data (`publish-data.yml`) | called by the two above | the one writer to `main`: a branch, a pull request, a squash merge | the data pull request could not be opened or merged |
| Data health (`data-health.yml`) | daily 17:41 | the `data-incident` issue only | something unacknowledged is wrong: a source on `main` past its horizon, the site serving something else, a scheduled workflow failing or silent, a dataset held back |
| Market reference prices (`market-reference.yml`) | Tue to Sat 11:40 and 17:40 | `market-reference.auto.json`, `market-history/` | IEX HIST could not be read |
| Exchange rates (`fx-rates.yml`) | Monday 17:17 | `fx.auto.json` | the run failed; the file's header says what it checks |
| Printed D&A (`printed-d-and-a.yml`) | Mon to Fri 22:41; the 9th of each month 09:27 (check only) | `printed-d-and-a.auto.json`, row by row without a person where the rules allow | EDGAR refused, a company has waited more than 14 days for a person (each run lists those waiting), or a row differs from the SEC's monthly file |
| Letters, weekly check (`letters-discover.yml`) | Tuesday 09:17 | nothing (read-only) | the run failed; see the file's header |
| This Week draft (`this-week-draft.yml`) | Thursday 06:30 | the draft | the run failed; see the file's header |
| Discover ATS, Letters parse, Thesis pilot | manual only | see each file's header | n/a |
| Collector tests (`tests.yml`) | every pull request | nothing | a suite failed |
| Tracker watchdog (`collection-watchdog.yml`) | every 3 hours | nothing; may start Collect and build | the feed on main is over 28h old and three collections it started today have not refreshed it |

GitHub starts schedules late. Over the audit fortnight the 06:30 tracker
schedule started 2 to 21 hours late (median 9h), the 06:00 open-data
schedule similarly, and Data health a median 6h late. On 1 December the
tracker did not start at all. Nothing should assume a run happens at its
cron time, or on its cron day.

## Recovery, by symptom

**The tracker is red at "Test the collector's classifiers and pagination".**
A suite failed before anything was collected. Read the annotation. Since
December 2026 no suite in this step reads the real board-check history
(`board-check-record` runs on every branch and the collection reports the
same conditions after publication), so a failure here is a code regression:
fix it in a pull request. Never edit a test to accept today's data.

**Board checks: `missing-day`.** A UTC date has no `data/board-checks/` file.
Day files are immutable and never reconstructed. Since December 2026 the
collection explains a gap itself: its `due` job reads the Actions record
(`scripts/explain-gaps.mjs`, `lib/gap-evidence.mjs`) and the collect job
publishes what it found in `data/board-check-gaps.json`. A day with no run
(`no-run`), whose every run failed before the sync (`failed-before-collection`)
or whose run collected and did not publish (`collected-not-published`) is
reported in the summary and is not red. An entry is never rewritten. Only an
`unexplained` day (a run published, yet no file; or the record could not be
read) stays red: find the run, recover the file from a genuine artefact if
one exists, otherwise add the date to `KNOWN_GAPS` in a reviewed pull request.

**Board checks: coverage.** The newest day's `ok` count is judged against the
median of earlier *healthy* days, so a collapse that lasts stays visible. A new
collapse (`coverage-drop`) is red; the same collapse the next day, no worse by
10 or more boards, is `coverage-degraded`: a warning on every run and in Data
health, never red; worse again is red again.

**The run's status.** Each tracker run's summary (the Board-check record job)
and Data health end with one word: `collection-failure` (nothing new reached
main), `stale-feed` (a required source past its horizon),
`published-degraded-coverage`, or `published-healthy` (`lib/run-status.mjs`).
Whether the run is red is separate: see above.

**Board checks: `coverage-drop`.** Far fewer boards were read completely than
the trailing median. This is usually an ATS outage (Workday on 2 December,
64 boards on 14 November). The day is recorded and flagged; nothing to
recover. Red the day it starts or worsens; while it persists no worse it is
`coverage-degraded` (above). Read Source health for the failing provider.

**Data pull request "could not be merged".** The collection validated and
the pull request is open. Merge it by hand (squash), or re-run the
publication. Since #394 a transient GitHub error is retried twice first.

**Economic backdrop stale.** `sync_econ.py` could not read the IMF, NY Fed or
Treasury. It is optional for the publication gate. Since #398 transient
answers are retried with a pause. If it stays red for more than two days,
check the IMF Datamapper by hand.

**IEX reference prices stale.** See the open outage below.

**Re-running.** A failed run can be re-run from the Actions page. A same-day
re-run of the tracker is safe: `keep-published-observations.mjs` puts
`main`'s copy of the day's board checks back, so nothing published is
rewritten. A review collection of open data is a dispatch with
`review_only` (and `seed_ref` to chain one review run on another). It
publishes to its own `-review-<run id>` branch as a draft pull request and
is never merged automatically.

## Open outage: IEX HIST (since 18 November 2026)

IEX refuses the HIST index with HTTP 403. This also reproduces from outside
GitHub. IEX states that historical PCAP data is not currently available for
direct download. The collector does the right thing:
- it keeps the prices published as of 11 November unchanged and uses no
  other source;
- it asks once a day, so the first run each day is red and the second
  passes with a warning;
- the site treats prices older than seven days as stale and serves none.

Data health is red every day on this alone. That will stay so until
someone decides one of three things:
- license a replacement source and verify it;
- withdraw the reference prices from the site;
- acknowledge the outage in a reviewed change, so that Data health reports
  it as a known outage rather than a new failure.

## Workday since 2 December 2026: a Cloudflare challenge, not a rate limit

### What the evidence says

Investigated 6 December 2026 from the Actions logs of every tracker run
since 30 November, the published board-check files, and a handful of
single requests.

| Run | Started (UTC) | Board checks | Workday by shard (ok / partial / failed) |
|---|---|---|---|
| 46497622617 | 30 Nov 19:39 | 246 / 5 / 1 | every shard ok (wd1 41, wd3 21, wd5 24, wd103 4, wd501 3, wd108 5, wd10 1, wd12 1) |
| 46802133637 | 2 Dec 03:22 | 150 / 53 / 49 | wd1 0/25/16, wd3 0/6/15, wd5 0/10/14, wd103 0/2/2; even wd108 0/5/0 and wd12 0/1/0 |
| 47063344073, 47362880656, 47538745996, 47579549389 | 3 Dec 08:04, 4 Dec 15:15, 5 Dec 15:52, 5 Dec 22:55 | none | failed in the collector suites before reading a board; no Workday evidence |
| 47617760867 | 6 Dec 06:25 | 160 / 63 / 29 (the day file on main) | wd1 1/25/15, wd3 0/13/8, wd5 2/18/4, wd103 0/3/1; wd108, wd501, wd10, wd12 all ok |
| 47644813745 | 6 Dec 11:40 | 158 / 12 / 82 | wd1 21 requests / 15 refused, wd3 43/16, wd5 40/19, wd103 23/17, each given up; wd501 33/3 |
| 47682834765 | 6 Dec 18:03 (cool-off and rotation) | 155 / 6 / 91, of which 61 deferred | wd1, wd3, wd103 1 request each, challenged on the first; wd5 5 requests, 4 answered; wd501 9/9, wd108 58/58, wd12 111/111, wd10 9/9. Collect job 9 minutes (24 at 11:40) |

1. **It is Cloudflare, and it is a challenge.** A refused request carries
   `server: cloudflare`, `cf-mitigated: challenge`, an HTML interstitial
   and no `Retry-After`. The shards that refuse (wd1, wd3, wd5, wd103, and
   wd501 intermittently) are now behind Cloudflare; the dedicated shards
   that read in full (wd108, wd10, wd12) answer from Workday's own
   `WebServer` with no Cloudflare in front. Before 2 December nothing
   refused, so the change is Workday putting bot management in front of
   its shared shards, not a new application rate limit.
2. **The JSON search and the careers page are treated alike.** Single
   requests to the `/wday/cxs/.../jobs` search and to the board's HTML
   page on the same host got the same challenge.
3. **Volume, from the runners; address, from busier networks.** From
   GitHub's runners the first requests of a run are answered and the
   challenge comes later: on 6 Dec 11:40 Barclays read 18 pages of wd3
   before it, and every refusing shard answered some requests first
   (wd3 27 of 43). From a cloud sandbox with a shared egress the very
   first request to each of wd1, wd3, wd5 and wd103 was challenged. So it
   is a per-client score that volume raises and that some addresses start
   with, not a per-request rate limit. Retrying after a wait does not help
   (each shard waited 210 to 235 s on 6 Dec and was refused again).
4. **No time-of-day pattern.** Runs at 03:22, 06:25 and 11:40 UTC were
   all refused; the four runs between them did not reach the collection.
5. **First request refused, from a runner too (run 47682834765, 6 Dec
   18:03, the first with per-shard evidence).** wd1, wd3 and wd103 each
   answered their very first request with the challenge (one request each,
   then not asked again); wd5 answered 4 and challenged the 5th; wd501
   answered 9 of 9, and wd108, wd10 and wd12 every request. So the
   challenge is now an address or reputation decision about the client, not
   a volume threshold: asking less keeps the cost to one request a shard,
   but does not get the shard read. Coverage on those shards will come back
   only if Workday or Cloudflare lets this kind of client through again, or
   from an address and arrangement the owner decides on (see "Considered
   and not done").

The agent requests above were five pairs of single requests. The
restricted-hosts list (`lib/restricted-hosts.mjs`) marks Workday hosts
`ask` for agents; future checks should be read from the collector's own
run logs instead.

### What the collector does about it

All in `lib/host-throttle.mjs` and `lib/workday-plan.mjs`:

- **One refusal ends a shard for the run** (`WORKDAY_THROTTLE`: no retry,
  no wait). The rest of that shard's reads fail at once; their boards are
  `failed` and their roles carried.
- **A cool-off across runs**, in `data/workday-shards.json` (published with
  the feed): a shard that refused is not asked for 6 h, then 12 h, 24 h and
  at most 48 h as it keeps refusing run after run. A shard in cool-off gets
  no request at all.
- **A rotating slice while a shard is recovering**: for a week after its
  last refusal a shard is read a third of its boards per run, those
  confirmed longest ago first, so the load per run is a third and every
  board is refreshed within three runs that are answered. After a clean
  week it is read whole again.
- **A board not asked is recorded as such**: `failed` in the day's checks
  with `deferred: "cool-off"` or `"rotation"`, roles carried, never closed.

Considered and not done:

- **Firecrawl** (`FIRECRAWL_API_KEY`, used by `collect.yml` for career-page
  change detection) would fetch Workday through a third-party scraping
  service from other addresses. That is a way around a challenge Workday
  serves on purpose, it would spend credits, and Workday is an `ask` host.
  Not used.
- **Another execution environment** (a self-hosted runner on a residential
  line) would cost nothing in money but is a decision for the owner, and
  changes whose address Workday sees. Not done.
- **Fewer keyword searches per board** (one listing read instead of nine
  searches): a whole-board read costs more requests on the large boards
  that dominate the shards, and testing a combined search needs agent
  requests to Workday. The slice achieves the same reduction in load.

### The employer's own careers site (23 December 2026)

Several employers on the refused shards run a careers site of their own in
front of Workday, publish a sitemap of every posting on it, and allow the
posting paths in robots.txt. Those pages are the employer's, on the employer's
domain, so reading them neither touches Workday nor passes its challenge. Each
page's Apply button links to the Workday posting, and the number at the end of
that link is the id the Workday reader gave the row, so a role read this way is
the same row at the same tracker URL, confirmed again (`lib/employer-site.mjs`,
`ats: "employersite"`).

Read live on 23 December through the collector's own `FETCHERS` and
`toOpportunity`. "Back" counts roles that had left the feed unverified and are
still on the employer's site. Nothing has been through a publishing run.

| Firm | Pages read | Early career | Back |
|---|---|---|---|
| Barclays | 85 | 56 | 46 |
| ING | 113 | 37 | 16 |
| State Street | 90 | 18 | 0 |
| Wells Fargo | 74 | 11 | 10 |
| G-Research | 20 | 10 | 9 |
| Mastercard | 25 | 10 | 1 |
| Assurant | 26 | 8 | 7 |
| U.S. Bank | 83 | 1 | 0 |
| Fidelity Investments | 62 | 1 | 0 |
| OMERS | 11 | 1 | 0 |
| TIAA | 32 | 0 | 0 |
| **Total** | **621** | **153** | **89** |

Barclays and ING are also read for experienced seats, as they were on Workday,
which costs more pages than the table shows.

Looked at and not added:

- **NVIDIA** (121 roles lost, the largest): its careers site disallows every
  path to general agents.
- **Accenture**: its sitemap lists a site per country; the part read held no
  early-career posting. Worth a proper look.
- **Visa, Intel, Houlihan Lokey, Prudential plc, Baird, PJT Partners,
  Northern Trust**: no posting list of their own was found.
- **Lloyds, Vanguard, Travelers, TD, Invesco, Allstate, Northwestern Mutual**:
  their sitemaps list articles, not postings.
- **Manulife, Aviva, Nationwide, Carlyle, S&P Global**: the site refused the
  request. Not retried.

### What a carried role looks like now

Every published row has `verification` (`verified` this run, or
`unconfirmed`) and `lastVerifiedAt` (the run that last saw it on its
board). An unconfirmed row leaves the open list after 14 days without a
confirmation, or once its own closing date has passed; the archive keeps it
with `verification: "unconfirmed"`, so it reads as unverified, never as
closed (`lib/role-retention.mjs`). Each run's log says how many rows are
verified, how many unconfirmed and how old, and which left unverified.

### Recovery

If Workday stays refused, nothing needs doing: the shards are asked once a
day or two at one or two requests, the boards rotate, and their roles stay
visible as unconfirmed for two weeks. To force a whole read of a shard
(after Workday confirms access, say), delete its entry from
`data/workday-shards.json` in a reviewed pull request.

## Audit findings, 20 November to 5 December 2026

| Finding | Cause | Fix |
|---|---|---|
| Tracker not collected 3 to 5 Dec | the pre-collection suite asserted the live board-check record; a correctly flagged day (1 Dec no run, 2 Dec Workday collapse) refused every later collection, and each refused run became a new gap | #392: the gate stops only on what the code or registry causes; gaps and collapses stay red after publication; history pinned to a reviewed date |
| 1 Dec has no board checks | GitHub started no tracker run that UTC day; schedules 9 to 21 h late | #397: a 14:15 backstop schedule; whichever daily schedule starts first collects, the other stops in seconds |
| Review runs end red | the notice step's plain YAML scalar was cut at ` #` | #394 |
| 25 Nov data PR left unmerged | one transient GraphQL error on `gh pr merge` | #394: retried twice, a lost answer recognised, never merged twice |
| Econ backdrop missed 20 to 22 Nov | three immediate retries against an IMF 404/429 | #398: backoff and Retry-After |
| Data health red every day | IEX outage (above), and the tracker deadlock | decision needed on IEX; #392 for the tracker |
| Open data, FX, ATS registry, This Week | fresh on 5 Dec | none needed |
| Workday boards failed or partial from 2 Dec (87 of 100 on 6 Dec) | a Cloudflare challenge in front of Workday's shared shards (wd1, wd3, wd5, wd103; see the Workday section); the collector read 8 boards at once with one 1.5 s retry. A keyword walk with a refused search closed the roles it could not read | #405: a per-shard limiter and such walks carried rather than closed; then one refusal ends a shard for the run, a cool-off across runs, a rotating slice, and `verification`/`lastVerifiedAt` on every row |
| A missed or failed day waits for the next schedule | two schedules can both be dropped, or a started run fail | the tracker watchdog starts a collection when the feed is over 28h old, at most 3 a day, then fails red |
| A bad econ or premium file, or no EDGAR workbook, refused the whole tracker run | the integrity steps failed the collect job on side datasets | a failing side dataset goes back to main's copy and is named in `held_back`; no workbook fails the run after publication |
