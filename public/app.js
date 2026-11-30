import { tzForPlace } from './tz.js';
// Cold Start PWA. No framework: a tiny element builder, hash routing, and fetch calls to /api.

const TOKEN_KEY = 'coldstart.token';
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

const state = { token: store.get(TOKEN_KEY), authed: false, me: null, summary: null, settings: null, leadsFilter: '', leadsQuery: '', minScore: null, picks: store.get('picks') === '1' };
const view = document.getElementById('view');

// ---------- element builder ----------
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
// replaceChildren turns null/false into the text "null"/"false", so drop empty slots first.
const mount = (...nodes) => { view.replaceChildren(...nodes.filter((n) => n !== null && n !== undefined && n !== false)); };

// ---------- api ----------
async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      // Signed in with Google: the session cookie goes along by itself. An access key goes as a Bearer token.
      headers: { ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      credentials: 'same-origin',
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("You're offline. Check your connection and pull to refresh.");
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    store.del(TOKEN_KEY); state.token = null; state.authed = false;
    renderLogin(path === '/api/me' ? null : data.error);
    throw new Error(data.error || 'Signed out');
  }
  if (!res.ok || data.error) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

let toastTimer;
function toast(msg, error = false) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = error ? 'error' : '';
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, error ? 5000 : 2600);
}
async function act(btn, fn, okMsg) {
  if (btn) btn.disabled = true;
  try { const r = await fn(); if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg); return r; }
  catch (e) { toast(e.message, true); return null; }
  finally { if (btn) btn.disabled = false; }
}

// ---------- formatting ----------
const money = (n) => (n ? `$${Math.round(n / 1000)}k` : '');
const pay = (c) => (c.salary_max ? (c.salary_min && c.salary_min !== c.salary_max ? `${money(c.salary_min)}–${money(c.salary_max)}` : `up to ${money(c.salary_max)}`) : null);
function ago(iso) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}
const STATUS = {
  queued: ['Needs review', 'warn'], approved: ['Approved', 'accent'], skipped: ['Skipped', ''], sent: ['Sent', 'accent'],
  followed_up: ['Followed up', 'accent'], replied: ['Replied', 'good'], bounced: ['Bounced', 'bad'], failed: ['Failed', 'bad'],
  suppressed: ['Blocked', 'bad'],
};
const statusPill = (s) => { const [label, cls] = STATUS[s] || ['No email found', '']; return h('span', { class: `pill ${cls}` }, label); };
const EMAIL_SRC = { posted: ['From their job post', 'good'], apollo: ['Apollo', 'good'], hunter: ['Hunter', 'accent'], pattern: ['Guessed', 'warn'] };

function postmark(score, small) {
  const cls = score >= 70 ? '' : score >= 50 ? 'mid' : 'low';
  return h('div', { class: `postmark ${cls} ${small ? 'sm' : ''}`, style: `--s:${Math.max(0, Math.min(100, Math.round(score)))}`, title: `Match score ${score} of 100` }, h('b', {}, Math.round(score)), h('small', {}, 'match'));
}

// ---------- lead card (used by Review and the detail sheet) ----------
function leadCard(item, { onDone, inSheet } = {}) {
  const { company: c, contact: p, outreach: o, preview } = item;
  const card = h('article', { class: 'lead' });
  const firstLetter = (p?.first_name || p?.email || '?')[0].toUpperCase();

  const pf = c.prefs || {};
  const chips = h('div', { class: 'chips' },
    c.pick && h('span', { class: 'chip pick' }, 'My pick'),
    o?.drafted_at && h('span', { class: 'chip pick' }, '✎ Tailored'),
    pf.india && h('span', { class: 'chip good' }, 'Open to India'),
    pf.short_process && h('span', { class: 'chip good' }, `Short hiring: ${pf.short_process}`),
    pf.long_process && h('span', { class: 'chip bad' }, `Long interviews: ${pf.long_process}`),
    pf.big && h('span', { class: 'chip bad' }, `Big company: ${pf.big}`),
    c.team_size ? h('span', { class: 'chip' }, h('b', {}, c.team_size), ' people') : h('span', { class: 'chip' }, 'Team size unknown'),
    pay(c) && h('span', { class: 'chip pay' }, pay(c)),
    c.batch && h('span', { class: 'chip' }, `YC ${c.batch}`),
    c.location && h('span', { class: 'chip' }, c.location.length > 34 ? c.location.slice(0, 32) + '…' : c.location),
  );

  const reasons = h('ul', { class: 'why' }, (c.score_reasons || []).map((r) => h('li', { class: /only senior|unknown|not stated|long interview/.test(r) ? 'neg' : '' }, r)));

  const roles = (c.jobs || []).filter((j) => j.fit !== 'other').slice(0, 4);
  const rolesEl = roles.length ? h('div', { class: 'stack', style: 'gap:8px' },
    h('div', { class: 'eyebrow' }, 'Open roles'),
    h('div', { class: 'roles' }, roles.map((j) => h('a', { class: 'role', href: j.url || '#', target: '_blank', rel: 'noopener' },
      h('span', { class: 'rt' }, j.title),
      j.fit === 'good' ? h('span', { class: 'pill good' }, 'Fits you') : j.fit === 'ok' ? h('span', { class: 'pill plain' }, 'Maybe') : h('span', { class: 'pill bad' }, /intern/i.test(j.title) ? 'Intern' : 'Too senior'),
      (j.salary || j.minExp || j.location) && h('span', { class: 'rm' }, [j.salary, j.minExp, j.location].filter(Boolean).join(' · ')),
    )))) : null;

  const contactEl = p ? h('div', { class: 'contact' },
    h('div', { class: 'avatar', 'aria-hidden': 'true' }, firstLetter),
    h('div', { class: 'who' },
      h('div', {}, h('b', {}, p.name || p.first_name || 'Hiring contact'), p.title ? h('span', { class: 'muted' }, ` · ${p.title}`) : null),
      h('div', { class: 'email' }, p.email),
      h('div', { class: 'row', style: 'margin-top:4px' },
        h('span', { class: `pill ${(EMAIL_SRC[p.email_source] || ['', ''])[1]}` }, `${(EMAIL_SRC[p.email_source] || [p.email_source])[0]} · ${p.email_confidence}%`),
        p.linkedin && h('a', { href: p.linkedin, target: '_blank', rel: 'noopener', class: 'small' }, 'LinkedIn')),
    )) : h('p', { class: 'muted small' }, 'No founder email found yet. The next lead search will try again.');

  // Email preview / editor
  let letterEl = null;
  if (preview) {
    const editable = o && ['queued', 'approved', 'skipped', 'failed'].includes(o.status);
    const subj = h('input', { type: 'text', id: `subj-${o?.id}`, value: preview.subject, 'aria-label': 'Subject' });
    const body = h('textarea', { class: 'tall', id: `body-${o?.id}`, 'aria-label': 'Email text' });
    body.value = preview.body;
    letterEl = h('details', { class: 'letter' },
      h('summary', {}, h('span', { class: 's' }, preview.subject)),
      h('div', { class: 'body' },
        editable
          ? [subj, body, h('div', { class: 'row' },
              h('button', { class: 'btn primary', onclick: (e) => act(e.currentTarget, () => api(`/api/outreach/${o.id}`, { method: 'POST', body: { action: 'save', subject: subj.value, body: body.value } }), 'Saved this email') }, 'Save this email'),
              o.custom && h('button', { class: 'btn ghost', onclick: (e) => act(e.currentTarget, async () => { await api(`/api/outreach/${o.id}`, { method: 'POST', body: { action: 'reset_text' } }); onDone?.('reload'); }, 'Back to your template') }, 'Use template'))]
          : h('pre', {}, preview.body)));
  }

  const links = h('div', { class: 'row small' },
    c.website && h('a', { class: 'site', href: c.website, target: '_blank', rel: 'noopener' }, c.domain || 'Website'),
    (c.source_urls || []).slice(0, 2).map((u) => h('a', { href: u, target: '_blank', rel: 'noopener' }, sourceLabel(u))));

  card.append(
    h('div', { class: 'lead-head' },
      logoTile(c.name),
      h('div', { style: 'min-width:0' },
        o ? statusPill(o.status) : null,
        h('h2', { style: 'margin-top:8px' }, c.name),
        c.one_liner && h('p', { class: 'one' }, c.one_liner)),
      postmark(c.score)),
    chips, reasons,
    o?.draft_angle && h('p', { class: 'angle small' }, h('b', {}, 'Angle: '), o.draft_angle),
    rolesEl, contactEl, letterEl, linkedinEl(item.people || [], item.linkedin_search, c), links,
  );

  // Actions depend on status
  if (o) {
    const post = (action, msg) => async (e) => {
      const r = await act(e.currentTarget, () => api(`/api/outreach/${o.id}`, { method: 'POST', body: { action } }), msg);
      if (r) onDone?.(action);
    };
    const st = o.status;
    let buttons = [];
    if (st === 'queued') buttons = [h('button', { class: 'btn big', onclick: post('skip', 'Skipped') }, 'Skip'), h('button', { class: 'btn big good', onclick: post('approve', 'Approved. It will go out in your sending window.') }, 'Approve')];
    else if (st === 'approved') buttons = [h('button', { class: 'btn big', onclick: post('requeue', 'Moved back to review') }, 'Unapprove'), h('button', { class: 'btn big danger', onclick: post('block', 'Blocked. They will never be emailed.') }, 'Never email')];
    else if (st === 'skipped' || st === 'failed' || st === 'suppressed') buttons = [h('button', { class: 'btn big', onclick: post('requeue', 'Back in review') }, 'Review again'), st === 'failed' ? h('button', { class: 'btn big good', onclick: post('approve', 'Will retry') }, 'Retry') : h('span')];
    else if (st === 'sent' || st === 'followed_up') buttons = [
      o.thread_id ? h('a', { class: 'btn big', href: gmailLink(o.thread_id), target: '_blank', rel: 'noopener' }, 'Open in Gmail') : h('span'),
      h('button', { class: 'btn big', onclick: post('mark_replied', 'Marked as replied') }, 'They replied')];
    else if (st === 'replied') buttons = [o.thread_id ? h('a', { class: 'btn big primary', href: gmailLink(o.thread_id), target: '_blank', rel: 'noopener' }, 'Open reply in Gmail') : h('span'), h('span')];
    if (buttons.length) card.append(h('div', { class: 'decide' }, buttons));
    if (o.error) card.append(h('p', { class: 'small', style: 'color:var(--bad);margin:0' }, o.error));
    if (o.reply_snippet) card.append(h('blockquote', { class: 'panel small', style: 'margin:0' }, o.reply_snippet));
    if (st === 'queued' && !inSheet) card.append(h('div', { class: 'swipe-hint' }, 'Swipe right to approve, left to skip'));
  }
  return card;
}
// ---------- When to DM: the founder's local time, from the company's head office ----------
// Best: Tue–Thu 8–10 AM their time (start of their day, before meetings). OK: Mon–Fri 8 AM–6 PM.
const MY_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
function localParts(date, tz) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', hourCycle: 'h23' }).formatToParts(date);
  const get = (t) => f.find((x) => x.type === t)?.value;
  return { day: get('weekday'), hour: Number(get('hour')) };
}
const fmtIn = (date, tz, opts) => new Intl.DateTimeFormat('en-US', { timeZone: tz, ...opts }).format(date);
const isBest = ({ day, hour }) => ['Tue', 'Wed', 'Thu'].includes(day) && hour >= 8 && hour < 10;
const isOk = ({ day, hour }) => !['Sat', 'Sun'].includes(day) && hour >= 8 && hour < 18;
function nextBest(tz, from = new Date()) {
  const t = new Date(Math.ceil(from.getTime() / 9e5) * 9e5); // next quarter hour
  for (let i = 0; i < 7 * 24 * 4; i++, t.setTime(t.getTime() + 9e5)) if (isBest(localParts(t, tz))) return new Date(t);
  return null;
}
function untilText(ms) {
  const h = Math.floor(ms / 36e5), m = Math.round((ms % 36e5) / 6e4);
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : h ? `${h}h ${m}m` : `${m}m`;
}
function dmTimingEl(c) {
  let tz = tzForPlace(c.hq);
  const guessed = !tz;
  if (!tz) tz = 'America/New_York'; // HQ unknown: most of these startups are US based
  const now = new Date();
  const theirs = localParts(now, tz);
  const zone = fmtIn(now, tz, { timeZoneName: 'short' }).split(' ').pop();
  const status = isBest(theirs) ? ['good', 'Best time now'] : isOk(theirs) ? ['plain', 'OK now (work hours)'] : ['bad', 'Off hours there'];
  const nb = isBest(theirs) ? null : nextBest(tz, now);
  const t = (d, z) => fmtIn(d, z, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  return h('div', { class: 'dm-time stack', style: 'gap:4px' },
    h('div', { class: 'row' },
      h('span', { class: 'small', style: 'flex:1' }, h('b', {}, 'Their time: '), `${t(now, tz)} ${zone}`, h('span', { class: 'muted' }, guessed ? ' · HQ unknown, assuming US East' : ` · ${c.hq}`)),
      h('span', { class: `pill ${status[0]}` }, status[1])),
    h('div', { class: 'small muted' },
      nb ? `Best window: Tue–Thu 8–10 AM their time. Next one opens ${t(nb, MY_TZ)} your time (in ${untilText(nb - now)}).`
        : 'Send it now: weekday morning there, before their day fills up.'));
}

// LinkedIn: open the profile, paste the drafted note, then mark where you are with each person.
const LI_STEPS = [['requested', 'Request sent'], ['connected', 'Connected'], ['messaged', 'Messaged']];
async function copyText(text, msg) {
  try { await navigator.clipboard.writeText(text); toast(msg); }
  catch { toast('Copy failed. Long-press the text to copy it.', true); }
}
function noteBlock(note, message, tailored) {
  return [
    h('p', { class: 'li-text small' }, note),
    h('div', { class: 'row' },
      h('button', { class: 'btn primary', onclick: () => copyText(note, 'Note copied. Paste it in "Add a note".') }, `Copy note (${note.length})`),
      message && h('button', { class: 'btn', onclick: () => copyText(message, 'Message copied') }, 'Copy message for after they accept'),
      h('span', { class: `pill ${tailored ? 'good' : 'plain'}` }, tailored ? 'Tailored' : 'Template')),
  ];
}
function linkedinEl(people, search, company) {
  if (!people.length && search) {
    return h('div', { class: 'stack li', style: 'gap:10px' },
      h('div', { class: 'eyebrow' }, 'LinkedIn'),
      dmTimingEl(company),
      h('div', { class: 'li-person stack', style: 'gap:6px' },
        h('div', { class: 'row' },
          h('span', { class: 'muted small', style: 'flex:1' }, 'No founder profile found yet.'),
          h('a', { class: 'btn', href: search.url, target: '_blank', rel: 'noopener' }, 'Find founder on LinkedIn')),
        noteBlock(search.note, search.message, false)));
  }
  if (!people.length) return null;
  return h('div', { class: 'stack li', style: 'gap:10px' },
    h('div', { class: 'eyebrow' }, 'LinkedIn'),
    dmTimingEl(company),
    people.map((p) => {
      const pills = h('div', { class: 'filters li-steps', role: 'group', 'aria-label': `LinkedIn status for ${p.name || p.first_name}` });
      const paint = (st) => pills.replaceChildren(...LI_STEPS.map(([v, label]) => h('button', {
        'aria-pressed': String(st === v),
        onclick: async () => {
          const next = st === v ? null : v;
          const r = await act(null, () => api(`/api/contacts/${p.id}/linkedin`, { method: 'POST', body: { status: next } }), next ? label : 'Cleared');
          if (r) { p.li_status = next; paint(next); }
        },
      }, label)));
      paint(p.li_status);
      return h('div', { class: 'li-person stack', style: 'gap:6px' },
        h('div', { class: 'row' },
          h('div', { style: 'min-width:0;flex:1' }, h('b', {}, p.name || p.first_name), p.title ? h('span', { class: 'muted' }, ` · ${p.title}`) : null),
          h('a', { class: 'btn', href: p.linkedin, target: '_blank', rel: 'noopener' }, 'Open profile')),
        noteBlock(p.note, p.message, p.tailored),
        pills);
    }));
}

const gmailLink = (id) => `https://mail.google.com/mail/u/0/#all/${id}`;
function sourceLabel(u) {
  if (/ycombinator/.test(u)) return 'YC profile';
  if (/news\.ycombinator/.test(u)) return 'HN post';
  if (/remoteok/.test(u)) return 'Remote OK';
  if (/remotive/.test(u)) return 'Remotive';
  if (/linkedin/.test(u)) return 'LinkedIn';
  return 'Source';
}

function enableSwipe(card, onLeft, onRight) {
  let x0 = null, y0 = null, dx = 0, locked = null;
  card.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button, a, input, textarea, summary, details[open]')) return;
    x0 = e.clientX; y0 = e.clientY; dx = 0; locked = null;
  });
  card.addEventListener('pointermove', (e) => {
    if (x0 === null) return;
    const ddx = e.clientX - x0, ddy = e.clientY - y0;
    if (locked === null && Math.hypot(ddx, ddy) > 8) locked = Math.abs(ddx) > Math.abs(ddy) ? 'x' : 'y';
    if (locked !== 'x') return;
    dx = ddx;
    card.classList.add('dragging');
    card.style.transform = `translateX(${dx}px) rotate(${dx / 40}deg)`;
    card.style.boxShadow = dx > 40 ? '0 0 0 3px var(--good)' : dx < -40 ? '0 0 0 3px var(--line)' : '';
  });
  const end = () => {
    if (x0 === null) return;
    card.classList.remove('dragging');
    card.style.transform = ''; card.style.boxShadow = '';
    if (locked === 'x' && dx > 110) onRight();
    else if (locked === 'x' && dx < -110) onLeft();
    x0 = null;
  };
  card.addEventListener('pointerup', end);
  card.addEventListener('pointercancel', end);
}

