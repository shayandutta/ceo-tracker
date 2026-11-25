-- Cloudflare D1 schema. Safe to re-run.

CREATE TABLE IF NOT EXISTS companies (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  key           TEXT NOT NULL UNIQUE,        -- domain, or normalized name when no domain
  name          TEXT NOT NULL,
  domain        TEXT,
  website       TEXT,
  one_liner     TEXT,
  team_size     INTEGER,
  stage         TEXT,
  batch         TEXT,
  location      TEXT,
  tags          TEXT,                        -- JSON array
  sources       TEXT,                        -- JSON array, e.g. ["yc","hn"]
  source_urls   TEXT,                        -- JSON array
  jobs          TEXT,                        -- JSON array of {title,url,salary,minExp,location,visa}
  salary_min    INTEGER,                     -- USD / year, best matching role
  salary_max    INTEGER,
  score         REAL NOT NULL DEFAULT 0,
  score_reasons TEXT,                        -- JSON array of short strings
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_companies_score ON companies(score DESC);

CREATE TABLE IF NOT EXISTS contacts (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id       INTEGER NOT NULL REFERENCES companies(id),
  name             TEXT,
  first_name       TEXT,
  title            TEXT,
  email            TEXT NOT NULL UNIQUE,
  email_source     TEXT,                     -- posted | apollo | hunter | pattern
  email_confidence INTEGER NOT NULL DEFAULT 0,  -- 0-100
  linkedin         TEXT,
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

CREATE TABLE IF NOT EXISTS runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT NOT NULL,                 -- fetch | send | replies
  started_at  TEXT NOT NULL,
  stats       TEXT
);
