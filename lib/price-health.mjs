/**
 * Are the closes every tool fills in from recent enough, and are there enough
 * of them? Asked of data/official-closes.auto.json from outside the collector.
 *
 * The freshness contract asks when the file was last written. That is not the
 * same question: a run can write today and carry nothing newer than last
 * month, if the SEC's next file is late or its address moved. A reader sees
 * the price's own date, so this counts New York sessions from that.
 *
 * WHAT IS NORMAL. The SEC posts each half month about a fortnight after it
 * ends, so the newest close is between about 10 and 24 sessions old, a little
 * more over a holiday. Past
 * MAX_SESSIONS a file has been missed.
 */
import { isSession, MARKETS } from './official-closes.mjs';

const DAY = 86_400_000;
const at = (d) => Date.parse(`${d}T00:00:00Z`);

/** The newest close may be this many sessions old before a file has been missed. */
export const MAX_SESSIONS = 28;
/** A symbol's own close is recent if it is within this many sessions of the newest one held. */
export const RECENT_SESSIONS = 40;
/** The least share of exchange-listed symbols that must have a recent close. It was 96% on 28 December 2026. */
export const MIN_RECENT = 0.85;

/** Sessions after one date up to and including another. */
export function sessionsBetween(from, to) {
  let n = 0;
  for (let t = at(from) + DAY; t <= at(to); t += DAY) if (isSession(new Date(t).toISOString().slice(0, 10))) n += 1;
  return n;
}

/** @param through  the last day whose session has certainly closed: yesterday, since the check runs in the afternoon */
export function priceHealth(file, through) {
  const problems = [];
  const symbols = file?.symbols && typeof file.symbols === 'object' ? Object.values(file.symbols) : [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(file?.asOf ?? '') || !symbols.length) {
    return { line: 'Closing prices: unreadable', problems: [{ key: 'prices:unreadable', message: 'closing prices: data/official-closes.auto.json is unreadable or empty, so no tool can fill in a price' }] };
  }
  const age = sessionsBetween(file.asOf, through);
  if (age > MAX_SESSIONS) problems.push({ key: 'prices:old', message: `closing prices: the newest is ${file.asOf}, ${age} trading days old (more than ${MAX_SESSIONS} means an SEC file was missed)`, since: `${file.asOf}T21:00:00Z` });

  const col = Object.fromEntries((file.columns ?? []).map((c, i) => [c, i]));
  const listed = symbols.filter((r) => !r[col.otc]);
  const cache = new Map();
  const behind = (d) => { if (!cache.has(d)) cache.set(d, sessionsBetween(d, file.asOf)); return cache.get(d); };
  const recent = listed.filter((r) => behind(r[col.date]) <= RECENT_SESSIONS).length;
  const share = listed.length ? recent / listed.length : 0;
  if (share < MIN_RECENT) problems.push({ key: 'prices:coverage', message: `closing prices: only ${recent} of ${listed.length} exchange-listed symbols (${Math.round(share * 100)}%) have a recent close, below ${MIN_RECENT * 100}%` });

  const missing = MARKETS.filter((m) => {
    const last = file.markets?.[m]?.at(-1)?.[0];
    return !last || behind(last) > RECENT_SESSIONS;
  });
  if (missing.length) problems.push({ key: 'prices:markets', message: `closing prices: no recent close for ${missing.join(', ')}, so a beta against ${missing.length === 1 ? 'it' : 'them'} cannot be worked out` });

  return { line: `Closing prices: newest ${file.asOf}, ${age} trading days old · ${recent} of ${listed.length} exchange-listed symbols (${Math.round(share * 100)}%) recent · ${symbols.length - listed.length} over the counter`, problems };
}
