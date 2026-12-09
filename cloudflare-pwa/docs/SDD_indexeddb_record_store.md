# SDD：IndexedDB 改為逐筆儲存，跨分頁只同步有變動的紀錄（Pkg I）

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **來源**：[`reviews/2026-11-26_design_proposals.md`](./reviews/2026-11-26_design_proposals.md) 第四節「4.3 IndexedDB 依 entity 分 store」，該文件建議的先後順序第 2 項。本文件把它細化成可以實作的規格，並修正原提案中幾個與現況不符的地方（見 §0.3）。
> **前置文件**：[SDD_pin_device_verifier.md](./SDD_pin_device_verifier.md)（Pkg H1 已在 `v2.53.0` 完成）。本工作包與 Pkg E～G（[SDD_insights_tax_insurance_month_close.md](./SDD_insights_tax_insurance_month_close.md)）**沒有功能相依**，可以排在它們之前或之後。
> **不需要 D1 migration**：只改瀏覽器端的 IndexedDB 結構，`DB_SCHEMA_VERSION` 不變，同步協定與伺服器程式都不變。
> **工作包代號**：Pkg I，分兩階段：I1（降版保護與升級提示，小改動）與 I2（逐筆儲存）。版本號都取實作時的下一個可用版本；**I1 必須先發布到正式環境，I2 才能發布**（理由見 §2）。
>
> **狀態**：§7 的設計決定已定案，待審核。本文件只描述規格與拆分方式，不含程式碼變更。

---

## 0. 背景與目標

### 0.1 現況

- `web/src/db/localDb.ts` 的 `LocalFinanceDB`（IndexedDB 版本 `DB_VERSION = 1`）只有兩個 object store：
  - `kv`：整份 `FinanceSnapshot` 存成單一值（key `snapshot`），另有 `snapshot_rev`、`meta`、`conflicts`、`rejections`、`frozen_outbox`，以及電子發票匯入紀錄、洞察略過紀錄等雜項 key。
  - `outbox`：待送異動，keyPath `mutationId`。
- 所有寫入快照的方法（`saveSnapshot`、`commitLocalMutation`、`acknowledgeOutboxAndSave`、`freezeOutboxAndApplySnapshot`、`reapplyFrozenOutboxTx`、`resolveConflictKeepServerTx`、`resolveConflictKeepLocalTx`、`quarantineOutboxMutation`）都是 `kv.put(snapshot, 'snapshot')`，**每次都寫整份**。
- `snapshot_rev` 是整份快照的修訂號：
  - 每次寫快照 +1。
  - `commitLocalMutation` 寫入前比對，不一致就丟 `StaleSnapshotError`，由 `syncEngine` 重讀後重算（最多 3 次）。
  - 其他寫入方法不比對。
- 跨分頁：寫入後廣播 `{ type: 'snapshot_changed', senderId }`（`BroadcastChannel`，舊 Safari 退回 `localStorage` 事件，見 `web/src/sync/crossTab.ts`）。其他分頁等 150 ms 合併連續訊息後，呼叫 `reloadStateUnlocked()` **重讀整份快照**及 `meta`、`conflicts`、`rejections`、`frozen_outbox`、`outbox`。
- `syncEngine` 的快照更新都是「複製陣列、保留沒變的紀錄物件」：
  - `mergeById` 只替換伺服器送來的紀錄。
  - `applyRecordToSnapshot` 只替換一筆。
  - 排序用 `.slice().sort()`。
  - 所以新舊快照之間，**沒變的紀錄是同一個物件參照**。這是本設計的基礎（§3.4）。

### 0.2 問題

1. **每次編輯都寫整份快照**。記一筆帳也要把數千筆流水帳、持股交易整份做 structured clone 後寫入。資料越多越慢，手機上尤其明顯。
2. **其他分頁每次都重讀整份**。同步一次套用多批資料時，每批都會觸發其他分頁重讀。
3. **之後的本機加密沒辦法逐筆處理**。設計提案第二節建議逐筆加密（方案 B），前提是資料已經逐筆儲存。

### 0.3 與原提案不同的地方

