import type { Env } from "../env";
import type { AnalyzeRequest } from "../sync/model";

const QUEUE_BATCH = 100;

export async function enqueueAnalysis(env: Env, emailIds: string[], force = false): Promise<void> {
  for (let i = 0; i < emailIds.length; i += QUEUE_BATCH) {
    const batch = emailIds.slice(i, i + QUEUE_BATCH).map((emailId) => ({
      body: { type: "analyze", emailId, force } satisfies AnalyzeRequest,
    }));
    await env.MESSAGE_QUEUE.sendBatch(batch);
  }
}

/** Queues messages received in the last `days`; unanalyzed ones only unless `force`. */
export async function enqueueRecent(env: Env, days: number, force = false): Promise<number> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const rows = await env.DB.prepare(
    `SELECT m.id FROM messages m
     LEFT JOIN message_analysis a ON a.message_id = m.id
     WHERE m.received_at >= ? AND (? OR a.message_id IS NULL)
     ORDER BY m.received_at DESC LIMIT 1000`,
  )
    .bind(since, force ? 1 : 0)
    .all<{ id: string }>();
  const ids = rows.results.map((r) => r.id);
  await enqueueAnalysis(env, ids, force);
  return ids.length;
}
