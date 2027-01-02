#!/usr/bin/env node
/**
 * Is what the collectors published actually fresh, and is it what the site
 * is serving?
 *
 *   node scripts/data-health.mjs [--summary "$GITHUB_STEP_SUMMARY"] [--site https://www.l3vlup.com] [--problems problems.json]
 *
 * With --problems it writes every failure, keyed, for the incident step
 * (scripts/data-incident.mjs, lib/incidents.mjs) and exits 0 once it has
 * finished: that step decides what is acknowledged and what fails the job.
 *
 * WHY
 * ---
 * Each collector checks itself, inside its own run. On 1 November 2026 a run
 * did three hours of work and published nothing, and nothing outside that
 * run said so; the site showed October's 13F books behind a page that looked
 * fine. This is the check from outside: once a day, against `main` as it is
 * and against the live site, with no stake in any run.
 *
 * WHAT FAILS IT (exit 1, so GitHub tells the repository owner)
 * ------------------------------------------------------------
 * - any producer with a stale source (its horizon has passed);
 * - a 13F source degraded or stale;
 * - the live 13F page serving a collection older than `main`'s by more than
 *   LAG_HOURS, once `main`'s copy has been there longer than the site's two
 *   hourly caches need to pick it up;
 * - the Hiring Pulse's board-check record not whole through yesterday: a day
 *   missing, a fingerprint unlabelled, the registry unpublished, the record
 *   stale or a collapse in coverage (lib/board-check-health.mjs). Yesterday,
 *   because this runs before GitHub has always started today's collection;
 * - the closing prices the tools fill in from: the newest too many trading
 *   days old, too few symbols with a recent one, or an index fund missing
 *   (lib/price-health.mjs).
 *
 * Degraded sources elsewhere are named as warnings. It reads `main` and one
 * public page, and writes only the job summary.
 */

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { CONTRACTS, freshnessReport } from './publication-contracts.mjs';
import { productionLag, letterFunnel } from '../lib/data-health.mjs';
import { readdirSync } from 'node:fs';
import { buildSourceRegistry, sourceAlerts } from '../lib/source-registry.mjs';
import { boardCheckHealth, coverageState } from '../lib/board-check-health.mjs';
import { trackerStatus } from '../lib/run-status.mjs';
import { feedQualityReport } from '../lib/feed-quality.mjs';
import { readRecord, resolveThrough } from './check-board-checks.mjs';
import { priceHealth } from '../lib/price-health.mjs';

