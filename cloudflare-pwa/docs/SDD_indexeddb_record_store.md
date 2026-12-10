# SDD：IndexedDB 改為逐筆儲存，跨分頁只同步有變動的紀錄（Pkg I）

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **來源**：[`reviews/2026-11-26_design_proposals.md`](./reviews/2026-11-26_design_proposals.md) 第四節「4.3 IndexedDB 依 entity 分 store」，該文件建議的先後順序第 2 項。本文件把它細化成可以實作的規格，並修正原提案中幾個與現況不符的地方（見 §0.3）。
> **前置文件**：[SDD_pin_device_verifier.md](./SDD_pin_device_verifier.md)（Pkg H1 已在 `v2.53.0` 完成）。本工作包與 Pkg E～G（[SDD_insights_tax_insurance_month_close.md](./SDD_insights_tax_insurance_month_close.md)）**沒有功能相依**，可以排在它們之前或之後。
> **不需要 D1 migration**：只改瀏覽器端的 IndexedDB 結構，`DB_SCHEMA_VERSION` 不變，同步協定與伺服器程式都不變。
> **工作包代號**：Pkg I，分兩階段：I1（降版保護與升級提示，小改動）與 I2（逐筆儲存）。版本號都取實作時的下一個可用版本；**I1 必須先發布到正式環境，I2 才能發布**（理由見 §2）。
>
> **狀態**：已審核。I1 已實作（v2.58.4，PR 111）；I2 待 I1 發布到正式環境後實作。§2.1 判定表已依 [SDD_local_encryption.md](./SDD_local_encryption.md) §3.1 補上 `crypto` 與不認得標記值的規則（PR 105）。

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
| 舊的 snapshot key 保留到下一版再刪，以便降版 | 升級時就刪除，降版改由 I1 處理 | IndexedDB 的版本號不能往回開：舊程式用固定版本號開啟較新的資料庫會直接失敗（`VersionError`），留著舊 key 也讀不到。可行的降版方式是讓「降版目標」的程式本身會處理較新的資料結構，所以要先發布 I1。I1 起改用「資料結構標記」判斷是否需要轉換，轉換一律在版本變更交易中完成（§2.1） |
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

1. **`kv` 與 `outbox` 兩個 store 的名稱、keyPath 和值的格式在 I2 都不能變**，只能移除 `kv` 的 `snapshot` key，並新增 `layout` key（§2.1）。I1 的降版轉換依賴這一點。
2. **一次寫入仍是一筆 IndexedDB 交易**：快照的差異寫入、`snapshot_rev` 遞增、outbox 和 meta 的變更都放在同一筆交易，與現在相同。交易中途失敗時全部不生效。
3. **差異基準只在交易完成後更新**，與現有 `lastSnapshotRev` 的規則相同（v1.8.15）。交易中止時保留舊基準。
4. **基準過時時一律不寫入**：所有寫入快照的交易都先比對 `snapshot_rev`，不一致就中止，由 engine 重讀後以最新狀態重算（§3.4）。差異寫入因此永遠以「磁碟上的實際內容」為基準。
5. **跨分頁訊息只帶紀錄鍵，不帶紀錄內容**。退回 `localStorage` 的瀏覽器會把訊息寫進 `localStorage`，不能讓財務資料以明文進入 `localStorage`。
6. **任何無法確認是否完整的情況都退回整份重讀**，例如訊息缺漏、修訂號不連續或變動太多。逐筆重讀只是最佳化，不能影響正確性。
7. **資料結構轉換（升級或降版）只能在 IndexedDB 的版本變更交易（`onupgradeneeded`）中完成**，不能用「讀出 → 刪除資料庫 → 重建 → 寫回」的方式：
   - 版本變更交易是原子的：任何錯誤都會中止，資料庫維持原狀。
   - 交易開始前，其他連線都必須關閉，已開始的交易都已完成。交易進行中，其他分頁的開啟請求會排隊等候。
   - 因此轉換期間不會有其他分頁的寫入被漏掉，中斷時也不會留下只轉換一半的資料庫。

---

## 2. I1：降版保護與升級提示（先發布）

I1 不改資料結構（仍是整份快照），只改開啟資料庫的方式，讓程式能應付「資料庫的結構比程式新」與「其他分頁轉換了資料庫」兩種情況。I1 發布後，它就是 I2 的安全退回目標。

### 2.1 開啟流程：以資料結構標記判斷，轉換在版本變更交易中完成

**資料結構標記**：`kv` 的 `layout` key。

| 值 | 意義 | 寫入者 |
|---|---|---|
| 不存在 | 整份快照（I1 之前與 I1 的格式） | — |
| `'snapshot-v1'` | 同上 | I1 降版轉換後 |
| `'records-v2'` | 逐筆儲存（§3） | I2 |

**判定實際結構**（`detectLayout`）：不能只看標記，要和實際的 store 與 key 一起判斷。標記可能遺失，例如資料被手動清除，或程式有錯。

| 標記 | 實際內容 | 判定結果 |
|---|---|---|
| 存在 | 與標記一致：`'records-v2'` 有 `records` store；`'snapshot-v1'` 沒有 `kv` 與 `outbox` 以外的 store | 標記的值 |
| 存在 | 與標記不一致 | `'ambiguous'`（無法判定） |
| 不存在 | 只有 `kv` 與 `outbox` | `'snapshot-v1'`（I1 之前的正常情況） |
| 不存在 | 有 `records`，且 `kv` 沒有 `snapshot` | `'records-v2'`（標記遺失的 I2 資料庫，資料在 `records`） |
| 不存在 | 有 `records`，`kv` 也有 `snapshot` | `'ambiguous'` |
| 任何 | `kv` 有 `crypto` key（Pkg L 的加密標頭，見 [SDD_local_encryption.md](./SDD_local_encryption.md) §3.1）。**這一列優先於其他列** | `'unknown'`：值可能是密文，不讀取、不轉換、不提供清除 |
| 任何 | 有不認得的其他 store | `'unknown'` |
| 存在 | 值不在本版本認得的清單中（例如 Pkg L 的 `'records-v2-enc'`，見 [SDD_local_encryption.md](./SDD_local_encryption.md) §3.1） | `'unknown'`：不讀取、不轉換、不提供清除，避免把較新版本的資料（例如密文）當成紀錄讀取 |