| 原提案 | 本文件 | 理由 |
|---|---|---|
| 每個 entity 一個 object store | **單一 `records` store**，以 `[欄位, 鍵]` 為複合主鍵 | 每新增一種資料就要升 IndexedDB 版本。每次升版都會關閉舊分頁的連線（§2.2），成本高。單一 store 新增資料種類時不必升版，之後加密也只要處理一種值的格式 |
| 樂觀鎖改為逐筆，兩個分頁改不同紀錄不再衝突 | **保留整份的 `snapshot_rev`**，衝突判斷行為不變 | 本機編輯常依賴其他紀錄。例如「分期付款入帳」會先檢查當月是否已有入帳流水帳，「拆帳結清」會依應收款計算。逐筆鎖只檢查有寫入的紀錄，檢查不到這種讀取依賴，可能產生重複入帳。整份修訂號的成本只有偶爾重算一次 |
| 舊的 snapshot key 保留到下一版再刪，以便降版 | 升級時就刪除，降版改由 I1 處理 | IndexedDB 的版本號不能往回開：舊程式用版本 1 開啟版本 2 的資料庫會直接失敗（`VersionError`），留著舊 key 也讀不到。可行的降版方式是讓「降版目標」的程式本身會處理較新的資料庫，所以要先發布 I1 |
| 其他分頁升級時「關閉連線並提示重新整理」 | 目前程式只做了關閉連線，沒有提示；I1 補上提示 | 現有 `onversionchange` 只關閉連線（H3），之後每次操作都會丟出「LocalFinanceDB is not open」。I1 補上提示後，I2 升級時，執行 I1 以後版本的舊分頁會看到明確的重新整理提示 |

### 0.4 目標

- 本機編輯只寫入有變動的紀錄。例如記一筆帳只寫 1 筆，轉帳寫 2～3 筆。
- 其他分頁只重讀有變動的紀錄，以及 `meta` 等小型 key。
- 記憶體中的 `FinanceSnapshot` 與 UI 完全不變：`engine.getSnapshot()` 的形狀與排序規則不變（排序只在同值時加上 `id` 決勝，見 §3.3）。
- 舊資料庫升級不遺失資料；升級中斷時舊資料完整保留。
- 發布 I2 後若必須退回，退回到 I1 時不遺失尚未同步的待送異動。

### 0.5 非目標

- 不做本機加密（設計提案第二節），只讓儲存結構可以支援它。
- 不改逐筆樂觀鎖（理由見 §0.3）。
- 不改 `outbox` store 的結構，也不改同步協定、伺服器與 D1。
- 不改 `meta`、`conflicts`、`rejections`、`frozen_outbox` 的儲存方式（都很小，仍放在 `kv`）。

---

## 1. 硬性架構準則

1. **`kv` 與 `outbox` 兩個 store 的名稱、keyPath 和值的格式在 I2 都不能變**，只能移除 `kv` 的 `snapshot` key。I1 的降版轉換（§2.1）依賴這一點。
2. **一次寫入仍是一筆 IndexedDB 交易**：快照的差異寫入、`snapshot_rev` 遞增、outbox 和 meta 的變更都放在同一筆交易，與現在相同。交易中途失敗時全部不生效。
3. **差異基準只在交易完成後更新**，與現有 `lastSnapshotRev` 的規則相同（v1.8.15）。交易中止時保留舊基準。
4. **跨分頁訊息只帶紀錄鍵，不帶紀錄內容**。退回 `localStorage` 的瀏覽器會把訊息寫進 `localStorage`，不能讓財務資料以明文進入 `localStorage`。
5. **任何無法確認是否完整的情況都退回整份重讀**，例如訊息缺漏、修訂號不連續或變動太多。逐筆重讀只是最佳化，不能影響正確性。

---

## 2. I1：降版保護與升級提示（先發布）

I1 不改資料結構（仍是 `DB_VERSION = 1`），只讓目前的程式能應付「資料庫比程式新」與「其他分頁升級了資料庫」兩種情況。I1 發布後，它就是 I2 的安全退回目標。

### 2.1 開啟時發現資料庫比程式新（降版轉換）

`LocalFinanceDB.open()` 以 `DB_VERSION` 開啟失敗且錯誤為 `VersionError` 時，代表資料庫由較新的程式升級過，例如 I2 發布後又退回 I1。處理流程：

