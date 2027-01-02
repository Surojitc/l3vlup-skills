/**
 * Reading a rate-limited host politely: a few requests at a time, spaced,
 * Retry-After honoured, and a host that keeps refusing given up on for the run.
 *
 * WHY
 * ---
 * From 2 December 2026 Workday answered HTTP 429 (Too Many Requests) to the
 * collection for most of every run. The boards on its shared shards were hit
 * (on 6 December wd1: 15 failed and 25 partial of 41; wd3: 8 and 13 of 21;
 * wd5: 4 and 18 of 24) while the boards on dedicated shards (wd10, wd12,
 * wd108, wd501) read in full. The code had not changed since 27 November, when
 * the same 100 boards read 96 complete: Workday's limit moved, and the
 * collector read as before, eight boards at once, nine keyword searches each,
 * a page as soon as the last answered, and one retry 1.5 seconds after a
 * refusal. A shard that has just said "too many" was asked again by eight
 * boards in the same second, which is the request pattern a limiter punishes.
 *
 * So every request to a shard goes through one limiter for that shard:
 *
 *   - at most `concurrency` requests in flight, each start `minIntervalMs`
 *     after the previous one;
 *   - a 429 or 503 pauses the WHOLE shard (every board on it), for the
 *     Retry-After the host asked for, or a growing backoff, capped at
 *     `maxWaitMs`; the request is then asked again, up to `retries` times;
 *   - a shard that has refused `openAfter` times in a row, or made the run
 *     wait `budgetMs` in all, is not asked again this run ("circuit open"):
 *     its remaining reads fail at once, so one refusing host cannot hold the
 *     run past its timeout. Those boards are then `failed` or `partial`, and
 *     their published roles are carried forward, never closed
 *     (lib/role-retention.mjs).
 *
 * Any other failure (a timeout, a 404, a 500) is not the limiter's business:
 * it is thrown unchanged to the caller's own retry.
 *
 * Pure apart from the clock and the sleep, both injectable for the tests.
 */

/** Statuses that mean "slow down", not "this request is wrong". */
export const THROTTLE_STATUSES = Object.freeze([429, 503]);

/**
 * A host that rate-limits and means it: wait, ask again, give up after a few.
 * The limiter's default, and what Workday had until 6 December 2026.
 */
export const POLITE_THROTTLE = Object.freeze({
  concurrency: 2,
  minIntervalMs: 350,
  retries: 3,
  backoffMs: Object.freeze([5000, 15000, 30000]),
  maxWaitMs: 60000,
  openAfter: 8,
  budgetMs: 4 * 60 * 1000,
});

/**
 * Workday from 6 December 2026: the first refusal ends the shard for the run.
 *
 * The 429s are not Workday's application rate limit. The shared shards (wd1,
 * wd3, wd5, wd103, and wd501 intermittently) are now fronted by Cloudflare,
 * and the refusal is a Cloudflare managed challenge: `server: cloudflare`,
 * `cf-mitigated: challenge`, an HTML interstitial, no Retry-After. It answers
 * the JSON search and the careers page alike. A challenge is an access
 * decision about the client, so waiting and asking again is not politeness,
 * it is persistence: run 47644813745 waited 210 to 235 seconds on each of
 * four shards and asked 15 to 19 more times for nothing. So no retry, no
 * wait, and nothing more to that shard until the next run, whose cool-off
 * (lib/workday-plan.mjs) decides whether it is asked at all.
 */
export const WORKDAY_THROTTLE = Object.freeze({
  ...POLITE_THROTTLE,
  retries: 0,
  openAfter: 1,
});

/**
 * Greenhouse's public Job Board API: one host, and some 680 boards on it.
 *
 * On 28 December 2026 it answered 429 to the last 118 boards of the run and on
 * 2 January 2027 to the last 100, while 31 December and 1 January
 * were answered: the boards were asked eight at a time with no spacing, and a
 * refusal was final. So the
 * starts are spaced, and a refusal pauses the host for as long as it asks
 * before the board is asked again. 680 starts at this spacing is about 100
 * seconds of a read that takes six minutes. A challenge is not a rate limit,
 * and ends the host for the run as it does Workday's.
 */
export const GREENHOUSE_THROTTLE = Object.freeze({
  ...POLITE_THROTTLE,
  concurrency: 4,
  minIntervalMs: 150,
  backoffMs: Object.freeze([15000, 30000, 60000]),
  openAfter: 12,
  stopOnChallenge: true,
});

/**
 * Whether a refusal is a bot-management challenge rather than a rate limit.
 * Cloudflare marks a challenged response `cf-mitigated: challenge`.
 */
export function isChallenge(headers) {
  const get = (k) => (typeof headers?.get === 'function' ? headers.get(k) : headers?.[k]);
  return String(get('cf-mitigated') ?? '').toLowerCase() === 'challenge';
}

/** What fronted a response, for the log: `cloudflare`, Workday's `WebServer`, or null. */
export function serverOf(headers) {
  const get = (k) => (typeof headers?.get === 'function' ? headers.get(k) : headers?.[k]);
  const v = get('server');
  return v ? String(v).slice(0, 40) : null;
}

/**
 * Retry-After as milliseconds: delta-seconds or an HTTP date. Null when
 * absent or unreadable, so the caller's backoff applies.
 */
