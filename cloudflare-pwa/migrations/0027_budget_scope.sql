-- 0027_budget_scope.sql:
-- v2.4.0: 預算池 —— 哪些支出類型要從每月預算扣（{"subscription":bool,"fixedExpense":bool,"sinking":"off"|"reserve"|"actual"}）。
-- 既有帳號為 '{}'，等同只有日常花費，與 v2.3 以前相同。
ALTER TABLE app_settings ADD COLUMN budget_scope_json TEXT NOT NULL DEFAULT '{}';
