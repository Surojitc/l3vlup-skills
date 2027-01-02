#!/usr/bin/env node
// Economic calendar sync — forward-looking release schedules from the agencies
// themselves. ICS where they publish one (BLS, BEA, Eurostat), RSS where they
// don't (ONS), and a narrow HTML date parse for the two that publish no feed at
// all (FOMC, Bank of England MPC). No aggregators, no keys, no paid feeds.
//
// Runs in GitHub Actions (open internet); /macro/calendar renders from the
// committed JSON. One failing source never wipes the others.

import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { carryUndelivered, nothingAnswered } from '../lib/feed-outcomes.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const UA = { 'User-Agent': 'L3VLUP-calendar/1.0 (educational; contact: suro@l3vlup.com)' };
const HORIZON_DAYS = 120;

const today = new Date().toISOString().slice(0, 10);
const horizon = new Date(Date.now() + HORIZON_DAYS * 86400000).toISOString().slice(0, 10);

async function fetchText(url) {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

// Releases that actually move a screen. Everything else is context.
const HIGH_IMPACT =
  /consumer price index|employment situation|nonfarm|payroll|gross domestic product|\bgdp\b|personal income and outlays|\bpce\b|retail sales|producer price|fomc|federal open market|monetary policy|interest rate|bank rate|inflation|unemployment|labour market|labor market/i;

const importanceOf = (title) => (HIGH_IMPACT.test(title) ? 'high' : 'medium');

// --- ICS ---------------------------------------------------------------------

/** Minimal iCalendar parse: unfold continuation lines, then read VEVENTs. */
function parseIcs(ics) {
  const unfolded = ics.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
  const events = [];
  for (const block of unfolded.split('BEGIN:VEVENT').slice(1)) {
    const body = block.split('END:VEVENT')[0];
    const get = (key) => {
      const m = new RegExp(`^${key}[^:\\r\\n]*:(.*)$`, 'm').exec(body);
      return m ? m[1].trim() : null;
    };
    const summary = get('SUMMARY');
    const dtstart = get('DTSTART');
    if (!summary || !dtstart) continue;
    // DTSTART is either YYYYMMDD or YYYYMMDDTHHMMSS(Z)
    const dm = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2}))?/.exec(dtstart);
    if (!dm) continue;
    events.push({
      date: `${dm[1]}-${dm[2]}-${dm[3]}`,
      time: dm[4] ? `${dm[4]}:${dm[5]}` : null,
      title: summary.replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\s+/g, ' ').trim(),
    });
  }
  return events;
}

async function icsSource({ url, country, source, link, tz }) {
  const events = parseIcs(await fetchText(url));
  return events.map((e) => ({
    date: e.date,
    time: e.time,
    tz: e.time ? tz : null,
    country,
    title: e.title,
    source,
    url: link,
    importance: importanceOf(e.title),
  }));
}

// --- RSS ---------------------------------------------------------------------

