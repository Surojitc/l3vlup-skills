/**
 * Reading a rate-limited host: Workday's 429s from 2 December 2026.
 *
 *   node scripts/__tests__/host-throttle.test.mjs
 *
 * Pure: lib/host-throttle.mjs on a fake clock, then through the real keyword
 * walk (paginateWorkday) against an invented board that refuses with 429. It
 * proves the limiter holds a shard to its concurrency and spacing, honours
 * Retry-After for every board on the shard, gives a refusing shard up for the
 * run within a bounded wait, leaves other hosts and other errors alone, and
 * that a board refused for a while is still read in full.
 */
import { GREENHOUSE_THROTTLE, HttpError, POLITE_THROTTLE, WORKDAY_THROTTLE, createHostLimiter, isChallenge, retryAfterMs, serverOf, workdayShard } from '../../lib/host-throttle.mjs';
import { paginateWorkday } from '../sync-ats.mjs';
import { checkVerdict, firmsToCarry, newRequestStats } from '../../lib/board-checks.mjs';

let pass = 0;
let fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  ok ? (pass += 1) : (fail += 1);
};

/**
 * A virtual clock: a sleep is a timer, and whenever nothing else can run the
 * earliest timer fires and time jumps to it. Concurrent sleeps overlap, as
 * they do in real time, and no test waits for real.
 */
function clock() {
  let t = 1_000_000;
  const timers = [];
  let seq = 0;
  const pump = () => setImmediate(() => {
    if (!timers.length) return;
    timers.sort((a, b) => a.at - b.at || a.seq - b.seq);
    const next = timers.shift();
    t = Math.max(t, next.at);
    next.resolve();
    if (timers.length) pump();
  });
  const sleep = (ms) => new Promise((resolve) => {
    timers.push({ at: t + ms, seq: seq++, resolve });
    if (timers.length === 1) pump();
  });
  return { now: () => t, sleep, get t() { return t; } };
}

// ── parsing ──────────────────────────────────────────────────────────────
eq('Retry-After in seconds', retryAfterMs('7'), 7000);
eq('Retry-After as an HTTP date', retryAfterMs('Sun, 06 Dec 2026 11:15:30 GMT', Date.parse('2026-12-06T11:15:00Z')), 30000);
eq('Retry-After absent or unreadable is null, so the backoff applies', [retryAfterMs(null), retryAfterMs(''), retryAfterMs('soon')], [null, null, null]);
eq('a Workday host keys on its shard', [workdayShard('intel.wd1.myworkdayjobs.com'), workdayShard('HL.WD1.myworkdayjobs.com'), workdayShard('jobs.example.com')], ['wd1.myworkdayjobs.com', 'wd1.myworkdayjobs.com', 'jobs.example.com']);

// ── concurrency and spacing ──────────────────────────────────────────────
{
  const c = clock();
  const L = createHostLimiter({ now: c.now, sleep: c.sleep });
  let inFlight = 0;
  let peak = 0;
  const starts = [];
  const job = () => L.run('wd1', async () => {
    inFlight += 1; peak = Math.max(peak, inFlight); starts.push(c.now());
    await c.sleep(10);
    inFlight -= 1;
    return 'ok';
  });
  await Promise.all(Array.from({ length: 8 }, job));
  eq(`never more than ${POLITE_THROTTLE.concurrency} requests in flight to one shard`, peak <= POLITE_THROTTLE.concurrency, true);
  eq(`each start at least ${POLITE_THROTTLE.minIntervalMs}ms after the last`, starts.slice(1).every((s, i) => s - starts[i] >= POLITE_THROTTLE.minIntervalMs), true);
}

