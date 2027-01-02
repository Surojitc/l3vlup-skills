// Shared parsing and classification for the board-book index.
//
// Kept apart from the collector so the pieces that make judgements (which
// exhibit is a deck, what sector a code means, what a buyer's name says about
// the buyer) can be tested without touching the network.

// ── The form index ──────────────────────────────────────────────────────────

/** The two forms the index lists a going-private statement under. */
export const DECK_FORMS = new Set(['SC 13E3', 'SC 13E3/A']);

const INDEX_ROW = /^(.{12})(.*?)\s+(\d{1,10})\s+(\d{4}-\d{2}-\d{2}|\d{8})\s+(edgar\/data\/\d+\/(\S+?)\.txt)\s*$/;

/**
 * One EDGAR form index, quarterly (`full-index/2012/QTR4/form.idx`, dated
 * 2012-10-15) or daily (`daily-index/2012/QTR4/form.20121015.idx`, dated
 * 20121015), to its going-private rows. `rows` counts every filing of any form
 * the file lists, because the count is how an empty quarter is told from a
 * file served with its header and nothing under it: on 5 December 2026 EDGAR
 * answered 200 for the 2012 Q2, Q3 and Q4 quarterly indexes, every one of
 * them (form, master, company, crawler, compressed or not) a header with no
 * rows, while the daily indexes for the same quarters were whole. Read as it
 * came, that is a year with no take-privates in it, said by nothing.
 *
 * The row is read from the right, as fixed-width columns are: file, date, CIK,
 * and the name before them, since a company name carries spaces and digits.
 */
