// Remote job boards with public APIs (Remote OK, Remotive). These mostly add
// salary data and companies that hire remotely; contacts come from Apollo later.
// Both ask for attribution; we keep their job URLs on every lead.
import { http, cached, stripHtml, isEngRole, log, decodeEntities, domainFromUrl, sleep } from '../lib.js';

export async function remoteOk() {
  const data = await cached('remoteok', 12, () => http('https://remoteok.com/api')).catch(() => []);
  const jobs = (data || []).filter((j) => j && j.company && j.position);
  const out = jobs
    .filter((j) => isEngRole(j.position))
    .map((j) => ({
      name: j.company.trim(),
      domain: null,
      website: null,
      one_liner: null,
      long_description: stripHtml(j.description || '').slice(0, 6000) + ' ' + (j.tags || []).join(' '),
      team_size: null,
      location: j.location ? `Remote (${j.location})` : 'Remote',
      tags: j.tags || [],
      sources: ['remoteok'],
      source_urls: [j.url],
      jobs: [{
        title: j.position, url: j.url, location: j.location ? `Remote (${j.location})` : 'Remote', minExp: '',
        salary: j.salary_min && j.salary_max ? `$${Math.round(j.salary_min / 1000)}k-$${Math.round(j.salary_max / 1000)}k` : '',
        text: stripHtml(j.description || '').slice(0, 5000),
      }],
      salary_hint: j.salary_max ? { min: j.salary_min || j.salary_max, max: j.salary_max } : null,
      remote: true,
      contacts: [],
    }));
  log(`remoteok: ${out.length} engineering jobs`);
  return out;
}

export async function remotive() {
  const data = await cached('remotive', 12, () => http('https://remotive.com/api/remote-jobs?category=software-dev&limit=300')).catch(() => ({ jobs: [] }));
  const out = (data?.jobs || []).filter((j) => isEngRole(j.title)).map((j) => ({
    name: j.company_name.trim(),
    domain: null,
    website: null,
    one_liner: null,
    long_description: stripHtml(j.description || '').slice(0, 6000) + ' ' + (j.tags || []).join(' '),
    team_size: null,
    location: (j.candidate_required_location ? `Remote (${j.candidate_required_location})` : 'Remote'),
    tags: j.tags || [],
    sources: ['remotive'],
    source_urls: [j.url],
    jobs: [{ title: j.title, url: j.url, location: (j.candidate_required_location ? `Remote (${j.candidate_required_location})` : 'Remote'), minExp: '', salary: j.salary || '', text: stripHtml(j.description || '').slice(0, 5000) }],
    remote: true,
    contacts: [],
  }));
  log(`remotive: ${out.length} engineering jobs`);
  return out;
}

// Name -> domain lookup (free, no key). Used for board companies that have no website listed.
export async function guessDomain(name) {
  return cached(`domain:${name.toLowerCase()}`, 24 * 30, async () => {
    const r = await http(`https://autocomplete.clearbit.com/v1/companies/suggest?query=${encodeURIComponent(name)}`).catch(() => []);
    const want = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const hit = (r || []).find((x) => x.name && x.name.toLowerCase().replace(/[^a-z0-9]/g, '') === want);
    return hit?.domain || null;
  });
}

// ---------- Himalayas: search filtered to jobs hireable from your country ----------
const HIMALAYAS_QUERIES = ['software engineer', 'ai engineer', 'machine learning engineer', 'full stack engineer', 'backend engineer', 'frontend engineer', 'founding engineer'];

