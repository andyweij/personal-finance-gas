# 資料庫 Schema 設計架構（v2.79.0 / D1 Schema `0044`）

> **系統架構**：Cloudflare D1（SQLite）雲端主資料庫 ＋ 瀏覽器 IndexedDB 離線優先快取（`LocalFinanceDB`）
>
> **最新 Migration**：[`0044_networth_items.sql`](../migrations/0044_networth_items.sql)（`0042` 由 [SDD_local_encryption.md](./SDD_local_encryption.md) 預留，目前沒有這個檔案）
>
> **對應版本**：`APP_VERSION = 2.79.0` / `DB_SCHEMA_VERSION = 0044` / `SW_CACHE_VERSION = finance-pwa`（v1.8.14 起實際快取名稱為 `finance-pwa-<建置雜湊>`，由建置自動產生）

---

## 1. 核心架構原則

1. **多租戶引擎層隔離（Multi-Tenant Composite PK）**：
   - 所有業務資料表皆以 `user_id` 作為主鍵第一欄（`NOT NULL`、無預設值，`0017` 起漏填即失敗）（`PRIMARY KEY (user_id, id)` 或 `PRIMARY KEY (user_id)`），搭配 `user_id` 前置索引，從儲存層確保家庭成員資料 100% 獨立隔離。
2. **多帳本隔離（Multi-Ledger Isolation，v1.7.0）**：
   - 以 `ledgers` 作為帳本主實體，內建不可刪除的 `default`（「個人主帳本」，`include_in_net_worth = 1`）。
   - `cashflow_logs`、`asset_items`、`recurring_items` 皆透過 `ledger_id` 歸屬帳本；`asset_items` 另提供 `exclude_from_net_worth` 單筆覆寫開關與 `is_watchlist` 觀察清單開關。
3. **離線優先同步與樂觀鎖（Offline-First + Optimistic Locking）**：
   - 支援離線編輯的業務表統一具備 `version`（伺服器遞增整數版號）、`updated_at`（增量同步游標）、`deleted_at`（Soft Delete Tombstone）。
   - 搭配 `sync_idempotency (user_id, mutation_id)` 保證重複重試不重複寫入。
4. **零明文安全憑證**：
   - 密碼與 PIN 皆採 PBKDF2 雜湊加鹽；Session Token、MCP 權杖、邀請碼與一次性重置碼在資料庫中僅保存 SHA-256 雜湊值。

---

## 2. 實體關聯圖（ER Diagram）

### 2.1 核心財務與多帳本領域（11 張表）

```mermaid
erDiagram
  users ||--|| app_settings : "1:1 設定"
  users ||--o{ ledgers : "1:N 帳本"
  users ||--o{ cashflow_logs : "1:N 流水帳"
  users ||--o{ recurring_items : "1:N 固定收支"
  users ||--o{ sinking_fund_items : "1:N 稅金分攤"
  users ||--o{ asset_items : "1:N 資產/活存/持股/觀察"
  users ||--o{ savings_adjustments : "1:N 活存存轉"
  users ||--o{ stock_transactions : "1:N 持股交易"
  users ||--o{ networth_history : "1:N 月底淨值快照"
  users ||--o{ sync_idempotency : "1:N 同步冪等"

  ledgers ||--o{ cashflow_logs : "ledger_id"
  ledgers ||--o{ asset_items : "ledger_id"
  ledgers ||--o{ recurring_items : "ledger_id"

  asset_items ||--o{ cashflow_logs : "linked_account_id (活存連動)"
  asset_items ||--o{ recurring_items : "linked_account_id (自動扣/入帳)"
  asset_items ||--o{ savings_adjustments : "account_id (本金存轉)"
  asset_items ||--o{ stock_transactions : "asset_id (買賣/配息)"
  cashflow_logs ||--o| stock_transactions : "linked_cashflow_id (持股連動流水)"
```

### 2.2 驗證、家庭管理與水電分攤領域（11 張表）

```mermaid
erDiagram
  users ||--o{ auth_passkeys : "user_id (WebAuthn)"
  users ||--o{ auth_sessions : "user_id (Session)"
  users ||--o{ auth_challenges : "user_id (一次性 Challenge)"
  users ||--o{ auth_invites : "created_by / used_by"
  users ||--o{ auth_password_resets : "target_user_id / created_by"
  users ||--o{ mcp_tokens : "user_id (MCP 權杖)"
  users ||--o{ mcp_usage : "user_id (每日用量)"
  users ||--o{ rent_utility_records : "user_id (水電期別)"
  users ||--|| rent_utility_settings : "1:1 固定房租"
```

> 另包含兩張系統輔助／相容表：`auth_rate_limits`（IP 登入暴力破解限速）與 `auth_owner`（`0001` 單人時代遺留表，已於 `0007` 無痛遷移至 `users`）。

---

## 3. 完整 22 張 D1 資料表規格

### A. 核心財務與多帳本（9 張表）

#### 1. `app_settings`（個人全域設定）
- **主鍵**：`PRIMARY KEY (user_id)`
- **用途**：儲存每月預算、預備金目標月數、USD/TWD 匯率、正負配色方案與自訂持股分類。

