# 個人現金流與資產負債管理系統 — Cloudflare 離線優先 PWA 版

獨立於根目錄 GAS 專案之外的次世代架構，採用 **Local-First PWA + Cloudflare Workers + D1 (SQLite) + Cron Triggers**，解決 GAS 冷啟動延遲與無法離線記帳的痛點，且完全運作於 Cloudflare 免費方案（免綁信用卡、永不休眠）。

> 完整設計規格請參閱 [docs/SDD.md](./docs/SDD.md)、[docs/SDD_savings_linkage.md](./docs/SDD_savings_linkage.md)、[docs/SDD_loan_amortization.md](./docs/SDD_loan_amortization.md)、[docs/SDD_sync_versioning.md](./docs/SDD_sync_versioning.md) 與 [docs/SDD_multi_tenant.md](./docs/SDD_multi_tenant.md)。

---

## 核心特色

- **真正的離線記帳（0ms 回應）＋ 樂觀鎖防覆蓋**：Service Worker 預快取 App Shell，離線秒開秒記帳；伺服器統一發放遞增版號（`version`），多裝置同時編輯同一筆資料時自動攔截靜默覆蓋，並提供欄位差異對照與一鍵決策視窗。
- **多租戶家庭版嚴格資料隔離（維持免費方案）**：
  - 所有財務資料表採 `(user_id, ...)` 複合主鍵與伺服器 Session 綁定隔離，前端 IndexedDB 依使用者切庫（`personal-finance-pwa-db:<userId>`），成員間完全獨立互不可見（連管理員亦無法查閱他人帳目）。
  - **一次性邀請碼註冊**：由管理員發放一次性邀請碼（僅存 SHA-256 雜湊），註冊完成立即永久失效。
  - **管理員零知情密碼重置**：成員忘記密碼時由管理員產生一次性重置碼，成員自行重設新密碼並強制登出舊裝置，管理員全程無法得知對方密碼。
  - **無痛日常解鎖與登入**：30 天滑動續期 Session ＋ 離線 Face ID / PIN 鎖屏；升級 **Discoverable Passkey** 支援免輸入帳號一鍵刷臉登入，本機亦自動記憶上次帳號。
- **活存帳戶與流水帳即時連動**：支援多活存帳戶加總與單帳戶 N 筆存入／轉出累加（不扭曲儲蓄率），記帳頁即時顯示活存餘額與扣減前後預覽，並內建基準生效日與對帳校準機制，避免歷史舊帳重複扣款。
- **貸款自動還本推算＋保留快照更新**：針對房貸／車貸可選填啟用本息均攤自動還本推算（內建「申貸日＋年限反推年利率」小工具與未來攤還試算表），免跑銀行即時掌握預估剩餘本金，並可隨時透過「快照校準」覆蓋或切回純手動快照。
- **0ms 切換月份與報表**：所有帳目鏡像於本機 IndexedDB，切月份、看年度 12 個月趨勢與資產配置圖完全不需等待網路。
- **高強度安全保護**：
  - 首次初始化受 `SETUP_SECRET` Worker Secret 保護，初始化完成後僅能憑管理員發放的一次性邀請碼註冊新成員。
  - 主密碼採用 `PBKDF2-SHA256`（100,000 次迭代 + 隨機 Salt），並內建 D1 登入限速（連續失敗 5 次鎖定 15 分鐘）。
  - 支援 **WebAuthn Passkey（iPhone Face ID / Touch ID / Mac Touch ID）** 免帳號一鍵生物辨識登入。
  - **4～6 位數 PIN 鎖（v2.53.0／v2.55.0 Pkg H1／H2）**：伺服器不再下發 `pinSalt`／`pinHash`，連線時由伺服器端 `POST /api/auth/pin/verify` 驗證並與變更 PIN 共用每帳號限速（5 次／15 分鐘）；每台裝置各自產生獨立隨機鹽＋600,000 次 PBKDF2 的本機驗證值供離線解鎖（連續錯 10 次清除，不外流且不進同步／備份），並可於安全設定單獨關閉「這台裝置可離線用 PIN 解鎖」。PIN 鎖屬於介面層保護、不加密 IndexedDB 本機資料；離線期間會接受「上次連線確認時」的 PIN，恢復連線後自動同步最新版本。搭配 **閒置自動上鎖（5/15/30/60 分）** 與 **一鍵金額隱私遮罩**。
