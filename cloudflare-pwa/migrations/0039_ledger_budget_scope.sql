-- v2.54.0: 每個帳本各自的預算計入範圍（JSON：{"subscription":bool,"fixedExpense":bool,"sinking":"off"|"actual"}）。
-- NULL＝沿用主帳本的 app_settings.budget_scope_json（舊資料維持原本行為）；主帳本一律為 NULL。
ALTER TABLE ledgers ADD COLUMN budget_scope_json TEXT;
