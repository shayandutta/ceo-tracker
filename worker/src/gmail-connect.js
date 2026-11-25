// "Connect Gmail" from the app: Google consent for gmail.send + gmail.readonly with the same web OAuth client as
// sign-in, then the refresh token is stored in D1 encrypted with AES-GCM (key: the TOKEN_ENC_KEY secret).
// No terminal, no refresh tokens in Cloudflare secrets. The old secrets setup (GOOGLE_REFRESH_TOKEN etc.) still
// works and is used when no account is connected in the app.
//
// Google rules: gmail.readonly is a restricted scope. Until the app is verified, Google shows an "unverified app"
// warning and allows up to 100 users. Fine for the owner and a few friends; public use needs verification.

export const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/gmail.readonly'];

const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function encKey(env) {
  if (!env.TOKEN_ENC_KEY) throw new Error('TOKEN_ENC_KEY is not set on the server.');
  return crypto.subtle.importKey('raw', unb64(env.TOKEN_ENC_KEY), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function seal(env, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await encKey(env), new TextEncoder().encode(text));
  return `${b64(iv)}.${b64(ct)}`;
}
export async function unseal(env, sealed) {
  const [iv, ct] = String(sealed).split('.');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await encKey(env), unb64(ct));
  return new TextDecoder().decode(pt);
}

// Adds the connected account to a copy of env (FROM_EMAIL, FROM_NAME, _gmailRow) for this request or cron run.
export async function withGmail(env) {
  if (env.GOOGLE_REFRESH_TOKEN && env.FROM_EMAIL) return env; // the secrets setup wins when present
  const row = await env.DB.prepare("SELECT email, name, refresh_enc, status FROM gmail_accounts WHERE status = 'ok' ORDER BY connected_at DESC LIMIT 1").first().catch(() => null);
  if (!row) return env;
  return { ...env, FROM_EMAIL: row.email, FROM_NAME: env.FROM_NAME || row.name || '', _gmailRow: row };
}

export async function gmailStatus(env) {
  const row = await env.DB.prepare('SELECT email, name, status, connected_at FROM gmail_accounts ORDER BY connected_at DESC LIMIT 1').first().catch(() => null);
  return {
    connected: Boolean(row && row.status === 'ok') || Boolean(env.GOOGLE_REFRESH_TOKEN && env.FROM_EMAIL),
    email: row?.email || env.FROM_EMAIL || null,
    name: row?.name || null,
    status: row?.status || (env.GOOGLE_REFRESH_TOKEN ? 'ok' : null), // ok | revoked
    source: row ? 'app' : env.GOOGLE_REFRESH_TOKEN ? 'secrets' : null,
    can_connect: Boolean(env.GOOGLE_WEB_CLIENT_ID && env.GOOGLE_WEB_CLIENT_SECRET && env.TOKEN_ENC_KEY),
    connected_at: row?.connected_at || null,
  };
}

// Called from /auth/callback when the state says this was a Gmail connect. tok = Google's token response.
export async function finishGmailConnect(env, tok, ownerEmail) {
  const granted = String(tok.scope || '').split(/\s+/);
  const missing = GMAIL_SCOPES.filter((s) => !granted.includes(s));
  if (missing.length) return { error: 'Allow both Gmail permissions (send email, and read the replies) and try again.' };
  if (!tok.refresh_token) return { error: 'Google did not return a lasting connection. Remove Cold Start from your Google account permissions and connect again.' };
  const me = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${tok.access_token}` } }).then((r) => r.json()).catch(() => ({}));
  const email = String(me.email || '').toLowerCase();
  if (!email) return { error: 'Google did not share the Gmail address. Try again.' };
  const now = new Date().toISOString();
  // One sending account for now (single user); connecting another one replaces it.
  await env.DB.prepare('DELETE FROM gmail_accounts WHERE email != ?1').bind(email).run();
  await env.DB.prepare(`INSERT INTO gmail_accounts (email, name, refresh_enc, scopes, owner_email, status, connected_at)
    VALUES (?1, ?2, ?3, ?4, ?5, 'ok', ?6)
    ON CONFLICT(email) DO UPDATE SET name = excluded.name, refresh_enc = excluded.refresh_enc, scopes = excluded.scopes,
      owner_email = excluded.owner_email, status = 'ok', connected_at = excluded.connected_at`)
    .bind(email, me.name || null, await seal(env, tok.refresh_token), granted.join(' '), ownerEmail || null, now).run();
  return { email };
}

export async function disconnectGmail(env) {
  const rows = (await env.DB.prepare('SELECT email, refresh_enc FROM gmail_accounts').all()).results;
  for (const r of rows) {
    try {
      const token = await unseal(env, r.refresh_enc);
      await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: 'POST' });
    } catch { /* already revoked */ }
  }
  await env.DB.prepare('DELETE FROM gmail_accounts').run();
  return { ok: true };
}

// Marks the connection broken (Google answered invalid_grant: revoked, password changed, or 7-day testing expiry).
export async function markGmailRevoked(env) {
  if (env._gmailRow) await env.DB.prepare("UPDATE gmail_accounts SET status = 'revoked' WHERE email = ?1").bind(env._gmailRow.email).run();
}