| 欄位 | 型別 | 預設／約束 | 說明 |
| --- | --- | --- | --- |
| `user_id` | `TEXT` | `PK` | 使用者 ID |
| `monthly_daily_budget` | `INTEGER` | `NOT NULL DEFAULT 45000` | 個人主帳本每月日常消費預算（TWD） |
| `emergency_target_months` | `INTEGER` | `NOT NULL DEFAULT 6` | 緊急預備金目標月數 |
| `usd_twd_rate` | `REAL` | `NOT NULL DEFAULT 32.5` | 最新美元對台幣匯率 |
| `fx_updated_at` | `TEXT` | `NULL` | 匯率最後自動更新時間（ISO 8601） |
| `pnl_color_scheme` | `TEXT` | `NOT NULL DEFAULT 'intl'` | 配色方案：`intl` / `tw` / `tw_stocks`（`0008`） |
| `custom_stock_categories` | `TEXT` | `NOT NULL DEFAULT '[]'` | JSON 陣列，使用者自訂持股分類（`0009`） |
| `rebalance_targets_json` | `TEXT` | `NOT NULL DEFAULT '[]'` | JSON 陣列，資產再平衡目標比例規則（依分類／標的，合計 100%，`0018`） |
| `custom_categories_json` | `TEXT` | `NOT NULL DEFAULT '{}'` | JSON 物件，依交易類型儲存之使用者自訂分類清單（每類型上限 30 個，`0019`） |
| `quick_templates_json` | `TEXT` | `NOT NULL DEFAULT '[]'` | JSON 陣列，常用記帳範本清單（上限 30 筆，支援一鍵直記，`0019`） |
| `enabled_currencies_json` | `TEXT` | `NOT NULL DEFAULT '["TWD","USD"]'` | JSON 陣列，使用者啟用之幣別清單（固定含 `TWD`，支援 `JPY`/`EUR`/`HKD`/`GBP`/`AUD`/`SGD`/`KRW`，`0020`） |
| `fx_rates_json` | `TEXT` | `NOT NULL DEFAULT '{}'` | JSON 物件，各外幣對台幣匯率表（`1 外幣 = ? TWD`，`USD` 與 `usd_twd_rate` 雙向同步，`0020`） |
| `updated_at` | `TEXT` | `NOT NULL` | 最後更新時間 |
| `version` | `INTEGER` | `NOT NULL DEFAULT 1` | 樂觀鎖版號 |
| `budget_scope_json` | `TEXT` | `NOT NULL DEFAULT '{}'` | JSON 物件，預算池：哪些支出類型要從每月預算扣，`{"subscription":bool,"fixedExpense":bool,"sinking":"off"\|"reserve"\|"actual"}`；空物件 = 只有日常花費（`0027`，v2.4.0） |
| `cash_split_json` | `TEXT` | `NOT NULL DEFAULT '{}'` | JSON 物件，現金分配計算機（`0029`，v2.7.0）。v2.10.0 起為 `{"version":2,"persons":[{id,name}],"sheets":[{id,name,date,incomes:[{id,label,amount}],excludedPersonIds,items:[{id,name,amount,bearerIds,enabled}],createdAt,updatedAt}],"activeSheetId"}`（最多 30 位人員、30 份分配單、每份 20 筆收入與 30 個項目）；舊的 version 1 讀取時自動轉成一份分配單。空物件 = 沒有資料 |
| `category_budgets_json` | `TEXT` | `NOT NULL DEFAULT '{}'` | JSON 物件，分類子預算月度軟上限（TWD，最多 30 個分類，`0036`，v2.39.0） |
| `project_budgets_json` | `TEXT` | `NOT NULL DEFAULT '[]'` | JSON 陣列，`#專案標籤` 預算與封存設定（最多 50 筆，`0036`，v2.40.0） |
| `category_rules_json` | `TEXT` | `NOT NULL DEFAULT '[]'` | JSON 陣列，記帳自動分類規則 `[{id,keyword,field,type,category,renameTo?,enabled}]`（最多 100 條、上限 16 KB，純子字串比對，順序即優先序，`0037`，v2.50.0） |
| `tax_profile_json` | `TEXT` | `NOT NULL DEFAULT '{}'` | JSON 物件，股利稅務試算設定 `{incomeYear?,netIncomeExDividendTwd?,householdNote?,nhiExempt?,includeLedgerIds?}`（`0040`，v2.56.0） |
| `insurance_policies_json` | `TEXT` | `NOT NULL DEFAULT '[]'` | JSON 陣列，保單繳費與到期總覽資料（`InsurancePolicy[]`，上限 50 張；保單號碼只存後 4 碼。`0040`，v2.56.0 建立欄位，v2.59.0 Pkg F 起同步使用；舊版客戶端未送欄位時保留伺服器上的值） |
| `month_close_json` | `TEXT` | `NOT NULL DEFAULT '{}'` | JSON 物件 `{ closes: { 'YYYY-MM': { closedAt, reconciledAccounts, diffTwd, updatedAssets, skippedSteps } } }`，月結對帳紀錄（保留最近 24 個月；Pkg G v2.60.0 起使用，`0040`，v2.56.0 建立欄位） |

---

#### 2. `ledgers`（多帳本主表，`0011` 新增）
- **主鍵**：`PRIMARY KEY (user_id, id)`
- **索引**：`idx_ledgers_user_updated (user_id, updated_at)`
- **用途**：定義個人主帳本（`id = 'default'`，不可刪除）與各獨立帳本（代管、公帳、副業、旅遊專戶等）。

| 欄位 | 型別 | 預設／約束 | 說明 |
| --- | --- | --- | --- |
| `user_id` | `TEXT` | `PK, NOT NULL`（`0017` 起無預設值） | 所屬使用者 |
| `id` | `TEXT` | `PK` | 帳本 ID（預設主帳本為 `'default'`） |
| `name` | `TEXT` | `NOT NULL` | 帳本名稱（預設 `'個人主帳本'`） |
| `include_in_net_worth` | `INTEGER` | `NOT NULL DEFAULT 1` | `1`＝計入個人總資產／淨值與月底快照；`0`＝完全獨立隔離 |
| `monthly_daily_budget` | `INTEGER` | `NULL` | 選填獨立月預算；`NULL` 時顯示本月收支結餘 |
| `budget_scope_json` | `TEXT` | `NULL` | v2.54.0（`0039`）：此帳本計入預算的支出 `{"subscription","fixedExpense","sinking":"off"\|"actual"}`；`NULL`＝沿用主帳本的 `app_settings.budget_scope_json`，主帳本一律為 `NULL` |
| `note` | `TEXT` | `NOT NULL DEFAULT ''` | 備註說明 |
| `sort_order` | `INTEGER` | `NOT NULL DEFAULT 0` | 顯示排序 |
| `created_at` / `updated_at` / `deleted_at` | `TEXT` | `NOT NULL` / `NULL` | 建立、更新與軟刪除時間 |
| `version` | `INTEGER` | `NOT NULL DEFAULT 1` | 樂觀鎖版號 |

---

