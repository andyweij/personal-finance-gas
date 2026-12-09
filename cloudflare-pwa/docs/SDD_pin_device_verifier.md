# SDD：PIN 改由伺服器驗證，離線解鎖改用每台裝置的驗證資料（`v2.56.0`）

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **來源**：[`reviews/2026-11-26_design_proposals.md`](./reviews/2026-11-26_design_proposals.md) 第一節「B5」，該文件建議的先後順序第 1 項。本文件把它細化成可以實作的規格，並修正原提案中幾個與現況不符的地方（見 §0.3）。
> **前置文件**：[SDD_insights_tax_insurance_month_close.md](./SDD_insights_tax_insurance_month_close.md)（`v2.52.0`～`v2.55.0`）。本工作包與它**沒有相依**：不新增 migration、不改同步協定，可以排在 Pkg E～G 之前或之後實作；版本號依實際順序調整即可。
> **工作包代號**：Pkg H
>
> **狀態**：草案，待審核。本文件只描述規格與拆分方式，不含程式碼變更。

---

## 0. 背景與目標

### 0.1 現況

| 位置 | 目前做法 |
| :--- | :--- |
| `worker/auth.ts` `configureUserPin` | PIN 以 PBKDF2-SHA256（`PBKDF2_ITERATIONS = 100_000`）＋每次設定時隨機產生的 `pin_salt` 雜湊後存在 `users.pin_hash`；回應直接帶回 `pinSalt`、`pinHash` |
| `worker/index.ts` `GET /api/auth/status`（約 340 行） | 已登入時回傳 `pinEnabled`、`pinSalt`、`pinHash` |
| `web/src/db/localDb.ts` `LocalMeta` | `pinSalt`、`pinHash` 存在 IndexedDB 的 meta（屬於 `AUTH_META_FIELDS`，跨分頁以 `patchAuthMeta` 合併） |
| `web/src/auth/authClient.ts` `verifyOfflinePin` | 解鎖時在本機用同一組參數重算並比對 |
| `web/src/ui/securityUi.ts` `triggerPinKey` | 輸入到第 4、5、6 位時各自動比對一次（不知道 PIN 長度）；錯誤次數記在 `localStorage`，5 次後指數退避，最長 15 分鐘 |
| `web/src/ui/securityUi.ts` `isAnyLockEnabled`、`openLockScreen` | 以 `pinEnabled && pinHash` 判斷「有沒有 PIN 鎖」 |
| `worker/index.ts` `POST /api/auth/pin` | 變更 / 關閉 PIN 時驗證目前 PIN，限速鍵 `pin:${user.id}`（5 次 / 15 分鐘） |

### 0.2 問題

1. **任何持有登入 cookie 的人都能從遠端拿到 PIN 雜湊**：只要呼叫一次 `/api/auth/status`，不需要碰到裝置本身（例如共用電腦上殘留的 session、XSS 外洩的 cookie）。
2. **雜湊可以被快速離線窮舉**：PIN 只有 4～6 位數字（約 111 萬種）。以 100k 次 PBKDF2 計算，一張消費級顯示卡大約數秒到十幾秒就能窮舉完；伺服器的限速完全派不上用場。
3. **一份雜湊、所有裝置共用**：任何一台裝置的 IndexedDB 外洩，等於所有裝置與伺服器上的 PIN 一起外洩。
4. UI 層的錯誤次數限制（`localStorage`）無法阻止上述的離線窮舉。

### 0.3 與原提案不同的地方

| 原提案 | 本文件 | 理由 |
| :--- | :--- | :--- |
| `users` 表新增 `pin_kdf_version`，舊雜湊在下次驗證時升級 | **不做，不需要 migration** | Cloudflare Workers 的 WebCrypto PBKDF2 迭代次數上限是 100,000（這也是 `PBKDF2_ITERATIONS` 停在 100k 的原因），伺服器端無法再提高。伺服器雜湊不再外流後，它只剩「擁有 D1 存取權的人」看得到，這個風險屬於設計提案第三節，不在本階段處理 |
| 本機驗證值以 600k 次 PBKDF2 可抵擋「GPU 約數小時到數天」 | **修正為「約一分鐘等級」** | 111 萬 × 600k 次約 6.7×10¹¹ 次 HMAC-SHA256，高階顯示卡每秒可做約 10¹⁰ 次，約一到兩分鐘。4～6 位數字的熵太低，**任何存在本機、可以離線比對的驗證值都擋不住有心人**；本階段的價值是「不再遠端外流」與「外洩範圍限縮到單一裝置」，真正的靜態資料保護要等本機加密（設計提案第二節） |
| 每使用者＋每裝置限速 | **每使用者限速**（與 `/api/auth/pin` 共用同一個鍵） | 目前沒有裝置識別碼（`auth_sessions` 只有 `token_hash`）；若各自計數，攻擊者交替呼叫兩個端點就能把次數加倍 |

