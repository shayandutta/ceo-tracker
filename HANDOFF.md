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
  plain "Remote" with no region is kept but marked *region not stated* and ranked lower.
- **Must be able to pay**: a posted salary ≥ `min_salary_usd` (default $25k), or funding evidence (amount, stage,
  named investors, YC, Apollo org data), or a team of 8+.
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
- `fetcher/sources/`: yc, hn, boards (Remote OK, Remotive, Himalayas, Jobicy, WWR, Working Nomads, Clearbit), ats
  (Ashby/Greenhouse/Lever), apollo.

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
7. **On the phone**: sign in, fill in the profile, add the current employer's domain under *Never email*, Add to
   Home screen, then Resume sending.

## Possible improvements (scope, not started)
- More sources: Wellfound, Otta/Welcome to the Jungle, Arc.dev, YC Work at a Startup, and LinkedIn job posts, only
  where scraping is allowed and stable.
- Better region detection for "region not stated" leads, for example reading the full job description for
  "US only" or a timezone.
- Personalizing each email with a line about the company (one_liner or job title) while keeping one template.
- A weekly summary in the app (sent, replied, reply rate by source).

## Rules for working with the owner
- **Never ask for API keys or secrets in chat.** They go in `.env` (git-ignored) or are typed by the owner into
  `wrangler secret put`.
- Don't put the owner's personal email or details in external requests or committed files.
- Never use or email the owner's employer domain. The owner must not use their office email anywhere.
- Commit or push only when the owner asks.
- Keep the targeting rules above as hard filters when adding sources or changing scoring.