#### 3. `cashflow_logs`（收支流水帳）
- **主鍵**：`PRIMARY KEY (user_id, id)`
- **索引**：
  - `idx_cashflow_user_ym (user_id, year_month, date DESC)`
  - `idx_cashflow_user_ledger_ym (user_id, ledger_id, year_month, date DESC)`（`0011`）
  - `idx_cashflow_user_updated (user_id, updated_at)`
  - `idx_cashflow_user_linked (user_id, linked_account_id)`
  - `idx_cashflow_recurring_dedup UNIQUE (user_id, recurring_dedup_key) WHERE recurring_dedup_key IS NOT NULL AND deleted_at IS NULL`

| 欄位 | 型別 | 預設／約束 | 說明 |
| --- | --- | --- | --- |
| `user_id`, `id` | `TEXT` | `PK` | 租戶與流水紀錄 UUID |
| `ledger_id` | `TEXT` | `NOT NULL DEFAULT 'default'` | 所屬帳本 ID（`0011`） |
| `date` | `TEXT` | `NOT NULL` | 交易日期（`YYYY-MM-DD`） |
| `year_month` | `TEXT` | `NOT NULL` | 所屬月份（`YYYY-MM`） |
| `type` | `TEXT` | `NOT NULL` | 類型（日常花費／固定支出／投資流出／薪資收入／其他收入／大額稅費支出） |
| `category` | `TEXT` | `NOT NULL` | 細項分類 |
| `item_name` | `TEXT` | `NOT NULL` | 品項名稱 |
| `amount` | `REAL` | `NOT NULL` | 原幣金額 |
| `currency` | `TEXT` | `NOT NULL DEFAULT 'TWD'` | 幣別（`TWD` / `USD`） |
| `fx_rate` | `REAL` | `NOT NULL DEFAULT 1` | 記帳當下換算匯率 |
| `twd_amount` | `INTEGER` | `NOT NULL` | 折合台幣整數金額 |
| `source` | `TEXT` | `NOT NULL DEFAULT '手機記帳'` | 來源標記（手機記帳／自動入帳） |
| `note` | `TEXT` | `NOT NULL DEFAULT ''` | 備註 |
| `recurring_dedup_key` | `TEXT` | `NULL` | 常態自動入帳冪等鍵。v1.8.12 起為 `rec:<recurring_items.id>:<YYYY-MM>`（每個項目每月一筆，`INSERT … ON CONFLICT DO NOTHING`）；v1.8.11 以前為 `YYYY-MM\|\|類型\|\|名稱`（非預設帳本含 `${ledgerId}\|\|` 前綴），仍視為已入帳 |
| `linked_account_id` | `TEXT` | `NULL` | 關聯的連動活存 `asset_items.id` |
| `sinking_item_id` | `TEXT` | `NULL` | 「稅金與大額」對應的 `sinking_fund_items.id`；`'none'` = 明確不屬於任何攤提；`NULL` = 舊紀錄，依項目名稱比對攤提（`0028`，v2.5.0）。月度總支出用攤提提撥代表已對應的紀錄，未對應的紀錄當月直接計入 |
| `created_at` / `updated_at` / `deleted_at` / `version` | `TEXT` / `INTEGER` | 標準同步欄位 | 軟刪除與樂觀鎖 |

---

#### 4. `asset_items`（資產、負債、活存、持股、貸款與觀察清單統一實體）
- **主鍵**：`PRIMARY KEY (user_id, id)`
- **索引**：
  - `idx_asset_user_updated (user_id, updated_at)`
  - `idx_asset_user_sort (user_id, sort_order, created_at)`（`0008`）
  - `idx_asset_user_ledger (user_id, ledger_id)`（`0011`）
- **設計說明**：透過特徵旗標（`is_linked_savings`、`is_amortizing_loan`、`is_watchlist`、`exclude_from_net_worth`）在同一張表支援五種資產型態，共用拖曳排序、自動行情排程與一鍵型態轉換（如觀察股 → 正式持股）。

