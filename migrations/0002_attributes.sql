-- Step 2: computed attributes per message.

-- One row per (message, attribute, version). Old versions are kept so that
-- wording changes can be compared on the same messages.
CREATE TABLE attribute_values (
  message_id        TEXT NOT NULL,
  attribute_id      TEXT NOT NULL,
  attribute_version TEXT NOT NULL,
  kind              TEXT NOT NULL,   -- deterministic | clef | clairic
  score             REAL,            -- probability / weighted score / 1|0
  label             TEXT,            -- yes/no, chosen option, level, summary
  value_json        TEXT NOT NULL,   -- full answer (distributions, fields, evidence)
  computed_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (message_id, attribute_id, attribute_version)
);
CREATE INDEX attribute_values_attribute ON attribute_values (attribute_id, attribute_version, score);

CREATE TABLE message_analysis (
  message_id  TEXT PRIMARY KEY,
  status      TEXT NOT NULL,         -- analyzed | skipped_from_me
  analyzed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Every model call, for cost and latency tracking.
CREATE TABLE model_calls (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id    TEXT,
  model         TEXT NOT NULL,
  input_tokens  INTEGER,
  output_tokens INTEGER,
  latency_ms    INTEGER NOT NULL,
  error         TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX model_calls_created_at ON model_calls (created_at);
CREATE INDEX model_calls_message ON model_calls (message_id);
