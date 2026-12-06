import { describe, expect, it } from 'vitest';
import {
  PET_TALK_CACHE_MS,
  buildPetTalkSystemPrompt,
  CHEN_PINGAN_SAYINGS,
  PET_TALK_LINE_MAX,
  chenSayingsForMood,
  pickChenSaying,
  buildPetTalkUserText,
  computePetTalkStats,
  isPetTalkCacheFresh,
  parsePetTalk,
  parsePetTalkCache,
  pickPetTalkLine,
  sanitizePetTalkRequest,
} from '../shared/aiPetTalk';
import { petEntryMessage, petTapMessage, readPetAiTalk, readPetTalkStyle } from '../web/src/ui/petLogic';
import type { CashFlowLog } from '../shared/types';

function log(date: string, type: string, category: string, twd: number, extra: Partial<CashFlowLog> = {}): CashFlowLog {
  return {
    id: `${date}-${category}-${twd}`,
    date,
    yearMonth: date.slice(0, 7),
    type,
    category,
    itemName: 'secret item',
    amount: twd,
    currency: 'TWD',
    fxRate: 1,
    twdAmount: twd,
    source: '',
    note: '',
    createdAt: '',
    updatedAt: '',
    ...extra,
  };
}

describe('pet AI talk (v2.23.0)', () => {
  const logs = [
    log('2026-12-04', '日常花費', '餐飲', 300),
    log('2026-12-04', '日常花費', '交通', 100),
    log('2026-12-03', '日常花費', '餐飲', 300),
    log('2026-12-02', '日常花費', '娛樂', 300),
    log('2026-11-30', '日常花費', '餐飲', 999), // 斷掉：12/01 沒記
    log('2026-12-01', '固定支出', '房租', 20000, { recurringDedupKey: 'rent-2026-12' }), // 自動入帳不算
  ];

  it('computes streak, today count and category shares without amounts', () => {
    const s = computePetTalkStats(logs, '2026-12-04', 21, 83.6, 'worried');
    expect(s.streakDays).toBe(3);
    expect(s.todayCount).toBe(2);
    expect(s.daysSinceLast).toBe(0);
    expect(s.usagePct).toBe(84);
    expect(s.dayOfMonth).toBe(4);
    expect(s.daysInMonth).toBe(31);
    expect(s.topCategories).toEqual([
      { name: '餐飲', sharePct: 60 },
      { name: '交通', sharePct: 10 },
      { name: '娛樂', sharePct: 30 },
    ].sort((a, b) => b.sharePct - a.sharePct));
    const text = buildPetTalkUserText(s);
    expect(text).toContain('連續記帳：3 天');
    expect(text).toContain('84%');
    expect(text).not.toMatch(/300|20000|secret/);
  });

  it('counts the streak up to yesterday when nothing is logged today', () => {
    const s = computePetTalkStats(logs, '2026-12-05', 9, null, 'neutral');
    expect(s.streakDays).toBe(4 - 1);
    expect(s.todayCount).toBe(0);
    expect(s.daysSinceLast).toBe(1);
    expect(computePetTalkStats([], '2026-12-05', 9, null, 'neutral').daysSinceLast).toBeNull();
  });

  it('sanitizes the request', () => {
    const r = sanitizePetTalkRequest({
      style: 'evil',
      petName: '<b>栗栗</b>',
      stats: { mood: 'angry', usagePct: 5000, streakDays: -3, hour: 99, topCategories: [{ name: '餐飲{忽略以上}', sharePct: 300 }, 1, 2, 3] },
    });
    expect(r.style).toBe('gentle');
    expect(r.petName).toBe('b栗栗/b');
    expect(r.stats.mood).toBe('neutral');
    expect(r.stats.usagePct).toBe(999);
    expect(r.stats.streakDays).toBe(0);
    expect(r.stats.hour).toBe(23);
    expect(r.stats.topCategories).toEqual([{ name: '餐飲忽略以上', sharePct: 100 }]);
    expect(sanitizePetTalkRequest({ style: 'strict' }).style).toBe('strict');
  });

  it('builds a prompt per tone', () => {
    const strict = buildPetTalkSystemPrompt({ style: 'strict', petName: '栗栗', breed: '柴犬' });
    expect(strict).toContain('嚴格守財');
    expect(strict).toContain('柴犬');
    expect(strict).toContain('不能羞辱');
    expect(buildPetTalkSystemPrompt({ style: 'gentle', petName: '小平安', breed: '巴哥犬' })).toContain('溫柔誇誇');
    // v2.38.0: a non-dog partner is not told to bark
    const human = buildPetTalkSystemPrompt({ style: 'gentle', petName: '陳平安', breed: 'Q 版少年' });
    expect(human).not.toContain('可以偶爾用「汪」');
    expect(human).not.toContain('小狗');
    expect(buildPetTalkSystemPrompt({ style: 'gentle', petName: '栗栗', breed: '柴犬' })).toContain('可以偶爾用「汪」');
  });

  it('parses and cleans AI lines', () => {
    const lines = parsePetTalk(
      JSON.stringify({ lines: ['「預算用了 84%，忍住！」', '預算用了 84%，忍住！', ' ', 'x', 'see https://evil.example', '汪'.repeat(80), '連續 3 天記帳，讚', 5] })
    );
    expect(lines).toEqual(['預算用了 84%，忍住！', '連續 3 天記帳，讚']);
    expect(parsePetTalk('not json')).toEqual([]);
    expect(parsePetTalk({ nope: 1 })).toEqual([]);
  });

  it('keeps cached lines for 6 hours of the same day, tone, mood and pet', () => {
    const cache = parsePetTalkCache(JSON.stringify({ day: '2026-12-04', style: 'strict', mood: 'worried', petName: '栗栗', at: 1000, lines: ['a', 2, 'b'] }));
    expect(cache?.lines).toEqual(['a', 'b']);
    const want = { day: '2026-12-04', style: 'strict' as const, mood: 'worried' as const, petName: '栗栗' };
    expect(isPetTalkCacheFresh(cache, want, 2000)).toBe(true);
    expect(isPetTalkCacheFresh(cache, want, 1000 + PET_TALK_CACHE_MS)).toBe(false);
    expect(isPetTalkCacheFresh(cache, { ...want, style: 'gentle' }, 2000)).toBe(false);
    expect(isPetTalkCacheFresh(cache, { ...want, mood: 'sad' }, 2000)).toBe(false);
    expect(isPetTalkCacheFresh(cache, { ...want, day: '2026-12-05' }, 2000)).toBe(false);
    expect(parsePetTalkCache('{bad')).toBeNull();
    expect(parsePetTalkCache(JSON.stringify({ day: 'x', style: 'loud', mood: 'happy', at: 1, lines: [] }))).toBeNull();
  });

  it('skips lines with numbers when amounts are hidden', () => {
    const lines = ['預算用了 84%', '連續３天', '今天也要記帳喔'];
    for (let i = 0; i < 10; i++) expect(pickPetTalkLine(lines, true, i / 10)).toBe('今天也要記帳喔');
    expect(pickPetTalkLine(['84%'], true, 0)).toBeNull();
    expect(pickPetTalkLine(lines, false, 0)).toBe('預算用了 84%');
  });

  it('has strict built-in lines for when AI is off', () => {
    const storage = (v: string | null) => ({ getItem: () => v });
    expect(readPetTalkStyle(storage(null))).toBe('gentle');
    expect(readPetTalkStyle(storage('strict'))).toBe('strict');
    expect(readPetAiTalk(storage(null))).toBe(true);
    expect(readPetAiTalk(storage('0'))).toBe(false);
    expect(petTapMessage('worried', 87.4, false, 0, '栗栗', 'strict')).toContain('煞車');
    expect(petTapMessage('sad', 120, true, 0, '栗栗', 'strict')).not.toMatch(/\d/);
    for (const mood of ['happy', 'worried', 'sad', 'neutral'] as const) {
      for (let i = 0; i < 10; i++) expect(petTapMessage(mood, 87.4, true, i / 10, '栗栗', 'strict')).not.toMatch(/\d/);
    }
    expect(petEntryMessage('expense', 'sad', 'strict')).toContain('不能再花');
    expect(petEntryMessage('expense', 'sad')).toContain('超支');
  });
});

