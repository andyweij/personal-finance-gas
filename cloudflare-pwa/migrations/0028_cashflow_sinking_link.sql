-- 0028_cashflow_sinking_link.sql:
-- v2.5.0: 「稅金與大額」紀錄對應哪一筆攤提（sinking_fund_items.id）。
--   NULL   = 舊紀錄或未指定：依項目名稱比對攤提（與 v2.4 的總覽明細相同）
--   'none' = 明確不屬於任何攤提：月度總支出直接計入這筆
ALTER TABLE cashflow_logs ADD COLUMN sinking_item_id TEXT;