export function retryAfterMs(value, now = Date.now()) {
  if (value === null || value === undefined || value === '') return null;
  const s = String(value).trim();
  if (/^\d+$/.test(s)) return Number(s) * 1000;
  const t = Date.parse(s);
  if (Number.isNaN(t)) return null;
  return Math.max(0, t - now);
}

/** The shard a Workday host lives on: `acme.wd1.myworkdayjobs.com` -> `wd1.myworkdayjobs.com`. Any other host is its own key. */
export function workdayShard(host) {
  const h = String(host ?? '').toLowerCase();
  const m = h.match(/^[^.]+\.(wd\d+\.myworkdayjobs\.com)$/);
  return m ? m[1] : h;
}

/** An error that carries the HTTP status and the Retry-After, for a fetch that did not return ok. */
export class HttpError extends Error {
  constructor(status, retryAfter = null, { challenge = false, server = null } = {}) {
    super(String(status));
    this.status = status;
    this.retryAfterMs = retryAfter;
    // A bot-management challenge (isChallenge), and what served it: the
    // evidence for "access decision" against "rate limit" in a run's log.
    this.challenge = challenge;
    this.server = server;
  }
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param opts  POLITE_THROTTLE's fields (the default), plus `now` and `sleep` for tests
 * @returns {{ run(key, fn): Promise<any>, state(key): object }}
 *   `fn` performs one request and throws an HttpError (or anything with a
 *   numeric `status`) when the host answers with a status that is not ok.
 */
export function createHostLimiter(opts = {}) {
  const o = { ...POLITE_THROTTLE, now: () => Date.now(), sleep: defaultSleep, ...opts };
  const hosts = new Map();
  const get = (key) => {
    if (!hosts.has(key)) {
      hosts.set(key, { inFlight: 0, queue: [], lastStart: -Infinity, pausedUntil: 0, refusals: 0, waited: 0, open: false, throttled: 0, requests: 0, answered: 0, challenged: 0, firstOutcome: null, firstRefusalAt: null, firstRefusalAfterMs: null, startedAt: null, server: null });
    }
    return hosts.get(key);
  };

  async function acquire(h) {
    if (h.inFlight >= o.concurrency) await new Promise((r) => h.queue.push(r));
    h.inFlight += 1;
    // Spacing and any pause are honoured by whoever holds the slot.
    for (;;) {
      const now = o.now();
      const at = Math.max(h.lastStart + o.minIntervalMs, h.pausedUntil);
      if (at <= now) break;
      await o.sleep(at - now);
    }
    h.lastStart = o.now();
  }
  function release(h) {
    h.inFlight -= 1;
    const next = h.queue.shift();
    if (next) next();
  }

  const refused = (key, h) => {
    const e = new Error(`${key} is refusing requests (${h.lastStatus ?? 429}); not asked again this run`);
    e.status = h.lastStatus ?? 429;
    e.circuitOpen = true;
    return e;
  };

  async function run(key, fn) {
    const h = get(key);
    for (let attempt = 0; ; attempt += 1) {
      if (h.open) throw refused(key, h);
      await acquire(h);
      let err = null;
      let value;
      try {
        h.requests += 1;
        if (h.startedAt === null) h.startedAt = o.now();
        value = await fn();
      } catch (e) {
        err = e;
      } finally {
        release(h);
      }
      // The first answer a shard gave this run, and when it first refused: the
      // evidence for "refused on sight" (an address-based decision) against
      // "refused after N requests" (a volume-based one).
      if (h.firstOutcome === null) h.firstOutcome = err ? (err.challenge ? 'challenge' : String(err.status ?? 'error')) : 'ok';
      if (!err) {
        h.answered += 1;
        h.refusals = 0;
        return value;
      }
      if (!THROTTLE_STATUSES.includes(err?.status)) throw err;
      if (h.firstRefusalAt === null) {
        h.firstRefusalAt = h.requests;
        h.firstRefusalAfterMs = o.now() - h.startedAt;
      }
      if (err.challenge) h.challenged += 1;
      if (err.server && !h.server) h.server = err.server;
      h.throttled += 1;
      h.refusals += 1;
      h.lastStatus = err.status;
      const backoff = o.backoffMs[Math.min(h.refusals - 1, o.backoffMs.length - 1)];
      const wait = Math.min(o.maxWaitMs, Math.max(backoff, err.retryAfterMs ?? 0));
      if ((o.stopOnChallenge && err.challenge) || h.refusals >= o.openAfter || h.waited + wait > o.budgetMs) {
        h.open = true;
        throw refused(key, h);
      }
      if (attempt >= o.retries) throw err;
      // Pause the whole host, not only this request: every board on it waits.
      const until = o.now() + wait;
      if (until > h.pausedUntil) {
        h.waited += until - Math.max(o.now(), h.pausedUntil);
        h.pausedUntil = until;
      }
    }
  }

  const state = (key) => {
    const h = get(key);
    return {
      requests: h.requests,
      answered: h.answered,
      throttled: h.throttled,
      challenged: h.challenged,
      waitedMs: h.waited,
      open: h.open,
      firstOutcome: h.firstOutcome,
      firstRefusalAt: h.firstRefusalAt,
      firstRefusalAfterMs: h.firstRefusalAfterMs,
      server: h.server,
    };
  };
  const keys = () => [...hosts.keys()];
  return { run, state, keys };
}
