import { Hono } from "hono";
import { syncerStub, type Env } from "../env";
import { STATE_KEYS } from "../sync/sync";
import { CATALOG, catalogVersions } from "../analysis/catalog";
import { D1AnalysisStore } from "../analysis/d1-store";
import { enqueueAnalysis, enqueueRecent } from "../analysis/enqueue";

export const api = new Hono<{ Bindings: Env }>();

api.get("/health", (c) => c.json({ ok: true }));

api.get("/status", async (c) => {
  const db = c.env.DB;
  const [state, counts] = await Promise.all([
    db.prepare("SELECT key, value, updated_at FROM sync_state").all<{ key: string; value: string; updated_at: string }>(),
    db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM messages) AS messages,
                (SELECT COUNT(*) FROM mailboxes) AS mailboxes,
                (SELECT COUNT(*) FROM identities) AS identities`,
      )
      .first(),
  ]);
  const byKey = Object.fromEntries(state.results.map((r) => [r.key, r.value]));
  return c.json({
    lastSyncAt: byKey[STATE_KEYS.lastSyncAt] ?? null,
    lastBackfillAt: byKey[STATE_KEYS.lastBackfillAt] ?? null,
    lastError: byKey[STATE_KEYS.lastError] || null,
    counts,
  });
});

api.post("/sync/start", async (c) => c.json(await syncerStub(c.env).start()));
api.post("/sync/stop", async (c) => {
  await syncerStub(c.env).stop();
  return c.json({ ok: true });
});
api.post("/sync/run", async (c) => c.json(await syncerStub(c.env).syncNow()));

/** Recent messages with mailbox names resolved. ?limit=50&before=<receivedAt ISO> */
api.get("/messages", async (c) => {
  const limit = Math.min(Number(c.req.query("limit") ?? 50) || 50, 200);
  const before = c.req.query("before") ?? "9999-12-31";
  const [rows, mailboxes] = await Promise.all([
    c.env.DB.prepare(
      `SELECT id, thread_id, received_at, from_json, subject, preview, list_id,
              mailbox_ids_json, keywords_json, has_attachment
       FROM messages WHERE received_at < ? ORDER BY received_at DESC LIMIT ?`,
    )
      .bind(before, limit)
      .all<Record<string, string | number | null>>(),
    c.env.DB.prepare("SELECT id, name, role FROM mailboxes").all<{ id: string; name: string; role: string | null }>(),
  ]);
  const mbById = new Map(mailboxes.results.map((m) => [m.id, m]));
  return c.json(
    rows.results.map((r) => ({
      id: r.id,
      threadId: r.thread_id,
      receivedAt: r.received_at,
      from: JSON.parse(String(r.from_json)),
      subject: r.subject,
      preview: r.preview,
      listId: r.list_id,
      mailboxes: (JSON.parse(String(r.mailbox_ids_json)) as string[]).map((id) => {
        const mb = mbById.get(id);
        return { id, name: mb?.name ?? null, role: mb?.role ?? null };
      }),
      keywords: JSON.parse(String(r.keywords_json)),
      hasAttachment: r.has_attachment === 1,
    })),
  );
});

/** Queue messages from the last ?days=7 (registered before /analyze/:id so "recent" isn't taken as an id). (default: only ones not yet analyzed). */
api.post("/analyze/recent", async (c) => {
  const days = Math.min(Number(c.req.query("days") ?? 7) || 7, 90);
  return c.json({ queued: await enqueueRecent(c.env, days, c.req.query("force") === "1") });
});

/** Queue one message for (re-)analysis. ?force=1 recomputes model answers. */
api.post("/analyze/:id", async (c) => {
  await enqueueAnalysis(c.env, [c.req.param("id")], c.req.query("force") === "1");
  return c.json({ queued: 1 });
});

/** Latest attribute values for a message. */
api.get("/messages/:id/attributes", async (c) => {
  const values = await new D1AnalysisStore(c.env.DB).getAttributeValues(c.req.param("id"));
  const versions = await catalogVersions();
  return c.json(
    values.map((v) => ({ ...v, current: versions.get(v.attributeId) === v.version })),
  );
});

/** The attribute catalog with current versions. */
api.get("/catalog", async (c) => {
  const versions = await catalogVersions();
  return c.json(CATALOG.map((d) => ({ ...d, version: versions.get(d.id) })));
});
