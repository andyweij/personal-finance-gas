# SDD：本機資料加密（Pkg L）

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **來源**：[`reviews/2026-11-26_design_proposals.md`](./reviews/2026-11-26_design_proposals.md) 第二節「本機資料加密（IndexedDB）」，該文件建議的先後順序第 3 項。本文件把它細化成可以實作的規格，並修正原提案中幾個與現況不符的地方（見 §0.3）。
> **前置文件**：
> - [SDD_pin_device_verifier.md](./SDD_pin_device_verifier.md)（Pkg H，已實作）：PIN 線上驗證端點與限速。
> - [SDD_indexeddb_record_store.md](./SDD_indexeddb_record_store.md)（Pkg I）：逐筆儲存與 `layout` 開啟流程。**Pkg L 必須等 I2 發布到正式環境後才能開始**（§8）。
> **工作包代號**：Pkg L，分三階段：
> - **L1**：加密格式的讀寫、解鎖與轉換能力，**不提供開啟入口**（先發布，作為 L2 的安全退回目標）。
> - **L2**：設定中開放「加密本機資料」，金鑰來源為主密碼與 Face ID／Passkey（WebAuthn PRF）。
> - **L3**：以 PIN 解鎖加密資料（伺服器協助），需要 migration `0042`。
>
> 版本號都取實作時的下一個可用版本。**L1 必須先發布到正式環境，L2 才能發布**（理由見 §8.1）。
>
> **狀態**：已審核（PR 105），待實作。§11 的 6 項已依建議定案。本文件只描述規格與拆分方式，不含程式碼變更。

---

## 0. 背景與目標

### 0.1 現況

- 所有財務資料以明文存在 IndexedDB（`web/src/db/localDb.ts`）。I2 之後的結構是 `kv`、`outbox`、`records` 三個 store。
- 鎖定畫面（PIN、Face ID）只是介面層的遮罩：
  - `main.ts` 開機時先 `engine.init()` 讀入整份快照並繪製畫面，再視情況蓋上鎖定畫面。
  - 鎖定期間記憶體裡仍有完整快照，同步也照常進行。
- `SDD_pin_device_verifier.md` §0.5 已明確寫出「PIN 鎖不加密本機資料」，設定畫面也有對應說明。
- 部分財務內容也會寫進 `localStorage`：`ui/aiHealthCard.ts` 把 AI 健康檢查的報告（`finance-ai-health:v1:*`）快取在 `localStorage`。

### 0.2 威脅模型

| 情境 | 現在 | 本工作包之後（已開啟加密） |
| --- | --- | --- |
| 裝置遺失或被取走，對方能讀取瀏覽器設定檔或磁碟（未解鎖的手機、已登入但鎖定中的電腦） | 直接讀出全部明文 | 只拿得到密文。要解密，必須取得主密碼、對應的 Passkey，或是「PIN＋伺服器」 |
| 備份、同步或複製瀏覽器設定檔（例如電腦備份檔外流） | 明文 | 密文 |
| 惡意擴充功能、XSS 在**解鎖中**的頁面執行 | 可讀取 | **仍可讀取**（記憶體中有明文與金鑰）。不在本工作包的保護範圍 |
| 解鎖中的頁面被他人操作 | 可讀取 | 仍可讀取，由既有的閒置自動上鎖處理 |
| 伺服器或 D1 外洩 | 不影響本機 | 不影響本機。L3 的 PIN 解鎖另需本機資料（§2.4） |

**目標是保護「靜態」的本機資料**，也就是裝置鎖定或 App 未開啟時，存在磁碟上的內容。

### 0.3 與原提案不同的地方

| 原提案 | 本文件 | 理由 |
| --- | --- | --- |
| Migration：首次啟動新版時，解鎖後把明文讀出、加密寫回 | **由使用者在設定中主動開啟**，每台裝置各自決定；轉換在一筆一般的讀寫交易中完成（§6） | 加密必須有解鎖方式才有意義，沒有設定任何鎖的使用者無法自動加密。WebCrypto 是非同步的，不能在版本變更交易（`onupgradeneeded`）中執行，否則交易會自動提交（§1 第 2 點） |
| 金鑰來源：PRF、PIN＋伺服器、主密碼 | 同樣三種，但**主密碼一律必備**，作為所有裝置的復原方式；PIN 分到 L3 | 主密碼是使用者一定知道的秘密，也是唯一不依賴特定硬體或伺服器的方式。PIN 需要伺服器新表與 Worker secret，獨立成一階段降低風險 |
| PIN＋伺服器協助：伺服器以 `HMAC(裝置秘密, PIN)` 回應 | **伺服器先驗證 PIN（既有端點與限速），通過才釋出裝置秘密**；金鑰由「裝置秘密＋本機 PBKDF2(PIN)」共同導出（§2.4） | 原做法伺服器無法分辨 PIN 對錯，只能限制「總呼叫次數」，正常解鎖也會被算進去。改成先驗證，錯誤次數才由既有的 `pin:${user.id}` 限速器計算 |
| 解鎖後 DEK 只存在記憶體，背景超過 N 秒時清除 | 同上，並且**上鎖時一併清除記憶體中的明文快照、暫停同步** | 只清金鑰、留著明文快照，記憶體中仍有完整資料，保護有限。代價是每次解鎖都要重新解密（§5.3） |
| （未提及）I2 之前的版本開啟加密資料庫 | 新增 `layout` 值 `'records-v2-enc'`，並修訂 Pkg I §2.1：**不認得的標記值一律判定為 `'unknown'`**（§3.1） | 若沿用 `'records-v2'`，不認得加密格式的舊版會把密文當成紀錄讀取 |

### 0.4 目標

- 開啟加密後，IndexedDB 中所有財務資料都是密文，包括快照紀錄、待送佇列、衝突與拒絕清單，以及雜項 key。
- 解鎖方式：
  - 主密碼：一律可用，離線也可以；
  - Face ID／Passkey（PRF）：離線可用；
  - PIN（L3）：需要連線，受伺服器限速。
- 加密與否是**每台裝置**的設定，不影響其他裝置與伺服器。
- 開啟、關閉加密都不遺失資料，包括尚未同步的待送異動。轉換中斷時，資料庫維持原狀。
- 金鑰全部遺失時，可以清除本機資料後重新下載。這會遺失未同步的待送異動，執行前必須清楚警告並取得確認。
- 發布 L2 後若必須退回，退回到 L1 時，已加密的裝置仍可解鎖使用。

### 0.5 非目標

- 不做端對端加密。伺服器與 D1 仍保存明文（設計提案第三節，不在本工作包）。
- 不保護解鎖中的頁面（XSS、惡意擴充功能），理由見 §0.2。
- 不加密 Service Worker 的快取：
  - App 外殼與靜態檔不含個人資料；
  - 分享進來的圖片暫存（`finance-share-inbox`）是短暫的收件匣，處理後即刪除，維持現狀。
- 不改同步協定。L3 只新增一張伺服器資料表與兩個端點，L1、L2 不改伺服器。
- 不加密 `kv` 的 `meta`（§3.3 列出理由與其中的資料）。
- 不提供「只加密部分資料」的選項。

---

## 1. 硬性架構準則

1. **開啟加密的裝置一定有鎖**：
   - 開啟加密前，必須已設定主密碼以外至少一種日常解鎖方式（Face ID 或 PIN），或是接受「每次都輸入主密碼」。
   - 開啟加密期間，`isAnyLockEnabled` 一律為真；關閉全部鎖之前，必須先關閉加密。
2. **加解密一律在 IndexedDB 交易之外完成**：
   - IndexedDB 交易在等待非 IndexedDB 的 Promise（例如 `crypto.subtle`）時會自動提交。
   - 寫入流程固定為：先計算差異並加密 → 開啟交易 → 比對修訂號、`layout` 與 `crypto.dekId` → 寫入。
   - 讀取流程固定為：在交易中讀出密文 → 交易結束後解密。
