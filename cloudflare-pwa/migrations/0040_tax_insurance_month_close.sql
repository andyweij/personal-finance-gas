-- migrations/0040_tax_insurance_month_close.sql
-- v2.56.0–v2.58.0: 股利稅務設定、保單、月結紀錄（向後相容、+0 D1 查詢）
ALTER TABLE app_settings ADD COLUMN tax_profile_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE app_settings ADD COLUMN insurance_policies_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE app_settings ADD COLUMN month_close_json TEXT NOT NULL DEFAULT '{}';
