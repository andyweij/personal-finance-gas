# SDD：預估股利入帳與除息提醒（Pkg J）

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **來源**：功能建議清單第二級第 5 項「除權息行事曆和預估股利現金流」。股利行事曆卡片（`web/src/ui/dividendCalendarUi.ts`，只列已入帳的股利）已經存在，本文件處理尚未完成的兩部分：
> - 把預估股利併進「未來 30 天預計現金流」；
> - 除息提醒。
>
> **工作包代號**：Pkg J，分兩階段：
> - **J1**：依使用者自己的股利紀錄推估。完全離線，不需要 D1 migration，D1 查詢 +0。
> - **J2**：串接官方除權息預告，提供除息提醒。上市與上櫃的端點、欄位、連線都已實測。上市由 Worker 直接抓；上櫃會擋 Cloudflare Workers，改經現有的 Apps Script 中繼抓取（§4.1、§4.4）。需要 migration。
>
> **版本**：取實作時的下一個可用版本。J1 使用 `v2.57.0`、J2 使用 `v2.58.0`，原本預定給 Pkg F、G 的版本已順延為 `v2.59.0`、`v2.60.0`。
> **狀態**：J1 已實作（v2.57.0）；J2 已實作（v2.58.0，migration 0041）。本文件只描述規格與拆分方式，不含程式碼變更。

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
2. **候選歷史股利**：該資產的現金股利交易，入帳日 `d` 滿足 `addYears(d, 1)` 落在 `[fromYmd − 20 天, throughYmd + 20 天]`。
   - `addYears` 遇到 2 月 29 日時改為 2 月 28 日。
   - 範圍前後各多抓 20 天，是為了讓第 7 步的配對看得到範圍邊緣的預估；範圍外的預估在第 8 步才去掉。
3. **當時持股**：與 `computeStockPositionSummary` 的計算方式相同，從**期初股數** `asset.quantityOrAmount` 起算，再依序套用日期**早於** `d` 的買進、賣出、股票股利交易。
   - 這樣「只錄入期初股數、之後只記現金股利」的資產也能推估。
   - 排序與 `computeStockPositionSummary` 相同（日期、`createdAt`、`id`）。與 `d` 同一天的交易不計入。
   - 結果為 0 代表紀錄不完整，跳過這筆。
   - 除息日通常比入帳日早幾週，期間若有買賣，每股金額會有誤差，可以接受。
4. **每股淨額**：`perShareNative = totalAmount / 當時持股`。
5. **預估金額**：`amountNative = roundTo(perShareNative × 目前持股, 資產幣別的小數位數)`。
   - 台幣以目前匯率換算為 `twdAmount`；外幣同樣以目前匯率換算，並標示「依目前匯率」。
6. **同日合併**：同一資產、同一預估日有多筆時（例如去年同一天收到兩筆股利），金額相加，合併為一筆。
7. **與實際入帳一對一配對**：每筆實際入帳最多抵銷一筆預估，每筆預估也最多被一筆實際入帳抵銷。
   - **實際入帳**：同一資產的現金股利交易，同一天的先合併為一筆。
   - **候選配對**：實際入帳日與預估日相差 20 天以內（含）的組合。
   - **配對順序**：依下列順序排序所有候選配對，由前往後逐一檢查，兩邊都還沒配對過才成立：
     1. 日期差的絕對值，小的優先；
     2. 預估日，早的優先；
     3. 實際入帳日，早的優先。
   - 配對成功的預估不列出，例如已經提早入帳，或使用者已經記錄。
   - 例：預估日 2/1 與 3/1，2/15 有一筆實際入帳。兩者的日期差都是 14 天，依第 2 個條件配給 2/1，3/1 的預估照常列出。
   - 20 天比季配股票的最短間隔（約 90 天）短得多，正常情況下不會配錯季。
