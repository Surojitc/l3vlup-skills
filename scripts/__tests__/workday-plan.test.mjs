/**
 * Which Workday shards and boards a run asks (lib/workday-plan.mjs).
 *
 *   node scripts/__tests__/workday-plan.test.mjs
 *
 * Pure. The cool-off doubles and is bounded; a cooling shard is not asked at
 * all; a shard that refused within the week is read a third at a time,
 * longest-unconfirmed first, so every board is read within three runs; a
 * shard with no recent refusal is read whole; and the record after a run
 * moves only on what the run saw.
 */
import {
  COOL_OFF, ROTATION, coolOffHours, coolOffUntil, emptyState, normaliseState, planLines, planWorkday, refusedRecently, shardOf, updateState, workdayHost,
} from '../../lib/workday-plan.mjs';

let pass = 0;
let fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  ok ? (pass += 1) : (fail += 1);
};

const H = 3_600_000;
const NOW = new Date('2026-12-07T06:30:00.000Z');
const ago = (hours) => new Date(NOW.getTime() - hours * H).toISOString();
const wd = (firm, shard) => ({ firm, ats: 'workday', host: `${firm.toLowerCase().replace(/\W/g, '')}.${shard}.myworkdayjobs.com`, tenant: 't', site: 's' });
const nine = Array.from({ length: 9 }, (_, i) => wd(`Bank ${i + 1}`, 'wd1'));
const firms = [...nine, wd('FactSet', 'wd108'), wd('Accenture', 'wd103'), { firm: 'Stripe', ats: 'greenhouse', token: 'stripe' }, { firm: 'Mizuho', ats: 'workday', tenant: 'mizuho', shard: 'wd1', site: 'x' }];

// ── addressing ──────────────────────────────────────────────────────────
eq('a row with tenant and shard has the same host fetchWorkday builds', workdayHost({ tenant: 'mizuho', shard: 'wd1' }), 'mizuho.wd1.myworkdayjobs.com');
eq('the shard key is lib/host-throttle\'s', [shardOf('Intel.WD1.myworkdayjobs.com'), shardOf('jobs.example.com'), shardOf(null)], ['wd1.myworkdayjobs.com', 'jobs.example.com', null]);

// ── cool-off: doubles, bounded ──────────────────────────────────────────
eq('cool-off by refused runs in a row: none, 6h, 12h, 24h, then 48h at most',
   [0, 1, 2, 3, 4, 5, 9].map((n) => coolOffHours(n)), [0, 6, 12, 24, 48, 48, 48]);
eq('the bound is the configured maximum', coolOffHours(20) <= COOL_OFF.maxHours, true);
eq('until is the last refusal plus the cool-off', coolOffUntil({ lastRefusedAt: '2026-12-06T12:00:00.000Z', refusedRuns: 2 }), '2026-12-07T00:00:00.000Z');
eq('a shard with no refusal on record has no cool-off', [coolOffUntil({}), coolOffUntil({ lastRefusedAt: ago(1), refusedRuns: 0 }), coolOffUntil(undefined)], [null, null, null]);

// ── no record: every shard read whole, as before ─────────────────────────
{
  const p = planWorkday(firms, emptyState(), NOW);
  eq('with no record nothing is deferred', p.deferred.size, 0);
  eq('...and every Workday shard is read whole; other systems are not the plan\'s', Object.fromEntries(Object.entries(p.shards).map(([k, v]) => [k, v.mode])),
     { 'wd1.myworkdayjobs.com': 'whole', 'wd103.myworkdayjobs.com': 'whole', 'wd108.myworkdayjobs.com': 'whole' });
}

// ── a cooling shard is not asked at all ──────────────────────────────────
{
  const state = { ...emptyState(), shards: { 'wd1.myworkdayjobs.com': { lastRefusedAt: ago(2), refusedRuns: 1 } } };
  const p = planWorkday(firms, state, NOW);
  eq('every board on a shard inside its cool-off is deferred, none on any other', [...p.deferred.keys()].sort(), [...nine.map((f) => f.firm), 'Mizuho'].sort());
  eq('...each with why and until when', p.deferred.get('Bank 1'), { shard: 'wd1.myworkdayjobs.com', deferred: 'cool-off', until: '2026-12-07T10:30:00.000Z' });
  eq('...and the shard says it is cooling', p.shards['wd1.myworkdayjobs.com'].mode, 'cooling');
  eq('the log names it', planLines(p).some((l) => l.startsWith('wd1.myworkdayjobs.com: cooling off')), true);
}

