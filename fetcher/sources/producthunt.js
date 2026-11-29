// Product Hunt: recent AI launches (founder-first: small teams that may never post a job).
// Only through the official GraphQL API v2, which needs a developer token (free, non-commercial use):
// producthunt.com/v2/oauth/applications -> create an app -> "Developer token". Put it in .env as
// PRODUCT_HUNT_TOKEN (and as a GitHub Actions secret). Without it this source is skipped.
// The website itself is not scraped (its terms forbid it).
//
// Notes: the API redacts makers' names for anyone but the token owner, so contacts still come from the
// usual founder/email steps. A launch says nothing about remote hiring or pay, so run.js probes each
// launch's job board (Ashby/Greenhouse/Lever/Workable) before the hard filters; launches without a
// remote engineering job (or other evidence) are dropped like any other lead.
import { http, cached, log, domainFromUrl, isGenericDomain, sleep } from '../lib.js';

const QUERY = `query($topic: String!, $after: DateTime!, $cursor: String) {
  posts(topic: $topic, postedAfter: $after, order: NEWEST, first: 20, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    edges { node { name tagline description url website createdAt votesCount
      topics(first: 8) { edges { node { name } } } } }
  }
}`;

export async function productHunt(token = process.env.PRODUCT_HUNT_TOKEN, { days = 45, topics = ['artificial-intelligence', 'developer-tools'], pages = 5 } = {}) {
  if (!token) { log('producthunt: skipped (no PRODUCT_HUNT_TOKEN)'); return []; }
  const after = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10) + 'T00:00:00Z';
  const out = new Map();
  for (const topic of topics) {
    let cursor = null;
    for (let page = 0; page < pages; page++) {
      const r = await cached(`ph:${topic}:${after}:${page}`, 12, async () => {
        await sleep(500); // the API allows a few hundred complexity points per 15 minutes
        return http('https://api.producthunt.com/v2/api/graphql', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ query: QUERY, variables: { topic, after, cursor } }),
        });
      }).catch((e) => { log(`producthunt: ${e.message}`); return null; });
      const posts = r?.data?.posts;
      for (const { node: p } of posts?.edges || []) {
        // `website` is a producthunt.com/r/... redirect; the real domain is found later by name (Clearbit).
        const d = domainFromUrl(p.website || '');
        const domain = d && !/producthunt\.com$/.test(d) && !isGenericDomain(d) ? d : null;
        const tags = (p.topics?.edges || []).map((e) => e.node.name);
        if (out.has(p.name.toLowerCase())) continue;
        out.set(p.name.toLowerCase(), {
          name: p.name.trim(), domain, website: domain ? `https://${domain}` : null,
          one_liner: p.tagline || null, long_description: [p.tagline, p.description, tags.join(' ')].filter(Boolean).join('. '),
          team_size: null, location: null, tags, sources: ['producthunt'], source_urls: [p.url],
          jobs: [], contacts: [], // the launch date is not a founding date, so `founded` stays unset
        });
      }
      if (!posts?.pageInfo?.hasNextPage) break;
      cursor = posts.pageInfo.endCursor;
    }
  }
  const list = [...out.values()];
  log(`producthunt: ${list.length} recent launches`);
  return list;
}