3. **每筆寫入交易都比對 `layout` 與資料金鑰識別碼**：
   - 除了 Pkg I 的 `snapshot_rev` 比對之外，寫入交易也要讀取 `kv` 的 `layout`，並與本分頁認知的值比較。
   - 加密資料庫的寫入交易另外讀取 `crypto.dekId`，與這次加密使用的 `cipher.dekId` 比較。
     - 其他分頁可能先關閉、再重新開啟加密：`layout` 回到 `'records-v2-enc'`，但 DEK 已經換了一把。只比對 `layout` 會讓本分頁以舊 DEK 寫入，產生新 DEK 解不開的密文。
   - 任一不一致就中止並丟出 `LayoutChangedError`，由 engine 重讀；`dekId` 不同時，本分頁捨棄 DEK 並要求重新解鎖（§4.4）。
   - 讀取交易同樣讀取 `layout` 與 `crypto.dekId`。不一致時不解密，比照上述處理，避免以舊 DEK 解密失敗後把正常資料誤移到 `decrypt_failures`（§4.3）。
   - 這條規則涵蓋**所有**寫入財務資料的交易，包括 `outbox` 的原地更新（標記 `sentAt`、`attempts`）、`setKv`、`updateKv`、`deleteKv`。它們目前不比對 `snapshot_rev`，若不比對 `layout`，其他分頁開啟加密後，這個分頁仍可能寫入明文。
   - `meta` 的寫入例外：`meta` 在兩種模式下都是明文（§3.3），由既有的 `putMetaKeepingAuth`／`patchAuthMeta` 保護。
4. **金鑰不落地、不跨分頁**：
   - 資料金鑰（DEK）解開後，以 `extractable: false` 匯入，只存在該分頁的記憶體。
   - 不寫入 `localStorage`、`sessionStorage`、IndexedDB 明文欄位，也不經 `BroadcastChannel` 傳給其他分頁。
   - 每個分頁各自解鎖。
5. **明文白名單**：`kv` 只有 `meta`、`layout`、`snapshot_rev`、`crypto`（§2.1）、`frozen_outbox_count`（§3.3）五個 key 以明文保存，其餘 key 一律加密，包括日後新增的 key。白名單以常數集中定義，並以測試檢查（§9）。
6. **密文綁定位置**：每段密文的附加資料（AES-GCM AAD）包含它所在的位置（store、欄位、鍵）。把密文搬到別的位置時，解密會失敗，避免被調換。
7. **不讓使用者被鎖在外面**：主密碼包裝一律存在。其他方式全部失效時，至少能用主密碼解鎖；連主密碼包裝也失效時（例如在其他裝置改了密碼、又忘了舊密碼），提供「清除本機資料並重新下載」（§5.5）。
8. **雙介面**：設定與鎖定畫面是共用元件，經典版與簡潔版行為相同，兩種介面的 e2e 都要涵蓋。

---

## 2. 金鑰設計

### 2.1 資料金鑰與加密標頭

- 每台裝置、每個帳號開啟加密時，產生一把隨機的 DEK（AES-256-GCM）。
- DEK 以一或多把「金鑰加密金鑰」（KEK）分別包裝，包裝結果存在 `kv` 的 `crypto`，以明文保存：

```ts
interface LocalCryptoHeader {
  v: 1;
  dekId: string;          // 隨機 UUID，用於 AAD 與辨識同一把 DEK
  headerRev: number;      // 每次修改包裝清單 +1，跨分頁修改時用來比對（§2.6）
  createdAt: number;
  wraps: DekWrap[];
}

type DekWrap =
  | { kind: 'password'; salt: string; iterations: number; iv: string; wrapped: string; updatedAt: number }
  | { kind: 'prf'; credentialId: string; prfSalt: string; iv: string; wrapped: string; updatedAt: number }
  | { kind: 'pin'; deviceKeyId: string; salt: string; iterations: number; iv: string; wrapped: string; updatedAt: number }; // L3
```

- 二進位欄位以 base64url 字串保存。
- 包裝方式：以 KEK 對 DEK 的原始 32 位元組做 AES-256-GCM 加密。AAD 為 `pf-dek|v1|${userId}|${dekId}|${kind}`。
- **不認得的 `kind` 一律略過**，不報錯、不刪除。L3 加入的 `pin` 包裝，在退回 L1／L2 時會被略過，但仍保留。
- DEK 的原始位元組只在兩種情況短暫出現：
  - 解鎖時：解開包裝 → 匯入為 `extractable: false` 的 `CryptoKey` → 立即捨棄原始位元組；
  - 新增或更新包裝時（§2.6）。

### 2.2 主密碼（必備）

- `KEK = PBKDF2-SHA256(NFC(主密碼), salt 16 位元組, 600,000 次)`，匯出為 AES-256-GCM 金鑰。
- 600,000 次在舊手機上約需 0.5～1 秒。與 H1 的本機 PIN 驗證值相同，畫面顯示「解密中」。
- **以主密碼解鎖不需要連線**：解開包裝成功就代表密碼正確。
- 開啟加密時，主密碼包裝是必要的第一個包裝（§6.1）。

**主密碼變更**：

| 情境 | 處理 |
| --- | --- |
| 在這台裝置變更密碼 | 變更表單本來就要求輸入目前的密碼。伺服器確認變更後，以舊密碼解開包裝、以新密碼重新包裝，寫入 `crypto`（§2.6）。重新包裝失敗不影響伺服器上的變更，只在設定中顯示「此裝置的加密仍使用舊密碼」，並提供「更新」按鈕 |
| 在其他裝置變更，或由管理員重置碼重設 | 這台裝置的包裝仍是舊密碼，處理見下方說明 |

在其他裝置變更或由管理員重設時：

- 鎖定畫面輸入新密碼時，本機解開包裝會失敗。若在線上，改呼叫既有的登入 API 確認新密碼：
  - **伺服器接受**：顯示「此裝置的加密使用的是先前的主密碼。請改用 Face ID／PIN 解鎖一次，或輸入先前的密碼」。這次以其他方式解鎖成功時，順便以剛確認過的新密碼重新包裝。新密碼只在這次解鎖流程中保留在記憶體。
  - **伺服器不接受**：照一般的密碼錯誤處理。
- 若沒有其他解鎖方式、也想不起舊密碼，走 §5.5 的清除流程。

**錯誤次數**：沿用 `securityUi.ts` 現有的密碼錯誤退避。本機解開包裝的窮舉無法由 UI 限制，安全性取決於密碼強度。設定說明中寫明「主密碼越長，加密越安全」。

### 2.3 Face ID／Passkey（WebAuthn PRF）

- 使用 WebAuthn 的 `prf` 擴充：同一個憑證以同一個 salt 計算，永遠得到同一組 32 位元組，而且只有通過生物辨識才拿得到。
- 開啟（或新增這個包裝）時：
  1. 產生隨機 `prfSalt`（32 位元組）。
  2. 以 `meta.passkeys` 中已綁定的憑證呼叫 `navigator.credentials.get`，`userVerification: 'required'`，`extensions: { prf: { eval: { first: prfSalt } } }`。
  3. 回應中有 `getClientExtensionResults().prf.results.first` 時：
     - `KEK = HKDF-SHA256(prf 輸出, salt 空, info = "pf-local-dek-v1|${userId}|${credentialId}")`；
     - 用它包裝 DEK，寫入 `{ kind: 'prf', credentialId, prfSalt, ... }`。
  4. 回應中沒有 PRF 結果：這個憑證或瀏覽器不支援 PRF。顯示「這台裝置的 Face ID／Passkey 不支援加密解鎖，請改用主密碼或 PIN」，不新增包裝。