1. 不指定版本重新開啟（`indexedDB.open(name)` 會以目前版本開啟），在一筆唯讀交易中讀出：
   - `outbox` 全部；
   - `kv` 的 `meta`、`conflicts`、`rejections`、`frozen_outbox`，以及電子發票、洞察略過等雜項 key。

   這些 store 與 key 的格式受 §1 第 1 點保護。
2. 關閉連線，呼叫 `deleteDatabase()`。結果為 `blocked` 時，沿用現有 3 秒逾時，在畫面顯示「請關閉其他分頁後重新整理」並停止。
3. 以 `DB_VERSION` 重新建立資料庫，在一筆交易中寫回第 1 步讀出的內容。`meta` 依下列規則調整：
   - 把 `syncCursor` 與 `lastSyncedAt` 設為 `null`。游標為 `null` 時，下一次同步的 `sinceSeq` 為 `null`，伺服器回傳完整資料。
   - 另設 `pendingFullResync = true` 作為保險。現有規則只在 outbox 清空後才依這個旗標整份下載。
   - 鎖定畫面相關欄位（`AUTH_META_FIELDS`）原樣保留。
4. 快照從空的開始，第一次同步後恢復。`outbox` 的待送異動照常送出，伺服器處理後會出現在回傳的資料中。
   - 若同步前就把待送異動套用到畫面上，實作時以現有的 `overlayPendingOutboxOnSnapshot` 處理。
   - 驗收以 §2.3 的測試為準：待送異動在同步完成後可以在畫面上看到。

離線時快照會是空的，直到連線同步為止。轉換只在退版時發生，可以接受。轉換完成後顯示一次提示：「本機資料已轉換為目前版本，連線後會重新下載」。

這段程式在 I2 之後仍然保留，作為通用的「資料庫比程式新」處理，以後再升 IndexedDB 版本時同樣適用。

### 2.2 其他分頁升級資料庫時提示重新整理

在 `onversionchange` 中區分兩種情況：

| `event.newVersion` | 情況 | 處理 |
|---|---|---|
| `null` | 其他分頁刪除資料庫（登出，H3；或 §2.1 的降版轉換） | 維持現狀：關閉連線。登出的畫面處理由既有的登出廣播負責 |
| 數字 | 其他分頁以新版程式升級資料庫 | 關閉連線，並通知 engine 進入「已停用」狀態（`dbClosedByUpgrade`）。畫面顯示不可關閉的橫幅：「本機資料庫已由新版本更新，請重新整理此頁」，附「重新整理」按鈕 |

engine 進入「已停用」狀態後：

- 所有序列化方法改丟 `Error('此分頁的程式版本較舊，請重新整理後再操作。')`，不再丟「LocalFinanceDB is not open」。
- 停止同步排程與跨分頁重讀。

不會遺失資料：本機編輯先寫入 IndexedDB 才更新記憶體（`commitAndMaybeSync`），寫入失敗的編輯本來就不會生效。

**已知限制**：版本早於 I1 的舊分頁沒有這段程式。I2 升級時它們只會關閉連線，之後的操作都顯示「LocalFinanceDB is not open」，重新整理即可。

### 2.3 I1 驗收

- 以測試建立一個版本為 `DB_VERSION + 1` 的資料庫，裡面有 outbox、frozen_outbox、rejections 與 meta。用目前程式開啟後：
  - 資料庫版本回到 `DB_VERSION`；
  - outbox、frozen_outbox、rejections 內容相同；
  - `meta` 的鎖定畫面欄位相同，同步游標已清除，且 `pendingFullResync === true`；
  - 快照是空的；
  - 接著對模擬伺服器執行一次同步：請求的 `sinceSeq` 為 `null`，待送異動全部送出，同步後的快照包含伺服器資料與這些異動。
- 同上，但另一個連線佔用資料庫且不關閉：回報 `blocked`，畫面顯示關閉其他分頁的提示，原資料庫不變。
- 模擬 `versionchange`（`newVersion = 2`）：engine 進入已停用狀態，序列化方法丟出新的錯誤訊息，同步排程停止。
- 模擬 `versionchange`（`newVersion = null`）：行為與現在相同。

---

## 3. I2：逐筆儲存

### 3.1 資料庫結構（`DB_VERSION = 2`）

