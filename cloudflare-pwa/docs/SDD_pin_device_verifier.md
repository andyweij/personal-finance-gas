# SDD：PIN 改由伺服器驗證，離線解鎖改用每台裝置的驗證資料（`v2.56.0`～`v2.57.0`）

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **來源**：[`reviews/2026-11-26_design_proposals.md`](./reviews/2026-11-26_design_proposals.md) 第一節「B5」，該文件建議的先後順序第 1 項。本文件把它細化成可以實作的規格，並修正原提案中幾個與現況不符的地方（見 §0.3）。
> **前置文件**：[SDD_insights_tax_insurance_month_close.md](./SDD_insights_tax_insurance_month_close.md)（`v2.52.0`～`v2.55.0`）。本工作包與它**沒有相依**：不新增 migration、不改同步協定，可以排在 Pkg E～G 之前或之後實作；版本號依實際順序調整即可。
> **工作包代號**：Pkg H，分兩階段：H1（`v2.56.0`，主要實作）與 H2（`v2.57.0`，H1 上線滿 14 天後停止下發舊欄位，見 §2.5）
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
| 伺服器不再下發任何可用來比對 PIN 的資料 | `/api/auth/status`、`POST /api/auth/pin` 改回傳不可逆的 `pinId`；舊的 `pinSalt`、`pinHash` 在 H2 移除（§2.5） |
| 線上驗證受伺服器限速 | 新增 `POST /api/auth/pin/verify`，與 `/api/auth/pin` 共用 `pin:${user.id}` 限速（5 次 / 15 分鐘） |
| 離線仍可用 PIN 解鎖 | 每台裝置自己產生驗證值（裝置隨機鹽＋600k 次 PBKDF2），只存在這台裝置，與伺服器雜湊、其他裝置都不同 |
| 本機錯誤次數有上限 | 連續錯 10 次就刪除本機驗證值，之後必須線上驗證或用 Face ID |
| 升級不鎖死使用者 | 舊版快取的雜湊在離線時可一次性換成新的驗證值（§3.4）；舊版程式在過渡期間 PIN 鎖持續有效（§2.5） |
| 已開著的分頁不會一直接受舊 PIN | 連線時依 §3.6 重新確認 PIN 版本 |
| 多分頁不互相覆蓋 | PIN 狀態變更一律在同一筆 IndexedDB 交易中重新確認後寫入（§3.7） |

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
3. **新增的端點與錯誤訊息不得回傳 `pin_hash`、`pin_salt`**；H2 起所有回應（包含 `/api/auth/status`、`POST /api/auth/pin`、管理員 API）都不得回傳。以測試保證（§5）。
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

上面的 diff 是 H2 的最終狀態。H1 只**新增** `pinId`，`pinSalt` / `pinHash` 保留並在程式中標記 `@deprecated`（§2.5）。`shared/types.ts` 的 `AuthStatusResponse` 在 H1 新增 `pinId?: string | null`，H2 移除 `pinSalt`、`pinHash`。

### 2.3 `POST /api/auth/pin`（設定 / 變更 / 關閉）

- 驗證邏輯不變。
- 回應新增 `pinId`。H1 為 `{ ok: true, pinEnabled, pinId, pinSalt, pinHash }`（舊欄位給仍在執行的舊分頁），H2 改為 `{ ok: true, pinEnabled, pinId }`；`configureUserPin` 的回傳型別同步調整。

### 2.4 新增 `POST /api/auth/pin/verify`

| 項目 | 規格 |
| :--- | :--- |
| 驗證 | `requireAuth`。客戶端**必須**帶 `x-expected-user`（發出請求當下分頁的帳號 id）；帳號不符時由 `requireAuth` 既有邏輯回 `409 { code: 'ACCOUNT_MISMATCH' }`（`worker/index.ts` 約 555 行，所有非 GET 請求都會檢查），**不計入限速** |
| 請求 | `{ pin: string }` |
| 限速 | `checkRateLimit(DB, \`pin:${user.id}\`)`（預設 5 次 / 15 分鐘），**與 `/api/auth/pin` 共用同一個鍵**；成功後 `clearRateLimit` |
| 未登入 / session 失效 | `401 { error: 'AUTH_REQUIRED' }`（`requireAuth` 既有回應） |
| PIN 未啟用 | `400 { error: '這個帳號沒有啟用 PIN 鎖。', code: 'PIN_NOT_ENABLED' }` |
| 格式錯誤（不是 4～6 位數字） | `400 { code: 'PIN_FORMAT' }`，**仍然計入限速**（避免用格式錯誤探測） |
| 驗證失敗 | `403 { error: 'PIN 碼不正確。', code: 'PIN_INCORRECT' }` |
| 被限速 | `429 { error: '嘗試次數過多，請稍後再試。', code: 'RATE_LIMITED', retryAfterSec }` |
| 成功 | `200 { ok: true, pinId }` |
| 比對 | `constantTimeEqual(await hashSecretPbkdf2(pin, user.pin_salt), user.pin_hash)` |

