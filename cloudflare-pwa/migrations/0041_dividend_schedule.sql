-- v2.58.0 (Pkg J2): 全市場共用的除權息預告（不屬於任何使用者，不經過同步）。向後相容：新表。
CREATE TABLE IF NOT EXISTS dividend_schedule (
  code TEXT NOT NULL,
  ex_date TEXT NOT NULL,          -- YYYY-MM-DD
  source TEXT NOT NULL,           -- 'twse' | 'tpex'
  cash_per_share REAL,            -- 稅前；NULL = 尚未公告
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (code, ex_date)
);
CREATE INDEX IF NOT EXISTS idx_dividend_schedule_ex_date ON dividend_schedule (ex_date);
