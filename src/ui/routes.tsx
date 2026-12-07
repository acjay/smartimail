import { Hono } from "hono";
import { catalogVersions } from "../analysis/catalog";
import { rowToValue } from "../analysis/d1-store";
import { enqueueAnalysis, enqueueRecent } from "../analysis/enqueue";
import type { AttributeValue } from "../analysis/types";
import type { Env } from "../env";
import { MessagePage, MessagesPage, type CallStats, type MessageRow, type ModelCallRow } from "./pages";

export const ui = new Hono<{ Bindings: Env }>();

const PAGE_SIZE = 50;

interface MessageDbRow {
  id: string;
  thread_id: string;
  received_at: string;
  from_json: string;
  subject: string | null;
  preview: string | null;
  status: string | null;
  analyzed_at: string | null;
}

const MESSAGE_SELECT = `SELECT m.id, m.thread_id, m.received_at, m.from_json, m.subject, m.preview,
  a.status, a.analyzed_at
  FROM messages m LEFT JOIN message_analysis a ON a.message_id = m.id`;

function toRow(r: MessageDbRow, values: Map<string, AttributeValue>): MessageRow {
  return {
    id: r.id,
    threadId: r.thread_id,
    receivedAt: r.received_at,
    from: JSON.parse(r.from_json),
    subject: r.subject,
    preview: r.preview,
    analysisStatus: r.status,
    analyzedAt: r.analyzed_at,
    values,
  };
}

/** Latest value per attribute for each message. */
async function latestValues(db: D1Database, ids: string[]) {
  const out = new Map<string, Map<string, AttributeValue & { computedAt: string }>>();
  if (!ids.length) return out;
  const rows = await db
    .prepare(`SELECT * FROM attribute_values WHERE message_id IN (${ids.map(() => "?").join(",")})`)
    .bind(...ids)
    .all<Parameters<typeof rowToValue>[0] & { message_id: string }>();
  for (const r of rows.results) {
    const v = rowToValue(r);
    const m = out.get(r.message_id) ?? new Map();
    const prev = m.get(v.attributeId);
    if (!prev || prev.computedAt < v.computedAt) m.set(v.attributeId, v);
    out.set(r.message_id, m);
  }
  return out;
}

ui.get("/", (c) => c.redirect("/messages"));

ui.get("/messages", async (c) => {
  const before = c.req.query("before") ?? "9999-12-31";
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const [messages, stats] = await Promise.all([
    c.env.DB.prepare(`${MESSAGE_SELECT} WHERE m.received_at < ? ORDER BY m.received_at DESC LIMIT ?`)
      .bind(before, PAGE_SIZE)
      .all<MessageDbRow>(),
    c.env.DB.prepare(
      `SELECT COUNT(*) AS calls, COALESCE(SUM(error IS NOT NULL), 0) AS errors,
              COALESCE(SUM(input_tokens), 0) AS inputTokens, CAST(AVG(latency_ms) AS INTEGER) AS avgLatencyMs
       FROM model_calls WHERE created_at >= ?`,
    )
      .bind(since)
      .first<CallStats>(),
  ]);
  const values = await latestValues(
    c.env.DB,
    messages.results.map((m) => m.id),
  );
  const rows = messages.results.map((m) => toRow(m, values.get(m.id) ?? new Map()));
  const last = messages.results.at(-1);
  return c.html(
    <MessagesPage
      rows={rows}
      stats={stats ?? { calls: 0, errors: 0, inputTokens: 0, avgLatencyMs: null }}
      nextBefore={messages.results.length === PAGE_SIZE && last ? last.received_at : null}
    />,
  );
});

ui.get("/messages/:id", async (c) => {
  const id = c.req.param("id");
  const msg = await c.env.DB.prepare(`${MESSAGE_SELECT} WHERE m.id = ?`).bind(id).first<MessageDbRow>();
  if (!msg) return c.text("Message not found (it may be older than the sync window).", 404);
  const [all, calls, versions] = await Promise.all([
    c.env.DB.prepare("SELECT * FROM attribute_values WHERE message_id = ? ORDER BY attribute_id, computed_at DESC")
      .bind(id)
      .all<Parameters<typeof rowToValue>[0]>(),
    c.env.DB.prepare(
      "SELECT model, input_tokens, output_tokens, latency_ms, error, created_at FROM model_calls WHERE message_id = ? ORDER BY created_at DESC LIMIT 20",
    )
      .bind(id)
      .all<ModelCallRow>(),
    catalogVersions(),
  ]);
  const allValues = all.results.map(rowToValue);
  const latest = new Map<string, AttributeValue>();
  for (const v of allValues) if (!latest.has(v.attributeId)) latest.set(v.attributeId, v);
  return c.html(
    <MessagePage row={toRow(msg, latest)} allValues={allValues} currentVersions={versions} calls={calls.results} />,
  );
});

ui.post("/messages/:id/analyze", async (c) => {
  const id = c.req.param("id");
  const analyzed = await c.env.DB.prepare("SELECT 1 FROM message_analysis WHERE message_id = ?").bind(id).first();
  await enqueueAnalysis(c.env, [id], analyzed !== null);
  return c.redirect(`/messages/${encodeURIComponent(id)}`, 303);
});

ui.post("/analyze-recent", async (c) => {
  const form = await c.req.parseBody();
  const days = Math.min(Number(form.days ?? 7) || 7, 90);
  await enqueueRecent(c.env, days, false);
  return c.redirect("/messages", 303);
});