每個程式版本都宣告自己支援的結構（`SUPPORTED_LAYOUT`）：I1 為 `'snapshot-v1'`，I2 為 `'records-v2'`。不再用固定的 `DB_VERSION` 開啟，IndexedDB 的版本號只當作「觸發版本變更交易」的計數器，永遠只往上加。

`LocalFinanceDB.open()`：

1. **不指定版本開啟**（`indexedDB.open(name)`）。
   - 資料庫不存在時，會觸發 `onupgradeneeded`（`oldVersion === 0`）。直接建立本版本的結構並寫入標記。
2. 判定實際結構。
   - 結果等於 `SUPPORTED_LAYOUT`：完成開啟。若只是標記遺失，在一般的讀寫交易中補寫標記，不動任何資料。
   - 結果為 `'ambiguous'` 或 `'unknown'`：依第 6 點處理。
3. 結果是其他可轉換的結構時：
   - 關閉連線，以 `indexedDB.open(name, 目前版本 + 1)` 重新開啟。
   - 在 `onupgradeneeded` 中，用版本變更交易（`request.transaction`）**重新判定**實際結構，不沿用第 2 步的結果，因為另一個分頁可能剛完成轉換。
   - 依判定結果執行轉換並寫入新標記；若已經等於 `SUPPORTED_LAYOUT`，只補寫標記；若為 `'ambiguous'` 或 `'unknown'`，中止交易，依第 6 點處理。
   - 以「目前版本 + 1」開啟時可能收到 `VersionError`：在第 2 步之後，其他分頁已完成一次以上的轉換，資料庫的版本已經超過這個請求的版本。例如其他分頁已完成 I2 → I1 → I2，資料庫從 N 變成 N+2。
     - 這時回到第 1 步，重新探查目前版本與 `layout`。
     - 最多重新探查 5 次，仍失敗就依第 4 點處理。
4. 版本變更交易中止（轉換時發生錯誤）時，資料庫維持原版本與原內容。`open()` 回傳 `UpgradeFailedError`，畫面顯示「本機資料轉換失敗，資料未受影響」，並提供「重試」按鈕。
5. 第 3 步被其他分頁擋住（`onblocked`）時：
   - 執行 I1 以後版本的分頁會依 §2.2 自動關閉連線。
   - 3 秒後仍被擋住，就顯示「請關閉其他分頁後重新整理」。開啟請求繼續等候，其他分頁關閉後轉換會繼續。
   - 若這個分頁先被關閉，請求隨之取消，資料庫不變。
6. 實際結構無法判定或不認得（`'ambiguous'`、`'unknown'`）時：
   - **不做任何轉換或清除**，資料庫維持原狀。`open()` 回傳 `UpgradeFailedError`，畫面顯示「本機資料結構無法判定，資料未受影響」，並提供「重試」按鈕。
   - **`'unknown'` 不提供任何清除選項**：不認得的 store 可能含有無法重新下載的資料。只提供「重試」，並提示更新到最新版本，或聯絡管理員。
   - **`'ambiguous'` 才提供「清除快取並重新下載」**，而且只在 `outbox` 與 `frozen_outbox` 都是空的時候顯示，由使用者確認後執行。
     - 清除的範圍**只限已知、可以從伺服器重新下載的快照副本**，也就是 `records` store。
       - `records` 中每筆紀錄都有鍵。兩個待送佇列都是空的，代表其中沒有尚未同步的本機編輯，所以內容都能從伺服器重新下載。
     - `kv` 的 `snapshot` **不刪除，改為原樣搬移**到 `kv` 的 `cleared_snapshot_backups`，格式為 `Array<{ clearedAt: string; snapshot: unknown }>`，新的一筆附加在後面。
       - 舊版快照可能含有缺鍵紀錄、多餘欄位等無法從伺服器重新下載的內容，而且這時還沒經過 §3.6 移入 `upgrade_orphans`，`kv.snapshot` 是它們唯一的副本。
       - 原樣搬移，不做任何拆解，保證可以完整恢復。
       - `cleared_snapshot_backups` 不會自動刪除，登出刪除資料庫時一併刪除。I1 的降版轉換保留 `kv` 的所有 key，所以它也會保留下來。
     - 以下內容一律保留：
       - `upgrade_orphans`：可能是缺鍵紀錄等舊資料唯一保留的副本，§3.6；
       - 既有的 `cleared_snapshot_backups`；
       - `kv` 的其他 key；
       - `outbox`。
     - `'ambiguous'` 的判定本身已排除不認得的 store，所以不會刪除任何不認得的資料。
   - **清除時必須在排他交易中重新檢查**：從顯示選項到使用者確認之間，其他分頁仍可能提交新的本機異動，或已經修好資料庫。顯示前的檢查只用來決定要不要顯示這個選項。
     - 使用者確認後，以「目前版本 + 1」開啟，在版本變更交易中依序重新檢查。這筆交易是排他的：其他連線都已關閉，已開始的交易都已完成。
       1. **重新執行 `detectLayout`**。結果不再是 `'ambiguous'`（例如其他分頁已修復，或已完成轉換）時，取消清除，不改任何資料，然後從第 1 步重新開啟。
       2. **重新檢查 `outbox` 與 `frozen_outbox`**。任一不是空的，就中止交易，資料庫維持原狀，並提示「其他分頁剛新增了尚未同步的資料，已取消清除」。
     - 兩項檢查都通過才清除。在同一筆交易中執行以下步驟：
       1. 依實際存在的內容處理，每一項都先確認存在才動作，避免 `NotFoundError` 中止交易：
          - `kv.snapshot` 存在時，才把它原樣附加到 `cleared_snapshot_backups`，再刪除 `kv.snapshot`；
          - `records` store 存在時（`db.objectStoreNames.contains('records')`），才刪除它。

          這些都在同一筆交易中完成，中途失敗時全部不生效；
       2. 建立本版本的結構並寫入標記；
       3. 依 §2.1 降版轉換第 2 點的規則調整 `meta`（清除同步游標、保留鎖定欄位）；
       4. 遞增 `snapshot_rev`。
   - 這只會發生在資料庫被外力修改，或程式有錯時。

