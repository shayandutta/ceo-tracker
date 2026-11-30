import { loadSettings, saveSettings, renderEmail, renderFollowup, missingProfile, renderLinkedIn, DEFAULTS } from './settings.js';
import { gmailConfigured, getAccessToken, sendMail, inspectThread, recentBounceSnippets, getThread } from './gmail.js';
import { startOfDayUtc, windowState, nextOpen } from './time.js';
import { tzForPlace } from '../../public/tz.js';
import { authRoute, sessionFor, googleConfigured } from './auth.js';
import { withGmail, gmailStatus, disconnectGmail } from './gmail-connect.js';
import { pushAll, pushConfigured } from './push.js';
import { notifyReply, notifyProblem, notifyDaily, notifyTick, unreadReplies } from './notify.js';

const SEND_CRON = '*/15 * * * *';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
const nowIso = () => new Date().toISOString();
const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const domainOf = (email) => String(email || '').split('@')[1]?.toLowerCase() || '';

function safeEq(a, b) {
  if (!a || !b) return false;
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let r = 0;
  for (let i = 0; i < x.length; i++) r |= x[i] ^ y[i];
  return r === 0;
}
const bearer = (req) => (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');

export default {
  async fetch(req, env0) {
    const url = new URL(req.url);
    const env = url.pathname.startsWith('/api/') ? await withGmail(env0) : env0;
    if (url.pathname.startsWith('/auth/')) {
      try { return (await authRoute(req, env, url)) || json({ error: 'Not found' }, 404); } catch (e) { return json({ error: e.message || String(e) }, 500); }
    }
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      return await route(req, env, url);
    } catch (e) {
      return json({ error: e.message || String(e) }, 500);
    }
  },
  async scheduled(event, env0, ctx) {
    const env = await withGmail(env0);
    const fail = (kind) => async (e) => {
      await logRun(env, kind, { error: e.message });
      // Gmail sign-in and other errors that stop sending reach the phone once a day.
      const s = await loadSettings(env.DB);
      const day = new Date().toISOString().slice(0, 10);
      if (/Gmail sign-in failed/.test(e.message)) await notifyProblem(env, s, `gmail-auth:${day}`, 'Gmail sign-in stopped working', e.message.includes('Reconnect Gmail') ? 'Nothing can be sent or checked. Open Setup and tap Connect Gmail again.' : 'Nothing can be sent or checked until you run "npm run gmail:auth" again and update GOOGLE_REFRESH_TOKEN.', '/#setup');
      else await notifyProblem(env, s, `${kind}-error:${day}`, kind === 'send' ? 'Sending stopped with an error' : 'Checking replies failed', e.message.slice(0, 160), '/#today');
    };
    if (event.cron === SEND_CRON) {
      ctx.waitUntil(sendTick(env, {}).catch(fail('send')));
      ctx.waitUntil(loadSettings(env.DB).then((s) => notifyTick(env, s)).catch((e) => logRun(env, 'notify', { error: e.message })));
    } else ctx.waitUntil(repliesTick(env).catch(fail('replies')));
  },
};

// ---------------------------------------------------------------- routing

