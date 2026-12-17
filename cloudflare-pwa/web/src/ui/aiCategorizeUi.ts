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
  normalizeAiCategoryPicks,
  sanitizeCategorizeRequest,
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

/** 測試用：清空快取與額度狀態 */
export function resetAiCategorizeStateForTest(): void {
  cache.clear();
  inFlight.clear();
  quotaExhausted = false;
}
