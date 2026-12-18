import type { StockScreenshotDraft } from '../../../shared/aiStockTx';
import type { AffordabilityAdviceRequest, AffordabilityChoice } from '../../../shared/aiAffordability';
/**
 * v2.15.0: AI 一句話記帳的前端 API 與上下文（分類、帳戶名稱）。
 */
import type {
  AiAccountRef,
  AiDraftAccount,
  AiQuickEntryAudio,
  AiQuickEntryContext,
  AiQuickEntryImage,
  AiRawEntry,
} from '../../../shared/aiQuickEntry';
import { resolveAiDefaultAccount } from '../../../shared/aiQuickEntry';
import type { HealthStats } from '../../../shared/aiHealthCheck';
import type { AiCategorizeRequest, AiRawCategoryPick } from '../../../shared/aiCategorize';
import type { PetTalkRequest } from '../../../shared/aiPetTalk';
import type { AiRawLedgerQuery } from '../../../shared/aiLedgerQuery';
import { computeAllSavingsSummary } from '../../../shared/calculations';
import { computeAllCreditCardsSummary } from '../../../shared/creditCard';
import { ALL_CASHFLOW_TYPES } from '../../../shared/constants';
import { getEffectiveCategoriesForType } from '../../../shared/validation';
import { resolveActiveLedger } from './ledgerUi';
import { getTodayYmd } from './logTab';
import type { UiContext } from './state';

export interface AiStatus {
  /** 伺服器有設定 AI_KEY_ENCRYPTION_KEY */
  available: boolean;
  /** 這個帳號已存了自己的 Gemini 金鑰 */
  configured: boolean;
  keyHint: string | null;
  model: string;
  defaultModel: string;
  usedToday: number;
  dailyLimit: number;
}

export interface QuickEntryResponse {
  entries: AiRawEntry[];
  /** v2.73.0（Pkg V1）：錄音記帳時 AI 聽到的內容 */
  heard?: string;
  usedToday: number;
  dailyLimit: number;
}

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('需要網路連線才能使用 AI 記帳');
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new AiApiError(data.error === 'AUTH_REQUIRED' ? '請先重新登入' : data.error || 'AI 記帳失敗', res.status);
  }
  return data;
}

/** v2.70.0: 帶 HTTP 狀態碼的錯誤（AI 補分類要分辨「額度用完」） */
export class AiApiError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

export interface AiCategorizeResponse {
  picks: AiRawCategoryPick[];
  decisionUsedToday: number;
  decisionDailyLimit: number;
}

/** v2.70.0（Pkg AC1）：請 Gemini Decision 從現有分類中挑（req 必須先經過 sanitizeCategorizeRequest） */
export const requestAiCategorize = (req: AiCategorizeRequest) =>
  api<AiCategorizeResponse>('POST', '/api/ai/categorize', req);

export function requestAffordabilityAdvice(body: AffordabilityAdviceRequest) {
  return api<{ recommendation: AffordabilityChoice; comment: string; usedToday: number; dailyLimit: number }>(
    'POST', '/api/ai/affordability', body
  );
}

export function requestStockScreenshot(image: AiQuickEntryImage) {
  return api<{ transactions: StockScreenshotDraft[]; usedToday: number; dailyLimit: number }>(
    'POST', '/api/ai/stock-tx', { image }
  );
}

export const fetchAiStatus = () => api<AiStatus>('GET', '/api/ai/status');
export const saveAiKey = (apiKey: string, model: string) =>
  api<{ ok: true; keyHint: string; model: string }>('PUT', '/api/ai/key', { apiKey, model });
export const deleteAiKey = () => api<{ ok: true }>('DELETE', '/api/ai/key');
export const requestLedgerQuery = (question: string, context: AiQuickEntryContext) =>
  api<{ query: AiRawLedgerQuery; usedToday: number; dailyLimit: number }>('POST', '/api/ai/ledger-query', { question, context });
export const requestHealthCheck = (stats: HealthStats) =>
  api<{ report: unknown; usedToday: number; dailyLimit: number }>('POST', '/api/ai/health-check', { stats });
export const requestPetTalk = (req: PetTalkRequest) =>
  api<{ lines: string[]; usedToday: number; dailyLimit: number }>('POST', '/api/ai/pet-talk', req);
export const requestMeterRead = (image: AiQuickEntryImage, hint: string) =>
  api<{ reading: unknown; usedToday: number; dailyLimit: number }>('POST', '/api/ai/meter-read', { image, hint });
/** 附件：一張照片，或（v2.73.0）一段錄音 */
export type QuickEntryAttachment = { image: AiQuickEntryImage } | { audio: AiQuickEntryAudio };

export const requestQuickEntry = (text: string, context: AiQuickEntryContext, attachment?: QuickEntryAttachment) =>
  api<QuickEntryResponse>('POST', '/api/ai/quick-entry', { text, ...(attachment || {}), context });

export interface AiFormContext {
  request: AiQuickEntryContext;
  accounts: AiDraftAccount[];
  defaultAccountId: string | null;
}

/** 目前帳本的分類與可連結帳戶（活存、信用卡）；只有名稱會送去 Gemini，id 留在這台裝置對應 */
export function buildAiFormContext(ctx: UiContext): AiFormContext {
  const snap = ctx.engine.getSnapshot();
  const ledgerId = resolveActiveLedger(ctx).id;
  const savings = computeAllSavingsSummary(
    snap.assetItems,
    snap.cashflowLogs,
    snap.savingsAdjustments || [],
    snap.settings,
    ledgerId
  );
  const cards = computeAllCreditCardsSummary(
    snap.assetItems,
    snap.cashflowLogs,
    snap.savingsAdjustments || [],
    snap.installmentPlans || [],
    snap.settings,
    ledgerId
  );
  const accounts: AiDraftAccount[] = [
    ...savings.accounts.map((a) => ({ id: a.account.id, name: a.account.itemName, kind: '活存' as const })),
    ...cards.cards.map((c) => ({ id: c.card.id, name: c.card.itemName, kind: '信用卡' as const })),
  ];
  const categoriesByType: Record<string, string[]> = {};
  for (const t of ALL_CASHFLOW_TYPES) categoriesByType[t] = getEffectiveCategoriesForType(t, snap.settings.customCategories);
  return {
    request: {
      today: getTodayYmd(),
      categoriesByType,
      accounts: accounts.map((a): AiAccountRef => ({ name: a.name, kind: a.kind })),
    },
    accounts,
    // v2.37.0: 沒提到付款方式時，跟記帳表單目前選的連動帳戶一樣（含「不連動」）
    defaultAccountId: resolveAiDefaultAccount(
      ctx.state.logLinkedAccountId, ctx.state.logLinkedAccountTouched, accounts, savings.defaultAccountId ?? null
    ),
  };
}