- 狀態碼刻意避開既有語意：`401` 只代表 session 失效、`409` 只代表帳號不符，客戶端可以只看狀態碼分流；所有錯誤另帶 `code` 欄位。
- 處理順序：`requireAuth`（含帳號比對）→ 限速 → PIN 未啟用 → 格式 → 比對。
- 限速以使用者為單位：同一帳號在其他裝置上的錯誤嘗試也會讓這台裝置暫時無法線上驗證。這會被已持有該帳號 session 的人拿來「鎖住」本人 15 分鐘，但本人仍可用 Face ID 或本機驗證值解鎖，可以接受。
- 不新增安全事件紀錄，連續被限速也不通知本人（§7 第 3 點）。

### 2.5 相容性：分兩階段停止下發舊欄位

**舊版程式可能比預期活得久**：

- 有新版時，更新橫幅可以按「稍後」（`main.ts` `showUpdateBanner`），舊版 bundle 會繼續由 Service Worker 提供，不只「一次開啟」。
- 其他分頁在新版啟用後仍執行舊程式，只會看到「請重新整理」的橫幅（`controllerchange` 的 `other-tab` 分支）。
- 舊版程式在 `/api/auth/status` 拿不到 `pinHash` 時，會把本機快取寫成 `null`，`isAnyLockEnabled` 變成 `false`，PIN 鎖直接消失；而且它與新版共用同一份 IndexedDB meta，新版若刪除舊欄位，舊分頁收到跨分頁通知（`main.ts` 約 435 行，M9）重讀 meta 後也會失去 PIN 鎖。

因此分兩個版本：

| 階段 | 版本 | 伺服器 | 新版客戶端對舊欄位的處理 |
| :--- | :--- | :--- | :--- |
| **H1** | `v2.56.0` | 新增 `pinId` 與 `/api/auth/pin/verify`；`/api/auth/status`、`POST /api/auth/pin` **仍回傳** `pinSalt` / `pinHash`（標記 deprecated） | 不讀取回應中的舊欄位，也**不寫入、不刪除** meta 裡的舊欄位（留給仍在執行的舊分頁使用）；只在 §3.4 的條件下拿來做一次性轉換 |
| **H2** | `v2.57.0` | 停止回傳 `pinSalt` / `pinHash` | 在線取得狀態後、或轉換成功時，在同一筆交易中刪除舊欄位（§3.4） |

- **H2 的發布條件**：H1 上線滿 **14 天**，另開一個小 PR，只改伺服器回應、客戶端刪除舊欄位與對應測試。14 天內至少開過一次 App 的使用者都已收到並看過更新橫幅。
- **H1 期間外流問題尚未修補**（與現況相同）；H2 上線後才修補。這是用約兩週的延後換取舊版不會突然失去 PIN 鎖。
- **H2 之後仍未更新的舊版**（連續 14 天以上都按「稍後」）：PIN 鎖會消失，直到更新為止。這是已知的殘餘風險，寫進 H2 的發布說明。
- 不採用「H2 回傳一個故意對不上的假雜湊讓舊版維持上鎖」：舊版在有 PIN 時會隱藏「使用主密碼登入」按鈕，沒有 Face ID 的使用者會被鎖在舊版裡，違反 §1 第 5 條。

#### 驗收情境

