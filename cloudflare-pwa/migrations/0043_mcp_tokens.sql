-- Pkg N（MCP 唯讀查詢）：個人存取權杖與每日用量。向後相容：兩張新表，既有資料表不變。
-- 編號跳過 0042：已由 docs/SDD_local_encryption.md（Pkg L3）預留。兩者互不相依，套用順序不影響結果。
CREATE TABLE IF NOT EXISTS mcp_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,  -- SHA-256；明文只在建立時回傳一次，不儲存
  token_hint TEXT NOT NULL,         -- 末四碼
  name TEXT NOT NULL,
  scopes TEXT NOT NULL,             -- 以空白分隔
  credential_salt TEXT NOT NULL,    -- 建立當下的 users.password_salt；與目前的值不同就視為失效
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_user ON mcp_tokens (user_id, created_at);

-- 每日用量。只有計數，不含任何財務資料
CREATE TABLE IF NOT EXISTS mcp_usage (
  day TEXT NOT NULL,                -- UTC 日期，與 D1 額度的重設時間一致
  user_id TEXT NOT NULL,
  rows_read INTEGER NOT NULL DEFAULT 0,
  calls INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id)
);
