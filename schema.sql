-- Cloudflare D1 schema. Safe to re-run.

CREATE TABLE IF NOT EXISTS companies (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  key           TEXT NOT NULL UNIQUE,        -- domain, or normalized name when no domain
  name          TEXT NOT NULL,
  domain        TEXT,
  website       TEXT,
  one_liner     TEXT,
  about         TEXT,                        -- longer description from the sources, for tailored drafts
  apply_job_url TEXT,                        -- posted job to apply to through its own form
  apply_note    TEXT,                        -- cover note written for that exact job
  apply_status  TEXT,                        -- NULL | applied | skipped
  apply_updated_at TEXT,
  team_size     INTEGER,
  stage         TEXT,
  batch         TEXT,
  location      TEXT,
  hq            TEXT,                        -- head office city, e.g. "San Francisco, CA, USA" (for DM timing)
  tags          TEXT,                        -- JSON array
  sources       TEXT,                        -- JSON array, e.g. ["yc","hn"]
  source_urls   TEXT,                        -- JSON array
  jobs          TEXT,                        -- JSON array of {title,url,salary,minExp,location,visa}
  salary_min    INTEGER,                     -- USD / year, best matching role
  salary_max    INTEGER,
  score         REAL NOT NULL DEFAULT 0,
  score_reasons TEXT,                        -- JSON array of short strings
  prefs         TEXT,                        -- JSON {india, small, size_unknown, big, short_process, long_process}
  pick          INTEGER NOT NULL DEFAULT 0,  -- 1 = matches all your preferences ("My picks" filter)
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_companies_score ON companies(score DESC);
CREATE INDEX IF NOT EXISTS idx_companies_pick ON companies(pick, score DESC);

CREATE TABLE IF NOT EXISTS contacts (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id       INTEGER NOT NULL REFERENCES companies(id),
  name             TEXT,
  first_name       TEXT,
  title            TEXT,
  email            TEXT UNIQUE,              -- NULL for founders we only know on LinkedIn
  email_source     TEXT,                     -- posted | apollo | hunter | pattern
  email_confidence INTEGER NOT NULL DEFAULT 0,  -- 0-100
  linkedin         TEXT,
  li_note          TEXT,                     -- drafted connection note (<= 200 chars)
  li_message       TEXT,                     -- drafted message for after they accept
  li_status        TEXT,                     -- NULL | requested | connected | messaged
  li_updated_at    TEXT,
  created_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_contacts_company ON contacts(company_id);

-- One outreach per company: we never email two founders of the same startup.
CREATE TABLE IF NOT EXISTS outreach (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id       INTEGER NOT NULL UNIQUE REFERENCES companies(id),
  contact_id       INTEGER NOT NULL REFERENCES contacts(id),
  status           TEXT NOT NULL,            -- queued | approved | skipped | sent | followed_up | replied | bounced | failed | suppressed
  subject          TEXT,                     -- custom override, else template
  body             TEXT,                     -- custom override, else template
  reply_seen_at    TEXT,                     -- when you opened the reply in the app (unread badge)
  drafted_at       TEXT,                     -- set when a tailored draft was saved (Claude Code via MCP)
  draft_angle      TEXT,                     -- one line: why this company, which of your projects fits
  followup_body    TEXT,                     -- tailored follow-up (Claude Code), else the template
  reply_draft      TEXT,                     -- suggested answer to a founder's reply; you send it from the app
  reply_drafted_at TEXT,
  gmail_thread_id  TEXT,
  gmail_message_id TEXT,                     -- RFC Message-ID header, for threading the follow-up
  sent_at          TEXT,
  followup_at      TEXT,
  replied_at       TEXT,
  reply_snippet    TEXT,
  checked_at       TEXT,
  error            TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_outreach_status ON outreach(status);

CREATE TABLE IF NOT EXISTS suppression (
  value      TEXT PRIMARY KEY,               -- an email, or a bare domain
  reason     TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Gmail connected from the app. refresh_enc = AES-GCM(refresh token) with the TOKEN_ENC_KEY secret.
CREATE TABLE IF NOT EXISTS gmail_accounts (
  email        TEXT PRIMARY KEY,
  name         TEXT,
  refresh_enc  TEXT NOT NULL,
  scopes       TEXT,
  owner_email  TEXT,
  status       TEXT NOT NULL DEFAULT 'ok',   -- ok | revoked
  connected_at TEXT NOT NULL
);

-- Google sign-in sessions. id is a SHA-256 of the cookie value, never the value itself.
CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT PRIMARY KEY,
  email       TEXT NOT NULL,
  name        TEXT,
  picture     TEXT,
  user_agent  TEXT,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_email ON sessions(email);

-- Devices that get push notifications (one row per browser / installed app).
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint     TEXT PRIMARY KEY,
  p256dh       TEXT NOT NULL,
  auth         TEXT NOT NULL,
  user_agent   TEXT,
  created_at   TEXT NOT NULL,
  last_sent_at TEXT,
  failures     INTEGER NOT NULL DEFAULT 0
);

-- One row per notification already sent, so cron runs never repeat one.
CREATE TABLE IF NOT EXISTS notify_log (
  key     TEXT PRIMARY KEY,
  sent_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT NOT NULL,                 -- fetch | send | replies
  started_at  TEXT NOT NULL,
  stats       TEXT
);