| 情境 | 預期 |
| :--- | :--- |
| H1 上線，使用者按「稍後」繼續用舊版，並多次重新開啟 | 舊版 PIN 鎖持續正常（伺服器仍回傳舊欄位） |
| H1 上線，A 分頁更新到新版，B 分頁仍是舊版 | A 不刪除舊欄位；B 的 PIN 鎖持續正常；A 用 `pinLocal` 或線上驗證解鎖 |
| H1 新版離線開啟，沒有 `pinLocal`，有舊欄位 | 以 §3.4 轉換成功後建立 `pinLocal`；舊欄位保留 |
| H2 上線，新版在線開啟 | 舊欄位被刪除；沒有 `pinLocal` 時走線上驗證 |
| H2 上線，仍有舊版分頁 | 舊版分頁 PIN 鎖消失（已知限制），新版分頁不受影響 |

---

## 3. 客戶端

### 3.1 本機驗證值（`web/src/auth/pinLocal.ts`，新檔）

```ts
export interface LocalPinVerifier {
  v: 1;
  pinId: string;          // 建立時伺服器的 pinId；不一致代表 PIN 已在其他地方變更
  salt: string;           // 這台裝置自己產生的 16 bytes 隨機鹽（hex），同時當作這份驗證值的識別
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
+  /** v2.56.0: 上次由伺服器確認 pinId 的時間（epoch ms），§3.6 用 */
+  pinCheckedAt?: number | null;
+  /** v2.56.0: 這台裝置的離線 PIN 驗證值；null 代表需要線上驗證 */
+  pinLocal?: LocalPinVerifier | null;
+  /** v2.56.0: 這台裝置是否允許離線 PIN 解鎖（預設 true） */
+  offlinePinEnabled?: boolean;
+  /** v2.56.0: 用舊欄位轉換時的連續錯誤次數（還沒有 pinLocal，所以另外記） */
+  legacyPinFailCount?: number;
+  /** @deprecated 舊版的伺服器雜湊快取；H1 只讀不寫，H2 刪除（§2.5、§3.4） */
+  pinSalt?: string | null;
+  pinHash?: string | null;
```

- 以上欄位全部加入 `AUTH_META_FIELDS`，一般 meta 寫入不會蓋掉它們（P2-C6 / M9）。
- **但所有「先讀、再非同步計算、再寫回」的 PIN 狀態變更，都不能用 `patchAuthMeta`**（它只做欄位合併，不檢查計算時依據的狀態是否已被其他分頁改掉），一律改用 §3.7 的交易式 API。
- `SyncEngine.updateLocalPinCache(pinEnabled, pinSalt, pinHash)` 改為 `applyServerPinState({ pinEnabled, pinId })`（§3.3），其餘變更都透過 §3.7。
- `state.ts` 的 `pinSalt` / `pinHash` 改為 `pinId`、`hasLocalPin`（boolean，UI 不需要拿到驗證值本身）、`offlinePinEnabled`。

### 3.3 收到伺服器狀態時

時機：`main.ts` 啟動、`finishAuthenticatedUser`、§3.6 的版本確認。以 §3.7 的交易一次完成：

1. `pinEnabled === false` → 清除 `pinId`、`pinLocal`、`legacyPinFailCount`（H2 另外清除舊欄位）。
2. `pinEnabled === true` 且儲存中的 `pinLocal?.pinId !== pinId` → 清除 `pinLocal`（PIN 已在其他裝置變更，或還沒建立驗證值）。
3. 寫入新的 `pinId`，`pinCheckedAt = Date.now()`。
4. H2：刪除舊欄位與 `legacyPinFailCount`。H1：不動舊欄位。

`isAnyLockEnabled` 改為 `ctx.state.pinEnabled || (biometricLockEnabled && passkeys.length > 0)`，**不再依賴本機有沒有雜湊**。這修正了舊邏輯「拿不到雜湊就自動關閉鎖定畫面」的問題（`main.ts` 約 730 行的 `closeLockScreen`）。

### 3.4 舊欄位的一次性轉換

裝置上可能留著舊版的 `pinSalt` / `pinHash`，第一次在新版解鎖時可能是離線。

**只在以下條件全部成立時使用舊欄位**：沒有符合目前 `pinId` 的 `pinLocal`；`offlinePinEnabled !== false`；`legacyPinFailCount < 10`；且**離線或線上驗證因網路錯誤無法使用**（在線時一律走 `/api/auth/pin/verify`，受伺服器限速）。