- 解鎖時：以有 `prf` 包裝的憑證呼叫 `navigator.credentials.get`，用 `evalByCredential` 為每個憑證帶入各自的 `prfSalt`；依回應的 `credentialId` 找到對應包裝並解開。
  - 解開成功就代表通過生物辨識，不需要另外驗證簽章。
  - 未開啟加密的裝置，Face ID 解鎖仍走現有的 `verifyOfflineWebAuthnAssertion`，不變。
- **新綁定的 Passkey**：`authClient.ts` 的 `startRegistration` 在選項中加上 `extensions: { prf: {} }`，提高之後可用 PRF 的機率。
- **已綁定的 Passkey**：部分平台要在建立憑證時就啟用 PRF。已綁定的憑證若回應沒有 PRF 結果，提示「重新綁定 Face ID 後即可使用」。
- **相容性不確定**：各平台對 PRF 的支援仍在變動，必須在實機確認後才能寫進使用說明，見 §9.4 的實機測試清單。
- 解除綁定某個 Passkey 時，一併移除對應的 `prf` 包裝（§2.6）。

### 2.4 PIN（L3，伺服器協助）

**為什麼不能只用 PIN**：4～6 位數字約 111 萬種組合。任何只靠 PIN 就能在本機導出的金鑰，取得裝置的人都能離線窮舉，約一分鐘等級（`SDD_pin_device_verifier.md` §0.3）。所以 PIN 包裝必須搭配一份「只在 PIN 正確時，伺服器才釋出」的裝置秘密。

**金鑰導出**：

```
pinPart = PBKDF2-SHA256(PIN, salt, 600,000 次)
KEK     = HKDF-SHA256(ikm = deviceSecret ‖ pinPart, salt 空, info = "pf-local-dek-v1|pin|${userId}|${deviceKeyId}")
```

- 只拿到裝置的人：沒有 `deviceSecret`，要取得就必須經過伺服器驗證 PIN，受既有 `pin:${user.id}` 限速（5 次／15 分鐘）。
- 只拿到伺服器資料的人：沒有本機的包裝與 salt。
- 兩者都拿到：可以離線窮舉 PIN。這與「伺服器本來就保存明文資料」的現況相比，沒有增加風險。

**流程**：

- **設定**（需連線，且這台裝置已解鎖）：
  1. 使用者輸入目前的 PIN。
  2. 呼叫 `POST /api/auth/device-key`，伺服器驗證 PIN 後產生 32 位元組的 `deviceSecret`，回傳 `{ deviceKeyId, deviceSecret }`。
  3. 本機以 DEK 原始位元組（§2.6）與導出的 KEK 建立 `pin` 包裝。
- **解鎖**（需連線）：
  1. 呼叫既有的 `POST /api/auth/pin/verify`，請求多帶 `deviceKeyId`。
  2. PIN 正確且這把裝置秘密存在時，回應多帶 `deviceSecret`。
  3. 本機導出 KEK、解開包裝。`deviceSecret` 用完即丟，不保存。
- **離線**：無法以 PIN 解開加密資料，鎖定畫面改提示使用 Face ID 或主密碼。
  - 開啟加密的裝置，H1 的「離線 PIN 解鎖」對解密沒有作用。這時離線 PIN 只能驗證身分，拿不到 DEK。為避免混淆，**開啟加密後隱藏「離線 PIN 解鎖」選項**，並刪除本機的 `pinLocal` 驗證值。
- **PIN 變更**（`pinRev` 改變）：
  - 本機 `pin` 包裝是以舊 PIN 導出的，解開會失敗。
  - 鎖定畫面提示「PIN 已變更，請用主密碼或 Face ID 解鎖一次以更新」。
  - 解鎖後再要求輸入新 PIN，重新走一次設定流程，並刪除舊的裝置秘密。
- **撤銷**：
  - 關閉加密、移除 PIN 包裝或登出時，呼叫 `DELETE /api/auth/device-key/:id`。失敗時不阻擋，伺服器上留下的秘密單獨無用。
  - 安全設定中提供「撤銷所有裝置的 PIN 解密」。

### 2.5 解鎖順序與失敗處理

鎖定畫面依序提供：

1. Face ID（有 `prf` 包裝時）；
2. PIN（有 `pin` 包裝且在線上時）；
3. 主密碼。

每種方式失敗時，畫面保留其他方式。全部失敗時，依 §5.5 處理。

### 2.6 修改包裝清單

- 修改包裝都需要 DEK 的原始位元組。記憶體中的 DEK 不可匯出（§1 第 4 點），所以**一律先以既有的包裝重新驗證一次**，取得原始位元組，修改完成後立即捨棄。
  - 例如新增 Face ID 時，先要求輸入主密碼。
- 「修改包裝」包括：
  - 新增 Face ID 或 PIN；
  - 移除某種方式；
  - 主密碼變更後重新包裝。
- `crypto` 只能透過專用的交易方法修改，比照 `patchAuthMeta`：
  - 在同一筆讀寫交易中重新讀取 `crypto`；
  - 比對 `dekId` 與 `headerRev`，不一致就中止，重讀後重算；
  - 寫入時 `headerRev + 1`。
  - 這樣舊分頁不會把其他分頁剛新增的包裝蓋掉。
- 主密碼包裝不能移除，只能更新。

---

## 3. 儲存格式

### 3.1 `layout` 標記

| 值 | 意義 |
| --- | --- |
| `'records-v2'` | 逐筆儲存，明文（Pkg I2） |
| `'records-v2-enc'` | 逐筆儲存，加密（本文件） |

- 兩者的 object store 結構相同（`kv`、`outbox`、`records`），差別只在值的格式。
- L1 起的版本宣告**同時支援**兩個值，以 `SUPPORTED_LAYOUTS` 集合取代 Pkg I 的單一 `SUPPORTED_LAYOUT`。
  - 開啟時判定為其中任一個，就直接完成開啟，不轉換。
  - 明文與加密之間的轉換不在 `onupgradeneeded` 中進行，改由 §6 的一般交易處理。
- **修訂 Pkg I §2.1**（I1 尚未實作，本 PR 一併修改該文件）：
  - 標記存在、但值不在本版本認得的清單中時，判定為 `'unknown'`。
  - 依 Pkg I §2.1 第 6 點處理：不轉換、不提供清除，只提供「重試」並提示更新。
  - 這樣 I1／I2 遇到加密資料庫時，只會停在錯誤畫面，不會把密文當成紀錄讀取，也不會刪除任何資料。
- **`crypto` 標頭優先於結構推斷**：加密與明文使用相同的 store，只看 store 無法區分。`layout` 標記遺失時，Pkg I 的推斷規則會把加密資料庫判定為明文的 `'records-v2'`。所以：
  - **修訂 Pkg I §2.1**（同上，本 PR 一併修改）：`kv` 有 `crypto` key 時，不認得加密格式的版本（I1、I2）一律判定為 `'unknown'`，**優先於判定表的其他列**，不論標記是否存在、值是什麼。不讀取、不轉換、不提供清除。
  - L1 起的 `detectLayout`：

    | 標記 | `crypto` | 判定 |
    | --- | --- | --- |
    | `'records-v2-enc'` | 存在 | `'records-v2-enc'` |
    | `'records-v2-enc'` | 不存在 | `'ambiguous'`：資料是密文，卻沒有包裝可以解開 |
    | 不存在，且 store 結構符合 `records` | 存在 | `'records-v2-enc'`，只補回標記（比照 Pkg I 補標記的做法） |
    | `'records-v2'` | 存在 | `'unknown'`：標記與標頭互相矛盾，無法確定哪些值是密文 |
    | `'records-v2'` 或不存在 | 不存在 | 依 Pkg I 原規則 |

  - **只要 `layout` 或 `crypto` 任一顯示資料庫使用加密格式，就停用 Pkg I §2.1 第 6 點的「清除快取並重新下載」**，也就是 `layout === 'records-v2-enc'` 或 `kv` 有 `crypto` 時，不論判定結果是 `'unknown'` 還是 `'ambiguous'`。
    - 理由：那個清除只刪除 `records`，會留下加密的 `outbox` 與 `kv`。例如 `layout` 為 `'records-v2-enc'` 但 `crypto` 遺失時判定為 `'ambiguous'`，若沿用部分清除，會留下再也無法解密的待送異動與雜項資料，也讓資料庫停在半加密的狀態。
    - 畫面只提供「重試」，以及 §5.5 的完整清除流程：登入確認、顯示未同步異動的警告並要求確認、`deleteDatabase()`。
    - `crypto` 遺失時無法解密任何內容，§5.5 的筆數仍可取得：`outbox` 用 `count()`，凍結異動讀明文的 `frozen_outbox_count`；兩者都無法確定時，依 §5.5 顯示「可能有尚未同步的變更」。

