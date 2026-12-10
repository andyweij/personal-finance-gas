# SDD：拆分持股頁模組（Pkg K）

> **適用範圍**：僅限 `cloudflare-pwa/web/src/ui/stocksTab.ts` 與新增的 `web/src/ui/stocks/`、`shared/stockForms.ts`
> **來源**：`docs/reviews/2026-11-26_design_proposals.md` §4.2「拆分 `stocksTab.ts` 與 `assetsTab.ts`」
> **工作包代號**：Pkg K，分三個 PR：
> - **K0**：先補 e2e 安全網；
> - **K1**：抽出計算純函式與格式化函式，補單元測試；
> - **K2**：依功能搬移到子模組。
>
> **版本**：屬內部重構，使用者看不到變化。每個 PR 取實作時的下一個 patch 版本（例如 v2.58.1），`VERSION_HIGHLIGHTS` 註明「內部重構，功能與畫面不變。不需要資料庫遷移」。
> **狀態**：已實作（K0 v2.58.1、K1 v2.58.2、K2 v2.58.3）。

---

## 0. 背景與目標

### 0.1 現況

`web/src/ui/stocksTab.ts` 目前 3,074 行，是前端最大的檔案。內容如下：

| 行數 | 內容 | 約略行數 |
|---|---|---|
| 1–273 | 報價刷新、排序、六個格式化函式、漲跌徽章、翻牌、`isUnitPriceSuspicious`、`buildSavingsLinkSection` | 273 |
| 274–546 | `renderStocksTab`（頁面骨架、圖表、月曆、再平衡、清單） | 273 |
| 547–1113 | 持股卡片（指標格、操作列、正面卡、翻牌卡） | 567 |
| 1114–1398 | 觀察清單卡片 | 285 |
| 1399–1611 | `openWatchlistModal` | 213 |
| 1612–2058 | `openStockBaselineModal`（建倉與編輯持股） | 447 |
| 2059–2381 | `openStockTradeModal`（買進、賣出） | 323 |
| 2382–2657 | `openStockDividendModal`（現金股利、股票股利） | 276 |
| 2658–2809 | `openStockHistoryModal` | 152 |
| 2810–3074 | 快速分類選擇、分類管理 | 265 |

**對外介面**：只有 `web/src/main.ts` 以 `lazyModule(() => import('./ui/stocksTab'))` 動態載入它，使用 5 個函式：

- `renderStocksTab`
- `openWatchlistModal`
- `openStockBaselineModal`
- `getOrderedStockIds`
- `getOrderedWatchlistIds`

檔案另外匯出 `getAllStockCategories`、`fmtQuoteTimestamp` 與其他視窗函式，但目前只在檔內使用。

### 0.2 問題

- **計算和畫面綁在一起**：交易、建倉、股利三個視窗的試算（總額換算、買後均價、已實現損益、實領股利、配股股數）都寫在視窗內的閉包裡，只能透過 DOM 測試，目前沒有單元測試。
- **e2e 幾乎沒有覆蓋**：`tests/e2e/ui-variants.e2e.mjs` 對持股頁只檢查了配息月曆，以及 AI 截圖匯入的兩個勾選框。買進、賣出、配息、歷史、觀察清單、分類管理等視窗都沒有測試，重構很容易無聲出錯。
- **格式化函式重複**：`fmtPrice`、`fmtCurrencyAmount`、`fmtSignedCurrency` 只認得 TWD 和 USD，與 `shared/currency.ts` 的 `formatCurrencyRaw` 重疊。
  - 目前持股只開放 TWD／USD，所以沒有實際錯誤；
  - 但其他幣別會被顯示成 `NT$`，這是潛在問題。
- **改動衝突**：幾乎每個持股相關功能都改這個檔案，PR 之間容易衝突，審查也難以聚焦。

### 0.3 提案中已經不成立的部分