| 欄位分組 | 欄位 | 型別 | 預設 | 說明 |
| --- | --- | --- | --- | --- |
| **識別與歸屬** | `user_id`, `id` | `TEXT` | `PK` | 租戶與資產 UUID |
| | `ledger_id` | `TEXT` | `'default'` | 所屬帳本 ID（`0011`） |
| | `exclude_from_net_worth` | `INTEGER` | `0` | `1`＝單筆排除不計入個人總資產（`0011`） |
| | `quote_checked_at` | `TEXT` | `NULL` | 最後一次嘗試抓取報價的時間（不論成功與否；`0016`，v1.8.13）。排程依此排序，最久未嘗試者優先，避免下市或錯誤代號長期占用對外請求額度；僅供伺服器使用，不同步、不遞增 `change_seq` |
| | `sort_order` | `INTEGER` | `0` | 手動拖曳排序順序（`0008`） |
| **基本分類與估值** | `update_mode` | `TEXT` | `'手動快照'` | `手動快照` / `自動更新` |
| | `major_type` | `TEXT` | `'資產'` | `資產` / `負債` |
| | `sub_category` | `TEXT` | `NOT NULL` | 活存、定存/現金、台股、美股/ETF、房貸等 |
| | `liquidity` | `TEXT` | `'中流動'` | 高流動／中流動／低流動／負債 |
| | `item_name` | `TEXT` | `NOT NULL` | 項目名稱 |
| | `quantity_or_amount` | `REAL` | `0` | 股數或基準原幣餘額 |
| | `currency` | `TEXT` | `'TWD'` | `TWD` / `USD` |
| | `unit_price` | `REAL` | `1` | 最新單價（非股票為 `1`） |
| | `note` | `TEXT` | `''` | 備註 |
| **股市行情與觀察清單** | `ticker` | `TEXT` | `''` | 股票代碼（如 `0050`、`VOO`、`NVDA`） |
| | `previous_close` | `REAL` | `NULL` | 前一交易日收盤價，用於計算今日漲跌與配色（`0010`） |
| | `price_updated_at` | `TEXT` | `NULL` | 股價最後自動更新時間 |
| | `cost_basis` | `REAL` | `NULL` | 期初總成本（原幣，`0004`） |
| | `stock_category` | `TEXT` | `''` | 持股分類：個股／ETF／特別股或自訂（`0009`） |
| | `is_watchlist` | `INTEGER` | `0` | `1`＝觀察清單（自動更價、嚴格排除總資產，`0010`） |
| **活存即時連動** | `is_linked_savings` | `INTEGER` | `0` | `1`＝連動活存帳戶（`0003`） |
| | `balance_anchor_date` | `TEXT` | `NULL` | 基準生效日（YYYY-MM-DD，亦供貸款使用） |
| | `balance_anchor_at` | `TEXT` | `NULL` | 基準精確時間戳（防止同日舊帳重複扣算） |
| | `is_default_savings` | `INTEGER` | `0` | `1`＝所屬帳本內預設連動活存（同 `ledger_id` 互斥） |
| **貸款本息均攤推算** | `is_amortizing_loan` | `INTEGER` | `0` | `1`＝啟用按月本息均攤推算（`0005`） |
| | `loan_annual_rate` | `REAL` | `NULL` | 貸款年利率（%） |
| | `loan_monthly_payment` | `REAL` | `NULL` | 每月固定月付金 |
| | `loan_billing_day` | `INTEGER` | `NULL` | 每月扣款日（1～31） |
| **銀行帳號與定存期限** | `bank_code` | `TEXT` | `NULL` | 金融機構代碼，3 碼數字（`0035`，v2.34.0）。只有現金類帳戶（連動活存，或無代號且單價為 1 的資產）可填，其餘一律 `NULL` |
| | `bank_account_no` | `TEXT` | `NULL` | 帳號，只存數字與英文字母（4～34 碼，`0035`）。不送 AI、不進推播與 CSV 匯出；共同帳本成員可見 |
| | `td_start_date` | `TEXT` | `NULL` | 定存起存日 YYYY-MM-DD（`0035`）。只限非連動的現金類帳戶，與 `td_term_months` 須同時有值 |
| | `td_term_months` | `INTEGER` | `NULL` | 定存期數（月），`CHECK 1～120`（`0035`）。到期日＝起存日加期數，超過月底時夾到月底；到期前 7 天與當天推播提醒 |
| **同步欄位** | `created_at`, `updated_at`, `deleted_at`, `version` | `TEXT` / `INTEGER` | 標準 | 軟刪除與樂觀鎖 |

---

#### 5. `savings_adjustments`（活存本金存轉調整紀錄）
- **主鍵**：`PRIMARY KEY (user_id, id)`
- **索引**：`idx_savings_adj_user_account (user_id, account_id)`、`idx_savings_adj_user_updated (user_id, updated_at)`、`idx_savings_adj_user_transfer (user_id, transfer_group_id) WHERE transfer_group_id IS NOT NULL`（`0012`）
- **欄位**：`user_id`, `id`, `account_id`（對應 `asset_items.id`）, `date`, `amount`（正＝存入／負＝轉出）, `twd_amount`, `note`, `transfer_group_id`（配對互轉識別碼，`0012`）, `created_at`, `updated_at`, `deleted_at`, `version`。
- **用途**：記錄銀行間轉帳或本金移轉，更新活存即時餘額而不扭曲損益與儲蓄率；成對帳戶互轉透過 `transfer_group_id` 關聯以支援雙向一鍵撤銷。

---

#### 6. `stock_transactions`（持股買賣與配息／配股異動）
- **主鍵**：`PRIMARY KEY (user_id, id)`
- **索引**：`idx_stock_tx_user_asset (user_id, asset_id)`、`idx_stock_tx_user_updated (user_id, updated_at)`
- **欄位**：`user_id`, `id`, `asset_id`（對應 `asset_items.id`）, `date`, `tx_type`（`buy` / `sell` / `cash_dividend` / `stock_dividend`）, `shares`, `total_amount`, `fee`, `linked_cashflow_id`（選填對應 `cashflow_logs.id`）, `note`, `created_at`, `updated_at`, `deleted_at`, `version`。

---

#### 7. `recurring_items`（每月／定期固定收支規則）
- **主鍵**：`PRIMARY KEY (user_id, id)`
- **索引**：`idx_recurring_user_updated (user_id, updated_at)`、`idx_recurring_user_sort (user_id, sort_order, created_at)`、`idx_recurring_user_ledger (user_id, ledger_id)`
- **欄位**：`user_id`, `id`, `ledger_id`（`0011`）, `item_name`, `category`, `type`, `amount`, `currency`, `cycle`（月繳／年繳／特定月／一次性）, `billing_spec`, `post_day`（`0022`，每月入帳日 1～31，預設 1；該月沒有這天則記在月底）, `status`（啟用／停用）, `linked_account_id`, `sort_order`, `note`, `created_at`, `updated_at`, `deleted_at`, `version`。

---

#### 8. `sinking_fund_items`（攤提與預備金項目）
- **主鍵**：`PRIMARY KEY (user_id, id)`
- **索引**：`idx_sinking_user_updated (user_id, updated_at)`、`idx_sinking_user_sort (user_id, sort_order, created_at)`
- **欄位**：`user_id`, `id`, `item_name`, `category`, `total_amount`, `months`（預設 `12`）, `due_note`, `status`, `start_ym`（`0026`，開始月份 `YYYY-MM`；`NULL` = 不限期間的舊項目）, `repeat_yearly`（`0026`，`1` = 每年從開始月份重新起算，`0` = 開始月 + 月數 − 1 後自動結束）, `fund_kind`（`0026`，`save_first` 先存後付／`amortize` 已付分攤，只影響顯示）, `sort_order`, `note`, `created_at`, `updated_at`, `deleted_at`, `version`。
- **計入規則（v2.1.0）**：某月的提撥 ＝ 該月在期間內的啟用項目 `round(total_amount / months)` 合計；總覽、記帳頁預算與月底快照都依各自的月份計算。

---

