// Apollo.io: search is free (0 credits) but returns no emails; enrichment (people/match)
// costs about 1 credit per email. We spend credits only on the best-scoring leads.
import { http, log, sleep, domainFromUrl } from '../lib.js';

const API = 'https://api.apollo.io/api/v1';

function qs(params) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) v.forEach((x) => u.append(`${k}[]`, x));
    else u.append(k, String(v));
  }
  return u.toString();
}

// Apollo's free plan answers 403 API_INACCESSIBLE for people search and people/match, even with a master key.
// After the first 401/403 we stop calling Apollo for the rest of the run (no wasted calls, no credits counted).
const denied = new Set();
export const apolloBlocked = (path = '/people/match') => denied.has(path);

async function call(key, path, params) {
  if (denied.has(path)) { const e = new Error(`apollo ${path} not available on this plan`); e.status = 403; throw e; }
  await sleep(250); // stay well under 600 calls/hour
  return http(`${API}${path}?${qs(params)}`, {
    method: 'POST',
    headers: { 'x-api-key': key, 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
    body: '{}',
    retries: 1,
  }).catch((e) => {
    if (e.status === 401 || e.status === 403) { denied.add(path); log(`apollo: ${path} returned ${e.status}, not calling it again this run (${String(e.body || '').match(/"error":"([^"]{0,120})/)?.[1] || 'no access'})`); }
    throw e;
  });
}

const FOUNDER_TITLES = ['CEO', 'Founder', 'Co-Founder', 'Chief Executive Officer', 'Cofounder'];

// Discover founders of small companies that are currently hiring software engineers.
export async function apolloDiscover(key, { pages = 3, locations = [] } = {}) {
  const out = [];
  const queries = [
    { q_organization_job_titles: ['software engineer', 'machine learning engineer', 'ai engineer', 'full stack engineer', 'backend engineer'] },
    { q_organization_job_titles: ['founding engineer', 'software developer'] },
  ];
  for (const q of queries) {
    for (let page = 1; page <= pages; page++) {
      try {
        const r = await call(key, '/mixed_people/api_search', {
          person_titles: FOUNDER_TITLES,
          include_similar_titles: false,
          person_seniorities: ['founder', 'owner', 'c_suite'],
          organization_num_employees_ranges: ['1,10', '11,20', '21,50'],
          organization_job_locations: ['remote'],
          organization_locations: locations.length ? locations : undefined,
          ...q,
          page,
          per_page: 100,
        });
        for (const p of r.people || []) {
          out.push({
            apollo_id: p.id,
            first_name: p.first_name,
            title: p.title,
            has_email: p.has_email,
            org_name: p.organization?.name,
          });
        }
        if (!r.people?.length) break;
      } catch (e) {
        if (e.status === 401 || e.status === 403) return { people: out, blocked: true };
        log(`apollo search failed: ${e.message} ${e.body || ''}`);
        break;
      }
    }
  }
  const seen = new Set();
  const people = out.filter((p) => p.org_name && p.has_email !== false && !seen.has(p.org_name) && seen.add(p.org_name));
  log(`apollo: discovered ${people.length} founders at small hiring companies`);
  return { people, blocked: false };
}

// Founder names at a known domain (free).
export async function apolloFoundersAt(key, domain) {
  try {
    const r = await call(key, '/mixed_people/api_search', {
      q_organization_domains_list: [domain],
      person_titles: FOUNDER_TITLES,
      include_similar_titles: true,
      per_page: 5,
      page: 1,
    });
    return (r.people || []).map((p) => ({ apollo_id: p.id, first_name: p.first_name, title: p.title, has_email: p.has_email }));
  } catch { return []; }
}

// Reveal a work email (about 1 credit when found).
export async function apolloEnrich(key, params) {
  try {
    const r = await call(key, '/people/match', { ...params, reveal_personal_emails: false, reveal_phone_number: false });
    const p = r.person;
    if (!p) return null;
    const org = p.organization || {};
    return {
      email: p.email && !/email_not_unlocked|domain\.com/.test(p.email) ? p.email : null,
      email_status: p.email_status,
      first_name: p.first_name,
      last_name: p.last_name,
      name: p.name,
      title: p.title,
      linkedin: p.linkedin_url,
      org: {
        name: org.name,
        domain: org.primary_domain || domainFromUrl(org.website_url || ''),
        website: org.website_url,
        team_size: org.estimated_num_employees || null,
        one_liner: org.short_description ? org.short_description.split(/(?<=\.)\s/)[0] : null,
        description: org.short_description || '',
        tags: [...(org.keywords || []).slice(0, 15), org.industry].filter(Boolean),
        founded: org.founded_year || null,
        funding_total: org.total_funding || null,
        funding_stage: org.latest_funding_stage || null,
      },
    };
  } catch (e) {
    if (!denied.has('/people/match')) log(`apollo enrich failed: ${e.message}`);
    return null;
  }
}