- 提案提到「長串 inline style 的 HTML 字串造成 XSS」：目前 `stocksTab.ts` 只剩 6 處 `innerHTML`，5 處是清空（`= ''`），1 處是常數 SVG（`TRASH_SVG`），沒有插入使用者資料。這部分已經解決，本文件不再處理。
- 提案提到的 `h()` DOM 建構 helper 與移除 CSP `style-src 'unsafe-inline'`：
  - 程式以 `element.style.x = …` 設定樣式，屬於 CSSOM，不受 CSP 的 `style-src` 限制；
  - 要收緊 CSP，需要全站檢查 `setAttribute('style', …)` 與 `<style>` 的使用，超出本工作包的範圍。

### 0.4 目標

1. 先補足持股頁的 e2e，作為重構的安全網（K0）。
2. 把視窗內的試算抽成 `shared/` 的純函式並加上單元測試（K1）。
3. 依功能把 `stocksTab.ts` 拆成 `web/src/ui/stocks/` 底下的子模組，每個檔案不超過約 600 行（K2）。
4. 全程**畫面與行為不變**，`main.ts` 不需要修改。

### 0.5 非目標

- 不改任何畫面、文字、樣式或互動。
- 不統一持股頁與全站的貨幣格式（會改變顯示，例如 `NT$ 1,234` 與 `NT$1,234` 的空格），列為待決定事項（§6）。
- 不處理 `assetsTab.ts`（2,052 行）、`securityUi.ts`（2,390 行）。完成後若證明這套做法可行，再用相同準則另立工作包。
- 不改 CSP。

---

## 1. 硬性準則

1. **純搬移，行為不變**：K2 的每個 commit 只搬移程式碼與調整 import。不得在同一個 commit 修 bug、改命名或改寫邏輯。搬移中發現的問題，記在 PR 說明，另開 PR 處理。
2. **對外介面不變**：
   - `web/src/ui/stocksTab.ts` 保留，作為入口，仍匯出現有的所有匯出名稱（搬到子模組的改為重新匯出）；
   - `main.ts` 的 `import('./ui/stocksTab')` 與呼叫方式都不改。
3. **不得產生循環依賴**：`stocks/` 底下的模組不得 import `stocksTab.ts`。需要重繪頁面的地方，由呼叫端傳入 `onReRender` 回呼（§3.3）。
4. **分包不變**：持股頁仍是同一個動態載入的 chunk（`chunk-stocks`）。
   - 現有的 `manualChunks`（`vite.config.ts`）只比對 `web/src/ui/<名稱>.ts`，不認得子資料夾。實測只搬出格式化函式，就會多出一個獨立的 `format-*.js`。
   - 因此 **K1 起**就要調整分包規則：`web/src/ui/stocks/` 底下的檔案一律歸入 `chunk-stocks`；只被持股頁使用的 `shared/stockForms.ts` 也要確認落在 `chunk-stocks`，或與其他 shared 模組同包，不得單獨成包。
   - 每個 PR 都以 `npm run build:web:analyze` 確認：
     - `web/src/ui/stocks/` 的模組都在 `chunk-stocks`；
     - 沒有新增 chunk；
     - 首屏主包大小不變。
   - 量測結果寫在 PR 說明。
5. **新的純函式放在 `shared/`**，不得 import DOM 或 `web/` 的任何東西。

---

## 2. K0：補 e2e 安全網（先做，單獨一個 PR）

在 `tests/e2e/ui-variants.e2e.mjs` 新增 `checkStocksTab(page, variant)`，經典版與簡潔版各執行一次。測試資料沿用現有寫法：直接寫入 IndexedDB 快照，結束時在 `finally` 移除。

**準備**：一檔台股持股（期初 1,000 股、成本 100,000 元、市價 120），一檔觀察清單。

**檢查項目**（每一項都要開啟視窗、確認關鍵文字，再關閉或送出）：

