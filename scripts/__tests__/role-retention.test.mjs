/**
 * Carrying roles through a board failure.
 *
 * The case this exists for is real and current: tal.net serves its boards to a
 * residential address and refuses datacentre ranges, so Morgan Stanley, Nomura
 * and BlackRock collate perfectly by hand and have never survived a CI run.
 */
import { RETENTION_DAYS, emptyIsDoubtful, lastConfirmed, markVerified, pausedRoles, retainRoles, verificationSummary } from '../../lib/role-retention.mjs';

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`}`);
  ok ? pass++ : fail++;
};

const TODAY = '2026-09-01';
const role = (o = {}) => ({
  id: 'talnet-nomuracampus-tal-net-1487',
  firm: 'Nomura',
  role: '2027 Global Markets Graduate Internship',
  closingDate: '2026-09-30',
  lastConfirmedAt: '2026-08-31',
  tags: ['Auto-sourced'],
  ...o,
});

// --- the distinction that matters -----------------------------------------
// A board that ANSWERED with nothing has told us something true. Only failures
// are carried.
eq('a failed board has its roles carried',
   retainRoles([role()], ['Nomura'], TODAY).length, 1);
eq('a board that simply is not in the failed list is not carried',
   retainRoles([role()], [], TODAY).length, 0);
eq('another firm failing does not carry this one',
   retainRoles([role()], ['Morgan Stanley'], TODAY).length, 0);
eq('a Set works as well as an array',
   retainRoles([role()], new Set(['Nomura']), TODAY).length, 1);

// --- staleness is visible -------------------------------------------------
{
  const [r] = retainRoles([role()], ['Nomura'], TODAY);
  eq('the row is tagged Unconfirmed', r.tags.includes('Unconfirmed'), true);
  eq('  …without losing its own tags', r.tags.includes('Auto-sourced'), true);
  eq('it records when it was last really seen', r.unconfirmedSince, '2026-08-31');
  eq('and how stale that makes it', r.unconfirmedDays, 1);
  eq('the rest of the role is untouched', r.role, '2027 Global Markets Graduate Internship');
}
{
  // Carrying an already-carried role must not stack the tag every day.
  const once = retainRoles([role()], ['Nomura'], TODAY);
  const twice = retainRoles(once, ['Nomura'], '2026-09-02');
  eq('the Unconfirmed tag is not duplicated',
     twice[0].tags.filter((t) => t === 'Unconfirmed').length, 1);
  eq('  …and staleness keeps counting from the real sighting', twice[0].unconfirmedDays, 2);
}

// --- the window -----------------------------------------------------------
// Two weeks from December 2026 (it was one): a Cloudflare challenge in front
// of Workday's shared shards can keep a board unread for days.
eq('a role confirmed inside the window is kept',
   retainRoles([role({ lastConfirmedAt: '2026-08-26' })], ['Nomura'], TODAY).length, 1);
eq('a role confirmed exactly at the limit is kept (14 days)',
   retainRoles([role({ lastConfirmedAt: '2026-08-18' })], ['Nomura'], TODAY).length, 1);
eq('a role older than the window is dropped (15 days)',
   retainRoles([role({ lastConfirmedAt: '2026-08-17' })], ['Nomura'], TODAY).length, 0);
eq('the window is configurable',
   retainRoles([role({ lastConfirmedAt: '2026-08-17' })], ['Nomura'], TODAY, { retentionDays: 30 }).length, 1);
eq('the default window is two weeks', RETENTION_DAYS, 14);

// --- things not worth carrying --------------------------------------------
eq('a role whose deadline has passed is not carried',
   retainRoles([role({ closingDate: '2026-08-31' })], ['Nomura'], TODAY).length, 0);
eq('a role closing today still is',
   retainRoles([role({ closingDate: TODAY })], ['Nomura'], TODAY).length, 1);
eq('an undated role is fine',
   retainRoles([role({ closingDate: undefined })], ['Nomura'], TODAY).length, 1);

// --- roles written before this field existed ------------------------------
// They carry no lastConfirmedAt, so the previous file's own timestamp stands in.
eq('the previous run date stands in when the role has no stamp',
   retainRoles([role({ lastConfirmedAt: undefined })], ['Nomura'], TODAY,
     { fallbackConfirmedAt: '2026-08-31' }).length, 1);
eq('  …and the window still applies to it',
   retainRoles([role({ lastConfirmedAt: undefined })], ['Nomura'], TODAY,
     { fallbackConfirmedAt: '2026-08-01' }).length, 0);
eq('with no stamp and no fallback, nothing is guessed',
   retainRoles([role({ lastConfirmedAt: undefined })], ['Nomura'], TODAY).length, 0);
eq('a full timestamp is accepted and truncated',
   lastConfirmed({ lastConfirmedAt: '2026-08-31T14:20:26.371Z' }), '2026-08-31');

// --- defensive ------------------------------------------------------------
eq('no previous roles yields nothing', retainRoles([], ['Nomura'], TODAY), []);
eq('undefined previous roles yields nothing', retainRoles(undefined, ['Nomura'], TODAY), []);
eq('a bad run date yields nothing', retainRoles([role()], ['Nomura'], 'today'), []);
eq('a null row is skipped', retainRoles([null, role()], ['Nomura'], TODAY).length, 1);

