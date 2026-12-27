// Closing prices from the SEC's fails-to-deliver files, as pure functions.
//
// Every row of those files carries the security's closing price "on the
// previous day" beside the number of shares that failed to settle. The fails
// are irrelevant here. The price is a dated close for almost every US-listed
// stock and ADR, published by the regulator, whose website policy says its
// information "may be copied or further distributed ... without the SEC's
// permission". docs/official-closes.md has the terms, the checks and the limits.
//
// What it is not: complete (a stock with no fails on a day has no row that
// day), current (each half month is posted two to four weeks later), or
// adjusted for splits. So every price keeps its own date, a history stops at
// any move that could be a split, and nothing is interpolated.
//
// What KIND of price it is travels with the file (PRICE_KINDS). These are
// closing prices the SEC reports, for a session that has long ended: not a
// current quote, not a trade we saw, and never a price worked out from
// something else, such as a filing's value divided by its shares.

/** What each price in the file is, in the words a reader may be shown. */
export const PRICE_KINDS = {
  'reported-close': 'The closing price the SEC published for a past session, on a US exchange. Not a current quote.',
  'reported-otc': 'The last price the SEC published for a past session, for a security traded over the counter and not on an exchange. It can rest on few trades. Not a current quote.',
};
/** The files date the settlement, not the close, so the session is worked out from the exchange's calendar. */
export const DATE_BASIS = 'The last New York session before the settlement date the SEC gives.';
/** Venues the SEC's ticker file names that are exchanges. Anything else is over the counter, or unknown and treated as such. */
const EXCHANGES = new Set(['NASDAQ', 'NYSE', 'CBOE']);

export const HISTORY_WEEKS = 105;
/** A day-to-day ratio outside this band is a split, a reorganisation or a bad print; none can be told apart here. */
export const BREAK_RATIO = 1.4;
/**
 * Index funds kept daily, for the S&P 500, Europe, the UK, Japan and the
 * world: a beta needs the market's close on the same day as the stock's.
 */
export const MARKETS = ['SPY', 'VGK', 'EWU', 'EWJ', 'ACWI'];
/**
 * The ticker file lists companies, and a fund that is one series of a trust is
 * not in it: SPY is, the other four are not. All five trade on NYSE Arca.
 */
export const withMarkets = (rows) => [...rows, ...MARKETS.filter((m) => !rows.some((r) => String(r.ticker ?? '').toUpperCase().trim() === m)).map((ticker) => ({ ticker, exchange: 'NYSE' }))];
/** Held files with a fund missing cannot be added to: its past closes are in files already read, so all are read again. */
export const heldWhole = (held) => (held && MARKETS.every((m) => held.markets?.[m]?.length) ? held : null);
const DAY = 86_400_000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const at = (d) => Date.parse(`${d}T00:00:00Z`);

/** Days the New York exchanges closed outside their published calendar. */
const SPECIAL_CLOSURES = new Set(['2018-12-05', '2025-01-09']);

function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const g = Math.floor((8 * b + 13) / 25), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return Date.UTC(y, month - 1, day);
}
const nth = (y, m, dow, n) => { const first = new Date(Date.UTC(y, m, 1)).getUTCDay(); return Date.UTC(y, m, 1 + ((dow - first + 7) % 7) + (n - 1) * 7); };
const lastMonday = (y, m) => { const end = new Date(Date.UTC(y, m + 1, 0)); return end.getTime() - ((end.getUTCDay() + 6) % 7) * DAY; };
/** Saturday holidays move to Friday and Sunday ones to Monday; New Year's Day on a Saturday is not moved. */
const observed = (t, newYear = false) => { const d = new Date(t).getUTCDay(); return d === 6 ? (newYear ? null : t - DAY) : d === 0 ? t + DAY : t; };

/** The New York Stock Exchange's full-day holidays in a year. */
export function exchangeHolidays(y) {
  return new Set([
    observed(Date.UTC(y, 0, 1), true), nth(y, 0, 1, 3), nth(y, 1, 1, 3), easter(y) - 2 * DAY, lastMonday(y, 4),
    observed(Date.UTC(y, 5, 19)), observed(Date.UTC(y, 6, 4)), nth(y, 8, 1, 1), nth(y, 10, 4, 4), observed(Date.UTC(y, 11, 25)),
  ].filter((t) => t !== null).map(iso));
}
export function isSession(d) {
  const dow = new Date(at(d)).getUTCDay();
  return dow !== 0 && dow !== 6 && !SPECIAL_CLOSURES.has(d) && !exchangeHolidays(Number(d.slice(0, 4))).has(d);
}
/**
 * The session a row's price closed: the last one before its settlement date.
 * Settlement also stops for bank holidays on which the exchanges trade, so
 * the row dated 12 November carries the close of the 11th.
 */
export function previousSession(d) {
  let t = at(d) - DAY;
  while (!isSession(iso(t))) t -= DAY;
  return iso(t);
}

/** Monday of a date's week. */
export function weekOf(d) { const t = at(d); return iso(t - ((new Date(t).getUTCDay() + 6) % 7) * DAY); }

/**
 * One file's rows as [symbol, session, price]. The CUSIP column is not read:
 * its numbers are licensed, and nothing here needs them.
 */
export function parseFails(text) {
  const lines = text.split(/\r?\n/);
  if (!/^SETTLEMENT DATE\|CUSIP\|SYMBOL\|QUANTITY \(FAILS\)\|DESCRIPTION\|PRICE/.test(lines[0] ?? '')) throw new Error('unexpected header');
  const session = new Map();
  const out = [];
  for (const line of lines.slice(1)) {
    const f = line.split('|');
    if (f.length < 6 || !/^\d{8}$/.test(f[0])) continue;
    const symbol = f[2].trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(symbol)) continue;
    // A description can hold a bar, so the price is the last field.
    const price = Number(f[f.length - 1].trim());
    if (!(price > 0)) continue;
    const settled = `${f[0].slice(0, 4)}-${f[0].slice(4, 6)}-${f[0].slice(6)}`;
    if (!session.has(settled)) session.set(settled, previousSession(settled));
    out.push([symbol, session.get(settled), price]);
  }
  return out;
}

