/**
 * v2.15.0: AI 一句話記帳（Google Gemini）的伺服器端。
 *
 * - 每個帳號用自己的 Gemini API 金鑰：存進 D1 前以 AES-GCM 加密（主金鑰是 Worker secret AI_KEY_ENCRYPTION_KEY，
 *   附加資料綁 user id），之後只回傳末四碼，不會再把完整金鑰交給瀏覽器。
 * - 呼叫 Gemini 時要求固定的 JSON 結構（responseSchema），只轉發結構化的草稿；寫入帳本仍由前端確認後走一般記帳流程。
 * - 每人每天的呼叫次數上限：AI_DAILY_LIMIT（預設 60）。
 */
import {
  GEMINI_QUICK_ENTRY_SCHEMA,
  buildQuickEntrySystemPrompt,
  parseGeminiEntries,
  parseGeminiHeard,
  type AiQuickEntryRequest,
  type AiRawEntry,
} from '../shared/aiQuickEntry';
import { base64UrlDecode, base64UrlEncode } from './webPush';

export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
export const DEFAULT_AI_DAILY_LIMIT = 60;
export const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const enc = new TextEncoder();
const dec = new TextDecoder();

export interface AiEnv {
  AI_KEY_ENCRYPTION_KEY?: string;
  AI_DAILY_LIMIT?: string;
  AI_GEMINI_MODEL?: string;
}

/** 用戶看得懂的錯誤（帶 HTTP 狀態碼） */
export class AiError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 429 | 502 | 503 = 400
  ) {
    super(message);
  }
}

export function aiDailyLimit(env: AiEnv): number {
  const n = Number(env.AI_DAILY_LIMIT);
  return Number.isInteger(n) && n > 0 ? Math.min(n, 10_000) : DEFAULT_AI_DAILY_LIMIT;
}

export function defaultGeminiModel(env: AiEnv): string {
  return normalizeModelName(env.AI_GEMINI_MODEL) || DEFAULT_GEMINI_MODEL;
}

/** "models/gemini-x" or "gemini-x" → "gemini-x"; only safe characters */
export function normalizeModelName(raw: unknown): string {
  const s = String(raw ?? '')
    .trim()
    .replace(/^models\//, '');
  return /^[a-z0-9][a-z0-9.\-]{1,62}$/i.test(s) ? s : '';
}

/**
 * Catches an incomplete paste only; Google decides whether the key is valid. Newer AI Studio keys start with "AQ."
 * (older ones with "AIza"), so a dot is allowed and no prefix is required.
 */
export function isPlausibleGeminiKey(key: string): boolean {
  return /^[A-Za-z0-9_.\-]{20,256}$/.test(key);
}

async function encryptionKey(env: AiEnv): Promise<CryptoKey | null> {
  const raw = String(env.AI_KEY_ENCRYPTION_KEY || '').trim();
  if (!raw) return null;
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = base64UrlDecode(raw);
  } catch {
    return null;
  }
  if (bytes.length !== 32) return null;
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function isAiAvailable(env: AiEnv): Promise<boolean> {
  return (await encryptionKey(env)) !== null;
}

export async function encryptApiKey(env: AiEnv, userId: string, apiKey: string): Promise<{ cipher: string; iv: string }> {
  const key = await encryptionKey(env);
  if (!key) throw new AiError('伺服器尚未設定 AI 加密金鑰（AI_KEY_ENCRYPTION_KEY）。', 503);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(`ai-key:${userId}`) },
    key,
    enc.encode(apiKey)
  );
  return { cipher: base64UrlEncode(new Uint8Array(cipher)), iv: base64UrlEncode(iv) };
}

export async function decryptApiKey(env: AiEnv, userId: string, cipher: string, iv: string): Promise<string> {
  const key = await encryptionKey(env);
  if (!key) throw new AiError('伺服器尚未設定 AI 加密金鑰（AI_KEY_ENCRYPTION_KEY）。', 503);
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64UrlDecode(iv), additionalData: enc.encode(`ai-key:${userId}`) },
      key,
      base64UrlDecode(cipher)
    );
    return dec.decode(plain);
  } catch {
    throw new AiError('讀不到你儲存的金鑰（伺服器的加密金鑰可能換過了），請重新輸入 Gemini 金鑰。', 400);
  }
}

/* ------------------------------------------------------------------ D1 */