const stripTags = (s) =>
  s
    .replace(/<!\[CDATA\[(.*?)\]\]>/gs, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

const ONS_RELEASES = [
  'Consumer price inflation',
  'Labour market overview',
  'GDP monthly estimate',
  'Retail sales',
  'Producer price inflation',
  'Average weekly earnings',
];

async function onsCalendar() {
  // The generic upcoming feed is dominated by niche statistical outputs, so ask
  // the release calendar for the releases a markets audience actually watches.
  const out = [];
  for (const q of ONS_RELEASES) {
    let xml;
    try {
      xml = await fetchText(
        `https://www.ons.gov.uk/releasecalendar?rss&release-type=type-upcoming&query=${encodeURIComponent(q)}`
      );
    } catch (err) {
      console.log(`    ONS "${q}": ${err.message}`);
      continue;
    }
    for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
      const block = m[1];
      const pick = (tag) => {
        const mm = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(block);
        return mm ? stripTags(mm[1]) : null;
      };
      const title = pick('title');
      const pubDate = pick('pubDate');
      const link = pick('link');
      if (!title || !pubDate) continue;
      const d = new Date(pubDate);
      if (Number.isNaN(d.getTime())) continue;
      out.push({
        date: d.toISOString().slice(0, 10),
        time: '07:00',
        tz: 'GMT',
        country: 'UK',
        title,
        source: 'Office for National Statistics',
        url: link ?? 'https://www.ons.gov.uk/releasecalendar',
        importance: importanceOf(title),
      });
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return out;
}

// --- HTML (no feed published) ------------------------------------------------

const MONTHS = {
  january: '01', february: '02', march: '03', april: '04', may: '05', june: '06',
  july: '07', august: '08', september: '09', october: '10', november: '11', december: '12',
};

async function fomcDates() {
  // The Fed publishes no ICS/JSON for the FOMC calendar, so read the schedule
  // page it does publish. Meetings render as a month label plus a day range.
  const html = await fetchText('https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm');
  const out = [];
  const yearRe = /(20\d\d)\s+FOMC\s+Meetings/gi;
  const years = Array.from(html.matchAll(yearRe), (m) => ({ year: m[1], at: m.index ?? 0 }));
  const monthRe = /fomc-meeting__month[^>]*>\s*(?:<[^>]+>\s*)*([A-Za-z]+)/g;
  const dateRe = /fomc-meeting__date[^>]*>\s*(?:<[^>]+>\s*)*([\d\-–*\s]+)/g;
  const months = Array.from(html.matchAll(monthRe), (m) => ({ v: m[1], at: m.index ?? 0 }));
  const dates = Array.from(html.matchAll(dateRe), (m) => ({ v: m[1], at: m.index ?? 0 }));
  for (let i = 0; i < Math.min(months.length, dates.length); i++) {
    const monthName = months[i].v.toLowerCase().split('/')[0];
    const mm = MONTHS[monthName];
    if (!mm) continue;
    // Last day of the range is decision day (statement + press conference).
    const days = dates[i].v.match(/\d{1,2}/g);
    if (!days) continue;
    const dd = days[days.length - 1].padStart(2, '0');
    const year = years.filter((y) => y.at < months[i].at).pop()?.year
      ?? String(new Date().getUTCFullYear());
    out.push({
      date: `${year}-${mm}-${dd}`,
      time: '14:00',
      tz: 'ET',
      country: 'US',
      title: 'FOMC rate decision and statement',
      source: 'Federal Reserve',
      url: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm',
      importance: 'high',
    });
  }
  return out;
}

async function boeMpcDates() {
  // Likewise no feed: the BoE publishes MPC announcement dates as a page of
  // "Thursday 5 February 2026" strings, a year or two ahead.
  const html = await fetchText('https://www.bankofengland.co.uk/monetary-policy/upcoming-mpc-dates');
  return datesIn(html).map((date) => ({
    date,
    time: '12:00',
    tz: 'GMT',
    country: 'UK',
    title: 'Bank of England Bank Rate announcement (MPC)',
    source: 'Bank of England',
    url: 'https://www.bankofengland.co.uk/monetary-policy/upcoming-mpc-dates',
    importance: 'high',
  }));
}

/** Every "5 February 2026" / "February 5, 2026" date in a page, as ISO strings. */
function datesIn(html) {
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const M = '(January|February|March|April|May|June|July|August|September|October|November|December)';
  const out = [];
  for (const m of text.matchAll(new RegExp(`(\\d{1,2})\\s+${M}\\s+(20\\d\\d)`, 'gi'))) {
    out.push({ date: `${m[3]}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, '0')}`, at: m.index ?? 0, len: m[0].length });
  }
  for (const m of text.matchAll(new RegExp(`${M}\\s+(\\d{1,2}),\\s*(20\\d\\d)`, 'gi'))) {
    out.push({ date: `${m[3]}-${MONTHS[m[1].toLowerCase()]}-${m[2].padStart(2, '0')}`, at: m.index ?? 0, len: m[0].length });
  }
  return out.map((o) => o.date);
}

/** Dates plus the surrounding text, for pages that list dates against release names. */
function datedEntriesIn(html, window = 110) {
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const M = '(January|February|March|April|May|June|July|August|September|October|November|December)';
  const out = [];
  for (const m of text.matchAll(new RegExp(`${M}\\s+(\\d{1,2}),\\s*(20\\d\\d)`, 'gi'))) {
    const at = (m.index ?? 0) + m[0].length;
    out.push({
      date: `${m[3]}-${MONTHS[m[1].toLowerCase()]}-${m[2].padStart(2, '0')}`,
      after: text.slice(at, at + window).trim(),
      near: text.slice(Math.max(0, (m.index ?? 0) - window), at + window).trim(),
    });
  }
  for (const m of text.matchAll(new RegExp(`(\\d{1,2})\\s+${M}\\s+(20\\d\\d)`, 'gi'))) {
    const at = (m.index ?? 0) + m[0].length;
    out.push({
      date: `${m[3]}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, '0')}`,
      after: text.slice(at, at + window).trim(),
      near: text.slice(Math.max(0, (m.index ?? 0) - window), at + window).trim(),
    });
  }
  return out;
}

// BEA publishes an ICS link that returns no VEVENTs, so read the schedule page
// it renders for humans and keep the headline national-accounts releases.
// Since December 2026 the page is a table: a "Year 2026" header cell, then one
// row per release with "December 23" and "8:30 AM" in the first cell and the
// release's own name in the last. The dates carry no year of their own, so the
// year comes from the header above them. The older free-text layout is still
// read as a fallback, so a revert does not silently empty the source again.
const BEA_RELEASES = [
  'Gross Domestic Product',
  'GDP',
  'Personal Income and Outlays',
  'International Trade in Goods and Services',
  'Corporate Profits',
  'Personal Income by State',
  'International Transactions',
];

const beaTime = (s) => {
  const t = /(\d{1,2}):(\d{2})\s*(a\.?m\.?|p\.?m\.?)/i.exec(s ?? '');
  if (!t) return null;
  let h = Number(t[1]) % 12;
  if (/p/i.test(t[3])) h += 12;
  return `${String(h).padStart(2, '0')}:${t[2]}`;
};

/** The table layout: rows under a "Year NNNN" header. Exported for the test. */
export function parseBeaTable(html) {
  const out = [];
  const M = '(January|February|March|April|May|June|July|August|September|October|November|December)';
  // Walk the page in order so each row takes the nearest "Year NNNN" above it.
  const tokens = html.matchAll(/Year\s+(20\d\d)|<tr[^>]*>([\s\S]*?)<\/tr>/gi);
  let year = null;
  for (const m of tokens) {
    if (m[1]) { year = m[1]; continue; }
    const row = m[2];
    const header = /Year\s+(20\d\d)/i.exec(row);
    if (header) { year = header[1]; continue; }
    if (!year) continue;
    const dm = new RegExp(`release-date[^>]*>\\s*${M}\\s+(\\d{1,2})`, 'i').exec(row);
    if (!dm) continue;
    const titleM = /release-title[^>]*>([\s\S]*?)<\/td>/i.exec(row);
    const title = stripTags(titleM ? titleM[1] : '');
    if (!title || !BEA_RELEASES.some((r) => new RegExp(`\\b${r}\\b`, 'i').test(title))) continue;
    const time = beaTime(stripTags(row));
    out.push({
      date: `${year}-${MONTHS[dm[1].toLowerCase()]}-${dm[2].padStart(2, '0')}`,
      time,
      tz: time ? 'ET' : null,
      country: 'US',
      title,
      source: 'Bureau of Economic Analysis',
      url: 'https://www.bea.gov/news/schedule',
      importance: 'high',
    });
  }
  return out;
}

async function beaSchedule() {
  const html = await fetchText('https://www.bea.gov/news/schedule');
  const table = parseBeaTable(html);
  if (table.length) return table;
  const out = [];
  for (const e of datedEntriesIn(html, 140)) {
    const hit = BEA_RELEASES.find((r) => e.near.toLowerCase().includes(r.toLowerCase()));
    if (!hit) continue;
    const time = beaTime(e.after);
    out.push({
      date: e.date,
      time,
      tz: time ? 'ET' : null,
      country: 'US',
      title: hit,
      source: 'Bureau of Economic Analysis',
      url: 'https://www.bea.gov/news/schedule',
      importance: 'high',
    });
  }
  return out;
}

// The BLS calendar file stops at the end of the year it was published for, so
// from December on it holds almost nothing inside the window and the calendar
// fell below its floor (20 December 2026: one BLS release in 120 days). The
// monthly schedule pages for the coming year are published well before the
// file is, so read those for every month the window reaches. Each day is a
// cell with id "dMMDD"; each release inside it is a bold title, the reference
// period and a time.
export function parseBlsMonth(html, year) {
  const out = [];
  for (const cell of html.matchAll(/<td[^>]*id="d(\d{2})(\d{2})"[^>]*>([\s\S]*?)<\/td>/gi)) {
    const [, mm, dd, body] = cell;
    if (/class="[^"]*(holiday|other-month)/i.test(cell[0])) continue;
    for (const p of body.matchAll(/<p>\s*<strong>([\s\S]*?)<\/strong>([\s\S]*?)<\/p>/gi)) {
      const title = stripTags(p[1]);
      const rest = stripTags(p[2].replace(/<br\s*\/?>/gi, ' '));
      const t = /(\d{1,2}):(\d{2})\s*(AM|PM)/i.exec(rest);
      let time = null;
      if (t) {
        let h = Number(t[1]) % 12;
        if (/p/i.test(t[3])) h += 12;
        time = `${String(h).padStart(2, '0')}:${t[2]}`;
      }
      out.push({ date: `${year}-${mm}-${dd}`, time, title });
    }
  }
  return out;
}

async function blsMonthPages() {
  const out = [];
  const start = new Date(`${today}T00:00:00Z`);
  const end = new Date(`${horizon}T00:00:00Z`);
  const months = [];
  for (let d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1)); d <= end; d.setUTCMonth(d.getUTCMonth() + 1)) {
    months.push([d.getUTCFullYear(), String(d.getUTCMonth() + 1).padStart(2, '0')]);
  }
  let read = 0;
  for (const [y, m] of months) {
    try {
      const html = await fetchText(`https://www.bls.gov/schedule/${y}/${m}_sched.htm`);
      read += 1;
      for (const e of parseBlsMonth(html, y)) {
        out.push({
          ...e,
          tz: e.time ? 'ET' : null,
          country: 'US',
          source: 'Bureau of Labor Statistics',
          url: `https://www.bls.gov/schedule/${y}/${m}_sched.htm`,
          importance: importanceOf(e.title),
        });
      }
    } catch {
      // A month not yet published is not an error; the ICS may still cover it.
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  if (read === 0) throw new Error('no monthly schedule page answered');
  return out;
}

// The ECB publishes no structured feed for Governing Council dates either.
// Since late 2026 the page writes dates as 04/02/2027 (day first) beside
// "monetary policy meeting in Frankfurt (Day 2), followed by press conference".
// The decision is announced on the last day of a meeting, so a Day 1 line is
// skipped where the page marks days; a page with no day marks keeps every
// monetary policy meeting, as it always did. Non-monetary meetings are never
// kept: nothing is decided on rates.
export function parseEcb(html) {
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const out = [];
  const entries = [];
  for (const m of text.matchAll(/\b(\d{2})\/(\d{2})\/(20\d\d)\b/g)) {
    const at = (m.index ?? 0) + m[0].length;
    entries.push({ date: `${m[3]}-${m[2]}-${m[1]}`, after: text.slice(at, at + 140) });
  }
  if (!entries.length) {
    for (const e of datedEntriesIn(html, 90)) entries.push({ date: e.date, after: e.near });
  }
  for (const e of entries) {
    // Only the text up to the next date belongs to this entry.
    const own = e.after.split(/\b\d{2}\/\d{2}\/20\d\d\b/)[0];
    if (!/monetary policy meeting/i.test(own) || /non-monetary/i.test(own)) continue;
    if (/\(Day 1\)/i.test(own)) continue;
    out.push({
      date: e.date,
      time: '14:15',
      tz: 'CET',
      country: 'Eurozone',
      title: 'ECB Governing Council monetary policy decision',
      source: 'European Central Bank',
      url: 'https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html',
      importance: 'high',
    });
  }
  return out;
}

async function ecbGoverningCouncil() {
  return parseEcb(await fetchText('https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html'));
}

// --- Sources -----------------------------------------------------------------

const SOURCES = [
  {
    name: 'BLS release schedule (ICS)',
    fetch: () =>
      icsSource({
        url: 'https://www.bls.gov/schedule/news_release/bls.ics',
        country: 'US',
        source: 'Bureau of Labor Statistics',
        link: 'https://www.bls.gov/schedule/news_release/',
        tz: 'ET',
      }),
  },
  { name: 'BLS monthly schedule pages (HTML)', fetch: blsMonthPages },
  { name: 'BEA release schedule (HTML)', fetch: beaSchedule },
  { name: 'FOMC meeting dates (HTML)', fetch: fomcDates },
  { name: 'ECB Governing Council dates (HTML)', fetch: ecbGoverningCouncil },
  { name: 'ONS release calendar (RSS)', fetch: onsCalendar },
  { name: 'Bank of England MPC dates (HTML)', fetch: boeMpcDates },
];

// --- Run ---------------------------------------------------------------------

// Run only when invoked as a script, so the test can import the parsers.
const invoked = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invoked) {
  let events = [];
  const outcomes = [];
  for (const s of SOURCES) {
    process.stdout.write(`Fetching ${s.name}… `);
    try {
      const got = await s.fetch();
      const inWindow = got.filter((e) => e.date >= today && e.date <= horizon);
      console.log(`${got.length} parsed, ${inWindow.length} in the next ${HORIZON_DAYS} days`);
      // `feed` names the reader, so tomorrow a failed one can carry its dates.
      events.push(...inWindow.map((e) => ({ ...e, feed: s.name })));
      // A schedule page that parses to nothing has changed shape; it is not
      // an agency with no releases (lib/feed-outcomes.mjs).
      outcomes.push({ source: s.name, ok: true, items: got.length });
      if (!got.length) console.log(`  ${s.name} answered and nothing on it could be read; its dates already on main are kept`);
    } catch (err) {
      console.log(`FAILED: ${err.message}`);
      outcomes.push({ source: s.name, ok: false, items: 0 });
    }
    await new Promise((r) => setTimeout(r, 800));
  }

  const silent = nothingAnswered(outcomes);
  if (silent || events.length === 0) {
    console.error(`Economic calendar: ${silent ?? 'no event fell in the window'}; leaving the existing calendar untouched.`);
    process.exit(1);
  }

  // A source that did not deliver keeps the dates it gave before that are
  // still ahead, rather than taking them out of the calendar this morning.
  let previous = null;
  try {
    previous = JSON.parse(readFileSync(join(ROOT, 'data', 'calendar.auto.json'), 'utf8'));
  } catch { /* first run, or unreadable: nothing to carry */ }
  const carried = carryUndelivered({ previous, outcomes, fresh: events, from: today, to: horizon });
  if (carried.length) console.log(`Carried ${carried.length} dates from sources that did not deliver this run`);
  events.push(...carried);
  const failedFeeds = outcomes.filter((o) => !o.ok || !o.items).map((o) => o.source);

  // The statistical agencies publish a long tail of niche releases. Keep the ones
  // a finance candidate could plausibly be asked about; drop the rest.
  const RELEVANT =
    /consumer price|producer price|inflation|employment situation|nonfarm|payroll|unemployment|jobless|labour market|labor force|job openings|jolts|earnings|wage|gross domestic product|\bgdp\b|personal income|\bpce\b|retail sales|industrial production|productivity|trade in goods|balance of trade|import.{0,12}price|export.{0,12}price|corporate profits|business investment|house price|economic sentiment|money and credit|monetary policy|bank rate|interest rate|fomc/i;
  const ALWAYS_KEEP = new Set(['Federal Reserve', 'Bank of England', 'European Central Bank']);
  events = events.filter((e) => ALWAYS_KEEP.has(e.source) || RELEVANT.test(e.title));

  // Dedupe on date + normalised title, soonest first.
  const seen = new Set();
  events = events
    .filter((e) => {
      const key = `${e.date}|${e.title.toLowerCase().slice(0, 60)}`;
      return seen.has(key) ? false : (seen.add(key), true);
    })
    .sort((a, b) => (a.date === b.date ? (a.time ?? '').localeCompare(b.time ?? '') : a.date.localeCompare(b.date)));

  mkdirSync(join(ROOT, 'data'), { recursive: true });
  writeFileSync(
    join(ROOT, 'data', 'calendar.auto.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), ...(failedFeeds.length ? { failedFeeds } : {}), events })
  );

  const byCountry = events.reduce((acc, e) => ({ ...acc, [e.country]: (acc[e.country] ?? 0) + 1 }), {});
  console.log(`\nWrote ${events.length} events → data/calendar.auto.json`, byCountry);
}
