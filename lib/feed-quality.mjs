/**
 * What the published feed says about itself: five measurements the daily
 * health check had no view of, as pure functions.
 *
 * WHY THIS EXISTS
 * lib/board-check-health.mjs asks whether the boards were read, and
 * lib/source-registry.mjs whether each source answered (failing, stale, an
 * unexpected zero). Neither reads the rows. The December 2026 audit (L3vlup
 * docs/reset-programme-2026-12/04-tracker-data-quality.md) found faults that
 * every one of those checks passes:
 *
 *   - a board that answers, and whose count falls for weeks: BNY went from 107
 *     roles to 16 between 19 November and 17 December, `partial (budget)` on
 *     every day. That fall was genuine, checked against the board, but
 *     nothing would have said so had it not been;
 *   - 65 rows from one source all carrying one level, 41 of them wrongly;
 *   - 99 rows whose region was the fallback, not a reading.
 *
 * WHAT IT MEASURES (each returns numbers and a list of findings; none throws)
 *   sourceRowFloor       a board read `ok` or `partial` whose count is far
 *                        below the median of its own recent readings
 *   deadlineHealth       rows published with a closing date already past, and
 *                        the share of rows that carry a closing date at all
 *   duplicateRate        rows that share firm, title and location under
 *                        different ids
 *   classificationDrift  how far today's share of each vertical, level and
 *                        region has moved from a baseline feed, and the share
 *                        left in `Other`
 *   slugStability        a row whose id is in both feeds under a different
 *                        slug, and one slug on two rows
 *
 * Every finding is a warning for a person to read, never a reason to refuse a
 * publication: a missing row or a failed board is never a closure, and a
 * count that fell may be a season ending. scripts/data-health.mjs prints them.
 */

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const share = (n, d) => (d ? n / d : 0);

/**
 * Half the trailing median, on a board whose median is at least 8, and at
 * least 6 rows down. Run over the 80 day files to 22 December 2026 this names
 * between none and eight boards a day: BNY on ten days from 10 December,
 * Accenture on 28 November and 22 December, Intel 3 against 77 on 2 December
 * (Workday's challenge), and in late November a handful of insurers and banks
 * whose programmes were closing (CIBC, Guardian Life, Invesco). Most are a
 * season ending, which is why this is a line for a person and never red; a
 * small board moving from 4 to 1 is left out as noise.
 */
export const ROW_FLOOR = { window: 14, minDays: 5, ratio: 0.5, minMedian: 8, minDrop: 6 };

/**
 * @param checks  board-check day files, any order: [{ date, boards: { firm: { s, n } } }]
 * @returns       { date, flagged: [{ firm, ats, status, n, median, days }] } for the newest day
 */
export function sourceRowFloor(checks, opts = ROW_FLOOR) {
  const days = [...checks].filter((c) => c?.date && c.boards).sort((a, b) => a.date.localeCompare(b.date));
  const latest = days[days.length - 1];
  if (!latest) return { date: null, flagged: [] };
  const flagged = [];
  for (const [firm, b] of Object.entries(latest.boards)) {
    // A failed board has no count: it is the source registry's `failing`, not this.
    if (b.s === 'failed' || !Number.isFinite(b.n)) continue;
    const earlier = days
      .slice(0, -1)
      .map((d) => d.boards[firm])
      .filter((x) => x && x.s !== 'failed' && Number.isFinite(x.n))
      .slice(-opts.window)
      .map((x) => x.n);
    if (earlier.length < opts.minDays) continue;
    const med = median(earlier);
    if (med >= opts.minMedian && b.n < opts.ratio * med && med - b.n >= opts.minDrop) {
      flagged.push({ firm, ats: b.ats ?? null, status: b.s, n: b.n, median: med, days: earlier.length });
    }
  }
  flagged.sort((a, b) => b.median - b.n - (a.median - a.n) || a.firm.localeCompare(b.firm));
  return { date: latest.date, flagged };
}