// The country search has well over 1,000 results per query, so read deeper than the first 100
// (cached 12h, a short pause between uncached pages; stops early once a page adds nothing new).
export async function himalayas(myCountry = 'India', pagesPerQuery = Number(process.env.HIMALAYAS_PAGES || 15)) {
  const seen = new Set();
  const out = [];
  for (const q of HIMALAYAS_QUERIES) {
    for (let page = 0; page < pagesPerQuery; page++) {
      const url = `https://himalayas.app/jobs/api/search?q=${encodeURIComponent(q)}&country=${encodeURIComponent(myCountry)}&page=${page + 1}`; // `offset` is ignored by this endpoint; `page` (1-based) works
      const r = await cached(`himalayas:p:${q}:${myCountry}:${page}`, 12, async () => { await sleep(300); return http(url); }).catch(() => null);
      const jobs = r?.jobs || [];
      let fresh = 0;
      for (const j of jobs) {
        const id = j.guid || j.applicationLink;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        fresh++;
        if (!isEngRole(j.title)) continue;
        const restr = j.locationRestrictions || [];
        const cur = j.currency || 'USD';
        const per = j.salaryPeriod && j.salaryPeriod !== 'annual' ? ` ${j.salaryPeriod}` : '';
        out.push({
          name: j.companyName.trim(),
          domain: null, website: null,
          one_liner: j.excerpt || null,
          long_description: stripHtml(j.description || '').slice(0, 6000),
          team_size: null,
          location: restr.length ? `Remote (${restr.join(', ')})` : 'Remote (Worldwide)',
          tags: [...(j.categories || []), ...(j.parentCategories || [])],
          sources: ['himalayas'],
          source_urls: [j.applicationLink],
          jobs: [{
            title: j.title, url: j.applicationLink,
            location: restr.length ? `Remote (${restr.join(', ')})` : 'Remote (Worldwide)',
            minExp: (j.seniority || []).join(', '),
            salary: j.maxSalary ? `${cur} ${j.minSalary || j.maxSalary} - ${j.maxSalary}${per}` : '',
            text: (j.excerpt || ''),
          }],
          remote: true,
          remote_open: true, // the search itself filtered to jobs open to your country
          contacts: [],
        });
      }
      if (jobs.length < 20 || !fresh) break;
    }
  }
  log(`himalayas: ${out.length} engineering jobs open to ${myCountry}`);
  return out;
}

// ---------- Jobicy ----------
export async function jobicy() {
  const r = await cached('jobicy', 12, () => http('https://jobicy.com/api/v2/remote-jobs?count=100&industry=engineering')).catch(() => null);
  const out = (r?.jobs || []).filter((j) => isEngRole(j.jobTitle)).map((j) => {
    const loc = j.jobGeo ? `Remote (${j.jobGeo})` : 'Remote';
    const sal = j.salaryMax || j.annualSalaryMax ? `${j.salaryCurrency || 'USD'} ${j.salaryMin || j.annualSalaryMin || ''} - ${j.salaryMax || j.annualSalaryMax}${j.salaryPeriod && j.salaryPeriod !== 'yearly' ? ` ${j.salaryPeriod}` : ''}` : '';
    return {
      name: String(j.companyName || '').trim(), domain: null, website: null, one_liner: null,
      long_description: stripHtml(j.jobDescription || j.jobExcerpt || '').slice(0, 6000) + ' ' + (j.jobIndustry || []).join(' '),
      team_size: null, location: loc, tags: j.jobIndustry || [], sources: ['jobicy'], source_urls: [j.url],
      jobs: [{ title: j.jobTitle, url: j.url, location: loc, minExp: j.jobLevel || '', salary: sal, text: j.jobExcerpt || '' }],
      remote: true, contacts: [],
    };
  }).filter((c) => c.name);
  log(`jobicy: ${out.length} engineering jobs`);
  return out;
}

