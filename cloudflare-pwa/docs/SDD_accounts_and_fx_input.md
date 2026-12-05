# SDD：帳戶銀行帳號、現金與活存帳戶詳細頁、金額欄位幣別換算（`v2.34.0` ～ `v2.36.0`）

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **修訂紀錄**：r1 初版；r2 依使用者回覆加入定存期限與到期提醒（Pkg A）、換算資訊寫入備註（Pkg C），並確定銀行帳號不加密儲存。
> **基準版本**：`v2.33.0`（`DB_SCHEMA_VERSION = '0034'`）
> **涵蓋主題**：
> 1. 帳戶新增「銀行代碼＋帳號」欄位，定存帳戶可設定起存日與期數並提醒到期
> 2. 新增「現金與活存」帳戶詳細頁
> 3. 所有金額輸入欄位可用其他幣別換算後帶入

---

## 1. 共通準則

沿用 `SDD_v2.25_v2.33_roadmap.md` 第 1 節的硬性準則，本文件特別相關的幾條：

1. **雙介面版本對齊**：新入口同步註冊於 `web/src/ui/featureEntries.ts`（簡潔版放在「更多」時補 `moreTab.ts` 的 `MORE_ACTIONS`），並通過 `tests/feature-entries.test.ts` 與 `tests/e2e/ui-variants.e2e.mjs`。
2. **離線優先**：詳細頁與幣別換算都只用本機資料與已儲存的匯率（`settings.fxRates`），不發網路請求。
3. **金額計算一律走 `shared/` 純函式**，UI 不自行換算或四捨五入。
4. **隱私**：銀行帳號屬敏感資料，鎖定畫面通知、AI 請求、日誌一律不得帶出（見 3.1-E）。

---

## 2. 工作包與版本

| 工作包 | 版本 | 內容 | Migration | 依賴 |
| :--- | :--- | :--- | :--- | :--- |
| **Pkg A** 帳戶銀行帳號與定存期限 | `v2.34.0` | `asset_items` 新增 `bank_code`、`bank_account_no`、`td_start_date`、`td_term_months`；活存／定存現金帳戶的編輯表單、遮罩顯示與複製；定存到期提醒 | **`0035`** | 推播沿用 v2.28.0 帳單提醒 |
| **Pkg B** 現金與活存詳細頁 | `v2.35.0` | 新頁面：總覽、各帳戶卡片、單一帳戶明細 | 無 | 顯示帳號需 Pkg A；其餘可並行 |
| **Pkg C** 金額幣別換算 | `v2.36.0` | 共用換算元件，套用到所有金額輸入欄位 | 無 | 無，可與 A、B 並行 |

三包各自一個 PR。Pkg A 有 migration，必須獨立。Pkg C 會碰很多表單檔案，建議在 A、B 合併後再開工，降低衝突。

---

## 3. 各工作包規格

### 3.1 Pkg A：帳戶銀行代碼、帳號與定存期限（`v2.34.0`）

#### A. 適用帳戶
- 「現金與活存帳戶」＝ `shared/calculations.ts` 的 `isTransferableAccount(item)` 為 true 的帳戶：連動活存（`isLinkedSavings`），以及沒有代號、`unitPrice === 1` 的資產（例如細分類別「定存/現金」）。
- 信用卡、股票、負債不提供此欄位（表單不顯示；驗證時若帶入值一律清為 `null`）。

#### B. 資料模型
`migrations/0035_account_bank_info.sql`：
```sql
ALTER TABLE asset_items ADD COLUMN bank_code TEXT;
ALTER TABLE asset_items ADD COLUMN bank_account_no TEXT;
ALTER TABLE asset_items ADD COLUMN td_start_date TEXT;
ALTER TABLE asset_items ADD COLUMN td_term_months INTEGER CHECK (td_term_months IS NULL OR td_term_months BETWEEN 1 AND 120);
```
`shared/types.ts` 的 `AssetItem` 新增：
```ts
/** v2.34.0 (0035): 金融機構代碼，3 碼數字（例如 822）；null = 未填 */
bankCode?: string | null;
/** v2.34.0 (0035): 帳號，只存數字與英文字母（輸入時的空白、連字號會移除）；null = 未填 */
bankAccountNo?: string | null;
/** v2.34.0 (0035): 定存起存日 YYYY-MM-DD；null = 不是定存或未設定 */
tdStartDate?: string | null;
/** v2.34.0 (0035): 定存期數（月），1–120；與 tdStartDate 須同時有值 */
tdTermMonths?: number | null;
```