// ── a 429 pauses the shard, honours Retry-After, and the request succeeds ──
{
  const c = clock();
  const L = createHostLimiter({ now: c.now, sleep: c.sleep, minIntervalMs: 0 });
  let calls = 0;
  const t0 = c.t;
  const v = await L.run('wd1', async () => { calls += 1; if (calls === 1) throw new HttpError(429, 20000); return 'page'; });
  eq('a refused request is asked again and answers', [v, calls], ['page', 2]);
  eq('...after the Retry-After the host asked for', c.t - t0 >= 20000, true);
  // The pause covers the shard: a board that starts during it waits too.
  const c2 = clock();
  const L2 = createHostLimiter({ now: c2.now, sleep: c2.sleep, minIntervalMs: 0, concurrency: 4 });
  let first = true;
  const order = [];
  await Promise.all([
    L2.run('wd1', async () => { if (first) { first = false; order.push(['A refused', c2.now()]); throw new HttpError(429, 9000); } order.push(['A', c2.now()]); }),
    (async () => { await c2.sleep(1); await L2.run('wd1', async () => order.push(['B', c2.now()])); })(),
  ]);
  const refusedAt = order[0][1];
  eq('another board on the same shard waits out the pause too', order.filter(([w]) => w !== 'A refused').every(([, at]) => at >= refusedAt + 9000), true);
  // Retry-After far in the future is capped, so one answer cannot hold the run.
  const c3 = clock();
  const L3 = createHostLimiter({ now: c3.now, sleep: c3.sleep, minIntervalMs: 0 });
  let n3 = 0;
  const s3 = c3.t;
  await L3.run('wd1', async () => { n3 += 1; if (n3 === 1) throw new HttpError(429, 3_600_000); });
  eq(`a Retry-After of an hour waits at most ${POLITE_THROTTLE.maxWaitMs / 1000}s`, c3.t - s3 <= POLITE_THROTTLE.maxWaitMs + 1, true);
}

// ── a shard that keeps refusing is given up on, within a bounded wait ────
{
  const c = clock();
  const L = createHostLimiter({ now: c.now, sleep: c.sleep });
  let calls = 0;
  const start = c.t;
  const results = [];
  for (let i = 0; i < 20; i += 1) {
    try { await L.run('wd3', async () => { calls += 1; throw new HttpError(429, null); }); results.push('ok'); } catch (e) { results.push(e.circuitOpen ? 'open' : String(e.status)); }
  }
  eq('every read of a refusing shard fails', results.every((r) => r !== 'ok'), true);
  eq(`it is asked at most ${POLITE_THROTTLE.openAfter} times, then not again this run`, calls, POLITE_THROTTLE.openAfter);
  eq('the reads after it gives up fail at once', results.slice(-10).every((r) => r === 'open'), true);
  eq(`and the whole shard costs the run at most ${POLITE_THROTTLE.budgetMs / 60000} minutes`, c.t - start <= POLITE_THROTTLE.budgetMs, true);
  eq('the state says so', L.state('wd3').open, true);
  // Other hosts are their own.
  eq('another shard is still asked', await L.run('wd5', async () => 'fine'), 'fine');
}

// ── other failures are not the limiter's business ────────────────────────
{
  const c = clock();
  const L = createHostLimiter({ now: c.now, sleep: c.sleep });
  let calls = 0;
  let err;
  try { await L.run('wd1', async () => { calls += 1; throw new HttpError(404); }); } catch (e) { err = e; }
  eq('a 404 is thrown unchanged, at once, and not retried here', [err?.message, calls, c.t], ['404', 1, 1_000_000]);
  let t;
  try { await L.run('wd1', async () => { throw new Error('The operation was aborted due to timeout'); }); } catch (e) { t = e.message; }
  eq('a timeout is thrown unchanged to the caller\'s own retry', t, 'The operation was aborted due to timeout');
}

