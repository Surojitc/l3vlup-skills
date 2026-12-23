/**
 * Data-health incidents: one GitHub issue for whatever is wrong now, opened,
 * updated and closed by the daily check, and quiet on a day nothing changed.
 *
 * Pure. scripts/data-incident.mjs does the reading and the API calls; this
 * module decides. Its suite is scripts/__tests__/incidents.test.mjs.
 *
 * WHY
 * ---
 * From 18 November 2026 data-health.yml failed every single day, and its only
 * alert was GitHub's failure email. IEX HIST had started answering 403 that
 * morning, a known block the site works around by falling back to
 * consolidated closes (L3vlup PR #1278), and so every email after the first
 * said the same thing. When the open-data collection stopped publishing
 * around 16 December, its email looked exactly like the IEX one, and the
 * calendar, the deal tape and the news map went stale for days before anyone
 * read past the subject line. A red tick every day is no alert at all.
 *
 * WHAT IT DECIDES
 * ---------------
 * Each problem is { key, message, since? }. The key is what makes it the same
 * problem tomorrow: it names the producer and the file, or the workflow,
 * never an age or a count that changes daily.
 *
 * An acknowledged problem (lib/sources/incident-acknowledgements.json) is
 * "known": shown in amber, it never opens an issue, never comments and never
 * by itself fails the job. Its acknowledgement carries an expiry; once that
 * passes, the problem is active again and says it was acknowledged and is
 * still not fixed. An acknowledgement nothing matches any more is listed so
 * it can be removed.
 *
 * Against the one open incident issue (label `data-incident`, its state in a
 * machine-readable comment at the top of its body):
 *
 *   none     nothing active and no issue open
 *   open     something active and no issue open
 *   update   the same active keys as last time: the body is rewritten (no
 *            notification; GitHub does not email for an edited body) so the
 *            issue shows the latest check, and nothing is posted
 *   comment  the set of active keys changed, a new problem or a resolved
 *            one: the body is rewritten and one comment says what changed,
 *            which is what GitHub emails watchers about
 *   close    nothing active any more, as verified by this check of main and
 *            the live site: a closing comment says what recovered
 *
 * "Verified" is the point of the last one. A problem the check could not
 * re-examine this time (the Actions API did not answer, or the check itself
 * did not finish) is carried forward unchanged, marked as not re-checked,
 * rather than read as fixed. An incident closes only on evidence that the
 * data is fresh, never because a run turned green or a step was skipped.
 */

export const LABEL = 'data-incident';
export const MARKER = 'data-health-incident';
export const TITLE = 'Data health: active incident';
export const ACKS_PATH = 'lib/sources/incident-acknowledgements.json';

const STATE_RE = new RegExp(`<!--\\s*${MARKER}\\s+(\\{[\\s\\S]*?\\})\\s*-->`);

/** The state an issue's body carries, or null if it carries none (a hand-written issue). */
export function readState(body) {
  const m = STATE_RE.exec(String(body ?? ''));
  if (!m) return null;
  try {
    const s = JSON.parse(m[1]);
    return {
      active: Array.isArray(s.active) ? s.active.filter((a) => a && typeof a.key === 'string') : [],
      checkedAt: s.checkedAt ?? null,
    };
  } catch {
    return null;
  }
}

/** The state written into the body: JSON with nothing that could end an HTML comment. */
function writeState(state) {
  return `<!-- ${MARKER} ${JSON.stringify(state).replace(/>/g, '\\u003e')} -->`;
}

/** Whether an acknowledgement's key covers a problem's: exact, or a prefix ending in `*`. */
export function ackMatches(ackKey, key) {
  if (typeof ackKey !== 'string' || !ackKey) return false;
  return ackKey.endsWith('*') ? key.startsWith(ackKey.slice(0, -1)) : ackKey === key;
}

/** The fields an acknowledgement must carry; one missing any of them acknowledges nothing. */
export function ackProblems(ack) {
  const out = [];
  for (const f of ['key', 'reason', 'until', 'owner']) if (typeof ack?.[f] !== 'string' || !ack[f].trim()) out.push(`no ${f}`);
  if (typeof ack?.until === 'string' && !/^\d{4}-\d{2}-\d{2}$/.test(ack.until)) out.push('until is not a YYYY-MM-DD date');
  return out;
}

