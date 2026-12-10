# 證交所即時行情轉接（Google Apps Script）

v2.44.0 起，台股即時報價可以透過 Google Apps Script 轉接取得。

## 為什麼需要

證交所即時行情（`mis.twse.com.tw`）會拒絕來自 Cloudflare Workers 的請求。2026-12-07 盤中實測：

- 現況請求、改帶瀏覽器標頭、先取 cookie 再查，三種方式都回 HTTP 520。
- 證交所網站、證交所開放資料、Yahoo 都能正常連線，只有即時行情主機擋了 Workers。

沒有轉接時，台股報價只能退回 Yahoo Finance，Yahoo 官方標示的台股報價延遲為 20 分鐘。轉接服務跑在 Google 的網路上，Worker 改向它查詢，它再去問證交所。

## 運作方式

- 每次刷新股價時，Worker 會把這次要查的所有台股合成一次請求，送到 Apps Script（每 50 檔一批）。
- Apps Script 查證交所後，回傳與證交所相同格式的報價。
- Worker 判斷報價的規則不變：盤前、收盤集合競價、尚無成交等情況，一樣改用 Yahoo。
- 轉接失敗時（未授權、證交所錯誤、逾時等），本次刷新的台股全部改用 Yahoo，日誌會記一行 `reason=proxy_…`。
- 沒設定轉接時，行為與 v2.43.1 相同。

## 設定步驟

### 1. 產生一組金鑰

產生一組長隨機字串，至少 16 字，建議 32 字以上。例如：

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

這組金鑰等一下會設定在兩個地方，不要貼到聊天、issue 或 commit 裡。

### 2. 建立 Apps Script 專案

1. 到 https://script.google.com 按「新專案」，取一個名稱，例如「TWSE MIS Proxy」。
2. 刪掉編輯器裡的預設內容，貼上 `cloudflare-pwa/scripts/twse-mis-proxy.gs` 的全部內容，按儲存。
3. 左側「專案設定」（齒輪）→「指令碼屬性」→「新增指令碼屬性」：
   - 屬性：`PROXY_KEY`
   - 值：第 1 步產生的金鑰
4. 回到編輯器，上方函式選單選 `testProxy` 按「執行」。第一次會要求授權，照畫面允許。
5. 打開「執行記錄」，應該會看到 `"ok":true` 和 `msgArray` 裡的報價資料。
   - 如果看到 `upstream_http_…` 或 `upstream_error`，代表 Google 這邊也連不到證交所，這個方案不可行，請停在這裡。

### 3. 部署為網頁應用程式

1. 右上「部署」→「新增部署作業」→ 類型選「網頁應用程式」。
2. 設定：
   - 執行身分：**我**
   - 存取權：**所有人**（Worker 無法登入 Google，存取由金鑰把關）
3. 按「部署」，複製「網頁應用程式網址」（`https://script.google.com/macros/s/…/exec`）。

之後修改程式時，要用「管理部署作業」→ 編輯 →「新版本」重新部署，網址不會變。

### 4. 設定 Worker secrets

在 `cloudflare-pwa` 資料夾執行，依提示貼上值：

```bash
npx wrangler secret put TWSE_MIS_PROXY_URL
```

```bash
npx wrangler secret put TWSE_MIS_PROXY_KEY
```

secret 設定後立即生效，不用重新部署。如果還沒部署 v2.44.0，要先部署新版程式。

### 5. 確認

盤中在 App 刷新股價，到 Cloudflare Workers Logs 確認：

- 不再出現 `TWSE MIS returned no usable quote (reason=http_520)`。
- 若出現 `reason=proxy_unauthorized`：兩邊的金鑰不一致。
- 若出現 `reason=proxy_upstream_http_…`：Google 這邊連證交所失敗，台股會自動改用 Yahoo。

## 上櫃除權息預告（v2.58.0，Pkg J2）

同一個中繼也負責抓櫃買中心（TPEx）的除權息預告，因為 `www.tpex.org.tw` 同樣擋 Cloudflare Workers。Worker 每天台北 06:00 帶 `dataset=tpex_exright_prepost` 呼叫一次。

- **要重新部署 Apps Script 才會生效**：到 Apps Script「部署 → 管理部署作業 → 編輯 → 新版本」，貼上最新的 `scripts/twse-mis-proxy.gs`。網址與金鑰不變。
- **沒有重新部署時**：舊版中繼不認得 `dataset`，Worker 視為「不支援上櫃」；上市的除息資料與即時報價都不受影響。
- **沒有設定中繼時**：不抓上櫃。股票頁的「近期除息」對管理員註明需要設定這個轉接服務並附上本文件連結；一般成員只看到「上櫃股票的除息資料暫時無法取得」。
- **安全**：`dataset` 只接受白名單裡的固定網址（目前只有櫃買中心除權息預告），不跟隨轉址，不能當通用代理。
- 在 Apps Script 編輯器執行 `testProxy()`，執行記錄的後半段會顯示 TPEx 預告表的開頭，可用來確認連線。

## 安全與額度

- **網址與金鑰都存成 Worker secret**：不放在 `wrangler.toml`，也不送到前端。Worker 日誌只記錄原因，不記錄請求網址。
- **Apps Script 端的檢查**：沒有正確金鑰一律拒絕。只接受格式正確的股票代號，最多 60 筆，而且只會連到 `mis.twse.com.tw`，不能被拿來當通用代理。
- **金鑰外洩時**：在 Apps Script 改 `PROXY_KEY`，再重新設定 `TWSE_MIS_PROXY_KEY` 即可。
- **快取**：同一組查詢 10 秒內會直接回傳快取，減少重複請求。
- **額度**：Apps Script 一般帳號每天的 UrlFetch 上限為數萬次等級，以每次刷新 1 次請求計算，個人使用遠低於上限；以 Google 官方配額頁為準。

## 停用

刪除 Worker secrets 即可恢復成直接改用 Yahoo：

```bash
npx wrangler secret delete TWSE_MIS_PROXY_URL
```

```bash
npx wrangler secret delete TWSE_MIS_PROXY_KEY
```
