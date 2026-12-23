/**
 * The filing watch: what a company's own SEC filings say has changed.
 *
 * Pure functions over three things EDGAR publishes: a company's submissions
 * index, the text of an 8-K, and the XML of a Form 4. The script that fetches
 * them is scripts/sync-filing-watch.mjs.
 *
 * WHAT IS KEPT
 *   events   8-K items that report a change (a director or officer, the
 *            auditor, accounts that can no longer be relied on, and so on),
 *            and notices that a report will be late (NT 10-K, NT 10-Q)
 *   reports  days from the period end to the quarterly or annual report,
 *            beside the same report a year earlier
 *   trades   open-market purchases and sales by insiders (Form 4, codes P and
 *            S), one row per filing, code and plan
 *
 * A trade row holds the insider's role and never the person's name: the page
 * is about the company. Grants, option exercises, tax withholding and gifts
 * are not trades at a market price and are not kept. Amended forms (4/A) are
 * not read, because adding one to its original would count a trade twice.
 *
 * Nothing here scores or recommends. The rules that word a leadership filing
 * look for plain verbs in its first lines, and a filing they cannot place is
 * called a leadership change and quoted.
 */

export const EVENT_ITEMS = {
  '1.03': 'bankruptcy',
  '1.05': 'cyber',
  '2.05': 'restructuring',
  '2.06': 'impairment',
  '3.01': 'listing',
  '4.01': 'auditor',
  '4.02': 'non-reliance',
  '5.01': 'control',
  '5.02': 'leadership',
};
export const EVENT_KINDS = [...new Set(Object.values(EVENT_ITEMS)), 'late-report'];
export const EVENT_DAYS = 400;
export const TRADE_DAYS = 180;

const DAY = 86_400_000;
export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
export const daysBefore = (iso, n) => new Date(Date.parse(iso) - n * DAY).toISOString().slice(0, 10);

/** The index's parallel arrays as rows. */
export function rowsOf(submissions) {
  const r = submissions?.filings?.recent;
  if (!r || !Array.isArray(r.form)) return [];
  return r.form.map((form, i) => ({
    form, accession: r.accessionNumber[i], filed: r.filingDate[i], period: r.reportDate[i] || null,
    items: (r.items?.[i] ?? '').split(',').map((x) => x.trim()).filter(Boolean), doc: r.primaryDocument[i],
  }));
}