| Store | 狀態 | 內容 |
|---|---|---|
| `kv` | 保留 | 原有 key，**移除 `snapshot`** |
| `outbox` | 保留，不變 | 待送異動 |
| `records` | 新增 | keyPath `['f', 'k']`，值為 `{ f: string; k: string; v: unknown }`，不建其他索引 |

- `f` 是 `FinanceSnapshot` 的欄位名稱，例如 `cashflowLogs`、`settings`。
- `k` 是紀錄鍵。單一值欄位（`settings`、`rentUtilityRents`）固定為 `'_'`。
- `v` 是紀錄本身，原樣存放，不加欄位。
  - 之後做本機加密時，只要把 `v` 換成密文，`f` 和 `k` 不需要變。`k` 是隨機 UUID 或年月等不敏感資料。

### 3.2 欄位登錄（`web/src/db/snapshotLayout.ts`，新檔）

```ts
type ListField = { kind: 'list'; keyOf(record: unknown): string | null; compare(a, b): number };
type SingletonField = { kind: 'singleton' };

export const SNAPSHOT_LAYOUT = {
  settings: { kind: 'singleton' },
  rentUtilityRents: { kind: 'singleton' },
  ledgers: { kind: 'list', keyOf: byId, compare: compareBySortOrder },
  cashflowLogs: { kind: 'list', keyOf: byId, compare: compareByDateDesc },
  // ...
  rentUtilityRecords: { kind: 'list', keyOf: (r) => r.period, compare: compareUtilityRecords },
  netWorthHistory: { kind: 'list', keyOf: (h) => h.yearMonth, compare: compareYearMonthDesc },
} satisfies { [K in keyof FinanceSnapshot]: ListField | SingletonField };
```

- 用 `satisfies` 讓 TypeScript 檢查**每個** `FinanceSnapshot` 欄位都已登錄。之後新增快照欄位時，沒登錄就無法編譯。新增欄位**不需要**升 IndexedDB 版本。
- `keyOf` 回傳 `null` 或空字串的紀錄不寫入，並在 console 警告一次。
- 同一欄位在陣列中出現相同的鍵時，以陣列中較後面的為準，並在 console 警告一次。現有資料只有損壞時才會出現這種情況。

### 3.3 排序（`web/src/sync/snapshotOrder.ts`，新檔）

- 把 `syncEngine` 裡重複出現的排序函式集中到這個新檔，由 `syncEngine` 和 §3.5 的讀取共用。涉及的寫法包括：
  - `sortCashFlows`；
  - `(a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)`，出現在儲蓄調整、持股交易、拆帳應收款；
  - 分期方案的 `startYm`；
  - 淨值歷史的 `yearMonth`。
- **同值時加上 `a.id.localeCompare(b.id)` 決勝**。目前以下比較函式在日期與建立時間都相同時沒有決勝，順序取決於插入順序：
  - 流水帳；
  - 儲蓄調整；
  - 持股交易；
  - 拆帳應收款；
  - 分期方案。

  逐筆儲存後，讀回時只能依比較函式排序，所以必須有確定的順序。這是本工作包唯一的可見行為差異：只影響日期與建立時間完全相同的紀錄之間的先後。
- 已經有決勝規則的不變，包括 `compareBySortOrder`、`compareMemos`、`sortUtilityRecords`（鍵唯一）、淨值歷史（鍵唯一）。

### 3.4 寫入：與基準比較，只寫有變動的紀錄

`LocalFinanceDB` 新增私有欄位 `baseline: FinanceSnapshot | null`，代表「這個實例上次讀到或寫入、已經確定在磁碟上的快照」。

`writeSnapshotDiff(records, base, next)`，在現有交易中取代 `kv.put(snapshot, 'snapshot')`：

```
對 SNAPSHOT_LAYOUT 的每個欄位 f：
  若 base 為 null → 整份重寫（見下）
  單一值：next[f] !== base[f] → put {f, k:'_', v: next[f]}
  陣列：
    若 next[f] === base[f]（同一個陣列）→ 跳過
    prev = Map(keyOf → 紀錄)（以 WeakMap 依陣列快取，避免重複建立）
    對 next[f] 的每筆 r：prev.get(key) !== r → put {f, k:key, v:r}
    prev 中有、next 中沒有的鍵 → delete [f, key]
```