export function parseFormIndex(text, forms = DECK_FORMS) {
  let rows = 0;
  const filings = [];
  for (const line of String(text ?? '').split('\n')) {
    const m = line.match(INDEX_ROW);
    if (!m) continue;
    rows += 1;
    const form = m[1].trim().toUpperCase();
    if (!forms.has(form)) continue;
    const d = m[4].replace(/-/g, '');
    filings.push({
      form,
      cik: m[3].padStart(10, '0'),
      filed: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`,
      accession: m[6],
      fallbackName: m[2].trim(),
    });
  }
  return { rows, filings };
}

/**
 * The index prints a jointly filed statement once per filing person, so one
 * Schedule 13E-3 arrives as several rows: the company, the vehicle, the
 * sponsor, a named holder. They are one filing, read once, with every CIK it
 * was listed under kept so the subject is chosen the same way whichever row
 * came first (2010 to 2013: 1,485 rows, 1,327 filings).
 */
export function uniqueFilings(list) {
  const byAccession = new Map();
  for (const f of list) {
    const seen = byAccession.get(f.accession);
    if (!seen) byAccession.set(f.accession, { ...f, ciks: [...(f.ciks ?? [f.cik])] });
    else for (const c of f.ciks ?? [f.cik]) if (!seen.ciks.includes(c)) seen.ciks.push(c);
  }
  return [...byAccession.values()];
}

/** The day after a quarter's last, as YYYY-MM-DD. */
function quarterAfter(year, quarter) {
  return quarter === 4 ? `${year + 1}-01-01` : `${year}-${String(quarter * 3 + 1).padStart(2, '0')}-01`;
}

/**
 * What a quarter's read is worth. The quarterly index is taken when it lists
 * anything; when it lists nothing the daily indexes are read instead, and
 * taken when they list anything. A quarter with no rows in either is only
 * believable while it is still running (the first day of a quarter has no
 * index yet): a closed quarter with no filings of any form has never
 * happened, so the run stops rather than record a quarter as empty and move
 * past it for good.
 */
export function indexOutcome({ year, quarter, quarterlyRows, dailyRows = null, today }) {
  if (quarterlyRows > 0) return 'quarterly';
  if (dailyRows === null) return 'read-daily';
  if (dailyRows > 0) return 'daily';
  return today >= quarterAfter(year, quarter) ? 'refuse' : 'open-and-empty';
}

// ── Header ──────────────────────────────────────────────────────────────────

/**
 * Decode the submission header page. EDGAR shows the SGML as escaped text,
 * so the tags only exist once entities are decoded, and stripping markup
 * before decoding deletes exactly the tags wanted.
 */
export function decodeHeader(html) {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function companyBlock(text) {
  const name = text.match(/COMPANY CONFORMED NAME:\s*(.+)/)?.[1]?.trim() ?? '';
  const cik = text.match(/CENTRAL INDEX KEY:\s*(\d+)/)?.[1]?.padStart(10, '0') ?? null;
  const sicLine = text.match(/STANDARD INDUSTRIAL CLASSIFICATION:\s*(.+)/)?.[1]?.trim() ?? '';
  const sic = sicLine.match(/\[(\d{4})\]/)?.[1] ?? null;
  const sicDescription = sicLine.replace(/\s*\[\d{4}\]\s*$/, '').trim() || null;
  const state = text.match(/STATE OF INCORPORATION:\s*(\S+)/)?.[1] ?? null;
  return { name, cik, sic, sicDescription, state };
}

/**
 * The parts of a submission header the index uses: the subject company
 * (the target), the filing persons (the buyer side), group members, and
 * every document with the <TYPE> the filer declared.
 */
export function parseHeader(html) {
  const text = decodeHeader(html);
  const headerEnd = text.indexOf('</SEC-HEADER>');
  const head = headerEnd > 0 ? text.slice(0, headerEnd) : text;

  // Sections begin with "SUBJECT COMPANY:" or "FILED BY:" (or "FILER:" on
  // some older submissions) and run to the next such heading.
  const sections = head.split(/\n(?=(?:SUBJECT COMPANY|FILED BY|FILER):)/);
  const subjects = [];
  const filers = [];
  for (const s of sections) {
    if (/^SUBJECT COMPANY:/.test(s)) subjects.push(companyBlock(s));
    else if (/^(FILED BY|FILER):/.test(s)) filers.push(companyBlock(s));
  }

  const groupMembers = [...head.matchAll(/GROUP MEMBERS:\s*(.+)/g)].map((m) => m[1].trim()).filter(Boolean);

  const documents = [];
  const re = /<TYPE>([^\n<]*)\n(?:<SEQUENCE>[^\n]*\n)?<FILENAME>([^\n<]+)(?:\n<DESCRIPTION>([^\n<]*))?/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const file = m[2].trim();
    documents.push({
      type: m[1].trim(),
      file,
      description: (m[3] ?? '').trim(),
      isPdf: /\.pdf$/i.test(file),
    });
  }

  return { subjects, filers, groupMembers, documents };
}

/**
 * The same header for a filing EDGAR serves no `-index-headers.html` for. None
 * of 39 sampled 2010 to 2013 13E-3 filings had one; all 39 from 2014 on did
 * (5 December 2026), so a library reaching back before 2014 listed the deals
 * and found no decks. The filing index page, `{accession}-index.htm`, is served
 * for those years and carries the same facts: a block per party, labelled
 * (Subject), (Filed by) or (Filer), with CIK, SIC and state of incorporation,
 * and a table of every document with the type the filer declared. The
 * `.hdr.sgml` header is not a substitute: EDGAR does not serve it for every
 * filing (Sport Supply Group's 2010 13E-3 answers 404).
 *
 * The page lists the filer's documents; it omits the files EDGAR renders from
 * XBRL (R1.htm, FilingSummary.xml and the like), which no deck is.
 *
 * One fact is lost: the page prints the group members run together with no
 * separator ("ADAM BLUMENFELDCBT HOLDINGS, LLC..."), so they cannot be split
 * without guessing, and the result carries none.
 *
 * The result has the shape `parseHeader` returns.
 */
const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
const unescape = (s) => s.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m]);
const textOf = (s) => unescape(s.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

/** Every document row of a filing index page: Seq, Description, Document, Type, Size. */
export function parseIndexDocuments(html) {
  const documents = [];
  for (const table of html.match(/<table[^>]*class="tableFile"[\s\S]*?<\/table>/g) ?? []) {
    for (const row of table.match(/<tr[^>]*>[\s\S]*?<\/tr>/g) ?? []) {
      const raw = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
      if (raw.length < 4) continue;
      const [, description, , type] = raw.map(textOf);
      // The file from the link, not the cell: the cell adds " iXBRL" to an
      // inline-XBRL document's name.
      const file = unescape(raw[2].match(/href="[^"]*\/([^"/]+)"/)?.[1] ?? '');
      // The complete submission text file has no type; it is not a document.
      if (!type || !file) continue;
      documents.push({ type, file, description, isPdf: /\.pdf$/i.test(file) });
    }
  }
  return documents;
}

export function parseIndexPage(html) {
  const subjects = [];
  const filers = [];
  for (const m of html.matchAll(/<span class="companyName">([\s\S]*?)<\/span>\s*<p class="identInfo">([\s\S]*?)<\/p>/g)) {
    const label = textOf(m[1]);
    const role = label.match(/\((Subject|Filed by|Filer)\)/)?.[1];
    if (!role) continue;
    const ident = textOf(m[2]);
    const party = {
      name: label.replace(/\s*\((?:Subject|Filed by|Filer)\)[\s\S]*$/, '').trim(),
      cik: label.match(/CIK:\s*(\d{1,10})/)?.[1]?.padStart(10, '0') ?? null,
      sic: ident.match(/SIC:\s*(\d{1,4})/)?.[1]?.padStart(4, '0') ?? null,
      // As the submission header writes it: upper case, without the page's
      // "(CF Office: ...)" note.
      sicDescription: ident.match(/SIC:\s*\d{1,4}\s+(.+)$/)?.[1]?.replace(/\s*\(CF Office:[^)]*\)\s*$/, '').trim().toUpperCase() || null,
      state: ident.match(/State of Incorp\.:\s*([A-Z0-9]{2})\b/)?.[1] ?? null,
    };
    (role === 'Subject' ? subjects : filers).push(party);
  }
  return { subjects, filers, groupMembers: [], documents: parseIndexDocuments(html) };
}

/**
 * The company a 13E-3 is about, and the filing persons on the other side.
 *
 * The form index prints one line per joint filer, so the CIK a filing was
 * found under may be the buyer's: Iberdrola's line for its own buyout of
 * Avangrid carries Iberdrola's CIK. The submission header names the subject
 * company outright, and that block, name and CIK together, is the target.
 * Where a combined SC TO-T / SC 13E3 header repeats the subject per form, the
 * copy matching the index line wins; where the header names no subject at all
 * the index line's own CIK stands, as before.
 */
export function subjectOf(header, indexCik, fallbackName = '') {
  // One CIK, or every CIK the index listed the filing under (uniqueFilings).
  const listed = [].concat(indexCik);
  const subjects = header?.subjects ?? [];
  const subject = listed.map((c) => subjects.find((s) => s.cik === c)).find(Boolean) ?? subjects[0] ?? null;
  const cik = subject?.cik ?? listed[0];
  return {
    target: {
      name: (subject?.name || fallbackName || '').trim(),
      cik,
      sic: subject?.sic ?? null,
      sicDescription: subject?.sicDescription ?? null,
      state: subject?.state ?? null,
    },
    // Every filing person but the target is the buyer side.
    filers: (header?.filers ?? []).filter((p) => p.cik !== cik && p.name).map((p) => p.name),
    subjectCik: subject?.cik ?? null,
  };
}

// ── Exhibits ────────────────────────────────────────────────────────────────

/**
 * Schedule 13E-3 letters its exhibits by what they are: (a) offer material,
 * (b) financing, (c) the adviser's own materials, (d) agreements. The letter
 * is the classification. Sequence numbers are as often Roman as Arabic, and
 * requiring one is what keeps "EX-FILING FEES" and a bare "EX-99" out.
 */
export function classifyExhibit(type) {
  const t = type.toUpperCase().replace(/[\s.]/g, '');
  const letter = t.match(/^EX-?(?:99)?[-_]?\(?([A-D])\)?\(?(?:\d+|[IVX]+)\)?/)?.[1] ?? null;
  switch (letter) {
    case 'C': return 'adviser';
    case 'A': return 'offer';
    case 'B': return 'financing';
    case 'D': return 'agreement';
    default: return 'other';
  }
}

// ── Text ────────────────────────────────────────────────────────────────────

export function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|br|td|th)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;|&rsquo;|&lsquo;|&#8217;|&#8216;/g, "'")
    .replace(/&quot;|&ldquo;|&rdquo;|&#8220;|&#8221;/g, '"')
    .replace(/&#8212;|&mdash;/g, ' - ')
    .replace(/&[a-z]+;|&#\d+;/gi, ' ')
    .replace(/[ \t ]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

/**
 * The transaction value from a filing-fee table, in USD millions.
 *
 * Two layouts. Since 2022 the EX-FILING FEES exhibit reads
 * "Transaction Valuation ... Fee Rate ... Amount of Filing Fee ...
 * Fees to Be Paid $ 20,072,133.27 0.00013810 $ 2,771.96". Before that the
 * cover page reads "CALCULATION OF FILING FEE Transaction Valuation* Amount
 * of Filing Fee** $ 535,900,072 $ 69,559.83". In both the first dollar
 * amount after the words "Transaction Valuation" is the value, and the fee
 * that follows is three or four orders of magnitude smaller, which is the
 * check that the right number was taken.
 */
export function parseTransactionValue(text) {
  const at = text.search(/transaction valuation/i);
  if (at < 0) return null;
  const window = text.slice(at, at + 1500);
  const amounts = [...window.matchAll(/\$\s*([\d,]+(?:\.\d+)?)/g)]
    .map((m) => Number(m[1].replace(/,/g, '')))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (amounts.length === 0) return null;
  // Fee tables sometimes lead with "N/A" or a per-share price. Take the first
  // amount that is at least a million and is followed by something far
  // smaller, or failing that the largest amount in the window.
  for (let i = 0; i < amounts.length; i += 1) {
    const v = amounts[i];
    const next = amounts[i + 1];
    if (v >= 1e6 && (next === undefined || next < v / 100)) return Math.round(v / 1e6);
  }
  const max = Math.max(...amounts);
  return max >= 1e6 ? Math.round(max / 1e6) : null;
}

// ── Cover title ─────────────────────────────────────────────────────────────

/**
 * What a banker would call the document, read off its first slide.
 *
 * These exhibits are slide images with the slide's own text laid underneath in
 * white, so the pages are searchable on EDGAR. The first page carries the real
 * title: a code name for the deal, what the document is, who it was prepared
 * for, and the date of the meeting. "EX-99.(C)(4)" tells a reader nothing;
 * "Project Eclipse: discussion materials for the Board of Directors, 21 April
 * 2026" tells them what they are about to open.
 *
 * The read is deliberately narrow. Nothing is quoted verbatim from the cover,
 * because the layer is a soup: the same words arrive letter-spaced ("D I S C U
 * S S I O N"), doubled where two text layers overlap, or run together where a
 * slide's lines were concatenated without a space ("Project ECLIPSEDiscussion
 * Materials"). Instead the phrases a board book actually uses are looked for,
 * spaces removed on both sides so the spacing cannot matter, and the title is
 * rebuilt from the parts that were recognised. A cover that matches nothing
 * yields null, which is the right answer: on this page a wrong name is worse
 * than no name, and the exhibit number is always there to fall back on.
 *
 * Confidentiality boilerplate is never part of a name. It is not stripped
 * afterwards, it is simply never matched: "Privileged & Confidential",
 * "Preliminary Draft", "Subject to Further Review" and the rest are not on
 * the phrase lists, so they cannot reach the title.
 */

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_RE = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

/**
 * What the document is, as the cover says it, with the reading label and how
 * much the phrase carries on its own. A strong phrase names the document by
 * itself. A weak one ("presentation", "materials", "update") is a word every
 * deck uses in its disclaimer, so it only becomes a title when the cover also
 * gave up a code name or the committee it was written for.
 */
const COVER_KINDS = [
  ['nonbindingproposalsummary', 'non-binding proposal summary', 2],
  ['discussionmaterials', 'discussion materials', 2],
  ['discussiondocument', 'discussion document', 2],
  ['presentationmaterials', 'presentation materials', 2],
  ['boardmaterials', 'board materials', 2],
  ['organizationalmaterials', 'organisational materials', 2],
  ['organisationalmaterials', 'organisational materials', 2],
  ['fairnessopinion', 'fairness opinion', 2],
  ['fairnessanalysis', 'fairness analysis', 2],
  ['valuationanalysis', 'valuation analysis', 2],
  ['valuationsummary', 'valuation summary', 2],
  ['preliminaryvaluation', 'preliminary valuation', 2],
  ['financialanalysis', 'financial analysis', 2],
  ['processupdate', 'process update', 2],
  ['proposalresponse', 'proposal response', 2],
  ['situationupdate', 'situation update', 2],
  ['projectupdate', 'project update', 2],
  ['statusupdate', 'status update', 2],
  ['boardupdate', 'board update', 2],
  ['update', 'update', 1],
  ['presentation', 'presentation', 1],
  ['materials', 'materials', 1],
];

/** Who the deck was written for. Longest reading first, so the fuller name wins. */
const COVER_AUDIENCES = [
  ['specialcommitteeoftheboardofdirectors', 'the Special Committee of the Board of Directors'],
  ['specialcommitteeofboardofdirectors', 'the Special Committee of the Board of Directors'],
  ['specialcommitteeofindependentdirectors', 'the Special Committee of Independent Directors'],
  ['independenttransactioncommittee', 'the Independent Transaction Committee'],
  ['transactioncommittee', 'the Transaction Committee'],
  ['specialcommittee', 'the Special Committee'],
  ['auditcommittee', 'the Audit Committee'],
  ['independentcommittee', 'the Independent Committee'],
  ['conflictscommittee', 'the Conflicts Committee'],
  ['strategiccommittee', 'the Strategic Committee'],
  ['independentdirectors', 'the Independent Directors'],
  ['boardofdirectors', 'the Board of Directors'],
];

/**
 * Words that cannot be a deal's code name. A cover reads "Project Eclipse
 * Discussion Materials", and with the spacing as unreliable as it is, the word
 * after "Project" is as likely to be the next thing on the slide as the name.
 *
 * The second half of the list is what a deck calls itself once the code name
 * is out of the way. Advisers write "Project Alpha Supplemental Discussion
 * Materials" and "Project Kona Updated Materials", and without these words a
 * two-word name like "Project Northern Lights" cannot be told apart from a
 * one-word name followed by an adjective.
 */
const NOT_A_CODE_NAME = new Set([
  'discussion', 'materials', 'presentation', 'presentations', 'board', 'directors', 'committee', 'special', 'update',
  'summary', 'overview', 'analysis', 'analyses', 'confidential', 'draft', 'preliminary', 'private', 'strictly',
  'privileged', 'proposal', 'response', 'opinion', 'the', 'and', 'for', 'to', 'of', 'a', 'an', 'is', 'was', 'prepared',
  'project', 'projects', 'team', 'status', 'process', 'situation', 'valuation', 'financial', 'fairness', 'document',
  'documents', 'meeting', 'agenda', 'contents', 'table', 'appendix', 'executive', 'disclaimer',
  'supplemental', 'supplementary', 'updated', 'revised', 'refreshed', 'additional', 'supporting', 'reference',
  'report', 'weekly', 'daily', 'monthly', 'quarterly', 'price', 'pricing', 'finance', 'highly', 'indications',
  'interest', 'further', 'final', 'initial', 'interim', 'current', 'latest', 'review', 'considerations',
  'perspectives', 'illustrative', 'selected', 'summarised', 'summarized',
  ...MONTHS,
]);

/**
 * The readable text of the first page.
 *
 * EDGAR serves the exhibit with its SGML wrapper, so the document opens with
 * the filer's own <TYPE>, <FILENAME> and <DESCRIPTION> lines and then the HTML
 * title, all of which repeat the exhibit number. Those are dropped along with
 * the exhibit tag printed in the corner of the first slide, because none of
 * them is the cover, and a description that repeats "EX-99.(C)(4)" would only
 * teach the reader what they already know.
 */
export function coverText(html) {
  const body = html.includes('<TEXT>') ? html.slice(html.indexOf('<TEXT>') + 6) : html;
  let text = stripHtml(body);
  text = text.replace(/^(?:\s*(?:EX(?:HIBIT)?[^\n]{0,120}|\d{1,3}|[\w.-]+\.html?)\n)+/i, '');
  text = text.replace(/\bexhibit\s*(?:99)?\s*\.?\s*[-(]\s*[a-d]\s*\)?\s*[-(]?\s*[\divxlc]+\s*\)?(?:\s*\(\s*[a-z]\s*\))?/gi, ' ');
  text = text.replace(/\bexhibit\s*(?:99)?\s*\.?\s*\(?\s*[a-d]\s*\)\s*/gi, ' ');
  return text.replace(/\s+/g, ' ').trim().slice(0, 900);
}

/**
 * Letters and digits only, with each kept character's index back into the
 * source. Taking the spacing out is what makes "D I S C U S S I O N M AT E R I
 * A L S" and "ECLIPSEDiscussion" the same string to match against; the index
 * map is what lets a match be placed back on the page afterwards.
 */
function flattenText(s) {
  let flat = '';
  const map = [];
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i].toLowerCase();
    if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) {
      flat += c;
      map.push(i);
    }
  }
  return { flat, map };
}

/** The earliest phrase from a table, the longest reading winning a tie. */
function firstPhrase(flat, table) {
  let best = null;
  for (const row of table) {
    const at = flat.indexOf(row[0]);
    if (at < 0) continue;
    if (!best || at < best.at || (at === best.at && row[0].length > best.len)) {
      best = { at, len: row[0].length, label: row[1], strength: row[2] ?? 0 };
    }
  }
  return best;
}

const titleCase = (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
// A slide's own dashes come through as a run ("Project Kernel---Discussion"),
// while a name like Shangri-la keeps its single one.
const trimWord = (w) => (w ?? '').replace(/^[^A-Za-z]+/, '').split(/-{2,}/)[0].replace(/[^A-Za-z'’-]+$/, '').replace(/-+$/, '');

/** "ECLIPSEDiscussion" is a code name and the next line, run together. */
function splitRunOn(token) {
  return token.match(/^([A-Z][A-Z0-9]+)(?=[A-Z][a-z])/)?.[1]
    ?? token.match(/^([A-Z][a-z]+)(?=[A-Z])/)?.[1]
    ?? token;
}

function isCodeName(name) {
  if (!/^[A-Za-z][A-Za-z'’-]{2,19}$/.test(name)) return false;
  return !NOT_A_CODE_NAME.has(name.toLowerCase());
}

/**
 * The deal's code name and where it sits on the page. Advisers give every
 * live deal one, and it is the single most recognisable thing on the cover.
 * A second word is taken only for the "Project Northern Lights" shape: both
 * words capitalised the same way, and the word after them one that belongs to
 * the document's own description rather than to the name.
 */
export function findProjectName(text) {
  const m = text.match(/\bproject\s+(\S+)(?:\s+(\S+))?(?:\s+(\S+))?/i);
  if (!m) return null;
  const one = splitRunOn(trimWord(m[1]));
  if (!isCodeName(one)) return null;
  const two = trimWord(m[2]);
  const three = trimWord(m[3]);
  const pair = /^[A-Z][a-z]+$/.test(one) && /^[A-Z][a-z]+$/.test(two) && isCodeName(two)
    && (three === '' || NOT_A_CODE_NAME.has(three.toLowerCase()));
  return { name: pair ? `${titleCase(one)} ${titleCase(two)}` : titleCase(one), at: m.index };
}

/**
 * The date on the cover, as the day the board saw the materials.
 *
 * A cover can carry more than one: the meeting date next to the title, a
 * stale date left in the template, a projection year in a footnote. The one
 * printed with the title is the one wanted, so the search prefers the first
 * date after the title and only falls back to the nearest one before it.
 * Anything later than the filing date is a misread and is dropped.
 */
export function findCoverDate(text, { anchor = 0, filedOn = null } = {}) {
  const found = [];
  const add = (at, y, m, d) => {
    if (!(y >= 1995 && y <= 2100) || m < 1 || m > 12) return;
    if (d !== null && (d < 1 || d > 31)) return;
    found.push({ at, y, m, d });
  };
  const monthNumber = (s) => MONTHS.findIndex((m) => m.startsWith(s.toLowerCase().replace('.', '').slice(0, 3))) + 1;

  for (const m of text.matchAll(new RegExp(`\\b(${MONTH_RE})\\.?\\s+(\\d{1,2})\\s*(?:st|nd|rd|th)?\\s*,?\\s*(\\d{4})\\b`, 'gi'))) {
    add(m.index, Number(m[3]), monthNumber(m[1]), Number(m[2]));
  }
  for (const m of text.matchAll(new RegExp(`\\b(\\d{1,2})\\s+(${MONTH_RE})\\.?,?\\s+(\\d{4})\\b`, 'gi'))) {
    add(m.index, Number(m[3]), monthNumber(m[2]), Number(m[1]));
  }
  for (const m of text.matchAll(new RegExp(`\\b(${MONTH_RE})\\.?,?\\s+(\\d{4})\\b`, 'gi'))) {
    add(m.index, Number(m[2]), monthNumber(m[1]), null);
  }
  if (found.length === 0) {
    // A cover set letter by letter ("Janu a ry 11, 2024") only reads once the
    // spacing is out. Numeric-only dates are left alone: 09.11.2025 is the
    // ninth of November or the eleventh of September depending on the desk
    // that made the slide, and a wrong date is a wrong name.
    const { flat, map } = flattenText(text);
    for (const m of flat.matchAll(new RegExp(`(${MONTHS.join('|')})(\\d{1,2})(\\d{4})`, 'g'))) {
      add(map[m.index], Number(m[3]), MONTHS.indexOf(m[1]) + 1, Number(m[2]));
    }
    for (const m of flat.matchAll(new RegExp(`(${MONTHS.join('|')})(\\d{4})`, 'g'))) {
      add(map[m.index], Number(m[2]), MONTHS.indexOf(m[1]) + 1, null);
    }
  }
  if (found.length === 0) return null;

  const rank = (c) => [c.at >= anchor ? 0 : 1, Math.abs(c.at - anchor), c.d === null ? 1 : 0];
  found.sort((a, b) => {
    const [ax, ay, az] = rank(a);
    const [bx, by, bz] = rank(b);
    return ax - bx || ay - by || az - bz;
  });
  const best = found[0];
  if (filedOn) {
    const filed = Date.parse(filedOn);
    const when = Date.UTC(best.y, best.m - 1, best.d ?? 1);
    if (Number.isFinite(filed) && when > filed + 86_400_000) return null;
  }
  const month = titleCase(MONTHS[best.m - 1]);
  return best.d === null ? `${month} ${best.y}` : `${best.d} ${month} ${best.y}`;
}

/**
 * The cover of one adviser exhibit, rebuilt from the parts that were
 * recognised. Returns nulls throughout when the first page gave nothing
 * certain, which is every scanned PDF and every deck whose opening page is a
 * disclaimer or a bare image.
 */
export function extractCoverTitle(html, { filedOn = null } = {}) {
  const nothing = { coverTitle: null, projectName: null, documentKind: null, preparedFor: null, coverDate: null };
  const text = coverText(html);
  if (text.length < 20) return nothing;

  // The title, the committee and the date are all on the first slide. Reading
  // further finds the disclaimer, where every one of these words also appears.
  const opening = text.slice(0, 420);
  const { flat, map } = flattenText(opening);
  const kind = firstPhrase(flat, COVER_KINDS);
  if (!kind) return nothing;
  const audience = firstPhrase(flat, COVER_AUDIENCES);
  const project = findProjectName(opening);
  if (kind.strength === 1 && !audience && !project) return nothing;

  const anchor = project ? Math.min(project.at, map[kind.at]) : map[kind.at];
  const date = findCoverDate(opening, { anchor, filedOn });
  const what = audience ? `${kind.label} for ${audience.label}` : kind.label;
  let title = project ? `Project ${project.name}: ${what}` : what.charAt(0).toUpperCase() + what.slice(1);
  if (date) title += `, ${date}`;

  return {
    coverTitle: title,
    projectName: project ? project.name : null,
    documentKind: kind.label,
    preparedFor: audience ? audience.label : null,
    coverDate: date,
  };
}

// ── Analyses ────────────────────────────────────────────────────────────────

/**
 * The analyses a board book is built from, each with the phrases advisers
 * use for it. Detection is a phrase count on the deck's text, so a deck that
 * mentions a method once in a disclaimer is not credited with it.
 */
export const ANALYSES = [
  { key: 'dcf', label: 'DCF', patterns: [/discounted cash flow/gi, /\bDCF\b/g], min: 2 },
  { key: 'trading-comps', label: 'Trading comps', patterns: [/selected (public(ly traded)? )?compan(y|ies)/gi, /comparable compan(y|ies)/gi, /trading (comparables|multiples|comps)/gi, /public(ly)? (market )?trading analysis/gi], min: 2 },
  { key: 'precedents', label: 'Precedent transactions', patterns: [/precedent transaction/gi, /selected (precedent )?transactions/gi, /comparable transactions/gi], min: 2 },
  { key: 'premiums-paid', label: 'Premiums paid', patterns: [/premiums? paid/gi, /premium analysis/gi, /premia/gi], min: 2 },
  { key: 'lbo', label: 'LBO / ability to pay', patterns: [/leveraged buy-?out/gi, /\bLBO\b/g, /ability[- ]to[- ]pay/gi, /sponsor (ability|analysis)/gi], min: 2 },
  { key: 'sotp', label: 'Sum-of-the-parts', patterns: [/sum[- ]of[- ]the[- ]parts/gi, /\bSOTP\b/g], min: 2 },
  { key: '52-week', label: '52-week range', patterns: [/52[- ]week/gi, /fifty[- ]two[- ]week/gi], min: 2 },
  { key: 'analyst-targets', label: 'Analyst price targets', patterns: [/analyst price target/gi, /price targets?/gi, /research analyst/gi], min: 2 },
  { key: 'football-field', label: 'Football field', patterns: [/football field/gi, /valuation summary/gi, /summary of (financial )?analys[ei]s/gi, /implied (equity )?value per share/gi], min: 2 },
  { key: 'wacc', label: 'WACC', patterns: [/\bWACC\b/g, /weighted average cost of capital/gi, /cost of equity/gi], min: 2 },
  { key: 'sensitivity', label: 'Sensitivity', patterns: [/sensitivit(y|ies)/gi], min: 2 },
  { key: 'accretion-dilution', label: 'Accretion / dilution', patterns: [/accretion/gi, /accretive/gi, /dilutive/gi], min: 3 },
  { key: 'projections', label: 'Management projections', patterns: [/management (projections|forecasts|case|plan)/gi, /projected (financial|revenue)/gi, /financial projections/gi], min: 2 },
  { key: 'process', label: 'Process summary', patterns: [/process (summary|overview|update)/gi, /summary of (the )?(sale )?process/gi, /parties contacted/gi, /indications? of interest/gi], min: 2 },
];

export function detectAnalyses(text) {
  const out = [];
  for (const a of ANALYSES) {
    let n = 0;
    for (const p of a.patterns) n += (text.match(p) ?? []).length;
    if (n >= a.min) out.push(a.key);
  }
  return out;
}

// ── Advisers ────────────────────────────────────────────────────────────────

/** The banks whose names are looked for at the top of a deck. */
export const ADVISERS = [
  { name: 'Goldman Sachs', re: /goldman,? sachs/i },
  { name: 'Morgan Stanley', re: /morgan stanley/i },
  { name: 'J.P. Morgan', re: /j\.?\s?p\.?\s?morgan/i },
  { name: 'Bank of America', re: /bofa securities|bank of america|merrill lynch/i },
  { name: 'Citi', re: /citigroup|\bciti\b/i },
  { name: 'Barclays', re: /barclays/i },
  { name: 'Credit Suisse', re: /credit suisse/i },
  { name: 'UBS', re: /\bUBS\b/ },
  { name: 'Deutsche Bank', re: /deutsche bank/i },
  { name: 'Jefferies', re: /jefferies/i },
  { name: 'Wells Fargo', re: /wells fargo/i },
  { name: 'RBC Capital Markets', re: /\bRBC\b/ },
  { name: 'BMO Capital Markets', re: /\bBMO\b/ },
  { name: 'Scotiabank', re: /scotia/i },
  { name: 'TD Cowen', re: /\bTD (securities|cowen)|cowen and company|\bcowen\b/i },
  { name: 'Evercore', re: /evercore/i },
  { name: 'Lazard', re: /lazard/i },
  { name: 'Centerview', re: /centerview/i },
  { name: 'Moelis', re: /moelis/i },
  { name: 'PJT Partners', re: /\bPJT\b/ },
  { name: 'Perella Weinberg', re: /perella weinberg/i },
  { name: 'Guggenheim', re: /guggenheim/i },
  { name: 'Rothschild', re: /rothschild/i },
  { name: 'Houlihan Lokey', re: /houlihan lokey/i },
  { name: 'Duff & Phelps / Kroll', re: /duff\s*&\s*phelps|\bkroll\b/i },
  { name: 'William Blair', re: /william blair/i },
  { name: 'Raymond James', re: /raymond james/i },
  { name: 'Stifel', re: /\bstifel\b/i },
  { name: 'Piper Sandler', re: /piper sandler|piper jaffray/i },
  { name: 'Baird', re: /robert w\.? baird|\bbaird\b/i },
  { name: 'Truist', re: /truist|suntrust robinson/i },
  { name: 'Qatalyst', re: /qatalyst/i },
  { name: 'Allen & Company', re: /allen\s*&\s*company/i },
  { name: 'LionTree', re: /liontree/i },
  { name: 'Greenhill', re: /greenhill/i },
  { name: 'Leerink', re: /leerink/i },
  { name: 'Craig-Hallum', re: /craig-hallum/i },
  { name: 'Oppenheimer', re: /oppenheimer/i },
  { name: 'Needham', re: /needham/i },
  { name: 'Canaccord', re: /canaccord/i },
  { name: 'Nomura', re: /nomura/i },
  { name: 'Mizuho', re: /mizuho/i },
  { name: 'Macquarie', re: /macquarie/i },
  { name: 'B. Riley', re: /b\.? riley/i },
  { name: 'Roth', re: /roth capital|roth mkm/i },
  { name: 'Northland', re: /northland/i },
  { name: 'Ducera', re: /ducera/i },
  { name: 'Solomon Partners', re: /solomon partners|pj solomon/i },
  { name: 'Ardea', re: /ardea partners/i },
  { name: 'Kroll', re: /\bkroll\b/i },
  { name: 'Stout', re: /stout risius|\bstout\b/i },
  { name: 'Valuation Research', re: /valuation research/i },
  { name: 'Marshall & Stevens', re: /marshall\s*&\s*stevens/i },
];

/**
 * The adviser whose materials an exhibit is: a bank named at least twice in
 * the opening pages AND shown by the text itself to be the author, acting
 * for the company, its board or a committee. Being named is not enough: a
 * deck names the equity research brokers it quotes, the banks whose price
 * targets or estimates it shows, and the other side's adviser ("Morgan
 * Stanley, financial advisor to Toucan"). The evidence that counts:
 *
 *   - authorship: "prepared by X", "provided ... by X";
 *   - the author's own voice: "X is pleased to", "X does not ...",
 *     "X and/or its affiliates", "X understands that", "the X client to
 *     whom it is addressed", read through its legal suffixes ("PJ Solomon,
 *     L.P.", "Evercore Group L.L.C.");
 *   - the author defining its short name, within one sentence: Citigroup
 *     Global Markets Inc. ("Citi"), (hereafter "Credit Suisse"), ( WFS );
 *   - the bank's own header: "Citigroup Global Markets Inc. | Corporate and
 *     Investment Banking", or its name beside the project's on page after
 *     page;
 *   - the bank's own pages: "X qualifications", "represents X view";
 *   - an own-side role: "X, financial advisor to the Special Committee",
 *     "retained (engaged, hired) X as its financial advisor", "X was
 *     retained by the Company", "the Board requested that X", "at the
 *     direction of the Special Committee, X ran ...", "approved for X's
 *     use", "X is continuing to conduct due diligence".
 *
 * A bank the deck calls the adviser of another party ("X, financial advisor
 * to Parent", "X, Jay Stein's investment bank") is never credited on the
 * strength of a role statement. Where one bank shows authorship in its own
 * words, a bank named only by its role is another adviser in the story,
 * not a co-author; in materials for a committee, the committee's adviser
 * outranks the company's. Where nothing in the text says who wrote it (the
 * author is in a logo), the exhibit is left unattributed rather than
 * guessed.
 */
const QUOTE = `(?:["“”]|&#x201[CD];|&#822[01];|&quot;)`;
/** Legal-name suffixes between a bank's name and its verb: "PJ Solomon, L.P. and its affiliates". */
const SUFFIX = `(?:,?\\s*(?:L\\.?P\\.?|LLC|Inc\\.?|& Co\\.?|Co\\.|Securities|Group\\s+AG|AG|plc|N\\.A\\.|Corp\\.?|Capital\\s+Markets|Global\\s+Markets|Securities\\s+LLC|Group\\s+L\\.L\\.C\\.|L\\.L\\.C\\.|Partners))*`;
const OWN_PARTY = `(?:the\\s+|its\\s+|our\\s+)?(?:special\\s+|transaction\\s+|independent\\s+|strategic\\s+|conflicts\\s+)?(?:committee|company|board)`;

export function authorshipEvidence(text, adviser) {
  const n = `(?:${adviser.re.source})`;
  const f = adviser.re.flags.replace('g', '');
  const has = (src) => new RegExp(src, f).test(text);
  if (has(`(?:prepared|provided|furnished|presented)\\s+(?:to\\s+[^.;]{0,80}?\\s+)?by\\s+[^.;]{0,60}?${n}`)) return 'authorship';
  if (has(`${n}[^.;]{0,40}?\\s+(?:is|are)\\s+pleased\\s+to`)) return 'voice';
  if (has(`${n}[^.;]{0,30}?\\s+(?:does\\s+not|did\\s+not|has\\s+not|have\\s+not|assumes\\s+no|assumed\\s+and\\s+relied|makes\\s+no|accepts\\s+no|takes\\s+no|shall\\s+not)\\b`)) return 'voice';
  if (has(`${n}${SUFFIX}\\s+and(?:\\s*\\/\\s*or)?\\s+its\\s+affiliates`)) return 'voice';
  if (has(`${n}${SUFFIX}\\s+(?:understands\\s+that|has\\s+prepared|have\\s+prepared)\\b`)) return 'voice';
  // The bank's disclaimer about its own client: "for the internal use of the Stifel client to whom it is addressed".
  if (has(`(?:the\\s+)?${n}\\s+client\\s+(?:to\\s+whom|for\\s+whom)`)) return 'voice';
  // The bank's own cover or running header: "Citigroup Global Markets Inc. | Corporate and Investment Banking".
  if (has(`${n}${SUFFIX}\\s*\\|\\s*(?:Corporate\\s+(?:and|&)\\s+Investment\\s+Banking|Investment\\s+Banking|Global\\s+Banking|M&A|Mergers)`)) return 'header';
  // A running header in the text itself: the bank's name beside the project's code name, page after page.
  if ((text.match(new RegExp(`${n}\\s+(?:PROJECT|Project)\\s+[A-Z][A-Za-z]+`, `${f}g`)) ?? []).length >= 2) return 'header';
  // The bank's own pages: its qualifications, its team, its view.
  if (has(`${n}(?:\\s*&\\s*Co\\.?)?\\s+(?:qualifications|credentials|leadership\\s+team|deal\\s+team)`)) return 'voice';
  if (has(`(?:represents\\s+)${n}\\s+view\\b`)) return 'voice';
  if (has(`${n}(?:[^().;]|\\.(?!\\s+[A-Z][a-z])){0,60}?\\(\\s*(?:the\\s+|hereafter\\s+|hereinafter\\s+|collectively,?\\s+|together,?\\s+)?${QUOTE}[^"”&]{1,40}${QUOTE}\\s*\\)`)) return 'definition';
  // The same definition when the text has lost its quote marks: "Houlihan Lokey Capital, Inc. ( Houlihan Lokey )", "(“R&Co”)".
  if (has(`${n}${SUFFIX}\\s*\\(\\s*(?:the\\s+|hereafter\\s+|collectively,?\\s+)?${QUOTE}?\\s*(?:${n}|[A-Z][A-Za-z&]{1,7})\\s*${QUOTE}?\\s*\\)`)) return 'definition';
  // "X, Jay Stein's investment bank": a named party's own bank is the other side.
  if (has(`${n},?\\s+(?:[A-Z][\\w.&-]*\\s+){0,3}[A-Z][\\w.&-]*['\u2019]s\\s+(?:financial\\s+advis[eo]r|investment\\s+bank|banker)`) && !has(`${n},?\\s+(?:the\\s+)?(?:Company|Board|Committee|Special\\s+Committee)['\u2019]s\\s+`)) return null;
  const otherSide = (has(`${n}\\s*\\([^)]{0,50}?advis[eo]r`) || has(`${n}[^.;]{0,40}?financial\\s+advis[eo]rs?\\s+to\\s+(?!${OWN_PARTY})`) || has(`${n},\\s+(?:the\\s+)?(?:[\\w'\u2019-]+\\s+){0,3}?financial\\s+advis[eo]rs?(?!\\s+to\\s+${OWN_PARTY})`)) && !has(`${n}[^.;]{0,60}?financial\\s+advis[eo]rs?\\s+to\\s+${OWN_PARTY}`);
  if (otherSide) return null;
  const COMMITTEE = `(?:the\\s+|its\\s+)?(?:special\\s+|transaction\\s+|independent\\s+|conflicts\\s+)?committee`;
  if (has(`${n}[^.;]{0,60}?financial\\s+advis[eo]rs?\\s+to\\s+${COMMITTEE}`) || has(`${n}${SUFFIX}\\s+(?:has\\s+been|have\\s+been|was|were)\\s+(?:retained|engaged)\\s+by\\s+${COMMITTEE}`) || has(`${COMMITTEE}\\s+(?:has\\s+)?(?:engaged|retained|hired)\\s+${n}`) || has(`${COMMITTEE}[^.;]{0,80}?(?:engaged|retained|hired)\\s+[^.;]{0,80}?\\s+and\\s+${n}${SUFFIX}\\s+as\\s+its\\s+(?:independent\\s+|exclusive\\s+|lead\\s+|sole\\s+)?financial\\s+advis[eo]r`) || has(`direction\\s+of\\s+${COMMITTEE},?\\s+${n}`)) return 'role-committee';
  if (has(`${n}[^.;]{0,60}?financial\\s+advis[eo]rs?\\s+to\\s+${OWN_PARTY}`)) return 'role';
  if (has(`(?:retained|engaged|hired)\\s+${n}${SUFFIX}[^.;]{0,30}?\\s+as\\s+(?:its\\s+|the\\s+)?(?:independent\\s+|exclusive\\s+|lead\\s+|sole\\s+)?financial\\s+advis[eo]r`)) return 'role';
  if (has(`${n}${SUFFIX}\\s+(?:has\\s+been|have\\s+been|was|were)\\s+(?:retained|engaged)\\s+by\\s+${OWN_PARTY}`)) return 'role';
  if (has(`${OWN_PARTY}[^.;]{0,60}?(?:has\\s+)?requested\\s+that\\s+${n}`)) return 'role';
  if (has(`direction\\s+of\\s+${OWN_PARTY},?\\s+${n}`)) return 'role';
  if (has(`(?:approved|prepared)\\s+for\\s+${n}['\u2019]s\\s+use`)) return 'role';
  if (has(`${n}\\s+(?:is|are)\\s+(?:continuing|conducting|currently\\s+conducting)\\s+(?:to\\s+conduct\\s+)?(?:due\\s+)?diligence`)) return 'role';
  return null;
}

export function detectAdvisers(opening) {
  const found = [];
  for (const a of ADVISERS) {
    const n = (opening.match(new RegExp(a.re.source, `${a.re.flags.replace('g', '')}g`)) ?? []).length;
    if (n < 2) continue;
    const ev = authorshipEvidence(opening, a);
    if (ev) found.push({ name: a.name, ev });
  }
  // A deck has an author. Where one bank shows authorship in its own words (prepared by, its voice,
  // its defined name, its running header), a bank named only in a role statement is another
  // adviser in the story, not a co-author.
  const strong = found.some((x) => x.ev !== 'role' && x.ev !== 'role-committee');
  let kept = found.filter((x) => !strong || (x.ev !== 'role' && x.ev !== 'role-committee'));
  // Materials addressed to a committee: its own adviser outranks the company's, named in passing.
  if (!strong && /\b(?:for|to)\s+the\s+(?:special|transaction|independent)\s+committee\b/i.test(opening.slice(0, 1500)) && kept.some((x) => x.ev === 'role-committee')) kept = kept.filter((x) => x.ev === 'role-committee');
  const out = kept.map((x) => x.name);
  // "Duff & Phelps / Kroll" and "Kroll" overlap by design; keep the merged one.
  return out.includes('Duff & Phelps / Kroll') ? out.filter((n) => n !== 'Kroll') : out;
}

// ── Sectors ─────────────────────────────────────────────────────────────────

export const SECTORS = [
  'Technology',
  'Healthcare',
  'Financials',
  'Real Estate',
  'Energy',
  'Materials',
  'Industrials',
  'Consumer & Retail',
  'Media & Telecom',
  'Business Services',
  'Utilities',
  'Other',
];

/** A broad sector for an SEC industry code, the cut PitchBook calls "industry". */
export function sectorOf(sic) {
  const n = Number(sic);
  if (!Number.isFinite(n) || n <= 0) return 'Other';
  if (n === 6770 || n === 9995) return 'Other';
  if ([2834, 2835, 2836, 8731].includes(n)) return 'Healthcare';
  if ((n >= 3840 && n <= 3851) || (n >= 8000 && n <= 8099) || n === 5047 || n === 5122) return 'Healthcare';
  if ((n >= 3570 && n <= 3579) || (n >= 3600 && n <= 3699) || (n >= 7370 && n <= 7379) || n === 3812 || n === 3577) return 'Technology';
  if ((n >= 4800 && n <= 4899) || (n >= 2710 && n <= 2749) || (n >= 7800 && n <= 7841)) return 'Media & Telecom';
  if (n >= 4900 && n <= 4999) return 'Utilities';
  if ((n >= 6500 && n <= 6599) || n === 6798) return 'Real Estate';
  if (n >= 6000 && n <= 6799) return 'Financials';
  if (n === 1311 || (n >= 1380 && n <= 1389) || (n >= 2900 && n <= 2999) || n === 4610 || n === 4922 || n === 4923 || n === 5171 || n === 5172) return 'Energy';
  if ((n >= 1000 && n <= 1099) || (n >= 1200 && n <= 1299) || (n >= 1400 && n <= 1499) || (n >= 2800 && n <= 2899) || (n >= 3300 && n <= 3399) || (n >= 2400 && n <= 2499) || (n >= 2600 && n <= 2699) || (n >= 3000 && n <= 3099)) return 'Materials';
  if ((n >= 1500 && n <= 1799) || (n >= 3100 && n <= 3999) || (n >= 4000 && n <= 4799) || (n >= 5000 && n <= 5199)) return 'Industrials';
  if ((n >= 100 && n <= 999) || (n >= 2000 && n <= 2399) || (n >= 5200 && n <= 5999) || (n >= 7000 && n <= 7299) || (n >= 7900 && n <= 7999) || (n >= 8200 && n <= 8299)) return 'Consumer & Retail';
  if ((n >= 7300 && n <= 7399) || (n >= 8100 && n <= 8999)) return 'Business Services';
  return 'Other';
}

// ── Size ────────────────────────────────────────────────────────────────────

export const CAP_SIZES = ['Micro', 'Small', 'Mid', 'Large', 'Mega', 'Undisclosed'];

/** Size bucket on transaction value in USD millions. */
export function capSize(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'Undisclosed';
  if (value < 250) return 'Micro';
  if (value < 1000) return 'Small';
  if (value < 5000) return 'Mid';
  if (value < 20_000) return 'Large';
  return 'Mega';
}

// ── Buyer type ──────────────────────────────────────────────────────────────

export const BUYER_TYPES = ['Financial sponsor', 'Strategic', 'Management / founder', 'Controlling holder', 'Acquisition vehicle', 'Unclassified'];

const SPONSOR = /\b(capital|partners|fund|equity|investors?|investments?|advis[oe]rs|asset management|private equity|ventures|holdings?,? l\.?p\.?|l\.?p\.?$|management,? l\.?l\.?c|opportunities|growth)\b/i;
const CORPORATE = /\b(inc\.?|corp\.?|corporation|company|co\.?|plc|ltd\.?|limited|ag|s\.?a\.?|n\.?v\.?|gmbh|s\.?p\.?a\.?|holdings?|group|industries|technologies|systems|international|pharmaceuticals?|therapeutics|energy|bank|insurance|trust)\b/i;
const VEHICLE = /merger sub|mergersub|bidco|topco|midco|holdco|acquisition (sub|corp|co|company|llc|inc)|newco|purchaser/i;
const PERSON = /^[A-Z][a-z]+(?:\s[A-Z]\.?)?(?:\s[A-Z][a-z'-]+){1,2}(?:,? (jr|sr|ii|iii|iv)\.?)?$/;
const TRUST = /family|trust|estate|living|revocable|foundation/i;

/**
 * What kind of buyer the filing persons are. A heuristic on names, and
 * recorded as one: the sponsor's name is usually in the list, a strategic
 * files under its own name, and a founder files as a person.
 */
export function acquirerType(buyers, targetName) {
  const names = buyers.filter((n) => !VEHICLE.test(n));
  const targetKey = (targetName || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  let sponsor = 0;
  let strategic = 0;
  let person = 0;
  let holder = 0;
  for (const n of names) {
    const key = n.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (targetKey && key.startsWith(targetKey)) continue; // the target filing for itself
    if (PERSON.test(n.trim()) || TRUST.test(n)) person += 1;
    else if (SPONSOR.test(n)) sponsor += 1;
    else if (CORPORATE.test(n)) strategic += 1;
    else holder += 1;
  }
  if (sponsor > 0 && sponsor >= strategic) return 'Financial sponsor';
  if (strategic > 0) return 'Strategic';
  if (person > 0) return 'Management / founder';
  if (holder > 0) return 'Controlling holder';
  // Only a "Merger Sub" or an "Acquisition Company, LLC" filed: the sponsor
  // or parent behind it is named in the offer document, not in the header.
  if (buyers.length > 0 && names.length === 0) return 'Acquisition vehicle';
  return 'Unclassified';
}

// ── Rating ──────────────────────────────────────────────────────────────────

/**
 * A teaching-value grade for the transaction's materials. It rewards the
 * things that make a set of decks useful to a reader: several exhibits (so
 * the price can be followed across meetings), readable HTML rather than a
 * scanned PDF, breadth of analysis, and a stated value to anchor multiples.
 * It says nothing about the quality of the advice.
 */
export function rate({ decks, readable, analyses, valued }) {
  if (decks === 0) return { score: 0, grade: null };
  let score = 0;
  score += Math.min(decks, 5) * 8; // up to 40
  score += Math.min(analyses, 8) * 5; // up to 40
  score += readable > 0 ? 10 : 0;
  score += valued ? 10 : 0;
  const grade = score >= 70 ? 'A' : score >= 50 ? 'B' : score >= 30 ? 'C' : 'D';
  return { score, grade };
}

// ── The backward fill ───────────────────────────────────────────────────────
//
// The index reaches back from 2019 towards 2010 a batch of quarters at a time,
// each batch sized on the run: as many quarters as fit under the publication
// contract's growth ceiling and the run's reading budget. What follows are the
// pure parts of that, so they can be tested without EDGAR.

/** '2019-11-04' -> '2019Q4'. */
export function quarterOf(date) {
  return `${date.slice(0, 4)}Q${Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1}`;
}

/**
 * The quarters still to read, newest first: every quarter from the one before
 * `sinceYear` back to the first of `to`, less those already complete. A
 * quarter left partial by an earlier run (a filing EDGAR would not serve) is
 * not complete, so it comes round again before anything older.
 */
export function pendingQuarters({ sinceYear, to, done = [] }) {
  const complete = new Set(done);
  const out = [];
  for (let y = sinceYear - 1; y >= to; y -= 1) {
    for (const q of [4, 3, 2, 1]) {
      const key = `${y}Q${q}`;
      if (!complete.has(key)) out.push(key);
    }
  }
  return out;
}

/**
 * The first year from which every quarter up to the forward index is complete,
 * which is what the page may say the index runs "since". A partial or unread
 * quarter stops it, however much older ground has been read beyond the gap.
 */
export function coveredSince({ sinceYear, to, done = [] }) {
  const complete = new Set(done);
  let since = sinceYear;
  for (let y = sinceYear - 1; y >= to; y -= 1) {
    if (![1, 2, 3, 4].every((q) => complete.has(`${y}Q${q}`))) break;
    since = y;
  }
  return since;
}

/** How many transactions a list of filings is likely to add: one per original schedule. */
export function estimateTransactions(filings) {
  return new Set(filings.filter((f) => f.form === 'SC 13E3').map((f) => f.accession)).size;
}

/**
 * Whether the next quarter joins this run's batch. The ceiling is the
 * contract's: published x maxRatio, floored, is the most the file may hold.
 * The first quarter is taken whatever the clock says, so a quarter larger than
 * one run's budget still gets read; the ceiling is never waived.
 */
export function takeQuarter({ published, ceiling, projected, estimate, minutesUsed, minutes, budgetMinutes, taken }) {
  if (projected + estimate > Math.floor(published * ceiling)) return { take: false, stop: 'ceiling' };
  if (taken > 0 && minutesUsed + minutes > budgetMinutes) return { take: false, stop: 'time' };
  return { take: true, stop: null };
}

/**
 * Transaction ids are published: the site links to them and the precedent
 * database joins on them. Grouping names a transaction after its earliest
 * filing, so an older filing read by the backward fill (an amendment's
 * original, a first statement in the quarter before) would rename a published
 * transaction. This gives every transaction that holds a published one's
 * anchor filing that published id back. Where one transaction now holds two
 * published anchors, the earlier-announced keeps its id and the other is named
 * in formerIds, so a link to it can still be resolved.
 */
export function keepIds(transactions, previous = []) {
  const anchors = new Map();
  for (const p of previous) {
    const accs = (p.filings ?? []).map((f) => f.accession);
    if (accs.length === 0) continue;
    const anchor = accs.includes(p.id) ? p.id : [...p.filings].sort((a, b) => (a.filed < b.filed ? -1 : a.filed > b.filed ? 1 : 0))[0].accession;
    anchors.set(anchor, p);
  }
  return transactions.map((t) => {
    const held = [...new Set(t.filings.map((f) => anchors.get(f.accession)).filter(Boolean))];
    if (held.length === 0) return t;
    held.sort((a, b) => (a.announced < b.announced ? -1 : a.announced > b.announced ? 1 : a.id < b.id ? -1 : 1));
    const [kept, ...merged] = held;
    const formerIds = [...new Set([...(kept.formerIds ?? []), ...merged.flatMap((m) => [m.id, ...(m.formerIds ?? [])])])].filter((id) => id !== kept.id).sort();
    return formerIds.length ? { ...t, id: kept.id, formerIds } : { ...t, id: kept.id };
  });
}

/**
 * What a batch leaves behind once its filings have been resolved. A quarter
 * with more than `maxShare` of its filings unresolved (and more than one) is
 * not published in this batch, and neither is anything older than it, so a
 * reader never sees a year with a hole in it and a year beyond the hole. Any
 * other quarter with a filing unresolved is published but partial: it stays
 * out of `done` and is read again first next run.
 */
export function settleBatch({ batch, isUnresolved, maxShare = 0.1 }) {
  const patchy = batch.findIndex((b) => b.accessions.filter(isUnresolved).length > Math.max(1, b.accessions.length * maxShare));
  const kept = patchy >= 0 ? batch.slice(0, patchy) : [...batch];
  const dropped = patchy >= 0 ? batch.slice(patchy) : [];
  const partial = kept.filter((b) => b.accessions.some(isUnresolved));
  return { kept, dropped, partial, patchy: patchy >= 0 ? batch[patchy].quarter : null };
}

/** Quarters complete after a run: those before, and every kept quarter that is not partial. Newest first. */
export function completeQuarters(before, kept, partial) {
  const open = new Set(partial.map((b) => b.quarter));
  return [...new Set([...before, ...kept.filter((b) => !open.has(b.quarter)).map((b) => b.quarter)])].sort().reverse();
}

/**
 * Why a write must not happen, or null. The index never loses a filing on an
 * incremental run, never loses a published transaction id (one merged into
 * another is still named in formerIds), and never publishes one id twice.
 */
export function writeRefusal({ filingsBefore, filingsAfter, previous, transactions, fullRebuild = false }) {
  if (!fullRebuild && filingsAfter < filingsBefore) return `The index shrank from ${filingsBefore} to ${filingsAfter} filings, which should not happen on an incremental run.`;
  const ids = new Set(transactions.flatMap((t) => [t.id, ...(t.formerIds ?? [])]));
  const lost = previous.filter((t) => !ids.has(t.id));
  if (lost.length && !fullRebuild) return `${lost.length} published transaction ids would disappear (${lost.slice(0, 5).map((t) => t.id).join(', ')}).`;
  const dupes = transactions.length - new Set(transactions.map((t) => t.id)).size;
  if (dupes) return `${dupes} transaction ids appear twice.`;
  return null;
}
