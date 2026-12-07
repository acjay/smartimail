import { JmapMethodError, isPermissionError } from "../jmap/client";
import type { Identity, Mailbox } from "../jmap/types";
import { toMessageMeta, type EventSink, type MailEvent, type MailSource, type SyncStore } from "./model";

export const STATE_KEYS = {
  emailState: "email_state",
  mailboxState: "mailbox_state",
  mailboxesRefreshedAt: "mailboxes_refreshed_at",
  lastSyncAt: "last_sync_at",
  lastBackfillAt: "last_backfill_at",
  lastError: "last_error",
} as const;

const MAILBOX_REFRESH_MS = 60 * 60 * 1000;

export interface SyncDeps {
  source: MailSource;
  store: SyncStore;
  sink: EventSink;
}

export interface SyncOptions {
  backfillDays: number;
  now?: () => Date;
}

export interface SyncResult {
  mode: "backfill" | "incremental";
  created: number;
  updated: number;
  destroyed: number;
  backfilled: number;
  mailboxesRefreshed: boolean;
}

/**
 * One sync cycle. On first run (or when the server can't compute changes)
 * it backfills the last `backfillDays` of metadata without publishing events,
 * so historical mail is never acted on. Afterwards it follows Email/changes
 * and publishes an event per created/updated email.
 */
export async function syncOnce(deps: SyncDeps, opts: SyncOptions): Promise<SyncResult> {
  const now = opts.now ?? (() => new Date());
  const { store } = deps;

  const sinceState = await store.getState(STATE_KEYS.emailState);
  let result: SyncResult;
  if (sinceState === null) {
    result = await backfill(deps, opts.backfillDays, now);
  } else {
    try {
      result = await followChanges(deps, sinceState, now);
    } catch (err) {
      if (err instanceof JmapMethodError && err.type === "cannotCalculateChanges") {
        result = await backfill(deps, opts.backfillDays, now);
      } else {
        throw err;
      }
    }
  }

  result.mailboxesRefreshed = await maybeRefreshMailboxes(
    deps,
    now,
    result.mode === "backfill" || result.created + result.updated + result.destroyed > 0,
  );
  await store.setState(STATE_KEYS.lastSyncAt, now().toISOString());
  return result;
}

async function backfill(
  { source, store }: SyncDeps,
  backfillDays: number,
  now: () => Date,
): Promise<SyncResult> {
  // Take the state *before* querying so changes during backfill are replayed
  // next cycle (upserts are idempotent).
  const startState = await source.emailState();
  const since = new Date(now().getTime() - backfillDays * 24 * 60 * 60 * 1000);
  const ids = await source.queryEmailIdsSince(since);
  const emails = await source.getEmails(ids);
  await store.upsertMessages(emails.map(toMessageMeta));
  await store.setState(STATE_KEYS.emailState, startState);
  await store.setState(STATE_KEYS.lastBackfillAt, now().toISOString());
  return { mode: "backfill", created: 0, updated: 0, destroyed: 0, backfilled: emails.length, mailboxesRefreshed: false };
}

async function followChanges(
  { source, store, sink }: SyncDeps,
  sinceState: string,
  now: () => Date,
): Promise<SyncResult> {
  const result: SyncResult = {
    mode: "incremental",
    created: 0,
    updated: 0,
    destroyed: 0,
    backfilled: 0,
    mailboxesRefreshed: false,
  };
  let state = sinceState;
  for (;;) {
    const changes = await source.emailChanges(state);
    const createdIds = new Set(changes.created);
    const changedIds = [...changes.created, ...changes.updated];
    const emails = changedIds.length ? await source.getEmails(changedIds) : [];

    if (emails.length) await store.upsertMessages(emails.map(toMessageMeta));
    if (changes.destroyed.length) await store.deleteMessages(changes.destroyed);

    const observedAt = now().toISOString();
    const events: MailEvent[] = emails.map((e) => ({
      type: createdIds.has(e.id) ? "email.created" : "email.updated",
      emailId: e.id,
      threadId: e.threadId,
      observedAt,
    }));
    if (events.length) await sink.publish(events);

    result.created += changes.created.length;
    result.updated += changes.updated.length;
    result.destroyed += changes.destroyed.length;

    // Persist after each page so a crash mid-loop resumes where it left off.
    state = changes.newState;
    await store.setState(STATE_KEYS.emailState, state);
    if (!changes.hasMoreChanges) return result;
  }
}

async function maybeRefreshMailboxes(
  { source, store }: SyncDeps,
  now: () => Date,
  emailActivity: boolean,
): Promise<boolean> {
  const last = await store.getState(STATE_KEYS.mailboxesRefreshedAt);
  const stale = !last || now().getTime() - Date.parse(last) > MAILBOX_REFRESH_MS;
  if (!emailActivity && !stale) return false;

  const { state, list } = await source.getMailboxes();
  const known = await store.getState(STATE_KEYS.mailboxState);
  // Counts change with every email, so refresh rows whenever we fetched.
  await store.replaceMailboxes(list);
  if (known !== state) await store.setState(STATE_KEYS.mailboxState, state);
  await store.replaceIdentities(await loadIdentities(source, list));
  await store.setState(STATE_KEYS.mailboxesRefreshedAt, now().toISOString());
  return true;
}

const SENT_SAMPLE = 200;

/**
 * My own addresses. Identity/get needs the JMAP submission capability, which
 * a read-only token doesn't grant; in that case, derive addresses from the
 * From of recent messages in the Sent mailbox.
 */
export async function loadIdentities(source: MailSource, mailboxes: Mailbox[]): Promise<Identity[]> {
  try {
    return await source.getIdentities();
  } catch (err) {
    if (!isPermissionError(err)) throw err;
  }
  const sent = mailboxes.find((m) => m.role === "sent");
  if (!sent) return [];
  const ids = await source.queryEmailIds({ inMailbox: sent.id }, SENT_SAMPLE);
  const byEmail = new Map<string, Identity>();
  for (const email of await source.getEmails(ids)) {
    for (const addr of email.from ?? []) {
      const key = addr.email.toLowerCase();
      if (!byEmail.has(key)) byEmail.set(key, { id: `sent:${key}`, name: addr.name ?? "", email: key });
    }
  }
  return [...byEmail.values()];
}
