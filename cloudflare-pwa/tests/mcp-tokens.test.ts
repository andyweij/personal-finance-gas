import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminUpdateUser, changeUserPassword, createPasswordResetCode, hashSecretPbkdf2, resetPasswordWithCode } from '../worker/auth';
import { runScheduledAutomation } from '../worker/automation';
import { createApp } from '../worker/index';
import { cleanupMcpData, createMcpToken, verifyMcpToken, type McpScope } from '../worker/mcp/auth';
import { isMissingMcpTable } from '../worker/mcp/revocation';
import type { UserRow, WorkerEnv } from '../worker/types';
import { createCountingD1, createTestD1 } from './helpers/mockD1';

const PASSWORD = 'OldPassword123!';
const NEW_PASSWORD = 'NewPassword456!';
const OLD_SALT = '00112233445566778899aabbccddeeff';
const DAY = 86_400_000;
const ALL_SCOPES: McpScope[] = ['summary:read', 'forecast:read', 'transactions:read', 'portfolio:read'];

let db: D1Database;
let env: WorkerEnv;
const app = createApp();

async function seedUsers(target: D1Database) {
  const now = new Date().toISOString();
  const hash = await hashSecretPbkdf2(PASSWORD, OLD_SALT);
  for (const [id, role] of [['admin-1', 'admin'], ['mom', 'member']]) {
    await target
      .prepare(
        `INSERT INTO users (id, username, display_name, role, password_hash, password_salt, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .bind(id, id, id, role, hash, OLD_SALT, now, now)
      .run();
  }
}

beforeEach(async () => {
  db = createTestD1();
  env = { DB: db, MCP_ENABLED: 'true' } as WorkerEnv;
  await seedUsers(db);
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function login(username = 'mom', password = PASSWORD): Promise<string> {
  const res = await call('/api/auth/login', { method: 'POST', body: { username, password } });
  expect(res.status).toBe(200);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

function call(
  path: string,
  o: { method?: string; cookie?: string; body?: unknown; env?: WorkerEnv; headers?: Record<string, string> } = {}
) {
  const headers: Record<string, string> = { 'cf-connecting-ip': '10.0.0.1', ...o.headers };
  if (o.cookie) headers.cookie = o.cookie;
  const body = o.body === undefined ? undefined : JSON.stringify(o.body);
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(new TextEncoder().encode(body).length);
  }
  return app.request(path, { method: o.method || 'GET', headers, body }, o.env ?? env);
}

const createBody = (over: Record<string, unknown> = {}) => ({
  name: '我的筆電',
  scopes: ['summary:read'],
  expiresInDays: 90,
  password: PASSWORD,
  ...over,
});

const getUser = async (id = 'mom') => (await db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<UserRow>())!;
const issue = async (id = 'mom', scopes = ALL_SCOPES) =>
  createMcpToken(db, await getUser(id), { name: 'test', scopes, expiresInDays: 90 });
const verify = (token: string, target = db) => verifyMcpToken(target, `Bearer ${token}`);
const count = async (table: string) => (await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
const setUser = (sql: string) => db.prepare(`UPDATE users SET ${sql} WHERE id = 'mom'`).run();

/** Runs `action` right before the next batch(): another request that gets in after the password was verified. */
function beforeBatch(action: () => Promise<unknown>): D1Database {
  let done = false;
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'batch') {
        return async (stmts: D1PreparedStatement[]) => {
          if (!done) {
            done = true;
            await action();
          }
          return target.batch(stmts);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

async function snapshot() {
  const out: Record<string, unknown[]> = {};
  for (const t of ['users', 'auth_passkeys', 'auth_sessions', 'auth_security_events', 'auth_password_resets', 'mcp_tokens']) {
    out[t] = (await db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()).results;
  }
  return out;
}

describe('verifyMcpToken', () => {
  it('有效的 token 回傳使用者與 scope，只用一次查詢', async () => {
    const { token } = await issue('mom', ['summary:read', 'portfolio:read']);
    expect(token).toMatch(/^pfm_[A-Za-z0-9_-]{43}$/);
    const counting = createCountingD1(db);
    expect(await verify(token, counting.db)).toMatchObject({ userId: 'mom', scopes: ['summary:read', 'portfolio:read'] });
    expect(counting.count()).toBe(1);
  });

  it('缺少或格式錯誤的 token 不查資料庫', async () => {
    const { token } = await issue();
    const counting = createCountingD1(db);
    for (const header of [undefined, '', token, `Basic ${token}`, 'Bearer ', 'Bearer pfm_short', `Bearer ${token}x`, `Bearer x${token}`]) {
      expect(await verifyMcpToken(counting.db, header)).toBeNull();
    }
    expect(counting.count()).toBe(0);
    expect(await verify(`pfm_${'A'.repeat(43)}`)).toBeNull();
  });

  it.each([
    ['過期', "UPDATE mcp_tokens SET expires_at = '2020-01-01T00:00:00.000Z'"],
    ['已撤銷', "UPDATE mcp_tokens SET revoked_at = '2020-01-01T00:00:00.000Z'"],
    ['帳號停用', "UPDATE users SET is_active = 0 WHERE id = 'mom'"],
    ['帳號不存在', "DELETE FROM users WHERE id = 'mom'"],
    // 模擬不認得 mcp_tokens 的舊版 Worker 改密碼：只換雜湊與 salt，沒有撤銷
    ['密碼已由舊版 Worker 更換', "UPDATE users SET password_hash = 'x', password_salt = 'ffff' WHERE id = 'mom'"],
  ])('%s時失效', async (_label, sql) => {
    const { token } = await issue();
    expect(await verify(token)).not.toBeNull();
    await db.prepare(sql).run();
    expect(await verify(token)).toBeNull();
  });

  it('不認得的 scope 不會授權', async () => {
    const { token } = await issue('mom', ['summary:read']);
    await db.prepare("UPDATE mcp_tokens SET scopes = 'summary:read drafts:write admin'").run();
    expect((await verify(token))?.scopes).toEqual(['summary:read']);
  });
});

describe('/api/mcp-tokens', () => {
  it('建立、列出與撤銷；明文只出現一次，資料庫與 log 都找不到', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const cookie = await login();
    const res = await call('/api/mcp-tokens', { method: 'POST', cookie, body: createBody() });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { token, tokenInfo } = (await res.json()) as { token: string; tokenInfo: { id: string; expiresAt: string; createdAt: string } };
    expect(await verify(token)).toMatchObject({ userId: 'mom', scopes: ['summary:read'], tokenId: tokenInfo.id });
    expect(Date.parse(tokenInfo.expiresAt) - Date.parse(tokenInfo.createdAt)).toBe(90 * DAY);

    const list = await (await call('/api/mcp-tokens', { cookie })).text();
    expect(JSON.parse(list)).toMatchObject({
      enabled: true,
      tokens: [{ ...tokenInfo, name: '我的筆電', hint: token.slice(-4), status: 'active', lastUsedAt: null }],
    });
    for (const secret of [token, 'hash', 'salt', OLD_SALT]) expect(list).not.toContain(secret);

    const status = (await (await call('/api/auth/status', { cookie })).json()) as { securityNotices: unknown[] };
    expect(status.securityNotices).toMatchObject([{ kind: 'mcp_token_created' }]);

    for (let i = 0; i < 2; i++) {
      expect((await call(`/api/mcp-tokens/${tokenInfo.id}`, { method: 'DELETE', cookie })).status).toBe(200);
      expect(await verify(token)).toBeNull();
    }

    const tables = (await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<{ name: string }>()).results;
    for (const { name } of tables) {
      const dump = JSON.stringify((await db.prepare(`SELECT * FROM "${name}"`).all()).results);
      expect(dump, name).not.toContain(token);
      expect(dump, name).not.toContain(token.slice(4));
    }
    expect(JSON.stringify(logs.flatMap((l) => l.mock.calls))).not.toContain(token.slice(4));
  });

  it('需要登入；MCP token 不能當作登入憑證', async () => {
    const { token } = await issue();
    for (const headers of [{}, { authorization: `Bearer ${token}` }, { cookie: `pf_session=${token}` }] as Record<string, string>[]) {
      expect((await call('/api/mcp-tokens', { headers })).status).toBe(401);
      expect((await call('/api/mcp-tokens', { method: 'POST', headers, body: createBody() })).status).toBe(401);
      expect((await call('/api/sync', { method: 'POST', headers, body: {} })).status).toBe(401);
    }
  });

  it('看不到也不能撤銷別人的 token', async () => {
    const { token, summary } = await issue('admin-1');
    const cookie = await login();
    expect(await (await call('/api/mcp-tokens', { cookie })).json()).toMatchObject({ tokens: [] });
    expect((await call(`/api/mcp-tokens/${summary.id}`, { method: 'DELETE', cookie })).status).toBe(404);
    expect(await verify(token)).not.toBeNull();
  });

  it.each([
    ['沒有名稱', { name: '  ' }, 'INVALID_NAME'],
    ['名稱過長', { name: 'a'.repeat(41) }, 'INVALID_NAME'],
    ['沒有權限', { scopes: [] }, 'INVALID_SCOPES'],
    ['權限格式錯誤', { scopes: 'summary:read' }, 'INVALID_SCOPES'],
    ['尚未支援的權限', { scopes: ['summary:read', 'drafts:write'] }, 'INVALID_SCOPES'],
    ['不允許的期限', { expiresInDays: 36500 }, 'INVALID_EXPIRY'],
    ['期限型別錯誤', { expiresInDays: '90' }, 'INVALID_EXPIRY'],
  ])('%s：回 400，不計入嘗試次數', async (_label, over, code) => {
    const cookie = await login();
    const res = await call('/api/mcp-tokens', { method: 'POST', cookie, body: createBody(over) });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code });
    expect(await count('mcp_tokens')).toBe(0);
    expect(await count('auth_rate_limits')).toBe(0);
  });

  it('主密碼錯誤會限制次數；成功後重新計算，且不更新最後登入時間', async () => {
    const cookie = await login();
    const lastLogin = (await getUser()).last_login_at;
    const attempt = (password: unknown) => call('/api/mcp-tokens', { method: 'POST', cookie, body: createBody({ password }) });
    expect((await attempt('wrong')).status).toBe(403);
    expect((await attempt(PASSWORD)).status).toBe(200);
    for (const bad of ['wrong', '', undefined, 123, 'wrong']) expect((await attempt(bad)).status).toBe(403);
    expect((await attempt(PASSWORD)).status).toBe(429);
    expect(await count('mcp_tokens')).toBe(1);
    expect((await getUser()).last_login_at).toBe(lastLogin);
  });
});

describe('建立時的原子檢查', () => {
  it('已有 4 個 token 時同時送出兩個建立請求，只有一個成功', async () => {
    for (let i = 0; i < 4; i++) await issue();
    const cookie = await login();
    const results = await Promise.all([1, 2].map(() => call('/api/mcp-tokens', { method: 'POST', cookie, body: createBody() })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const rejected = (await results.find((r) => r.status === 409)!.json()) as Record<string, unknown>;
    expect(rejected.code).toBe('TOKEN_LIMIT_REACHED');
    expect(rejected).not.toHaveProperty('token');
    expect(await count('mcp_tokens')).toBe(5);
    expect(await count('auth_security_events')).toBe(5);
  });

  it('過期、已撤銷、憑證已更換的 token 與別人的 token 不佔名額', async () => {
    for (let i = 0; i < 5; i++) await issue('admin-1');
    for (let i = 0; i < 5; i++) await issue();
    await expect(issue()).rejects.toMatchObject({ code: 'TOKEN_LIMIT_REACHED' });
    const ids = (await db.prepare("SELECT id FROM mcp_tokens WHERE user_id = 'mom'").all<{ id: string }>()).results;
    const changes = ["expires_at = '2020-01-01T00:00:00.000Z'", "revoked_at = '2020-01-01T00:00:00.000Z'", "credential_salt = 'old'"];
    for (const [i, change] of changes.entries()) {
      await db.prepare(`UPDATE mcp_tokens SET ${change} WHERE id = ?`).bind(ids[i].id).run();
      await issue();
      await expect(issue()).rejects.toMatchObject({ code: 'TOKEN_LIMIT_REACHED' });
    }
  });

  it.each([
    ['改密碼', () => changeUserPassword(db, 'mom', PASSWORD, NEW_PASSWORD), 409, 'PASSWORD_CHANGED'],
    ['改成相同的密碼', () => changeUserPassword(db, 'mom', PASSWORD, PASSWORD), 409, 'PASSWORD_CHANGED'],
    ['停用帳號', () => adminUpdateUser(db, 'admin-1', 'mom', { isActive: false }), 403, 'ACCOUNT_DISABLED'],
  ])('驗證主密碼後、寫入前%s：不建立，也不回傳明文', async (_label, action, status, code) => {
    const cookie = await login();
    const racing = { ...env, DB: beforeBatch(action) };
    const res = await call('/api/mcp-tokens', { method: 'POST', cookie, body: createBody(), env: racing });
    expect(res.status).toBe(status);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe(code);
    expect(JSON.stringify(body)).not.toContain('pfm_');
    expect(await count('mcp_tokens')).toBe(0);
    expect(await count('auth_security_events')).toBe(0);
  });

  it('安全事件寫入失敗時不建立 token', async () => {
    await db.exec("CREATE TRIGGER fail BEFORE INSERT ON auth_security_events BEGIN SELECT RAISE(ABORT, 'simulated failure'); END");
    await expect(issue()).rejects.toThrow('simulated failure');
    expect(await count('mcp_tokens')).toBe(0);
  });
});

describe('總開關 MCP_ENABLED', () => {
  it.each([undefined, '', 'false', 'TRUE', 'true ', '1'])('值為 %j 時拒絕建立，仍可列出與撤銷', async (value) => {
    const { token, summary } = await issue();
    const cookie = await login();
    const off = { ...env, MCP_ENABLED: value };
    const before = await snapshot();
    const res = await call('/api/mcp-tokens', { method: 'POST', cookie, body: createBody(), env: off });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'MCP_DISABLED' });
    expect(await snapshot()).toEqual(before);
    expect(await count('auth_rate_limits')).toBe(0);

    expect(await (await call('/api/mcp-tokens', { cookie, env: off })).json()).toMatchObject({
      enabled: false,
      tokens: [{ id: summary.id }],
    });
    expect((await call(`/api/mcp-tokens/${summary.id}`, { method: 'DELETE', cookie, env: off })).status).toBe(200);
    // 驗證函式與開關無關，所以這也代表重新開啟後仍然無效
    expect(await verify(token)).toBeNull();
  });

  it('關閉期間透過 API 改密碼或停用帳號，重新開啟後舊 token 仍無效', async () => {
    const off = { ...env, MCP_ENABLED: undefined };
    const mine = await issue();
    const cookie = await login();
    const changed = await call('/api/auth/change-password', {
      method: 'POST', cookie, env: off, body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
    });
    expect(changed.status).toBe(200);
    expect(await verify(mine.token)).toBeNull();

    const second = await issue();
    const admin = await login('admin-1');
    for (const isActive of [false, true]) {
      expect((await call('/api/admin/users/mom', { method: 'PATCH', cookie: admin, env: off, body: { isActive } })).status).toBe(200);
      expect(await verify(second.token)).toBeNull();
    }
  });
});

describe('帳號變更時在同一個交易撤銷', () => {
  let resetCode = '';
  const flows: Array<[string, () => Promise<unknown>]> = [
    ['改密碼', () => changeUserPassword(db, 'mom', PASSWORD, NEW_PASSWORD)],
    ['重設密碼', () => resetPasswordWithCode(db, { username: 'mom', resetCode, newPassword: NEW_PASSWORD })],
    ['停用帳號', () => adminUpdateUser(db, 'admin-1', 'mom', { isActive: false })],
  ];
  beforeEach(async () => {
    await login();
    ({ resetCode } = await createPasswordResetCode(db, 'admin-1', 'mom'));
  });

  it.each(flows)('%s：撤銷自己的全部 token，不影響別人；保留原本的撤銷時間', async (_label, run) => {
    const other = await issue('admin-1');
    const old = await issue();
    await db.prepare("UPDATE mcp_tokens SET revoked_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").bind(old.summary.id).run();
    await issue();
    await issue();
    await run();
    const mine = (await db.prepare("SELECT revoked_at FROM mcp_tokens WHERE user_id = 'mom' ORDER BY revoked_at").all<{ revoked_at: string | null }>()).results;
    expect(mine[0].revoked_at).toBe('2020-01-01T00:00:00.000Z');
    expect(mine.every((t) => t.revoked_at !== null)).toBe(true);
    expect(await verify(other.token)).not.toBeNull();
  });

  it.each(flows)('%s：撤銷失敗時全部回復，排除原因後可以再次成功', async (_label, run) => {
    const { token } = await issue();
    const before = await snapshot();
    await db.exec("CREATE TRIGGER fail BEFORE UPDATE ON mcp_tokens BEGIN SELECT RAISE(ABORT, 'simulated failure'); END");
    await expect(run()).rejects.toThrow('simulated failure');
    expect(await snapshot()).toEqual(before);
    expect(await verify(token)).not.toBeNull();

    await db.exec('DROP TRIGGER fail');
    await run();
    expect(await verify(token)).toBeNull();
  });

  it('其他資料表不存在時不會略過撤銷', async () => {
    await issue();
    await db.exec('DROP TABLE auth_sessions');
    await expect(changeUserPassword(db, 'mom', PASSWORD, NEW_PASSWORD)).rejects.toThrow('no such table: auth_sessions');
    expect((await getUser()).password_salt).toBe(OLD_SALT);
  });

  it('重置碼在預先檢查後被搶先使用：失敗的請求不會撤銷任何 token', async () => {
    let token = '';
    const racing = beforeBatch(async () => {
      await db.prepare('UPDATE auth_password_resets SET used_at = ?').bind(new Date().toISOString()).run();
      ({ token } = await issue());
    });
    await expect(
      resetPasswordWithCode(racing, { username: 'mom', resetCode, newPassword: NEW_PASSWORD })
    ).rejects.toThrow('重置碼無效');
    expect(await verify(token)).not.toBeNull();
  });

  it('只更新其他設定或重新啟用帳號時不撤銷', async () => {
    const { token } = await issue();
    await adminUpdateUser(db, 'admin-1', 'mom', { showUtilityTab: true });
    await adminUpdateUser(db, 'admin-1', 'mom', { isActive: true });
    expect(await verify(token)).not.toBeNull();
  });
});

describe('尚未套用 0043', () => {
  beforeEach(async () => {
    db = createTestD1({ stopBefore: '0043' });
    env = { DB: db, MCP_ENABLED: 'true' } as WorkerEnv;
    await seedUsers(db);
  });

  it('改密碼、重設密碼與停用帳號都正常，且 session 也會清除', async () => {
    const cookie = await login();
    await login();
    const changed = await call('/api/auth/change-password', {
      method: 'POST', cookie, body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
    });
    expect(changed.status).toBe(200);
    expect(await count('auth_sessions')).toBe(1);

    const { resetCode } = await createPasswordResetCode(db, 'admin-1', 'mom');
    await resetPasswordWithCode(db, { username: 'mom', resetCode, newPassword: 'ThirdPassword789!' });
    expect(await count('auth_sessions')).toBe(0);
    expect(await count('auth_security_events')).toBe(1);

    await login('mom', 'ThirdPassword789!');
    await adminUpdateUser(db, 'admin-1', 'mom', { isActive: false });
    expect((await getUser()).is_active).toBe(0);
    expect(await count('auth_sessions')).toBe(0);
  });

  it('管理 API 回 503；開關關閉時建立仍回 403', async () => {
    const cookie = await login();
    const requests = [
      call('/api/mcp-tokens', { cookie }),
      call('/api/mcp-tokens', { method: 'POST', cookie, body: createBody() }),
      call('/api/mcp-tokens/x', { method: 'DELETE', cookie }),
    ];
    for (const res of await Promise.all(requests)) {
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ code: 'MCP_NOT_MIGRATED' });
    }
    const off = await call('/api/mcp-tokens', { method: 'POST', cookie, body: createBody(), env: { ...env, MCP_ENABLED: '' } });
    expect(off.status).toBe(403);
  });

  it('每日排程略過 MCP 清理，其他清理照常', async () => {
    await db.prepare("INSERT INTO auth_challenges (challenge, purpose, expires_at) VALUES ('old', 'register', '2020-01-01')").run();
    const { steps } = await runDaily();
    expect(steps).toContainEqual({ step: 'mcp-cleanup', ok: true, detail: 'skipped: not migrated' });
    expect(await count('auth_challenges')).toBe(0);
  });

  it('既有資料可以直接套用 0043', async () => {
    await db.exec(readFileSync(resolve(__dirname, '../migrations/0043_mcp_tokens.sql'), 'utf8'));
    const { token } = await issue();
    expect(await verify(token)).not.toBeNull();
  });
});

const noNetwork = (async () => new Response('', { status: 500 })) as unknown as typeof fetch;
const runDaily = (now = new Date('2026-12-13T15:00:00.000Z'), d1QueryBudget = 50) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  return runScheduledAutomation(db, '0 15 * * *', now, { fetchImpl: noNetwork, d1QueryBudget });
};

describe('每日清理', () => {
  const now = new Date('2026-12-13T15:00:00.000Z');
  const ago = (days: number) => new Date(now.getTime() - days * DAY).toISOString();

  async function seedRows() {
    const future = ago(-60);
    for (const [id, expiresAt, revokedAt] of [
      ['active', future, null],
      ['expired-29', ago(29), null],
      ['expired-31', ago(31), null],
      ['revoked-29', future, ago(29)],
      ['revoked-31', future, ago(31)],
    ]) {
      await db
        .prepare(
          `INSERT INTO mcp_tokens (id, user_id, token_hash, token_hint, name, scopes, credential_salt, created_at, expires_at, revoked_at)
           VALUES (?, 'mom', ?, 'abcd', 'n', 'summary:read', ?, ?, ?, ?)`
        )
        .bind(id, id, OLD_SALT, ago(60), expiresAt, revokedAt)
        .run();
    }
    for (const days of [0, 7, 8]) {
      await db.prepare("INSERT INTO mcp_usage (day, user_id) VALUES (?, 'mom')").bind(ago(days).slice(0, 10)).run();
    }
  }

  it('刪除過期或撤銷超過 30 天的 token 與 7 天前的用量，只用一次查詢', async () => {
    await seedRows();
    const counting = createCountingD1(db);
    await cleanupMcpData(counting.db, now);
    expect(counting.count()).toBe(1);
    const left = (await db.prepare('SELECT id FROM mcp_tokens ORDER BY id').all<{ id: string }>()).results.map((r) => r.id);
    expect(left).toEqual(['active', 'expired-29', 'revoked-29']);
    const days = (await db.prepare('SELECT day FROM mcp_usage ORDER BY day').all<{ day: string }>()).results.map((r) => r.day);
    expect(days).toEqual(['2026-12-06', '2026-12-13']);
  });

  it('由每日排程執行；D1 預算不足時略過', async () => {
    await seedRows();
    // 月底須為每位使用者的快照保留查詢數，預算不夠時清理延到隔天
    const tight = await runDaily(new Date('2026-12-31T15:00:00.000Z'), 25);
    expect(tight.steps).toContainEqual({ step: 'mcp-cleanup', ok: true, detail: 'skipped: budget' });
    expect(await count('mcp_tokens')).toBe(5);
    const normal = await runDaily(now);
    expect(normal.steps).toContainEqual({ step: 'mcp-cleanup', ok: true });
    expect(normal.d1Queries).toBeLessThanOrEqual(50);
    expect(await count('mcp_tokens')).toBe(3);
  });

  it('清理失敗時記錄錯誤，不影響其他步驟', async () => {
    await seedRows();
    await db.exec("CREATE TRIGGER fail BEFORE DELETE ON mcp_tokens BEGIN SELECT RAISE(ABORT, 'simulated failure'); END");
    const { steps } = await runDaily(now);
    expect(steps.find((s) => s.step === 'mcp-cleanup')).toMatchObject({ ok: false });
    expect(steps.find((s) => s.step === 'auth-cleanup')).toMatchObject({ ok: true });
    expect(steps.some((s) => s.step === 'quotes')).toBe(true);
  });
});

it('只有明確的 no such table: mcp_tokens 才視為尚未遷移', () => {
  expect(isMissingMcpTable(new Error('D1_ERROR: no such table: mcp_tokens: SQLITE_ERROR'))).toBe(true);
  expect(isMissingMcpTable(new Error('no such table: main.mcp_tokens'))).toBe(true);
  for (const message of [
    'D1_ERROR: no such table: mcp_usage: SQLITE_ERROR',
    'no such table: mcp_tokens_old',
    'no such column: mcp_tokens.revoked_at',
    'D1_ERROR: database is locked: mcp_tokens',
  ]) {
    expect(isMissingMcpTable(new Error(message)), message).toBe(false);
  }
  expect(isMissingMcpTable('no such table: mcp_tokens')).toBe(false);
});