async function route(req, env, url) {
  const p = url.pathname;
  const m = req.method;
  const body = async () => (m === 'GET' ? {} : req.json().catch(() => ({})));

  if (p === '/api/health') return json({ ok: true });

  if (p.startsWith('/api/ingest')) {
    if (!env.INGEST_TOKEN || !safeEq(bearer(req), env.INGEST_TOKEN)) return json({ error: 'Wrong ingest token' }, 401);
    if (p === '/api/ingest/config' && m === 'GET') return json(await ingestConfig(env));
    if (p === '/api/ingest/known' && m === 'GET') return json(await knownKeys(env));
    if (p === '/api/ingest' && m === 'POST') return json(await ingest(env, await body()));
    if (p === '/api/ingest/run' && m === 'POST') {
      const stats = await body();
      await logRun(env, 'fetch', stats);
      await notifyDaily(env, await loadSettings(env.DB), stats).catch(() => {});
      return json({ ok: true });
    }
    return json({ error: 'Not found' }, 404);
  }

  // Which sign-in options the landing page should show (no secrets).
  if (p === '/api/auth/options' && m === 'GET') return json({ google: googleConfigured(env), key: Boolean(env.APP_TOKEN) });

  // Signed in with Google (session cookie), or the access key as a Bearer token (Claude Code's MCP server, fallback).
  const session = await sessionFor(req, env);
  const keyOk = Boolean(env.APP_TOKEN) && safeEq(bearer(req), env.APP_TOKEN);
  if (!session && !keyOk) return json({ error: bearer(req) ? 'That access key is wrong.' : 'Sign in to continue.' }, 401);
  if (p === '/api/me' && m === 'GET') return json({ email: session?.email || null, name: session?.name || null, picture: session?.picture || null, via: session ? 'google' : 'key' });

  if (p === '/api/summary' && m === 'GET') return json(await summary(env));
  if (p === '/api/stats' && m === 'GET') return json(await stats(env));
  if (p === '/api/queue' && m === 'GET') return json(await queue(env, url));
  if (p === '/api/leads' && m === 'GET') return json(await leads(env, url));
  if (p === '/api/replies' && m === 'GET') return json(await replies(env));
  if (p === '/api/settings' && m === 'GET') return json({ settings: await loadSettings(env.DB), defaults: DEFAULTS });
  if (p === '/api/settings' && m === 'PUT') return json({ settings: await saveSettings(env.DB, await body()) });
  if (p === '/api/suppression' && m === 'GET') return json(await env.DB.prepare('SELECT * FROM suppression ORDER BY created_at DESC LIMIT 500').all().then((r) => r.results));
  if (p === '/api/suppression' && m === 'POST') { const b = await body(); await suppress(env, b.value, b.reason || 'added by you'); return json({ ok: true }); }
  if (p === '/api/suppression' && m === 'DELETE') { await env.DB.prepare('DELETE FROM suppression WHERE value = ?1').bind(String(url.searchParams.get('value') || '').toLowerCase()).run(); return json({ ok: true }); }
  if (p === '/api/outreach/approve-all' && m === 'POST') return json(await approveAll(env, await body()));
  const om = p.match(/^\/api\/outreach\/(\d+)$/);
  if (om && m === 'POST') return json(await outreachAction(env, Number(om[1]), await body()));
  const tm = p.match(/^\/api\/threads\/(\d+)(\/reply)?$/);
  if (tm && !tm[2] && m === 'GET') return json(await readThread(env, Number(tm[1])));
  if (tm && tm[2] && m === 'POST') return json(await replyThread(env, Number(tm[1]), await body()));
  if (p === '/api/gmail' && m === 'GET') return json(await gmailStatus(env));
  if (p === '/api/gmail/disconnect' && m === 'POST') return json(await disconnectGmail(env));
  if (p === '/api/push/key' && m === 'GET') return json({ key: env.VAPID_PUBLIC_KEY || null, configured: pushConfigured(env), devices: (await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').first())?.n || 0 });
  if (p === '/api/push/subscribe' && m === 'POST') return json(await pushSubscribe(env, req, await body()));
  if (p === '/api/push/unsubscribe' && m === 'POST') { const b = await body(); await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?1').bind(String(b.endpoint || '')).run(); return json({ ok: true }); }
  if (p === '/api/push/test' && m === 'POST') return json(await pushAll(env, { title: 'Notifications are on', body: 'Replies, the best time to DM, the daily lead summary and problems will show up here.', url: '/#today', tag: 'test', badge: await unreadReplies(env.DB) }, { urgency: 'high' }));
  if (p === '/api/drafts/todo' && m === 'GET') return json(await draftsTodo(env, url));
  if (p === '/api/drafts/followups' && m === 'GET') return json(await followupsTodo(env, url));
  if (p === '/api/drafts/replies' && m === 'GET') return json(await repliesTodo(env, url));
  if (p === '/api/drafts/apply' && m === 'GET') return json(await applyTodo(env, url));
  if (p === '/api/apply' && m === 'GET') return json(await applyList(env));
  const am = p.match(/^\/api\/apply\/(\d+)$/);
  if (am && m === 'POST') return json(await applyStatus(env, Number(am[1]), await body()));
  const dm = p.match(/^\/api\/drafts\/(\d+)$/);
  if (dm && m === 'GET') return json(await draftLead(env, Number(dm[1])));
  if (dm && m === 'POST') return json(await saveDraft(env, Number(dm[1]), await body()));
  const lm = p.match(/^\/api\/contacts\/(\d+)\/linkedin$/);
  if (lm && m === 'POST') return json(await linkedinStatus(env, Number(lm[1]), await body()));
  if (p === '/api/run/send' && m === 'POST') return json(await sendTick(env, { manual: true }));
  if (p === '/api/run/replies' && m === 'POST') return json(await repliesTick(env));
  if (p === '/api/run/fetch' && m === 'POST') return json(await triggerFetch(env));
  if (p === '/api/test-email' && m === 'POST') return json(await testEmail(env));
  return json({ error: 'Not found' }, 404);
}

// ---------------------------------------------------------------- shared SQL

const ROW_SELECT = `
SELECT o.id AS outreach_id, o.status, o.subject AS o_subject, o.body AS o_body, o.sent_at, o.followup_at,
       o.drafted_at, o.draft_angle, o.followup_body, o.reply_draft, o.reply_drafted_at,
       o.replied_at, o.reply_snippet, o.gmail_thread_id, o.gmail_message_id, o.error, o.updated_at AS o_updated,
       c.id AS company_id, c.key, c.name, c.domain, c.website, c.one_liner, c.team_size, c.stage, c.batch,
       c.location, c.hq, c.tags, c.sources, c.source_urls, c.jobs, c.salary_min, c.salary_max, c.score, c.score_reasons,
       c.prefs, c.pick, c.created_at AS c_created, c.apply_job_url, c.apply_note, c.apply_status,
       p.id AS contact_id, p.name AS contact_name, p.first_name, p.title AS contact_title, p.email,
       p.email_source, p.email_confidence, p.linkedin
FROM companies c
LEFT JOIN outreach o ON o.company_id = c.id
LEFT JOIN contacts p ON p.id = o.contact_id`;

function shape(r, settings, withPreview) {
  const company = {
    id: r.company_id, key: r.key, name: r.name, domain: r.domain, website: r.website, one_liner: r.one_liner,
    team_size: r.team_size, stage: r.stage, batch: r.batch, location: r.location, hq: r.hq,
    tags: parse(r.tags, []), sources: parse(r.sources, []), source_urls: parse(r.source_urls, []),
    jobs: parse(r.jobs, []), salary_min: r.salary_min, salary_max: r.salary_max,
    score: r.score, score_reasons: parse(r.score_reasons, []), prefs: parse(r.prefs, {}), pick: Boolean(r.pick),
    created_at: r.c_created,
    apply: r.apply_note ? { job_url: r.apply_job_url, note: r.apply_note, status: r.apply_status } : null,
  };
  const contact = r.contact_id
    ? { id: r.contact_id, name: r.contact_name, first_name: r.first_name, title: r.contact_title, email: r.email,
        email_source: r.email_source, email_confidence: r.email_confidence, linkedin: r.linkedin }
    : null;
  const outreach = r.outreach_id
    ? { id: r.outreach_id, status: r.status, sent_at: r.sent_at, followup_at: r.followup_at, replied_at: r.replied_at,
        reply_snippet: r.reply_snippet, thread_id: r.gmail_thread_id, error: r.error, updated_at: r.o_updated,
        custom: Boolean(r.o_subject || r.o_body), drafted_at: r.drafted_at, draft_angle: r.draft_angle,
        followup_tailored: Boolean(r.followup_body), reply_draft: r.reply_draft || null }
    : null;
  let preview = null;
  if (withPreview && contact) {
    const sent = ['sent', 'followed_up', 'replied', 'bounced'].includes(r.status);
    preview = sent && r.o_body
      ? { subject: r.o_subject, body: r.o_body }
      : renderEmail(settings, { ...r, jobs: r.jobs }, contact, { subject: r.o_subject, body: r.o_body });
  }
  return { company, contact, outreach, preview };
}

async function logRun(env, kind, stats) {
  await env.DB.prepare('INSERT INTO runs (kind, started_at, stats) VALUES (?1, ?2, ?3)')
    .bind(kind, nowIso(), JSON.stringify(stats || {})).run();
}

async function suppress(env, value, reason) {
  const v = String(value || '').trim().toLowerCase();
  if (!v) return;
  await env.DB.prepare('INSERT OR IGNORE INTO suppression (value, reason, created_at) VALUES (?1, ?2, ?3)').bind(v, reason, nowIso()).run();
}

async function blockList(env, settings) {
  const rows = (await env.DB.prepare('SELECT value FROM suppression').all()).results;
  const set = new Set(rows.map((r) => r.value));
  for (const d of settings.exclude_domains) set.add(d.toLowerCase().replace(/^@/, ''));
  const names = settings.exclude_companies.map((n) => n.toLowerCase());
  return {
    blocked(email, companyName) {
      const e = String(email || '').toLowerCase();
      if (set.has(e) || set.has(domainOf(e))) return true;
      const cn = String(companyName || '').toLowerCase();
      return names.some((n) => n && cn.includes(n));
    },
  };
}

// ---------------------------------------------------------------- ingest (lead fetcher -> D1)

async function ingestConfig(env) {
  const s = await loadSettings(env.DB);
  const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)).toISOString();
  const runs = (await env.DB.prepare("SELECT stats FROM runs WHERE kind = 'fetch' AND started_at >= ?1").bind(monthStart).all()).results;
  let apollo = 0, hunter = 0;
  for (const r of runs) { const st = parse(r.stats, {}); apollo += st.apollo_credits || 0; hunter += st.hunter_credits || 0; }
  return {
    max_team_size: s.max_team_size, target_locations: s.target_locations, needs_visa: s.needs_visa,
    pick_max_team: s.pick_max_team, remote_only: s.remote_only, my_country: s.my_country, min_salary_usd: s.min_salary_usd, require_money_signal: s.require_money_signal,
    keywords_extra: s.keywords_extra, exclude_domains: s.exclude_domains, exclude_companies: s.exclude_companies,
    apollo_credits_left: Math.max(0, s.apollo_monthly_credits - apollo),
    hunter_credits_left: Math.max(0, s.hunter_monthly_credits - hunter),
  };
}

async function knownKeys(env) {
  const rows = (await env.DB.prepare('SELECT c.key FROM companies c WHERE EXISTS (SELECT 1 FROM contacts p WHERE p.company_id = c.id AND p.email IS NOT NULL)').all()).results;
  return { keys: rows.map((r) => r.key) };
}

const UPSERT_COMPANY = `
INSERT INTO companies (key, name, domain, website, one_liner, about, hq, team_size, stage, batch, location, tags, sources,
                       source_urls, jobs, salary_min, salary_max, score, score_reasons, prefs, pick, created_at, updated_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?21, ?22, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?19, ?20, ?18, ?18)
ON CONFLICT(key) DO UPDATE SET
  name = excluded.name,
  domain = COALESCE(excluded.domain, companies.domain),
  website = COALESCE(excluded.website, companies.website),
  one_liner = COALESCE(excluded.one_liner, companies.one_liner),
  about = COALESCE(excluded.about, companies.about),
  hq = COALESCE(excluded.hq, companies.hq),
  team_size = COALESCE(excluded.team_size, companies.team_size),
  stage = COALESCE(excluded.stage, companies.stage),
  batch = COALESCE(excluded.batch, companies.batch),
  location = COALESCE(excluded.location, companies.location),
  tags = excluded.tags,
  sources = (SELECT json_group_array(value) FROM (SELECT value FROM json_each(companies.sources) UNION SELECT value FROM json_each(excluded.sources))),
  source_urls = (SELECT json_group_array(value) FROM (SELECT value FROM json_each(companies.source_urls) UNION SELECT value FROM json_each(excluded.source_urls))),
  jobs = CASE WHEN json_array_length(excluded.jobs) > 0 THEN excluded.jobs ELSE companies.jobs END,
  salary_min = COALESCE(excluded.salary_min, companies.salary_min),
  salary_max = COALESCE(excluded.salary_max, companies.salary_max),
  score = excluded.score,
  score_reasons = excluded.score_reasons,
  prefs = excluded.prefs,
  pick = excluded.pick,
  updated_at = excluded.updated_at
RETURNING id, key`;

const UPSERT_CONTACT = `
INSERT INTO contacts (company_id, name, first_name, title, email, email_source, email_confidence, linkedin, created_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
ON CONFLICT(email) DO UPDATE SET
  name = COALESCE(contacts.name, excluded.name),
  first_name = COALESCE(contacts.first_name, excluded.first_name),
  title = COALESCE(excluded.title, contacts.title),
  linkedin = COALESCE(excluded.linkedin, contacts.linkedin),
  email_source = CASE WHEN excluded.email_confidence > contacts.email_confidence THEN excluded.email_source ELSE contacts.email_source END,
  email_confidence = MAX(contacts.email_confidence, excluded.email_confidence)`;

function titleRank(title) {
  const t = String(title || '').toLowerCase();
  if (/\bceo\b|chief executive/.test(t)) return 30;
  if (/founder/.test(t)) return 25;
  if (/\bcto\b|chief technology|head of eng|vp eng/.test(t)) return 15;
  if (/hiring|recruit|talent|people/.test(t)) return 8;
  return 0;
}

async function ingest(env, payload) {
  const list = (payload.companies || []).slice(0, 50).filter((c) => c && c.key && c.name);
  if (!list.length) return { companies: 0, contacts: 0, queued: 0 };
  const now = nowIso();
  const db = env.DB;
  const S = (v) => (v === undefined || v === null || v === '' ? null : v);
  const J = (v) => JSON.stringify(Array.isArray(v) ? v : []);

  const upserts = await db.batch(list.map((c) => db.prepare(UPSERT_COMPANY).bind(
    String(c.key).toLowerCase(), c.name, S(c.domain), S(c.website), S(c.one_liner), S(c.team_size), S(c.stage),
    S(c.batch), S(c.location), J(c.tags), J(c.sources), J(c.source_urls), J(c.jobs), S(c.salary_min), S(c.salary_max),
    Number(c.score) || 0, J(c.score_reasons), now,
    JSON.stringify(c.prefs && typeof c.prefs === 'object' ? c.prefs : {}), c.pick ? 1 : 0,
    S(String(c.about || '').slice(0, 2000)), S(String(c.hq || '').slice(0, 120)),
  )));
  const idByKey = new Map();
  upserts.forEach((r) => { const row = r.results?.[0]; if (row) idByKey.set(row.key, row.id); });

  const contactStmts = [];
  for (const c of list) {
    const companyId = idByKey.get(String(c.key).toLowerCase());
    if (!companyId) continue;
    for (const p of (c.contacts || []).slice(0, 5)) {
      const email = String(p.email || '').trim().toLowerCase();
      const linkedin = /^https?:\/\/([a-z]+\.)?linkedin\.com\//i.test(String(p.linkedin || '')) ? String(p.linkedin).trim() : null;
      if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(email)) {
        // A founder first seen on LinkedIn only now has an email: fill it into that row instead of adding a twin.
        contactStmts.push(db.prepare(`UPDATE contacts SET email = ?1, email_source = ?2, email_confidence = ?3 WHERE email IS NULL AND company_id = ?4
          AND ((?5 IS NOT NULL AND linkedin = ?5) OR (?6 IS NOT NULL AND name = ?6)) AND NOT EXISTS (SELECT 1 FROM contacts WHERE email = ?1)`)
          .bind(email, S(p.email_source), Math.max(0, Math.min(100, Number(p.email_confidence) || 0)), companyId, linkedin, S(p.name)));
        contactStmts.push(db.prepare(UPSERT_CONTACT).bind(companyId, S(p.name), S(p.first_name), S(p.title), email,
          S(p.email_source), Math.max(0, Math.min(100, Number(p.email_confidence) || 0)), linkedin, now));
      } else if (linkedin && (p.name || p.first_name)) {
        contactStmts.push(db.prepare(`INSERT INTO contacts (company_id, name, first_name, title, linkedin, created_at)
          SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE NOT EXISTS (SELECT 1 FROM contacts WHERE company_id = ?1 AND (linkedin = ?5 OR (?2 IS NOT NULL AND name = ?2)))`)
          .bind(companyId, S(p.name), S(p.first_name), S(p.title), linkedin, now));
      }
    }
  }
  if (contactStmts.length) await db.batch(contactStmts);

  // Create one queued outreach per company that doesn't have one yet.
  const ids = [...idByKey.values()];
  const ph = ids.map((_, i) => `?${i + 1}`).join(',');
  const existing = new Set((await db.prepare(`SELECT company_id FROM outreach WHERE company_id IN (${ph})`).bind(...ids).all()).results.map((r) => r.company_id));
  const fresh = ids.filter((id) => !existing.has(id));
  let queued = 0;
  if (fresh.length) {
    const settings = await loadSettings(db);
    const block = await blockList(env, settings);
    const fph = fresh.map((_, i) => `?${i + 1}`).join(',');
    const contacts = (await db.prepare(`SELECT p.*, c.name AS company_name FROM contacts p JOIN companies c ON c.id = p.company_id WHERE p.company_id IN (${fph})`).bind(...fresh).all()).results;
    const best = new Map();
    for (const p of contacts) {
      if (!p.email || block.blocked(p.email, p.company_name)) continue;
      const rank = p.email_confidence + titleRank(p.title);
      const cur = best.get(p.company_id);
      if (!cur || rank > cur.rank) best.set(p.company_id, { id: p.id, rank });
    }
    const stmts = [...best.entries()].map(([companyId, p]) =>
      db.prepare("INSERT OR IGNORE INTO outreach (company_id, contact_id, status, created_at, updated_at) VALUES (?1, ?2, 'queued', ?3, ?3)").bind(companyId, p.id, now));
    if (stmts.length) await db.batch(stmts);
    queued = stmts.length;
  }
  return { companies: idByKey.size, contacts: contactStmts.length, queued };
}

// ---------------------------------------------------------------- app reads

async function summary(env) {
  const db = env.DB;
  const s = await loadSettings(db);
  const dayStart = startOfDayUtc(new Date(), s.timezone).toISOString();
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
  const myDay = startOfDayUtc(new Date(), s.my_timezone || 'Asia/Kolkata').toISOString();
  const [counts, today, week, fetchRun, recent, leadCount, plan] = await Promise.all([
    db.prepare('SELECT status, COUNT(*) AS n FROM outreach GROUP BY status').all(),
    db.prepare('SELECT (SELECT COUNT(*) FROM outreach WHERE sent_at >= ?1) + (SELECT COUNT(*) FROM outreach WHERE followup_at >= ?1) AS n').bind(dayStart).first(),
    db.prepare('SELECT COUNT(*) AS n FROM outreach WHERE replied_at >= ?1').bind(weekAgo).first(),
    db.prepare("SELECT started_at, stats FROM runs WHERE kind = 'fetch' ORDER BY id DESC LIMIT 1").first(),
    db.prepare(`${ROW_SELECT} WHERE o.status IN ('sent','followed_up','replied','bounced','failed') ORDER BY o.updated_at DESC LIMIT 8`).all(),
    db.prepare('SELECT COUNT(*) AS n FROM companies').first(),
    db.prepare(`SELECT
      (SELECT COUNT(*) FROM companies WHERE apply_status = 'applied' AND apply_updated_at >= ?1) AS applied_today,
      (SELECT COUNT(*) FROM companies WHERE apply_note IS NOT NULL AND apply_status IS NULL) AS apply_ready,
      (SELECT COUNT(*) FROM contacts WHERE li_status IS NOT NULL AND li_updated_at >= ?1) AS li_today,
      (SELECT COUNT(*) FROM contacts WHERE li_note IS NOT NULL AND li_status IS NULL) AS li_ready,
      (SELECT COUNT(*) FROM outreach WHERE status = 'replied' AND (reply_seen_at IS NULL OR reply_draft IS NOT NULL)) AS replies_open`).bind(myDay).first(),
  ]);
  const by = Object.fromEntries(counts.results.map((r) => [r.status, r.n]));
  const contacted = (by.sent || 0) + (by.followed_up || 0) + (by.replied || 0) + (by.bounced || 0);
  const win = windowState(s);
  let state = 'sending';
  const missing = missingProfile(s);
  if (!gmailConfigured(env)) state = 'no_gmail';
  else if (missing.length) state = 'no_profile';
  else if (s.paused) state = 'paused';
  else if (!s.per_recipient_time && !win.inWindow) state = 'outside_window';
  else if ((today?.n || 0) >= s.daily_cap) state = 'cap_reached';
  return {
    state,
    missing_profile: missing,
    paused: s.paused,
    auto_send: s.auto_send,
    sent_today: today?.n || 0,
    daily_cap: s.daily_cap,
    window: { per_recipient: Boolean(s.per_recipient_time), start: s.window_start, end: s.window_end, timezone: s.timezone, local_time: `${String(win.local.hour).padStart(2, '0')}:${String(win.local.minute).padStart(2, '0')}`, weekday: win.local.weekday },
    counts: by,
    contacted,
    replies_total: by.replied || 0,
    replies_week: week?.n || 0,
    unread_replies: await unreadReplies(db),
    push: pushConfigured(env),
    reply_rate: contacted ? (by.replied || 0) / contacted : 0,
    leads_total: leadCount?.n || 0,
    last_fetch: fetchRun ? { at: fetchRun.started_at, stats: parse(fetchRun.stats, {}) } : null,
    recent: recent.results.map((r) => shape(r, s, false)),
    gmail: gmailConfigured(env),
    fetch_button: Boolean(env.GH_TOKEN && env.GH_REPO),
    from_email: env.FROM_EMAIL || null,
    plan: { ...(plan || {}), apply_target: s.plan_apply, linkedin_target: s.plan_linkedin },
  };
}

// Weekly summary and reply rates. "Emailed" counts the same statuses as summary().contacted.
// Five reads in one D1 batch; weeks are Monday-start ISO weeks in UTC.
const CONTACTED = "('sent','followed_up','replied','bounced')";
async function stats(env) {
  const db = env.DB;
  const weeks = 8;
  const monday = (d) => { const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x; };
  const first = monday(new Date());
  first.setUTCDate(first.getUTCDate() - 7 * (weeks - 1));
  const since = first.toISOString();
  const wk = (col) => `date(${col}, '-6 days', 'weekday 1')`; // Monday of the week that contains col
  const [tot, waits, splits, series, bySource] = await db.batch([
    db.prepare(`SELECT
        (SELECT COUNT(*) FROM companies) AS tracked,
        (SELECT COUNT(DISTINCT company_id) FROM contacts WHERE email IS NOT NULL) AS with_email,
        COUNT(*) AS outreach,
        COALESCE(SUM(status <> 'queued'), 0) AS reviewed,
        COALESCE(SUM(status IN ${CONTACTED}), 0) AS emailed,
        COALESCE(SUM(status = 'replied'), 0) AS replied,
        COALESCE(SUM(status = 'bounced'), 0) AS bounced,
        COALESCE(SUM(status IN ${CONTACTED} AND followup_at IS NOT NULL), 0) AS followups
      FROM outreach`),
    db.prepare(`SELECT julianday(replied_at) - julianday(sent_at) AS d FROM outreach
      WHERE status = 'replied' AND replied_at IS NOT NULL AND sent_at IS NOT NULL ORDER BY d`),
    db.prepare(`SELECT c.pick AS pick, (o.drafted_at IS NOT NULL) AS tailored, COUNT(*) AS emailed, SUM(o.status = 'replied') AS replied
      FROM outreach o JOIN companies c ON c.id = o.company_id WHERE o.status IN ${CONTACTED} GROUP BY 1, 2`),
    db.prepare(`SELECT 'sent' AS k, ${wk('sent_at')} AS w, COUNT(*) AS n, SUM(status = 'bounced') AS b FROM outreach WHERE sent_at >= ?1 GROUP BY w
      UNION ALL
      SELECT 'replied', ${wk('replied_at')}, COUNT(*), 0 FROM outreach WHERE status = 'replied' AND replied_at >= ?1 GROUP BY 2`).bind(since),
    db.prepare(`SELECT j.value AS source, COUNT(*) AS leads,
        SUM(o.status IN ${CONTACTED}) AS emailed, SUM(o.status = 'replied') AS replied
      FROM companies c JOIN json_each(CASE WHEN json_valid(c.sources) THEN c.sources ELSE '[]' END) j
      LEFT JOIN outreach o ON o.company_id = c.id
      GROUP BY j.value ORDER BY emailed DESC, leads DESC LIMIT 20`),
  ]);
  const t = tot.results[0] || {};
  const rate = (r, e) => (e ? r / e : null);
  const days = waits.results.map((r) => r.d).filter((d) => d >= 0);
  const round1 = (x) => (x === null ? null : Math.round(x * 10) / 10);
  const median = days.length ? (days.length % 2 ? days[(days.length - 1) / 2] : (days[days.length / 2 - 1] + days[days.length / 2]) / 2) : null;
  const avg = days.length ? days.reduce((a, b) => a + b, 0) / days.length : null;

  const group = (pred) => {
    const rows = splits.results.filter(pred);
    const emailed = rows.reduce((a, r) => a + r.emailed, 0);
    const replied = rows.reduce((a, r) => a + (r.replied || 0), 0);
    return { emailed, replied, reply_rate: rate(replied, emailed) };
  };

  const byWeek = new Map();
  for (let i = 0; i < weeks; i++) {
    const d = new Date(first); d.setUTCDate(d.getUTCDate() + 7 * i);
    const key = d.toISOString().slice(0, 10);
    byWeek.set(key, { week: key, sent: 0, replied: 0, bounced: 0 });
  }
  for (const r of series.results) {
    const w = byWeek.get(r.w);
    if (!w) continue;
    if (r.k === 'sent') { w.sent = r.n; w.bounced = r.b || 0; } else w.replied = r.n;
  }

  return {
    totals: {
      emailed: t.emailed || 0, replied: t.replied || 0, bounced: t.bounced || 0, followups: t.followups || 0,
      reply_rate: rate(t.replied || 0, t.emailed || 0), bounce_rate: rate(t.bounced || 0, t.emailed || 0),
      days_to_reply: { median: round1(median), average: round1(avg), n: days.length },
    },
    weekly: [...byWeek.values()],
    by_source: bySource.results.map((r) => ({ source: r.source, leads: r.leads, emailed: r.emailed || 0, replied: r.replied || 0, reply_rate: rate(r.replied || 0, r.emailed || 0) })),
    picks: { picks: group((r) => r.pick === 1), others: group((r) => r.pick !== 1) },
    drafts: { tailored: group((r) => r.tailored === 1), template: group((r) => r.tailored !== 1) },
    funnel: { tracked: t.tracked || 0, with_email: t.with_email || 0, reviewed: t.reviewed || 0, emailed: t.emailed || 0, replied: t.replied || 0 },
    since,
  };
}

async function queue(env, url) {
  const s = await loadSettings(env.DB);
  const status = url.searchParams.get('status') === 'approved' ? 'approved' : 'queued';
  const picks = url.searchParams.get('picks') === '1' ? 1 : 0;
  const drafted = url.searchParams.get('drafted') === '1' ? 1 : 0;
  // A tailored draft was written on purpose (picks are often tiny, unfunded startups that score low): show them all.
  const min = drafted ? 0 : Number(url.searchParams.get('min_score') ?? s.min_score) || 0;
  const cond = 'o.status = ?1 AND c.score >= ?2 AND (?3 = 0 OR c.pick = 1) AND (?4 = 0 OR o.drafted_at IS NOT NULL)';
  const rows = (await env.DB.prepare(`${ROW_SELECT} WHERE ${cond} ORDER BY (o.drafted_at IS NOT NULL) DESC, c.score DESC LIMIT 40`).bind(status, min, picks, drafted).all()).results;
  const total = await env.DB.prepare(`SELECT COUNT(*) AS n FROM outreach o JOIN companies c ON c.id = o.company_id WHERE ${cond}`).bind(status, min, picks, drafted).first();
  const items = await withPeople(env, rows.map((r) => shape(r, s, true)), s);
  return { items, total: total?.n || 0, min_score: min, picks: Boolean(picks), drafted: Boolean(drafted) };
}

async function leads(env, url) {
  const s = await loadSettings(env.DB);
  const q = (url.searchParams.get('q') || '').trim();
  const status = url.searchParams.get('status') || '';
  const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
  const where = [];
  const binds = [];
  if (q) { binds.push(`%${q}%`); where.push(`(c.name LIKE ?${binds.length} OR c.one_liner LIKE ?${binds.length} OR c.domain LIKE ?${binds.length})`); }
  if (url.searchParams.get('picks') === '1') where.push('c.pick = 1');
  if (status === 'no_contact') where.push('o.id IS NULL');
  else if (status) { binds.push(status); where.push(`o.status = ?${binds.length}`); }
  const sql = `${ROW_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY c.score DESC LIMIT 50 OFFSET ${offset}`;
  const rows = (await env.DB.prepare(sql).bind(...binds).all()).results;
  return { items: await withPeople(env, rows.map((r) => shape(r, s, true)), s), offset };
}

// ---------------------------------------------------------------- tailored drafts + LinkedIn

// Founders, CEO and CTO of each company who have a LinkedIn profile (up to 3), for copy-and-paste notes.
const PEOPLE_COLS = 'id, company_id, name, first_name, title, email, linkedin, li_note, li_message, li_status, li_updated_at';
const PEOPLE_ORDER = `CASE WHEN lower(title) LIKE '%ceo%' OR lower(title) LIKE '%chief executive%' THEN 0
  WHEN lower(title) LIKE '%founder%' THEN 1 WHEN lower(title) LIKE '%cto%' OR lower(title) LIKE '%chief technology%' THEN 2 ELSE 3 END, id`;

async function peopleFor(env, companyIds) {
  if (!companyIds.length) return new Map();
  const ph = companyIds.map((_, i) => `?${i + 1}`).join(',');
  const rows = (await env.DB.prepare(`SELECT ${PEOPLE_COLS} FROM contacts WHERE company_id IN (${ph}) AND linkedin IS NOT NULL ORDER BY company_id, ${PEOPLE_ORDER}`)
    .bind(...companyIds).all()).results;
  const out = new Map();
  for (const r of rows) {
    const list = out.get(r.company_id) || [];
    if (list.length < 3) list.push(r);
    out.set(r.company_id, list);
  }
  return out;
}

// Attaches founders on LinkedIn. Each gets the tailored note if one was drafted, else the template note.
// Leads with no founder profile get a LinkedIn people-search link and a template note for whoever you find.
async function withPeople(env, items, s) {
  const people = await peopleFor(env, [...new Set(items.map((it) => it.company.id))]);
  for (const it of items) {
    const co = { ...it.company, jobs: JSON.stringify(it.company.jobs || []) };
    it.people = (people.get(it.company.id) || []).map((p) => {
      const auto = renderLinkedIn(s, co, p);
      return { ...p, note: p.li_note || auto.note, message: p.li_message || auto.message, tailored: Boolean(p.li_note) };
    });
    if (!it.people.length) {
      const q = encodeURIComponent(`${it.company.name} founder`);
      it.linkedin_search = {
        url: `https://www.linkedin.com/search/results/people/?keywords=${q}`,
        ...renderLinkedIn(s, co, {}), // we don't know who you'll find, so "Hi there"
      };
    }
  }
  return items;
}

function profileForDrafts(s) {
  return {
    name: s.my_name, role: s.my_role, years_experience: s.years_experience, stack: s.my_stack, highlight: s.my_highlight,
    projects: s.my_projects, resume_link: s.resume_link, github: s.github, linkedin: s.linkedin, portfolio: s.portfolio,
    country: s.my_country,
  };
}

function draftView(r, s, people) {
  const contact = r.contact_id ? { name: r.contact_name, first_name: r.first_name, title: r.contact_title, email: r.email } : null;
  return {
    company_id: r.company_id, name: r.name, website: r.website, domain: r.domain, one_liner: r.one_liner,
    about: r.about, tags: parse(r.tags, []).slice(0, 12), batch: r.batch, team_size: r.team_size, stage: r.stage,
    location: r.location, hq: r.hq, pick: Boolean(r.pick), score: r.score, score_reasons: parse(r.score_reasons, []),
    jobs: parse(r.jobs, []).filter((j) => j.fit !== 'other').slice(0, 5).map((j) => ({ title: j.title, fit: j.fit, salary: j.salary, location: j.location, url: j.url, min_exp: j.minExp ?? null, description: j.desc || null })),
    email: r.outreach_id && contact ? {
      outreach_id: r.outreach_id, status: r.status, to: contact, drafted_at: r.drafted_at, angle: r.draft_angle,
      current: renderEmail(s, r, contact, { subject: r.o_subject, body: r.o_body }),
    } : null,
    linkedin: (people || []).map((p) => ({ contact_id: p.id, name: p.name || p.first_name, title: p.title, profile: p.linkedin, note: p.li_note, message: p.li_message, status: p.li_status })),
  };
}

// Leads that still need a tailored email (queued, not drafted) or LinkedIn notes (profile known, no note yet).
async function draftsTodo(env, url) {
  const s = await loadSettings(env.DB);
  const picks = url.searchParams.get('picks') === '0' ? 0 : 1;
  const limit = Math.max(1, Math.min(25, Number(url.searchParams.get('limit')) || 5));
  const min = Number(url.searchParams.get('min_score') ?? 0) || 0;
  const rows = (await env.DB.prepare(`${ROW_SELECT.replace('c.created_at AS c_created,', 'c.created_at AS c_created, c.about,')}
    WHERE (?1 = 0 OR c.pick = 1 OR o.status = 'approved') AND c.score >= ?2 AND (
      (o.status IN ('queued', 'approved') AND o.drafted_at IS NULL)
      OR (o.id IS NULL OR o.status IN ('queued', 'approved', 'skipped')) AND EXISTS (SELECT 1 FROM contacts x WHERE x.company_id = c.id AND x.linkedin IS NOT NULL AND x.li_note IS NULL AND x.li_status IS NULL)
    )
    ORDER BY (o.status = 'approved' AND o.drafted_at IS NULL) DESC, c.score DESC LIMIT ?3`).bind(picks, min, limit).all()).results;
  const people = await peopleFor(env, rows.map((r) => r.company_id));
  return { profile: profileForDrafts(s), leads: rows.map((r) => draftView(r, s, people.get(r.company_id))) };
}

async function draftLead(env, companyId) {
  const s = await loadSettings(env.DB);
  const r = await env.DB.prepare(`${ROW_SELECT.replace('c.created_at AS c_created,', 'c.created_at AS c_created, c.about,')} WHERE c.id = ?1`).bind(companyId).first();
  if (!r) return { error: 'No company with that id.' };
  const people = await peopleFor(env, [companyId]);
  return { profile: profileForDrafts(s), lead: draftView(r, s, people.get(companyId)) };
}

async function saveDraft(env, companyId, b) {
  const db = env.DB;
  const now = nowIso();
  const out = { email: null, linkedin: [], errors: [] };
  const o = await db.prepare('SELECT id, status FROM outreach WHERE company_id = ?1').bind(companyId).first();
  if (b.email_body || b.email_subject) {
    const subject = String(b.email_subject || '').trim();
    const bodyText = String(b.email_body || '').trim();
    if (!o) out.errors.push('No email contact for this company, so no email draft was saved.');
    else if (!['queued', 'approved', 'skipped', 'failed'].includes(o.status)) out.errors.push(`The email is already ${o.status}; it was not changed.`);
    else if (!subject || !bodyText) out.errors.push('An email draft needs both a subject and a body.');
    else if (bodyText.length > 3000 || subject.length > 150) out.errors.push('Email draft is too long (subject <= 150, body <= 3000 characters).');
    else {
      // Approved before it had a tailored draft: back to Review, so the owner reads the final text before it sends.
      await db.prepare("UPDATE outreach SET subject = ?2, body = ?3, drafted_at = ?4, draft_angle = ?5, updated_at = ?4, status = CASE WHEN status = 'approved' AND drafted_at IS NULL THEN 'queued' ELSE status END WHERE id = ?1")
        .bind(o.id, subject, bodyText, now, b.angle ? String(b.angle).slice(0, 300) : null).run();
      out.email = { outreach_id: o.id, saved: true };
    }
  }
  if (b.followup_body) {
    const text = String(b.followup_body).trim();
    const f = await db.prepare('SELECT id, status, followup_at FROM outreach WHERE company_id = ?1').bind(companyId).first();
    if (!f || f.status !== 'sent' || f.followup_at) out.errors.push('A follow-up can only be saved for an email that was sent and not followed up yet.');
    else if (text.length > 1500) out.errors.push('Follow-up is too long (1500 characters at most).');
    else { await db.prepare('UPDATE outreach SET followup_body = ?2, updated_at = ?3 WHERE id = ?1').bind(f.id, text, now).run(); out.followup = { saved: true }; }
  }
  if (b.reply_draft) {
    const text = String(b.reply_draft).trim();
    const f = await db.prepare('SELECT id, status FROM outreach WHERE company_id = ?1').bind(companyId).first();
    if (!f || f.status !== 'replied') out.errors.push('A reply draft can only be saved for a lead that replied.');
    else if (text.length > 4000) out.errors.push('Reply draft is too long (4000 characters at most).');
    else { await db.prepare('UPDATE outreach SET reply_draft = ?2, reply_drafted_at = ?3, updated_at = ?3 WHERE id = ?1').bind(f.id, text, now).run(); out.reply = { saved: true }; }
  }
  if (b.apply_note) {
    const note = String(b.apply_note).trim();
    const jobUrl = String(b.apply_job_url || '').trim();
    if (!/^https:\/\//.test(jobUrl)) out.errors.push('apply_job_url must be the https link of the posted job.');
    else if (note.length > 2500) out.errors.push('Cover note is too long (2500 characters at most).');
    else { await db.prepare('UPDATE companies SET apply_job_url = ?2, apply_note = ?3, apply_updated_at = ?4 WHERE id = ?1').bind(companyId, jobUrl, note, now).run(); out.apply = { saved: true }; }
  }
  for (const li of Array.isArray(b.linkedin) ? b.linkedin : []) {
    const id = Number(li.contact_id);
    const note = String(li.note || '').trim();
    const message = String(li.message || '').trim();
    const p = await db.prepare('SELECT id FROM contacts WHERE id = ?1 AND company_id = ?2').bind(id, companyId).first();
    if (!p) { out.errors.push(`Contact ${id} is not at this company.`); continue; }
    if (note.length > 200) { out.errors.push(`Note for contact ${id} is ${note.length} characters; LinkedIn allows 200. Shorten it.`); continue; }
    await db.prepare('UPDATE contacts SET li_note = ?2, li_message = ?3, li_updated_at = ?4 WHERE id = ?1')
      .bind(id, note || null, message.slice(0, 1500) || null, now).run();
    out.linkedin.push({ contact_id: id, saved: true });
  }
  return out;
}

// Sent emails whose follow-up is due within a day and has no tailored text yet.
async function followupsTodo(env, url) {
  const s = await loadSettings(env.DB);
  const limit = Math.max(1, Math.min(25, Number(url.searchParams.get('limit')) || 10));
  const due = new Date(Date.now() - Math.max(0, s.followup_days - 1) * 864e5).toISOString();
  const rows = (await env.DB.prepare(`${ROW_SELECT.replace('c.created_at AS c_created,', 'c.created_at AS c_created, c.about,')}
    WHERE o.status = 'sent' AND o.followup_at IS NULL AND o.followup_body IS NULL AND o.sent_at <= ?1
    ORDER BY o.sent_at LIMIT ?2`).bind(due, limit).all()).results;
  return {
    profile: profileForDrafts(s), followup_days: s.followup_days,
    leads: rows.map((r) => ({ ...draftView(r, s, []), sent: { at: r.sent_at, subject: r.o_subject, body: r.o_body } })),
  };
}

// Founders who replied and have no drafted answer for their latest message. Includes the thread text.
async function repliesTodo(env, url) {
  const s = await loadSettings(env.DB);
  if (!gmailConfigured(env)) return { error: 'Gmail is not connected yet.' };
  const limit = Math.max(1, Math.min(8, Number(url.searchParams.get('limit')) || 5));
  const rows = (await env.DB.prepare(`${ROW_SELECT.replace('c.created_at AS c_created,', 'c.created_at AS c_created, c.about,')}
    WHERE o.status = 'replied' AND o.gmail_thread_id IS NOT NULL AND (o.reply_drafted_at IS NULL OR o.reply_drafted_at < o.replied_at)
    ORDER BY o.replied_at DESC LIMIT ?1`).bind(limit).all()).results;
  const token = await getAccessToken(env);
  const leads = [];
  for (const r of rows) {
    const messages = await getThread(env, token, r.gmail_thread_id).catch(() => null);
    if (!messages?.length) continue;
    if (messages.at(-1).mine) continue; // you already answered the latest message
    leads.push({ ...draftView(r, s, []), thread: messages.map((m) => ({ from: m.mine ? 'you' : m.from, date: m.date, text: m.text })) });
  }
  return { profile: profileForDrafts(s), leads };
}

// Posted jobs that fit (open to 1-2 yrs, remote and open to your country) with no cover note yet.
async function applyTodo(env, url) {
  const s = await loadSettings(env.DB);
  const limit = Math.max(1, Math.min(25, Number(url.searchParams.get('limit')) || 10));
  const rows = (await env.DB.prepare(`${ROW_SELECT.replace('c.created_at AS c_created,', 'c.created_at AS c_created, c.about,')}
    WHERE c.apply_note IS NULL AND c.apply_status IS NULL AND c.jobs LIKE '%"url"%'
      AND (c.jobs LIKE '%"fit":"good"%' OR c.jobs LIKE '%"fit":"ok"%')
      AND (o.id IS NULL OR o.status NOT IN ('replied', 'bounced', 'suppressed'))
    ORDER BY c.pick DESC, c.score DESC LIMIT ?1`).bind(limit * 3).all()).results;
  const leads = [];
  for (const r of rows) {
    const v = draftView(r, s, []);
    v.jobs = v.jobs.filter((j) => j.url && /^https:/.test(j.url) && ['good', 'ok'].includes(j.fit) && !/news\.ycombinator\.com/.test(j.url));
    if (v.jobs.length) leads.push(v);
    if (leads.length >= limit) break;
  }
  return { profile: profileForDrafts(s), leads };
}

// The app's "Apply directly" list: a cover note is ready, you haven't applied or skipped yet.
async function applyList(env) {
  const s = await loadSettings(env.DB);
  const rows = (await env.DB.prepare(`${ROW_SELECT} WHERE c.apply_note IS NOT NULL ORDER BY c.apply_status IS NOT NULL, c.pick DESC, c.score DESC LIMIT 100`).all()).results;
  const today = new Date().toISOString().slice(0, 10);
  const done = await env.DB.prepare("SELECT COUNT(*) AS n FROM companies WHERE apply_status = 'applied' AND apply_updated_at >= ?1").bind(today).first();
  return { items: rows.map((r) => shape(r, s, false)), applied_today: done?.n || 0 };
}

async function applyStatus(env, id, b) {
  const status = ['applied', 'skipped'].includes(b.status) ? b.status : null;
  await env.DB.prepare('UPDATE companies SET apply_status = ?2, apply_updated_at = ?3 WHERE id = ?1').bind(id, status, nowIso()).run();
  return { ok: true, status };
}

async function linkedinStatus(env, id, b) {
  const status = ['requested', 'connected', 'messaged'].includes(b.status) ? b.status : null;
  await env.DB.prepare('UPDATE contacts SET li_status = ?2, li_updated_at = ?3 WHERE id = ?1').bind(id, status, nowIso()).run();
  return { ok: true, status };
}

// ---------------------------------------------------------------- Gmail conversations in the app

// A device's push subscription (endpoint + keys from PushManager.subscribe). Only push services' https endpoints.
async function pushSubscribe(env, req, b) {
  const endpoint = String(b.endpoint || '');
  const p256dh = String(b.keys?.p256dh || '');
  const auth = String(b.keys?.auth || '');
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?\//i.test(endpoint) || endpoint.length > 1000 || !p256dh || !auth) return { error: 'That subscription is not valid.' };
  await env.DB.prepare(`INSERT INTO push_subscriptions (endpoint, p256dh, auth, user_agent, created_at, failures) VALUES (?1, ?2, ?3, ?4, ?5, 0)
    ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, failures = 0`)
    .bind(endpoint, p256dh, auth, (req.headers.get('User-Agent') || '').slice(0, 200), nowIso()).run();
  return { ok: true };
}

async function readThread(env, outreachId) {
  if (!gmailConfigured(env)) return { error: 'Gmail is not connected yet.' };
  const r = await env.DB.prepare(`${ROW_SELECT} WHERE o.id = ?1`).bind(outreachId).first();
  if (!r) return { error: 'That conversation no longer exists.' };
  if (!r.gmail_thread_id) return { error: 'Nothing was sent to this company yet.' };
  const token = await getAccessToken(env);
  const messages = await getThread(env, token, r.gmail_thread_id);
  if (!messages) return { error: 'This thread was deleted in Gmail.' };
  await env.DB.prepare('UPDATE outreach SET reply_seen_at = ?2 WHERE id = ?1').bind(outreachId, nowIso()).run();
  // Seeing the thread also refreshes its state (a reply that arrived since the last check).
  const waiting = ['sent', 'followed_up'].includes(r.status);
  const t = waiting ? await inspectThread(env, token, r.gmail_thread_id).catch(() => null) : null;
  if (t) await applyThreadState(env, r, t);
  return { outreach_id: r.outreach_id, company: r.name, to: r.email, first_name: r.first_name, status: t?.state === 'replied' ? 'replied' : r.status, messages, reply_draft: r.reply_draft || null };
}

async function replyThread(env, outreachId, b) {
  if (!gmailConfigured(env)) return { error: 'Gmail is not connected yet.' };
  const text = String(b.body || '').trim();
  if (!text) return { error: 'Write a reply first.' };
  if (text.length > 10000) return { error: 'That reply is too long (10,000 characters at most).' };
  const r = await env.DB.prepare(`${ROW_SELECT} WHERE o.id = ?1`).bind(outreachId).first();
  if (!r || !r.gmail_thread_id) return { error: 'Nothing was sent to this company yet.' };
  const bounced = await env.DB.prepare("SELECT reason FROM suppression WHERE value = ?1 AND reason LIKE '%bounce%'").bind(String(r.email).toLowerCase()).first();
  if (bounced) return { error: `${r.email} bounced earlier, so a reply would bounce too.` };
  const token = await getAccessToken(env);
  const messages = await getThread(env, token, r.gmail_thread_id);
  const last = (messages || []).filter((m) => m.message_id).at(-1);
  const theirs = (messages || []).filter((m) => !m.mine).at(-1);
  const subject0 = last?.subject || r.o_subject || 'Hello';
  const subject = /^re:/i.test(subject0) ? subject0 : `Re: ${subject0}`;
  // Reply to whoever wrote last from their side (a founder may answer from another address).
  const fromAddr = theirs?.from?.match(/<([^>]+)>/)?.[1] || theirs?.from || r.email;
  const sent = await sendMail(env, token, { to: fromAddr, subject, body: text, threadId: r.gmail_thread_id, inReplyTo: last?.message_id || r.gmail_message_id });
  await env.DB.prepare('UPDATE outreach SET reply_draft = NULL, updated_at = ?2 WHERE id = ?1').bind(outreachId, nowIso()).run();
  return { ok: true, id: sent.id, to: fromAddr };
}

async function replies(env) {
  const s = await loadSettings(env.DB);
  const rows = (await env.DB.prepare(`${ROW_SELECT} WHERE o.status IN ('replied','bounced','sent','followed_up','approved','failed') ORDER BY (o.status = 'replied') DESC, COALESCE(o.replied_at, o.sent_at, o.updated_at) DESC LIMIT 300`).all()).results;
  return {
    items: rows.map((r) => {
      const it = shape(r, s, true);
      if (r.status === 'approved') {
        // Scheduled: when the send cron will first be allowed to send it (the daily cap can push it later).
        it.outreach.waits_for_draft = Boolean(s.send_only_drafted && !r.drafted_at);
        it.outreach.send_at = it.outreach.waits_for_draft ? null
          : nextOpen(s, s.per_recipient_time ? recipientTz(s, r) : s.timezone);
        it.outreach.recipient_tz = s.per_recipient_time ? recipientTz(s, r) : s.timezone;
      }
      return it;
    }),
  };
}

// ---------------------------------------------------------------- app writes

async function outreachAction(env, id, b) {
  const db = env.DB;
  const now = nowIso();
  const row = await db.prepare('SELECT o.*, p.email FROM outreach o JOIN contacts p ON p.id = o.contact_id WHERE o.id = ?1').bind(id).first();
  if (!row) return { error: 'That lead no longer exists.' };
  const editable = ['queued', 'approved', 'skipped', 'failed'].includes(row.status);
  switch (b.action) {
    case 'approve':
      if (!editable) return { error: 'This email was already sent.' };
      await db.prepare("UPDATE outreach SET status = 'approved', error = NULL, updated_at = ?2 WHERE id = ?1").bind(id, now).run();
      break;
    case 'skip':
      if (!editable) return { error: 'This email was already sent.' };
      await db.prepare("UPDATE outreach SET status = 'skipped', updated_at = ?2 WHERE id = ?1").bind(id, now).run();
      break;
    case 'requeue':
      if (!editable && row.status !== 'suppressed') return { error: 'This email was already sent.' };
      await db.prepare("UPDATE outreach SET status = 'queued', error = NULL, updated_at = ?2 WHERE id = ?1").bind(id, now).run();
      break;
    case 'save':
      if (!editable) return { error: 'This email was already sent.' };
      await db.prepare('UPDATE outreach SET subject = ?2, body = ?3, updated_at = ?4 WHERE id = ?1')
        .bind(id, b.subject ? String(b.subject) : null, b.body ? String(b.body) : null, now).run();
      break;
    case 'reset_text':
      await db.prepare('UPDATE outreach SET subject = NULL, body = NULL, drafted_at = NULL, draft_angle = NULL, updated_at = ?2 WHERE id = ?1').bind(id, now).run();
      break;
    case 'block':
      await suppress(env, row.email, 'blocked by you');
      if (editable) await db.prepare("UPDATE outreach SET status = 'suppressed', updated_at = ?2 WHERE id = ?1").bind(id, now).run();
      break;
    case 'mark_replied':
      await db.prepare("UPDATE outreach SET status = 'replied', replied_at = ?2, updated_at = ?2 WHERE id = ?1").bind(id, now).run();
      break;
    default:
      return { error: 'Unknown action' };
  }
  return { ok: true };
}

async function approveAll(env, b) {
  const min = Number(b.min_score) || 0;
  const picks = b.picks ? 1 : 0;
  const r = await env.DB.prepare("UPDATE outreach SET status = 'approved', updated_at = ?2 WHERE status = 'queued' AND company_id IN (SELECT id FROM companies WHERE score >= ?1 AND (?3 = 0 OR pick = 1))")
    .bind(min, nowIso(), picks).run();
  return { approved: r.meta?.changes || 0 };
}

async function triggerFetch(env) {
  if (!env.GH_TOKEN || !env.GH_REPO) return { error: 'Add the GH_TOKEN and GH_REPO secrets to start lead fetching from the app.' };
  const res = await fetch(`https://api.github.com/repos/${env.GH_REPO}/actions/workflows/fetch.yml/dispatches`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'ceo-outreach' },
    body: JSON.stringify({ ref: 'main' }),
  });
  if (res.status !== 204) return { error: `GitHub refused the request (${res.status}). Check GH_TOKEN and GH_REPO.` };
  return { ok: true };
}

