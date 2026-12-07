/**
 * 金流嶼 — 證交所即時行情（TWSE MIS）轉接服務（Google Apps Script Web App）
 *
 * 為什麼需要：mis.twse.com.tw 會拒絕來自 Cloudflare Workers 的請求（正式環境一律 HTTP 520），
 * 所以改由 Google 的網路去查，再把結果回傳給 Worker。沒有部署這個轉接時，台股報價退回 Yahoo Finance（約延遲 20 分鐘）。
 *
 * 部署步驟請見 docs/TWSE_MIS_PROXY.md。重點：
 * - 指令碼屬性（Script Properties）設定 PROXY_KEY = 一組長隨機字串，與 Worker secret TWSE_MIS_PROXY_KEY 相同。
 * - 部署為「網頁應用程式」：執行身分「我」、存取權「所有人」（Worker 無法登入 Google，金鑰負責擋掉其他人）。
 *
 * 安全：
 * - 沒有正確金鑰一律回 { ok: false, error: 'unauthorized' }。
 * - 只接受格式正確的 ex_ch（tse_/otc_ + 股票代號 + .tw），最多 60 筆，只會連到 mis.twse.com.tw。
 * - 只回傳報價需要的欄位，不記錄金鑰。
 *
 * 呼叫方式：GET <部署網址>?key=<PROXY_KEY>&ex_ch=tse_2330.tw|otc_6488.tw
 * 回應：{ ok: true, rtcode, rtmessage, msgArray: [...] } 或 { ok: false, error }
 * （Apps Script 無法設定 HTTP 狀態碼，錯誤一律以 ok: false 表示）
 */

var MIS_BASE_URL = 'https://mis.twse.com.tw/stock/api/getStockInfo.jsp';
var MIS_REFERER = 'https://mis.twse.com.tw/stock/index.jsp';
var EX_CH_RE = /^(tse|otc)_\d{4,6}[A-Z]?\.tw$/;
var MAX_EX_CH = 60;
/** 同一組查詢在幾秒內直接回傳快取，避免短時間重複刷新打爆證交所或 Apps Script 額度 */
var CACHE_SECONDS = 10;
/** 只保留 Worker 判斷報價需要的欄位 */
var KEEP_FIELDS = ['c', 'ex', 'n', 'z', 'y', 'b', 'a', 'o', 't', 'v', 'ip', 'd'];

function doGet(e) {
  var p = (e && e.parameter) || {};
  var expected = PropertiesService.getScriptProperties().getProperty('PROXY_KEY');
  if (!expected || expected.length < 16 || !safeEqual_(String(p.key || ''), expected)) {
    return json_({ ok: false, error: 'unauthorized' });
  }

  var list = String(p.ex_ch || '')
    .split('|')
    .map(function (s) { return s.trim(); })
    .filter(function (s) { return s; });
  if (!list.length || list.length > MAX_EX_CH || !list.every(function (s) { return EX_CH_RE.test(s); })) {
    return json_({ ok: false, error: 'bad_request' });
  }
  var exCh = list.join('|');

  var cache = CacheService.getScriptCache();
  var cacheKey = 'mis:' + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, exCh, Utilities.Charset.UTF_8)
  );
  var cached = cache.get(cacheKey);
  if (cached) return text_(cached);

  try {
    var url = MIS_BASE_URL + '?ex_ch=' + encodeURIComponent(exCh) + '&json=1&delay=0&_=' + Date.now();
    var res = UrlFetchApp.fetch(url, {
      method: 'get',
      muteHttpExceptions: true,
      followRedirects: true,
      headers: { Accept: 'application/json', Referer: MIS_REFERER },
    });
    var status = res.getResponseCode();
    if (status !== 200) return json_({ ok: false, error: 'upstream_http_' + status });

    var body;
    try {
      body = JSON.parse(res.getContentText());
    } catch (parseErr) {
      return json_({ ok: false, error: 'upstream_invalid_json' });
    }
    var msgArray = Array.isArray(body && body.msgArray) ? body.msgArray.map(pick_) : [];
    var out = JSON.stringify({
      ok: true,
      rtcode: body && body.rtcode != null ? String(body.rtcode) : null,
      rtmessage: body && body.rtmessage != null ? String(body.rtmessage) : null,
      msgArray: msgArray,
    });
    if (msgArray.length) cache.put(cacheKey, out, CACHE_SECONDS);
    return text_(out);
  } catch (err) {
    return json_({ ok: false, error: 'upstream_error' });
  }
}

/** 在 Apps Script 編輯器手動執行，確認 Google 這邊連得到證交所（結果看「執行記錄」） */
function testProxy() {
  var key = PropertiesService.getScriptProperties().getProperty('PROXY_KEY');
  if (!key) {
    Logger.log('尚未設定指令碼屬性 PROXY_KEY');
    return;
  }
  var res = doGet({ parameter: { key: key, ex_ch: 'tse_2330.tw|otc_6488.tw' } });
  Logger.log(res.getContent().slice(0, 1000));
}

function pick_(entry) {
  var out = {};
  for (var i = 0; i < KEEP_FIELDS.length; i++) {
    var k = KEEP_FIELDS[i];
    if (entry && entry[k] !== undefined) out[k] = entry[k];
  }
  return out;
}

function safeEqual_(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function json_(obj) {
  return text_(JSON.stringify(obj));
}

function text_(s) {
  return ContentService.createTextOutput(s).setMimeType(ContentService.MimeType.JSON);
}
