// v2.15.0: AI 一句話記帳（Gemini）：草稿正規化、金鑰加密、API 流程與每日上限
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CASHFLOW_TYPES } from '../shared/constants';
import { bytesToBase64, encodeWavPcm16 } from '../web/src/ui/voiceWav';
import {
  AI_IMAGE_MAX_BASE64,
  AI_NO_ACCOUNT,
  applyAiDraftEdit,
  resolveAiDefaultAccount,
  resolveAiDraftCategories,
  buildQuickEntrySystemPrompt,
  normalizeAiDrafts,
  parseGeminiEntries,
  resolveAiSplit,
  sanitizeQuickEntryRequest,
  weekdayOf,
} from '../shared/aiQuickEntry';
import { validateCashFlowInput } from '../shared/validation';
import { decryptApiKey, encryptApiKey, normalizeModelName } from '../worker/ai';
import { createApp } from '../worker/index';
import { base64UrlEncode } from '../worker/webPush';
import type { WorkerEnv } from '../worker/types';
import { createTestD1 } from './helpers/mockD1';

const BASE = 'https://finance.example.com';
const TZ = 'Asia/Taipei';
const KEY = 'AIzaSyTestKey_0123456789abcdefghijklmn';
const ENC_KEY = base64UrlEncode(new Uint8Array(32).fill(7));

const cats = {
  [CASHFLOW_TYPES.DAILY_EXPENSE]: ['餐飲', '交通', '其他'],
  [CASHFLOW_TYPES.OTHER_INCOME]: ['獎金', '其他'],
};
const accounts = [
  { id: 'acc-1', name: '台新活存', kind: '活存' as const },
  { id: 'card-1', name: '中信卡', kind: '信用卡' as const },
  { id: 'card-2', name: '國泰卡', kind: '信用卡' as const },
];
// a tiny JPEG-looking base64 payload (the server only checks the type's first bytes and the base64 shape)
const JPEG_B64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8U';
const opts = { today: '2026-12-04', categoriesByType: cats, accounts, defaultAccountId: 'acc-1' };

describe('normalizeAiDrafts', () => {
  it('keeps valid entries and maps the account name to its id', () => {
    const drafts = normalizeAiDrafts(
      [
        { date: '2026-12-03', type: '日常花費', category: '餐飲', itemName: '燒肉', amount: 3600, currency: 'TWD', account: '中信卡', note: '跟小明、阿華' },
        { date: '2026-12-04', type: '日常花費', category: '交通', itemName: '地鐵', amount: 240, currency: 'JPY', account: null, note: '' },
      ],
      opts
    );
    expect(drafts).toHaveLength(2);
    expect(drafts[0]).toMatchObject({ linkedAccountId: 'card-1', amount: 3600, warnings: [] });
    expect(drafts[1]).toMatchObject({ currency: 'JPY', linkedAccountId: 'acc-1' }); // not mentioned → default account
    for (const d of drafts) expect(() => validateCashFlowInput({ ...d, source: '手機記帳' })).not.toThrow();
  });

  it('fixes or drops what it cannot use, and says so', () => {
    const drafts = normalizeAiDrafts(
      [
        { date: '昨天', type: '亂寫', category: '寵物', itemName: '', amount: 99.999, currency: 'BTC', account: '玉山卡' },
        { date: '2026-12-04', type: '日常花費', category: '餐飲', itemName: '水', amount: 0, currency: 'TWD' },
        { date: '2026-12-04', type: '日常花費', category: '餐飲', itemName: '水', amount: 'abc', currency: 'TWD' },
      ],
      opts
    );
    expect(drafts).toHaveLength(1);
    const d = drafts[0];
    expect(d).toMatchObject({ date: '2026-12-04', type: '日常花費', category: '其他', itemName: '其他', amount: 100, currency: 'TWD', linkedAccountId: 'acc-1' });
    expect(d.warnings.length).toBe(5);
    expect(() => validateCashFlowInput({ ...d, source: '手機記帳' })).not.toThrow();
  });

  it('matches a partial account name only when it is unambiguous', () => {
    expect(normalizeAiDrafts([{ date: '2026-12-04', type: '日常花費', category: '餐飲', itemName: 'x', amount: 1, currency: 'TWD', account: '中信' }], opts)[0].linkedAccountId).toBe('card-1');
    const amb = normalizeAiDrafts([{ date: '2026-12-04', type: '日常花費', category: '餐飲', itemName: 'x', amount: 1, currency: 'TWD', account: '卡' }], opts)[0];
    expect(amb.linkedAccountId).toBe('acc-1');
    expect(amb.warnings[0]).toMatch(/找不到帳戶/);
  });
});

