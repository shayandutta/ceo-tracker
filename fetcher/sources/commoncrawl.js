// Common Crawl: every Ashby / Greenhouse job board the web crawl has seen, not just the ones some other
// source links to. Most are small startups that never post on HN or remote boards.
//
//   ccAtsSlugs  - board slugs from the crawl's URL index (jobs.ashbyhq.com/<slug>, job-boards.greenhouse.io/<slug>,
//                 boards.greenhouse.io/<slug>). Lever has no pages in the crawl, so it is skipped.
//   ccCompanies - reads each board's public job API and keeps small boards with a remote/India engineering job.
//
// robots.txt: index.commoncrawl.org disallows everything but /collinfo.json (so its CDX query API is off limits
// for automated clients). data.commoncrawl.org says "this disallow is for crawlers. of course you are welcome to
// download our data via https", so we read the same index from there: the sorted cluster.idx is binary-searched
// with HTTP range requests (~12 small reads per URL prefix), then only the few gzip blocks that hold the prefix
// are downloaded (~250 KB each, ~30 per crawl). One request per second, retries with backoff, cached 30 days.
import zlib from 'node:zlib';
import { http, cached, log, pool, sleep, stripHtml, UA, isEngRole, remoteFit, domainFromUrl, isGenericDomain, normName } from '../lib.js';

const DATA = 'https://data.commoncrawl.org/cc-index/collections';
const PREFIXES = [
  { ats: 'ashby', surt: 'com,ashbyhq,jobs)/' },
  { ats: 'greenhouse', surt: 'io,greenhouse,job-boards)/' },
  { ats: 'greenhouse', surt: 'io,greenhouse,boards)/' },
];
const NOT_SLUG = /^(embed|api|v1|jobs|job|j|careers|boards|board|www|static|assets|privacy|robots\.txt|favicon\.ico|sitemap.*|search|login|signin|oauth|static-assets|_next|b|meeting|job_app|includes)$/i;
const BLOCKS_PER_PAGE = 5; // one CDX "page" is 5 index blocks

// ---------- polite fetch for data.commoncrawl.org: 1 request/s, retries on 5xx/503 slow-down ----------
let lastCc = 0;
async function ccGet(url, { start, end, binary = false } = {}) {
  for (let attempt = 0; ; attempt++) {
    const wait = lastCc + 1000 - Date.now();
    if (wait > 0) await sleep(wait);
    lastCc = Date.now();
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 60000);
    try {
      const headers = { 'User-Agent': UA };
      if (start != null) headers.Range = `bytes=${start}-${end}`;
      const res = await fetch(url, { headers, signal: ctl.signal });
      if (!res.ok) { const e = new Error(`${res.status} ${url}`); e.status = res.status; throw e; }
      return binary ? Buffer.from(await res.arrayBuffer()) : await res.text();
    } catch (e) {
      if (e.status && e.status < 500 && e.status !== 429) throw e;
      if (attempt >= 4) throw e;
      await sleep(2000 * 2 ** attempt); // 2, 4, 8, 16 s
    } finally {
      clearTimeout(t);
    }
  }
}

async function crawlIds(n) {
  const list = await cached('cc:collinfo', 24, () => http('https://index.commoncrawl.org/collinfo.json'));
  return list.map((c) => c.id).filter((id) => /^CC-MAIN-\d{4}-\d{2}$/.test(id)).slice(0, n);
}

// Index blocks (file, offset, length) that can hold keys starting with `prefix`: the block before the first
// matching key (it may start before the prefix and run into it) plus every block whose first key matches.
async function blocksFor(crawl, prefix) {
  return cached(`cc:blocks:${crawl}:${prefix}`, 24 * 30, async () => {
    const url = `${DATA}/${crawl}/indexes/cluster.idx`;
    const head = await fetch(url, { method: 'HEAD', headers: { 'User-Agent': UA } });
    const size = Number(head.headers.get('content-length'));
    if (!size) throw new Error(`cc: no size for ${url}`);
    const keyAt = async (pos) => {
      const t = await ccGet(url, { start: pos, end: pos + 4095 });
      const line = pos === 0 ? t.split('\n')[0] : t.split('\n')[1];
      return line ? line.split(' ')[0] : null;
    };
    let lo = 0, hi = size;
    while (hi - lo > 65536) {
      const mid = Math.floor((lo + hi) / 2);
      const k = await keyAt(mid);
      if (k !== null && k < prefix) lo = mid; else hi = mid;
    }
    const out = [];
    let prev = null;
    for (let pos = lo, carry = '', done = false; !done && pos < size; pos += 262144) {
      const t = carry + await ccGet(url, { start: pos, end: Math.min(size, pos + 262143) });
      const lines = t.split('\n');
      carry = lines.pop();
      if (pos === lo && lo > 0) lines.shift(); // partial first line
      for (const l of lines) {
        const [keyTs, file, offset, length] = l.split('\t');
        const key = keyTs.split(' ')[0];
        const b = { file, offset: Number(offset), length: Number(length) };
        if (key.startsWith(prefix)) { if (prev && !out.length) out.push(prev); out.push(b); }
        else if (key > prefix) { if (!out.length && prev) out.push(prev); done = true; break; }
        prev = b;
      }
    }
    return out;
  });
}