另外新增一個原提案沒有的選項：**每台裝置可以關閉「離線 PIN 解鎖」**（§3.5）。關閉後這台裝置不存任何可比對的 PIN 驗證值，PIN 只能線上驗證（受伺服器限速），離線時改用 Face ID。想要真正擋住離線窮舉的使用者可以選這個。

### 0.4 目標

| 目標 | 做法 |
| :--- | :--- |
| 伺服器不再下發任何可用來比對 PIN 的資料 | `/api/auth/status`、`POST /api/auth/pin` 的回應移除 `pinSalt`、`pinHash`，改回傳不可逆的 `pinId` |
| 線上驗證受伺服器限速 | 新增 `POST /api/auth/pin/verify`，與 `/api/auth/pin` 共用 `pin:${user.id}` 限速（5 次 / 15 分鐘） |
| 離線仍可用 PIN 解鎖 | 每台裝置自己產生驗證值（裝置隨機鹽＋600k 次 PBKDF2），只存在這台裝置，與伺服器雜湊、其他裝置都不同 |
| 本機錯誤次數有上限 | 連續錯 10 次就刪除本機驗證值，之後必須線上驗證或用 Face ID |
| 升級不鎖死使用者 | 舊版快取的雜湊可在本機「用最後一次」換成新的驗證值，然後立即刪除 |

### 0.5 非目標

- **不加密 IndexedDB 裡的財務資料**。PIN 鎖仍然是「介面層」的保護：能打開瀏覽器開發者工具的人，本來就能直接讀取 IndexedDB 的明文資料。這點要寫進設定畫面的說明（§3.6）。
- **不做伺服器端的「session 鎖定」**（鎖定時拒絕同步 API）。持有 cookie 的人目前仍可直接呼叫 API，這不在本階段範圍。
- 不改 Face ID / Passkey 的離線解鎖（`web/src/auth/offlineWebAuthn.ts`）。
- 不改主密碼、Passkey 登入、管理員重置碼流程；重置碼清除 PIN 的行為（`worker/auth.ts` 約 730 行）維持不變。
- 不新增 D1 資料表或欄位，不改同步協定。

---

## 1. 硬性架構準則

1. **Cloudflare 免費方案預算**：`POST /api/auth/pin/verify` 單次請求的 D1 查詢數為 `requireAuth`（session 查詢與續期）＋限速 1＋成功時清除限速 1，遠低於 50。`/api/auth/status` 的查詢數不變（`pinId` 由已讀出的 `pin_salt` 計算）。
2. **不新增 migration**，`DB_SCHEMA_VERSION` 不變。
3. **伺服器不得在任何回應中回傳 `pin_hash`、`pin_salt`**，包含錯誤訊息與管理員 API。以測試保證（§5）。
4. **本機驗證值只存在 IndexedDB 的 meta**，不寫入 `localStorage`、不進同步、不進匯出 / 備份檔。
5. **不讓使用者被鎖在外面**：任何情況下至少保留一條解鎖路徑（線上 PIN、Face ID、主密碼登入）。離線且沒有本機驗證值、也沒有 Face ID 時，鎖定畫面要明確說明「需要連線」並保留「使用主密碼登入」按鈕。
6. **雙介面**：鎖定畫面與安全設定是共用元件，經典版 / 簡潔版行為相同；兩種介面的 e2e 都要涵蓋。

---

## 2. 伺服器端

### 2.1 `pinId`

```ts
// worker/auth.ts
export async function computePinId(pinSalt: string): Promise<string> {
  // SHA-256(`pin-id:` + pin_salt) 的前 16 個十六進位字元
}
```

