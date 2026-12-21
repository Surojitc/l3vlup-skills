/**
 * tal.net board and deadline parsing.
 *
 * The markup is lifted from the live Morgan Stanley board. This is the only
 * HTML parser in the collector, so the fixture matters more than usual: it is
 * the thing that tells us the page changed shape before the tracker quietly
 * empties out.
 */
import { isTalnetBoardDate, isTalnetGate, parseTalnetBoard, parseTalnetBoardDate, parseTalnetDeadline, talnetBoardUrl, talnetTitlePlace } from '../../lib/talnet.mjs';
import { isKnownPlace, placeInTitle } from '../sync-ats.mjs';

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`}`);
  ok ? pass++ : fail++;
};

const NOW = new Date('2026-08-30T00:00:00Z');

// --- the URL --------------------------------------------------------------
eq('board url', talnetBoardUrl('morganstanley.tal.net'),
   'https://morganstanley.tal.net/vx/lang-en-GB/mobile-0/appcentre-ext/brand-4/candidate/jobboard/vacancy/1/adv/');
eq('brand is overridable', talnetBoardUrl('x.tal.net', 'brand-2').includes('/brand-2/'), true);
eq('no host, no url', talnetBoardUrl(''), null);

// --- real board markup, trimmed to two rows -------------------------------
const BOARD = `
<table>
<tr>
  <td class="comm_list_tbody">
    <a class="subject" href="https://morganstanley.tal.net/vx/lang-en-GB/mobile-0/brand-2/xf-5f2c6550f46e/candidate/so/pm/1/pl/1/opp/21829-2027-Investment-Banking-Off-Cycle-Internship-Frankfurt-or-Munich/en-GB">
      2027 Investment Banking Off-Cycle Internship (Frankfurt or Munich)                      </a>
  </td>
  <td class="comm_list_tbody">
    Frankfurt                    </td>
</tr>
<tr>
  <td class="comm_list_tbody">
    <a class="subject" href="https://morganstanley.tal.net/vx/x/opp/21851-2027-Wealth-Management/en-GB">
      2027 Wealth Management Full-time Branch Analyst Program (Atlanta) &amp; more</a>
  </td>
  <td class="comm_list_tbody">Atlanta</td>
</tr>
</table>`;

{
  const rows = parseTalnetBoard(BOARD);
  eq('both rows parsed', rows.length, 2);
  eq('id comes off the opp path', rows[0].id, '21829');
  eq('title is collapsed and trimmed', rows[0].title,
     '2027 Investment Banking Off-Cycle Internship (Frankfurt or Munich)');
  eq('location comes from the next cell', rows[0].location, 'Frankfurt');
  eq('entities are decoded', rows[1].title,
     '2027 Wealth Management Full-time Branch Analyst Program (Atlanta) & more');
}

// Tenants render each anchor twice, once for the desktop table and once for
// mobile. Counting anchors gives double the real number of roles.
{
  const rows = parseTalnetBoard(BOARD + BOARD);
  eq('duplicate anchors are deduped on id', rows.length, 2);
}

eq('junk input yields nothing', parseTalnetBoard('<html>no board</html>'), []);
eq('non-string input yields nothing', parseTalnetBoard(null), []);

// --- the gate must not read as an empty board -----------------------------
// Nomura served 113KB of board in the morning and the interstitial by the
// afternoon. Parsed naively that is zero rows, which is indistinguishable from
// a firm with nothing open, so the caller has to be able to tell.
eq('the interstitial is detected by wording',
   isTalnetGate('<html><body>We just need to confirm you\'re a real person</body></html>'), true);
eq('  …and by its size when reworded', isTalnetGate('<html>' + 'x'.repeat(4000) + '</html>'), true);
eq('a real board is not a gate', isTalnetGate(BOARD + 'x'.repeat(12000)), false);
eq('a short page that still holds rows is not a gate', isTalnetGate(BOARD), false);
eq('a non-string is treated as a gate', isTalnetGate(null), true);

