// Public job-board APIs of the hiring tools startups use (Ashby, Greenhouse, Lever, Workable, Recruitee).
// All are documented, key-free endpoints meant for embedding a company's job list on its own site.
// Ashby often includes the compensation range; all of them include the full job description, which
// score.js reads for region limits ("US only", "open to India"). The board slug comes from a link to the
// board found in the company's own text (exact), or is guessed from the company domain/name.
import { http, cached, stripHtml, log, pool, normName } from '../lib.js';

// Links to a company's board in any text we already have: "jobs.ashbyhq.com/acme", "acme.recruitee.com" ...
const LINK_RES = [
  ['ashby', /jobs\.ashbyhq\.com\/([a-z0-9][a-z0-9._-]{1,60})/gi],
  ['greenhouse', /(?:job-)?boards(?:-api)?\.greenhouse\.io\/(?:v1\/boards\/)?([a-z0-9][a-z0-9_-]{1,60})/gi],
  ['lever', /jobs\.(?:eu\.)?lever\.co\/([a-z0-9][a-z0-9._-]{1,60})/gi],
  ['workable', /apply\.workable\.com\/([a-z0-9][a-z0-9_-]{1,60})/gi],
  ['recruitee', /\b([a-z0-9][a-z0-9-]{1,60})\.recruitee\.com/gi],
];
const NOT_SLUG = /^(embed|j|api|v1|jobs|careers|boards|www|static|assets|privacy)$/i;

export function atsLinks(c) {
  const text = [c.long_description, ...(c.source_urls || []), ...(c.jobs || []).flatMap((j) => [j.url, j.text])].filter(Boolean).join(' ');
  const out = [];
  for (const [ats, re] of LINK_RES) {
    for (const m of text.matchAll(re)) {
      const slug = m[1].toLowerCase().replace(/[._-]+$/, '');
      if (!NOT_SLUG.test(slug) && !out.some((x) => x.ats === ats && x.slug === slug)) out.push({ ats, slug });
    }
  }
  return out.slice(0, 3);
}

function slugs(c) {
  const out = new Set();
  if (c.domain) out.add(c.domain.split('.')[0]);
  const n = String(c.name || '').toLowerCase();
  out.add(n.replace(/[^a-z0-9]/g, ''));
  out.add(n.trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''));
  return [...out].filter((s) => s && s.length > 2).slice(0, 2);
}

// A remote job whose location field names a place ("New York") is remote within that place.
const remoteLoc = (loc, isRemote) => {
  const l = String(loc || '').trim();
  if (!isRemote) return l;
  if (!l) return 'Remote';
  return /remote|anywhere|worldwide/i.test(l) ? l : `Remote (${l})`;
};

