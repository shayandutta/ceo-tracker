// Company websites: hiring emails and founder names for leads that have neither.
// Reads at most a few public pages per company (home, about, team, careers, contact), cached a week,
// and skips sites whose robots.txt disallows everything. Also reads emails written in job posts.
import { http, cached, pool, stripHtml, splitName, FREE_MAIL, firstNameFromEmail, log } from '../lib.js';

const PAGES = ['', '/about', '/team', '/careers', '/contact'];
const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const BAD_LOCAL = /^(no-?reply|privacy|legal|abuse|security|press|media|billing|sales|support|help|dpo|gdpr|unsubscribe|example|you|your|name|email|user|test)$/i;
const HIRING_LOCAL = /^(jobs?|careers?|hiring|hire|recruiting|talent|join|work|apply|people|hr)$/i;
const FOUNDER_NEAR = /(co-?founder|founder|\bceo\b|chief executive)/i;
const NAME = /\b([A-Z][a-z]{1,15}(?:[ -][A-Z][a-z]{1,20}){1,2})\b/g;
const NOT_NAME = /^(Our|The|About|Meet|Team|Contact|Careers|Join|Read|Learn|Founded|Founder|Chief|Executive|Officer|Head|Product|Engineering|Series|Seed|Backed|San Francisco|New York|Get|Book|Sign|Privacy|Terms|Blog|Home|Pricing)\b/;

function deobfuscate(text) {
  return text.replace(/\s*[[({]\s*at\s*[\])}]\s*/gi, '@').replace(/\s*[[({]\s*dot\s*[\])}]\s*/gi, '.');
}

// Emails on the company's own domain, best first: named people, then hiring inboxes, then hello@/team@.
export function emailsFrom(text, domain) {
  if (!domain) return [];
  const root = domain.replace(/^www\./, '');
  const seen = new Set();
  const out = [];
  for (const raw of deobfuscate(String(text || '')).match(EMAIL) || []) {
    const email = raw.toLowerCase().replace(/[.]+$/, '');
    const [local, host] = email.split('@');
    if (seen.has(email) || FREE_MAIL.test(host) || !(host === root || host.endsWith(`.${root}`))) continue;
    if (BAD_LOCAL.test(local) || /^(u00|3e|2f|22)/.test(local) || /\.(png|jpe?g|svg|webp|gif)$/.test(email)) continue;
    seen.add(email);
    const first = firstNameFromEmail(email);
    const rank = first ? 0 : HIRING_LOCAL.test(local) ? 1 : 2;
    out.push({ email, first_name: first, rank });
  }
  return out.sort((a, b) => a.rank - b.rank);
}

// Strict on purpose: a wrong founder name means an email to a made-up address. Only two shapes count,
// with the name right next to the title: "Jane Doe, Co-founder & CEO" / "Jane Doe - Founder" and
// "Co-founder & CEO Jane Doe" / "Founder: Jane Doe", plus JSON-LD "founder". Former/ex- titles and
// quotes from other companies' people are skipped. Read from about/team pages only (homepages carry testimonials).
const TITLE = '(?:[Cc]o-?[Ff]ounder|[Ff]ounder|FOUNDER|CO-FOUNDER)(?:\\s*(?:&|and|,|/)\\s*(?:CEO|CTO|[Cc]hief [Ee]xecutive [Oo]fficer))?|CEO(?:\\s*(?:&|and|,|/)\\s*[Cc]o-?[Ff]ounder)?';
const PERSON = '([A-Z][a-z]{1,15} (?:[A-Z]\\. )?[A-Z][a-z]{1,20}(?:-[A-Z][a-z]{1,20})?)';
const AFTER = new RegExp(`${PERSON}\\s*(?:,|-|–|—|\\||\\(|:)\\s*(${TITLE})\\b`, 'g');
const BEFORE = new RegExp(`\\b(${TITLE})\\s*(?:,|:|-|–|—)?\\s*${PERSON}`, 'g');
const STOP = /^(Our|The|About|Meet|Team|Contact|Careers|Join|Read|Learn|Founded|Chief|Executive|Officer|Head|Product|Engineering|Series|Seed|Backed|San|New|Get|Book|Sign|Privacy|Terms|Blog|Home|Pricing|Leadership|None|Former|President|Screening|Wispr|Lake|Works|Is|Co)\b|\b(Inc|Labs|Capital|Ventures|Call|Flow|Co|CEO|CTO)$/;

