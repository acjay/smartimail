import { Hono } from "hono";
import { requireAccess, requireSameOrigin } from "./api/auth";
import { api } from "./api/routes";
import { syncerStub, type Env } from "./env";
import { handleQueueBatch } from "./analysis/consumer";
import type { QueueMessage } from "./sync/model";
import { ui } from "./ui/routes";

export { MailboxSyncer } from "./sync/syncer-do";

const app = new Hono<{ Bindings: Env }>();
app.use("*", requireAccess, requireSameOrigin);
app.route("/api", api);
app.route("/", ui);

export default {
  fetch: app.fetch,

  /** Watchdog: keep the syncer's alarm loop alive. */
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(syncerStub(env).start());
  },

  /** Engine: analyzes new and changed messages. */
  async queue(batch, env) {
    await handleQueueBatch(batch, env);
  },
} satisfies ExportedHandler<Env, QueueMessage>;
