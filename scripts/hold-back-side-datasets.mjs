#!/usr/bin/env node
/**
 * Put a side dataset that fails its own checks back to main's copy, so it
 * cannot stop the tracker publishing.
 *
 *   node scripts/hold-back-side-datasets.mjs --producer tracker [--output "$GITHUB_OUTPUT"]
 *   node scripts/hold-back-side-datasets.mjs --producer open-data [--output "$GITHUB_OUTPUT"]
 *
 * WHY
 * ---
 * The tracker collection also writes the economic backdrop and the equity
 * risk premiums (continue-on-error steps beside it). Each is optional for the
 * publication gate since 20 to 22 November 2026, when the IMF's API failing
 * cost two days of the tracker. But "optional" only covers a file the run did
 * not write. A file it DID write and wrote badly (cut off mid-write, SOFR
 * missing, a country table truncated) was still checked by the gate, and by
 * "Verify the collected data is intact", and either refused the whole run:
 * the jobs feed and the day's board checks were held hostage by a rate table.
 *
 * So, before staging, each side dataset the run changed is judged on its own
 * contract (scripts/publication-contracts.mjs: readable, not older than
 * main's) and its own sanity check (SIDE_DATASETS). One that fails goes back
 * to main's copy, which is what readers already have, and is named in the
 * `held_back` output; the `health` job turns the run red for it after
 * publication. Nothing failing its checks is published, and nothing about it
 * stops the feed. The tracker feed itself is never a side dataset: its gate
 * (the floor, the band, the per-vertical collapse check) is untouched.
 */

import { appendFileSync, readFileSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { CONTRACTS, fileProblems, staleProblems } from './publication-contracts.mjs';

/** Per producer: the datasets that ride along with its collection, and what each must hold. */
export const SIDE_DATASETS = {
  tracker: [
    { path: 'data/econ.auto.json', check: (o) => (o?.sofr?.rate ? [] : ['SOFR missing']) },
    { path: 'data/erp.auto.json', check: (o) => ((o?.countries?.length ?? 0) >= 100 ? [] : ['country premium table looks truncated']) },
  ],
  // The open-data collection has no main feed: every file is its own
  // dataset, read on its own page. Until December 2026 the gate refused the
  // whole run for any one of them. On 14 December two 13F symbol files lost a
  // quarter and the Monday's macro chartbook and board-book index went
  // unpublished with them; on 21 December the economic calendar's ceiling
  // held back a fresh deal tape, news map, chartbook and board-book index
  // alike, by which time the two weekly sources were 312 hours old. The 13F
  // data already has its own hold-back in collect.yml ("Check the 13F data
  // before it is published"). These six are single files whose collector
  // reads nothing but its own last copy, so main's copy is a safe place for
  // tomorrow's run to start from. Their contract is the whole check.
  'open-data': [
    { path: 'data/calendar.auto.json', check: () => [] },
    { path: 'data/deals.auto.json', check: () => [] },
    { path: 'data/newsflow.auto.json', check: () => [] },
    { path: 'data/filing-watch.auto.json', check: () => [] },
    { path: 'data/macro.auto.json', check: () => [] },
    { path: 'data/decks.auto.json', check: () => [] },
  ],
};

/**
 * @param producer
 * @param changed   paths the run changed (relative)
 * @param read      path -> parsed file, undefined if absent, null if unreadable
 * @param readPrev  path -> main's copy, parsed, or null
 * @returns [{ path, label, problems }] for each side dataset to put back
 */
export function sideDatasetHoldBacks(producer, { changed, read, readPrev }, now = new Date()) {
  const out = [];
  const specs = CONTRACTS[producer]?.files ?? [];
  for (const side of SIDE_DATASETS[producer] ?? []) {
    if (!changed.includes(side.path)) continue;
    const spec = specs.find((s) => s.path === side.path);
    if (!spec || !spec.optional) continue; // only an optional dataset may be held back; a required one stays the gate's
    const next = read(side.path);
    const prev = readPrev(side.path);
    const problems = [...fileProblems({ ...spec, optional: false }, next, prev, now).problems];
    if (next != null) problems.push(...staleProblems(spec, next, prev), ...side.check(next));
    if (problems.length) out.push({ path: side.path, label: spec.label ?? side.path, problems });
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n) => {
    const i = process.argv.indexOf(`--${n}`);
    return i > -1 ? process.argv[i + 1] : undefined;
  };
  const producer = arg('producer');
  if (!CONTRACTS[producer]) {
    console.error(`--producer must be one of: ${Object.keys(CONTRACTS).join(', ')}`);
    process.exit(2);
  }
  const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 });
  const changed = git('status', '--porcelain', '--untracked-files=all', '--', 'data/').split('\n').filter(Boolean).map((l) => l.slice(3).trim());
  const read = (p) => {
    let raw;
    try { raw = readFileSync(p, 'utf8'); } catch { return undefined; }
    try { return JSON.parse(raw); } catch { return null; }
  };
  const readPrev = (p) => {
    try { return JSON.parse(git('show', `HEAD:${p}`)); } catch { return null; }
  };
  const held = sideDatasetHoldBacks(producer, { changed, read, readPrev });
  for (const h of held) {
    for (const p of h.problems) console.log(`::error title=Held back, not published: ${h.label}::${p.replace(/[\r\n%]/g, ' ')}`);
    try {
      git('checkout', 'HEAD', '--', h.path);
    } catch {
      unlinkSync(h.path); // new to main: there is no good copy to return to
    }
    console.log(`${h.path} returned to main's copy; the rest of the collection publishes`);
  }
  if (!held.length) console.log('every side dataset this run wrote passed its checks');
  const out = arg('output');
  if (out && held.length) appendFileSync(out, `held_back=${held.map((h) => `${h.label} (${h.path})`).join(', ')}\n`);
}
