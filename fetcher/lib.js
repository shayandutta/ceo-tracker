// Shared helpers for the lead fetcher (Node 20+, no dependencies).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = path.join(HERE, '.cache');
export const UA = 'Mozilla/5.0 (compatible; personal-job-search/1.0)';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

export async function http(url, { method = 'GET', headers = {}, body, timeout = 25000, retries = 2, json = true } = {}) {
  for (let attempt = 0; ; attempt++) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeout);
    try {
      const res = await fetch(url, { method, headers: { 'User-Agent': UA, ...headers }, body, signal: ctl.signal });
      if (res.status === 429 && attempt < retries) { await sleep(3000 * (attempt + 1)); continue; }
      const text = await res.text();
      if (!res.ok) { const e = new Error(`${res.status} ${url.split('?')[0]}`); e.status = res.status; e.body = text.slice(0, 300); throw e; }
      return json ? JSON.parse(text) : text;
    } catch (e) {
      if (e.status && e.status < 500) throw e;
      if (attempt >= retries) throw e;
      await sleep(1500 * (attempt + 1));
    } finally {
      clearTimeout(t);
    }
  }
}

// File cache so repeated runs (and GitHub Actions with actions/cache) don't re-download.
export async function cached(key, maxAgeHours, fn) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const file = path.join(CACHE_DIR, crypto.createHash('sha1').update(key).digest('hex') + '.json');
  try {
    const st = fs.statSync(file);
    if (Date.now() - st.mtimeMs < maxAgeHours * 3600e3) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { /* miss */ }
  const val = await fn();
  if (val !== undefined) fs.writeFileSync(file, JSON.stringify(val));
  return val;
}

export async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      try { out[idx] = await fn(items[idx], idx); } catch (e) { out[idx] = undefined; }
    }
  }));
  return out;
}