// ---------- sheet ----------
const sheet = document.getElementById('sheet');
function openSheet(item, onChange) {
  const body = document.getElementById('sheet-body');
  body.replaceChildren(leadCard(item, { inSheet: true, onDone: () => { closeSheet(); onChange?.(); } }));
  sheet.hidden = false;
  document.body.style.overflow = 'hidden';
}
function closeSheet() { sheet.hidden = true; document.body.style.overflow = ''; }
sheet.addEventListener('click', (e) => { if (e.target.dataset.close !== undefined) closeSheet(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) closeSheet(); });

// ================= Views =================

// Company initial on a tinted tile (stands in for a logo). The colour is stable per name.
const TILE_COLORS = ['#52A985', '#4F46E5', '#E07A3F', '#0EA5A4', '#7C5CDB', '#D9534F', '#2D7A5A', '#C2870E'];
function logoTile(name, small) {
  const n = String(name || '?');
  let hsh = 0; for (const ch of n) hsh = (hsh * 31 + ch.charCodeAt(0)) >>> 0;
  return h('span', { class: `logo-tile ${small ? 'sm' : ''}`, style: `--tile:${TILE_COLORS[hsh % TILE_COLORS.length]}`, 'aria-hidden': 'true' }, n.trim()[0]?.toUpperCase() || '?');
}
const SVG = (inner) => { const s = h('span', { 'aria-hidden': 'true', style: 'display:contents' }); s.innerHTML = `<svg viewBox="0 0 24 24">${inner}</svg>`; return s; };

// A lead as the kit's job card: logo, pay, name, where, tags. The first card in a strip is the green one.
function pickCard(it, onClick) {
  const c = it.company;
  const tags = [c.prefs?.india && 'Open to India', c.team_size && `${c.team_size} people`, c.batch && `YC ${c.batch}`].filter(Boolean).slice(0, 3);
  return h(onClick ? 'button' : 'div', { class: 'pick-card', type: onClick ? 'button' : null, onclick: onClick },
    h('div', { class: 'top' }, logoTile(c.name), c.salary_max ? h('span', { class: 'pay' }, `$${Math.round(c.salary_max / 1000)}k`, h('small', {}, ' /yr')) : null),
    h('h3', {}, c.name),
    h('div', { class: 'where' }, c.hq || c.location || 'Remote'),
    h('div', { class: 'tags' }, tags.map((t) => h('span', {}, t))));
}