### 3.2 加密值的格式

```ts
interface EncBlob {
  e: 1;               // 格式版本
  iv: Uint8Array;     // 12 位元組，每次加密隨機產生
  ct: ArrayBuffer;    // AES-256-GCM 密文（含 16 位元組驗證標籤）
}
```

內容先以 `JSON.stringify` 序列化，再以 UTF-8 編碼後加密。目前資料都能被 JSON 表示，所以讀回後與 structured clone 的結果相同。實作時以 §9 的往返測試確認。

| 位置 | 加密前 | 加密後 | AAD |
| --- | --- | --- | --- |
| `records` | `{ f, k, v }` | `{ f, k, v: EncBlob }` | `r|${dekId}|${f}|${k}` |
| `outbox` | `{ mutationId, clientTimestamp, ...其餘 }` | `{ mutationId, clientTimestamp, enc: EncBlob }` | `o|${dekId}|${mutationId}` |
| `kv` 白名單以外的 key | 任意值 | `EncBlob` | `k|${dekId}|${key}` |

- `records` 的 `f`、`k` 保留明文：
  - `f` 是欄位名稱；
  - `k` 是隨機 UUID 或年月（Pkg I §3.1）。
- `outbox` 保留 `mutationId` 與 `clientTimestamp`：
  - 前者是 keyPath，後者有索引（`localDb.ts` 建立的 `clientTimestamp` 索引），都不含財務內容。
  - 其餘欄位（`entity`、`op`、`payload`、`baseVersion`、`sentAt` 等）全部加密。
- 會洩漏的資訊：
  - 每種資料的筆數；
  - 待送異動的數量與時間；
  - 密文長度，可約略看出內容長短。

  這些都在可接受範圍，寫進 §10。

### 3.3 不加密的 `kv` key

| key | 理由 |
| --- | --- |
| `layout` | 開啟資料庫時，要在解鎖前判定結構 |
| `snapshot_rev` | 寫入交易要在交易中比對（§1 第 2 點），無法等待解密 |
| `crypto` | 解鎖前要讀取包裝 |
| `meta` | 解鎖前就需要：鎖定畫面欄位（`AUTH_META_FIELDS`）、同步游標，以及 `putMetaKeepingAuth`／`patchAuthMeta` 的交易內合併 |
| `frozen_outbox_count` | `frozen_outbox` 是單一加密值，未解鎖時無法得知筆數。§5.5 清除前要警告可能遺失的異動，所以另存筆數（數字），與 `frozen_outbox` 在**同一筆交易**中寫入。只洩漏筆數，與 `outbox` 的筆數同等級（§3.2） |

`meta` 中的資料：

- 同步游標、時間戳；
- PIN 狀態；
- Passkey 的公開金鑰；
- 共同帳本的中繼資料（`sharedLedgers`，含帳本名稱）。

除了共同帳本名稱，都不是財務內容。共同帳本名稱的外洩列入 §10，**本工作包不搬移**：搬移需要拆分 `meta` 的交易合併邏輯，風險較高。

### 3.4 `localStorage`

資料庫為加密模式時（**L1 起**，不只 L2）：

- `finance-ai-health:v1:*`（AI 健康檢查報告）改存到加密的 `kv`（`ai_health_cache`），不寫入 `localStorage`。
- 每次解鎖成功後，以及開啟加密的轉換完成後，刪除 `localStorage` 中所有 `finance-ai-health:v1:` 前綴的項目。
- 這項處理必須放在 L1：已加密的裝置退回 L1 後仍可正常使用，包括產生 AI 健康報告。若放在 L2，退回 L1 時報告會再以明文寫進 `localStorage`。
- 明文資料庫維持現狀（存在 `localStorage`）。
- 實作時另外逐一檢查 `localStorage.setItem` 的所有呼叫處。
  - 目前確認只存設定、介面偏好與 id，例如 `finance_active_ledger_id`、圖表偏好、閒置分鐘數、計算機按鈕位置。
  - 若發現其他含財務內容的項目，比照處理。
  - §9 以測試列出允許的 key 前綴，新增 key 時強制檢查。

---

## 4. 讀寫流程（`LocalFinanceDB`）

### 4.1 加密層

- 新增 `web/src/db/localCrypto.ts`：
  - `encryptValue(dek, aad, value)`；
  - `decryptValue(dek, aad, blob)`；
  - 包裝與解包（§2）。
- `LocalFinanceDB` 新增 `cipher: { dek: CryptoKey; dekId: string } | null`。
  - 明文資料庫為 `null`。
  - 加密資料庫在解鎖前也是 `null`：這時所有讀寫財務資料的方法都丟出 `LockedError`。
  - `meta`、`layout`、`snapshot_rev`、`crypto` 的讀寫不受影響。

### 4.2 寫入

以 Pkg I §3.4 的 `writeSnapshotDiff` 為基礎，拆成兩段：

1. **交易外**：
   - 計算差異：要 put 的 `[f, k, v]` 與要 delete 的 `[f, k]`；
   - 將 put 的值、要寫入的 outbox 異動、要寫入的 `kv` 值全部加密，得到準備好的寫入清單。
2. **交易內**：
   - 讀取 `snapshot_rev`、`layout` 與 `crypto.dekId`，比對失敗就中止（§1 第 3 點）；
   - 依清單寫入。

說明：

- 差異的基準與比對規則和 Pkg I 相同。加密只多了交易外的準備步驟。
- 準備期間其他分頁若寫入，交易內的修訂號比對會中止這次寫入，由 engine 重讀後重算（Pkg I §3.4 的重試迴圈）。
- `reapplyFrozenOutboxTx` 在交易中讀取最新快照，再交給 transform 計算。加密資料庫無法在交易中解密，所以改為：
  1. 交易外讀取並解密；
  2. 計算並加密；
  3. 交易內比對修訂號後寫入，失敗就重試。

  實作時一併整理成與其他寫入相同的模式。
- `setKv`、`updateKv`、`deleteKv`：
  - 加密資料庫的 `setKv` 先加密，再在交易中比對 `layout` 後寫入。
  - `updateKv` 原本在交易中讀取後修改，改為：交易外讀取並解密 → 修改 → 加密 → 交易內以 `snapshot_rev` 與 `layout` 比對後寫入，失敗就重試。
  - 雜項 key 的寫入目前不推進 `snapshot_rev`。`updateKv` 的比對另以該 key 的密文是否與讀取時相同（`iv` 相同即可）判斷，不相同就重試。

### 4.3 讀取

- `getSnapshot`：
  1. 在唯讀交易中讀取 `snapshot_rev` 與 `records.getAll()`；
  2. 交易結束後逐筆解密：以 `Promise.all` 批次執行，每批 500 筆；
  3. 交給 Pkg I §3.5 的 `assembleSnapshot`。