// ── through the real keyword walk: refused for a while, read in full ─────
{
  const c = clock();
  const L = createHostLimiter({ now: c.now, sleep: c.sleep });
  const board = Array.from({ length: 45 }, (_, i) => ({ externalPath: `/job/R-${i}`, title: `Intern ${i}` }));
  let n = 0;
  // The first five requests are refused (Workday on 2 December), then the shard answers.
  const fetchPage = (q, offset, limit) => L.run('wd1', async () => {
    n += 1;
    if (n <= 5) throw new HttpError(429, null);
    return { total: board.length, jobPostings: board.slice(offset, offset + limit) };
  });
  const stats = newRequestStats();
  const seen = await paginateWorkday(fetchPage, { queries: ['intern'], stats, retry: { sleep: c.sleep } });
  eq('a board refused five times in a row is still read in full', seen.size, 45);
  eq('...and its check is ok, so it compares', checkVerdict({ settled: 'fulfilled', stats }).status, 'ok');
}
{
  // A shard that never answers: the walk's searches fail, the error is named, and the board is carried, not closed.
  const c = clock();
  const L = createHostLimiter({ now: c.now, sleep: c.sleep });
  const stats = newRequestStats();
  await paginateWorkday(() => L.run('wd1', async () => { throw new HttpError(429, null); }), { queries: ['spring', 'intern', 'graduate'], stats, retry: { sleep: c.sleep } });
  const verdict = checkVerdict({ settled: 'fulfilled', stats });
  eq('a shard that never answers fails the board', verdict.status, 'failed');
  eq('...and the last error says it was a refusal', /429/.test(stats.lastError ?? ''), true);
  eq('a failed board\'s roles are carried, never closed', firmsToCarry([{ firm: { firm: 'Intel' }, status: 'failed' }]), ['Intel']);
  // Partly answered: some searches refused, the rest read.
  const stats2 = newRequestStats();
  let k = 0;
  const L2 = createHostLimiter({ now: c.now, sleep: c.sleep, openAfter: 100, retries: 0 });
  await paginateWorkday(() => L2.run('wd1', async () => { k += 1; if (k % 2) throw new HttpError(429, null); return { total: 1, jobPostings: [{ externalPath: `/job/${k}` }] }; }), { queries: ['spring', 'intern', 'graduate', 'apprentice'], stats: stats2, retry: { retries: 0, sleep: c.sleep } });
  const v2 = checkVerdict({ settled: 'fulfilled', stats: stats2 });
  eq('a keyword walk some of whose searches were refused is partial', [v2.status, v2.why], ['partial', 'failures']);
  eq('...and its published roles are carried, never read as closed', firmsToCarry([{ firm: { firm: 'Wells Fargo' }, status: v2.status, why: v2.why }]), ['Wells Fargo']);
}

// ── Workday from 6 December 2026: a Cloudflare challenge, not a rate limit ─
{
  // The headers Cloudflare sent on 6 December 2026 to wd1, wd3, wd5 and wd103.
  const challenged = new Headers({ server: 'cloudflare', 'cf-mitigated': 'challenge', 'content-type': 'text/html; charset=UTF-8' });
  const workday = new Headers({ server: 'WebServer', 'content-type': 'application/json' });
  eq('a Cloudflare managed challenge is recognised as one', [isChallenge(challenged), isChallenge(workday), isChallenge({ 'cf-mitigated': 'Challenge' }), isChallenge(null)], [true, false, true, false]);
  eq('and what served it is kept for the log', [serverOf(challenged), serverOf(workday), serverOf(null)], ['cloudflare', 'WebServer', null]);
  eq('the Workday policy asks once and never again in the run', [WORKDAY_THROTTLE.retries, WORKDAY_THROTTLE.openAfter], [0, 1]);
  eq('...and keeps the polite spacing and concurrency', [WORKDAY_THROTTLE.concurrency, WORKDAY_THROTTLE.minIntervalMs], [POLITE_THROTTLE.concurrency, POLITE_THROTTLE.minIntervalMs]);

  const c = clock();
  const L = createHostLimiter({ ...WORKDAY_THROTTLE, now: c.now, sleep: c.sleep });
  let calls = 0;
  const t0 = c.t;
  const outcomes = [];
  // Three answers, then the challenge, then whatever else the run wanted.
  for (let i = 0; i < 12; i += 1) {
    try {
      await L.run('wd1', async () => {
        calls += 1;
        if (calls >= 4) throw new HttpError(429, null, { challenge: true, server: 'cloudflare' });
        return 'page';
      });
      outcomes.push('ok');
    } catch (e) {
      outcomes.push(e.circuitOpen ? 'open' : String(e.status));
    }
  }
  eq('the first refusal ends the shard for the run: one refused request, never a second', [calls, outcomes.slice(3, 5)], [4, ['open', 'open']]);
  eq('...without waiting at all', c.t - t0 <= 3 * WORKDAY_THROTTLE.minIntervalMs + 1, true);
  const st = L.state('wd1');
  eq('the shard\'s record: answered first, refused at request 4, by a cloudflare challenge',
     [st.firstOutcome, st.answered, st.throttled, st.challenged, st.firstRefusalAt, st.server, st.open], ['ok', 3, 1, 1, 4, 'cloudflare', true]);

  // Refused on sight: the evidence for an address-based decision.
  const L2 = createHostLimiter({ ...WORKDAY_THROTTLE, now: c.now, sleep: c.sleep });
  try { await L2.run('wd3', async () => { throw new HttpError(429, null, { challenge: true, server: 'cloudflare' }); }); } catch { /* expected */ }
  eq('a shard refused on its first request says so', [L2.state('wd3').firstOutcome, L2.state('wd3').firstRefusalAt], ['challenge', 1]);
  eq('...and another shard is still asked', await L2.run('wd108', async () => 'fine'), 'fine');

  // Through the keyword walk: the per-page retry does not sit out a pause
  // for a shard that will not be asked again.
  const L3 = createHostLimiter({ ...WORKDAY_THROTTLE, now: c.now, sleep: c.sleep });
  const stats = newRequestStats();
  let asked = 0;
  const t1 = c.t;
  await paginateWorkday(() => L3.run('wd5', async () => { asked += 1; throw new HttpError(429, null, { challenge: true }); }), { queries: ['spring', 'intern', 'graduate'], stats, retry: { sleep: c.sleep } });
  eq('a refusing shard costs a whole keyword walk one request', asked, 1);
  eq('...and no retry pause', c.t - t1, 0);
  eq('...and the board fails, so its roles are carried', checkVerdict({ settled: 'fulfilled', stats }).status, 'failed');
}