#### 9. `networth_history`（每月淨資產歷史快照）
- **主鍵**：`PRIMARY KEY (user_id, year_month)`
- **索引**：`idx_networth_user_updated (user_id, updated_at)`
- **欄位**：`user_id`, `year_month`, `snapshot_date`, `total_assets`, `total_liabilities`, `net_worth`, `high_liquidity_assets`, `investment_assets`, `insurance_assets`, `monthly_income`, `monthly_consumption`, `savings_rate`, `note`, `updated_at`, `breakdown_json`（`0031`，v2.11.0）, `items_json`（`0044`，v2.79.0）。
- **`breakdown_json`**：`TEXT NOT NULL DEFAULT '{}'`，快照當下各細分類的台幣金額 `{"assets":{"活存":…,"台股":…},"liabilities":{"房貸餘額":…}}`，供「自訂淨資產統計」自由勾選分類；`'{}'` 表示 0031 之前的快照（只有合計，只能推算投資類整組、保單、負債全部的組合）。
- **`items_json`**：`TEXT NOT NULL DEFAULT '[]'`，快照當下每個帳戶、每檔持股與每筆負債的明細陣列（含未計入淨資產項目，`included: false`），不存銀行代碼、帳號與備註；`'[]'` 表示 0044 之前的快照。單月最多 500 列（超額依 `included × side × subCategory` 彙總）。
- **口徑**：僅彙總 `isAssetIncludedInNetWorth === true`（排除觀察清單、獨立帳本與單筆排除項目）與 `include_in_net_worth = 1` 帳本的流水收支。

---

#### 10. `memos`（Memo 快速筆記，`0030`，v2.8.0）
- **主鍵**：`PRIMARY KEY (user_id, id)`
- **索引**：`idx_memos_user_seq (user_id, change_seq)`、`idx_memos_user_ledger (user_id, ledger_id, deleted_at)`
- **欄位**：`user_id`, `id`, `ledger_id`（v2.8.0 一律 `default`）, `title`（≤ 80 字）, `body`（Markdown 原文，≤ 20,000 字）, `pinned`, `color`（`''`／`yellow`／`green`／`blue`／`pink`／`gray`）, `tags_json`, `linked_cashflow_ids_json`（連結的流水帳 id，≤ 20 筆；不建外鍵，帳刪除後前端略過失效的 id）, `sort_order`, `created_at`, `updated_at`, `deleted_at`, `version`, `change_seq`, `updated_by`。
- **上限**：每位使用者 500 篇未刪除的 memo。規格見 [`SDD_memos.md`](./SDD_memos.md)。

---

### B. 認證、安全與家庭多租戶（9 張表）

| 資料表 | 主鍵 | 核心欄位與索引 | 用途 |
| --- | --- | --- | --- |
| `users` | `id` | `username (UNIQUE NOCASE)`, `display_name`, `role ('admin'\|'member')`, `password_hash`, `password_salt`, `pin_enabled`, `pin_hash`, `pin_salt`, `pin_rev`（`0038`，v2.53.0）, `show_utility_tab`, `is_active`, `created_at`, `updated_at`, `last_login_at` | 多租戶帳號主表（`0007`／`0038`） |
| `auth_sessions` | `token_hash` | `user_id`（`idx_auth_sessions_user`）, `device_label`, `expires_at`, `created_at`, `last_seen_at` | 伺服器端登入 Session（SHA-256） |
| `auth_passkeys` | `credential_id` | `user_id`（`idx_auth_passkeys_user`）, `public_key`, `counter`, `transports`, `device_name`, `created_at` | WebAuthn / Face ID Passkey 憑證 |
| `auth_challenges` | `challenge` | `user_id`, `purpose`, `expires_at` | WebAuthn 5 分鐘一次性 Challenge |
| `auth_invites` | `id` | `code_hash (UNIQUE)`, `note`, `created_by`, `expires_at`, `used_by`, `used_at`, `revoked_at`, `created_at`（`idx_auth_invites_created`） | 家庭成員一次性邀請碼（`0007`） |
| `auth_password_resets` | `id` | `target_user_id`（`idx_auth_resets_target`）, `token_hash (UNIQUE)`, `created_by`, `expires_at`, `used_at`, `created_at` | 零知情管理員協助密碼重置碼（`0007`） |
| `auth_rate_limits` | `ip_key` | `fail_count`, `locked_until`, `updated_at` | 登入失敗次數與暫時鎖定（429 防護） |
| `mcp_tokens` | `id` | `user_id`（`idx_mcp_tokens_user`）, `token_hash (UNIQUE)`, `token_hint`（末四碼）, `name`, `scopes`（以空白分隔）, `credential_salt`（建立當下的 `users.password_salt`，不符即失效）, `created_at`, `expires_at`, `last_used_at`, `revoked_at` | MCP 個人存取權杖（`0043`，Pkg N）：只存 SHA-256，不經過同步。變更或重設主密碼、停用帳號時在同一個交易撤銷；過期或撤銷超過 30 天由每日排程刪除 |
| `mcp_usage` | `(day, user_id)` | `rows_read`, `calls` | MCP 每日用量（`0043`，Pkg N）：`day` 為 UTC 日期，只有計數，7 天前的紀錄由每日排程刪除。目前尚未寫入，待 `/api/mcp` 端點實作 |
| `auth_owner` | `id (CHECK id=1)` | `password_hash`, `password_salt`, `pin_*`, `updated_at` | `0001` 單人版遺留表（保留作升級相容） |

---

### C. 同步輔助、排程與水電分攤工具（4 張表）

