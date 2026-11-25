// Scores a company 0-100 for a remote 1-2 year engineer. Order of importance:
//   hard filters: AI/software, remote and hireable from your country, evidence it can pay
//   then: pay level, funding, roles that fit your level, small team, contact quality
import { jobFit, parseSalary, techFit, remoteFit, parseFunding } from './lib.js';

const fmtMoney = (v) => (v >= 1e9 ? `$${(v / 1e9).toFixed(1)}B` : v >= 1e6 ? `$${Math.round(v / 1e6)}M` : `$${Math.round(v / 1e3)}k`);

export function evaluate(c, cfg) {
  const reasons = [];
  let score = 0;
  const text = [c.name, c.one_liner, c.long_description, (c.tags || []).join(' ')].join(' ');

  // ---- Hard filter 1: AI / software only
  const tech = techFit(text, cfg.keywords_extra || []);
  if (tech === 'none') return { keep: false, why: 'not AI/software' };
  if (c.team_size && c.team_size > cfg.max_team_size) return { keep: false, why: 'team too big' };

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
  if (remote === 'open') { score += 14; reasons.push(`remote, open to ${cfg.my_country || 'you'}`); }
  else if (remote === 'maybe') { score += 6; reasons.push('remote, region not stated'); }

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

  // ---- Hard filter 3: some evidence they can pay a salary
  const payroll = c.team_size && c.team_size >= 8;
  if (cfg.require_money_signal !== false && !pay && !fundPts && !payroll) return { keep: false, why: 'no sign of funding or pay' };
  if (payroll && !pay && !fundPts) { score += 4; reasons.push(`${c.team_size} people on payroll`); }

  // ---- Role fit for your level
  if (good.length) { score += 15; reasons.push(`${good.length} role${good.length > 1 ? 's' : ''} open to 1-2 yrs`); }
  else if (ok.length) { score += 9; reasons.push('engineering role, level not stated'); }
  else if (eng.length) { score -= 4; reasons.push('only senior roles posted'); }
  else if (c.is_hiring) { score += 4; reasons.push('hiring'); }

  // ---- Team size: small but able to pay
  const ts = c.team_size;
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
  return {
    keep: true,
    score,
    reasons,
    remote,
    jobs: jobs
      .sort((a, b) => ({ good: 0, ok: 1, poor: 2, other: 3 })[a.fit] - ({ good: 0, ok: 1, poor: 2, other: 3 })[b.fit])
      .slice(0, 8)
      .map(({ text: _t, ...j }) => j),
    salary_min: pay?.min ?? null,
    salary_max: pay?.max ?? null,
  };
}
