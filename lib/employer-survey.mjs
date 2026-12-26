/**
 * What an employer's own website says about where it is and how it hires.
 *
 * Pure rules for scripts/survey-employer-sites.mjs: which links on a home page
 * are worth following, which hiring system a page links to, and which cities a
 * page names. Nothing here fetches.
 */
import { candidateUrls, detectBoard, detectUnsupportedFamily, tokenMatchesFirm } from './ats-discover.mjs';

/** Profile pages firms file as their "website". They say nothing about the firm's site. */
const PROFILE_HOSTS = /(^|\.)(linkedin|facebook|instagram|twitter|x|youtube|soundcloud|reddit|medium|angel|crunchbase|spotify|tiktok|threads|vimeo|pinterest|podbean|substack|glassdoor|apple|google|wikipedia|bsky)\.(com|co|net|org|app|social)$/i;
export const isProfileHost = (host) => PROFILE_HOSTS.test(String(host || ''));

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#x2f;/gi, '/').replace(/&nbsp;/g, ' ');

/** The words a reader would see: scripts, styles and tags removed. */
export function visibleText(html) {
  return decode(String(html || '').replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
}

const CAREERS = /career|\bjobs?\b|join[ -]?(us|our)|work[ -](with|at|for)[ -]us|vacanc|recruit|opportunit(?:y|ies)[ -]at|karriere|carri[eè]re|early[ -]talent|students|graduates|internship/i;
const CONTACT = /contact|locations?\b|offices?\b|where[ -]we[ -]are|find[ -]us|kontakt|global[ -]presence/i;
const NOT_A_PAGE = /\.(pdf|jpe?g|png|svg|zip|docx?|xlsx?|mp4|css|js)(\?|$)/i;

const sameSite = (a, b) => {
  // "firm.co.uk" and "firm.com.sg" keep three labels, or every .co.uk site is the same site.
  const tail = (h) => { const p = h.split('.'); return p.slice(p.length > 2 && /^(co|com|net|org|ac|gov)$/.test(p[p.length - 2]) ? -3 : -2).join('.'); };
  return tail(a) === tail(b);
};

/** The careers and contact pages a home page links to, on the same site, best first. */
/**
 * A fund's `jobs.` or `careers.` address is as likely a talent board for its
 * portfolio companies, run by a company whose terms bar automated reading, as
 * its own page (docs/employer-coverage-2026-12.md: 111 of them). It cannot be
 * told apart without asking it, so for a fund it is named, never followed.
 */
const MAYBE_TALENT_BOARD = /^(?:jobs?|careers?|talent|portfolio\w*|join|work|opportunities|network)\./i;

export function pagesToRead(html, baseUrl, { fund = false } = {}) {
  const base = new URL(baseUrl);
  const careers = [], contact = [], confirm = [];
  for (const m of String(html || '').matchAll(/<a\b[^>]*?href\s*=\s*["']([^"'#]+)[^"']*["'][^>]*>([\s\S]{0,300}?)<\/a>/gi)) {
    let u;
    try { u = new URL(decode(m[1]).trim(), base); } catch { continue; }
    if (!/^https?:$/.test(u.protocol) || NOT_A_PAGE.test(u.pathname) || !sameSite(u.hostname, base.hostname)) continue;
    const label = visibleText(m[2]).trim().slice(0, 60);
    if (u.href.replace(/\/$/, '') === base.href.replace(/\/$/, '')) continue;
    if (fund && u.hostname !== base.hostname && MAYBE_TALENT_BOARD.test(u.hostname)) { confirm.push(u.origin); continue; }
    const slug = u.hostname.split('.')[0] + ' ' + u.pathname.split('/').filter(Boolean).slice(-2).join(' ');
    if (CAREERS.test(label) || CAREERS.test(slug)) careers.push(u.href);
    else if (CONTACT.test(label) || CONTACT.test(slug)) contact.push(u.href);
  }
  const best = (list) => [...new Set(list)].sort((a, b) => a.length - b.length);
  return { careers: best(careers).slice(0, 2), contact: best(contact).slice(0, 1), ...(confirm.length ? { confirm: best(confirm) } : {}) };
}

const key = (b) => [b.ats, b.token ?? `${b.tenant}/${b.site}`].join(':').toLowerCase();

/**
 * Every hiring system a set of pages links to. `own` says the board's account
 * name fits the firm: investors link to their portfolio companies' boards, so
 * one that does not fit is for a person to confirm, never added as it stands.
 */
export function hiringSystems(firm, pages) {
  const boards = new Map(), families = new Map();
  for (const { html, url } of pages) {
    for (const u of candidateUrls(html, url).map(decode)) {
      const b = detectBoard(u);
      if (b) {
        const site = new URL(url).hostname.replace(/^www\./, '').split('.')[0];
        const token = b.token ?? b.tenant;
        boards.set(key(b), { ...b, own: tokenMatchesFirm(firm, token) || tokenMatchesFirm(site, token) });
        continue;
      }
      const f = detectUnsupportedFamily(u);
      if (f && !families.has(f)) families.set(f, u.slice(0, 200));
    }
  }
  return { boards: [...boards.values()], families: Object.fromEntries(families) };
}

/** Which of these cities the pages name. `cities` is a map of slug to pattern. */
export function citiesNamed(pages, cities) {
  const text = pages.map((p) => visibleText(p.html)).join(' ');
  return Object.keys(cities).filter((slug) => cities[slug].test(text));
}
