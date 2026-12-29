/**
 * Printed depreciation and amortisation, kept up to date: the rules.
 *
 * WHAT THIS IS FOR
 * ----------------
 * For about 140 companies the tags on a filing do not give the D&A its own
 * statement prints, so l3vlup.com reads a file of printed figures instead
 * (data/printed-d-and-a.auto.json). Each row was read and judged once. A new
 * 10-Q or 10-K makes the row a quarter old, and the site then shows no EBITDA
 * for that company until the row is read again. This module reads the new
 * filing's statement page and decides whether the row may move on by itself.
 *
 * WHEN A ROW IS WRITTEN WITHOUT A PERSON
 * --------------------------------------
 * Only when every one of these is true:
 *   - the row is not one marked `byHand`: its figure was corrected against the
 *     filing, and the lines this module would add up are not the ones it uses;
 *   - each line the row adds up is there again, under the same tag and a
 *     label seen for it before;
 *   - no line about depreciation, amortisation, depletion or accretion is
 *     there that was not there before, other than one that plainly belongs to
 *     debt, leases, contracts or securities;
 *   - the columns are the periods that should follow the ones held;
 *   - the year-before column equals the figure already held for those months,
 *     or one is the other rounded;
 *   - the new figure is between 0.6 and 1.6 times the year before's, and a
 *     full year is not below the nine months inside it.
 * Anything else leaves the row as it was and puts the company on the `blank`
 * list with the reason. The site gives no EBITDA for it, because operating
 * income then runs later than the printed D&A. It is never guessed.
 *
 * Pure: the network is in scripts/sync-printed-d-and-a.mjs.
 */

export const LOW = 0.6;
export const HIGH = 1.6;
/**
 * A company waiting longer than this for a person turns the run red. A dozen
 * or two waiting is ordinary in a reporting season (purchases, restatements),
 * so the number waiting is listed and never alerts.
 */
export const WAIT_DAYS = 14;
export const overdue = (blank, today) => Object.values(blank).filter((b) => days(b.since, today) > WAIT_DAYS);
const ANNUAL = /^(10-K|20-F|40-F)$/;
export const FORMS = /^(10-K|10-Q|20-F|40-F|10-KT|10-QT)$/;
const ABOUT = /deprec|amorti[sz]|deplet|accretion/i;

// A line that is never D&A, whatever else changes: the cost of raising debt, contracts, leases, securities.
const NEVER = /debt|discount|premium|issuance|financing|interest|note|loan|securit|investment|contract|commission|right[- ](of|to)[- ]use|lease|stock|share|warrant/i;
const MAYBE = /intangible|property|equipment|plant|software|and amorti|and deprec|deplet/i;

const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (d, n) => iso(Date.parse(d) + n * DAY);
export const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
/** One figure is the other rounded, to four digits or more: 144,500 beside 144,503. */
export function sameRounded(a, b) {
  const unit = (v) => 10 ** (/0*$/.exec(String(Math.abs(Math.trunc(v))))[0].length);
  const [fine, coarse] = unit(a) <= unit(b) ? [a, b] : [b, a];
  return a === b || (Math.abs(coarse) / unit(coarse) >= 1000 && Math.round(fine / unit(coarse)) * unit(coarse) === coarse);
}
const monthsIn = (start, end) => Math.round((days(start, end) + 1) / 30.44);

const ENTITIES = { amp: '&', nbsp: ' ', lt: '<', gt: '>', quot: '"', apos: "'" };
const plain = (h) => h
  .replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&(\w+);/g, (m, n) => ENTITIES[n] ?? m)
  .replace(/\u00a0/g, ' ').trim();
/** A company's own tag is held as `*_Name`: the SEC's data files give its name and not its prefix. */
const tagKey = (t) => (/^(us-gaap|ifrs-full|\*)_/.test(t) ? t : `*_${t.split('_').slice(1).join('_')}`);
/** Labels are compared without case, spacing or footnote marks. */
export const labelKey = (l) => l.toLowerCase().replace(/\[\d+\]/g, '').replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim();

const dateOf = (t) => {
  const m = /^([A-Z][a-z]{2})\.? (\d{1,2}), (\d{4})$/.exec(t);
  const at = m && ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(m[1]);
  return m && at >= 0 ? `${m[3]}-${String(at + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}` : null;
};

/**
 * One of the SEC's rendered statement pages (R4.htm and the like): its
 * columns, and its rows with their tags. Null when the page is not laid out as
 * expected, which the caller treats as a page that cannot be read.
 */