async function signOut(everywhere) {
  await fetch(everywhere ? '/auth/logout-all' : '/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
  store.del(TOKEN_KEY); state.token = null; state.authed = false; state.me = null; state.settings = null;
  location.hash = '#today';
  renderLogin();
}

function setSignedIn(on) {
  document.body.classList.toggle('signed-out', !on);
}

// Landing page (signed out). It grows as features land.
function renderLogin(msg) {
  setSignedIn(false);
  const key = h('input', { type: 'password', id: 'access-key', autocomplete: 'current-password', placeholder: 'Your access key', 'aria-label': 'Access key' });
  const go = async (e) => {
    e.preventDefault();
    state.token = key.value.trim();
    if (!state.token) { key.focus(); return; }
    try {
      state.me = await api('/api/me');
      store.set(TOKEN_KEY, state.token);
      state.authed = true;
      setSignedIn(true);
      route();
    } catch (err) { toast(err.message, true); }
  };
  // Sign in with Google first; the access key stays as a fallback (and for local runs without Google set up).
  const urlErr = new URLSearchParams(location.search).get('auth_error');
  if (urlErr) history.replaceState(null, '', '/#signin');
  msg = msg || urlErr;
  const keyForm = h('form', { class: 'signin-key', onsubmit: go },
    h('div', { class: 'signin-box' }, SVG('<rect x="4" y="10" width="16" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 10V7a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" stroke-width="1.8"/>'), key, h('button', { class: 'btn primary', type: 'submit' }, 'Sign in')),
    h('p', { class: 'hint' }, 'The access key you set as APP_TOKEN. This device remembers it.'));
  const google = h('a', { class: 'btn google big', href: '/auth/google' });
  google.innerHTML = '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg><span>Continue with Google</span>';
  const keyToggle = h('button', { class: 'btn ghost', type: 'button', onclick: () => { keyForm.hidden = !keyForm.hidden; if (!keyForm.hidden) key.focus(); } }, 'Use an access key instead');
  const signinEl = h('div', { class: 'signin', id: 'signin' },
    msg && h('p', { class: 'err', role: 'alert' }, msg),
    google, keyToggle, keyForm);
  keyForm.hidden = true;
  api('/api/auth/options').then((o) => {
    if (!o.google) { google.remove(); keyToggle.remove(); keyForm.hidden = false; }
  }).catch(() => {});

  const sample = (name, pay, hq, tags) => ({ company: { name, salary_max: pay, hq, prefs: { india: tags.includes('india') }, team_size: tags.find((t) => typeof t === 'number'), batch: tags.includes('yc') ? 'W24' : null } });
  const brand = h('a', { class: 'land-brand', href: '#' }, h('span', { class: 'side-logo' }), 'Cold Start');
  brand.firstChild.innerHTML = '<svg viewBox="0 0 100 100" aria-hidden="true"><use href="#cs-mark"/></svg>';
  const hl = h('span', { class: 'hl' }, 'founder');
  hl.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 200 12" preserveAspectRatio="none" aria-hidden="true"><path d="M2 8 C 50 2, 120 2, 198 6 M8 10 C 60 6, 140 6, 190 9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg>');
  const ICON = {
    find: '<circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="m16 16 4.5 4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
    write: '<path d="M4 20h4L19 9l-4-4L4 16z M13 7l4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
    send: '<path d="M3 11.5 21 4l-7.5 18-2.5-8z M11 14l10-10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  };
  mount(h('div', { class: 'landing' },
    h('nav', { class: 'land-nav', 'aria-label': 'Cold Start' }, brand,
      h('a', { class: 'btn primary', href: '#signin', onclick: (e) => { e.preventDefault(); signinEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); } }, 'Sign in')),
    h('section', { class: 'land-hero' },
      h('div', { class: 'land-copy' },
        h('h1', {}, 'Write to the ', hl, ' before the job post fills up'),
        h('p', { class: 'lede' }, 'Cold Start finds early-stage AI startups that hire remote engineers open to India, drafts a note about what each one builds, and sends it from your Gmail at a safe pace.'),
        signinEl),
      h('div', { class: 'preview', 'aria-label': 'Example leads' },
        pickCard(sample('Agent infra startup', 150000, 'San Francisco, CA, USA', ['india', 7, 'yc'])),
        pickCard(sample('Dev tools for LLM apps', 120000, 'London, United Kingdom', ['india', 12])),
        pickCard(sample('AI support platform', 90000, 'Bengaluru, India', ['india', 5])),
        h('p', { class: 'preview-note' }, 'Example leads'))),
    h('section', { class: 'sources' },
      h('p', {}, 'Leads come from'),
      h('ul', {}, ['Y Combinator', 'Hacker News', 'Remote OK', 'Himalayas', 'We Work Remotely', 'Remotive'].map((x) => h('li', {}, x)))),
    h('section', { class: 'how' }, h('div', { class: 'how-in' },
      h('h2', {}, 'How it works'),
      h('div', { class: 'how-grid' },
        [['find', 'Find', 'Startups that hire remote engineers open to India and can clearly pay. Your picks rank first: small team, short hiring process.'],
         ['write', 'Write', 'Claude drafts an email and a short LinkedIn note for each founder from the projects you list. You read and approve every one.'],
         ['send', 'Reach', 'Emails go out from your Gmail inside a daily limit. LinkedIn notes copy in one tap, with the best time to send in their time zone.']]
          .map(([ic, t, d]) => h('article', { class: 'how-card' }, h('span', { class: 'ic' }, SVG(ICON[ic])), h('h3', {}, t), h('p', {}, d))))))));
}

const STATE_COPY = {
  sending: ['Sending', 'live', (s) => s.window.per_recipient
    ? `Emails go out ${pad(s.window.start)}:00–${pad(s.window.end)}:00 on each founder's own clock (unknown location: ${tzShort(s.window.timezone)}).`
    : `Emails go out every 15 minutes until ${pad(s.window.end)}:00 (${tzShort(s.window.timezone)}).`],
  outside_window: ['Waiting for the sending window', 'paused', (s) => `It's ${s.window.local_time} ${s.window.weekday} in ${tzShort(s.window.timezone)}. Sending runs ${pad(s.window.start)}:00–${pad(s.window.end)}:00.`],
  cap_reached: ['Done for today', 'paused', (s) => `You hit today's limit of ${s.daily_cap}. Sending resumes tomorrow.`],
  paused: ['Paused', 'paused', () => 'Nothing will be sent until you resume.'],
  no_gmail: ['Gmail not connected', 'off', () => 'Connect the Gmail you send from. It takes one tap in Setup.'],
  no_profile: ['Finish your profile', 'off', (s) => `Add ${s.missing_profile.join(', ')} in Setup. Nothing is sent until then.`],
};
const pad = (n) => String(n).padStart(2, '0');
const tzShort = (tz) => tz.split('/').pop().replace(/_/g, ' ');

// Today's plan: the four things that move the job search, with progress. Each row opens where you act.
function planCard(s) {
  const p = s.plan || {};
  const row = (label, done, target, href, hint) => {
    const pct = target ? Math.min(100, Math.round((done / target) * 100)) : 0;
    return h('a', { class: 'plan-row', href },
      h('div', { class: 'row small' }, h('b', {}, label), h('span', { class: 'spacer' }), h('span', { class: 'num' }, target ? `${done} / ${target}` : String(done))),
      target ? h('div', { class: 'meter thin' }, h('i', { style: `width:${pct}%` })) : null,
      hint ? h('div', { class: 'small muted' }, hint) : null);
  };
  return h('section', { class: 'panel stack plan-card' },
    h('h2', { class: 'section-title' }, "Today's plan"),
    row('Emails to founders', s.sent_today, s.daily_cap, '#review', s.paused ? 'Sending is paused' : 'Sent for you in their working hours'),
    row('Apply directly', p.applied_today || 0, p.apply_target || 10, '#today', p.apply_ready ? `${p.apply_ready} cover notes ready below` : 'Notes appear after the next drafting run'),
    row('LinkedIn notes', p.li_today || 0, p.linkedin_target || 10, '#review', p.li_ready ? `${p.li_ready} notes ready: Review → card → Copy note` : null),
    row('Replies to answer', p.replies_open || 0, 0, '#replies', p.replies_open ? 'Answer within the hour: a draft is ready in each thread' : 'No open replies'));
}

async function renderToday() {
  mount(h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }));
  const s = await api('/api/summary');
  state.summary = s;
  updateBadges(s);
  const [title, dot, desc] = STATE_COPY[s.state] || STATE_COPY.paused;
  const pct = Math.min(100, Math.round((s.sent_today / Math.max(1, s.daily_cap)) * 100));
  const toggle = h('button', {
    class: `btn ${s.paused ? 'primary' : ''}`,
    onclick: (e) => act(e.currentTarget, async () => { await api('/api/settings', { method: 'PUT', body: { paused: !s.paused } }); renderToday(); }, s.paused ? 'Sending resumed' : 'Paused'),
  }, s.paused ? 'Resume sending' : 'Pause sending');

  const waiting = s.counts.queued || 0;
  // Top picks waiting for review, as the kit's "Popular" cards. Filled in after the page shows.
  const strip = h('div', { class: 'strip' });
  const picksStrip = h('section', { class: 'picks-strip' },
    h('div', { class: 'strip-head' }, h('h2', {}, 'Top picks to review'), h('a', { href: '#review', onclick: () => { state.picks = true; store.set('picks', '1'); } }, 'Review picks')),
    strip);
  api('/api/queue?picks=1&min_score=0').then((q) => {
    if (!q.items.length) { picksStrip.remove(); return; }
    strip.replaceChildren(...q.items.slice(0, 8).map((it) => pickCard(it, () => openSheet(it, renderToday))));
  }).catch(() => picksStrip.remove());
  const approved = s.counts.approved || 0;

  // Posted jobs with a cover note ready: you apply on their own form (job boards forbid bots), then mark it.
  const applySection = h('section', { class: 'panel stack apply-list' });
  api('/api/apply').then((r) => {
    const open = r.items.filter((it) => !it.company.apply.status);
    if (!open.length) { applySection.remove(); return; }
    applySection.replaceChildren(
      h('div', { class: 'row' }, h('h2', { class: 'section-title' }, 'Apply directly'), h('span', { class: 'spacer' }),
        h('span', { class: 'small muted' }, `${r.applied_today} applied today · ${open.length} ready`)),
      h('p', { class: 'small muted', style: 'margin:0' }, 'Open the job, paste the note into their form, attach your resume, then tap Applied.'),
      ...open.slice(0, 10).map((it) => {
        const a = it.company.apply;
        const row = h('details', { class: 'apply-item' },
          h('summary', {}, h('b', {}, it.company.name), ' · ', (it.company.jobs.find((j) => j.url === a.job_url)?.title) || 'Open role'),
          h('pre', { class: 'apply-note' }, a.note),
          h('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap' },
            h('a', { class: 'btn primary', href: a.job_url, target: '_blank', rel: 'noopener' }, 'Open job'),
            h('button', { class: 'btn', onclick: () => copyText(a.note, 'Note copied') }, 'Copy note'),
            h('button', { class: 'btn', onclick: (e) => act(e.currentTarget, () => api(`/api/apply/${it.company.id}`, { method: 'POST', body: { status: 'applied' } }), 'Marked applied').then(() => row.remove()) }, 'Applied'),
            h('button', { class: 'btn ghost', onclick: (e) => act(e.currentTarget, () => api(`/api/apply/${it.company.id}`, { method: 'POST', body: { status: 'skipped' } }), 'Skipped').then(() => row.remove()) }, 'Skip')));
        return row;
      }));
  }).catch(() => applySection.remove());

  mount(
    h('div', { class: 'page-head' }, h('div', {},
      h('div', { class: 'eyebrow' }, `${new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })} · ${waiting ? `${waiting} waiting for review` : 'all caught up'}`),
      h('h1', {}, 'Find founders,\nwrite & reach.'))),
    h('section', { class: 'status-card' },
      // The card's one action sits top right, next to the status.
      h('div', { class: 'status-line' }, h('span', { class: `status-dot ${dot}` }), h('span', { class: 'status-title' }, title),
        h('span', { class: 'spacer' }),
        s.state === 'no_profile' ? h('a', { class: 'btn primary', href: '#setup' }, 'Finish setup')
          : s.state !== 'no_gmail' ? toggle : h('a', { class: 'btn', href: '#setup', onclick: () => { state.setupTab = 0; } }, 'Connect Gmail')),
      h('p', { class: 'sub', style: 'margin:0' }, desc(s)),
      h('div', { class: 'stack', style: 'gap:6px' },
        h('div', { class: 'row small' }, h('span', { class: 'num' }, `${s.sent_today} / ${s.daily_cap}`), h('span', { class: 'muted' }, 'emails sent today'),
          h('span', { class: 'spacer' }), h('span', { class: 'pill plain' }, s.auto_send ? 'Auto-send on' : 'You approve each email')),
        h('div', { class: 'meter', role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i', { style: `width:${pct}%` })))),
    planCard(s),
    picksStrip,
    applySection,
    h('section', { class: 'stats' },
      h('a', { class: 'stat', href: '#review' }, h('span', { class: 'v' }, waiting), h('span', { class: 'k' }, 'waiting for your review')),
      h('a', { class: 'stat', href: '#leads', onclick: () => { state.leadsFilter = 'approved'; } }, h('span', { class: 'v' }, approved), h('span', { class: 'k' }, 'approved, sending soon')),
      h('a', { class: 'stat', href: '#replies' }, h('span', { class: 'v' }, s.replies_total), h('span', { class: 'k' }, `replies · ${s.replies_week} this week`)),
      h('a', { class: 'stat', href: '#stats' }, h('span', { class: 'v' }, s.contacted ? `${Math.round(s.reply_rate * 100)}%` : '–'), h('span', { class: 'k' }, `reply rate · ${s.contacted} emailed`))),
    h('a', { class: 'see-stats small', href: '#stats' }, 'See stats: weekly sends, replies and reply rate by source →'),
    h('section', { class: 'actions-grid' },
      h('button', { class: 'btn', onclick: (e) => act(e.currentTarget, () => api('/api/run/send', { method: 'POST' }), (r) => r.sent || r.followups ? `Sent ${r.sent + r.followups} email` : (r.note || 'Nothing approved to send yet')).then(() => renderToday()) }, 'Send one now'),
      h('button', { class: 'btn', onclick: (e) => act(e.currentTarget, () => api('/api/run/replies', { method: 'POST' }), (r) => r.note || `Checked ${r.checked} threads, ${r.replied} new replies`).then(() => renderToday()) }, 'Check replies'),
      h('button', { class: 'btn', onclick: (e) => act(e.currentTarget, () => api('/api/test-email', { method: 'POST' }), (r) => `Test email sent to ${r.to}`) }, 'Email me a test'),
      s.fetch_button
        ? h('button', { class: 'btn', onclick: (e) => act(e.currentTarget, () => api('/api/run/fetch', { method: 'POST' }), 'Lead search started. New leads appear in about 10 minutes.') }, 'Find leads now')
        : h('a', { class: 'btn', href: '#leads' }, 'Browse leads')),
    h('section', { class: 'panel stack' },
      h('div', { class: 'row' }, h('h2', { class: 'section-title' }, 'Recent activity'), h('span', { class: 'spacer' }),
        h('span', { class: 'small muted' }, `${s.leads_total.toLocaleString()} startups tracked`)),
      s.recent.length
        ? h('div', { class: 'feed' }, s.recent.map((it) => h('div', { class: 'feed-item', onclick: () => openSheet(it, renderToday) },
            h('span', { class: 't' }, it.company.name), statusPill(it.outreach.status),
            h('span', { class: 'd' }, `${it.contact?.email || ''} · ${ago(it.outreach.replied_at || it.outreach.followup_at || it.outreach.sent_at || it.outreach.updated_at)}`))))
        : h('p', { class: 'muted', style: 'margin:0' }, 'Nothing sent yet. Approve a few leads in Review and they will show up here.'),
      s.last_fetch && h('p', { class: 'small muted', style: 'margin:0' },
        `Last lead search ${ago(s.last_fetch.at)}: ${s.last_fetch.stats.kept ?? '?'} startups matched, ${s.last_fetch.stats.queued ?? 0} new emails ready for review.`)),
  );
}

async function renderReview() {
  mount(h('div', { class: 'skeleton', style: 'height:420px' }));
  const minScore = state.minScore ?? (state.settings?.min_score ?? null);
  const qs = new URLSearchParams();
  if (minScore !== null) qs.set('min_score', String(minScore));
  if (state.picks) qs.set('picks', '1');
  if (state.tailored) qs.set('drafted', '1');
  const q = await api(`/api/queue?${qs}`);
  state.minScore = q.min_score;
  const items = q.items;

  const head = h('div', { class: 'page-head' },
    h('div', {}, h('div', { class: 'eyebrow' }, `${q.total} waiting · ${q.picks ? 'my picks · ' : ''}score ${q.min_score}+`), h('h1', {}, 'Review')),
    q.total > 0 && h('button', {
      class: 'btn',
      onclick: (e) => act(e.currentTarget, () => api('/api/outreach/approve-all', { method: 'POST', body: { min_score: q.min_score, picks: q.picks } }), (r) => `Approved ${r.approved} emails`).then(renderReview),
    }, `Approve all ${q.total}`));

  const scoreFilter = h('div', { class: 'filters', role: 'group', 'aria-label': 'Minimum score' },
    picksToggle(renderReview),
    h('button', { class: 'picks', 'aria-pressed': String(Boolean(state.tailored)), onclick: () => { state.tailored = !state.tailored; renderReview(); } }, '✎ Tailored'),
    [0, 40, 55, 70, 85].map((n) => h('button', { 'aria-pressed': String(n === q.min_score), onclick: () => { state.minScore = n; renderReview(); } }, n === 0 ? 'All scores' : `${n}+`)));

  if (!items.length) {
    mount(head, scoreFilter, h('div', { class: 'panel empty' },
      h('h2', {}, 'All caught up'),
      h('p', {}, q.picks ? 'None of your picks need review. Turn off My picks to see every lead.' : q.min_score > 0 ? `No leads at score ${q.min_score}+ need review. Try a lower score, or wait for the next lead search.` : 'New leads arrive after each daily lead search.'),
      h('a', { class: 'btn', href: '#leads' }, 'Browse all leads')));
    return;
  }

  let i = 0;
  const slot = h('div');
  const counter = h('p', { class: 'small muted', style: 'margin:0;text-align:center' });
  const show = () => {
    if (i >= items.length) { renderReview(); return; }
    counter.textContent = `${i + 1} of ${items.length} loaded`;
    const card = leadCard(items[i], { onDone: (action) => advance(card, action) });
    enableSwipe(card,
      () => decide(card, 'skip'),
      () => decide(card, 'approve'));
    slot.replaceChildren(card);
  };
  const advance = (card, action) => {
    if (action === 'reload') { show(); return; }
    card.classList.add(action === 'approve' ? 'out-right' : 'out-left');
    setTimeout(() => { i++; show(); updateBadgesSoon(); }, 220);
  };
  const decide = async (card, action) => {
    const it = items[i];
    const r = await act(null, () => api(`/api/outreach/${it.outreach.id}`, { method: 'POST', body: { action } }), action === 'approve' ? 'Approved' : 'Skipped');
    if (r) advance(card, action);
  };
  mount(head, scoreFilter, slot, counter);
  show();
}

// "My picks": open to India, small team, no long interview process. A filter only; other leads stay.
function picksToggle(onChange) {
  return h('button', {
    class: 'picks', 'aria-pressed': String(state.picks), title: 'Open to India, small team, no long interview process',
    onclick: (e) => {
      state.picks = !state.picks;
      store.set('picks', state.picks ? '1' : '0');
      e.currentTarget.setAttribute('aria-pressed', String(state.picks));
      onChange();
    },
  }, '★ My picks');
}

async function renderLeads() {
  const filters = [['', 'All'], ['queued', 'Needs review'], ['approved', 'Approved'], ['sent', 'Sent'], ['followed_up', 'Followed up'], ['replied', 'Replied'], ['skipped', 'Skipped'], ['bounced', 'Bounced'], ['no_contact', 'No email']];
  const input = h('input', { type: 'search', id: 'lead-search', placeholder: 'Search startups', value: state.leadsQuery });
  const listEl = h('div', { class: 'list' }, h('div', { class: 'skeleton', style: 'height:300px;border-radius:0' }));
  let offset = 0;
  const more = h('button', { class: 'btn block', hidden: true }, 'Load more');

  const load = async (append) => {
    const qs = new URLSearchParams({ q: state.leadsQuery, status: state.leadsFilter, offset: String(offset), picks: state.picks ? '1' : '0' });
    const r = await api(`/api/leads?${qs}`);
    const rows = r.items.map((it) => h('button', { class: 'list-item', onclick: () => openSheet(it, () => load(false)) },
      logoTile(it.company.name),
      h('div', { style: 'min-width:0' },
        h('div', { class: 'n' }, it.company.name, it.company.pick ? h('span', { class: 'pick-dot', title: 'My pick' }, ' ★') : null,
          it.outreach?.drafted_at ? h('span', { class: 'pick-dot', title: 'Tailored draft' }, ' ✎') : null,
          it.people?.length ? h('span', { class: 'muted small', title: 'Founders on LinkedIn' }, ` · in ${it.people.length}`) : null),
        h('div', { class: 'm' }, [it.company.hq || it.company.location, it.company.one_liner].filter(Boolean).join(' • ')),
        h('div', { class: 'tags' },
          it.company.pick && h('span', { class: 'tag a' }, 'My pick'),
          it.company.prefs?.india && h('span', { class: 'tag g' }, 'Open to India'),
          it.company.team_size && h('span', { class: 'tag i' }, `${it.company.team_size} people`),
          pay(it.company) && h('span', { class: 'tag g' }, pay(it.company)))),
      h('div', { class: 'right' },
        statusPill(it.outreach?.status),
        h('div', { class: 'score-bar' }, h('i', {}, h('b', { style: `width:${Math.round(it.company.score)}%` })), h('span', {}, h('strong', {}, Math.round(it.company.score)), ' match')))));
    if (append) listEl.append(...rows); else listEl.replaceChildren(...(rows.length ? rows : [h('div', { class: 'empty' }, h('p', {}, 'No startups match. Try another filter.'))]));
    more.hidden = r.items.length < 50;
  };
  more.onclick = () => { offset += 50; load(true); };
  let t;
  input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { state.leadsQuery = input.value.trim(); offset = 0; load(false); }, 300); });

  const filterBar = h('div', { class: 'filters', role: 'group', 'aria-label': 'Status' },
    picksToggle(() => { offset = 0; load(false); }),
    filters.map(([v, label]) => h('button', { 'aria-pressed': String(state.leadsFilter === v), onclick: (e) => {
      state.leadsFilter = v; offset = 0;
      filterBar.querySelectorAll('button:not(.picks)').forEach((b) => b.setAttribute('aria-pressed', 'false'));
      e.currentTarget.setAttribute('aria-pressed', 'true');
      load(false);
    } }, label)));

  mount(h('div', { class: 'page-head' }, h('div', {}, h('div', { class: 'eyebrow' }, state.picks ? 'My picks · best match first' : 'Best match first'), h('h1', {}, 'Leads'))),
    h('div', { class: 'search' }, input), filterBar, listEl, more);
  await load(false);
}

