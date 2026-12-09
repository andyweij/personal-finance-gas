import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../worker/index';
import type { WorkerEnv } from '../worker/types';
import { computePinId as workerComputePinId, hashSecretPbkdf2 } from '../worker/auth';
import { computePinId as sharedComputePinId, isClientVersionAtLeast, PIN_VERIFIER_MIN_CLIENT_VERSION } from '../shared/pinId';
import {
  checkLocalPin,
  createLocalPinVerifier,
  setLocalPinIterationsForTest,
} from '../web/src/auth/pinLocal';
import { LocalFinanceDB } from '../web/src/db/localDb';
import { canUseLegacyPin, SyncEngine } from '../web/src/sync/syncEngine';
import {
  applyInitialAuthStatus,
  applyPinConfigResponse,
  isAnyLockEnabled,
  openLockScreen,
  refreshPinStatus,
  resetPinSessionStateForTest,
  triggerPinKey,
} from '../web/src/ui/securityUi';
import { savePinConfig } from '../web/src/auth/authClient';
import { applyAuthMetaToState, type AppUiState, type UiContext } from '../web/src/ui/state';
import { APP_VERSION } from '../web/src/version';
import { createTestD1 } from './helpers/mockD1';

/* ==================== Shared helpers ==================== */

function extractCookie(res: Response): string {
  const raw = res.headers.get('set-cookie') || '';
  return raw.split(';')[0] || '';
}

function makeReq(
  app: ReturnType<typeof createApp>,
  env: WorkerEnv,
  path: string,
  options: {
    method?: string;
    cookie?: string;
    body?: unknown;
    ip?: string;
    expectedUser?: string;
    clientVersion?: string;
  } = {}
) {
  const headers: Record<string, string> = {
    'cf-connecting-ip': options.ip || '10.0.0.1',
  };
  if (options.cookie) headers['cookie'] = options.cookie;
  if (options.expectedUser) headers['x-expected-user'] = options.expectedUser;
  if (options.clientVersion !== undefined) headers['x-client-version'] = options.clientVersion;
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  return app.request(
    path,
    {
      method: options.method || 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    },
    env
  );
}

function setupMockLockDom() {
  const elements: Record<string, Record<string, unknown>> = {};
  const makeEl = (id: string) => {
    const classes = new Set<string>();
    const node: Record<string, unknown> = {
      id,
      textContent: '',
      innerHTML: '',
      style: {} as Record<string, string>,
      dataset: {} as Record<string, string>,
      children: [] as unknown[],
      className: '',
      offsetWidth: 0,
      appendChild(child: unknown) {
        (node.children as unknown[]).push(child);
        return child;
      },
      replaceChildren() {
        (node.children as unknown[]).length = 0;
      },
      classList: {
        add: (c: string) => classes.add(c),
        remove: (c: string) => classes.delete(c),
        contains: (c: string) => classes.has(c),
        toggle: (c: string, force?: boolean) => {
          if (force === undefined) {
            if (classes.has(c)) classes.delete(c);
            else classes.add(c);
          } else if (force) classes.add(c);
          else classes.delete(c);
        },
      },
    };
    elements[id] = node;
    return node;
  };

  for (const id of [
    'lockScreen',
    'pinDots',
    'pinError',
    'lockFaceIdBtn',
    'pinPad',
    'lockUsePasswordBtn',
    'lockSub',
    'lockNowBtn',
    'securityBtn',
    'maskEyeSvg',
    'maskBtn',
  ]) {
    makeEl(id);
  }

  const prevDoc = (globalThis as Record<string, unknown>).document;
  (globalThis as Record<string, unknown>).document = {
    getElementById: (id: string) => elements[id] || null,
    createElement: () => ({ className: '' }),
  };

  return {
    elements,
    isLockOpen: () => (elements.lockScreen.classList as { contains: (c: string) => boolean }).contains('open'),
    restore: () => {
      (globalThis as Record<string, unknown>).document = prevDoc;
    },
  };
}

function createMockUiContext(engine: SyncEngine, overrides?: Partial<AppUiState>): {
  ctx: UiContext;
  switchedUsers: string[];
  syncCalls: () => number;
} {
  let syncCount = 0;
  const switchedUsers: string[] = [];
  const state = {
    masked: false,
    idleMinutes: 5,
    lastActivityAt: 0,
    pinEnabled: false,
    pinId: null,
    hasLocalPin: false,
    offlinePinEnabled: true,
    biometricLockEnabled: false,
    passkeys: [],
    passkeyCount: 0,
    authenticated: true,
    initialized: true,
    currentUser: null,
    ...overrides,
  } as AppUiState;

  const ctx: UiContext = {
    state,
    engine,
    renderAll: () => {},
    scheduleSync: () => {
      syncCount += 1;
    },
    navigateToTab: () => {},
    switchAccountDb: async (user) => {
      switchedUsers.push(user.id);
      ctx.state.currentUser = user;
    },
    applyUtilityTabVisibility: () => {},
    applyPnlColorScheme: () => {},
    setUiVariant: () => {},
    openQuickAdd: () => {},
  };

  return { ctx, switchedUsers, syncCalls: () => syncCount };
}

function makeEngine(dbName = `pin-test-${crypto.randomUUID()}`) {
  const db = new LocalFinanceDB(dbName);
  const engine = new SyncEngine(db, {
    fetchImpl: (async () => new Response('{}', { status: 503 })) as typeof fetch,
    isOnline: () => false,
    requestLock: async (_n, fn) => fn(),
  });
  return { db, engine, dbName };
}

/* ==================== §5.1 Worker & shared/pinId Tests ==================== */

