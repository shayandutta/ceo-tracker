// Sign in with Google, for one person (or a short allow-list), plus 30-day sessions in D1.
//
// Flow: GET /auth/google -> Google consent (openid email profile) -> GET /auth/callback?code&state
//   -> exchange the code with the client secret -> read the verified email from Google's userinfo endpoint
//   -> if the email is in ALLOWED_EMAILS, create a session and set an HttpOnly cookie.
// Only a SHA-256 of the session token is stored, so a database leak can't be replayed as a login.
//
// Secrets: GOOGLE_WEB_CLIENT_ID, GOOGLE_WEB_CLIENT_SECRET (a "Web application" OAuth client whose redirect URI
// is <your url>/auth/callback) and ALLOWED_EMAILS (comma separated). APP_TOKEN keeps working as a Bearer key for
// Claude Code's MCP server and as a fallback sign-in.

import { GMAIL_SCOPES, finishGmailConnect } from './gmail-connect.js';

export const SESSION_COOKIE = 'cs_session';
const STATE_COOKIE = 'cs_oauth_state';
const SESSION_DAYS = 30;

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomToken = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));
async function sha256(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return b64url(new Uint8Array(d));
}

export function readCookie(req, name) {
  const raw = req.headers.get('Cookie') || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}
function cookie(url, name, value, maxAge) {
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}
const redirect = (to, cookies = []) => {
  const h = new Headers({ Location: to, 'Cache-Control': 'no-store' });
  for (const c of cookies) h.append('Set-Cookie', c);
  return new Response(null, { status: 302, headers: h });
};
// Tolerant of how the value was pasted: quotes, <angle brackets>, "Name <a@b>", commas, semicolons or spaces.
const allowed = (env) => (String(env.ALLOWED_EMAILS || '').toLowerCase().match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g) || []);
export const googleConfigured = (env) => Boolean(env.GOOGLE_WEB_CLIENT_ID && env.GOOGLE_WEB_CLIENT_SECRET && allowed(env).length);

// The session behind this request, or null. Expired sessions are removed when seen.
export async function sessionFor(req, env) {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return null;
  const row = await env.DB.prepare('SELECT id, email, name, picture, expires_at FROM sessions WHERE id = ?1').bind(await sha256(token)).first();
  if (!row) return null;
  if (row.expires_at < new Date().toISOString()) {
    await env.DB.prepare('DELETE FROM sessions WHERE id = ?1').bind(row.id).run();
    return null;
  }
  if (!allowed(env).includes(String(row.email).toLowerCase())) return null; // removed from the allow-list
  return row;
}