| 資料表 | 主鍵 | 核心欄位與索引 | 用途 |
| --- | --- | --- | --- |
| `sync_idempotency` | `(user_id, mutation_id)` | `applied_at` | 記錄已執行的離線 Mutation UUID，防止網路重試重複套用 |
| `rent_utility_records` | `(user_id, period)` | `is_baseline`, `cur_total`, `cur_6f`, `total_elec`, `total_water`, `f6_people`, `f5_people`, `cur_a`, `cur_b`, `cur_c`, `created_at`, `updated_at`, `deleted_at`, `version`（`idx_rent_utility_user_updated`） | 各期電表／水電費分攤紀錄（`0002`） |
| `rent_utility_settings` | `user_id` | `rent_6f`, `rent_a`, `rent_b`, `rent_c`, `updated_at`, `version` | 各房固定房租金額設定（`0002`） |
| `automation_runs` | `(user_id, kind, period)` | `kind`（`recurring` / `snapshot`）、`period`（`YYYY-MM`）、`status`（`done` / `partial` / `failed`）、`detail`、`updated_at` | 排程執行紀錄（`0016`，v1.8.13 H6）：每次排程先補跑沒有 `done` 的本月常態入帳（帳號在當月之前建立）與上月月底快照；migration 以「本月已有自動入帳」「上月已有快照」為證據標記為已完成，部署不會回補過去的期間 |
| `dividend_schedule` | `(code, ex_date)` | `source`（`twse` / `tpex`）、`cash_per_share`（稅前；`NULL` = 尚未公告）、`fetched_at`（`idx_dividend_schedule_ex_date`） | **全市場共用**的除權息預告（`0041`，Pkg J2）：不屬於任何使用者、沒有 `user_id`、不經過同步。每天台北 06:00 由排程以「完整清單取代未來公告／部分錯誤只 upsert」寫入，30 天前的資料清除 |

---

## 4. 用戶端離線資料庫架構（IndexedDB：`LocalFinanceDB`）

前端透過 [`LocalFinanceDB`](../web/src/db/localDb.ts) 在瀏覽器建立**按帳號隔離的獨立資料庫**（管理員為 `personal-finance-pwa-db`，其他成員為 `personal-finance-pwa-db:<userId>`），確保同裝置切換帳號不會看到彼此資料。

```mermaid
flowchart LR
  UI["PWA UI (0ms 秒開秒記)"] --> SE["SyncEngine"]
  SE --> KV["IndexedDB Store: kv\n- snapshot (完整 FinanceSnapshot)\n- meta (lastSyncedAt / PIN / Passkey)\n- conflicts (SyncConflict[])\n- rejections (SyncRejection[])"]
  SE --> OB["IndexedDB Store: outbox\nkeyPath: mutationId\nindex: clientTimestamp\n(自動整併同筆離線修改)"]
  OB -- "POST /api/sync\n(帶 baseVersion + mutationId)" --> W["Cloudflare Worker\nworker/sync.ts"]
  W -- "條件式樂觀鎖 & batch 原子寫入" --> D1["Cloudflare D1 (22 張表)"]
  D1 -- "serverTime + delta + conflicts + rejected" --> SE
```

- **單一 Transaction 原子寫入與先存後改**：`commitLocalMutation()` 先於同一筆 IndexedDB 交易內原子持久化 `kv['snapshot']` 與 `outbox` 後才更新記憶體狀態；自動整併同一筆紀錄的離線編輯時會排除已送出等待回應的 in-flight 異動，並於 ack 後針對所有實體自動 rebase 最新 `version`。
- **資料結構標記與降版保護（Pkg I1，v2.58.4 起）**：`kv['layout']` 記錄本機資料結構（`'snapshot-v1'` 為整份快照；`'records-v2'` 保留給 Pkg I2 的逐筆儲存）。開啟時不再指定固定版本號，先判定實際結構；需要轉換時以「目前版本 + 1」重開，轉換一律在 `onupgradeneeded` 的版本變更交易中完成（IndexedDB 版本號只當計數器，永遠往上加）。`kv` 有 `crypto` 標頭或標記值不認得時判定為無法辨識，不讀取、不轉換、不清除。其他分頁轉換資料庫時，舊分頁顯示「請重新整理」橫幅。詳見 [`SDD_indexeddb_record_store.md`](./SDD_indexeddb_record_store.md) §2。
- **衝突、拒絕、游標與 Epoch 保護**：伺服器以條件式 `UPDATE ... WHERE user_id = ? AND id = ? AND version = ?`（新建採 `INSERT ... ON CONFLICT DO NOTHING`）、`sync_idempotency` 與單調遞增 `user_sync_state.change_seq` 合併於同一 `db.batch()` 原子執行；`updated_at` 一律寫入伺服器時間（舊版無 `baseVersion` 客戶端改以 `sync_lww_timestamps` 維持 LWW 相容）；`replace` 覆蓋匯入會遞增 `data_epoch` 通知其他裝置完整重載；並支援 `X-Expected-User`（409 防跨帳號寫入）、`BroadcastChannel` 跨分頁帳號切換、Web Locks、分批同步（單批上限 50／伺服器上限 200）與逾時退避重試。

---

## 5. Migration 演進總覽（`0001` → `0024`）

