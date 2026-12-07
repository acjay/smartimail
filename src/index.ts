import { Hono } from "hono";
import { api } from "./api/routes";
import { syncerStub, type Env } from "./env";
import type { MailEvent } from "./sync/model";

export { MailboxSyncer } from "./sync/syncer-do";

const app = new Hono<{ Bindings: Env }>();
app.route("/api", api);
app.get("/", (c) => c.text("smartimail: see /api/status"));

export default {
  fetch: app.fetch,

  /** Watchdog: keep the syncer's alarm loop alive. */
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(syncerStub(env).start());
  },

  /** Engine entry point. Step 1 only logs; classification arrives in step 2. */
  async queue(batch, _env) {
    for (const msg of batch.messages) {
      console.log("mail event", msg.body.type, msg.body.emailId);
      msg.ack();
    }
  },
} satisfies ExportedHandler<Env, MailEvent>;
