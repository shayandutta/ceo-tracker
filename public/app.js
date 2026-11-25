// Cold Start PWA. No framework: a tiny element builder, hash routing, and fetch calls to /api.

const TOKEN_KEY = 'coldstart.token';
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

const state = { token: store.get(TOKEN_KEY), summary: null, settings: null, leadsFilter: '', leadsQuery: '', minScore: null, picks: store.get('picks') === '1' };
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
const mount = (...nodes) => { view.replaceChildren(...nodes); };

// ---------- api ----------
async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: { Authorization: `Bearer ${state.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("You're offline. Check your connection and pull to refresh.");
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { store.del(TOKEN_KEY); state.token = null; renderLogin(data.error); throw new Error(data.error || 'Signed out'); }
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
  return h('div', { class: `postmark ${cls} ${small ? 'sm' : ''}`, title: `Match score ${score} of 100` }, h('b', {}, Math.round(score)), h('small', {}, 'match'));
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
      h('div', { style: 'min-width:0' },
        o ? statusPill(o.status) : null,
        h('h2', { style: 'margin-top:8px' }, c.name),
        c.one_liner && h('p', { class: 'one' }, c.one_liner)),
      postmark(c.score)),
    chips, reasons,
    o?.draft_angle && h('p', { class: 'angle small' }, h('b', {}, 'Angle: '), o.draft_angle),
    rolesEl, contactEl, letterEl, linkedinEl(item.people || []), links,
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
// LinkedIn: open the profile, paste the drafted note, then mark where you are with each person.
const LI_STEPS = [['requested', 'Request sent'], ['connected', 'Connected'], ['messaged', 'Messaged']];
async function copyText(text, msg) {
  try { await navigator.clipboard.writeText(text); toast(msg); }
  catch { toast('Copy failed. Long-press the text to copy it.', true); }
}
function linkedinEl(people) {
  if (!people.length) return null;
  return h('div', { class: 'stack li', style: 'gap:10px' },
    h('div', { class: 'eyebrow' }, 'LinkedIn'),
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
        p.li_note
          ? [h('p', { class: 'li-text small' }, p.li_note),
             h('div', { class: 'row' },
               h('button', { class: 'btn primary', onclick: () => copyText(p.li_note, 'Note copied. Paste it in "Add a note".') }, `Copy note (${p.li_note.length})`),
               p.li_message && h('button', { class: 'btn', onclick: () => copyText(p.li_message, 'Message copied') }, 'Copy message for after they accept'))]
          : h('p', { class: 'hint small muted', style: 'margin:0' }, 'No note drafted yet. Run /mcp__cold-start__draft_picks in Claude Code.'),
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

function renderLogin(msg) {
  document.getElementById('tabbar').hidden = true;
  const key = h('input', { type: 'password', id: 'access-key', autocomplete: 'current-password', placeholder: 'Your access key' });
  const go = async (e) => {
    e.preventDefault();
    state.token = key.value.trim();
    try {
      await api('/api/summary');
      store.set(TOKEN_KEY, state.token);
      document.getElementById('tabbar').hidden = false;
      route();
    } catch (err) { toast(err.message, true); }
  };
  mount(h('div', { class: 'login' }, h('form', { class: 'panel', onsubmit: go },
    h('div', { class: 'eyebrow' }, 'Private app'),
    h('h1', { style: 'font-size:26px' }, 'Sign in to Cold Start'),
    h('p', { class: 'sub' }, 'Enter the access key you set as APP_TOKEN when you deployed. This phone will remember it.'),
    msg && h('p', { class: 'small', style: 'color:var(--bad);margin:0' }, msg),
    key,
    h('button', { class: 'btn primary big', type: 'submit' }, 'Sign in'))));
  key.focus();
}

const STATE_COPY = {
  sending: ['Sending', 'live', (s) => `Emails go out every 15 minutes until ${pad(s.window.end)}:00 (${tzShort(s.window.timezone)}).`],
  outside_window: ['Waiting for the sending window', 'paused', (s) => `It's ${s.window.local_time} ${s.window.weekday} in ${tzShort(s.window.timezone)}. Sending runs ${pad(s.window.start)}:00–${pad(s.window.end)}:00.`],
  cap_reached: ['Done for today', 'paused', (s) => `You hit today's limit of ${s.daily_cap}. Sending resumes tomorrow.`],
  paused: ['Paused', 'paused', () => 'Nothing will be sent until you resume.'],
  no_gmail: ['Gmail not connected', 'off', () => 'Add the Gmail secrets to the Worker (see the README), then come back.'],
  no_profile: ['Finish your profile', 'off', (s) => `Add ${s.missing_profile.join(', ')} in Setup. Nothing is sent until then.`],
};
const pad = (n) => String(n).padStart(2, '0');
const tzShort = (tz) => tz.split('/').pop().replace(/_/g, ' ');