- **全自動排程與行情更新**：
  - 每月 1 號 08:00（台灣時間）：依每位啟用成員各自執行常態收支自動入帳，具冪等防重複與一次性自動停用機制。
  - 每日 23:00（台灣時間）：去重查詢 USD/TWD 匯率與**台股**收盤價（TWSE/TPEx + Yahoo Finance），並於當月最後一天為每位成員自動凍結淨資產快照。此時美股仍在盤中，故不更新美股報價（快照使用 06:00 寫入的美股前一交易日收盤價）。
  - 每日 06:00（台灣時間，可選配 `0 22 * * *`）：美股夏令／冬令收盤後自動同步最新美股收盤價與匯率（Yahoo Finance + Stooq 雙備援）。
- **Memo 快速筆記（v2.8.0）**：支援清單、編號、待辦勾選與可折疊標題的輕量 Markdown，自動儲存並同步；置頂 Memo 顯示在簡潔版首頁，Memo 可連結到流水帳記錄規格、保固等詳細內容；v2.9.0 起可放進共同帳本與成員共用（規格見 [docs/SDD_memos.md](./docs/SDD_memos.md)）。
- **現金分配計算機（v2.6.0／v2.7.0）**：主金額平分給勾選的人，各項費用由指定的人分擔，結算每人實得並可複製文字；資料同步到雲端。
- **主畫面快速入口、自動分類規則與電子發票載具匯入（v2.49.0～v2.51.0）**：支援 PWA 長按捷徑、`share_target` 分享截圖直達 AI 記帳、iOS「捷徑」`?action=` 快速連結；自訂關鍵字自動分類與改名規則（跨記帳表單、AI 草稿與發票共用，支援從歷史帳本自動建議）；100% 本機離線解析財政部電子發票載具 CSV、跨帳本去重與 24 小時內一鍵復原。
- **異常與漲價留意（v2.52.0）**：100% 本機離線規則偵測疑似重複記帳（含跨帳本重複發票）、固定費用變動、未設子預算之日常分類暴增與大額單筆支出，於簡潔版首頁／經典版總覽呈現「留意」卡片，點擊直達相關明細並支援一鍵忽略（90 天自動清除）與每台裝置獨立開關規則。
- **股利二代健保與綜所稅試算（v2.56.0）**：100% 本機離線彙整年度已發放國內與海外股利，依財政部／健保署公告年度稅制估算二代健保補充保費並比較合併計稅（8.5% 抵減）與分開計稅（28%），附美股預扣稅與海外所得 100 萬門檻提醒；試算僅供參考。
- **保單繳費與到期總覽（v2.59.0）**：登記保單後自動推算每期繳費日、已繳期數與滿期日，提供年繳保費日曆與依被保險人分組的保單卡片；一鍵記錄當期保費（同一期只記一次）、保費列入未來 30 天現金流，並於繳費前推播提醒（不含金額）。保單號碼只存後 4 碼。
- **月結對帳精靈（v2.60.0）**：每月 25 日到次月 5 日引導完成 6 個步驟：待確認項目、活存與信用卡對帳（差額可補記為流水帳或直接校準，皆須點選才執行）、更新超過 25 天的手動資產、本月回顧，最後在對帳變更確認同步後更新淨資產快照（已跨月時不會寫錯月份）。每步可略過、中途可保留進度，月結紀錄保留 24 個月。
- **連接 AI 助理（MCP，v2.65.0，預設關閉）**：讓 Claude Code、claude.ai 等 AI 助理以唯讀方式查詢總覽、支出分析、預算、未來收支、帳目與持股。每個帳號自行建立有期限的權杖並選擇開放的資料，可隨時撤銷（規格見 [docs/SDD_mcp_server.md](./docs/SDD_mcp_server.md)）。
- **無痛資料遷移與自主備份**：支援直接匯入原本 Google Sheets 匯出的 `CashFlow_Log` CSV，以及一鍵下載/還原完整 JSON 備份與 UTF-8 BOM CSV。
- **整合 5F & 6F 房租水電自動分攤（預設僅管理員開啟，可於設定自由開關）**：內建 `11409` 起點表底與 `11411～11509` 歷史抄表紀錄（歸屬首位管理員，新成員預設空白且隱藏分頁），支援滿 10,000/100,000 度歸零換算、一鍵複製 6F/5F LINE 對帳明細、匯出 CSV、0ms 離線抄表與背景同步，以及一鍵將水電帳單／代收水電費寫入個人現金流。

