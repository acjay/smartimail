import type { Identity, Mailbox } from "../jmap/types";
import type { MessageMeta, SyncStore } from "./model";

const BATCH = 50;

export class D1SyncStore implements SyncStore {
  constructor(private readonly db: D1Database) {}

  async getState(key: string): Promise<string | null> {
    const row = await this.db
      .prepare("SELECT value FROM sync_state WHERE key = ?")
      .bind(key)
      .first<{ value: string }>();
    return row?.value ?? null;
  }

  async setState(key: string, value: string): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO sync_state (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
      )
      .bind(key, value)
      .run();
  }

  async upsertMessages(messages: MessageMeta[]): Promise<void> {
    const stmt = this.db.prepare(
      `INSERT INTO messages (id, thread_id, message_id_header, received_at, sent_at,
         from_json, to_json, cc_json, from_email, subject, preview, list_id,
         mailbox_ids_json, keywords_json, has_attachment, size)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         thread_id = excluded.thread_id,
         mailbox_ids_json = excluded.mailbox_ids_json,
         keywords_json = excluded.keywords_json,
         subject = excluded.subject,
         preview = excluded.preview,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
    );
    for (let i = 0; i < messages.length; i += BATCH) {
      await this.db.batch(
        messages.slice(i, i + BATCH).map((m) =>
          stmt.bind(
            m.id,
            m.threadId,
            m.messageIdHeader,
            m.receivedAt,
            m.sentAt,
            JSON.stringify(m.from),
            JSON.stringify(m.to),
            JSON.stringify(m.cc),
            m.fromEmail,
            m.subject,
            m.preview,
            m.listId,
            JSON.stringify(m.mailboxIds),
            JSON.stringify(m.keywords),
            m.hasAttachment ? 1 : 0,
            m.size,
          ),
        ),
      );
    }
  }

  async deleteMessages(ids: string[]): Promise<void> {
    // Analysis rows go with the message.
    const stmts = [
      this.db.prepare("DELETE FROM messages WHERE id = ?"),
      this.db.prepare("DELETE FROM attribute_values WHERE message_id = ?"),
      this.db.prepare("DELETE FROM message_analysis WHERE message_id = ?"),
    ];
    for (let i = 0; i < ids.length; i += BATCH) {
      await this.db.batch(ids.slice(i, i + BATCH).flatMap((id) => stmts.map((s) => s.bind(id))));
    }
  }

  async replaceMailboxes(mailboxes: Mailbox[]): Promise<void> {
    const insert = this.db.prepare(
      `INSERT INTO mailboxes (id, name, parent_id, role, sort_order, total, unread)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    await this.db.batch([
      this.db.prepare("DELETE FROM mailboxes"),
      ...mailboxes.map((m) =>
        insert.bind(m.id, m.name, m.parentId, m.role, m.sortOrder ?? 0, m.totalEmails ?? null, m.unreadEmails ?? null),
      ),
    ]);
  }

  async replaceIdentities(identities: Identity[]): Promise<void> {
    const insert = this.db.prepare("INSERT INTO identities (id, name, email) VALUES (?, ?, ?)");
    await this.db.batch([
      this.db.prepare("DELETE FROM identities"),
      ...identities.map((i) => insert.bind(i.id, i.name, i.email.toLowerCase())),
    ]);
  }
}
