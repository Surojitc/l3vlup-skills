/**
 * Keeping roles when a board stops answering.
 *
 * A board can fail for reasons that have nothing to do with the roles on it: a
 * timeout, a 500, a bot gate. When that happens the collector currently drops
 * every role that firm had, and the site loses them the moment the commit
 * lands. The collapse guard does not help — it only catches the whole run
 * collapsing, not one firm vanishing out of ninety.
 *
 * That is not hypothetical. tal.net serves its boards to a residential address
 * and blocks datacentre ranges, so Morgan Stanley, Nomura and BlackRock — 76
 * roles, and Nomura's 24 stated deadlines — collate locally and have never once
 * survived a CI run.
 *
 * A role that answered yesterday is far more likely to still be open than to
 * have closed in the same hour its board started refusing us, so the last known
 * set is carried forward for a bounded window and clearly marked. Stale beats
 * absent, but only if the staleness is visible.
 *
 * The distinction that matters: this applies to a board that FAILED. A board
 * that answered and returned nothing has told us something true, and its roles
 * are dropped exactly as before.
 *
 * A READ THAT STOPPED PART WAY
 * ----------------------------
 * A complete-board read (lib/complete-board.mjs) that ends early, on a page
 * that would not answer after its retries, our derived page cap or a board
 * replaying page one, has read the top of the board and not the rest. The
 * roles it did see are today's observation. The roles it never reached are in
 * the same position as a failed board's: nothing says they closed. So the same
 * carry applies to that board, with one rule a failed board never needed: a
 * role collected this run is never also carried (`collected`). On 28 September
 * one JPMorgan page timing out twice took the board from its whole population
 * to the 31 roles above the failure, and the tracker lost Wealth Management
 * roles it had published that morning.
 *
 * Which reads count is decided in lib/board-checks.mjs (firmsToCarry): a
 * failed board, a complete-board read whose walk ended on `failures`,
 * `budget` or `replay`, or a keyword walk left partial by a failed search
 * (Workday's 429s from 2 December 2026). A read that reached the board's own end twice and
 * still could not be shown complete (`unstable`) is not carried: both passes
 * walked the whole board, the tracker already gets their union, and carrying
 * there would hold every closure on a moving board for up to a week. A
 * complete or agreed read carries nothing, so absence there is closure.
 *
 * VERIFIED AND UNCONFIRMED (December 2026)
 * ----------------------------------------
 * Every published row says which it is, so the site and the Weekly never have
 * to infer it from a tag:
 *
 *   verification    'verified'     seen on the employer's board (or in the
 *                                  employer's own approved listing) this run
 *                   'unconfirmed'  carried: its board was not read in full
 *                                  this run, and nothing says it closed
 *   lastVerifiedAt  when the employer's board last confirmed THIS role, as
 *                   the ISO time of that run. A carried row keeps its own,
 *                   however many runs it is carried through.
 *
 * `lastConfirmedAt` (the day of the same event) and the `Unconfirmed` tag stay
 * for readers that predate these fields.
 *
 * WHEN AN UNCONFIRMED ROLE LEAVES THE OPEN LIST
 * ---------------------------------------------
 * After RETENTION_DAYS without a confirmation, or once its own closing date
 * has passed. It then leaves the feed and the archive keeps it with
 * `verification: 'expired'` and its lastVerifiedAt: unverified, expired, and
 * never recorded as closed, because nobody saw it close. The three values,
 * `verified`, `unconfirmed` and `expired`, are the ones the site's newsletter
 * reads (L3vlup PR #1062); `unconfirmedSince` is the ISO day of the last
 * confirmation on a carried row. From December
 * 2026 a Cloudflare challenge in front of Workday's shared shards can keep a
 * board unread for days (lib/workday-plan.mjs), so the window is two weeks.
 */

/** How long a role may be carried without being re-confirmed. */
export const RETENTION_DAYS = 14;

