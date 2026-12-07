# Smartimail

Classifies Fastmail email with System One models (Cloudflare Clef for decisions,
Clairic for extraction) and acts through Fastmail labels, flags, archiving and
calendar events. Design doc: in Notion ("Smartimail design doc").

**Status: step 1. Read-only metadata sync.** A Durable Object polls Fastmail's
JMAP `Email/changes` every 15 seconds and mirrors message metadata (no bodies),
mailboxes and identities into D1. New and changed messages are published to a
Queue, where the engine will run (step 2). Nothing is written to Fastmail yet.

## Layout

```
src/
  index.ts            Worker entry: HTTP API, cron watchdog, queue consumer
  env.ts              Bindings and config
  jmap/               Minimal JMAP client (session, Email/*, Mailbox/get, Identity/get)
  sync/sync.ts        Sync algorithm (backfill, Email/changes, mailbox refresh), pure and tested
  sync/d1-store.ts    D1 persistence
  sync/syncer-do.ts   MailboxSyncer Durable Object (alarm loop, backoff)
  api/                Hono routes + Cloudflare Access JWT check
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

## Local development

```sh
cp .dev.vars.example .dev.vars   # add your token
npm run db:migrate:local
npm run dev
curl -X POST localhost:8787/api/sync/run
```

`npm test` runs unit tests and `npm run typecheck` checks types.
