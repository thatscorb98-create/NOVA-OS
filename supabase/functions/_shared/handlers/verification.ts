import type { JobContext, JobHandler } from '../jobs.ts';
import { fetchPageEvidence } from '../providers/website.ts';

/**
 * SENTINEL lead verification.
 *
 * Discovery keeps whatever a search provider returned, and a search result is
 * not proof of a business: parked domains, blogs, listicles and directory pages
 * all have emails and phone numbers on them. This check reads the page again and
 * decides from evidence whether it is a business page, so research, scoring and
 * outreach only run on leads that survived it.
 *
 * Deterministic on purpose: the same page always gets the same verdict, and the
 * reasons are stored with the lead. Nothing here guesses.
 */

export interface VerificationSignals {
  name_in_title: boolean;
  phone: boolean;
  address: boolean;
  hours: boolean;
  prices: boolean;
  services: boolean;
  contact: boolean;
  parked: boolean;
  listicle: boolean;
  enough_content: boolean;
}

export interface VerificationInput {
  businessName: string;
  title: string;
  description: string;
  text: string;
  emails: string[];
  wordCount: number;
  httpStatus: number;
  domain: string;
}

export interface VerificationResult {
  /** true = business page, false = rejected, null = could not be checked. */
  verified: boolean | null;
  reason: string;
  signals: VerificationSignals;
  /** How many independent business signals were on the page (phone, address, …). */
  business_signals: number;
}

