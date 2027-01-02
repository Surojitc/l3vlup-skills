/**
 * Experienced seats next to the deal and trading desks: consulting, corporate
 * development, strategic finance, strategy and operations, product, ratings,
 * and the investing seats at venture and mid-market private equity firms.
 *
 * WHY THIS EXISTS
 * lib/seniority.mjs reads experienced postings at banks, funds, trading firms
 * and AI labs, and only their investing, banking, trading and engineering
 * seats. Every other board was read in full each day and its experienced
 * postings thrown away: on 26 December 2026 that was 30,154 of 34,101 postings
 * on the Greenhouse, Ashby and Lever boards, and the tracker held no
 * experienced role at all in consulting or product, five in corporate
 * development and eight in finance. These are the seats people leave banking
 * for, and move into it from. Nothing new is requested to read them.
 *
 * THE RULE, precision first, as in seniority.mjs:
 *   1. A title naming sales, support, recruiting, legal, engineering or
 *      warehouse work is refused, whatever else it says.
 *   2. So is one that is early career (the other path's) or too senior for the
 *      site. At a company outside finance a director or vice president runs a
 *      function, so both are too senior there; in consulting and ratings a
 *      vice president is a mid-career grade and a director is not.
 *   3. What is left must name one of the functions below, on the title.
 *
 * Software engineering at a technology company is deliberately not here: there
 * are thousands, and they would bury everything else on the board.
 *
 * Pure, no imports, tested in scripts/__tests__/adjacent-seats.test.mjs.
 */

/** Firms whose own work is advice. Independent Advisory firms also have a deal team, read by seniority.mjs first. */
const ADVISORY_TIERS = new Set(['Consulting', 'Independent Advisory']);
/** Companies that hire for these functions rather than sell them. */
const CORPORATE_TIERS = new Set(['Fintech', 'Enterprise Tech', 'Big Tech', 'AI Lab']);
const RATINGS_TIER = 'Research & Ratings';

/** Venture and mid-market private equity firms, whose boards often carry their portfolio companies' jobs too. */
const PRIVATE_FUND_TIERS = new Set(['Growth Equity', 'Mid-Market']);

/**
 * Funds, managers, trading firms and mid-size banks. Their desks are read by
 * seniority.mjs; these are the seats around the desk. The largest banks are
 * left out: their boards hold thousands of such postings.
 */
const FINANCE_FIRM_TIERS = new Set(['Asset Manager', 'Megafund', 'Middle Market', 'Elite Boutique', 'Multi-Manager', 'Single-Manager', 'Systematic', 'Trading Tech', 'Prop Trading']);

/** True for a company outside finance and advice, whose rows are capped apart. */
export const isCorporateTier = (tier) => CORPORATE_TIERS.has(tier);

/** True for a firm whose board this file reads. */
export const readsAdjacent = (tier) => ADVISORY_TIERS.has(tier) || CORPORATE_TIERS.has(tier) || PRIVATE_FUND_TIERS.has(tier) || FINANCE_FIRM_TIERS.has(tier) || tier === RATINGS_TIER;

const EARLY_OR_NOT_A_ROLE =
  /\b(intern|interns|internship|graduates?|grad|new[\s-]?grad|campus|students?|apprentice\w*|trainee|placement|co-?op|junior|jr|entry[\s-]?level|early[\s-]?careers?|fellow|fellowship|rotational|class of|talent (community|pool|network)|expression of interest|general (interest|application)|future opportunit\w*|open application|phd|stagiaire|werkstudent\w*|praktik\w*|alternan\w*|stage|part[\s-]?time|temp|temporary|contractor|volunteer|founder|founding)\b|\b20(2[6-9]|3\d)\b/i;

const TOO_SENIOR = /\b(managing director|head|partner|chief|c[efot]o|president|general manager|country manager|global lead)\b/i;
const SENIOR_AT_A_COMPANY = /\b(director|vp|svp|evp|vice president|principal|staff|distinguished|group product)\b/i;
/** "Vice President" is a mid-career grade at an advisory or ratings firm. */
const withoutVicePresident = (t) => t.replace(/\b(?:senior |associate )?vice[\s-]president\b/gi, ' ');