| 版本 | 檔案 | 主要變更 |
| --- | --- | --- |
| `0001` | `0001_initial.sql` | 建立 12 張基礎表（設定、流水、固定收支、稅金攤提、資產、淨值歷史、驗證與冪等表） |
| `0002` | `0002_rent_utility.sql` | 新增 `rent_utility_records`、`rent_utility_settings` 水電分攤表 |
| `0003` | `0003_savings_linkage.sql` | 新增 `savings_adjustments`；擴充活存即時連動欄位與基準日防呆 |
| `0004` | `0004_stock_cost_basis.sql` | 新增 `stock_transactions` 與 `asset_items.cost_basis` 持股成本／配息追蹤 |
| `0005` | `0005_loan_amortization.sql` | `asset_items` 新增貸款本息均攤自動還本推算欄位 |
| `0006` | `0006_optimistic_versioning.sql` | 所有可同步資料表全面導入 `version` 樂觀鎖欄位 |
| `0007` | `0007_multi_tenant.sql` | 新增 `users`、`auth_invites`、`auth_password_resets`；重建 11 張業務表改為 `(user_id, ...)` 複合主鍵 |
| `0008` | `0008_sort_order_and_pnl_scheme.sql` | 新增 `pnl_color_scheme` 自訂正負配色與 `sort_order` 手動拖曳排序 |
| `0009` | `0009_stock_categories.sql` | 新增 `stock_category` 與 `custom_stock_categories` 持股自訂分類 |
| `0010` | `0010_watchlist_and_prev_close.sql` | `asset_items` 新增 `is_watchlist`（觀察清單）與 `previous_close`（昨收價） |
| `0011` | `0011_multi_ledger.sql` | 新增 `ledgers` 表並種子 `default` 主帳本；`cashflow_logs`、`asset_items`、`recurring_items` 全面加入 `ledger_id`，`asset_items` 加入 `exclude_from_net_worth` |
| `0012` | `0012_transfer_group.sql` | `savings_adjustments` 新增 `transfer_group_id` 欄位與局部索引，支援帳戶互轉雙向成對撤銷 |
| `0013` | `0013_sync_cursor_epoch_and_auto_fx.sql` | 新增 `user_sync_state`（單調 `change_seq` 與 `data_epoch`）與 `sync_lww_timestamps`；11 張可同步表加入 `change_seq` 與複合索引；`app_settings` 加入 `auto_fx_enabled`（排程自動匯率開關） |
| `0014` | `0014_auth_challenge_expiry_index.sql` | `auth_challenges(expires_at)` 索引，避免每次 Passkey options 請求清理過期 challenge 時全表掃描 |
| `0015` | `0015_security_events.sql` | 新增 `auth_security_events` 稽核表（例如以管理員重置碼重設密碼），成員登入時顯示 30 天內的安全通知 |
| `0016` | `0016_automation_runs.sql` | 新增 `automation_runs` 排程執行紀錄，支援錯過的常態入帳與月底快照自動補跑（v1.8.13） |
| `0017` | `0017_drop_owner_default.sql` | 重建 12 張租戶資料表，移除 `0007` 留下的 `user_id DEFAULT 'owner'`；欄位、資料與索引不變，漏填 `user_id` 的 INSERT 改為直接失敗（v1.8.16） |
| `0018` | `0018_rebalance_targets.sql` | `app_settings` 新增 `rebalance_targets_json`（資產再平衡目標比例，v1.10.0） |
| `0019` | `0019_custom_categories_and_templates.sql` | `app_settings` 新增 `custom_categories_json` 與 `quick_templates_json`（自訂分類與常用範本，v1.11.0） |
| `0020` | `0020_multi_currency.sql` | `app_settings` 新增 `enabled_currencies_json` 與 `fx_rates_json`（多幣別與交叉匯率表，v1.12.0） |
| `0021` | `0021_financial_goals.sql` | 新增 `financial_goals` 同步表（複合主鍵 `(user_id, id)`、無 `DEFAULT 'owner'`、支援 5 種目標追蹤與達成日期推估，v1.13.0） |
| `0022` | `0022_recurring_post_day.sql` | `recurring_items` 新增 `post_day INTEGER NOT NULL DEFAULT 1`（固定收支每月入帳日，自動入帳的流水帳記在此日；既有項目維持 1 日，v1.13.1） |
| `0023` | `0023_split_receivables.sql` | 新增 `split_receivables` 同步表（複合主鍵 `(user_id, id)`、無 `DEFAULT 'owner'`、支援多對象拆帳代墊、部分／全額收回、跨幣別匯差、免還轉列支出與原子群組同步，v1.14.0） |
| `0024` | `0024_credit_cards_and_installments.sql` | `asset_items` 新增信用卡帳單週期／額度欄位；新增 `installment_plans` 同步表（複合主鍵 `(user_id, id)`、無 `DEFAULT 'owner'`）；`cashflow_logs` 新增 `installment_plan_id` / `installment_seq` 與唯一冪等索引（v1.15.0） |
| `0026` | `0026_sinking_schedule.sql` | `sinking_fund_items` 新增 `start_ym`、`repeat_yearly`、`fund_kind`（攤提期間：期滿自動結束或每年重複；既有項目 `start_ym` 為 `NULL`，維持不限期間的原行為，v2.1.0） |
| `0027` | `0027_budget_scope.sql` | `app_settings` 新增 `budget_scope_json TEXT NOT NULL DEFAULT '{}'`（預算池：訂閱、固定支出、大額攤提是否從每月預算扣；既有帳號只扣日常花費，與先前相同，v2.4.0） |
| `0028` | `0028_cashflow_sinking_link.sql` | `cashflow_logs` 新增 `sinking_item_id TEXT`（「稅金與大額」對應的攤提；未對應攤提的大額支出改為當月計入月度總支出，v2.5.0） |
| `0029` | `0029_cash_split.sql` | `app_settings` 新增 `cash_split_json TEXT NOT NULL DEFAULT '{}'`（現金分配計算機的人員、分擔項目與金額改為同步到雲端，v2.7.0） |
| `0030` | `0030_memos.sql` | 新增 `memos` 資料表（Memo 快速筆記：Markdown 內文、置頂、顏色、標籤、`linked_cashflow_ids_json` 連結的流水帳 id；複合主鍵 `(user_id, id)`，v2.8.0） |
| `0031` | `0031_networth_breakdown.sql` | `networth_history` 新增 `breakdown_json TEXT NOT NULL DEFAULT '{}'`（月底快照各細分類金額，供自訂淨資產統計；未遷移時快照照常寫入合計，v2.11.0） |
| `0032` | `0032_push_subscriptions.sql` | 新增 `push_subscriptions`：每台裝置的 Web Push 訂閱（endpoint、p256dh、auth）與通知設定（每日記帳提醒、提醒時間、預算提醒），以及避免重複發送的狀態（`last_daily_on`、`budget_month`、`budget_level`、`failure_count`）。刪除使用者時一併刪除（v2.13.0） |
| `0033` | `0033_ai_assistant.sql` | 新增 `ai_keys`（每個帳號自己的 Gemini API 金鑰，以 Worker secret `AI_KEY_ENCRYPTION_KEY` 做 AES-GCM 加密、附加資料綁 user id；`key_hint` 只存末四碼；`model` 模型名稱）與 `ai_usage`（每人每天的呼叫次數與 token 數，用於每日上限 `AI_DAILY_LIMIT`）。刪除使用者時一併刪除（v2.15.0）。v2.70.0 起，AI 補分類（Decisions API）的次數另外記在 `day` 為 `YYYY-MM-DD#decide` 的列，上限 `AI_DECISION_DAILY_LIMIT`，不需要新的 migration |
| `0034` | `0034_push_bill_alerts.sql` | 在 `push_subscriptions` 加入 `bill_alert`（每台裝置的帳單與到期提醒，預設開啟）及 `sent_alerts_json`（去重鍵與送出日期，保留最多 45 天並控制在 2 KB 內）。沿用既有每小時推播排程（v2.28.0） |
| `0035` | `0035_account_bank_info.sql` | `asset_items` 新增 `bank_code`、`bank_account_no`、`td_start_date`、`td_term_months`（現金類帳戶的銀行代碼、帳號與定存期限；推播去重鍵 `td:<assetId>:<到期日>:-7`／`:0`）。未遷移時同步帶入這些值會被拒絕並提示遷移，備份匯入則略過這些欄位（v2.34.0） |
| `0036` | `0036_budgets_projects_subs_perks.sql` | `app_settings` 新增 `category_budgets_json`、`project_budgets_json`；`recurring_items` 新增 `trial_end_date`（免費試用到期日，推播去重鍵 `trial:<recurringId>:<到期日>:-3`／`:-1`）；`asset_items` 新增 `card_perks_json`（信用卡回饋規則）。+0 額外 D1 查詢（v2.39.0–v2.42.0） |
| `0040` | `0040_tax_insurance_month_close.sql` | `app_settings` 新增 `tax_profile_json`（股利稅務試算設定，Pkg E）、`insurance_policies_json`（保單總覽，Pkg F）與 `month_close_json`（月結對帳紀錄，Pkg G）。向後相容、+0 額外 D1 查詢（v2.56.0–v2.58.0） |
| `0041` | `0041_dividend_schedule.sql` | 新增 `dividend_schedule`（全市場共用的除權息預告；除息提醒與股票頁「近期除息」使用，Pkg J2）。向後相容的新表（v2.58.0） |
| `0043` | `0043_mcp_tokens.sql` | 新增 `mcp_tokens`（MCP 個人存取權杖，只存 SHA-256 雜湊與末四碼）與 `mcp_usage`（每日用量計數），Pkg N。向後相容的新表；未遷移時改密碼、重設密碼、停用帳號與每日清理照常運作，`/api/mcp-tokens` 回 `503`。跳過的 `0042` 由 Pkg L3 預留（v2.64.2） |
| `0044` | `0044_networth_items.sql` | `networth_history` 新增 `items_json TEXT NOT NULL DEFAULT '[]'`（月底快照每個帳戶、每檔持股與每筆負債的明細，Pkg NS1）。向後相容；建立快照時未遷移會略過缺少的欄位照常寫入合計，但匯入含明細的備份時會中止並提示先執行 `0044`（v2.79.0） |