export function parseStatement(html) {
  const table = /<table class="report"[\s\S]*?<\/table>/.exec(html)?.[0];
  if (!table) return null;
  const trs = table.match(/<tr[\s\S]*?<\/tr>/g) ?? [];
  const title = plain(/<th class="tl"[\s\S]*?<\/th>/.exec(table)?.[0] ?? '');
  const scale = /in Billions/i.test(title) ? 1e9 : /in Millions/i.test(title) ? 1e6 : /in Thousands/i.test(title) ? 1e3 : 1;
  const currency = / - ([A-Z]{3}) \(/.exec(title)?.[1] ?? null;
  const spans = []; let dates = [];
  for (const tr of trs) {
    const ths = [...tr.matchAll(/<th class="th"([^>]*)>([\s\S]*?)<\/th>/g)];
    if (!ths.length) break;
    const texts = ths.map((m) => plain(m[2]).split('\n')[0].trim());
    if (texts.every((t) => /Months Ended$/.test(t))) for (const m of ths) for (let i = 0; i < Number(/colspan="(\d+)"/.exec(m[1])?.[1] ?? 1); i++) spans.push(Number(/^(\d+)/.exec(plain(m[2]))?.[1]));
    else dates = texts.filter((t) => !/^(\[\d+\],?\s*)+$/.test(t)).map(dateOf);
  }
  if (!dates.length || dates.some((d) => !d) || spans.length !== dates.length) return null;
  const rows = [];
  for (const tr of trs) {
    const first = /<td class="pl[^"]*"[\s\S]*?<\/td>/.exec(tr)?.[0];
    if (!first) continue;
    const tag = /defref_([A-Za-z0-9-]+_[A-Za-z0-9]+)/.exec(first)?.[1] ?? '';
    const cells = [...tr.matchAll(/<td class="(nump|num|text)"[^>]*>([\s\S]*?)<\/td>/g)].map((m) => {
      if (m[1] === 'text') return null;
      const t = plain(m[2]); const n = Number(t.replace(/[^0-9.]/g, ''));
      return /\d/.test(t) && Number.isFinite(n) ? (t.includes('(') ? -n : n) * scale : null;
    });
    if (cells.length === dates.length) rows.push({ tag: tagKey(tag), label: plain(first).split('\n')[0].trim(), values: cells });
    else if (cells.length) rows.push({ tag: tagKey(tag), label: plain(first).split('\n')[0].trim(), values: null });
  }
  return { title, scale, currency, columns: dates.map((end, i) => ({ months: spans[i], end })), rows };
}

