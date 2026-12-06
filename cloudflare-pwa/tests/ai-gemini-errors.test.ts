/**
 * Gemini 呼叫失敗時的訊息與 log：逾時、連不上、輸出被截斷要分得出來；log 不能含使用者內容。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GEMINI_QUICK_ENTRY_SCHEMA } from '../shared/aiQuickEntry';
import type { AiQuickEntryRequest } from '../shared/aiQuickEntry';
import { geminiGenerateJson, geminiQuickEntry } from '../worker/ai';

const req: AiQuickEntryRequest = { text: '早餐80', context: { today: '2026-12-06', categoriesByType: {}, accounts: [] } };
const opts = { system: 's', parts: [{ text: '早餐80' }], schema: {}, label: 'test' };
const okBody = (text: string, finishReason = 'STOP') =>
  new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ text }] }, finishReason }],
    usageMetadata: { totalTokenCount: 30, promptTokenCount: 20, candidatesTokenCount: 10 },
  }));

let logs: string[];
beforeEach(() => {
  logs = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { logs.push(args.join(' ')); });
});
afterEach(() => vi.restoreAllMocks());

describe('geminiGenerateJson errors', () => {
  it('reports a timeout with the limit in seconds', async () => {
    const f = (async () => { throw new DOMException('timed out', 'TimeoutError'); }) as unknown as typeof fetch;
    await expect(geminiGenerateJson('k', 'gemini-2.5-flash', { ...opts, timeoutMs: 30_000 }, f))
      .rejects.toThrow('Gemini 超過 30 秒沒有回應');
    expect(logs.join()).toContain('"outcome":"timeout"');
  });

  it('reports a connection failure separately from a timeout', async () => {
    const f = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    await expect(geminiGenerateJson('k', 'gemini-2.5-flash', opts, f)).rejects.toThrow('連不上 Gemini');
    expect(logs.join()).toContain('"outcome":"network_error"');
  });

  it('reports truncated output instead of a parse error', async () => {
    const f = (async () => okBody('{"entries":[', 'MAX_TOKENS')) as unknown as typeof fetch;
    await expect(geminiGenerateJson('k', 'gemini-2.5-flash', opts, f)).rejects.toThrow('被截斷');
    expect(logs.join()).toContain('"finishReason":"MAX_TOKENS"');
  });

  it('logs label, model, timing and token counts but never the content', async () => {
    const f = (async () => okBody('{"secret":"早餐80"}')) as unknown as typeof fetch;
    await geminiGenerateJson('k', 'gemini-2.5-flash', opts, f);
    const line = logs.find((l) => l.startsWith('[ai]'))!;
    const data = JSON.parse(line.slice('[ai] '.length));
    expect(data).toMatchObject({ label: 'test', model: 'gemini-2.5-flash', outcome: 'ok', finishReason: 'STOP', promptTokens: 20, outputTokens: 10 });
    expect(typeof data.ms).toBe('number');
    expect(line).not.toContain('早餐');
    expect(line).not.toContain('secret');
  });
});

describe('quick entry request', () => {
  it('caps output tokens and labels the request', async () => {
    let body: { generationConfig: { maxOutputTokens: number } } | null = null;
    const f = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return okBody('{"entries":[]}');
    }) as unknown as typeof fetch;
    await geminiQuickEntry('k', 'gemini-2.5-flash', req, f);
    expect(body!.generationConfig.maxOutputTokens).toBe(2048);
    expect(logs.join()).toContain('"label":"quick-entry"');
  });

  it('bounds arrays and requires the whole warranty memo when it is filled', () => {
    const item = GEMINI_QUICK_ENTRY_SCHEMA.properties.entries;
    expect(item.maxItems).toBe(10);
    expect(item.items.properties.splitWith.maxItems).toBe(10);
    const memo = item.items.properties.suggestedMemo;
    expect(memo.required).toEqual(['title', 'modelOrSpec', 'warrantyMonths', 'serialOrOrderNo', 'checklistItems']);
    expect(memo.properties.checklistItems.maxItems).toBe(12);
  });
});
