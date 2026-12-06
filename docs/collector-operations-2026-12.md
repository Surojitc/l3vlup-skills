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

## The workflows

| Workflow | When (UTC) | Writes | Red means |
|---|---|---|---|
| Collect and build (`build-samples.yml`) | daily 06:30; Saturday 17:00 | the tracker feed, board checks, slug registry, archive, deadline ledger, econ backdrop, risk premiums | collection failed, a required source is stale, or the board-check record is not whole |
| Collect open data (`collect.yml`) | daily 06:00; Monday 07:00 adds the macro chartbook | calendar, deal tape, 13F, precedents and merger index (monthly) | a source is stale or publication failed |
| Publish collected data (`publish-data.yml`) | called by the two above | the one writer to `main`: a branch, a pull request, a squash merge | the data pull request could not be opened or merged |
| Data health (`data-health.yml`) | daily 17:41 | nothing | something on `main` is past its horizon, or the site serves something else |
| Market reference prices (`market-reference.yml`) | Tue to Sat 11:40 and 17:40 | `market-reference.auto.json`, `market-history/` | IEX HIST could not be read |
| Exchange rates (`fx-rates.yml`) | Monday 17:17 | `fx.auto.json` | the run failed; the file's header says what it checks |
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
Day files are immutable and never reconstructed. Find the day's run in the
Actions history. If an artefact of that run holds the file, recover it from
there. Otherwise add the date to `KNOWN_GAPS` in `lib/board-check-health.mjs`
with the run ids and the cause, in a reviewed pull request. Since #392 a gap
turns the run red after publication; it no longer stops the next collection.

**Board checks: `coverage-drop`.** Far fewer boards were read completely than
the trailing median. This is usually an ATS outage (Workday on 2 December,
64 boards on 14 November). The day is recorded and flagged; nothing to
recover. If it persists, read Source health for the failing provider.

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
| Workday boards failed or partial from 2 Dec (87 of 100 on 6 Dec) | Workday rate-limits its shared shards (wd1, wd3, wd5) with HTTP 429; the collector read 8 boards at once with one 1.5 s retry. A keyword walk with a refused search closed the roles it could not read | #405: a per-shard limiter (2 in flight, spaced, Retry-After, given up on after 8 refusals), and such walks carried rather than closed |
| A missed or failed day waits for the next schedule | two schedules can both be dropped, or a started run fail | the tracker watchdog starts a collection when the feed is over 28h old, at most 3 a day, then fails red |
| A bad econ or premium file, or no EDGAR workbook, refused the whole tracker run | the integrity steps failed the collect job on side datasets | a failing side dataset goes back to main's copy and is named in `held_back`; no workbook fails the run after publication |
