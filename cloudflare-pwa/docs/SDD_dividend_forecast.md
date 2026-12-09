# SDD：預估股利入帳與除息提醒（Pkg J）

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **來源**：功能建議清單第二級第 5 項「除權息行事曆和預估股利現金流」。股利行事曆卡片（`web/src/ui/dividendCalendarUi.ts`，只列已入帳的股利）已經存在，本文件處理尚未完成的兩部分：
> - 把預估股利併進「未來 30 天預計現金流」；
> - 除息提醒。
>
> **工作包代號**：Pkg J，分兩階段：
> - **J1**：依使用者自己的股利紀錄推估。完全離線，不需要 D1 migration，D1 查詢 +0。
> - **J2**：串接官方除權息預告並推播提醒。資料來源尚未驗證，本文件只列出設計方向，**實作前需先修訂本文件**（§4）。
>
> **版本**：取實作時的下一個可用版本。目前 `main` 為 `v2.56.1`，Pkg F、G 預定 `v2.57.0`、`v2.58.0`。
> **狀態**：草案，待審核。本文件只描述規格與拆分方式，不含程式碼變更。

---

## 0. 背景與目標

### 0.1 現況

- **股利紀錄**：現金股利以 `stock_transactions` 記錄。
  - `txType = 'cash_dividend'`、`shares = 0`；
  - `totalAmount` 是**實際入帳的淨額**（資產幣別，已扣補充保費、手續費或美股預扣稅）；
  - 可透過 `linkedCashflowId` 連到一筆流水帳，該流水帳的 `linkedAccountId` 是入帳的活存帳戶。
- **股利行事曆**：`computeDividendCalendar`（`shared/analytics.ts`）依上述紀錄，按月彙整**已入帳**的股利，顯示在股票頁的股利行事曆卡片。沒有任何預估。
- **未來現金流**：`buildUpcomingObligations`（`shared/cashflowForecast.ts`）列出未來 30 天的固定收支、信用卡繳款、貸款、分期與大額攤提，`projectAccountLiquidity` 再依此推算各活存帳戶的最低餘額。
  - 使用者包括：首頁、記帳頁、資產頁的現金流卡片（`cashflowForecastUi.ts`），以及 `accountOverview.ts`、`aiAffordability.ts`、推播的帳單提醒（`worker/push.ts`）。
  - 目前沒有股利。
- **除權息資料**：Worker 只抓報價（TWSE MIS、Yahoo、Stooq），沒有除權息預告的資料來源。

### 0.2 目標（J1）

- 依過去 12 個月實際收到的股利，推估未來的股利入帳日與金額，顯示在：
  - 「未來 30 天預計現金流」，標示「預估」；
  - 股利行事曆卡片中今天以後的月份，與已入帳的股利分開標示。
- 預估入帳**不計入**活存帳戶的最低餘額推算，也不影響「買得起嗎」與推播，避免因為不確定的收入而低估資金缺口（§2.4）。
- 純函式放在 `shared/`，完全離線，不新增 D1 查詢、不需要 migration。

### 0.3 非目標

- J1 不提供除息日，也不推播：使用者的紀錄只有入帳日，沒有除息日。除息提醒放在 J2。
- 不預估股票股利（配股）。
- 不修改股利的記錄方式，也不自動建立股利交易。

---

## 1. 推估規則（`shared/dividendForecast.ts`，新檔）

### 1.1 方法：過去 12 個月逐筆平移一年

對每一筆「入帳日在過去 12 個月內」的現金股利，假設一年後的同一天會再發一次，金額依「每股淨額 × 目前持股」換算。

- 這個方法不需要判斷配息頻率：季配、半年配、年配的股票，過去 12 個月內分別有 4、2、1 筆，平移後剛好是未來 12 個月的同樣次數。
- 公司調整配息金額或日期時，預估會有誤差，所以一律標示為預估。

```ts
export interface ProjectedDividend {
  assetId: string;
  sourceTxId: string;        // 被平移的那筆歷史股利
  date: string;              // 預估入帳日 YYYY-MM-DD
  currency: string;          // 資產幣別
  amountNative: number;      // 預估淨額（資產幣別）
  twdAmount: number;         // 以目前匯率換算
  perShareNative: number;    // 推算出的每股淨額
  shares: number;            // 目前持股
  accountId: string | null;  // 預估入帳帳戶（§1.4）
}

export function projectDividends(params: {
  assets: AssetItem[];
  transactions: StockTransaction[];
  cashflowLogs: CashFlowLog[];
  fx: FxRateSource;
  fromYmd: string;           // 含
  throughYmd: string;        // 含
}): ProjectedDividend[];
```

### 1.2 計算步驟

對每個未刪除、非觀察清單的股票資產（`isStockAsset`）：