// /auth/* routes. Returns a Response, or null if the path isn't an auth route.
export async function authRoute(req, env, url) {
  const p = url.pathname;
  const back = (msg) => redirect(`/?auth_error=${encodeURIComponent(msg)}#signin`, [cookie(url, STATE_COOKIE, '', 0)]);

  if (p === '/auth/google' && req.method === 'GET') {
    if (!googleConfigured(env)) return back('Google sign-in is not set up on the server yet. Use your access key.');
    const state = randomToken(18);
    const q = new URLSearchParams({
      client_id: String(env.GOOGLE_WEB_CLIENT_ID).trim(),
      redirect_uri: `${url.origin}/auth/callback`,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      prompt: 'select_account',
    });
    return redirect(`https://accounts.google.com/o/oauth2/v2/auth?${q}`, [cookie(url, STATE_COOKIE, state, 600)]);
  }

  // Connect Gmail: same client and callback; a "g." state marks it. Needs a signed-in session.
  if (p === '/auth/gmail' && req.method === 'GET') {
    const gback = (msg) => redirect(`/?gmail_error=${encodeURIComponent(msg)}#setup`);
    if (!(await sessionFor(req, env))) return gback('Sign in with Google first, then connect Gmail.');
    if (!env.TOKEN_ENC_KEY) return gback('The server is missing TOKEN_ENC_KEY.');
    const state = `g.${randomToken(18)}`;
    const q = new URLSearchParams({
      client_id: String(env.GOOGLE_WEB_CLIENT_ID).trim(),
      redirect_uri: `${url.origin}/auth/callback`,
      response_type: 'code',
      scope: ['openid', 'email', 'profile', ...GMAIL_SCOPES].join(' '),
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state,
    });
    return redirect(`https://accounts.google.com/o/oauth2/v2/auth?${q}`, [cookie(url, STATE_COOKIE, state, 600)]);
  }

  if (p === '/auth/callback' && req.method === 'GET') {
    const isGmail = String(url.searchParams.get('state') || '').startsWith('g.');
    if (url.searchParams.get('error')) return isGmail ? redirect('/?gmail_error=Gmail%20connection%20was%20cancelled.#setup', [cookie(url, STATE_COOKIE, '', 0)]) : back('Google sign-in was cancelled.');
    const state = url.searchParams.get('state');
    const code = url.searchParams.get('code');
    if (!state || !code || state !== readCookie(req, STATE_COOKIE)) return back('That sign-in link expired. Try again.');
    const tok = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: String(env.GOOGLE_WEB_CLIENT_ID).trim(), client_secret: env.GOOGLE_WEB_CLIENT_SECRET,
        redirect_uri: `${url.origin}/auth/callback`, grant_type: 'authorization_code',
      }),
    }).then((r) => r.json()).catch(() => ({}));
    if (!tok.access_token) {
      // Google's reason, never a secret: invalid_client = wrong or disabled client secret / ID mismatch,
      // redirect_uri_mismatch = the callback URL isn't on the OAuth client, invalid_grant = the code expired or was reused.
      const why = String(tok.error || 'no_token').replace(/[^a-z_]/gi, '').slice(0, 40);
      console.log(`google token exchange failed: ${why} ${String(tok.error_description || '').slice(0, 160)}`);
      const hint = {
        invalid_client: 'the client secret on the server does not match the Google OAuth client. Set GOOGLE_WEB_CLIENT_SECRET to that client\'s current secret.',
        unauthorized_client: 'this OAuth client is not allowed to sign in here. Check it is a Web application client.',
        redirect_uri_mismatch: `add ${url.origin}/auth/callback to the client's Authorized redirect URIs.`,
        invalid_grant: 'the sign-in code expired. Try again.',
      }[why] || 'try again.';
      return back(`Google did not accept the sign-in (${why}): ${hint}`);
    }
    if (isGmail) {
      const s = await sessionFor(req, env);
      if (!s) return redirect('/?gmail_error=Sign%20in%20again%2C%20then%20connect%20Gmail.#setup', [cookie(url, STATE_COOKIE, '', 0)]);
      const r = await finishGmailConnect(env, tok, s.email);
      return redirect(r.error ? `/?gmail_error=${encodeURIComponent(r.error)}#setup` : `/?gmail=${encodeURIComponent(r.email)}#setup`, [cookie(url, STATE_COOKIE, '', 0)]);
    }
    const me = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${tok.access_token}` } })
      .then((r) => r.json()).catch(() => ({}));
    const email = String(me.email || '').toLowerCase();
    if (!email || me.email_verified !== true) return back('That Google account has no verified email.');
    if (!allowed(env).includes(email)) return back(`${email} can't use this app. Sign in with the account you set up.`);

    const token = randomToken(32);
    const now = new Date();
    const expires = new Date(now.getTime() + SESSION_DAYS * 864e5).toISOString();
    await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?1').bind(now.toISOString()).run();
    await env.DB.prepare('INSERT INTO sessions (id, email, name, picture, user_agent, created_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)')
      .bind(await sha256(token), email, me.name || null, me.picture || null, (req.headers.get('User-Agent') || '').slice(0, 200), now.toISOString(), expires).run();
    return redirect('/#today', [cookie(url, SESSION_COOKIE, token, SESSION_DAYS * 86400), cookie(url, STATE_COOKIE, '', 0)]);
  }

  if (p === '/auth/logout' && req.method === 'POST') {
    const token = readCookie(req, SESSION_COOKIE);
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE id = ?1').bind(await sha256(token)).run();
    return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json', 'Set-Cookie': cookie(url, SESSION_COOKIE, '', 0) } });
  }

  if (p === '/auth/logout-all' && req.method === 'POST') {
    const s = await sessionFor(req, env);
    if (!s) return new Response(JSON.stringify({ error: 'Not signed in.' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
    await env.DB.prepare('DELETE FROM sessions WHERE email = ?1').bind(s.email).run();
    return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json', 'Set-Cookie': cookie(url, SESSION_COOKIE, '', 0) } });
  }
  return null;
}
