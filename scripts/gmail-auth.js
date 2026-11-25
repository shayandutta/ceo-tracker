// One-time Gmail sign-in. Prints a refresh token for the Worker.
//   1. Put GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env (Desktop app OAuth client)
//   2. npm run gmail:auth   -> open the printed link, allow access
//   3. Copy the printed refresh token into: npx wrangler secret put GOOGLE_REFRESH_TOKEN
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
try {
  for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env */ }

const { GOOGLE_CLIENT_ID: id, GOOGLE_CLIENT_SECRET: secret } = process.env;
if (!id || !secret) { console.error('Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env first.'); process.exit(1); }

const PORT = 53682;
const REDIRECT = `http://127.0.0.1:${PORT}/callback`;
const SCOPES = ['https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/gmail.readonly'];
const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
  client_id: id, redirect_uri: REDIRECT, response_type: 'code', scope: SCOPES.join(' '), access_type: 'offline', prompt: 'consent',
});

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, REDIRECT);
  if (u.pathname !== '/callback') { res.end(); return; }
  const code = u.searchParams.get('code');
  if (!code) { res.end(`Sign-in failed: ${u.searchParams.get('error')}`); server.close(); return; }
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: id, client_secret: secret, redirect_uri: REDIRECT, grant_type: 'authorization_code' }),
  });
  const t = await r.json();
  if (!t.refresh_token) {
    res.end('No refresh token returned. Remove the app at myaccount.google.com/permissions and try again.');
    console.error(t);
  } else {
    res.end('Done. You can close this tab and go back to the terminal.');
    console.log('\nRefresh token (keep it secret):\n');
    console.log(t.refresh_token);
    console.log('\nNext: npx wrangler secret put GOOGLE_REFRESH_TOKEN   (paste it when asked)\n');
  }
  server.close();
});
server.listen(PORT, '127.0.0.1', () => {
  console.log('Open this link in your browser and allow access:\n');
  console.log(url + '\n');
});
