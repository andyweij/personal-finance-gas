-- v2.50.0: 記帳自動分類規則（向後相容、+0 D1 查詢）
ALTER TABLE app_settings ADD COLUMN category_rules_json TEXT NOT NULL DEFAULT '[]';