/**
 * Split problems into active and known. `today` is a YYYY-MM-DD date (UTC);
 * an acknowledgement holds through the whole of its `until` day.
 */
export function applyAcknowledgements(problems, acks = [], today) {
  const valid = [];
  const invalid = [];
  for (const a of Array.isArray(acks) ? acks : []) (ackProblems(a).length ? invalid : valid).push(a);
  const active = [];
  const known = [];
  const used = new Set();
  for (const p of problems) {
    const ack = valid.find((a) => ackMatches(a.key, p.key));
    if (ack) used.add(ack);
    if (ack && ack.until >= today) known.push({ ...p, ack });
    else if (ack) active.push({ ...p, expiredAck: ack });
    else active.push(p);
  }
  const unused = valid.filter((a) => !used.has(a) && a.until >= today);
  return { active, known, unused, invalid };
}

const date = (iso) => (iso ? String(iso).slice(0, 10) : null);
const code = (s) => `\`${String(s).replace(/`/g, "'")}\``;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

function line(p, firstSeen) {
  const parts = [];
  if (p.since) parts.push(`since ${date(p.since)}`);
  if (firstSeen) parts.push(`first alerted ${date(firstSeen)}`);
  let text = `- **${oneLine(p.message)}**${parts.length ? ` (${parts.join(', ')})` : ''} ${code(p.key)}`;
  if (p.expiredAck) text += `\n  - Acknowledged by ${oneLine(p.expiredAck.owner)} until ${p.expiredAck.until} (${oneLine(p.expiredAck.reason)}). That has expired and this is still not fixed.`;
  if (p.carried) text += `\n  - Not re-checked this time (${oneLine(p.carried)}); carried from the last check, not assumed fixed.`;
  return text;
}

/** The issue body: what is active, what is known, when it was checked. */
export function renderBody({ active, known, unused = [], invalid = [], firstSeen = {}, checkedAt, runUrl, warnings = 0 }) {
  const out = [writeState({ v: 1, checkedAt, active: active.map((p) => ({ key: p.key, message: oneLine(p.message), since: p.since ?? null, firstSeen: firstSeen[p.key] ?? checkedAt })) }), ''];
  out.push(`## 🔴 Active (${active.length})`, '');
  if (active.length) out.push(...active.map((p) => line(p, firstSeen[p.key] ?? checkedAt)));
  else out.push('Nothing active.');
  out.push('', `## 🟡 Known and acknowledged (${known.length})`, '');
  if (known.length) {
    for (const p of known) out.push(`${line(p)}\n  - Acknowledged by ${oneLine(p.ack.owner)} until ${p.ack.until}: ${oneLine(p.ack.reason)}`);
  } else out.push('None.');
  if (unused.length || invalid.length) {
    out.push('', '## Acknowledgements to tidy', '');
    for (const a of unused) out.push(`- ${code(a.key)} matches nothing any more; remove it from ${code(ACKS_PATH)}.`);
    for (const a of invalid) out.push(`- ${code(a?.key ?? '(no key)')} acknowledges nothing: ${ackProblems(a).join(', ')}.`);
  }
  out.push(
    '',
    '---',
    `Last checked ${checkedAt}${runUrl ? ` by [this run](${runUrl})` : ''}.${warnings ? ` ${warnings} warning(s) that are not incidents are in the run's summary.` : ''}`,
    '',
    'Opened, updated and closed by `.github/workflows/data-health.yml` (`lib/incidents.mjs`). ' +
      'It comments only when a problem appears or is resolved, and closes this issue only when a later check of `main` and the live site finds nothing active. ' +
      `To mark a problem as known, add its key to ${code(ACKS_PATH)} with a reason, an owner and an expiry.`,
  );
  return `${out.join('\n')}\n`;
}

/**
 * The decision. `issue` is the open incident issue ({ number, body }) or null.
 * `unverified` lists key prefixes this check could not re-examine (an empty
 * string covers every key); the last check's active problems under them are
 * carried, with `unverifiedReason`, never read as resolved.
 */
