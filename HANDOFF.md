# Handoff: Cold Start (state as of 2026-11-30)

This is for a Claude session picking up the project on another machine. Read it fully, then `README.md`.

## What the project is
The owner is an engineer with 1–2 years of experience, based in India. **Cold Start** is their private phone app (PWA). It finds
early-stage **AI/software** startups that hire **remote engineers open to India** and **can clearly pay**, finds a
founder or hiring email, and sends a short job-inquiry email from the owner's own Gmail at a safe pace. Everything runs
on free tiers.

## Targeting rules (the owner's own decisions; don't loosen them)
- **AI/software engineering startups only.**
- **Remote only, open to India / worldwide / APAC.** "Remote (US)", "Remote (EU)" and "SF / Remote" are dropped. A
  plain "Remote" with no region is kept but marked *region not stated* and ranked lower. Sources must not invent
  "Worldwide" when a board leaves the location blank.
- **"My picks" is a filter, not a cut** (owner's decision, 2026-11-25: "don't cut any"). The owner applies to picks
  first. A lead is a pick when it is clearly open to India, has a small team (`pick_max_team`, default 25; unknown
  size counts only if nothing hints at a big company: "publicly traded", 100+ people in the text, Series C+, $100M+),
  and has no long interview process (3+ rounds, LeetCode/HackerRank, online assessments, panel/onsite loops).
  Each lead carries `prefs` tags and `pick` (D1 columns); `?picks=1` filters Review, approve-all and Leads.
  Paid trials, take-homes, founder calls, 1–2 rounds or "no LeetCode" add +8 to the score.
  Detection: `hiringProcess()` and `companySize()` in `fetcher/lib.js`. Most posts don't describe their process.
- **Pay floor ₹1 lakh/month** (owner's decision, 2026-11-30): `min_salary_usd` default 14400. Only a *posted* salary
  below it drops a lead; most posts show none, so missing pay is fine. Pre-seed, tiny and unfunded startups are wanted
  now: `require_money_signal` defaults to false (funding still adds points; no-signal leads get the reason "no
  funding info yet"). Saved settings in D1 override defaults: the owner may need to switch it off in Setup.
- Job descriptions are kept (first 1500 chars, `jobs[].desc`) and sent to drafts so each email answers the job's
  top requirements.
- **YC is not a benchmark.** It is one funding signal, worth about a seed round. Non-YC funded startups matter equally.
- Rank by: pay, then remote fit, funding, roles open to 1–2 years, small team, contact quality.
- Pull in as much volume as possible from as many sources as possible, not just Apollo.

## Architecture
```
GitHub Actions (daily 01:30 UTC + manual)   Cloudflare Worker (free)                  Phone
  fetcher/run.js (Node 22)          ---->    POST /api/ingest (INGEST_TOKEN)           PWA in public/
  heavy scraping lives here because          cron */15  send queue via Gmail API  <->  Today/Review/Leads/
  of the Worker's 50-subrequest cap          cron 7,37  reply + bounce checks          Replies/Setup
                                             D1 (schema.sql)                            (APP_TOKEN login)
```
- `worker/src/index.js`: router, ingest, send tick, replies tick, all `/api/*` endpoints. Static assets are served
  from `public/` through `[assets]`.
- `worker/src/settings.js`: defaults, and email templates with `{vars}`. A "Label: {var}" line is dropped when the var
  is empty.
- `worker/src/gmail.js`: OAuth refresh-token access, raw MIME send, thread inspection, bounce detection.
- `fetcher/run.js`: the pipeline. Collect from all sources → guess domains (Clearbit) → merge → prefilter → enrich YC
  pages and ATS boards → find contacts (YC founders / Apollo / Hunter / first@domain + MX check) → Apollo discovery →
  final score → push in chunks of 40.
- `fetcher/score.js`: `evaluate()` holds the hard filters and the points.
  `fetcher/lib.js` holds `remoteFit`, `parseFunding`, `parseSalary`, `jobFit` and `techFit`.
- `fetcher/sources/`: yc (yc-oss + company pages + YC job board remote/India listings + job descriptions), hn,
  boards (Remote OK, Remotive, Himalayas, Jobicy, WWR, Working Nomads, Arbeitnow, Clearbit), ats
  (Ashby/Greenhouse/Lever/Workable/Recruitee; probes kept companies with no job list, incl. YC, and reads board links
  found in posts), apollo.
- Region from job text (`regionFromText` in lib.js, used by `evaluate` only when the location says plain "Remote"):
  explicit "US only" / "must be based in the EU" / "authorized to work in the US" / "anywhere in the US" drops the lead;
  the owner's country, APAC, Asia or IST in a hiring sentence, or "work from anywhere in the world", marks it open
  (reason says "job text: ..."); "overlap with EST" / "US business hours" is -4 and `prefs.timezone`. Silence stays
  "region not stated"; nothing is ever turned into "Worldwide". `DEBUG_REGION=1` logs each text-based drop.
- YC: all companies from the last 4 years of batches (`YC_BATCH_YEARS`, hiring or not) plus every hiring company,
  from the yc-oss static mirror of YC's Algolia index (the site's own /companies?* search is disallowed by robots.txt).
- Product Hunt (`fetcher/sources/producthunt.js`): official GraphQL API only, skipped unless `PRODUCT_HUNT_TOKEN` is set
  (free developer token; also add it to the workflow env). Makers' names are redacted by the API. Launches get a job
  board probe before the hard filters, so only ones with a remote engineering job or other evidence survive.
- Apollo free plan (checked 2026-11-26 with a master key): `mixed_people/api_search` and `people/match` both return
  403 API_INACCESSIBLE ("not included in your Free plan"). The fetcher now stops calling Apollo after the first
  401/403 in a run and counts no credits. Apollo needs a paid plan; Hunter and first@domain remain.
- Rejected sources (2026-11-26): landing.jobs (robots.txt disallows /api/), SmartRecruiters API (robots.txt disallows
  all but LinkedInBot), NoDesk (blocks AI crawlers), The Muse (403), HN job stories (YC companies already covered,
  no text), BambooHR (not a documented API, mostly non-startups), Wellfound/LinkedIn/Otta (login or terms).

## Push notifications (added 2026-11-26)
- Web Push from the Worker with no dependencies (`worker/src/push.js`: VAPID ES256 + RFC 8291 aes128gcm).
  VAPID_PUBLIC_KEY / VAPID_SUBJECT are [vars] in wrangler.toml; VAPID_PRIVATE_JWK is a secret.
- Rules in `worker/src/notify.js`, deduped through `notify_log`: reply (instant), best time to DM (8 AM Tue-Thu
  in a pick's HQ time zone, `public/tz.js` shared with the app), daily lead summary (on /api/ingest/run),
  problems (Gmail sign-in, failed send, bounce, no lead search for 30h), strong picks waiting (10 AM owner time).
  No quiet hours (owner's choice). Icon badge = unread replies (`outreach.reply_seen_at`).
- iPhone: only the installed home-screen app on iOS 16.4+; the sound is the system tone (web apps can't set one).
- Secrets can't be typed through `!` commands in Claude Code (no stdin): they save empty values. Use the
  Cloudflare dashboard or the owner's own terminal.

## Auth, iPhone, Inbox (added 2026-11-25)
- `worker/src/auth.js`: Sign in with Google (web OAuth client, scopes openid email profile), allow-list in the
  ALLOWED_EMAILS secret (never commit the owner's address), sessions table (SHA-256 of the cookie), 30-day HttpOnly
  SameSite=Lax cookie, /auth/logout and /auth/logout-all. `/api/*` accepts a session or `Bearer APP_TOKEN`.
- iPhone = the PWA (owner chose it over Capacitor/SwiftUI): apple-touch-icon 180, safe areas, standalone tweaks.
  The service worker never touches /api or /auth.
- Inbox: `GET /api/threads/:outreach_id` (full Gmail thread, quoted history split off) and
  `POST /api/threads/:outreach_id/reply` (sends in-thread with In-Reply-To). Uses the existing gmail.send +
  gmail.readonly scopes. Scoped to Cold Start threads only, not the whole mailbox.

## Tailored drafts (added 2026-11-25)
- `mcp/server.js`: dependency-free stdio MCP server (tools `get_profile`, `list_leads_to_draft`, `get_lead`,
  `save_draft`; prompt `draft_picks`). It calls the Worker with `APP_TOKEN`. The owner chose Claude Code on the Max
  plan over the Claude API so drafts cost nothing; no API key is used anywhere.
- Worker: `GET /api/drafts/todo`, `GET|POST /api/drafts/:company_id`, `POST /api/contacts/:id/linkedin`.
  `outreach.drafted_at/draft_angle`; `contacts.li_note/li_message/li_status`; `companies.about`.
  `contacts.email` is nullable now: founders known only on LinkedIn are stored for notes, never emailed.
- Setting `send_only_drafted` (default true): the send cron skips emails without a tailored draft.
  Any custom body gets the opt-out line appended if it's missing.
- Setting `my_projects` (one per line, split on new lines only). Drafts must only use what is in the profile.
- LinkedIn is copy-and-paste by the owner. Never automate LinkedIn (its terms forbid it).
- Verified on a local Worker + local D1: ingest (idempotent, 79 LinkedIn-only founders), list, save, 200-char note
  rejection, opt-out append, LinkedIn status, send-guard query. Not yet run from a real Claude Code session.

## Current state (2026-11-30): live and running
Everything is deployed and running on its own. Nothing needs setting up on a new machine except tooling for edits.
- **Worker deployed** (`ceo-outreach` on workers.dev, D1 `ceo-outreach`, migrations applied). Gmail sending, reply
  and bounce checks, Google sign-in, push notifications, Inbox, Today's plan card and the Apply list are all live.
- **GitHub Actions secrets are all set**: WORKER_URL, INGEST_TOKEN, CLAUDE_CODE_OAUTH_TOKEN, APP_TOKEN,
  SEC_USER_AGENT (Apollo/Hunter optional; Apollo free plan returns 403 anyway). `PRODUCT_HUNT_TOKEN` not set yet.
- **Daily schedule (automatic):**
  - 01:30 UTC (07:00 IST): `fetch.yml` lead search, all sources.
  - Right after: `draft.yml` drafts new emails (picks first), follow-ups, reply drafts and apply notes.
  - Every 4h: `draft.yml` again, replies + follow-ups only (`ONLY_REPLIES`).
  - Every 15 min: Worker cron sends approved emails inside the window; :07/:37 checks replies and bounces.
- **Live settings (D1 `settings` key `app`, JSON; overrides `worker/src/settings.js` DEFAULTS):** daily_cap 15,
  window 9-17 America/New_York, weekdays, not paused, min_salary_usd 14400, require_money_signal false,
  send_only_drafted true, auto_send off, auto_approve_tailored off (owner approves every email), resume_link =
  the latest Drive PDF, LinkedIn = shayandutta10, my_projects has 6 entries incl. finalshot and backlens.
- **Per-recipient send time (2026-11-30, committed, deploy pending owner's yes):** `per_recipient_time` (default on)
  reads the window and weekdays on the founder's clock via `tzForPlace(hq || location)`, fallback `timezone`.
  At most 2 sends per 15-min tick. Daily cap still counts by the `timezone` day.
- **Blocker (2026-11-30):** GitHub Actions won't start any job on the `shayandutta` account: "recent account payments
  have failed or your spending limit needs to be increased". Find leads failed Nov 26-29 (secrets were missing until
  Nov 29 23:26 UTC) and the manual run on Nov 30 hit the billing lock. Live D1 still holds the Nov 25 data (424 leads).
  Cause: the free Actions allowance was used up, ~80% by job-parser (1,497 externally dispatched runs in Nov).
  Fix (owner's decision, 2026-11-30): job-parser `poll-jobs` and finalshot `ci`/`evals` workflows disabled, and
  **ceo-tracker made public** (unlimited free Actions). Because it is public: never commit personal details or
  secrets, keep `show_full_output: false` in draft.yml, and don't log founders' emails or reply text in fetch logs.
- **Send ramp:** cap 15/day from 2026-11-30. On or after 2026-12-07, if the bounce rate is under 5%, raise
  `daily_cap` to 25 and tell the owner.
- **Last full dry run (2026-11-30):** 926 leads kept, 155 with an email, 452 picks.
- **Sources live:** YC, HN Who's Hiring, Launch HN, a16z speedrun, SEC Form D (needs SEC_USER_AGENT; only tested in
  CI), Common Crawl Ashby/Greenhouse boards, Indian funding news, Remote OK / Remotive / Himalayas / Jobicy / WWR /
  Working Nomads / Arbeitnow, ATS probes, company websites (`site.js`). Big companies with no team size are dropped
  (`KNOWN_BIG` list + Series C+ / $100M+ / 100+ people / 25+ jobs in `fetcher/score.js`).
- **Owner's daily part (~30 min):** Review → ✎ Tailored (approve drafts), Today → Apply directly (~10), LinkedIn
  notes (~10, copy-paste by hand), Inbox replies (draft waiting in each thread).

## Working on it from another machine
- `git pull` (private repo, `main`). Commit and push to `main` after each fix (owner's standing instruction).
- Wrangler needs Node >= 22.12. Use nvm (`nvm install 22 && nvm use 22`), then `npx wrangler login` once.
- Deploy: `npm run deploy` (needs the owner's yes; Worker/app changes only). Bump `CACHE` in `public/sw.js` when the
  app's files change, or phones keep the old version.
- Remote D1: write SQL to a file and run `npx wrangler d1 execute ceo-outreach --remote --file x.sql` (inline
  `--command` with `$.` JSON paths fails silently). Read with `--json --command "SELECT ..."`. Settings change:
  `UPDATE settings SET value = json_set(value, '$.daily_cap', 25) WHERE key = 'app';`
- `.env` is local only (not in git): copy it from the owner's other machine or have the owner fill it from
  `.env.example`. Never read or print it in chat. `npm run fetch:dry` works without most keys.
- New D1 columns: add a file in `migrations/`, mirror it in `schema.sql`, apply with `--remote --file`.

## Next steps (open)
1. 2026-12-07: check bounces/replies, then raise the cap to 25 (see ramp above).
2. Product Hunt token (owner: free developer token → repo secret `PRODUCT_HUNT_TOKEN`).
3. Watch the first CI runs of SEC Form D and Common Crawl for errors (Actions → Find leads logs).
4. Finalshot demo video: owner uploads it to Drive; then add a "Demo" link on the resume
   (`~/Desktop/resume/resume.html` on the Mac, rendered to PDF with headless Chrome).
5. Ideas: interview/offer stages in the pipeline, interview-prep notes per company, weekly stats by source.

## Possible improvements (scope, not started)
- More sources: Wellfound, Otta/Welcome to the Jungle, Arc.dev, YC Work at a Startup, and LinkedIn job posts, only
  where scraping is allowed and stable.
- Region detection from job text is done (see Architecture). Most "region not stated" leads are still YC companies
  with no job posts anywhere, so there is no text to read for them.
- Personalizing each email with a line about the company (one_liner or job title) while keeping one template.
- A weekly summary in the app (sent, replied, reply rate by source).

## Rules for working with the owner
- **Never ask for API keys or secrets in chat.** They go in `.env` (git-ignored) or are typed by the owner into
  `wrangler secret put`.
- Don't put the owner's personal email or details in external requests or committed files.
- Never use or email the owner's employer domain. The owner must not use their office email anywhere.
- Commit and push to `main` after each fix, without asking. Deploys, paid runs, `.env` and sending any message
  still need the owner's explicit yes. `auto_send` and `auto_approve_tailored` stay off unless the owner says so.
- Keep the targeting rules above as hard filters when adding sources or changing scoring.

## Daily drafts (added 2026-11-30)
- `.github/workflows/draft.yml`: after each successful Find leads run, claude-code-action@v1 with the owner's
  `CLAUDE_CODE_OAUTH_TOKEN` (Max plan) drafts up to 20 leads (picks first) through the cold-start MCP server.
  Strict tool allowlist (cold-start tools + WebFetch), permission mode default. Secrets: CLAUDE_CODE_OAUTH_TOKEN,
  APP_TOKEN, WORKER_URL. Not yet run for real.
- Email gap (2026-11-30): `fetcher/sources/site.js` reads emails in job posts and on company sites (home/about/team/
  careers/contact, robots.txt respected, cached a week) and strict founder names from about/team pages. A first@domain
  guess for an early startup with unknown size now scores 52 (sendable at the default 50). Contact lookups 300/run.
- Follow-ups, replies, apply list (2026-11-30, deployed): migration `migrations/2026-11-30-followups-replies-apply.sql`
  (applied to remote D1). MCP tools list_followups_to_draft / list_replies_to_draft / list_jobs_to_apply; save_draft
  takes followup_body, reply_draft, apply_job_url + apply_note. Send tick uses the tailored follow-up, waiting up to
  followup_days+2 for one. Inbox prefills the reply draft. Today shows "Apply directly" (owner applies on the
  company form; never automated). draft.yml also runs every 4h for replies + follow-ups only.
- Sources added 2026-11-30: Common Crawl (`commoncrawl.js`, reads the URL index from data.commoncrawl.org since
  index.commoncrawl.org robots.txt forbids the CDX API; CC_BOARDS boards a day, rotating) and Indian funding news
  (`indiafunding.js`: Entrackr, Inc42, YourStory RSS; job boards probed before filters).