- **base 為 `null`**：例如還沒讀過就寫入。這時刪除 `records` 全部內容再全部寫入，等同目前的整份寫入。
- 交易完成時設定 `baseline = next`；交易中止時不變（§1 第 3 點）。
- `reapplyFrozenOutboxTx` 的差異基準是**同一筆交易裡讀出的最新快照**（它把這份快照交給 transform），不是 `baseline`。
- 每次寫入記錄一筆寫入紀錄，放進 `writeLog`，供 §3.7 廣播使用：
  - `prevRev` 與 `rev`；
  - 被 put 與被 delete 的 `[f, k]` 清單。

**為什麼用物件參照比較就足夠**：§0.1 已說明，engine 產生新快照時不會修改舊紀錄。但 UI 中有幾處會就地修改物件，例如 `cashSplitUi.ts` 的 `touch(sheet)`、`state.sheets.push()`。若被修改的物件就是快照裡的紀錄，舊的整份寫入會在下一次寫入時順帶存下，逐筆寫入則會漏掉。因此：

- 實作時必須逐一確認這些位置操作的是副本。例如 `normalizeCashSplitState` 是否產生新物件；若不是，改為先複製。
- §5.1 的測試模式會凍結基準中的紀錄（`Object.freeze`），任何就地修改都會在測試中丟出 `TypeError`。

**與現在相比不會更差**：

- 基準過時（其他分頁剛寫入、這個分頁還沒重讀）時，差異寫入只覆寫這個分頁有改到的紀錄。
- 目前的整份寫入會把其他分頁的變更全部蓋掉。
- 兩個分頁改到同一筆時，結果與現在相同。`commitLocalMutation` 仍會先比對 `snapshot_rev`，避免這種情況。

### 3.5 讀取（`getSnapshot`）

- 在一筆唯讀交易中讀取 `kv` 的 `snapshot_rev`，以及 `records.getAll()`。
- 依 `f` 分組；陣列欄位依 §3.3 排序，再套用目前 `getSnapshot` 的預設值與正規化（`settings` 的各陣列欄位預設、預設帳本等）。
- 回傳的物件同時設為 `baseline`。
- 原始快照中不屬於 `FinanceSnapshot` 型別的多餘欄位，目前會被 `...raw` 帶進記憶體，以後不再保留。程式不會讀取這些欄位。
- `reapplyFrozenOutboxTx` 內的讀取改用同一個組裝函式（`assembleSnapshot(rows)`）。

### 3.6 升級（`onupgradeneeded`，`oldVersion < 2`）

1. 建立 `records` store。
2. 若 `oldVersion === 1`，以升級交易讀取 `kv` 的 `snapshot`：
   - 依 `SNAPSHOT_LAYOUT` 把每個欄位寫入 `records`，不做正規化，讀取時才正規化；
   - 跳過沒有鍵的紀錄並計數；
   - 刪除 `kv` 的 `snapshot`；
   - `snapshot_rev` 保留原值。
3. 新安裝（`oldVersion === 0`）建立全部三個 store。

升級交易是原子的：任何錯誤都會中止整個升級，資料庫維持版本 1，原資料完整。`open()` 這時回傳 `UpgradeFailedError`，畫面顯示：「本機資料升級失敗，資料未受影響」，並提供「重試」按鈕。

升級被其他分頁擋住（`onblocked`）時：執行 I1 以後版本的分頁會依 §2.2 自動關閉連線。若 3 秒後仍被擋住，顯示「請關閉其他分頁後重新整理」，升級在其他分頁關閉後繼續。

### 3.7 跨分頁：只重讀有變動的紀錄

訊息格式：

```ts
{
  type: 'snapshot_changed',
  senderId,
  writes: Array<{ prevRev: number; rev: number; keys: Array<[f, k]> | null }>,
}
```

- engine 的 `broadcastDbChanged()` 取出 `LocalFinanceDB.drainWriteLog()` 中尚未廣播的寫入紀錄。
- `keys` 是被 put 與被 delete 的鍵合併。若超過 2,000 個，改為 `null`，代表「請整份重讀」，避免訊息過大。
- 只改 `meta` 等 `kv` 內容、沒有寫快照時，`writes` 為空陣列。

