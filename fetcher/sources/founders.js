// Founder-first sources: early startups that come with founder names, even when they post no jobs.
// None of them say anything about remote hiring, so run.js probes each company's job board before the
// hard filters (like Product Hunt). Founder names feed the usual email steps (Hunter / first@domain).
//
//   launchHn  - "Launch HN" posts via the HN Algolia API ("we're Harshith, Param and Vishnu, founders of X")
//   speedrun  - a16z speedrun portfolio, from the page's own __NEXT_DATA__ JSON (names, team size, founders)
//   formD     - SEC EDGAR Form D filings: newly funded US tech startups with their executives' names.
//               SEC requires a User-Agent with a contact email: set SEC_USER_AGENT="Your Name you@example.com"
//               (env / GitHub secret). Skipped without it. Max 10 requests/s; we stay far below.
import { http, cached, log, stripHtml, domainFromUrl, isGenericDomain, splitName, sleep, pool } from '../lib.js';

const firstSentence = (t) => {
  const s = String(t || '').trim().split(/(?<=[.!?])\s/)[0] || '';
  return s.length > 15 && s.length < 240 ? s : null;
};

// ---------- Launch HN ----------
const NAME_WORD = /^[A-Z][a-z]{1,14}$/;
function foundersFromIntro(text) {
  // "we're Harshith, Param, and Vishnu" / "I'm Daniel, founder of" / "we are Ary and Maria, co-founders"
  const m = text.slice(0, 400).match(/\b(?:we(?:'|’)re|we are|I(?:'|’)m|I am|this is)\s+([A-Z][^.:;()]{1,80}?)(?:,?\s+(?:and\s+)?(?:we|the|co-?founders?|founders?|from|building|of|cofounders?)\b|[.:;(])/);
  if (!m) return [];
  return m[1].split(/\s*,\s*|\s+and\s+|\s*&\s*/).map((s) => s.replace(/^and\s+/i, '').trim())
    .filter((n) => NAME_WORD.test(n.split(' ')[0]) && n.split(' ').length <= 3)
    .slice(0, 4)
    .map((n) => ({ ...splitName(n), name: n, title: 'Founder' }));
}

export async function launchHn({ days = 365 } = {}) {
  const since = Math.floor(Date.now() / 1000) - days * 86400;
  const hits = await cached(`launchhn:${days}`, 12, async () => {
    const all = [];
    for (let page = 0; page < 10; page++) {
      const r = await http(`https://hn.algolia.com/api/v1/search_by_date?query=%22Launch%20HN%22&tags=story&numericFilters=created_at_i>${since}&hitsPerPage=100&page=${page}`);
      all.push(...r.hits.map((h) => ({ id: h.objectID, title: h.title, url: h.url, text: h.story_text, at: h.created_at })));
      if (page + 1 >= r.nbPages) break;
    }
    return all;
  });
  const out = [];
  for (const h of hits) {
    const t = String(h.title || '').match(/^Launch HN:\s*(.+?)\s*(?:\((YC [A-Z]\d{2})\))?\s*[–—-]\s*(.+)$/);
    if (!t) continue;
    const html = h.text || '';
    const text = stripHtml(html);
    const links = [...html.matchAll(/href="([^"]+)"/gi)].map((m) => m[1].replace(/&#x2F;/g, '/').replace(/&amp;/g, '&'));
    const domain = [h.url, ...links].map(domainFromUrl).find((d) => d && !isGenericDomain(d) && !/github\.com|youtu\.?be|loom\.com|ycombinator|twitter\.com|x\.com$|linkedin/.test(d)) || null;
    out.push({
      name: t[1].trim(), domain, website: domain ? `https://${domain}` : null,
      one_liner: t[3].trim(), long_description: text.slice(0, 3000),
      batch: t[2] ? t[2].replace('YC ', '') : null, team_size: null, location: null, tags: [],
      sources: ['launchhn'], source_urls: [`https://news.ycombinator.com/item?id=${h.id}`],
      jobs: [], contacts: [], _founders: foundersFromIntro(text),
      founded: Number(String(h.at).slice(0, 4)) || null,
    });
  }
  log(`launchhn: ${out.length} launches, ${out.filter((c) => c._founders.length).length} with founder names`);
  return out;
}

// ---------- a16z speedrun ----------
export async function speedrun() {
  const list = await cached('speedrun:companies', 24 * 3, async () => {
    const html = await http('https://speedrun.a16z.com/companies', { json: false });
    const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    return m ? JSON.parse(m[1])?.props?.pageProps?.list?.companies || [] : [];
  });
  const out = list.map((c) => ({
    name: c.name.trim(), domain: null, website: null, // the real domain is guessed later by name
    one_liner: c.oneLiner || null, long_description: [c.oneLiner, (c.industries || []).join(', ')].filter(Boolean).join('. '),
    team_size: Number(c.teamSize) || null, location: c.location || null, tags: c.industries || [],
    stage: 'Pre-seed', funding_stage: 'Pre-seed', // speedrun invests up to $1M per company
    sources: ['speedrun'], source_urls: [`https://speedrun.a16z.com/companies/${c.slug}`],
    jobs: [], contacts: [], _founders: (c.faces || []).map((f) => ({ ...splitName(f.name), name: f.name, title: 'Founder' })),
  }));
  log(`speedrun: ${out.length} companies`);
  return out;
}

// ---------- SEC Form D ----------
const TECH_GROUPS = /Other Technology|Computers|Telecommunications|Other Health Care/i;
const tag = (xml, name) => xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]?.trim() || null;
const quarterOf = (d) => `QTR${Math.floor(d.getUTCMonth() / 3) + 1}`;