| 結果 | 處理（各自是一筆 §3.7 交易） |
| :--- | :--- |
| 比對成功（`verifyOfflinePin`，100k 次） | 交易內重新確認：舊欄位的 `pinHash` 與比對時相同、`offlinePinEnabled` 仍不是 `false`。以 `shared/pinId.ts` 從舊 `pinSalt` 算出 `pinId`；若儲存中已有相同 `pinId` 的 `pinLocal`（另一個分頁剛轉換完），**保留對方的，不覆寫**；否則寫入新的 `pinLocal`，`legacyPinFailCount = 0`。H2 在同一筆交易中刪除舊欄位 |
| 比對失敗 | 交易內以**儲存中的值**做 `legacyPinFailCount + 1`（舊欄位已變更則不計）。達 10 次：H1 起新版不再使用舊欄位（舊欄位保留給舊分頁）；H2 在同一筆交易中刪除舊欄位 |
| 交易時發現條件已不成立 | 不寫入；比對成功的這次仍可解鎖（本次輸入確實符合當時的 PIN），但不建立 `pinLocal` |

- **「只會成功轉換一次」的保證**：轉換後已有符合 `pinId` 的 `pinLocal`，之後不再滿足使用條件；H2 起舊欄位在同一筆交易中刪除。重新載入不影響，因為計數與 `pinLocal` 都存在 IndexedDB。
- 同一台裝置上的其他帳號（`switchAccountDb` 各自一個 IndexedDB）會在切換到該帳號時依同樣規則處理。

### 3.5 鎖定畫面解鎖流程（`securityUi.ts` `triggerPinKey`）

```
輸入數字
 ├─ 有符合 pinId 的 pinLocal（且 offlinePinEnabled）
 │    └─ 輸入長度 == pinLocal.length 時自動比對一次（不需按 ✓）
 │         ├─ 成功 → §3.6 版本確認 → 交易：failCount 歸零 → 解鎖
 │         └─ 失敗 → 交易：failCount+1；達 10 次刪除 pinLocal，提示「請連線後再輸入 PIN，或使用 Face ID」
 └─ 沒有 pinLocal
      ├─ 在線上 → 需要按 ✓（長度未知），呼叫 POST /api/auth/pin/verify（帶 x-expected-user）
      │    ├─ 200 → 若 offlinePinEnabled，交易：建立 pinLocal（§3.7）；解鎖
      │    ├─ 403 PIN_INCORRECT → 「PIN 碼不正確」
      │    ├─ 429 → 「嘗試次數過多，請於 N 分鐘後再試」，顯示 Face ID / 主密碼按鈕
      │    ├─ 400 PIN_NOT_ENABLED → 重新取得狀態並依 §3.3 處理（PIN 已在別處關閉，鎖定畫面隨之關閉）
      │    ├─ 401 → 走既有的重新登入流程
      │    ├─ 409 ACCOUNT_MISMATCH → 走既有的帳號不符處理（提示重新整理 / 切換帳號），不計為 PIN 錯誤
      │    └─ 網路錯誤 → 視為離線
      └─ 離線 → 符合 §3.4 條件時用舊欄位；否則不接受輸入，
               顯示「這台裝置需要連線驗證一次 PIN」＋Face ID（若有）＋「使用主密碼登入」
```

**套用線上回應前的檢查**：發出請求時記下 `requestUserId = ctx.state.currentUser.id` 與 `pinVerifySeq`。回應回來時必須同時符合：`pinVerifySeq` 沒變、鎖定畫面仍開著、`ctx.state.currentUser?.id === requestUserId`、`ctx.engine` 仍是同一個帳號的資料庫。任一不符就丟棄回應，不解鎖、不建立 `pinLocal`。

- 有本機驗證值時，比對在本機進行；連線時只多做 §3.6 的版本確認，不把 PIN 送到伺服器。原因：本機驗證值存在時，伺服器限速擋不住離線窮舉；想要伺服器限速的人可以關閉離線 PIN。
- 600k 次 PBKDF2 在舊手機上約 0.3～1 秒：比對期間 PIN 圓點改為「驗證中」狀態，期間的按鍵輸入忽略（沿用 `pinVerifySeq` 防止重入）。
- 既有的 `localStorage` 指數退避（5 次後 30 秒起跳）保留，與 `failCount` 的 10 次上限並存。`failCount` 存在 meta，和驗證值綁在一起，清除驗證值時一併消失。
- 移除第 4、5 位「猜長度」的自動比對（只有沒有 `pinLocal` 時才需要，而那時改走線上 ✓ 驗證）。

