-- v2.15.0: AI 一句話記帳（Google Gemini）。每個帳號用自己的 Gemini API 金鑰。
-- ai_keys: the user's own key, encrypted with AES-GCM using the Worker secret AI_KEY_ENCRYPTION_KEY
--          (additional data = user id, so a row copied to another user does not decrypt). key_hint = last 4 chars.
-- ai_usage: requests / tokens per user per local day (APP_TIMEZONE), for the daily limit (AI_DAILY_LIMIT).
CREATE TABLE IF NOT EXISTS ai_keys (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'gemini',
  key_cipher TEXT NOT NULL,
  key_iv TEXT NOT NULL,
  key_hint TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_usage (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
