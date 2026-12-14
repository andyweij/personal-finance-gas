/** Pkg N (docs/SDD_mcp_server.md §3, §4.5, §9): POST /api/mcp through the real app. */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changeUserPassword, getUserById, hashSecretPbkdf2 } from '../worker/auth';
import { createApp } from '../worker/index';
import { createMcpToken, MCP_DAILY_ROWS_PER_USER, MCP_DAILY_ROWS_TOTAL, type McpScope } from '../worker/mcp/auth';
import { MCP_TOOLS } from '../worker/mcp/tools';
import type { WorkerEnv } from '../worker/types';
import { ALL_SCOPES, insert, seedAccount, seedRandomAccount, TS } from './helpers/mcpFixture';
import { createCountingD1, createTestD1 } from './helpers/mockD1';

const URL_ = 'https://app.example/api/mcp';
const app = createApp();
let db: D1Database;
let env: WorkerEnv;

beforeEach(async () => {
  db = createTestD1();
  env = { DB: db, MCP_ENABLED: 'true', APP_TIMEZONE: 'Asia/Taipei' } as WorkerEnv;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const issue = async (user = 'u', scopes: McpScope[] = ALL_SCOPES) =>
  createMcpToken(db, (await getUserById(db, user))!, { name: 't', scopes, expiresInDays: 90 });

const JSON_HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
const call = (name: string, args: object = {}) =>
  JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });

/** One 2025-11-25 request. The SDK answers those as an event stream that ends right after the result. */
async function post(token: string | null, body: string, headers: Record<string, string> = {}, useEnv = env) {
  const res = await app.request(URL_, {
    method: 'POST', body,
    headers: { ...JSON_HEADERS, 'mcp-protocol-version': '2025-11-25', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
  }, useEnv);
  const text = await res.text();
  const data = /^data: (\{.*)$/m.exec(text)?.[1] ?? text;
  let json: any = null;
  try {
    json = JSON.parse(data);
  } catch {
    // not JSON
  }
  return { status: res.status, headers: res.headers, text, json };
}

const contentTypes: string[] = [];
function connect(token: string, mode: 'legacy' | 'auto') {
  const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode } });
  const transport = new StreamableHTTPClientTransport(new URL(URL_), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    fetch: async (url, init) => {
      const res = await app.request(String(url), init as RequestInit, env);
      if (res.status === 200) contentTypes.push((res.headers.get('content-type') ?? '').split(';')[0]);
      return res;
    },
  });
  return client.connect(transport).then(() => client);
}