### 3.6 連線時的 PIN 版本確認

只在啟動與登入時更新 `pinId` 不夠：已開著的分頁可能一直接受在別處變更前的舊 PIN。規則如下：

| 時機 | 做法 |
| :--- | :--- |
| 從背景返回（`visibilitychange` → `visible`）、恢復連線（`online` 事件）、鎖定畫面開啟 | 若在線，背景呼叫 `GET /api/auth/status` 並依 §3.3 處理。每個分頁最多每 60 秒一次 |
| 本機比對成功、準備解鎖時 | 若在線且 `Date.now() - pinCheckedAt > 5 分鐘`，**先等待**狀態確認（逾時 3 秒）再解鎖。啟動時狀態尚未取得也適用這條 |
| 確認結果：`pinId` 相同 | 解鎖 |
| 確認結果：`pinEnabled === false` | 依 §3.3 清除後解鎖（已經沒有 PIN 鎖） |
| 確認結果：`pinId` 不同 | 依 §3.3 刪除 `pinLocal`，不解鎖，提示「PIN 已在其他裝置變更，請輸入新的 PIN」，改走線上驗證 |
| 確認結果：`authenticated === false` | 不解鎖，走既有的重新登入流程 |
| 網路錯誤、逾時或 5xx | 視為無法連線，接受本機比對結果 |

- **離線時的限制**：離線期間接受的是「上次確認時」的 PIN；恢復連線後的下一次解鎖或背景確認就會更新。這點寫進 README 的安全性段落。
- D1 成本：`/api/auth/status` 每次約 4 個查詢（session、passkeys、安全事件等），每個分頁最多每 60 秒一次，與目前啟動時的呼叫相同等級。

### 3.7 跨分頁一致：交易式 PIN 狀態 API

新增 `LocalDb.mutatePinMeta(guard, compute)`：在**同一筆** IndexedDB `readwrite` 交易中讀取儲存中的 meta、檢查 `guard`、以**儲存中的值**計算新欄位並寫回；`guard` 不符時不寫入並回傳 `applied: false`。PBKDF2 計算是非同步的，無法放在 IndexedDB 交易內，因此「計算完再寫回」時一定要重新檢查。

```ts
interface PinMetaGuard {
  verifierSalt?: string | null;   // 期望儲存中的 pinLocal?.salt（null = 期望沒有）
  pinId?: string | null;          // 期望儲存中的 pinId
  legacyPinHash?: string | null;  // 期望儲存中的舊 pinHash
  requireOfflineEnabled?: boolean; // 期望 offlinePinEnabled !== false
}
mutatePinMeta(guard: PinMetaGuard, compute: (stored: LocalMeta) => Partial<LocalMeta> | null):
  Promise<{ applied: boolean; meta: LocalMeta }>;
```

| 操作 | guard | 寫入內容 |
| :--- | :--- | :--- |
| 本機比對失敗 | `verifierSalt` | `failCount = stored.failCount + 1`；達 10 次 `pinLocal = null` |
| 本機比對成功 | `verifierSalt` | `failCount = 0` |
| 建立 `pinLocal`（線上驗證成功、設定 / 變更 PIN、舊欄位轉換） | `pinId`（或轉換時的 `legacyPinHash`）＋`requireOfflineEnabled` | 儲存中已有相同 `pinId` 的 `pinLocal` → 不覆寫；否則寫入 |
| 關閉離線 PIN | 無 | 同一筆交易寫入 `offlinePinEnabled = false`、`pinLocal = null` |
| 舊欄位轉換失敗 | `legacyPinHash` | `legacyPinFailCount = stored + 1`（H2 達 10 次同時刪除舊欄位） |
| 套用伺服器狀態（§3.3） | 無 | 依 §3.3 規則，以儲存中的 `pinLocal` 判斷是否作廢 |

- **帳號綁定**：每個帳號是獨立的 IndexedDB（`switchAccountDb`），交易本身不會跨帳號；呼叫端在交易前後都要確認 `ctx.state.currentUser.id` 與開始時相同，且 `ctx.engine` 沒有切換過，否則放棄。
- 交易完成後沿用 `broadcastDbChanged()` 通知其他分頁重讀。

### 3.8 安全設定畫面（`openSecurityModal` 的 PIN 區塊）