---

## 快速本地開發與測試

```bash
cd cloudflare-pwa
npm install
npm test            # 執行完整單元、離線同步、Worker API + D1 與 PWA 測試
npm run typecheck   # TypeScript 靜態型別檢查
npm run build:web   # 建置前端 PWA 至 dist/web
```

端到端測試需要 Playwright 的 Chromium（`npm install --no-save playwright` 後執行 `npx playwright install chromium`）：

```bash
npm run test:e2e:pwa   # PWA 離線開啟與更新提示
npm run test:e2e:ui    # 經典版與簡潔版：每個分頁與入口各點一次，有 JS 錯誤即失敗
```

每個 PR 與推到 `main` 時，GitHub Actions（`.github/workflows/ci.yml`）會自動跑型別檢查、單元測試、建置與以上兩個端到端測試。

### 新增功能時：兩個介面版本

經典版與簡潔版共用同一份資料、同步與計算，只有「入口」分開：

1. 功能本體（`shared/` 的邏輯、既有分頁裡的區塊或彈窗）只寫一份。
2. 在 `web/src/ui/featureEntries.ts` 加一筆，寫明經典版與簡潔版各從哪裡進去。簡潔版入口是「更多」頁的一列時，`moreTab.ts` 的 `MORE_ACTIONS` 沒補上處理會編譯失敗。
3. 記帳表單的次要欄位加上 `qa-advanced` class，簡潔版會收進「更多選項」。
4. `tests/feature-entries.test.ts` 會對照 `web/index.html` 檢查兩邊的入口都存在；`tests/e2e/ui-variants.e2e.mjs` 會在兩個版本實際點過一次。

---

## 部署至 Cloudflare（免費方案，免綁信用卡）

### 1. 登入 Cloudflare Wrangler
```bash
npx wrangler login
```

### 2. 建立 D1 雲端資料庫
```bash
npx wrangler d1 create finance-db
```
複製終端機輸出的 `database_id`，接著複製設定範本：
```bash
cp wrangler.toml.example wrangler.toml
```
打開 `wrangler.toml`，將 `REPLACE_WITH_YOUR_D1_DATABASE_ID` 換成剛剛取得的 `database_id`（`wrangler.toml` 已列入 `.gitignore`，不會外洩）。

> **既有部署升級至 `v2.49.0+` 注意**：請確認你的 `wrangler.toml` 內 `[assets]` 區塊已將 `run_worker_first` 改為 `["/api/*", "/share-target"]`，讓 Service Worker 尚未接管時的分享 POST 能由 Worker 後援安全導向回 App。若透過 GitHub Actions 並設定了 `WRANGLER_TOML` Secret 部署，請一併更新該 Secret 內的 `run_worker_first`（工作流程會直接寫入 Secret 的完整內容，不會讀取 `wrangler.toml.example`）。

### 3. 套用資料庫 Schema（Migration）
```bash
npm run db:migrate:remote
```

### 4. 設定首次初始化密鑰 (`SETUP_SECRET`)
為防止剛部署完成時被陌生人搶先初始化，請設定一組只有你知道的密鑰：
```bash
npx wrangler secret put SETUP_SECRET
```

### 5. 建置並部署（前端 PWA + 後端 API + Cron 排程一次完成）
```bash
npm run deploy
```
部署完成後開啟 `https://personal-finance-pwa.<你的子網域>.workers.dev`：
1. 輸入剛剛設定的 `SETUP_SECRET` 與你自訂的主密碼完成初始化。
2. 在 iPhone Safari 開啟該網址 → 底部「分享」→ **「加入主畫面」**。
3. 進入右上角「安全設定」一鍵綁定 **Face ID / Touch ID Passkey**，並可選擇開啟離線 PIN 鎖。

