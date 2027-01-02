/**
 * What a run of several feeds may write, given which of them answered.
 *
 * Used by the deal tape (scripts/sync-deals.mjs), the news map
 * (scripts/sync-newsflow.mjs) and the economic calendar
 * (scripts/sync-calendar.mjs). Pure; the suite is
 * scripts/__tests__/feed-outcomes.test.mjs.
 *
 * WHY
 * ---
 * Each of those collectors merges the day's items with the copy already on
 * main, then writes the result under a new `generatedAt`. When every feed
 * failed, the merge was the old copy alone, and it was written under today's
 * stamp: the deal tape would have republished the same eighty announcements
 * every morning for as long as both wires were down, and every freshness
 * check (the publication gate, scripts/data-health.mjs) read it as collected
 * today. A stamp says the collector read its sources; a run that read none
 * writes nothing, exits 1, and lets the stamp age until the horizon says so.
 *
 * The calendar had the opposite loss. It does not merge with the last copy, so
 * a source that failed, or answered with a page it could no longer read (the
 * ECB and BEA pages in December 2026), took its future dates out of the
 * calendar that morning, and the contract's wide band (35%) let it through.
 * A scheduled release is still scheduled when its page will not load, so a
 * source that did not deliver keeps its previously read dates that are still
 * ahead, marked `carried`, and the run names it in `failedFeeds`.
 */

/**
 * @param outcomes [{ source, ok, items }]: one per feed asked this run. `ok`
 *                 false, or ok with no items parsed, is a feed that did not deliver.
 * @returns null when at least one feed delivered, else a sentence for the log.
 */
export function nothingAnswered(outcomes = []) {
  const delivered = outcomes.filter((o) => o.ok && (o.items ?? 0) > 0);
  if (delivered.length) return null;
  return `none of the ${outcomes.length} feed(s) answered with anything readable; the copy on main is left as it was, under its own stamp, so its age shows`;
}

/**
 * The previously published events of every feed that did not deliver this
 * run, still inside [from, to], marked carried. Only events that name their
 * feed can be carried; a copy written before events carried `feed` has none.
 *
 * Two feeds can read one agency (the BLS calendar file and its monthly
 * pages), and may title the same release differently, so an event is not
 * carried onto a date for which a feed that did deliver already gives that
 * agency (`source`) a release: the fresh reading wins, and nothing doubles.
 *
 * @param previous  the calendar file on main ({ events: [...] }) or null
 * @param outcomes  [{ source, ok, items }], `source` matching an event's `feed`
 * @param fresh     this run's events, to leave alone what they already cover
 * @param from, to  ISO dates, the run's window
 */
export function carryUndelivered({ previous, outcomes = [], fresh = [], from, to }) {
  const failed = new Set(outcomes.filter((o) => !o.ok || !(o.items > 0)).map((o) => o.source));
  if (!failed.size) return [];
  const covered = new Set(fresh.map((e) => `${e.date}|${e.source}`));
  return (previous?.events ?? [])
    .filter((e) => e && failed.has(e.feed) && typeof e.date === 'string' && e.date >= from && e.date <= to)
    .filter((e) => !covered.has(`${e.date}|${e.source}`))
    .map((e) => ({ ...e, carried: true }));
}

/**
 * One row per release. A wire re-issues an announcement under a new link (a
 * corrected version, another language edition, a second distribution list)
 * minutes after the first: on 2 January 2027 seven of the deal tape's eighty
 * rows were a second copy of another, each with its own PR Newswire id, so
 * the tape's link-only dedupe kept both. The news map already keyed on the
 * normalised title; this is that key, shared. Keeps the first of each, so
 * sort newest first before calling it to keep the latest issue.
 */
export const releaseKey = (title) => String(title ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 80);
export function dropReissues(items = []) {
  const seen = new Set();
  return items.filter((i) => {
    const key = releaseKey(i.title);
    if (!key || seen.has(key)) return !key;
    seen.add(key);
    return true;
  });
}
