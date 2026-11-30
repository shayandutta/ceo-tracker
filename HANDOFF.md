# Handoff: Cold Start (state as of 2026-11-25)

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

## Done and verified locally
- The full PWA UI, designed for a phone, in light and dark. Swipe right to approve and left to skip in Review.
- The local Worker (`npm run dev` with `.dev.vars`), D1 ingest and upsert SQL, settings round-trip, queue,
  approve / approve-all, the send guard, and a 401 on a bad token.
- `npm run fetch:dry` latest run: 3,293 companies merged → **429 kept**. 40 are explicitly open to India; 95 have an
  email.
- Safety rails: the app starts paused; nothing sends until name, stack and resume link are filled in; daily cap;
  send window; weekdays only; one email per company; at most one follow-up; bounces and opt-outs are blocked
  automatically.
- Code is pushed to the `main` branch of the private repo.

## Not done yet / next steps
1. **Apollo key**: the owner puts `APOLLO_API_KEY` (a master key, free plan with about 95 credits) in `.env`. Then
   run `npm run fetch:dry` and check that `mixed_people/api_search` and `people/match` work on the free plan. They
   might return 403 or need a different endpoint. The credit budget is 80 a month (`apollo_monthly_credits`).
   Non-YC leads mostly have no email until this works.
2. **Hunter key** (optional): `HUNTER_API_KEY`.
3. **Gmail**: a Google Cloud project with the Gmail API, the consent screen **published** (in testing mode tokens
   expire after 7 days), and a Desktop OAuth client. Put the client ID and secret in `.env`, then the owner runs
   `npm run gmail:auth`. Scopes are gmail.send and gmail.readonly.
4. **Cloudflare deploy**: the owner runs `npx wrangler login`. Then:
   - `npx wrangler d1 create ceo-outreach`, and put the id in `wrangler.toml` (currently `REPLACE_WITH_YOUR_D1_ID`)
   - `npm run db:init`
   - `wrangler secret put` for APP_TOKEN, INGEST_TOKEN, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET,
     GOOGLE_REFRESH_TOKEN and FROM_EMAIL (optionally GH_TOKEN and GH_REPO too, for the "Find leads now" button)
   - `npm run deploy`
5. **GitHub Actions secrets**: WORKER_URL, INGEST_TOKEN, APOLLO_API_KEY, HUNTER_API_KEY. The daily workflow fails
   until these are set. Then run "Find leads" by hand once.
6. **First real test**: Gmail send and reply detection have **never been tested end to end**. Use "Email me a test"
   in Setup, then check that the first approved sends thread correctly and that the replies cron picks up a reply.
7. **Drafts**: fill *My projects* in Setup, put WORKER_URL + APP_TOKEN in `.env`, then in Claude Code run
   `/mcp__cold-start__draft_picks`. Review the ✎ Tailored emails in the app.
8. **On the phone**: sign in, fill in the profile, add the current employer's domain under *Never email*, Add to
   Home screen, then Resume sending.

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
- Commit or push only when the owner asks.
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
