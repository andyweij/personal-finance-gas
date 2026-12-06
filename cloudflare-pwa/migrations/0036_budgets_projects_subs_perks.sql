-- v2.39.0–v2.42.0: 分類子預算、專案標籤預算、訂閱免費試用到期日、信用卡回饋規則（向後相容、+0 D1 查詢）
ALTER TABLE app_settings ADD COLUMN category_budgets_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE app_settings ADD COLUMN project_budgets_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE recurring_items ADD COLUMN trial_end_date TEXT;
ALTER TABLE asset_items ADD COLUMN card_perks_json TEXT;
