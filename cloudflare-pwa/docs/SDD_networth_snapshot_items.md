# SDD：淨資產快照明細（每個帳戶、每檔持股）

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **基準版本**：`v2.78.0`（`DB_SCHEMA_VERSION = '0043'`）
> **版本號**：Pkg NS1 預計在 `v2.79.0` 實作，**需要資料庫遷移 `0044`**（若已被其他工作包使用，取下一個號碼；`0042` 是 [SDD_local_encryption.md](./SDD_local_encryption.md) 預留的，不要使用）
> **涵蓋主題**：
> 1. 快照多存一份明細：每個帳戶、每檔持股、每筆負債在快照當下的數字（§2、§3）
> 2. 快照列表可以點開看完整內容，手機上不再被截斷（§4）
> **狀態**：規格待審。§8 列出要由使用者決定的事項
> **前置閱讀**：
> - `worker/automation.ts` 的 `runMonthEndSnapshotD1`
> - `shared/netWorthCustom.ts`（`breakdown_json` 的解析與序列化，本 Pkg 沿用同樣做法）
> - `web/src/ui/assetsTab.ts` 的 `#historyList`、`web/src/ui/networthChart.ts` 的 `nw-detail-strip`

---

## 0. 背景

月底快照（`networth_history`，每月一筆）目前存合計、當月收支，以及各細分類的台幣金額（v2.11.0，`0031`）。有兩個缺口：

1. **資料**：最細只到細分類。知道某個月底「台股」共多少，但不知道各檔的股數與股價，也不知道各銀行帳戶的餘額。
2. **畫面**：
   - 「淨資產歷史快照」列表的副標固定一行（`.item-sub` 是 `nowrap` 加省略號），手機寬度通常只看得到總資產，總負債與儲蓄率被截掉。列表也不能點開。
   - 走勢圖點選月份後的「快照明細」有淨資產、總資產、總負債、自訂淨資產與儲蓄率；切到「堆疊」有高流動、投資、保單／其他。
   - 當月收入、當月消費、細分類金額、快照日期與備註，目前沒有任何畫面直接顯示。

## 1. 目標與不做的事

### 1.1 目標

- 每次快照（月底自動、手動「記錄快照」、月結精靈、漏跑補做）都存明細。
- 點列表的任一個月，或從走勢圖選月份，都能看到該月快照的完整內容，離線也能看。
- 明細加總與快照的總資產、總負債**完全相等**。

### 1.2 不做的事

- **不回補舊快照**。過去各月的股價與匯率沒有保存，補出來的數字不可靠。舊快照仍可點開，顯示已有的欄位（§4.3）。
- 不做兩個月之間的逐項比較、單一帳戶的歷史曲線。資料存下來之後可以另開 Pkg。
- 不提供編輯或刪除快照。
- 不改 MCP 工具的輸出，也不改 `breakdown_json`、自訂淨資產統計的算法。

## 2. 資料

### 2.1 Migration `0044_networth_items.sql`

```sql
ALTER TABLE networth_history ADD COLUMN items_json TEXT NOT NULL DEFAULT '[]';
```

- `'[]'` 代表沒有明細（`0044` 之前的快照）。
- 向後相容：只新增欄位。回滾到舊版 Worker 時，舊版寫入的快照明細會是 `'[]'`。

**為什麼不另開資料表**：明細只會整批寫入、整批讀取，不需要單筆查詢或同步衝突處理。放在同一列，可以直接沿用 `networth_history` 現有的 `change_seq` 增量同步、匯出與離線快取。

### 2.2 型別（`shared/types.ts`）

