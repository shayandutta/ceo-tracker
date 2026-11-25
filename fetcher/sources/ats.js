// Public job-board APIs of the hiring tools startups use (Ashby, Greenhouse, Lever).
// Ashby often includes the compensation range. We guess the board slug from the company name/domain.
import { http, cached, stripHtml, log, pool } from '../lib.js';

function slugs(c) {
  const out = new Set();
  if (c.domain) out.add(c.domain.split('.')[0]);
  const n = String(c.name || '').toLowerCase();
  out.add(n.replace(/[^a-z0-9]/g, ''));
  out.add(n.trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''));
  return [...out].filter((s) => s && s.length > 1).slice(0, 2);
}

async function ashby(slug) {
  const r = await http(`https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`);
  return (r.jobs || []).filter((j) => j.isListed !== false).map((j) => ({
    title: j.title, url: j.jobUrl, location: j.location || (j.isRemote ? 'Remote' : ''), minExp: '',
    salary: j.compensation?.compensationTierSummary || j.compensation?.scrapeableCompensationSalarySummary || '',
    text: stripHtml(j.descriptionPlain || j.descriptionHtml || '').slice(0, 2000),
  }));
}
async function greenhouse(slug) {
  const r = await http(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`);
  return (r.jobs || []).map((j) => {
    const text = stripHtml(j.content || '').slice(0, 2500);
    return { title: j.title, url: j.absolute_url, location: j.location?.name || '', minExp: '', salary: '', text };
  });
}
async function lever(slug) {
  const r = await http(`https://api.lever.co/v0/postings/${slug}?mode=json`);
  return (r || []).map((j) => ({
    title: j.text, url: j.hostedUrl, location: j.categories?.location || '', minExp: '',
    salary: j.salaryRange ? `${j.salaryRange.currency || '$'}${j.salaryRange.min}-${j.salaryRange.max}` : '',
    text: (j.descriptionPlain || '').slice(0, 2000),
  }));
}

export async function atsJobs(companies, limit = 60) {
  const todo = companies.filter((c) => !c.jobs?.length).slice(0, limit);
  let found = 0;
  await pool(todo, 4, async (c) => {
    for (const slug of slugs(c)) {
      for (const [name, fn] of [['ashby', ashby], ['greenhouse', greenhouse], ['lever', lever]]) {
        const jobs = await cached(`ats:${name}:${slug}`, 24 * 3, () => fn(slug).catch(() => null));
        if (jobs && jobs.length) {
          c.jobs = jobs.slice(0, 25);
          c.sources = [...new Set([...(c.sources || []), name])];
          found++;
          return;
        }
      }
    }
  });
  log(`ats: probed ${todo.length} companies, found job boards for ${found}`);
}
