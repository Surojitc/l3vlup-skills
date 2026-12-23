#!/usr/bin/env node
/**
 * The filing watch, collected: data/filing-watch.auto.json.
 *
 * For each company in data/filing-watch.universe.json, one read of its SEC
 * submissions index, then only the filings not read before: the 8-Ks that
 * report a change and the Form 4s of the last 180 days. So the first run is
 * long and a daily one is about one request a company.
 *
 * A company that fails keeps what the last run published for it and is named
 * in `failed`. More than a fifth failing writes nothing at all, because that
 * is EDGAR refusing us and not sixty companies going quiet.
 *
 * Public SEC endpoints only, no key, at most five requests a second.
 *
 *   node scripts/sync-filing-watch.mjs [--only DUOL,NVDA] [--out path]
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { TRADE_DAYS, daysBefore, eventRows, filingUrl, form4Trades, isAbout, itemText, leadershipChange, opening, plainText, reportTiming, rowsOf } from '../lib/filing-watch.mjs';

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const OUT = arg('--out') ?? 'data/filing-watch.auto.json';
const only = arg('--only')?.split(',');
const UA = process.env.SEC_USER_AGENT || 'L3VLUP Research (contact: suro@l3vlup.com)';
const universe = JSON.parse(readFileSync('data/filing-watch.universe.json', 'utf8')).companies.filter((c) => !only || only.includes(c.ticker));
const before = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : { companies: [] };
const kept = new Map(before.companies.map((c) => [c.ticker, c]));
const today = new Date().toISOString().slice(0, 10);

let next = 0;
let requests = 0;
async function get(url, json = false) {
  for (let attempt = 0; ; attempt++) {
    const at = Math.max(Date.now(), next); next = at + 200;
    await new Promise((r) => setTimeout(r, at - Date.now()));
    requests++;
    let status = 0;
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20_000) });
      if (res.ok) return json ? await res.json() : await res.text();
      status = res.status;
    } catch { /* a dropped connection is retried like a 5xx */ }
    if (status === 404 || attempt >= 2) throw new Error(`${status || 'no answer'} ${url}`);
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
  }
}

async function read(c) {
  const old = kept.get(c.ticker);
  const rows = rowsOf(await get(`https://data.sec.gov/submissions/CIK${c.cik}.json`, true));
  if (!rows.length) throw new Error('an empty submissions index');

  const seen = new Map((old?.events ?? []).map((e) => [`${e.accession}|${e.kind}`, e]));
  const events = [];
  for (const { row, kind, item } of eventRows(rows, today)) {
    const had = seen.get(`${row.accession}|${kind}`);
    if (had) { events.push(had); continue; }
    const event = { kind, item, filed: row.filed, accession: row.accession, url: filingUrl(c.cik, row) };
    if (kind !== 'late-report') {
      const body = itemText(plainText(await get(event.url)), item);
      if (body) {
        event.quote = opening(body);
        if (kind === 'leadership') event.change = leadershipChange(body);
      }
    }
    events.push(event);
  }

  const from = daysBefore(today, TRADE_DAYS);
  const forms = rows.filter((r) => r.form === '4' && r.filed >= from);
  // Read once each. `formsOther` are the forms this company files about somebody
  // else's shares: they are skipped tomorrow, and are not its insiders' forms.
  const done = new Set([...(old?.formsRead ?? []), ...(old?.formsOther ?? [])]);
  const other = new Set(old?.formsOther ?? []);
  const trades = (old?.trades ?? []).filter((t) => t.filed >= from);
  for (const row of forms) {
    if (done.has(row.accession)) continue;
    const xml = await get(filingUrl(c.cik, row, true));
    if (!isAbout(xml, c.cik)) { other.add(row.accession); continue; }
    for (const t of form4Trades(xml, c.cik) ?? []) trades.push({ ...t, filed: row.filed, accession: row.accession, url: filingUrl(c.cik, row) });
  }
  trades.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.accession < b.accession ? 1 : -1));
  return {
    ticker: c.ticker, cik: c.cik, name: c.name,
    // A foreign company reports on forms with no item numbers, so its silence here is not evidence.
    itemised: rows.some((r) => r.form === '8-K'),
    insiderForms: forms.filter((r) => !other.has(r.accession)).length,
    events, reports: reportTiming(rows).map(({ doc, ...r }) => ({ ...r, url: filingUrl(c.cik, { accession: r.accession, doc }) })),
    trades,
    formsRead: forms.map((r) => r.accession).filter((a) => !other.has(a)),
    formsOther: forms.map((r) => r.accession).filter((a) => other.has(a)),
  };
}

const out = []; const failed = [];
const queue = [...universe];
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let c = queue.shift(); c; c = queue.shift()) {
    try { out.push(await read(c)); } catch (e) {
      failed.push(c.ticker); console.log(`FAILED ${c.ticker}: ${e.message}`);
      if (kept.has(c.ticker)) out.push(kept.get(c.ticker));
    }
  }
}));
if (failed.length > universe.length / 5) { console.error(`${failed.length} of ${universe.length} failed; nothing written`); process.exit(1); }
// `--only` refreshes some companies and keeps the rest as they were.
if (only) out.push(...before.companies.filter((c) => !only.includes(c.ticker)));
out.sort((a, b) => a.name.localeCompare(b.name));
writeFileSync(OUT, `${JSON.stringify({ generatedAt: new Date().toISOString(), source: 'US Securities and Exchange Commission, EDGAR', eventDays: 400, tradeDays: TRADE_DAYS, failed, companies: out }, null, 1)}\n`);
console.log(`${out.length} companies, ${out.reduce((n, c) => n + c.events.length, 0)} events, ${out.reduce((n, c) => n + c.trades.length, 0)} trades, ${requests} requests, ${failed.length} failed`);