describe('linked account choice (v2.37.0)', () => {
  const base = { date: '2026-12-04', type: CASHFLOW_TYPES.DAILY_EXPENSE, category: '餐飲', itemName: '早餐', amount: 80, currency: 'TWD' };

  it('does not link an account when the AI says cash / no account', () => {
    for (const account of [AI_NO_ACCOUNT, '現金', '付現', '不扣款']) {
      const [d] = normalizeAiDrafts([{ ...base, account }], opts);
      expect(d.linkedAccountId, account).toBeNull();
      expect(d.warnings, account).toEqual([]);
    }
  });

  it('prefers a real account named 現金 over the no-account meaning', () => {
    const withCash = [...accounts, { id: 'cash-1', name: '現金', kind: '活存' as const }];
    const [d] = normalizeAiDrafts([{ ...base, account: '現金' }], { ...opts, accounts: withCash });
    expect(d.linkedAccountId).toBe('cash-1');
  });

  it('uses the default (the entry form choice) when no payment method was mentioned, including no account', () => {
    expect(normalizeAiDrafts([{ ...base, account: null }], opts)[0].linkedAccountId).toBe('acc-1');
    expect(normalizeAiDrafts([{ ...base, account: null }], { ...opts, defaultAccountId: null })[0].linkedAccountId).toBeNull();
  });

  it('follows the entry form only after the user picked something there', () => {
    expect(resolveAiDefaultAccount(null, false, accounts, 'acc-1')).toBe('acc-1');
    expect(resolveAiDefaultAccount(null, true, accounts, 'acc-1')).toBeNull();
    expect(resolveAiDefaultAccount('card-1', true, accounts, 'acc-1')).toBe('card-1');
    // an account from another ledger falls back to this ledger's default
    expect(resolveAiDefaultAccount('other-ledger-acc', true, accounts, 'acc-1')).toBe('acc-1');
  });

  it('tells the AI how to say no account', () => {
    const prompt = buildQuickEntrySystemPrompt({ today: '2026-12-04', categoriesByType: cats, accounts: [] });
    expect(prompt).toContain(`填「${AI_NO_ACCOUNT}」`);
    expect(prompt).toContain('現金');
  });
});

describe('AI split (v2.17.0)', () => {
  const base = { date: '2026-12-03', type: '日常花費', category: '餐飲', itemName: '燒肉', currency: 'TWD', account: null, note: '' };

  it('splits evenly with me when no amounts are given, remainder on my share', () => {
    const [d] = normalizeAiDrafts([{ ...base, amount: 3601, splitWith: [{ name: '小明', amount: null }, { name: '阿華', amount: null }], myShare: null }], opts);
    expect(d.split).toEqual({ myShare: 1201, participants: [{ name: '小明', amount: 1200 }, { name: '阿華', amount: 1200 }], equal: true });
    expect(d.warnings).toEqual([]);
  });

  it('handles a pure advance, given amounts, and the rest for the unnamed', () => {
    expect(resolveAiSplit(500, 'TWD', [{ name: '小明', amount: null }], 0).split).toEqual({
      myShare: 0, participants: [{ name: '小明', amount: 500 }], equal: false,
    });
    expect(resolveAiSplit(1000, 'TWD', [{ name: '小明', amount: 300 }], null).split?.myShare).toBe(700);
    expect(resolveAiSplit(1000, 'TWD', [{ name: '小明', amount: 400 }, { name: '阿華', amount: null }], null).split?.participants)
      .toEqual([{ name: '小明', amount: 400 }, { name: '阿華', amount: 300 }]);
    expect(resolveAiSplit(1000, 'TWD', [{ name: '小明', amount: null }, { name: '阿華', amount: null }], 200).split?.participants)
      .toEqual([{ name: '小明', amount: 400 }, { name: '阿華', amount: 400 }]);
  });

  it('uses whole yen, drops "我" and duplicates, and refuses totals that do not add up', () => {
    expect(resolveAiSplit(1000, 'JPY', [{ name: '我' }, { name: 'A' }, { name: 'A' }, { name: 'B' }], null).split).toEqual({
      myShare: 334, participants: [{ name: 'A', amount: 333 }, { name: 'B', amount: 333 }], equal: true,
    });
    const bad = resolveAiSplit(1000, 'TWD', [{ name: '小明', amount: 900 }], 300);
    expect(bad.split).toBeNull();
    expect(bad.warning).toMatch(/對不上|超過/);
    expect(resolveAiSplit(1000, 'TWD', [], null)).toEqual({ split: null });
  });

  it('only splits 日常花費, and warns that a split cannot use a credit card', () => {
    const income = normalizeAiDrafts([{ ...base, type: '其他收入', category: '其他', amount: 100, splitWith: [{ name: 'A' }] }], opts)[0];
    expect(income.split).toBeNull();
    expect(income.warnings.join()).toMatch(/拆帳只能用在/);
    const card = normalizeAiDrafts([{ ...base, amount: 300, account: '中信卡', splitWith: [{ name: 'A' }] }], opts)[0];
    expect(card.split?.participants).toEqual([{ name: 'A', amount: 150 }]);
    expect(card.warnings.join()).toMatch(/不會連動信用卡/);
  });

  it('passes splitWith through from the model output, and asks for it in the prompt', () => {
    const [e] = parseGeminiEntries(JSON.stringify({ entries: [{ amount: 1, splitWith: [{ name: 'A', amount: null }], myShare: null }] }));
    expect(e.splitWith).toEqual([{ name: 'A', amount: null }]);
    expect(parseGeminiEntries(JSON.stringify({ entries: [{ amount: 1, splitWith: [] }] }))[0].splitWith).toBeUndefined();
    const p = buildQuickEntrySystemPrompt({ today: '2026-12-04', categoriesByType: cats, accounts: [] });
    expect(p).toContain('splitWith');
    expect(p).toContain('只說跟誰吃飯不代表要拆');
  });
});

