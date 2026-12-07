import { DurableObject } from "cloudflare:workers";
import { intVar, type Env } from "../env";
import { JmapClient } from "../jmap/client";
import { D1SyncStore } from "./d1-store";
import type { MailEvent } from "./model";
import { STATE_KEYS, syncOnce, type SyncResult } from "./sync";

const MAX_BACKOFF_MS = 5 * 60 * 1000;
const QUEUE_BATCH = 100;

/**
 * Single instance ("primary") that polls Fastmail on an alarm loop.
 * Running sync inside one Durable Object guarantees no two cycles overlap.
 */
export class MailboxSyncer extends DurableObject<Env> {
  private inflight?: Promise<SyncResult>;
  private consecutiveFailures = 0;
  private errorCleared = false;

  /** Starts the alarm loop if it isn't already scheduled. Idempotent. */
  async start(): Promise<{ nextAlarm: number }> {
    let next = await this.ctx.storage.getAlarm();
    if (next === null) {
      next = Date.now();
      await this.ctx.storage.setAlarm(next);
    }
    return { nextAlarm: next };
  }

  /** Stops polling (e.g. while rotating the token). */
  async stop(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
  }

  /** Runs a cycle now (sharing any cycle already in progress). */
  async syncNow(): Promise<SyncResult> {
    this.inflight ??= this.runSync().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  async alarm(): Promise<void> {
    const intervalMs = intVar(this.env.SYNC_INTERVAL_SECONDS, 15) * 1000;
    let delay = intervalMs;
    try {
      await this.syncNow();
      this.consecutiveFailures = 0;
    } catch (err) {
      this.consecutiveFailures++;
      delay = Math.min(intervalMs * 2 ** this.consecutiveFailures, MAX_BACKOFF_MS);
      this.errorCleared = false;
      console.error("sync failed", err);
      await new D1SyncStore(this.env.DB)
        .setState(STATE_KEYS.lastError, `${new Date().toISOString()} ${String(err)}`)
        .catch(() => {});
    } finally {
      await this.ctx.storage.setAlarm(Date.now() + delay);
    }
  }

  private async runSync(): Promise<SyncResult> {
    const source = new JmapClient({
      token: this.env.FASTMAIL_API_TOKEN,
      sessionUrl: this.env.FASTMAIL_SESSION_URL,
    });
    const queue = this.env.MESSAGE_QUEUE;
    const store = new D1SyncStore(this.env.DB);
    const result = await syncOnce(
      {
        source,
        store,
        sink: {
          async publish(events: MailEvent[]) {
            for (let i = 0; i < events.length; i += QUEUE_BATCH) {
              await queue.sendBatch(events.slice(i, i + QUEUE_BATCH).map((body) => ({ body })));
            }
          },
        },
      },
      { backfillDays: intVar(this.env.BACKFILL_DAYS, 30) },
    );
    if (!this.errorCleared) {
      await store.setState(STATE_KEYS.lastError, "");
      this.errorCleared = true;
    }
    return result;
  }
}
