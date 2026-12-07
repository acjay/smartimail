import type { ClefModel } from "./analysis/models";
import type { QueueMessage } from "./sync/model";
import type { MailboxSyncer } from "./sync/syncer-do";

export interface Env {
  DB: D1Database;
  SYNCER: DurableObjectNamespace<MailboxSyncer>;
  MESSAGE_QUEUE: Queue<QueueMessage>;
  AI: Ai;

  /** Secret. Fastmail API token with mail (and later calendar) scope. */
  FASTMAIL_API_TOKEN: string;
  FASTMAIL_SESSION_URL?: string;

  BACKFILL_DAYS?: string;
  SYNC_INTERVAL_SECONDS?: string;
  /** "clef" (27B) or "clef-flash" (9B). */
  CLEF_MODEL?: string;

  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  /** Local dev only. */
  DEV_ALLOW_UNAUTHENTICATED?: string;
}

export function intVar(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function clefModel(env: Env): ClefModel {
  return env.CLEF_MODEL === "clef-flash" ? "clef-flash" : "clef";
}

export function syncerStub(env: Env) {
  return env.SYNCER.get(env.SYNCER.idFromName("primary"));
}