I1 之前的程式以固定的版本 1 開啟。資料庫版本被 I1 或 I2 往上加之後，那些程式就無法開啟（`VersionError`），所以它們不能當作退回目標（§2.2 已知限制）。

**I1 的降版轉換**（在版本變更交易中，判定結果為 `'records-v2'` 時）：

- 自動降版**只限於已知且相容的結構**，目前只有 `'records-v2'`。I1 知道 `records` 只存伺服器資料的本機副本，可以重新下載。
- 判定為 `'ambiguous'` 或 `'unknown'` 時，I1 與 I2 一樣依第 6 點處理：中止、保留原資料。
  - `'ambiguous'`：兩份資料同時存在，無法判斷哪一份較新。
  - `'unknown'`：無法確認不認得的 store 中的資料都可以重新下載。


1. 刪除 `records` store。它只存伺服器資料的本機副本，可以重新下載。
   - 本機尚未同步的編輯都在 `outbox` 或 `kv` 的 `frozen_outbox`；被拒絕的異動及其內容在 `rejections`。這些都完整保留。
2. `kv` 的其他 key 都保留，包括 `meta`、`conflicts`、`rejections`、`frozen_outbox`、`snapshot_rev`，以及電子發票、洞察略過等雜項 key。`meta` 依下列規則調整：
   - 把 `syncCursor` 與 `lastSyncedAt` 設為 `null`。游標為 `null` 時，下一次同步的 `sinceSeq` 為 `null`，伺服器回傳完整資料。
   - 共用帳本的游標（`sharedCursors`）也是同步游標，一併移除，否則快照清空後共用帳本的資料不會重新下載。`dataEpoch` 保留，用來檢查待送異動是否過期。（I1 實作時補充）
   - 另設 `pendingFullResync = true` 作為保險。現有規則只在 outbox 清空後才依這個旗標整份下載。
   - 鎖定畫面相關欄位（`AUTH_META_FIELDS`）原樣保留。
3. 寫入 `layout = 'snapshot-v1'`。
4. 快照從空的開始，第一次同步後恢復。`outbox` 的待送異動照常送出，伺服器處理後會出現在回傳的資料中。
   - 若同步前就把待送異動套用到畫面上，實作時以現有的 `overlayPendingOutboxOnSnapshot` 處理。
   - 驗收以 §2.3 的測試為準：待送異動在同步完成後可以在畫面上看到。

這個做法沒有「刪除資料庫再重建」的空窗，所以不需要另外備份：

- 轉換要不全部完成，要不完全沒發生；
- 轉換開始前，其他分頁已提交的寫入都已在資料庫中；
- 其他分頁收到 `versionchange` 後，連線已關閉，之後的寫入會失敗，且不會更新記憶體（§2.2）。

離線時快照會是空的，直到連線同步為止。轉換只在退版時發生，可以接受。轉換完成後顯示一次提示：「本機資料已轉換為目前版本，連線後會重新下載」。

兩個方向的轉換都可以重複執行：

- 若 I1 與 I2 的分頁交替開啟（例如退版期間 Service Worker 仍提供舊的快取），資料庫會來回轉換。
- 每次轉換都不遺失資料，代價只有重新下載。

這段開啟流程在 I2 之後仍然保留，以後再改資料結構時沿用：新增一種 `layout` 值與對應的轉換。

### 2.2 其他分頁升級資料庫時提示重新整理

在 `onversionchange` 中區分兩種情況：

| `event.newVersion` | 情況 | 處理 |
|---|---|---|
| `null` | 其他分頁刪除資料庫（登出，H3） | 維持現狀：關閉連線。登出的畫面處理由既有的登出廣播負責 |
| 數字 | 其他分頁正在轉換資料庫（§2.1 的升級或降版） | 關閉連線，並通知 engine 進入「已停用」狀態（`dbClosedByUpgrade`）。畫面顯示不可關閉的橫幅：「本機資料庫已由其他分頁的程式版本轉換，請重新整理此頁」，附「重新整理」按鈕 |

engine 進入「已停用」狀態後：

- 所有序列化方法改丟 `Error('此分頁的程式版本較舊，請重新整理後再操作。')`，不再丟「LocalFinanceDB is not open」。
- 停止同步排程與跨分頁重讀。

不會遺失資料：本機編輯先寫入 IndexedDB 才更新記憶體（`commitAndMaybeSync`），寫入失敗的編輯本來就不會生效。