export function decideIncident({ problems = [], acks = [], issue = null, now = new Date(), unverified = [], unverifiedReason = 'its check could not run', runUrl = null, warnings = 0 }) {
  const checkedAt = now.toISOString();
  // One entry per key: two findings under one key are one problem, both said.
  const byKey = new Map();
  for (const p of problems) {
    const had = byKey.get(p.key);
    if (!had) byKey.set(p.key, { ...p });
    else if (!had.message.includes(p.message)) had.message = `${had.message}; ${p.message}`;
  }
  problems = [...byKey.values()];
  const today = checkedAt.slice(0, 10);
  const prev = issue ? readState(issue.body) : null;
  const prevActive = prev?.active ?? [];

  // Carry what could not be looked at, so a silent API is never a recovery.
  const seen = new Set(problems.map((p) => p.key));
  const carried = prevActive
    .filter((a) => !seen.has(a.key) && unverified.some((prefix) => a.key.startsWith(prefix)))
    .map((a) => ({ key: a.key, message: a.message || a.key, ...(a.since ? { since: a.since } : {}), carried: unverifiedReason }));
  const { active, known, unused, invalid } = applyAcknowledgements([...problems, ...carried], acks, today);

  const firstSeen = Object.fromEntries(prevActive.filter((a) => a.firstSeen).map((a) => [a.key, a.firstSeen]));
  const prevKeys = new Set(prevActive.map((a) => a.key));
  const nowKeys = new Set(active.map((p) => p.key));
  const added = active.filter((p) => !prevKeys.has(p.key));
  const resolved = prevActive.filter((a) => !nowKeys.has(a.key)).map((a) => a.key);
  const body = renderBody({ active, known, unused, invalid, firstSeen, checkedAt, runUrl, warnings });
  const base = { title: TITLE, body, active, known, added, resolved, exitCode: active.length ? 1 : 0 };

  if (!issue) {
    if (!active.length) return { ...base, action: 'none', comment: null };
    return { ...base, action: 'open', comment: null };
  }
  if (!active.length) {
    const lines = [`**Resolved.** The check at ${checkedAt} found nothing active on \`main\` or the live site${runUrl ? ` ([run](${runUrl}))` : ''}.`];
    if (resolved.length) lines.push('', 'Recovered since the last check:', ...resolved.map((k) => `- ${code(k)}`));
    if (known.length) lines.push('', `${known.length} acknowledged problem(s) remain known, not incidents: ${known.map((p) => code(p.key)).join(', ')}.`);
    return { ...base, action: 'close', comment: `${lines.join('\n')}\n` };
  }
  if (!added.length && !resolved.length) return { ...base, action: 'update', comment: null };
  const lines = [`**The incident changed** at ${checkedAt}${runUrl ? ` ([run](${runUrl}))` : ''}: ${active.length} active.`];
  if (added.length) lines.push('', 'New:', ...added.map((p) => line(p)));
  if (resolved.length) lines.push('', 'Resolved, verified by this check:', ...resolved.map((k) => `- ${code(k)}`));
  return { ...base, action: 'comment', comment: `${lines.join('\n')}\n` };
}

// ── the scheduled workflows, read from the Actions API ───────────────────

/**
 * The workflows watched for failing or silent schedules. `silentHours` is how
 * long the newest run may be before the schedule itself counts as dropped:
 * the cron's interval plus GitHub's lateness (runs up to 21 hours late were
 * seen in December 2026). `heldBack` marks the two producers whose health job
 * says whether a dataset was held back from publication.
 * data-health.yml is not here: it is the run doing the watching.
 */
export const WATCHED = [
  { file: 'collect.yml', silentHours: 36, heldBack: true },
  { file: 'build-samples.yml', silentHours: 36, heldBack: true },
  // Tuesday to Saturday only: Saturday evening to Tuesday is about 90 hours.
  { file: 'market-reference.yml', silentHours: 120 },
  { file: 'fx-rates.yml', silentHours: 200 },
  { file: 'collection-watchdog.yml', silentHours: 12 },
  { file: 'letters-discover.yml', silentHours: 200 },
  { file: 'this-week-draft.yml', silentHours: 200 },
];