| 變更 | 說明 |
| :--- | :--- |
| 設定 / 變更 PIN 成功 | 用使用者剛輸入的新 PIN 與回應的 `pinId` 建立本機驗證值（若 `offlinePinEnabled`，經 §3.7） |
| 關閉 PIN | 清除 `pinId`、`pinLocal`（經 §3.7） |
| 新增開關「這台裝置可離線用 PIN 解鎖」（預設開） | 關閉時以一筆交易同時寫入開關與刪除 `pinLocal`；開啟時下一次線上驗證成功後建立。存在 meta 的 `offlinePinEnabled`，**每台裝置各自設定、不同步**（與 `biometricLockEnabled` 相同）。**只有啟用 PIN 鎖後才顯示這個開關**；沒有 PIN 鎖時整列隱藏，也不產生任何本機驗證資料 |
| 說明文字 | 「PIN 鎖可以防止別人直接打開 App 看到你的資料，但無法防止有心人從瀏覽器的開發者工具讀取本機資料。開啟離線解鎖時，這台裝置會保存一份 PIN 驗證資料；關閉後 PIN 只能在連線時驗證（錯誤 5 次會暫停 15 分鐘），離線時請改用 Face ID。」 |
| 按鈕文字 | 「啟用離線 PIN 鎖」改為「啟用 PIN 鎖」（PIN 不再一定能離線使用） |

### 3.9 登出、重設密碼

- 登出本來就會刪除本機資料庫（v1.8.11），`pinLocal` 一併消失。
- 管理員重置碼重設密碼後，伺服器清除 PIN（`pin_enabled = 0`）；客戶端下次取得狀態時（包含 §3.6 的背景確認）依 §3.3 第 1 步清除。

---

## 4. 工作拆分

**PR 1（H1，`v2.56.0`）**，建議依下列順序提交 commit：

1. `shared/pinId.ts`＋單元測試。
2. 伺服器：`computePinId`、`/api/auth/status` 與 `/api/auth/pin` 加上 `pinId`（舊欄位保留並標記 deprecated）、`/api/auth/pin/verify`、型別；Worker 測試。
3. `web/src/auth/pinLocal.ts`＋單元測試。
4. `LocalMeta`、`AUTH_META_FIELDS`、`LocalDb.mutatePinMeta`、`SyncEngine.applyServerPinState`、`state.ts`；既有測試（`tests/v1810-low-priority.test.ts`、`tests/v1815-low-priority.test.ts` 中 `pinHash` 相關斷言）改寫。
5. 鎖定畫面、版本確認（§3.6）、舊欄位轉換（§3.4）、安全設定 UI；`tests/auth-offline.test.ts` 的「Offline PIN Auto-Unlock」改寫。
6. e2e、版本號與文件。

**PR 2（H2，`v2.57.0`，H1 上線滿 14 天後）**：伺服器移除 `pinSalt` / `pinHash`；客戶端在 §3.3、§3.4 刪除舊欄位；§5.1 的「不含舊欄位」測試從 H2 起生效。

---

## 5. 測試

### 5.1 Worker（`tests/pin-verify.test.ts`，新檔）

- H1：`/api/auth/status` 已登入且有 PIN 時回應有 `pinEnabled: true`、16 字元的 `pinId`，且 `pinId` 等於 `shared/pinId.ts` 對資料庫 `pin_salt` 的計算結果；舊欄位仍存在（相容測試）。
- H2：同上，但**沒有** `pinSalt`、`pinHash` 這兩個鍵（否定斷言），並對整份 JSON 字串比對不含資料庫中的 `pin_hash` 與 `pin_salt` 值。
- `POST /api/auth/pin` 設定成功：回應含 `pinId`；變更 PIN 後 `pinId` 改變。H2 起不含雜湊與鹽。
- `POST /api/auth/pin/verify`：
  - 正確 PIN → 200，`pinId` 與 status 一致，限速計數被清除。
  - 錯誤 PIN → 403 `PIN_INCORRECT`；連續 5 次錯誤後第 6 次（即使正確）→ 429 `RATE_LIMITED`，帶 `retryAfterSec`。
  - **共用限速**：在 `/api/auth/pin` 用錯誤的 `currentPin` 失敗 3 次後，`/verify` 只剩 2 次機會。
  - 格式錯誤（`'12'`、`'abcd'`、`'1234567'`）→ 400 `PIN_FORMAT` 且計入限速。
  - 未啟用 PIN → 400 `PIN_NOT_ENABLED`；未登入 → 401 `AUTH_REQUIRED`。
  - `x-expected-user` 與 session 帳號不符 → 409 `ACCOUNT_MISMATCH`，且**不計入限速**（之後正確 PIN 仍可 200）。
  - 任何錯誤回應都不含 `pin_hash`、`pin_salt` 的值。
