/**
 * The tracker's state in one word, the same in the collection's summary and
 * in Data health.
 *
 *   collection-failure           nothing new reached main: the collection or
 *                                its publication did not finish
 *   stale-feed                   the feed on main is past its horizon
 *   published-degraded-coverage  published and fresh, with fewer boards read
 *                                in full than the healthy baseline
 *   published-healthy            published, fresh, coverage normal
 *
 * Whether a state is red is a separate question: degraded coverage is red the
 * day it starts or worsens and only reported while it persists no worse
 * (lib/board-check-health.mjs, coverageVerdict). build-samples.yml's health
 * job says the same in shell; workflow-permissions holds the two to one
 * vocabulary.
 */
export const TRACKER_STATUSES = Object.freeze(['collection-failure', 'stale-feed', 'published-degraded-coverage', 'published-healthy']);

/**
 * @param collect   the collect job's result ('success', 'failure', ...), or
 *                  undefined when judged from outside a run
 * @param publish   the publish job's result
 * @param feedStale whether the tracker feed is past its horizon
 * @param coverage  'ok' | 'degraded' | 'dropped' (coverageState)
 */
export function trackerStatus({ collect, publish, feedStale = false, coverage = 'ok' } = {}) {
  if (collect !== undefined && collect !== 'success') return 'collection-failure';
  if (publish !== undefined && publish !== 'success' && publish !== 'skipped') return 'collection-failure';
  if (feedStale) return 'stale-feed';
  if (coverage === 'degraded' || coverage === 'dropped') return 'published-degraded-coverage';
  return 'published-healthy';
}
