// Y Combinator companies: public yc-oss dataset + each company's public YC page
// (founders, job postings with salary range, minimum experience and visa info).
import { http, cached, pool, decodeEntities, domainFromUrl, splitName, log, sleep, stripHtml, isEngRole } from '../lib.js';

const BASE = 'https://yc-oss.github.io/api';

// Every company of the last few batches, hiring or not (founder-first: many small teams never post a job).
// yc-oss mirrors the same Algolia index ycombinator.com/companies uses, as static JSON, so we don't touch
// the site's search (robots.txt disallows /companies?*). YC_BATCH_YEARS=4 covers this year and the 3 before.
function recentBatchSlugs() {
  const y = new Date().getUTCFullYear();
  const years = Math.max(1, Number(process.env.YC_BATCH_YEARS || 4));
  const out = [];
  for (let yr = y; yr > y - years; yr--) for (const s of ['winter', 'spring', 'summer', 'fall']) out.push(`${s}-${yr}`);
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

function pageProps(html) {
  const m = String(html || '').match(/data-page="([^"]+)"/);
  if (!m) return null;
  try { return JSON.parse(decodeEntities(m[1]))?.props || null; } catch { return null; }
}

// ---------- YC job board: remote and India engineering listings (public pages, allowed by robots.txt) ----------
// Adds job posts (with location, salary, experience) for YC companies whose own page we did not read this run.
// Companies merge with the yc-oss records by name.
// The page shows about 30 posts and ?page= only reshuffles them, so one page per location.
export async function ycJobBoard(myCountry = 'India', maxPages = Number(process.env.YC_JOB_PAGES || 1)) {
  const where = ['remote', String(myCountry || 'India').toLowerCase().replace(/[^a-z]+/g, '-')];
  const byCo = new Map();
  const seen = new Set();
  for (const w of where) {
    for (let page = 1; page <= maxPages; page++) {
      const url = `https://www.ycombinator.com/jobs/role/software-engineer/${w}${page > 1 ? `?page=${page}` : ''}`;
      const posts = await cached(`yc:jobs:${w}:${page}`, 12, async () => {
        await sleep(400);
        const props = pageProps(await http(url, { json: false }));
        return (props?.jobPostings || []).map((j) => ({
          id: j.id, title: j.title, url: j.url, location: j.location || '', salary: j.salaryRange || '', minExp: j.minExperience || '',
          visa: j.visa || '', role: j.role || '', company: j.companyName, companyUrl: j.companyUrl, batch: j.companyBatchName, oneLiner: j.companyOneLiner,
        }));
      }).catch(() => []);
      let fresh = 0;
      for (const j of posts || []) {
        if (!j.id || seen.has(j.id)) continue;
        seen.add(j.id);
        fresh++;
        if (!j.company || !isEngRole(j.title)) continue;
        const slug = String(j.companyUrl || '').split('/companies/')[1]?.split(/[/?#]/)[0] || null;
        const key = slug || j.company;
        const c = byCo.get(key) || {
          _yc_slug: slug, name: j.company, domain: null, website: null, one_liner: j.oneLiner || null,
          long_description: j.oneLiner || '', team_size: null, batch: j.batch || null, location: null, regions: [], tags: [],
          is_hiring: true, sources: ['yc'], source_urls: [slug ? `https://www.ycombinator.com/companies/${slug}` : url], jobs: [], contacts: [],
        };
        c.jobs.push({ title: j.title, url: j.url ? `https://www.ycombinator.com${j.url}` : null, salary: j.salary, minExp: j.minExp, location: j.location, visa: j.visa, role: j.role });
        byCo.set(key, c);
      }
      if (!fresh) break;
    }
  }
  const out = [...byCo.values()];
  log(`yc job board: ${seen.size} posts, ${out.length} companies with engineering roles (remote + ${where[1]})`);
  return out;
}

// ---------- YC job descriptions, read only for leads whose region is not stated ----------
// The description often says "US only", "must overlap with PST" or "open to India". Cached a week.
export async function ycJobTexts(list, limit = 150) {
  const jobs = [];
  for (const c of list) {
    for (const j of (c.jobs || []).filter((x) => x.url && /ycombinator\.com\/companies\//.test(x.url) && !x.text && isEngRole(x.title)).slice(0, 2)) jobs.push(j);
    if (jobs.length >= limit) break;
  }
  let got = 0;
  await pool(jobs.slice(0, limit), 3, async (j) => {
    const text = await cached(`yc:jobpage:${j.url}`, 24 * 7, async () => {
      await sleep(400);
      const job = pageProps(await http(j.url, { json: false }))?.job;
      return job ? stripHtml(String(job.description || '')).slice(0, 5000) : '';
    }).catch(() => '');
    if (text) { j.text = text; got++; }
  });
  log(`yc: read ${got} job descriptions for leads with no stated region`);
}