| # | 操作 | 確認 |
|---|---|---|
| 1 | 持股頁載入 | 持股卡片顯示名稱、股數 `1,000`、市值 |
| 2 | 點卡片翻面，再點一次 | 背面指標出現，再翻回正面 |
| 3 | 開啟「買進」，**先切到「單價」模式**，輸入 100 股、單價 110 | 試算顯示「買後持有 1,100 股」與新均價；送出後卡片股數變成 `1,100` |
| 4 | 開啟「賣出」，**先切到「單價」模式並輸入正數單價**（例如 130），再輸入 2,000 股 | 出現「超過目前持有股數」警告；改成 100 股後警告消失，顯示「預估本次已實現損益」，**不送出** |
| 5 | 開啟「配息」：現金股利輸入總額 5,000；再切到股票股利，先看空白狀態，再輸入 50 股 | 現金：持股有成本，顯示「實領 NT$ 5,000 → 未回本成本 …（回本 …%）」；股票：空白時顯示「股票配股會增加持有股數」，輸入後顯示「配得 +50 股 → 總股數 1,100 → 1,150 股」 |
| 6 | 開啟交易歷史 | 列出第 3 步的買進紀錄 |
| 7 | 開啟編輯持股（建倉視窗），把成本單位切成「每股均價」 | 換算文字出現「總成本」 |
| 8 | 開啟觀察清單的編輯視窗 | 標題與代號欄位正確 |
| 9 | 開啟快速分類選擇，再開分類管理 | 兩個視窗都出現，分類管理的「完成」按鈕會關閉視窗並重繪 |
| 10 | 頁面沒有水平捲軸（手機寬度） | `scrollWidth <= clientWidth` |

- 交易視窗的單價／總額模式預設值來自 `ctx.state.stockPriceViewMode`，各欄位預設是空白。金額為 0 時試算與警告都會隱藏，所以每一步都要明確切換模式並輸入正數。
- 測試資料的持股有成本，股利試算會走「回本」的分支；「本次實領配息」只出現在沒有成本的持股，不在這次檢查範圍。

K0 合併前必須在 `main` 的程式上通過，證明測試本身正確，之後才能開始 K1、K2。

---

## 3. K1：抽出純函式與格式化函式

### 3.1 `shared/stockForms.ts`（新檔）

把四段閉包裡的計算改成純函式，視窗改為呼叫它們。輸出的數值與四捨五入方式必須和現在**完全相同**。

```ts
/** 反推單價與市價相差 5 倍以上（或 1/5 以下）時視為可能輸入錯單位。 */
export function isUnitPriceSuspicious(impliedUnitPrice: number, marketPrice: number): boolean;

/** 建倉視窗：依「每股均價／總投入成本」模式換算。 */
export function computeBaselineCost(input: {
  shares: number; marketPrice: number; rawCost: string; costMode: 'unit' | 'total';
}): { hasCost: boolean; totalCost: number | null; unitCost: number };

/** 交易視窗：依「單價／總額」模式換算總額與反推單價（買進加手續費、賣出扣手續費）。 */
export function computeTradeAmounts(input: {
  isBuy: boolean; shares: number; rawAmount: number; fee: number; inputMode: 'unit' | 'total';
}): { totalAmount: number; impliedUnitPrice: number };

/** 交易視窗試算：買後股數與均價，或賣後剩餘股數與預估已實現損益。 */
export function simulateTrade(
  pos: Pick<StockPositionSummary, 'currentShares' | 'costBasis' | 'avgCostPerShare' | 'hasCostBasis'>,
  trade: { isBuy: boolean; shares: number; totalAmount: number },
): { nextShares: number; nextAvgCost: number | null; realizedPnl: number | null; oversell: boolean };

/** 股利視窗：現金股利實領淨額，或股票股利配股股數（「元」模式以每 10 元面額換算）。 */
export function computeDividendInput(input:
  | { kind: 'cash'; mode: 'per_share' | 'total'; raw: number; fee: number; currentShares: number }
  | { kind: 'stock'; mode: 'yuan' | 'shares'; raw: number; currentShares: number }
): { netCash: number; fee: number; stockShares: number };
```