describe('protocol', () => {
  it.each([['legacy', /^2025-/], ['auto', /^2026-07-28$/]] as const)('%s clients connect, list and call every tool', async (mode, version) => {
    await seedRandomAccount(db, 'u', new Date().toISOString().slice(0, 10), 3);
    const warn = vi.spyOn(console, 'warn');
    contentTypes.length = 0;
    const client = await connect((await issue()).token, mode);
    expect(client.getNegotiatedProtocolVersion()).toMatch(version);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(MCP_TOOLS.map((t) => t.name).sort());
    for (const tool of tools) {
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
      expect(tool.outputSchema).toBeTruthy();
      const args = tool.name === 'get_spending_breakdown' ? { from_month: '2026-01', to_month: '2026-12' } : {};
      // The client also validates the result against outputSchema
      const result: any = await client.callTool({ name: tool.name, arguments: args });
      expect(result.isError, tool.name).toBeFalsy();
      expect(result.structuredContent.currency).toBe('TWD');
      expect(result.content[0].text).toContain(JSON.stringify(result.structuredContent));
    }
    const bad: any = await client.callTool({ name: 'get_cashflow_summary', arguments: { days: 999 } }).catch((e) => ({ isError: true, e }));
    expect(bad.isError).toBe(true);
    await client.close();
    // §3: the current revision answers with plain JSON, and a normal session logs nothing
    if (mode === 'auto') expect(new Set(contentTypes)).toEqual(new Set(['application/json']));
    expect(warn).not.toHaveBeenCalled();
  });

  it('a partial page says so before the data', async () => {
    const w = await seedAccount(db, 'u');
    const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    for (let i = 0; i < 3; i++) await w.log(`l${i}`, today, 1);
    const { json } = await post((await issue()).token, call('search_transactions', { limit: 2 }));
    expect(json.result.content[0].text).toMatch(/^這是部分結果，共 3 筆，請用 next_cursor/);
  });

  it('a subscription is refused at once instead of holding the request', async () => {
    await seedAccount(db, 'u');
    const { token } = await issue();
    const meta = {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 't', version: '1' },
      'io.modelcontextprotocol/clientCapabilities': {},
    };
    const started = Date.now();
    const { text } = await post(
      token,
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'subscriptions/listen', params: { _meta: meta, notifications: { toolsListChanged: true } } }),
      { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'subscriptions/listen' }
    );
    expect(Date.now() - started).toBeLessThan(1000);
    expect(text).toContain('Subscription limit');
  });

  it('checks the switch, then Origin, then the method, then the token', async () => {
    await seedAccount(db, 'u');
    const { token } = await issue();
    const request = (method: string, headers: Record<string, string> = {}, useEnv = env) =>
      app.request(URL_, { method, headers, ...(method === 'POST' ? { body: '{}' } : {}) }, useEnv);
    for (const method of ['GET', 'HEAD', 'OPTIONS', 'DELETE', 'PUT', 'POST']) {
      for (const origin of ['https://evil.example', 'null', 'garbage']) {
        const res = await request(method, { origin, authorization: `Bearer ${token}` });
        expect(res.status, `${method} ${origin}`).toBe(403);
        expect([...res.headers.keys()].some((h) => h.startsWith('access-control-'))).toBe(false);
        for (const MCP_ENABLED of [undefined, '', 'false', 'TRUE']) {
          expect((await request(method, { origin }, { ...env, MCP_ENABLED })).status).toBe(404);
        }
      }
      if (method === 'POST') continue;
      for (const headers of [{}, { origin: 'https://app.example' }] as Array<Record<string, string>>) {
        const res = await request(method, headers);
        expect(res.status, method).toBe(405);
        expect(res.headers.get('allow')).toBe('POST');
      }
    }
    expect((await request('POST')).status).toBe(401);
    expect((await request('POST', { origin: 'https://app.example' })).headers.get('www-authenticate')).toBe('Bearer');
  });

  it('rejects oversized, malformed and batched bodies', async () => {
    await seedAccount(db, 'u');
    const { token } = await issue();
    expect((await post(token, JSON.stringify({ pad: 'x'.repeat(65_536) }))).status).toBe(413);
    expect((await post(token, '{bad')).status).toBe(400);
    expect((await post(token, '')).status).toBe(400);
    expect((await post(token, `[${call('get_financial_overview')},${call('get_financial_overview')}]`)).status).toBe(400);
    expect((await post(token, 'null')).status).toBe(400);
    expect((await db.prepare('SELECT COUNT(*) AS n FROM mcp_usage').first<{ n: number }>())!.n).toBe(0);
  });
});

