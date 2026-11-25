// What sends a push, and when. Each notification has a dedupe key in notify_log, so a cron that runs every
// 15 minutes never sends the same thing twice. No quiet hours (the owner's choice); iPhone Focus still applies.
//
//   reply    a founder replied                      (instant, from the replies check)
//   dm       8 AM Tue-Thu in a pick's HQ time zone  (once per time zone per day)
//   daily    after each lead search                 (from /api/ingest/run)
//   problem  Gmail sign-in, failed send, bounce, no lead search for 30h
//   nudge    strong picks waiting N days            (once a day, 10 AM in the owner's time zone)
//   setup    steps still missing                    (every 3 days, 11 AM the owner's time, stops when done)
import { pushAll, pushConfigured } from './push.js';
import { tzForPlace } from '../../public/tz.js';
import { gmailConfigured } from './gmail.js';
import { missingProfile } from './settings.js';

export async function unreadReplies(db) {
  const r = await db.prepare("SELECT COUNT(*) AS n FROM outreach WHERE status = 'replied' AND (reply_seen_at IS NULL OR reply_seen_at < replied_at)").first();
  return r?.n || 0;
}

// Sends once per key. Returns true when it went out (or would have, with no devices yet).
async function once(env, key, payload, opts) {
  if (!pushConfigured(env)) return false;
  const fresh = await env.DB.prepare('INSERT OR IGNORE INTO notify_log (key, sent_at) VALUES (?1, ?2)').bind(key, new Date().toISOString()).run();
  if (!fresh.meta?.changes) return false;
  await pushAll(env, { ...payload, badge: await unreadReplies(env.DB) }, opts);
  return true;
}

const local = (tz, d = new Date()) => {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  const g = (t) => f.find((x) => x.type === t)?.value;
  return { day: g('weekday'), hour: Number(g('hour')), minute: Number(g('minute')), date: `${g('year')}-${g('month')}-${g('day')}` };
};
const city = (tz) => tz.split('/').pop().replace(/_/g, ' ');
const listNames = (names) => names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;

export async function notifyReply(env, s, r, snippet) {
  if (!s.notify_replies) return;
  const who = r.first_name || r.contact_name || 'A founder';
  await once(env, `reply:${r.outreach_id}:${(snippet || '').slice(0, 40)}`, {
    title: `${who} from ${r.name} replied`,
    body: (snippet || 'Open the conversation to read it.').slice(0, 160),
    url: `/#replies/${r.outreach_id}`, tag: `reply-${r.outreach_id}`,
  }, { urgency: 'high' });
}

export async function notifyProblem(env, s, key, title, body, url = '/#today') {
  if (!s.notify_problems) return;
  await once(env, `problem:${key}`, { title, body, url, tag: `problem-${key}`.slice(0, 32) }, { urgency: 'high' });
}

export async function notifyDaily(env, s, stats) {
  if (!s.notify_daily || !stats || stats.error) return;
  const day = new Date().toISOString().slice(0, 10);
  const parts = [`${stats.queued ?? 0} with email ready to review`];
  if (stats.picks) parts.push(`${stats.picks} picks`);
  await once(env, `daily:${day}:${stats.pushed ?? 0}`, {
    title: `Lead search done: ${stats.pushed ?? 0} startups`,
    body: `${parts.join(', ')}.`,
    url: '/#review', tag: 'daily',
  });
}