export async function formD({ days = 21, maxRaise = 20e6, ua = process.env.SEC_USER_AGENT } = {}) {
  if (!ua || !/@/.test(ua)) { log('formd: skipped (set SEC_USER_AGENT="Name email" to use SEC EDGAR)'); return []; }
  const headers = { 'User-Agent': ua, Accept: 'text/plain, application/xml' };
  const get = (url) => http(url, { headers, json: false });

  // 1. Daily form indexes -> new Form D filings (not amendments)
  const filings = [];
  for (let i = 1; i <= days; i++) {
    const d = new Date(Date.now() - i * 864e5);
    if ([0, 6].includes(d.getUTCDay())) continue;
    const ymd = d.toISOString().slice(0, 10).replace(/-/g, '');
    const idx = await cached(`formd:idx:${ymd}`, 24 * 30, async () => {
      await sleep(150);
      return get(`https://www.sec.gov/Archives/edgar/daily-index/${d.getUTCFullYear()}/${quarterOf(d)}/form.${ymd}.idx`).catch((e) => (e.status === 404 || e.status === 403 ? '' : Promise.reject(e)));
    });
    for (const line of String(idx || '').split('\n')) {
      const m = line.match(/^D\s{2,}(.+?)\s{2,}(\d+)\s+\d{8}\s+(edgar\/data\/\S+)$/);
      if (m) filings.push({ name: m[1].trim(), cik: m[2], path: m[3] });
    }
  }

  // 2. Each filing's primary_doc.xml: industry, amount, executives
  const out = [];
  await pool(filings, 2, async (f) => {
    const adsh = f.path.split('/').pop().replace('.txt', '').replace(/-/g, '');
    const xml = await cached(`formd:doc:${adsh}`, 24 * 365, async () => {
      await sleep(250);
      return get(`https://www.sec.gov/Archives/edgar/data/${f.cik}/${adsh}/primary_doc.xml`).catch(() => '');
    });
    if (!xml) return;
    const industry = tag(xml, 'industryGroupType');
    if (!industry || !TECH_GROUPS.test(industry) || /Pooled Investment|REIT/i.test(xml)) return;
    const entity = tag(xml, 'entityType') || '';
    if (/Limited Partnership|General Partnership|Business Trust/i.test(entity)) return;
    const total = Number(tag(xml, 'totalOfferingAmount')) || null;
    const sold = Number(tag(xml, 'totalAmountSold')) || null;
    const raised = Math.max(total || 0, sold || 0) || null;
    if (raised && raised > maxRaise) return;
    const founded = Number(tag(xml, 'value')) || null; // yearOfInc > value
    const people = [...xml.matchAll(/<relatedPersonInfo>([\s\S]*?)<\/relatedPersonInfo>/g)].map(([, p]) => {
      const first = tag(p, 'firstName'); const last = tag(p, 'lastName');
      const rel = [...p.matchAll(/<relationship>([^<]+)<\/relationship>/g)].map((m) => m[1]).join(', ');
      return first ? { first: first[0] + first.slice(1).toLowerCase(), last: last ? last[0] + last.slice(1).toLowerCase() : null, name: [first, last].filter(Boolean).join(' '), title: /Executive Officer/.test(rel) ? 'CEO / Executive Officer' : rel || 'Director' } : null;
    }).filter(Boolean);
    const name = (tag(xml, 'entityName') || f.name).replace(/,?\s+(Inc|LLC|Corp|Corporation|Ltd|Co)\.?$/i, '').trim();
    out.push({
      name, domain: null, website: null,
      one_liner: null, long_description: `Software / tech startup (SEC Form D: ${industry}). Raised ${raised ? `$${Math.round(raised / 1e3)}k` : 'an undisclosed amount'}.`,
      funding_total: raised, funding_stage: raised && raised <= 3e6 ? 'Seed' : null,
      founded: founded && founded > 1990 && founded <= new Date().getUTCFullYear() ? founded : null,
      location: [tag(xml, 'city'), tag(xml, 'stateOrCountry')].filter(Boolean).join(', ') || null,
      team_size: null, tags: ['software'], sources: ['formd'],
      source_urls: [`https://www.sec.gov/Archives/edgar/data/${f.cik}/${adsh}/`],
      jobs: [], contacts: [], _founders: people.sort((a, b) => (/CEO/.test(b.title) ? 1 : 0) - (/CEO/.test(a.title) ? 1 : 0)).slice(0, 3),
    });
  });
  log(`formd: ${filings.length} Form D filings in ${days} days -> ${out.length} small tech raises`);
  return out;
}