// ── Greenhouse: one host, some 680 boards, asked eight at once by the pool ──
{
  const c = clock();
  const L = createHostLimiter({ ...GREENHOUSE_THROTTLE, now: c.now, sleep: c.sleep });
  const t0 = c.t;
  let asked = 0;
  let closedUntil = 0;
  // Answers 580, then refuses for twenty seconds, as on 2 January 2027.
  const boards = Array.from({ length: 680 }, (_, i) => i);
  const got = [];
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (boards.length) {
      const b = boards.shift();
      await L.run('boards-api.greenhouse.io', async () => {
        asked += 1;
        if (asked === 581) closedUntil = c.t + 20000;
        if (c.t < closedUntil) throw new HttpError(429, null);
        return b;
      }).then((v) => got.push(v), () => {});
    }
  }));
  eq('a burst limit late in the run loses no board', got.length, 680);
  eq('...and the whole read stays under three minutes', c.t - t0 < 180000, true);
  eq('...with few requests refused', L.state('boards-api.greenhouse.io').throttled <= 8, true);

  const L2 = createHostLimiter({ ...GREENHOUSE_THROTTLE, now: c.now, sleep: c.sleep });
  let n = 0;
  const t1 = c.t;
  for (let i = 0; i < 5; i += 1) await L2.run('g', async () => { n += 1; throw new HttpError(429, null, { challenge: true }); }).catch(() => {});
  eq('a challenge is not a rate limit: asked once, never again, no wait', [n, c.t - t1], [1, 0]);

  const L3 = createHostLimiter({ ...GREENHOUSE_THROTTLE, now: c.now, sleep: c.sleep });
  let m = 0;
  for (let i = 0; i < 40; i += 1) await L3.run('g', async () => { m += 1; throw new HttpError(429, null); }).catch(() => {});
  eq('a host that keeps refusing is given up on', [L3.state('g').open, m <= GREENHOUSE_THROTTLE.openAfter, L3.state('g').waitedMs <= GREENHOUSE_THROTTLE.budgetMs], [true, true, true]);
  const missing = await L3.run('h', async () => { throw new HttpError(404); }).catch((e) => e.status);
  eq('a board that is gone is still a 404, asked once', [missing, L3.state('h').requests], [404, 1]);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