/**
 * A run that failed is a problem only when nothing has succeeded for this
 * long. The same rule as a daily source's horizon (scripts/publication-contracts.mjs,
 * HORIZON_HOURS): one bad morning followed by a good one is not an incident;
 * a collector with no success in a day and a half is. market-reference.yml
 * runs twice a day and its first run often fails while the second succeeds.
 */
export const FAILING_HOURS = 36;

const FAILED = ['failure', 'timed_out', 'startup_failure'];
/** The step, word for word in collect.yml and build-samples.yml, that fails when a dataset was held back. */
export const HELD_BACK_STEP = 'Say whether a dataset was held back';

/** The runs that count: completed, on main, scheduled or dispatched, newest first. */
export function countedRuns(runs) {
  return (Array.isArray(runs) ? runs : [])
    .filter((r) => r.status === 'completed' && r.head_branch === 'main' && ['schedule', 'workflow_dispatch'].includes(r.event))
    .filter((r) => !['cancelled', 'skipped', 'neutral'].includes(r.conclusion))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

/**
 * Problems for one watched workflow. `runs` is the API's workflow_runs;
 * `heldBack` is, for the newest counted run, null (not looked at) or
 * { failed: boolean, datasets?: string } from its health job.
 */
export function workflowProblems(spec, runs, { now = new Date(), heldBack = null } = {}) {
  const out = [];
  const counted = countedRuns(runs);
  const newest = counted[0];
  if (!newest) {
    out.push({ key: `workflow-silent:${spec.file}`, message: `${spec.file} has no completed scheduled run on main in the runs read` });
    return out;
  }
  const age = (now.getTime() - Date.parse(newest.created_at)) / 3_600_000;
  if (age > spec.silentHours) {
    out.push({ key: `workflow-silent:${spec.file}`, message: `${spec.file} has not completed a scheduled run on main for ${Math.round(age)}h (allowed ${spec.silentHours}h)`, since: newest.created_at });
  }
  if (FAILED.includes(newest.conclusion)) {
    const lastSuccess = counted.find((r) => r.conclusion === 'success');
    const quiet = lastSuccess ? (now.getTime() - Date.parse(lastSuccess.created_at)) / 3_600_000 : Infinity;
    if (quiet > FAILING_HOURS) {
      const streak = [];
      for (const r of counted) {
        if (!FAILED.includes(r.conclusion)) break;
        streak.push(r);
      }
      const first = streak[streak.length - 1];
      out.push({
        key: `workflow:${spec.file}`,
        message: `${spec.file} has failed its last ${streak.length}${streak.length === counted.length ? '+' : ''} run(s) on main, ${lastSuccess ? `no success since ${date(lastSuccess.created_at)}` : 'no success in the runs read'}; latest ${newest.html_url ?? `run ${newest.id}`}`,
        since: first.created_at,
      });
    }
  }
  if (spec.heldBack && heldBack?.failed) {
    out.push({
      key: `held-back:${spec.file}`,
      message: `${spec.file} held back ${heldBack.datasets ? heldBack.datasets : 'a dataset'} from publication in its latest run (${newest.html_url ?? `run ${newest.id}`}); the rest was published`,
      since: newest.created_at,
    });
  }
  return out;
}

/** From a run's jobs (the API's `jobs`): did its health job's held-back step fail, and which job was it. */
export function heldBackFromJobs(jobs) {
  for (const job of Array.isArray(jobs) ? jobs : []) {
    const step = (job.steps ?? []).find((s) => s.name === HELD_BACK_STEP);
    if (step) return { failed: step.conclusion === 'failure', jobId: job.id };
  }
  return null;
}

/** The datasets named by the held-back annotation, if the annotations could be read. */
export function heldBackDatasets(annotations) {
  for (const a of Array.isArray(annotations) ? annotations : []) {
    const m = /held back, not published: (.+?); the collect job's annotations/.exec(a?.message ?? '');
    if (m) return m[1];
  }
  return null;
}