/** Work that is none of these seats, at any of these firms. */
const NOT_A_SEAT =
  /\b(engineer\w*|engenheir\w*|desenvolved\w*|developer|architect\w*|devops|programmer|\bqa\b|tester|\bsre\b|account (executive|manager|director)|sales|\bsdr\b|\bbdr\b|\bgtm\b|go[\s-]to[\s-]market|customer|client (service|success|support|engagement|solutions)|support|solutions? (consultant|architect|specialist)|implementation|onboarding|recruit\w*|talent|\bhr\b|hrbp|human (resources|capital)|people|payroll|benefits|total rewards|compensation|commissions?|counsel|attorney|lawyer|paralegal|legal|marketing|communications|content|brand|social media|creative|design\w*|\bux\b|\bui\b|copywriter|editor|assistant|receptionist|administrat\w*|coordinator|office manager|facilities|workplace|warehouse|logistics|supply chain|manufactur\w*|hardware|mechanical|electrical|clinical|nurse|driver|technician|security|cyber\w*|data scientist|executive business partner|program manager|production|revenue (strategy|operations)|deal strategy|rfp|\bit\b|information technology|procurement|vendor|sourcing|trainer|instructor|translator|linguist|e-?discovery|geotechnical|construction|accounts (payable|receivable)|collections?|bookkeeper|billing|deal desk|underwriter)\b/i;

/* ------------------------------ at a company ------------------------------ */

const CORP_DEV = /\b(corporate development|corp(?:orate)?\.? dev|mergers (&|and) acquisitions|m&a|corporate strategy|(strategic )?investments? (&|and) (m&a|partnerships)|corporate ventures?)\b/i;
/** Work done after or around a deal, which is accounting, or a system. */
const NOT_CORP_DEV = /\b(account(ing|ant)|integration|quality|techops|systems?)\b/i;
const FINANCE =
  /\b(strategic finance|corporate finance|finance (&|and) strategy|strategy (&|and) finance|fp&a|financial planning|financial analyst|finance (manager|analyst|associate|business partner|lead)|(business|commercial|product|revenue|r&d) finance|finance,|financial reporting|technical accounting|investor relations|treasury (analyst|manager|associate|lead|specialist|controller)|(analyst|manager|associate|lead),? (?:\w+ )?treasury|(senior|staff|general ledger|revenue|fund|cost) accountant|accounting (manager|analyst|lead)|accountant|tax (manager|analyst|associate|accountant|lead)|internal audit\w*)\b/i;
/**
 * "Business controller" is what Nordic, Dutch and German companies call the
 * planning and analysis seat an American one calls FP&A. A project, plant or
 * accounting controller is not one, and neither is a bare "Controller".
 */
const BUSINESS_CONTROLLER = /\bbusiness controll(?:er|ing)\b|\bfinancial risk (?:analyst|manager|specialist)\b/i;
const CAPITAL_MARKETS = /\b(capital markets|structured finance|debt capital|securitis?z?ation|warehouse financ\w*)\b/i;
const CREDIT_RISK = /\bcredit (risk|strategy|strategist|policy|analyst|portfolio)\b|\b(credit|portfolio) risk\b/i;
const STRATEGY_OPS =
  /\b(business operations|biz ?ops|strategy (&|and) (business )?(operations|ops|analytics|planning)|strategic operations|business strategy|strategic (initiatives|planning)|(product|growth|commercial|company|global|central|pricing) strategy|strategy (manager|analyst|associate|lead))\b/i;
const PRODUCT = /\b(product (manager|lead|owner)|(manager|lead),? product management)\b/i;
const NOT_PRODUCT = /\b(product (marketing|operations|support|analyst|specialist)|program manager|technical program)\b/i;

/* ----------------------------- at an adviser ------------------------------ */

const CONSULTING_GRADE =
  /\b((senior |associate |management |strategy |principal |lead )?consultant|management berater|unternehmensberater|engagement manager|case team leader|project leader|associate principal|associate|manager|vice president|senior analyst|analyst)\b/i;
/** What an adviser advises on. A grade with none of these says nothing about the work. */
const CONSULTING_WORK =
  /\b(management consult\w*|strategy|consulting|management berater|unternehmensberat\w*|life sciences|healthcare|competition|antitrust|economics?|energy|finance|financial (advisory|services)|m&a|transaction\w*|valuations?|restructuring|turnaround|insolvency|performance improvement|commercial|disputes|litigation|labou?r|private equity|due diligence|capital markets|wealth|payments|banking|insurance|sustainab\w*|transport\w*|tax advisory|corporate finance|pricing|growth|operations|automotive|industrials)\b/i;