/** A board that listed this many postings when it was added does not empty in a day. */
export const EMPTY_IS_DOUBTFUL_FROM = 10;

/**
 * True when a board's "nothing open" should be read as a failure.
 *
 * An empty answer is normally true, and closes roles the same day. But a board
 * that listed dozens of postings and now lists none at all, in any function,
 * has more often been moved, renamed or served wrongly than emptied. Its roles
 * are then carried like a failed board's: marked unconfirmed, and gone after
 * RETENTION_DAYS if it stays empty. `postings` counts every posting on the
 * board before any of our filters, so closing one finance seat among two
 * hundred jobs still closes it at once.
 */
export function emptyIsDoubtful(firm, postings) {
  return postings === 0 && (firm?.postingsAtDiscovery ?? 0) >= EMPTY_IS_DOUBTFUL_FROM;
}

/** Stamp a row seen on its board (or the employer's own listing) this run. */
export function markVerified(row, stamp) {
  row.verification = 'verified';
  row.lastVerifiedAt = stamp;
  row.lastConfirmedAt = String(stamp).slice(0, 10);
  delete row.unconfirmedSince;
  delete row.unconfirmedDays;
  if (Array.isArray(row.tags)) row.tags = row.tags.filter((t) => t !== 'Unconfirmed');
  return row;
}

/** Counts for the run's log: verified, unconfirmed, and the unconfirmed by days since verified. */
export function verificationSummary(rows, today) {
  const ages = { '0-2d': 0, '3-6d': 0, '7-13d': 0, '14d+': 0 };
  let verified = 0;
  let unconfirmed = 0;
  for (const r of rows ?? []) {
    if (r?.verification === 'unconfirmed') {
      unconfirmed += 1;
      const d = daysBetween(lastConfirmed(r) ?? today, today);
      ages[d <= 2 ? '0-2d' : d <= 6 ? '3-6d' : d <= 13 ? '7-13d' : '14d+'] += 1;
    } else verified += 1;
  }
  return { verified, unconfirmed, ages };
}

/**
 * The roles that leave because WE stopped reading their board.
 *
 * A registry row with `parked: true` and `paused: "YYYY-MM-DD"` is a board set
 * aside until its employer or its terms allow it, not one with nothing on it.
 * Its roles must not go on being listed as open, since nobody is checking, and
 * must not read as closed, since nobody saw them close. So they leave the open
 * list at once and the archive keeps them as `expired`, the state a board
 * unread for RETENTION_DAYS already ends in: the page stays published and says
 * the role may still be open. A firm that is still read from another board
 * keeps its roles to that board.
 *
 * Only the first run after a pause finds anything here: by the next, the roles
 * are out of the previous feed and the archive already carries the state.
 */
export function pausedRoles(previousRoles, registryRows, fallbackVerifiedAt) {
  const paused = pausedFirms(registryRows);
  return (previousRoles ?? []).filter((r) => r && paused.has(r.firm)).map((r) => {
    const since = lastConfirmed(r);
    return {
      id: r.id, slug: r.slug, firm: r.firm, role: r.role, closingDate: r.closingDate,
      why: `board paused ${paused.get(r.firm)}`,
      lastVerifiedAt: typeof r.lastVerifiedAt === 'string' ? r.lastVerifiedAt : since ? `${since}T00:00:00.000Z` : fallbackVerifiedAt,
    };
  });
}

/**
 * The firms whose every board is set aside, with the date of the pause. The
 * publication gate reads this too, so what it discounts is exactly what the
 * collection took out.
 */