**已知限制**：版本早於 I1 的舊分頁沒有這段程式。I2 升級時它們只會關閉連線，之後的操作都顯示「LocalFinanceDB is not open」。重新整理後會載入新版，因為舊版程式無法開啟版本號已往上加的資料庫。

### 2.3 I1 驗收

測試中以手動建立的 `records` store 與 `layout = 'records-v2'` 模擬 I2 的資料庫。

- **降版轉換**：資料庫裡有 `records`、outbox、frozen_outbox、rejections 與 meta。用 I1 開啟後：
  - 資料庫版本加 1；
  - `records` store 已刪除，`layout === 'snapshot-v1'`；
  - outbox、frozen_outbox、rejections 與雜項 key 內容相同；
  - `meta` 的鎖定畫面欄位相同，同步游標已清除，且 `pendingFullResync === true`；
  - 快照是空的；
  - 接著對模擬伺服器執行一次同步：請求的 `sinceSeq` 為 `null`，待送異動全部送出，同步後的快照包含伺服器資料與這些異動。
- **轉換失敗**：在版本變更交易中模擬錯誤。資料庫的版本、`layout` 與所有 store 都不變；`open()` 回傳 `UpgradeFailedError`；重試後成功。
- **其他分頁交錯寫入**：連線 B 模擬另一個分頁。
  - B 在 A 開始轉換前已送出一筆新增 outbox 的寫入交易：轉換完成後，這筆異動存在。
  - B 收到 `versionchange` 後才嘗試寫入：寫入失敗，B 的記憶體快照不變。
- **被擋住**：
  - B 不關閉連線：3 秒後顯示關閉其他分頁的提示，資料庫不變。B 關閉後轉換完成，資料完整。
  - A 在 B 關閉前就關閉：資料庫不變。
- **重複轉換**：兩個 I1 連線同時開啟。只有一個執行轉換，另一個在版本變更交易中讀到 `'snapshot-v1'`，不做任何事。
- **交錯轉換造成 `VersionError`**：
  - A 讀到版本 N 後暫停；
  - 其他連線依序完成兩次轉換，資料庫來到 N+2；
  - A 以 N+1 開啟，收到 `VersionError`，重新探查後以 N+3 完成開啟，資料完整；
  - 連續 5 次都收到 `VersionError` 時，回傳 `UpgradeFailedError`。
- **轉換期間的開啟請求**：轉換進行中有第三個連線要求開啟。它會等到轉換完成才開啟，並讀到新的 `layout`。
- **`versionchange` 分流**：
  - `newVersion` 為數字：engine 進入已停用狀態，序列化方法丟出新的錯誤訊息，同步排程停止。
  - `newVersion === null`：行為與現在相同。

---

## 3. I2：逐筆儲存

### 3.1 資料庫結構（`layout = 'records-v2'`）

| Store | 狀態 | 內容 |
|---|---|---|
| `kv` | 保留 | 原有 key，**移除 `snapshot`**；新增 `layout`；新增 `upgrade_orphans`（§3.6，只在有孤立紀錄時存在）；新增 `cleared_snapshot_backups`（§2.1 第 6 點，只在執行過清除時存在） |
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
- 正常情況下，記憶體快照的陣列中，每筆紀錄都有鍵，且鍵不重複：
  - 本機新增的紀錄由 engine 產生 UUID；
  - 伺服器送來的紀錄一定有主鍵；
  - `mergeById` 以鍵合併。
- 執行期間的寫入（§3.4）若遇到缺鍵或重複鍵，代表程式有錯：
  - 測試模式（§5.1）直接丟出錯誤；
  - 正式版在 console 警告一次。缺鍵的紀錄不寫入；重複鍵以陣列中較後面的為準，與 `mergeById` 的規則一致。
- 升級時，舊資料中的缺鍵與重複鍵紀錄另外保留，見 §3.6。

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
- **基準過時時中止**（§1 第 4 點）：
  - **範圍**：所有寫入快照的交易，不只是 `commitLocalMutation`。包括 `acknowledgeOutboxAndSave`、`freezeOutboxAndApplySnapshot`、`quarantineOutboxMutation`、`resolveConflictKeepServerTx`、`resolveConflictKeepLocalTx`、`saveSnapshot`。
  - **做法**：交易一開始讀取 `snapshot_rev`。值不等於 `lastSnapshotRev`，代表其他分頁在這個分頁上次讀取後寫入過，這時中止交易並丟出 `StaleSnapshotError`。`outbox`、`meta`、`kv` 都不會有任何變更。
  - **目前的差異**：目前只有 `commitLocalMutation` 會比對。其他方法不比對，直接覆寫整份快照。
  - **同步狀態清單也納入同一個修訂號**：`kv` 的 `frozen_outbox`、`rejections`、`conflicts` 三個清單，同步寫入時也是以記憶體中的內容整份寫回。
    - 單獨修改它們的方法（`saveFrozenOutbox`、`saveRejections`、`saveConflicts`）目前不推進 `snapshot_rev`，因此擋不住這種情況：A 的同步讀到 `frozen_outbox` 後，B 清除凍結異動，A 再把舊內容寫回。這是現有的競爭條件。
    - 本工作包一併修正：這三個方法也在交易開始時比對 `snapshot_rev`，不一致就中止；寫入時推進 `snapshot_rev`。
    - engine 的呼叫端（`discardFrozenOutbox`、拒絕紀錄的清除與略過等）同樣包進下方的重讀後重算迴圈。
    - 這樣 A 的同步寫入會因為修訂號已被 B 推進而中止，重讀後以「已清除」的 `frozen_outbox` 重算，不會把舊內容寫回。
    - 這些寫入沒有改到 `records`，跨分頁訊息中的寫入紀錄為 `keys: []`，修訂號鏈照常連續（§3.7）。
    - `meta` 不納入：它有自己的鎖定欄位保護規則（`putMetaKeepingAuth`、`patchAuthMeta`），而且同步游標只由同步流程寫入。
  - **為什麼不能照寫、只事後補救**：過時的基準不只會漏掉「其他分頁改了什麼」，也會漏掉「這次回應要求刪除的、本分頁不知道的紀錄」。
    - 例：A 讀取快照後，B 新增 X，並寫入 outbox。A 取到這筆異動送出，伺服器拒絕新增。
    - A 的舊基準與計算結果都沒有 X，差異寫入不會刪除磁碟上的 X，卻會清掉 X 的 outbox。
    - 所以必須在寫入前發現基準過時，以最新狀態重算。