- 函式內**不讀** DOM。由視窗讀取欄位值（`parseFloat(...) || 0` 的寫法保留在視窗端），再把數值傳入。
- 試算文字的組字仍留在視窗端，K1 不搬動。

### 3.2 `web/src/ui/stocks/format.ts`（新檔）

把 `fmtPrice`、`fmtCurrencyAmount`、`fmtSignedCurrency`、`fmtSignedPct`、`fmtShares`、`fmtQuoteTimestamp` 原樣搬過來並匯出。實作一字不改，只改位置。

`stocksTab.ts` 仍匯出 `fmtQuoteTimestamp`，維持既有介面。

### 3.2a 分包規則（`vite.config.ts`）

K1 在同一個 PR 修改 `manualChunks`，讓 `web/src/ui/stocks/` 底下的檔案歸入 `chunk-stocks`（§1 第 4 點），並在 PR 說明附上 `npm run build:web:analyze` 的結果。

### 3.3 測試

`tests/stock-forms.test.ts`（新檔）：

- **`isUnitPriceSuspicious`**：比值 5、0.2 的邊界；任一值為 0 時回傳 false。
- **`computeBaselineCost`**：
  - 兩種模式；
  - 空字串、負數、非數字時 `hasCost: false`；
  - 金額四捨五入到 0.01。
- **`computeTradeAmounts`**：
  - 買進：單價模式的總額加上手續費；
  - 賣出：扣掉手續費，結果不低於 0；
  - 總額模式反推單價；股數為 0 時單價為 0。
- **`simulateTrade`**：
  - 有成本與沒有成本的買進；
  - 賣出超過持股時 `oversell: true`。**鎖定現有的預覽算法**：扣除的成本只算實際可賣的股數，但收入用表單填的完整 `totalAmount`。
    - 例：持有 100 股、均價 100 元，填入賣出 200 股、實拿 24,000 元，預覽的已實現損益是 24,000 − 100 × 100 = **14,000** 元，同時 `oversell: true`。
    - 這個預覽本身不精確，但送出時會被「賣出股數不可超過目前持有」擋下，不會寫入錯誤資料。K1 不改這個行為；要改另開 PR。
- **`computeDividendInput`**：
  - 現金股利：每股模式、總額模式，扣費後不低於 0；
  - 股票股利：「元」模式為 `floor(股數 × 元 ÷ 10)`，股數模式取到小數 4 位。

`tests/stock-format.test.ts`（新檔）：以 TWD、USD、負數、0、遮罩鎖定六個格式化函式目前的輸出。這是之後 §6 第 1 項若要統一格式時的比對基準。

---

## 4. K2：搬移到子模組

### 4.1 目標結構

```
web/src/ui/stocksTab.ts              入口：renderStocksTab、對外匯出（約 300 行）
web/src/ui/stocks/
  format.ts                          K1 已建立
  quotes.ts                          refreshQuoteForAsset、needsImmediateQuote
  ordering.ts                        getAllStockCategories、getOrderedStockIds、getOrderedWatchlistIds
  savingsLink.ts                     buildSavingsLinkSection（建倉、交易、股利三個視窗共用）
  holdingCard.ts                     漲跌徽章、翻牌、指標格、操作列、持股正面卡與翻牌卡
  watchlistCard.ts                   觀察清單的操作列、正面卡與翻牌卡
  watchlistModal.ts                  openWatchlistModal
  baselineModal.ts                   openStockBaselineModal
  tradeModal.ts                      openStockTradeModal
  dividendModal.ts                   openStockDividendModal
  historyModal.ts                    openStockHistoryModal、txTypeMeta
  categoryModals.ts                  openQuickStockCategoryPicker、openStockCategoryManagerModal
```

- `holdingCard.ts` 約 570 行，是最大的子模組，但仍低於 600 行。
- `toggleStockFlip` 由持股卡片與觀察清單卡片共用，放在 `holdingCard.ts` 並匯出給 `watchlistCard.ts` 使用。

### 4.2 依賴方向