- 管理員使用者列表 API 不含 PIN 相關欄位（回歸測試）。

### 5.2 客戶端單元測試

- `pinLocal`：同一 PIN 兩次建立的 `salt` / `hash` 不同；正確 / 錯誤 PIN；`iterations` 依記錄值計算（以小數字測）。
- `shared/pinId.ts`：Worker 與前端對同一 `pin_salt` 算出相同結果。
- 狀態處理（§3.3）：`pinEnabled=false` 清除全部；`pinId` 不一致清除 `pinLocal`；`pinCheckedAt` 更新；H1 不動舊欄位、H2 刪除舊欄位（以旗標或常數切換測兩種行為）。
- 舊欄位轉換（§3.4）：
  - 離線、只有舊欄位：成功 → 建立 `pinLocal`（`pinId` 由舊鹽推導）；失敗累計到 10 次後不再使用舊欄位。
  - `legacyPinFailCount` 存在 meta：重新建立 `LocalDb` / `SyncEngine`（模擬重新載入）後計數仍在。
  - 在線時不使用舊欄位，改呼叫 `/api/auth/pin/verify`。
  - `offlinePinEnabled=false` 時不使用舊欄位。
  - **兩個分頁同時轉換**：兩個 `LocalDb` 實例共用同一個 fake-indexeddb，同時以正確 PIN 轉換 → 最後只有一份 `pinLocal`，第二個不覆寫第一個。
- 交易式 API（§3.7，兩個 `LocalDb` 實例並行）：
  - 兩個分頁各記一次本機失敗 → `failCount === 2`（不會互相覆蓋成 1）。
  - A 分頁關閉離線 PIN 的同時，B 分頁完成線上驗證後建立 `pinLocal` → 最後沒有 `pinLocal`。
  - B 分頁以舊的 `verifierSalt` 記錄失敗，但 A 已重建驗證值 → `applied: false`，新驗證值的計數不受影響。
  - 一般 meta 寫入（`saveMeta` 等）不會把 PIN 欄位蓋回舊值（沿用既有 `patchAuthMeta` 測試模式）。
- 鎖定流程（改寫 `tests/auth-offline.test.ts` 的 PIN 自動解鎖）：
  - 4 位與 6 位 PIN：輸入到 `pinLocal.length` 時解鎖，且只呼叫一次比對。
  - 錯 10 次後 `pinLocal` 被刪除，再輸入正確 PIN 也不會離線解鎖。
  - 沒有 `pinLocal` 且離線、沒有可用的舊欄位：數字鍵不接受輸入、顯示需要連線的提示與主密碼按鈕。
  - 沒有 `pinLocal` 且在線：按 ✓ 呼叫 `/api/auth/pin/verify`（mock，檢查帶了 `x-expected-user`），200 後建立 `pinLocal` 並解鎖；429 顯示等待時間；409 `ACCOUNT_MISMATCH` 不計為錯誤、不解鎖。
  - 線上驗證回應回來前切換帳號或關閉鎖定畫面 → 回應被丟棄，不建立 `pinLocal`。
- 版本確認（§3.6）：
  - `pinCheckedAt` 超過 5 分鐘、在線：本機比對成功後先等狀態；`pinId` 不同 → 不解鎖並刪除 `pinLocal`；`pinEnabled=false` → 解鎖並清除；網路錯誤 / 逾時 → 解鎖。
  - `pinCheckedAt` 在 5 分鐘內：不等狀態直接解鎖。
  - `visibilitychange` / `online` 觸發背景確認，60 秒內重複觸發只呼叫一次。
- `isAnyLockEnabled`：`pinEnabled=true`、沒有任何本機驗證資料時仍為 `true`。

### 5.3 e2e（`tests/e2e/ui-variants.e2e.mjs`，兩種介面）

e2e 沒有後端（`/api/` 一律 503，依 §3.6 視為無法連線），以 `addInitScript` 預先寫入含 `pinLocal`（測試用小 `iterations`）與 `pinId` 的 meta：

