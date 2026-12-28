// The SEC's closing prices: which session a row belongs to, what is refused,
// and that reading file by file gives what one pass gives.
//   node scripts/__tests__/official-closes.test.mjs
import { BREAK_RATIO, exchangeHolidays, fold, isSession, latestFile, heldWhole, listedSymbols, marketCloses, onExchange, parseFails, previousSession, restore, shards, tickerRows, trim, withMarkets } from '../../lib/official-closes.mjs';

let failed = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) failed += 1; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`}`); };

// The exchange's published calendars for these years.
eq('2026 holidays', [...exchangeHolidays(2026)].sort(), ['2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25']);
eq('2025 holidays', [...exchangeHolidays(2025)].sort(), ['2025-01-01', '2025-01-20', '2025-02-17', '2025-04-18', '2025-05-26', '2025-06-19', '2025-07-04', '2025-09-01', '2025-11-27', '2025-12-25']);
eq('a Saturday New Year is not moved', [...exchangeHolidays(2028)].sort()[0], '2028-01-17');
eq('the day of mourning in January 2025', isSession('2025-01-09'), false);
eq('a Monday row is Friday’s close', previousSession('2026-11-16'), '2026-11-13');
eq('after Veterans Day: the exchange traded, the banks did not', previousSession('2026-11-12'), '2026-11-11');
eq('after Columbus Day, the same', previousSession('2026-10-13'), '2026-10-12');
eq('after Thanksgiving', previousSession('2026-11-27'), '2026-11-25');

const H = 'SETTLEMENT DATE|CUSIP|SYMBOL|QUANTITY (FAILS)|DESCRIPTION|PRICE';
const file = (...rows) => [H, ...rows, 'Trailer record count 9', 'Trailer total quantity of shares 9'].join('\r\n');
eq('a row is a symbol, a session and a price, and no CUSIP', parseFails(file('20261112|037833100|AAPL|10|APPLE INC|355.78')), [['AAPL', '2026-11-11', 355.78]]);
eq('no price, a zero, a bad symbol and the trailer are left out', parseFails(file('20261112|1|AAA|10|A|.', '20261112|1|AAA|10|A|0', '20261112|1||10|A|5', '20261112|1|9AB|1|A|5')), []);
eq('a bar inside the description', parseFails(file('20261112|1|AAA|10|A|B CORP|5')), [['AAA', '2026-11-11', 5]]);
let threw = ''; try { parseFails('<html>'); } catch (e) { threw = e.message; }
eq('a page that is not the file is refused', threw, 'unexpected header');

const names = listedSymbols([{ ticker: 'BRK-B' }, { ticker: 'AAPL' }, { ticker: 'T-PC' }, { ticker: 'TPC' }, { ticker: 'AB-C' }, { ticker: 'A-BC' }]);
eq('punctuation comes from the SEC’s list', [names.get('BRKB'), names.get('AAPL')], ['BRK-B', 'AAPL']);
eq('a plain symbol keeps its own name', names.get('TPC'), 'TPC');
eq('two punctuated symbols with one stripped form: neither', names.has('ABC'), false);

const obs = [['X', '2026-10-05', 100], ['X', '2026-10-08', 102], ['X', '2026-10-13', 104], ['X', '2026-10-20', 51], ['X', '2026-10-21', 52], ['X', '2026-10-27', 53]];
const one = fold({}, obs).X;
eq('the latest close', [one.p, one.d], [53, '2026-10-27']);
eq('a two-for-one split drops the weeks before it', one.w, [['2026-10-21', 52], ['2026-10-27', 53]]);
eq('and is dated', [one.b, one.u], ['2026-10-20', false]);
eq('a break nothing has followed is unconfirmed', fold({}, obs.slice(0, 4)).X.u, true);
eq('one price a week, its last', fold({}, obs.slice(0, 3)).X.w, [['2026-10-08', 102], ['2026-10-13', 104]]);
eq('a 28% fall is a move, not a break', fold({}, [['Y', '2026-10-05', 100], ['Y', '2026-10-06', 72]]).Y.b, null);
eq('a three-for-two split is caught', [BREAK_RATIO < 1.5, 1 / BREAK_RATIO > 2 / 3], [true, true]);
eq('an older row never replaces a newer one', fold(fold({}, [['Z', '2026-10-06', 9]]), [['Z', '2026-10-05', 8]]).Z.p, 9);