### 6.（選用）台股即時報價轉接
證交所即時行情會拒絕來自 Cloudflare Workers 的請求，沒設定時台股報價改用 Yahoo Finance（約延遲 20 分鐘）。
若要即時報價，請依 [`docs/TWSE_MIS_PROXY.md`](docs/TWSE_MIS_PROXY.md) 部署 Google Apps Script 轉接，並設定 `TWSE_MIS_PROXY_URL`、`TWSE_MIS_PROXY_KEY` 兩個 secret。


### 7.（選用）連接 AI 助理（MCP）
讓家庭成員用自己的 AI 助理查詢自己的帳務，只能讀取。預設關閉，開放後財務資料會傳送給使用者選擇的 AI 服務。

```bash
# 開放：出現提示時輸入 true（只有剛好是 true 才算開啟）
npx wrangler secret put MCP_ENABLED

# 關閉：AI 助理立即無法查詢，使用者仍可撤銷權杖
npx wrangler secret delete MCP_ENABLED
```

開放後，每個人在 App 的「設定 → 連接 AI 助理（MCP）→ 管理連線」建立自己的權杖，再依畫面上的指令或網址連接；詳細步驟在 App 的使用指南。

- 每個權杖每分鐘最多 60 次要求。每天的讀取量上限為每人 100 萬列、全部合計 200 萬列（D1 免費方案每天 500 萬列，與 App 共用），台灣時間早上 8 點重設。
- 變更或重設主密碼、停用帳號時，該帳號的權杖會全部撤銷。

---

## 從原本 Google Sheets 遷移資料（支援全部 5 大分頁自動辨識）

1. 在原本的 Google Sheet 依序切換以下分頁 → **檔案 > 下載 > 逗號分隔值 (.csv)**：
   - `CashFlow_Log`（收支流水帳）
   - `Recurring_Config`（薪資 / 房貸 / 投資 / 訂閱固定扣款）
   - `Annual_Sinking_Fund`（不定期稅金與大額攤提）
   - `Assets_Liabilities`（資產負債表）
   - `NetWorth_History`（每月淨資產歷史快照）
2. 打開新的 PWA → 點右上角 **安全 / 資料中心** 盾牌圖示 → **匯入原 Google Sheets CSV（可多選 5 分頁）**，一次多選剛下載的 `.csv` 檔即可自動辨識並完整匯入至 D1。

---

## 忘記主密碼或 PIN 鎖復原指令

- **一般家庭成員忘記密碼**：請管理員於 App 內「帳號、安全與資料備份 → 家庭成員與邀請碼」產生**一次性密碼重置碼**交給對方自行重設（管理員全程無法得知對方密碼）。
- **管理員本機 PIN 鎖復原**：

```bash
# 僅關閉管理員 App PIN 鎖（保留主密碼與所有帳目）
npx wrangler d1 execute finance-db --remote --command "UPDATE users SET pin_enabled = 0, pin_hash = NULL, pin_salt = NULL WHERE id = 'owner';"
```

---

## 自動部署（CD，按一下再上線）

`.github/workflows/deploy.yml`：PR 合併到 `main`、CI 全部通過後，部署會停在「等待核准」。到 GitHub 的 **Actions** 頁面打開該次執行，按 **Review deployments → Approve and deploy** 才會上線。核准後依序執行：

1. 在紀錄中留下 D1 Time Travel 還原點（部署前的 bookmark）
2. 列出並套用尚未執行的資料庫遷移（已套用的自動略過）
3. 部署 Worker 與前端（`wrangler deploy`）
4. 有設定 `PRODUCTION_URL` 時，確認首頁與 `/api/auth/status` 有正常回應

也可以在 Actions 頁面選「Deploy (cloudflare-pwa)」→ **Run workflow** 手動重新部署 `main`，一樣需要核准。

### 第一次設定（只需做一次，請照順序）

> 這個 repo 是公開的。請把金鑰放在 **Environment secrets**，不要放在 Repository secrets：環境裡的金鑰只有在你按下核准後，部署才拿得到。

1. **建立環境與核准規則**：Settings › Environments › **New environment**，名稱輸入 `production`。
   - 勾選 **Required reviewers**，加入自己。
   - **Deployment branches and tags** 選 **Selected branches and tags**，加入 `main`。