- **engine 的重試**：每個呼叫上述方法的地方，都包在同一個重試迴圈中。
  - **迴圈內容**：在同一個 `runSerialized` 區段內，收到 `StaleSnapshotError` 時先 `reloadStateUnlocked()`，再以重讀後的快照、outbox 與**同一份伺服器回應**重新計算並寫入。最多 3 次。
  - **重算的前提**：
    - 寫入前的計算只依賴「目前狀態＋伺服器回應」；
    - 畫面更新、計時器、廣播等副作用都在寫入成功後才執行。

    實作時要把 `performSync`、`tryReadOnlyPull`、`quarantinePoisonMutations` 與衝突處理中「計算新快照並寫入」的段落整理成可重複執行的函式。
  - **用完 3 次仍失敗**：
    - 本機操作沿用現有訊息：「其他分頁正在同時修改資料，這次變更尚未儲存，請再試一次。」
    - 同步則把這次回應視為「伺服器已處理、但回應沒有套用」，結束這一輪並排程重試。這與現在網路在回應途中中斷的情況相同：
      - outbox 中的異動保留 `sentAt`，下一輪重新送出；
      - 已成功的異動由伺服器的 `sync_idempotency` 判定為已處理；
      - 被拒絕或衝突的異動會再被判斷一次。
  - **重新計算後**：B 新增的 X 已在重讀後的快照中，伺服器拒絕新增時，X 會依現有的拒絕處理從快照移除。差異寫入會刪除磁碟上的 X，outbox 也在同一筆交易中移除。
  - **另一個例子**：B 在修訂 11 寫入 X；A 仍在修訂 10，正要寫入 Y。A 的交易讀到修訂 11，於是中止，重讀後取得 B 的 X 與修訂 11，再重算並寫入 Y（修訂 12）。A 之後依賴 X 的編輯會以新版 X 計算。
- `reapplyFrozenOutboxTx` 的差異基準是**同一筆交易裡讀出的最新快照**（它把這份快照交給 transform），不是 `baseline`。
- 每次寫入記錄一筆寫入紀錄，放進 `writeLog`，供 §3.7 廣播使用：
  - `prevRev` 與 `rev`；
  - 被 put 與被 delete 的 `[f, k]` 清單。

**為什麼用物件參照比較就足夠**：§0.1 已說明，engine 產生新快照時不會修改舊紀錄。但 UI 中有幾處會就地修改物件，例如 `cashSplitUi.ts` 的 `touch(sheet)`、`state.sheets.push()`。若被修改的物件就是快照裡的紀錄，舊的整份寫入會在下一次寫入時順帶存下，逐筆寫入則會漏掉。因此：

- 實作時必須逐一確認這些位置操作的是副本。例如 `normalizeCashSplitState` 是否產生新物件；若不是，改為先複製。
- §5.1 的測試模式會凍結基準中的紀錄（`Object.freeze`），任何就地修改都會在測試中丟出 `TypeError`。

**與現在相比**：

- 因為基準過時時一律不寫入，差異寫入的基準永遠等於磁碟上的內容，結果與「以同樣的記憶體快照整份寫入」完全相同。
- 目前同步寫入不比對修訂號，會把其他分頁在這段期間的變更整份蓋掉。新做法改為重讀後重算，比現在更嚴格。代價是其他分頁頻繁寫入時，同步可能需要重算幾次。

### 3.5 讀取（`getSnapshot`）

- 在一筆唯讀交易中讀取 `kv` 的 `snapshot_rev`，以及 `records.getAll()`。
- 依 `f` 分組；陣列欄位依 §3.3 排序，再套用目前 `getSnapshot` 的預設值與正規化（`settings` 的各陣列欄位預設、預設帳本等）。
- 回傳的物件同時設為 `baseline`。
- 原始快照中不屬於 `FinanceSnapshot` 型別的多餘欄位，目前會被 `...raw` 帶進記憶體。升級後改為保留在 `upgrade_orphans`（§3.6），不再進入記憶體。程式本來就不會讀取這些欄位。
- `reapplyFrozenOutboxTx` 內的讀取改用同一個組裝函式（`assembleSnapshot(rows)`）。

### 3.6 升級（`'snapshot-v1'` → `'records-v2'`）

沿用 §2.1 的開啟流程：I2 讀到的 `layout` 不存在或為 `'snapshot-v1'` 時，以「目前版本 + 1」開啟，在版本變更交易中轉換。

1. 建立 `records` store。
   - 依 §2.1 的判定規則，進入這個轉換時 `records` 一定不存在：
     - 已存在且沒有 `kv.snapshot`，判定為 `'records-v2'`，只補標記；
     - 已存在且有 `kv.snapshot`，判定為 `'ambiguous'`，中止。
   - 若仍遇到 `records` 已存在，視為無法判定，中止交易，**不清空任何資料**。
