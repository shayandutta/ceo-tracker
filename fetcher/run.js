#!/usr/bin/env node
// Lead fetcher: collects AI/software startups from many sources, scores them, finds a founder
// email, and pushes everything to the Worker. Runs daily on GitHub Actions (free) or locally.
//
//   node fetcher/run.js          fetch + push to the Worker
//   node fetcher/run.js --dry    fetch only, write fetcher/.out/leads.json and print the top leads
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { http, log, pool, companyKey, normName, splitName, isGenericDomain } from './lib.js';
import { evaluate } from './score.js';
import { ycCompanies, enrichYc, ycJobBoard, ycJobTexts } from './sources/yc.js';
import { hnCompanies } from './sources/hn.js';
import { remoteOk, remotive, guessDomain, himalayas, jobicy, weWorkRemotely, workingNomads, arbeitnow } from './sources/boards.js';
import { atsJobs, atsFromLinks, atsLinks } from './sources/ats.js';
import { apolloDiscover, apolloFoundersAt, apolloEnrich, apolloBlocked } from './sources/apollo.js';
import { productHunt } from './sources/producthunt.js';
import { launchHn, speedrun, formD } from './sources/founders.js';
import { ccCompanies } from './sources/commoncrawl.js';
import { indiaFunding } from './sources/indiafunding.js';
import { hunterFind, patternGuess } from './emails.js';
import { siteContacts } from './sources/site.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const args = new Set(process.argv.slice(2));
const DRY = args.has('--dry');

// Minimal .env loader (local runs). GitHub Actions passes real env vars.
try {
  for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env */ }

const { WORKER_URL, INGEST_TOKEN, APOLLO_API_KEY, HUNTER_API_KEY } = process.env;
const LIMITS = {
  ycPages: Number(process.env.YC_PAGES || 250), // YC company pages to read per run (cached a week)
  atsProbes: Number(process.env.ATS_PROBES || 250), // companies with no job list: probe their Ashby/Greenhouse/Lever/Workable board (cached 3 days)
  ycJobTexts: Number(process.env.YC_JOB_TEXTS || 200), // YC job descriptions read for leads whose region is not stated (cached a week)
  contactLookups: Number(process.env.CONTACT_LOOKUPS || 300),
  ccBoards: Number(process.env.CC_BOARDS || 1000), // Common Crawl Ashby/Greenhouse boards read per run (rotates daily, cached 3 days)
  siteVisits: Number(process.env.SITE_VISITS || 300), // company websites read for emails + founder names (cached a week)
  domainGuesses: Number(process.env.DOMAIN_GUESSES || 250),
};

const DEFAULT_CFG = {
  max_team_size: 50, pick_max_team: 25, target_locations: ['Remote', 'India'], needs_visa: true, keywords_extra: [],
  remote_only: true, my_country: 'India', min_salary_usd: 14400, require_money_signal: false,
  exclude_domains: [], exclude_companies: [], apollo_credits_left: 0, hunter_credits_left: 0,
};

// Head office: the first non-remote place a source gave ("San Francisco, CA, USA; Remote" -> San Francisco).
function hqOf(c) {
  const parts = String(c.location || '').split(/;|\s\/\s/).map((s) => s.trim()).filter(Boolean);
  return parts.find((p) => !/remote|anywhere|worldwide|global/i.test(p) && p.length < 80) || null;
}

// Email contacts first, then founders / CEO / CTO we only know on LinkedIn (for copy-and-paste notes in the app).
const LEADER = /(founder|\bceo\b|chief executive|\bcto\b|chief technology)/i;
function withLinkedInPeople(c) {
  const out = (c.contacts || []).filter((p) => p.email).slice(0, 3);
  const seen = new Set(out.map((p) => String(p.name || p.first_name || '').toLowerCase()));
  for (const f of c._founders || []) {
    if (!f.linkedin || !LEADER.test(f.title || 'Founder')) continue;
    const name = f.name || [f.first, f.last].filter(Boolean).join(' ');
    const same = out.find((p) => p.first_name && f.first && p.first_name.toLowerCase() === f.first.toLowerCase());
    if (same) { same.linkedin = same.linkedin || f.linkedin; continue; }
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push({ name, first_name: f.first, title: f.title || 'Founder', linkedin: f.linkedin });
  }
  return out.slice(0, 5);
}