- 任何一筆解密失敗（AAD 不符或資料損毀）：
  - 不丟棄，原樣移到 `kv` 的 `decrypt_failures`（本身也加密），格式比照 `upgrade_orphans`，並在 console 警告筆數；
  - 快照照常組裝，只少了這幾筆。
  - 這只會在資料損毀或程式有錯時發生。
- 跨分頁逐筆重讀（Pkg I §3.7）：讀出受影響的 `[f, k]` 後，同樣在交易外解密。

### 4.4 跨分頁

- 跨分頁訊息本來就只帶鍵、不帶內容（Pkg I §1 第 5 點），格式不變。
- 未解鎖的分頁收到變更通知時，不重讀，只標記「解鎖後整份重讀」。
- 其他分頁把資料庫轉換為加密或明文時（§6），會推進 `snapshot_rev` 並更新 `layout`。本分頁下一次寫入或重讀時會發現 `layout` 改變：
  - **變成加密、本分頁沒有 DEK**：清除記憶體快照，開啟鎖定畫面，顯示「此裝置已開啟本機資料加密，請重新解鎖」。
  - **變成明文、本分頁有 DEK**：捨棄 DEK，整份重讀。
  - **仍是加密，但 `crypto.dekId` 與本分頁的 DEK 不同**（其他分頁關閉後又重新開啟加密）：捨棄 DEK，清除記憶體快照，開啟鎖定畫面要求重新解鎖。
- 轉換完成後，主動發出一則 `{ type: 'layout_changed' }` 跨分頁訊息，讓其他分頁立即處理，不必等到下一次寫入。

---

## 5. 解鎖、上鎖與開機流程

### 5.1 開機（`main.ts` 的 `bootstrap`）

| 步驟 | 明文資料庫（不變） | 加密資料庫 |
| --- | --- | --- |
| `engine.init()` | 讀取 `meta` 與整份快照，繪製畫面 | 只讀取 `meta` 與 `crypto`，快照為空，**不繪製財務畫面** |
| 鎖定畫面 | 視鎖定設定與冷啟動寬限開啟 | **一律開啟**，不套用 v2.56.1 的冷啟動寬限（App 重新啟動後，記憶體中已沒有 DEK） |
| 背景同步 | 照常 | 解鎖前不同步（§5.4） |
| 邀請碼、重置碼網址 | 照常 | 照常。這兩個畫面不讀取財務資料 |
| 快速記帳（`?action=`、分享） | 有鎖時等待解鎖後處理 | 同左 |

### 5.2 解鎖

1. 依 §2.5 取得 DEK。
2. `engine.unlock(dek)`：
   - 設定 `LocalFinanceDB.cipher`；
   - 整份讀取並解密快照、`outbox` 與 `kv` 的同步狀態清單；
   - 繪製畫面；
   - 恢復同步排程。
3. 解密期間，鎖定畫面顯示「解密中」。

### 5.3 上鎖

觸發條件與現在相同：手動上鎖、閒置、背景超過寬限時間。加密資料庫上鎖時：

1. 等待進行中的序列化工作（`runSerialized`）完成，再停止同步排程。
2. 清除記憶體中的快照、outbox 與同步狀態清單，以空快照 `emitSnapshot()`，讓 UI 不再持有財務資料。
3. 捨棄 DEK：`cipher = null`。
4. 開啟鎖定畫面。

說明：

- 正在編輯的表單內容會遺失。這與現在上鎖會關閉表單（`closeModal()`）的行為一致。
- 解鎖後要重新解密。依 §9.3 的效能目標，5,000 筆紀錄在中階手機上應在 1 秒內完成。
  - 若實測超過，改為「上鎖時保留 DEK 一段時間」等選項，需要另外修訂本文件（§11 第 1 點已定案為清除）。

### 5.4 同步

- 加密資料庫未解鎖時：
  - 不發起同步；
  - `online`、`visibilitychange` 等事件也不觸發同步。
- 伺服器的推播（帳單提醒、除息提醒等）由伺服器依 D1 資料產生，不受影響。

### 5.5 金鑰全部失效

鎖定畫面的「無法解鎖？」連結，說明以下兩種處理方式。

1. **重新登入後清除本機資料並重新下載**：
   - 需要連線，並以主密碼登入成功，以確認是本人。
   - 清除前讀取未同步異動的**筆數**，不需解密：
     - `outbox` 以 `count()` 取得；
     - `frozen_outbox` 讀取 `frozen_outbox_count`（§3.3）。
   - 兩者合計不是 0 時，顯示「這台裝置有 N 筆尚未同步的變更，清除後將永久遺失」，必須勾選確認。
   - **無法確定筆數時**（`frozen_outbox_count` 不存在或不是非負整數，但 `kv` 有 `frozen_outbox`），不顯示數字，改為顯示「這台裝置可能有尚未同步的變更，清除後將永久遺失」，**同樣必須勾選確認**。
   - 筆數只用來提示，不作為能否清除的條件。
   - 清除方式與登出相同：`deleteDatabase()`。之後以明文模式重新下載，使用者可以再開啟加密。
2. **稍後再試**：例如找回舊密碼，或在其他裝置重新綁定。

不提供「略過解密、只看雲端資料」的模式。

---

## 6. 開啟與關閉加密

### 6.1 開啟（L2）

入口：安全設定 → 「加密本機資料」。

1. **前置檢查**：
   - 需要已登入；
   - 需要已設定主密碼以外的日常解鎖方式（Face ID 或 PIN），或勾選「每次解鎖都輸入主密碼」。
2. **說明畫面**：
   - 加密保護什麼、不保護什麼（§0.2）；
   - 每次解鎖都要重新解密；
   - 離線時只能用 Face ID 或主密碼；
   - 忘記密碼的後果（§5.5）。
3. 使用者輸入主密碼。
   - 在線上時，先以登入 API 確認密碼正確，避免把打錯的密碼用來包裝。
   - 離線時不允許開啟加密。
4. 產生 DEK，建立主密碼包裝。若使用者選擇 Face ID，接著建立 `prf` 包裝（§2.3）。
5. **轉換（交易外）**：
   - 讀取並記下目前的 `snapshot_rev`；
   - 讀取 `records`、`outbox` 與白名單以外的 `kv` key 全部內容；
   - 在記憶體中全部加密。
6. **轉換（單一讀寫交易，涵蓋 `kv`、`outbox`、`records`）**：
   1. 比對 `snapshot_rev` 與 `layout`。不一致代表其他分頁寫入過，中止後從第 5 步重來，最多 3 次。
   2. 比對 `outbox` 與雜項 `kv` key 的**完整內容**與第 5 步讀到的相同。這兩類寫入不一定推進 `snapshot_rev`，不同就中止重來。
      - `outbox`：鍵集合相同，而且每筆的完整內容都相同（JSON 比對）。只比鍵不夠：同步會原地更新同一筆異動的 `sentAt`、`attempts`，鍵與 `snapshot_rev` 都不變。若只比鍵，轉換會以第 5 步的舊內容覆寫，遺失「已送出」的狀態，導致重送或錯誤的重試次數。
      - 雜項 `kv`：key 清單相同，而且每個值都相同（JSON 比對）。
   3. 以密文覆寫所有 `records`、`outbox` 與 `kv` 值。
   4. 寫入 `crypto` 標頭、`layout = 'records-v2-enc'`、`frozen_outbox_count`，`snapshot_rev + 1`。
7. 交易成功後：
   - 設定 `cipher`；
   - 發出 `layout_changed`；
   - 處理 §3.4 的 `localStorage` 項目；
   - 刪除 `meta.pinLocal`（§2.4）。
8. 交易失敗或重試用完：資料庫維持明文原狀，顯示「開啟失敗，資料未受影響，請關閉其他分頁後再試」。