---

## 6. 部署後維運備註（v1.8.4+ 歷史股價／昨收校正）

- **一次性行情校正（F10）**：從 `v1.8.3` 或更早版本升級後，雲端 D1 內既有 `asset_items` 可能殘留舊版排程或 Yahoo `range=5d` 寫入的錯誤 `unit_price` / `previous_close`。部署後請在前端「持股」或「設定」頁點擊一次「更新股價匯率」（`POST /api/market/refresh`）。**注意**：只有「這次報價抓取成功」的標的會被覆寫；一直抓不到報價（代號錯誤、資料來源失敗）的列會保留舊值。可用下列查詢找出部署日之後仍未成功更新的自動更新標的，逐一檢查代號或改為手動輸入：

  ```sql
  SELECT user_id, id, item_name, ticker, unit_price, previous_close, price_updated_at
  FROM asset_items
  WHERE update_mode = '自動更新' AND deleted_at IS NULL
    AND (price_updated_at IS NULL OR price_updated_at < '<部署日期，例如 2026-11-26>');
  ```
- **沒有 `clientEpoch` 的客戶端（R-2）**：伺服器在發生過 replace 還原（`data_epoch > 1`）之後，若收到不帶 `clientEpoch` 且含 mutation 的請求，一律回傳 `epochMismatch` + 完整資料、不套用任何 mutation。目前的網頁客戶端會帶上本機 `dataEpoch`（新裝置為 `null` 時會先完整拉取並採用伺服器回傳的 epoch），因此只有極舊版本或 meta 遺失的裝置會走到這條路徑；其待送變更會被凍結並由使用者決定捨棄或重新套用。
- **參照完整性（v1.8.12，M3）**：同步寫入 `cashflow_logs`、`recurring_items`、`asset_items`、`savings_adjustments`、`stock_transactions` 時，本次有變更的 `ledger_id`、`linked_account_id`、`account_id`、`asset_id` 必須指向同一使用者、未刪除的紀錄（寫入語句內 `AND EXISTS (...)`，`default` 帳本永遠有效），否則拒絕；沒有變更的既有參照（舊資料可能已懸空）照常放行。v1.8.17：請求未帶 `refsOrdered: true`（v1.8.11 舊客戶端）時，參照「從未存在」的紀錄照 v1.8.11 行為放行（該紀錄多半仍在舊客戶端的待上傳佇列中），參照「已刪除」的紀錄仍拒絕；目前版本的客戶端一律帶 `refsOrdered: true`，維持嚴格檢查。JSON 匯入時帳本參照必須能對應到匯入內容、`default` 或（merge 模式）雲端現有帳本。
- **原子群組（v1.8.12，M4）**：帶有相同 `atomicGroupId` 的 mutation（帳戶互轉的兩邊與手續費、成對刪除）在同一個 D1 batch 寫入，每筆主寫入後的守衛語句在 0 列變更時讓整個 batch 失敗並回滾；舊版客戶端在同一請求中送出、`transferGroupId` 相同的存轉新增也視為一組。
- **資源上限（v1.8.13，H5 / H6）**：同步、匯入、手動更新報價與排程都以「每次呼叫 50 次 D1 查詢、50 個對外請求」（Workers 免費方案）為預算；付費方案可在 `[vars]` 設定 `D1_QUERY_BUDGET`（例如 `900`）與 `SUBREQUEST_BUDGET` 提高上限。同步伺服器每次請求最多處理 20 筆異動（與客戶端批次大小一致），預算不足時其餘異動不回應確認、由客戶端下一次請求再送。
- **`auth_rate_limits.locked_until`**：自 v1.8.3 起限速改以固定時間窗計數，此欄位仍會寫入但已不再被讀取；保留欄位以免破壞既有資料，未來重建該表時可移除。

