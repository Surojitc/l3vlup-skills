/**
 * Which Workday shards, and which boards on them, a run asks at all.
 *
 * WHY
 * ---
 * From 2 December 2026 Workday's shared shards (wd1, wd3, wd5, wd103; wd501
 * now and then) answer the collection with HTTP 429. It is not Workday's own
 * rate limit: the shards are fronted by Cloudflare and the answer is a managed
 * challenge (`cf-mitigated: challenge`, an HTML page, no Retry-After). From a
 * GitHub runner the first requests of a run are answered and the challenge
 * comes after some dozens of requests to the shard; from a busier shared
 * address it comes on the first. Either way it is a decision about how much
 * this client asks, and the compliant answer is to ask less, not to ask
 * again sooner or from somewhere else.
 *
 * So the collection keeps a small record across runs (data/workday-shards.json)
 * and three rules follow from it:
 *
 *   1. Within a run, a shard that refuses once is not asked again
 *      (lib/host-throttle.mjs, WORKDAY_THROTTLE).
 *   2. Across runs, a shard that refused is left alone for a cool-off that
 *      doubles with each run it refuses in a row: 6h, 12h, 24h, then 48h at
 *      most. Runs start roughly daily, so in practice a refusing shard is
 *      asked every day or two and costs one or two requests when it refuses.
 *   3. A shard that has refused in the last ROTATION.recentDays days is read a
 *      slice at a time: each run reads the third of its boards that were
 *      confirmed longest ago (never-read first), so the load on the shard per
 *      run is a third, and every board on it is refreshed within three runs
 *      while the shard answers. A shard with no recent refusal is read whole,
 *      every run, as before.
 *
 * A board the plan does not ask is `failed` in the day's checks with
 * `deferred` naming why ("cool-off" or "rotation"), and its published roles
 * are carried forward Unconfirmed with their own lastVerifiedAt, never closed
 * (lib/role-retention.mjs). Nothing here ever decides a role has closed.
 *
 * Pure: the caller passes the record, the registry rows and the clock.
 */

export const STATE_PATH = 'data/workday-shards.json';
export const STATE_VERSION = 1;

export const COOL_OFF = Object.freeze({ baseHours: 6, maxHours: 48 });
export const ROTATION = Object.freeze({ slices: 3, recentDays: 7 });

const HOUR = 3_600_000;

/** The Workday host of a registry row, as fetchWorkday builds it. */
export function workdayHost(f) {
  return f?.host || (f?.tenant && f?.shard ? `${f.tenant}.${f.shard}.myworkdayjobs.com` : null);
}

/** `acme.wd1.myworkdayjobs.com` -> `wd1.myworkdayjobs.com` (lib/host-throttle.mjs's key). */
export function shardOf(host) {
  const h = String(host ?? '').toLowerCase();
  const m = h.match(/^[^.]+\.(wd\d+\.myworkdayjobs\.com)$/);
  return m ? m[1] : h || null;
}

/** An empty record. */
export function emptyState() {
  return { v: STATE_VERSION, updatedAt: null, shards: {}, boards: {} };
}

/** A record read from disk, or an empty one if it is missing or not ours. */
export function normaliseState(raw) {
  if (!raw || typeof raw !== 'object' || raw.v !== STATE_VERSION) return emptyState();
  return {
    v: STATE_VERSION,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    shards: raw.shards && typeof raw.shards === 'object' ? { ...raw.shards } : {},
    boards: raw.boards && typeof raw.boards === 'object' ? { ...raw.boards } : {},
  };
}

/** How long a shard that has refused `refusedRuns` runs in a row is left alone, in hours. */
export function coolOffHours(refusedRuns, opts = COOL_OFF) {
  if (!(refusedRuns > 0)) return 0;
  return Math.min(opts.maxHours, opts.baseHours * 2 ** (refusedRuns - 1));
}

/** When the shard may next be asked, as an ISO time, or null if it may be asked now. */
export function coolOffUntil(entry, opts = COOL_OFF) {
  const t = Date.parse(entry?.lastRefusedAt ?? '');
  if (!Number.isFinite(t) || !(entry?.refusedRuns > 0)) return null;
  return new Date(t + coolOffHours(entry.refusedRuns, opts) * HOUR).toISOString();
}

/** Has the shard refused within `days` of `now`? */
export function refusedRecently(entry, now, days = ROTATION.recentDays) {
  const t = Date.parse(entry?.lastRefusedAt ?? '');
  return Number.isFinite(t) && now.getTime() - t < days * 24 * HOUR;
}

/**
 * The plan for one run.
 *
 * @param firms  registry rows (all of them; non-Workday rows are ignored)
 * @param state  the record (normaliseState)
 * @param now    Date
 * @returns {{
 *   deferred: Map<string, { shard: string, deferred: 'cool-off'|'rotation', until?: string }>,
 *   shards: Record<string, { mode: 'whole'|'rotating'|'cooling', boards: number, read: number, until?: string }>
 * }}
 *   `deferred` is keyed by firm name: the boards this run does not ask.
 */