**原子性**：第 6 步是單一交易，要不全部變成密文，要不完全不變，不會留下一半明文、一半密文的資料庫。

**舊資料殘留**：

- IndexedDB 覆寫後，舊的明文可能仍殘留在瀏覽器資料檔的未回收空間中，直到瀏覽器整理資料庫。
- 應用程式無法控制這點，寫進設定說明：「已存在的舊資料可能要一段時間後才會從磁碟上完全消失；若裝置已外流，請改用清除資料」。

### 6.2 關閉

入口：安全設定 → 「加密本機資料」→ 關閉。

1. 以任一包裝重新驗證（§2.6）。
2. 流程與開啟相反：
   - 交易外解密全部內容；
   - 單一交易中比對後，以明文覆寫。比對方式同 §6.1 第 6 步，但比較的是密文：每筆 `outbox` 與雜項 `kv` 的 `iv` 都與讀取時相同（每次加密都產生新的 `iv`，所以內容有任何更新時 `iv` 必定不同）；
   - 刪除 `crypto`，寫入 `layout = 'records-v2'`，`snapshot_rev + 1`。
3. 若有 `pin` 包裝，呼叫撤銷端點（§2.4）。
4. 發出 `layout_changed`。

### 6.3 登出

- 維持現狀：`deleteDatabase()` 刪除整個資料庫，包含 `crypto` 標頭。
- L3 另外以最佳努力（best-effort）呼叫裝置秘密的撤銷端點，失敗不影響登出。

---

## 7. 伺服器（僅 L3）

### 7.1 Migration `0042_device_unlock_keys.sql`

```sql
CREATE TABLE IF NOT EXISTS device_unlock_keys (
  user_id      TEXT NOT NULL,
  key_id       TEXT NOT NULL,
  secret_enc   TEXT NOT NULL,   -- AES-GCM 密文（Worker secret DEVICE_KEY_ENCRYPTION_KEY），AAD 綁定 user_id 與 key_id
  created_at   TEXT NOT NULL,
  last_used_at TEXT,
  PRIMARY KEY (user_id, key_id)
);
```

- 新表、向後相容。退回舊版 Worker 時不會讀取這張表。
- `DB_SCHEMA_VERSION` 改為 `'0042'`（若實作時已被其他工作包使用，取下一個號碼）。
- 每個帳號最多 10 筆。超過時，新增請求回傳錯誤，請使用者先撤銷。

### 7.2 Worker secret

- `DEVICE_KEY_ENCRYPTION_KEY`：比照 `AI_KEY_ENCRYPTION_KEY` 的格式與載入方式（`worker/ai.ts`）。
- **未設定時**：
  - 兩個新端點回傳 `503 { code: 'DEVICE_KEY_UNAVAILABLE' }`；
  - `/api/auth/status` 回傳 `deviceKeyAvailable: false`，前端隱藏 PIN 解密選項。
- `wrangler.toml.example` 與部署文件加上說明。
- `.dev.vars` 範例不放實際值。

### 7.3 端點

| 端點 | 說明 | D1 查詢 |
| --- | --- | --- |
| `POST /api/auth/device-key` `{ pin }` | 與 `/api/auth/pin/verify` 共用 PIN 驗證與 `pin:${user.id}` 限速。成功時產生秘密、加密後寫入，回傳 `{ deviceKeyId, deviceSecret }` | `requireAuth`＋限速 1＋計數 1＋寫入 1＋清除限速 1 |
| `POST /api/auth/pin/verify` `{ pin, deviceKeyId? }` | 既有端點。PIN 正確且帶有 `deviceKeyId` 時，多讀一筆並回傳 `deviceSecret`，更新 `last_used_at`。找不到時回傳 `deviceKeyMissing: true`，不影響原本的驗證結果 | 既有＋1（讀取與更新以 `batch()` 合併） |
| `DELETE /api/auth/device-key/:id` | 刪除自己的一筆。`:id` 為 `all` 時刪除自己的全部 | `requireAuth`＋1 |

- 所有查詢都以 session 的 `user_id` 為條件（多租戶隔離）。
- 管理員重置碼清除 PIN 時，一併刪除該使用者的全部 `device_unlock_keys`。
- 回應與錯誤訊息都不得包含其他使用者的資料，也不得包含 `secret_enc`。
- `deviceSecret` 只在上述兩個成功回應中出現。以測試確認其他端點與管理員 API 都不會回傳。

---

## 8. 工作拆分

### 8.1 為什麼要先發布 L1

- L2 發布後，使用者開始把資料庫轉成 `'records-v2-enc'`。
- 若 L2 有問題，以 `npm run rollback` 退回時：
  - **退回目標是 I2**：依 §3.1 的修訂，加密資料庫會被判定為 `'unknown'`。使用者無法開啟，必須等重新發布新版，資料不會遺失。
  - **退回目標是 L1**：L1 能解鎖與讀寫加密資料庫，也能關閉加密，使用者完全不受影響。
- 所以 L1 必須先在正式環境穩定一段時間，再發布 L2。這與 Pkg I 的 I1／I2 相同。
- L1 不提供開啟入口。測試以 `LocalFinanceDB` 的測試專用方法直接建立加密資料庫。

### 8.2 PR 拆分

**PR 1（L1，I2 已在正式環境後）**

1. `web/src/db/localCrypto.ts`：加解密、包裝與解包、主密碼與 PRF 的 KEK 導出。
2. `localDb.ts`：
   - `SUPPORTED_LAYOUTS`；
   - `cipher` 與 `LockedError`；
   - 寫入改為「交易外準備、交易內比對」（§4.2），所有寫入交易比對 `layout`（§1 第 3 點）；
   - 讀取與解密（§4.3），包括 `decrypt_failures`；
   - `crypto` 的專用交易方法（§2.6）；
   - 開啟與關閉加密的轉換方法（§6.1 第 5～6 步、§6.2）。
3. `syncEngine.ts`：
   - `unlock(dek)` 與 `lock()`；
   - 未解鎖時暫停同步與跨分頁重讀；
   - 處理 `LayoutChangedError` 與 `layout_changed` 訊息（§4.4）。
4. `main.ts`、`securityUi.ts`：
   - 加密資料庫的開機流程（§5.1）；
   - 以主密碼、Face ID（PRF）解密的鎖定畫面；
   - 「無法解鎖？」流程（§5.5）；
   - **關閉加密**的入口：讓退回到 L1 的使用者可以關閉。只在資料庫已加密時顯示。
5. `aiHealthCard.ts`：加密模式改存加密 `kv`，解鎖後清除 `localStorage` 舊項目（§3.4）；`localStorage` 允許前綴清單的測試（§9.2）。
6. 同時修改 `docs/SDD_indexeddb_record_store.md` 的實作（若 I1／I2 已發布）：
   - `detectLayout` 遇到不認得的標記值，或 `kv` 有 `crypto` key 時，判定為 `'unknown'`（§3.1）；
   - 若本 SDD 審核時 I1 仍未實作，直接在 I1 實作。
7. 測試：§9.1、§9.2。
8. 版本：下一個可用版本，不需要資料庫遷移。

**PR 2（L2，L1 已在正式環境後）**

1. 安全設定：「加密本機資料」開啟流程（§6.1）。
2. `authClient.ts`：註冊 Passkey 時加上 `prf` 擴充（§2.3）。
3. 新增、移除 Face ID 包裝；主密碼變更時重新包裝（§2.2、§2.6）。
4. 設定畫面的說明文字更新：
   - 原本寫「PIN 鎖不加密本機資料」，改為依是否開啟加密分別說明；
   - 使用說明（`helpGuideUi.ts`）新增一節。
5. 測試：§9.2、§9.3、e2e。
6. 版本：下一個可用版本，不需要資料庫遷移。

**PR 3（L3）**