#### C. 驗證（`shared/validation.ts` 的 `validateAssetInput`）
- `bankCode`：去除空白後須符合 `/^\d{3}$/`；空字串視為 `null`。
- `bankAccountNo`：先移除空白與 `-`，轉大寫，須符合 `/^[0-9A-Z]{4,34}$/`（上限 34 涵蓋 IBAN 等海外帳號）；空字串視為 `null`。
- 只填帳號、沒填銀行代碼是允許的（例如海外帳戶）；只填代碼、沒填帳號也允許。
- 非適用帳戶一律存 `null`。
- `tdStartDate`／`tdTermMonths`：只適用於非連動的現金類帳戶（`isTransferableAccount` 且 `!isLinkedSavings`，例如細分類別「定存/現金」）；兩者須同時有值或同時為 `null`；起存日須為有效日期；期數為 1–120 的整數。連動活存與其他帳戶一律存 `null`。

#### D. 銀行代碼清單（`shared/bankCodes.ts`，新增）
- 匯出 `TW_BANK_CODES: Array<{ code: string; name: string }>`，供下拉選單與顯示名稱查詢；`bankName(code)` 查不到時回傳 `null`。
- 下拉選單可搜尋，也允許手動輸入清單外的 3 碼代碼（新銀行或清單未收錄時不擋）。
- 清單內容實作時須以財金資訊公司公告的金融機構代碼為準逐筆核對，例如 `004` 臺灣銀行、`700` 中華郵政、`808` 玉山銀行、`812` 台新銀行、`822` 中國信託。

#### E. 同步、匯出與隱私
- **同步**：四個新欄位（含定存的 `tdStartDate`、`tdTermMonths`）比照 `creditDueDay` 等既有欄位，更新 `worker/sync.ts` 的 `mapAssetRow`、asset upsert 欄位清單、匯入路徑的欄位偵測（參考 `hasCcColsImport` 的作法，舊 schema 時略過新欄位），以及 `worker/entityRegistry.ts`。
- **共同帳本**：帳戶若屬於共同帳本，成員都看得到帳號。在表單欄位下方顯示提示「共同帳本的成員都能看到此帳號」。
- **AI**：`shared/ai*.ts` 組請求時不得包含 `bankCode`、`bankAccountNo`。補單元測試：在快照中放入帳號，斷言 AI 請求內容不含該字串。
- **推播與日誌**：通知文字、`console` 輸出都不得包含帳號。
- **CSV 匯出**：本階段不匯出帳號欄位。

#### F. 介面
- **編輯表單**：`openSavingsAccountModal`（活存）與 `openAssetModal`（細分類別為「定存/現金」或其他符合 A 的資產時）新增兩個欄位：「銀行」（可搜尋下拉＋手動輸入 3 碼）與「帳號」（`inputmode="numeric"`，允許貼上含 `-` 的格式）。
- **顯示格式**：`822 中國信託 · ****5678`，預設只顯示末 4 碼。
  - 點「顯示」才顯示完整帳號（每 4 碼一個空格）；離開頁面或重新整理後恢復遮罩。
  - 「複製」按鈕複製 `銀行代碼＋帳號` 純數字字串（例如 `822123456785678`），方便貼到網銀轉帳；複製成功顯示 toast。
  - 隱私遮罩（頂欄眼睛）開啟時，連末 4 碼都不顯示，也停用「顯示」與「複製」。
- **顯示位置**：資產頁活存卡片、轉帳視窗的帳戶選項（只顯示末 4 碼）、Pkg B 詳細頁。