// ---------- stats: weekly summary, reply rate by source, funnel ----------
const SOURCE_NAMES = { yc: 'YC', hn: 'HN Who is hiring', remoteok: 'Remote OK', remotive: 'Remotive', himalayas: 'Himalayas', jobicy: 'Jobicy', weworkremotely: 'We Work Remotely', workingnomads: 'Working Nomads', apollo: 'Apollo', ashby: 'Ashby', greenhouse: 'Greenhouse', lever: 'Lever', clearbit: 'Clearbit', arbeitnow: 'Arbeitnow', workable: 'Workable', recruitee: 'Recruitee', producthunt: 'Product Hunt', ycjobs: 'YC jobs' };
const srcName = (k) => SOURCE_NAMES[k] || String(k).replace(/^\w/, (c) => c.toUpperCase());
const pctText = (r) => (r === null || r === undefined ? '–' : `${Math.round(r * 100)}%`);
const weekLabel = (iso, short) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { month: short ? 'numeric' : 'short', day: 'numeric', timeZone: 'UTC' });

async function renderStats() {
  mount(h('div', { class: 'skeleton' }), h('div', { class: 'skeleton', style: 'height:260px' }));
  const st = await api('/api/stats');
  const t = st.totals;
  const sentAny = t.emailed > 0;
  const d = t.days_to_reply;

  // Weekly: three thin bars per week (sent, replied, bounced), one shared scale.
  const max = Math.max(1, ...st.weekly.map((w) => Math.max(w.sent, w.replied, w.bounced)));
  const weeklyActive = st.weekly.some((w) => w.sent || w.replied);
  const bar = (cls, n, label) => h('i', { class: `wk-bar ${cls}`, style: `height:${n ? Math.max(4, Math.round((n / max) * 100)) : 0}%`, title: `${n} ${label}` });
  const weekly = h('section', { class: 'panel stack' },
    h('div', { class: 'row' }, h('h2', { class: 'section-title' }, 'Last 8 weeks'), h('span', { class: 'spacer' }),
      h('span', { class: 'legend small' }, h('span', {}, h('i', { class: 'sw sent' }), 'Sent'), h('span', {}, h('i', { class: 'sw replied' }), 'Replied'), h('span', {}, h('i', { class: 'sw bounced' }), 'Bounced'))),
    weeklyActive
      ? [h('div', { class: 'wk-chart', role: 'img', 'aria-label': st.weekly.map((w) => `Week of ${weekLabel(w.week)}: ${w.sent} sent, ${w.replied} replied, ${w.bounced} bounced`).join('. ') },
          st.weekly.map((w) => h('div', { class: 'wk', title: `Week of ${weekLabel(w.week)}: ${w.sent} sent · ${w.replied} replied · ${w.bounced} bounced` },
            h('div', { class: 'wk-bars' }, bar('sent', w.sent, 'sent'), bar('replied', w.replied, 'replied'), bar('bounced', w.bounced, 'bounced')),
            h('span', { class: 'wk-n num' }, w.sent || ''),
            h('span', { class: 'wk-l' }, weekLabel(w.week, true))))),
        h('details', { class: 'wk-table small' }, h('summary', {}, 'Show as a table'),
          h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Week of'), h('th', {}, 'Sent'), h('th', {}, 'Replied'), h('th', {}, 'Bounced'))),
            h('tbody', {}, st.weekly.slice().reverse().map((w) => h('tr', {}, h('td', {}, weekLabel(w.week)), h('td', { class: 'num' }, w.sent), h('td', { class: 'num' }, w.replied), h('td', { class: 'num' }, w.bounced)))))),]
      : h('p', { class: 'muted', style: 'margin:0' }, 'No emails in the last 8 weeks. Each week gets a bar for sent, replied and bounced once sending starts.'));

  // A labelled horizontal bar: name, track, and the numbers in text inks.
  const hbar = (name, frac, right, sub) => h('div', { class: 'hbar' },
    h('div', { class: 'hbar-top' }, h('span', { class: 'hbar-n' }, name), h('span', { class: 'hbar-v' }, right)),
    h('div', { class: 'hbar-track' }, h('b', { style: `width:${Math.max(frac > 0 ? 2 : 0, Math.round(frac * 100))}%` })),
    sub && h('span', { class: 'small muted' }, sub));

  // Reply rate by source. Before anything is sent, show where the leads come from instead.
  const srcs = st.by_source;
  const leadMax = Math.max(1, ...srcs.map((r) => r.leads));
  const sources = h('section', { class: 'panel stack' },
    h('div', { class: 'row' }, h('h2', { class: 'section-title' }, sentAny ? 'Reply rate by source' : 'Leads by source'), h('span', { class: 'spacer' }),
      h('span', { class: 'small muted' }, 'A startup found on two boards counts under both')),
    !srcs.length ? h('p', { class: 'muted', style: 'margin:0' }, 'No leads yet. Sources show up after the first lead search.')
      : sentAny
        ? srcs.filter((r) => r.emailed).map((r) => hbar(srcName(r.source), r.reply_rate || 0, `${pctText(r.reply_rate)} · ${r.replied} of ${r.emailed}`, `${r.leads.toLocaleString()} leads found`))
        : srcs.map((r) => hbar(srcName(r.source), r.leads / leadMax, r.leads.toLocaleString())),
    sentAny && srcs.some((r) => !r.emailed) && h('p', { class: 'small muted', style: 'margin:0' },
      `Not emailed yet: ${srcs.filter((r) => !r.emailed).map((r) => srcName(r.source)).join(', ')}.`));

  // Picks vs others, tailored vs template.
  const cmp = (title, a, b, hint) => h('section', { class: 'panel stack' },
    h('h2', { class: 'section-title' }, title),
    [a, b].map(([name, g]) => hbar(name, g.reply_rate || 0, g.emailed ? `${pctText(g.reply_rate)} · ${g.replied} of ${g.emailed}` : 'none sent')),
    hint && h('p', { class: 'small muted', style: 'margin:0' }, hint));
  const fewSent = t.emailed < 20;
  const compare = h('div', { class: 'grid-2' },
    cmp('My picks vs others', ['★ My picks', st.picks.picks], ['Other leads', st.picks.others]),
    cmp('Tailored vs template', ['✎ Tailored drafts', st.drafts.tailored], ['Template emails', st.drafts.template]));

  // Funnel: each step as a share of everything tracked, with the step-to-step rate.
  const f = st.funnel;
  const steps = [['Startups tracked', f.tracked], ['With an email', f.with_email], ['Reviewed by you', f.reviewed], ['Emailed', f.emailed], ['Replied', f.replied]];
  const funnel = h('section', { class: 'panel stack' },
    h('h2', { class: 'section-title' }, 'Lead funnel'),
    steps.map(([name, n], i) => hbar(name, f.tracked ? n / f.tracked : 0, n.toLocaleString(),
      i > 0 && steps[i - 1][1] ? `${pctText(n / steps[i - 1][1])} of the step above` : null)));

  mount(
    h('div', { class: 'page-head' }, h('div', {},
      h('div', { class: 'eyebrow' }, sentAny ? `${t.emailed} emailed · ${t.replied} replied` : 'Nothing sent yet'),
      h('h1', {}, 'Stats'))),
    h('section', { class: 'stats' },
      h('a', { class: 'stat', href: '#replies' }, h('span', { class: 'v' }, sentAny ? pctText(t.reply_rate) : '–'), h('span', { class: 'k' }, `reply rate · ${t.replied} of ${t.emailed}`)),
      h('div', { class: 'stat' }, h('span', { class: 'v' }, t.emailed), h('span', { class: 'k' }, `emailed · ${t.followups} follow-up${t.followups === 1 ? '' : 's'}`)),
      h('div', { class: 'stat' }, h('span', { class: 'v' }, d.median === null ? '–' : `${d.median}d`), h('span', { class: 'k' }, d.n ? `median time to reply · avg ${d.average}d` : 'median time to reply')),
      h('a', { class: 'stat', href: '#replies', onclick: () => { state.inboxTab = 'bounced'; } }, h('span', { class: 'v' }, t.bounced), h('span', { class: 'k' }, `bounced${t.emailed ? ` · ${pctText(t.bounce_rate)}` : ''}`))),
    !sentAny && h('div', { class: 'panel empty' },
      h('h2', {}, 'No emails sent yet'),
      h('p', {}, 'Reply rates by week, source, My picks and tailored drafts fill in once emails go out. Approve a few leads in Review to start.'),
      h('a', { class: 'btn', href: '#review' }, 'Go to Review')),
    sentAny && weekly,
    sentAny && fewSent && h('p', { class: 'small muted', style: 'margin:0' }, `Only ${t.emailed} emailed so far, so rates will move a lot. Read them as hints until about 20 are out.`),
    sources,
    sentAny && compare,
    funnel,
  );
}

