// Hacker News "Ask HN: Who is hiring?" threads. Posts are written by the hiring company
// itself and often include a direct email, salary and the stack.
import { http, cached, stripHtml, decodeEntities, domainFromUrl, isGenericDomain, FREE_MAIL, firstNameFromEmail, parseSalary, log } from '../lib.js';

const ALGOLIA = 'https://hn.algolia.com/api/v1';

function deobfuscate(text) {
  return text
    .replace(/\s*[[({<]\s*at\s*[\])}>]\s*/gi, '@')
    .replace(/\s*[[({<]\s*dot\s*[\])}>]\s*/gi, '.')
    .replace(/\s+at\s+(?=[a-z0-9-]+\s*(?:\.|\[dot\]|\(dot\)|\sdot\s)\s*[a-z]{2,})/gi, '@')
    .replace(/(@[a-z0-9-]+)\s+dot\s+([a-z]{2,})/gi, '$1.$2');
}

export async function hnCompanies({ threads = 2 } = {}) {
  const stories = await cached('hn:threads', 12, () =>
    http(`${ALGOLIA}/search_by_date?tags=story,author_whoishiring&hitsPerPage=10`).then((r) => r.hits));
  const hiring = stories.filter((s) => /who is hiring/i.test(s.title)).slice(0, threads);
  const out = [];
  for (const story of hiring) {
    const comments = await cached(`hn:comments:${story.objectID}`, 12, async () => {
      const all = [];
      for (let page = 0; page < 3; page++) {
        const r = await http(`${ALGOLIA}/search?tags=comment,story_${story.objectID}&hitsPerPage=1000&page=${page}`);
        all.push(...r.hits.map((h) => ({ id: h.objectID, parent: h.parent_id, author: h.author, html: h.comment_text, at: h.created_at })));
        if (page + 1 >= r.nbPages) break;
      }
      return all;
    });
    const top = comments.filter((c) => String(c.parent) === String(story.objectID) && c.html);
    for (const c of top) {
      const parsed = parsePost(c);
      if (parsed) out.push(parsed);
    }
    log(`hn: ${story.title}: ${top.length} posts`);
  }
  return out;
}

function parsePost(c) {
  const html = c.html;
  const headerHtml = html.split(/<p>/i)[0];
  const header = stripHtml(headerHtml);
  const text = stripHtml(html);
  const parts = header.split('|').map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  let name = parts[0].replace(/\(.*?\)/g, '').replace(/https?:\/\/\S+/g, '').trim();
  if (!name || name.length > 60) return null;

  const hrefs = [...html.matchAll(/href="([^"]+)"/gi)].map((m) => decodeEntities(m[1]));
  const urlsInText = text.match(/\b(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+\.(?:com|ai|io|co|dev|app|tech|so|xyz|org|net|sh)\b[^\s|)]*/gi) || [];
  const domains = [...hrefs, ...urlsInText].map(domainFromUrl).filter((d) => d && !isGenericDomain(d));

  const emails = [...new Set((deobfuscate(text).match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || []).map((e) => e.toLowerCase().replace(/[.]+$/, '')))];
  const companyEmails = emails.filter((e) => !FREE_MAIL.test(e.split('@')[1]));
  const domain = domains[0] || companyEmails[0]?.split('@')[1] || null;

  const roleText = parts.slice(1).filter((p) => !/remote|onsite|hybrid|full[- ]?time|part[- ]?time|contract|visa|\$|€|£|₹|\d{2,}k/i.test(p)).join(' / ');
  const sal = parseSalary(text);
  const teamSize = Number(text.match(/(?:team of|we(?:'| a)re)\s*(\d{1,3})\b/i)?.[1] || text.match(/\b(\d{1,3})[- ]?(?:person|people|employee)s?\b/i)?.[1] || NaN);

  const contacts = emails.map((email) => {
    const generic = !firstNameFromEmail(email);
    return {
      email,
      first_name: firstNameFromEmail(email),
      name: null,
      title: generic ? 'Hiring contact' : 'Hiring contact (from HN post)',
      email_source: 'posted',
      email_confidence: 90,
    };
  });

  return {
    name,
    domain,
    website: domain ? `https://${domain}` : null,
    one_liner: firstSentence(text.slice(header.length)) || null,
    long_description: text,
    team_size: Number.isFinite(teamSize) && teamSize > 0 && teamSize < 500 ? teamSize : null,
    location: parts.filter((p) => p.length < 60 && /remote|onsite|hybrid/i.test(p)).join(' / ') || parts.find((p) => /,|\b(US|USA|UK|EU|India|SF|NYC)\b/i.test(p)) || null,
    tags: [],
    sources: ['hn'],
    source_urls: [`https://news.ycombinator.com/item?id=${c.id}`],
    jobs: (roleText ? roleText.split(/\s*[,/;]\s*|\s+and\s+/i) : []).filter((t) => t.length > 3 && t.length < 80 && !/https?:|www.|utm_|.(com|ai|io|co|dev|app)/i.test(t)).slice(0, 6).map((title) => ({
      title, url: `https://news.ycombinator.com/item?id=${c.id}`, salary: sal ? `$${Math.round(sal.min / 1000)}k-$${Math.round(sal.max / 1000)}k` : '', minExp: '', location: parts.filter((p) => p.length < 60 && /remote|onsite|hybrid/i.test(p)).join(' / ') || '', text,
    })),
    salary_hint: sal,
    remote: /\bremote\b/i.test(header),
    contacts,
  };
}

function firstSentence(t) {
  const s = String(t || '').trim().split(/(?<=[.!?])\s/)[0] || '';
  return s.length > 20 && s.length < 220 ? s : null;
}