#### G. 定存期限與到期提醒
- **到期日計算**（`shared/timeDeposit.ts`，新增純函式）：
  - `timeDepositMaturity(startYmd, termMonths)`：起存日加上期數個月，日期超過該月天數時夾到月底（例如 `2026-08-31` 起存 6 個月 → `2027-02-28`）。
  - `timeDepositStatus(item, todayYmd)` 回傳 `{ maturityDate, daysLeft, state: 'active' | 'due_soon' | 'matured' }`；`due_soon` 為 7 天內到期，`matured` 為到期日當天或之後。
- **表單**：細分類別為「定存/現金」等適用帳戶時，顯示「定存設定（選填）」：起存日、期數（常用選項 1／3／6／9／12／24／36 個月，也可自行輸入），即時顯示到期日。
- **顯示**：
  - 資產頁與 Pkg B 詳細頁的帳戶卡片顯示「6 個月期 · 2027/02/28 到期（剩 85 天）」。
  - 7 天內到期顯示提醒色；已到期顯示「已到期」徽章，直到使用者續存或清除定存設定。
- **到期後的動作**（卡片上的按鈕）：
  - 「續存」：起存日改為原到期日、期數不變（可在確認視窗修改期數），存成一次帳戶更新。
  - 「轉到其他帳戶」：開啟 `openAccountTransferModal`，預填此帳戶為轉出帳戶與目前餘額。
  - 「不再追蹤」：清除定存設定，帳戶保留。
- **推播提醒**（沿用 v2.28.0 帳單與到期提醒，受同一個「帳單與到期提醒」開關控制）：
  - 到期日前 7 天與當天各推播一次；文字不含金額，例如「定存「○○」將在 7 天後到期，記得安排續存或轉出」。名稱經 `lockScreenName` 過濾。
  - 去重鍵 `td:<assetId>:<maturityDate>:-7`／`:0`，存入 `sent_alerts_json`；`readBillAlertHistory` 的鍵格式檢查需加入 `td` 前綴。
  - `worker/push.ts` 的 `readReminderData` 目前只讀 `is_linked_savings = 1 OR is_credit_card = 1` 的資產，需加上 `td_start_date IS NOT NULL` 的條件；`collectBillAlerts` 新增 `time_deposit` 類型的提醒來源（不進 Pkg 3 現金流預測，因為到期不會自動入帳）。
- **不做**：利息試算與自動續存。到期後的處理一律由使用者手動確認。

#### H. 測試
- `tests/time-deposit.test.ts`：到期日月底夾日、跨年、`due_soon`／`matured` 判定、驗證規則（只填一個欄位、連動活存帶入定存欄位時清為 `null`）。
- `tests/push-notifications.test.ts`：定存到期前 7 天與當天的提醒、去重鍵、文字不含數字金額。
- `tests/account-bank-info.test.ts`：代碼與帳號的正規化與驗證、非適用帳戶清為 `null`、`bankName` 查詢、AI 請求不含帳號。
- `tests/sync-versioning.test.ts` 或同類測試：新欄位 round-trip、舊 schema 匯入不失敗。
- 更新 `docs/DATABASE_SCHEMA.md` 與 `DB_SCHEMA_VERSION = '0035'`。

---

### 3.2 Pkg B：現金與活存帳戶詳細頁（`v2.35.0`）

#### A. 頁面與入口
- 新增分頁 `accounts`（加入 `AppUiState['activeTab']` 與 `main.ts` 的 `ALL_TABS`），不放在底部導覽，比照 `overview` 由其他入口進入；頁首有「‹ 返回」回到上一個分頁。
- 入口：
  - 資產頁活存區塊標題列「查看全部 ›」
  - 簡潔版資產頁新增一列「現金與活存」（與 `#simpleStocksRow` 同樣式）
  - 簡潔版「更多」與經典版工具列入口，註冊於 `featureEntries.ts`
  - Pkg 3 的現金流預警卡可連到對應帳戶的明細
- 帳本範圍沿用資產頁目前的 `assetsLedgerScope`；頁首提供同一組帳本切換。

