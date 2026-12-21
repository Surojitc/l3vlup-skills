#!/usr/bin/env node
/**
 * The last gate before any collection is published, for every producer.
 *
 *   node scripts/validate-data-publication.mjs --producer open-data \
 *        --staged staged.txt [--report body.md] [--ref main] [--run-url URL]
 *        [--review refs/heads/feature --base <sha>]
 *        [--now 2026-09-20T12:00:00Z]   (tests only; see below)
 *
 * `--review` is the ref a review run was collected from: the pull request
 * body then opens by saying it is review-only, will not be merged
 * automatically and needs a person, and names the commit of main its files
 * were judged against (`--base`), and, where the precedent database is part
 * of it, which dataset that collector started from: published main, or the
 * seed's ref, commit, generation time and sha256. The scheduled path passes
 * neither, and its body is unchanged.
 *
 * With `--report`, this is the publisher's own call, the one that knows which
 * path the run publishes on, and a scheduled publication of a precedent file
 * that says it started from a seed is refused (seedPublicationProblems). The
 * collecting job's pre-flight passes no `--report` and is not asked.
 *
 * Reads the staged list and the working tree, reads the previous copy of each
 * file straight out of `git show HEAD:<path>`, and asks
 * scripts/publication-contracts.mjs whether what is about to be committed is
 * publishable. Exits non-zero, loudly, on anything it is not: nothing is
 * pushed, no pull request is opened, and the run goes red.
 *
 * Going red is the point. The workflow this replaces reported success every
 * morning while its push was refused, because a `git push` inside a retry
 * loop leaves the loop's exit status to whatever ran last. Two days of stale
 * calendar, deal tape and news map sat behind a green tick. Every failure
 * path here ends in exit 1.
 *
 * The IO lives here and the decisions live in the contract module, so the
 * whole contract runs offline in the test suite beside it.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { CONTRACTS, contractProblems, publicationReport, seedPublicationProblems, startedFromLines } from './publication-contracts.mjs';

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

const producer = arg('producer');
if (!producer || !CONTRACTS[producer]) {
  console.error(`--producer must be one of: ${Object.keys(CONTRACTS).join(', ')}`);
  process.exit(2);
}

/**
 * The clock the gate judges freshness against.
 *
 * Always the real time in production: no workflow passes --now, and
 * scripts/__tests__/publication-contracts.test.mjs fails if one ever does. It
 * exists for the test suite, which runs this CLI as a process against fixtures
 * stamped at a fixed instant. Without it those fixtures aged past their 36-hour
 * horizon on 21 September and the pre-flight tests refused every collection,
 * for both producers, from the 22nd.
 *
 * A value that is present but not a date is refused rather than ignored, so a
 * typo cannot quietly fall back to a different clock than the one asked for.
 */
const nowArg = arg('now');
const now = nowArg === undefined ? new Date() : new Date(nowArg);
if (Number.isNaN(now.getTime()) || (nowArg !== undefined && !/^\d{4}-\d{2}-\d{2}T/.test(nowArg))) {
  console.error(`--now must be an ISO timestamp, got ${JSON.stringify(nowArg)}`);
  process.exit(2);
}

const stagedFile = arg('staged');
const staged = stagedFile
  ? readFileSync(stagedFile, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean)
  : [];

/** The file as this run wrote it: undefined if absent, null if unparseable. */
function read(path) {
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * The copy already on this branch. A file this run is adding for the first
 * time has no previous copy, and `git show` says so on stderr rather than by
 * a distinguishable code, so anything that does not come back cleanly is
 * treated as "nothing to compare against" and the relative checks are skipped.
 */
function readPrev(path) {
  try {
    return JSON.parse(execFileSync('git', ['show', `HEAD:${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 }));
  } catch {
    return null;
  }
}

/** Whether the checkout's HEAD (main, in both jobs that run this) already has the path. */
function existedBefore(path) {
  try {
    execFileSync('git', ['cat-file', '-e', `HEAD:${path}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const { problems, stats } = contractProblems(producer, { staged, read, readPrev, existedBefore }, now);
const reportPath = arg('report');
if (reportPath) problems.push(...seedPublicationProblems(producer, { staged, read }, { review: Boolean(arg('review')) }));

if (problems.length) {
  // On stderr: the publisher sends this script's stdout to /dev/null, so a
  // refusal printed there reached the run log as a bare count and no reason.
  for (const p of problems) console.error(`::error::${p}`);
  console.error(`\nrefusing to publish ${producer}: ${problems.length} problem(s)`);
  process.exit(1);
}

console.log(`publishable (${producer}): ${staged.length} generated file(s)`);
for (const s of stats) {
  const moved = s.before === null || s.before === undefined ? '' : ` (was ${s.before})`;
  console.log(`  ${s.name}: ${s.entries ?? 'ok'}${moved}`);
  if (s.staleBaseline) {
    console.log(
      `::warning::${s.name}: categories not compared for collapse; the last published copy is ` +
        `${s.staleBaseline.ageHours}h old, past its ${s.staleBaseline.limitHours}h limit, so it is not a baseline`,
    );
  }
  if (s.staleRatioBaseline) {
    console.log(
      `::warning::${s.name}: the count (${s.staleRatioBaseline.before} to ${s.entries}) was not held to its band; the last ` +
        `published copy is ${s.staleRatioBaseline.ageHours}h old, past its ${s.staleRatioBaseline.limitHours}h limit, so it is not a baseline`,
    );
  }
}

if (reportPath) {
  writeFileSync(
    reportPath,
    publicationReport({
      producer,
      stats,
      staged,
      runUrl: arg('run-url'),
      ref: arg('ref'),
      extra: arg('extra'),
      review: arg('review') ? { ref: arg('review'), base: arg('base') } : undefined,
      // GitHub's own run id, set on every runner: a precedent file whose
      // record names another run is not described as this run's start.
      started: arg('review') ? startedFromLines(producer, { staged, read }, process.env.GITHUB_RUN_ID) : [],
    }),
  );
  console.log(`report -> ${reportPath}`);
}
