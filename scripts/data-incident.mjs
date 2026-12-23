#!/usr/bin/env node
/**
 * Keep the one data-health incident issue true to what the check found.
 *
 *   node scripts/data-incident.mjs --problems problems.json [--summary "$GITHUB_STEP_SUMMARY"] [--dry-run]
 *
 * Run by .github/workflows/data-health.yml after scripts/data-health.mjs has
 * written its keyed failures. It adds what only the Actions API can say (a
 * scheduled workflow failing for a day and a half, a schedule GitHub stopped
 * starting, a dataset held back from publication in the latest collection),
 * applies lib/sources/incident-acknowledgements.json, and then opens, updates,
 * comments on or closes the single issue labelled `data-incident`, as
 * lib/incidents.mjs decides. That module explains why and has the suite.
 *
 * EXIT
 * ----
 * 1 while any unacknowledged problem is active, so the run stays red for as
 * long as the incident is open; 0 when everything active is acknowledged or
 * nothing is. Also 1 if the issue could not be written: an alert that failed
 * to send must not read as a quiet day.
 *
 * WHAT IT MAY CALL
 * ----------------
 * Only the GitHub REST API, with the run's GITHUB_TOKEN, and only the calls in
 * ALLOWED below: read this repository's workflow runs, jobs and check
 * annotations; read, create and edit issues and their comments under the one
 * label; create that label. Any other method or path is refused before it is
 * sent. The job's token holds contents: read, actions: read and issues: write
 * and nothing else (workflow-permissions.test.mjs). Without a token, or with
 * --dry-run, it decides and prints, and writes nothing.
 */

import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  ACKS_PATH,
  LABEL,
  MARKER,
  WATCHED,
  countedRuns,
  decideIncident,
  heldBackDatasets,
  heldBackFromJobs,
  workflowProblems,
} from '../lib/incidents.mjs';

/** Every call this script may make, as method and path pattern (relative to repos/<owner>/<repo>). */
export const ALLOWED = [
  ['GET', /^actions\/workflows\/[a-z0-9-]+\.yml\/runs\?branch=main&per_page=\d+$/],
  ['GET', /^actions\/runs\/\d+\/jobs$/],
  ['GET', /^check-runs\/\d+\/annotations$/],
  ['GET', new RegExp(`^issues\\?labels=${LABEL}&state=open&per_page=\\d+$`)],
  ['GET', new RegExp(`^labels/${LABEL}$`)],
  ['POST', /^labels$/],
  ['POST', /^issues$/],
  ['PATCH', /^issues\/\d+$/],
  ['POST', /^issues\/\d+\/comments$/],
];

export function allowed(method, path) {
  return ALLOWED.some(([m, re]) => m === method && re.test(path));
}

/** A REST client for one repository, refusing anything outside ALLOWED. */
export function client({ repo, token, base = 'https://api.github.com', fetchImpl = fetch }) {
  return async function api(method, path, body) {
    if (!allowed(method, path)) throw new Error(`refused: ${method} ${path} is not a call this script may make`);
    const res = await fetchImpl(`${base}/repos/${repo}/${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'l3vlup-data-health',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok) {
      const err = new Error(`${method} ${path} answered ${res.status}: ${json?.message ?? text.slice(0, 200)}`);
      err.status = res.status;
      throw err;
    }
    return json;
  };
}

/** The Actions half of the problem list. Anything it could not read is returned as unverified, never as healthy. */
export async function actionsProblems(api, now) {
  const problems = [];
  const unverified = [];
  const notes = [];
  for (const spec of WATCHED) {
    let runs;
    try {
      runs = (await api('GET', `actions/workflows/${spec.file}/runs?branch=main&per_page=30`))?.workflow_runs ?? [];
    } catch (e) {
      unverified.push(`workflow:${spec.file}`, `workflow-silent:${spec.file}`, `held-back:${spec.file}`);
      notes.push(`could not read ${spec.file}'s runs: ${e.message}`);
      continue;
    }
    let heldBack = null;
    if (spec.heldBack) {
      const newest = countedRuns(runs)[0];
      if (newest) {
        try {
          heldBack = heldBackFromJobs((await api('GET', `actions/runs/${newest.id}/jobs`))?.jobs);
          if (heldBack?.failed && heldBack.jobId) {
            // Best effort: the annotation names the dataset. Without it the
            // problem still stands, and says to read the run.
            try {
              heldBack.datasets = heldBackDatasets(await api('GET', `check-runs/${heldBack.jobId}/annotations`));
            } catch (e) {
              notes.push(`could not read the held-back annotation for ${spec.file}: ${e.message}`);
            }
          }
        } catch (e) {
          unverified.push(`held-back:${spec.file}`);
          notes.push(`could not read the jobs of ${spec.file} run ${newest.id}: ${e.message}`);
        }
      }
    }
    problems.push(...workflowProblems(spec, runs, { now, heldBack }));
  }
  return { problems, unverified, notes };
}