export interface AiKeyRow {
  user_id: string;
  key_cipher: string;
  key_iv: string;
  key_hint: string;
  model: string;
  updated_at: string;
}

export async function getAiKeyRow(db: D1Database, userId: string): Promise<AiKeyRow | null> {
  return db
    .prepare('SELECT user_id, key_cipher, key_iv, key_hint, model, updated_at FROM ai_keys WHERE user_id = ?')
    .bind(userId)
    .first<AiKeyRow>();
}

export async function saveAiKey(
  db: D1Database,
  env: AiEnv,
  userId: string,
  apiKey: string,
  model: string,
  now = new Date()
): Promise<void> {
  const { cipher, iv } = await encryptApiKey(env, userId, apiKey);
  const iso = now.toISOString();
  await db
    .prepare(
      `INSERT INTO ai_keys (user_id, provider, key_cipher, key_iv, key_hint, model, created_at, updated_at)
       VALUES (?, 'gemini', ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET key_cipher = excluded.key_cipher, key_iv = excluded.key_iv,
         key_hint = excluded.key_hint, model = excluded.model, updated_at = excluded.updated_at`
    )
    .bind(userId, cipher, iv, apiKey.slice(-4), model, iso, iso)
    .run();
}

export async function deleteAiKey(db: D1Database, userId: string): Promise<void> {
  await db.prepare('DELETE FROM ai_keys WHERE user_id = ?').bind(userId).run();
}

export async function getAiUsage(db: D1Database, userId: string, day: string): Promise<number> {
  const row = await db
    .prepare('SELECT requests FROM ai_usage WHERE user_id = ? AND day = ?')
    .bind(userId, day)
    .first<{ requests: number }>();
  return row?.requests ?? 0;
}