- 每次設定 / 變更 PIN 都會產生新的 `pin_salt`（`generateRandomHex(16)`），所以 `pinId` 會跟著變，可以當作「PIN 版本」使用，不需要新增欄位。
- `pinId` 由鹽推導、不含雜湊，無法用來比對 PIN。
- 客戶端也能用同一個公式從**舊版快取的 `pinSalt`** 算出 `pinId`（§3.4 升級用），所以公式要放在 `shared/pinId.ts`，Worker 與前端共用。

### 2.2 `GET /api/auth/status`

```diff
   pinEnabled: Boolean(user.pin_enabled === 1 && user.pin_hash),
-  pinSalt: user.pin_enabled === 1 ? user.pin_salt : null,
-  pinHash: user.pin_enabled === 1 ? user.pin_hash : null,
+  pinId: user.pin_enabled === 1 && user.pin_salt ? await computePinId(user.pin_salt) : null,
```

`shared/types.ts` 的 `AuthStatusResponse` 同步移除 `pinSalt`、`pinHash`，新增 `pinId?: string | null`。

### 2.3 `POST /api/auth/pin`（設定 / 變更 / 關閉）

- 驗證邏輯不變。
- 回應改為 `{ ok: true, pinEnabled, pinId }`；`configureUserPin` 的回傳型別同步調整。

### 2.4 新增 `POST /api/auth/pin/verify`

| 項目 | 規格 |
| :--- | :--- |
| 驗證 | `requireAuth` |
| 請求 | `{ pin: string }` |
| 限速 | `checkRateLimit(DB, \`pin:${user.id}\`)`（預設 5 次 / 15 分鐘），**與 `/api/auth/pin` 共用同一個鍵**；成功後 `clearRateLimit` |
| PIN 未啟用 | `409 { error: '這個帳號沒有啟用 PIN 鎖。' }`（不計入限速前先檢查也可以，但必須不洩漏任何雜湊資訊） |
| 格式錯誤（不是 4～6 位數字） | `400`，**仍然計入限速**（避免用格式錯誤探測） |
| 驗證失敗 | `401 { error: 'PIN 碼不正確。' }` |
| 被限速 | `429 { error: '嘗試次數過多，請稍後再試。', retryAfterSec }` |
| 成功 | `200 { ok: true, pinId }` |
| 比對 | `constantTimeEqual(await hashSecretPbkdf2(pin, user.pin_salt), user.pin_hash)` |

- 限速以使用者為單位：同一帳號在其他裝置上的錯誤嘗試也會讓這台裝置暫時無法線上驗證。這會被已持有該帳號 session 的人拿來「鎖住」本人 15 分鐘，但本人仍可用 Face ID 或本機驗證值解鎖，可以接受。
- 不新增安全事件紀錄；連續被限速是否要通知本人，列在 §7 待確認事項。

### 2.5 相容性：舊版客戶端

舊版客戶端在 `/api/auth/status` 拿不到 `pinHash` 時，會把本機快取的雜湊覆寫成 `null`，`isAnyLockEnabled` 變成 `false`，**PIN 鎖在舊版上等於自動失效，直到 Service Worker 更新到新版為止**（通常是下一次開啟 App）。

可選做法：

| 做法 | 說明 | 取捨 |
| :--- | :--- | :--- |
| **A. 直接移除（建議）** | 本版就停止回傳 | 舊版在更新前的一次開啟中沒有 PIN 鎖；但外流問題立即修補 |
| B. 保留一個版本 | 本版仍回傳（標記 deprecated），下一版移除 | 舊版不會短暫失去 PIN 鎖；但外流問題延後一個版本才修好，且攻擊者照樣可以呼叫 |

建議 **A**：這是安全修正，延後修補的風險高於舊版短暫少一層介面鎖。發布說明中要寫明「更新後第一次開啟若沒有出現 PIN 鎖畫面，重新開啟一次即可」。列在 §7 待確認事項。

---

## 3. 客戶端

### 3.1 本機驗證值（`web/src/auth/pinLocal.ts`，新檔）

