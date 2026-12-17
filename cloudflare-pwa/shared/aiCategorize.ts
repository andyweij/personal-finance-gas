/**
 * v2.70.0（Pkg AC1）：自動分類規則沒命中時，請 Gemini Decision 從使用者現有的分類中挑一個 —— 前後端共用的純函式。
 * 規格：docs/SDD_ai_category_fallback.md
 *
 * - 用 Decisions API 的 `choice` 題型：選項是「類型 › 分類」，選項鍵是 ASCII 代號（c000、c001…），
 *   因為選項鍵不能有全形空格之類的字元，而分類名稱可能有。
 * - 前後端用同一個 sanitizeCategorizeRequest 與 buildCategorizeOptions，所以 Worker 只要回傳代號，
 *   前端自己算出同一張代號表就能換回分類名稱。
 * - 送出的只有品名（發票是店名）與分類名稱；不送金額、日期、帳戶、備註或任何歷史帳目。
 */
import { ALL_CASHFLOW_TYPES } from './constants';

/** 一次最多分類幾筆（Decisions API 一次最多 1,000 題） */
export const AI_CATEGORIZE_MAX_ITEMS = 200;
/** 品名、店名各自截斷的長度 */
export const AI_CATEGORIZE_TEXT_MAX = 60;
/** Decisions API 的 choice 題型最多 255 個選項 */
export const AI_CATEGORIZE_MAX_OPTIONS = 255;
const CATEGORY_NAME_MAX = 40;
const MAX_CATEGORIES_PER_TYPE = 60;
/** 每筆回傳機率最高的幾個選項 */
export const AI_CATEGORIZE_TOP_N = 3;

/**
 * 信心門檻（§3.3）。confidence 就是第一名選項的機率。
 * 換模型版本（AI_DECISION_MODEL）時要重新檢查這兩個數字。
 */
export const AI_CATEGORY_AUTO_THRESHOLD = 0.75;
export const AI_CATEGORY_SUGGEST_THRESHOLD = 0.35;

const ITEM_KEY_RE = /^[A-Za-z0-9_-]{1,32}$/;

export interface AiCategorizeItem {
  /** 前端自訂的對應鍵，原樣送回（表單用 'form'） */
  key: string;
  itemName: string;
  storeName?: string;
}

export interface AiCategorizeRequest {
  items: AiCategorizeItem[];
  /** 允許挑選的類型，依優先順序（選項超過上限時從後面的類型截掉） */
  types: string[];
  categoriesByType: Record<string, string[]>;
}

export interface CategorizeOption {
  /** 'c000'、'c001'…：固定位數，依 UTF-8 排序就等於原本的順序 */
  id: string;
  type: string;
  category: string;
}

/** Worker 回傳（前端還要再驗證） */
export interface AiRawCategoryPick {
  key: string;
  /** 依機率由高到低，最多 AI_CATEGORIZE_TOP_N 個 */
  ranked: Array<{ option: string; p: number }>;
}

export type AiCategoryLevel = 'auto' | 'suggest' | 'none';

export interface AiCategoryCandidate {
  type: string;
  category: string;
  p: number;
}

/** 前端驗證後 */
export interface AiCategoryPick {
  key: string;
  candidates: AiCategoryCandidate[];
  confidence: number;
  level: AiCategoryLevel;
}

/** Decisions API 的題目（只用到 choice） */
export interface DecisionChoiceQuestion {
  type: 'choice';
  instructions: string;
  criteria: Record<string, string>;
}