#### B. 純函式（`shared/accountOverview.ts`，新增）
```ts
export interface AccountOverviewRow {
  account: AssetItem;
  kind: 'linked_savings' | 'cash_like';     // 連動活存 / 定存現金等
  balanceNative: number;
  balanceTwd: number;
  monthInNative: number | null;             // 本月存入（僅連動活存）
  monthOutNative: number | null;            // 本月支出與轉出（僅連動活存）
  lastActivityDate: string | null;          // 最後一筆連動流水帳或調整的日期
  lowestIn30DaysNative: number | null;      // Pkg 3 projectAccountLiquidity 的波谷
  shortfallNative: number;
}

export interface AccountOverview {
  totalTwd: number;
  byCurrency: Array<{ currency: string; totalNative: number; totalTwd: number }>;
  rows: AccountOverviewRow[];
}

export function buildAccountOverview(snapshot: FinanceSnapshot, ledgerScope: string, todayYmd: string): AccountOverview;

export type AccountActivity =
  | { kind: 'cashflow'; date: string; log: CashFlowLog; signedNative: number }
  | { kind: 'adjustment'; date: string; adjustment: SavingsAdjustment; signedNative: number; isTransfer: boolean };

/** 連動活存的往來紀錄（流水帳＋存入轉出調整），新到舊；含每筆之後的餘額 */
export function listAccountActivity(
  snapshot: FinanceSnapshot, accountId: string, yearMonth: string | null
): Array<AccountActivity & { balanceAfterNative: number }>;
```
- 餘額一律沿用 `computeSavingsAccountSummary`（連動活存）與 `computeAssetEffectiveTwdValue`（定存現金），不另寫一套。
- 每筆之後的餘額從目前餘額往回推算，只計算基準生效日（`balanceAnchorDate`／`balanceAnchorAt`）之後的紀錄，判斷規則與 `isAfterSavingsAnchor` 一致；基準日之前的紀錄顯示但標示「不影響餘額」。
- 外幣帳戶以原幣計算，台幣換算只用於總計顯示。

#### C. 頁面內容
1. **總覽卡**：現金與活存合計（TWD），下方列出各幣別小計，例如 `JPY ¥120,000 ≈ NT$ 25,800`。
2. **帳戶卡片列表**（依 `sortOrder`）：
   - 名稱、所屬帳本標籤、預設活存徽章
   - 銀行與帳號末 4 碼＋複製（Pkg A）
   - 原幣餘額（外幣另顯示約當台幣）
   - 連動活存另顯示本月存入／支出、最後往來日；未來 30 天有不足時顯示橘色提示
3. **單一帳戶明細**（點卡片進入，同頁切換、可返回列表）：
   - 頂部：餘額、基準生效日、完整帳號（遮罩規則同 Pkg A）
   - 快速動作：「記一筆」（預填連動帳戶）、「⇄ 轉帳」（`openAccountTransferModal` 預填轉出帳戶）、「存入／轉出」（`openSavingsAdjustmentModal`）、「編輯帳戶」
   - 往來紀錄：月份切換 `‹ 2026-12 ›`，每筆顯示日期、名稱、類型（流水帳／存入／轉出／帳戶互轉）、金額與該筆後餘額；點流水帳開啟既有的編輯視窗
   - 未來 30 天預計扣款（沿用 Pkg 3 的時間軸，只列此帳戶）
   - **定存資訊**：有設定定存期限的帳戶，頂部顯示期數、起存日、到期日與剩餘天數，以及 3.1-G 的續存／轉出按鈕。
   - **定存現金類帳戶**：這類帳戶的轉帳直接改 `quantityOrAmount`，沒有逐筆紀錄，因此只顯示餘額與快速動作，往來紀錄區顯示說明「此類帳戶不保留逐筆紀錄」。
4. **隱私遮罩**：開啟時所有金額與帳號遮蔽，只保留名稱與日期。

#### D. 測試
- `tests/account-overview.test.ts`：多幣別小計、連動與定存現金帳戶餘額與既有計算一致、本月存入／支出口徑、往回推算的餘額與基準日、帳本範圍過濾。
- E2E：兩種介面都能從資產頁與「更多」進入、點卡片看到明細、返回列表；手機寬度下頁面不出現水平捲動（比照 `a long note does not widen the page` 檢查）。