8. **限制範圍**：只保留預估日在 `[fromYmd, throughYmd]` 內的結果。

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
- 卡片呼叫 `projectDividends`，範圍為「今天與所選年度 1 月 1 日中較晚者」到「所選年度的 12 月 31 日」。所選年度早於今年時不呼叫。
- **年份選單**：除了現有的「有實收紀錄的年度」與目前所選年度，也加入**有預估股利的年度**。
  - 預估最遠到今天之後 12 個月，所以最多多出今年與明年；
  - 計算方式：以「今天」到「今天 + 12 個月」呼叫一次 `projectDividends`，取結果中出現的年份；
  - 例：12 月時，即使明年還沒有任何實收紀錄，只要有明年 1 月的預估，選單就會出現明年。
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
- **期初股數**：資產錄入期初 1,000 股、沒有任何買賣交易、只有現金股利紀錄時，仍以 1,000 股計算每股淨額並產生預估。
- **已入帳去重**：預估日前 10 天已有實際股利，不列出；前 25 天才有，仍列出。
- **一對一配對**：
  - 預估 2/1 與 3/1，只有 2/15 一筆實際入帳：只抵銷 2/1，3/1 照常列出；
  - 同上再加一筆 3/3 的實際入帳：兩筆預估都被抵銷；
  - 範圍邊緣：預估日在範圍外 10 天、實際入帳在範圍內，仍正確配對，不會讓範圍內的另一筆預估被誤抵銷。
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
  - 所選年度早於今年時沒有預估；
  - **跨年**：今天是 12 月 15 日，明年沒有任何實收紀錄、但有明年 1 月的預估時，年份選單包含明年；選擇明年後，1 月顯示預估。

### 3.3 e2e（`tests/e2e/ui-variants.e2e.mjs`，兩種介面）

- 預先放入一筆去年同期的股利與目前持股。
- 現金流卡片顯示「預估股利」項目；股利行事曆顯示預估月份。

---

## 4. J2：官方除權息預告與除息提醒

J1 只知道入帳日。要提供除息日與「除息前提醒」，需要官方的除權息預告資料。以下依 2026-12-09 的實測結果撰寫。

### 4.1 資料來源與驗證結果

| 市場 | 端點 | Worker 直接連線 | 採用方式 |
|---|---|---|---|
| 上市 | TWSE OpenAPI `https://openapi.twse.com.tw/v1/exchangeReport/TWT48U_ALL` | **可以**（200，不需額外標頭） | Worker 直接抓 |
| 上櫃 | TPEx OpenAPI `https://www.tpex.org.tw/openapi/v1/tpex_exright_prepost` | **不行**：整站一律 302 轉到 `/errors`，加瀏覽器標頭也一樣 | 經 Apps Script 中繼抓（§4.4），未設定中繼時不支援上櫃。**已實測 Apps Script 可連**（200，回傳 JSON） |
| 美股 | — | — | 不支援 |

**上櫃被擋的實測**：

- 測試在 Cloudflare Workers Playground 進行（Cloudflare 邊緣，香港節點）。
- 預設跟隨轉址時會變成 `Too many redirects` 例外，耗時 5～12 秒；改設 `redirect: "manual"` 則立即得到 302。
- 首頁、swagger、CSV 版本都一樣被擋，判斷是櫃買中心前端的 Cloudflare WAF 擋掉來自 Workers 的請求，不是流量限制。
- 這與 `mis.twse.com.tw` 擋 Workers 的情況相同（v2.44.0，見 `docs/TWSE_MIS_PROXY.md`）。

**資料更新時間**：

- **TWSE**：檔案每天約台北 **05:29** 產出一次，內容比證交所網站版晚一天（白天的新公告隔天凌晨才會出現）。目前只觀察到一次產出。
- **TPEx**：檔案每 2 小時整點重新產生，但內容不一定有變；`Last-Modified` 不能用來判斷有無新資料。

證交所網站版（`www.twse.com.tw/rwd/zh/exRight/TWT48U?response=json`）較即時，Worker 也連得到，但它不是 OpenAPI，格式沒有承諾穩定，所以不採用。

**Apps Script 連線實測**（2026-12-09 22:13 台北）：

- 在現有的中繼專案以 `UrlFetchApp.fetch(url, { followRedirects: false, muteHttpExceptions: true })` 呼叫 TPEx 端點；
- 回應 200，內容是預告表 JSON（第一筆為 `00986B`，與 §4.2 的格式相同）。

**實作時再順便確認**（不影響設計，也不阻擋實作）：

- 正式環境的 Worker 連 TWSE 的結果與 Playground 相同；
- TWSE 每天的產出時間固定在 05:29 左右。若之後發現常晚於 06:00，改掛其他 cron。

### 4.2 兩個來源的實際格式

兩者回應都是 JSON 陣列，每筆的欄位都是字串。

| 用途 | TWSE `TWT48U_ALL` | TPEx `tpex_exright_prepost` |
|---|---|---|
| 除權息日 | `Date`，民國 7 碼，例 `1151210` | `ExRrightsExDividendDate`（原文拼字多一個 r），同為民國 7 碼；已出現跨年的 `1160105` |
| 代號 | `Code` | `SecuritiesCompanyCode` |
| 類別 | `Exdividend`：`息`、`權`、`權息` | `ExRrightsExDividend`：`除息`、`除權`（推測另有 `除權息`，本次未出現） |
| 每股現金股利 | `CashDividend`，六位小數，例 `7.000001` | `CashDividend`，八位小數，例 `6.00000000` |
| 金額尚未公告 | 空字串 | `尚未公告` |
| 只有「權」 | `0` | `0.00000000` |
| 2026-12-09 筆數 | 59 | 67（52 筆是 ETF，46 筆尚未公告） |
| 涵蓋範圍 | 前一兩天到約三週後 | **本月已除息的列全部保留**，往後約四週 |