```ts
export interface LocalPinVerifier {
  v: 1;
  pinId: string;          // 建立時伺服器的 pinId；不一致代表 PIN 已在其他地方變更
  salt: string;           // 這台裝置自己產生的 16 bytes 隨機鹽（hex）
  iterations: number;     // 建立時的 PBKDF2 次數（預設 600_000），之後調整時舊的仍可驗證
  hash: string;           // PBKDF2-SHA256(pin, salt, iterations) 的 32 bytes（hex）
  length: 4 | 5 | 6;      // PIN 長度，讓鎖定畫面輸入到正確位數時只計算一次
  failCount: number;      // 連續錯誤次數，成功時歸零
}

export const LOCAL_PIN_ITERATIONS = 600_000;
export const LOCAL_PIN_MAX_FAILS = 10;

export async function createLocalPinVerifier(pin: string, pinId: string, iterations?: number): Promise<LocalPinVerifier>;
export async function checkLocalPin(pin: string, v: LocalPinVerifier): Promise<boolean>;
```

- 只用 WebCrypto，常數時間比對（沿用 `verifyOfflinePin` 的寫法）。
- `iterations` 可由參數覆寫，讓單元測試用小數字跑得快。
- **存 PIN 長度的取捨**：攻擊者會知道長度，窮舉範圍從約 111 萬降到最多 100 萬，影響很小；換來的是每次解鎖只需要做一次 600k 計算（否則第 4、5、6 位各算一次，舊手機上會到 2～3 秒）。

### 3.2 `LocalMeta` 變更（`web/src/db/localDb.ts`）

```diff
   pinEnabled: boolean;
-  pinSalt: string | null;
-  pinHash: string | null;
+  /** v2.56.0: 伺服器目前的 PIN 版本（不可用來比對） */
+  pinId?: string | null;
+  /** v2.56.0: 這台裝置的離線 PIN 驗證值；null 代表需要線上驗證 */
+  pinLocal?: LocalPinVerifier | null;
+  /** v2.56.0: 這台裝置是否允許離線 PIN 解鎖（預設 true） */
+  offlinePinEnabled?: boolean;
+  /** @deprecated v2.56.0 之前的伺服器雜湊快取，只在升級轉換時讀取一次，之後刪除 */
+  pinSalt?: string | null;
+  pinHash?: string | null;
```

- `AUTH_META_FIELDS` 改為 `['pinEnabled', 'pinId', 'pinLocal', 'offlinePinEnabled', 'pinSalt', 'pinHash', 'biometricLockEnabled', 'passkeys']`，沿用 `patchAuthMeta` 的跨分頁合併規則（P2-C6 / M9），不會被其他分頁的舊 meta 蓋回去。
- `SyncEngine.updateLocalPinCache(pinEnabled, pinSalt, pinHash)` 改名為 `updateLocalPinState({ pinEnabled, pinId })`，並新增 `setLocalPinVerifier(v | null)`、`setOfflinePinEnabled(bool)`、`clearLegacyPinHash()`。
- `state.ts` 的 `pinSalt` / `pinHash` 改為 `pinId`、`hasLocalPin`（boolean，UI 不需要拿到驗證值本身）、`offlinePinEnabled`。

### 3.3 收到伺服器狀態時（`main.ts` 啟動、`finishAuthenticatedUser`）

依序處理：

1. `pinEnabled === false` → 清除 `pinId`、`pinLocal`、舊版 `pinSalt` / `pinHash`。
2. `pinEnabled === true` 且 `pinLocal?.pinId !== pinId` → 清除 `pinLocal`（PIN 已在其他裝置變更，或這台裝置還沒建立驗證值）。
3. 寫入新的 `pinId`。
4. **刪除舊版 `pinSalt` / `pinHash`**（已能連線取得狀態，代表可以改走線上驗證，不需要保留這份可被窮舉的資料）。

`isAnyLockEnabled` 改為 `ctx.state.pinEnabled || (biometricLockEnabled && passkeys.length > 0)`，**不再依賴本機有沒有雜湊**。這修正了舊邏輯「拿不到雜湊就自動關閉鎖定畫面」的問題（`main.ts` 約 730 行的 `closeLockScreen`）。

### 3.4 從舊版升級

