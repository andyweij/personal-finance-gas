import { beforeEach, describe, expect, it } from 'vitest';
import { createPasswordResetCode, hashSecretPbkdf2, resetPasswordWithCode } from '../worker/auth';
import { createTestD1 } from './helpers/mockD1';

const INVALID = '帳號或重置碼無效、已過期或已被使用。';
const OLD_PASSWORD = 'OldPassword123!';
const NEW_PASSWORD = 'NewPassword456!';

describe('以管理員重置碼重設密碼：所有變更在同一個交易內完成（v2.64.1）', () => {
  let db: D1Database;
  let resetCode: string;

  beforeEach(async () => {
    db = createTestD1();
    const now = new Date().toISOString();
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const hash = await hashSecretPbkdf2(OLD_PASSWORD, 'old-salt');
    for (const [id, role] of [['admin-1', 'admin'], ['mom', 'member'], ['dad', 'member']]) {
      await db
        .prepare(
          `INSERT INTO users (id, username, display_name, role, password_hash, password_salt, pin_enabled, pin_hash, pin_salt,
             pin_rev, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'old-salt', 1, 'pin-hash', 'pin-salt', 3, 1, ?, ?)`
        )
        .bind(id, id, id, role, hash, now, now)
        .run();
      await db
        .prepare("INSERT INTO auth_passkeys (credential_id, public_key, created_at, user_id) VALUES (?, 'pk', ?, ?)")
        .bind(`cred-${id}`, now, id)
        .run();
      for (const n of [1, 2]) {
        await db
          .prepare('INSERT INTO auth_sessions (token_hash, expires_at, created_at, last_seen_at, user_id) VALUES (?, ?, ?, ?, ?)')
          .bind(`session-${id}-${n}`, future, now, now, id)
          .run();
      }
    }
    ({ resetCode } = await createPasswordResetCode(db, 'admin-1', 'mom'));
  });

  const reset = (target: D1Database = db, newPassword = NEW_PASSWORD) =>
    resetPasswordWithCode(target, { username: 'mom', resetCode, newPassword });

  /** Every row the reset may touch, for all users. */
  async function snapshot() {
    const out: Record<string, unknown[]> = {};
    for (const [table, key] of [
      ['users', 'id'],
      ['auth_passkeys', 'credential_id'],
      ['auth_sessions', 'token_hash'],
      ['auth_security_events', 'id'],
      ['auth_password_resets', 'id'],
    ]) {
      out[table] = (await db.prepare(`SELECT * FROM ${table} ORDER BY ${key}`).all()).results;
    }
    return out;
  }

  /** Runs `action` after the pre-check, right before the batch: simulates another request winning the race. */
  function beforeBatch(action: () => Promise<unknown>): D1Database {
    return new Proxy(db, {
      get(target, prop) {
        if (prop === 'batch') {
          return async (stmts: D1PreparedStatement[]) => {
            await action();
            return target.batch(stmts);
          };
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  async function expectResetDone(password = NEW_PASSWORD) {
    const user = await db.prepare("SELECT * FROM users WHERE id = 'mom'").first<Record<string, unknown>>();
    expect(user).toMatchObject({ pin_enabled: 0, pin_hash: null, pin_salt: null, pin_rev: 4 });
    expect(user?.password_hash).toBe(await hashSecretPbkdf2(password, String(user?.password_salt)));
    const after = await snapshot();
    expect(after.auth_passkeys.map((r) => (r as { user_id: string }).user_id)).toEqual(['admin-1', 'dad']);
    expect(after.auth_sessions.map((r) => (r as { user_id: string }).user_id)).toEqual(['admin-1', 'admin-1', 'dad', 'dad']);
    expect(after.auth_security_events).toHaveLength(1);
    expect(after.auth_security_events[0]).toMatchObject({
      user_id: 'mom',
      kind: 'password_reset_with_admin_code',
      actor_user_id: 'admin-1',
    });
    expect((after.auth_password_resets[0] as { used_at: string | null }).used_at).toBeTruthy();
  }

  it('成功重設：更新密碼、清除 PIN／Passkey／session、留下安全事件，且不影響其他使用者', async () => {
    const before = await snapshot();
    await expect(reset()).resolves.toEqual({ userId: 'mom', username: 'mom' });
    await expectResetDone();
    const others = (rows: unknown[]) => rows.filter((r) => (r as { id: string }).id !== 'mom');
    expect(others((await snapshot()).users)).toEqual(others(before.users));
  });

  it('同一重置碼第二次使用會失敗且不改變資料', async () => {
    await reset();
    const after = await snapshot();
    await expect(reset(db, 'AnotherPassword789!')).rejects.toThrow(INVALID);
    expect(await snapshot()).toEqual(after);
  });

  // One trigger per statement, so every position in the batch is covered, including the final claim
  it.each([
    ['更新 users', 'UPDATE ON users'],
    ['刪除 auth_passkeys', 'DELETE ON auth_passkeys'],
    ['刪除 auth_sessions', 'DELETE ON auth_sessions'],
    ['寫入 auth_security_events', 'INSERT ON auth_security_events'],
    ['標記 auth_password_resets', 'UPDATE ON auth_password_resets'],
  ])('%s 失敗時全部不變，原重置碼可以再次成功使用', async (_label, event) => {
    const before = await snapshot();
    await db.exec(`CREATE TRIGGER fail_once BEFORE ${event} BEGIN SELECT RAISE(ABORT, 'simulated failure'); END`);
    await expect(reset()).rejects.toThrow('simulated failure');
    expect(await snapshot()).toEqual(before);

    await db.exec('DROP TRIGGER fail_once');
    await reset();
    await expectResetDone();
  });

  const disable = () => db.prepare("UPDATE users SET is_active = 0 WHERE id = 'mom'").run();
  const expire = () =>
    db.prepare('UPDATE auth_password_resets SET expires_at = ?').bind(new Date(Date.now() - 1000).toISOString()).run();

  it.each([
    ['帳號停用', disable],
    ['重置碼過期', expire],
  ])('%s時拒絕且不改變資料', async (_label, change) => {
    await change();
    const before = await snapshot();
    await expect(reset()).rejects.toThrow(INVALID);
    expect(await snapshot()).toEqual(before);
  });

  it('不能用別人的重置碼', async () => {
    const before = await snapshot();
    await expect(
      resetPasswordWithCode(db, { username: 'dad', resetCode, newPassword: NEW_PASSWORD })
    ).rejects.toThrow(INVALID);
    expect(await snapshot()).toEqual(before);
  });

  it.each([
    ['帳號停用', disable],
    ['重置碼過期', expire],
    ['重置碼被另一個請求搶先使用', () => reset(db, 'WinnerPassword789!')],
  ])('預先檢查通過後才%s：拒絕且這次請求不改變任何資料', async (_label, change) => {
    let changed: unknown;
    const racing = beforeBatch(async () => {
      await change();
      changed = await snapshot();
    });
    await expect(reset(racing)).rejects.toThrow(INVALID);
    expect(changed).toBeDefined();
    expect(await snapshot()).toEqual(changed);
  });
});