async function testEmail(env) {
  if (!gmailConfigured(env)) return { error: 'Gmail is not connected yet.' };
  const s = await loadSettings(env.DB);
  const r = await env.DB.prepare(`${ROW_SELECT} WHERE o.status IN ('queued','approved') ORDER BY c.score DESC LIMIT 1`).first();
  const company = r || { name: 'Acme AI', one_liner: 'AI agents that file insurance claims', jobs: '[]' };
  const contact = r ? { first_name: r.first_name } : { first_name: 'Alex' };
  const mail = renderEmail(s, company, contact, r ? { subject: r.o_subject, body: r.o_body } : {});
  const token = await getAccessToken(env);
  await sendMail(env, token, { to: env.FROM_EMAIL, subject: `[Test] ${mail.subject}`, body: mail.body });
  return { ok: true, to: env.FROM_EMAIL, company: company.name };
}

// ---------------------------------------------------------------- cron: send

// The founder's time zone: company head office, else its location text, else the sending time zone.
function recipientTz(s, r) {
  return tzForPlace(r.hq) || tzForPlace(r.location) || s.timezone;
}

async function sendTick(env, { manual }) {
  const db = env.DB;
  const s = await loadSettings(db);
  const stats = { sent: 0, followups: 0, failed: 0, skipped: 0 };
  if (!gmailConfigured(env)) return { ...stats, note: 'Gmail is not connected.' };
  const missing = missingProfile(s);
  if (missing.length) return { ...stats, note: `Add ${missing.join(', ')} in Setup before sending.` };
  if (s.paused && !manual) return { ...stats, note: 'Paused' };
  const win = windowState(s);
  const perRecipient = Boolean(s.per_recipient_time);
  if (!manual && !perRecipient && !win.inWindow) return { ...stats, note: 'Outside sending window' };
  // Per recipient: only send when it's inside the window on the founder's own clock.
  const open = (r) => manual || !perRecipient || windowState(s, new Date(), recipientTz(s, r)).inWindow;

  const dayStart = startOfDayUtc(new Date(), s.timezone).toISOString();
  const today = await db.prepare('SELECT (SELECT COUNT(*) FROM outreach WHERE sent_at >= ?1) + (SELECT COUNT(*) FROM outreach WHERE followup_at >= ?1) AS n').bind(dayStart).first();
  const remaining = s.daily_cap - (today?.n || 0);
  if (remaining <= 0) return { ...stats, note: 'Daily limit reached' };

  // Spread the day's emails evenly over the remaining 15-minute slots. Per recipient there is no single window
  // to spread over, so send at most 2 per tick: each founder's morning still fills up first.
  const slots = Math.max(1, Math.floor(win.minutesLeft / 15));
  let budget = manual ? 1 : perRecipient ? Math.min(2, remaining) : Math.min(3, remaining, Math.ceil(remaining / slots));

  const block = await blockList(env, s);
  const token = await getAccessToken(env);
  const now = () => nowIso();

  // 1) Follow-ups that are due (one per lead, ever).
  if (s.followup_enabled && budget > 0) {
    const due = new Date(Date.now() - s.followup_days * 864e5).toISOString();
    const rows = (await db.prepare(`${ROW_SELECT} WHERE o.status = 'sent' AND o.followup_at IS NULL AND o.sent_at <= ?1 AND o.gmail_thread_id IS NOT NULL ORDER BY o.sent_at LIMIT ?2`).bind(due, budget + 50).all()).results;
    for (const r of rows) {
      if (budget <= 0) break;
      if (!open(r)) continue;
      const thread = await inspectThread(env, token, r.gmail_thread_id);
      if (thread.state === 'replied' || thread.state === 'bounced') {
        await applyThreadState(env, r, thread);
        continue;
      }
      if (block.blocked(r.email, r.name)) { stats.skipped++; continue; }
      // Wait up to 2 extra days for a tailored follow-up, then fall back to the template.
      const graceOver = Date.parse(r.sent_at) <= Date.now() - (s.followup_days + 2) * 864e5;
      if (!r.followup_body && s.send_only_drafted && !graceOver) continue;
      const body = r.followup_body || renderFollowup(s, r, { first_name: r.first_name });
      const subject = /^re:/i.test(r.o_subject || '') ? r.o_subject : `Re: ${r.o_subject || renderEmail(s, r, r).subject}`;
      try {
        await sendMail(env, token, { to: r.email, subject, body, threadId: r.gmail_thread_id, inReplyTo: r.gmail_message_id });
        await db.prepare("UPDATE outreach SET status = 'followed_up', followup_at = ?2, updated_at = ?2 WHERE id = ?1").bind(r.outreach_id, now()).run();
        stats.followups++;
        budget--;
      } catch (e) {
        await db.prepare('UPDATE outreach SET error = ?2, updated_at = ?3 WHERE id = ?1').bind(r.outreach_id, e.message, now()).run();
        stats.failed++;
      }
    }
  }

  // 2) New emails: ones you approved first, then (if auto-send is on) the best queued leads.
  if (budget > 0) {
    const rows = (await db.prepare(`${ROW_SELECT}
      WHERE (o.status = 'approved' OR ((?1 = 1 OR (?6 = 1 AND o.drafted_at IS NOT NULL)) AND o.status = 'queued' AND c.score >= ?2)) AND p.email_confidence >= ?3
        AND (?5 = 0 OR o.drafted_at IS NOT NULL)
      ORDER BY (o.status = 'approved') DESC, c.score DESC LIMIT ?4`)
      .bind(s.auto_send ? 1 : 0, s.min_score, s.min_email_confidence, budget + 100, s.send_only_drafted ? 1 : 0, s.auto_approve_tailored ? 1 : 0).all()).results;
    for (const r of rows) {
      if (budget <= 0) break;
      if (!open(r)) continue;
      if (block.blocked(r.email, r.name)) {
        await db.prepare("UPDATE outreach SET status = 'suppressed', updated_at = ?2 WHERE id = ?1").bind(r.outreach_id, now()).run();
        stats.skipped++;
        continue;
      }
      const mail = renderEmail(s, r, { first_name: r.first_name }, { subject: r.o_subject, body: r.o_body });
      try {
        const sent = await sendMail(env, token, { to: r.email, subject: mail.subject, body: mail.body });
        await db.prepare("UPDATE outreach SET status = 'sent', sent_at = ?2, gmail_thread_id = ?3, gmail_message_id = ?4, subject = ?5, body = ?6, error = NULL, updated_at = ?2 WHERE id = ?1")
          .bind(r.outreach_id, now(), sent.threadId, sent.messageIdHeader, mail.subject, mail.body).run();
        stats.sent++;
        budget--;
      } catch (e) {
        await db.prepare("UPDATE outreach SET status = 'failed', error = ?2, updated_at = ?3 WHERE id = ?1").bind(r.outreach_id, e.message, now()).run();
        stats.failed++;
        await notifyProblem(env, s, `send:${r.outreach_id}`, `Couldn't send to ${r.name}`, e.message.slice(0, 160), '/#leads');
        if (/sign-in failed|401|403/.test(e.message)) break;
      }
    }
  }

  if (stats.sent || stats.followups || stats.failed) await logRun(env, 'send', stats);
  return stats;
}