export function pausedFirms(registryRows) {
  const read = new Set((registryRows ?? []).filter((f) => !f.parked).map((f) => f.firm));
  return new Map((registryRows ?? []).filter((f) => f.parked && f.paused && !read.has(f.firm)).map((f) => [f.firm, f.paused]));
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const isIso = (v) => typeof v === 'string' && ISO.test(v);

function daysBetween(from, to) {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return Infinity;
  return Math.round((b - a) / 86400000);
}

/**
 * When was this role last actually seen on a board?
 *
 * Roles collated before this field existed have no value, so the previous
 * file's own timestamp stands in: it is when that data was written, which is
 * the latest the role can have been confirmed.
 */
export function lastConfirmed(role, fallback) {
  if (isIso(role?.lastConfirmedAt)) return role.lastConfirmedAt;
  if (typeof role?.lastConfirmedAt === 'string' && role.lastConfirmedAt.length >= 10) {
    const d = role.lastConfirmedAt.slice(0, 10);
    if (isIso(d)) return d;
  }
  return isIso(fallback) ? fallback : undefined;
}

/**
 * Roles to carry forward from the previous run.
 *
 * @param previousRoles the last published set
 * @param failedFirms   firms whose board threw this run, or whose complete read
 *                      stopped part way — NOT firms that answered with nothing
 * @param today         ISO date of this run
 * @param opts.collected ids collected this run, from any board: never carried
 * @param opts.fallbackVerifiedAt the previous file's generatedAt, for a row
 *                      written before lastVerifiedAt existed
 * @param opts.expired  an array to receive the rows that leave unverified
 */
export function retainRoles(previousRoles, failedFirms, today, opts = {}) {
  const { retentionDays = RETENTION_DAYS, fallbackConfirmedAt, fallbackVerifiedAt } = opts;
  // Optional: rows that would have been carried but have left the open list
  // unverified, with why, for the run's log.
  const expired = Array.isArray(opts.expired) ? opts.expired : null;
  const collected = opts.collected instanceof Set ? opts.collected : new Set((opts.collected ?? []).map(String));
  if (!isIso(today)) return [];
  const failed = failedFirms instanceof Set ? failedFirms : new Set(failedFirms ?? []);
  if (failed.size === 0) return [];

  const out = [];
  for (const role of previousRoles ?? []) {
    if (!role || !failed.has(role.firm)) continue;
    // Seen this morning: today's observation stands, and it is not carried too.
    if (collected.has(String(role.id))) continue;

    const since = lastConfirmed(role, fallbackConfirmedAt);
    if (!since) continue; // no idea how old this is; do not guess
    const age = daysBetween(since, today);
    const verifiedAt = typeof role.lastVerifiedAt === 'string' && role.lastVerifiedAt.slice(0, 10) === since
      ? role.lastVerifiedAt
      : typeof fallbackVerifiedAt === 'string' && fallbackVerifiedAt.slice(0, 10) === since
        ? fallbackVerifiedAt
        // Only the day is known: the start of it, so the row reads as no
        // fresher than it can be (always an ISO 8601 timestamp).
        : `${since}T00:00:00.000Z`;
    if (age > retentionDays) {
      expired?.push({ id: role.id, slug: role.slug, firm: role.firm, role: role.role, closingDate: role.closingDate, why: `unverified for ${age} days`, lastVerifiedAt: verifiedAt });
      continue;
    }

    // A role past its own closing date is not carried however fresh the
    // record is. It leaves unverified: its date passed, nobody saw it close.
    if (isIso(role.closingDate) && role.closingDate < today) {
      expired?.push({ id: role.id, slug: role.slug, firm: role.firm, role: role.role, closingDate: role.closingDate, why: `its closing date ${role.closingDate} has passed`, lastVerifiedAt: verifiedAt });
      continue;
    }

    const tags = Array.isArray(role.tags) ? role.tags.filter((t) => t !== 'Unconfirmed') : [];
    out.push({
      ...role,
      tags: [...tags, 'Unconfirmed'],
      verification: 'unconfirmed',
      lastVerifiedAt: verifiedAt,
      // Read by the site to show how stale the row is. Named for what it means
      // rather than when it happened, so a UI does not have to compute it.
      unconfirmedSince: since,
      unconfirmedDays: age,
      lastConfirmedAt: since,
    });
  }
  return out;
}
