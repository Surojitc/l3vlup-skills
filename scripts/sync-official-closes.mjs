#!/usr/bin/env node
// Dated closing prices for US-listed stocks and ADRs, from the SEC's
// fails-to-deliver files (lib/official-closes.mjs says what they are).
//
//   node scripts/sync-official-closes.mjs            read any half month not yet held
//   node scripts/sync-official-closes.mjs --rebuild  read the whole two years again
//   node scripts/sync-official-closes.mjs --files a.zip b.zip --symbols list.json   offline
//
// Writes data/official-closes.auto.json (latest close per symbol) and
// data/official-closes/<A-Z>.auto.json (one close a week for two years). The
// published files are the state: a run lists the SEC's page, finds nothing new
// on most days, and writes nothing. No key, no secret.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MARKETS, fold, heldWhole, latestFile, listedSymbols, marketCloses, onExchange, parseFails, restore, shards, tickerRows, trim, withMarkets } from '../lib/official-closes.mjs';
import { unzipFirst } from '../lib/unzip-first.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const listAfter = (flag) => { const i = argv.indexOf(flag); if (i < 0) return []; const rest = argv.slice(i + 1); const end = rest.findIndex((x) => x.startsWith('--')); return end < 0 ? rest : rest.slice(0, end); };
const OUT = listAfter('--out')[0] ?? join(ROOT, 'data');
const UA = { 'User-Agent': process.env.SEC_USER_AGENT || 'L3VLUP Research (contact: suro@l3vlup.com)' };
const INDEX = 'https://www.sec.gov/data-research/sec-markets-data/fails-deliver-data';
/** Two years of half months, and one more so the first week is whole. */
const FILES = 49;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res;
}
async function listed() {
  const html = await (await get(INDEX)).text();
  const seen = new Map();
  for (const m of html.matchAll(/href="([^"]*cnsfails(\d{6}[ab])[^"/]*\.zip)"/gi)) if (!seen.has(m[2])) seen.set(m[2], new URL(m[1], 'https://www.sec.gov').href);
  return [...seen].map(([period, url]) => ({ period, url })).sort((a, b) => a.period.localeCompare(b.period)).slice(-FILES);
}

async function main() {
  const offline = listAfter('--files');
  const latestPath = join(OUT, 'official-closes.auto.json');
  const dir = join(OUT, 'official-closes');
  const held = !argv.includes('--rebuild') && existsSync(latestPath) ? heldWhole(JSON.parse(readFileSync(latestPath, 'utf8'))) : null;
  const periods = new Set(held?.periods ?? []);

  let files = offline.length ? offline.map((f) => ({ period: /(\d{6}[ab])/.exec(f)?.[1] ?? f, path: f })) : await listed();
  if (!files.length) throw new Error('the SEC page lists no fails-to-deliver files');
  // A half month older than one already folded in cannot be folded after it.
  const newest = [...periods].sort().at(-1) ?? '';
  files = files.filter((f) => f.period > newest);
  if (!files.length) { console.log(`nothing newer than ${newest}; nothing written`); return; }

  const list = listAfter('--symbols')[0];
  const tickers = withMarkets(tickerRows(list ? JSON.parse(readFileSync(list, 'utf8')) : await (await get('https://www.sec.gov/files/company_tickers_exchange.json')).json()));
  const names = listedSymbols(tickers);
  const exchange = onExchange(tickers);
  if (names.size < 3000) throw new Error(`only ${names.size} listed symbols: the SEC ticker file looks wrong`);
  if (exchange.size < 3000) throw new Error(`only ${exchange.size} symbols on an exchange: the SEC ticker file looks wrong`);

  let store = held ? restore(held, existsSync(dir) ? readdirSync(dir).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8'))) : []) : {};
  const market = [];
  for (const f of files) {
    // One unreadable half month stops the run: a hole in the middle would look like a quiet stock.
    const buf = f.path ? readFileSync(f.path) : Buffer.from(await (await get(f.url)).arrayBuffer());
    const rows = parseFails(unzipFirst(buf)).flatMap(([s, d, p]) => { const t = names.get(s.replace(/[.\-]/g, '')); return t ? [[t, d, p]] : []; });
    if (rows.length < 5000) throw new Error(`${f.period}: only ${rows.length} priced rows`);
    fold(store, rows);
    market.push(...rows.filter(([s]) => MARKETS.includes(s)));
    periods.add(f.period);
    console.log(`  ${f.period}: ${rows.length.toLocaleString()} closes`);
    if (!f.path) await wait(500);
  }
  const asOf = Object.values(store).reduce((m, r) => (r.d > m ? r.d : m), '');
  store = trim(store, asOf);
  const meta = {
    generatedAt: new Date().toISOString(),
    asOf,
    source: { name: 'SEC fails-to-deliver data', url: INDEX, note: 'Closing prices as published beside each record. The SEC does not guarantee their accuracy. Not adjusted for splits or dividends.' },
  };
  const markets = marketCloses(held?.markets, market, asOf);
  const without = MARKETS.filter((m) => !markets[m].length);
  if (without.length) throw new Error(`no closes for ${without.join(', ')}: a beta against them would be refused`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(latestPath, JSON.stringify(latestFile(store, { ...meta, periods: [...periods].sort().slice(-FILES) }, markets, exchange)));
  for (const [letter, sh] of Object.entries(shards(store, meta))) writeFileSync(join(dir, `${letter}.auto.json`), JSON.stringify(sh));
  console.log(`${Object.keys(store).length.toLocaleString()} symbols, latest close ${asOf}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