async function renderReplies() {
  mount(h('div', { class: 'skeleton' }));
  const r = await api('/api/replies');
  const byTime = (k) => (a, b) => String(b.outreach[k] || '').localeCompare(String(a.outreach[k] || ''));
  const groups = {
    replied: r.items.filter((it) => it.outreach.status === 'replied'),
    sent: r.items.filter((it) => ['sent', 'followed_up', 'replied', 'bounced', 'failed'].includes(it.outreach.status)).sort(byTime('sent_at')),
    scheduled: r.items.filter((it) => it.outreach.status === 'approved')
      .sort((a, b) => (a.outreach.send_at ? 0 : 1) - (b.outreach.send_at ? 0 : 1) || String(a.outreach.send_at).localeCompare(String(b.outreach.send_at))),
    bounced: r.items.filter((it) => it.outreach.status === 'bounced'),
  };
  const tab = state.inboxTab && groups[state.inboxTab] ? state.inboxTab : 'replied';
  const tabs = h('div', { class: 'filters', role: 'group', 'aria-label': 'Conversations' },
    [['replied', 'Replied'], ['sent', 'Sent'], ['scheduled', 'Scheduled'], ['bounced', 'Bounced']].map(([k, label]) =>
      h('button', { 'aria-pressed': String(k === tab), onclick: () => { state.inboxTab = k; renderReplies(); } }, `${label} ${groups[k].length || ''}`.trim())));
  const row = (it) => h('button', { class: `list-item convo ${it.outreach.status === 'replied' ? 'unread' : ''}`, onclick: () => openThread(it) },
    logoTile(it.company.name),
    h('div', { style: 'min-width:0' },
      h('div', { class: 'n' }, it.contact?.name || it.contact?.first_name || it.company.name, h('span', { class: 'muted small' }, `  ${it.company.name}`)),
      h('div', { class: 'm' }, it.outreach.reply_snippet || (it.outreach.status === 'bounced' ? 'Bounced' : `You: ${it.preview?.subject || 'sent'}`))),
    h('div', { class: 'right' }, h('span', { class: 'small muted' }, ago(it.outreach.replied_at || it.outreach.sent_at || it.outreach.updated_at)), statusPill(it.outreach.status)));
  // Sent: when it went out, on your clock. Scheduled: when it will go out, on your clock and theirs.
  const when = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const theirClock = (iso, tz) => new Date(iso).toLocaleTimeString(undefined, { timeZone: tz, hour: 'numeric', minute: '2-digit' });
  const sentRow = (it) => h('button', { class: 'list-item convo', onclick: () => (it.outreach.thread_id ? openThread(it) : openSheet(it, renderReplies)) },
    logoTile(it.company.name),
    h('div', { style: 'min-width:0' },
      h('div', { class: 'n' }, it.contact?.name || it.contact?.first_name || it.company.name, h('span', { class: 'muted small' }, `  ${it.company.name}`)),
      h('div', { class: 'm' }, it.outreach.status === 'failed' ? `Failed: ${it.outreach.error || ''}` : `${it.preview?.subject || 'Sent'} · ${it.contact?.email || ''}`)),
    h('div', { class: 'right' }, h('span', { class: 'small muted' }, it.outreach.sent_at ? when(it.outreach.sent_at) : ''), statusPill(it.outreach.status)));
  const schedRow = (it) => h('button', { class: 'list-item convo', onclick: () => openSheet(it, renderReplies) },
    logoTile(it.company.name),
    h('div', { style: 'min-width:0' },
      h('div', { class: 'n' }, it.contact?.name || it.contact?.first_name || it.company.name, h('span', { class: 'muted small' }, `  ${it.company.name}`)),
      h('div', { class: 'm' }, it.outreach.waits_for_draft ? 'Waits for a tailored draft (drafts run daily)'
        : `${it.preview?.subject || ''} · ${theirClock(it.outreach.send_at, it.outreach.recipient_tz)} their time (${tzShort(it.outreach.recipient_tz)})`)),
    h('div', { class: 'right' }, h('span', { class: 'small muted' }, it.outreach.send_at ? when(it.outreach.send_at) : '–'), statusPill('approved')));
  const EMPTY = {
    replied: ['No replies yet', 'Founders usually answer within 2–5 days. Replies land here and in Gmail.'],
    sent: ['Nothing sent yet', 'Emails show up here, newest first, the moment they go out. See Scheduled for what goes next.'],
    scheduled: ['Nothing scheduled', 'Approve emails in Review and they line up here with their send time.'],
    bounced: ['No bounces', 'Addresses that bounce are blocked automatically and listed here.'],
  };
  const list = groups[tab];
  mount(
    h('div', { class: 'page-head' }, h('div', {}, h('div', { class: 'eyebrow' }, 'Your Gmail conversations with founders. Checked every 30 minutes.'), h('h1', {}, 'Inbox'))),
    tabs,
    tab === 'scheduled' && list.length ? h('p', { class: 'small muted', style: 'margin:0 0 8px' }, `Each email goes out at the start of the founder's working hours. Up to 2 every 15 minutes, within the daily limit.`) : null,
    list.length ? h('div', { class: 'list' }, list.map(tab === 'sent' ? sentRow : tab === 'scheduled' ? schedRow : row))
      : h('div', { class: 'panel empty' }, h('h2', {}, EMPTY[tab][0]), h('p', {}, EMPTY[tab][1])));
}

