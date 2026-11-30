// App settings live in D1 as one JSON row; these defaults fill any gaps.
export const DEFAULTS = {
  // Sending
  paused: true, // starts paused so nothing goes out until you've reviewed the setup
  auto_send: false, // false = you approve each email in the Review tab
  daily_cap: 30,
  timezone: 'America/New_York', // most YC startups are US based; switch to Asia/Kolkata etc.
  window_start: 9,
  window_end: 17,
  weekdays_only: true,
  per_recipient_time: true, // the window and weekdays are read in each founder's own time zone (company HQ); `timezone` is the fallback
  min_score: 45,
  min_email_confidence: 50,
  // Push notifications (iPhone: the installed app, iOS 16.4+). No quiet hours.
  notify_replies: true,
  notify_dm: true, // 8 AM Tue-Thu in a pick's time zone, when LinkedIn notes are ready
  notify_daily: true, // after each lead search
  notify_problems: true, // Gmail sign-in, failed sends, bounces, no lead search for 30h
  notify_nudge: true, // strong picks waiting too long, once a day at 10 AM my time
  notify_setup: true, // steps still missing, every 3 days at 11 AM my time
  nudge_days: 2,
  nudge_min_score: 70,
  my_timezone: 'Asia/Kolkata',
  send_only_drafted: true, // only send emails that got a tailored draft (Claude Code via the MCP server)
  auto_approve_tailored: false, // when true: tailored drafts above min_score send without your swipe (you can still edit/skip until sent)
  plan_apply: 10, // daily targets on Today
  plan_linkedin: 10,
  followup_enabled: true,
  followup_days: 5,

  // Targeting (read by the lead fetcher)
  max_team_size: 50,
  // "My picks" (a filter, drops nothing): clearly open to my_country, team <= pick_max_team (or unknown with no
  // sign of a big company), and no long interview process (3+ rounds, LeetCode, online assessments, panel loops)
  pick_max_team: 25,
  remote_only: true, // only roles you can do remotely from my_country
  my_country: 'India',
  min_salary_usd: 14400, // drop roles whose posted pay is below this (USD/yr); 14400 = ₹1 lakh/month
  require_money_signal: false, // when true: drop companies with no posted pay, no funding evidence and under 8 people
  target_locations: ['Remote', 'India'],
  needs_visa: true,
  years_experience: '1.5 years',
  keywords_extra: [],
  exclude_domains: [],
  exclude_companies: [],
  apollo_monthly_credits: 80, // free plan showed 95; keep a small buffer for manual use
  hunter_monthly_credits: 20,

  // Your profile (used in the email)
  my_name: '',
  my_role: 'software engineer',
  my_stack: '',
  my_highlight: '',
  resume_link: '',
  github: '',
  linkedin: '',
  portfolio: '',
  // One per line: name — what it does — stack — link. Tailored drafts pick the 1-2 that fit each company.
  my_projects: [],

  // Templates
  subject: 'Software engineer keen to join {company}',
  body: `Hi {first_name},

I came across {company} and really like what you're building: {one_liner}.{role_hint}

I'm {a_role} with {years_experience} of experience, mostly working with {my_stack}. {my_highlight}

Do you have an opening on the team, now or in the next few months? I'm happy to do a take-home or a short paid trial so you can see how I work.

Resume: {resume_link}
GitHub: {github}
LinkedIn: {linkedin}

Thanks,
{my_name}

If this isn't relevant, just reply "no" and I won't email again.`,
  // LinkedIn templates: shown ready to copy on every founder until a tailored draft replaces them.
  // The connection note is cut to LinkedIn's 200-character limit (the {li_topic} part goes first).
  li_note: "Hi {first_name}, love what {company} is building{li_topic}. I'm {a_role}{li_role}. Would love to connect!",
  li_message: `Thanks for connecting, {first_name}!

I'm {a_role} with {years_experience} of experience{stack_phrase}. {my_highlight}

Would {company} have room for one more engineer? I'm happy to start with a short paid trial.

Resume: {resume_link}
GitHub: {github}`,
  followup_body: `Hi {first_name},

Bumping this in case it got buried. I'd love to help {company} ship, and I'm happy to start with a small trial task.

Thanks,
{my_name}`,
};

export async function loadSettings(db) {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'app'").first();
  let saved = {};
  if (row) {
    try { saved = JSON.parse(row.value); } catch { saved = {}; }
  }
  return { ...DEFAULTS, ...saved };
}

