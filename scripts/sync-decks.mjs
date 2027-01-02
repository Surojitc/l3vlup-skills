#!/usr/bin/env node
// Banker board-book index — every Schedule 13E-3 since 2020, from EDGAR.
//
// Rebuilds data/decks.auto.json, which /intel/deal-decks reads. One row per
// going-private transaction, carrying the target, the buyer, the industry
// code, the transaction value from the filing-fee table, and every adviser
// exhibit (the banker's own board presentation) filed with it or with any
// amendment, each linked on sec.gov.
//
// Why these documents exist: Rule 13e-3 makes an affiliated buyer disclose
// every report its financial adviser gave the board, and Item 16 of the
// schedule makes them file those materials as exhibits. Exhibit letter (c)
// is the adviser's own work, so EX-99.(C)(2) is the deck itself, in full.
//
// Everything here is public and needs no key:
//
//   1. The quarterly form index lists every SC 13E3 and SC 13E3/A. Where
//      EDGAR serves it with no rows (2012 Q2 to Q4 on 5 December 2026), the
//      quarter's daily indexes are read instead, and a closed quarter with
//      no rows in either stops the run rather than being recorded as empty.
//   2. The submission header carries the subject company with its industry
//      code, the filing persons (the buyer), and the SGML <TYPE> of every
//      document, which is the only reliable exhibit classification.
//   3. index.json gives file sizes, which is how a deck is told from a cover
//      letter.
//   4. The filing-fee table (an EX-FILING FEES exhibit since 2022, the cover
//      of the primary document before that) states the transaction value.
//   5. The HTML adviser exhibits are read once for the analyses
//      they contain (DCF, trading comps, precedents, premiums paid, LBO and
//      so on), for the adviser's name, and for the title on the first slide:
//      these decks are slide images with their own text laid underneath in
//      white, so "EX-99.(C)(4)" can be shown as what the bankers called it.
//
// Incremental: filings already on file are kept, closed quarters are not
// re-read, and a steady-state run is one index read plus a handful of requests
// per new filing. FULL_REBUILD=1 starts over.
//
// A filing EDGAR would not serve (a 504, a dropped connection, three times
// over) is kept on the file as unresolved, with the error and the number of
// tries, and is tried again on every later run until it resolves. Without
// that it was dropped: its quarter closes behind the run and is never read
// again, which in a 2010 to 2013 trial lost ten filings, Dell's 2013
// going-private statement among them.
//
//   node scripts/sync-decks.mjs
//   FULL_REBUILD=1 node scripts/sync-decks.mjs
//   SINCE_YEAR=2018 node scripts/sync-decks.mjs
//   LIMIT=40 node scripts/sync-decks.mjs        # first 40 fresh filings only
//   REFRESH_VALUES=1 node scripts/sync-decks.mjs # re-read filings with no stated value
//   DECKS_BACKFILL=1 node scripts/sync-decks.mjs # also reach back a batch of quarters
//
// The backward fill. The forward index starts in 2020; the years before it
// are read back towards 2010 one batch at a time, newest quarter first. A
// batch is as many quarters as fit under two limits: the publication
// contract's growth ceiling (the file may hold at most the published count
// times its maxRatio, the same guard publication applies) and a reading budget
// in minutes. Each quarter's completion is recorded in `backfill.done`, apart
// from `indexedThrough`, which stays the forward cursor. A quarter with a
// filing EDGAR would not serve is partial, not done: it comes round again
// first next run, and `since` (what the page says the index runs from) never
// moves past it. Published transaction ids never change (keepIds). It runs
// when DECKS_BACKFILL=1 (a review run) or when data/decks-backfill.manual.json
// says `automatic: true`, which is how a person turns the daily progression on
// and off with a data change and no code review.

import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ANALYSES,
  ADVISERS,
  DECK_FORMS,
  acquirerType,
  capSize,
  classifyExhibit,
  detectAdvisers,
  detectAnalyses,
  extractCoverTitle,
  indexOutcome,
  parseHeader,
  parseFormIndex,
  parseIndexPage,
  parseTransactionValue,
  rate,
  sectorOf,
  stripHtml,
  subjectOf,
  uniqueFilings,
  completeQuarters,
  coveredSince,
  estimateTransactions,
  keepIds,
  pendingQuarters,
  settleBatch,
  takeQuarter,
  writeRefusal,
} from '../lib/decks.mjs';
import { CONTRACTS } from './publication-contracts.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'data', 'decks.auto.json');
const ARCHIVES = 'https://www.sec.gov/Archives/edgar';