```ts
export interface NetWorthSnapshotItem {
  assetId: string;
  name: string;             // 快照當下的名稱，之後改名或刪除不影響
  side: 'asset' | 'liability';
  subCategory: string;
  ledgerId: string;
  ledgerName: string;       // 快照當下的帳本名稱
  included: boolean;        // 是否計入淨資產
  currency: string;
  fxRate: number;           // 換算台幣使用的匯率，TWD 為 1
  amount: number | null;    // 原幣金額；無法取得時為 null
  twdValue: number;         // 整數
  ticker?: string;          // 以下僅持股
  shares?: number;
  price?: number;           // 原幣單價
  costBasis?: number | null; // 原幣總成本；未設定成本時為 null
  mergedCount?: number;     // 僅彙總列（§2.3）：合併的筆數
}
```

`NetWorthHistory` 新增 `items?: NetWorthSnapshotItem[] | null`，`null` 代表沒有明細。

**不存**銀行代碼與帳號（`bankCode`、`bankAccountNo`）及項目備註：明細用不到，也避免敏感資料每月多一份副本。

### 2.3 解析與序列化

新增 `shared/netWorthItems.ts`，提供 `parseNetWorthItems(raw)` 與 `serializeNetWorthItems(items)`，worker 與 web 共用：

- 接受 JSON 字串或陣列。格式不符或空陣列回傳 `null`，不丟例外。
- 單筆缺少 `assetId`、`side` 或有效的 `twdValue` 時略過該筆。略過後明細可能不完整，由 §2.4 的核對負責發現，不能只靠「陣列有資料」判斷明細完整。
- 名稱上限 100 字。總列數上限 500，**包含彙總列**。項目超過 500 筆時：
  - 超額項目依 `included`、`side`、`subCategory` 三者分組，每組合併成一筆彙總列，名稱「其他（N 筆）」，`mergedCount = N`、`assetId` 為 `merged:<included>:<side>:<subCategory>`、`amount` 為 `null`、`currency` 為 `TWD`、`fxRate` 為 1、帳本欄位為空字串。`subCategory` 保留原值，各細分類小計因此不變。
  - 先數出全部項目共有幾組（G），保留台幣絕對值最大的 `500 − G` 筆，其餘才彙總，所以總列數一定不超過 500。
  - 每個 `included` × `side` 最多 60 種細分類（與 `breakdown_json` 的上限相同），再多的併入「其他資產」或「其他負債」，所以 G 最多 244，不會用完額度。
  - `subCategory` 為空時，寫入與 `breakdown_json` 相同的預設值（「其他資產」「其他負債」）。
  - 重新解析已彙總的資料時（匯入、同步），不超過 500 列就原樣保留，不重複彙總。

**容量估計**：每筆約 250 bytes，40 個項目約 10 KB，一年約 120 KB。增量同步只會傳有變動的月份。備份檔會隨月份變大，還原方式見 §3.7。

### 2.4 核對明細是否完整

`shared/netWorthItems.ts` 另提供純函式 `checkNetWorthItems(h: NetWorthHistory)`，回傳 `'none'`（沒有明細）、`'ok'` 或 `'mismatch'`。

- 依 §3.3 的不變條件核對總資產、總負債與 `breakdown`；`breakdown` 為 `null` 時只核對合計。任一項不相等就是 `'mismatch'`。
- 結果**不存進資料庫**，每次顯示時重算。不論明細在哪個環節遺失（匯入、解析、手動改過的備份），畫面都能發現。
- `'mismatch'` 時保留剩下的明細與原本的合計、分類，不刪除也不修改。顯示方式見 §4.3。
- 限制：`included: false` 的項目不在合計內，遺失時核對不出來，只能在匯入當下由 §3.6 的略過筆數回報。

## 3. 寫入快照（`runMonthEndSnapshotD1`）

### 3.1 收錄範圍

- 所有未刪除、非觀察清單的資產與負債。
- 不計入淨資產的項目（項目勾選排除，或所屬帳本不計入）**也收錄**，標示 `included: false`，但不加進任何合計。
- 台幣金額為 0 的項目不收錄。例外：持股股數大於 0 但沒有報價時仍要收錄（`price: 0`），避免持股無聲消失。