async function worker(pathname, init = {}) {
  return http(`${WORKER_URL.replace(/\/$/, '')}${pathname}`, {
    ...init,
    headers: { Authorization: `Bearer ${INGEST_TOKEN}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
    timeout: 60000,
  });
}

async function main() {
  const t0 = Date.now();
  const stats = { sources: {}, kept: 0, pushed: 0, queued: 0, apollo_credits: 0, hunter_credits: 0, emails: { posted: 0, apollo: 0, hunter: 0, pattern: 0 } };

  if (!DRY && (!WORKER_URL || !INGEST_TOKEN)) throw new Error('Set WORKER_URL and INGEST_TOKEN (or run with --dry).');
  const cfg = DRY && !WORKER_URL ? { ...DEFAULT_CFG, apollo_credits_left: APOLLO_API_KEY ? 10 : 0, hunter_credits_left: HUNTER_API_KEY ? 5 : 0 } : await worker('/api/ingest/config');
  const known = new Set(DRY && !WORKER_URL ? [] : (await worker('/api/ingest/known')).keys);
  log(`config: team<=${cfg.max_team_size}, apollo credits left ${cfg.apollo_credits_left}, hunter ${cfg.hunter_credits_left}, ${known.size} companies already have contacts`);

  // ---- 1. Collect from every source
  const collected = [];
  const grab = async (name, fn) => {
    try { const r = await fn(); stats.sources[name] = r.length; collected.push(...r); }
    catch (e) { stats.sources[name] = `error: ${e.message}`; log(`${name} failed: ${e.message}`); }
  };
  await grab('yc', ycCompanies);
  await grab('ycjobs', () => ycJobBoard(cfg.my_country || 'India'));
  await grab('hn', () => hnCompanies({ threads: 2 }));
  await grab('remoteok', remoteOk);
  await grab('remotive', remotive);
  await grab('himalayas', () => himalayas(cfg.my_country || 'India'));
  await grab('jobicy', jobicy);
  await grab('weworkremotely', weWorkRemotely);
  await grab('workingnomads', workingNomads);
  await grab('arbeitnow', arbeitnow);
  await grab('producthunt', () => productHunt());
  await grab('launchhn', () => launchHn());
  await grab('speedrun', speedrun);
  await grab('formd', () => formD());
  await grab('commoncrawl', () => ccCompanies({ limit: LIMITS.ccBoards }));
  await grab('indiafunding', () => indiaFunding({ days: 30 }));

  // ---- 2. Give board companies a domain, then merge duplicates across sources
  const noDomain = collected.filter((c) => !c.domain);
  const uniqueNames = [...new Set(noDomain.map((c) => c.name))].slice(0, LIMITS.domainGuesses);
  const nameToDomain = new Map();
  await pool(uniqueNames, 4, async (n) => { const d = await guessDomain(n); if (d) nameToDomain.set(n, d); });
  for (const c of noDomain) { const d = nameToDomain.get(c.name); if (d && !isGenericDomain(d)) { c.domain = d; c.website = `https://${d}`; } }
  // Launches carry no remote/pay info: read their job board before the hard filters decide.
  const FOUNDER_FIRST = ['producthunt', 'launchhn', 'speedrun', 'formd', 'indiafunding'];
  await atsJobs(collected.filter((c) => c.sources.some((x) => FOUNDER_FIRST.includes(x)) && c.domain), Number(process.env.FOUNDER_ATS_PROBES || 300));

  const byKey = new Map();
  const nameIndex = new Map();
  for (const c of collected) {
    let key = companyKey(c.domain, c.name);
    const nn = normName(c.name);
    if (!c.domain && nameIndex.has(nn)) key = nameIndex.get(nn);
    const cur = byKey.get(key);
    if (!cur) { byKey.set(key, { ...c, key }); if (nn) nameIndex.set(nn, key); continue; }
    cur.sources = [...new Set([...(cur.sources || []), ...(c.sources || [])])];
    cur.source_urls = [...new Set([...(cur.source_urls || []), ...(c.source_urls || [])])];
    cur.jobs = [...(cur.jobs || []), ...(c.jobs || [])];
    cur.contacts = [...(cur.contacts || []), ...(c.contacts || [])];
    if (!cur._founders?.length && c._founders?.length) cur._founders = c._founders;
    for (const f of ['domain', 'website', 'one_liner', 'team_size', 'stage', 'batch', 'location', '_yc_slug', 'salary_hint', 'founded', 'funding_total', 'funding_stage']) cur[f] = cur[f] ?? c[f];
    cur.regions = [...new Set([...(cur.regions || []), ...(c.regions || [])])];
    cur.remote_open = cur.remote_open || c.remote_open;
    cur.long_description = `${cur.long_description || ''} ${c.long_description || ''}`.slice(0, 6000);
    cur.tags = [...new Set([...(cur.tags || []), ...(c.tags || [])])];
    cur.remote = cur.remote || c.remote;
    cur.is_hiring = cur.is_hiring || c.is_hiring;
  }

  const excluded = (c) =>
    (cfg.exclude_domains || []).some((d) => c.domain && c.domain.endsWith(d.toLowerCase().replace(/^@/, ''))) ||
    (cfg.exclude_companies || []).some((n) => n && c.name.toLowerCase().includes(n.toLowerCase()));

  let companies = [...byKey.values()].filter((c) => !excluded(c));
  const why = {};
  const pre = (c) => {
    const e = evaluate(c, cfg);
    if (!e.keep) why[e.why] = (why[e.why] || 0) + 1;
    return e;
  };
  companies = companies.filter((c) => { const e = pre(c); c._pre = e.score || 0; return e.keep; });
  companies.sort((a, b) => b._pre - a._pre);
  log(`merged ${byKey.size} companies -> ${companies.length} remote AI/software companies that can pay, team <= ${cfg.max_team_size}`);

  // ---- 3. Details: YC pages (founders + jobs with salary/experience), then ATS boards for the rest
  await enrichYc(companies.filter((c) => c._yc_slug), LIMITS.ycPages);
  // YC companies whose page listed no jobs get probed too: a board gives real job locations and descriptions.
  await atsJobs(companies.filter((c) => c.domain || atsLinks(c).length), LIMITS.atsProbes);
  await atsFromLinks(companies, 80);
  // Region not stated: read the YC job descriptions so score.js can find "US only" / "open to India".
  await ycJobTexts(companies.filter((c) => evaluate(c, cfg).remote === 'maybe'), LIMITS.ycJobTexts);
  companies = companies.filter((c) => { const e = pre(c); c._pre = e.score || 0; return e.keep; });
  companies.sort((a, b) => b._pre - a._pre);
  log(`after details: ${companies.length} companies left. dropped: ${Object.entries(why).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ')}`);

  // ---- 4. Find a founder email for the best leads that don't have one yet
  // Emails in job posts and on the company's own site first (free), plus founder names from about/team pages.
  await siteContacts(companies.filter((c) => !known.has(c.key)), LIMITS.siteVisits);
  let apolloLeft = APOLLO_API_KEY ? cfg.apollo_credits_left : 0;
  let hunterLeft = HUNTER_API_KEY ? cfg.hunter_credits_left : 0;
  const apolloForTop = Math.floor(apolloLeft * 0.4); // the rest goes to Apollo discovery below
  let apolloTopUsed = 0;
  let lookups = 0;
  let apolloFounderSearches = 0;

  for (const c of companies) {
    if (lookups >= LIMITS.contactLookups) break;
    if (known.has(c.key)) continue;
    if ((c.contacts || []).some((p) => p.email_confidence >= 60)) { stats.emails.posted++; continue; }
    if (!c.domain) continue;

    let founders = (c._founders || []).filter((f) => f.first);
    if (!founders.length && APOLLO_API_KEY && apolloFounderSearches < 200 && !apolloBlocked('/mixed_people/api_search')) {
      apolloFounderSearches++;
      founders = (await apolloFoundersAt(APOLLO_API_KEY, c.domain)).map((p) => ({ first: p.first_name, last: null, title: p.title, apollo_id: p.apollo_id }));
    }
    founders.sort((a, b) => (/ceo/i.test(b.title) ? 1 : 0) - (/ceo/i.test(a.title) ? 1 : 0));
    const f = founders[0];
    if (!f) continue;
    lookups++; // count only companies with a founder to look up

    let found = null;
    if (APOLLO_API_KEY && apolloLeft > 0 && apolloTopUsed < apolloForTop && !apolloBlocked()) {
      const r = await apolloEnrich(APOLLO_API_KEY, f.apollo_id ? { id: f.apollo_id } : { first_name: f.first, last_name: f.last, domain: c.domain, organization_name: c.name });
      if (!apolloBlocked()) { apolloLeft--; apolloTopUsed++; stats.apollo_credits++; }
      if (r?.org) { c.funding_total = c.funding_total || r.org.funding_total; c.funding_stage = c.funding_stage || r.org.funding_stage; c.team_size = c.team_size || r.org.team_size; }
      if (r?.email) { found = { email: r.email, confidence: r.email_status === 'verified' ? 92 : 72, source: 'apollo', linkedin: r.linkedin, last: r.last_name }; stats.emails.apollo++; }
    }
    if (!found && hunterLeft > 0) {
      const r = await hunterFind(HUNTER_API_KEY, { domain: c.domain, first: f.first, last: f.last });
      hunterLeft--; stats.hunter_credits++;
      if (r) { found = { ...r, source: 'hunter' }; stats.emails.hunter++; }
    }
    if (!found) {
      const early = Boolean(c.batch || c.founded >= new Date().getUTCFullYear() - 3 || (c.sources || []).some((x) => ['launchhn', 'speedrun', 'formd'].includes(x)));
      const r = await patternGuess({ domain: c.domain, first: f.first, teamSize: c.team_size, early });
      if (r) { found = { ...r, source: 'pattern' }; stats.emails.pattern++; }
    }
    if (found) {
      c.contacts = [...(c.contacts || []), {
        name: [f.first, f.last || found.last].filter(Boolean).join(' '), first_name: f.first, title: f.title || 'Founder',
        email: found.email, email_source: found.source, email_confidence: found.confidence, linkedin: f.linkedin || found.linkedin || null,
      }];
    }
  }

  // ---- 5. Apollo discovery: founders of small companies hiring engineers (not on YC/HN)
  if (APOLLO_API_KEY && apolloLeft > 0 && !apolloBlocked() && !apolloBlocked('/mixed_people/api_search')) {
    const { people } = await apolloDiscover(APOLLO_API_KEY, { pages: 2 });
    const haveNames = new Set(companies.map((c) => normName(c.name)));
    for (const p of people) {
      if (apolloLeft <= 0) break;
      if (haveNames.has(normName(p.org_name))) continue;
      const r = await apolloEnrich(APOLLO_API_KEY, { id: p.apollo_id });
      if (apolloBlocked()) break;
      apolloLeft--; stats.apollo_credits++;
      if (!r?.email || !r.org.domain) continue;
      const c = {
        name: r.org.name || p.org_name, domain: r.org.domain, website: r.org.website, one_liner: r.org.one_liner,
        long_description: r.org.description, team_size: r.org.team_size, founded: r.org.founded, tags: r.org.tags,
        funding_total: r.org.funding_total, funding_stage: r.org.funding_stage, remote: true,
        sources: ['apollo'], source_urls: r.linkedin ? [r.linkedin] : [], jobs: [], is_hiring: true,
        contacts: [{ name: r.name, first_name: r.first_name, title: r.title, email: r.email, email_source: 'apollo', email_confidence: r.email_status === 'verified' ? 92 : 72, linkedin: r.linkedin }],
      };
      c.key = companyKey(c.domain, c.name);
      if (excluded(c) || known.has(c.key)) continue;
      haveNames.add(normName(c.name));
      stats.emails.apollo++;
      companies.push(c);
    }
  }

  await atsJobs(companies.filter((c) => (c.sources || []).includes('apollo')), 40);

  // ---- 6. Final score and push
  const out = [];
  for (const c of companies) {
    const e = evaluate(c, cfg);
    if (!e.keep) continue;
    out.push({
      key: c.key, name: c.name, domain: c.domain || null, website: c.website || null,
      one_liner: c.one_liner || null, team_size: c.team_size ?? null, stage: c.stage || null, batch: c.batch || null,
      location: (e.jobs.find((j) => j.fit !== 'other' && /remote|anywhere|worldwide/i.test(j.location || ''))?.location) || c.location || 'Remote', tags: (c.tags || []).slice(0, 12),
      sources: c.sources || [], source_urls: (c.source_urls || []).slice(0, 5),
      jobs: e.jobs, salary_min: e.salary_min, salary_max: e.salary_max, score: e.score, score_reasons: e.reasons,
      prefs: e.prefs, pick: e.pick,
      hq: hqOf(c),
      about: String(c.long_description || '').replace(/\s+/g, ' ').trim().slice(0, 2000) || null,
      contacts: withLinkedInPeople(c),
    });
  }
  out.sort((a, b) => b.score - a.score || (b.salary_max || 0) - (a.salary_max || 0));
  stats.kept = out.length;
  stats.with_email = out.filter((c) => c.contacts.some((p) => p.email)).length;
  stats.with_linkedin = out.filter((c) => c.contacts.some((p) => p.linkedin)).length;
  stats.picks = out.filter((c) => c.pick).length;

  if (DRY) {
    const dir = path.join(HERE, '.out');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'leads.json'), JSON.stringify(out, null, 2));
    console.table(out.slice(0, 25).map((c) => ({
      pick: c.pick ? '*' : '', score: c.score, name: c.name.slice(0, 24), team: c.team_size ?? '?', pay: c.salary_max ? `$${Math.round(c.salary_max / 1000)}k` : '',
      src: c.sources.join(','), email: c.contacts[0]?.email || '', why: c.score_reasons.slice(0, 3).join('; ').slice(0, 60),
    })));
    log(`dry run: ${out.length} leads (${stats.with_email} with email, ${stats.with_linkedin} with founder LinkedIn, ${stats.picks} picks) written to fetcher/.out/leads.json`);
  } else {
    // Push changed/new companies; known ones are re-sent only to refresh their score and jobs.
    for (let i = 0; i < out.length; i += 40) {
      const r = await worker('/api/ingest', { method: 'POST', body: JSON.stringify({ companies: out.slice(i, i + 40) }) });
      stats.pushed += r.companies || 0;
      stats.queued += r.queued || 0;
    }
    stats.seconds = Math.round((Date.now() - t0) / 1000);
    await worker('/api/ingest/run', { method: 'POST', body: JSON.stringify(stats) });
    log(`pushed ${stats.pushed} companies, ${stats.queued} new emails queued for review`);
  }
  log(JSON.stringify(stats));
}

main().catch((e) => { console.error(e); process.exit(1); });