---

### 3.3 Pkg C：金額欄位幣別換算（`v2.36.0`）

#### A. 使用情境
欄位的幣別是 JPY（例如日幣活存的存入金額），但使用者手上的數字是台幣：輸入「TWD 10,000」，換算成日幣後帶入欄位，畫面顯示的是日幣。反過來也可以：欄位是台幣（例如預算），輸入外幣金額後換算成台幣帶入。

#### B. 換算純函式（`shared/currency.ts`）
```ts
/** 1 單位 from 可換多少 to（以各幣對台幣匯率交叉計算） */
export function crossRate(from: string, to: string, fxSource: FxRateSource): number;

/** 換算金額，依 to 幣別的小數位數（getCurrencyDecimals）四捨五入；rateOverride 為使用者輸入的實際成交匯率（1 from = ? to） */
export function convertCurrencyAmount(
  amount: number, from: string, to: string, fxSource: FxRateSource, rateOverride?: number
): number;
```
- 同幣別直接回傳原值。
- 匯率無效（非有限數、≤ 0）時丟出錯誤，由 UI 顯示。
- 與既有 `computeTransferSourceAmount`（轉帳補款用，無條件進位）並存；兩者的匯率來源一致。

#### C. 共用元件（`web/src/ui/fxConvert.ts`，新增）
```ts
attachFxConverter(input: HTMLInputElement, options: {
  ctx: UiContext;
  /** 欄位目前的幣別；欄位幣別會隨下拉選單改變時每次呼叫都要回傳最新值 */
  targetCurrency: () => string;
}): void;
```
- 在金額欄位旁加一個「⇄」小按鈕（`aria-label="用其他幣別換算"`），點開欄位下方的展開面板：
  - **來源幣別**：預設為台幣；目標幣別是台幣時預設為上次用過的外幣。選項來自 `settings.enabledCurrencies`。
  - **來源金額**
  - **匯率**：預設顯示 `1 TWD ≈ 4.65 JPY`，來自 `settings.fxRates`，旁邊標示匯率更新時間（`settings.fxUpdatedAt`），超過 7 天顯示「匯率可能過舊」。可點「改用實際成交匯率」手動輸入。
  - **結果預覽**：`≈ ¥46,500`
  - **帶入**：寫入 `input.value` 並觸發 `input` 與 `change` 事件，讓既有的預覽（例如 `updateFxPreview`、轉帳預覽）跟著更新；面板收合。
- **換算資訊寫入備註**：面板中有「把換算資訊加入備註」勾選項，預設勾選；只在該表單有備註欄位時顯示（記一筆、編輯流水帳、存入／轉出、帳戶互轉、代墊拆帳、股票交易）。
  - 格式：`換算：NT$10,000 → ¥46,500（1 TWD = 4.65 JPY）`；用了實際成交匯率時寫「（實際成交 1 TWD = 4.62 JPY）」。
  - 加在備註最後一行；同一次編輯中再次換算時，取代先前那行而不是重複附加。
  - 加入後若超過備註長度上限，不寫入並提示「備註已滿，換算資訊未加入」，金額照常帶入。
  - 備註文字由純函式 `formatFxConversionNote(...)` 產生，與 UI 分開測試。
- 鍵盤操作與 `Escape` 收合；手機上面板不得造成水平捲動。
- 上次使用的來源幣別存在 `localStorage`（`finance_fx_convert_last_v1`，讀寫包 try/catch）。

#### D. 套用範圍
**套用（金額欄位）**：

