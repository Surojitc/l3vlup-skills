#!/usr/bin/env node
/**
 * Read the new filings of the companies in data/printed-d-and-a.auto.json.
 *
 *   node scripts/sync-printed-d-and-a.mjs [--only 1326160,896878] [--out path]
 *
 * One request a company for its list of filings, then two or three for each
 * new 10-Q or 10-K: the filing's table of contents and its statement page.
 * What may be written, and what is left blank for a person, is decided in
 * lib/printed-d-and-a.mjs.
 *
 * A company that cannot be reached keeps its row and is tried again next run.
 * More than a fifth failing writes nothing and exits 1: that is EDGAR refusing
 * us, and a file stamped today would say the companies had been checked.
 *
 * Public SEC pages, no key, one request at a time and at most two a second.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { advance, lastEnd, parseStatement, problems, statementPages, unread } from '../lib/printed-d-and-a.mjs';

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const FILE = 'data/printed-d-and-a.auto.json';
const OUT = arg('--out') ?? FILE;
const only = arg('--only')?.split(',');
const UA = process.env.SEC_USER_AGENT || 'L3VLUP Research (contact: hello@l3vlup.com)';
if (!existsSync(FILE)) { console.error(`${FILE} is missing: it is started by hand, never from nothing`); process.exit(1); }
const prev = JSON.parse(readFileSync(FILE, 'utf8'));
const next = structuredClone(prev);

let at = 0; let requests = 0;
async function get(url, json = false) {
  for (let attempt = 0; ; attempt++) {
    await new Promise((r) => setTimeout(r, Math.max(0, at - Date.now()))); at = Date.now() + 500;
    requests++;
    let status = 0;
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30_000) });
      if (res.ok) return json ? await res.json() : await res.text();
      status = res.status;
    } catch { /* a dropped connection is retried like a 5xx */ }
    if (status === 403 || status === 404 || attempt >= 2) throw new Error(`${status || 'no answer'} ${url}`);
    await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
  }
}

/** One new filing: the first of its statement pages the row can move on from, or the first reason it cannot. */
async function read(cik, row, filing) {
  if (row.read.byHand) return advance(row, null, filing);
  const base = `https://www.sec.gov/Archives/edgar/data/${cik}/${filing.accession.replaceAll('-', '')}/`;
  const pages = statementPages(await get(`${base}FilingSummary.xml`), row.read.statement);
  let first = null;
  // A group with several filers in one report prints a statement for each; the parent's comes first.
  for (const file of pages.slice(0, 4)) {
    const r = advance(row, parseStatement(await get(base + file)), filing);
    if (r.ok) return r;
    first ??= r;
  }
  return first ?? { ok: false, why: 'its filing lists no such statement' };
}

const failed = []; const moved = [];
const ciks = Object.keys(prev.printed).filter((c) => !only || only.includes(c));
for (const cik of ciks) {
  try {
    const r = (await get(`https://data.sec.gov/submissions/CIK${cik.padStart(10, '0')}.json`, true)).filings.recent;
    const rows = r.form.map((form, i) => ({ form, period: r.reportDate[i], filed: r.filingDate[i], accession: r.accessionNumber[i] }));
    // Somebody has read the report it was waiting on.
    if (next.blank[cik] && lastEnd(next.printed[cik]) >= next.blank[cik].period) delete next.blank[cik];
    for (const filing of unread(rows, next.printed[cik])) {
      const known = next.blank[cik];
      if (known?.accession === filing.accession) continue;
      const answer = await read(cik, next.printed[cik], filing);
      if (answer.ok) { next.printed[cik] = answer.row; delete next.blank[cik]; moved.push(cik); console.log(`read   ${prev.printed[cik].name}: ${filing.form} to ${filing.period}`); }
      else { next.blank[cik] = { name: prev.printed[cik].name, why: answer.why, since: known?.since ?? new Date().toISOString().slice(0, 10), ...filing }; console.log(`BLANK  ${prev.printed[cik].name}: ${filing.form} to ${filing.period}: ${answer.why}`); }
    }
  } catch (e) { failed.push(cik); console.log(`FAILED ${prev.printed[cik].name}: ${e.message}`); next.printed[cik] = prev.printed[cik]; }
}
if (failed.length > ciks.length / 5) { console.error(`${failed.length} of ${ciks.length} failed; nothing written`); process.exit(1); }
next.generatedAt = new Date().toISOString();
next.failed = failed;
const wrong = problems(next, prev);
if (wrong.length) { for (const w of wrong) console.error(`refused: ${w}`); process.exit(1); }
const rows = (o) => Object.entries(o).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n');
const text = `{\n"about": ${JSON.stringify(next.about)},\n"generatedAt": ${JSON.stringify(next.generatedAt)},\n"failed": ${JSON.stringify(next.failed)},\n${['blank', 'printed', 'withheld'].map((k) => `"${k}": {\n${rows(next[k])}\n}`).join(',\n')}\n}\n`;
JSON.parse(text);
writeFileSync(`${OUT}.tmp`, text); renameSync(`${OUT}.tmp`, OUT);
console.log(`${ciks.length} companies, ${moved.length} filings read, ${Object.keys(next.blank).length} waiting for a person, ${failed.length} failed, ${requests} requests`);