```
stocksTab.ts → holdingCard.ts、watchlistCard.ts、categoryModals.ts、ordering.ts
holdingCard.ts → tradeModal.ts、dividendModal.ts、historyModal.ts、categoryModals.ts、baselineModal.ts
watchlistCard.ts → watchlistModal.ts、categoryModals.ts
各視窗 → format.ts、savingsLink.ts、quotes.ts、shared/stockForms.ts
```

### 4.3 重繪

- 目前只有 `openStockCategoryManagerModal` 在視窗內直接呼叫 `renderStocksTab(ctx)`（「完成並檢視持股分類圖表」按鈕）。
- 搬移後改成由 `stocksTab.ts` 傳入 `onReRender: () => renderStocksTab(ctx)`，與現有的 `renderReorderList` 寫法相同。
- `categoryModals.ts` 不 import `stocksTab.ts`。其他視窗儲存後不直接呼叫 `renderStocksTab`（寫入 engine 後由既有流程重繪），不受影響。

### 4.4 搬移順序

每一步一個 commit，每個 commit 都要通過 `npm run typecheck` 與 `npm test`：

1. `format.ts`（若 K1 未做）、`quotes.ts`、`ordering.ts`、`savingsLink.ts`
2. `categoryModals.ts`（含 §4.3 的回呼）
3. `historyModal.ts`
4. `dividendModal.ts`
5. `tradeModal.ts`
6. `baselineModal.ts`
7. `watchlistModal.ts`
8. `watchlistCard.ts`
9. `holdingCard.ts`
10. 整理 `stocksTab.ts` 的 import 與對外匯出

> 實作備註：`historyModal.ts` 的「編輯期初/設定」會開啟 `openStockBaselineModal`，若照上列順序先搬 `historyModal.ts`，就得從 `stocksTab.ts` import，違反 §1 第 3 點。實作時改成先搬 `dividendModal.ts`、`tradeModal.ts`、`baselineModal.ts`，再搬 `historyModal.ts`。`todayYmdLocal`（交易、股利視窗共用）放在 `format.ts`。`holdingCard.ts` 實際約 630 行。

全部完成後，跑 `npm run build:web`、`npm run test:e2e:ui`、`npm run test:e2e:pwa`，並在 PR 說明附上分包大小比較（§1 第 4 點）。

---

## 5. 風險

| 風險 | 對策 |
|---|---|
| 搬移時漏掉閉包變數或改變執行順序 | §1 第 1 點：只搬移；K0 的 e2e 涵蓋每個視窗 |
| 抽出純函式時改變四捨五入 | K1 的單元測試先以現有邏輯寫出預期值，再改視窗呼叫新函式 |
| 循環依賴造成載入順序問題 | §1 第 3 點；審查時檢查 `stocks/` 底下沒有 import `stocksTab.ts` |
| 與同時進行的持股功能 PR 衝突 | K2 期間暫停其他修改 `stocksTab.ts` 的 PR；或先合併那些 PR 再開始 K2。K2 的每個 commit 都很小，衝突時容易重做 |
| 子資料夾的模組被切成獨立 chunk，或首屏變大 | K1 起調整 `manualChunks`（§3.2a）；每個 PR 以 `build:web:analyze` 確認並附上結果 |

---

## 6. 待決定事項（附建議）

1. **是否統一持股頁的貨幣格式**：
   - 建議**這次不統一**。統一會改變顯示（例如 `NT$ 1,234` 的空格、USD 的小數位），需要另外確認畫面。
   - K1 的格式化測試已鎖定現有輸出，之後要統一時可以清楚列出差異。
   - 若之後開放其他幣別的持股，必須先處理這一項，否則會顯示成 `NT$`。
2. **K0、K1、K2 是否分成三個 PR**：
   - 建議分開。K0 必須先在 `main` 上通過；K1 會改到邏輯的呼叫方式，需要單獨審查；K2 是純搬移，審查重點不同。
3. **`assetsTab.ts` 是否一起做**：建議 Pkg K 完成並確認可行後，再用相同準則另立工作包。