/** Counts one request before calling Gemini; throws 429 once the daily limit is used up. */
export async function reserveAiRequest(db: D1Database, userId: string, day: string, limit: number): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO ai_usage (user_id, day, requests, tokens) VALUES (?, ?, 1, 0)
       ON CONFLICT(user_id, day) DO UPDATE SET requests = ai_usage.requests + 1
       RETURNING requests`
    )
    .bind(userId, day)
    .first<{ requests: number }>();
  const used = row?.requests ?? 1;
  if (used > limit) throw new AiError(`今天的 AI 使用次數已達上限（${limit} 次），明天再試。`, 429);
  return used;
}

export async function addAiTokens(db: D1Database, userId: string, day: string, tokens: number): Promise<void> {
  if (!Number.isFinite(tokens) || tokens <= 0) return;
  await db
    .prepare('UPDATE ai_usage SET tokens = tokens + ? WHERE user_id = ? AND day = ?')
    .bind(Math.round(tokens), userId, day)
    .run();
}

/* ------------------------------------------------------------------ Gemini */

type GeminiErrorBody = { error?: { status?: string; message?: string } };

async function geminiError(res: Response): Promise<AiError> {
  return geminiErrorFrom(res, (await res.json().catch(() => ({}))) as GeminiErrorBody);
}

function geminiErrorFrom(res: Response, body: GeminiErrorBody): AiError {
  const status = body.error?.status || '';
  const message = body.error?.message || '';
  if (res.status === 400 && /API_KEY_INVALID|API key not valid/i.test(`${status} ${message}`)) {
    return new AiError('Gemini 金鑰無效，請確認是否貼錯。', 400);
  }
  if (res.status === 401 || res.status === 403) {
    return new AiError('這把 Gemini 金鑰沒有使用權限（請確認已啟用 Generative Language API）。', 403);
  }
  if (res.status === 404) return new AiError('找不到這個 Gemini 模型，請到設定換一個模型名稱。', 404);
  if (res.status === 429) return new AiError('Gemini 額度用完或太頻繁了，請稍後再試。', 429);
  return new AiError(`Gemini 暫時無法使用（${res.status}），請稍後再試。`, 502);
}

/** Checks that the key works with this model (reads the model's info; costs no tokens). */
export async function verifyGeminiKey(apiKey: string, model: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  let res: Response;
  try {
    res = await fetchImpl(`${GEMINI_BASE}/models/${encodeURIComponent(model)}`, {
      headers: { 'x-goog-api-key': apiKey },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new AiError('連不上 Gemini，請稍後再試。', 502);
  }
  if (!res.ok) throw await geminiError(res);
}

export interface GeminiJsonResult {
  text: string;
  tokens: number;
}

function geminiErrorSummary(body: GeminiErrorBody): string {
  return `${body.error?.status || ''} ${body.error?.message || ''}`.trim().slice(0, 300);
}

export type GeminiThinking = 'low' | 'minimal';

/**
 * 這些短的結構化任務不需要長時間思考。依序嘗試的思考設定（模型不接受前一個時換下一個，都不接受就不帶設定）：
 * - 2.5 Flash 可以完全關掉（thinkingBudget 0）
 * - Gemini 3 系列不能關：預設會想很久（AI 記帳因此超過 30 秒），改用 low；
 *   `minimal` 更快（拍照記帳用），不支援 minimal 的模型退回 low
 * 其他模型維持預設。
 */
export function geminiThinkingConfigs(model: string, thinking: GeminiThinking = 'low'): Array<Record<string, unknown>> {
  if (/^gemini-2\.5-flash/.test(model)) return [{ thinkingBudget: 0 }];
  if (/^gemini-3/.test(model)) {
    return thinking === 'minimal' ? [{ thinkingLevel: 'minimal' }, { thinkingLevel: 'low' }] : [{ thinkingLevel: 'low' }];
  }
  return [];
}

/** One structured-JSON call to Gemini (the shared part of every AI feature). */
export async function geminiGenerateJson(
  apiKey: string,
  model: string,
  opts: {
    system: string; parts: Array<Record<string, unknown>>; schema: unknown; timeoutMs?: number; temperature?: number;
    /** 寫在 log 裡分辨是哪個功能（不含使用者內容） */
    label?: string;
    maxOutputTokens?: number;
    /** 思考程度，預設 low（見 geminiThinkingConfigs） */
    thinking?: GeminiThinking;
  },
  fetchImpl: typeof fetch = fetch
): Promise<GeminiJsonResult> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const startedAt = Date.now();
  // 只記錄功能、模型、耗時、結束原因與 token 數，不記錄送出或回傳的內容
  const log = (fields: Record<string, unknown>) =>
    console.log('[ai]', JSON.stringify({ label: opts.label || 'ai', model, ms: Date.now() - startedAt, ...fields }));
  const body = {
    systemInstruction: { parts: [{ text: opts.system }] },
    contents: [{ role: 'user', parts: opts.parts }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: opts.schema,
      temperature: opts.temperature ?? 0.1,
      maxOutputTokens: opts.maxOutputTokens ?? 4096,
    } as Record<string, unknown>,
  };
  const thinkingOptions = geminiThinkingConfigs(model, opts.thinking);
  let thinkingIndex = 0;
  if (thinkingOptions.length) body.generationConfig.thinkingConfig = thinkingOptions[0];
  const send = () =>
    // 串流：逾時時也能知道 Gemini 是遲遲沒開始回應，還是一直輸出停不下來
    fetchImpl(`${GEMINI_BASE}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  let res: Response;
  try {
    res = await send();
    // 模型不接受這組思考設定時，換下一組重送；都不接受就拿掉設定（模型名稱是使用者自己填的，新模型的參數可能不同）
    while (res.status === 400 && body.generationConfig.thinkingConfig) {
      const errBody = (await res.clone().json().catch(() => ({}))) as GeminiErrorBody;
      if (!/thinking/i.test(errBody.error?.message || '')) break;
      thinkingIndex += 1;
      const next = thinkingOptions[thinkingIndex];
      log({
        outcome: next ? 'retry_with_next_thinking_config' : 'retry_without_thinking_config',
        error: geminiErrorSummary(errBody),
      });
      if (next) body.generationConfig.thinkingConfig = next;
      else delete body.generationConfig.thinkingConfig;
      res = await send();
    }
  } catch (err) {
    // 逾時與連不上是兩回事：以前都顯示「逾時」，看不出原因
    const name = err instanceof Error ? err.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      log({ outcome: 'timeout' });
      throw new AiError(`Gemini 超過 ${Math.round(timeoutMs / 1000)} 秒沒有回應，請稍後再試。`, 502);
    }
    log({ outcome: 'network_error', error: name || 'unknown' });
    throw new AiError('連不上 Gemini，請稍後再試。', 502);
  }
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as GeminiErrorBody;
    // Gemini 的錯誤說明（例如回傳格式不被接受）只描述請求本身，不含使用者內容；截斷後記下來
    log({ outcome: 'http_error', status: res.status, error: geminiErrorSummary(errBody) });
    throw geminiErrorFrom(res, errBody);
  }
  let stream: GeminiStreamResult;
  try {
    stream = await readGeminiStream(res, startedAt);
  } catch (err) {
    if (err instanceof GeminiStreamError) {
      const { stats } = err;
      const progress = { firstChunkMs: stats.firstChunkMs, chunks: stats.chunks, chars: stats.chars, outputTokens: stats.outputTokens };
      if (err.reason === 'runaway') {
        log({ outcome: 'runaway', thinking: body.generationConfig.thinkingConfig ?? null, ...progress });
        throw new AiError('AI 回應異常（一直輸出停不下來），請再試一次或換一張照片。', 502);
      }
      if (err.reason === 'timeout') {
        log({ outcome: 'timeout', thinking: body.generationConfig.thinkingConfig ?? null, ...progress });
        throw new AiError(
          stats.firstChunkMs === null
            ? `Gemini 超過 ${Math.round(timeoutMs / 1000)} 秒沒有回應，請稍後再試。`
            : `Gemini 回應太慢（超過 ${Math.round(timeoutMs / 1000)} 秒還沒完成），請稍後再試。`,
          502
        );
      }
      log({ outcome: 'network_error', error: 'stream', ...progress });
      throw new AiError('和 Gemini 的連線中斷了，請稍後再試。', 502);
    }
    throw err;
  }
  const { finishReason, usage, text, blockReason, stats } = stream;
  log({
    outcome: 'ok', thinking: body.generationConfig.thinkingConfig ?? null, finishReason,
    firstChunkMs: stats.firstChunkMs, chunks: stats.chunks, promptTokens: usage.promptTokenCount ?? null,
    outputTokens: usage.candidatesTokenCount ?? null, thoughtsTokens: usage.thoughtsTokenCount ?? null,
  });
  if (blockReason) throw new AiError('Gemini 拒絕處理這段內容，請換個說法。', 400);
  // 輸出被截斷時 JSON 不完整：明確告知，而不是顯示「格式無法解讀」
  if (finishReason === 'MAX_TOKENS') throw new AiError('AI 回應太長被截斷了，請再試一次或把內容拆短一點。', 502);
  if (!text) throw new AiError('Gemini 沒有回傳內容，請再試一次。', 502);
  return { text, tokens: Number(usage.totalTokenCount) || 0 };
}

