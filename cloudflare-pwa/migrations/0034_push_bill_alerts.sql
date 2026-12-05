-- v2.28.0: per-device bill alerts and their bounded delivery history.
ALTER TABLE push_subscriptions ADD COLUMN bill_alert INTEGER NOT NULL DEFAULT 1 CHECK (bill_alert IN (0, 1));
ALTER TABLE push_subscriptions ADD COLUMN sent_alerts_json TEXT NOT NULL DEFAULT '{}';