// A Gmail thread inside the app: their messages left, yours right, a reply box at the bottom.
async function openThread(it) {
  const body = document.getElementById('sheet-body');
  sheet.hidden = false;
  document.body.style.overflow = 'hidden';
  body.replaceChildren(h('div', { class: 'skeleton', style: 'height:260px' }));
  let t;
  try { t = await api(`/api/threads/${it.outreach.id}`); updateBadgesSoon(); }
  catch (e) {
    body.replaceChildren(h('div', { class: 'panel empty' }, h('h2', {}, "Can't open this conversation"), h('p', {}, e.message),
      it.outreach.thread_id ? h('a', { class: 'btn', href: gmailLink(it.outreach.thread_id), target: '_blank', rel: 'noopener' }, 'Open in Gmail') : null));
    return;
  }
  const bubbles = t.messages.map((m) => h('article', { class: `bubble ${m.mine ? 'mine' : 'theirs'}` },
    h('div', { class: 'b-meta' }, m.mine ? 'You' : (m.from.replace(/<.*>/, '').replace(/"/g, '').trim() || m.from), ' · ', new Date(m.date).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })),
    h('div', { class: 'b-text' }, m.text),
    m.quoted ? h('details', { class: 'b-quoted' }, h('summary', {}, 'Show earlier text'), h('pre', {}, m.quoted)) : null));
  const box = h('textarea', { id: 'reply-box', rows: 4, placeholder: `Reply to ${t.first_name || t.company}…`, 'aria-label': 'Your reply' });
  // A reply drafted by Claude Code: prefilled, you read, edit and send it yourself.
  const lastTheirs = t.messages.length && !t.messages.at(-1).mine;
  if (t.reply_draft && lastTheirs) box.value = t.reply_draft;
  const send = h('button', { class: 'btn primary', type: 'submit' }, 'Send reply');
  const form = h('form', { class: 'composer', onsubmit: async (e) => {
    e.preventDefault();
    const r = await act(send, () => api(`/api/threads/${t.outreach_id}/reply`, { method: 'POST', body: { body: box.value } }), (x) => `Reply sent to ${x.to}`);
    if (r) openThread(it);
  } }, box, h('div', { class: 'row' }, h('span', { class: 'small muted', style: 'flex:1' }, 'Sends from your Gmail, in this thread.'),
    it.outreach.thread_id ? h('a', { class: 'btn ghost', href: gmailLink(it.outreach.thread_id), target: '_blank', rel: 'noopener' }, 'Open in Gmail') : null, send));
  body.replaceChildren(h('div', { class: 'thread' },
    h('header', { class: 'thread-head' }, logoTile(t.company), h('div', {}, h('h2', {}, t.company), h('div', { class: 'small muted' }, t.to)), statusPill(t.status)),
    h('div', { class: 'bubbles' }, bubbles),
    t.reply_draft && lastTheirs ? h('p', { class: 'small muted', style: 'margin:0 0 6px' }, '✎ Drafted reply below. Read it and edit before you send.') : null,
    form));
  body.querySelector('.bubbles')?.lastElementChild?.scrollIntoView({ block: 'end' });
}

// ---------- Setup ----------
const VAR_LIST = ['first_name', 'company', 'one_liner', 'role_hint', 'my_name', 'a_role', 'my_role', 'years_experience', 'my_stack', 'my_highlight', 'resume_link', 'github', 'linkedin', 'portfolio'];

async function renderSetup() {
  mount(h('div', { class: 'skeleton' }));
  const { settings: s } = await api('/api/settings');
  state.settings = s;
  const sup = await api('/api/suppression');
  const form = h('form', { class: 'stack', style: 'gap:18px', onsubmit: (e) => e.preventDefault() });
  const fields = {};

  const text = (key, label, hint, type = 'text') => {
    const el = h('input', { type, id: `f-${key}`, value: s[key] ?? '' });
    fields[key] = () => el.value;
    return h('div', { class: 'field' }, h('label', { for: `f-${key}` }, label), el, hint && h('span', { class: 'hint' }, hint));
  };
  const area = (key, label, hint, tall) => {
    const el = h('textarea', { id: `f-${key}`, class: tall ? 'tall' : '' });
    el.value = Array.isArray(s[key]) ? s[key].join('\n') : (s[key] ?? '');
    fields[key] = () => el.value;
    return h('div', { class: 'field' }, h('label', { for: `f-${key}` }, label), el, hint && h('span', { class: 'hint' }, hint));
  };
  const num = (key, label, hint, attrs = {}) => {
    const el = h('input', { type: 'number', id: `f-${key}`, value: s[key], inputmode: 'numeric', ...attrs });
    fields[key] = () => Number(el.value);
    return h('div', { class: 'field' }, h('label', { for: `f-${key}` }, label), el, hint && h('span', { class: 'hint' }, hint));
  };
  const toggle = (key, label, hint) => {
    const el = h('input', { type: 'checkbox', id: `f-${key}`, role: 'switch' });
    el.checked = Boolean(s[key]);
    fields[key] = () => el.checked;
    return h('div', {}, h('label', { class: 'toggle', for: `f-${key}` }, h('span', {}, h('b', {}, label), hint && h('div', { class: 'hint small muted' }, hint)), el));
  };
  const insertVar = (name) => {
    const ta = document.getElementById('f-body');
    const at = ta.selectionStart ?? ta.value.length;
    ta.value = ta.value.slice(0, at) + `{${name}}` + ta.value.slice(ta.selectionEnd ?? at);
    ta.focus();
  };

  form.append(
    h('section', { class: 'panel stack' },
      h('h2', { class: 'section-title' }, 'Gmail'),
      gmailControls()),

    h('section', { class: 'panel stack' },
      h('h2', { class: 'section-title' }, 'About you'),
      h('p', { class: 'sub', style: 'margin:0' }, 'These fill the email. Lines with an empty link are left out.'),
      h('div', { class: 'grid-2' }, text('my_name', 'Your name'), text('years_experience', 'Experience', 'For example "1.5 years"')),
      text('my_role', 'How you describe yourself', 'For example "full-stack engineer"'),
      text('my_stack', 'Main stack', 'For example "TypeScript, React, Python and LLM APIs"'),
      area('my_highlight', 'One proof point', 'One or two sentences: something you built or shipped, with a number if you can.'),
      area('my_projects', 'My projects', 'One per line: name — what it does — stack — link. Tailored drafts pick the 1–2 that fit each company. Only what is here gets mentioned.', true),
      text('resume_link', 'Resume link', 'A public Google Drive or Notion link', 'url'),
      h('div', { class: 'grid-2' }, text('github', 'GitHub', null, 'url'), text('linkedin', 'LinkedIn', null, 'url')),
      text('portfolio', 'Portfolio or personal site', null, 'url')),

    h('section', { class: 'panel stack' },
      h('h2', { class: 'section-title' }, 'Email'),
      text('subject', 'Subject'),
      area('body', 'First email', null, true),
      h('div', { class: 'vars' }, VAR_LIST.map((v) => h('button', { type: 'button', onclick: () => insertVar(v) }, `{${v}}`))),
      h('p', { class: 'hint small muted', style: 'margin:0' }, '{role_hint} adds "I noticed you\'re hiring for …" when a role fits you. {first_name} becomes "there" when no name is known.'),
      toggle('followup_enabled', 'Send one follow-up', 'Only if they have not replied. Never more than one.'),
      num('followup_days', 'Days before the follow-up', null, { min: 2, max: 21 }),
      area('followup_body', 'Follow-up email')),

    h('section', { class: 'panel stack' },
      h('h2', { class: 'section-title' }, 'LinkedIn'),
      h('p', { class: 'sub', style: 'margin:0' }, 'Ready-made on every founder. A tailored draft from Claude Code replaces them. Notes are cut to 200 characters.'),
      area('li_note', 'Connection note', 'Uses {first_name}, {company}, {li_topic} (": what they build", when short), {my_role}, {li_role} (" and saw your … opening").'),
      area('li_message', 'Message after they accept', 'Same {vars} as the email. Lines with an empty link are left out.', true)),

    h('section', { class: 'panel stack' },
      h('h2', { class: 'section-title' }, 'Sending'),
      toggle('auto_send', 'Send without my approval', 'When on, the best leads above the minimum score go out automatically.'),
      h('div', { class: 'grid-2' },
        num('daily_cap', 'Emails per day', 'Keep it under 40 to protect your Gmail', { min: 1, max: 80 }),
        num('min_score', 'Minimum match score', '0–100', { min: 0, max: 100 })),
      toggle('per_recipient_time', 'Send in each founder\'s time zone', 'The hours below are read on the founder\'s own clock, from the company\'s head office. 9–12 gets the most opens.'),
      text('timezone', 'Sending time zone', 'Used when a company\'s location is unknown, for example America/New_York'),
      h('div', { class: 'grid-2' }, num('window_start', 'Start hour', null, { min: 0, max: 23 }), num('window_end', 'End hour', null, { min: 1, max: 24 })),
      toggle('weekdays_only', 'Weekdays only'),
      toggle('auto_approve_tailored', 'Send tailored drafts without my swipe', 'Drafts written for a specific company (✎ Tailored) above the minimum score go out on their own, within the daily cap. You can still edit or skip them in Review until they are sent.'),
      toggle('send_only_drafted', 'Send only tailored emails', 'Emails without a tailored draft wait, even when approved. Draft them from Claude Code: /mcp__cold-start__draft_picks.'),
      num('min_email_confidence', 'Minimum email confidence', 'Guessed addresses are 45–60, Apollo and job-post emails 70–92', { min: 0, max: 100 })),

    h('section', { class: 'panel stack' },
      h('h2', { class: 'section-title' }, 'Who to target'),
      h('p', { class: 'sub', style: 'margin:0' }, 'Used by the next daily lead search.'),
      toggle('remote_only', 'Remote roles only', 'Drops onsite roles and remote roles limited to other countries.'),
      text('my_country', 'Country you work from', 'Remote roles must be open to this country, worldwide, or APAC.'),
      toggle('require_money_signal', 'Only companies that can clearly pay', 'Needs a posted salary, funding news, a funding stage, or 8+ people on the team.'),
      h('div', { class: 'grid-2' },
        num('min_salary_usd', 'Lowest pay you accept (USD/yr)', 'Roles posting less are dropped', { min: 0, step: 1000 }),
        num('max_team_size', 'Largest team size', null, { min: 2, max: 500 })),
      num('pick_max_team', 'My picks: largest team size', 'My picks = clearly open to your country, a team this small or smaller, and no long interview process (3+ rounds, LeetCode, online tests). Nothing is dropped.', { min: 2, max: 500 }),
      area('keywords_extra', 'Extra keywords', 'One per line, for example "developer tools" or "fintech".'),
      h('div', { class: 'grid-2' }, num('apollo_monthly_credits', 'Apollo credits a month', null, { min: 0 }), num('hunter_monthly_credits', 'Hunter credits a month', null, { min: 0 }))),

    h('section', { class: 'panel stack' },
      h('h2', { class: 'section-title' }, 'Never email'),
      area('exclude_domains', 'Domains', 'Your current employer, its clients and competitors. One per line, for example "mycompany.com".'),
      area('exclude_companies', 'Company names', 'One per line.'),
      h('div', { class: 'stack', style: 'gap:6px' },
        h('div', { class: 'lbl small' }, h('b', {}, `Blocked addresses (${sup.length})`)),
        h('p', { class: 'hint small muted', style: 'margin:0' }, 'Added automatically when an email bounces or someone replies "no".'),
        sup.length ? h('div', { class: 'list' }, sup.slice(0, 50).map((x) => h('div', { class: 'list-item', style: 'grid-template-columns:minmax(0,1fr) auto;cursor:default' },
          h('div', { style: 'min-width:0' }, h('div', { class: 'n mono small' }, x.value), h('div', { class: 'm' }, x.reason)),
          h('button', { class: 'btn ghost', type: 'button', onclick: (e) => act(e.currentTarget, async () => { await api(`/api/suppression?value=${encodeURIComponent(x.value)}`, { method: 'DELETE' }); renderSetup(); }, 'Unblocked') }, 'Unblock')))) : null)),

    h('section', { class: 'panel stack' },
      h('h2', { class: 'section-title' }, 'Notifications'),
      pushControls(),
      toggle('notify_replies', 'A founder replies', 'Right away, with the first line of their reply.'),
      toggle('notify_dm', 'Best time to DM', "8 AM Tue–Thu in a pick's city, when LinkedIn notes are ready."),
      toggle('notify_daily', 'Daily lead summary', 'After each lead search: how many new leads, emails and picks.'),
      toggle('notify_problems', 'Problems that need you', 'Gmail sign-in, failed sends, bounces, or no lead search for 30 hours.'),
      toggle('notify_nudge', 'Strong picks left waiting', 'Once a day at 10 AM your time.'),
      toggle('notify_setup', 'Setup reminders', 'What is still missing (Gmail, lead search, profile), every 3 days until done.'),
      h('div', { class: 'grid-2' },
        num('nudge_min_score', 'Strong pick: match score from', null, { min: 0, max: 100 }),
        num('nudge_days', 'Remind after (days)', null, { min: 1, max: 14 })),
      text('my_timezone', 'Your time zone', 'For the 10 AM reminder, for example Asia/Kolkata'),
      h('p', { class: 'hint small muted', style: 'margin:0' }, 'The sound is your iPhone\'s notification tone. Change or mute it in iPhone Settings → Notifications → Cold Start.')),

    h('section', { class: 'panel stack' },
      h('h2', { class: 'section-title' }, 'This phone'),
      h('div', { class: 'row' },
        h('button', { class: 'btn', type: 'button', onclick: () => signOut(false) }, 'Sign out'),
        state.me?.via === 'google' && h('button', { class: 'btn danger', type: 'button', onclick: () => signOut(true) }, 'Sign out on all devices'),
        installButton())),

    h('div', { class: 'savebar' }, h('button', {
      class: 'btn primary big block', type: 'button',
      onclick: (e) => act(e.currentTarget, async () => {
        const patch = {};
        for (const [k, get] of Object.entries(fields)) patch[k] = get();
        const r = await api('/api/settings', { method: 'PUT', body: patch });
        state.settings = r.settings;
      }, 'Settings saved'),
    }, 'Save settings')),
  );

  // Underline tabs over the sections (JobHuntly settings); Save keeps working for all of them.
  const sections = [...form.querySelectorAll(':scope > section')];
  const names = sections.map((sec) => sec.querySelector('h2')?.textContent || 'Section');
  let active = Math.min(state.setupTab || 0, sections.length - 1);
  const tabs = h('div', { class: 'setup-tabs', role: 'tablist' });
  const show = (i) => {
    active = i; state.setupTab = i;
    sections.forEach((sec, k) => { sec.hidden = k !== i; });
    tabs.querySelectorAll('button').forEach((b, k) => b.setAttribute('aria-selected', String(k === i)));
  };
  tabs.append(...names.map((n, i) => h('button', { type: 'button', role: 'tab', onclick: () => show(i) }, n)));
  show(active);
  mount(h('div', { class: 'page-head' }, h('div', {}, h('div', { class: 'eyebrow' }, 'Your profile, email templates and limits'), h('h1', {}, 'Setup'))), tabs, form);
}

// ---------- Gmail ----------
// Connect / reconnect / disconnect the Gmail that sends and receives. One tap: Google's consent screen.
function gmailControls() {
  const box = h('div', { class: 'push-box' }, h('p', { class: 'small muted', style: 'margin:0' }, 'Checking Gmail…'));
  const connect = (label) => h('a', { class: 'btn google', href: '/auth/gmail' }, h('span', { 'aria-hidden': 'true', class: 'g-ic' }), label);
  const paint = async () => {
    const g = await api('/api/gmail');
    const say = (text, ...buttons) => box.replaceChildren(h('p', { class: 'push-state' }, text), ...(buttons.filter(Boolean).length ? [h('div', { class: 'row' }, buttons)] : []));
    if (g.status === 'revoked') return say(`Gmail stopped working for ${g.email}: the permission was removed or expired. Connect it again.`, connect('Reconnect Gmail'));
    if (g.connected) {
      return say(`Sending from ${g.email}${g.source === 'secrets' ? ' (set up with server secrets)' : ''}. Replies show up in your Inbox.`,
        h('button', { class: 'btn', type: 'button', onclick: (e) => act(e.currentTarget, () => api('/api/test-email', { method: 'POST' }), (r) => `Test email sent to ${r.to}`) }, 'Email me a test'),
        g.source === 'app' ? connect('Use another Gmail') : null,
        g.source === 'app' ? h('button', { class: 'btn ghost', type: 'button', onclick: async (e) => { await act(e.currentTarget, () => api('/api/gmail/disconnect', { method: 'POST' }), 'Gmail disconnected'); paint(); } }, 'Disconnect') : null);
    }
    if (!g.can_connect) return say('Gmail connection is not set up on the server yet.');
    return say('Connect the Gmail you want to send from. Cold Start sends your approved emails and reads the replies to them. Google will show a warning that the app is not verified yet: choose Advanced, then Go to Cold Start.', connect('Connect Gmail'));
  };
  paint().catch((e) => box.replaceChildren(h('p', { class: 'small', style: 'color:var(--bad);margin:0' }, e.message)));
  // Back from Google: say what happened, then clean the URL.
  const q = new URLSearchParams(location.search);
  if (q.get('gmail')) toast(`Gmail connected: ${q.get('gmail')}`);
  if (q.get('gmail_error')) toast(q.get('gmail_error'), true);
  if (q.get('gmail') || q.get('gmail_error')) history.replaceState(null, '', '/#setup');
  return box;
}

// ---------- push notifications ----------
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const keyBytes = (b64) => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4)), (c) => c.charCodeAt(0));