/** Technology delivery sold as consulting, and the adviser's own back office. */
const NOT_CONSULTING =
  /\b(murex|temenos|calypso|avaloq|salesforce|servicenow|sap|oracle|workday|guidewire|java|python|\.net|c#|sql|databricks|snowflake|cloud|azure|aws|data (model\w*|migration|analyst|engineer\w*|scien\w*|govern\w*)|test(ing)?|scrum|agile|product owner|business intelligence|research associate|expert|forensic technology|t[eé]cnico|analista|consultor|oficial|project manager|business development|operations analyst|accounting|fund|payables|speaker)\b/i;

/* ------------------------------ at a ratings firm ------------------------- */

const RATINGS = /\b(ratings?|abs|cmbs|rmbs|clo|structured|credit|funds?|financial institutions|sovereign|public finance|project finance|corporates?|insurance|private (credit|markets)|equity|market|commodit\w*|oil|gas|lng|power|freight|refining|products|energy|macro|economi(?:st|cs)|infrastructure|etf|advisory|policy)\b/i;
const RATINGS_GRADE = /\b(analyst|associate|research(er)?|strategist|economist)\b/i;
/** "Investor Coverage" and "Market Research" sell and study the product; neither is an analyst's seat. */
const NOT_RATINGS = /\b(investor coverage|market research|data|revenue|business|product|quality|systems|operations|desk|commercial|tax|treasury|surveillance technology)\b/i;

/* -------------------------------- at a fund ------------------------------- */

/**
 * The fund's own investing seat. "Research Associate" is not one: at Flagship
 * it is a bench scientist. A bare "Associate" is, because nothing else on
 * these boards is titled by grade alone.
 */
const FUND_SEAT = /\b(invest(ment|ments|ing|or)|venture capital|private (equity|debt|credit))\b/i;
const FUND_GRADE = /\b(analyst|associate|vice president|vp|principal|investor)\b/i;
const NOT_FUND_SEAT = /\b(operations|data|accounting|finance|platform|portfolio company|project management)\b/i;

/* ------------------------- around the desk at a fund ---------------------- */

const FUND_FINANCE = /\b(fund (accounting|accountant|finance|controller)|product control(ler)?|financial control(ler)?|valuations?|operational due diligence|investor relations|capital formation|transaction support|management company finance|trader compensation|tax (&|and) structuring)\b/i;
const FUND_RISK = /\b(risk (analyst|manager|associate|specialist|strategist)|(market|credit|counterparty|counterpart credit|portfolio|investments?|liquidity) risk)\b/i;
const FUND_INVESTING = /\b((infrastructure|private|structured|corporate|real estate) (credit|debt)|asset[\s-]based finance|secondaries|(analyst|associate),? primary|portfolio analytics)\b/i;
const COMPLIANCE = /\b(compliance (analyst|associate|officer|manager|specialist|lead)|(analyst|associate|officer|manager|specialist),? (?:\w+ )?compliance|(aml|kyc|financial crime|anti[\s-]money laundering)\b.*\b(analyst|associate|officer|manager|specialist|lead|investigator))\b/i;
const COMPLIANCE_EXCLUDED = /\b(tech|technology|product|software|tax|training|uat|technical|night shift|operator|payable)\b/i;

/* ----------------- advising the family, at a wealth manager ----------------- */

/**
 * A multi-family office's main seat is advising its families, and until
 * December 2026 no rule here read it: 63 postings at ICONIQ, Pathstone, Soros
 * and Tolleson gave six rows. Read on the title alone and only with a grade,
 * at managers and at the growth funds that grew out of a family office.
 */
const WEALTH_SEAT = /\b(family office (advis\w+|services|management)|(client|wealth|private wealth|financial) (advis(?:ory|ors?|ers?)|planning|planners?)|wealth management|trusts? (&|and) estates?|estate planning)\b/i;
/** Selling products to the public (insurance, loans, branch banking) is left out below, whatever the grade. */
/** Graded seats only: a bare "Wealth Advisor" or "Financial Planner" brings a book of clients. */
const WEALTH_GRADE = /\b(analyst|associate|vice president|vp)\b/i;
const NOT_WEALTH = /\b(operations|reporting|platform|technology|data|product|distribution|wholesal\w*|intermediary|channel|strategic accounts|branch|risk|compliance|accounting|insurance|annuit\w+|retail|mortgages?|lending|loans?|deposits?|tellers?|call cent(?:er|re)|contact cent(?:er|re)|relationship (?:manager|associate|banker|officer)|personal bank\w*|workplace|retirement plans?|401\(?k\)?)\b/i;
/** An associate of the family office itself, named by grade alone. */
const FAMILY_OFFICE_GRADE = /^(senior )?(associate|analyst|vice president|vp),? (?:- )?(?:(?:single|multi)[\s-])?family office$|^(?:(?:single|multi)[\s-])?family office,? (?:- )?(senior )?(associate|analyst|vice president|vp)$/i;
/** Choosing investments or managers for the firm's own clients, which the investing rule in sync-ats reads only as "Investment Associate". */
const CHOOSES_INVESTMENTS = /\b(investments|(direct|co-?|alternative) invest\w*|(manager|fund) (research|selection)|investment (?:(?:&|and) )?(?:markets? )?research|asset allocation|investment strateg\w*)\b/i;
const CHOOSES_GRADE = /\b(analyst|associate|vice president|vp|strategist)\b/i;
const WEALTH_TIERS = new Set(['Asset Manager', 'Growth Equity']);
/**
 * "Investment Manager" is the grade between associate and principal at European,
 * Gulf and African funds and development banks, where an American firm writes
 * "Vice President". Only that phrase, or a graded "investment execution" seat:
 * a manager of investment operations, reporting or services is not one.
 */
const INVESTMENT_MANAGER = /\binvestment (?:managers?|associates?|execution)\b/i;
const NOT_INVESTMENT_MANAGER = /\binvestment (?:manager|associate)s?,? (?:research|relations?|services|operations|data|onboarding|oversight)\b|\b(private client|property|trainee)\b/i;

function levelOf(t) {
  if (/\bmba\b/i.test(t) && /\bassociate\b/i.test(t)) return 'mba-associate';
  if (/\bvice president\b|\bvp\b/i.test(t)) return 'vp';
  if (/\bassociate\b/i.test(t)) return 'associate';
  if (/\banalyst\b/i.test(t)) return 'experienced-analyst';
  return 'investment-professional';
}

/**
 * The seat a title describes at a firm of this tier, with the area it is
 * published under, or null.
 *
 * @param {string} title
 * @param {{ tier?: string, department?: string }} [ctx]
 * @returns {{ seniority: string, function: string, vertical: string } | null}
 */
export function classifyAdjacentSeat(title, { tier, department } = {}) {
  // "Investment Associates" is one posting for several seats, not another job.
  const t = String(title ?? '').replace(/\s+/g, ' ').replace(/\b(associate|analyst|manager)s\b/gi, '$1').trim();
  if (!t || !readsAdjacent(tier)) return null;
  const mba = /\bmba\b/i.test(t) && /\bassociate\b/i.test(t);
  if (!mba && EARLY_OR_NOT_A_ROLE.test(t)) return null;
  const corporate = CORPORATE_TIERS.has(tier);
  if (TOO_SENIOR.test(withoutVicePresident(t).replace(/\bbusiness partner\b/gi, ' '))) return null;
  if (corporate ? SENIOR_AT_A_COMPANY.test(t) : /\bdirector\b/i.test(t.replace(/\bassociate director\b/gi, ' '))) return null;
  if (NOT_A_SEAT.test(t)) return null;
  const seat = (fn, vertical) => ({ seniority: levelOf(t), function: fn, vertical });

  if ((WEALTH_TIERS.has(tier) || PRIVATE_FUND_TIERS.has(tier) || tier === 'Megafund') && INVESTMENT_MANAGER.test(t) && !NOT_INVESTMENT_MANAGER.test(t) && !NOT_WEALTH.test(t) && !NOT_FUND_SEAT.test(t))
    return seat('investing', tier === 'Growth Equity' ? 'Venture Capital' : tier === 'Mid-Market' ? 'Private Equity' : 'Asset Management');

  if (WEALTH_TIERS.has(tier) && WEALTH_SEAT.test(t) && WEALTH_GRADE.test(t) && !NOT_WEALTH.test(t)) return seat('wealth', 'Wealth Management');

  if (WEALTH_TIERS.has(tier) && !NOT_WEALTH.test(t)) {
    if (FAMILY_OFFICE_GRADE.test(t)) return seat('wealth', 'Wealth Management');
    if (CHOOSES_INVESTMENTS.test(t) && CHOOSES_GRADE.test(t) && !NOT_FUND_SEAT.test(t)) return seat('investing', 'Asset Management');
  }

  if (corporate) {
    if (CORP_DEV.test(t) && !NOT_CORP_DEV.test(t)) return seat('corporate-development', 'Corporate Development');
    if (PRODUCT.test(t) && !NOT_PRODUCT.test(t)) return seat('product', 'Product Management');
    if (FINANCE.test(t) || BUSINESS_CONTROLLER.test(t) || CAPITAL_MARKETS.test(t)) return seat('finance', 'Finance & Accounting');
    if (tier === 'Fintech' && CREDIT_RISK.test(t) && !/\boperations\b/i.test(t)) return seat('risk', 'Risk');
    if (tier === 'Fintech' && COMPLIANCE.test(t) && !COMPLIANCE_EXCLUDED.test(t)) return seat('compliance', 'Compliance & Legal');
    if (STRATEGY_OPS.test(t)) return seat('strategy-operations', 'Operations');
    return null;
  }
  if (PRIVATE_FUND_TIERS.has(tier)) {
    const own = (FUND_SEAT.test(t) && FUND_GRADE.test(t) && !NOT_FUND_SEAT.test(t)) || /^(senior )?associate$/i.test(t);
    return own ? seat('private-markets', /\b(debt|credit)\b/i.test(t) ? 'Private Credit' : tier === 'Growth Equity' ? 'Venture Capital' : 'Private Equity') : null;
  }
  if (FINANCE_FIRM_TIERS.has(tier)) {
    if (CORP_DEV.test(t) && !NOT_CORP_DEV.test(t)) return seat('corporate-development', 'Corporate Development');
    // Operational and enterprise risk are the second line, not the Risk area.
    if (FUND_RISK.test(t) && !/\b(operational|enterprise|model|vendor|third[\s-]party) risk\b/i.test(t)) return seat('risk', 'Risk');
    if (FUND_FINANCE.test(t) || FINANCE.test(t) || BUSINESS_CONTROLLER.test(t)) return seat('finance', 'Finance & Accounting');
    if (FUND_INVESTING.test(t) && /\b(analyst|associate|vice president|vp|principal|manager)\b/i.test(t) && !/\b(reporting|operations|wealth)\b/i.test(t))
      return seat('private-markets', /\b(credit|debt|asset[\s-]based)\b/i.test(t) ? 'Private Credit' : 'Asset Management');
    if (COMPLIANCE.test(t) && !COMPLIANCE_EXCLUDED.test(t)) return seat('compliance', 'Compliance & Legal');
    return null;
  }
  if (tier === RATINGS_TIER) {
    return RATINGS.test(t) && RATINGS_GRADE.test(t) && !NOT_RATINGS.test(t) ? seat('ratings', /\bequity research\b/i.test(t) ? 'Equity Research' : 'Research & Ratings') : null;
  }
  if (NOT_CONSULTING.test(t) || !CONSULTING_GRADE.test(t)) return null;
  return CONSULTING_WORK.test(t) || CONSULTING_WORK.test(String(department ?? '')) || /^(senior |associate )?consultant$/i.test(t)
    ? seat('consulting', 'Consulting')
    : null;
}

/**
 * True for a corporate finance, deal, treasury, risk or investing seat, and not
 * for bookkeeping, tax, audit or a product or operations job.
 *
 * Set per firm by `experiencedSeats: "finance"` in the registry, for companies
 * outside finance whose board has one or two seats this site's readers want.
 * An employer with one opening is worth listing; its accountants and product
 * managers are not the reason it is here.
 */
const FINANCE_FUNCTIONS = new Set(['corporate-development', 'finance', 'risk', 'investing', 'private-markets', 'wealth', 'ratings']);
const GENERAL_ACCOUNTING = /\b(account(ing|ants?)|financial reporting|tax|internal audit\w*|controllers?|comptroller|bookkeep\w*|close manager)\b/i;
export function isFinanceOrDealSeat(title, seat) {
  return Boolean(seat) && FINANCE_FUNCTIONS.has(seat.function) && !GENERAL_ACCOUNTING.test(String(title ?? '').replace(/\b(business|treasury) controller\b/gi, ' '));
}