export function filingUrl(cik, row, raw = false) {
  const doc = raw ? row.doc.replace(/^xsl[^/]*\//, '') : row.doc;
  return `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${row.accession.replace(/-/g, '')}/${doc}`;
}

/** The 8-Ks and late-report notices to keep, newest first. An 8-K with two such items is two events. */
export function eventRows(rows, today) {
  const from = daysBefore(today, EVENT_DAYS);
  const out = [];
  for (const row of rows) {
    if (row.filed < from) continue;
    if (row.form === 'NT 10-K' || row.form === 'NT 10-Q') out.push({ row, kind: 'late-report', item: row.form });
    if (row.form === '8-K') for (const item of row.items) if (EVENT_ITEMS[item]) out.push({ row, kind: EVENT_ITEMS[item], item });
  }
  return out.sort((a, b) => (a.row.filed < b.row.filed ? 1 : a.row.filed > b.row.filed ? -1 : 0));
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', sect: '§', reg: '®', trade: '™' };
export function plainText(html) {
  return String(html)
    .replace(/<ix:header>[\s\S]*?<\/ix:header>/gi, ' ')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/[\s\u00a0\u200b]+/g, ' ')
    .trim();
}

/**
 * The words under one item of an 8-K, without its heading. Null when the item
 * is not found.
 *
 * An item is named in a table of contents, in its own heading and, in a merger
 * closing, in the sentences of its neighbours ("set forth in Item 3.01 of this
 * Current Report"). A heading is followed by a capital letter and a reference
 * is not; of the headings, the one with the longest text under it is the item.
 */
export function itemText(text, item) {
  const heads = [...text.matchAll(/\bitem\s*(\d\.\d\d)\b[\s.:–—-]*(?=[A-Z(“"])/gi)].filter((m) => /[A-Z(“"]/.test(text[m.index + m[0].length] ?? ''));
  let body = '';
  heads.forEach((m, i) => {
    if (m[1] !== item) return;
    const under = text.slice(m.index + m[0].length, heads[i + 1]?.index);
    if (under.length > body.length) body = under;
  });
  // The signature page follows the last item, sometimes after a page number.
  body = body.replace(/\s*(?:-\s?\d+\s?-\s*)?\bSIGNATURES?\b[\s\S]*$/, '');
  if (!body) return null;
  if (item === '5.02') {
    const heading = /^[\s\S]{0,260}?(?:compensatory\s+arrangements?\s+(?:of|with|for)\s+certain\s+(?:executive\s+)?officers|(?:election|appointment|departure)\s+of\s+(?:certain\s+|principal\s+)?(?:directors|officers)(?=[.\s]+(?:\(|on\s|effective|as\s)))[\s.:)]*/i.exec(body);
    if (heading) body = body.slice(heading[0].length);
  } else {
    // Any other heading ends at the first full stop within a line's length.
    const stop = /^[^.]{5,160}\.\s+/.exec(body);
    if (stop && !/\b(?:On|Inc|the)\b/.test(stop[0])) body = body.slice(stop[0].length);
  }
  // Then an enumerator, and a title-case sub-heading before the first sentence.
  body = body.replace(/^(?:(?:and\s*)?\((?:[a-z]|\d)\)[\s.,]*)+/i, '')
    .replace(/^(?:(?:[A-Z0-9][\w’'.-]*|of|and|the|to|for|with|or|in|as)\s+){1,14}?(?=(?:On|Effective)\s+[A-Z])/, '')
    .replace(/\s+([,.;:)”])/g, '$1').replace(/([(“])\s+/g, '$1');
  return body.trim() || null;
}

/** The first sentence or two, to at most `max` characters, cut at a word. */
export function opening(body, max = 280) {
  if (body.length <= max) return body;
  const cut = body.slice(0, max);
  const stop = [...cut.matchAll(/[a-z0-9)”"]\.\s+(?=[A-Z(])/g)].map((m) => m.index + 2).filter((i) => i > 90 && !/\b(?:Inc|Co|Corp|Ltd|Mr|Ms|Mrs|Dr|No|Jr|Sr|St|U\.S)\.$/.test(cut.slice(0, i).trim())).pop();
  return stop ? cut.slice(0, stop).trim() : `${cut.slice(0, cut.lastIndexOf(' ')).replace(/[,;:]$/, '')} …`;
}

const LEAVES = /\b(?:resign(?:ed|s|ation|ing)?|retire(?:d|s|ment)?|retiring|step(?:ped|ping|s)? down|depart(?:ed|s|ing|ure)?|leav(?:e|es|ing) (?:the|his|her|their)|terminat(?:e|ed) (?:without cause|the employment)|passed away|not (?:to )?(?:stand|seek|be standing|be nominated)(?: for)?|ceas(?:e|ed|es) to (?:serve|be)|transition(?:ed|ing|s)? (?:from|out of))\b/i;
const JOINS = /\b(?:appoint(?:ed|s|ment|ing)?|elect(?:ed|s|ion)?|named|promot(?:ed|ion)|hired|reinstated|assum(?:e|ed|es|ing) the role|will (?:join|become|succeed)|succeeding|(?<!be )designated)\b/i;
const PAY = /\b(?:compensat(?:ion|ory)|bonus(?:es)?|incentive|awards?|equity plan|stock (?:purchase )?plan|severance|base salar(?:y|ies)|stock units|retention|employment agreement|letter agreement)\b/i;

/** What a leadership filing's opening words say happened: any of leaves, joins; else pay; else nothing. */
export function leadershipChange(body) {
  // "until her earlier death, resignation, disqualification or removal" is how every appointment ends.
  const lead = body.slice(0, 1100)
    .replace(/\buntil\s+(?:his|her|their|such|the\s+earlier|a\s+successor)[^.]*?(?:removal|qualified|retirement)\b/gi, ' ')
    .replace(/\bearlier\s+(?:of\s+)?(?:his|her|their)?\s*(?:death|resignation|retirement)[^.;]*/gi, ' ')
    // The item's own title, quoted back, and a committee's name are not events.
    .replace(/\b(?:appointments?|elections?|departures?) of (?:certain |principal )?(?:directors|officers)\b/gi, ' ');
  // A body that approves pay, and names nobody coming or going while it does, is about pay,
  // whatever the plan's terms go on to say about a termination or an appointment.
  const end = lead.search(/[a-z0-9)]\.\s+[A-Z]/);
  const first = lead.slice(0, Math.min(end > 60 ? end + 1 : 400, 400));
  if (PAY.test(first) && /\b(?:committee|stockholders?|shareholders?|shareowners?|board|directors)\b[\s\S]*\b(?:approved|adopted|amended|granted)\b/i.test(first) && !LEAVES.test(first) && !JOINS.test(first)) return ['pay'];
  const opening = lead.slice(0, 700);
  const out = [];
  if (LEAVES.test(opening)) out.push('leaves');
  if (JOINS.test(opening)) out.push('joins');
  if (!out.length && PAY.test(opening)) out.push('pay');
  return out;
}

const REPORT_FORMS = new Set(['10-Q', '10-K', '20-F']);
/** The latest quarterly and annual reports beside the same report a year before. */
export function reportTiming(rows, limit = 5) {
  const reports = rows.filter((r) => REPORT_FORMS.has(r.form) && r.period).map((r) => ({ ...r, days: daysBetween(r.period, r.filed) }));
  return reports.slice(0, limit).map((r) => {
    const before = reports.find((x) => x.form === r.form && Math.abs(daysBetween(x.period, r.period) - 365) <= 10);
    return { form: r.form, period: r.period, filed: r.filed, days: r.days, daysYearBefore: before ? before.days : null, accession: r.accession, doc: r.doc };
  });
}

const tag = (xml, name) => new RegExp(`<${name}>\\s*([\\s\\S]*?)\\s*</${name}>`).exec(xml)?.[1] ?? null;
const value = (xml, name) => { const o = tag(xml, name); return o === null ? null : (tag(o, 'value') ?? o).trim(); };
const num = (s) => { if (s === null || s === '') return null; const n = Number(String(s).replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
const flag = (xml, name) => /^(?:1|true)$/i.test((tag(xml, name) ?? '').trim());

/** Whether a Form 4 is about the shares of company `cik`. A document that is not a form is not about another company. */
export const isAbout = (xml, cik) => !/<ownershipDocument>/.test(xml) || Number(tag(xml, 'issuerCik')) === Number(cik);

/** A title as filed, out of capitals: "EXECUTIVE VP, GENERAL COUNSEL" is not shouted on the page. */
const roleName = (t) => {
  const s = t.slice(0, 60).trim();
  const calm = /[a-z]/.test(s) ? s : s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/\b(?:Vp|Svp|Evp|Ceo|Cfo|Coo|Cto|Gc|Us|Uk)\b/g, (c) => c.toUpperCase());
  return calm.charAt(0).toUpperCase() + calm.slice(1);
};

/**
 * A Form 4's open-market trades in the shares of company `cik`, one row per
 * code. [] for a form with none; null for a document that is not one.
 *
 * The issuer is checked because a company's index also lists the forms it
 * files as a holder of somebody else: a bank's bond funds, a company's stake in
 * a partner. Read without the check, those were 1 in 3 of the "purchases".
 */
export function form4Trades(xml, cik) {
  if (!/<ownershipDocument>/.test(xml)) return null;
  if (!isAbout(xml, cik)) return [];
  const rel = tag(xml, 'reportingOwnerRelationship') ?? '';
  const title = plainText(tag(rel, 'officerTitle') ?? '');
  const role = flag(rel, 'isOfficer') ? (title && !/^see remarks/i.test(title) ? roleName(title) : 'Officer') : flag(rel, 'isDirector') ? 'Director' : flag(rel, 'isTenPercentOwner') ? 'Holder of over 10%' : 'Other insider';
  const owner = (tag(xml, 'rptOwnerCik') ?? '').trim();
  const byCode = new Map();
  for (const row of xml.match(/<nonDerivativeTransaction>[\s\S]*?<\/nonDerivativeTransaction>/g) ?? []) {
    const code = (tag(row, 'transactionCode') ?? '').trim().toUpperCase();
    if (code !== 'P' && code !== 'S') continue;
    const shares = num(value(row, 'transactionShares'));
    const price = num(value(row, 'transactionPricePerShare'));
    const date = (value(row, 'transactionDate') ?? '').slice(0, 10);
    if (shares === null || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const t = byCode.get(code) ?? { code, date, shares: 0, value: 0, priced: true };
    t.shares += shares; t.date = date > t.date ? date : t.date;
    if (price === null || price === 0) t.priced = false; else t.value += shares * price;
    byCode.set(code, t);
  }
  const plan = flag(xml, 'aff10b5One');
  return [...byCode.values()].map(({ priced, ...t }) => ({ ...t, shares: Math.round(t.shares), value: priced ? Math.round(t.value) : null, role, owner, plan }));
}