async function renderToday() {
  mount(h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }));
  const s = await api('/api/summary');
  state.summary = s;
  updateBadges(s);
  const [title, dot, desc] = STATE_COPY[s.state] || STATE_COPY.paused;
  const pct = Math.min(100, Math.round((s.sent_today / Math.max(1, s.daily_cap)) * 100));
  const toggle = h('button', {
    class: `btn big block ${s.paused ? 'primary' : ''}`,
    onclick: (e) => act(e.currentTarget, async () => { await api('/api/settings', { method: 'PUT', body: { paused: !s.paused } }); renderToday(); }, s.paused ? 'Sending resumed' : 'Paused'),
  }, s.paused ? 'Resume sending' : 'Pause sending');

  const waiting = s.counts.queued || 0;
  const approved = s.counts.approved || 0;

  mount(
    h('div', { class: 'page-head' }, h('div', {},
      h('div', { class: 'eyebrow' }, new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })),
      h('h1', {}, 'Today'))),
    h('section', { class: 'status-card' },
      h('div', { class: 'status-line' }, h('span', { class: `status-dot ${dot}` }), h('span', { class: 'status-title' }, title)),
      h('p', { class: 'sub', style: 'margin:0' }, desc(s)),
      h('div', { class: 'stack', style: 'gap:6px' },
        h('div', { class: 'row small' }, h('span', { class: 'num' }, `${s.sent_today} / ${s.daily_cap}`), h('span', { class: 'muted' }, 'emails sent today'),
          h('span', { class: 'spacer' }), h('span', { class: 'pill plain' }, s.auto_send ? 'Auto-send on' : 'You approve each email')),
        h('div', { class: 'meter', role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i', { style: `width:${pct}%` }))),
      s.state === 'no_profile' ? h('a', { class: 'btn big block primary', href: '#setup' }, 'Finish setup')
        : s.state !== 'no_gmail' ? toggle : h('a', { class: 'btn big block', href: '#setup' }, 'Open setup')),
    h('section', { class: 'stats' },
      h('a', { class: 'stat', href: '#review' }, h('span', { class: 'v' }, waiting), h('span', { class: 'k' }, 'waiting for your review')),
      h('a', { class: 'stat', href: '#leads', onclick: () => { state.leadsFilter = 'approved'; } }, h('span', { class: 'v' }, approved), h('span', { class: 'k' }, 'approved, sending soon')),
      h('a', { class: 'stat', href: '#replies' }, h('span', { class: 'v' }, s.replies_total), h('span', { class: 'k' }, `replies · ${s.replies_week} this week`)),
      h('div', { class: 'stat' }, h('span', { class: 'v' }, s.contacted ? `${Math.round(s.reply_rate * 100)}%` : '–'), h('span', { class: 'k' }, `reply rate · ${s.contacted} emailed`))),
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
      postmark(it.company.score, true),
      h('div', { style: 'min-width:0' },
        h('div', { class: 'n' }, it.company.name, it.company.pick ? h('span', { class: 'pick-dot', title: 'My pick' }, ' ★') : null,
          it.outreach?.drafted_at ? h('span', { class: 'pick-dot', title: 'Tailored draft' }, ' ✎') : null,
          it.people?.length ? h('span', { class: 'muted small', title: 'Founders on LinkedIn' }, ` · in ${it.people.length}`) : null),
        h('div', { class: 'm' }, [it.company.team_size ? `${it.company.team_size} people` : null, pay(it.company), it.company.one_liner].filter(Boolean).join(' · '))),
      statusPill(it.outreach?.status)));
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

async function renderReplies() {
  mount(h('div', { class: 'skeleton' }));
  const r = await api('/api/replies');
  const replied = r.items.filter((it) => it.outreach.status === 'replied');
  const bounced = r.items.filter((it) => it.outreach.status === 'bounced');
  const row = (it) => h('button', { class: 'list-item', onclick: () => openSheet(it, renderReplies) },
    h('div', { class: 'avatar', 'aria-hidden': 'true' }, (it.contact?.first_name || it.company.name)[0].toUpperCase()),
    h('div', { style: 'min-width:0' },
      h('div', { class: 'n' }, `${it.contact?.first_name || ''} · ${it.company.name}`),
      h('div', { class: 'm' }, it.outreach.reply_snippet || 'Open in Gmail to read')),
    h('span', { class: 'small muted' }, ago(it.outreach.replied_at || it.outreach.updated_at)));
  mount(
    h('div', { class: 'page-head' }, h('div', {}, h('div', { class: 'eyebrow' }, 'Checked every 30 minutes'), h('h1', {}, 'Replies'))),
    replied.length ? h('div', { class: 'list' }, replied.map(row))
      : h('div', { class: 'panel empty' }, h('h2', {}, 'No replies yet'), h('p', {}, 'Founders usually answer within 2–5 days. Follow-ups stop automatically when someone replies.')),
    bounced.length ? h('div', { class: 'stack' }, h('div', { class: 'eyebrow' }, `${bounced.length} bounced (address blocked automatically)`), h('div', { class: 'list' }, bounced.map(row))) : null,
  );
}

// ---------- Setup ----------
const VAR_LIST = ['first_name', 'company', 'one_liner', 'role_hint', 'my_name', 'my_role', 'years_experience', 'my_stack', 'my_highlight', 'resume_link', 'github', 'linkedin', 'portfolio'];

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
      h('h2', { class: 'section-title' }, 'Sending'),
      toggle('auto_send', 'Send without my approval', 'When on, the best leads above the minimum score go out automatically.'),
      h('div', { class: 'grid-2' },
        num('daily_cap', 'Emails per day', 'Keep it under 40 to protect your Gmail', { min: 1, max: 80 }),
        num('min_score', 'Minimum match score', '0–100', { min: 0, max: 100 })),
      text('timezone', 'Sending time zone', 'Use the founders\' time zone, for example America/New_York or Asia/Kolkata'),
      h('div', { class: 'grid-2' }, num('window_start', 'Start hour', null, { min: 0, max: 23 }), num('window_end', 'End hour', null, { min: 1, max: 24 })),
      toggle('weekdays_only', 'Weekdays only'),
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
      h('h2', { class: 'section-title' }, 'This phone'),
      h('div', { class: 'row' },
        h('button', { class: 'btn', type: 'button', onclick: () => { store.del(TOKEN_KEY); state.token = null; renderLogin(); } }, 'Sign out'),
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

  mount(h('div', { class: 'page-head' }, h('div', {}, h('div', { class: 'eyebrow' }, 'Profile, email and limits'), h('h1', {}, 'Setup'))), form);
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
  const rb = document.getElementById('review-badge');
  const q = s.counts.queued || 0;
  rb.hidden = !q; rb.textContent = q > 99 ? '99+' : q;
  const pb = document.getElementById('reply-badge');
  pb.hidden = !s.replies_week; pb.textContent = s.replies_week;
}
let badgeTimer;
function updateBadgesSoon() { clearTimeout(badgeTimer); badgeTimer = setTimeout(() => api('/api/summary').then(updateBadges).catch(() => {}), 1200); }

// ---------- router ----------
const ROUTES = { today: renderToday, review: renderReview, leads: renderLeads, replies: renderReplies, setup: renderSetup };
async function route() {
  if (!state.token) return renderLogin();
  document.getElementById('tabbar').hidden = false;
  const tab = (location.hash.slice(1) || 'today');
  const fn = ROUTES[tab] || renderToday;
  document.querySelectorAll('.tabbar a').forEach((a) => { if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  closeSheet();
  window.scrollTo(0, 0);
  try { await fn(); } catch (e) {
    if (state.token) mount(h('div', { class: 'panel empty' }, h('h2', {}, 'Could not load this page'), h('p', {}, e.message), h('button', { class: 'btn', onclick: route }, 'Try again')));
  }
  if (tab !== 'today' && state.token) updateBadgesSoon();
}
window.addEventListener('hashchange', route);
document.getElementById('refresh').addEventListener('click', async (e) => {
  const b = e.currentTarget; b.classList.add('spin');
  await route(); b.classList.remove('spin');
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
route();
