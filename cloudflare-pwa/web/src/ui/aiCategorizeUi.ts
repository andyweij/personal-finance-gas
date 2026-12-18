/**
 * v2.70.0（Pkg AC1）：記帳表單的 AI 補分類 —— 請求、快取與額度狀態（畫面在 logTab.ts）。
 * 規格：docs/SDD_ai_category_fallback.md §3.5
 *
 * - 同一個「類型 + 品名 + 分類清單」只問一次：結果（包含「猜不出來」）存在記憶體，最多 200 筆，重新開啟 App 後清空。
 * - 同一個問題還在等回應時，重複的呼叫共用同一個請求。
 * - 分類額度用完（429）後，這次開啟 App 期間不再自動請求。
 * - 任何錯誤都回傳 null：分類建議只是輔助，失敗時安靜退回手動選擇。
 */
import {
  AI_CATEGORIZE_MAX_ITEMS,
  normalizeAiCategoryPicks,
  sanitizeCategorizeRequest,
  type AiCategorizeItem,
  type AiCategoryPick,
} from '../../../shared/aiCategorize';
import { normalizeForMatch } from '../../../shared/categoryRules';
import { AiApiError, requestAiCategorize } from './aiClient';
import { isAiQuickEntryReady } from './aiUi';

const CACHE_MAX = 200;
const FORM_KEY = 'form';

const cache = new Map<string, AiCategoryPick | null>();
const inFlight = new Map<string, Promise<AiCategoryPick | null>>();
let quotaExhausted = false;

/** 這個帳號現在可以請 AI 補分類（有設定 AI、在線上、這次沒有用完額度） */
export function canAiSuggestCategory(): boolean {
  return isAiQuickEntryReady() && !quotaExhausted && navigator.onLine !== false;
}

function cacheKey(type: string, itemName: string, categories: readonly string[]): string {
  return `${type}\u0000${normalizeForMatch(itemName)}\u0000${categories.join('\u0001')}`;
}

function remember(key: string, value: AiCategoryPick | null): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/**
 * 請 AI 從 `categories`（目前類型的分類）中替 `itemName` 挑一個。
 * 回傳 null 表示沒有可用的建議（猜不出來、錯誤或不能使用 AI）。
 */
export function suggestCategoryByAi(
  type: string,
  itemName: string,
  categories: readonly string[]
): Promise<AiCategoryPick | null> {
  const name = itemName.trim();
  if (!name || categories.length < 2) return Promise.resolve(null);
  const key = cacheKey(type, name, categories);
  if (cache.has(key)) return Promise.resolve(cache.get(key) ?? null);
  const pending = inFlight.get(key);
  if (pending) return pending;
  if (!canAiSuggestCategory()) return Promise.resolve(null);

  let req: ReturnType<typeof sanitizeCategorizeRequest>;
  try {
    req = sanitizeCategorizeRequest({
      items: [{ key: FORM_KEY, itemName: name }],
      types: [type],
      categoriesByType: { [type]: [...categories] },
    });
  } catch {
    return Promise.resolve(null);
  }

  const run = requestAiCategorize(req)
    .then((res) => {
      const pick = normalizeAiCategoryPicks(res.picks, req, { [type]: [...categories] }).find((p) => p.key === FORM_KEY);
      const result = pick && pick.level !== 'none' ? pick : null;
      remember(key, result);
      return result;
    })
    .catch((err: unknown) => {
      if (err instanceof AiApiError && err.status === 429) quotaExhausted = true;
      // 安全過濾擋下的品名換成別的說法也一樣，記住結果避免重複請求；其他錯誤（離線、逾時）不記，之後可以再試
      if (err instanceof AiApiError && err.status === 400) remember(key, null);
      return null;
    })
    .finally(() => {
      inFlight.delete(key);
    });
  inFlight.set(key, run);
  return run;
}

/**
 * v2.72.0（Pkg AC2）：發票匯入的批次分類 —— 使用者按了按鈕才呼叫。
 * 每次最多 AI_CATEGORIZE_MAX_ITEMS 筆，超過時依序分次送出；額度每次請求扣 1。
 * 和表單不同，錯誤會拋出（畫面要告訴使用者）；已經拿到的那幾批照樣回傳在 err.partial。
 * 回傳的 pick 已對照 `categoriesByType` 驗證，level 可能是 'none'。
 */
export class AiBatchError extends Error {
  constructor(
    message: string,
    readonly partial: AiCategoryPick[],
    readonly quota: boolean
  ) {
    super(message);
  }
}

export async function categorizeBatchByAi(
  items: readonly AiCategorizeItem[],
  types: readonly string[],
  categoriesByType: Record<string, string[]>
): Promise<AiCategoryPick[]> {
  const usableTypes = types.filter((t) => (categoriesByType[t] || []).length > 0);
  const cats: Record<string, string[]> = {};
  for (const t of usableTypes) cats[t] = [...categoriesByType[t]];
  const picks: AiCategoryPick[] = [];
  for (let i = 0; i < items.length; i += AI_CATEGORIZE_MAX_ITEMS) {
    const chunk = items.slice(i, i + AI_CATEGORIZE_MAX_ITEMS);
    try {
      const req = sanitizeCategorizeRequest({ items: chunk, types: usableTypes, categoriesByType: cats });
      const res = await requestAiCategorize(req);
      picks.push(...normalizeAiCategoryPicks(res.picks, req, cats));
    } catch (err) {
      const quota = err instanceof AiApiError && err.status === 429;
      if (quota) quotaExhausted = true;
      throw new AiBatchError(err instanceof Error ? err.message : 'AI 分類失敗', picks, quota);
    }
  }
  return picks;
}

/** 測試用：清空快取與額度狀態 */
export function resetAiCategorizeStateForTest(): void {
  cache.clear();
  inFlight.clear();
  quotaExhausted = false;
}
