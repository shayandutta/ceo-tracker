// Web Push from the Worker, no dependencies: VAPID (RFC 8292) + aes128gcm payload encryption (RFC 8291).
// iPhone: works for the installed home-screen app on iOS 16.4+. The tone is the iPhone's notification sound
// (web apps can't pick a custom one); the user can change or mute it in Settings -> Notifications -> Cold Start.
//
// Config: VAPID_PUBLIC_KEY ([vars], base64url of the raw P-256 point) and VAPID_PRIVATE_JWK (secret, JWK JSON).

const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4)), (c) => c.charCodeAt(0));
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

// RFC 8291: one aes128gcm record for the subscriber's p256dh key and auth secret.
export async function encryptPayload(p256dh, auth, plaintext) {
  const uaPublic = fromB64url(p256dh);
  const authSecret = fromB64url(auth);
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(authSecret, shared, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(enc.encode(plaintext), new Uint8Array([2]))));
  const header = new Uint8Array(21 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, body);
}

// RFC 8292: a short-lived ES256 JWT for the push service's origin.
async function vapidAuth(env, endpoint, subject) {
  const jwk = JSON.parse(env.VAPID_PRIVATE_JWK);
  const key = await crypto.subtle.importKey('jwk', { ...jwk, key_ops: ['sign'] }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64url(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${claims}`));
  return `vapid t=${head}.${claims}.${b64url(sig)}, k=${env.VAPID_PUBLIC_KEY}`;
}

export const pushConfigured = (env) => Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_JWK);

// Sends one notification to every saved device. Gone subscriptions (404/410) are removed.
// payload: { title, body, url, tag, badge }  urgency: 'high' for replies and problems.
export async function pushAll(env, payload, { urgency = 'normal', subject } = {}) {
  if (!pushConfigured(env)) return { sent: 0, note: 'Push is not configured.' };
  const subs = (await env.DB.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions').all()).results;
  let sent = 0;
  for (const s of subs) {
    try {
      const body = await encryptPayload(s.p256dh, s.auth, JSON.stringify(payload));
      const res = await fetch(s.endpoint, {
        method: 'POST',
        headers: {
          Authorization: await vapidAuth(env, s.endpoint, subject || env.VAPID_SUBJECT || 'https://ceo-outreach.workers.dev'),
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          TTL: '86400',
          Urgency: urgency,
          ...(payload.tag ? { Topic: String(payload.tag).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) } : {}),
        },
        body,
      });
      if (res.status === 404 || res.status === 410) {
        await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?1').bind(s.endpoint).run();
      } else if (res.ok) {
        sent++;
        await env.DB.prepare('UPDATE push_subscriptions SET last_sent_at = ?2, failures = 0 WHERE endpoint = ?1').bind(s.endpoint, new Date().toISOString()).run();
      } else {
        await env.DB.prepare('UPDATE push_subscriptions SET failures = failures + 1 WHERE endpoint = ?1').bind(s.endpoint).run();
      }
    } catch { /* one bad device never blocks the others */ }
  }
  return { sent, devices: subs.length };
}