裝置上可能還留著舊版的 `pinSalt` / `pinHash`，而且第一次開啟新版時可能是離線狀態。

| 情況 | 處理 |
| :--- | :--- |
| 開啟時在線上 | 依 §3.3 直接刪除舊雜湊；第一次解鎖走線上驗證（§3.5），成功後建立本機驗證值 |
| 開啟時離線，有舊雜湊、沒有 `pinLocal` | 解鎖時用舊雜湊比對（`verifyOfflinePin`，100k 次）。成功後：以 `shared/pinId.ts` 從舊 `pinSalt` 算出 `pinId`，建立新的 `pinLocal`（若 `offlinePinEnabled !== false`），再刪除舊雜湊。**舊雜湊只會被成功使用一次** |
| 舊雜湊比對失敗 | 與一般錯誤相同（§3.5 的錯誤計數）；錯滿 10 次時一併刪除舊雜湊 |

同一台裝置上的其他帳號（`switchAccountDb` 各自一個 IndexedDB）會在切換到該帳號時依同樣規則處理。

### 3.5 鎖定畫面解鎖流程（`securityUi.ts` `triggerPinKey`）

```
輸入數字
 ├─ 有 pinLocal（且 offlinePinEnabled）
 │    └─ 輸入長度 == pinLocal.length 時自動比對一次（不需按 ✓）
 │         ├─ 成功 → failCount 歸零、解鎖
 │         └─ 失敗 → failCount+1；達 10 次刪除 pinLocal，提示「請連線後再輸入 PIN，或使用 Face ID」
 ├─ 沒有 pinLocal，有舊版雜湊 → §3.4
 └─ 沒有 pinLocal
      ├─ 在線上 → 需要按 ✓（長度未知），呼叫 POST /api/auth/pin/verify
      │    ├─ 200 → 若 offlinePinEnabled，用剛輸入的 PIN 與回傳的 pinId 建立 pinLocal；解鎖
      │    ├─ 401 → 「PIN 碼不正確」
      │    ├─ 429 → 「嘗試次數過多，請於 N 分鐘後再試」，顯示 Face ID / 主密碼按鈕
      │    ├─ 401 但伺服器回應 session 失效 → 走既有的重新登入流程
      │    └─ 網路錯誤 → 視為離線
      └─ 離線 → 不接受輸入，顯示「這台裝置需要連線驗證一次 PIN」＋Face ID（若有）＋「使用主密碼登入」
```

- **有本機驗證值時，線上也直接在本機比對**，不呼叫伺服器。原因：本機驗證值存在時，伺服器限速擋不住離線窮舉，多一次網路往返只會讓解鎖變慢；想要伺服器限速的人可以關閉離線 PIN。
- 600k 次 PBKDF2 在舊手機上約 0.3～1 秒：比對期間 PIN 圓點改為「驗證中」狀態，期間的按鍵輸入忽略（沿用 `pinVerifySeq` 防止重入）。
- 既有的 `localStorage` 指數退避（5 次後 30 秒起跳）保留，與 `failCount` 的 10 次上限並存。`failCount` 存在 meta 而不是 `localStorage`，因為它和驗證值綁在一起，清除驗證值時一併消失。
- 移除第 4、5 位「猜長度」的自動比對（只有沒有 `pinLocal` 時才需要，而那時改走線上 ✓ 驗證）。

### 3.6 安全設定畫面（`openSecurityModal` 的 PIN 區塊）

| 變更 | 說明 |
| :--- | :--- |
| 設定 / 變更 PIN 成功 | 用使用者剛輸入的新 PIN 與回應的 `pinId` 建立本機驗證值（若 `offlinePinEnabled`） |
| 關閉 PIN | 清除 `pinId`、`pinLocal` |
| 新增開關「這台裝置可離線用 PIN 解鎖」（預設開） | 關閉時立即刪除 `pinLocal`；開啟時下一次線上驗證成功後建立。存在 meta 的 `offlinePinEnabled`，**每台裝置各自設定、不同步**（與 `biometricLockEnabled` 相同）。**只有啟用 PIN 鎖後才顯示這個開關**；沒有 PIN 鎖時整列隱藏，也不產生任何本機驗證資料 |
| 說明文字 | 「PIN 鎖可以防止別人直接打開 App 看到你的資料，但無法防止有心人從瀏覽器的開發者工具讀取本機資料。開啟離線解鎖時，這台裝置會保存一份 PIN 驗證資料；關閉後 PIN 只能在連線時驗證（錯誤 5 次會暫停 15 分鐘），離線時請改用 Face ID。」 |
| 按鈕文字 | 「啟用離線 PIN 鎖」改為「啟用 PIN 鎖」（PIN 不再一定能離線使用） |