**觀察到的重點**：

- **「權」不一定是配股**：兩邊的「權」多是現金增資認購，配股比例欄是空的或 0。
- **都包含 ETF**，代號可能帶英文字尾，例如 `00400A`、`00687B`、`01010T`、`009802`。ETF 常先公布除息日，接近除息時才補上金額。
- **已經除息的項目仍留在表上**，寫入與使用時都要過濾。
- **金額是稅前**，J1 用的則是實際入帳的淨額。

範例（原樣保留，實作時存成測試 fixture）：

```json
{"Date":"1151210","Code":"2330","Name":"台積電","Exdividend":"息","StockDividendRatio":"","SubscriptionRatio":"","SubscriptionPricePerShare":"","CashDividend":"7.000001","SharesOffered":"","SharesEmpOwner":"","SharesholderOwner":"","StockHoldingRatio":""}
{"Date":"1151214","Code":"00401A","Name":"主動摩根台灣鑫收","Exdividend":"息","StockDividendRatio":"","SubscriptionRatio":"","SubscriptionPricePerShare":"","CashDividend":"","SharesOffered":"","SharesEmpOwner":"","SharesholderOwner":"","StockHoldingRatio":""}
{"Date":"1151211","Code":"2236","Name":"百達-KY","Exdividend":"權息","StockDividendRatio":"0.02416742","SubscriptionRatio":"","SubscriptionPricePerShare":"","CashDividend":"0.386678","SharesOffered":"","SharesEmpOwner":"","SharesholderOwner":"","StockHoldingRatio":""}
{"Date":"1151207","Code":"2646","Name":"星宇航空","Exdividend":"權","StockDividendRatio":"","SubscriptionRatio":"0.09970967","SubscriptionPricePerShare":"15.5000","CashDividend":"0","SharesOffered":"30000000.00","SharesEmpOwner":"30000000.00","SharesholderOwner":"240000000.00","StockHoldingRatio":"79.76774292"}
```

```json
{"ExRrightsExDividendDate":"1151229","SecuritiesCompanyCode":"6488","CompanyName":"環球晶","ExRrightsExDividend":"除息","StockDividendRatio":"0.00000000","SubscriptionRatioToNewSharesIssued":"0.00000000","SubscriptionPricePerShare":"0.00","CashDividend":"6.00000000","AllocatedForPublicUnderwriting":"0","SubscribedByEmployees":"0","SubscribedByExistingShareholders":"0","SubscribedProRataInThousandShares":"0.00000000"}
{"ExRrightsExDividendDate":"1151216","SecuritiesCompanyCode":"00687B","CompanyName":"國泰20年美債","ExRrightsExDividend":"除息","StockDividendRatio":"0.00000000","SubscriptionRatioToNewSharesIssued":"0.00000000","SubscriptionPricePerShare":"0.00","CashDividend":"尚未公告","AllocatedForPublicUnderwriting":"0","SubscribedByEmployees":"0","SubscribedByExistingShareholders":"0","SubscribedProRataInThousandShares":"0.00000000"}
{"ExRrightsExDividendDate":"1151203","SecuritiesCompanyCode":"6160","CompanyName":"欣技","ExRrightsExDividend":"除權","StockDividendRatio":"0.00000000","SubscriptionRatioToNewSharesIssued":"0.16060945","SubscriptionPricePerShare":"10.00","CashDividend":"0.00000000","AllocatedForPublicUnderwriting":"1100000","SubscribedByEmployees":"1650000","SubscribedByExistingShareholders":"8250000","SubscribedProRataInThousandShares":"120.45708866"}
```

### 4.3 解析規則（`shared/dividendSchedule.ts`，純函式）

兩個來源各有一個欄位對應，之後走同一套規則：

- **日期**：必須是 7 碼數字。以數值拆出民國年、月、日，年 + 1911 轉成 `YYYY-MM-DD`，並檢查是合法日期。不可用字串比較判斷跨年。
- **代號**：去空白、轉大寫，必須符合 `^[0-9]{4,6}[A-Z]?$`。
- **只收除息**：類別含「息」才收。只有「權」的（現金增資或配股）屬於**刻意排除**，與 §0.3 的非目標一致。
- **每股現金股利**：
  - 空字串或 `尚未公告` 表示**尚未公告**，存成 `NULL`；
  - 其他值去掉逗號後轉數字，必須是有限且大於 0 的數。