// ---------- We Work Remotely (RSS) ----------
export async function weWorkRemotely() {
  const feeds = ['remote-programming-jobs', 'remote-full-stack-programming-jobs', 'remote-back-end-programming-jobs', 'remote-front-end-programming-jobs'];
  const out = [];
  const seen = new Set();
  for (const f of feeds) {
    const xml = await cached(`wwr:${f}`, 12, () => http(`https://weworkremotely.com/categories/${f}.rss`, { json: false })).catch(() => '');
    for (const item of String(xml || '').split('<item>').slice(1)) {
      const tag = (t) => decodeEntities((item.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)) || [])[1] || '').replace(/<!\[CDATA\[|\]\]>/g, '').trim();
      const title = tag('title');
      const link = tag('link') || tag('guid');
      if (!title || seen.has(link)) continue;
      seen.add(link);
      const [company, ...rest] = title.split(':');
      const role = rest.join(':').trim();
      if (!role || !isEngRole(role)) continue;
      const desc = tag('description');
      const site = desc.match(/<strong>URL:<\/strong>\s*<a href="([^"]+)"/i)?.[1] || null;
      const region = tag('region') || 'Remote';
      out.push({
        name: company.trim(), domain: site ? domainFromUrl(site) : null, website: site, one_liner: null,
        long_description: stripHtml(desc).slice(0, 6000), team_size: null,
        location: `Remote (${region})`, tags: [tag('category')], sources: ['weworkremotely'], source_urls: [link],
        jobs: [{ title: role, url: link, location: `Remote (${region})`, minExp: '', salary: '', text: stripHtml(desc).slice(0, 5000) }],
        remote: true, contacts: [],
      });
    }
  }
  log(`weworkremotely: ${out.length} engineering jobs`);
  return out;
}

// ---------- Working Nomads ----------
export async function workingNomads() {
  const data = await cached('workingnomads', 12, () => http('https://www.workingnomads.com/api/exposed_jobs/')).catch(() => []);
  const out = (data || []).filter((j) => /development|engineering|data/i.test(j.category_name || '') && isEngRole(j.title)).map((j) => {
    const loc = j.location ? `Remote (${j.location})` : 'Remote';
    return {
      name: String(j.company_name || '').trim(), domain: null, website: null, one_liner: null,
      long_description: stripHtml(j.description || '').slice(0, 6000) + ' ' + (j.tags || ''), team_size: null,
      location: loc, tags: String(j.tags || '').split(',').map((s) => s.trim()).filter(Boolean), sources: ['workingnomads'], source_urls: [j.url],
      jobs: [{ title: j.title, url: j.url, location: loc, minExp: '', salary: '', text: stripHtml(j.description || '').slice(0, 5000) }],
      remote: true, contacts: [],
    };
  }).filter((c) => c.name);
  log(`workingnomads: ${out.length} engineering jobs`);
  return out;
}

// ---------- Arbeitnow (free public API, no key; mostly Europe, has a remote flag) ----------
// The API asks for a link back and no abuse: a few pages, cached 12h, and every lead keeps the job URL.
// Its location is a city or country, so a remote job here becomes "Remote (<that place>)", never "Worldwide".
export async function arbeitnow(pages = Number(process.env.ARBEITNOW_PAGES || 4)) {
  const out = [];
  const seen = new Set();
  for (let page = 1; page <= pages; page++) {
    const r = await cached(`arbeitnow:${page}`, 12, async () => { await sleep(500); return http(`https://www.arbeitnow.com/api/job-board-api?page=${page}`); }).catch(() => null);
    const jobs = r?.data || [];
    for (const j of jobs) {
      if (!j?.remote || !j.company_name || !isEngRole(j.title) || seen.has(j.slug)) continue;
      seen.add(j.slug);
      const place = String(j.location || '').trim();
      const loc = place && !/^remote$/i.test(place) ? `Remote (${place})` : 'Remote';
      const text = stripHtml(j.description || '');
      out.push({
        name: j.company_name.trim(), domain: null, website: null, one_liner: null,
        long_description: text.slice(0, 6000) + ' ' + (j.tags || []).join(' '), team_size: null,
        location: loc, tags: j.tags || [], sources: ['arbeitnow'], source_urls: [j.url],
        jobs: [{ title: j.title, url: j.url, location: loc, minExp: '', salary: '', text: text.slice(0, 5000) }],
        remote: true, contacts: [],
      });
    }
    if (!r?.links?.next || !jobs.length) break;
  }
  log(`arbeitnow: ${out.length} remote engineering jobs`);
  return out;
}