/** The SEC's ticker-and-exchange file as rows: { ticker, exchange }. */
export function tickerRows(json) {
  const t = json?.fields?.indexOf('ticker') ?? -1;
  const x = json?.fields?.indexOf('exchange') ?? -1;
  if (t < 0 || x < 0 || !Array.isArray(json.data)) throw new Error('the SEC ticker file has changed its columns');
  return json.data.map((r) => ({ ticker: r[t], exchange: r[x] }));
}
/** The symbols listed on an exchange. */
export const onExchange = (rows) => new Set(rows.filter((r) => EXCHANGES.has(String(r.exchange ?? '').toUpperCase())).map((r) => String(r.ticker ?? '').toUpperCase().trim()));

/** The SEC's own spelling of each listed symbol, by its stripped form; a form two symbols share is left out. */
export function listedSymbols(companyTickers) {
  const map = new Map();
  const clash = new Set();
  for (const r of Object.values(companyTickers ?? {})) {
    const t = String(r?.ticker ?? '').toUpperCase().trim();
    if (!t) continue;
    const s = t.replace(/[.\-]/g, '');
    if (map.has(s) && map.get(s) !== t) { if (!/[.\-]/.test(t)) map.set(s, t); else if (/[.\-]/.test(map.get(s))) clash.add(s); } else map.set(s, t);
  }
  for (const s of clash) map.delete(s);
  return map;
}

/**
 * Fold observations into the store, oldest first.
 *
 * A symbol's record is { p, d, w, b, u }: its latest price and session, one
 * price a week as [session, price], the session of its latest break, and
 * whether that latest price is itself an unconfirmed break. A break is a move
 * past BREAK_RATIO since the last observation. The weeks before one are
 * dropped, because an unadjusted price cannot be compared across a split.
 */
export function fold(store, observations) {
  const sorted = [...observations].sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  for (const [symbol, d, p] of sorted) {
    let r = store[symbol];
    if (!r) { store[symbol] = { p, d, w: [[d, p]], b: null, u: false }; continue; }
    if (d <= r.d) continue;
    const ratio = p / r.p;
    if (ratio > BREAK_RATIO || ratio < 1 / BREAK_RATIO) { r.b = d; r.u = true; r.w = []; } else r.u = false;
    const last = r.w[r.w.length - 1];
    if (last && weekOf(last[0]) === weekOf(d)) r.w[r.w.length - 1] = [d, p]; else r.w.push([d, p]);
    r.p = p; r.d = d;
  }
  return store;
}

/** Drop weeks past the window, and symbols not seen inside it. */
export function trim(store, asOf) {
  const from = iso(at(asOf) - HISTORY_WEEKS * 7 * DAY);
  const out = {};
  for (const s of Object.keys(store).sort()) {
    const r = store[s];
    const w = r.w.filter(([d]) => d >= from);
    if (r.d >= from) out[s] = { ...r, w };
  }
  return out;
}

/** The index funds' daily closes, the held ones joined to a run's new rows and cut to the window. */
export function marketCloses(held, observations, asOf) {
  const from = iso(at(asOf) - HISTORY_WEEKS * 7 * DAY);
  return Object.fromEntries(MARKETS.map((m) => {
    const by = new Map(held?.[m] ?? []);
    for (const [s, d, p] of observations) if (s === m) by.set(d, p);
    return [m, [...by].filter(([d]) => d >= from).sort(([a], [b]) => (a < b ? -1 : 1))];
  }));
}

/** The latest file: [price, session, break session or 0, unconfirmed 0/1, over the counter 0/1] a symbol. */
export function latestFile(store, meta, markets = {}, exchange = null) {
  const symbols = Object.fromEntries(Object.entries(store).map(([s, r]) => [s, [r.p, r.d, r.b ?? 0, r.u ? 1 : 0, exchange && !exchange.has(s) ? 1 : 0]]));
  return { ...meta, priceKinds: PRICE_KINDS, dateBasis: DATE_BASIS, columns: ['price', 'date', 'brokenOn', 'unconfirmed', 'otc'], markets, symbols };
}
/** Weekly shards by first letter, dates as positions in the shard's own calendar. */
export function shards(store, meta) {
  const by = {};
  for (const [s, r] of Object.entries(store)) (by[s[0]] ??= {})[s] = r.w;
  return Object.fromEntries(Object.entries(by).map(([letter, rows]) => {
    const calendar = [...new Set(Object.values(rows).flatMap((w) => w.map(([d]) => d)))].sort();
    const ix = new Map(calendar.map((d, i) => [d, i]));
    return [letter, { ...meta, calendar, symbols: Object.fromEntries(Object.entries(rows).map(([s, w]) => [s, w.map(([d, p]) => [ix.get(d), p])])) }];
  }));
}
/** The store the two published files came from, so a run reads only what is new. */
export function restore(latest, shardList) {
  const store = {};
  const weeks = {};
  for (const sh of shardList) for (const [s, w] of Object.entries(sh.symbols)) weeks[s] = w.map(([i, p]) => [sh.calendar[i], p]);
  for (const [s, [p, d, b, u]] of Object.entries(latest?.symbols ?? {})) store[s] = { p, d, w: weeks[s] ?? [[d, p]], b: b || null, u: !!u };
  return store;
}