2. 讀取 `kv` 的 `snapshot`。若存在，依 `SNAPSHOT_LAYOUT` 逐欄位處理，不做正規化（讀取時才正規化）：
   - 單一值欄位：寫入 `{ f, k: '_', v }`。
   - 陣列欄位：依陣列順序逐筆取得鍵。
     - 有鍵且是該鍵最後一次出現：寫入 `records`。
     - 缺鍵，或同一個鍵稍後還會再出現（重複鍵的較早幾筆）：不寫入 `records`，改原樣保留到孤立紀錄（見下）。
   - 不屬於 `SNAPSHOT_LAYOUT` 的多餘欄位：一併原樣保留到孤立紀錄。
3. 若有孤立紀錄，寫入 `kv` 的 `upgrade_orphans`：
   - 格式為 `Array<{ f: string; index: number; reason: 'missing_key' | 'duplicate_key' | 'unknown_field'; v: unknown }>`；
   - `index` 是在原陣列中的位置；
   - 在 console 警告筆數。
4. 刪除 `kv` 的 `snapshot`，寫入 `layout = 'records-v2'`。`snapshot_rev` 保留原值。
5. 新安裝時，在 §2.1 第 1 步建立 `kv`、`outbox`、`records` 三個 store，並寫入 `layout`。

**孤立紀錄的處理**：

- 缺鍵或重複鍵只會出現在損壞的資料中。
  - 缺鍵的紀錄無法編輯、刪除或同步，所有操作都以鍵為準。
  - 重複鍵的較早幾筆代表同一筆伺服器紀錄的舊副本。
  - 因此升級後它們不再出現在畫面上，這是對損壞資料唯一的行為差異。
- 原始內容保留在 `upgrade_orphans`，可以恢復，不會遺失。本工作包不提供畫面，需要時由開發者工具讀取。
- `upgrade_orphans` 不會自動刪除，登出刪除資料庫時一併刪除。
- I1 的降版轉換保留 `kv` 的所有 key（§2.1），所以它也會保留下來。

升級失敗、被其他分頁擋住時的處理同 §2.1 第 4、5 點。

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

沒有寫快照的訊息（`writes` 為空）：

- 只重讀 `kv` 的小型 key 和 `outbox`，但**同一筆交易也讀取 `snapshot_rev`**。
- 讀到的值不等於本分頁的 `lastSnapshotRev` 時，代表之前漏收過寫快照的通知，改為整份重讀。
- 第 2 步原本就會讀取 `snapshot_rev`，所以這條規則對所有通知都成立：**每次跨分頁重讀都要確認磁碟上的修訂號與預期一致，否則整份重讀**。

### 3.8 其他方法

- `clearAll()`：
  - 一併清除 `records`，但**保留 `kv` 的 `layout`**：在同一筆交易中清空 `kv` 後，立即寫回 `layout = SUPPORTED_LAYOUT`。
  - **`snapshot_rev` 照常遞增**，不歸零：在同一筆交易中讀取舊值，清除後寫回「舊值 + 1」。
    - 若歸零，其他分頁可能停在相同的修訂號，用清除前的快照通過寫入檢查。
  - 交易完成後，`baseline` 設為 `null`，`lastSnapshotRev` 設為新值。寫入紀錄的 `keys` 為 `null`，其他分頁收到通知後整份重讀（§3.7）。
  - 保留 `layout`，是為了讓下次開啟時判定結果仍是 `'records-v2'`，不會被誤判成其他結構。
- `getKv` / `setKv` / `deleteKv` 的雜項 key 不變。
- `deleteDatabase()`（登出）不變。

---

## 4. 工作拆分

**PR 1（I1）**

1. `localDb.ts`：
   - `open()` 改為依 `layout` 判斷，轉換在版本變更交易中完成（§2.1）；
   - 降版轉換；
   - `onversionchange` 依 `newVersion` 分流（§2.2）。
2. `syncEngine.ts`：新增「已停用」狀態（`dbClosedByUpgrade`），序列化方法丟出新的錯誤訊息，並停止同步排程與跨分頁重讀。
3. `main.ts`：顯示升級橫幅與降版轉換提示。
4. 測試：§2.3。
5. `package.json`、`web/src/version.ts`：下一個可用版本，`DB_SCHEMA_VERSION` 不變。

**PR 2（I2，I1 已在正式環境後）**

1. 新增 `web/src/sync/snapshotOrder.ts`：集中排序並加上 `id` 決勝，`syncEngine` 全部改用。這一步可以先單獨提交，方便審查行為差異。
2. 新增 `web/src/db/snapshotLayout.ts`（§3.2）。
3. `localDb.ts`：
   - `SUPPORTED_LAYOUT = 'records-v2'` 與升級轉換（§3.6），包括孤立紀錄；
   - `assembleSnapshot` 與 `getSnapshot`（§3.5）；
   - `writeSnapshotDiff`，並用它取代所有 `kv.put(snapshot, 'snapshot')`（§3.4）；
   - `writeLog` 與 `drainWriteLog`；
   - 所有寫入快照的方法在交易開始時比對 `snapshot_rev`，不一致就中止（§3.4）。