// ---------------------------------------------------------------- cron: replies & bounces

async function applyThreadState(env, r, t) {
  const now = nowIso();
  // Push only on the change (sent -> replied / bounced), never on a re-check.
  if ((t.state === 'replied' && r.status !== 'replied') || (t.state === 'bounced' && r.status !== 'bounced')) {
    const s = await loadSettings(env.DB);
    if (t.state === 'replied') await notifyReply(env, s, { ...r, status: 'replied' }, t.snippet).catch(() => {});
    else await notifyProblem(env, s, `bounce:${r.outreach_id}`, `Email to ${r.name} bounced`, `${r.email} doesn't exist. It's blocked now; try another founder there on LinkedIn.`, '/#replies').catch(() => {});
  }
  if (t.state === 'replied') {
    await env.DB.prepare("UPDATE outreach SET status = 'replied', replied_at = ?2, reply_snippet = ?3, checked_at = ?2, updated_at = ?2 WHERE id = ?1")
      .bind(r.outreach_id, t.at || now, (t.snippet || '').slice(0, 400)).run();
    if (t.optOut) await suppress(env, r.email, 'asked not to be contacted');
  } else if (t.state === 'bounced') {
    await env.DB.prepare("UPDATE outreach SET status = 'bounced', reply_snippet = ?2, checked_at = ?3, updated_at = ?3 WHERE id = ?1")
      .bind(r.outreach_id, (t.snippet || '').slice(0, 400), now).run();
    await suppress(env, r.email, 'bounced');
  } else {
    await env.DB.prepare('UPDATE outreach SET checked_at = ?2 WHERE id = ?1').bind(r.outreach_id, now).run();
  }
}