接收端仍維持 150 ms 合併，把期間收到的 `writes` 依 `rev` 排序後，在 `runSerialized` 中處理：

1. 檢查以下全部成立：
   - 第一筆的 `prevRev` 等於本分頁的 `lastSnapshotRev`；
   - 每一筆的 `prevRev` 等於前一筆的 `rev`；
   - 沒有 `keys === null`。

   任何一項不成立，就整份重讀（現有的 `reloadStateUnlocked`）。
2. 在一筆唯讀交易中讀取：
   - `snapshot_rev`；
   - 每個受影響的 `[f, k]`；
   - `meta`、`conflicts`、`rejections`、`frozen_outbox`、`outbox`（與現在的重讀相同）。
3. 若讀到的 `snapshot_rev` 不等於最後一筆的 `rev`（這期間又有寫入），整份重讀。
4. 否則就地修補記憶體快照：
   - 有值的鍵替換或插入，沒有值的鍵移除；
   - 受影響的陣列依 §3.3 重新排序，產生新的快照物件；
   - 更新 `baseline` 與 `lastSnapshotRev`，然後 `emitSnapshot()`。

沒有寫快照的訊息（`writes` 為空）只重讀 `kv` 的小型 key 和 `outbox`。

### 3.8 其他方法

- `clearAll()` 一併清除 `records`，並把 `baseline` 設為 `null`。
- `getKv` / `setKv` / `deleteKv` 的雜項 key 不變。
- `deleteDatabase()`（登出）不變。

---

## 4. 工作拆分

**PR 1（I1）**

1. `localDb.ts`：
   - `open()` 處理 `VersionError` 時的降版轉換（§2.1）；
   - `onversionchange` 依 `newVersion` 分流（§2.2）。
2. `syncEngine.ts`：新增「已停用」狀態（`dbClosedByUpgrade`），序列化方法丟出新的錯誤訊息，並停止同步排程與跨分頁重讀。
3. `main.ts`：顯示升級橫幅與降版轉換提示。
4. 測試：§2.3。
5. `package.json`、`web/src/version.ts`：下一個可用版本，`DB_SCHEMA_VERSION` 不變。

**PR 2（I2，I1 已在正式環境後）**

1. 新增 `web/src/sync/snapshotOrder.ts`：集中排序並加上 `id` 決勝，`syncEngine` 全部改用。這一步可以先單獨提交，方便審查行為差異。
2. 新增 `web/src/db/snapshotLayout.ts`（§3.2）。
3. `localDb.ts`：
   - `DB_VERSION = 2` 與升級流程（§3.6）；
   - `assembleSnapshot` 與 `getSnapshot`（§3.5）；
   - `writeSnapshotDiff`，並用它取代所有 `kv.put(snapshot, 'snapshot')`（§3.4）；
   - `writeLog` 與 `drainWriteLog`。
4. `syncEngine.ts`：`broadcastDbChanged` 帶上寫入紀錄，接收端改為逐筆重讀（§3.7）。
5. 確認 UI 中就地修改的位置操作的是副本（§3.4）。
6. 測試：§5。
7. `package.json`、`web/src/version.ts`：下一個可用版本。

---

## 5. 測試

### 5.1 測試用的一致性檢查模式

`LocalFinanceDB` 新增測試專用的開關。正式版不開啟，只在 vitest 的 setup 中開啟（例如 `globalThis.__PF_VERIFY_LOCAL_DB__ = true`）。開啟後：

- 每筆寫入快照的交易完成時，重新讀取並組裝快照，與剛寫入的 `next` 做深度比較，**包括陣列順序**。不一致時丟出錯誤，訊息包含欄位與鍵。
- 進入 `baseline` 的每筆紀錄都會遞迴 `Object.freeze`。

現有約 45 個使用 `fake-indexeddb` 的測試檔因此自動成為黃金測試：任何「漏寫」「就地修改」「排序不一致」都會讓既有測試失敗。

### 5.2 新增單元測試（`tests/local-db-record-store.test.ts`，新檔）

