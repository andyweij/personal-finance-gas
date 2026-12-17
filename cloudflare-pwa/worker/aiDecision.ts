/**
 * v2.70.0（Pkg AC1）：Google Decisions API（Gemini Decision 模型）的 Worker 端。
 * 規格：docs/SDD_ai_category_fallback.md §3.1
 *
 * - 端點 POST {GEMINI_BASE}/decisions，和其他 AI 功能用同一把使用者的 Gemini 金鑰（x-goog-api-key）。
 * - 只能用 Decision 系列模型（AI_DECISION_MODEL，預設 gemini-decision-2），不讀使用者在設定裡選的生成模型。
 * - 每日次數另外計算：ai_usage 的 day 欄位用「YYYY-MM-DD#decide」，不需要 migration，也不占 AI_DAILY_LIMIT。
 */
import { AiError, GEMINI_BASE, normalizeModelName } from './ai';
import type { DecisionChoiceQuestion } from '../shared/aiCategorize';

export const DEFAULT_DECISION_MODEL = 'gemini-decision-2';
export const DEFAULT_AI_DECISION_DAILY_LIMIT = 300;
const DEFAULT_DECISION_TIMEOUT_MS = 10_000;

export interface AiDecisionEnv {
  AI_DECISION_MODEL?: string;
  AI_DECISION_DAILY_LIMIT?: string;
}

export function defaultDecisionModel(env: AiDecisionEnv): string {
  return normalizeModelName(env.AI_DECISION_MODEL) || DEFAULT_DECISION_MODEL;
}

export function aiDecisionDailyLimit(env: AiDecisionEnv): number {
  const n = Number(env.AI_DECISION_DAILY_LIMIT);
  return Number.isInteger(n) && n > 0 ? Math.min(n, 100_000) : DEFAULT_AI_DECISION_DAILY_LIMIT;
}

/** ai_usage 裡分類請求那一列的 day 值 */
export function decisionUsageDay(day: string): string {
  return `${day}#decide`;
}

/** Decisions API 的錯誤本文：error.code 可能是字串（safety 等）或 HTTP 數字 */
type DecisionErrorBody = { error?: { code?: unknown; status?: unknown; message?: unknown } };

const SAFETY_CODES = new Set(['safety', 'prohibited_content', 'blocklist', 'image_safety', 'content_blocked']);

export function decisionErrorFrom(httpStatus: number, body: DecisionErrorBody): AiError {
  const code = String(body.error?.code ?? '');
  const status = String(body.error?.status ?? '');
  const message = String(body.error?.message ?? '');
  if (httpStatus === 400 && SAFETY_CODES.has(code)) {
    return new AiError('這個品名被 AI 的安全過濾擋下，請自己選分類。', 400);
  }
  if (httpStatus === 400 && /API_KEY_INVALID|API key not valid/i.test(`${status} ${message}`)) {
    return new AiError('Gemini 金鑰無效，請確認是否貼錯。', 400);
  }
  if (httpStatus === 400) return new AiError('AI 分類請求格式不符，請回報問題。', 502);
  if (httpStatus === 401 || httpStatus === 403) {
    return new AiError('這把 Gemini 金鑰沒有使用權限（請確認已啟用 Generative Language API）。', 403);
  }
  if (httpStatus === 404) return new AiError('你的 Gemini 金鑰目前無法使用 AI 分類模型。', 404);
  if (httpStatus === 429) return new AiError('Gemini 額度用完或太頻繁了，請稍後再試。', 429);
  return new AiError(`Gemini 暫時無法使用（${httpStatus}），請稍後再試。`, 502);
}

export interface DecisionResult {
  /** 原樣的 answers（由呼叫端的純函式驗證） */
  answers: unknown;
  tokens: number;
}

/** 呼叫一次 Decisions API */
export async function geminiDecide(
  apiKey: string,
  model: string,
  opts: {
    input: string;
    questions: Record<string, DecisionChoiceQuestion>;
    /** 寫在 log 裡分辨是哪個功能（不含使用者內容） */
    label?: string;
    timeoutMs?: number;
  },
  fetchImpl: typeof fetch = fetch
): Promise<DecisionResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_DECISION_TIMEOUT_MS;
  const startedAt = Date.now();
  const questionCount = Object.keys(opts.questions).length;
  // 只記錄功能、模型、耗時、題數與 token 數，不記錄送出或回傳的內容
  const log = (fields: Record<string, unknown>) =>
    console.log(
      '[ai]',
      JSON.stringify({ label: opts.label || 'decide', model, ms: Date.now() - startedAt, questions: questionCount, ...fields })
    );

  let res: Response;
  try {
    res = await fetchImpl(`${GEMINI_BASE}/decisions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({ model, input: opts.input, questions: opts.questions }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      log({ outcome: 'timeout' });
      throw new AiError(`Gemini 超過 ${Math.round(timeoutMs / 1000)} 秒沒有回應，請稍後再試。`, 502);
    }
    log({ outcome: 'network_error', error: name || 'unknown' });
    throw new AiError('連不上 Gemini，請稍後再試。', 502);
  }

  const body = (await res.json().catch(() => ({}))) as DecisionErrorBody & {
    answers?: unknown;
    usage?: { total_tokens?: unknown };
  };
  if (!res.ok) {
    // 錯誤說明只描述請求本身（例如超過哪個上限），不含使用者內容；截斷後記下來
    log({
      outcome: 'http_error',
      status: res.status,
      code: String(body.error?.code ?? ''),
      error: String(body.error?.message ?? '').slice(0, 300),
    });
    throw decisionErrorFrom(res.status, body);
  }
  const tokens = Number(body.usage?.total_tokens) || 0;
  log({ outcome: 'ok', tokens });
  if (!body.answers || typeof body.answers !== 'object') {
    throw new AiError('Gemini 沒有回傳分類結果，請再試一次。', 502);
  }
  return { answers: body.answers, tokens };
}