describe('request and prompt', () => {
  it('validates and trims the request', () => {
    expect(() => sanitizeQuickEntryRequest({ text: '', context: { today: '2026-12-04' } })).toThrow('請輸入');
    expect(() => sanitizeQuickEntryRequest({ text: 'x'.repeat(501), context: { today: '2026-12-04' } })).toThrow('太長');
    expect(() => sanitizeQuickEntryRequest({ text: '午餐 100', context: { today: '2026-13-01' } })).toThrow('日期');
    const r = sanitizeQuickEntryRequest({
      text: ' 午餐 100 ',
      context: { today: '2026-12-04', categoriesByType: cats, accounts: [{ name: '中信卡', kind: '信用卡' }, { name: '' }, 5] },
    });
    expect(r.text).toBe('午餐 100');
    expect(r.context.accounts).toEqual([{ name: '中信卡', kind: '信用卡' }]);
    expect(r.context.categoriesByType[CASHFLOW_TYPES.TAX_LARGE]).toEqual(['其他']);
  });

  it('accepts a receipt photo with or without text, and rejects anything that is not one', () => {
    const context = { today: '2026-12-04', categoriesByType: cats };
    const r = sanitizeQuickEntryRequest({ text: '', image: { mimeType: 'image/jpeg', data: JPEG_B64 }, context });
    expect(r.text).toBe('');
    expect(r.image).toEqual({ mimeType: 'image/jpeg', data: JPEG_B64 });
    expect(sanitizeQuickEntryRequest({ text: '午餐 100', context }).image).toBeUndefined();
    expect(() => sanitizeQuickEntryRequest({ image: { mimeType: 'image/gif', data: JPEG_B64 }, context })).toThrow('只支援');
    expect(() => sanitizeQuickEntryRequest({ image: { mimeType: 'image/png', data: JPEG_B64 }, context })).toThrow('讀取失敗');
    expect(() => sanitizeQuickEntryRequest({ image: { mimeType: 'image/jpeg', data: '/9j/<script>' }, context })).toThrow('讀取失敗');
    expect(() =>
      sanitizeQuickEntryRequest({ image: { mimeType: 'image/jpeg', data: '/9j/' + 'A'.repeat(AI_IMAGE_MAX_BASE64) }, context })
    ).toThrow('太大');
  });

  it('adds the receipt rules only when a photo is attached', () => {
    const ctx = { today: '2026-12-04', categoriesByType: cats, accounts: [] };
    expect(buildQuickEntrySystemPrompt(ctx)).not.toContain('民國年');
    const p = buildQuickEntrySystemPrompt(ctx, { hasImage: true });
    expect(p).toContain('民國年');
    expect(p).toContain('實際付款的總額');
    expect(p).toContain('一律忽略');
  });

  it('gives the model the date, categories and account names', () => {
    const p = buildQuickEntrySystemPrompt({ today: '2026-12-04', categoriesByType: cats, accounts: [{ name: '中信卡', kind: '信用卡' }] });
    expect(weekdayOf('2026-12-04')).toBe('五');
    expect(p).toContain('2026-12-04（星期五）');
    expect(p).toContain('餐飲、交通、其他');
    expect(p).toContain('中信卡（信用卡）');
  });

  it('parses the model output defensively', () => {
    expect(parseGeminiEntries('{"entries":[{"amount":1}],"x":1}')).toHaveLength(1);
    expect(parseGeminiEntries('{"nope":1}')).toEqual([]);
    expect(() => parseGeminiEntries('not json')).toThrow('無法解讀');
    expect(parseGeminiEntries(JSON.stringify({ entries: Array.from({ length: 30 }, () => ({})) }))).toHaveLength(10);
  });

  it('only accepts safe model names', () => {
    expect(normalizeModelName('models/gemini-2.5-flash')).toBe('gemini-2.5-flash');
    expect(normalizeModelName('../evil')).toBe('');
    expect(normalizeModelName('gemini flash')).toBe('');
  });
});

describe('key encryption', () => {
  it('round-trips, and a row copied to another user does not decrypt', async () => {
    const env = { AI_KEY_ENCRYPTION_KEY: ENC_KEY };
    const { cipher, iv } = await encryptApiKey(env, 'user-a', KEY);
    expect(cipher).not.toContain(KEY.slice(0, 10));
    expect(await decryptApiKey(env, 'user-a', cipher, iv)).toBe(KEY);
    await expect(decryptApiKey(env, 'user-b', cipher, iv)).rejects.toThrow('重新輸入');
  });
});