describe('authorization', () => {
  it('a cookie does not open the MCP endpoint and a token does not open other APIs', async () => {
    const salt = '00112233445566778899aabbccddeeff';
    await insert(db, 'users', {
      id: 'u', username: 'mom', password_hash: await hashSecretPbkdf2('OldPassword123!', salt), password_salt: salt, created_at: TS, updated_at: TS,
    });
    const login = await app.request('/api/auth/login', {
      method: 'POST', body: JSON.stringify({ username: 'mom', password: 'OldPassword123!' }), headers: { ...JSON_HEADERS, 'content-length': '53' },
    }, env);
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    expect((await post(null, call('get_financial_overview'), { cookie })).status).toBe(401);
    const { token } = await issue();
    expect((await post(token, call('get_financial_overview'))).status).toBe(200);
    for (const path of ['/api/sync', '/api/mcp-tokens']) {
      const res = await app.request(path, {
        method: path === '/api/sync' ? 'POST' : 'GET', headers: { ...JSON_HEADERS, authorization: `Bearer ${token}` },
        ...(path === '/api/sync' ? { body: '{}' } : {}),
      }, env);
      expect(res.status, path).toBe(401);
    }
    await changeUserPassword(db, 'u', 'OldPassword123!', 'NewPassword456!');
    expect((await post(token, call('get_financial_overview'))).status).toBe(401);
  });

  it('each scope lists only its own tools; calling another one is refused without reading data', async () => {
    await seedAccount(db, 'u');
    for (const scope of ALL_SCOPES) {
      const { token } = await issue('u', [scope]);
      const list = await post(token, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
      expect(list.json.result.tools.map((t: any) => t.name).sort()).toEqual(MCP_TOOLS.filter((t) => t.scope === scope).map((t) => t.name).sort());
      for (const tool of MCP_TOOLS.filter((t) => t.scope !== scope)) {
        const res = await post(token, call(tool.name));
        expect(res.status).toBe(403);
        expect(res.headers.get('www-authenticate')).toBe(`Bearer error="insufficient_scope", scope="${tool.scope}"`);
      }
      await db.prepare("DELETE FROM auth_rate_limits").run();
    }
    expect((await db.prepare('SELECT COUNT(*) AS n FROM mcp_usage').first<{ n: number }>())!.n).toBe(0);
  });

  it('503 before the migration', async () => {
    const old = createTestD1({ stopBefore: '0043' });
    const res = await post(`pfm_${'A'.repeat(43)}`, call('get_portfolio'), {}, { ...env, DB: old });
    expect(res.status).toBe(503);
  });
});

describe('limits', () => {
  it('60 requests per minute and token, then 429 with Retry-After', async () => {
    await seedAccount(db, 'u');
    const { token } = await issue();
    const other = await issue();
    const ping = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
    for (let i = 0; i < 60; i++) expect((await post(token, ping)).status).toBe(200);
    const blocked = await post(token, ping);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await post(other.token, ping)).status).toBe(200);
  });

  it('updates last_used_at at most once per hour, and stays within 6 D1 queries', async () => {
    await seedRandomAccount(db, 'u', new Date().toISOString().slice(0, 10), 4);
    const { token, summary } = await issue();
    const lastUsed = async () =>
      (await db.prepare('SELECT last_used_at AS v FROM mcp_tokens WHERE id = ?').bind(summary.id).first<{ v: string | null }>())!.v;
    expect(await lastUsed()).toBeNull();
    for (const tool of MCP_TOOLS) {
      await db.prepare('UPDATE mcp_tokens SET last_used_at = NULL').run(); // the most expensive case
      const counting = createCountingD1(db);
      const args = tool.name === 'get_spending_breakdown' ? { from_month: '2026-01', to_month: '2026-12' }
        : tool.name === 'search_transactions' ? { ledger: 'default' } : {};
      const res = await post(token, call(tool.name, args), {}, { ...env, DB: counting.db });
      expect(res.json.result.isError, tool.name).toBeFalsy();
      expect(counting.count(), tool.name).toBeLessThanOrEqual(6);
    }
    const first = await lastUsed();
    expect(first).not.toBeNull();
    await post(token, call('get_portfolio'));
    expect(await lastUsed()).toBe(first);
    await db.prepare('UPDATE mcp_tokens SET last_used_at = ?').bind(new Date(Date.now() - 3_700_000).toISOString()).run();
    await post(token, call('get_portfolio'));
    expect(Date.parse((await lastUsed())!)).toBeGreaterThan(Date.now() - 60_000);
  });

  it('stops reading data at the daily limit, per user and in total, until the next UTC day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T10:00:00Z'));
    await seedAccount(db, 'u');
    await seedAccount(db, 'v');
    const { token } = await issue();
    const usage = (user: string) =>
      db.prepare('SELECT rows_read, calls FROM mcp_usage WHERE day = ? AND user_id = ?').bind(new Date().toISOString().slice(0, 10), user).first<{ rows_read: number; calls: number }>();
    const setUsage = async (user: string, rows: number) => {
      await db.prepare('DELETE FROM mcp_usage WHERE user_id = ?').bind(user).run();
      await insert(db, 'mcp_usage', { day: '2026-12-14', user_id: user, rows_read: rows, calls: 1 });
    };
    const isLimited = async () => {
      const counting = createCountingD1(db);
      const { json } = await post(token, call('get_financial_overview'), {}, { ...env, DB: counting.db });
      if (!json.result.isError) return false;
      expect(json.result.content[0].text).toContain('早上 8 點');
      expect(counting.count()).toBeLessThanOrEqual(3); // token, rate limit, last used: no data
      return true;
    };
    expect(await isLimited()).toBe(false);
    expect((await usage('u'))!.calls).toBe(1);
    expect((await usage('u'))!.rows_read).toBeGreaterThan(0);

    await setUsage('u', MCP_DAILY_ROWS_PER_USER - 1);
    expect(await isLimited()).toBe(false);
    expect((await usage('u'))!.rows_read).toBeGreaterThanOrEqual(MCP_DAILY_ROWS_PER_USER);
    expect(await isLimited()).toBe(true);

    await setUsage('u', 0);
    await setUsage('v', MCP_DAILY_ROWS_TOTAL);
    expect(await isLimited()).toBe(true);
    vi.setSystemTime(new Date('2026-12-15T00:00:01Z'));
    expect(await isLimited()).toBe(false);
  });

  it('a failing tool still counts its rows and never shows the internal error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await seedAccount(db, 'u');
    const { token } = await issue();
    // Fails after the data was read: the argument error is found in JavaScript
    const unknown = await post(token, call('get_budget_status', { ledger: '沒有' }));
    expect(unknown.json.result).toMatchObject({ isError: true });
    expect(unknown.json.result.content[0].text).toContain('找不到帳本');
    const row = await db.prepare('SELECT rows_read, calls FROM mcp_usage').first<{ rows_read: number; calls: number }>();
    expect(row!.calls).toBe(1);
    expect(row!.rows_read).toBeGreaterThan(0);

    await db.prepare('ALTER TABLE asset_items RENAME TO asset_items_gone').run();
    const broken = await post(token, call('get_portfolio'));
    expect(broken.status).toBe(200);
    expect(broken.json.result).toMatchObject({ isError: true });
    expect(broken.text).not.toMatch(/asset_items|SELECT|SQL|no such/i);
  });

  it('returns the result even when usage cannot be recorded', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await seedAccount(db, 'u');
    const { token } = await issue();
    const failing = new Proxy(db, {
      get: (t, prop) => prop === 'prepare'
        ? (sql: string) => { if (sql.startsWith('INSERT INTO mcp_usage')) throw new Error('boom'); return t.prepare(sql); }
        : Reflect.get(t, prop),
    });
    const { json } = await post(token, call('get_portfolio'), {}, { ...env, DB: failing });
    expect(json.result.isError).toBeFalsy();
    expect(error).toHaveBeenCalled();
  });
});

it('"today" is the date in Taiwan between 00:00 and 08:00', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-30T16:30:00Z'));
  const w = await seedAccount(db, 'u');
  await w.log('nov', '2026-11-30', 10);
  await w.log('dec', '2026-12-01', 7);
  const { json } = await post((await issue()).token, call('get_financial_overview'));
  expect(json.result.structuredContent).toMatchObject({ as_of: '2026-12-01', month: '2026-12', month_consumption: 7 });
});