- 鎖定畫面輸入正確 PIN 自動解鎖。
- 安全設定畫面出現「這台裝置可離線用 PIN 解鎖」開關與新的說明文字；關閉後再鎖定，PIN 鍵盤顯示需要連線的提示。

> 若在 e2e 中預先寫入 IndexedDB meta 的成本過高，可以只做第二項，第一項由單元測試涵蓋；請在 PR 說明中註明。

---

## 6. 安全與隱私檢查表

| 項目 | 處理 |
| :--- | :--- |
| 伺服器回應不含 `pin_hash` / `pin_salt` | 新端點從 H1 起、既有端點從 H2 起（§2.5）；§5.1 以整份回應字串比對驗證 |
| 線上猜測受伺服器限速 | §2.4，與變更 PIN 共用計數；帳號不符的請求不計入 |
| 線上驗證不跨帳號 | `x-expected-user`＋套用回應前檢查帳號與鎖屏流程（§3.5） |
| 本機驗證值不可跨裝置重用 | 裝置隨機鹽、與伺服器雜湊不同 |
| 本機驗證值不外流 | 只存在 IndexedDB meta；不進同步、匯出、備份、`localStorage`、log |
| 本機錯誤次數上限 | `pinLocal.failCount` 與 `legacyPinFailCount` 各 10 次，跨分頁以交易累計 |
| 在別處變更 PIN 後舊 PIN 失效 | 連線時依 §3.6 確認；離線期間的限制已說明 |
| 舊雜湊殘留 | H1 為了舊版分頁保留；H2 在線取得狀態或成功轉換時刪除 |
| 不被鎖在外面 | 線上 PIN、Face ID、主密碼三條路徑至少保留一條，離線無路徑時清楚提示 |
| 誤導使用者 | 設定畫面明確說明 PIN 鎖不加密本機資料 |
| 已知限制 | H1 期間外流問題尚未修補（與現況相同）；H2 後仍未更新的舊版會失去 PIN 鎖；開啟離線解鎖時，取得裝置檔案的人仍可在約一分鐘內離線窮舉出 PIN；本機資料本身仍是明文（待設計提案第二節） |

---

## 7. 已決定事項

1. **舊版相容改為分兩階段（§2.5）**：原本定案的「本版直接停止回傳」，前提是舊版只會多活「一次開啟」；審查指出更新橫幅可以按「稍後」、其他分頁也會繼續執行舊程式，這個前提不成立。改為 H1 保留舊欄位、H1 上線滿 14 天後由 H2 移除。
2. **離線 PIN 解鎖預設「開」**，維持目前離線可用的體驗。沒有啟用 PIN 鎖的使用者不受影響；已有 PIN 的使用者升級後維持可離線解鎖；預設值只影響升級後才第一次啟用 PIN 的人。想要更高安全性的人可以在安全設定中自行關閉。
3. **連續被限速不通知本人**：不寫入 `auth_security_events`，避免增加 D1 查詢與誤報。之後若有需要再另外設計。
4. **本機迭代次數維持 600k**（OWASP 2023 建議值），比對期間顯示「驗證中」狀態。`iterations` 存在驗證值中，日後若實測舊款手機過慢需要調整，只影響之後新建立的驗證值，既有資料仍可驗證。

---

## 8. 版本與文件更新清單

- `package.json`、`web/src/version.ts`：H1 → `2.56.0`，H2 → `2.57.0`（若 Pkg E～G 尚未完成，依實際順序調整）。
- `README.md` 安全性段落：PIN 的驗證方式、離線解鎖開關、離線期間接受上次確認的 PIN 等限制。
- `docs/SDD_multi_tenant.md` 信任模型（H2）：補一句「PIN 雜湊不再下發到客戶端」。
- `docs/reviews/2026-11-26_design_proposals.md` 第一節開頭加註：「已細化為 `docs/SDD_pin_device_verifier.md`（`v2.56.0`～`v2.57.0`）」。
- H1 發布說明：每台裝置第一次在新版解鎖時，連線狀態下需要按 ✓ 確認（之後輸入到正確位數就自動解鎖）；新增「這台裝置可離線用 PIN 解鎖」開關。
- H2 發布說明：請確認所有裝置都已更新到新版；仍在使用舊版的裝置會暫時失去 PIN 鎖，更新後即恢復。