### 3.2 數值來源

金額必須與合計使用**同一次計算的結果**，不要另外算一遍。把迴圈中求 `twdValue` 的部分抽成一個函式，回傳 `twdValue` 與原幣金額：

| 項目 | `amount` 來源 |
| :--- | :--- |
| 連動活存 | `computeSavingsAccountSummary().currentBalanceNative` |
| 信用卡 | `computeCreditCardSummary().currentBalanceNative` |
| 攤還貸款 | `computeLoanAmortizationSummary().currentBalance` |
| 持股 | `computeStockPositionSummary().marketValue`，並存 `currentShares`、`marketPrice`、`costBasis`（`hasCostBasis` 為 false 時存 `null`） |
| 其他 | 數量 × 單價（沒有代號且單價為 0 時，單價視為 1，與 `computeAssetTwdValue` 相同） |

- 持股要走哪條路徑，看的是**整份** `stockTransactions`（已篩到快照日為止）是否為空，**不是**這檔股票自己有沒有交易，與 `computeAssetEffectiveTwdValue` 相同：
  - 整份為空：走 `computeAssetTwdValue`，`shares` 為 `quantityOrAmount`，`price` 為 `unitPrice`。
  - 只要有任何一筆交易：所有持股（包括自己沒有交易的）都走 `computeStockPositionSummary().marketValueTwd`。
  - 兩條路徑的四捨五入不同，可能差 1 元。例如 0.1234 股 × 100.15 美元 × 匯率 32，前者是 395 元，後者是 396 元。
- 活存基準日晚於快照日的回推邏輯（v1.8.13）要保留，原幣金額也要用同樣方式回推。
- `fxRate` 用 `resolveFxRate(item.currency, full.settings)`。

### 3.3 不變條件

- `included` 且 `side = 'asset'` 的 `twdValue` 加總 = `total_assets`
- `included` 且 `side = 'liability'` 的 `twdValue` 加總 = `total_liabilities`
- `included` 的項目依 `side` 與 `subCategory` 加總 = `breakdown_json`（資產、負債各不超過 60 種細分類時，這是 `breakdown_json` 自己的上限）

### 3.4 補做快照的限制

漏跑的快照會在之後補做。交易與餘額會回推到快照日，但**股價與匯率用的是補做當下的數字**，這是現有行為，合計也是如此。本 Pkg 不改，明細如實記錄當時使用的股價與匯率。

### 3.5 遷移尚未套用時

沿用 `breakdown_json` 的做法，但重試不能依賴錯誤出現的順序。兩個欄位都不存在時，SQLite 只回報欄位清單中**第一個**缺少的欄位，現行語句會先回報 `breakdown_json`，不是 `items_json`。

- 以「目前要寫的選用欄位」清單（一開始是 `breakdown_json`、`items_json`）組出語句。
- 寫入失敗且錯誤訊息指出清單中的某個欄位不存在時，移除**那個欄位**後重試；最多重試 2 次，最後一定會走到只寫合計的語句。
- 其他錯誤照樣丟出，不重試。

每次 `batch` 是原子操作，失敗時不會留下部分資料。重試只發生在尚未遷移的資料庫，`SNAPSHOT_QUERIES_PER_USER` 不需要調整。

### 3.6 其他讀寫路徑

| 路徑 | 要改的地方 |
| :--- | :--- |
| 同步 | `mapNetWorthRow` 加上 `items: parseNetWorthItems(r.items_json)`；增量查詢是 `SELECT *`，不用改 |
| JSON 匯出 | 隨 `netWorthHistory` 帶出，不用改 |
| JSON 匯入 | `validatedHistory` 加上 `itemsJson`；新增 `hasNetworthItemsColumn` 檢查欄位。**備份含明細但缺少欄位時中止匯入**，不可像 `breakdown_json` 那樣默默省略（見下方）。舊備份沒有 `items` 時照常匯入，欄位存在就寫 `'[]'`。回應新增 `itemsIssueMonths: string[]`，列出有項目被略過、或 `checkNetWorthItems` 為 `'mismatch'` 的月份 |
| 淨值歷史 CSV 匯入 | 不用改。CSV 沒有明細，覆蓋同月份時明細會清空，與現在的 `breakdown_json` 相同 |