// Turn on / test / turn off for this device. iOS only allows the permission prompt from a tap in the installed app.
function pushControls() {
  const box = h('div', { class: 'push-box' }, h('p', { class: 'small muted', style: 'margin:0' }, 'Checking this device…'));
  const paint = async () => {
    const say = (text, ...buttons) => box.replaceChildren(h('p', { class: 'push-state' }, text), ...(buttons.filter(Boolean).length ? [h('div', { class: 'row' }, buttons)] : []));
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      if (isIOS && !standalone) return say('On iPhone, add Cold Start to your Home Screen first (Safari → Share → Add to Home Screen), then open it from there to turn on notifications.');
      return say("This browser can't receive notifications.");
    }
    const info = await api('/api/push/key').catch(() => ({}));
    if (!info.configured) return say('Notifications are not set up on the server yet.');
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (Notification.permission === 'denied') return say('Notifications are blocked for Cold Start. Turn them on in iPhone Settings → Notifications → Cold Start, then come back.');
    if (sub) {
      return say(`On for this device${info.devices > 1 ? ` (${info.devices} devices in total)` : ''}.`,
        h('button', { class: 'btn', type: 'button', onclick: (e) => act(e.currentTarget, () => api('/api/push/test', { method: 'POST' }), (r) => (r.sent ? 'Test sent. It should arrive in a few seconds.' : 'No device accepted the test.')) }, 'Send a test'),
        h('button', { class: 'btn ghost', type: 'button', onclick: async (e) => {
          await act(e.currentTarget, async () => { await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }); await sub.unsubscribe(); }, 'Notifications turned off on this device');
          paint();
        } }, 'Turn off'));
    }
    return say('Get a notification when a founder replies, when it is the best time to DM, and more.',
      h('button', { class: 'btn primary', type: 'button', onclick: async (e) => { await enablePush(e.currentTarget); paint(); } }, 'Turn on notifications'));
  };
  paint().catch((e) => box.replaceChildren(h('p', { class: 'small', style: 'color:var(--bad);margin:0' }, e.message)));
  return box;
}