export function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}
export const stripHtml = (s) => decodeEntities(String(s || '').replace(/<(br|p|li|div)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ')).replace(/[ \t]+/g, ' ').trim();

const GENERIC_DOMAINS = /(^|\.)(ycombinator\.com|news\.ycombinator\.com|github\.com|linkedin\.com|twitter\.com|x\.com|lever\.co|greenhouse\.io|ashbyhq\.com|workable\.com|notion\.site|notion\.so|google\.com|docs\.google\.com|forms\.gle|bit\.ly|medium\.com|wellfound\.com|angel\.co|youtube\.com|gmail\.com|calendly\.com|breezy\.hr|recruitee\.com|bamboohr\.com|rippling\.com|workatastartup\.com|apply\.workable\.com|jobs\.lever\.co|typeform\.com|substack\.com|tally\.so|airtable\.com|smartrecruiters\.com|teamtailor\.com|personio\.(de|com)|join\.com|hn\.algolia\.com|remoteok\.com|remotive\.com|remotive\.io)$/i;

export function domainFromUrl(u) {
  try {
    const h = new URL(/^https?:/i.test(u) ? u : `https://${u}`).hostname.toLowerCase().replace(/^www\./, '');
    return h.includes('.') ? h : null;
  } catch { return null; }
}
export const isGenericDomain = (d) => !d || GENERIC_DOMAINS.test(d);
export const FREE_MAIL = /(^|\.)(gmail|googlemail|yahoo|hotmail|outlook|live|icloud|proton(mail)?|aol|zoho|yandex|gmx)\.[a-z.]+$/i;

export const normName = (s) => String(s || '').toLowerCase().replace(/\b(inc|llc|ltd|corp|co|gmbh|labs?|technologies|technology|ai|hq)\b\.?/g, '').replace(/[^a-z0-9]/g, '');
export const companyKey = (domain, name) => (domain ? domain.toLowerCase() : `name:${normName(name)}`);

export function splitName(full) {
  const parts = String(full || '').replace(/\(.*?\)/g, '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { first: null, last: null };
  return { first: parts[0], last: parts.length > 1 ? parts[parts.length - 1] : null };
}

const GENERIC_LOCAL = /^(jobs?|careers?|hiring|hire|hello|hi|info|team|contact|founders?|apply|recruiting|talent|people|work|join|hr|admin|support|eng|engineering|dev|office|ceo|cto)$/i;
export function firstNameFromEmail(email) {
  const local = String(email || '').split('@')[0];
  const first = local.split(/[._+-]/)[0];
  if (!/^[a-z]{3,12}$/i.test(first) || GENERIC_LOCAL.test(first)) return null;
  return first[0].toUpperCase() + first.slice(1).toLowerCase();
}

// ---------- salary parsing -> USD per year ----------
const FX = { usd: 1, '$': 1, eur: 1.08, '€': 1.08, gbp: 1.27, '£': 1.27, inr: 0.012, '₹': 0.012, cad: 0.73, aud: 0.66, sgd: 0.74, chf: 1.13 };

export function parseSalary(text) {
  const t = decodeEntities(String(text || '')).replace(/,(?=\d{3})/g, '');
  const period = /per hour|\/\s?h(ou)?r\b|hourly/i.test(t) ? 2080 : /per month|\/\s?mo(nth)?\b|monthly/i.test(t) ? 12 : 1;
  let best = null;
  const consider = (lo, hi, cur, unit) => {
    let mult = period;
    if (/lpa|lakh|lac/i.test(unit)) { mult = 100000; cur = 'inr'; }
    else if (/k/i.test(unit)) mult *= 1000;
    else if (/m\b|mn/i.test(unit) && cur === 'inr') mult = 1e6;
    const fx = FX[String(cur || '$').toLowerCase()] ?? 1;
    const min = Math.round(lo * mult * fx);
    const max = Math.round((hi || lo) * mult * fx);
    if (max < 15000 || max > 1500000) return;
    if (!best || max > best.max) best = { min, max };
  };
  // $120k - $160k, €80K–100K, USD 120,000 - 150,000
  const re = /(usd|eur|gbp|inr|cad|aud|sgd|chf|\$|€|£|₹)\s?(\d{1,7}(?:\.\d+)?)\s?(k|lpa|lakhs?|lacs?)?\s*(?:-|–|—|to)\s*(?:usd|eur|gbp|inr|\$|€|£|₹)?\s?(\d{1,7}(?:\.\d+)?)\s?(k|lpa|lakhs?|lacs?)?/gi;
  for (const m of t.matchAll(re)) consider(Number(m[2]), Number(m[4]), m[1], m[5] || m[3] || '');
  // 20-30 LPA / 25 LPA
  for (const m of t.matchAll(/(\d{1,3}(?:\.\d+)?)\s*(?:-|–|to)?\s*(\d{1,3}(?:\.\d+)?)?\s*(lpa|lakhs?|lacs?)\b/gi)) consider(Number(m[1]), Number(m[2] || m[1]), 'inr', 'lpa');
  // single: $150k
  for (const m of t.matchAll(/(\$|€|£)\s?(\d{2,3}(?:\.\d+)?)\s?k\b/gi)) consider(Number(m[2]), null, m[1], 'k');
  return best;
}

// ---------- experience fit for a 1-2 year engineer ----------
const ENG_TITLE = /(engineer|developer|swe\b|programmer|ml\b|machine learning|\bai\b|full[- ]?stack|backend|back-end|frontend|front-end|data scien|devops|platform|infra|sre\b|mobile|ios|android|research engineer|applied scientist)/i;
const SENIOR = /(senior|sr\.?\b|staff|principal|lead\b|head of|director|vp\b|manager|architect|chief)/i;
const JUNIOR = /(junior|jr\.?\b|new grad|graduate|entry[- ]level|associate|early[- ]career|intern(?!al)|0-2 years|1-2 years|1-3 years|0-1 years|\b[12]\+ years|any \(new grads ok\))/i;

export function isEngRole(title) { return ENG_TITLE.test(String(title || '')); }

export function jobFit({ title, minExp, text }) {
  const t = String(title || '');
  const all = `${t} ${minExp || ''}`;
  if (!isEngRole(t)) return 'other';
  if (/intern(?!al)/i.test(t)) return 'poor';
  if (JUNIOR.test(all)) return 'good';
  const n = Number(String(minExp || '').match(/(\d+)\s*\+?\s*(?:years|yrs)/i)?.[1] ?? NaN);
  if (Number.isFinite(n)) {
    if (n <= 2) return 'good';
    if (n === 3) return 'ok';
    return 'poor';
  }
  if (SENIOR.test(t)) return 'poor';
  // No level stated: at tiny startups "Software Engineer" / "Founding Engineer" is usually open to strong juniors.
  const body = String(text || '');
  const yrs = Number(body.match(/(\d+)\s*\+?\s*(?:years|yrs)/i)?.[1] ?? NaN);
  if (Number.isFinite(yrs) && yrs >= 4) return 'poor';
  return 'ok';
}

// ---------- AI / software fit ----------
const AI_RE = /\b(ai|a\.i\.|artificial intelligence|machine learning|ml|llms?|gen(?:erative)?[- ]?ai|deep learning|computer vision|nlp|agentic|ai agents?|copilots?|foundation models?|mlops|rag|inference|neural)\b/i;
const SW_RE = /\b(software|saas|developer tools?|devtools?|api|apis|infrastructure|cloud|data engineering|analytics|open source|security|cybersecurity|b2b|fintech|platform|engineering|web3|database|observability|productivity)\b/i;
const NON_SW = /\b(hardware|hard tech|biotech|manufacturing|consumer goods|food|beverage|apparel|real estate|construction|medical devices?|drug discovery|therapeutics)\b/i;

export function techFit(text, extra = []) {
  const t = String(text || '');
  const extraHit = extra.some((k) => k && t.toLowerCase().includes(k.toLowerCase()));
  if (AI_RE.test(t)) return 'ai';
  if (SW_RE.test(t) || extraHit) return NON_SW.test(t) ? 'none' : 'software';
  return 'none';
}

export function batchYear(batch) {
  const m = String(batch || '').match(/(20\d{2})/) || String(batch || '').match(/^[WSFX](\d{2})$/i);
  if (!m) return null;
  return m[1].length === 2 ? 2000 + Number(m[1]) : Number(m[1]);
}

// ---------- remote: can someone in `myCountry` take this job? ----------
const OPEN_RE = /\b(anywhere|worldwide|world ?wide|global(ly)?|international|any location|all countries|remote[- ]first, anywhere)\b/i;
const ELSEWHERE_RE = /\b(us|usa|u\.s\.?|united states|america|americas|north america|canada|uk|united kingdom|europe|european|eu|emea|latam|latin america|brazil|br|mexico|germany|france|spain|netherlands|poland|portugal|ireland|israel|australia|new zealand|singapore|japan|china|hong kong|philippines|argentina|colombia|chile|ca|est|pst|cet|et|pt)\b/i;

export function remoteFit(locations, myCountry = 'India') {
  const words = [String(myCountry || 'India').replace(/[^a-z ]/gi, ''), 'asia', 'apac', 'asia[- ]pacific', 'south asia', 'ist', 'utc\\+5:?30', 'gmt\\+5:?30'];
  const mine = new RegExp('\\b(' + words.join('|') + ')\\b', 'i');
  let open = false, maybe = false, restricted = false, remote = false;
  for (const raw of locations) {
    const l = String(raw || '').trim();
    if (!l) continue;
    const isRemote = /remote|anywhere|worldwide|distributed|work from home|wfh/i.test(l);
    if (!isRemote) continue;
    remote = true;
    if (OPEN_RE.test(l) || mine.test(l)) { open = true; continue; }
    const rest = l.replace(/\b(fully|100%|remote|first|friendly|only|based|ok|okay|possible|option(al)?)\b/gi, '').replace(/[^a-z]/gi, '');
    if (/remote[^()]*\([^)]*\)/i.test(l)) { restricted = true; continue; } // "Remote (JO)", "Remote (CA, US)"
    if (!rest) { maybe = true; continue; }                // plain "Remote": region not stated
    if (ELSEWHERE_RE.test(l)) { restricted = true; continue; } // "Remote (US)", "BR / Remote (BR)", "Remote - Europe"
    maybe = true;                                          // "Remote / Berlin" etc.
  }
  const fit = open ? 'open' : maybe ? 'maybe' : restricted ? 'restricted' : remote ? 'maybe' : 'none';
  return fit;
}

// ---------- money: funding evidence in free text ----------
const INVESTORS = /\b(sequoia|a16z|andreessen horowitz|accel|lightspeed|index ventures|greylock|kleiner perkins|general catalyst|founders fund|khosla|tiger global|insight partners|coatue|8vc|first round capital|spark capital|matrix partners|bessemer|peak xv|nexus venture|blume ventures|elevation capital|google ventures|lux capital|thrive capital|felicis|redpoint|initialized capital|soma capital|pear vc|south park commons|abstract ventures|craft ventures|ribbit|ycombinator|y combinator|openai startup fund|salesforce ventures)\b/i;
// Names that are also ordinary words ("benchmark", "first round", "neo") only count right after funding words.
const INVESTORS_CTX = /\b(?:backed by|funded by|investors?(?: include| including)?|led by|raised from|participation from|support from)\b[^.\n]{0,80}?\b(benchmark|first round|initialized|conviction|neo|gv|nvidia|microsoft|kleiner|andreessen)\b/i;

export function parseFunding(text) {
  const t = decodeEntities(String(text || ''));
  let amount = null;
  const add = (n, unit) => {
    const mult = /b/i.test(unit) ? 1e9 : /k/i.test(unit) ? 1e3 : 1e6;
    const v = Number(n) * mult;
    if (v >= 1e5 && v <= 5e10 && (!amount || v > amount)) amount = v;
  };
  for (const m of t.matchAll(/(?:raised|raising|closed|secured|announced|funding of|round of|backed (?:by|with))\s+(?:a\s+|an\s+|over\s+|more than\s+|nearly\s+|\$)*\$?\s?(\d+(?:\.\d+)?)\s?(m|mm|million|b|bn|billion)\b/gi)) add(m[1], m[2]);
  for (const m of t.matchAll(/\$\s?(\d+(?:\.\d+)?)\s?(m|mm|million|b|bn|billion)\s+(?:seed|pre-seed|series [a-e]|in (?:total )?funding|round|raise|funding)/gi)) add(m[1], m[2]);
  const st = t.match(/\bseries\s+([a-e])\b/i);
  const stage = st ? `Series ${st[1].toUpperCase()}` : /\bpre[- ]seed\b/i.test(t) ? 'Pre-seed' : /\bseed(?:[- ]stage| round| funded|-backed)\b/i.test(t) ? 'Seed' : null;
  const investor = t.match(INVESTORS)?.[0] || t.match(INVESTORS_CTX)?.[1] || null;
  return { amount, stage, investor };
}

// ---------- hiring process: does work and experience count more than interview rounds? ----------
// heavy: a long or puzzle-style process (3+ rounds, LeetCode, online assessments, panel / onsite loops).
// light: a short, work-based process (paid trial, take-home, founder call, 1-2 rounds, "no LeetCode").
const NUM = '(\\d|one|two|three|four|five|six|seven)';
const N = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };
const ROUNDS_RE = new RegExp(`\\b${NUM}\\s*(?:-|\\s)?\\s*(?:\\w+\\s)?(?:rounds?|stages?|steps?|interviews?)\\b`, 'gi');
const NEGATED = /\b(no|not|never|without|zero|skip|don'?t|won'?t|nor)\b[^.\n]{0,25}$/i;
const HEAVY_RE = /\b(leet ?code|hacker ?rank|codility|codesignal|online assessments?|coding assessments?|aptitude tests?|whiteboard(?:ing)? (?:interviews?|coding|rounds?)|onsite loop|interview loop|panel interviews?|bar[- ]raiser|super ?day|assessment centre|assessment center)\b/gi;
const LIGHT_RE = /\b(paid (?:work )?trials?|paid (?:trial )?projects?|trial (?:project|week|day|period of work)|take[- ]home|no leet ?code|no whiteboard|no (?:brain ?teasers|puzzles|algorithm (?:quizzes|puzzles))|(?:chat|call|talk|meet) with (?:the |our )?(?:founders?|ceo|cto)|founder (?:call|chat|interview)|(?:fast|quick|short|simple|lightweight|streamlined) (?:hiring |interview )?process|(?:hire|decision|offer) (?:you )?within (?:a|one|1|two|2|a few) (?:days?|weeks?)|show us (?:what|something) you(?:'ve| have)? built|real[- ]world (?:tasks?|problems?|projects?|work sample)|work samples?|pair(?:ing)? (?:on|session|with us))\b/i;

export function hiringProcess(text) {
  const t = String(text || '');
  if (!t) return { heavy: null, light: null };
  let heavy = null;
  // "3 rounds", "four-stage interview process", "5 interviews" (only counts when near interview/process words)
  for (const m of t.matchAll(ROUNDS_RE)) {
    const n = Number(m[1]) || N[m[1].toLowerCase()];
    const near = t.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60);
    if (!/interview|hiring|process|recruit/i.test(near)) continue;
    if (n >= 3) { heavy = `${n} interview rounds`; break; }
  }
  if (!heavy) {
    for (const m of t.matchAll(HEAVY_RE)) {
      if (NEGATED.test(t.slice(Math.max(0, m.index - 40), m.index))) continue; // "no LeetCode", "we don't do HackerRank"
      heavy = m[0].toLowerCase();
      break;
    }
  }
  let light = t.match(LIGHT_RE)?.[0]?.toLowerCase() || null;
  if (!light) {
    for (const m of t.matchAll(ROUNDS_RE)) {
      const n = Number(m[1]) || N[m[1].toLowerCase()];
      const near = t.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60);
      if (n <= 2 && /interview|hiring|process/i.test(near)) { light = `${n} interview round${n > 1 ? 's' : ''}`; break; }
    }
  }
  return { heavy, light };
}

// ---------- company size from free text, for boards that don't give a team size ----------
// Returns { size, big }: size is a headcount stated in the text; big is a sign of a large or public company.
// Only phrases a company uses about itself ("used by Fortune 500 companies" says nothing about its own size).
const BIG_RE = /\b(we(?:'re| are) (?:a )?(?:publicly traded|public company)|(?:nasdaq|nyse)\s*:\s*[A-Z]{1,5}|thousands of employees|employees (?:across|in) \d+ countries|offices (?:across|in) \d+ countries)\b/;
export function companySize(text) {
  const t = decodeEntities(String(text || '')).replace(/,(?=\d{3})/g, '');
  let size = null;
  for (const m of t.matchAll(/\b(?:team of|over|more than|nearly|about|around)?\s*(\d{1,6})\+?\s*(?:full[- ]time\s)?(?:employees|people|team members|staff|teammates|humans)\b/gi)) {
    const before = t.slice(Math.max(0, m.index - 20), m.index);
    const after = t.slice(m.index + m[0].length, m.index + m[0].length + 25);
    if (/(used|trusted|loved|relied on) by\s*$/i.test(before) || /^\s*(use|rely|trust|love|in our community|have used)/i.test(after)) continue;
    const n = Number(m[1]);
    if (n >= 2 && n < 200000 && (!size || n > size)) size = n;
  }
  const team = t.match(/\bteam of (\d{1,4})\b/i)?.[1];
  if (team && !size) size = Number(team);
  return { size, big: t.match(BIG_RE)?.[0] || null };
}