const meta = { generatedAt: 'now', asOf: '2026-10-27' };
const cut = (st) => trim(st, '2026-10-27');
const through = () => { const s = fold({}, obs.slice(0, 3)); return fold(restore(latestFile(s, meta), Object.values(shards(s, meta))), obs.slice(3)); };
eq('file by file equals one pass', cut(through()), cut(fold({}, obs)));
eq('a symbol unseen for two years is dropped', Object.keys(trim(fold({}, [['OLD', '2024-01-05', 5], ...obs]), '2026-10-27')), ['X']);
const sh = shards(cut(fold({}, obs)), meta).X;
eq('a shard carries its own calendar', sh.symbols.X.map(([i, p]) => [sh.calendar[i], p]), one.w);
eq('no published row carries a CUSIP', /cusip/i.test(JSON.stringify([latestFile(cut(fold({}, obs)), meta), sh])), false);
eq('index funds are kept daily, new over held, inside the window', marketCloses({ SPY: [['2024-01-02', 1], ['2026-10-05', 700]] }, [['SPY', '2026-10-06', 705], ['X', '2026-10-06', 1], ['SPY', '2026-10-05', 701], ['VGK', '2026-10-06', 90]], '2026-10-27'), { SPY: [['2026-10-05', 701], ['2026-10-06', 705]], VGK: [['2026-10-06', 90]], EWU: [], EWJ: [], ACWI: [] });

const tickers = tickerRows({ fields: ['cik', 'name', 'ticker', 'exchange'], data: [[1, 'X', 'X', 'NYSE'], [2, 'Q', 'Q', 'Nasdaq'], [3, 'O', 'OTCX', 'OTC'], [4, 'N', 'NONE', null]] });
eq('only named exchanges count as one', [...onExchange(tickers)], ['X', 'Q']);
let moved = ''; try { tickerRows({ fields: ['cik'], data: [] }); } catch (e) { moved = e.message; }
eq('a ticker file with other columns is refused', moved, 'the SEC ticker file has changed its columns');
const kinds = latestFile(fold({}, [['X', '2026-10-05', 10], ['OTCX', '2026-10-05', 2], ['NONE', '2026-10-05', 3]]), meta, {}, onExchange(tickers));
eq('an over-the-counter price is marked, and so is an unknown venue', [kinds.symbols.X[4], kinds.symbols.OTCX[4], kinds.symbols.NONE[4]], [0, 1, 1]);
eq('the file says each kind is not a current quote', Object.values(kinds.priceKinds).every((t) => /Not a current quote/.test(t)), true);
eq('and that the session is worked out', /before the settlement date/.test(kinds.dateBasis), true);

// The first full collection, on 27 December 2026, held SPY and no other fund: the SEC's file does not list them.
const whole = withMarkets([{ ticker: 'SPY', exchange: 'NYSE' }, { ticker: 'X', exchange: 'NYSE' }]);
eq('a fund the ticker file leaves out is still read, once each, as listed', [whole.map((r) => r.ticker), onExchange(whole).has('EWJ'), listedSymbols(whole).get('VGK')], [['SPY', 'X', 'VGK', 'EWU', 'EWJ', 'ACWI'], true, 'VGK']);
const five = Object.fromEntries(['SPY', 'VGK', 'EWU', 'EWJ', 'ACWI'].map((m) => [m, [['2026-10-05', 1]]]));
eq('held files are added to only when every fund is in them', [heldWhole({ markets: five }) !== null, heldWhole({ markets: { ...five, EWJ: [] } }), heldWhole({}), heldWhole(null)], [true, null, null, null]);

if (failed) { console.error(`${failed} failed`); process.exit(1); }
