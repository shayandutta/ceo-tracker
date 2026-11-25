// Minimal Gmail API client for a single personal account (OAuth refresh token).

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';

import { unseal, markGmailRevoked } from './gmail-connect.js';

// Connected in the app (env._gmailRow, see withGmail) or the older secrets setup.
export function gmailConfigured(env) {
  if (env._gmailRow && env.FROM_EMAIL) return true;
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REFRESH_TOKEN && env.FROM_EMAIL);
}

export async function getAccessToken(env) {
  const fromApp = Boolean(env._gmailRow);
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fromApp ? {
      client_id: String(env.GOOGLE_WEB_CLIENT_ID).trim(),
      client_secret: String(env.GOOGLE_WEB_CLIENT_SECRET).trim(),
      refresh_token: await unseal(env, env._gmailRow.refresh_enc),
      grant_type: 'refresh_token',
    } : {
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: env.GOOGLE_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    if (fromApp && data.error === 'invalid_grant') await markGmailRevoked(env);
    throw new Error(fromApp
      ? `Gmail sign-in failed (${data.error || res.status}). Reconnect Gmail in Setup.`
      : `Gmail sign-in failed (${data.error || res.status}). Run "npm run gmail:auth" again and update GOOGLE_REFRESH_TOKEN.`);
  }
  return data.access_token;
}

function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const utf8 = (s) => new TextEncoder().encode(s);
const b64url = (s) => b64(utf8(s)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const encodeHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(utf8(s))}?=`);

function buildMime({ from, fromName, to, subject, body, inReplyTo }) {
  const headers = [
    `From: ${fromName ? `${encodeHeader(fromName)} <${from}>` : from}`,
    `To: ${to}`,
    `Subject: ${encodeHeader(subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
  ];
  if (inReplyTo) headers.push(`In-Reply-To: ${inReplyTo}`, `References: ${inReplyTo}`);
  const bodyB64 = b64(utf8(body.replace(/\r?\n/g, '\r\n'))).replace(/(.{76})/g, '$1\r\n');
  return headers.join('\r\n') + '\r\n\r\n' + bodyB64;
}

async function gmail(token, path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  if (res.status === 404) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Gmail ${res.status}: ${data?.error?.message || 'request failed'}`);
  return data;
}

export async function sendMail(env, token, { to, subject, body, threadId, inReplyTo }) {
  const raw = b64url(buildMime({ from: env.FROM_EMAIL, fromName: env.FROM_NAME, to, subject, body, inReplyTo }));
  const sent = await gmail(token, '/messages/send', {
    method: 'POST',
    body: JSON.stringify(threadId ? { raw, threadId } : { raw }),
  });
  // Fetch the RFC Message-ID so the follow-up can thread properly in the recipient's inbox.
  let messageIdHeader = null;
  try {
    const meta = await gmail(token, `/messages/${sent.id}?format=metadata&metadataHeaders=Message-ID`);
    messageIdHeader = meta?.payload?.headers?.find((h) => h.name.toLowerCase() === 'message-id')?.value || null;
  } catch { /* threading still works via threadId */ }
  return { id: sent.id, threadId: sent.threadId, messageIdHeader };
}

// Bounce notices sometimes land outside the original thread; read recent ones directly.
export async function recentBounceSnippets(token, max = 8) {
  const q = encodeURIComponent('from:(mailer-daemon OR postmaster) newer_than:3d');
  const list = await gmail(token, `/messages?q=${q}&maxResults=${max}`);
  const out = [];
  for (const m of list?.messages || []) {
    const d = await gmail(token, `/messages/${m.id}?format=metadata`);
    if (d?.snippet) out.push(d.snippet);
  }
  return out;
}

const BOUNCE_FROM = /mailer-daemon|postmaster|mail delivery/i;
const BOUNCE_TEXT = /address not found|wasn.t delivered|couldn.t be delivered|delivery (status|incomplete|has failed)|undeliverable|does not exist|no such user|recipient rejected/i;
const OPT_OUT = /^\s*(no\b|nope|not interested|unsubscribe|remove me|please remove|stop\b|not hiring)/i;

// Looks at a thread and reports: none | replied | bounced, plus whether they opted out.
export async function inspectThread(env, token, threadId) {
  const t = await gmail(token, `/threads/${threadId}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`);
  if (!t) return { state: 'missing' };
  const me = env.FROM_EMAIL.toLowerCase();
  for (const m of t.messages || []) {
    const from = (m.payload?.headers || []).find((h) => h.name.toLowerCase() === 'from')?.value || '';
    if (from.toLowerCase().includes(me)) continue;
    const snippet = (m.snippet || '').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    if (BOUNCE_FROM.test(from) || BOUNCE_TEXT.test(snippet)) return { state: 'bounced', snippet };
    return { state: 'replied', snippet, optOut: OPT_OUT.test(snippet), at: new Date(Number(m.internalDate)).toISOString() };
  }
  return { state: 'none' };
}

// ---------- full threads, for reading and replying inside the app ----------
const header = (m, name) => (m.payload?.headers || []).find((h) => h.name.toLowerCase() === name)?.value || '';
function decodeB64url(data) {
  const bin = atob(String(data || '').replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
// First text/plain part; text/html (tags stripped) only when there is no plain text.
function bodyText(payload) {
  let plain = null, html = null;
  const walk = (p) => {
    if (!p) return;
    if (p.mimeType === 'text/plain' && p.body?.data && plain === null) plain = decodeB64url(p.body.data);
    else if (p.mimeType === 'text/html' && p.body?.data && html === null) html = decodeB64url(p.body.data);
    for (const c of p.parts || []) walk(c);
  };
  walk(payload);
  if (plain !== null) return plain;
  if (html !== null) {
    return html.replace(/<(br|\/p|\/div|\/li)[^>]*>/gi, '\n').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"');
  }
  return '';
}
// Splits "the new text" from the quoted history ("On ... wrote:" and "> " lines) so the app can fold it away.
function splitQuoted(text) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  let cut = lines.findIndex((l, i) => /^On .+wrote:\s*$/i.test(l) || (/^On .+/.test(l) && /wrote:\s*$/i.test(lines[i + 1] || '')) || /^-{2,}\s*Original Message/i.test(l) || (i > 0 && /^From: .+/.test(l) && /^(Sent|Date): /i.test(lines[i + 1] || '')));
  if (cut === -1) { cut = lines.findIndex((l) => /^>/.test(l)); }
  const main = (cut === -1 ? lines : lines.slice(0, cut)).join('\n').trim();
  const quoted = cut === -1 ? '' : lines.slice(cut).join('\n').trim();
  return { main: main || String(text).trim(), quoted };
}

export async function getThread(env, token, threadId) {
  const t = await gmail(token, `/threads/${threadId}?format=full`);
  if (!t) return null;
  const me = env.FROM_EMAIL.toLowerCase();
  return (t.messages || []).map((m) => {
    const from = header(m, 'from');
    const { main, quoted } = splitQuoted(bodyText(m.payload));
    return {
      id: m.id,
      from,
      to: header(m, 'to'),
      subject: header(m, 'subject'),
      message_id: header(m, 'message-id'),
      date: new Date(Number(m.internalDate)).toISOString(),
      mine: from.toLowerCase().includes(me),
      text: main.slice(0, 20000),
      quoted: quoted.slice(0, 20000),
    };
  });
}