export function foundersFrom(html) {
  const found = new Map();
  const add = (name, title, ctx) => {
    if (STOP.test(name) || /\b(former|ex-|previously|investor|advisor|backed by|said|says)\b/i.test(ctx)) return;
    const t = /ceo|chief executive/i.test(title) ? 'Founder & CEO' : 'Founder';
    if (!found.has(name) || t === 'Founder & CEO') found.set(name, t);
  };
  for (const m of String(html).matchAll(/"founders?"\s*:\s*\[?\s*\{[^}]*?"name"\s*:\s*"([A-Z][a-z]+ [A-Z][a-z]+)"/g)) add(m[1], 'Founder', '');
  const text = stripHtml(html).replace(/\s+/g, ' ');
  // case-sensitive name, case-insensitive title: re-check the name's capitals after matching
  const elsewhere = (m) => /^\s*(of|at|@)\s/i.test(text.slice(m.index + m[0].length, m.index + m[0].length + 5));
  for (const m of text.matchAll(AFTER)) if (/^[A-Z][a-z]+ /.test(m[1]) && !elsewhere(m)) add(m[1], m[2], text.slice(Math.max(0, m.index - 40), m.index + m[0].length + 20));
  for (const m of text.matchAll(BEFORE)) if (/^[A-Z][a-z]+ /.test(m[2])) add(m[2], m[1], text.slice(Math.max(0, m.index - 40), m.index + m[0].length + 20));
  return [...found].slice(0, 3).map(([name, title]) => ({ ...splitName(name), name, title }));
}

async function allowed(base) {
  const txt = await cached(`robots:${base}`, 24 * 14, () => http(`${base}/robots.txt`, { json: false, retries: 0, timeout: 8000 }).catch(() => ''));
  // Only the simple, common case: "User-agent: *" followed by "Disallow: /".
  const star = String(txt).split(/user-agent:/i).find((b) => /^\s*\*/.test(b)) || '';
  return !/^\s*disallow:\s*\/\s*$/im.test(star);
}

async function readSite(domain) {
  return cached(`site2:${domain}`, 24 * 7, async () => {
    const base = `https://${domain}`;
    if (!(await allowed(base))) return { blocked: true, html: '' };
    const pages = await Promise.all(PAGES.map((p) => http(base + p, { json: false, retries: 0, timeout: 10000 }).catch(() => '')));
    return { html: pages.join('\n').slice(0, 600000), people: [pages[1], pages[2]].join('\n').slice(0, 300000) };
  });
}

// Adds founders (`_founders`) and on-domain emails (`contacts`) to companies that lack them.
export async function siteContacts(companies, limit = 250) {
  const todo = companies.filter((c) => c.domain && !(c.contacts || []).some((p) => p.email)).slice(0, limit);
  let emails = 0, founders = 0, blocked = 0;
  // Emails written in job posts first: free, no extra requests.
  for (const c of todo) {
    const text = [c.long_description, ...(c.jobs || []).map((j) => j.text)].filter(Boolean).join('\n');
    const e = emailsFrom(text, c.domain)[0];
    if (e) { c.contacts = [...(c.contacts || []), { email: e.email, first_name: e.first_name, title: e.first_name ? 'Hiring contact (job post)' : 'Hiring inbox', email_source: 'posted', email_confidence: e.rank === 0 ? 88 : 80 }]; emails++; }
  }
  await pool(todo.filter((c) => !(c.contacts || []).some((p) => p.email) || !c._founders?.length), 6, async (c) => {
    const site = await readSite(c.domain).catch(() => null);
    if (!site) return;
    if (site.blocked) { blocked++; return; }
    if (!c._founders?.length) {
      const f = foundersFrom(site.people || '');
      if (f.length) { c._founders = f; founders++; }
    }
    if (!(c.contacts || []).some((p) => p.email)) {
      const e = emailsFrom(site.html, c.domain)[0];
      if (e) {
        c.contacts = [...(c.contacts || []), { email: e.email, first_name: e.first_name, title: e.first_name ? 'Contact (website)' : e.rank === 1 ? 'Hiring inbox' : 'Team inbox', email_source: 'website', email_confidence: e.rank === 0 ? 75 : e.rank === 1 ? 72 : 62 }];
        emails++;
      }
    }
  });
  log(`site: ${todo.length} companies, ${emails} emails, ${founders} with founder names, ${blocked} blocked by robots.txt`);
}