const argv = process.argv.slice(2);
const arg = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const site = (arg('site') || 'https://www.l3vlup.com').replace(/\/$/, '');
const summary = arg('summary');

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
function committedAt(path) {
  try {
    return execFileSync('git', ['log', '-1', '--format=%cI', '--', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

const failures = [];
const warnings = [];
// The same failures, each with a key that names it the same way tomorrow, for
// the incident issue (lib/incidents.mjs). A message carries ages and counts
// that change daily; a key never does.
const problems = [];
const fail = (key, message, since) => {
  failures.push(message);
  problems.push({ key, message, ...(since ? { since } : {}) });
};
const lines = ['## Data health', ''];

// 1. Every producer's sources, as main holds them.
lines.push('| Producer | Stale | Degraded |', '|---|---|---|');
for (const producer of Object.keys(CONTRACTS)) {
  const report = freshnessReport(producer, { read, committedAt, expected: [], since: undefined });
  const stale = report.sources.filter((s) => s.state === 'stale');
  const degraded = report.sources.filter((s) => s.state === 'degraded');
  lines.push(`| ${producer} | ${stale.map((s) => s.label).join(', ') || 'none'} | ${degraded.map((s) => s.label).join(', ') || 'none'} |`);
  for (const s of stale) {
    fail(`stale:${producer}:${s.path}`, `${producer}: ${s.label} is stale (${s.ageHours === undefined ? s.note : `${s.ageHours}h, past its ${s.horizon}h horizon`})`, s.lastSuccess);
  }
  for (const s of degraded) {
    const message = `${producer}: ${s.label} is degraded${s.note ? `, ${s.note}` : ''}`;
    if (/13F/.test(s.label)) fail(`degraded:${producer}:${s.path}`, message, s.lastSuccess);
    else warnings.push(message);
  }
}

// 2. What the live site serves against what main holds.
const funds = read('data/funds.auto.json');
let live = null;
try {
  const res = await fetch(`${site}/intel/funds`, { headers: { 'User-Agent': 'l3vlup-data-health' } });
  const html = await res.text();
  const at = html.indexOf('data-funds-freshness');
  const m = at >= 0 ? /dateTime="([^"]+)"/.exec(html.slice(at, at + 4000)) : null;
  live = m ? m[1] : null;
  if (!res.ok) warnings.push(`${site}/intel/funds answered ${res.status}`);
} catch (e) {
  warnings.push(`could not read ${site}/intel/funds: ${e.message}`);
}
const lag = productionLag({ main: funds?.generatedAt, mainCommitted: committedAt('data/funds.auto.json'), live, now: new Date() });
lines.push('', `13F on main: ${funds?.generatedAt ?? 'unreadable'} · live: ${live ?? 'not found on the page'} · ${lag.verdict}`);
if (lag.problem) fail('live-lag:13f', lag.problem, funds?.generatedAt);
else if (lag.warning) warnings.push(lag.warning);

// 3. The Hiring Pulse's board-check record, as main holds it.
const pulse = boardCheckHealth({ ...readRecord(process.cwd()), through: resolveThrough('yesterday'), now: new Date() });
lines.push('', `Board checks: newest ${pulse.latest ?? 'none'} (${pulse.ageHours ?? '?'}h)` +
  (pulse.coverage ? ` · ${pulse.coverage.ok} boards read completely, trailing median ${pulse.coverage.median ?? 'n/a'}` : ''));
for (const p of pulse.problems) {
  // A missing or unreadable day is its own problem, named by its date; the rest are one condition each.
  const day = ['missing-day', 'unreadable-day', 'no-fingerprint'].includes(p.code) ? /\d{4}-\d{2}-\d{2}/.exec(p.detail)?.[0] : null;
  fail(`board-checks:${p.code}${day ? `:${day}` : ''}`, `board checks: ${p.code}: ${p.detail}`);
}
// A known condition persisting no worse (degraded coverage): named, not red.
for (const d of pulse.degraded) warnings.push(`board checks: ${d.code}: ${d.detail}`);
for (const g of pulse.gapsExplained) lines.push(`Gap ${g.date} explained by the Actions record (${g.cause}).`);
{
  const feed = freshnessReport('tracker', { read, committedAt, expected: [], since: undefined }).sources.find((s) => s.label === 'the tracker feed');
  const status = trackerStatus({ feedStale: feed?.state === 'stale', coverage: coverageState(pulse) });
  lines.push('', `Tracker status: \`${status}\``);
}

// 4. Every tracker source: may it be read, did it answer, is anything coming.
// lib/source-registry.mjs. Reading a source its terms forbid fails the run;
// everything else is named so it is seen, without turning the run red daily.
{
  const registry = read('lib/sources/ats-registry.json')?.firms ?? [];
  const terms = read('lib/sources/source-terms.json') ?? {};
  let files = [];
  try {
    files = readdirSync('data/board-checks').filter((f) => f.endsWith('.json')).sort().slice(-14);
  } catch {
    warnings.push('data/board-checks is unreadable, so no tracker source could be checked');
  }
  const checks = files.map((f) => read(`data/board-checks/${f}`)).filter(Boolean);
  const records = buildSourceRegistry(registry, terms, checks);
  const alerts = sourceAlerts(records, { today: new Date().toISOString().slice(0, 10) });
  const active = records.filter((r) => r.active);
  lines.push('', `Tracker sources: ${active.length} active, ${records.length - active.length} parked · ${alerts.filter((a) => a.level === 'problem').length} problems, ${alerts.filter((a) => a.level === 'warning').length} warnings`);
    for (const a of alerts) {
    if (a.kind === 'not-permitted') fail(`source-not-permitted:${a.firm}`, `tracker source, ${a.kind}: ${a.message}`);
    else warnings.push(`tracker source, ${a.kind}: ${a.message}`);
  }
}

// 4b. The feed's own rows (lib/feed-quality.mjs): a board that answers with
// far fewer roles than it has been holding, rows past their closing date,
// repeats, drift in what the classifiers return against the feed main held
// before this one, and a tracker slug that moved. Every finding is a warning:
// a count that fell may be a season ending, and nothing here is a closure.
{
  const feed = read('data/opportunities.auto.json');
  let previous = [];
  try {
    const shas = execFileSync('git', ['log', '-2', '--format=%H', '--', 'data/opportunities.auto.json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n');
    if (shas[1]) previous = JSON.parse(execFileSync('git', ['show', `${shas[1]}:data/opportunities.auto.json`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })).opportunities ?? [];
  } catch {
    // A shallow checkout holds no earlier feed: drift and moved slugs are not measured, and the line says 0 compared.
  }
  let files = [];
  try {
    files = readdirSync('data/board-checks').filter((f) => f.endsWith('.json')).sort().slice(-20);
  } catch {
    // Reported by section 4.
  }
  if (Array.isArray(feed?.opportunities)) {
    const quality = feedQualityReport({
      rows: feed.opportunities,
      previous,
      checks: files.map((f) => read(`data/board-checks/${f}`)).filter(Boolean),
      today: new Date().toISOString().slice(0, 10),
    });
    lines.push('', ...quality.lines);
    warnings.push(...quality.warnings);
  } else {
    warnings.push('feed quality: data/opportunities.auto.json is unreadable, so its rows were not measured');
  }
}

// 5. The letters funnel, for the record.
const funnel = letterFunnel(read('data/letters.review-queue.json'), read('data/letters.catalogue-keys.json'));
lines.push('', `Letters: ${funnel.published} published · ${funnel.queued} in the review queue (${funnel.likely} likely letters) · ${funnel.decided} decided`);

// 6. The closes every tool fills in from: their own age in trading days, and
// how many symbols have a recent one (lib/price-health.mjs). Section 1 asks
// only when the file was written.
{
  const prices = priceHealth(read('data/official-closes.auto.json'), new Date(Date.now() - 86_400_000).toISOString().slice(0, 10));
  lines.push('', prices.line);
  for (const p of prices.problems) fail(p.key, p.message, p.since);
}

lines.push('');
for (const f of failures) lines.push(`- 🔴 ${f}`);
for (const w of warnings) lines.push(`- 🟡 ${w}`);
if (!failures.length && !warnings.length) lines.push('Everything is fresh and live.');
const text = `${lines.join('\n')}\n`;
console.log(text);
if (summary) appendFileSync(summary, text);
const problemsOut = arg('problems');
for (const w of warnings) console.log(`::warning::${w}`);
// With --problems the incident step annotates what is active; an acknowledged
// problem must not be drawn as an error here and as known there.
if (!problemsOut) for (const f of failures) console.log(`::error::${f}`);
// With --problems the verdict is the incident step's (scripts/data-incident.mjs),
// which knows what is acknowledged; this run only says it finished. Written
// last, so a check that died part-way leaves no file and is never read as
// having found nothing.
if (problemsOut) {
  writeFileSync(problemsOut, `${JSON.stringify({ complete: true, checkedAt: new Date().toISOString(), problems, warnings: warnings.length }, null, 2)}\n`);
  process.exit(0);
}
process.exit(failures.length ? 1 : 0);