/**
 * @param rows   the feed's opportunities
 * @param today  YYYY-MM-DD
 * @returns      { total, withDate, withDateShare, past, pastShare, pastRows }
 */
export function deadlineHealth(rows, today) {
  const withDate = rows.filter((r) => /^\d{4}-\d{2}-\d{2}/.test(r.closingDate ?? ''));
  const pastRows = withDate.filter((r) => r.closingDate.slice(0, 10) < today);
  return {
    total: rows.length,
    withDate: withDate.length,
    withDateShare: share(withDate.length, rows.length),
    past: pastRows.length,
    pastShare: share(pastRows.length, rows.length),
    pastRows: pastRows.map((r) => ({ id: r.id, firm: r.firm, closingDate: r.closingDate })),
  };
}

/**
 * Rows that share firm, title and location under different ids. Level is part
 * of the key: an internship and the graduate seat of the same name in the same
 * city are two roles (Jane Street), not one listed twice.
 *
 * @returns { total, groups, extraRows, rate, byFirm: [[firm, extra]], worst: [{ firm, role, location, ids }] }
 */
export function duplicateRate(rows) {
  const by = new Map();
  for (const r of rows) {
    const k = [norm(r.firm), norm(r.role), norm(r.location), r.level ?? ''].join('|');
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  const groups = [...by.values()].filter((g) => g.length > 1);
  const extraRows = groups.reduce((s, g) => s + g.length - 1, 0);
  const firms = new Map();
  for (const g of groups) firms.set(g[0].firm, (firms.get(g[0].firm) ?? 0) + g.length - 1);
  return {
    total: rows.length,
    groups: groups.length,
    extraRows,
    rate: share(extraRows, rows.length),
    byFirm: [...firms.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    worst: groups
      .sort((a, b) => b.length - a.length)
      .slice(0, 10)
      .map((g) => ({ firm: g[0].firm, role: g[0].role, location: g[0].location, ids: g.map((r) => r.id) })),
  };
}

const distribution = (rows, field) => {
  const out = {};
  for (const r of rows) out[r[field] ?? '(none)'] = (out[r[field] ?? '(none)'] ?? 0) + 1;
  return out;
};

/**
 * A shift of `points` percentage points in one value's share of the feed, on a
 * value that holds at least `minRows` rows on one side. Between the feeds of
 * 20 and 22 December 2026 six values moved by 5 points or more, and each was a
 * real event nobody was told about in those terms: 527 early-career Workday
 * rows left on 21 December and Boston Consulting Group arrived, so Experienced
 * went from 33% of the feed to 41% and Consulting from 5% to 10%. A day with
 * no change of rule or source moves nothing this far. `otherShare` is
 * early-career rows only: experienced rows are never `Other`.
 */
export const DRIFT = { points: 5, minRows: 25, otherShare: 0.25 };

/**
 * @param rows      today's opportunities
 * @param baseline  an earlier feed's opportunities (the day before, or a week back)
 * @returns         { otherShare, otherHigh, moved: [{ field, value, before, after, points }] }
 */
export function classificationDrift(rows, baseline = [], opts = DRIFT) {
  const early = rows.filter((r) => r.level !== 'Experienced');
  const otherShare = share(early.filter((r) => r.vertical === 'Other').length, early.length);
  const moved = [];
  if (baseline.length && rows.length) {
    for (const field of ['vertical', 'level', 'region', 'programmeType']) {
      const a = distribution(baseline, field);
      const b = distribution(rows, field);
      for (const value of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const before = a[value] ?? 0;
        const after = b[value] ?? 0;
        if (Math.max(before, after) < opts.minRows) continue;
        const points = 100 * (share(after, rows.length) - share(before, baseline.length));
        if (Math.abs(points) >= opts.points) moved.push({ field, value, before, after, points: Math.round(points * 10) / 10 });
      }
    }
  }
  moved.sort((x, y) => Math.abs(y.points) - Math.abs(x.points));
  return { otherShare, otherHigh: otherShare > opts.otherShare, moved };
}

/**
 * A published tracker slug never changes: it is the row's address.
 *
 * @param rows      today's opportunities
 * @param previous  an earlier feed's opportunities
 * @returns         { compared, moved: [{ id, from, to }], shared: [{ slug, ids }], missing: [id] }
 */
export function slugStability(rows, previous = []) {
  const before = new Map(previous.filter((r) => r.slug).map((r) => [String(r.id), r.slug]));
  const moved = [];
  const missing = [];
  let compared = 0;
  const bySlug = new Map();
  for (const r of rows) {
    if (!r.slug) {
      missing.push(String(r.id));
      continue;
    }
    if (!bySlug.has(r.slug)) bySlug.set(r.slug, []);
    bySlug.get(r.slug).push(String(r.id));
    const was = before.get(String(r.id));
    if (was === undefined) continue;
    compared += 1;
    if (was !== r.slug) moved.push({ id: String(r.id), from: was, to: r.slug });
  }
  const shared = [...bySlug.entries()].filter(([, ids]) => ids.length > 1).map(([slug, ids]) => ({ slug, ids }));
  return { compared, moved, shared, missing };
}

/**
 * Every measurement as the lines a daily report prints.
 *
 * @returns { lines: [string], warnings: [string] }  warnings are for a person; nothing here is a failure
 */
export function feedQualityReport({ rows = [], previous = [], checks = [], today }) {
  const floor = sourceRowFloor(checks);
  const deadlines = deadlineHealth(rows, today);
  const dupes = duplicateRate(rows);
  const drift = classificationDrift(rows, previous);
  const slugs = slugStability(rows, previous);
  const pct = (x) => `${(100 * x).toFixed(1)}%`;
  const lines = [
    `Feed quality: ${rows.length} rows · closing date on ${pct(deadlines.withDateShare)} · ${deadlines.past} past their closing date · ` +
      `${dupes.extraRows} repeated (${pct(dupes.rate)}) · ${pct(drift.otherShare)} of early-career rows in Other · ` +
      `${slugs.moved.length} slug(s) moved of ${slugs.compared} compared`,
  ];
  const warnings = [];
  for (const f of floor.flagged) {
    warnings.push(`feed quality, row-floor: ${f.firm} (${f.ats ?? 'unknown'}, ${f.status}) holds ${f.n} roles against a median of ${f.median} over its last ${f.days} readings`);
  }
  if (deadlines.past) warnings.push(`feed quality, deadline-past: ${deadlines.past} published row(s) are past their closing date (${deadlines.pastRows.slice(0, 5).map((r) => r.id).join(', ')})`);
  if (dupes.rate > 0.03) warnings.push(`feed quality, duplicates: ${dupes.extraRows} rows repeat a firm, title, location and level (${pct(dupes.rate)}); most at ${dupes.byFirm.slice(0, 3).map(([f, n]) => `${f} ${n}`).join(', ')}`);
  if (drift.otherHigh) warnings.push(`feed quality, other-share: ${pct(drift.otherShare)} of early-career rows are in Other`);
  for (const m of drift.moved) warnings.push(`feed quality, drift: ${m.field} "${m.value}" moved ${m.points > 0 ? '+' : ''}${m.points} points of the feed (${m.before} rows to ${m.after})`);
  for (const m of slugs.moved.slice(0, 10)) warnings.push(`feed quality, slug-moved: ${m.id} was /tracker/${m.from} and is now /tracker/${m.to}`);
  for (const s of slugs.shared.slice(0, 10)) warnings.push(`feed quality, slug-shared: /tracker/${s.slug} is on ${s.ids.length} rows (${s.ids.join(', ')})`);
  if (slugs.missing.length) warnings.push(`feed quality, slug-missing: ${slugs.missing.length} row(s) carry no slug`);
  return { lines, warnings, floor, deadlines, dupes, drift, slugs };
}