const PARKED = /(domain (is |may be )?for sale|buy this domain|this domain is parked|domain parking|coming soon|under construction|site not found|account suspended)/i;
const LISTICLE = /\b(top \d+|best \d+|best [a-z ]{3,30} in |guide to|list of|directory|blog|newsletter|magazine|forum|wiki|review site)\b/i;
const PHONE = /(\+?\d[\d\s().-]{7,}\d)/;
const ADDRESS = /(\b\d{1,5}\s+[a-z][a-z\s.'-]{2,30}(street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd|way|court|ct)\b)|(\b[a-z]{1,2}\d{1,2}[a-z]?\s?\d[a-z]{2}\b)/i;
const HOURS = /(opening hours|open(ing)? (daily|today|until|from)|mon(day)?\s*[-–to]+\s*fri(day)?|mon(day)?\b.{0,20}\d{1,2}(:\d{2})?\s?(am|pm))/i;
const PRICES = /([$£€]\s?\d|\bfrom\s?[$£€]?\s?\d|\bpricing\b|\bprice list\b|\bour prices\b)/i;
const SERVICES = /\b(our services|services|what we do|about us|our team|treatments|menu|products|book(ing)?|appointments?)\b/i;
const CONTACT = /\b(contact us|get in touch|send (us )?a message|enquir(y|ies))\b/i;

function normalize(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function nameInTitle(businessName: string, title: string): boolean {
  const name = businessName.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const haystack = title.toLowerCase();

  if (!name || !haystack) return false;
  if (haystack.includes(name)) return true;

  // A two-word prefix is enough for "Leeds Dental Practice | Dentist in Leeds".
  const words = name.split(' ').filter((word) => word.length > 2);
  const prefix = words.slice(0, 2).join(' ');
  return prefix.length > 3 && haystack.includes(prefix);
}

/**
 * Decide whether a page is a business page. `null` input means the page could
 * not be read, which is never treated as a pass.
 */
export function verifyBusinessPage(input: VerificationInput | null, failure?: string): VerificationResult {
  const empty: VerificationSignals = {
    name_in_title: false,
    phone: false,
    address: false,
    hours: false,
    prices: false,
    services: false,
    contact: false,
    parked: false,
    listicle: false,
    enough_content: false,
  };

  if (!input) {
    return {
      verified: null,
      reason: failure ?? 'The site could not be read, so it could not be verified.',
      signals: empty,
      business_signals: 0,
    };
  }

  const text = normalize(`${input.title} ${input.description} ${input.text}`);
  const signals: VerificationSignals = {
    name_in_title: nameInTitle(input.businessName, input.title),
    phone: PHONE.test(text),
    address: ADDRESS.test(text),
    hours: HOURS.test(text),
    prices: PRICES.test(text),
    services: SERVICES.test(text),
    contact: input.emails.length > 0 || CONTACT.test(text),
    parked: PARKED.test(text),
    listicle: LISTICLE.test(input.title) || LISTICLE.test(input.description.slice(0, 160)),
    enough_content: input.wordCount >= 120,
  };

  const businessSignals = [
    signals.phone,
    signals.address,
    signals.hours,
    signals.prices,
    signals.services,
    signals.contact,
  ].filter(Boolean).length;

  if (signals.parked) {
    return {
      verified: false,
      reason: 'The page is a parked, for-sale or placeholder domain, not a business.',
      signals,
      business_signals: businessSignals,
    };
  }

  if (signals.listicle) {
    return {
      verified: false,
      reason: 'The page reads like a directory, blog or listicle rather than a business.',
      signals,
      business_signals: businessSignals,
    };
  }

  if (!signals.enough_content) {
    return {
      verified: false,
      reason: `The page has only ${input.wordCount} words, too little to be a real business page.`,
      signals,
      business_signals: businessSignals,
    };
  }

  if (businessSignals === 0) {
    return {
      verified: false,
      reason: 'No business evidence was found: no phone, address, hours, prices, services or contact route.',
      signals,
      business_signals: businessSignals,
    };
  }

  if (!signals.name_in_title && businessSignals < 2) {
    return {
      verified: false,
      reason: 'The page never names the business and shows only one business signal.',
      signals,
      business_signals: businessSignals,
    };
  }

  const found = [
    signals.phone ? 'phone' : null,
    signals.address ? 'address' : null,
    signals.hours ? 'opening hours' : null,
    signals.prices ? 'prices' : null,
    signals.services ? 'services' : null,
    signals.contact ? 'contact route' : null,
  ].filter(Boolean);

  return {
    verified: true,
    reason: `Business page confirmed with ${found.join(', ')}.`,
    signals,
    business_signals: businessSignals,
  };
}

export const sentinelVerifyLead: JobHandler = async (ctx: JobContext) => {
  const ownerId = ctx.job.owner_id;
  const leadId = typeof ctx.job.payload.leadId === 'string' ? ctx.job.payload.leadId : '';
  if (!leadId) throw new Error('sentinel.verify_lead needs a leadId.');

  const { data: lead, error } = await ctx.admin
    .from('leads')
    .select('id, business_name, website, domain')
    .eq('id', leadId)
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (error) throw new Error(`Could not load the lead: ${error.message}`);
  if (!lead) throw new Error('That lead no longer exists for this owner.');

  let page = null;
  let failure = '';

  if (lead.website) {
    const fetched = await fetchPageEvidence(lead.website as string);
    if (fetched.ok) {
      page = fetched.evidence;
    } else {
      failure = `The site could not be read: ${fetched.reason}`;
    }
  } else {
    failure = 'The lead has no website to check.';
  }

  const result = verifyBusinessPage(
    page
      ? {
          businessName: (lead.business_name as string) ?? '',
          title: page.title,
          description: page.description,
          text: page.text,
          emails: page.emails,
          wordCount: page.wordCount,
          httpStatus: page.httpStatus,
          domain: (lead.domain as string) ?? '',
        }
      : null,
    failure,
  );

  const now = new Date().toISOString();
  const { error: updateError } = await ctx.admin
    .from('leads')
    .update({
      verified: result.verified,
      verification: {
        checked_at: now,
        http_status: page?.httpStatus ?? null,
        page_ok: Boolean(page),
        business_signals: result.business_signals,
        signals: result.signals,
      },
      verification_reason: result.reason,
      ...(result.verified === false ? { status: 'rejected' } : {}),
    })
    .eq('id', leadId)
    .eq('owner_id', ownerId);

  if (updateError) throw new Error(`Could not save the verification: ${updateError.message}`);

  if (result.verified === true) {
    const snippet = typeof ctx.job.payload.snippet === 'string' ? ctx.job.payload.snippet : '';
    await ctx.admin.rpc('enqueue_agent_job', {
      p_kind: 'atlas.research',
      p_payload: { leadId, snippet, sourceUrl: page?.finalUrl ?? lead.website },
      p_idempotency_key: `research:${leadId}`,
      p_priority: 125,
      p_owner_id: ownerId,
    });
  }

  await ctx.log(
    result.verified === true ? 'info' : 'warn',
    `Lead check: ${result.verified === true ? 'verified' : result.verified === false ? 'rejected' : 'unverified'}.`,
    { leadId, reason: result.reason, businessSignals: result.business_signals },
  );

  return {
    leadId,
    verified: result.verified,
    reason: result.reason,
    businessSignals: result.business_signals,
  };
};
