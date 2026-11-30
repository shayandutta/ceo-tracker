# Cold Start

A private phone app (PWA) that finds early-stage AI and software startups, ranks them for a 1–2 year engineer
(small team, good pay, roles that fit), finds a founder's email, and sends your email from your own Gmail
at a safe pace. Everything runs on free tiers.

```
GitHub Actions (daily, free)            Cloudflare Worker (free)                    Your phone
  fetcher/run.js                          /api/*   app API + ingest                   Cold Start PWA
  YC · HN Who's Hiring · Remote OK  --->  cron */15  send queue (Gmail API)   <---->  Today · Review · Leads
  Remotive · Ashby/Greenhouse/Lever       cron :07/:37 replies + bounces              Replies · Setup
  Apollo · Hunter · pattern+MX            D1 database
```

## What gets kept
A company is kept only if all of these are true (each can be changed in Setup):
1. **AI or software.**
2. **Remote, and open to your country.** "Remote (US)" or "SF / Remote" is dropped. Plain "Remote" is kept but marked *region not stated*, unless the job description says more: "US only", "must be based in the EU" or "authorized to work in the US" drops it; "open to candidates in India", "APAC", "IST" or "work from anywhere in the world" marks it open to you; "overlap with EST" ranks it a little lower.
3. **It can pay.** There's a posted salary above your minimum, funding evidence (amount raised, stage, named investors, YC or Apollo data), or 8+ people on the team.

**My picks** (★ in Review and Leads) is a filter on top, nothing is dropped: clearly open to your country, a team of
25 or fewer (or unknown with no sign of a big company), and no long interview process (3+ rounds, LeetCode,
online tests, panel loops). Paid trials, take-homes and founder calls also rank higher.

Ranking after that: pay, funding, roles open to 1–2 years, short work-based hiring, team size, then how reliable the email is. YC is only one funding signal among several.

## Lead sources

| Source | What it adds | Cost |
|---|---|---|
| YC directory (yc-oss) + YC company pages | Team size, batch, founders, job posts with salary, minimum experience, visa | Free |
| HN "Who is hiring" (last 2 months) | Posts written by the company, often with a direct email and salary | Free |
| Himalayas (search limited to jobs open to your country) | Remote roles with pay, seniority and country limits | Free |
| Remote OK, Remotive, Jobicy, We Work Remotely, Working Nomads | Remote engineering jobs, many with salaries | Free |
| YC job board (remote + India listings) | YC engineering roles with location, pay and experience; job descriptions are read for leads whose region isn't stated | Free |
| Arbeitnow (public API) | Remote engineering jobs, mostly European companies | Free |
| Ashby / Greenhouse / Lever / Workable / Recruitee boards | Open roles with full descriptions and per-job locations (Ashby often includes pay). Probed for kept companies with no job list, and read from board links found in posts | Free |
| Product Hunt (official API, optional) | Recent AI / developer-tool launches; only kept if their job board shows a remote engineering role. Needs `PRODUCT_HUNT_TOKEN` | Free |
| Apollo | Founder search, email reveal (~1 credit), discovery of small companies hiring engineers. The free plan blocks these API endpoints (403), so it needs a paid plan | Paid plan |
| Hunter | Email finder fallback | 25 free a month |
| first@domain + MX check | Last-resort guess for 2–30 person teams (marked "Guessed") | Free |

## Setup

### 1. Accounts and keys (you)
1. **Apollo:** Settings → Integrations → API → *Create new key* → turn on **Set as master key**.
2. **Hunter (optional):** sign up at hunter.io → API → copy the key.
3. **Cloudflare:** create a free account.
4. **GitHub:** create a **private** repo, for example `cold-start`.
5. **Google Cloud (Gmail sending):**
   1. console.cloud.google.com → new project → *APIs & Services* → enable **Gmail API**.
   2. *OAuth consent screen* → External → fill the app name and your email → add yourself under *Test users*.
   3. Then click **Publish app** (status "In production"). In "Testing" mode Google expires your sign-in after 7 days.
      Leave it unverified: you'll see a "Google hasn't verified this app" warning, which is fine for your own account.
   4. *Credentials* → *Create credentials* → OAuth client ID → **Desktop app** → copy the client ID and secret.

### 2. Local
```bash
npm install
cp .env.example .env        # fill APOLLO_API_KEY, HUNTER_API_KEY, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET
npm run fetch:dry           # optional: see your top leads without sending anything
npm run gmail:auth          # sign in with the Gmail you'll send from; prints a refresh token
```

### 3. Deploy to Cloudflare
```bash
npx wrangler login
npx wrangler d1 create ceo-outreach        # paste the database_id into wrangler.toml
npm run db:init
npx wrangler secret put APP_TOKEN          # a long random password: your app sign-in key
npx wrangler secret put INGEST_TOKEN       # another long random string
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put GOOGLE_REFRESH_TOKEN
npx wrangler secret put FROM_EMAIL         # the Gmail address you signed in with
npm run deploy                              # prints https://ceo-outreach.<you>.workers.dev
```
Optional, for the "Find leads now" button: create a fine-grained GitHub token with **Actions: read and write**
on the repo, then `wrangler secret put GH_TOKEN` and `wrangler secret put GH_REPO` (value `yourname/cold-start`).