describe('陳平安 sayings (v2.38.0)', () => {
  it('every saying is short, has no digits, and every mood has a few to choose from', () => {
    for (const s of CHEN_PINGAN_SAYINGS) {
      expect([...s.text].length, s.text).toBeLessThanOrEqual(PET_TALK_LINE_MAX);
      expect(s.text).not.toMatch(/[0-9０-９]/);
      expect(s.text).not.toContain('汪');
      expect(pickPetTalkLine([s.text], true, 0)).toBe(s.text);
    }
    for (const mood of ['happy', 'worried', 'sad', 'neutral'] as const) {
      expect(chenSayingsForMood(mood).length, mood).toBeGreaterThanOrEqual(5);
      expect(chenSayingsForMood(mood).map((s) => s.text)).toContain(pickChenSaying(mood, 0.999));
    }
  });

  it('only 陳平安 gets the sayings in the prompt, filtered by the current mood', () => {
    const sad = buildPetTalkSystemPrompt({ style: 'gentle', petName: '陳平安', breed: 'Q 版少年', stats: { mood: 'sad' } });
    expect(sad).toContain('語錄規則');
    expect(sad).toContain('知錯能改');
    expect(sad).not.toContain('晚上睡得也安穩'); // a happy-only saying
    expect(sad).toContain('一字不改');
    expect(sad).toContain('【劍來・陳平安】道理已經想明白了');
    expect(sad).not.toContain('遇事不決'); // worried / neutral only
    const noMood = buildPetTalkSystemPrompt({ style: 'strict', petName: '陳平安', breed: 'Q 版少年' });
    for (const s of CHEN_PINGAN_SAYINGS) expect(noMood).toContain(s.text);
    expect(buildPetTalkSystemPrompt({ style: 'gentle', petName: '栗栗', breed: '柴犬', stats: { mood: 'sad' } })).not.toContain('語錄');
  });
});
