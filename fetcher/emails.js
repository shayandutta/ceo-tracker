// Email finding fallbacks: Hunter.io (free tier) and first-name pattern + MX check.
import { http, cached } from './lib.js';

export async function hasMx(domain) {
  return cached(`mx:${domain}`, 24 * 14, async () => {
    const r = await http(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`, {
      headers: { accept: 'application/dns-json' },
    }).catch(() => null);
    return Boolean(r?.Answer?.some((a) => a.type === 15));
  });
}

export async function hunterFind(apiKey, { domain, first, last }) {
  if (!apiKey || !domain || !first) return null;
  const u = new URL('https://api.hunter.io/v2/email-finder');
  u.search = new URLSearchParams({ domain, first_name: first, ...(last ? { last_name: last } : {}), api_key: apiKey }).toString();
  const r = await http(u.toString(), { retries: 0 }).catch(() => null);
  const d = r?.data;
  if (!d?.email) return null;
  return { email: d.email.toLowerCase(), confidence: Math.min(95, d.score || 60) };
}

// For a 2-30 person startup, founders very often use first@domain.
// `early`: a young startup (YC batch, launched/founded in the last 3 years, accelerator or Form D) with no
// size on record. Those are tiny, so first@domain is a fair bet: 52 clears the default send threshold (50).
export async function patternGuess({ domain, first, teamSize, early = false }) {
  if (!domain || !first || !/^[a-z]{2,}$/i.test(first)) return null;
  if (!(await hasMx(domain))) return null;
  const confidence = teamSize && teamSize <= 15 ? 60 : teamSize && teamSize <= 40 ? 52 : !teamSize && early ? 52 : 45;
  return { email: `${first.toLowerCase()}@${domain}`, confidence };
}