// --- a read that stopped part way: what was collected is never carried too --
{
  const seen = role({ id: 'oracle-jpm-1', firm: 'JPMorgan Chase' });
  const unseen = role({ id: 'oracle-jpm-2', firm: 'JPMorgan Chase' });
  const got = retainRoles([seen, unseen], ['JPMorgan Chase'], TODAY, { collected: new Set(['oracle-jpm-1']) });
  eq('a role collected this run is not carried as well', got.map((r) => r.id), ['oracle-jpm-2']);
  eq('collected may be an array, and ids compare as strings',
     retainRoles([role({ id: 7, firm: 'X' })], ['X'], TODAY, { collected: ['7'] }).length, 0);
  eq('without collected, a failed board carries exactly as before',
     retainRoles([seen, unseen], ['JPMorgan Chase'], TODAY).length, 2);
}

// --- verified and unconfirmed: each row says which, and when ---------------
{
  const STAMP = '2026-08-31T06:41:02.000Z';
  const seen = markVerified(role({ tags: ['Auto-sourced', 'Unconfirmed'], unconfirmedSince: '2026-08-29', unconfirmedDays: 2 }), STAMP);
  eq('a row seen this run is verified, with the run\'s own time',
     [seen.verification, seen.lastVerifiedAt, seen.lastConfirmedAt], ['verified', STAMP, '2026-08-31']);
  eq('  …and loses every trace of having been carried',
     [seen.tags, seen.unconfirmedSince, seen.unconfirmedDays], [['Auto-sourced'], undefined, undefined]);

  const [carried] = retainRoles([seen], ['Nomura'], TODAY);
  eq('a carried row is unconfirmed and keeps its own lastVerifiedAt',
     [carried.verification, carried.lastVerifiedAt, carried.unconfirmedDays], ['unconfirmed', STAMP, 1]);
  const [again] = retainRoles([carried], ['Nomura'], '2026-09-05');
  eq('  …through every run it is carried, however many',
     [again.verification, again.lastVerifiedAt, again.unconfirmedDays], ['unconfirmed', STAMP, 5]);

  // Rows written before lastVerifiedAt existed: the previous file's
  // generatedAt when it is the same day as the row's last sighting, else the day.
  const legacy = role({ lastConfirmedAt: '2026-08-31' });
  eq('a legacy row takes the previous run\'s time when that run saw it',
     retainRoles([legacy], ['Nomura'], TODAY, { fallbackVerifiedAt: STAMP })[0].lastVerifiedAt, STAMP);
  eq('  …and the start of the day when it was seen earlier than that run (never fresher than it can be)',
     retainRoles([role({ lastConfirmedAt: '2026-08-28' })], ['Nomura'], TODAY, { fallbackVerifiedAt: STAMP })[0].lastVerifiedAt, '2026-08-28T00:00:00.000Z');

  // Leaving the open list: unverified, never closed.
  const expired = [];
  const out = retainRoles(
    [role({ id: 'old', lastConfirmedAt: '2026-08-10', lastVerifiedAt: '2026-08-10T07:00:00.000Z' }),
     role({ id: 'past', closingDate: '2026-08-30' }),
     role({ id: 'fresh' })],
    ['Nomura'], TODAY, { expired },
  );
  eq('an unconfirmed role past the window, or past its own closing date, leaves the open list', out.map((r) => r.id), ['fresh']);
  eq('  …and each is named with why, as unverified, with its lastVerifiedAt',
     expired.map((e) => [e.id, e.why, e.lastVerifiedAt]),  // slug travels too, for the archive's `expired`
     [['old', 'unverified for 22 days', '2026-08-10T07:00:00.000Z'], ['past', 'its closing date 2026-08-30 has passed', '2026-08-31T00:00:00.000Z']]);
  eq('  …and nothing in the record calls it closed', JSON.stringify(expired).includes('closed'), false);

  const v = verificationSummary([seen, carried, again, role({ verification: 'unconfirmed', lastConfirmedAt: '2026-08-20' })], TODAY);
  eq('the run\'s count: verified, unconfirmed and their ages',
     [v.verified, v.unconfirmed, v.ages], [1, 3, { '0-2d': 2, '3-6d': 0, '7-13d': 1, '14d+': 0 }]);
}

{
  // A board that says "nothing open" when it normally lists a great deal.
  const busy = { firm: 'Axle', postingsAtDiscovery: 120 };
  eq('a busy board answering with nothing at all is not believed that day', emptyIsDoubtful(busy, 0), true);
  eq('one posting of any kind is an answer, and closes the rest', emptyIsDoubtful(busy, 1), false);
  eq('a board of two seats may truly be empty', emptyIsDoubtful({ ...busy, postingsAtDiscovery: 2 }, 0), false);
  eq('a board with no recorded size is believed, as before', emptyIsDoubtful({ firm: 'Axle' }, 0), false);
}

// --- a board we paused ------------------------------------------------------
{
  const rows = [{ firm: 'Nomura', parked: true, paused: '2026-09-01' }, { firm: 'Moelis', parked: true }, { firm: 'Citi', parked: true, paused: '2026-09-01' }, { firm: 'Citi' }];
  const out = pausedRoles([role(), role({ id: 'm', firm: 'Moelis' }), role({ id: 'c', firm: 'Citi' }), role({ id: 'l', firm: 'Lazard' })], rows);
  eq('a paused board\'s roles leave unverified; a parked one, a firm still read elsewhere and any other firm do not', out.map((r) => r.firm), ['Nomura']);
  eq('with the day the employer last confirmed them', out[0].lastVerifiedAt, '2026-08-31T00:00:00.000Z');
  eq('and the exact time where we have it', pausedRoles([role({ lastVerifiedAt: '2026-08-31T14:00:00.000Z' })], rows)[0].lastVerifiedAt, '2026-08-31T14:00:00.000Z');
  eq('a paused board is not carried as open', retainRoles([role()], [], TODAY).length, 0);
  eq('nothing previous, nothing paused', pausedRoles(undefined, rows), []);
}

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