export async function saveSettings(db, patch) {
  const current = await loadSettings(db);
  const next = { ...current };
  for (const [k, v] of Object.entries(patch || {})) {
    if (k in DEFAULTS) next[k] = coerce(DEFAULTS[k], v, LINES_ONLY.has(k));
  }
  await db
    .prepare("INSERT INTO settings (key, value) VALUES ('app', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(JSON.stringify(next))
    .run();
  return next;
}

// Lists whose items may contain commas: split on new lines only.
const LINES_ONLY = new Set(['my_projects']);

function coerce(def, v, linesOnly = false) {
  if (typeof def === 'boolean') return v === true || v === 'true' || v === 1 || v === 'on';
  if (typeof def === 'number') {
    const n = Number(v);
    return Number.isFinite(n) ? n : def;
  }
  if (Array.isArray(def)) {
    if (Array.isArray(v)) return v.map(String).map((s) => s.trim()).filter(Boolean);
    return String(v || '').split(linesOnly ? /\n/ : /[\n,]/).map((s) => s.trim()).filter(Boolean);
  }
  return String(v ?? '');
}

// ---------- Template rendering ----------

function firstName(contact) {
  const f = (contact?.first_name || '').trim();
  if (f && /^[\p{L}'-]{2,}$/u.test(f)) return f[0].toUpperCase() + f.slice(1);
  return 'there';
}

function cleanOneLiner(s, company) {
  let t = String(s || '').trim().replace(/\s+/g, ' ').replace(/[.!\s]+$/, '');
  if (!t) return `what ${company} is building`;
  if (t.length > 140) t = t.slice(0, 137).replace(/\s\S*$/, '') + '...';
  // lower-case the first letter unless it looks like an acronym or proper noun run
  if (/^[A-Z][a-z]/.test(t)) t = t[0].toLowerCase() + t.slice(1);
  return t;
}

// ": the orchestrator for agentic workloads" when the one-liner is short enough for a 200-char note.
function shortTopic(s) {
  const t = String(s || '').trim().replace(/\s+/g, ' ').replace(/[.!\s]+$/, '');
  if (!t || t.length > 60) return '';
  return `: ${/^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t}`;
}

function bestJob(company) {
  let jobs = [];
  try { jobs = JSON.parse(company?.jobs || '[]'); } catch { jobs = []; }
  return jobs.find((j) => j.fit === 'good') || null;
}

export function templateVars(settings, company, contact) {
  const job = bestJob(company);
  return {
    first_name: firstName(contact),
    company: company?.name || 'your team',
    one_liner: cleanOneLiner(company?.one_liner, company?.name || 'your team'),
    role_hint: job ? ` I noticed you're hiring for ${job.title}.` : '',
    stack_phrase: settings.my_stack ? `, mostly with ${settings.my_stack}` : '',
    li_role: job ? ` and saw your ${job.title} opening` : '',
    li_topic: shortTopic(company?.one_liner),
    my_name: settings.my_name,
    my_role: settings.my_role,
    // "an AI engineer", "a software engineer"
    a_role: settings.my_role ? `${/^[aeiou]/i.test(settings.my_role.trim()) ? 'an' : 'a'} ${settings.my_role.trim()}` : '',
    my_stack: settings.my_stack,
    my_highlight: settings.my_highlight,
    years_experience: settings.years_experience,
    resume_link: settings.resume_link,
    github: settings.github,
    linkedin: settings.linkedin,
    portfolio: settings.portfolio,
  };
}

// Replaces {vars}. A "Label: {var}" line whose var is empty is dropped entirely,
// so an unset GitHub link doesn't leave a dangling "GitHub:" line.
export function renderTemplate(tpl, vars) {
  const lines = String(tpl || '').split('\n');
  const out = [];
  for (const line of lines) {
    let hadEmpty = false;
    const rendered = line.replace(/\{(\w+)\}/g, (m, k) => {
      if (!(k in vars)) return m;
      const v = String(vars[k] ?? '');
      if (!v.trim()) { hadEmpty = true; return ''; }
      return v;
    });
    if (hadEmpty && /^[\w ]{1,20}:\s*$/.test(rendered.trim())) continue;
    out.push(rendered.replace(/ +$/, '').replace(/ {2,}/g, ' '));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export const OPT_OUT = 'If this isn\'t relevant, just reply "no" and I won\'t email again.';
const HAS_OPT_OUT = /reply\s+["“]?no["”]?|unsubscribe|won'?t (email|write) (you )?again/i;

export function renderEmail(settings, company, contact, override = {}) {
  const vars = templateVars(settings, company, contact);
  let body = renderTemplate(override.body || settings.body, vars);
  // Custom and tailored emails keep the opt-out line too.
  if (override.body && !HAS_OPT_OUT.test(body)) body = `${body}\n\n${OPT_OUT}`;
  return { subject: renderTemplate(override.subject || settings.subject, vars), body };
}

// Ready-made LinkedIn note and message for one person, from the templates in settings.
export const LI_NOTE_MAX = 200;
export function renderLinkedIn(settings, company, person) {
  const vars = templateVars(settings, company, person);
  let note = renderTemplate(settings.li_note, vars);
  if (note.length > LI_NOTE_MAX) note = renderTemplate(settings.li_note, { ...vars, li_topic: '' });
  if (note.length > LI_NOTE_MAX) note = renderTemplate(settings.li_note, { ...vars, li_topic: '', li_role: '' });
  if (note.length > LI_NOTE_MAX) note = note.slice(0, LI_NOTE_MAX - 1).replace(/\s+\S*$/, '') + '…';
  return { note, message: renderTemplate(settings.li_message, vars) };
}

// Fields that must be filled before anything is sent.
export function missingProfile(s) {
  const need = { my_name: 'your name', my_stack: 'your main stack', resume_link: 'a resume link' };
  return Object.entries(need).filter(([k]) => !String(s[k] || '').trim()).map(([, label]) => label);
}

export function renderFollowup(settings, company, contact) {
  return renderTemplate(settings.followup_body, templateVars(settings, company, contact));
}
