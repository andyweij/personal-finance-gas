-- v2.11.0: 月底淨資產快照多存一份各細分類的台幣金額，讓「自訂淨資產統計」可以自由勾選要計入的分類。
-- {"assets":{"活存":123,"台股":456,...},"liabilities":{"房貸餘額":789,...}}；'{}' = 0031 之前的快照（只有合計）
ALTER TABLE networth_history ADD COLUMN breakdown_json TEXT NOT NULL DEFAULT '{}';