// ── after the cool-off, within the week: a third a run, oldest first ─────
{
  const boards = {};
  // Banks 1-9 and Mizuho confirmed at different times; Bank 9 never.
  nine.slice(0, 8).forEach((f, i) => { boards[f.firm] = { lastReadAt: ago(100 - i * 10) }; });
  boards.Mizuho = { lastReadAt: ago(5) };
  const state = { ...emptyState(), shards: { 'wd1.myworkdayjobs.com': { lastRefusedAt: ago(30), refusedRuns: 2 } }, boards };
  const p = planWorkday(firms, state, NOW);
  const read = [...nine, firms.at(-1)].filter((f) => !p.deferred.has(f.firm)).map((f) => f.firm);
  eq(`a shard that refused within ${ROTATION.recentDays} days reads ceil(10/3) = 4 boards`, read.length, 4);
  eq('...the never-read board first, then the longest unconfirmed', read, ['Bank 1', 'Bank 2', 'Bank 3', 'Bank 9']);
  eq('...the rest deferred by rotation', p.deferred.get('Mizuho'), { shard: 'wd1.myworkdayjobs.com', deferred: 'rotation' });
  eq('...and other shards are untouched', ['FactSet', 'Accenture', 'Stripe'].some((f) => p.deferred.has(f)), false);

  // Three runs, each confirming what it read: every board is read within three.
  let s = state;
  const readOverRuns = new Set();
  for (let run = 0; run < 3; run += 1) {
    const at = new Date(NOW.getTime() + run * 24 * H);
    const plan = planWorkday(firms, s, at);
    const asked = [...nine, firms.at(-1)].filter((f) => !plan.deferred.has(f.firm));
    for (const f of asked) readOverRuns.add(f.firm);
    s = updateState(s, {
      shards: { 'wd1.myworkdayjobs.com': { requests: 20, answered: 20, throttled: 0 } },
      boards: Object.fromEntries(asked.map((f) => [f.firm, { shard: 'wd1.myworkdayjobs.com', status: 'ok' }])),
    }, at);
  }
  eq('in rotation every board on the shard is read within three runs', readOverRuns.size, 10);
  eq('a run that answered resets the refused-runs count', s.shards['wd1.myworkdayjobs.com'].refusedRuns, 0);
}

// ── a week without a refusal: read whole again ──────────────────────────
{
  const state = { ...emptyState(), shards: { 'wd1.myworkdayjobs.com': { lastRefusedAt: ago(8 * 24), refusedRuns: 0 } } };
  eq('a shard with no refusal for a week is read whole', planWorkday(firms, state, NOW).shards['wd1.myworkdayjobs.com'].mode, 'whole');
  eq('refusedRecently is a strict week', [refusedRecently({ lastRefusedAt: ago(7 * 24 - 1) }, NOW), refusedRecently({ lastRefusedAt: ago(7 * 24) }, NOW)], [true, false]);
}

// ── the record after a run ──────────────────────────────────────────────
{
  const start = { ...emptyState(), shards: { 'wd1.myworkdayjobs.com': { lastRefusedAt: ago(30), refusedRuns: 2 } }, boards: { 'Bank 1': { lastReadAt: ago(50) } } };
  const next = updateState(start, {
    shards: {
      'wd1.myworkdayjobs.com': { requests: 6, answered: 5, throttled: 1, challenged: 1 },
      'wd108.myworkdayjobs.com': { requests: 12, answered: 12, throttled: 0 },
      'wd3.myworkdayjobs.com': { requests: 0, throttled: 0 },
      'wd5.myworkdayjobs.com': { requests: 4, answered: 0, throttled: 0 },
    },
    boards: {
      'Bank 1': { shard: 'wd1.myworkdayjobs.com', status: 'failed' },
      'Bank 2': { shard: 'wd1.myworkdayjobs.com', status: 'ok' },
      'Bank 3': { shard: 'wd1.myworkdayjobs.com', status: 'partial', why: 'budget' },
      'Bank 4': { shard: 'wd1.myworkdayjobs.com', status: 'partial', why: 'failures' },
    },
  }, NOW);
  const w1 = next.shards['wd1.myworkdayjobs.com'];
  eq('a refusal adds a refused run and restarts the cool-off, doubled',
     [w1.refusedRuns, w1.lastRefusedAt, w1.coolOffUntil, w1.lastRefusal], [3, NOW.toISOString(), '2026-12-08T06:30:00.000Z', 'challenge']);
  eq('a shard that answered everything has no cool-off', [next.shards['wd108.myworkdayjobs.com'].refusedRuns, next.shards['wd108.myworkdayjobs.com'].coolOffUntil], [0, null]);
  eq('a shard asked nothing this run is not touched', next.shards['wd3.myworkdayjobs.com'], undefined);
  eq('nor is one whose every request timed out: neither answered nor refused', next.shards['wd5.myworkdayjobs.com'], undefined);
  eq('a refused board keeps its last confirmation, so it is first next time', next.boards['Bank 1'].lastReadAt, ago(50));
  eq('a board read in full, or ended by our own budget, is confirmed now',
     [next.boards['Bank 2'].lastReadAt, next.boards['Bank 3'].lastReadAt], [NOW.toISOString(), NOW.toISOString()]);
  eq('a board some of whose searches were refused is not', next.boards['Bank 4'].lastReadAt, undefined);
  eq('the record says when it was written', next.updatedAt, NOW.toISOString());
  eq('the start record is not changed in place', start.shards['wd1.myworkdayjobs.com'].refusedRuns, 2);
}

// ── a record that is not ours ───────────────────────────────────────────
eq('a missing or foreign record reads as empty', [normaliseState(null), normaliseState({ v: 99, shards: { x: {} } })], [emptyState(), emptyState()]);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