1. `migrations/0042_device_unlock_keys.sql`、`DB_SCHEMA_VERSION`、`docs/DATABASE_SCHEMA.md`。
2. `worker/`：§7 的端點與 secret 載入；管理員重置碼一併刪除。
3. 前端：PIN 包裝的設定、解鎖、PIN 變更後的更新、撤銷（§2.4）；開啟加密時隱藏離線 PIN 解鎖。
4. 測試：§9.2 的 PIN 部分、Worker API 測試。
5. 版本：下一個可用版本，**需要資料庫遷移 `0042`**，並需設定 Worker secret `DEVICE_KEY_ENCRYPTION_KEY`（未設定時 PIN 解密選項自動隱藏）。

### 8.3 兩個介面版本

- 安全設定與鎖定畫面是共用元件，沒有新增功能入口，**不需要修改 `featureEntries.ts`**。
- e2e 仍要在經典版與簡潔版各跑一次 §9.5 的流程。

---

## 9. 測試

### 9.1 加密層單元測試（`tests/local-crypto.test.ts`，新檔）

- **加解密往返**：
  - 每種 `FinanceSnapshot` 欄位各一筆，內容涵蓋中文、emoji、`null`、空陣列、極大與極小數字；
  - 加密後解密，結果與原值深度相等。
- **AAD 綁定**：
  - 把 `records` 中 A 的密文搬到 B 的位置後，解密失敗；
  - `outbox`、`kv` 同樣測試。
- **包裝**：
  - 主密碼包裝以正確密碼解開，錯誤密碼失敗；
  - 不認得的 `kind` 被略過，不影響其他包裝；
  - 竄改 `wrapped` 任一位元組後解開失敗。
- **DEK 不可匯出**：解鎖後的 `CryptoKey` 呼叫 `exportKey` 會失敗。

### 9.2 資料庫與 engine（`tests/local-db-encryption.test.ts`，新檔）

沿用 `fake-indexeddb` 與真實的 `LocalFinanceDB`、`SyncEngine`。

**開啟加密**

- 準備一份含全部欄位的明文資料庫，加上 outbox、frozen_outbox、rejections、conflicts、雜項 key（電子發票紀錄、洞察略過）。開啟加密後：
  - `layout === 'records-v2-enc'`，`crypto` 存在，`snapshot_rev` 加 1；
  - 直接以原始 IndexedDB API 讀取：`records` 的 `v`、`outbox` 的內容、白名單以外的 `kv` 值都是 `EncBlob`，**整個資料庫序列化後搜尋不到任何一筆紀錄的品名、金額字串**；
  - 解鎖後 `getSnapshot()`、outbox、各清單與轉換前深度相等。
- **轉換期間其他連線寫入**：
  - 在第 5 步之後、第 6 步之前，另一個連線新增一筆 outbox 或修改一個雜項 key；
  - 轉換中止並重來，最後的資料包含這筆變更，而且是密文。
- **轉換期間同一筆異動被標為已送出**：
  - 在第 5 步之後、第 6 步之前，另一個連線原地更新同一筆 outbox 的 `sentAt` 與 `attempts`（鍵與 `snapshot_rev` 都不變）；
  - 轉換中止並重來；最後解密出的這筆異動，`sentAt` 與 `attempts` 是更新後的值。
  - 關閉加密時做同樣的測試。
- **轉換交易中模擬錯誤**：資料庫維持明文原狀，`layout`、`snapshot_rev`、所有內容都不變。
- **`frozen_outbox_count`**：開啟加密後，以及每次凍結、重送、捨棄凍結異動後，數值都等於 `frozen_outbox` 解密後的長度。

**關閉加密**

- 解密後所有內容與加密前深度相等，`crypto` 已刪除，`layout === 'records-v2'`。

**寫入與讀取**

- 加密資料庫上：
  - 新增、修改、刪除流水帳，同步確認，凍結與重送 outbox；
  - 結果與明文資料庫執行相同操作時完全相同（同一組測試以兩種模式各跑一次）。
- 沿用 Pkg I §5.1 的一致性檢查模式：每筆寫入後重新讀取並解密，與記憶體快照比較。

**比對與鎖定**

- **`layout` 比對**：
  - 分頁 B 仍認為是明文時，A 開啟加密；
  - B 接著呼叫 `setKv`、`updateKv`、`commitLocalMutation`，三者都中止並丟出 `LayoutChangedError`；
  - 資料庫中沒有任何新的明文值。
- **未解鎖**：讀寫財務資料的方法丟出 `LockedError`；`meta` 的讀寫正常。
- **上鎖**：
  - 上鎖後 engine 的快照為空，同步排程已停止，`cipher === null`；
  - 上鎖前進行中的同步完成後才停止。

**資料金鑰更換**

- A 已解鎖；B 關閉加密後再重新開啟（新的 `dekId`）。
- A 接著呼叫 `commitLocalMutation`、`setKv`、outbox 標記已送出：三者都中止，資料庫中沒有以舊 DEK 加密的新值。
- A 的下一次讀取不解密、不寫入 `decrypt_failures`，而是捨棄 DEK 並顯示鎖定畫面；以新 DEK 解鎖後資料完整。

**標記遺失**（§3.1）

- 加密資料庫刪除 `layout` 標記後：
  - 以 I1／I2 開啟：判定為 `'unknown'`，`open()` 回傳 `UpgradeFailedError`；不讀取 `records`、不轉換、不提供清除；所有 store 與 key 都不變。
  - 以 L1 開啟：判定為 `'records-v2-enc'`，只補回標記，解鎖後資料完整。
- 標記為 `'records-v2'` 但有 `crypto`：I 與 L 版本都判定為 `'unknown'`，不提供 Pkg I 的「清除快取」，所有內容不變。
- 保留 `layout = 'records-v2-enc'`、只刪除 `crypto`（「兩個佇列都有資料」與「兩個佇列都是空的」兩種情況各測一次）：
  - 以 L1 開啟：判定為 `'ambiguous'`，`open()` 回傳 `UpgradeFailedError`；
  - 畫面**不出現**只清快照的「清除快取並重新下載」，只有「重試」與 §5.5 的完整清除；
  - 所有 store 與 key 都不變；
  - 執行 §5.5 的完整清除時，先顯示未同步異動的警告並要求確認，確認後整個資料庫刪除。
- 以 I1／I2 開啟同一個資料庫：判定為 `'unknown'`（不認得的標記值），同樣不出現清除選項。

**解密失敗**

- 竄改一筆 `records` 的密文，解鎖後快照少這一筆，`decrypt_failures` 中有原始密文，其他資料正常。

**跨分頁**

- A 開啟加密後，B 收到 `layout_changed`，清除快照並顯示鎖定畫面；
- B 解鎖後資料完整。

**包裝清單**

- 兩個分頁同時新增包裝：後寫入的一方因 `headerRev` 不符而重讀，最後兩個包裝都在。

**主密碼變更**

- 在本機變更：以新密碼可以解開、舊密碼不行；
- 模擬其他裝置變更：新密碼解開失敗，並出現正確提示；以 PRF 解鎖後，新密碼可以解開。

**PIN（L3）**

- 正確 PIN 取得 `deviceSecret` 並解開；
- 錯誤 PIN 不回傳秘密，計入限速；
- 第 6 次在 15 分鐘內被擋；
- PIN 變更後解開失敗，並出現更新提示；
- 撤銷後回傳 `deviceKeyMissing`。

**清除流程**（§5.5）

- outbox 有 3 筆、`frozen_outbox_count` 為 2 時，畫面顯示 5 筆並要求勾選；
- 刪除 `frozen_outbox_count` 但保留 `frozen_outbox`：畫面顯示「可能有尚未同步的變更」，仍要求勾選；
- 確認後資料庫已刪除，重新下載後為明文。

**`localStorage`**（L1）