const UA = process.env.SEC_USER_AGENT || 'L3VLUP Research (contact: suro@l3vlup.com)';
const SINCE_YEAR = Number(process.env.SINCE_YEAR) || 2020;
const FULL_REBUILD = process.env.FULL_REBUILD === '1';
const LIMIT = Number(process.env.LIMIT) || Infinity;
/** Re-read filings on file that have no stated value, after a parser change. */
const REFRESH_VALUES = process.env.REFRESH_VALUES === '1';
const CONCURRENCY = 4;
const SWITCH = join(ROOT, 'data', 'decks-backfill.manual.json');
const BACKFILL_MINUTES = Number(process.env.DECKS_BACKFILL_MINUTES) || 40;
const ONLY_IF_BACKFILL = process.env.DECKS_ONLY_IF_BACKFILL === '1';
// Measured on the 2010-2013 trial: requests per fresh filing, and requests a
// minute at the SEC pace below. Used only to size a batch before reading it.
const REQUESTS_PER_FILING = 4.2;
const REQUESTS_PER_MINUTE = 85;
// A quarter with more than this share of its filings unresolved is not
// published in this batch at all, and nor is anything older than it.
const MAX_UNRESOLVED_SHARE = 0.1;

/** A (c) exhibit smaller than this is a cover letter or a consent, not a deck. */
const MIN_DECK_BYTES = 10_000;
/** The largest exhibit read for its contents. Bigger ones are image-heavy. */
const MAX_SCAN_BYTES = 3_000_000;
/**
 * How many HTML adviser exhibits are read for their analyses, largest first.
 * The cover title is read from every readable exhibit, since the page lists
 * every one of them and the exhibit is fetched either way.
 */
const SCAN_PER_FILING = 8;

/** What a deck carries when its first page gave up nothing certain. */
const NO_COVER = { coverTitle: null, projectName: null, documentKind: null, preparedFor: null, coverDate: null };

// ── Fetch helpers ───────────────────────────────────────────────────────────

let requests = 0;
let bytes = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** How long the second pass waits for a burst of refusals to pass before asking again. */
const SECOND_PASS_PAUSE_MS = Number(process.env.DECKS_SECOND_PASS_PAUSE_MS ?? 45_000);

// The SEC asks for no more than ten requests a second across all callers
// with the same user agent. Four workers and a short gap keep this near six.
const GAP_MS = 170;
let lastAt = 0;
async function throttle() {
  const wait = Math.max(0, lastAt + GAP_MS - Date.now());
  lastAt = Date.now() + wait;
  if (wait > 0) await sleep(wait);
}

