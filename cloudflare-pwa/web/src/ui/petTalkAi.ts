/**
 * v2.23.0: 小平安 AI 對話（前端）。
 * 點小狗時先看這台裝置有沒有新鮮的 AI 台詞（同一天、同語氣、同心情、6 小時內）；
 * 沒有就在背景跟 Gemini 要一批，這次先說內建台詞，下次點就會用到新台詞。
 * 失敗（離線、額度用完、金鑰失效）會靜靜退回內建台詞，10 分鐘內不再重試。
 */
import {
  PET_TALK_CACHE_KEY,
  computePetTalkStats,
  isPetTalkCacheFresh,
  parsePetTalk,
  parsePetTalkCache,
  pickPetTalkLine,
  type PetTalkCache,
  type PetTalkMood,
  type PetTalkStyle,
} from '../../../shared/aiPetTalk';
import { getEffectiveLedgerId } from '../../../shared/calculations';
import { todayInTimeZone } from '../../../shared/dates';
import { requestPetTalk } from './aiClient';
import { isAiQuickEntryReady, noteAiUsage } from './aiUi';
import { resolveActiveLedger } from './ledgerUi';
import { readPetAiTalk } from './petLogic';
import type { UiContext } from './state';

const RETRY_AFTER_FAIL_MS = 10 * 60 * 1000;

export interface PetTalkInfo {
  mood: PetTalkMood;
  usagePct: number | null;
  masked: boolean;
  petName: string;
  breed: string;
  style: PetTalkStyle;
}

let inflight = false;
let lastFailAt = 0;

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readCache(): PetTalkCache | null {
  try {
    return parsePetTalkCache(storage()?.getItem(PET_TALK_CACHE_KEY));
  } catch {
    return null;
  }
}

function writeCache(cache: PetTalkCache): void {
  try {
    storage()?.setItem(PET_TALK_CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* ignore */
  }
}

/** 可以用 AI 台詞嗎：使用者沒關掉，而且這個帳號設好了金鑰 */
export function petAiTalkActive(): boolean {
  return readPetAiTalk(storage()) && isAiQuickEntryReady();
}

async function refresh(ctx: UiContext, info: PetTalkInfo, day: string): Promise<void> {
  if (inflight || Date.now() - lastFailAt < RETRY_AFTER_FAIL_MS) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  inflight = true;
  try {
    const snap = ctx.engine.getSnapshot();
    const ledger = resolveActiveLedger(ctx);
    const logs = snap.cashflowLogs.filter((l) => !l.deletedAt && getEffectiveLedgerId(l) === ledger.id);
    const stats = computePetTalkStats(logs, day, new Date().getHours(), info.usagePct, info.mood);
    const res = await requestPetTalk({ style: info.style, petName: info.petName, breed: info.breed, stats });
    noteAiUsage(res.usedToday, res.dailyLimit);
    const lines = parsePetTalk({ lines: res.lines });
    if (!lines.length) throw new Error('empty');
    writeCache({ day, style: info.style, mood: info.mood, petName: info.petName, at: Date.now(), lines });
  } catch {
    lastFailAt = Date.now();
  } finally {
    inflight = false;
  }
}

/**
 * 回傳一句 AI 台詞；沒有可用的就回 null（呼叫端改說內建台詞）。
 * 快取過期時會在背景更新，舊台詞（同一天、同語氣、同心情）在更新完成前照用。
 */
export function aiPetLine(ctx: UiContext, info: PetTalkInfo): string | null {
  if (!petAiTalkActive()) return null;
  const day = todayInTimeZone();
  const want = { day, style: info.style, mood: info.mood, petName: info.petName };
  const cache = readCache();
  if (!isPetTalkCacheFresh(cache, want, Date.now())) void refresh(ctx, info, day);
  if (!cache || cache.day !== day || cache.style !== info.style || cache.mood !== info.mood || cache.petName !== info.petName) {
    return null;
  }
  return pickPetTalkLine(cache.lines, info.masked, Math.random());
}

/** 換語氣或關掉 AI 台詞時清掉快取，下次點小狗重新產生 */
export function clearPetTalkCache(): void {
  try {
    storage()?.removeItem(PET_TALK_CACHE_KEY);
  } catch {
    /* ignore */
  }
  lastFailAt = 0;
}
