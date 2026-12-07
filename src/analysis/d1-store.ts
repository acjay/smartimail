import type { ModelCallLog } from "./models";
import type { AnalysisStatus, AnalysisStore, AttributeKind, AttributeValue } from "./types";

interface ValueRow {
  attribute_id: string;
  attribute_version: string;
  kind: AttributeKind;
  score: number | null;
  label: string | null;
  value_json: string;
  computed_at: string;
}

export function rowToValue(r: ValueRow): AttributeValue & { computedAt: string } {
  return {
    attributeId: r.attribute_id,
    version: r.attribute_version,
    kind: r.kind,
    score: r.score,
    label: r.label,
    value: JSON.parse(r.value_json),
    computedAt: r.computed_at,
  };
}

export class D1AnalysisStore implements AnalysisStore {
  constructor(private readonly db: D1Database) {}

  async getOwnerAddresses(): Promise<string[]> {
    const rows = await this.db.prepare("SELECT email FROM identities").all<{ email: string }>();
    return rows.results.map((r) => r.email);
  }

  async getAttributeValues(messageId: string): Promise<AttributeValue[]> {
    // Newest row per attribute.
    const rows = await this.db
      .prepare(
        `SELECT * FROM attribute_values v
         WHERE message_id = ?1 AND computed_at = (
           SELECT MAX(computed_at) FROM attribute_values
           WHERE message_id = ?1 AND attribute_id = v.attribute_id)`,
      )
      .bind(messageId)
      .all<ValueRow>();
    return rows.results.map(rowToValue);
  }

  async saveAttributeValues(messageId: string, values: AttributeValue[]): Promise<void> {
    if (!values.length) return;
    const stmt = this.db.prepare(
      `INSERT INTO attribute_values (message_id, attribute_id, attribute_version, kind, score, label, value_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (message_id, attribute_id, attribute_version) DO UPDATE SET
         score = excluded.score, label = excluded.label, value_json = excluded.value_json,
         computed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
    );
    await this.db.batch(
      values.map((v) =>
        stmt.bind(messageId, v.attributeId, v.version, v.kind, v.score, v.label, JSON.stringify(v.value)),
      ),
    );
  }

  async markAnalyzed(messageId: string, status: AnalysisStatus): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO message_analysis (message_id, status) VALUES (?, ?)
         ON CONFLICT (message_id) DO UPDATE SET status = excluded.status,
           analyzed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
      )
      .bind(messageId, status)
      .run();
  }

  async hasAnalysis(messageId: string): Promise<boolean> {
    const row = await this.db.prepare("SELECT 1 AS x FROM message_analysis WHERE message_id = ?").bind(messageId).first();
    return row !== null;
  }

  async logModelCall(messageId: string | null, log: ModelCallLog): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO model_calls (message_id, model, input_tokens, output_tokens, latency_ms, error)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(messageId, log.model, log.inputTokens, log.outputTokens, log.latencyMs, log.error)
      .run();
  }
}