### 3.7 登出、重設密碼

- 登出本來就會刪除本機資料庫（v1.8.11），`pinLocal` 一併消失。
- 管理員重置碼重設密碼後，伺服器清除 PIN（`pin_enabled = 0`）；客戶端下次取得狀態時依 §3.3 第 1 步清除。

---

## 4. 工作拆分

單一 PR，建議依下列順序提交 commit，方便審查：

1. `shared/pinId.ts`＋單元測試。
2. 伺服器：`computePinId`、`/api/auth/status`、`/api/auth/pin` 回應、`/api/auth/pin/verify`、型別；Worker 測試。
3. `web/src/auth/pinLocal.ts`＋單元測試。
4. `LocalMeta` / `AUTH_META_FIELDS` / `SyncEngine` / `state.ts` 變更與舊欄位轉換；既有測試（`tests/v1810-low-priority.test.ts`、`tests/v1815-low-priority.test.ts` 中 `pinHash` 相關斷言）改寫。
5. 鎖定畫面與安全設定 UI；`tests/auth-offline.test.ts` 的「Offline PIN Auto-Unlock」改寫。
6. e2e、版本號與文件。

---

## 5. 測試

### 5.1 Worker（`tests/pin-verify.test.ts`，新檔）

- `/api/auth/status` 已登入且有 PIN 時：回應有 `pinEnabled: true`、16 字元的 `pinId`，**沒有** `pinSalt`、`pinHash` 這兩個鍵（用 `toHaveProperty` 的否定斷言，並對整份 JSON 字串比對不含資料庫中的 `pin_hash` 與 `pin_salt` 值）。
- `POST /api/auth/pin` 設定成功：回應同上，不含雜湊與鹽；變更 PIN 後 `pinId` 改變。
- `POST /api/auth/pin/verify`：
  - 正確 PIN → 200，`pinId` 與 status 一致，限速計數被清除。
  - 錯誤 PIN → 401；連續 5 次錯誤後第 6 次（即使正確）→ 429，帶 `retryAfterSec`。
  - **共用限速**：在 `/api/auth/pin` 用錯誤的 `currentPin` 失敗 3 次後，`/verify` 只剩 2 次機會。
  - 格式錯誤（`'12'`、`'abcd'`、`'1234567'`）→ 400 且計入限速。
  - 未啟用 PIN → 409；未登入 → 401。
  - 任何錯誤回應都不含 `pin_hash`、`pin_salt` 的值。
- 管理員使用者列表 API 不含 PIN 相關欄位（回歸測試）。

### 5.2 客戶端單元測試

- `pinLocal`：同一 PIN 兩次建立的 `salt` / `hash` 不同；正確 / 錯誤 PIN；`iterations` 依記錄值計算（以小數字測）。
- `shared/pinId.ts`：Worker 與前端對同一 `pin_salt` 算出相同結果。
- 狀態處理（§3.3）：`pinEnabled=false` 清除全部；`pinId` 不一致清除 `pinLocal`；在線取得狀態後舊 `pinSalt` / `pinHash` 被刪除。
- 升級（§3.4）：只有舊雜湊時離線解鎖成功 → 建立 `pinLocal`（`pinId` 由舊鹽推導）且舊雜湊被刪除；`offlinePinEnabled=false` 時不建立 `pinLocal`，但舊雜湊仍被刪除。
- 鎖定流程（改寫 `tests/auth-offline.test.ts` 的 PIN 自動解鎖）：
  - 4 位與 6 位 PIN：輸入到 `pinLocal.length` 時解鎖，且只呼叫一次比對。
  - 錯 10 次後 `pinLocal` 被刪除，再輸入正確 PIN 也不會離線解鎖。
  - 沒有 `pinLocal` 且離線：數字鍵不接受輸入、顯示需要連線的提示與主密碼按鈕。
  - 沒有 `pinLocal` 且在線：按 ✓ 呼叫 `/api/auth/pin/verify`（mock），200 後建立 `pinLocal` 並解鎖；429 顯示等待時間。