async function repliesTick(env) {
  if (!gmailConfigured(env)) return { checked: 0, note: 'Gmail is not connected.' };
  const db = env.DB;
  const token = await getAccessToken(env);
  const stats = { checked: 0, replied: 0, bounced: 0 };
  // Free Workers allow 50 outbound requests per run, so check the 35 least recently checked threads.
  const rows = (await db.prepare(`${ROW_SELECT} WHERE o.status IN ('sent','followed_up') AND o.gmail_thread_id IS NOT NULL ORDER BY o.checked_at IS NOT NULL, o.checked_at LIMIT 35`).all()).results;
  for (const r of rows) {
    const t = await inspectThread(env, token, r.gmail_thread_id);
    await applyThreadState(env, r, t);
    stats.checked++;
    if (t.state === 'replied') stats.replied++;
    if (t.state === 'bounced') stats.bounced++;
  }
  // Bounces that arrived as separate messages.
  try {
    const snippets = await recentBounceSnippets(token, 8);
    for (const sn of snippets) {
      for (const email of sn.toLowerCase().match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g) || []) {
        const r = await db.prepare(`${ROW_SELECT} WHERE p.email = ?1 AND o.status IN ('sent','followed_up')`).bind(email).first();
        if (r) { await applyThreadState(env, r, { state: 'bounced', snippet: sn }); stats.bounced++; }
      }
    }
  } catch { /* not critical */ }
  if (stats.replied || stats.bounced) await logRun(env, 'replies', stats);
  return stats;
}