4. `syncEngine.ts`：
   - `broadcastDbChanged` 帶上寫入紀錄，接收端改為逐筆重讀（§3.7）；
   - 把同步、隔離、衝突處理中「計算並寫入」的段落整理成可重算的函式，包進重讀後重算的迴圈（§3.4）。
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
  - 建立 I1 格式的資料庫，放入一份含全部欄位與各種排序同值情況的快照，其中沒有缺鍵或重複鍵。升級後：
    - `getSnapshot()` 與原快照（套用 §3.3 排序與正規化後）完全相同；
    - `kv` 已沒有 `snapshot` key，`layout === 'records-v2'`，也沒有 `upgrade_orphans`；
    - `snapshot_rev` 與 outbox 不變。
  - 同上，另外放入一筆缺 id 的流水帳、兩筆同 id 的持股交易，以及一個多餘欄位。升級後：
    - `getSnapshot()` 等於「原快照移除缺 id 的那筆與重複 id 的較早那筆、去掉多餘欄位」後的結果；
    - `upgrade_orphans` 正好包含這三項，`f`、`index`、`reason` 正確，`v` 與原始內容深度相等。
  - 在升級交易中模擬錯誤：資料庫版本、`layout` 與原快照都不變，`open()` 回傳 `UpgradeFailedError`。
  - I2 → I1 → I2 來回轉換：待送異動、rejections、meta 的鎖定欄位都不變。
- **差異寫入**：
  - 準備 5,000 筆流水帳。新增一筆流水帳只 put 1 筆；刪除一筆只 delete 1 筆；轉帳只 put 受影響的紀錄。
  - 以 spy 計算 `records.put` 與 `records.delete` 的次數。
- **交易中止**：§3.4 列出的每個寫入方法，在 `snapshot_rev` 不一致時都會中止並丟出 `StaleSnapshotError`。中止後 `records`、`outbox`、`kv` 完全不變，`baseline` 也不變。
- **過時基準**：用兩個 engine（各自的 `LocalFinanceDB` 實例）模擬兩個分頁。
  - **另一分頁新增後被拒絕**：A 讀取後，B 新增 X 並寫入 outbox。A 取到這筆異動送出，模擬伺服器拒絕新增。結果：
    - A 的第一次寫入中止；
    - 重讀後重算；
    - X 同時從磁碟快照與 outbox 移除，`rejections` 中有這筆。
  - **依賴其他分頁的變更**：B 修改 X 後，A（未重讀）完成一次同步確認，接著發起一筆依賴 X 的本機編輯，例如以 X 的餘額計算轉帳。計算使用 B 的版本。
  - **重試用完**：B 持續寫入，讓 A 連續 3 次讀到不同的修訂號。
    - A 的同步結束這一輪並排程重試，outbox 保留 `sentAt`；
    - 下一輪重新送出，結果與一次成功時相同。
- **跨分頁逐筆重讀**：
  - 修訂號連續時只讀取受影響的鍵（以 spy 確認沒有呼叫 `getAll`），且結果與整份重讀相同；
  - 訊息缺漏（修訂號不連續）、`keys === null`、重讀期間又有寫入：三種情況都會整份重讀。
  - 漏收一次寫快照的通知後，只收到一則 `writes: []` 的通知，例如清除拒絕紀錄：比對到磁碟上的 `snapshot_rev` 不同，於是整份重讀，畫面顯示最新快照。
- **`localStorage` 退回路徑**：訊息內容只有鍵，不含任何紀錄欄位值。
- **同步狀態清單**：
  - A 的同步讀到 `frozen_outbox` 後，B 清除凍結異動，然後 A 寫入。A 的寫入中止並重算；同步完成後，凍結異動仍維持清除。
  - 同樣的情境套用到 `rejections`：B 清除一筆拒絕紀錄後，A 的同步不會把它寫回。
  - 三個清單的單獨寫入方法在 `snapshot_rev` 不一致時中止，成功時推進 `snapshot_rev`。
- **`clearAll()`**：
  - 呼叫後關閉、重新開啟：`layout` 仍是 `'records-v2'`，不會觸發轉換，可以正常讀寫。
  - `snapshot_rev` 為清除前的值 + 1，其他分頁收到 `keys: null` 的通知。
  - 舊分頁：B 停在修訂 r。A 呼叫 `clearAll()`（修訂 r+1）後再新增一筆（修訂 r+2）。B 在收到通知前用舊快照嘗試寫入，因修訂號不符而中止。