- 以測試方法建立加密資料庫並解鎖：`localStorage` 原有的 `finance-ai-health:v1:` 項目已刪除。
- 模擬「已加密的裝置退回 L1」：產生一次 AI 健康報告後，`localStorage` 中沒有該前綴的項目，報告存在加密的 `kv`；重新整理並解鎖後可以讀到快取的報告，重新產生也正常。
- 所有 `localStorage` key 都在允許的前綴清單中。

**`kv` 白名單**：列舉 `kv` 的所有 key，白名單以外的值都是 `EncBlob`。

### 9.3 效能

- 以 5,000 筆流水帳、500 筆持股交易的資料：
  - 解鎖解密的時間記錄在測試輸出中，作為迴歸參考，不設為失敗條件，因為 CI 機器的速度不穩定；
  - 記一筆帳的寫入時間與明文模式相比，增加不超過 20 ms（同一台機器）。
- 實機（中階 Android、iPhone）實測解鎖時間，結果寫在 L2 的 PR 說明中。目標 1 秒內。

### 9.4 實機測試清單（L2、L3 PR 必附）

| 平台 | Face ID／指紋（PRF） | 主密碼 | PIN（L3） |
| --- | --- | --- | --- |
| iPhone（Safari、已加入主畫面的 PWA） | 開啟、解鎖、離線解鎖 | 開啟、解鎖、離線解鎖 | 線上解鎖、離線時的提示 |
| Android（Chrome、PWA） | 同上 | 同上 | 同上 |
| 桌機 Chrome | 同上（若有平台驗證器） | 同上 | 同上 |

PRF 不支援的平台：確認會出現正確提示，且可以只用主密碼開啟加密。

### 9.5 e2e（`tests/e2e/ui-variants.e2e.mjs`，兩種介面）

1. 開啟加密：只用主密碼。
2. 重新整理後出現鎖定畫面，畫面上沒有任何財務數字。
3. 輸入主密碼解鎖後資料完整，新增一筆流水帳。
4. 再次重新整理並解鎖，這筆仍在。
5. 關閉加密後重新整理，不需解密就能看到資料（依鎖定設定）。

PRF 無法在無頭瀏覽器中測試，以單元測試模擬 `navigator.credentials.get` 的回應。

---

## 10. 風險與因應

| 風險 | 因應 |
| --- | --- |
| 金鑰全部遺失（忘記密碼、Passkey 被刪除） | 主密碼包裝必備；提供清除後重新下載，事先顯示未同步筆數並要求確認（§5.5） |
| 加密在交易中執行，導致交易自動提交、只寫入一半 | 加解密一律在交易外（§1 第 2 點）；轉換為單一交易（§6.1） |
| 其他分頁在開啟加密後寫入明文 | 所有寫入交易比對 `layout`（§1 第 3 點）；轉換後廣播 `layout_changed`（§4.4） |
| 其他分頁重新開啟加密後，本分頁以舊 DEK 寫入 | 寫入與讀取交易一併比對 `crypto.dekId`（§1 第 3 點） |
| `layout` 標記遺失，加密資料庫被當成明文 | `crypto` 標頭優先於結構推斷；不認得加密的版本判定為 `'unknown'`（§3.1） |
| 加密標頭遺失或標記矛盾時，只清快照留下無法解密的資料 | `layout` 或 `crypto` 任一顯示加密時，停用 Pkg I 的部分清除，只提供重試與 §5.5 的完整清除（§3.1） |
| 轉換覆寫同步剛更新的 outbox 狀態 | 轉換交易比對 outbox 每筆的完整內容（§6.1 第 6 步） |
| 未解鎖時無法得知凍結異動筆數 | 另存明文的 `frozen_outbox_count`；無法確定時仍警告並要求確認（§5.5） |
| 退版到不認得加密格式的版本 | 先發布 L1（§8.1）；修訂 Pkg I，不認得的標記值判定為 `'unknown'`，不讀取也不清除（§3.1） |
| 舊分頁覆寫包裝清單 | `crypto` 只能透過專用交易方法修改，比對 `headerRev`（§2.6） |
| PIN 被離線窮舉 | PIN 包裝需要伺服器釋出的裝置秘密，取得秘密受伺服器限速（§2.4）；開啟加密後隱藏離線 PIN 解鎖 |
| PRF 支援度不一 | 主密碼必備；開啟時實際測試 PRF，不支援就提示（§2.3）；實機測試清單（§9.4） |
| 每次解鎖都要解密，速度變慢 | 批次解密；效能目標與實機測量（§9.3）；若實測太慢，依 §11 第 2 點調整 |
| 解密失敗導致資料消失 | 解密失敗的紀錄原樣保存在 `decrypt_failures`，不刪除（§4.3） |
| 覆寫後舊明文殘留在磁碟 | 瀏覽器行為，無法控制；在設定說明中寫明（§6.1） |
| 中繼資料外洩：筆數、時間、密文長度、共同帳本名稱 | 已知限制，寫進設定說明（§3.2、§3.3） |
| 表單編輯中被自動上鎖，內容遺失 | 與現在上鎖會關閉表單的行為相同（§5.3） |
| `localStorage` 新增含財務內容的 key | 允許前綴清單＋測試（§3.4、§9.2）；AI 報告快取在 L1 就改存加密 `kv`，退回 L1 也不會寫回明文 |

---

## 11. 已決定事項

以下 6 項已在 PR 105 審核時依建議定案：

1. **上鎖時是否清除記憶體中的明文快照**（§5.3）。
   - 決定：清除，同時捨棄 DEK。
   - 未採用的替代方案：只捨棄 DEK、保留快照。解鎖較快，但鎖定中的記憶體仍有完整明文。
2. **背景短暫切換是否保留 DEK**。
   - 現在背景超過 30 秒（或閒置設定）才上鎖，這段期間 DEK 仍在記憶體中。
   - 決定：維持現狀，與上鎖條件一致，不另訂規則。
3. **PIN 解密是否提供「離線、只靠 PIN」的選項**（§2.4）。
   - 決定：不提供。只靠 PIN 的本機包裝約一分鐘就能被窮舉，會讓加密形同虛設。離線時改用 Face ID 或主密碼。
4. **伺服器保存裝置秘密時，是否以新的 Worker secret 加密**（§7.2）。
   - 決定：加密。可以防止只有 D1 備份外流的情況，代價是部署時多設定一個 secret。
5. **開啟加密是否要求線上確認主密碼**（§6.1 第 3 步）。
   - 決定：要求。避免使用者打錯密碼後，以錯誤的密碼包裝 DEK。
6. **`meta` 中的共同帳本名稱是否要加密**（§3.3）。
   - 決定：本工作包不處理，列為已知限制。

---

## 12. 版本與文件更新清單

- `package.json`、`web/src/version.ts`：
  - L1、L2、L3 各取實作時的下一個可用版本；
  - L3 的 `DB_SCHEMA_VERSION` 改為 `'0042'`（或當時的下一個號碼）；
  - `VERSION_HIGHLIGHTS` 各加一行，註明是否需要資料庫遷移；L3 另外註明需要設定 Worker secret。
- `docs/DATABASE_SCHEMA.md`：L3 新增 `device_unlock_keys`；標頭版本同步更新。
- `docs/SDD.md` 的本機儲存段落：補上加密模式。
- `docs/SDD_pin_device_verifier.md` §0.5：註明「本機資料加密已由 `SDD_local_encryption.md` 處理」。
- `docs/reviews/2026-11-26_design_proposals.md` 第二節：註明已由本文件細化。
- `docs/SDD_indexeddb_record_store.md` §2.1：補上「不認得的標記值判定為 `'unknown'`」（本 PR 一併修改）。
- `wrangler.toml.example`：L3 補上 `DEVICE_KEY_ENCRYPTION_KEY` 的說明（只寫名稱與用途，不放值）。