- **升級**：
  - 建立版本 1 的資料庫，放入一份含全部欄位、各種排序同值情況、一筆沒有 id 的紀錄的快照。升級後 `getSnapshot()` 與原快照（套用 §3.3 排序與正規化後）完全相同；`kv` 已沒有 `snapshot` key；`snapshot_rev` 不變；outbox 不變。
  - 在升級交易中模擬錯誤：資料庫維持版本 1，原快照完整，`open()` 回傳 `UpgradeFailedError`。
- **差異寫入**：
  - 準備 5,000 筆流水帳。新增一筆流水帳只 put 1 筆；刪除一筆只 delete 1 筆；轉帳只 put 受影響的紀錄。
  - 以 spy 計算 `records.put` 與 `records.delete` 的次數。
- **交易中止**：`commitLocalMutation` 因 `snapshot_rev` 不一致而中止時，`records` 完全不變，`baseline` 也不變。
- **過時基準**：兩個 `LocalFinanceDB` 實例模擬兩個分頁。B 修改紀錄 X 後，A（未重讀）的同步確認寫入沒有改到 X，X 保留 B 的版本。
- **跨分頁逐筆重讀**：
  - 修訂號連續時只讀取受影響的鍵（以 spy 確認沒有呼叫 `getAll`），且結果與整份重讀相同；
  - 訊息缺漏（修訂號不連續）、`keys === null`、重讀期間又有寫入：三種情況都會整份重讀。
- **`localStorage` 退回路徑**：訊息內容只有鍵，不含任何紀錄欄位值。
- **新增快照欄位**：型別測試（`expectTypeOf`）確認 `SNAPSHOT_LAYOUT` 涵蓋全部 `FinanceSnapshot` 欄位。

### 5.3 e2e（`tests/e2e/ui-variants.e2e.mjs`，兩種介面）

- 以 I2 之前的版本格式預先寫入一個版本 1 的資料庫（直接在頁面中用 `indexedDB` API 建立），載入新版後畫面上的資料完整，且可以新增一筆紀錄。
- 開兩個分頁，在 A 新增流水帳，B 在 1 秒內顯示這筆紀錄。

---

## 6. 風險與因應

| 風險 | 因應 |
|---|---|
| UI 就地修改快照中的物件，逐筆寫入漏存 | §3.4 逐一確認；§5.1 測試模式凍結物件，就地修改會在測試中失敗 |
| 排序在重讀後改變 | §3.3 集中排序並加上決勝；§5.1 比較時包含順序 |
| 升級失敗 | 升級交易是原子的，失敗時資料庫維持原狀並提供重試（§3.6） |
| I2 有問題必須退版 | 退回 I1：I1 會把資料庫轉回版本 1，保留待送異動並重新下載（§2.1） |
| 執行 I1 之前版本的舊分頁在升級後無法操作 | 已知限制，資料不會遺失（§2.2）；重新整理即可 |
| 跨分頁訊息遺失 | 修訂號鏈檢查失敗就整份重讀（§3.7） |

---

## 7. 已決定事項

以下 5 項已依建議定案：

1. **儲存結構**：使用單一 `records` store，不按 entity 分 store（§0.3）。
2. **樂觀鎖**：保留整份 `snapshot_rev`，不改為逐筆樂觀鎖（§0.3）。
3. **降版處理**：採用 §2.1 的轉換，保留待送異動並重新下載。不採用「直接阻擋並要求更新」，因為退版時已經沒有更新的版本可用。
4. **舊 `snapshot` key**：升級時在同一筆升級交易中刪除（§3.6）。保留的副本不會再更新，舊程式也讀不到，只會佔空間。
5. **排序**：同值時加上 `id` 決勝（§3.3）。這是唯一的可見差異，只影響完全同時建立的紀錄。

---

## 8. 版本與文件更新清單

- `package.json`、`web/src/version.ts`：I1 和 I2 各取實作時的下一個可用版本；`DB_SCHEMA_VERSION` 不變。
- `web/src/version.ts` 的更新紀錄：各加一行說明。
- `docs/SDD.md` 的本機儲存段落：改為描述 `records` store、差異寫入與跨分頁逐筆重讀。
- `docs/reviews/2026-11-26_design_proposals.md` 第四節 4.3：註明已由本文件細化。4.1 註明已由 `worker/entityRegistry.ts` 的 `SYNC_ENTITY_METAS` 與 `ROW_ENTITY_HANDLERS` 完成（v1.16.0 起）。
