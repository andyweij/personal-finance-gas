-- v2.7.0: 現金分配計算機的人員、分擔項目與金額改為同步到雲端（存在 app_settings，+0 D1 查詢）
ALTER TABLE app_settings ADD COLUMN cash_split_json TEXT NOT NULL DEFAULT '{}';