`JSON 匯入`的 `h.items` 是使用者提供的資料，必須經過 `parseNetWorthItems`。畫面一律用 `textContent` 顯示。`itemsIssueMonths` 不是空的時，還原完成的訊息加上：「有 N 個月的快照明細不完整，合計與分類不受影響。」

**匯入時缺少 `0044`**：在任何寫入之前檢查，符合以下任一條件且 `items_json` 不存在時，丟出「伺服器資料庫尚未完成升級（缺少「快照明細」欄位），請先執行 0044 資料庫遷移後再匯入備份。」，不改動任何資料：

- `netWorthHistory` 有任一筆的 `items` 是非空陣列。
- 請求帶有 `requiresNetWorthItems: true`（分批還原的第一批已移除明細，要靠這個旗標告知，見 §3.7）。

這與匯入其他資料時缺少資料表或欄位的現行做法一致。§3.5 的「省略欄位後重試」只用在**建立快照**，不用在匯入。

### 3.7 還原大型備份

`/api/import/json` 的請求上限是 2 MiB（`MAX_SYNC_BODY_BYTES`），超過時整份備份會以 413 拒絕。加上明細後，備份更容易超過上限，所以由**前端分批還原**（`securityUi.ts`），不提高伺服器上限：

1. 整份請求不超過 1.8 MiB（以 UTF-8 位元組計算）時，照現在的方式一次送出。
2. 超過時，先送出**移除所有 `items`** 的完整備份，備份含有明細時一併帶上 `requiresNetWorthItems: true`。這一批仍是原子操作，帳務、快照合計與 `breakdown` 都在這一批還原。
3. 再把有明細的月份依位元組分批，每批不超過 1.5 MiB，以 `{ mode: 'merge', data: { netWorthHistory: [...] } }` 依序送到同一個端點。每筆都帶完整的合計、`breakdown` 與 `items`，因為寫入方式是整列覆蓋。
4. 全部完成後才同步並顯示結果；各批的 `itemsIssueMonths` 合併計算。回應沒有 `itemsIssueMonths` 欄位時（例如 Worker 已回滾到舊版），視為明細沒有還原，不可顯示完全成功。

- 第 2 步失敗：與現在相同，沒有任何資料被改動。
- 第 3 步失敗：停止後續批次，照常同步，並顯示「帳務與快照合計已還原，但有 N 個月的快照明細沒有還原。」與「繼續還原明細」按鈕。
- **重試只送未完成的明細批次，不重送第 2 步的完整備份**。明細批次只含 `netWorthHistory`，是覆蓋寫入，重送不會產生重複資料。完整備份則不能隨意重送：交易指向已軟刪除、且不在備份中的帳本時，`importFullSnapshot` 每次都會用新的 id 建立一個「復原的帳本」。
- 視窗關閉或頁面重新整理後仍要能接續：第 2 步成功後，在 `localStorage` 記下使用者 id、備份檔內容的 SHA-256 與已完成的月份，全部完成後清除。再次選擇同一個檔案時，詢問要「繼續還原明細」（預設，只送剩下的月份）或「重新完整還原」。使用者或檔案不同時不套用這筆紀錄。
- 移除明細後仍超過 2 MiB 的備份，維持現在的 413 錯誤。這是既有限制，與本 Pkg 無關，不在此處理。