// Asks iOS / the browser for permission and saves this device. Must run from a tap.
async function enablePush(btn) {
  const info = await api('/api/push/key');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { toast('Notifications were not allowed. You can turn them on later in Setup.', true); return false; }
  const r = await act(btn, async () => {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(info.key) });
    await api('/api/push/subscribe', { method: 'POST', body: sub.toJSON() });
    return true;
  }, 'Notifications are on');
  return Boolean(r);
}

// The soft ask: a pop-up a few seconds after you open the app, before the system prompt. "Not now" brings it back
// after 7 days, 3 times at most. On iPhone in Safari it asks you to add the app to the Home Screen instead,
// because notifications only work in the installed app.
const ASK_KEY = 'coldstart.ask';
const ASK_EVERY = 7 * 864e5;
const ASK_MAX = 3;
let askedThisSession = false;
async function maybeAskForNotifications() {
  if (askedThisSession || !state.authed) return;
  let rec = {};
  try { rec = JSON.parse(store.get(ASK_KEY) || '{}'); } catch { rec = {}; }
  if ((rec.count || 0) >= ASK_MAX || Date.now() - (rec.last || 0) < ASK_EVERY) return;
  const pushReady = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  let kind = null;
  if (isIOS && !standalone) kind = 'install';
  else if (pushReady && Notification.permission === 'default') {
    const info = await api('/api/push/key').catch(() => null);
    const sub = await navigator.serviceWorker.ready.then((r) => r.pushManager.getSubscription()).catch(() => null);
    if (info?.configured && !sub) kind = 'push';
  }
  if (!kind) return;
  askedThisSession = true;
  await new Promise((r) => setTimeout(r, 4000));
  if (!sheet.hidden || document.querySelector('.ask')) return; // don't cover something you're doing
  const later = () => { store.set(ASK_KEY, JSON.stringify({ count: (rec.count || 0) + 1, last: Date.now() })); close(); };
  const done = () => { store.set(ASK_KEY, JSON.stringify({ count: ASK_MAX, last: Date.now() })); close(); };
  const el = h('div', { class: 'ask', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'ask-title' });
  const close = () => { el.classList.add('out'); setTimeout(() => el.remove(), 250); };
  const bell = h('span', { class: 'ask-ic', 'aria-hidden': 'true' });
  bell.innerHTML = kind === 'push'
    ? '<svg viewBox="0 0 24 24"><path d="M6 9a6 6 0 1 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9M10 20a2 2 0 0 0 4 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>'
    : '<svg viewBox="0 0 24 24"><path d="M12 3v12M7.5 7.5 12 3l4.5 4.5M5 12v8h14v-8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>';
  const card = kind === 'push'
    ? [bell, h('h2', { id: 'ask-title' }, 'Know when a founder replies'),
       h('p', {}, 'Cold Start can notify you about replies, the best time to DM each founder, your daily leads, and anything that needs you.'),
       h('div', { class: 'ask-actions' },
         h('button', { class: 'btn primary big block', type: 'button', onclick: async (e) => { if (await enablePush(e.currentTarget)) done(); else later(); } }, 'Turn on notifications'),
         h('button', { class: 'btn ghost block', type: 'button', onclick: later }, 'Not now'))]
    : [bell, h('h2', { id: 'ask-title' }, 'Add Cold Start to your Home Screen'),
       h('p', {}, 'It opens full screen like an app, and it can send you notifications when a founder replies.'),
       h('ol', { class: 'ask-steps' },
         h('li', {}, 'Tap the ', h('b', {}, 'Share'), ' button in Safari.'),
         h('li', {}, 'Choose ', h('b', {}, 'Add to Home Screen'), ', then ', h('b', {}, 'Add'), '.'),
         h('li', {}, 'Open Cold Start from your Home Screen and sign in.')),
       h('div', { class: 'ask-actions' },
         h('button', { class: 'btn primary big block', type: 'button', onclick: later }, 'Got it'))];
  el.append(h('div', { class: 'ask-backdrop', onclick: later }), h('div', { class: 'ask-card' }, card));
  document.body.append(el);
  el.querySelector('.ask-card button')?.focus();
}

// ---------- install prompt ----------
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; });
function installButton() {
  if (window.matchMedia('(display-mode: standalone)').matches) return h('span', { class: 'pill good' }, 'Installed');
  if (!deferredInstall) return h('span', { class: 'small muted' }, 'To install: browser menu → Add to Home screen');
  return h('button', { class: 'btn primary', type: 'button', onclick: async () => { deferredInstall.prompt(); deferredInstall = null; } }, 'Install app');
}

// ---------- badges ----------
function updateBadges(s) {
  const q = s.counts.queued || 0;
  document.querySelectorAll('[data-badge="review"]').forEach((b) => { b.hidden = !q; b.textContent = q > 99 ? '99+' : q; });
  document.querySelectorAll('[data-badge="replies"]').forEach((b) => { b.hidden = !s.unread_replies; b.textContent = s.unread_replies; });
  // Red number on the app icon: unread replies (iPhone: the installed app).
  if (navigator.setAppBadge) (s.unread_replies ? navigator.setAppBadge(s.unread_replies) : navigator.clearAppBadge()).catch(() => {});
}
let badgeTimer;
function updateBadgesSoon() { clearTimeout(badgeTimer); badgeTimer = setTimeout(() => api('/api/summary').then(updateBadges).catch(() => {}), 1200); }

// ---------- router ----------
const TITLES = { today: 'Today', review: 'Review', leads: 'Leads', replies: 'Inbox', stats: 'Stats', setup: 'Setup' };
// The user chip in the top bar: name and role from Setup.
async function fillMe() {
  try {
    if (!state.settings) state.settings = (await api('/api/settings')).settings;
    const s = state.settings;
    document.getElementById('me-name').textContent = s.my_name || state.me?.name || 'You';
    document.getElementById('me-role').textContent = s.my_role ? s.my_role[0].toUpperCase() + s.my_role.slice(1) : 'Set up your profile';
    const av = document.getElementById('me-av');
    if (state.me?.picture) av.replaceChildren(h('img', { src: state.me.picture, alt: '', referrerpolicy: 'no-referrer' }));
    else av.textContent = (s.my_name || state.me?.name || 'Y').trim()[0].toUpperCase();
  } catch { /* signed out */ }
}
// Phone: the sidebar opens as a drawer.
function setSide(open) {
  document.body.classList.toggle('side-open', open);
  document.getElementById('side-scrim').hidden = !open;
  document.getElementById('menu').setAttribute('aria-expanded', String(open));
}
document.getElementById('menu').addEventListener('click', () => setSide(!document.body.classList.contains('side-open')));
document.getElementById('side-scrim').addEventListener('click', () => setSide(false));
// Top search: jumps to Leads with the query.
document.getElementById('top-search').addEventListener('submit', (e) => {
  e.preventDefault();
  state.leadsQuery = document.getElementById('top-q').value.trim();
  if (location.hash === '#leads') route(); else location.hash = '#leads';
});

const ROUTES = { today: renderToday, review: renderReview, leads: renderLeads, replies: renderReplies, stats: renderStats, setup: renderSetup };
async function route() {
  if (!state.authed) {
    // A Google session cookie or a saved access key: ask the server who we are.
    try { state.me = await api('/api/me'); state.authed = true; } catch { return; }
  }
  setSignedIn(true);
  // Deep links from notifications: #replies/<outreach id> opens that thread, #leads/picks opens Leads on My picks.
  const [tab0, arg] = (location.hash.slice(1) || 'today').split('/');
  const tab = tab0 || 'today';
  if (tab === 'leads' && arg === 'picks') { state.picks = true; store.set('picks', '1'); }
  const fn = ROUTES[tab] || renderToday;
  document.getElementById('top-title').textContent = TITLES[tab] || 'Today';
  setSide(false);
  fillMe();
  document.querySelectorAll('a[data-tab]').forEach((a) => { if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  closeSheet();
  window.scrollTo(0, 0);
  try {
    await fn();
    if (tab === 'replies' && /^\d+$/.test(arg || '')) openThread({ outreach: { id: Number(arg) }, company: {} });
  } catch (e) {
    if (state.authed) mount(h('div', { class: 'panel empty' }, h('h2', {}, 'Could not load this page'), h('p', {}, e.message), h('button', { class: 'btn', onclick: route }, 'Try again')));
  }
  if (tab !== 'today' && state.authed) updateBadgesSoon();
  maybeAskForNotifications().catch(() => {});
}
window.addEventListener('hashchange', route);
document.getElementById('refresh').addEventListener('click', async (e) => {
  const b = e.currentTarget; b.classList.add('spin');
  await route(); b.classList.remove('spin');
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
route();