// One gzip block of the CDX index -> board slugs under the prefix (original case kept from the URL).
async function slugsInBlock(crawl, prefix, b) {
  return cached(`cc:slugs:${crawl}:${b.file}:${b.offset}:${prefix}`, 24 * 30, async () => {
    const gz = await ccGet(`${DATA}/${crawl}/indexes/${b.file}`, { start: b.offset, end: b.offset + b.length - 1, binary: true });
    const text = zlib.gunzipSync(gz).toString('utf8');
    const out = new Set();
    for (const line of text.split('\n')) {
      if (!line.startsWith(prefix)) continue;
      const u = line.match(/"url":\s*"([^"]+)"/)?.[1];
      let seg = null;
      try { seg = decodeURIComponent(new URL(u).pathname.split('/')[1] || ''); } catch { seg = line.slice(prefix.length).split(/[/?]/)[0]; }
      seg = String(seg || '').trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,60}$/.test(seg) || NOT_SLUG.test(seg)) continue;
      out.add(seg);
    }
    return [...out];
  });
}

export async function ccAtsSlugs({ crawls = 2, maxPages = 6 } = {}) {
  const t0 = Date.now();
  const ids = await crawlIds(crawls);
  const found = { ashby: new Map(), greenhouse: new Map() }; // lower-case slug -> slug as written
  let blocks = 0;
  for (const crawl of ids) {
    for (const { ats, surt } of PREFIXES) {
      let list;
      try { list = await blocksFor(crawl, surt); } catch (e) { log(`commoncrawl: ${crawl} ${surt} index failed: ${e.message}`); continue; }
      for (const b of list.slice(0, maxPages * BLOCKS_PER_PAGE)) {
        try {
          for (const s of await slugsInBlock(crawl, surt, b)) if (!found[ats].has(s.toLowerCase())) found[ats].set(s.toLowerCase(), s);
          blocks++;
        } catch (e) { log(`commoncrawl: block ${b.file}@${b.offset} failed: ${e.message}`); }
      }
    }
  }
  const out = [
    ...[...found.ashby.values()].map((slug) => ({ ats: 'ashby', slug })),
    ...[...found.greenhouse.values()].map((slug) => ({ ats: 'greenhouse', slug: slug.toLowerCase() })),
  ];
  log(`commoncrawl: ${ids.join(', ')}: ${blocks} index blocks -> ${found.ashby.size} Ashby + ${found.greenhouse.size} Greenhouse board slugs (${Math.round((Date.now() - t0) / 1000)}s)`);
  return out;
}

// ---------- board APIs (same endpoints and job shape as sources/ats.js) ----------
const remoteLoc = (loc, isRemote) => {
  const l = String(loc || '').trim();
  if (!isRemote) return l;
  if (!l) return 'Remote';
  return /remote|anywhere|worldwide/i.test(l) ? l : `Remote (${l})`;
};