async function sec(url, { asText = false, allow404 = false } = {}) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await throttle();
      requests += 1;
      const res = await fetch(url, { headers: { 'User-Agent': UA } });
      if (res.status === 404 && allow404) return null;
      if (res.status === 429 || res.status === 403 || res.status >= 500) {
        await sleep(2000 * (attempt + 1));
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = asText ? await res.text() : await res.json();
      bytes += asText ? body.length : 0;
      return body;
    } catch (err) {
      if (attempt === 2) throw err;
      await sleep(700 * (attempt + 1));
    }
  }
  throw new Error(`gave up on ${url}`);
}

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (cursor < items.length) {
        const i = cursor;
        cursor += 1;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

// ── The filing list ─────────────────────────────────────────────────────────

function quartersFrom(year) {
  const now = new Date();
  const out = [];
  for (let y = year; y <= now.getUTCFullYear(); y += 1) {
    for (const q of [1, 2, 3, 4]) {
      if (y === now.getUTCFullYear() && q > Math.floor(now.getUTCMonth() / 3) + 1) break;
      out.push([y, q]);
    }
  }
  return out;
}

const quarterKey = ([y, q]) => `${y}Q${q}`;

async function filingsIn(year, quarter) {
  const today = new Date().toISOString().slice(0, 10);
  const text = await sec(`${ARCHIVES}/full-index/${year}/QTR${quarter}/form.idx`, { asText: true, allow404: true });
  const quarterly = parseFormIndex(text, DECK_FORMS);
  if (indexOutcome({ year, quarter, quarterlyRows: quarterly.rows, today }) === 'quarterly') return quarterly.filings;

  // The quarterly index came back with no rows: read the quarter day by day.
  const listing = await sec(`${ARCHIVES}/daily-index/${year}/QTR${quarter}/index.json`, { allow404: true });
  const days = (listing?.directory?.item ?? []).map((i) => i.name).filter((n) => /^form\.\d{8}\.idx$/.test(n)).sort();
  let dailyRows = 0;
  const daily = [];
  for (const day of days) {
    const got = parseFormIndex(await sec(`${ARCHIVES}/daily-index/${year}/QTR${quarter}/${day}`, { asText: true, allow404: true }), DECK_FORMS);
    dailyRows += got.rows;
    daily.push(...got.filings);
  }
  const outcome = indexOutcome({ year, quarter, quarterlyRows: 0, dailyRows, today });
  if (outcome === 'daily') {
    console.log(`::warning::EDGAR's ${year}Q${quarter} quarterly form index came back empty; read from its ${days.length} daily indexes instead (${daily.length} rows).`);
    return daily;
  }
  if (outcome === 'refuse') {
    throw new Error(`EDGAR served no filings at all for ${year}Q${quarter}, quarterly or daily. A closed quarter is never empty, so nothing is recorded for it; run again later.`);
  }
  return [];
}

// ── One filing ──────────────────────────────────────────────────────────────

async function resolve(f) {
  const bare = f.accession.replace(/-/g, '');
  const base = `${ARCHIVES}/data/${Number(f.cik)}/${bare}`;

  const [headerHtml, idx] = await Promise.all([
    sec(`${base}/${f.accession}-index-headers.html`, { asText: true, allow404: true }),
    sec(`${base}/index.json`, { allow404: true }),
  ]);
  // Before 2014 EDGAR serves no -index-headers.html: the filing index page
  // carries the parties and every document's declared type instead
  // (parseIndexPage in lib/decks.mjs).
  let header = headerHtml ? parseHeader(headerHtml) : null;
  if (!header) {
    const page = await sec(`${base}/${f.accession}-index.htm`, { asText: true, allow404: true });
    if (page) header = parseIndexPage(page);
  }
  if (!header) return { skip: true, accession: f.accession, cik: f.cik, reason: 'No submission header on file.' };
  const sizes = new Map();
  for (const it of idx?.directory?.item ?? []) sizes.set(it.name, Number(it.size ?? 0) || 0);

  const docs = header.documents.map((d) => ({ ...d, bytes: sizes.get(d.file) ?? 0, klass: classifyExhibit(d.type) }));
  const decks = docs.filter((d) => d.klass === 'adviser' && d.bytes >= MIN_DECK_BYTES && /\.(pdf|htm|html|txt)$/i.test(d.file));

  // The subject company block is the target, its CIK included: the index
  // line this filing was found under may be the buyer's (subjectOf).
  // Filing persons other than the target are the buyer side.
  const { target, filers, subjectCik } = subjectOf(header, f.ciks ?? f.cik, f.fallbackName);
  const groupMembers = header.groupMembers;

  let transactionValue = null;
  let valueSource = null;
  let advisers = [];
  let analyses = {};
  let scanned = 0;

  // The value the filer put on the deal for the fee calculation. An
  // EX-FILING FEES exhibit carries it from 2022; before that it is on the
  // cover page of the primary document. Read on the initial schedule and on
  // any filing that carries a deck; a bare amendment rarely restates it.
  if (decks.length > 0 || f.form === 'SC 13E3') {
    const feeDoc = docs.find((d) => /^EX-FILING FEES/i.test(d.type));
    const primary = docs.find((d) => /^SC (13E3|TO-T|TO-I|14D9)/i.test(d.type) && /\.(htm|html|txt)$/i.test(d.file)) ?? docs[0];
    for (const cand of [feeDoc, primary].filter(Boolean)) {
      if (cand.bytes > MAX_SCAN_BYTES) continue;
      const html = await sec(`${base}/${cand.file}`, { asText: true, allow404: true });
      if (!html) continue;
      const v = parseTransactionValue(stripHtml(html));
      if (v !== null) {
        transactionValue = v;
        valueSource = cand === feeDoc ? 'EX-FILING FEES' : 'cover page';
        break;
      }
    }
  }

  if (decks.length > 0) {
    // Read the readable decks for what they contain. The fairness
    // opinion presentation is usually the largest and the most complete, so
    // the analyses are counted from the biggest ones; the cover title is
    // taken from all of them, because a reader picking between eight
    // exhibits needs to know which is which.
    const readable = decks
      .filter((d) => !d.isPdf && d.bytes <= MAX_SCAN_BYTES)
      .sort((a, b) => b.bytes - a.bytes);
    const found = new Set();
    for (const [i, d] of readable.entries()) {
      const html = await sec(`${base}/${d.file}`, { asText: true, allow404: true });
      if (!html) continue;
      d.cover = extractCoverTitle(html, { filedOn: f.filed });
      if (i >= SCAN_PER_FILING) continue;
      scanned += 1;
      const text = stripHtml(html);
      for (const k of detectAnalyses(text)) analyses[k] = true;
      for (const a of detectAdvisers(text.slice(0, 12_000))) found.add(a);
      d.advisers = detectAdvisers(text.slice(0, 12_000));
      d.analyses = detectAnalyses(text);
    }
    advisers = [...found];
  }

  return {
    skip: false,
    form: f.form,
    filed: f.filed,
    accession: f.accession,
    filingUrl: `${base}/${f.accession}-index.htm`,
    target,
    subjectCik,
    filers,
    groupMembers,
    transactionValue,
    valueSource,
    advisers,
    analyses: Object.keys(analyses),
    scanned,
    decks: decks.map((d) => ({
      id: `${f.accession}:${d.file}`,
      exhibit: d.type,
      description: d.description || null,
      url: `${base}/${d.file}`,
      bytes: d.bytes,
      isPdf: d.isPdf,
      advisers: d.advisers ?? [],
      analyses: d.analyses ?? [],
      ...(d.cover ?? NO_COVER),
    })),
  };
}

// ── Cover titles on filings already indexed ─────────────────────────────────

/**
 * Read the first slide of every exhibit on file that has not been read for
 * one yet.
 *
 * The title arrived after the index did. Re-resolving each filing to pick it
 * up would re-read the submission headers, the fee tables and the file sizes,
 * none of which have changed, so this reads the exhibits themselves and
 * nothing else. An exhibit that yields no title is written as an explicit
 * null, which is what keeps the next run from asking again: the pass is
 * finished when every deck carries the field, whatever its value.
 */
async function backfillCovers(rows) {
  const wanted = [];
  for (const row of rows) {
    for (const d of row.decks ?? []) {
      if ('coverTitle' in d) continue;
      // Nothing to read: a scanned PDF has no text layer at all, and an
      // exhibit past the size limit is an image the collector never opens.
      if (d.isPdf || d.bytes > MAX_SCAN_BYTES) Object.assign(d, NO_COVER);
      else wanted.push({ deck: d, filed: row.filed });
    }
  }
  if (wanted.length === 0) return;

  console.log(`${wanted.length} exhibits on file have not been read for a cover title.`);
  let done = 0;
  await pool(wanted, CONCURRENCY, async ({ deck, filed }) => {
    let html;
    try {
      html = await sec(deck.url, { asText: true, allow404: true });
    } catch {
      return; // A bad minute on EDGAR, not a document without a title.
    }
    Object.assign(deck, html ? extractCoverTitle(html, { filedOn: filed }) : NO_COVER);
    done += 1;
    if (done % 100 === 0) console.log(`  ${done}/${wanted.length} read`);
  });
}

// ── Transactions from filings ───────────────────────────────────────────────

/**
 * A target's Schedule 13E-3 and its amendments are one transaction. The same
 * company can be taken private twice across six years (rarely, but it
 * happens), so filings more than 400 days after the first in a group start
 * a new one.
 */
function groupTransactions(filings) {
  const byCik = new Map();
  for (const f of [...filings].sort((a, b) => (a.filed < b.filed ? -1 : 1))) {
    if (!byCik.has(f.target.cik)) byCik.set(f.target.cik, []);
    byCik.get(f.target.cik).push(f);
  }

  const out = [];
  for (const list of byCik.values()) {
    let group = null;
    for (const f of list) {
      const days = group ? (Date.parse(f.filed) - Date.parse(group[0].filed)) / 86_400_000 : Infinity;
      if (!group || days > 400) {
        group = [f];
        out.push(group);
      } else {
        group.push(f);
      }
    }
  }
  return out.map(buildTransaction);
}

/** Names the buyer side prefers to be known by, deal vehicles last. */
function orderBuyers(names) {
  const seen = new Set();
  const clean = [];
  for (const n of names) {
    const key = n.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    clean.push(n);
  }
  const vehicle = (n) => /merger sub|mergersub|bidco|topco|midco|holdco|acquisition (sub|corp|co|company|llc|inc)|newco|parent,? (inc|llc)|purchaser/i.test(n);
  return [...clean.filter((n) => !vehicle(n)), ...clean.filter(vehicle)];
}

function buildTransaction(group) {
  const first = group[0];
  const decks = group.flatMap((f) => f.decks.map((d) => ({ ...d, filed: f.filed, accession: f.accession, form: f.form })));
  const buyers = orderBuyers(group.flatMap((f) => [...f.filers, ...f.groupMembers]));
  const advisers = [...new Set(group.flatMap((f) => f.advisers))].sort();
  const analyses = [...new Set(group.flatMap((f) => f.analyses))].sort();
  // Later amendments can restate the fee; the first stated value is the
  // announcement-time one, which is what a reader compares against.
  const valued = group.find((f) => f.transactionValue !== null);
  const value = valued?.transactionValue ?? null;
  const target = group.find((f) => f.target.sic)?.target ?? first.target;
  const sector = sectorOf(target.sic);
  const readable = decks.filter((d) => !d.isPdf).length;
  const rating = rate({ decks: decks.length, readable, analyses: analyses.length, valued: value !== null });

  return {
    id: first.accession,
    announced: first.filed,
    year: Number(first.filed.slice(0, 4)),
    quarter: `${first.filed.slice(0, 4)}Q${Math.floor((Number(first.filed.slice(5, 7)) - 1) / 3) + 1}`,
    target: {
      name: target.name,
      cik: target.cik,
      sic: target.sic,
      sicDescription: target.sicDescription,
      state: target.state,
    },
    sector,
    buyers,
    buyerType: acquirerType(buyers, target.name),
    advisers,
    transactionValue: value,
    valueSource: valued?.valueSource ?? null,
    capSize: capSize(value),
    analyses,
    rating: rating.grade,
    ratingScore: rating.score,
    filings: group.map((f) => ({ form: f.form, filed: f.filed, accession: f.accession, filingUrl: f.filingUrl })),
    decks,
    hasDecks: decks.length > 0,
  };
}

/**
 * Filings on file from before the target was read with its CIK from the
 * subject block (no `subjectCik` key): their header is read again, once, and
 * the target and the buyer side corrected. One request each, then never again.
 */
async function reresolveSubjects(filings) {
  const todo = filings.filter((f) => !('subjectCik' in f));
  if (!todo.length) return;
  let moved = 0;
  await pool(todo, CONCURRENCY, async (f) => {
    const cik = f.filingUrl.match(/edgar\/data\/(\d+)\//)?.[1]?.padStart(10, '0') ?? f.target.cik;
    const base = `${ARCHIVES}/data/${Number(cik)}/${f.accession.replace(/-/g, '')}/${f.accession}`;
    const headerHtml = await sec(`${base}-index-headers.html`, { asText: true, allow404: true }).catch(() => null);
    const page = headerHtml ? null : await sec(`${base}-index.htm`, { asText: true, allow404: true }).catch(() => null);
    if (!headerHtml && !page) return;
    const got = subjectOf(headerHtml ? parseHeader(headerHtml) : parseIndexPage(page), cik, f.target.name);
    if (got.target.cik !== f.target.cik) moved += 1;
    f.target = got.target;
    f.filers = got.filers;
    f.subjectCik = got.subjectCik;
  });
  console.log(`${todo.length} filings on file read again for their subject company; ${moved} had the buyer's CIK as the target's.`);
}

// ── Run ─────────────────────────────────────────────────────────────────────

function readExisting() {
  const empty = { filings: [], skipped: [], unresolved: [], indexedThrough: null, transactions: [], backfill: null };
  if (!existsSync(OUT)) return empty;
  try {
    const parsed = JSON.parse(readFileSync(OUT, 'utf8'));
    // The published transactions are read even for a full rebuild: their ids
    // are kept whatever else is rebuilt.
    const transactions = Array.isArray(parsed.transactions) ? parsed.transactions : [];
    if (FULL_REBUILD) return { ...empty, transactions };
    return {
      filings: Array.isArray(parsed.filings) ? parsed.filings : [],
      skipped: Array.isArray(parsed.skipped) ? parsed.skipped : [],
      unresolved: Array.isArray(parsed.unresolved) ? parsed.unresolved : [],
      indexedThrough: typeof parsed.indexedThrough === 'string' ? parsed.indexedThrough : null,
      transactions,
      backfill: parsed.backfill && typeof parsed.backfill === 'object' ? parsed.backfill : null,
    };
  } catch {
    console.warn('Existing index could not be read; rebuilding from scratch.');
    return empty;
  }
}

/** The switch a person edits: { to, automatic }. Missing means 2010 and off. */
function readSwitch() {
  try {
    const s = JSON.parse(readFileSync(SWITCH, 'utf8'));
    return { to: Number(s.to) || 2010, automatic: s.automatic === true };
  } catch {
    return { to: 2010, automatic: false };
  }
}

/** The contract's maxRatio for this file. Without one there is no backward fill. */
function growthCeiling() {
  const spec = Object.values(CONTRACTS).flatMap((c) => c.files ?? []).find((f) => f.path === 'data/decks.auto.json');
  if (!spec?.maxRatio) throw new Error('No maxRatio for data/decks.auto.json in scripts/publication-contracts.mjs; refusing to reach back without one.');
  return spec.maxRatio;
}

async function main() {
  const existing = readExisting();
  const sw = readSwitch();
  const doneBefore = Array.isArray(existing.backfill?.done) ? existing.backfill.done : [];
  const pending = pendingQuarters({ sinceYear: SINCE_YEAR, to: sw.to, done: doneBefore });
  const reaching = (process.env.DECKS_BACKFILL === '1' || sw.automatic) && !FULL_REBUILD && existing.filings.length > 0 && pending.length > 0;
  if (ONLY_IF_BACKFILL && !reaching) {
    console.log(pending.length === 0 ? `The backward fill has reached ${sw.to}; nothing to do on this run.` : 'The backward fill is switched off; nothing to do on this run.');
    return;
  }
  const known = new Map(existing.filings.map((r) => [r.accession, r]));
  const skipped = new Map(existing.skipped.map((s) => [s.accession, s]));
  const unresolved = new Map(existing.unresolved.map((u) => [u.accession, u]));
  console.log(`${known.size} filings already on file, ${skipped.size} previously found unusable, ${unresolved.size} to try again.`);

  const all = quartersFrom(SINCE_YEAR);
  const from = existing.indexedThrough;
  const quarters = from && !REFRESH_VALUES ? all.filter((q) => quarterKey(q) >= from) : all;

  const rows = [];
  for (const [y, q] of quarters) rows.push(...(await filingsIn(y, q)));

  // The backward fill: quarters newest first, while they fit.
  const published = existing.transactions.length;
  const ceiling = reaching ? growthCeiling() : null;
  const batch = []; // { quarter, accessions, estimate }
  let stoppedBecause = reaching ? 'reached' : null;
  if (reaching) {
    const seen = new Set(rows.map((r) => r.accession));
    let projected = published + estimateTransactions(rows.filter((r) => !known.has(r.accession) && !skipped.has(r.accession)));
    let minutesUsed = 0;
    for (const key of pending) {
      let got;
      try {
        got = await filingsIn(Number(key.slice(0, 4)), Number(key.slice(5)));
      } catch (err) {
        console.log(`::warning::The backward fill stopped at ${key}: ${err.message}`);
        stoppedBecause = `index ${key}`;
        break;
      }
      const todo = uniqueFilings(got).filter((f) => !known.has(f.accession) && !skipped.has(f.accession) && !seen.has(f.accession));
      const estimate = estimateTransactions(todo);
      const minutes = (todo.length * REQUESTS_PER_FILING) / REQUESTS_PER_MINUTE;
      const verdict = takeQuarter({ published, ceiling, projected, estimate, minutesUsed, minutes, budgetMinutes: BACKFILL_MINUTES, taken: batch.length });
      if (!verdict.take) {
        stoppedBecause = verdict.stop;
        break;
      }
      for (const f of todo) seen.add(f.accession);
      rows.push(...got);
      // Every filing the quarter lists, known or not, decides whether it is
      // complete: a known one is resolved already.
      batch.push({ quarter: key, accessions: uniqueFilings(got).map((f) => f.accession), estimate });
      projected += estimate;
      minutesUsed += minutes;
    }
    console.log(`Backward fill: ${batch.length} quarters taken (${batch.map((b) => b.quarter).join(', ') || 'none'}), about ${batch.reduce((n, b) => n + b.estimate, 0)} transactions; stopped: ${stoppedBecause}.`);
  }

  // The filings the last runs could not resolve come first, whatever quarter
  // they were filed in.
  const lists = uniqueFilings([...unresolved.values()].map(({ error, tries, ...f }) => f).concat(rows));
  console.log(`${lists.length} Schedule 13E-3 filings and amendments across ${quarters.length} quarters (${rows.length} index rows).`);

  const stale = (f) => REFRESH_VALUES && known.get(f.accession)?.transactionValue == null && f.form === 'SC 13E3';
  const fresh = lists.filter((f) => (!known.has(f.accession) || stale(f)) && !skipped.has(f.accession)).slice(0, LIMIT);
  for (const f of lists) if (known.has(f.accession) || skipped.has(f.accession)) unresolved.delete(f.accession);
  console.log(`${fresh.length} to resolve.`);

  let done = 0;
  const started = Date.now();
  const outcomes = (await pool(fresh, CONCURRENCY, async (f) => {
    let row = null;
    try {
      row = await resolve(f);
      unresolved.delete(f.accession);
    } catch (err) {
      console.warn(`  ${f.accession} (${f.fallbackName}): ${err.message}`);
      const before = unresolved.get(f.accession);
      unresolved.set(f.accession, { ...f, error: err.message, tries: (before?.tries ?? 0) + 1 });
    }
    done += 1;
    if (done % 50 === 0) {
      const rate = done / ((Date.now() - started) / 60_000);
      console.log(`  ${done}/${fresh.length} · ${requests} requests · ${(bytes / 1e6).toFixed(0)} MB · ${rate.toFixed(0)}/min`);
    }
    return row;
  })).filter(Boolean);

  // A second pass over what failed in this run, one filing at a time after a
  // pause. EDGAR's refusals come in bursts (the first review run of the
  // backward fill lost 22 of 664 filings, three of them in its newest quarter,
  // while the rate was still settling), and a burst that trips the patchy
  // quarter rule sends the whole batch back to the next run. The second pass
  // asks each once more when the burst has passed; what still fails stays
  // unresolved, exactly as before.
  const failedNow = fresh.filter((f) => unresolved.has(f.accession));
  if (failedNow.length) {
    console.log(`Second pass: ${failedNow.length} filings failed; asking each once more after a pause.`);
    await sleep(SECOND_PASS_PAUSE_MS);
    let recovered = 0;
    for (const f of failedNow) {
      try {
        const row = await resolve(f);
        unresolved.delete(f.accession);
        if (row) outcomes.push(row);
        recovered += 1;
      } catch (err) {
        const before = unresolved.get(f.accession);
        unresolved.set(f.accession, { ...f, error: err.message, tries: before?.tries ?? 1 });
      }
    }
    console.log(`Second pass: ${recovered} of ${failedNow.length} recovered.`);
  }

  for (const r of outcomes) {
    if (r.skip) skipped.set(r.accession, { accession: r.accession, cik: r.cik, reason: r.reason });
    else known.set(r.accession, r);
  }

  await reresolveSubjects([...known.values()]);

  // Which quarters of the batch are complete, which are partial, and which
  // are not published in this run at all.
  const before = new Set(existing.filings.map((f) => f.accession));
  const dropQuarter = (b) => {
    for (const a of b.accessions) {
      if (!before.has(a)) known.delete(a);
      unresolved.delete(a);
    }
  };
  const settled = settleBatch({ batch, isUnresolved: (a) => unresolved.has(a), maxShare: MAX_UNRESOLVED_SHARE });
  const kept = settled.kept;
  if (settled.patchy) {
    console.log(`::warning::${settled.patchy} came back with too many filings unresolved; it and everything older are left for the next run.`);
    settled.dropped.forEach(dropQuarter);
    stoppedBecause = `unresolved ${settled.patchy}`;
  }
  const assemble = () => keepIds(groupTransactions([...known.values()]), existing.transactions);
  let grouped = assemble();
  // The estimate was made before reading; the ceiling is checked again on what
  // was read, oldest quarter out first.
  while (ceiling && grouped.length > Math.floor(published * ceiling) && kept.length) {
    const last = kept.pop();
    console.log(`Over the growth ceiling (${grouped.length} > ${Math.floor(published * ceiling)}); ${last.quarter} is left for the next run.`);
    dropQuarter(last);
    stoppedBecause = 'ceiling';
    grouped = assemble();
  }
  const partial = kept.filter((b) => b.accessions.some((a) => unresolved.has(a)));
  const doneQuarters = completeQuarters(doneBefore, kept, partial);

  const filings = [...known.values()].sort((a, b) => (a.filed < b.filed ? 1 : -1));
  await backfillCovers(filings);
  const transactions = grouped.sort((a, b) => (a.announced < b.announced ? 1 : -1));
  const skipList = [...skipped.values()].sort((a, b) => (a.accession < b.accession ? -1 : 1));
  const unresolvedList = [...unresolved.values()].filter((u) => !known.has(u.accession)).sort((a, b) => (a.accession < b.accession ? -1 : 1));
  const indexedThrough = quarters.length > 0 ? quarterKey(quarters[quarters.length - 1]) : existing.indexedThrough;
  const since = coveredSince({ sinceYear: SINCE_YEAR, to: sw.to, done: doneQuarters });
  const backfill = {
    to: sw.to,
    automatic: sw.automatic,
    done: doneQuarters,
    partial: partial.map((b) => ({ quarter: b.quarter, unresolved: b.accessions.filter((a) => unresolved.has(a)).length })),
    earliestFiling: filings.length ? filings[filings.length - 1].filed : null,
    history: [
      ...(existing.backfill?.history ?? []).slice(-49),
      ...(reaching ? [{ ranAt: new Date().toISOString(), quarters: kept.map((b) => b.quarter), dropped: batch.filter((b) => !kept.includes(b)).map((b) => b.quarter), published, written: transactions.length, ceiling: Math.floor(published * ceiling), stoppedBecause }] : []),
    ],
  };

  // Checked before anything is written: a refusal leaves the file as it was.
  const refusal = writeRefusal({ filingsBefore: existing.filings.length, filingsAfter: filings.length, previous: existing.transactions, transactions, fullRebuild: FULL_REBUILD });
  if (refusal) {
    console.error(`${refusal} Refusing to write.`);
    process.exit(1);
  }

  const withDecks = transactions.filter((t) => t.hasDecks).length;
  const deckCount = transactions.reduce((n, t) => n + t.decks.length, 0);
  const valued = transactions.filter((t) => t.transactionValue !== null).length;
  const titled = transactions.reduce((n, t) => n + t.decks.filter((d) => d.coverTitle).length, 0);

  writeFileSync(
    OUT,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        since,
        indexedThrough,
        method: {
          source: 'SEC EDGAR: quarterly form index, submission headers, index.json, filing-fee tables, adviser exhibits',
          transactionValue: 'As stated in the filing-fee table, USD millions. Estimated by the filer for the fee only.',
          capSize: 'Micro < $250M · Small $250M–1B · Mid $1–5B · Large $5–20B · Mega > $20B, on transaction value',
          rating: 'A–D teaching-value grade from exhibit count, readability, analyses detected and a disclosed value. Not a judgement of the advice.',
          buyerType: 'Heuristic on the filing persons\' names: sponsor, strategic, management or founder, controlling holder.',
          coverTitle: 'The title on the first slide, rebuilt from the phrases recognised on it. Null where the cover could not be read with confidence.',
          analyses: ANALYSES.map((a) => a.key),
          advisers: ADVISERS.map((a) => a.name),
        },
        counts: { transactions: transactions.length, withDecks, decks: deckCount, valued, titled, filings: filings.length, unresolved: unresolvedList.length },
        transactions,
        filings,
        skipped: skipList,
        unresolved: unresolvedList,
        backfill,
      },
      null,
      0,
    )}\n`,
  );

  console.log(
    `Wrote ${transactions.length} transactions (${withDecks} with adviser decks, ${deckCount} decks, ${titled} named from their cover, ${valued} with a stated value) ` +
    `from ${filings.length} filings, ${skipList.length} skipped, in ${requests} requests and ${(bytes / 1e6).toFixed(0)} MB.`,
  );
  if (unresolvedList.length > 0) {
    console.log(`::warning::${unresolvedList.length} filings EDGAR would not serve are kept as unresolved and will be tried again next run: ${unresolvedList.slice(0, 10).map((u) => u.accession).join(', ')}${unresolvedList.length > 10 ? ', …' : ''}`);
  }
  if (reaching) {
    console.log(`::notice::Board books reach back: ${kept.length} quarters added (${kept.map((b) => b.quarter).join(', ') || 'none'}), ${partial.length} partial; ${published} -> ${transactions.length} transactions; the index now runs from ${since}. Stopped: ${stoppedBecause}.`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