- `isAnyLockEnabled`：`pinEnabled=true`、沒有任何本機驗證資料時仍為 `true`。
- 跨分頁：一個分頁建立 `pinLocal` 後，另一分頁以舊 meta 寫入其他欄位不會把 `pinLocal` 蓋掉（沿用 `patchAuthMeta` 測試模式）。

### 5.3 e2e（`tests/e2e/ui-variants.e2e.mjs`，兩種介面）

e2e 沒有後端（`/api/` 一律 503），以 `addInitScript` 預先寫入含 `pinLocal`（測試用小 `iterations`）的 meta：

- 鎖定畫面輸入正確 PIN 自動解鎖。
- 安全設定畫面出現「這台裝置可離線用 PIN 解鎖」開關與新的說明文字；關閉後再鎖定，PIN 鍵盤顯示需要連線的提示。

> 若在 e2e 中預先寫入 IndexedDB meta 的成本過高，可以只做第二項，第一項由單元測試涵蓋；請在 PR 說明中註明。

---

## 6. 安全與隱私檢查表

| 項目 | 處理 |
| :--- | :--- |
| 伺服器回應不含 `pin_hash` / `pin_salt` | §2.2、§2.3，§5.1 以整份回應字串比對驗證 |
| 線上猜測受伺服器限速 | §2.4，與變更 PIN 共用計數 |
| 本機驗證值不可跨裝置重用 | 裝置隨機鹽、與伺服器雜湊不同 |
| 本機驗證值不外流 | 只存在 IndexedDB meta；不進同步、匯出、備份、`localStorage`、log |
| 本機錯誤次數上限 | 10 次刪除驗證值 |
| 舊雜湊殘留 | 在線取得狀態或成功轉換後立即刪除 |
| 不被鎖在外面 | 線上 PIN、Face ID、主密碼三條路徑至少保留一條，離線無路徑時清楚提示 |
| 誤導使用者 | 設定畫面明確說明 PIN 鎖不加密本機資料 |
| 已知限制 | 開啟離線解鎖時，取得裝置檔案的人仍可在約一分鐘內離線窮舉出 PIN；本機資料本身仍是明文（待設計提案第二節） |

---

## 7. 待確認事項

1. **舊版客戶端相容（§2.5）**：建議直接移除 `pinHash`（做法 A），舊版在更新前的一次開啟中沒有 PIN 鎖。是否接受？
2. **離線 PIN 預設開或關**：本文件預設「開」，維持目前離線可用的體驗。若以安全優先，可改為新設定 PIN 時預設「關」、但已有 PIN 的使用者升級後維持「開」。不論選哪一個，**沒有啟用 PIN 鎖的使用者都不受影響**；預設值只影響升級後才第一次啟用 PIN 的人。
3. **連續被限速是否通知本人**：例如 24 小時內被限速 3 次以上，寫入 `auth_security_events` 讓本人在下次開啟時看到。本文件預設**不做**，避免增加 D1 查詢與誤報。
4. **本機迭代次數**：預設 600k（OWASP 2023 建議值）。若實測舊款 Android 單次超過 1.5 秒，是否接受降到 310k？（`iterations` 存在驗證值中，之後調整不影響既有資料。）

---

## 8. 版本與文件更新清單

- `package.json`、`web/src/version.ts`→ `2.56.0`（若 Pkg E～G 尚未完成，依實際順序調整）。
- `README.md` 安全性段落：PIN 的驗證方式、離線解鎖開關與限制。
- `docs/SDD_multi_tenant.md` 信任模型：補一句「PIN 雜湊不再下發到客戶端」。
- `docs/reviews/2026-11-26_design_proposals.md` 第一節開頭加註：「已細化為 `docs/SDD_pin_device_verifier.md`（`v2.56.0`）」。
- 發布說明：更新後第一次開啟若沒有出現 PIN 鎖畫面，重新開啟一次即可；第一次在每台裝置解鎖需要連線（離線時可用 Face ID）。