- **過濾已過去的日期**：只保留 `ex_date >= 今天（台北時間）` 的項目。
- 同一代號、同一除息日只保留一筆（最後出現的）。
- **解析結果**：解析器回傳 `{ rows, malformedCount, total }`。
  - `malformedCount` 是不符合上述格式而略過的筆數，不含刻意排除的「權」與已過去的日期；
  - `total` 是回應中的總筆數。
- **依格式錯誤的程度決定寫入方式**（§4.4）：

  | 情況 | 判定 | 寫入方式 |
  |---|---|---|
  | 回應不是陣列、筆數為 0，或 `malformedCount` 超過 `total` 的一半 | 格式改變 | 本次不寫入，記一筆錯誤日誌 |
  | `malformedCount` 大於 0、未超過一半 | 部分錯誤 | **只 upsert**，不刪除任何既有公告，記一筆警告日誌 |
  | `malformedCount` 為 0 | 完整清單 | 完整同步：upsert 並刪除缺席的未來公告 |

  - 部分錯誤時不刪除，是因為被略過的那筆可能是仍然有效的公告；若當成撤回刪掉，使用者會漏收提醒。
  - 部分錯誤期間無法清除改期或撤回的公告，下一次回應完整時就會清除。

### 4.4 儲存與抓取

- **全市場共用資料表**（新 migration）：

  ```sql
  CREATE TABLE IF NOT EXISTS dividend_schedule (
    code TEXT NOT NULL,
    ex_date TEXT NOT NULL,          -- YYYY-MM-DD
    source TEXT NOT NULL,           -- 'twse' | 'tpex'
    cash_per_share REAL,            -- 稅前；NULL = 尚未公告
    fetched_at TEXT NOT NULL,
    PRIMARY KEY (code, ex_date)
  );
  ```

  這份資料不屬於任何使用者，不需要 `user_id`，也不經過同步。

- **抓取時機**：掛在台北 06:00 的每日 cron（`0 22 * * *`，現在負責美股收盤與匯率）。
  - TWSE 的檔案約 05:29 產出，06:00 已經是當天的版本；
  - 推播在 9～12 點，可以用到當天早上的資料。
- **TWSE**：Worker 直接抓，`redirect: "manual"`，非 200 視為失敗。
- **TPEx**：經 Apps Script 中繼抓。
  - 沿用現有的 `scripts/twse-mis-proxy.gs` 部署與金鑰（`TWSE_MIS_PROXY_URL`、`TWSE_MIS_PROXY_KEY`），不新增 Worker secret。
  - 中繼新增一個參數 `dataset=tpex_exright_prepost`：
    - 只能抓這一個固定網址（白名單），不接受任意 URL；
    - `followRedirects: false`；
    - 原樣回傳 JSON。
  - 使用者需要重新部署 Apps Script 才會生效。舊版中繼不認得這個參數時，視為「不支援上櫃」，不影響上市。
  - 沒有設定中繼時，不抓上櫃。
  - Worker **不直接**連 TPEx，以免每天白白等 5～12 秒的轉址失敗。
- **寫入**：依 §4.3 的判定處理每個來源。
  - **完整清單**（`malformedCount` 為 0）：以本次結果**取代**該來源的未來公告。用一次 `db.batch()` 執行兩條陳述式，D1 的 batch 是同一個交易，兩條會一起成功或一起失敗：
    1. 刪除該來源 `ex_date >= 今天` 且 `(code, ex_date)` 不在本次結果中的列。已改期的舊日期與已撤回的公告都會被刪除；
    2. 以 `json_each` upsert 本次結果。後來才公告的金額會覆蓋先前的 `NULL`。
  - 例：2330 的除息日由 12/10 改為 12/15，下一次完整抓取後只剩 12/15，舊的 12/10 不會再觸發推播。
  - **部分錯誤**：只執行第 2 條 upsert，不刪除任何列。
  - 今天以前的列不動，供「近期除息」與日誌查閱；另一條陳述式刪除 `ex_date` 早於 30 天前的資料。
  - **抓取失敗或格式改變**：只跳過該來源，**保留上次成功的資料**，不刪也不改。
  - 合計最多 5 個 D1 查詢（每個來源 2 條、清除舊資料 1 條）與 2 次對外連線，沿用 `fetchBudget` 與 `shouldStop`。