// --- deadlines, which are day-first ---------------------------------------
// This is the whole reason the date is not handed to `new Date()`: it reads
// "30/09/2026" as invalid, and "05/09/2026" as 9 May. A transposed deadline is
// the one error that must never reach a page.
eq('a stated deadline with a time', parseTalnetDeadline('Deadline: 30/09/2026, 23:55', { now: NOW }), '2026-09-30');
eq('day-first, not month-first', parseTalnetDeadline('Deadline: 05/09/2026', { now: NOW }), '2026-09-05');
eq('an impossible day-month pair is refused', parseTalnetDeadline('Deadline: 31/02/2026', { now: NOW }), undefined);
eq('a month over 12 is refused', parseTalnetDeadline('Deadline: 01/13/2026', { now: NOW }), undefined);
eq('a deadline that has passed is refused', parseTalnetDeadline('Deadline: 01/01/2020', { now: NOW }), undefined);
eq('a placeholder years out is refused', parseTalnetDeadline('Deadline: 01/01/2031', { now: NOW }), undefined);
eq('today still counts', parseTalnetDeadline('Deadline: 30/08/2026', { now: NOW }), '2026-08-30');
eq('no deadline on the page', parseTalnetDeadline('<p>Apply now</p>', { now: NOW }), undefined);
eq('non-string input', parseTalnetDeadline(undefined, { now: NOW }), undefined);
// The real markup has it inside an attribute, not as visible text.
eq('found inside an attribute', parseTalnetDeadline('<meta content="Deadline: 30/09/2026, 23:55" />', { now: NOW }), '2026-09-30');

// --- the card layout (L.E.K., read 25 November 2026) ----------------------
// The same board rendered as cards: the link in an <h3>, the location in a
// labelled div, and no </tr> anywhere. The table pattern matches none of it.
eq('appcentre is overridable', talnetBoardUrl('lek.tal.net', 'brand-2', 'appcentre-1'),
   'https://lek.tal.net/vx/lang-en-GB/mobile-0/appcentre-1/brand-2/candidate/jobboard/vacancy/1/adv/');
const CARDS = `
<ul>
<li class="candidate-opp-tile" data-oppid="4139" data-title="Madrid Office - Generalist Associate Intern (m/f/d) - March 2027 (6 months)">
  <div class="candidate-opp-row">
    <h3 class="candidate-opp-field-2">
      <a class="subject" href="https://lek.tal.net/vx/lang-en-GB/mobile-0/appcentre-1/brand-2/candidate/so/pm/1/pl/1/opp/4139-Madrid-Office-Generalist-Associate-Intern-m-f-d-March-2027-6-months/en-GB">
        Madrid Office - Generalist Associate Intern (m/f/d) - March 2027 (6 months)                    </a>
    </h3>
    <div class="candidate-opp-field-3"><span class="candidate-opp-field-label">Location:</span> Madrid</div>    <div class="candidate-opp-field-4"><span class="candidate-opp-field-label">Closing Date:</span> 27 Nov 2026 23:55 GMT</div>
  </div>
</li>
<li class="candidate-opp-tile" data-oppid="4120" data-title="London Office - Summer Associate 2027">
  <div class="candidate-opp-row">
    <h3 class="candidate-opp-field-2">
      <a class="subject" href="https://lek.tal.net/vx/lang-en-GB/mobile-0/appcentre-1/brand-2/candidate/so/pm/1/pl/1/opp/4120-London-Office-Summer-Associate-2027/en-GB">
        London Office - Summer Associate 2027      </a>
    </h3>
    <div class="candidate-opp-field-3"><span class="candidate-opp-field-label">Location:</span> London</div>
  </div>
</li>
</ul>`;
const cards = parseTalnetBoard(CARDS);
eq('both cards read', cards.map((c) => c.id), ['4139', '4120']);
eq('a card title is trimmed', cards[1].title, 'London Office - Summer Associate 2027');
eq('a card location comes from its own labelled div', cards.map((c) => c.location), ['Madrid', 'London']);
eq('the card layout is not a gate', isTalnetGate(CARDS.repeat(20)), false);


