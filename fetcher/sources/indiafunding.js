// Indian startup funding news: small rounds (<= $15M) from Entrackr, Inc42 and YourStory RSS feeds.
// A fresh raise means the company can pay and is often hiring its first engineers. Each item gives the company
// name, amount, stage, the sector words around the name ("Bengaluru-based SaaS startup X") and founder names
// when the article states them ("founded by A and B", "co-founders A, B"). Weekly roundups ("Funding and
// acquisitions in Indian startups this week", "Indian Startups Raised About $147 Mn This Week") name many
// companies: every raise sentence in them is read too.
//
// Feeds only hold the last few days, so each day's feed is cached under its own date and the last `days` days
// are read back from the cache: history builds up across daily runs (GitHub Actions keeps fetcher/.cache).
// robots.txt (checked 2026-11-30): all three allow their feed paths for generic user agents.
// No domain here: run.js guesses it by name. ₹1 crore is counted as $120k.
import { http, cached, log, decodeEntities, stripHtml, splitName } from '../lib.js';

const FEEDS = [
  { site: 'entrackr', url: 'https://entrackr.com/rss' },
  { site: 'inc42', url: 'https://inc42.com/buzz/feed/' },
  { site: 'yourstory', url: 'https://yourstory.com/feed' },
];
const CRORE_USD = 120000;
const MAX_USD = 15e6;

const tagText = (xml, name) => {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? m[1].replace(/^\s*<!\[CDATA\[/, '').replace(/\]\]>\s*$/, '').trim() : '';
};