describe('Pkg H1 (§5.1): shared/pinId & Worker PIN endpoints', () => {
  let app: ReturnType<typeof createApp>;
  let env: WorkerEnv;

  beforeEach(() => {
    app = createApp();
    env = {
      DB: createTestD1(),
      SETUP_SECRET: 'test-setup-secret-123',
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function setupAdmin() {
    const res = await makeReq(app, env, '/api/auth/setup', {
      method: 'POST',
      body: {
        setupSecret: 'test-setup-secret-123',
        username: 'admin',
        displayName: 'Andy',
        password: 'AdminPassword123!',
      },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: { id: string } };
    return { cookie: extractCookie(res), userId: body.user.id };
  }

  async function createMember(adminCookie: string, username = 'mom') {
    const invRes = await makeReq(app, env, '/api/admin/invites', {
      method: 'POST',
      cookie: adminCookie,
      body: { note: username, expiresInDays: 7 },
    });
    const inv = (await invRes.json()) as { inviteCode: string };
    const regRes = await makeReq(app, env, '/api/auth/register-invite', {
      method: 'POST',
      ip: '10.0.0.2',
      body: {
        inviteCode: inv.inviteCode,
        username,
        displayName: username,
        password: 'MemberPassword123!',
      },
    });
    expect(regRes.status).toBe(200);
    const body = (await regRes.json()) as { user: { id: string } };
    return { cookie: extractCookie(regRes), userId: body.user.id };
  }

  it('shared/pinId.ts matches worker computePinId and produces 16-char hex', async () => {
    const salt = '0123456789abcdef0123456789abcdef';
    const a = await sharedComputePinId(salt);
    const b = await workerComputePinId(salt);
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    const other = await sharedComputePinId('fedcba9876543210fedcba9876543210');
    expect(other).not.toBe(a);
    expect(isClientVersionAtLeast('2.52.0', PIN_VERIFIER_MIN_CLIENT_VERSION)).toBe(false);
    expect(isClientVersionAtLeast(PIN_VERIFIER_MIN_CLIENT_VERSION, PIN_VERIFIER_MIN_CLIENT_VERSION)).toBe(true);
    expect(isClientVersionAtLeast('2.100.0', PIN_VERIFIER_MIN_CLIENT_VERSION)).toBe(true);
    expect(isClientVersionAtLeast('', PIN_VERIFIER_MIN_CLIENT_VERSION)).toBe(false);
  });

  it('H2 /api/auth/status and POST /api/auth/pin return pinId/pinRev, NEVER expose pinSalt/pinHash, and fail closed (426) for legacy PIN clients', async () => {
    const { cookie, userId } = await setupAdmin();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    // Before PIN enabled: legacy client (no x-client-version) still gets 200 on status without [pin-compat] log
    const st0 = await makeReq(app, env, '/api/auth/status', { cookie });
    expect(st0.status).toBe(200);
    const j0 = (await st0.json()) as Record<string, unknown>;
    expect(j0.pinEnabled).toBe(false);
    expect(j0.pinId).toBeNull();
    expect(j0.pinRev).toBe(0);
    expect('pinSalt' in j0).toBe(false);
    expect('pinHash' in j0).toBe(false);
    expect(logSpy.mock.calls.filter(([tag]) => tag === '[pin-compat] blocked-legacy-status')).toHaveLength(0);

    // Legacy POST /api/auth/pin (missing or < 2.53.0 x-client-version) must fail closed with 426,
    // NEVER mutate DB, and NOT consume rate-limit budget (even repeated 6 times)
    const longPinVer = '2.50.0-' + 'x'.repeat(80);
    for (let i = 0; i < 4; i++) {
      const r = await makeReq(app, env, '/api/auth/pin', {
        method: 'POST',
        cookie,
        expectedUser: userId,
        body: { enable: true, newPin: '2580' },
      });
      expect(r.status).toBe(426);
      const j = (await r.json()) as Record<string, unknown>;
      expect(j.code).toBe('CLIENT_UPDATE_REQUIRED');
      expect(j.minVersion).toBe(PIN_VERIFIER_MIN_CLIENT_VERSION);
    }
    const legacyPinOld = await makeReq(app, env, '/api/auth/pin', {
      method: 'POST',
      cookie,
      expectedUser: userId,
      clientVersion: '2.52.0',
      body: { enable: true, newPin: '2580' },
    });
    expect(legacyPinOld.status).toBe(426);
    const legacyPinLong = await makeReq(app, env, '/api/auth/pin', {
      method: 'POST',
      cookie,
      expectedUser: userId,
      clientVersion: longPinVer,
      body: { enable: true, newPin: '2580' },
    });
    expect(legacyPinLong.status).toBe(426);

    const rowBefore = await env.DB.prepare('SELECT pin_enabled, pin_salt, pin_hash, pin_rev FROM users WHERE id = ?')
      .bind(userId)
      .first<{ pin_enabled: number; pin_salt: string | null; pin_hash: string | null; pin_rev: number }>();
    expect(rowBefore).toEqual({ pin_enabled: 0, pin_salt: null, pin_hash: null, pin_rev: 0 });

    const pinCompatCalls = logSpy.mock.calls.filter(([tag]) => tag === '[pin-compat] blocked-legacy-pin');
    expect(pinCompatCalls).toHaveLength(6);
    expect(pinCompatCalls[0]?.[1]).toEqual({ v: 'none' });
    expect(pinCompatCalls[4]?.[1]).toEqual({ v: '2.52.0' });
    expect(pinCompatCalls[5]?.[1]).toEqual({ v: longPinVer.slice(0, 32) });
    for (const [, meta] of pinCompatCalls) {
      expect(Object.keys(meta as Record<string, unknown>)).toEqual(['v']);
    }

    // Enable PIN with modern client (>= 2.53.0) succeeds (also confirms 426 did not burn rate limit)
    logSpy.mockClear();
    const pinRes = await makeReq(app, env, '/api/auth/pin', {
      method: 'POST',
      cookie,
      expectedUser: userId,
      clientVersion: '2.54.0',
      body: { enable: true, newPin: '2580' },
    });
    expect(pinRes.status).toBe(200);
    const pinText = await pinRes.text();
    const pinBody = JSON.parse(pinText) as Record<string, unknown>;
    expect(pinBody.userId).toBe(userId);
    expect(pinBody.pinEnabled).toBe(true);
    expect(pinBody.pinId).toMatch(/^[0-9a-f]{16}$/);
    expect(pinBody.pinRev).toBe(1);
    expect('pinSalt' in pinBody).toBe(false);
    expect('pinHash' in pinBody).toBe(false);
    expect(logSpy.mock.calls.filter(([tag]) => tag === '[pin-compat] blocked-legacy-pin')).toHaveLength(0);

    const row = await env.DB.prepare('SELECT pin_salt, pin_hash, pin_rev FROM users WHERE id = ?')
      .bind(userId)
      .first<{ pin_salt: string; pin_hash: string; pin_rev: number }>();
    expect(pinBody.pinId).toBe(await sharedComputePinId(row!.pin_salt));
    expect(pinText).not.toContain(row!.pin_salt);
    expect(pinText).not.toContain(row!.pin_hash);

    // Legacy POST /api/auth/pin while PIN is enabled also fails closed with 426 and leaves DB untouched
    const legacyChange = await makeReq(app, env, '/api/auth/pin', {
      method: 'POST',
      cookie,
      expectedUser: userId,
      body: { enable: true, currentPin: '2580', newPin: '9999' },
    });
    expect(legacyChange.status).toBe(426);
    const rowAfterLegacyChange = await env.DB.prepare('SELECT pin_salt, pin_hash, pin_rev FROM users WHERE id = ?')
      .bind(userId)
      .first<{ pin_salt: string; pin_hash: string; pin_rev: number }>();
    expect(rowAfterLegacyChange).toEqual(row);

    // Legacy client (missing or < 2.53.0 x-client-version) with PIN enabled must fail closed with 426 on status
    logSpy.mockClear();
    const legacyNoVer = await makeReq(app, env, '/api/auth/status', { cookie });
    expect(legacyNoVer.status).toBe(426);
    const legacyNoVerText = await legacyNoVer.text();
    const legacyNoVerJson = JSON.parse(legacyNoVerText) as Record<string, unknown>;
    expect(legacyNoVerJson.code).toBe('CLIENT_UPDATE_REQUIRED');
    expect(legacyNoVerJson.minVersion).toBe(PIN_VERIFIER_MIN_CLIENT_VERSION);
    expect(legacyNoVerText).not.toContain(row!.pin_salt);
    expect(legacyNoVerText).not.toContain(row!.pin_hash);

    const legacyOldVer = await makeReq(app, env, '/api/auth/status', {
      cookie,
      clientVersion: '2.52.0',
    });
    expect(legacyOldVer.status).toBe(426);
    const legacyOldVerJson = (await legacyOldVer.json()) as Record<string, unknown>;
    expect(legacyOldVerJson.code).toBe('CLIENT_UPDATE_REQUIRED');
    expect(legacyOldVerJson.minVersion).toBe(PIN_VERIFIER_MIN_CLIENT_VERSION);

    const longVer = '2.50.0-' + 'x'.repeat(80);
    const legacyLongVer = await makeReq(app, env, '/api/auth/status', {
      cookie,
      clientVersion: longVer,
    });
    expect(legacyLongVer.status).toBe(426);

    const compatCalls = logSpy.mock.calls.filter(([tag]) => tag === '[pin-compat] blocked-legacy-status');
    expect(compatCalls).toHaveLength(3);
    expect(compatCalls[0]?.[1]).toEqual({ v: 'none' });
    expect(compatCalls[1]?.[1]).toEqual({ v: '2.52.0' });
    expect(compatCalls[2]?.[1]).toEqual({ v: longVer.slice(0, 32) });
    for (const [, meta] of compatCalls) {
      expect(Object.keys(meta as Record<string, unknown>)).toEqual(['v']);
    }

    // Modern client (>= 2.53.0) gets 200, NEVER sees pinSalt/pinHash, and emits no [pin-compat] log
    logSpy.mockClear();
    const minVerRes = await makeReq(app, env, '/api/auth/status', {
      cookie,
      clientVersion: PIN_VERIFIER_MIN_CLIENT_VERSION,
    });
    expect(minVerRes.status).toBe(200);

    const statusRes = await makeReq(app, env, '/api/auth/status', {
      cookie,
      clientVersion: '2.54.0',
    });
    expect(statusRes.status).toBe(200);
    const statusText = await statusRes.text();
    const statusJson = JSON.parse(statusText) as Record<string, unknown>;
    expect(statusJson.pinEnabled).toBe(true);
    expect(statusJson.pinId).toBe(pinBody.pinId);
    expect(statusJson.pinRev).toBe(1);
    expect('pinSalt' in statusJson).toBe(false);
    expect('pinHash' in statusJson).toBe(false);
    expect(statusText).not.toContain(row!.pin_salt);
    expect(statusText).not.toContain(row!.pin_hash);
    expect(logSpy.mock.calls.filter(([tag]) => tag === '[pin-compat] blocked-legacy-status')).toHaveLength(0);
    logSpy.mockRestore();

    // Change PIN and Disable PIN also never expose pinSalt or pinHash
    const changeRes = await makeReq(app, env, '/api/auth/pin', {
      method: 'POST',
      cookie,
      expectedUser: userId,
      clientVersion: '2.54.0',
      body: { enable: true, currentPin: '2580', newPin: '4321' },
    });
    expect(changeRes.status).toBe(200);
    const changeText = await changeRes.text();
    const changeJson = JSON.parse(changeText) as Record<string, unknown>;
    const row2 = await env.DB.prepare('SELECT pin_salt, pin_hash FROM users WHERE id = ?')
      .bind(userId)
      .first<{ pin_salt: string; pin_hash: string }>();
    expect('pinSalt' in changeJson).toBe(false);
    expect('pinHash' in changeJson).toBe(false);
    expect(changeText).not.toContain(row2!.pin_salt);
    expect(changeText).not.toContain(row2!.pin_hash);

    const disableRes = await makeReq(app, env, '/api/auth/pin', {
      method: 'POST',
      cookie,
      expectedUser: userId,
      clientVersion: '2.54.0',
      body: { enable: false, currentPin: '4321' },
    });
    expect(disableRes.status).toBe(200);
    const disableJson = (await disableRes.json()) as Record<string, unknown>;
    expect('pinSalt' in disableJson).toBe(false);
    expect('pinHash' in disableJson).toBe(false);
  });

  it('savePinConfig always sends x-client-version: APP_VERSION (with or without expectedUserId)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(
        JSON.stringify({ ok: true, userId: 'u1', pinEnabled: true, pinId: '0123456789abcdef', pinRev: 1 }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    try {
      await savePinConfig({ enable: true, newPin: '2580' }, 'u1');
      await savePinConfig({ enable: false, currentPin: '2580' });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      const headers1 = (fetchSpy.mock.calls[0]?.[1] as RequestInit | undefined)?.headers as Record<string, string>;
      const headers2 = (fetchSpy.mock.calls[1]?.[1] as RequestInit | undefined)?.headers as Record<string, string>;
      expect(headers1['x-client-version']).toBe(APP_VERSION);
      expect(headers1['x-expected-user']).toBe('u1');
      expect(headers2['x-client-version']).toBe(APP_VERSION);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('POST /api/auth/pin rejects x-expected-user mismatch without mutating DB, increments pin_rev on every change & admin reset, even within same ms', async () => {
    const { cookie: adminCookie, userId: adminId } = await setupAdmin();
    const { cookie: momCookie, userId: momId } = await createMember(adminCookie, 'mom');

    // Mismatched x-expected-user → 409 and DB untouched
    const mismatchRes = await makeReq(app, env, '/api/auth/pin', {
      method: 'POST',
      cookie: momCookie,
      expectedUser: adminId,
      clientVersion: '2.54.0',
      body: { enable: true, newPin: '1234' },
    });
    expect(mismatchRes.status).toBe(409);
    const mismatchBody = (await mismatchRes.json()) as { code?: string };
    expect(mismatchBody.code).toBe('ACCOUNT_MISMATCH');
    const momBefore = await env.DB.prepare('SELECT pin_enabled, pin_hash, pin_salt, pin_rev FROM users WHERE id = ?')
      .bind(momId)
      .first<{ pin_enabled: number; pin_hash: string | null; pin_salt: string | null; pin_rev: number }>();
    expect(momBefore).toEqual({ pin_enabled: 0, pin_hash: null, pin_salt: null, pin_rev: 0 });

    // Fix Date.now() to the exact same millisecond across two consecutive PIN writes
    const fixedNow = 1765200000000;
    vi.spyOn(Date, 'now').mockReturnValue(fixedNow);

    const set1 = await makeReq(app, env, '/api/auth/pin', {
      method: 'POST',
      cookie: momCookie,
      expectedUser: momId,
      clientVersion: '2.54.0',
      body: { enable: true, newPin: '1111' },
    });
    expect(set1.status).toBe(200);
    const b1 = (await set1.json()) as { userId: string; pinId: string; pinRev: number };
    expect(b1.pinRev).toBe(1);

    // Status before change has pinRev = 1
    const st1 = (await (await makeReq(app, env, '/api/auth/status', { cookie: momCookie, clientVersion: PIN_VERIFIER_MIN_CLIENT_VERSION })).json()) as {
      pinId: string;
      pinRev: number;
    };
    expect(st1.pinRev).toBe(1);
    expect(st1.pinId).toBe(b1.pinId);

    // Change PIN within same ms → new pinId & pinRev = 2
    const set2 = await makeReq(app, env, '/api/auth/pin', {
      method: 'POST',
      cookie: momCookie,
      expectedUser: momId,
      clientVersion: '2.54.0',
      body: { enable: true, currentPin: '1111', newPin: '2222' },
    });
    expect(set2.status).toBe(200);
    const b2 = (await set2.json()) as { pinId: string; pinRev: number };
    expect(b2.pinRev).toBe(2);
    expect(b2.pinId).not.toBe(b1.pinId);

    // Disable PIN → pinRev = 3
    const off = await makeReq(app, env, '/api/auth/pin', {
      method: 'POST',
      cookie: momCookie,
      expectedUser: momId,
      clientVersion: '2.54.0',
      body: { enable: false, currentPin: '2222' },
    });
    expect(off.status).toBe(200);
    const b3 = (await off.json()) as { pinEnabled: boolean; pinId: string | null; pinRev: number };
    expect(b3.pinEnabled).toBe(false);
    expect(b3.pinId).toBeNull();
    expect(b3.pinRev).toBe(3);

    // Re-enable PIN (pinRev = 4) then clear via admin password reset → pinRev = 5
    await makeReq(app, env, '/api/auth/pin', {
      method: 'POST',
      cookie: momCookie,
      expectedUser: momId,
      clientVersion: '2.54.0',
      body: { enable: true, newPin: '3333' },
    });
    const rstCodeRes = await makeReq(app, env, `/api/admin/users/${momId}/reset-code`, {
      method: 'POST',
      cookie: adminCookie,
      expectedUser: adminId,
    });
    const { resetCode } = (await rstCodeRes.json()) as { resetCode: string };
    const resetRes = await makeReq(app, env, '/api/auth/reset-password', {
      method: 'POST',
      ip: '10.0.0.3',
      body: { username: 'mom', resetCode, newPassword: 'BrandNewPassword123!' },
    });
    expect(resetRes.status).toBe(200);
    const momAfterReset = await env.DB.prepare('SELECT pin_enabled, pin_rev FROM users WHERE id = ?')
      .bind(momId)
      .first<{ pin_enabled: number; pin_rev: number }>();
    expect(momAfterReset).toEqual({ pin_enabled: 0, pin_rev: 5 });
  });

  it('POST /api/auth/pin/verify validates PIN, shares rate limit with /api/auth/pin, never leaks secrets, and exempts 409 from rate limit', async () => {
    const { cookie, userId } = await setupAdmin();

    // Unauthenticated → 401
    const unauth = await makeReq(app, env, '/api/auth/pin/verify', {
      method: 'POST',
      body: { pin: '2580' },
    });
    expect(unauth.status).toBe(401);

    // PIN not enabled → 400 PIN_NOT_ENABLED
    const notEnabled = await makeReq(app, env, '/api/auth/pin/verify', {
      method: 'POST',
      cookie,
      expectedUser: userId,
      body: { pin: '2580' },
    });
    expect(notEnabled.status).toBe(400);
    expect(((await notEnabled.json()) as { code: string }).code).toBe('PIN_NOT_ENABLED');

    // Clear rate limit by enabling PIN
    const pinCfg = (await (
      await makeReq(app, env, '/api/auth/pin', {
        method: 'POST',
        cookie,
        expectedUser: userId,
        clientVersion: '2.54.0',
        body: { enable: true, newPin: '2580' },
      })
    ).json()) as { pinId: string; pinRev: number };

    const dbRow = await env.DB.prepare('SELECT pin_salt, pin_hash FROM users WHERE id = ?')
      .bind(userId)
      .first<{ pin_salt: string; pin_hash: string }>();

    // Account mismatch (409) must NOT count toward rate limit (even repeated 6 times)
    for (let i = 0; i < 6; i++) {
      const mRes = await makeReq(app, env, '/api/auth/pin/verify', {
        method: 'POST',
        cookie,
        expectedUser: 'wrong-user-id',
        body: { pin: '0000' },
      });
      expect(mRes.status).toBe(409);
      const txt = await mRes.text();
      expect(txt).toContain('ACCOUNT_MISMATCH');
      expect(txt).not.toContain(dbRow!.pin_hash);
      expect(txt).not.toContain(dbRow!.pin_salt);
    }

    // Valid PIN still returns 200 after those 409s
    const okRes = await makeReq(app, env, '/api/auth/pin/verify', {
      method: 'POST',
      cookie,
      expectedUser: userId,
      body: { pin: '2580' },
    });
    expect(okRes.status).toBe(200);
    const okText = await okRes.text();
    expect(okText).not.toContain(dbRow!.pin_hash);
    expect(okText).not.toContain(dbRow!.pin_salt);
    expect(JSON.parse(okText)).toEqual({
      ok: true,
      userId,
      pinId: pinCfg.pinId,
      pinRev: pinCfg.pinRev,
    });

    // Format errors count toward rate limit
    for (const bad of ['12', 'abcd', '1234567']) {
      const fmtRes = await makeReq(app, env, '/api/auth/pin/verify', {
        method: 'POST',
        cookie,
        expectedUser: userId,
        body: { pin: bad },
      });
      expect(fmtRes.status).toBe(400);
      const txt = await fmtRes.text();
      expect(JSON.parse(txt).code).toBe('PIN_FORMAT');
      expect(txt).not.toContain(dbRow!.pin_hash);
      expect(txt).not.toContain(dbRow!.pin_salt);
    }
    // 2 wrong PINs bring total to 5; 6th (even correct!) hits 429
    for (let i = 0; i < 2; i++) {
      const wrong = await makeReq(app, env, '/api/auth/pin/verify', {
        method: 'POST',
        cookie,
        expectedUser: userId,
        body: { pin: '9999' },
      });
      expect(wrong.status).toBe(403);
      expect(((await wrong.json()) as { code: string }).code).toBe('PIN_INCORRECT');
    }
    const blocked = await makeReq(app, env, '/api/auth/pin/verify', {
      method: 'POST',
      cookie,
      expectedUser: userId,
      body: { pin: '2580' },
    });
    expect(blocked.status).toBe(429);
    const blockedBody = (await blocked.json()) as { code: string; retryAfterSec: number };
    expect(blockedBody.code).toBe('RATE_LIMITED');
    expect(blockedBody.retryAfterSec).toBeGreaterThan(0);

    // Reset rate limit in D1 and test SHARED bucket between /api/auth/pin and /api/auth/pin/verify
    await env.DB.prepare('DELETE FROM auth_rate_limits').run();
    for (let i = 0; i < 3; i++) {
      const r = await makeReq(app, env, '/api/auth/pin', {
        method: 'POST',
        cookie,
        expectedUser: userId,
        clientVersion: '2.54.0',
        body: { enable: true, currentPin: '0000', newPin: '9999' },
      });
      expect(r.status).toBe(400);
    }
    // Only 2 attempts left on /verify
    for (let i = 0; i < 2; i++) {
      const r = await makeReq(app, env, '/api/auth/pin/verify', {
        method: 'POST',
        cookie,
        expectedUser: userId,
        body: { pin: '0000' },
      });
      expect(r.status).toBe(403);
    }
    const sharedBlocked = await makeReq(app, env, '/api/auth/pin/verify', {
      method: 'POST',
      cookie,
      expectedUser: userId,
      body: { pin: '2580' },
    });
    expect(sharedBlocked.status).toBe(429);
  });

  it('GET /api/admin/users never returns any PIN fields (regression)', async () => {
    const { cookie, userId } = await setupAdmin();
    await makeReq(app, env, '/api/auth/pin', {
      method: 'POST',
      cookie,
      expectedUser: userId,
      clientVersion: '2.54.0',
      body: { enable: true, newPin: '2580' },
    });
    const dbRow = await env.DB.prepare('SELECT pin_salt, pin_hash FROM users WHERE id = ?')
      .bind(userId)
      .first<{ pin_salt: string; pin_hash: string }>();

    const adminRes = await makeReq(app, env, '/api/admin/users', { cookie });
    expect(adminRes.status).toBe(200);
    const text = await adminRes.text();
    expect(text).not.toContain('pin_hash');
    expect(text).not.toContain('pin_salt');
    expect(text).not.toContain('pinHash');
    expect(text).not.toContain('pinSalt');
    expect(text).not.toContain('pin_rev');
    expect(text).not.toContain(dbRow!.pin_hash);
    expect(text).not.toContain(dbRow!.pin_salt);
  });
});

/* ==================== §5.2 Client Unit Tests ==================== */

describe('Pkg H1 (§5.2): pinLocal, transactional meta, status ordering & legacy conversion', () => {
  beforeEach(() => {
    setLocalPinIterationsForTest(500);
    resetPinSessionStateForTest();
  });

  afterEach(() => {
    setLocalPinIterationsForTest(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('pinLocal creates unique device salt/hash per call and verifies using stored iterations', async () => {
    const v1 = await createLocalPinVerifier('2580', 'pin-id-1', 500);
    const v2 = await createLocalPinVerifier('2580', 'pin-id-1', 500);
    expect(v1.salt).not.toBe(v2.salt);
    expect(v1.hash).not.toBe(v2.hash);
    expect(v1.length).toBe(4);
    expect(v1.iterations).toBe(500);
    expect(await checkLocalPin('2580', v1)).toBe(true);
    expect(await checkLocalPin('2581', v1)).toBe(false);
    expect(await checkLocalPin('2580', v2)).toBe(true);
  });

  it('applyServerPinState handles H1 vs H2 legacy cleanup, pinRev ordering, and same-rev POST backfill', async () => {
    const { db, engine, dbName } = makeEngine();
    await engine.init();

    // Seed legacy fields + initial verifier
    const legacySalt = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const legacyPinId = await sharedComputePinId(legacySalt);
    const v1 = await createLocalPinVerifier('2580', legacyPinId, 500);
    await db.saveMeta({
      ...(await db.getMeta()),
      pinEnabled: true,
      pinSalt: legacySalt,
      pinHash: 'legacy-hash-1',
      pinId: legacyPinId,
      pinRev: 1,
      pinLocal: v1,
    });
    await engine.reloadFromIndexedDb();

    // H1 flag mode (dropLegacyFields: false): same pinRev GET only updates pinCheckedAt, preserves pinLocal and legacy fields
    const rSameGet = await engine.applyServerPinState({
      pinEnabled: true,
      pinId: legacyPinId,
      pinRev: 1,
      source: 'status',
      now: 1000,
      dropLegacyFields: false,
    });
    expect(rSameGet.applied).toBe(true);
    expect(rSameGet.meta.pinCheckedAt).toBe(1000);
    expect(rSameGet.meta.pinLocal?.salt).toBe(v1.salt);
    expect(rSameGet.meta.pinSalt).toBe(legacySalt);

    // H1 -> H2 upgrade with UNCHANGED PIN (same pinRev = 1, default H2 behavior): deletes pinSalt/pinHash/legacyPinState, keeps pinLocal
    const rH2Same = await engine.applyServerPinState({
      pinEnabled: true,
      pinId: legacyPinId,
      pinRev: 1,
      source: 'status',
      now: 2000,
    });
    expect(rH2Same.applied).toBe(true);
    expect('pinSalt' in rH2Same.meta).toBe(false);
    expect('pinHash' in rH2Same.meta).toBe(false);
    expect('legacyPinState' in rH2Same.meta).toBe(false);
    expect(rH2Same.meta.pinLocal?.salt).toBe(v1.salt);

    // H2 also deletes legacy fields even when incoming pinRev is OLDER (independent of version comparison, §3.3)
    await db.patchAuthMeta({ pinSalt: legacySalt, pinHash: 'stale-legacy-hash', legacyPinState: { salt: legacySalt, failCount: 1, retired: null } });
    await engine.reloadFromIndexedDb();
    const rH2Older = await engine.applyServerPinState({
      pinEnabled: true,
      pinId: 'older-pin-id',
      pinRev: 0,
      source: 'status',
      now: 2500,
    });
    expect(rH2Older.applied).toBe(true);
    expect('pinSalt' in rH2Older.meta).toBe(false);
    expect('pinHash' in rH2Older.meta).toBe(false);
    expect('legacyPinState' in rH2Older.meta).toBe(false);
    // PIN version itself was NOT overwritten by older pinRev
    expect(rH2Older.meta.pinRev).toBe(1);
    expect(rH2Older.meta.pinId).toBe(legacyPinId);

    // Background GET receives newer pinRev = 2 (new pinId) -> clears old pinLocal
    const newPinId = 'bbbbbbbbbbbbbbbb';
    const rGetNew = await engine.applyServerPinState({
      pinEnabled: true,
      pinId: newPinId,
      pinRev: 2,
      source: 'status',
      now: 3000,
    });
    expect(rGetNew.meta.pinId).toBe(newPinId);
    expect(rGetNew.meta.pinRev).toBe(2);
    expect(rGetNew.meta.pinLocal).toBeNull();

    // Then POST /api/auth/pin response arrives with SAME pinRev = 2 and matching pinId -> backfills pinLocal!
    const v2 = await createLocalPinVerifier('4321', newPinId, 500);
    const rPostSame = await engine.applyServerPinState({
      pinEnabled: true,
      pinId: newPinId,
      pinRev: 2,
      source: 'pin_config',
      newVerifier: v2,
      now: 3100,
    });
    expect(rPostSame.applied).toBe(true);
    expect(rPostSame.meta.pinLocal?.salt).toBe(v2.salt);

    // Same-rev POST /verify also backfills when pinLocal missing, and does NOT backfill when offlinePinEnabled = false
    await engine.setOfflinePinEnabled(false);
    const rPostVerifyDisabled = await engine.applyServerPinState({
      pinEnabled: true,
      pinId: newPinId,
      pinRev: 2,
      source: 'pin_verify',
      newVerifier: v2,
      now: 3200,
    });
    expect(rPostVerifyDisabled.meta.pinLocal).toBeNull();
    expect(rPostVerifyDisabled.unlock).toBe(true);

    await engine.setOfflinePinEnabled(true);
    const v2b = await createLocalPinVerifier('4321', newPinId, 500);
    const rPostVerifyBackfill = await engine.applyServerPinState({
      pinEnabled: true,
      pinId: newPinId,
      pinRev: 2,
      source: 'pin_verify',
      newVerifier: v2b,
      now: 3300,
    });
    expect(rPostVerifyBackfill.meta.pinLocal?.salt).toBe(v2b.salt);
    expect(rPostVerifyBackfill.unlock).toBe(true);

    // Same pinRev but MISMATCHED pinId -> does not write and signals inconsistentPinId
    const rInconsistent = await engine.applyServerPinState({
      pinEnabled: true,
      pinId: 'cccccccccccccccc',
      pinRev: 2,
      source: 'status',
      now: 3400,
    });
    expect(rInconsistent.applied).toBe(false);
    expect(rInconsistent.inconsistentPinId).toBe(true);
    expect(rInconsistent.meta.pinId).toBe(newPinId);

    // Cross-tab out-of-order: second LocalDb writes pinRev = 3, first tries pinRev = 2 -> rejected
    const { engine: tabB, db: dbB } = makeEngine(dbName);
    await tabB.init();
    await tabB.applyServerPinState({
      pinEnabled: true,
      pinId: 'dddddddddddddddd',
      pinRev: 3,
      source: 'status',
      now: 4000,
    });
    const staleWrite = await engine.applyServerPinState({
      pinEnabled: true,
      pinId: newPinId,
      pinRev: 2,
      source: 'pin_verify',
      newVerifier: v2,
      now: 4100,
    });
    expect(staleWrite.applied).toBe(false);
    expect(staleWrite.unlock).toBe(false);
    expect(staleWrite.meta.pinRev).toBe(3);
    expect(staleWrite.meta.pinId).toBe('dddddddddddddddd');

    engine.destroy();
    tabB.destroy();
    db.close();
    dbB.close();
  });

  it('legacy hash conversion: two consecutive offline unlocks, retirement, concurrent two-tab conversion, fail limit, and new salt reset', async () => {
    const dbName = `legacy-conv-${crypto.randomUUID()}`;
    const legacySalt = '11223344556677881122334455667788';
    const legacyHash = await hashSecretPbkdf2('2580', legacySalt);
    const derivedPinId = await sharedComputePinId(legacySalt);

    const { db: db1, engine: eng1 } = makeEngine(dbName);
    await eng1.init();
    await db1.saveMeta({
      ...(await db1.getMeta()),
      pinEnabled: true,
      pinId: null,
      pinRev: null,
      pinLocal: null,
      offlinePinEnabled: true,
      pinSalt: legacySalt,
      pinHash: legacyHash,
    });
    await eng1.reloadFromIndexedDb();

    // Two tabs concurrently convert the exact same legacy hash
    const { db: db2, engine: eng2 } = makeEngine(dbName);
    await eng2.init();
    const vA = await createLocalPinVerifier('2580', derivedPinId, 500);
    const vB = await createLocalPinVerifier('2580', derivedPinId, 500);
    const [resA, resB] = await Promise.all([
      eng1.recordLegacyPinConversion({ legacySalt, legacyHash, derivedPinId, newVerifier: vA }),
      eng2.recordLegacyPinConversion({ legacySalt, legacyHash, derivedPinId, newVerifier: vB }),
    ]);

    // Both unlock; only one writes pinLocal; second does not overwrite!
    expect(resA.unlock).toBe(true);
    expect(resB.unlock).toBe(true);
    expect([resA.applied, resB.applied].filter(Boolean).length).toBe(1);

    const freshDb = new LocalFinanceDB(dbName);
    await freshDb.open();
    const storedAfterConv = await freshDb.getMeta();
    expect(storedAfterConv.pinId).toBe(derivedPinId);
    expect(storedAfterConv.pinRev).toBeNull();
    expect('pinSalt' in storedAfterConv).toBe(false);
    expect('pinHash' in storedAfterConv).toBe(false);
    expect(storedAfterConv.legacyPinState).toEqual({
      salt: legacySalt,
      failCount: 0,
      retired: 'converted',
    });
    const winningSalt = storedAfterConv.pinLocal!.salt;
    expect([vA.salt, vB.salt]).toContain(winningSalt);

    // Second completely offline startup (fresh engine) uses pinLocal directly!
    const { db: db3, engine: eng3 } = makeEngine(dbName);
    await eng3.init();
    expect(eng3.getMeta().pinLocal?.pinId).toBe(derivedPinId);
    expect(eng3.getMeta().pinId).toBe(derivedPinId);
    const secondUnlock = await eng3.recordLocalPinSuccess(winningSalt, derivedPinId);
    expect(secondUnlock.unlock).toBe(true);

    // Reconnect: server pinRev (5) overwrites null while preserving pinLocal (same pinId)
    const afterReconnect = await eng3.applyServerPinState({
      pinEnabled: true,
      pinId: derivedPinId,
      pinRev: 5,
      source: 'status',
    });
    expect(afterReconnect.meta.pinRev).toBe(5);
    expect(afterReconnect.meta.pinLocal?.salt).toBe(winningSalt);

    // Fail 10 times on converted pinLocal -> pinLocal deleted; MUST NOT fall back to retired legacy hash!
    for (let i = 0; i < 10; i++) {
      await eng3.recordLocalPinFailure(winningSalt);
    }
    expect(eng3.getMeta().pinLocal).toBeNull();
    expect(canUseLegacyPin(eng3.getMeta(), derivedPinId)).toBe(false);

    // If an old tab writes a NEW legacy salt/hash, fail count starts from 0 and reaches fail_limit at 10 (H2 deletes pinSalt/pinHash)
    const newLegacySalt = '99887766554433229988776655443322';
    const newLegacyPinId = await sharedComputePinId(newLegacySalt);
    await eng3.applyServerPinState({ pinEnabled: true, pinId: newLegacyPinId, pinRev: 6, source: 'status' });
    await db3.patchAuthMeta({ pinSalt: newLegacySalt, pinHash: 'new-legacy-hash' });
    await eng3.reloadFromIndexedDb();
    expect(canUseLegacyPin(eng3.getMeta(), newLegacyPinId)).toBe(true);

    for (let i = 0; i < 10; i++) {
      await eng3.recordLegacyPinFailure({ legacySalt: newLegacySalt, legacyHash: 'new-legacy-hash' });
    }
    // Reload with fresh DB/engine: fail_limit persists and H2 deleted pinSalt/pinHash
    const { db: db4, engine: eng4 } = makeEngine(dbName);
    await eng4.init();
    expect(eng4.getMeta().legacyPinState).toEqual({
      salt: newLegacySalt,
      failCount: 10,
      retired: 'fail_limit',
    });
    expect('pinSalt' in eng4.getMeta()).toBe(false);
    expect('pinHash' in eng4.getMeta()).toBe(false);
    expect(canUseLegacyPin(eng4.getMeta(), newLegacyPinId)).toBe(false);

    // Known PIN version change disables legacy hash
    const mismatchPinId = 'ffffffffffffffff';
    expect(canUseLegacyPin({ ...eng4.getMeta(), pinId: mismatchPinId, legacyPinState: null }, newLegacyPinId)).toBe(false);

    // Disabling offlinePinEnabled during legacy verify prevents write and unlock
    const { db: db5, engine: eng5 } = makeEngine(`legacy-off-${crypto.randomUUID()}`);
    await eng5.init();
    await db5.saveMeta({
      ...(await db5.getMeta()),
      pinEnabled: true,
      pinId: null,
      pinSalt: legacySalt,
      pinHash: legacyHash,
      offlinePinEnabled: false,
    });
    const blockedConv = await eng5.recordLegacyPinConversion({
      legacySalt,
      legacyHash,
      derivedPinId,
      newVerifier: vA,
    });
    expect(blockedConv.applied).toBe(false);
    expect(blockedConv.unlock).toBe(false);

    eng1.destroy();
    eng2.destroy();
    eng3.destroy();
    eng4.destroy();
    eng5.destroy();
    db1.close();
    db2.close();
    db3.close();
    db4.close();
    db5.close();
    freshDb.close();
  });

  it('transactional API (two concurrent LocalDb instances): failure accumulation, stale salt, revoke during verify', async () => {
    const dbName = `tx-pin-${crypto.randomUUID()}`;
    const { db: dbA, engine: tabA } = makeEngine(dbName);
    const { db: dbB, engine: tabB } = makeEngine(dbName);
    await tabA.init();
    await tabB.init();

    const pinId = '1234567890abcdef';
    const v1 = await createLocalPinVerifier('2580', pinId, 500);
    await tabA.applyServerPinState({
      pinEnabled: true,
      pinId,
      pinRev: 1,
      source: 'pin_config',
      newVerifier: v1,
    });
    await tabB.reloadFromIndexedDb();

    // Two tabs concurrently record a failure -> failCount === 2 (never lost update to 1)
    await Promise.all([
      tabA.recordLocalPinFailure(v1.salt),
      tabB.recordLocalPinFailure(v1.salt),
    ]);
    expect((await dbA.getMeta()).pinLocal?.failCount).toBe(2);

    // Tab A rebuilds verifier; Tab B records failure against old verifierSalt -> applied: false, new failCount stays 0
    const v2 = await createLocalPinVerifier('2580', pinId, 500);
    await tabA.mutatePinMeta({}, () => ({ patch: { pinLocal: v2 }, unlock: false }));
    const staleFail = await tabB.recordLocalPinFailure(v1.salt);
    expect(staleFail.applied).toBe(false);
    expect((await dbA.getMeta()).pinLocal?.failCount).toBe(0);

    // Tab A disables offline PIN; Tab B finishes local verify -> unlock: false!
    await tabA.setOfflinePinEnabled(false);
    const deniedLocal = await tabB.recordLocalPinSuccess(v2.salt, pinId);
    expect(deniedLocal.applied).toBe(false);
    expect(deniedLocal.unlock).toBe(false);

    // Tab A has offline PIN disabled; Tab B completes online verify -> no pinLocal created, but unlock: true!
    const v3 = await createLocalPinVerifier('2580', pinId, 500);
    const onlineRes = await tabB.applyServerPinState({
      pinEnabled: true,
      pinId,
      pinRev: 1,
      source: 'pin_verify',
      newVerifier: v3,
    });
    expect(onlineRes.meta.pinLocal).toBeNull();
    expect(onlineRes.unlock).toBe(true);

    // Regular saveMeta never reverts PIN fields
    const staleMeta = { ...(await dbB.getMeta()), pinEnabled: false, pinId: null, lastSyncedAt: '2026-12-09T00:00:00Z' };
    await dbB.saveMeta(staleMeta);
    const afterSaveMeta = await dbA.getMeta();
    expect(afterSaveMeta.pinEnabled).toBe(true);
    expect(afterSaveMeta.pinId).toBe(pinId);
    expect(afterSaveMeta.lastSyncedAt).toBe('2026-12-09T00:00:00Z');

    tabA.destroy();
    tabB.destroy();
    dbA.close();
    dbB.close();
  });

  it('first-time account binding, account mismatch discard, engine switch discard, statusSeq ordering, and biometric lock preservation', async () => {
    const dom = setupMockLockDom();
    const { db: db1, engine: eng1 } = makeEngine();
    const { db: db2, engine: eng2 } = makeEngine();
    await eng1.init();
    await eng2.init();

    const user1 = { id: 'u1', username: 'alice', displayName: 'Alice', role: 'admin' as const, showUtilityTab: true };
    const user2 = { id: 'u2', username: 'bob', displayName: 'Bob', role: 'member' as const, showUtilityTab: false };

    const { ctx, switchedUsers } = createMockUiContext(eng1);
    ctx.switchAccountDb = async (u) => {
      switchedUsers.push(u.id);
      ctx.state.currentUser = u;
      ctx.engine = u.id === 'u2' ? eng2 : eng1;
    };

    try {
      // Before binding (currentUser === null), background refreshPinStatus is discarded
      vi.stubGlobal('navigator', { onLine: true });
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      const preBind = await refreshPinStatus(ctx);
      expect(preBind.status).toBe('discarded');
      expect(fetchSpy).not.toHaveBeenCalled();

      // First-time binding switches DB to u2 BEFORE writing PIN state
      await applyInitialAuthStatus(ctx, {
        initialized: true,
        authenticated: true,
        user: user2,
        pinEnabled: true,
        pinId: 'u2-pin-id-000001',
        pinRev: 1,
        passkeys: [{ id: 'pk-1', publicKey: 'pk', transports: [] }],
      });
      expect(switchedUsers).toEqual(['u2']);
      expect(eng1.getMeta().pinEnabled).toBe(false);
      expect(eng2.getMeta().pinEnabled).toBe(true);
      expect(eng2.getMeta().pinId).toBe('u2-pin-id-000001');

      // isAnyLockEnabled is true even with NO pinLocal and NO pinHash
      expect(eng2.getMeta().pinLocal).toBeNull();
      expect(isAnyLockEnabled(ctx)).toBe(true);

      // Account mismatch on background GET /api/auth/status -> discarded completely
      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            initialized: true,
            authenticated: true,
            user: user1,
            pinEnabled: false,
            pinId: null,
            pinRev: 99,
          }),
          { status: 200 }
        )
      );
      const mismatch = await refreshPinStatus(ctx, { force: true });
      expect(mismatch.status).toBe('account_mismatch');
      expect(eng2.getMeta().pinEnabled).toBe(true);
      expect(eng2.getMeta().pinRev).toBe(1);

      // Same-tab out-of-order statusSeq: slow req1 resolves after fast req2 -> req1 discarded
      let resolveReq1!: (res: Response) => void;
      fetchSpy
        .mockImplementationOnce(() => new Promise<Response>((r) => (resolveReq1 = r)))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              initialized: true,
              authenticated: true,
              user: user2,
              pinEnabled: true,
              pinId: 'newer-pin-id-002',
              pinRev: 2,
            }),
            { status: 200 }
          )
        );
      const p1 = refreshPinStatus(ctx, { force: true });
      const p2 = refreshPinStatus(ctx, { force: true });
      expect((await p2).status).toBe('ok');
      resolveReq1(
        new Response(
          JSON.stringify({
            initialized: true,
            authenticated: true,
            user: user2,
            pinEnabled: false,
            pinId: null,
            pinRev: 3, // even with higher pinRev, older statusSeq in same tab is discarded
          }),
          { status: 200 }
        )
      );
      expect((await p1).status).toBe('discarded');
      expect(eng2.getMeta().pinId).toBe('newer-pin-id-002');

      // Biometric lock still enabled when PIN is disabled -> lock screen stays open, PIN pad hidden
      await eng2.updateLocalBiometricCache(true, [{ id: 'pk-1', publicKey: 'pk', transports: [] }]);
      applyAuthMetaToState(ctx.state, eng2.getMeta());
      openLockScreen(ctx);
      expect(dom.isLockOpen()).toBe(true);

      await applyPinConfigResponse(ctx, {
        requestUserId: user2.id,
        requestEngine: eng2,
        response: { userId: user2.id, pinEnabled: false, pinId: null, pinRev: 3 },
      });
      expect(ctx.state.pinEnabled).toBe(false);
      expect(dom.isLockOpen()).toBe(true);
      expect((dom.elements.pinPad.style as Record<string, string>).display).toBe('none');
      expect((dom.elements.lockFaceIdBtn.style as Record<string, string>).display).toBe('inline-flex');
      expect((dom.elements.lockUsePasswordBtn.style as Record<string, string>).display).toBe('inline-flex');

      // Without biometric lock, disabling PIN closes lock screen
      await eng2.updateLocalBiometricCache(false, []);
      applyAuthMetaToState(ctx.state, eng2.getMeta());
      await applyPinConfigResponse(ctx, {
        requestUserId: user2.id,
        requestEngine: eng2,
        response: { userId: user2.id, pinEnabled: true, pinId: 'pin-4', pinRev: 4 },
        newPin: '2580',
      });
      openLockScreen(ctx);
      expect(dom.isLockOpen()).toBe(true);
      await applyPinConfigResponse(ctx, {
        requestUserId: user2.id,
        requestEngine: eng2,
        response: { userId: user2.id, pinEnabled: false, pinId: null, pinRev: 5 },
      });
      expect(dom.isLockOpen()).toBe(false);
    } finally {
      dom.restore();
      eng1.destroy();
      eng2.destroy();
      db1.close();
      db2.close();
    }
  });

  it('lock screen: 60s background throttle, >5m pre-unlock version check (changed/disabled/network-error), and online verify before binding', async () => {
    const dom = setupMockLockDom();
    const { db, engine } = makeEngine();
    await engine.init();

    const user = { id: 'u1', username: 'alice', displayName: 'Alice', role: 'admin' as const, showUtilityTab: true };
    const pinId = 'aaaaaaaaaaaaaaaa';
    const verifier = await createLocalPinVerifier('2580', pinId, 500);
    await engine.applyServerPinState({
      pinEnabled: true,
      pinId,
      pinRev: 1,
      source: 'pin_config',
      newVerifier: verifier,
      now: Date.now() - 10 * 60_000, // 10 minutes ago -> stale (> 5 min)
    });

    const { ctx } = createMockUiContext(engine, { currentUser: user });
    applyAuthMetaToState(ctx.state, engine.getMeta());

    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('navigator', { onLine: true });

    try {
      // 1. 60-second background throttle: two calls within 60s only invoke fetch once
      fetchSpy.mockResolvedValue(
        new Response(
          JSON.stringify({ initialized: true, authenticated: true, user, pinEnabled: true, pinId, pinRev: 1 }),
          { status: 200 }
        )
      );
      const t0 = Date.now();
      expect((await refreshPinStatus(ctx, { now: t0 })).status).toBe('ok');
      expect((await refreshPinStatus(ctx, { now: t0 + 10_000 })).status).toBe('throttled');
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // 2. pinCheckedAt <= 5 min -> local unlock does NOT call fetch
      fetchSpy.mockClear();
      openLockScreen(ctx); // openLockScreen background check is throttled because t0 just ran
      fetchSpy.mockClear();
      for (const d of ['2', '5', '8', '0']) await triggerPinKey(ctx, d);
      expect(dom.isLockOpen()).toBe(false);
      expect(fetchSpy).not.toHaveBeenCalled();

      // 3. pinCheckedAt > 5 min & server says pinId changed -> does NOT unlock, deletes pinLocal
      await engine.mutatePinMeta({}, () => ({
        patch: { pinCheckedAt: Date.now() - 10 * 60_000 },
        unlock: false,
      }));
      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            initialized: true,
            authenticated: true,
            user,
            pinEnabled: true,
            pinId: 'bbbbbbbbbbbbbbbb',
            pinRev: 2,
          }),
          { status: 200 }
        )
      );
      openLockScreen(ctx);
      for (const d of ['2', '5', '8', '0']) await triggerPinKey(ctx, d);
      expect(dom.isLockOpen()).toBe(true);
      expect(engine.getMeta().pinLocal).toBeNull();
      expect(dom.elements.pinError.textContent).toContain('PIN 已在其他裝置變更');

      // 4. pinCheckedAt > 5 min & network error / 5xx -> accepts local match and unlocks!
      const v2 = await createLocalPinVerifier('4321', 'bbbbbbbbbbbbbbbb', 500);
      await engine.applyServerPinState({
        pinEnabled: true,
        pinId: 'bbbbbbbbbbbbbbbb',
        pinRev: 2,
        source: 'pin_config',
        newVerifier: v2,
        now: Date.now() - 10 * 60_000,
      });
      applyAuthMetaToState(ctx.state, engine.getMeta());
      fetchSpy.mockResolvedValueOnce(new Response('Server Error', { status: 503 }));
      openLockScreen(ctx);
      for (const d of ['4', '3', '2', '1']) await triggerPinKey(ctx, d);
      expect(dom.isLockOpen()).toBe(false);

      // 5. Before initial binding (currentUser === null), pressing OK on lock screen binds first, then calls /verify with x-expected-user!
      await engine.mutatePinMeta({}, () => ({ patch: { pinLocal: null }, unlock: false }));
      ctx.state.currentUser = null;
      applyAuthMetaToState(ctx.state, engine.getMeta());
      fetchSpy.mockReset();
      fetchSpy
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              initialized: true,
              authenticated: true,
              user,
              pinEnabled: true,
              pinId: 'bbbbbbbbbbbbbbbb',
              pinRev: 2,
            }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              ok: true,
              userId: user.id,
              pinId: 'bbbbbbbbbbbbbbbb',
              pinRev: 2,
            }),
            { status: 200 }
          )
        );
      openLockScreen(ctx);
      for (const d of ['4', '3', '2', '1']) await triggerPinKey(ctx, d);
      await triggerPinKey(ctx, 'ok');
      expect(dom.isLockOpen()).toBe(false);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(fetchSpy.mock.calls[0][0]).toBe('/api/auth/status');
      expect(fetchSpy.mock.calls[1][0]).toBe('/api/auth/pin/verify');
      expect((fetchSpy.mock.calls[1][1] as RequestInit).headers).toMatchObject({
        'x-expected-user': user.id,
      });
      expect(engine.getMeta().pinLocal?.pinId).toBe('bbbbbbbbbbbbbbbb');
    } finally {
      dom.restore();
      engine.destroy();
      db.close();
    }
  });

  it('covers change-PIN-then-offline, engine-switch discard, PIN_NOT_ENABLED with biometric, account switch during /verify, and online ignoring legacy hash', async () => {
    const dom = setupMockLockDom();
    const { db: db1, engine: eng1 } = makeEngine();
    const { db: db2, engine: eng2 } = makeEngine();
    await eng1.init();
    await eng2.init();

    const user1 = { id: 'u1', username: 'alice', displayName: 'Alice', role: 'admin' as const, showUtilityTab: true };
    const user2 = { id: 'u2', username: 'bob', displayName: 'Bob', role: 'member' as const, showUtilityTab: false };
    const { ctx } = createMockUiContext(eng1, { currentUser: user1 });

    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('navigator', { onLine: true });

    try {
      // 1. Change PIN -> background status with older pinRev does not block/overwrite -> go offline -> new PIN unlocks, old PIN fails
      await applyPinConfigResponse(ctx, {
        requestUserId: user1.id,
        requestEngine: eng1,
        response: { userId: user1.id, pinEnabled: true, pinId: 'pin-rev-1', pinRev: 1 },
        newPin: '1111',
      });
      // Older background GET arrives during/after PIN change to rev 2
      await applyPinConfigResponse(ctx, {
        requestUserId: user1.id,
        requestEngine: eng1,
        response: { userId: user1.id, pinEnabled: true, pinId: 'pin-rev-2', pinRev: 2 },
        newPin: '2222',
      });
      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({ initialized: true, authenticated: true, user: user1, pinEnabled: true, pinId: 'pin-rev-1', pinRev: 1 }),
          { status: 200 }
        )
      );
      await refreshPinStatus(ctx, { force: true });
      expect(eng1.getMeta().pinId).toBe('pin-rev-2');

      // Go offline: old PIN '1111' fails, new PIN '2222' unlocks
      vi.stubGlobal('navigator', { onLine: false });
      openLockScreen(ctx);
      for (const d of ['1', '1', '1', '1']) await triggerPinKey(ctx, d);
      expect(dom.isLockOpen()).toBe(true);
      try {
        localStorage.removeItem('pf_pin_attempts');
      } catch {
        // ignore
      }
      for (const d of ['2', '2', '2', '2']) await triggerPinKey(ctx, d);
      expect(dom.isLockOpen()).toBe(false);

      // 2. Online with eligible legacy hash MUST call /api/auth/pin/verify instead of legacy hash
      vi.stubGlobal('navigator', { onLine: true });
      const legacySalt = '55667788556677885566778855667788';
      const legacyHash = await hashSecretPbkdf2('2580', legacySalt);
      const legacyPinId = await sharedComputePinId(legacySalt);
      await db1.patchAuthMeta({
        pinEnabled: true,
        pinId: legacyPinId,
        pinRev: 3,
        pinLocal: null,
        pinSalt: legacySalt,
        pinHash: legacyHash,
        legacyPinState: null,
      });
      await eng1.reloadFromIndexedDb();
      applyAuthMetaToState(ctx.state, eng1.getMeta());
      fetchSpy.mockReset();
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, userId: user1.id, pinId: legacyPinId, pinRev: 3 }), { status: 200 })
      );
      openLockScreen(ctx);
      for (const d of ['2', '5', '8', '0']) await triggerPinKey(ctx, d);
      await triggerPinKey(ctx, 'ok');
      expect(fetchSpy.mock.calls.some((c) => c[0] === '/api/auth/pin/verify')).toBe(true);
      expect(dom.isLockOpen()).toBe(false);

      // 3. /verify returning PIN_NOT_ENABLED with biometric enabled keeps lock screen open (PIN pad hidden)
      await eng1.mutatePinMeta({}, () => ({ patch: { pinLocal: null }, unlock: false }));
      await eng1.updateLocalBiometricCache(true, [{ id: 'pk-1', publicKey: 'pk', transports: [] }]);
      applyAuthMetaToState(ctx.state, eng1.getMeta());
      fetchSpy.mockReset();
      fetchSpy
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ error: '這個帳號沒有啟用 PIN 鎖。', code: 'PIN_NOT_ENABLED' }), { status: 400 })
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              initialized: true,
              authenticated: true,
              user: user1,
              pinEnabled: false,
              pinId: null,
              pinRev: 4,
              passkeys: [{ id: 'pk-1', publicKey: 'pk', transports: [] }],
            }),
            { status: 200 }
          )
        );
      openLockScreen(ctx); // background status throttled from step 2
      for (const d of ['2', '5', '8', '0']) await triggerPinKey(ctx, d);
      await triggerPinKey(ctx, 'ok');
      expect(ctx.state.pinEnabled).toBe(false);
      expect(dom.isLockOpen()).toBe(true);
      expect((dom.elements.pinPad.style as Record<string, string>).display).toBe('none');
      expect((dom.elements.lockFaceIdBtn.style as Record<string, string>).display).toBe('inline-flex');

      // 3b. /verify returning PIN_NOT_ENABLED when follow-up status check fails (503) must NOT fabricate pinRev
      await eng1.applyServerPinState({ pinEnabled: true, pinId: 'pin-rev-5a', pinRev: 5, source: 'status' });
      applyAuthMetaToState(ctx.state, eng1.getMeta());
      fetchSpy.mockReset();
      fetchSpy
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ error: '這個帳號沒有啟用 PIN 鎖。', code: 'PIN_NOT_ENABLED' }), { status: 400 })
        )
        .mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }));
      openLockScreen(ctx);
      for (const d of ['2', '5', '8', '0']) await triggerPinKey(ctx, d);
      await triggerPinKey(ctx, 'ok');
      expect(eng1.getMeta().pinRev).toBe(5);
      expect(eng1.getMeta().pinEnabled).toBe(true);
      expect(dom.isLockOpen()).toBe(true);
      expect((dom.elements.pinPad.style as Record<string, string>).display).toBe('none');

      // 4. Account switches while /verify is in flight -> response discarded, pinLocal NOT created
      await eng1.applyServerPinState({ pinEnabled: true, pinId: 'pin-rev-6', pinRev: 6, source: 'status' });
      applyAuthMetaToState(ctx.state, eng1.getMeta());
      let resolveVerify!: (r: Response) => void;
      fetchSpy.mockReset();
      fetchSpy.mockImplementationOnce(() => new Promise<Response>((r) => (resolveVerify = r)));
      openLockScreen(ctx);
      for (const d of ['2', '5', '8', '0']) await triggerPinKey(ctx, d);
      const pending = triggerPinKey(ctx, 'ok');
      // Switch account before server replies
      ctx.state.currentUser = user2;
      ctx.engine = eng2;
      resolveVerify(new Response(JSON.stringify({ ok: true, userId: user1.id, pinId: 'pin-rev-6', pinRev: 6 }), { status: 200 }));
      await pending;
      expect(eng1.getMeta().pinLocal).toBeNull();
      expect(eng2.getMeta().pinLocal).toBeNull();

      // 5. Engine switched while refreshPinStatus is in flight -> response discarded
      let resolveStatus!: (r: Response) => void;
      fetchSpy.mockReset();
      fetchSpy.mockImplementationOnce(() => new Promise<Response>((r) => (resolveStatus = r)));
      const stPromise = refreshPinStatus(ctx, { force: true });
      ctx.engine = eng1;
      resolveStatus(
        new Response(
          JSON.stringify({ initialized: true, authenticated: true, user: user2, pinEnabled: true, pinId: 'u2-pin', pinRev: 1 }),
          { status: 200 }
        )
      );
      expect((await stPromise).status).toBe('discarded');
      expect(eng2.getMeta().pinEnabled).toBe(false);
    } finally {
      dom.restore();
      eng1.destroy();
      eng2.destroy();
      db1.close();
      db2.close();
    }
  });
});