伺服器端寫入 `networth_history` 時，目前固定每 200 列（`IMPORT_CHUNK_ROWS`）組成一個 JSON 參數。明細放進 JSON 後引號會再跳脫一次，體積比請求更大，可能超過 D1 單一參數 2 MB 的上限。因此歷史快照改成**同時**依列數與位元組切分，每個參數不超過 500 KB。其他資料表不變。

## 4. 畫面（經典版與簡潔版共用）

### 4.1 入口

1. **快照列表**（資產頁最下方「最近 12 個月快照」）：每一列可以點開，也支援鍵盤 Enter／空白鍵，加上 `›` 提示。副標改成可以換行，手機上看得到總資產、總負債與儲蓄率。只改這個列表，不動全域的 `.item-sub`。
2. **走勢圖**「YYYY-MM 快照明細」區塊新增「完整明細」按鈕，開啟目前選取的月份。走勢圖可以切到「全部」，所以 12 個月以前的快照也看得到。
3. **🔍 找功能**：`featureEntries.ts` 新增 `networth_history`「淨資產歷史快照」，兩版都指向資產頁的 `assetHistorySection`。簡潔版這個區塊預設收合，從找功能過去時要自動展開。

### 4.2 明細視窗

用現有的 `openModal`，標題「2026-12 淨資產快照」，內容由上到下：

1. **淨資產**（大字），下方是快照日期。
2. **合計**：總資產、總負債、高流動資產、投資資產、保單。
3. **當月收支**：收入、消費、儲蓄率。
4. **資產明細**：依細分類分組，組標題顯示小計，組與項目都依台幣金額由大到小排列。
   - 帳戶：名稱、台幣金額；外幣加一行「USD 1,234.56 × 32.10」。
   - 持股：名稱與代號、台幣市值；第二行「1,000 股 × 185.50」，外幣加上匯率；有成本時顯示未實現損益。
5. **負債明細**：格式與資產相同。
6. **未計入淨資產**（有項目時才顯示，預設收合）。
7. **備註**（有內容時才顯示）。

- 視窗上方有「上個月／下個月」按鈕，在現有快照之間切換；沒有更早或更新的快照時停用。
- 所有金額、股數、匯率與損益都遵守隱藏金額（`ctx.state.masked`）。
- 窄螢幕（360 px）不可橫向捲動，名稱過長時換行，不截斷金額。

### 4.3 沒有明細或明細不完整的快照

- 有 `breakdown`：顯示各細分類小計，並註明「這個月的快照只記錄到分類，沒有各帳戶與持股明細。」
- 也沒有 `breakdown`：只顯示合計與收支，註明「這個月的快照只記錄合計。」
- `checkNetWorthItems` 為 `'mismatch'`：在明細上方顯示警示「這個月的明細不完整，加總與快照合計不符。請以合計與分類金額為準。」上方的合計照常顯示快照原值；有 `breakdown` 時，組標題的小計用 `breakdown` 的金額，沒有剩餘明細的分類也要列出。

### 4.4 手動快照的確認文字

「記錄快照」的確認訊息改為：「確定將目前的資產負債（含各帳戶與持股明細）寫入本月快照？本月已有的快照會被覆蓋。」

## 5. 說明文件

`helpGuideUi.ts` 在月結對帳的說明補一段：快照何時建立、會記錄什麼、在哪裡看明細。

## 6. 測試

**單元測試**（`tests/networth-items.test.ts`）