- **實際結構判定**（§2.1）：
  - 標記遺失、資料在 `records`：
    - 先以 I2 寫入一份含多筆紀錄的快照，再手動刪除 `kv` 的 `layout`；
    - 重新開啟後判定為 `'records-v2'`，只補回標記，`getSnapshot()` 與刪除標記前完全相同，資料庫版本不變。
  - 同時有 `records` 與 `kv.snapshot`、沒有標記：
    - 判定為 `'ambiguous'`，`open()` 回傳 `UpgradeFailedError`，兩份資料都不變；
    - outbox 不是空的時，不提供清除選項。
  - 標記為 `'records-v2'` 但沒有 `records` store：判定為 `'ambiguous'`，處理同上。
  - I1 遇到 `'ambiguous'` 或 `'unknown'`（另建一個不認得的 store）：`open()` 回傳 `UpgradeFailedError`，所有 store 與 key 都不變，不執行降版。
  - 確認清除時的排他檢查：
    - outbox 與 frozen_outbox 都是空的，畫面顯示清除選項；
    - 確認前，另一個連線新增一筆 outbox 異動並提交；
    - 執行清除時，版本變更交易重新檢查，發現佇列不是空的，於是中止。這筆異動與原有資料都完整保留，畫面顯示已取消清除。
  - 確認清除時佇列仍是空的：清除完成，標記正確，`snapshot_rev` 遞增，下一次同步整份下載。
  - 清除只動快照副本：`'ambiguous'` 且兩個佇列都是空的，但 `kv` 有 `upgrade_orphans` 與雜項 key。清除後 `upgrade_orphans`、雜項 key 與 `meta` 的鎖定欄位都完整保留，只有 `records` 被移除。
  - 缺鍵紀錄只存在於舊快照：`'ambiguous'`、兩個佇列都是空的，`kv.snapshot` 含一筆缺 id 的流水帳與一個多餘欄位，且沒有 `upgrade_orphans`。清除後：
    - `kv.snapshot` 已不存在；
    - `cleared_snapshot_backups` 最後一筆的 `snapshot` 與原本的 `kv.snapshot` 深度相等，缺鍵紀錄與多餘欄位都在其中。
  - 清除交易在搬移後中止（模擬錯誤）：`kv.snapshot`、`records` 與 `cleared_snapshot_backups` 都維持清除前的狀態。
  - 缺少 `records` 的資料庫：標記為 `'records-v2'`，但沒有 `records` store，也沒有 `kv.snapshot`，兩個佇列都是空的。
    - 實際執行清除：交易成功完成，沒有 `NotFoundError`；
    - 沒有新增 `cleared_snapshot_backups`；
    - 重建後有 `records` store，標記為 `'records-v2'`；
    - 關閉後重新開啟，判定為 `'records-v2'`，可以正常讀寫。
  - 同上，但有 `kv.snapshot`：清除完成，`kv.snapshot` 已搬到 `cleared_snapshot_backups`，重新開啟後可正常讀寫。
  - `'unknown'`：兩個佇列都是空的，另有一個不認得的 store 並放入資料。畫面不提供清除選項，不認得的 store 及其資料、以及所有其他 store 都不變。
  - 確認前已被修復：A 顯示清除選項後，B 移除多出的那份資料並補上標記，使結構恢復正常。A 確認清除時，重新判定的結果不再是 `'ambiguous'`，於是取消清除。B 修復後的快照完整保留，A 隨後正常開啟。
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
| 升級或降版失敗、中斷 | 轉換只在版本變更交易中進行，交易是原子的；失敗或中斷時資料庫維持原狀，並提供重試（§1 第 7 點、§2.1） |
| 轉換期間其他分頁寫入 | 版本變更交易開始前，其他連線都已關閉、已開始的交易都已完成；之後的開啟請求會排隊等候（§1 第 7 點） |
| 交錯轉換讓開啟請求收到 `VersionError` | 重新探查版本與 `layout`，最多 5 次（§2.1） |
| 標記遺失或與實際結構不一致 | 依實際的 store 與 key 判定結構；標記遺失但資料完整時只補標記；無法判定或不認得時，I1 與 I2 都中止，不清除任何資料（§2.1） |
| 等待使用者確認清除期間，其他分頁新增待送異動或修復資料庫 | 清除在版本變更交易中執行，並在同一筆交易中重新判定結構、重新檢查兩個佇列，任一不符就取消（§2.1 第 6 點） |
| 清除刪掉本機唯一的副本 | 只有無法判定的情況可以清除，且只刪除可重新下載的 `records`；舊版 `kv.snapshot` 原樣搬到 `cleared_snapshot_backups`；`upgrade_orphans` 與其他 key 保留；不認得的結構不提供清除（§2.1 第 6 點） |
| 清空資料後其他分頁以舊快照通過檢查 | `clearAll()` 遞增修訂號並通知整份重讀（§3.8） |
| 同步把其他分頁已清除的凍結異動、拒絕紀錄寫回 | 三個同步狀態清單的寫入也比對並推進 `snapshot_rev`，過時就重算（§3.4） |
| 基準過時時寫入，漏掉其他分頁的變更或回應要求的刪除 | 所有寫入快照的交易先比對修訂號，不一致就中止，重讀後以最新狀態重算（§3.4） |
| 其他分頁持續寫入，使同步一直重算 | 最多 3 次，之後依現有的「回應未套用」路徑重送（§3.4） |
| 舊資料中有缺鍵或重複鍵的紀錄 | 升級時原樣保留到 `upgrade_orphans`，不遺失（§3.6） |
| I2 有問題必須退版 | 退回 I1：I1 在版本變更交易中把資料庫轉回整份快照的結構，保留待送異動並重新下載（§2.1） |
| 執行 I1 之前版本的舊分頁在升級後無法操作 | 已知限制，資料不會遺失（§2.2）；重新整理即可 |
| 跨分頁訊息遺失 | 修訂號鏈檢查失敗，或重讀時磁碟上的修訂號與預期不同，就整份重讀（§3.7） |

---

## 7. 已決定事項

以下 5 項已依建議定案：

1. **儲存結構**：使用單一 `records` store，不按 entity 分 store（§0.3）。
2. **樂觀鎖**：保留整份 `snapshot_rev`，不改為逐筆樂觀鎖（§0.3）。
3. **降版處理**：採用 §2.1 的轉換，保留待送異動並重新下載。不採用「直接阻擋並要求更新」，因為退版時已經沒有更新的版本可用。轉換方式依審查意見改為在版本變更交易中原地進行，不刪除資料庫。
4. **舊 `snapshot` key**：升級時在同一筆升級交易中刪除（§3.6）。保留的副本不會再更新，舊程式也讀不到，只會佔空間。
5. **排序**：同值時加上 `id` 決勝（§3.3）。這是唯一的可見差異，只影響完全同時建立的紀錄。

---

## 8. 版本與文件更新清單

- `package.json`、`web/src/version.ts`：I1 和 I2 各取實作時的下一個可用版本；`DB_SCHEMA_VERSION` 不變。
- `web/src/version.ts` 的更新紀錄：各加一行說明。
- `docs/SDD.md` 的本機儲存段落：改為描述 `records` store、差異寫入與跨分頁逐筆重讀。
- `docs/reviews/2026-11-26_design_proposals.md` 第四節 4.3：註明已由本文件細化。4.1 註明已由 `worker/entityRegistry.ts` 的 `SYNC_ENTITY_METAS` 與 `ROW_ENTITY_HANDLERS` 完成（v1.16.0 起）。