async function ashbyBoard(slug) {
  const r = await http(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}?includeCompensation=true`);
  const jobs = (r.jobs || []).filter((j) => j.isListed !== false).map((j) => {
    const places = [j.location, ...(j.secondaryLocations || []).map((s) => s.location)].filter(Boolean);
    const remote = j.isRemote || /remote/i.test(j.workplaceType || '');
    return {
      title: j.title, url: j.jobUrl, location: remoteLoc([...new Set(places)].join(' / '), remote), minExp: '',
      salary: j.compensation?.compensationTierSummary || j.compensation?.scrapeableCompensationSalarySummary || '',
      text: stripHtml(j.descriptionPlain || j.descriptionHtml || '').slice(0, 5000),
    };
  });
  return { jobs };
}
async function greenhouseBoard(slug) {
  const r = await http(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`);
  const raw = r.jobs || [];
  const jobs = raw.map((j) => ({ title: j.title, url: j.absolute_url, location: j.location?.name || '', minExp: '', salary: '', text: stripHtml(j.content || '').slice(0, 5000) }));
  return { jobs, name: raw.find((j) => j.company_name)?.company_name?.trim() || null };
}
// The hosted Ashby page carries the organization's name and website (window.__appData).
async function ashbyOrg(slug) {
  const html = await http(`https://jobs.ashbyhq.com/${encodeURIComponent(slug)}`, { json: false });
  const m = html.match(/"organization":\{"organizationId":"[^"]*","name":"((?:[^"\\]|\\.)*)","publicWebsite":(null|"((?:[^"\\]|\\.)*)")/);
  return m ? { name: JSON.parse(`"${m[1]}"`), website: m[3] ? JSON.parse(`"${m[3]}"`) : null } : null;
}

const MINE_LOC = /\b(india|apac|asia|asia[- ]pacific|bengaluru|bangalore|hyderabad|pune|mumbai|delhi|gurgaon|gurugram|noida|chennai)\b/i;
// An engineering job someone in India can take: remote open/maybe (not "Remote (US)"), or placed in India/APAC.
const fitsLoc = (loc) => MINE_LOC.test(loc || '') || ['open', 'maybe'].includes(remoteFit([loc]));

const titleCase = (slug) => slug.replace(/[-_.]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\b\w/g, (c) => c.toUpperCase()).trim();
// A domain only when it plainly belongs to the company: its first label matches the name or slug.
function domainFromJobs(jobs, name, slug) {
  const want = new Set([normName(name), normName(slug)].filter((s) => s.length > 2));
  for (const j of jobs) {
    for (const m of String(j.text || '').matchAll(/\b((?:https?:\/\/)?(?:www\.)?[a-z0-9-]{2,40}\.(?:com|ai|io|co|dev|app|so|tech|in|xyz|org|net))\b/gi)) {
      const d = domainFromUrl(m[1]);
      if (d && !isGenericDomain(d) && want.has(normName(d.split('.')[0]))) return d;
    }
  }
  return null;
}

export async function ccCompanies({ crawls = 2, maxPages = 6, limit = 600, maxJobs = 60 } = {}) {
  const t0 = Date.now();
  const all = (await ccAtsSlugs({ crawls, maxPages })).sort((a, b) => `${a.ats}:${a.slug}`.localeCompare(`${b.ats}:${b.slug}`));
  // Rotate by day: each run reads the next `limit` boards, so all of them are covered every ceil(n/limit) days.
  const rounds = Math.max(1, Math.ceil(all.length / limit));
  const start = (Math.floor(Date.now() / 864e5) % rounds) * limit;
  const todo = all.slice(start, start + limit);
  const stat = { read: 0, empty: 0, big: 0, noFit: 0 };
  const out = [];
  await pool(todo, 4, async ({ ats, slug }) => {
    const board = await cached(`cc:board:${ats}:${slug.toLowerCase()}`, 24 * 3, () => (ats === 'ashby' ? ashbyBoard(slug) : greenhouseBoard(slug)).catch(() => null));
    if (!board?.jobs?.length) { stat.empty++; return; }
    stat.read++;
    if (board.jobs.length > maxJobs) { stat.big++; return; }
    const eng = board.jobs.filter((j) => isEngRole(j.title));
    if (!eng.some((j) => fitsLoc(j.location))) { stat.noFit++; return; }

    let name = board.name || null, domain = null;
    if (ats === 'ashby') {
      const org = await cached(`cc:ashbyorg:${slug.toLowerCase()}`, 24 * 30, () => ashbyOrg(slug).catch(() => null));
      name = org?.name || null;
      const d = org?.website ? domainFromUrl(org.website) : null;
      if (d && !isGenericDomain(d)) domain = d;
    }
    name = name || titleCase(slug);
    domain = domain || domainFromJobs(eng, name, slug);
    const boardUrl = ats === 'ashby' ? `https://jobs.ashbyhq.com/${slug}` : `https://job-boards.greenhouse.io/${slug}`;
    const jobs = [...eng.sort((a, b) => fitsLoc(b.location) - fitsLoc(a.location)), ...board.jobs.filter((j) => !isEngRole(j.title))].slice(0, 25);
    out.push({
      name, domain, website: domain ? `https://${domain}` : null,
      one_liner: null,
      // Job posts usually open with what the company does: techFit / companySize read this.
      long_description: eng.map((j) => j.text).find((t) => t && t.length > 200)?.slice(0, 2500) || null,
      team_size: null, location: [...new Set(eng.map((j) => j.location).filter(Boolean))].slice(0, 4).join(' / ') || null,
      tags: [], sources: ['commoncrawl'], source_urls: [boardUrl],
      jobs, contacts: [], is_hiring: true,
    });
  });
  log(`commoncrawl: ${all.length} boards known, read ${todo.length} today (from #${start}): ${stat.read} live, ${stat.empty} empty/missing, ${stat.big} over ${maxJobs} jobs, ${stat.noFit} no remote/India eng job -> ${out.length} companies (${out.filter((c) => c.domain).length} with domain) in ${Math.round((Date.now() - t0) / 1000)}s`);
  return out;
}
