#!/usr/bin/env node
/**
 * Explain the days with no board-check file from the Actions record, and keep
 * what was found in data/board-check-gaps.json (lib/gap-evidence.mjs says why).
 *
 *   node scripts/explain-gaps.mjs --explain [--through yesterday] [--output "$GITHUB_OUTPUT"]
 *       Reads data/board-checks/ and the Actions API (GITHUB_TOKEN with
 *       actions: read, GITHUB_REPOSITORY), and writes `gaps=<json>`: the
 *       explanations for days not yet on record. Run by build-samples.yml's
 *       `due` job, which reads nothing from the outside world but GitHub.
 *
 *   node scripts/explain-gaps.mjs --merge "<json>"
 *       Validates that JSON and adds it to data/board-check-gaps.json, keeping
 *       every entry already there. Run by the collect job, so the record is
 *       published with the day's data.
 *
 *   node scripts/explain-gaps.mjs --explain --runs runs.json --jobs jobs.json
 *       Offline, for the tests: runs and jobs from files.
 *
 * Never fails the run: an API it cannot read leaves the gaps unexplained, and
 * the board-check record says so.
 */
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { KNOWN_GAPS } from '../lib/board-check-health.mjs';
import { EXPLAINED_CAUSES } from '../lib/board-check-health.mjs';
import { GAPS_PATH, explainGap, mergeGaps, missingDays } from '../lib/gap-evidence.mjs';

const CAUSES = [...EXPLAINED_CAUSES, 'unexplained'];
const LOOKBACK_DAYS = 30;

/** Only well-formed entries cross from one job to the other. */
export function validGaps(value) {
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [date, e] of Object.entries(value)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !e || typeof e !== 'object') continue;
    if (!CAUSES.includes(e.cause)) continue;
    out[date] = {
      cause: e.cause,
      detail: String(e.detail ?? '').slice(0, 600),
      runs: Array.isArray(e.runs) ? e.runs.filter((n) => Number.isSafeInteger(n)).slice(0, 20) : [],
    };
  }
  return out;
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/** Days to explain: missing from the record, not in KNOWN_GAPS or the file, inside the look-back. */
export function daysToExplain(root, through, now = new Date()) {
  const dir = join(root, 'data/board-checks');
  const have = existsSync(dir) ? readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).map((f) => f.slice(0, 10)).sort() : [];
  if (!have.length) return [];
  const from = new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000).toISOString().slice(0, 10);
  const start = have[0] > from ? have[0] : from;
  const recorded = readJson(join(root, GAPS_PATH))?.gaps ?? {};
  return missingDays(have, start, through).filter((d) => !KNOWN_GAPS[d] && !recorded[d]);
}

async function api(path) {
  const res = await fetch(`https://api.github.com/${path}`, {
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'l3vlup-explain-gaps' },
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status} for ${path.split('?')[0]}`);
  return res.json();
}

export async function explain({ days, runsFrom, jobsFrom }) {
  if (!days.length) return {};
  const found = {};
  let runs;
  if (runsFrom) runs = runsFrom;
  else {
    const repo = process.env.GITHUB_REPOSITORY;
    const lo = new Date(Date.parse(`${days[0]}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const hi = new Date(Date.parse(`${days.at(-1)}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    runs = (await api(`repos/${repo}/actions/workflows/build-samples.yml/runs?branch=main&per_page=100&created=${lo}..${hi}`)).workflow_runs ?? [];
  }
  const jobs = new Map();
  const jobsFor = (id) => jobs.get(id) ?? [];
  for (const r of runs) {
    if (!days.includes(String(r.run_started_at ?? r.created_at).slice(0, 10))) continue;
    if (jobsFrom) jobs.set(r.id, jobsFrom[r.id] ?? []);
    else jobs.set(r.id, (await api(`repos/${process.env.GITHUB_REPOSITORY}/actions/runs/${r.id}/jobs?per_page=50&filter=latest`)).jobs ?? []);
  }
  for (const d of days) {
    const e = explainGap(d, runs, jobsFor);
    if (e) found[d] = e;
  }
  return found;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const arg = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const root = process.cwd();
  if (argv.includes('--explain')) {
    const now = arg('now') ? new Date(arg('now')) : new Date();
    const through = arg('through') && /^\d{4}-\d{2}-\d{2}$/.test(arg('through')) ? arg('through') : new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
    const days = daysToExplain(root, through, now);
    let found = {};
    try {
      found = await explain({
        days,
        runsFrom: arg('runs') ? readJson(arg('runs'))?.workflow_runs ?? [] : undefined,
        jobsFrom: arg('jobs') ? readJson(arg('jobs')) ?? {} : undefined,
      });
    } catch (e) {
      console.log(`::warning title=Gap evidence::the Actions record could not be read (${String(e?.message ?? e).slice(0, 120)}); ${days.length} gap(s) stay unexplained this run`);
    }
    for (const [d, e] of Object.entries(found)) console.log(`${d}: ${e.cause}: ${e.detail}`);
    if (!days.length) console.log('no unexplained gap in the record');
    const output = arg('output');
    if (output) appendFileSync(output, `gaps=${JSON.stringify(validGaps(found))}\n`);
  } else if (argv.includes('--merge')) {
    let incoming = {};
    try {
      incoming = validGaps(JSON.parse(arg('merge') || '{}'));
    } catch {
      console.log('::warning title=Gap evidence::the explanations handed over were not JSON; nothing merged');
    }
    const path = join(root, GAPS_PATH);
    const { record, added } = mergeGaps(readJson(path), incoming, new Date());
    if (added || !existsSync(path)) writeFileSync(path, JSON.stringify(record, null, 1) + '\n');
    console.log(`gap evidence: ${added} new explanation(s); ${Object.keys(record.gaps).length} on record -> ${GAPS_PATH}`);
  } else {
    console.error('use --explain or --merge');
    process.exit(2);
  }
}