- **比對持股**：用 `normalizeMarketTicker`（`worker/market.ts`）把使用者的台股代號轉成不含 `.TW`／`.TWO` 的 `code`，再比對 `dividend_schedule.code`。上市與上櫃的代號不重複，所以不需要比對市場別。

### 4.5 使用方式

官方資料只有近三、四週、金額是稅前，入帳日也不在表上。因此 J2 **不改動 J1 的推估與未來現金流**，只做兩件事：

1. **除息提醒推播**：在現有的帳單提醒時段（`BILL_ALERT_HOURS`）提醒「明天除息」。
   - **內容只有名稱與代號**，例如「『台積電』（2330）明天除息」。名稱沿用 `lockScreenName` 的規則，名稱含數字或金額字樣時只顯示代號。
   - **不放持股數、每股金額或估算金額**：推播會出現在鎖定畫面上，`shared/pushNotifications.ts` 規定通知文字不放任何金額或百分比，現有的帳單提醒都遵守這條規則。這些數字留在 App 內的「近期除息」顯示（第 2 點）。
   - 仍需讀取持股，只通知目前持股大於 0 的股票。
   - 需要讀取使用者的股票資產與交易來計算持股，會增加每位使用者的 D1 查詢數。實作前需在推播的 50 個查詢預算內重新估算。
   - 同一檔、同一除息日只推一次，沿用現有推播的提醒紀錄去重。
2. **股票頁顯示**：新增唯讀端點，依使用者持有的代號回傳未來 30 天的除息資料。在股利行事曆卡片上方列出「近期除息」：除息日、每股金額（未公告時顯示「尚未公告」），以及以目前持股估算的稅前金額。
   - 離線時不顯示這一區，不影響其他內容。
   - 持有上櫃股票但沒有上櫃資料時（未設定中繼或中繼抓取失敗），在這一區註明「上櫃股票的除息資料需要設定證交所轉接服務」，並連到設定說明。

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

**PR 2（J2）**：建議在 PR 1 合併後進行。

1. migration：`dividend_schedule` 表（§4.4），同時更新 `DB_SCHEMA_VERSION`。
2. `shared/dividendSchedule.ts`：兩個來源的欄位對應與解析規則（§4.3），以 §4.2 的範例為 fixture 測試。測試內容：跨年日期、尚未公告、只有「權」、已過去的日期、格式保護。
   - 解析器測試：`malformedCount` 只計格式錯誤，不計「權」與已過去的日期。
   - worker 測試（`mockD1`）：
     - 完整清單：改期或撤回的公告被刪除；
     - **部分錯誤**：既有公告 A、B，新回應含 A（金額更新）、B（日期欄位格式錯誤）、C（新公告）。結果為 A 已更新、C 已新增、B 仍保留；
     - 抓取失敗或格式改變時保留上次的資料；
     - 一個來源失敗不影響另一個來源。
3. `scripts/twse-mis-proxy.gs`：新增 `dataset=tpex_exright_prepost`（固定網址白名單、不跟隨轉址），並更新 `docs/TWSE_MIS_PROXY.md` 與 `tests/twse-mis-proxy.test.ts`。
4. `worker/automation.ts`：在 06:00 的 cron 抓取、寫入與清除舊資料；一個來源失敗不影響另一個。
5. 唯讀端點與股票頁「近期除息」（§4.5 第 2 點）。
6. 除息提醒推播（§4.5 第 1 點），附查詢預算的估算。

---

## 6. 待決定事項（附建議）

1. **推估方法**：
   - 建議「過去 12 個月逐筆平移一年」（§1.1）。
   - 另一個做法是依殖利率或年度總額平均分配，但會失去入帳月份的資訊。
2. **預估股利是否計入最低餘額**：建議不計入（§2.4）。
3. **已入帳的去重範圍**：建議 ±20 天（§1.2 第 6 步）。
4. **J2 的處理方式**：建議先做 J1，合併後再做 J2。兩者互不依賴，J2 不改動 J1 的結果。
5. **官方資料是否修正 J1 的預估金額**：建議不修正（§4.5）。官方金額是稅前、入帳日未知、只涵蓋三、四週，混用會讓預估更難解釋。
6. **上櫃資料的取得方式**：建議沿用現有的 Apps Script 中繼，由 Worker 主動向中繼要資料（§4.4）。
   - 另一個做法是由外部排程（Apps Script 時間觸發器或 GitHub Actions）抓 TPEx，再推給 Worker 的新寫入 API。這需要新增一支對外可寫的 API 與一組 secret，攻擊面較大。
   - 也可以只支援上市，但上櫃 ETF（例如債券 ETF）很常見，不建議。