/** The statement pages of a filing that could hold the row's lines, from its FilingSummary.xml. */
export function statementPages(xml, statement) {
  const want = statement === 'income' ? /operations|income|earnings|profit|loss/i : /cash flow/i;
  const out = [];
  for (const [r] of xml.matchAll(/<Report[ >][\s\S]*?<\/Report>/g)) {
    const pick = (t) => plain(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`).exec(r)?.[1] ?? '');
    const long = pick('LongName'); const file = pick('HtmlFileName');
    if (/ - Statement - /.test(long) && want.test(long) && !/parenthetical|comprehensive (income|loss)$/i.test(long) && /^R\d+\.htm$/.test(file)) out.push(file);
  }
  return out;
}

/** The filings not yet read, oldest first. */
export function unread(rows, row) {
  const held = lastEnd(row);
  return rows.filter((r) => FORMS.test(r.form) && r.period > held).sort((a, b) => (a.period < b.period ? -1 : a.period > b.period ? 1 : 0));
}

export const lastEnd = (row) => row.periods.map((p) => p[1]).sort().at(-1);
const years = (row) => row.periods.filter((p) => monthsIn(p[0], p[1]) >= 11).sort((a, b) => (a[1] < b[1] ? -1 : 1));

/** What the page holds for the row: the sum of its lines in each column, or why it cannot be said. */
function sums(row, page, annual) {
  // Some print one line in their quarters and two in their year (MasterBrand).
  const use = annual ? row.read.annual : row.read.interim;
  const known = new Set([...use.flat(), ...row.read.other].map(([t, l]) => `${t}|${labelKey(l)}`));
  const fresh = page.rows.find((r) => (ABOUT.test(r.tag) || ABOUT.test(r.label)) && r.values?.some((v) => v) && !(NEVER.test(r.label) && !MAYBE.test(r.label)) && !known.has(`${r.tag}|${labelKey(r.label)}`));
  if (fresh) return { why: `a line not seen before: ${fresh.label}` };
  const total = page.columns.map(() => 0);
  // Each printed line is held with every tag and wording it has had.
  for (const line of use) {
    const at = page.rows.filter((r) => line.some(([t, l]) => t === r.tag && labelKey(l) === labelKey(r.label)));
    if (at.length !== 1) return { why: at.length ? `a line printed twice: ${at[0].label}` : `a line is gone: ${line.at(-1)[1]}` };
    if (!at[0].values) return { why: `a line whose columns could not be read: ${at[0].label}` };
    at[0].values.forEach((v, i) => { total[i] = v == null || total[i] == null ? null : total[i] + v; });
  }
  return { total };
}

/**
 * The row after one new filing, or the reason a person has to read it.
 * `filing` is { form, period, filed, accession }.
 */
export function advance(row, page, filing) {
  const no = (why) => ({ ok: false, why });
  if (row.read.byHand) return no('its figure is read by hand from the filing');
  if (!page) return no('its statement page could not be read');
  if (/T$/.test(filing.form)) return no('a transition report: its year end has changed');
  if (page.currency && page.currency !== row.currency) return no(`reported in ${page.currency}, not ${row.currency}`);
  const annual = ANNUAL.test(filing.form);
  const months = annual ? 12 : Math.max(...page.columns.map((c) => c.months));
  const cols = page.columns.map((c, i) => ({ ...c, i })).filter((c) => c.months === months).sort((a, b) => (a.end < b.end ? 1 : -1));
  if (cols.length < 2 || cols[0].end !== filing.period) return no('its columns are not the periods expected');
  const last = years(row).at(-1);
  if (!last) return no('no full year is held');

  const start = addDays(last[1], 1);
  const length = monthsIn(start, filing.period);
  if (length !== months || (annual && Math.abs(days(start, filing.period) - 364) > 8)) return no('its period does not follow the one held');

  const { total, why } = sums(row, page, annual);
  if (why) return no(why);
  const now = total[cols[0].i]; const then = total[cols[1].i];
  if (now == null || then == null) return no('a line has no figure in one of the columns');

  const held = [...row.read.history, ...row.periods.map(([s, e, v]) => [s, e, v])]
    .filter(([s, e]) => Math.abs(days(e, cols[1].end)) <= 3 && monthsIn(s, e) === months).map((p) => p[2]);
  if (!held.length) return no('the same months a year before were never read, so there is nothing to check against');
  if (!held.some((v) => Math.abs(v - then) <= page.scale || sameRounded(v, then))) return no(`the year before is printed as ${then}, and ${held[0]} is held`);
  if (!(then > 0) || now < then * LOW || now > then * HIGH) return no(`${now} against ${then} a year before is outside ${LOW} to ${HIGH} times`);
  if (annual) {
    const inside = [...row.read.history, ...row.periods].filter(([s, e]) => e > last[1] && e < filing.period).map((p) => p[2]);
    if (inside.some((v) => v > now)) return no('the year is below the months inside it');
  }

  const at = [filing.form, filing.filed, filing.accession];
  const base = years(row);
  const periods = annual
    // The new year, and the two before it as they were first read: they were just found equal or are a year older.
    ? [...base.slice(-2), [start, filing.period, now, ...at]]
    : [...base, [last[0], cols[1].end, then, ...at], [start, filing.period, now, ...at]];
  const history = [...row.read.history.filter(([, e]) => days(e, filing.period) < 800 && e !== filing.period), [start, filing.period, now]];
  return { ok: true, row: { ...row, periods, read: { ...row.read, history } } };
}

/** Whether a whole file is fit to publish over the last one: same companies, whole rows, one state each. */
export function problems(next, prev) {
  const out = [];
  if (!next || typeof next.printed !== 'object' || typeof next.withheld !== 'object' || typeof next.blank !== 'object') return ['not a printed D&A file'];
  for (const c of Object.keys(prev?.printed ?? {})) if (!next.printed[c]) out.push(`${c} has gone from the file`);
  for (const [c, r] of Object.entries(next.printed)) {
    if (next.withheld[c]) out.push(`${c} is both printed and withheld`);
    if (!r.periods?.length || (!r.read?.byHand && (!r.read?.annual?.length || !r.read.interim?.length)) || r.periods.some((p) => p.length !== 6 || !(p[0] < p[1]) || !Number.isFinite(p[2]))) out.push(`${c} has a broken row`);
    if (prev?.printed[c] && lastEnd(r) < lastEnd(prev.printed[c])) out.push(`${c} went back in time`);
  }
  for (const c of Object.keys(next.blank)) if (!next.printed[c]) out.push(`${c} is blank but not in the file`);
  return out;
}