function parseFeed(xml) {
  return String(xml || '').split(/<item[\s>]/i).slice(1).map((it) => {
    const html = tagText(it, 'content:encoded') || tagText(it, 'description');
    // Tables (Inc42's weekly "Funding Galore": Date | Name | Sector | Subsector | Business Model | Size | Round ...)
    const rows = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map(([, r]) => [...r.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(([, c]) => stripHtml(c).replace(/\s+/g, ' ').trim())).filter((r) => r.length >= 4);
    return {
      rows: rows.slice(0, 80),
      title: decodeEntities(tagText(it, 'title')).replace(/\s+/g, ' ').trim(),
      link: decodeEntities(tagText(it, 'link')).trim(),
      at: Date.parse(tagText(it, 'pubDate')) || null,
      text: stripHtml(html.replace(/<(img|figure|figcaption)[^>]*>[\s\S]*?(<\/\1>)?/gi, ' ')).replace(/\s+/g, ' ').slice(0, 12000),
    };
  });
}

// ---------- amounts ----------
// "$14 million", "$2.5 Mn", "USD 3M", "Rs 27.25 Cr", "INR 405 crore", "₹125 crore", "Rs 50 lakh"
const AMOUNT = /(?:(\$|usd|us\$)\s?(\d+(?:\.\d+)?)\s?(million|mn|m|billion|bn|k)\b|(?:(rs\.?|inr|₹)\s?(\d+(?:,\d+)*(?:\.\d+)?)\s?(crore|cr|lakh|lac|mn|million)\b))/i;
function amountUsd(s) {
  const m = String(s || '').match(AMOUNT);
  if (!m) return null;
  if (m[1]) {
    const n = Number(m[2]);
    return Math.round(n * (/^b/i.test(m[3]) ? 1e9 : /^k$/i.test(m[3]) ? 1e3 : 1e6));
  }
  const n = Number(m[5].replace(/,/g, ''));
  if (/^cr/i.test(m[6])) return Math.round(n * CRORE_USD);
  if (/^la/i.test(m[6])) return Math.round(n * CRORE_USD / 100);
  return Math.round(n * 1e6 * 0.012); // Rs 50 Mn
}

function stageOf(s) {
  const t = String(s || '');
  const st = t.match(/\b(pre-?series\s+[a-c]|series\s+[a-f])\b/i)?.[1];
  if (st) return st.replace(/pre-?series/i, 'Pre-Series').replace(/^series/i, 'Series').replace(/\s+([a-f])$/i, (_, l) => ` ${l.toUpperCase()}`);
  if (/\bpre-?seed\b/i.test(t)) return 'Pre-seed';
  if (/\bseed\b/i.test(t)) return 'Seed';
  if (/\bangel (?:round|funding|investment)\b/i.test(t)) return 'Angel';
  if (/\bbridge\b/i.test(t)) return 'Bridge';
  if (/\bdebt\b/i.test(t)) return 'Debt';
  return null;
}
const LATE_STAGE = /^(Series [C-F]|Pre-Series [C])$/;

// ---------- company name from a raise clause ----------
const VERB_SRC = '(?:has |have )?(?:raises|raised|secures|secured|bags|bagged|nets|netted|garners|garnered|picks up|picked up|mops up|mopped up|receives|received)';
// Words that end the descriptor before the name: "AI-powered vendor recovery platform Lawvek", "Peak XV-backed Acme"
const DESCRIPTOR_END = /^(?:.*\b(?:startup|start-up|platform|company|firm|brand|maker|provider|marketplace|player|app|unicorn|venture|developer|manufacturer|operator|aggregator|network|solution|solutions|service|services|tech|fintech|edtech|healthtech|agritech|saas|enterprise|incubated|based|backed|founded|led|owned|focused|first|powered|enabled|driven))[\s,-]+/i;
const STOP_NAME = /^(the|this|it|which|that|startup|company|firm|platform|brand|india|indian|exclusive|report|startups?|investors?|funding|meanwhile|also|and|while|other|its|their|bengaluru|mumbai|delhi|gurugram|noida|pune|hyderabad|chennai)$/i;
const NAME_TOKEN = /^(?:[A-Z0-9][\w.&'’+-]*|[a-z]+[A-Z][\w.&'’+-]*|[a-z0-9]+\.(?:ai|io|com|in|app|so))$/;

// Clause text before the verb -> { name, descriptor }
export function nameFromClause(before) {
  let b = String(before || '').replace(/^.*?(?:exclusive|breaking|funding alert|funding news)\s*[:|-]\s*/i, '')
    .replace(/^(?:meanwhile|also|besides|further|additionally|elsewhere|separately|in addition|similarly)\s*,?\s+/i, '').trim();
  // Appositive: "Bloom, a technology-driven travel brand," -> name Bloom, descriptor after it
  const app = b.match(/([A-Z0-9][\w.&'’+-]*(?:\s+[A-Z0-9][\w.&'’+-]*){0,3}),\s+(?:an?|the)\s+([^,]{3,140}),?\s*$/);
  if (app) return { name: app[1], descriptor: app[2] };
  b = b.replace(/[,;:]\s*$/, '');
  const words = b.split(/\s+/);
  const name = [];
  let at = words.length;
  for (let i = words.length - 1; i >= 0 && name.length < 5; i--) {
    // "Kabeer Biswas’ M": a possessive owner ends the name
    if (name.length && /\w['’]s?$/.test(words[i])) break;
    const w = words[i].replace(/^[("'“‘]+|[)"'”’,]+$/g, '');
    if (!NAME_TOKEN.test(w) || (name.length && /[,;:]$/.test(words[i]))) break;
    name.unshift(w);
    at = i;
  }
  // Title-case headlines: "Fintech Startup Vegapay" -> "Vegapay"; "Peak XV-Backed Acme" -> "Acme"
  let n = name.join(' ');
  const cut = n.match(DESCRIPTOR_END);
  if (cut) n = n.slice(cut[0].length);
  n = n.replace(/^(?:[A-Z][a-z]+-(?:based|backed|founded|led|incubated))\s+/i, '').replace(/['’]s$/, '').trim();
  const full = name.join(' ');
  const descriptor = [...words.slice(0, at), full.slice(0, full.length - n.length)].join(' ').replace(/\s+/g, ' ').trim();
  // One-letter names ("startup M") only right after a descriptor word
  if (!n || n.split(' ').every((w) => STOP_NAME.test(w)) || n.length > 40 || (n.length < 2 && !/(?:\b(?:startup|platform|company|brand|app)|['’]s?)$/i.test(descriptor))) return null;
  return { name: n, descriptor };
}

// ---------- founders ----------
const PERSON = "[A-Z][a-z'’]+(?:\\s+[A-Z][a-z'’]+){1,2}";
const PERSON_LIST = `${PERSON}(?:\\s*,\\s*${PERSON})*(?:,?\\s+and\\s+${PERSON})?`;
const FOUNDER_RES = [
  new RegExp(`\\b(?:co-?)?founded\\s+(?:in\\s+\\d{4}\\s+)?by\\s+(${PERSON_LIST})`, 'g'),
  new RegExp(`\\b(?:[Cc]o-?[Ff]ounders?|[Ff]ounders?)(?:\\s+(?:and|&)\\s+(?:CEO|CTO|COO))?\\s*,?\\s+(${PERSON_LIST})`, 'g'),
  new RegExp(`\\b(${PERSON_LIST})\\s*,?\\s+(?:who\\s+)?(?:co-?founded|founded|started)\\b`, 'g'),
  new RegExp(`\\b(${PERSON}(?:\\s+and\\s+${PERSON})?)-(?:co-?)?founded\\b`, 'g'),
];
const NOT_PERSON = /\b(Series|Capital|Ventures?|Partners|Fund|Bank|India|Indian|Startup|Limited|Private|Technologies|Labs|Group|The|This|Rs|Cr|Mn|Seed|Round|Founder|Founders|Investors?|Angel|Network|Foundation|Inc42|Entrackr|YourStory)\b/;
function foundersFrom(text) {
  const out = [];
  const t = String(text || '');
  for (const re of FOUNDER_RES) {
    re.lastIndex = 0;
    for (const m of t.matchAll(re)) {
      for (const raw of m[1].split(/\s*,\s*|\s+and\s+/)) {
        const n = raw.trim();
        // the case-insensitive pattern can grab "and Ceo"; keep real "First Last" names only
        if (!new RegExp(`^${PERSON}$`).test(n) || NOT_PERSON.test(n)) continue;
        if (!out.some((f) => f.name === n)) out.push({ ...splitName(n), name: n, title: 'Founder' });
      }
    }
    if (out.length) break;
  }
  return out.slice(0, 4);
}

// ---------- sentences -> raises ----------
const ROUNDUP = /\b(this week|weekly|roundup|round-up|funding galore|raised about|raised over|raised \$[\d.]+ ?(?:mn|million) this)\b/i;
const NOT_RAISE = /\b(ipo|acqui(?:res|red|sition)|merger|layoffs?|lays off|fund launch|launches .*fund|raises (?:concerns?|questions?|prices?|stake|alarm|red flags?|eyebrows|the bar)|stake sale|block deal|revenue|losses|profit)\b/i;
const sentences = (t) => String(t || '').split(/(?<=[.!?\]])\s+(?=[A-Z₹$"“\[])/).map((s) => s.trim()).filter(Boolean);

export function raisesIn(sentence) {
  const out = [];
  // "X raised $5 Mn ..., while Y secured Rs 20 Cr ..." -> one clause per verb
  const parts = sentence.split(new RegExp(`(?=\\b(?:${VERB_SRC})\\b)`, 'i'));
  for (let i = 1; i < parts.length; i++) {
    const seg = parts[i - 1].split(/[;]|\.\s/).pop();
    // "Bloom, a travel and hospitality brand, secured": keep the appositive whole ("and" is inside it)
    const appo = /,\s+(?:an?|the)\s+[^,]{3,140},\s*$/.test(seg);
    const before = appo ? seg.split(/\b(?:while|whereas|meanwhile)\b\s+/i).pop() : seg.split(/\b(?:while|whereas|and|meanwhile|besides)\b\s+(?=[a-zA-Z])/i).pop();
    const after = parts[i].split(new RegExp(`\\b(?:while|whereas|meanwhile)\\b`, 'i'))[0];
    const hit = nameFromClause(before);
    if (!hit) continue;
    const amount = amountUsd(after.slice(0, 120));
    const isRound = /\b(round|funding|seed|series|investment|led by|from|capital|debt|venture)\b/i.test(after);
    if (!amount && !isRound) continue;
    out.push({ ...hit, amount, stage: stageOf(after), clause: `${before.trim()} ${after.trim()}`.slice(0, 400) });
  }
  // "Other startups that raised funds this week include deeptech startup Cosine Robots, learning platform Vidyakul ..."
  const inc = sentence.match(/\b(?:startups?|companies) that (?:raised|secured) (?:funds|funding|capital)[^.]*?\binclude[sd]?\s+(.+)$/i);
  if (inc) {
    for (const item of inc[1].replace(/\.$/, '').split(/\s*,\s*|\s+and\s+/)) {
      const hit = nameFromClause(item.trim());
      if (hit && /\b(startup|platform|company|brand|maker|provider|marketplace|app|firm)\b/i.test(hit.descriptor)) out.push({ ...hit, amount: null, stage: null, clause: item.trim() });
    }
  }
  return out;
}

export function raisesFromItem(item) {
  const title = item.title;
  const roundup = ROUNDUP.test(title);
  const raiseTitle = /\b(raises|raised|secures|bags|funding|seed|pre-seed|series a)\b/i.test(title);
  if (!raiseTitle) return [];
  if (!roundup) {
    if (NOT_RAISE.test(title)) return [];
    // Single deal: the name comes from the headline, sector words and founders from the first paragraphs.
    const [first] = raisesIn(title.replace(/\s+[–—|]\s+.*$/, ''));
    if (!first) return [];
    const lead = sentences(item.text).slice(0, 6).join(' ');
    const body = raisesIn(sentences(item.text).slice(0, 3).join(' ')).find((r) => r.name.toLowerCase().includes(first.name.toLowerCase().split(' ')[0]));
    return [{
      ...first,
      amount: first.amount ?? body?.amount ?? null,
      stage: stageOf(title) || body?.stage || stageOf(lead),
      descriptor: [first.descriptor, body?.descriptor].filter(Boolean).join('; '),
      about: lead.slice(0, 1500),
      founders: foundersFrom(item.text.slice(0, 4000)),
    }];
  }
  const out = [];
  const head = (item.rows || []).find((r) => r.some((c) => /^name$/i.test(c)));
  if (head) {
    const col = (re) => head.findIndex((c) => re.test(c));
    const [iName, iSector, iSub, iModel, iSize, iType] = [/^name$/i, /^sector$/i, /subsector/i, /business model/i, /size|amount/i, /round type|stage/i].map(col);
    for (const r of item.rows) {
      if (r === head || !r[iName] || /^name$/i.test(r[iName])) continue;
      const what = [r[iSector], r[iSub], r[iModel]].filter(Boolean).join(', ');
      out.push({ name: r[iName].trim(), descriptor: what, amount: amountUsd(r[iSize]), stage: stageOf(r[iType]), about: `${r[iName]}: ${what}. ${r[iSize] || ''} ${r[iType] || ''}.`, founders: [] });
    }
  }
  for (const s of sentences(item.text)) {
    if (/\b(acquir|ipo|layoff|appointment|fund launch|previous week|last week)\b/i.test(s)) continue;
    for (const r of raisesIn(s)) out.push({ ...r, about: r.clause, founders: foundersFrom(s) });
  }
  return out;
}

export async function indiaFunding({ days = 30 } = {}) {
  const today = new Date().toISOString().slice(0, 10);
  const items = [];
  for (const f of FEEDS) {
    try {
      const fresh = await cached(`indiafunding:v2:${f.site}:${today}`, 24 * (days + 10), async () => parseFeed(await http(f.url, { json: false, headers: { Accept: 'application/rss+xml, application/xml, text/xml' } })));
      items.push(...(fresh || []).map((x) => ({ ...x, site: f.site })));
    } catch (e) { log(`indiafunding: ${f.site} failed: ${e.message}`); }
    // Earlier days' copies of this feed, if earlier runs saved them (never fetched again).
    for (let i = 1; i <= days; i++) {
      const d = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10);
      const old = await cached(`indiafunding:v2:${f.site}:${d}`, 24 * (days + 10), async () => undefined);
      if (old) items.push(...old.map((x) => ({ ...x, site: f.site })));
    }
  }
  const since = Date.now() - days * 864e5;
  const seen = new Set();
  const uniq = items.filter((x) => (!x.at || x.at >= since) && !seen.has(x.link) && seen.add(x.link));

  const byName = new Map();
  let raises = 0, tooBig = 0;
  for (const item of uniq) {
    for (const r of raisesFromItem(item)) {
      raises++;
      if ((r.amount && r.amount > MAX_USD) || (r.stage && LATE_STAGE.test(r.stage))) { tooBig++; continue; }
      const key = r.name.toLowerCase().replace(/[^a-z0-9]/g, '');
      const cur = byName.get(key);
      if (cur) {
        cur.source_urls = [...new Set([...cur.source_urls, item.link])];
        cur.funding_total = cur.funding_total || r.amount;
        cur.funding_stage = cur.funding_stage || r.stage;
        if (!cur._founders.length && r.founders?.length) cur._founders = r.founders;
        if (r.about && !cur.long_description.includes(r.about.slice(0, 60))) cur.long_description = `${cur.long_description} ${r.about}`.slice(0, 3000);
        continue;
      }
      const amt = r.amount ? `$${r.amount >= 1e6 ? `${(r.amount / 1e6).toFixed(1)}M` : `${Math.round(r.amount / 1e3)}k`}` : 'an undisclosed amount';
      const what = String(r.descriptor || '').replace(/^(?:[\w-]+-based\s+)/i, '').trim();
      byName.set(key, {
        name: r.name, domain: null, website: null,
        one_liner: what ? `${what.charAt(0).toUpperCase()}${what.slice(1)}`.slice(0, 200) : null,
        // techFit reads this: the sector words ("SaaS startup", "AI-powered platform") must be in it.
        long_description: `Indian startup${what ? ` (${what})` : ''} raised ${amt}${r.stage ? ` in a ${r.stage} round` : ''}. ${r.about || ''}`.slice(0, 3000),
        team_size: null, location: 'India', tags: ['india'],
        funding_total: r.amount || null, funding_stage: r.stage || null,
        sources: ['indiafunding'], source_urls: [item.link],
        jobs: [], contacts: [], _founders: r.founders || [],
        founded: null,
      });
    }
  }
  const out = [...byName.values()];
  log(`indiafunding: ${uniq.length} feed items in ${days} days, ${raises} raises -> ${out.length} companies (${tooBig} over $15M / late stage skipped, ${out.filter((c) => c._founders.length).length} with founder names)`);
  return out;
}