2. **新增 Environment secrets**（同一個 `production` 環境頁面）：
   - `CLOUDFLARE_API_TOKEN`：Cloudflare 後台 › My Profile › API Tokens › Create Token，用「Edit Cloudflare Workers」範本，並加上 **Account › D1 › Edit** 權限。
   - `CLOUDFLARE_ACCOUNT_ID`：Cloudflare 後台 Workers 頁面右側的 Account ID。
   - `WRANGLER_TOML`（建議）：把本機 `cloudflare-pwa/wrangler.toml` 的完整內容貼上，部署設定會和你本機完全相同（含自訂網域、預算變數）。
     沒有自訂設定時，也可以改填 `D1_DATABASE_ID`（`wrangler.toml` 裡的 `database_id`），其餘沿用 `wrangler.toml.example`。
3. **（選填）Environment variables**：`PRODUCTION_URL`，例如 `https://你的網域`，用於部署後的網站檢查。

`SETUP_SECRET` 等 Worker 密鑰已經存在 Cloudflare 上，自動部署不會覆蓋。

### 部署出問題時

- 程式退回上一版：`npm run rollback`（或 Cloudflare 後台 › Workers › Deployments）。
- 資料還原：部署紀錄的「Record a D1 Time Travel restore point」步驟有部署前的 bookmark，可用 `npx wrangler d1 time-travel restore finance-db --bookmark=<bookmark>` 還原（詳見下方 D1 Time Travel 說明）。

---

## 部署前備份與快速回滾（Rollback）

若部署新版本後發現異常，系統具備以下多層回滾與復原保護：

### 1. Worker 程式與前端 PWA 一鍵回滾（約 10 秒生效）
Cloudflare Workers 會保留歷次部署快照（含 Static Assets 與後端 API），可隨時列出並回滾到上一個穩定版本：

```bash
cd cloudflare-pwa

# 查看最近部署版本清單（含 Version ID 與部署時間）
npm run deployments

# 一鍵回滾至上一個版本（或指定 Version ID：npx wrangler rollback <VERSION_ID>）
npm run rollback
```

> **為什麼資料庫升級後仍能安全回滾程式？**
> 本專案所有 D1 Migration（如 `0008`、`0009`）皆採**純向後相容的新增欄位設計**（`ADD COLUMN ... NOT NULL DEFAULT ...`），不會刪除或破壞既有欄位，因此舊版 Worker 直接讀取已升級的 D1 資料庫也能正常運作。

> **曾開放「連接 AI 助理（MCP）」時要多做的步驟**
> `v2.64.2` 之前的版本在變更密碼或停用帳號時不會撤銷 MCP 權杖。只要曾回滾到這些版本，不論多久，都要依序處理：
>
> 1. 回滾前先執行 `npx wrangler secret delete MCP_ENABLED`。
> 2. 回滾。日後重新部署新版時，先不要設定 `MCP_ENABLED`。
> 3. 撤銷所有既有權杖：
>    `npx wrangler d1 execute finance-db --remote --command "UPDATE mcp_tokens SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE revoked_at IS NULL"`
> 4. 確認沒有剩餘的有效權杖，結果應為 0：
>    `npx wrangler d1 execute finance-db --remote --command "SELECT COUNT(*) FROM mcp_tokens WHERE revoked_at IS NULL"`
> 5. 重新設定 `MCP_ENABLED`，並請使用者重新建立權杖。

### 2. 部署前建議備份 D1（或 App 內下載 JSON）
重大更新前建議先匯出一份 SQL 備份檔（或於 App 右上角「安全設定 → 下載完整 JSON 備份」）：

```bash
npm run db:backup:remote
```
（會匯出至 `d1-backup.sql`，已列入 `.gitignore` 不會誤提交至 Git）

### 3. D1 Time Travel（資料誤改時間點還原）
若需要把資料庫內容本身還原到特定時間點（免費方案保留最近 7 天、付費方案 30 天）：

```bash
# 查詢某時間點的 bookmark，或直接還原至指定 ISO 時間點
npx wrangler d1 time-travel info finance-db --timestamp="2026-01-01T00:00:00Z"
npx wrangler d1 time-travel restore finance-db --timestamp="2026-01-01T00:00:00Z"
```

