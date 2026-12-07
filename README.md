# Smartimail

Classifies Fastmail email with System One models (Cloudflare Clef for decisions,
Clairic for extraction) and acts through Fastmail labels, flags, archiving and
calendar events. Design doc: in Notion ("Smartimail design doc").

**Status: step 2. Attributes (read-only).** A Durable Object polls Fastmail's
JMAP `Email/changes` every 15 seconds and mirrors message metadata (no bodies)
into D1. Each new message goes through a queue to the analysis engine:

1. **Deterministic attributes** computed from Fastmail data: from me, active thread,
   replied to, calendar attachment, mailing list.
2. **One Clef call** (`@cf/cloudflare/clef`) answering every decision question:
   attention, needs reply, receipt, event kind, Cub Scouts, home renovation, recruiter.
3. **One Clairic call** (`@cf/cloudflare/clairic`) for the receipt and/or event fields,
   only when the matching Clef answer clears its gate.

Bodies are fetched from Fastmail when needed and never stored. Messages I sent
aren't sent to models, but they refresh "replied"/"active thread" on the rest
of the thread. Nothing is written to Fastmail yet.

The attribute catalog (questions, options, fields, gates) is in
`src/analysis/catalog.ts`. Each attribute's version is a hash of its
definition, so rewording a question creates a new version, and old answers
are kept for comparison.

## Layout

```
src/
  index.ts            Worker entry: HTTP API, cron watchdog, queue consumer
  env.ts              Bindings and config
  jmap/               Minimal JMAP client (session, Email/*, Mailbox/get, Identity/get)
  sync/sync.ts        Sync algorithm (backfill, Email/changes, mailbox refresh), pure and tested
  sync/d1-store.ts    D1 persistence
  sync/syncer-do.ts   MailboxSyncer Durable Object (alarm loop, backoff)
  analysis/catalog.ts Attribute definitions (questions, extraction fields, gates)
  analysis/engine.ts  Per-message analysis: deterministic → Clef → gated Clairic
  analysis/models.ts  Clef/Clairic request and response types, Workers AI runner
  analysis/text.ts    Body → text (HTML stripping, quoted-reply removal)
  api/                JSON API + Cloudflare Access JWT check
  ui/                 Server-rendered pages (Hono JSX)
migrations/           D1 schema
test/                 Vitest unit tests
```

## How sync works

- **First run:** records the current Email state, then backfills metadata for
  the last `BACKFILL_DAYS` (default 30). Backfilled mail is **not** published
  to the queue, so historical mail is never acted on.
- **Every `SYNC_INTERVAL_SECONDS` (default 15):** runs `Email/changes` from the
  saved state, upserts or deletes rows and publishes `email.created` /
  `email.updated` events. The state is saved after each page.
- If Fastmail answers `cannotCalculateChanges`, the syncer backfills again.
  Failures back off exponentially, up to 5 minutes.
- A cron trigger every 5 minutes restarts the alarm loop if it ever stops.

## Setup

1. **Fastmail API token:** Fastmail → Settings → Privacy & Security →
   Connected apps & API tokens → New API token. Grant **Email (read-only)** for
   now (Smartimail never needs Submission/sending; it reads your addresses
from the Sent mailbox instead). Write access and Calendars come in later steps.
2. **Create resources:**
   ```sh
   npm install
   npx wrangler login
   npx wrangler d1 create smartimail     # paste database_id into wrangler.jsonc
   npx wrangler queues create smartimail-messages
   npm run db:migrate:remote
   npx wrangler secret put FASTMAIL_API_TOKEN
   ```
3. **Cloudflare Access:** in Zero Trust → Access → Applications, add a
   self-hosted application for the Worker's hostname (or enable Access on the
   workers.dev route) with a policy allowing only your email. Put the team
   domain (`<team>.cloudflareaccess.com`) and the application's AUD tag in
   `ACCESS_TEAM_DOMAIN` / `ACCESS_AUD` in `wrangler.jsonc`. The Worker checks
   the Access JWT on every API request and refuses requests if these are unset.
4. **Deploy and start:**
   ```sh
   npm run deploy
   ```
   The cron watchdog starts the sync loop within 5 minutes, or call
   `POST /api/sync/start` right away (through Access, in your browser session).

## API

| Method | Path | |
|---|---|---|
| GET | `/api/status` | last sync, last backfill, last error, row counts |
| GET | `/api/messages?limit=50&before=<ISO>` | recent message metadata with mailbox names |
| POST | `/api/sync/start` / `/api/sync/stop` | start or stop the polling loop |
| POST | `/api/sync/run` | run one cycle now |
| POST | `/api/analyze/recent?days=7[&force=1]` | queue analysis of recent (unanalyzed) mail |
| POST | `/api/analyze/:id[?force=1]` | queue one message; `force` recomputes model answers |
| GET | `/api/messages/:id/attributes` | latest attribute values |
| GET | `/api/catalog` | attribute definitions with current versions |

Pages: `/messages` (list with attention and signal chips) and `/messages/:id`
(every answer with its full probability distribution, extracted fields with
confidence and source text, model calls, earlier versions).

## Local development

```sh
cp .dev.vars.example .dev.vars   # add your token
npm run db:migrate:local
npm run dev
curl -X POST localhost:8787/api/sync/run
```

`wrangler dev` needs `npx wrangler login`, because the Workers AI binding always
runs remotely, so model calls made in local dev are real and billed.

`npm test` runs unit tests and `npm run typecheck` checks types.

## Cost

At ~50 messages a day and ~1–2k input tokens each: Clef ≈ $0.24/M tokens,
Clairic ≈ $0.10/M, so under $1/month. Set `CLEF_MODEL` to `clef-flash`
($0.038/M) to compare. Clef and Clairic are listed as zero data retention.
