import { clefModel, type Env } from "../env";
import { JmapClient } from "../jmap/client";
import type { QueueMessage } from "../sync/model";
import { D1AnalysisStore } from "./d1-store";
import { analyzeMessage, refreshThreadAttributes } from "./engine";
import { workersAiRunner } from "./models";

const RETRY_DELAY_SECONDS = 30;

/**
 * Engine entry point. email.created and analyze → full analysis;
 * email.updated → refresh thread-dependent attributes only (no model calls).
 */
export async function handleQueueBatch(batch: MessageBatch<QueueMessage>, env: Env): Promise<void> {
  const store = new D1AnalysisStore(env.DB);
  const source = new JmapClient({ token: env.FASTMAIL_API_TOKEN, sessionUrl: env.FASTMAIL_SESSION_URL });

  await Promise.all(
    batch.messages.map(async (msg) => {
      const event = msg.body;
      try {
        if (event.type === "email.updated") {
          await refreshThreadAttributes({ source, store }, event.emailId, event.threadId);
        } else {
          const models = workersAiRunner(env.AI, (log) => store.logModelCall(event.emailId, log));
          const result = await analyzeMessage(
            { source, store, models, clefModel: clefModel(env) },
            event.emailId,
            { force: event.type === "analyze" && event.force },
          );
          console.log("analyzed", event.emailId, result.status, result.modelCalls.join(",") || "no model calls");
        }
        msg.ack();
      } catch (err) {
        console.error("analysis failed", event.type, event.emailId, err);
        msg.retry({ delaySeconds: RETRY_DELAY_SECONDS });
      }
    }),
  );
}