| 位置 | 欄位 | 目標幣別 |
| :--- | :--- | :--- |
| 記一筆（`index.html` `#amountInput`） | 金額 | 目前選的記帳幣別（`ctx.state.logCurrency`） |
| 編輯流水帳（`cashflowEditUi.ts`） | 金額 | 該筆幣別 |
| 明細篩選（`#ledgerMinAmountInput`、`#ledgerMaxAmountInput`） | 最低／最高金額 | TWD |
| 預算與預備金（`#budgetInput`、`#emergencyInput`） | 金額 | TWD |
| 活存帳戶（`openSavingsAccountModal`） | 基準餘額 | 帳戶幣別 |
| 存入／轉出（`openSavingsAdjustmentModal`） | 金額 | 帳戶幣別 |
| 帳戶互轉（`openAccountTransferModal`） | 轉出金額、實際入帳金額、手續費 | 轉出／轉入帳戶幣別 |
| 資產與負債（`openAssetModal`） | 金額（`unitPrice === 1` 的資產） | 資產幣別 |
| 固定收支（`configTab.ts`） | 金額 | 項目幣別 |
| 攤提（`configTab.ts`） | 預估總金額 | TWD |
| 分期（`creditCardUi.ts`） | 總額 | 分期幣別 |
| 信用卡（`creditCardUi.ts`） | 額度、繳款金額 | 卡片幣別 |
| 財務目標（`goalsUi.ts`） | 目標金額、目前金額、每月投入 | TWD |
| 代墊拆帳（`splitsUi.ts`） | 金額 | 該筆幣別 |
| 股票交易（`stocksTab.ts`、`aiStockTxUi.ts`） | 總額、手續費、成交毛額、稅 | 持股幣別 |
| 快速範本（`quickTemplatesUi.ts`） | 金額 | 範本幣別 |
| 買前問問（`aiAffordabilityUi.ts`） | 消費金額 | 所選幣別 |

**不套用**：股數、人數、電表與水表度數、天數、月數、百分比、利率、匯率本身、再平衡目標比例，以及水電分攤（`utilityTab.ts`）的帳單金額（固定為台幣帳單，不需要換算）。

實作時以 `grep` 盤點 `type="number"` 與 `makeInputField(..., 'number', ...)`，逐一確認歸類，並在 PR 說明附上完整清單。

#### E. 帳戶互轉的補強
外幣兌換（例如台幣活存轉到日幣活存）已由 `openAccountTransferModal` 的「實際入帳金額」處理。本包另外補上：
- 預覽區顯示實際成交匯率（`入帳金額 ÷ 轉出金額`）及與設定匯率的差距百分比。
- 「實際入帳金額」欄位同樣掛上換算元件，可直接輸入網銀上的成交匯率換算。

#### F. 測試
- `tests/fx-convert.test.ts`：`crossRate` 交叉匯率、同幣別、JPY 等 0 位小數幣別的四捨五入、`rateOverride`、無效匯率丟錯；`formatFxConversionNote` 的格式、重複換算時取代舊行、超過長度上限時不寫入。
- E2E（兩種介面）：在日幣活存的存入金額用「TWD 10,000」換算後帶入，欄位值為依匯率換算的日幣整數，備註最後一行為換算資訊；記一筆切換幣別後換算結果跟著目標幣別改變；手機寬度不出現水平捲動。
- `tests/feature-entries.test.ts` 不受影響（換算不是入口）。

---

## 4. 驗收

每個 PR 合併前：
```bash
cd cloudflare-pwa
npm run typecheck
npm test
npm run build:web
npm run test:e2e
```
並同步更新 `package.json` 版號、`web/src/version.ts`（Pkg A 含 `DB_SCHEMA_VERSION = '0035'`）與 `helpGuideUi.ts` 說明。

---

## 5. 決策紀錄

1. **定存現金類帳戶不保留逐筆紀錄**（已決定）：維持現行直接改餘額的作法；改為加入定存起存日、期數與到期提醒（3.1-G）。
2. **換算資訊寫入備註**（已決定）：預設勾選、可取消（3.3-C）。
3. **銀行帳號不加密儲存**（已決定）：與其他欄位相同，D1 與 IndexedDB 以明文保存。理由：銀行代碼＋帳號本身是收款資訊，單獨外洩無法提款；加密需要額外的金鑰管理，且會影響多裝置同步與 passkey 帳號。風險（能登入 Cloudflare 帳號或取得裝置的人可讀取）以下列配套降低：預設遮罩顯示、隱私遮罩下停用顯示與複製、排除於 AI 請求／推播／日誌／CSV 匯出之外、不收集身分證號或分行等其他個資。
