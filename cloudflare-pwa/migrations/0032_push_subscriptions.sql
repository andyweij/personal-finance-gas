-- v2.13.0: Web Push subscriptions, one row per browser / device (the endpoint is unique per subscription).
-- Preferences are per device: daily_reminder + reminder_hour (0–23 in APP_TIMEZONE), budget_alert.
-- last_daily_on: the local date the daily reminder was last sent (or skipped because there were entries).
-- budget_month / budget_level: the highest budget alert (80 / 100) already sent for that month.
-- failure_count: consecutive failed sends; the row is deleted when the push service says it is gone (404 / 410).
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT NOT NULL DEFAULT '',
  daily_reminder INTEGER NOT NULL DEFAULT 1 CHECK (daily_reminder IN (0, 1)),
  reminder_hour INTEGER NOT NULL DEFAULT 21 CHECK (reminder_hour BETWEEN 0 AND 23),
  budget_alert INTEGER NOT NULL DEFAULT 1 CHECK (budget_alert IN (0, 1)),
  last_daily_on TEXT,
  budget_month TEXT,
  budget_level INTEGER NOT NULL DEFAULT 0,
  failure_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions (user_id);