// Runs from the 15-minute cron.
export async function notifyTick(env, s) {
  if (!pushConfigured(env)) return;
  const db = env.DB;

  // Best time to DM: 8:00-8:59 AM on Tue-Thu in a pick's head-office time zone, for picks with founders on
  // LinkedIn whose note hasn't been sent yet.
  if (s.notify_dm) {
    const rows = (await db.prepare(`SELECT c.name, c.hq FROM companies c WHERE c.pick = 1 AND c.hq IS NOT NULL
      AND EXISTS (SELECT 1 FROM contacts p WHERE p.company_id = c.id AND p.linkedin IS NOT NULL AND p.li_status IS NULL)
      ORDER BY c.score DESC LIMIT 200`).all()).results;
    const byTz = new Map();
    for (const r of rows) {
      const tz = tzForPlace(r.hq);
      if (tz) byTz.set(tz, [...(byTz.get(tz) || []), r.name]);
    }
    for (const [tz, names] of byTz) {
      const t = local(tz);
      if (!['Tue', 'Wed', 'Thu'].includes(t.day) || t.hour !== 8) continue;
      await once(env, `dm:${tz}:${t.date}`, {
        title: `It's 8 AM in ${city(tz)}`,
        body: `${names.length} ${names.length === 1 ? 'pick has' : 'picks have'} LinkedIn notes ready: ${listNames(names)}. Best time to send.`,
        url: '/#leads/picks', tag: `dm-${city(tz)}`,
      });
    }
  }

  const mine = local(s.my_timezone || 'Asia/Kolkata');

  // Strong picks left waiting: once a day at 10 AM in the owner's time zone.
  if (s.notify_nudge && mine.hour === 10) {
    const cutoff = new Date(Date.now() - (Number(s.nudge_days) || 2) * 864e5).toISOString();
    const rows = (await db.prepare(`SELECT c.name, c.score, c.salary_max, o.created_at FROM companies c JOIN outreach o ON o.company_id = c.id
      WHERE c.pick = 1 AND c.score >= ?1 AND o.status = 'queued' AND o.created_at <= ?2 ORDER BY c.score DESC LIMIT 5`)
      .bind(Number(s.nudge_min_score) || 70, cutoff).all()).results;
    if (rows.length) {
      const top = rows[0];
      const days = Math.max(1, Math.floor((Date.now() - Date.parse(top.created_at)) / 864e5));
      const pay = top.salary_max ? `, up to $${Math.round(top.salary_max / 1000)}k` : '';
      await once(env, `nudge:${mine.date}`, rows.length === 1
        ? { title: `${top.name} is still waiting`, body: `${Math.round(top.score)} match${pay}. It has waited ${days} days. Approve the email or send the LinkedIn note.`, url: '/#review', tag: 'nudge' }
        : { title: `${rows.length} strong picks are waiting`, body: `${listNames(rows.map((r) => r.name))} have waited ${Number(s.nudge_days) || 2}+ days. ${top.name} is the best match (${Math.round(top.score)}${pay}).`, url: '/#review', tag: 'nudge' });
    }
  }

  // Setup steps still missing: one reminder every 3 days at 11 AM, until everything is done.
  const dayIndex = Math.floor(Date.parse(`${mine.date}T00:00:00Z`) / 864e5);
  if (s.notify_setup && mine.hour === 11 && dayIndex % 3 === 0) {
    const todo = [];
    if (!gmailConfigured(env)) todo.push('connect Gmail in Setup (one tap; sending and the Inbox are off until then)');
    const ran = await db.prepare("SELECT COUNT(*) AS n FROM runs WHERE kind = 'fetch' AND started_at >= ?1").bind(new Date(Date.now() - 2 * 864e5).toISOString()).first();
    if (!ran?.n) todo.push('turn on the daily lead search (GitHub Actions secrets)');
    const missing = missingProfile(s);
    if (missing.length) todo.push(`add ${missing.join(', ')} in Setup`);
    if (!(s.my_projects || []).length) todo.push('list your projects so drafts can mention them');
    if (todo.length) {
      await once(env, `setup:${mine.date}`, {
        title: todo.length === 1 ? 'One step left to finish Cold Start' : `${todo.length} steps left to finish Cold Start`,
        body: `${todo[0][0].toUpperCase()}${todo.slice(0, 3).join('; ').slice(1)}.`,
        url: '/#setup', tag: 'setup',
      });
    }
  }

  // No lead search for 30 hours (the GitHub workflow failed or its secrets are missing).
  const last = await db.prepare("SELECT started_at FROM runs WHERE kind = 'fetch' ORDER BY id DESC LIMIT 1").first();
  const since = last ? Date.now() - Date.parse(last.started_at) : null;
  if (since !== null && since > 30 * 36e5) {
    await notifyProblem(env, s, `fetch-stale:${mine.date}`, 'The daily lead search did not run',
      `The last one was ${Math.round(since / 36e5)} hours ago. Check the Find leads workflow on GitHub.`, '/#today');
  }
}
