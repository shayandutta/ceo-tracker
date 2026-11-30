// Scores a company 0-100 for a remote 1-2 year engineer. Order of importance:
//   hard filters: AI/software, team <= max_team_size, remote and hireable from your country, evidence it can pay
//   then: pay level, funding, roles that fit your level, short work-based hiring, small team, contact quality
// Preferences never drop a lead. They are tags (`prefs`) plus one `pick` flag that the app can filter on:
//   pick = clearly open to your country + small team (<= pick_max_team, or unknown with no sign of a big
//   company) + no long interview process
import { jobFit, parseSalary, techFit, remoteFit, regionFromText, parseFunding, hiringProcess, companySize } from './lib.js';

const fmtMoney = (v) => (v >= 1e9 ? `$${(v / 1e9).toFixed(1)}B` : v >= 1e6 ? `$${Math.round(v / 1e6)}M` : `$${Math.round(v / 1e3)}k`);

// Well-known large remote employers that job boards list without a team size. The owner wants small, early teams.
const KNOWN_BIG = /^(coinbase|canonical|gitlab|automattic|stripe|shopify|github|atlassian|zapier|doist|toptal|elastic|mongodb|hashicorp|cloudflare|datadog|twilio|okta|dropbox|airbnb|uber|netflix|spotify|reddit|pinterest|discord|figma|notion|airtable|vercel|netlify|digitalocean|grafana labs|grafana|confluent|databricks|snowflake|palantir|plaid|brex|ramp|deel|remote\.com|remote|rippling|gusto|chime|robinhood|kraken|binance|okx|crypto\.com|consensys|chainlink labs|ripple|abnormal security|abnormal|sardine|canva|miro|hubspot|intercom|zendesk|freshworks|zoho|razorpay|cred|swiggy|zomato|flipkart|meesho|phonepe|paytm|byju'?s|unacademy|postman|browserstack|netapp|miratech|dscout|epam|globallogic|endava|thoughtworks|infosys|wipro|tcs|accenture|cognizant|capgemini|hcl|tech mahindra|ltimindtree|mphasis|persistent systems)$/i;

export function evaluate(c, cfg) {
  const reasons = [];
  let score = 0;
  const text = [c.name, c.one_liner, c.long_description, (c.tags || []).join(' ')].join(' ');

  // ---- Hard filter 1: AI / software only
  const tech = techFit(text, cfg.keywords_extra || []);
  if (tech === 'none') return { keep: false, why: 'not AI/software' };
  const teamSize = c.team_size || null;
  if (!teamSize && KNOWN_BIG.test(String(c.name || '').trim().replace(/,?\s+(inc|llc|ltd)\.?$/i, ''))) return { keep: false, why: 'big company' };
  if (teamSize && teamSize > cfg.max_team_size) return { keep: false, why: 'team too big' };
  // Boards rarely give a size, so read hints from the text. Text sizes can describe a sub-team
  // ("a team of 5 people"), so they only ever mark a company as big, never prove it small.
  const sz = companySize(text);
  const pickMax = cfg.pick_max_team || 25;
  let bigSign = sz.big || (sz.size && sz.size > pickMax ? `${sz.size}+ people` : null);

  // ---- Roles
  const jobs = (c.jobs || []).map((j) => ({ ...j, fit: j.fit || jobFit(j) }));
  const eng = jobs.filter((j) => j.fit !== 'other');
  const good = eng.filter((j) => j.fit === 'good');
  const ok = eng.filter((j) => j.fit === 'ok');

  // ---- Hard filter 2: remote, and open to your country
  // Real engineering job locations decide. Only without them do we fall back to the company's
  // stated location, and a bare "Remote" region tag (YC profiles) counts as "region not stated".
  const engLocs = eng.map((j) => j.location).filter(Boolean);
  let remote;
  if (c.remote_open) remote = 'open';
  else if (engLocs.length) remote = remoteFit(engLocs, cfg.my_country);
  else {
    const stated = c.location ? remoteFit([c.location], cfg.my_country) : 'none';
    const tagged = remoteFit(c.regions || [], cfg.my_country);
    remote = stated !== 'none' ? stated : tagged === 'open' ? 'maybe' : tagged;
  }
  if (cfg.remote_only !== false && (remote === 'none' || remote === 'restricted')) {
    return { keep: false, why: remote === 'restricted' ? 'remote only for other countries' : 'not remote' };
  }
  // Region not stated in the location: read the job text for an explicit restriction or opening.
  // Your country named in a hiring sentence beats a restriction ("US, Canada or India"); a generic
  // "anywhere" does not ("work from anywhere ... must be authorized to work in the US").
  const jobText = [c.long_description, ...eng.map((j) => j.text)].filter(Boolean).join('\n');
  const rt = remote === 'open' || remote === 'maybe' ? regionFromText(jobText, cfg.my_country) : {};
  let regionNote = null;
  if (remote === 'maybe') {
    if (rt.mine) { remote = 'open'; regionNote = `job text: "${rt.mine}"`; }
    else if (rt.restricted) {
      if (process.env.DEBUG_REGION) console.log('region-drop', c.name, '=>', rt.restricted);
      if (cfg.remote_only !== false) return { keep: false, why: 'remote only for other countries (job text)' };
    } else if (rt.open) { remote = 'open'; regionNote = `job text: "${rt.open}"`; }
  }
  if (remote === 'open') { score += 14; reasons.push(`remote, open to ${cfg.my_country || 'you'}${regionNote ? ` (${regionNote})` : ''}`); }
  else if (remote === 'maybe') { score += 6; reasons.push('remote, region not stated'); }
  if (rt.tz) { score -= 4; reasons.push(`needs time-zone overlap ("${rt.tz}")`); }

  // ---- Hiring process: experience and real work over many interview rounds
  const proc = hiringProcess([c.long_description, ...eng.map((j) => j.text)].filter(Boolean).join('\n'));
  if (proc.light) { score += 8; reasons.push(`short hiring: ${proc.light}`); }
  else if (proc.heavy) reasons.push(`long interview process (${proc.heavy})`);

  // ---- Money: posted pay
  let pay = null;
  const payRoles = [...good, ...ok, ...eng.filter((j) => !/intern/i.test(j.title))];
  for (const j of payRoles) {
    const s = parseSalary(j.salary || '');
    if (s && (!pay || s.max > pay.max)) pay = s;
  }
  if (!pay && c.salary_hint) pay = c.salary_hint;
  if (pay && cfg.min_salary_usd && pay.max < cfg.min_salary_usd) return { keep: false, why: 'pays below your minimum' };
  if (pay) {
    const m = pay.max;
    score += m >= 150000 ? 22 : m >= 120000 ? 19 : m >= 90000 ? 16 : m >= 60000 ? 12 : m >= 40000 ? 8 : 4;
    reasons.push(`pays up to $${Math.round(m / 1000)}k`);
  }

  // ---- Money: funding
  const f = parseFunding(text);
  const amount = Math.max(c.funding_total || 0, f.amount || 0) || null;
  const stage = c.funding_stage || f.stage;
  let fundPts = 0;
  if (amount) fundPts = Math.max(fundPts, amount >= 20e6 ? 14 : amount >= 5e6 ? 12 : amount >= 1e6 ? 9 : 5);
  if (stage) fundPts = Math.max(fundPts, /series [b-e]/i.test(stage) ? 14 : /series a/i.test(stage) ? 12 : /pre/i.test(stage) ? 5 : /seed/i.test(stage) ? 8 : 4);
  if (c.batch) fundPts = Math.max(fundPts, 6); // YC invests $500k+ in every company
  if (f.investor) fundPts = Math.min(14, fundPts + 4);
  score += fundPts;
  if (amount) reasons.push(`raised ${fmtMoney(amount)}${stage ? ` (${stage})` : ''}`);
  else if (stage) reasons.push(`${stage} funded`);
  else if (c.batch) reasons.push('YC-backed');
  if (f.investor && !/y ?combinator/i.test(f.investor)) reasons.push(`backed by ${f.investor}`);

  // Late-stage money usually means a big company: Series C+ or $100M+ raised.
  if (!bigSign && /series [c-z]/i.test(stage || '')) bigSign = stage;
  if (!bigSign && amount && amount >= 100e6) bigSign = `raised ${fmtMoney(amount)}`;

  // ---- Hard filter: clearly a big company (owner wants small, early teams). Only explicit signs count:
  // "publicly traded", 100+ people (beyond max_team_size), Series C+, $100M+ raised, or 25+ open roles.
  if (!teamSize) {
    const many = jobs.length >= 25 ? `${jobs.length} open roles` : null;
    const huge = sz.big || (sz.size && sz.size > Math.max(100, cfg.max_team_size) ? `${sz.size}+ people` : null) || many
      || (/series [c-z]/i.test(stage || '') ? stage : null) || (amount && amount >= 100e6 ? `raised ${fmtMoney(amount)}` : null);
    if (huge && cfg.drop_big !== false) return { keep: false, why: 'big company' };
  }

  // ---- Hard filter 3: some evidence they can pay a salary
  const payroll = teamSize && teamSize >= 8;
  if (cfg.require_money_signal !== false && !pay && !fundPts && !payroll) return { keep: false, why: 'no sign of funding or pay' };
  if (payroll && !pay && !fundPts) { score += 4; reasons.push(`${teamSize} people on payroll`); }
  else if (!pay && !fundPts && !payroll) reasons.push('no funding info yet (early or bootstrapped)');

  // ---- Role fit for your level
  if (good.length) { score += 15; reasons.push(`${good.length} role${good.length > 1 ? 's' : ''} open to 1-2 yrs`); }
  else if (ok.length) { score += 9; reasons.push('engineering role, level not stated'); }
  else if (eng.length) { score -= 4; reasons.push('only senior roles posted'); }
  else if (c.is_hiring) { score += 4; reasons.push('hiring'); }

  // ---- Team size: small but able to pay
  const ts = teamSize;
  if (ts) {
    score += ts <= 3 ? 8 : ts <= 10 ? 12 : ts <= 20 ? 11 : ts <= 35 ? 9 : 6;
    reasons.unshift(`${ts} people`);
  } else {
    score += 4;
  }

  // ---- AI vs general software
  score += tech === 'ai' ? 10 : 5;
  reasons.push(tech === 'ai' ? 'AI company' : 'software company');

  // ---- Early stage (any source, not just YC)
  const yr = new Date().getUTCFullYear();
  const born = c.founded || Number(String(c.batch || '').match(/20\d{2}/)?.[0]) || null;
  if (born && born >= yr - 3) { score += 4; reasons.push(`started ${born}`); }

  // ---- Contact quality
  const bestConf = Math.max(0, ...(c.contacts || []).map((p) => p.email_confidence || 0));
  if (bestConf >= 85) score += 5;
  else if (bestConf >= 60) score += 2;

  score = Math.max(0, Math.min(100, Math.round(score)));

  // ---- Your preferences: tags only, nothing is dropped here
  const small = teamSize ? teamSize <= pickMax : !bigSign;
  const prefs = {
    india: remote === 'open',
    small,
    size_unknown: !teamSize,
    big: bigSign || null,
    short_process: proc.light || null,
    long_process: proc.heavy || null,
    timezone: rt.tz || null,
  };
  const pick = prefs.india && small && !bigSign && !proc.heavy;
  return {
    keep: true,
    score,
    reasons,
    prefs,
    pick,
    remote,
    jobs: jobs
      .sort((a, b) => ({ good: 0, ok: 1, poor: 2, other: 3 })[a.fit] - ({ good: 0, ok: 1, poor: 2, other: 3 })[b.fit])
      .slice(0, 8)
      // Keep a slice of each job description so drafts can match the exact requirements.
      .map(({ text, ...j }) => (text ? { ...j, desc: String(text).replace(/\s+/g, ' ').slice(0, 1500) } : j)),
    salary_min: pay?.min ?? null,
    salary_max: pay?.max ?? null,
  };
}