// --- a board with a deadline column and no location (Moelis, 20 December 2026)
const DEADLINE_BOARD = `<table><thead><tr><th class="comm_list_thead">Title</th><th class="comm_list_thead">Application Deadline</th></tr></thead><tbody>
<tr class="opp_522 search_res details_row" data-oppid="522"><td class="comm_list_tbody">
<a class="subject" href="https://moelis-careers.tal.net/vx/lang-en-GB/mobile-0/appcentre-1/brand-4/candidate/so/pm/1/pl/2/opp/522-2028-Summer-Analyst-Investment-Banking-Shareholder-Advisory-Los-Angeles/en-GB">
2028 Summer Analyst, Investment Banking - Shareholder Advisory (Los Angeles)</a></td>
<td class="comm_list_tbody">31 Dec 2026</td></tr>
<tr class="opp_509 search_res details_row" data-oppid="509"><td class="comm_list_tbody">
<a class="subject" href="https://moelis-careers.tal.net/vx/lang-en-GB/mobile-0/appcentre-1/brand-4/candidate/so/pm/1/pl/2/opp/509-2028-Summer-Analyst-Investment-Banking-Capital-Markets-New-York-City/en-GB">
2028 Summer Analyst, Investment Banking - Capital Markets - New York City</a></td>
<td class="comm_list_tbody">3 Jan 2027</td></tr></tbody></table>`;
const BOARD_NOW = new Date('2026-12-20T06:00:00Z');
const dated = parseTalnetBoard(DEADLINE_BOARD);
eq('a deadline-column board yields its rows', dated.map((r) => r.id), ['522', '509']);
eq('a date cell is never taken for a location', dated.map((r) => r.location), ['', '']);
eq('the date cell is kept as the deadline text', dated.map((r) => r.deadlineText), ['31 Dec 2026', '3 Jan 2027']);
eq('board dates read as ISO dates', dated.map((r) => parseTalnetBoardDate(r.deadlineText, { now: BOARD_NOW })), ['2026-12-31', '2027-01-03']);
eq('a past board date is not a deadline', parseTalnetBoardDate('19 Dec 2026', { now: BOARD_NOW }), undefined);
eq('an impossible board date is not a deadline', parseTalnetBoardDate('31 Feb 2027', { now: BOARD_NOW }), undefined);
eq('a placeholder years out is not a deadline', parseTalnetBoardDate('1 Jan 2030', { now: BOARD_NOW }), undefined);
eq('a place is not a date', isTalnetBoardDate('New York City'), false);
eq('September spelled Sept reads', parseTalnetBoardDate('5 Sept 2027', { now: BOARD_NOW }), '2027-09-05');
eq('the board number is part of the URL', talnetBoardUrl('moelis-careers.tal.net', 'brand-4', 'appcentre-ext', 2),
  'https://moelis-careers.tal.net/vx/lang-en-GB/mobile-0/appcentre-ext/brand-4/candidate/jobboard/vacancy/2/adv/');
eq('board 1 stays the default', talnetBoardUrl('x.tal.net').endsWith('/vacancy/1/adv/'), true);
eq('a nonsense board number falls back to 1', talnetBoardUrl('x.tal.net', 'brand-4', 'appcentre-ext', 'two').endsWith('/vacancy/1/adv/'), true);
eq('the place in a title', ['2028 Summer Analyst, Investment Banking - Shareholder Advisory (Los Angeles)', '2028 Summer Analyst, Investment Banking - Capital Markets - New York City', 'Q1 2028 Internship Programme (Frankfurt)'].map((t) => talnetTitlePlace(t, isKnownPlace)), ['Los Angeles', 'New York City', 'Frankfurt']);
eq('a start month in brackets is not a place', talnetTitlePlace('EMEA 2027 Off-Cycle Intern, Paris (July Start)', isKnownPlace), 'Paris');
eq('a team is not a place', talnetTitlePlace('Off-Cycle Internship - Generalist Team', isKnownPlace), '');
eq('with no predicate nothing is a place', talnetTitlePlace('Analyst - London'), '');
eq('a city inside a phrase', placeInTitle('Milan Off-Cycle Internship – Generalist Team (July - December 2027)'), 'Milan');
eq('a city inside a programme name', placeInTitle('2027 Investment Banking Off-Cycle Internship Programme Paris - Generalist Team (January start)'), 'Paris');
eq('no place gives nothing', placeInTitle('Leveraged Finance 2027 Summer Analyst Programme'), '');

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