async function ashby(slug) {
  const r = await http(`https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`);
  return (r.jobs || []).filter((j) => j.isListed !== false).map((j) => {
    const places = [j.location, ...(j.secondaryLocations || []).map((s) => s.location)].filter(Boolean);
    const remote = j.isRemote || /remote/i.test(j.workplaceType || '');
    return {
      title: j.title, url: j.jobUrl, location: remoteLoc([...new Set(places)].join(' / '), remote), minExp: '',
      salary: j.compensation?.compensationTierSummary || j.compensation?.scrapeableCompensationSalarySummary || '',
      text: stripHtml(j.descriptionPlain || j.descriptionHtml || '').slice(0, 5000),
    };
  });
}
async function greenhouse(slug) {
  const r = await http(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`);
  return (r.jobs || []).map((j) => {
    const text = stripHtml(j.content || '').slice(0, 5000);
    return { title: j.title, url: j.absolute_url, location: j.location?.name || '', minExp: '', salary: '', text };
  });
}
async function lever(slug) {
  const r = await http(`https://api.lever.co/v0/postings/${slug}?mode=json`);
  return (r || []).map((j) => ({
    title: j.text, url: j.hostedUrl,
    location: remoteLoc((j.categories?.allLocations || []).join(' / ') || j.categories?.location || '', j.workplaceType === 'remote'), minExp: '',
    salary: j.salaryRange ? `${j.salaryRange.currency || '$'}${j.salaryRange.min}-${j.salaryRange.max}` : '',
    text: [j.descriptionPlain, ...(j.lists || []).map((l) => `${l.text}: ${stripHtml(l.content)}`), j.additionalPlain].filter(Boolean).join('\n').slice(0, 5000),
  }));
}
// Workable's public widget API (the endpoint behind its embeddable job list).
async function workable(slug) {
  const r = await http(`https://apply.workable.com/api/v1/widget/accounts/${slug}?details=true`);
  return (r.jobs || []).map((j) => {
    const places = (j.locations || []).filter((l) => !l.hidden).map((l) => [l.city, l.country].filter(Boolean).join(', ')).filter(Boolean);
    const loc = places.length ? [...new Set(places)].join(' / ') : [j.city, j.country].filter(Boolean).join(', ');
    return {
      title: j.title, url: j.url || j.shortlink, location: remoteLoc(loc, j.telecommuting), minExp: j.experience || '', salary: '',
      text: stripHtml(j.description || '').slice(0, 5000),
    };
  });
}
// Recruitee's public careers-site API.
async function recruitee(slug) {
  const r = await http(`https://${slug}.recruitee.com/api/offers/`);
  return (r.offers || []).filter((j) => !j.status || j.status === 'published').map((j) => {
    const places = (j.locations || []).map((l) => [l.city, l.country].filter(Boolean).join(', ')).filter(Boolean);
    const loc = places.length ? [...new Set(places)].join(' / ') : [j.city, j.country].filter(Boolean).join(', ');
    const s = j.salary || {};
    const per = s.period && !/year|annual/i.test(s.period) ? ` per ${String(s.period).replace(/ly$/, '')}` : '';
    return {
      title: j.title, url: j.careers_url, location: remoteLoc(loc, j.remote), minExp: j.experience_code || '',
      salary: s.max ? `${s.currency || 'EUR'} ${s.min || s.max} - ${s.max}${per}` : '',
      text: stripHtml([j.description, j.requirements].filter(Boolean).join('\n')).slice(0, 5000),
    };
  });
}

const BOARDS = { ashby, greenhouse, lever, workable, recruitee };

// Probes companies that have no job list yet. Exact board links go first; guesses only try the
// three common US startup boards plus Workable (Recruitee is only used from an exact link, it needs a
// subdomain per guess). Misses are cached too, so a re-run within 3 days costs nothing; a cold run of 250
// companies takes about 2-3 minutes.
export async function atsJobs(companies, limit = 60) {
  const todo = companies.filter((c) => !c.jobs?.length).slice(0, limit);
  let found = 0;
  const per = {};
  await pool(todo, 4, async (c) => {
    const tries = [...atsLinks(c)];
    for (const slug of slugs(c)) for (const ats of ['ashby', 'greenhouse', 'lever', 'workable']) {
      if (!tries.some((t) => t.ats === ats && t.slug === slug)) tries.push({ ats, slug });
    }
    // All guesses for one company in parallel (different hosts), first hit in priority order wins.
    const results = await Promise.all(tries.map(({ ats, slug }) => cached(`ats:${ats}:${slug}`, 24 * 3, () => BOARDS[ats](slug).catch(() => null)).catch(() => null)));
    for (const [i, { ats }] of tries.entries()) {
      const jobs = results[i];
      if (jobs && jobs.length) {
        c.jobs = jobs.slice(0, 25);
        c.sources = [...new Set([...(c.sources || []), ats])];
        found++;
        per[ats] = (per[ats] || 0) + 1;
        return;
      }
    }
  });
  log(`ats: probed ${todo.length} companies, found job boards for ${found} ${JSON.stringify(per)}`);
}

// Board links found in posts (HN, We Work Remotely ...) for companies that already have a short job list:
// read the real board for full descriptions and per-job locations. Adds jobs, never replaces them.
export async function atsFromLinks(companies, limit = 80) {
  const todo = companies.filter((c) => c.jobs?.length && !c.jobs.some((j) => j.text && j.text.length > 400 && !/ycombinator\.com\/item/.test(j.url || '')) && atsLinks(c).length).slice(0, limit);
  let found = 0;
  await pool(todo, 4, async (c) => {
    for (const { ats, slug } of atsLinks(c)) {
      const jobs = await cached(`ats:${ats}:${slug}`, 24 * 3, () => BOARDS[ats](slug).catch(() => null));
      if (jobs && jobs.length) {
        const have = new Set(c.jobs.map((j) => normName(j.title)));
        c.jobs = [...c.jobs, ...jobs.filter((j) => !have.has(normName(j.title)))].slice(0, 30);
        c.sources = [...new Set([...(c.sources || []), ats])];
        found++;
        return;
      }
    }
  });
  log(`ats: ${todo.length} companies link to a job board, read ${found}`);
}