/** The open incident issue, if there is one: the oldest open issue under the label whose body carries the marker. */
export async function findIssue(api) {
  const list = (await api('GET', `issues?labels=${LABEL}&state=open&per_page=50`)) ?? [];
  const ours = list.filter((i) => !i.pull_request && String(i.body ?? '').includes(MARKER)).sort((a, b) => a.number - b.number);
  return ours[0] ? { number: ours[0].number, body: ours[0].body, url: ours[0].html_url } : null;
}

async function ensureLabel(api) {
  try {
    await api('GET', `labels/${LABEL}`);
  } catch (e) {
    if (e.status !== 404) throw e;
    await api('POST', 'labels', { name: LABEL, color: 'b60205', description: 'An active data-health incident, managed by data-health.yml' });
  }
}

/** Apply a decision. Returns the issue's number and URL, if one is involved. */
export async function apply(api, decision, issue) {
  if (decision.action === 'none') return null;
  if (decision.action === 'open') {
    await ensureLabel(api);
    const created = await api('POST', 'issues', { title: decision.title, body: decision.body, labels: [LABEL] });
    return { number: created.number, url: created.html_url };
  }
  await api('PATCH', `issues/${issue.number}`, { title: decision.title, body: decision.body });
  if (decision.comment) await api('POST', `issues/${issue.number}/comments`, { body: decision.comment });
  if (decision.action === 'close') await api('PATCH', `issues/${issue.number}`, { state: 'closed', state_reason: 'completed' });
  return { number: issue.number, url: issue.url };
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const arg = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const dryRun = argv.includes('--dry-run') || !env.GITHUB_TOKEN;
  const repo = env.GITHUB_REPOSITORY || 'Surojitc/l3vlup-skills';
  const runUrl = env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL || 'https://github.com'}/${repo}/actions/runs/${env.GITHUB_RUN_ID}` : null;
  // Only a local test server may stand in for GitHub.
  const base = env.INCIDENT_API_BASE && /^http:\/\/127\.0\.0\.1:\d+$/.test(env.INCIDENT_API_BASE) ? env.INCIDENT_API_BASE : 'https://api.github.com';
  const now = env.INCIDENT_NOW ? new Date(env.INCIDENT_NOW) : new Date();
  const api = client({ repo, token: env.GITHUB_TOKEN, base });
  const notes = [];

  // 1. What the freshness check found. A check that did not finish verified
  //    nothing: every problem already open is carried, and that itself is one.
  const report = readJson(arg('problems') ?? '');
  const problems = [];
  const unverified = [];
  let unverifiedReason = "the Actions API did not answer";
  if (report?.complete === true && Array.isArray(report.problems)) {
    problems.push(...report.problems);
  } else {
    problems.push({ key: 'check:incomplete', message: 'scripts/data-health.mjs did not finish, so nothing it covers could be verified this time; read the Check step of this run' });
    unverified.push('');
    unverifiedReason = 'the freshness check did not finish';
  }

  // 2. What the Actions API says about the scheduled workflows.
  const actions = await actionsProblems(api, now);
  problems.push(...actions.problems);
  unverified.push(...actions.unverified);
  notes.push(...actions.notes);

  // 3. Decide against the open issue, and apply.
  const acks = readJson(ACKS_PATH) ?? [];
  let issue = null;
  try {
    issue = await findIssue(api);
  } catch (e) {
    console.log(`::error::could not read the open incident issue: ${e.message}`);
    return 1;
  }
  const decision = decideIncident({ problems, acks, issue, now, unverified, unverifiedReason, runUrl, warnings: report?.warnings ?? 0 });

  const lines = ['## Incident', '', `Decision: **${decision.action}**${issue ? ` on #${issue.number}` : ''} · ${decision.active.length} active, ${decision.known.length} known`];
  for (const p of decision.active) lines.push(`- 🔴 ${p.message} \`${p.key}\``);
  for (const p of decision.known) lines.push(`- 🟡 known until ${p.ack.until}: ${p.message} \`${p.key}\``);
  for (const n of notes) lines.push(`- ⚪ ${n}`);
  let result = null;
  if (dryRun) {
    lines.push('', `Dry run${env.GITHUB_TOKEN ? '' : ' (no GITHUB_TOKEN)'}: nothing written.`, '', '<details><summary>Body that would be written</summary>', '', decision.body, '</details>');
  } else {
    try {
      result = await apply(api, decision, issue);
    } catch (e) {
      console.log(`::error::the incident issue could not be written: ${e.message}`);
      return 1;
    }
    if (result) lines.push('', `Issue: ${result.url ?? `#${result.number}`}`);
  }
  const text = `${lines.join('\n')}\n`;
  console.log(text);
  if (arg('summary')) appendFileSync(arg('summary'), text);
  for (const n of notes) console.log(`::warning::${n}`);
  for (const p of decision.active) console.log(`::error::${p.message}`);
  return decision.exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main());
}