describe('AI API', () => {
  const app = createApp();
  let db: D1Database;
  let env: WorkerEnv;
  let cookie = '';
  let geminiCalls: Array<{ url: string; key: string | null; body: unknown }> = [];
  let geminiReply: () => Response;
  /** 把一整包回應拆成兩段 SSE 事件（文字切一半），測試串流解析會把它們接回去 */
  const toSse = (whole: { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>; usageMetadata?: unknown }) => {
    const text = whole.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const half = Math.floor(text.length / 2);
    const events = [
      { candidates: [{ content: { parts: [{ text: text.slice(0, half) }] } }] },
      { candidates: [{ content: { parts: [{ text: text.slice(half) }] }, finishReason: 'STOP' }], usageMetadata: whole.usageMetadata },
    ];
    const body = events.map((e) => `data: ${JSON.stringify(e)}\r\n\r\n`).join('');
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  };

  async function call(method: string, path: string, body?: unknown) {
    return app.request(
      BASE + path,
      {
        method,
        headers: { 'content-type': 'application/json', cookie, origin: BASE },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      },
      env
    );
  }

  const quickBody = {
    text: '昨天跟小明吃燒肉刷中信卡 3600',
    context: { today: '2026-12-04', categoriesByType: cats, accounts: [{ name: '中信卡', kind: '信用卡' }] },
  };

  beforeEach(async () => {
    db = createTestD1();
    env = { DB: db, SETUP_SECRET: 'test-bootstrap-secret-123', APP_TIMEZONE: TZ, AI_KEY_ENCRYPTION_KEY: ENC_KEY };
    const res = await app.request(
      BASE + '/api/auth/setup',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ setupSecret: 'test-bootstrap-secret-123', password: 'StrongPassword!2026' }),
      },
      env
    );
    expect(res.status).toBe(200);
    cookie = `pf_session=${/pf_session=([^;]+)/.exec(res.headers.get('set-cookie') || '')![1]}`;
    geminiCalls = [];
    geminiReply = () =>
      Response.json({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    entries: [{ date: '2026-12-03', type: '日常花費', category: '餐飲', itemName: '燒肉', amount: 3600, currency: 'TWD', account: '中信卡', note: '跟小明' }],
                  }),
                },
              ],
            },
          },
        ],
        usageMetadata: { totalTokenCount: 321 },
      });
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      geminiCalls.push({ url: String(url), key: headers.get('x-goog-api-key'), body: init?.body ? JSON.parse(String(init.body)) : null });
      if (String(url).endsWith(':streamGenerateContent?alt=sse')) {
        const reply = geminiReply();
        return reply.ok ? toSse(await reply.json()) : reply;
      }
      return Response.json({ name: 'models/gemini-2.5-flash' });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is off until the server has an encryption key', async () => {
    env = { ...env, AI_KEY_ENCRYPTION_KEY: undefined };
    const status = (await (await call('GET', '/api/ai/status')).json()) as { available: boolean };
    expect(status.available).toBe(false);
    expect((await call('PUT', '/api/ai/key', { apiKey: KEY })).status).toBe(503);
    expect((await call('POST', '/api/ai/quick-entry', quickBody)).status).toBe(503);
  });

  it('saves the key encrypted after checking it with Google, and never returns it', async () => {
    const res = await call('PUT', '/api/ai/key', { apiKey: KEY });
    expect(res.status).toBe(200);
    expect(geminiCalls[0]).toMatchObject({ url: expect.stringContaining('/models/gemini-2.5-flash'), key: KEY });
    const row = await db.prepare('SELECT key_cipher, key_hint, model FROM ai_keys').first<{ key_cipher: string; key_hint: string; model: string }>();
    expect(row!.key_cipher).not.toContain(KEY);
    expect(row!.key_hint).toBe(KEY.slice(-4));
    const status = await (await call('GET', '/api/ai/status')).text();
    expect(status).not.toContain(KEY);
    expect(JSON.parse(status)).toMatchObject({ available: true, configured: true, keyHint: KEY.slice(-4), usedToday: 0, dailyLimit: 60 });
  });

  it('accepts the newer "AQ." key format, and still rejects an incomplete paste', async () => {
    const newKey = 'AQ.Ab8TestKey_0123456789-abcdefghijklmnopqrstuvwxyz01';
    const res = await call('PUT', '/api/ai/key', { apiKey: newKey });
    expect(res.status).toBe(200);
    expect(geminiCalls[0].key).toBe(newKey);
    expect(await (await call('GET', '/api/ai/status')).json()).toMatchObject({ configured: true, keyHint: newKey.slice(-4) });

    for (const bad of ['AQ.short', `${newKey} extra`]) {
      const rejected = await call('PUT', '/api/ai/key', { apiKey: bad });
      expect(rejected.status).toBe(400);
      expect(((await rejected.json()) as { error: string }).error).toContain('不像 Gemini API 金鑰');
    }
    expect(geminiCalls).toHaveLength(1);
  });

  it('rejects a key Google says is invalid', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({ error: { status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.' } }, { status: 400 })
    );
    const res = await call('PUT', '/api/ai/key', { apiKey: KEY });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/金鑰無效/);
    expect(await db.prepare('SELECT COUNT(*) AS n FROM ai_keys').first<{ n: number }>()).toEqual({ n: 0 });
  });

  it('can change only the model, keeping the stored key', async () => {
    await call('PUT', '/api/ai/key', { apiKey: KEY });
    const res = await call('PUT', '/api/ai/key', { model: 'gemini-2.5-flash-lite' });
    expect(res.status).toBe(200);
    expect(geminiCalls.at(-1)).toMatchObject({ url: expect.stringContaining('/models/gemini-2.5-flash-lite'), key: KEY });
    expect((await call('PUT', '/api/ai/key', { model: 'bad name!' })).status).toBe(400);
  });

  it('turns a sentence into drafts with the user’s own key, without writing anything', async () => {
    expect((await call('POST', '/api/ai/quick-entry', quickBody)).status).toBe(400); // no key yet
    await call('PUT', '/api/ai/key', { apiKey: KEY });
    const res = await call('POST', '/api/ai/quick-entry', quickBody);
    expect(res.status).toBe(200);
    const data = (await res.json()) as { entries: Array<Record<string, unknown>>; usedToday: number };
    expect(data.entries[0]).toMatchObject({ itemName: '燒肉', amount: 3600, account: '中信卡' });
    expect(data.usedToday).toBe(1);
    const gen = geminiCalls.at(-1)!;
    expect(gen.key).toBe(KEY);
    const body = gen.body as { contents: Array<{ parts: Array<{ text: string }> }>; generationConfig: { responseMimeType: string } };
    expect(body.contents[0].parts[0].text).toBe(quickBody.text);
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect((body.generationConfig as { thinkingConfig?: unknown }).thinkingConfig).toEqual({ thinkingBudget: 0 });
    expect(await db.prepare('SELECT COUNT(*) AS n FROM cashflow_logs').first<{ n: number }>()).toEqual({ n: 0 });
    expect(await db.prepare('SELECT requests, tokens FROM ai_usage').first()).toEqual({ requests: 1, tokens: 321 });
  });

  it('returns brokerage screenshot drafts in one AI call without writing any stock transactions', async () => {
    await call('PUT', '/api/ai/key', { apiKey: KEY });
    geminiReply = () => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({
      transactions: [{ ticker: '2330.TW', market: 'TW', txType: 'buy', date: '113/12/04', shares: 20,
        grossAmount: 20000, fee: 20, tax: 0, currency: 'TWD', accountNumber: 'hidden' }],
    }) }] } }] });
    const response = await call('POST', '/api/ai/stock-tx', { image: { mimeType: 'image/jpeg', data: JPEG_B64 } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ transactions: [{ ticker: '2330.TW', date: '113/12/04', grossAmount: 20000 }], usedToday: 1 });
    const requests = geminiCalls.filter(({ url }) => url.endsWith(':streamGenerateContent?alt=sse'));
    expect(requests).toHaveLength(1);
    expect((requests[0].body as { contents: Array<{ parts: Array<{ inlineData?: unknown }> }> }).contents[0].parts[0].inlineData)
      .toEqual({ mimeType: 'image/jpeg', data: JPEG_B64 });
    expect(await db.prepare('SELECT COUNT(*) AS n FROM stock_transactions').first()).toEqual({ n: 0 });
    expect((await call('POST', '/api/ai/stock-tx', {})).status).toBe(400);
    expect(await db.prepare('SELECT requests FROM ai_usage').first()).toEqual({ requests: 1 });
  });

  it('spends one Gemini request for an affordability opinion and shares only anonymous statistics', async () => {
    await call('PUT', '/api/ai/key', { apiKey: KEY });
    geminiReply = () => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({
      recommendation: 'next_month', comment: '餘額少了 500 元。可以等預算寬鬆再買。',
    }) }] } }] });
    const res = await call('POST', '/api/ai/affordability', {
      category: '日用品', pet: 'shiba', style: 'strict', itemName: '私密品項', amount: 3000,
      scenarios: [{ term: 1, budgetPctChange: -15, maxGoalDelayMonths: 2, account: '私密帳戶', amount: 3000 }],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ recommendation: 'next_month', comment: '可以等預算寬鬆再買。', usedToday: 1 });
    const requests = geminiCalls.filter(({ url }) => url.endsWith(':streamGenerateContent?alt=sse'));
    expect(requests).toHaveLength(1);
    const submitted = JSON.stringify(requests[0].body);
    expect(submitted).toContain('柴犬栗栗');
    expect(submitted).toContain('嚴格守財');
    expect(submitted).toContain('budgetPctChange');
    expect(submitted).not.toMatch(/私密|3000/);
    expect(await db.prepare('SELECT requests FROM ai_usage').first()).toEqual({ requests: 1 });
  });

  it('returns receipt warranties for user confirmation without writing memos', async () => {
    await call('PUT', '/api/ai/key', { apiKey: KEY });
    const suggestedMemo = {
      title: '冷氣保固', modelOrSpec: 'DX', warrantyMonths: 24, serialOrOrderNo: 'SN1', checklistItems: ['註冊保固'],
    };
    geminiReply = () => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({
      entries: [
        { date: '2026-12-04', itemName: '冷氣', amount: 20000, currency: 'TWD', suggestedMemo },
        { date: '2026-12-04', itemName: '咖啡', amount: 60, currency: 'TWD' },
      ],
    }) }] } }] });
    const result = await call('POST', '/api/ai/quick-entry', {
      ...quickBody, text: '', image: { mimeType: 'image/jpeg', data: JPEG_B64 },
    });
    expect(result.status).toBe(200);
    const data = await result.json() as { entries: Array<{ suggestedMemo?: unknown }> };
    expect(data.entries[0].suggestedMemo).toEqual(suggestedMemo);
    expect(data.entries[1].suggestedMemo).toBeUndefined();
    expect(JSON.stringify(geminiCalls.at(-1)?.body)).toContain('warrantyMonths');
    expect(await db.prepare('SELECT COUNT(*) AS n FROM memos').first()).toEqual({ n: 0 });
    expect(await db.prepare('SELECT COUNT(*) AS n FROM cashflow_logs').first()).toEqual({ n: 0 });
    expect(await db.prepare('SELECT requests FROM ai_usage').first()).toEqual({ requests: 1 });
  });

  it('sends a receipt photo to Gemini before the hint text, and caps the body size', async () => {
    await call('PUT', '/api/ai/key', { apiKey: KEY });
    const res = await call('POST', '/api/ai/quick-entry', {
      ...quickBody,
      text: '',
      image: { mimeType: 'image/jpeg', data: JPEG_B64 },
    });
    expect(res.status).toBe(200);
    const body = geminiCalls.at(-1)!.body as {
      systemInstruction: { parts: Array<{ text: string }> };
      contents: Array<{ parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> }>;
    };
    expect(body.contents[0].parts[0].inlineData).toEqual({ mimeType: 'image/jpeg', data: JPEG_B64 });
    expect(body.contents[0].parts[1].text).toBe('請依照圖片記帳。');
    expect(body.systemInstruction.parts[0].text).toContain('民國年');
    const huge = await call('POST', '/api/ai/quick-entry', {
      ...quickBody,
      image: { mimeType: 'image/jpeg', data: '/9j/' + 'A'.repeat(3_200_000) },
    });
    expect(huge.status).toBe(413);
    expect(await db.prepare('SELECT requests FROM ai_usage').first()).toEqual({ requests: 1 });
  });

  it('sends a recording to Gemini before the hint text and returns what it heard (v2.73.0)', async () => {
    await call('PUT', '/api/ai/key', { apiKey: KEY });
    const wav = bytesToBase64(encodeWavPcm16(new Float32Array(16_000).map((_, i) => Math.sin(i / 8) * 0.3), 16_000));
    const entry = { date: '2026-12-03', type: '日常花費', category: '餐飲', itemName: '早餐紅茶', amount: 30, currency: 'TWD', account: null, note: '' };
    geminiReply = () =>
      Response.json({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ entries: [entry], heard: '今天吃了早餐，紅茶總共30元' }) }] } }],
        usageMetadata: { totalTokenCount: 200 },
      });
    const res = await call('POST', '/api/ai/quick-entry', { ...quickBody, text: '', audio: { mimeType: 'audio/wav', data: wav } });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { entries: unknown[]; heard?: string; usedToday: number };
    expect(data.heard).toBe('今天吃了早餐，紅茶總共30元');
    expect(data.entries).toHaveLength(1);
    expect(data.usedToday).toBe(1);
    const body = geminiCalls.at(-1)!.body as {
      systemInstruction: { parts: Array<{ text: string }> };
      contents: Array<{ parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> }>;
    };
    expect(body.contents[0].parts[0].inlineData).toEqual({ mimeType: 'audio/wav', data: wav });
    expect(body.contents[0].parts[1].text).toBe('請依照錄音記帳。');
    expect(body.systemInstruction.parts[0].text).toContain('這次附了一段錄音');
    // 打字記帳不回傳 heard（就算模型填了）
    const typed = (await (await call('POST', '/api/ai/quick-entry', quickBody)).json()) as { heard?: string };
    expect(typed.heard).toBeUndefined();
    // 照片和錄音不能一起送
    const both = await call('POST', '/api/ai/quick-entry', {
      ...quickBody,
      image: { mimeType: 'image/jpeg', data: JPEG_B64 },
      audio: { mimeType: 'audio/wav', data: wav },
    });
    expect(both.status).toBe(400);
    expect(await db.prepare('SELECT requests FROM ai_usage').first()).toEqual({ requests: 2 });
  });

  it('turns a question into query conditions only, sharing the daily limit (v2.18.0)', async () => {
    await call('PUT', '/api/ai/key', { apiKey: KEY });
    geminiReply = () =>
      Response.json({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ title: '去年車子', dateFrom: '2025-01-01', dateTo: '2025-12-31', types: [], categories: [], keywords: ['加油'], metric: 'expense', groupBy: 'none', sort: 'date' }) }] } }],
        usageMetadata: { totalTokenCount: 50 },
      });
    const res = await call('POST', '/api/ai/ledger-query', { question: '去年車子花多少', context: quickBody.context });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { query: { keywords: string[] }; usedToday: number };
    expect(data.query.keywords).toEqual(['加油']);
    expect(data.usedToday).toBe(1);
    const body = geminiCalls.at(-1)!.body as { contents: Array<{ parts: Array<{ text: string }> }>; systemInstruction: { parts: Array<{ text: string }> } };
    expect(body.contents[0].parts[0].text).toBe('去年車子花多少');
    expect(body.systemInstruction.parts[0].text).toContain('查詢條件');
    expect((await call('POST', '/api/ai/ledger-query', { question: '', context: quickBody.context })).status).toBe(400);
  });

  it('writes a monthly health check from statistics only (v2.19.0)', async () => {
    await call('PUT', '/api/ai/key', { apiKey: KEY });
    geminiReply = () =>
      Response.json({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ headline: '這個月存得不錯', insights: [{ tone: 'good', title: '儲蓄率提高', detail: '比平常多存一些' }] }) }] } }],
      });
    const res = await call('POST', '/api/ai/health-check', { stats: { month: '2026-11', entryCount: 12, income: 50000, extra: 'x' } });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { report: { headline: string; insights: unknown[] }; usedToday: number };
    expect(data.report.headline).toBe('這個月存得不錯');
    expect(data.usedToday).toBe(1);
    const text = (geminiCalls.at(-1)!.body as { contents: Array<{ parts: Array<{ text: string }> }> }).contents[0].parts[0].text;
    expect(text).toContain('"income":50000');
    expect(text).not.toContain('extra');
    expect((await call('POST', '/api/ai/health-check', { stats: { month: '2026-11', entryCount: 0 } })).status).toBe(400);
  });

  it('reads a meter photo (v2.21.0)', async () => {
    await call('PUT', '/api/ai/key', { apiKey: KEY });
    geminiReply = () =>
      Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ kind: 'meter', reading: 3482, digits: 4, confidence: 'high' }) }] } }] });
    const res = await call('POST', '/api/ai/meter-read', { image: { mimeType: 'image/jpeg', data: JPEG_B64 } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { reading: { reading: number } }).reading.reading).toBe(3482);
    const parts = (geminiCalls.at(-1)!.body as { contents: Array<{ parts: Array<{ inlineData?: unknown }> }> }).contents[0].parts;
    expect(parts[0].inlineData).toEqual({ mimeType: 'image/jpeg', data: JPEG_B64 });
    expect((await call('POST', '/api/ai/meter-read', {})).status).toBe(400);
  });

  it('writes pet lines in the chosen tone (v2.23.0)', async () => {
    await call('PUT', '/api/ai/key', { apiKey: KEY });
    geminiReply = () =>
      Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ lines: ['預算用了 84%，踩煞車！', '連續 3 天記帳，不錯'] }) }] } }] });
    const res = await call('POST', '/api/ai/pet-talk', {
      style: 'strict',
      petName: '栗栗',
      breed: '柴犬',
      stats: { mood: 'worried', usagePct: 84, streakDays: 3, todayCount: 1, daysSinceLast: 0, dayOfMonth: 4, daysInMonth: 31, hour: 21, topCategories: [{ name: '餐飲', sharePct: 60 }] },
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { lines: string[]; usedToday: number };
    expect(json.lines).toEqual(['預算用了 84%，踩煞車！', '連續 3 天記帳，不錯']);
    expect(json.usedToday).toBe(1);
    const body = geminiCalls.at(-1)!.body as { systemInstruction: { parts: Array<{ text: string }> }; contents: Array<{ parts: Array<{ text: string }> }>; generationConfig: { temperature: number } };
    expect(body.systemInstruction.parts[0].text).toContain('嚴格守財');
    expect(body.contents[0].parts[0].text).toContain('餐飲（60%）');
    expect(body.generationConfig.temperature).toBe(0.9);
  });

  it('stops at the daily limit', async () => {
    env = { ...env, AI_DAILY_LIMIT: '2' };
    await call('PUT', '/api/ai/key', { apiKey: KEY });
    expect((await call('POST', '/api/ai/quick-entry', quickBody)).status).toBe(200);
    expect((await call('POST', '/api/ai/quick-entry', quickBody)).status).toBe(200);
    const third = await call('POST', '/api/ai/quick-entry', quickBody);
    expect(third.status).toBe(429);
    expect(((await third.json()) as { error: string }).error).toMatch(/上限（2 次）/);
  });

  it('passes on Gemini quota errors and deletes the key on request', async () => {
    await call('PUT', '/api/ai/key', { apiKey: KEY });
    geminiReply = () => Response.json({ error: { status: 'RESOURCE_EXHAUSTED' } }, { status: 429 });
    expect((await call('POST', '/api/ai/quick-entry', quickBody)).status).toBe(429);
    expect((await call('DELETE', '/api/ai/key')).status).toBe(200);
    expect(((await (await call('GET', '/api/ai/status')).json()) as { configured: boolean }).configured).toBe(false);
  });

  it('explains when migration 0033 has not been run', async () => {
    db = createTestD1({ stopBefore: '0033' });
    env = { ...env, DB: db };
    const res = await app.request(
      BASE + '/api/auth/setup',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ setupSecret: 'test-bootstrap-secret-123', password: 'StrongPassword!2026' }) },
      env
    );
    cookie = `pf_session=${/pf_session=([^;]+)/.exec(res.headers.get('set-cookie') || '')![1]}`;
    const status = await call('GET', '/api/ai/status');
    expect(status.status).toBe(503);
    expect(((await status.json()) as { error: string }).error).toMatch(/0033/);
  });
});

