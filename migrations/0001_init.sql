-- Step 1: mailbox metadata sync (read-only). Later steps add attributes,
-- rules, decisions, action_log, fixtures, receipts and events tables.

CREATE TABLE sync_state (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE mailboxes (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  parent_id  TEXT,
  role       TEXT,            -- inbox, archive, sent, junk, trash, ... or NULL
  sort_order INTEGER NOT NULL DEFAULT 0,
  total      INTEGER,
  unread     INTEGER
);

CREATE TABLE identities (
  id    TEXT PRIMARY KEY,
  name  TEXT,
  email TEXT NOT NULL
);

-- Metadata only. Bodies are fetched from Fastmail on demand, not stored.
CREATE TABLE messages (
  id                TEXT PRIMARY KEY,   -- JMAP Email id
  thread_id         TEXT NOT NULL,
  message_id_header TEXT,
  received_at       TEXT NOT NULL,
  sent_at           TEXT,
  from_json         TEXT NOT NULL DEFAULT '[]',  -- [{name, email}]
  to_json           TEXT NOT NULL DEFAULT '[]',
  cc_json           TEXT NOT NULL DEFAULT '[]',
  from_email        TEXT,                        -- first From address, lowercased
  subject           TEXT,
  preview           TEXT,
  list_id           TEXT,
  mailbox_ids_json  TEXT NOT NULL DEFAULT '[]',  -- ["mailboxId", ...]
  keywords_json     TEXT NOT NULL DEFAULT '[]',  -- ["$seen", "$answered", ...]
  has_attachment    INTEGER NOT NULL DEFAULT 0,
  size              INTEGER,
  first_seen_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX messages_received_at ON messages (received_at DESC);
CREATE INDEX messages_thread_id ON messages (thread_id);
CREATE INDEX messages_from_email ON messages (from_email);