1. **目前持股**：`computeAssetEffectiveShares(asset, transactions)`。為 0 或負數時，跳過這個資產。
2. **候選歷史股利**：該資產的現金股利交易，入帳日 `d` 滿足 `addYears(d, 1)` 落在 `[fromYmd, throughYmd]`。
   - `addYears` 遇到 2 月 29 日時改為 2 月 28 日。
3. **當時持股**：只用日期早於 `d` 的買進、賣出、股票股利交易計算持股，邏輯與 `computeStockPositionSummary` 相同。
   - 為 0 代表紀錄不完整（例如股票是在開始記帳前買的），跳過這筆。
   - 除息日通常比入帳日早幾週，期間若有買賣，每股金額會有誤差，可以接受。
4. **每股淨額**：`perShareNative = totalAmount / 當時持股`。
5. **預估金額**：`amountNative = roundTo(perShareNative × 目前持股, 資產幣別的小數位數)`。
   - 台幣以目前匯率換算為 `twdAmount`；外幣同樣以目前匯率換算，並標示「依目前匯率」。
6. **去除已入帳的**：同一資產若已有現金股利交易，入帳日在預估日 ±20 天內，就不列出這筆預估。
   - 例：已經提早入帳，或使用者已經記錄。
   - 20 天比季配股票的最短間隔（約 90 天）短得多，不會誤刪下一季的預估。
7. 同一資產、同一預估日有多筆時，例如同一天收到兩筆股利，金額相加，合併為一筆。

結果依日期由近到遠、金額由大到小排序。

### 1.3 帳本範圍

- 資產依 `getEffectiveLedgerId` 歸屬帳本。`ForecastInput.ledgerId` 只納入該帳本的股票資產，與現有的固定收支規則相同。
- 共同帳本的資產同樣適用，沿用 `inLedger` 判斷。

### 1.4 預估入帳帳戶

依序嘗試：

1. 被平移的那筆股利交易的 `linkedCashflowId` 所連流水帳的 `linkedAccountId`，且該帳戶仍是同帳本、未刪除的活存帳戶。
2. 都沒有時為 `null`：列在現金流清單中，但不歸屬任何帳戶。

不使用預設帳戶。股利常進交割戶，猜錯帳戶比不歸屬更容易誤導。

---

## 2. 呈現

### 2.1 未來 30 天預計現金流

- `UpcomingObligation.sourceKind` 新增 `'dividend_estimate'`。
  - `SOURCE_LABELS` 加上「預估股利」；
  - `direction = 'in'`，`isEstimate = true`；
  - `title` 為「{資產名稱} 股利（預估）」。
- `ForecastInput` 新增選項 `includeDividendEstimates?: boolean`，預設 `false`。
  - **只有 `cashflowForecastUi.ts` 傳入 `true`**；
  - `accountOverview.ts`、`aiAffordability.ts`、推播（`purpose: 'billAlerts'`）都不傳，行為完全不變。
- 需要的 `stockTransactions` 從 `ForecastInput` 傳入，新增選用欄位。

### 2.2 股利行事曆卡片

- `computeDividendCalendar` 新增選項 `projected?: ProjectedDividend[]`。
- 卡片呼叫 `projectDividends`，範圍為「今天」到「所選年度的 12 月 31 日」。所選年度早於今年時不呼叫。
- 每月欄位分成兩部分：
  - 已入帳：沿用目前樣式；
  - 預估：較淡的樣式，並標示「預估」。
- 年度合計分兩行：「已入帳」與「含預估」。
- 卡片底部說明：「預估依過去 12 個月的實際入帳推算，以目前持股與匯率換算，僅供參考。」

### 2.3 兩種介面

不新增入口：現金流卡片與股利行事曆卡片在經典版與簡潔版都已經存在，只改內容。

### 2.4 為什麼不計入最低餘額

`projectAccountLiquidity` 遇到 `sourceKind === 'dividend_estimate'` 的項目時直接略過。

- 最低餘額用來提醒「某天可能扣款失敗」。若把不確定的股利算進去，股利延後或減少時，缺口就會被低估。
- 卡片上的預估股利仍會顯示，只是不影響最低餘額與缺口提示。卡片在這些項目旁註明「不計入最低餘額」。

---

## 3. 測試

### 3.1 `tests/dividend-forecast.test.ts`（新檔）

- **季配**：過去 12 個月有 4 筆股利，各 1,000 股、淨額 500。目前持股 2,000 股。
  - 未來 12 個月預估 4 筆，日期為各筆加一年，每筆 1,000。