/* ---------------------------------------------------------------- 串流解析 */

/** 輸出超過這麼多字（或結尾連續空白太長）就當成停不下來，提早中止 */
export const GEMINI_RUNAWAY_CHARS = 40_000;
const GEMINI_RUNAWAY_WHITESPACE = 2_000;

interface GeminiUsage {
  totalTokenCount?: number; promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number;
}

interface GeminiStreamStats {
  /** 收到第一段資料的時間（從開始呼叫起算），沒收到為 null */
  firstChunkMs: number | null;
  chunks: number;
  chars: number;
  outputTokens: number | null;
}

interface GeminiStreamResult {
  text: string;
  finishReason: string;
  usage: GeminiUsage;
  blockReason: string;
  stats: GeminiStreamStats;
}

class GeminiStreamError extends Error {
  constructor(readonly reason: 'timeout' | 'runaway' | 'network', readonly stats: GeminiStreamStats) {
    super(reason);
  }
}

type GeminiChunk = {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> }; finishReason?: string }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: GeminiUsage;
};

/** 讀 `streamGenerateContent?alt=sse` 的回應：每個事件是一行 `data: {...}`，內容是一段 GenerateContentResponse。 */
async function readGeminiStream(res: Response, startedAt: number): Promise<GeminiStreamResult> {
  const stats: GeminiStreamStats = { firstChunkMs: null, chunks: 0, chars: 0, outputTokens: null };
  let text = '';
  let finishReason = '';
  let blockReason = '';
  let usage: GeminiUsage = {};
  const handle = (payload: string) => {
    let chunk: GeminiChunk;
    try {
      chunk = JSON.parse(payload) as GeminiChunk;
    } catch {
      return;
    }
    handleChunk(chunk);
  };
  const handleChunk = (chunk: GeminiChunk) => {
    stats.chunks += 1;
    if (stats.firstChunkMs === null) stats.firstChunkMs = Date.now() - startedAt;
    if (chunk.promptFeedback?.blockReason) blockReason = chunk.promptFeedback.blockReason;
    if (chunk.usageMetadata) {
      usage = chunk.usageMetadata;
      stats.outputTokens = usage.candidatesTokenCount ?? stats.outputTokens;
    }
    const candidate = chunk.candidates?.[0];
    if (candidate?.finishReason) finishReason = candidate.finishReason;
    for (const part of candidate?.content?.parts || []) {
      if (!part.thought && part.text) text += part.text;
    }
    stats.chars = text.length;
  };

  /** 不是 SSE（沒有 `data:` 行）時，當成整包 JSON：一段回應，或沒帶 alt=sse 時的回應陣列 */
  const handleWhole = (raw: string) => {
    try {
      const data = JSON.parse(raw) as GeminiChunk | GeminiChunk[];
      for (const chunk of Array.isArray(data) ? data : [data]) handleChunk(chunk);
    } catch {
      // 無法解讀：留給呼叫端回報「沒有回傳內容」
    }
  };
  if (!res.body) {
    handleWhole(await res.text().catch(() => ''));
    return { text, finishReason, usage, blockReason, stats };
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let raw = '';
  const flushEvents = (final: boolean) => {
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = final ? '' : events.pop() || '';
    for (const event of events) {
      const data = event
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (data) handle(data);
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const piece = decoder.decode(value, { stream: true });
      buffer += piece;
      if (!stats.chunks) raw += piece;
      flushEvents(false);
      if (text.length > GEMINI_RUNAWAY_CHARS || new RegExp(`\\s{${GEMINI_RUNAWAY_WHITESPACE},}$`).test(text.slice(-GEMINI_RUNAWAY_WHITESPACE - 1))) {
        await reader.cancel().catch(() => undefined);
        throw new GeminiStreamError('runaway', stats);
      }
    }
    const tail = decoder.decode();
    buffer += tail;
    if (!stats.chunks) raw += tail;
    flushEvents(true);
    if (!stats.chunks && raw.trim()) handleWhole(raw.trim());
  } catch (err) {
    if (err instanceof GeminiStreamError) throw err;
    const name = err instanceof Error ? err.name : '';
    throw new GeminiStreamError(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network', stats);
  }
  return { text, finishReason, usage, blockReason, stats };
}

export interface QuickEntryResult {
  entries: AiRawEntry[];
  /** v2.73.0（Pkg V1）：錄音記帳時 AI 聽到的內容 */
  heard?: string;
  tokens: number;
}

export async function geminiQuickEntry(
  apiKey: string,
  model: string,
  req: AiQuickEntryRequest,
  fetchImpl: typeof fetch = fetch
): Promise<QuickEntryResult> {
  const r = await geminiGenerateJson(
    apiKey,
    model,
    {
      system: buildQuickEntrySystemPrompt(req.context, { hasImage: Boolean(req.image), hasAudio: Boolean(req.audio) }),
      // image or recording first, then the (optional) hint text
      parts: [
        ...(req.image ? [{ inlineData: { mimeType: req.image.mimeType, data: req.image.data } }] : []),
        ...(req.audio ? [{ inlineData: { mimeType: req.audio.mimeType, data: req.audio.data } }] : []),
        { text: req.text || (req.audio ? '請依照錄音記帳。' : '請依照圖片記帳。') },
      ],
      schema: GEMINI_QUICK_ENTRY_SCHEMA,
      // 拍照記帳：讀收據較費時，等待上限 60 秒並用最低思考程度（等 Gemini 不算 Worker 的 CPU 時間）
      // 錄音記帳（v2.73.0）：最長 20 秒的錄音，等待上限 45 秒
      timeoutMs: req.image ? 60_000 : req.audio ? 45_000 : 30_000,
      label: req.image ? 'quick-entry-photo' : req.audio ? 'quick-entry-voice' : 'quick-entry',
      thinking: req.image ? 'minimal' : 'low',
    },
    fetchImpl
  );
  // 只有錄音記帳才回傳聽到的內容（不寫進記錄）
  const heard = req.audio ? parseGeminiHeard(r.text) : undefined;
  return { entries: parseGeminiEntries(r.text), ...(heard ? { heard } : {}), tokens: r.tokens };
}
