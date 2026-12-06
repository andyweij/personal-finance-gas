/**
 * Gemini 呼叫失敗時的訊息與 log：逾時、連不上、輸出被截斷要分得出來；log 不能含使用者內容。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GEMINI_QUICK_ENTRY_SCHEMA } from '../shared/aiQuickEntry';
import type { AiQuickEntryRequest } from '../shared/aiQuickEntry';
import { geminiGenerateJson, geminiQuickEntry, geminiThinkingConfigs } from '../worker/ai';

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
  it('keeps the default output limit and labels the request', async () => {
    let body: { generationConfig: { maxOutputTokens: number } } | null = null;
    const f = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return okBody('{"entries":[]}');
    }) as unknown as typeof fetch;
    await geminiQuickEntry('k', 'gemini-2.5-flash', req, f);
    expect(body!.generationConfig.maxOutputTokens).toBe(4096);
    expect(logs.join()).toContain('"label":"quick-entry"');
  });

  it('sends only schema keywords Gemini accepted before (no maxItems; optional warranty memo fields)', () => {
    const text = JSON.stringify(GEMINI_QUICK_ENTRY_SCHEMA);
    expect(text).not.toContain('maxItems');
    expect('required' in GEMINI_QUICK_ENTRY_SCHEMA.properties.entries.items.properties.suggestedMemo).toBe(false);
  });
});

describe('thinking settings', () => {
  it('turns thinking off on 2.5 Flash and lowers it on Gemini 3 models', () => {
    expect(geminiThinkingConfigs('gemini-2.5-flash')).toEqual([{ thinkingBudget: 0 }]);
    expect(geminiThinkingConfigs('gemini-3.5-flash')).toEqual([{ thinkingLevel: 'low' }]);
    expect(geminiThinkingConfigs('gemini-3.5-flash', 'minimal')).toEqual([{ thinkingLevel: 'minimal' }, { thinkingLevel: 'low' }]);
    expect(geminiThinkingConfigs('gemini-2.5-pro')).toEqual([]);
  });

  const rejecting = (rejected: string[], sent: Array<Record<string, unknown>>) =>
    (async (_url: string, init: RequestInit) => {
      const config = JSON.parse(String(init.body)).generationConfig;
      sent.push(config);
      const level = config.thinkingConfig?.thinkingLevel;
      if (level && rejected.includes(level)) {
        return new Response(JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: `thinking_level ${level} is not supported for this model` } }), { status: 400 });
      }
      return okBody('{"ok":true}');
    }) as unknown as typeof fetch;

  it('falls back from minimal to low when the model does not support minimal', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const r = await geminiGenerateJson('k', 'gemini-3.5-flash', { ...opts, thinking: 'minimal' }, rejecting(['minimal'], sent));
    expect(r.text).toBe('{"ok":true}');
    expect(sent.map((c) => c.thinkingConfig)).toEqual([{ thinkingLevel: 'minimal' }, { thinkingLevel: 'low' }]);
    expect(logs.join()).toContain('retry_with_next_thinking_config');
    expect(logs.join()).toContain('"thinking":{"thinkingLevel":"low"}');
  });

  it('drops the thinking setting when the model accepts none of them', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const r = await geminiGenerateJson('k', 'gemini-3.5-flash', { ...opts, thinking: 'minimal' }, rejecting(['minimal', 'low'], sent));
    expect(r.text).toBe('{"ok":true}');
    expect(sent).toHaveLength(3);
    expect(sent[2].thinkingConfig).toBeUndefined();
    expect(logs.join()).toContain('retry_without_thinking_config');
  });

  it('does not retry other 400 errors and logs Gemini\'s reason', async () => {
    let calls = 0;
    const f = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: 'Invalid JSON payload: response_schema' } }), { status: 400 });
    }) as unknown as typeof fetch;
    await expect(geminiGenerateJson('k', 'gemini-3.5-flash', opts, f)).rejects.toThrow('400');
    expect(calls).toBe(1);
    expect(logs.join()).toContain('INVALID_ARGUMENT Invalid JSON payload: response_schema');
  });
});

describe('photo quick entry', () => {
  it('uses minimal thinking and a 60-second limit', async () => {
    let config: Record<string, unknown> | null = null;
    const f = (async (_url: string, init: RequestInit) => {
      config = JSON.parse(String(init.body)).generationConfig;
      return okBody('{"entries":[]}');
    }) as unknown as typeof fetch;
    const photo: AiQuickEntryRequest = { ...req, text: '', image: { mimeType: 'image/jpeg', data: '/9j/AAAAAAAAAAAAAAAA' } };
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await geminiQuickEntry('k', 'gemini-3.5-flash', photo, f);
    expect(config!.thinkingConfig).toEqual({ thinkingLevel: 'minimal' });
    expect(timeout).toHaveBeenCalledWith(60_000);
    expect(logs.join()).toContain('"label":"quick-entry-photo"');
  });
});