function cleanText(v: unknown, max: number): string {
  return String(v ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/**
 * 兩邊都會呼叫：前端送出前先整理一次，Worker 收到後再整理一次（結果相同，可以重複呼叫）。
 * 格式不對時拋出 Error（訊息給使用者看）。
 */
export function sanitizeCategorizeRequest(body: unknown): AiCategorizeRequest {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;

  const rawTypes = Array.isArray(b.types) ? b.types : [];
  const types: string[] = [];
  for (const t of rawTypes) {
    const s = String(t ?? '').trim();
    if (!ALL_CASHFLOW_TYPES.includes(s)) throw new Error('類型不正確。');
    if (!types.includes(s)) types.push(s);
  }
  if (types.length === 0) throw new Error('請指定要分類的類型。');

  const rawCats = (b.categoriesByType && typeof b.categoriesByType === 'object' ? b.categoriesByType : {}) as Record<
    string,
    unknown
  >;
  const categoriesByType: Record<string, string[]> = {};
  for (const t of types) {
    const list = Array.isArray(rawCats[t]) ? (rawCats[t] as unknown[]) : [];
    categoriesByType[t] = [...new Set(list.map((c) => cleanText(c, CATEGORY_NAME_MAX)).filter(Boolean))].slice(
      0,
      MAX_CATEGORIES_PER_TYPE
    );
  }

  const rawItems = Array.isArray(b.items) ? b.items : [];
  if (rawItems.length > AI_CATEGORIZE_MAX_ITEMS) throw new Error(`一次最多分類 ${AI_CATEGORIZE_MAX_ITEMS} 筆。`);
  const items: AiCategorizeItem[] = [];
  const seen = new Set<string>();
  for (const raw of rawItems) {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const key = String(r.key ?? '');
    if (!ITEM_KEY_RE.test(key)) throw new Error('分類項目的代號格式不對。');
    if (seen.has(key)) throw new Error('分類項目的代號重複了。');
    seen.add(key);
    const itemName = cleanText(r.itemName, AI_CATEGORIZE_TEXT_MAX);
    const storeName = cleanText(r.storeName, AI_CATEGORIZE_TEXT_MAX);
    if (!itemName && !storeName) continue;
    // 只有店名時就當成品名；店名和品名相同時不重複送出
    const name = itemName || storeName;
    items.push({ key, itemName: name, ...(storeName && storeName !== name ? { storeName } : {}) });
  }
  if (items.length === 0) throw new Error('沒有要分類的項目。');

  return { items, types, categoriesByType };
}

/** 依 types 的順序展開成選項；超過 255 個時從後面的類型截掉；少於 2 個時拋錯（API 下限） */
export function buildCategorizeOptions(req: Pick<AiCategorizeRequest, 'types' | 'categoriesByType'>): CategorizeOption[] {
  const options: CategorizeOption[] = [];
  outer: for (const type of req.types) {
    for (const category of req.categoriesByType[type] || []) {
      if (options.length >= AI_CATEGORIZE_MAX_OPTIONS) break outer;
      options.push({ id: `c${String(options.length).padStart(3, '0')}`, type, category });
    }
  }
  if (options.length < 2) throw new Error('至少要有 2 個分類才能請 AI 挑選。');
  return options;
}

/** 所有題目共用的輸入（不能是空的）；只放分類需要的背景，金額、日期、備註都不放 */
export const CATEGORIZE_SHARED_INPUT =
  '使用者在台灣，品名多半是中文店名、品牌或商品。選項是使用者自己設定的「類型 › 分類」。';

/** 題目鍵：Decisions API 要求 [A-Za-z0-9_-]+，最多 64 字元 */
export function categorizeQuestionKey(itemKey: string): string {
  return `q_${itemKey}`;
}

/** 每筆一題；模型看不到題目鍵，所以品名要寫在題目內容裡 */
export function buildCategorizeQuestions(
  req: AiCategorizeRequest,
  options: readonly CategorizeOption[]
): Record<string, DecisionChoiceQuestion> {
  const criteria: Record<string, string> = {};
  for (const o of options) criteria[o.id] = `${o.type} › ${o.category}`;
  const questions: Record<string, DecisionChoiceQuestion> = {};
  for (const item of req.items) {
    const store = item.storeName ? `，店家：「${item.storeName}」` : '';
    questions[categorizeQuestionKey(item.key)] = {
      type: 'choice',
      instructions: `這是台灣個人記帳 App 的一筆帳目。\n品名：「${item.itemName}」${store}\n這筆帳最適合記在哪個分類？`,
      criteria,
    };
  }
  return questions;
}

function isProbability(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
}

/**
 * Worker 端：從 Decisions API 的 answers 取出每筆機率最高的幾個選項。
 * 缺少答案、型別不對或選項不在清單內的，那一筆就沒有結果（不拋錯）。
 * 注意：不要假設機率在 [0.01, 0.99]（Decision 2 會給出 0.004 這類值）。
 */
export function extractRawPicks(
  req: AiCategorizeRequest,
  options: readonly CategorizeOption[],
  answers: unknown
): AiRawCategoryPick[] {
  const valid = new Set(options.map((o) => o.id));
  const map = (answers && typeof answers === 'object' ? answers : {}) as Record<string, unknown>;
  const picks: AiRawCategoryPick[] = [];
  for (const item of req.items) {
    const a = map[categorizeQuestionKey(item.key)] as { type?: unknown; probabilities?: unknown } | undefined;
    if (!a || a.type !== 'choice' || !a.probabilities || typeof a.probabilities !== 'object') continue;
    const ranked = Object.entries(a.probabilities as Record<string, unknown>)
      .filter((e): e is [string, number] => valid.has(e[0]) && isProbability(e[1]))
      .map(([option, p]) => ({ option, p }))
      .sort((x, y) => y.p - x.p || (x.option < y.option ? -1 : 1))
      .slice(0, AI_CATEGORIZE_TOP_N);
    if (ranked.length) picks.push({ key: item.key, ranked });
  }
  return picks;
}

export function aiCategoryLevel(confidence: number): AiCategoryLevel {
  if (confidence >= AI_CATEGORY_AUTO_THRESHOLD) return 'auto';
  if (confidence >= AI_CATEGORY_SUGGEST_THRESHOLD) return 'suggest';
  return 'none';
}

/**
 * 前端：把代號換回分類，並對照「現在」的分類清單驗證（請求期間分類可能被刪除）。
 * `req` 必須是送出時那份整理過的請求，代號表才會一致。
 * 未知或重複的 key 丟掉；沒有剩下任何候選的那筆，level 是 'none'。
 */
export function normalizeAiCategoryPicks(
  raw: unknown,
  req: AiCategorizeRequest,
  currentCategoriesByType: Record<string, string[]>
): AiCategoryPick[] {
  const byId = new Map(buildCategorizeOptions(req).map((o) => [o.id, o]));
  const itemKeys = new Set(req.items.map((i) => i.key));
  const seen = new Set<string>();
  const out: AiCategoryPick[] = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    const pick = (r && typeof r === 'object' ? r : {}) as { key?: unknown; ranked?: unknown };
    const key = String(pick.key ?? '');
    if (!itemKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    const candidates: AiCategoryCandidate[] = [];
    for (const entry of Array.isArray(pick.ranked) ? pick.ranked : []) {
      const e = (entry && typeof entry === 'object' ? entry : {}) as { option?: unknown; p?: unknown };
      const opt = byId.get(String(e.option ?? ''));
      if (!opt || !isProbability(e.p)) continue;
      if (!currentCategoriesByType[opt.type]?.includes(opt.category)) continue;
      if (candidates.some((c) => c.type === opt.type && c.category === opt.category)) continue;
      candidates.push({ type: opt.type, category: opt.category, p: e.p });
    }
    candidates.sort((x, y) => y.p - x.p);
    const top = candidates.slice(0, AI_CATEGORIZE_TOP_N);
    const confidence = top[0]?.p ?? 0;
    out.push({ key, candidates: top, confidence, level: top.length ? aiCategoryLevel(confidence) : 'none' });
  }
  return out;
}
