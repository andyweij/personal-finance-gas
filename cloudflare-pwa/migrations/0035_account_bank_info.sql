-- v2.34.0: 現金類帳戶的銀行代碼、帳號，以及定存起存日與期數（到期提醒用）。
-- bank_account_no 只存數字與英文字母；td_start_date / td_term_months 須同時有值或同時為 NULL（由應用層驗證）。
ALTER TABLE asset_items ADD COLUMN bank_code TEXT;
ALTER TABLE asset_items ADD COLUMN bank_account_no TEXT;
ALTER TABLE asset_items ADD COLUMN td_start_date TEXT;
ALTER TABLE asset_items ADD COLUMN td_term_months INTEGER CHECK (td_term_months IS NULL OR td_term_months BETWEEN 1 AND 120);