export function planWorkday(firms, state, now, { coolOff = COOL_OFF, rotation = ROTATION } = {}) {
  const byShard = new Map();
  for (const f of firms ?? []) {
    if (f?.ats !== 'workday') continue;
    const shard = shardOf(workdayHost(f));
    if (!shard) continue;
    if (!byShard.has(shard)) byShard.set(shard, []);
    byShard.get(shard).push(f);
  }
  const deferred = new Map();
  const shards = {};
  for (const [shard, list] of [...byShard.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const entry = state?.shards?.[shard];
    const until = coolOffUntil(entry, coolOff);
    if (until && Date.parse(until) > now.getTime()) {
      for (const f of list) deferred.set(f.firm, { shard, deferred: 'cool-off', until });
      shards[shard] = { mode: 'cooling', boards: list.length, read: 0, until };
      continue;
    }
    if (!refusedRecently(entry, now, rotation.recentDays)) {
      shards[shard] = { mode: 'whole', boards: list.length, read: list.length };
      continue;
    }
    // Oldest confirmation first; a board never confirmed is oldest of all.
    // Name breaks ties, so the slice is the same for the same record.
    const ordered = [...list].sort((a, b) => {
      const ta = state?.boards?.[a.firm]?.lastReadAt ?? '';
      const tb = state?.boards?.[b.firm]?.lastReadAt ?? '';
      return ta.localeCompare(tb) || a.firm.localeCompare(b.firm);
    });
    const take = Math.max(1, Math.ceil(list.length / rotation.slices));
    for (const f of ordered.slice(take)) deferred.set(f.firm, { shard, deferred: 'rotation' });
    shards[shard] = { mode: 'rotating', boards: list.length, read: take };
  }
  return { deferred, shards };
}

/**
 * The record after a run.
 *
 * @param state     the record the run started from
 * @param outcomes  { shards: { [shard]: { requests, throttled, challenged } },
 *                    boards: { [firm]: { shard, status, why } } } for the boards asked
 * @param now       Date
 */
export function updateState(state, outcomes, now) {
  const next = normaliseState(state);
  const at = now.toISOString();
  for (const [shard, o] of Object.entries(outcomes?.shards ?? {})) {
    if (!(o?.requests > 0)) continue;
    const prev = next.shards[shard] ?? {};
    if (o.throttled > 0) {
      next.shards[shard] = {
        ...prev,
        lastRefusedAt: at,
        refusedRuns: (prev.refusedRuns ?? 0) + 1,
        lastRefusal: o.challenged > 0 ? 'challenge' : String(o.status ?? 429),
        lastRequests: o.requests,
        lastAnswered: o.answered ?? null,
      };
    } else if ((o.answered ?? o.requests) > 0) {
      next.shards[shard] = { ...prev, lastAnsweredAt: at, refusedRuns: 0, lastRequests: o.requests, lastAnswered: o.answered ?? o.requests };
    } else {
      // Asked, never refused, never answered (timeouts, a network fault):
      // nothing learnt about the shard's welcome either way.
      continue;
    }
    next.shards[shard].coolOffUntil = coolOffUntil(next.shards[shard]);
  }
  // A board is confirmed when its listing read answered in full: `ok`, or
  // `partial` only because our own budget or ceiling ended it. A refused
  // read keeps its old stamp, so it is first in the next run's slice.
  for (const [firm, b] of Object.entries(outcomes?.boards ?? {})) {
    const confirmed = b.status === 'ok' || (b.status === 'partial' && (b.why === 'budget' || b.why === 'ceiling'));
    const prev = next.boards[firm] ?? {};
    next.boards[firm] = { ...prev, shard: b.shard, ...(confirmed ? { lastReadAt: at } : { lastIncompleteAt: at }) };
  }
  next.updatedAt = at;
  next.shards = Object.fromEntries(Object.entries(next.shards).sort(([a], [b]) => a.localeCompare(b)));
  next.boards = Object.fromEntries(Object.entries(next.boards).sort(([a], [b]) => a.localeCompare(b)));
  return next;
}

/** One line per shard for the run's log. */
export function planLines(plan) {
  return Object.entries(plan.shards).map(([shard, p]) =>
    p.mode === 'cooling'
      ? `${shard}: cooling off after refusals until ${p.until}; ${p.boards} board(s) not asked, roles carried`
      : p.mode === 'rotating'
        ? `${shard}: refused within ${ROTATION.recentDays} days; reading ${p.read} of ${p.boards} board(s), longest unconfirmed first`
        : `${shard}: reading all ${p.boards} board(s)`
  );
}
