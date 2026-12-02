-- v2.8.0: Memos (quick notes with simple Markdown). Composite PK (user_id, id), NO DEFAULT 'owner'.
-- linked_cashflow_ids_json: the cashflow entries this memo is attached to (JSON array of ids, max 20).
CREATE TABLE IF NOT EXISTS memos (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  ledger_id TEXT NOT NULL DEFAULT 'default',
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  color TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  linked_cashflow_ids_json TEXT NOT NULL DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  change_seq INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT,
  PRIMARY KEY (user_id, id)
);

CREATE INDEX IF NOT EXISTS idx_memos_user_seq ON memos (user_id, change_seq);
CREATE INDEX IF NOT EXISTS idx_memos_user_ledger ON memos (user_id, ledger_id, deleted_at);
