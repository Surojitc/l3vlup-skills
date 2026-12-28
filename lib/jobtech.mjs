/**
 * JobTech: the Swedish public employment agency's open job adverts, read as
 * pure functions.
 *
 * Swedish employers publish on Platsbanken, and the agency gives the adverts
 * away: JobSearch and the advert dataset are both CC0, public, with no key
 * (data.arbetsformedlingen.se, read 27 December 2026; lib/sources/source-terms.json).
 *
 *     GET https://jobsearch.api.jobtechdev.se/search?employer={org. number}&limit=100&offset=0
 *     { total: { value }, hits: [ advert, ... ] }
 *
 * ONE EMPLOYER AT A TIME, BY COMPANY NUMBER
 * The whole service is mostly shops, care work and staffing agencies, and its
 * own finance codes hold product managers and hotel staff. So a row names one
 * employer by its ten-digit number, which cannot match a firm of a similar
 * name, and the collector's ordinary rules decide which of its adverts fit.
 *
 * NO PERSON IS KEPT
 * An advert carries named contacts, phone numbers and emails, in fields of
 * their own and often in the text. None of them is copied and neither is the
 * text, so nothing personal can reach a row.
 */

export const JOBTECH_PAGE = 100;
/** The service refuses an offset above 2,000; no employer here is near it. */
export const JOBTECH_MAX = 2000;

export function jobtechUrl(orgNumber, offset = 0) {
  if (!/^\d{10}$/.test(String(orgNumber))) throw new Error(`JobTech wants a ten-digit company number, not "${orgNumber}"`);
  return `https://jobsearch.api.jobtechdev.se/search?employer=${orgNumber}&limit=${JOBTECH_PAGE}&offset=${offset}`;
}

export function jobtechLocation(advert) {
  const a = advert?.workplace_address ?? {};
  const city = String(a.municipality ?? '').trim();
  if (a.country && a.country !== 'Sverige') return '';
  return city ? `${city}, Sweden` : 'Sweden';
}

const web = (u) => (/^https:\/\/[^\s@]+$/i.test(String(u ?? '').trim()) ? String(u).trim() : null);

/** The employer's own page for the role where the advert gives one, else the advert on Platsbanken. */
export const jobtechLink = (advert) => web(advert?.application_details?.url) ?? web(advert?.webpage_url);

/** One answer's adverts as the collector's common job shape. */
export function jobtechToJobs(answer, orgNumber) {
  if (!Array.isArray(answer?.hits) || !Number.isInteger(answer?.total?.value)) throw new Error('JobTech answered in a shape we do not know');
  return answer.hits
    .filter((h) => h && h.id != null && !h.removed && String(h.employer?.organization_number) === String(orgNumber))
    .map((h) => ({
      id: String(h.id),
      title: String(h.headline ?? '').replace(/\s+/g, ' ').trim(),
      location: jobtechLocation(h),
      url: jobtechLink(h),
      postedAt: h.publication_date || undefined,
      deadline: h.application_deadline || undefined,
    }))
    .filter((j) => j.title && j.url && j.location);
}