- **年配與 2 月 29 日**：2024-02-29 的股利，平移到 2025-02-28。
- **持股變動**：當時 1,000 股，目前 0 股，不預估；當時 0 股（紀錄不完整），也不預估。
- **已入帳去重**：預估日前 10 天已有實際股利，不列出；前 25 天才有，仍列出。
- **同日合併**：同一資產同一天兩筆，合併為一筆。
- **外幣**：美股以目前匯率換算 `twdAmount`。
- **帳本範圍**：只納入指定帳本的資產。
- **入帳帳戶**：
  - 歷史股利連到同帳本的活存帳戶時，`accountId` 為該帳戶；
  - 帳戶已刪除或屬於其他帳本時為 `null`。
- **排除**：刪除的資產、觀察清單、非股票資產都不預估。

### 3.2 既有測試調整

- `cashflowForecast` 的測試：
  - 預設不包含 `dividend_estimate`；
  - `includeDividendEstimates: true` 時包含；
  - `projectAccountLiquidity` 的最低餘額不受預估股利影響。
- `accountOverview`、`aiAffordability`、推播帳單提醒的既有測試維持通過，確認行為不變。
- 股利行事曆：
  - 有預估時，月份分成已入帳與預估兩部分；
  - 年度合計正確；
  - 所選年度早於今年時沒有預估。

### 3.3 e2e（`tests/e2e/ui-variants.e2e.mjs`，兩種介面）

- 預先放入一筆去年同期的股利與目前持股。
- 現金流卡片顯示「預估股利」項目；股利行事曆顯示預估月份。

---

## 4. J2：官方除權息預告與除息提醒（方向，待確認後修訂）

J1 只知道入帳日。要提供除息日與「除息前提醒」，需要官方的除權息預告資料。以下是設計方向，**資料來源驗證完成並修訂本節後才能實作**。

### 4.1 候選資料來源（尚未驗證）

| 市場 | 候選端點 | 狀態 |
|---|---|---|
| 上市 | TWSE OpenAPI 的除權除息預告表（`openapi.twse.com.tw`） | 未驗證：撰寫本文件的環境無法連線，端點路徑、欄位名稱、日期格式（民國或西元）都未確認 |
| 上櫃 | 櫃買中心 OpenAPI 的除權除息預告（`www.tpex.org.tw/openapi`） | 同上 |
| 美股 | 暫不支援 | Yahoo 的公開 chart API 只有已發生的配息事件；預告資料需要其他來源 |

**修訂本節前必須完成**：

- 實際取得兩個端點的回應；
- 記錄欄位定義與範例，存成測試用的 fixture；
- 確認 Cloudflare Workers 可以連線（不被地區或 IP 限制擋下）。

### 4.2 設計方向

- **全市場共用資料表**（新 migration）：例如 `dividend_schedule(ticker, market, ex_date, cash_per_share, fetched_at)`。這份資料不屬於任何使用者，不需要 `user_id`，也不經過同步。
- **抓取**：每日一次，掛在現有的每日報價 cron 之後，以一條 `json_each` 陳述式批次寫入。實作時需在每次執行 50 個 D1 查詢的預算內估算，並沿用 `fetchBudget` 控制對外連線數。
- **前端**：
  - 新增唯讀端點，依使用者持有的代號回傳未來 60 天的除息資料；
  - J1 的預估改以官方的每股配息與除息日為準，沒有官方資料的代號才退回 J1 的推估。
- **推播**：在現有的帳單提醒時段（`BILL_ALERT_HOURS`）提醒「明天除息」。
  - 需要讀取持股，會增加每位使用者的 D1 查詢數；
  - 實作前需重新計算推播的查詢預算。

---

## 5. 工作拆分

**PR 1（J1）**

1. 新增 `shared/dividendForecast.ts`（§1）。
2. `shared/cashflowForecast.ts`：
   - 新增 `'dividend_estimate'` 與 `includeDividendEstimates`；
   - `projectAccountLiquidity` 略過預估股利（§2.1、§2.4）。
3. `shared/analytics.ts`：`computeDividendCalendar` 加上 `projected` 選項（§2.2）。
4. `web/src/ui/cashflowForecastUi.ts`、`dividendCalendarUi.ts`：顯示與說明文字。
5. 測試：§3。
6. `package.json`、`web/src/version.ts`（`APP_VERSION`、`VERSION_HIGHLIGHTS`，註明不需要資料庫遷移）、`docs/DATABASE_SCHEMA.md` 標頭：下一個可用版本。

**PR 2（J2）**：等 §4 修訂並審核通過後再拆分。

---

## 6. 待決定事項（附建議）

1. **推估方法**：
   - 建議「過去 12 個月逐筆平移一年」（§1.1）。
   - 另一個做法是依殖利率或年度總額平均分配，但會失去入帳月份的資訊。
2. **預估股利是否計入最低餘額**：建議不計入（§2.4）。
3. **已入帳的去重範圍**：建議 ±20 天（§1.2 第 6 步）。
4. **J2 的處理方式**：建議先只做 J1。J2 等資料來源驗證完成後，另行修訂本文件。
