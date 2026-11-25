// Y Combinator companies: public yc-oss dataset + each company's public YC page
// (founders, job postings with salary range, minimum experience and visa info).
import { http, cached, pool, decodeEntities, domainFromUrl, splitName, log, sleep } from '../lib.js';

const BASE = 'https://yc-oss.github.io/api';

function recentBatchSlugs() {
  const y = new Date().getUTCFullYear();
  const out = [];
  for (const yr of [y, y - 1, y - 2]) for (const s of ['winter', 'spring', 'summer', 'fall']) out.push(`${s}-${yr}`);
  return out;
}

export async function ycCompanies() {
  const hiring = (await cached('yc:hiring', 20, () => http(`${BASE}/companies/hiring.json`)).catch(() => [])) || [];
  const recent = [];
  for (const slug of recentBatchSlugs()) {
    const arr = await cached(`yc:batch:${slug}`, 20, () => http(`${BASE}/batches/${slug}.json`).catch(() => [])).catch(() => []);
    if (Array.isArray(arr)) recent.push(...arr);
  }
  const bySlug = new Map();
  for (const c of [...hiring, ...recent]) if (c?.slug) bySlug.set(c.slug, c);
  const all = [...bySlug.values()].filter((c) => !c.status || c.status === 'Active');
  log(`yc: ${hiring.length} hiring + ${recent.length} recent-batch -> ${all.length} unique`);

  return all.map((c) => {
    const domain = domainFromUrl(c.website || '');
    return {
      _yc_slug: c.slug,
      name: c.name,
      domain,
      website: c.website || null,
      one_liner: c.one_liner || null,
      long_description: c.long_description || '',
      team_size: Number.isFinite(c.team_size) ? c.team_size : null,
      stage: c.stage || null,
      batch: c.batch || null,
      location: c.all_locations || null,
      regions: c.regions || [],
      tags: [...new Set([...(c.tags || []), ...(c.industries || [])])],
      is_hiring: Boolean(c.isHiring),
      sources: ['yc'],
      source_urls: [c.url || `https://www.ycombinator.com/companies/${c.slug}`],
      jobs: [],
      contacts: [],
    };
  });
}

// Founders + job postings from the company's YC page. Cached for a week.
export async function ycDetails(slug) {
  return cached(`yc:page:${slug}`, 24 * 7, async () => {
    await sleep(400); // be polite
    const html = await http(`https://www.ycombinator.com/companies/${slug}`, { json: false });
    const m = html.match(/data-page="([^"]+)"/);
    if (!m) return { founders: [], jobs: [] };
    let data;
    try { data = JSON.parse(decodeEntities(m[1])); } catch { return { founders: [], jobs: [] }; }
    const props = data?.props || {};
    const company = props.company || {};
    const founders = (company.founders || props.founders || [])
      .filter((f) => f && f.full_name && f.is_active !== false)
      .map((f) => ({ name: f.full_name, title: f.title || 'Founder', linkedin: f.linkedin_url || null }));
    const jobs = (props.jobPostings || company.jobPostings || []).map((j) => ({
      title: j.title,
      url: j.url ? `https://www.ycombinator.com${j.url}` : null,
      salary: j.salaryRange || '',
      minExp: j.minExperience || '',
      location: j.location || '',
      visa: j.visa || '',
      role: j.role || '',
    }));
    return { founders, jobs };
  });
}

export async function enrichYc(list, limit) {
  const todo = list.slice(0, limit);
  let done = 0;
  await pool(todo, 3, async (c) => {
    const d = await ycDetails(c._yc_slug).catch(() => null);
    done++;
    if (!d) return;
    c.jobs = d.jobs;
    c._founders = d.founders.map((f) => ({ ...splitName(f.name), ...f }));
  });
  log(`yc: loaded ${done} company pages`);
}