### 4. Daily lead search on GitHub Actions
Push this folder to the private repo, then add repo secrets (Settings → Secrets and variables → Actions):
`WORKER_URL`, `INGEST_TOKEN`, `APOLLO_API_KEY`, `HUNTER_API_KEY`. Run the **Find leads** workflow once by hand.

### 5. Phone
Open the workers.dev URL in Chrome → sign in with `APP_TOKEN` → **Setup**:
fill your profile, and add your current employer's domain under *Never email* → menu → **Add to Home screen**.
Then: *Email me a test* → review leads → **Resume sending**.

## Sign in, iPhone app, Inbox
- **Sign in with Google.** Create a second OAuth client in the same Google Cloud project: *Credentials* → *Create
  credentials* → *OAuth client ID* → **Web application**, with the authorized redirect URI
  `https://<your worker url>/auth/callback` (add `http://localhost:8787/auth/callback` for local runs). Then:
  `npx wrangler secret put GOOGLE_WEB_CLIENT_ID`, `GOOGLE_WEB_CLIENT_SECRET`, and `ALLOWED_EMAILS` (your Google
  address; comma separated if more than one). Sessions last 30 days; Setup has *Sign out on all devices*.
  The access key (APP_TOKEN) still works as a fallback and for Claude Code's MCP server.
- **iPhone.** Open the workers.dev URL in Safari → Share → **Add to Home Screen**. It opens full screen with its own
  icon. Sign in with Google inside the installed app once (the installed app keeps its own cookies).
- **Inbox.** Replies, waiting threads and bounces from your Gmail. Open one to read the whole thread and reply from
  the app: it sends from your Gmail in the same thread. Only threads Cold Start started are shown.

## Tailored emails and LinkedIn notes (Claude Code, no API cost)
Drafts are written by Claude Code on your Claude plan through a small MCP server (`mcp/server.js`, registered in
`.mcp.json`). Nothing is sent by it.
1. Fill **My projects** in Setup: one per line, `name — what it does — stack — link`.
2. Put `WORKER_URL` and `APP_TOKEN` in `.env`.
3. In Claude Code, in this folder: `/mcp__cold-start__draft_picks` (or "draft 10 of my picks").
   For each lead Claude writes a company-specific email (it picks the 1–2 projects that fit) and, for up to 3
   founders / CEO / CTO with a LinkedIn profile, a connection note (≤ 200 characters) and a message for after they
   accept.
4. In the app: **✎ Tailored** in Review shows the drafted emails; edit if needed, approve. Each card has a LinkedIn
   block: *Open profile*, *Copy note*, *Copy message*, and Request sent / Connected / Messaged to track it.

With *Send only tailored emails* on (default), approved emails without a tailored draft wait.

### What gets drafted for you
- **New emails** for leads (picks first), answering each job's top requirements with your real projects.
- **Follow-ups**: one tailored second email per lead, sent ~5 days later in the same thread if they didn't reply.
- **Reply drafts**: when a founder answers, a suggested reply is waiting in the Inbox thread. You edit and send it.
- **Apply directly**: cover notes for posted jobs, on Today. Open the job, paste the note in their form, tap Applied.
  Job forms are never filled automatically (boards forbid bots, and your own submission reads better).
- **Today's plan** tracks emails sent, applications, LinkedIn notes and open replies against daily targets.

### Automatic drafts every day (GitHub Actions, still your Max plan)
`.github/workflows/draft.yml` runs after every successful *Find leads* run (and by hand from the Actions tab).
It drafts up to 20 leads, picks first, then fills up with other leads. It only saves drafts; you still approve.
1. In your own terminal: `claude setup-token`, copy the token.
2. Repo → Settings → Secrets → Actions: add `CLAUDE_CODE_OAUTH_TOKEN` (that token), `APP_TOKEN`, and `WORKER_URL`.
3. If the run fails asking for the Claude GitHub app, install it on this repo once (`/install-github-app` in
   Claude Code, or github.com/apps/claude).
Drafting uses your Max plan's usage limits; lower `count` if you hit them.

## Safety rails built in
- Starts **paused**, and won't send until your name, stack and resume link are filled in.
- Daily cap (default 30), sent only inside a time window, spread out every 15 minutes, weekdays only.
- One email per company, at most one follow-up, and that stops as soon as they reply.
- Bounces and "no / unsubscribe" replies are blocked automatically. Excluded domains are never emailed.
- Every email ends with an easy opt-out line.

## Useful commands
| | |
|---|---|
| `npm run fetch:dry` | Fetch and score leads locally, write `fetcher/.out/leads.json`, send nothing |
| `npm run fetch` | Fetch and push to the Worker (needs `.env` with WORKER_URL and INGEST_TOKEN) |
| `npm run dev` | Local Worker + app at http://127.0.0.1:8787 (put APP_TOKEN/INGEST_TOKEN in `.dev.vars`) |
| `npx wrangler tail` | Live logs from the deployed Worker |