describe('inline AI draft editing (v2.47.1)', () => {
  const [baseDraft] = normalizeAiDrafts(
    [{ date: '2026-12-07', type: CASHFLOW_TYPES.DAILY_EXPENSE, category: '餐飲', itemName: '飲品', amount: 55, currency: 'TWD', account: '中信卡', note: '' }],
    opts
  );

  it('updates itemName, amount, category, currency, date, and note cleanly', () => {
    const res = applyAiDraftEdit(
      baseDraft,
      {
        itemName: '五十嵐四季春',
        amount: '65.5',
        category: '交通',
        currency: 'JPY',
        date: '2026-12-06',
        note: '去冰微糖',
      },
      cats
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.draft).toMatchObject({
      itemName: '五十嵐四季春',
      amount: 65.5,
      category: '交通',
      currency: 'JPY',
      date: '2026-12-06',
      note: '去冰微糖',
      linkedAccountId: 'card-1',
    });
    expect(() => validateCashFlowInput({ ...res.draft, source: '手機記帳' })).not.toThrow();
  });

  it('falls back to category when itemName is cleared', () => {
    const res = applyAiDraftEdit(baseDraft, { itemName: '   ', category: '餐飲' }, cats);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.draft.itemName).toBe('餐飲');
  });

  it('rejects empty, zero, negative, or non-numeric amounts', () => {
    for (const amount of ['', '   ', 0, -10, 'abc']) {
      const res = applyAiDraftEdit(baseDraft, { amount }, cats);
      expect(res.ok, String(amount)).toBe(false);
      if (!res.ok) expect(res.field).toBe('amount');
    }
  });

  it('rejects invalid dates, types, and currencies', () => {
    const badDate = applyAiDraftEdit(baseDraft, { date: '2026-02-30' }, cats);
    expect(badDate.ok).toBe(false);
    if (!badDate.ok) expect(badDate.field).toBe('date');

    const badType = applyAiDraftEdit(baseDraft, { type: '不存在的類型' }, cats);
    expect(badType.ok).toBe(false);
    if (!badType.ok) expect(badType.field).toBe('type');

    const badCurrency = applyAiDraftEdit(baseDraft, { currency: 'BTC' }, cats);
    expect(badCurrency.ok).toBe(false);
    if (!badCurrency.ok) expect(badCurrency.field).toBe('currency');
  });

  it('resets category to a valid option when switching cashflow type', () => {
    const res = applyAiDraftEdit(baseDraft, { type: CASHFLOW_TYPES.OTHER_INCOME, category: '餐飲' }, cats);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.draft.type).toBe(CASHFLOW_TYPES.OTHER_INCOME);
      expect(res.draft.category).toBe('其他');
    }
  });

  it('clears resolved normalization warnings while preserving unresolved account warnings', () => {
    const [warned] = normalizeAiDrafts(
      [{ date: '昨天', type: '亂寫', category: '寵物', itemName: '飼料', amount: 120, currency: 'BTC', account: '玉山卡' }],
      opts
    );
    expect(warned.warnings.length).toBe(5);
    const res = applyAiDraftEdit(
      warned,
      {
        date: '2026-12-04',
        type: CASHFLOW_TYPES.DAILY_EXPENSE,
        category: '其他',
        itemName: '貓砂',
        amount: 180,
        currency: 'TWD',
        note: '',
      },
      cats
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.draft.warnings).toEqual(['找不到帳戶「玉山卡」']);
      expect(res.draft.itemName).toBe('貓砂');
      expect(res.draft.amount).toBe(180);
    }
  });

  it('resolveAiDraftCategories keeps custom current category without duplicating standard ones', () => {
    expect(resolveAiDraftCategories(CASHFLOW_TYPES.DAILY_EXPENSE, cats, '餐飲')).toEqual(['餐飲', '交通', '其他']);
    expect(resolveAiDraftCategories(CASHFLOW_TYPES.DAILY_EXPENSE, cats, '自訂寵物')).toEqual(['餐飲', '交通', '其他', '自訂寵物']);
    expect(resolveAiDraftCategories('未知', cats)).toEqual(['其他']);
  });
});