1. 涵蓋台幣活存、外幣活存、信用卡、攤還貸款、持股、美股、手動資產，檢查 §3.3 三個不變條件。持股分三種情況：整份沒有交易；兩檔中只有一檔有交易（沒有交易的那檔用 0.1234 股 × 100.15 美元 × 32，應為 396 元）；兩檔都有交易。
2. 不計入淨資產的項目標示 `included: false`，合計不變；觀察清單與已刪除項目不收錄。
3. 沒有報價但有股數的持股仍收錄。
4. 活存基準日晚於快照日時，原幣與台幣金額都正確回推。
5. 同月重跑會覆蓋明細；快照後改名或刪除帳戶，舊明細不變。
6. 匯出再匯入後明細相同；舊備份沒有 `items` 時可以匯入。
7. 只缺 `items_json`、只缺 `breakdown_json`、兩欄都缺的資料庫，都能寫入快照的合計，且存在的那一欄照常寫入。兩欄都缺時，兩種錯誤回報順序都要測。其他錯誤不重試。
8. 解析：壞 JSON、非陣列、缺欄位。超過 500 筆且超額項目橫跨活存與台股時，總列數不超過 500、各細分類小計與 `breakdown_json` 一致，再解析一次結果不變。
9. 核對：總資產 1,000，明細為 600 與 400，後者缺少 `assetId`。匯入後保留 600 那筆，合計與 `breakdown` 不變，`checkNetWorthItems` 為 `'mismatch'`，回應的 `itemsIssueMonths` 包含該月。`included: false` 的項目缺欄位時，也要出現在 `itemsIssueMonths`。
10. 大型備份：60 個月、每月 200 筆明細（超過 2 MiB），匯出後分批還原，所有月份的明細、合計與 `breakdown` 都與原本相同，每批請求與每個 D1 參數都在上限內。第 3 步中途失敗時，合計已還原；繼續還原後完全一致。
11. 重試不重複建立帳本：備份中有交易指向伺服器已軟刪除、且不在備份中的帳本。第 2 步成功、第 3 步失敗後繼續還原，以及重新載入頁面後選同一個檔案繼續還原，兩種情況都只有一個「復原的帳本」，且所有明細都已還原。
12. 缺少 `items_json` 時匯入含明細的備份：單次與分批都在第一次寫入前中止，提示 `0044`，資料與 `change_seq` 都沒有變動。不含明細的舊備份仍可匯入。回應沒有 `itemsIssueMonths` 時，不顯示完全成功。
13. 明細不含銀行代碼、帳號與備註。

**E2E**（`ui-variants.e2e.mjs`，兩版都跑）

- 從列表與走勢圖都能開啟明細，切換月份正常。
- 360 px 寬時列表看得到總負債與儲蓄率，視窗沒有橫向捲動。
- 隱藏金額時，視窗內沒有任何數字金額。
- 沒有明細的舊快照顯示說明文字；明細不完整的快照顯示警示，合計維持原值。

## 7. 交付項目

1. `migrations/0044_networth_items.sql`、`DB_SCHEMA_VERSION`、`docs/DATABASE_SCHEMA.md`（欄位說明、遷移表與檔頭）。
2. `shared/types.ts`、`shared/netWorthItems.ts`。
3. `worker/automation.ts`、`worker/sync.ts`、`worker/index.ts`（匯入端點讀取 `requiresNetWorthItems` 並傳給 `importFullSnapshot`）。
4. `web/src/ui/networthSnapshotUi.ts`（明細視窗）、`assetsTab.ts`、`networthChart.ts`、`featureEntries.ts`、`helpGuideUi.ts`、`main.ts`、`styles.css`，以及 `securityUi.ts`（§3.7 分批還原；分批邏輯抽成純函式以便測試）。
5. §6 的測試，以及版本號與 `VERSION_HIGHLIGHTS`（註明需要資料庫遷移 `0044`）。

**上線時間**：月底快照在每月最後一天自動執行。要讓 2026-12 有明細，需要在 12/31 的排程前部署；或在 12/31 當天（台灣時間）部署後，手動按一次「記錄快照」。跨到 2027-01 之後就只能寫入 1 月的快照。

## 8. 待使用者決定

| # | 問題 | 本規格的預設 |
| :--- | :--- | :--- |
| 1 | 不計入淨資產的帳戶要不要也記錄？ | 要，另外分組顯示，不影響合計 |
| 2 | 持股要不要記錄成本，以便回頭看當時的未實現損益？ | 要 |
