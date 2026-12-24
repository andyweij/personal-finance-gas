import { Hono } from 'hono';
import type { Context } from 'hono';
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import {
  adminUpdateUser,
  buildSessionCookie,
  changeUserPassword,
  checkAndRecordFixedWindowRateLimit,
  checkRateLimit,
  peekRateLimit,
  cleanupExpiredAuthData,
  listRecentSecurityEvents,
  clearRateLimit,
  computePinId,
  configureUserPin,
  constantTimeEqual,
  createInviteCode,
  createPasskeyAuthenticationOptions,
  createPasskeyRegistrationOptions,
  createPasswordResetCode,
  createSession,
  finishPasskeyAuthentication,
  finishPasskeyRegistration,
  hasAnyUser,
  hashSecretPbkdf2,
  listAdminUsers,
  listInvites,
  PasskeyClientError,
  registerWithInviteCode,
  resetPasswordWithCode,
  revokeInviteCode,
  revokeSession,
  setupInitialAdmin,
  toAuthUser,
  updateUserProfile,
  verifySessionCookie,
  verifyUserPassword,
} from './auth';
import {
  createMcpToken,
  isCurrentPassword,
  isMcpEnabled,
  listMcpTokens,
  McpTokenError,
  parseMcpTokenRequest,
  revokeMcpToken,
} from './mcp/auth';
import { handleMcpRequest } from './mcp/endpoint';
import { isMissingMcpTable } from './mcp/revocation';
import { isClientVersionAtLeast, PIN_VERIFIER_MIN_CLIENT_VERSION } from '../shared/pinId';
import {
  ensureAppSettings,
  exportFullSnapshot,
  importFullSnapshot,
  IMPORT_CHUNK_ROWS,
  processSyncRequest,
  SYNC_AUTH_QUERY_RESERVE,
} from './sync';
import {
  createSharedLedgerInvite,
  joinSharedLedgerByCode,
  listSharedLedgersForUser,
  removeOrLeaveSharedLedger,
  revokeSharedLedgerInvite,
  updateSharedLedgerMemberRole,
  updateSharedLedgerPreference,
} from './sharedLedgers';
import {
  runMonthEndSnapshotD1,
  getTaiwanDateParts,
  runMonthlyRecurringD1,
  runScheduledAutomation,
  setAppTimeZone,
  validateRecurringPeriod,
} from './automation';
import { countD1Queries } from './d1Budget';
import { createBudgetedFetch, refreshMarketData, resolveTwseMisProxy } from './market';
import { D1_QUERIES_PER_INVOCATION_FREE } from '../shared/constants';

function parsePositiveInt(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
}
import {
  detectGoogleSheetCsvKind,
  parseAssetsCsv,
  parseCashFlowCsv,
  parseNetWorthHistoryCsv,
  parseRecurringCsv,
  parseSinkingFundCsv,
  type GoogleSheetCsvKind,
} from '../shared/csv';
import type { SyncRequest } from '../shared/types';
import { readBodyWithLimit } from './requestBody';
import type { UserRow, WorkerEnv } from './types';
import {
  deletePushSubscription,
  deliverPush,
  describePushFailure,
  getPushSubscription,
  parseSubscriptionInput,
  rowToPrefs,
  runPushNotifications,
  isMissingBillAlertSchema,
  updatePushPrefs,
  upsertPushSubscription,
} from './push';
import { readVapidKeys } from './webPush';
import {
  AiError,
  addAiTokens,
  aiDailyLimit,
  decryptApiKey,
  defaultGeminiModel,
  deleteAiKey,
  geminiGenerateJson,
  geminiQuickEntry,
  getAiKeyRow,
  getAiUsage,
  isAiAvailable,
  isPlausibleGeminiKey,
  normalizeModelName,
  reserveAiRequest,
  saveAiKey,
  verifyGeminiKey,
} from './ai';
import { aiDecisionDailyLimit, decisionUsageDay, defaultDecisionModel, geminiDecide } from './aiDecision';
import {
  CATEGORIZE_SHARED_INPUT,
  buildCategorizeOptions,
  buildCategorizeQuestions,
  extractRawPicks,
  sanitizeCategorizeRequest,
} from '../shared/aiCategorize';
import { sanitizeQuickEntryRequest } from '../shared/aiQuickEntry';
import {
  GEMINI_PET_TALK_SCHEMA,
  buildPetTalkSystemPrompt,
  buildPetTalkUserText,
  parsePetTalk,
  sanitizePetTalkRequest,
} from '../shared/aiPetTalk';
import {
  GEMINI_METER_READ_SCHEMA,
  buildMeterReadSystemPrompt,
  parseMeterRead,
  sanitizeMeterReadRequest,
} from '../shared/aiMeterRead';
import {
  GEMINI_HEALTH_CHECK_SCHEMA,
  buildHealthCheckSystemPrompt,
  buildHealthCheckUserText,
  parseHealthReport,
  sanitizeHealthStats,
} from '../shared/aiHealthCheck';
import {
  GEMINI_LEDGER_QUERY_SCHEMA,
  buildLedgerQuerySystemPrompt,
  parseLedgerQuery,
  sanitizeLedgerQuestion,
} from '../shared/aiLedgerQuery';
import { todayInTimeZone } from '../shared/dates';
import { loadUpcomingExDatesForUser } from './dividendSchedule';
import {
  affordabilityPrompt, GEMINI_AFFORDABILITY_SCHEMA, parseAffordabilityAdvice, sanitizeAffordabilityAdviceRequest,
} from '../shared/aiAffordability';
import { GEMINI_STOCK_TX_SCHEMA, parseStockScreenshot, sanitizeStockScreenshotRequest, STOCK_SCREENSHOT_PROMPT } from '../shared/aiStockTx';
import { PUSH_CRON, normalizePushPrefs, testPushPayload } from '../shared/pushNotifications';

type AppVariables = {
  authUser: UserRow;
  tokenHash: string;
};

type AppContext = Context<{ Bindings: WorkerEnv; Variables: AppVariables }>;

function getClientIp(c: AppContext): string {
  return (
    c.req.header('cf-connecting-ip') ||
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
    'local'
  );
}

/**
 * H2: Key for IP-based rate limits. An IPv6 client controls a whole /64, so group by that prefix — otherwise
 * every address in it gets its own counter and the limit is trivial to sidestep.
 */
function getRateLimitIp(c: AppContext, ip = getClientIp(c)): string {
  if (!ip.includes(':')) return ip;
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const headParts = head ? head.split(':') : [];
  const tailParts = tail ? tail.split(':') : [];
  const fill = ip.includes('::') ? Math.max(0, 8 - headParts.length - tailParts.length) : 0;
  const groups = [...headParts, ...Array(fill).fill('0'), ...tailParts];
  return `${groups.slice(0, 4).map((g) => g || '0').join(':')}::/64`;
}

function getOriginAndRpId(c: AppContext): { origin: string; rpID: string; isHttps: boolean } {
  const url = new URL(c.req.url);
  return {
    origin: url.origin,
    rpID: url.hostname,
    isHttps: url.protocol === 'https:',
  };
}

/**
 * M13 (v1.8.13): import endpoints read their JSON body with the same streaming byte cap as /api/sync.
 * Returns the parsed body, or a ready-made 413 / 400 response.
 */
async function readJsonBodyLimited(
  c: AppContext,
  maxBytes: number,
  sizeError = '匯入內容過大（上限 2 MB），請分批匯入。'
): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  const contentLength = Number(c.req.header('content-length') || '');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return { ok: false, response: c.json({ error: sizeError }, 413) };
  }
  const raw = await readBodyWithLimit(c.req.raw, maxBytes);
  if (raw === null) {
    return { ok: false, response: c.json({ error: sizeError }, 413) };
  }
  try {
    return { ok: true, body: raw ? JSON.parse(raw) : {} };
  } catch {
    return { ok: false, response: c.json({ error: '請求內容不是有效的 JSON。' }, 400) };
  }
}

/**
 * R5: Route-level error response. Validation / business errors (plain messages written for users) are returned
 * as 400. Database, driver and programming errors must never leak SQL or internal text and must not look
 * permanent to the client, so they become a generic 500.
 */
const INTERNAL_ERROR_RE = /D1_|SQLITE|SQL\b|no such (table|column)|constraint failed|database|network connection|internal error|is not a function|Cannot read prop|undefined|null is not/i;

function routeErrorResponse(c: AppContext, err: unknown, fallback: string) {
  // Malformed request body (c.req.json() on invalid JSON) is the client's fault → 400
  if (err instanceof SyntaxError) {
    return c.json({ error: `${fallback}（請求內容格式錯誤）` }, 400);
  }
  // Bad data that trips a DB constraint (e.g. an imported value) is permanent → sanitized 400, never raw SQL
  if (err instanceof Error && /constraint failed|SQLITE_CONSTRAINT|D1_TYPE_ERROR/i.test(err.message)) {
    console.warn('[api] constraint error:', c.req.path, err.message);
    return c.json({ error: `${fallback}（資料格式或欄位約束不符合規範）` }, 400);
  }
  const isInternal =
    !(err instanceof Error) ||
    err instanceof TypeError ||
    err instanceof RangeError ||
    err instanceof SyntaxError ||
    err instanceof ReferenceError ||
    INTERNAL_ERROR_RE.test(err.message);
  if (isInternal) {
    console.error('[api] internal error:', c.req.path, err);
    return c.json({ error: `${fallback}（伺服器暫時無法處理，請稍後再試）` }, 500);
  }
  return c.json({ error: err.message || fallback }, 400);
}

export function createApp() {
  const app = new Hono<{ Bindings: WorkerEnv; Variables: AppVariables }>();

  // Security headers for all API responses
  app.use('/api/*', async (c, next) => {
    setAppTimeZone(c.env?.APP_TIMEZONE); // v1.8.13: dates follow APP_TIMEZONE
    await next();
  });

  app.use('/api/*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Cache-Control', 'no-store');
  });

  // Pkg N: registered before the CSRF guard because it checks Origin itself, for every method and only after the
  // MCP_ENABLED switch (docs/SDD_mcp_server.md §3). It authenticates with a Bearer token and ignores cookies.
  app.all('/api/mcp', (c) => handleMcpRequest(c.req.raw, c.env));

  // M10: CSRF guard for every state-changing API call. Browsers always send Origin / Sec-Fetch-Site on
  // cross-site POSTs; reject those, and require a JSON body so a plain HTML form cannot reach the API.
  app.use('/api/*', async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
    const fetchSite = (c.req.header('sec-fetch-site') || '').toLowerCase();
    if (fetchSite === 'cross-site') {
      return c.json({ error: '拒絕跨站請求。' }, 403);
    }
    const origin = c.req.header('origin');
    if (origin) {
      let sameOrigin = false;
      try {
        sameOrigin = new URL(origin).origin === new URL(c.req.url).origin;
      } catch {
        sameOrigin = false;
      }
      if (!sameOrigin) {
        return c.json({ error: '拒絕跨站請求。' }, 403);
      }
    }
    // Decide from headers only: in workerd a bodyless POST (Content-Length: 0) still has a non-null req.body
    const contentLength = Number(c.req.header('content-length') || '0');
    const hasBody = contentLength > 0 || Boolean(c.req.header('transfer-encoding'));
    const contentType = (c.req.header('content-type') || '').toLowerCase();
    if (hasBody && !contentType.startsWith('application/json')) {
      return c.json({ error: '請求內容必須為 JSON。' }, 415);
    }
    return next();
  });

  // v2.55.0 (Pkg H2): fail closed for clients without >= 2.53.0 x-client-version so legacy clients
  // (< 2.53.0) cannot overwrite their local pinHash with null and silently disable the lock screen.
  const rejectLegacyPinClient = (c: AppContext, tag: 'blocked-legacy-status' | 'blocked-legacy-pin') => {
    const clientVer = (c.req.header('x-client-version') || '').trim();
    if (isClientVersionAtLeast(clientVer, PIN_VERIFIER_MIN_CLIENT_VERSION)) return null;
    console.log(`[pin-compat] ${tag}`, { v: clientVer ? clientVer.slice(0, 32) : 'none' });
    return c.json(
      {
        error: 'App 版本過舊，請重新整理或更新至最新版本後再試。',
        code: 'CLIENT_UPDATE_REQUIRED',
        minVersion: PIN_VERIFIER_MIN_CLIENT_VERSION,
      },
      426
    );
  };

  // Auth status (public when unauthenticated — NEVER leaks tenant/user/passkey info)
  app.get('/api/auth/status', async (c) => {
    const initialized = await hasAnyUser(c.env.DB);
    const session = await verifySessionCookie(c.env.DB, c.req.header('cookie'));

    if (!session.valid || !session.user) {
      return c.json({
        initialized,
        authenticated: false,
      });
    }

    const user = session.user;
    if (session.refreshedCookie) {
      const { isHttps } = getOriginAndRpId(c);
      c.header('Set-Cookie', buildSessionCookie(session.refreshedCookie.token, isHttps, false, session.refreshedCookie.maxAgeSec));
    }
    const passkeyRows = await c.env.DB.prepare(
      'SELECT credential_id, public_key, transports FROM auth_passkeys WHERE user_id = ?'
    )
      .bind(user.id)
      .all<{ credential_id: string; public_key: string; transports: string }>();

    const pinEnabled = Boolean(user.pin_enabled === 1 && user.pin_hash && user.pin_salt);
    const pinId = pinEnabled ? await computePinId(user.pin_salt!) : null;
    const pinRev = Number(user.pin_rev ?? 0);
    if (pinEnabled) {
      const rejected = rejectLegacyPinClient(c, 'blocked-legacy-status');
      if (rejected) return rejected;
    }

    return c.json({
      initialized,
      authenticated: true,
      user: toAuthUser(user),
      pinEnabled,
      pinId,
      pinRev,
      passkeyCount: passkeyRows.results.length,
      passkeys: passkeyRows.results.map((p) => ({
        id: p.credential_id,
        publicKey: p.public_key,
        transports: JSON.parse(p.transports || '[]'),
      })),
      securityNotices: await listRecentSecurityEvents(c.env.DB, user.id),
    });
  });

  // First-time admin setup (protected by SETUP_SECRET Worker Secret)
  app.post('/api/auth/setup', async (c) => {
    const alreadyInit = await hasAnyUser(c.env.DB);
    if (alreadyInit) {
      return c.json({ error: '系統已完成初始化，禁止重複設定。' }, 403);
    }
    // H2: SETUP_SECRET must not be guessable online before the first admin exists
    const setupLimit = await checkRateLimit(c.env.DB, `setup:${getRateLimitIp(c)}`, 10);
    if (setupLimit.blocked) {
      return c.json({ error: '嘗試次數過多，請稍後再試。' }, 429);
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      setupSecret?: string;
      username?: string;
      displayName?: string;
      password?: string;
    };

    const expectedSecret = c.env.SETUP_SECRET || '';
    if (!expectedSecret) {
      return c.json(
        { error: '伺服器尚未設定 SETUP_SECRET，請先透過 wrangler secret put SETUP_SECRET 設定。' },
        500
      );
    }
    if (!body.setupSecret || !constantTimeEqual(String(body.setupSecret), expectedSecret)) {
      return c.json({ error: '初始化密鑰錯誤。' }, 403);
    }

    try {
      const admin = await setupInitialAdmin(c.env.DB, {
        username: body.username,
        displayName: body.displayName,
        password: String(body.password || ''),
      });
      await ensureAppSettings(c.env.DB, admin.id);
      const token = await createSession(c.env.DB, admin.id, c.req.header('user-agent') || 'setup');
      const { isHttps } = getOriginAndRpId(c);
      c.header('Set-Cookie', buildSessionCookie(token, isHttps));
      return c.json({ ok: true, user: toAuthUser(admin), message: '初始化完成並已登入。' });
    } catch (err) {
      return routeErrorResponse(c, err, '初始化失敗');
    }
  });

  // One-time invite code registration
  app.post('/api/auth/register-invite', async (c) => {
    const ip = getRateLimitIp(c);
    const rateKey = `reg:${ip}`;
    const limit = await checkRateLimit(c.env.DB, rateKey);
    if (limit.blocked) {
      return c.json(
        { error: `註冊失敗次數過多，請於 ${Math.ceil((limit.retryAfterSec || 900) / 60)} 分鐘後再試。` },
        429
      );
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      inviteCode?: string;
      username?: string;
      displayName?: string;
      password?: string;
    };

    try {
      const created = await registerWithInviteCode(c.env.DB, {
        inviteCode: String(body.inviteCode || ''),
        username: String(body.username || ''),
        displayName: body.displayName,
        password: String(body.password || ''),
      });
      await clearRateLimit(c.env.DB, rateKey);
      await ensureAppSettings(c.env.DB, created.id);
      const token = await createSession(c.env.DB, created.id, c.req.header('user-agent') || 'register');
      const { isHttps } = getOriginAndRpId(c);
      c.header('Set-Cookie', buildSessionCookie(token, isHttps));
      return c.json({ ok: true, user: toAuthUser(created) });
    } catch (err) {
      return routeErrorResponse(c, err, '註冊失敗');
    }
  });

  // Zero-knowledge one-time password reset (user chooses new password; admin never sees it)
  app.post('/api/auth/reset-password', async (c) => {
    const ip = getRateLimitIp(c);
    const rateKey = `rst:${ip}`;
    const limit = await checkRateLimit(c.env.DB, rateKey);
    if (limit.blocked) {
      return c.json({ error: '嘗試次數過多，請稍後再試。' }, 429);
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      username?: string;
      resetCode?: string;
      newPassword?: string;
    };

    try {
      await resetPasswordWithCode(c.env.DB, {
        username: String(body.username || ''),
        resetCode: String(body.resetCode || ''),
        newPassword: String(body.newPassword || ''),
      });
      await clearRateLimit(c.env.DB, rateKey);
      return c.json({ ok: true, message: '密碼已重設完成，請以新密碼登入。' });
    } catch (err) {
      return routeErrorResponse(c, err, '重設密碼失敗');
    }
  });

  // Master password login with D1 brute-force rate limit
  app.post('/api/auth/login', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { username?: string; password?: string };
    const ip = getRateLimitIp(c);
    const uname = String(body.username || '').trim().toLowerCase();
    const rateKey = uname ? `${ip}:${uname}` : ip;
    // H2: per IP+account, plus a per-account budget across all IPs (bounds distributed guessing)
    // The per-account budget only counts VERIFIED failures (peek first, count after a wrong password), so a
    // single blocked IP cannot keep spending it to lock the real user out.
    const limit = await checkRateLimit(c.env.DB, rateKey);
    const userLimit = uname && !limit.blocked ? await peekRateLimit(c.env.DB, `user:${uname}`, 20) : { blocked: false };
    if (limit.blocked || userLimit.blocked) {
      const retry = Math.max(limit.retryAfterSec || 0, userLimit.retryAfterSec || 0) || 900;
      return c.json({ error: `登入嘗試次數過多，請於 ${Math.ceil(retry / 60)} 分鐘後再試。` }, 429);
    }

    const user = await verifyUserPassword(c.env.DB, body.username, String(body.password || ''));
    if (!user) {
      if (uname) await checkRateLimit(c.env.DB, `user:${uname}`, 20);
      return c.json({ error: '帳號或主密碼不正確。' }, 401);
    }

    await clearRateLimit(c.env.DB, rateKey);
    if (uname) await clearRateLimit(c.env.DB, `user:${uname}`);
    const token = await createSession(c.env.DB, user.id, c.req.header('user-agent') || 'browser');
    const { isHttps } = getOriginAndRpId(c);
    c.header('Set-Cookie', buildSessionCookie(token, isHttps));
    return c.json({ ok: true, user: toAuthUser(user) });
  });

  // Logout (current device or ?all=1 for current user only)
  app.post('/api/auth/logout', async (c) => {
    const revokeAll = c.req.query('all') === '1';
    const session = await verifySessionCookie(c.env.DB, c.req.header('cookie'));
    await revokeSession(c.env.DB, c.req.header('cookie'), session.user?.id, revokeAll);
    const { isHttps } = getOriginAndRpId(c);
    c.header('Set-Cookie', buildSessionCookie('', isHttps, true));
    return c.json({ ok: true });
  });

  // Discoverable Passkey login (username-less 1-tap Face ID / Touch ID)
  app.post('/api/auth/passkey/login/options', async (c) => {
    const ip = getRateLimitIp(c);
    const limit = await checkAndRecordFixedWindowRateLimit(c.env.DB, `pk_opt:${ip}`, 20, 60_000);
    if (limit.blocked) {
      return c.json({ error: '請求過於頻繁，請稍後再試。' }, 429);
    }
    try {
      const { rpID } = getOriginAndRpId(c);
      const options = await createPasskeyAuthenticationOptions(c.env.DB, rpID);
      return c.json(options);
    } catch (err) {
      return routeErrorResponse(c, err, '無法產生 Passkey 選項');
    }
  });

  app.post('/api/auth/passkey/login/verify', async (c) => {
    const ip = getRateLimitIp(c);
    const limit = await checkRateLimit(c.env.DB, `pk:${ip}`);
    if (limit.blocked) {
      return c.json({ error: '嘗試次數過多，請稍後再試。' }, 429);
    }
    try {
      const { rpID, origin, isHttps } = getOriginAndRpId(c);
      const body = (await c.req.json()) as AuthenticationResponseJSON;
      const { user } = await finishPasskeyAuthentication(c.env.DB, rpID, origin, body);
      await clearRateLimit(c.env.DB, `pk:${ip}`);
      const token = await createSession(c.env.DB, user.id, c.req.header('user-agent') || 'passkey');
      c.header('Set-Cookie', buildSessionCookie(token, isHttps));
      return c.json({ ok: true, user: toAuthUser(user) });
    } catch (err) {
      if (err instanceof PasskeyClientError) {
        return c.json({ error: err.message || 'Passkey 登入失敗' }, 401);
      }
      console.error('[auth] passkey login verify unexpected error:', err);
      return c.json({ error: 'Passkey 登入時發生暫時性系統錯誤，請稍後重試。' }, 500);
    }
  });

  // Authentication middleware: binds authenticated UserRow into Hono Context
  const requireAuth = async (c: AppContext, next: () => Promise<void>) => {
    const session = await verifySessionCookie(c.env.DB, c.req.header('cookie'));
    if (!session.valid || !session.user) {
      return c.json({ error: 'AUTH_REQUIRED' }, 401);
    }
    c.set('authUser', session.user);
    c.set('tokenHash', session.tokenHash || '');
    if (session.refreshedCookie) {
      const { isHttps } = getOriginAndRpId(c);
      c.header('Set-Cookie', buildSessionCookie(session.refreshedCookie.token, isHttps, false, session.refreshedCookie.maxAgeSec));
    }
    // P2-S11: every authenticated write refuses a request made by a tab that believes it is another account
    // (the session cookie is shared by all tabs, so another tab may have switched accounts).
    const method = c.req.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      const expected = (c.req.header('x-expected-user') || '').trim();
      if (expected && expected !== session.user.id) {
        return c.json(
          {
            error: '目前瀏覽器登入帳號已變更，已停止寫入以避免跨帳號污染。請重新整理或切換帳號。',
            code: 'ACCOUNT_MISMATCH',
            expectedUserId: expected,
            actualUserId: session.user.id,
          },
          409
        );
      }
    }
    await next();
  };

  // Admin middleware: strictly requires role === 'admin' (and admin routes NEVER query financial tables)
  const requireAdmin = async (c: AppContext, next: () => Promise<void>) => {
    const user = c.get('authUser');
    if (!user || user.role !== 'admin') {
      return c.json({ error: '僅管理員可執行此操作。' }, 403);
    }
    await next();
  };

  // Authenticated User Profile & Security Settings
  app.patch('/api/auth/profile', requireAuth, async (c) => {
    try {
      const user = c.get('authUser');
      const body = (await c.req.json().catch(() => ({}))) as {
        username?: string;
        displayName?: string;
        showUtilityTab?: boolean;
      };
      const updated = await updateUserProfile(c.env.DB, user.id, body);
      return c.json({ ok: true, user: updated });
    } catch (err) {
      return routeErrorResponse(c, err, '更新個人資料失敗');
    }
  });

  app.post('/api/auth/change-password', requireAuth, async (c) => {
    try {
      const user = c.get('authUser');
      // M2: a stolen session must not be able to guess the current password online
      const limit = await checkRateLimit(c.env.DB, `pwchg:${user.id}`);
      if (limit.blocked) {
        return c.json({ error: '嘗試次數過多，請稍後再試。' }, 429);
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        currentPassword?: string;
        newPassword?: string;
      };
      await changeUserPassword(
        c.env.DB,
        user.id,
        String(body.currentPassword || ''),
        String(body.newPassword || ''),
        c.get('tokenHash')
      );
      await clearRateLimit(c.env.DB, `pwchg:${user.id}`);
      return c.json({ ok: true, message: '主密碼已更新。' });
    } catch (err) {
      return routeErrorResponse(c, err, '變更密碼失敗');
    }
  });

  app.post('/api/auth/passkey/register/options', requireAuth, async (c) => {
    const user = c.get('authUser');
    const { rpID } = getOriginAndRpId(c);
    const options = await createPasskeyRegistrationOptions(c.env.DB, user, rpID);
    return c.json(options);
  });

  app.post('/api/auth/passkey/register/verify', requireAuth, async (c) => {
    try {
      const user = c.get('authUser');
      const { rpID, origin } = getOriginAndRpId(c);
      let body: { response: RegistrationResponseJSON; deviceName?: string };
      try {
        body = (await c.req.json()) as {
          response: RegistrationResponseJSON;
          deviceName?: string;
        };
      } catch {
        throw new PasskeyClientError('Passkey 請求資料格式無效。');
      }
      const res = await finishPasskeyRegistration(
        c.env.DB,
        user,
        rpID,
        origin,
        body.response,
        body.deviceName || '我的裝置'
      );
      return c.json(res);
    } catch (err) {
      if (err instanceof PasskeyClientError) {
        return c.json({ error: err.message || 'Passkey 綁定失敗' }, 400);
      }
      console.error('[auth] passkey register verify unexpected error:', err);
      return c.json({ error: 'Passkey 註冊時發生暫時性系統錯誤，請稍後重試。' }, 500);
    }
  });

  app.post('/api/auth/pin', requireAuth, async (c) => {
    try {
      const rejected = rejectLegacyPinClient(c, 'blocked-legacy-pin');
      if (rejected) return rejected;
      const user = c.get('authUser');
      // M2: changing / disabling the PIN checks the current PIN — limit guesses
      const limit = await checkRateLimit(c.env.DB, `pin:${user.id}`);
      if (limit.blocked) {
        return c.json(
          {
            error: '嘗試次數過多，請稍後再試。',
            code: 'RATE_LIMITED',
            retryAfterSec: limit.retryAfterSec ?? 900,
          },
          429
        );
      }
      const body = (await c.req.json()) as {
        enable: boolean;
        currentPin?: string;
        newPin?: string;
      };
      const result = await configureUserPin(c.env.DB, user.id, body);
      await clearRateLimit(c.env.DB, `pin:${user.id}`);
      return c.json({ ok: true, ...result });
    } catch (err) {
      return routeErrorResponse(c, err, 'PIN 設定失敗');
    }
  });

  // v2.53.0 (Pkg H1): Server-side PIN verification, sharing pin:${user.id} rate limit with /api/auth/pin
  app.post('/api/auth/pin/verify', requireAuth, async (c) => {
    const user = c.get('authUser');
    const limit = await checkRateLimit(c.env.DB, `pin:${user.id}`);
    if (limit.blocked) {
      return c.json(
        {
          error: '嘗試次數過多，請稍後再試。',
          code: 'RATE_LIMITED',
          retryAfterSec: limit.retryAfterSec ?? 900,
        },
        429
      );
    }

    const pinEnabled = user.pin_enabled === 1 && Boolean(user.pin_hash && user.pin_salt);
    if (!pinEnabled) {
      return c.json({ error: '這個帳號沒有啟用 PIN 鎖。', code: 'PIN_NOT_ENABLED' }, 400);
    }

    const body = (await c.req.json().catch(() => ({}))) as { pin?: unknown };
    const pin = typeof body.pin === 'string' ? body.pin.trim() : '';
    if (!/^\d{4,6}$/.test(pin)) {
      return c.json({ error: 'PIN 碼需為 4～6 位純數字。', code: 'PIN_FORMAT' }, 400);
    }

    const computed = await hashSecretPbkdf2(pin, user.pin_salt!);
    if (!constantTimeEqual(computed, user.pin_hash!)) {
      return c.json({ error: 'PIN 碼不正確。', code: 'PIN_INCORRECT' }, 403);
    }

    await clearRateLimit(c.env.DB, `pin:${user.id}`);
    const pinId = await computePinId(user.pin_salt!);
    return c.json({
      ok: true,
      userId: user.id,
      pinId,
      pinRev: Number(user.pin_rev ?? 0),
    });
  });

  // Pkg N: MCP personal access tokens (docs/SDD_mcp_server.md §4.7, §4.8). Listing and revoking work even when the
  // feature is switched off; only creating needs MCP_ENABLED.
  const mcpTokenError = (c: AppContext, err: unknown, fallback: string) => {
    if (err instanceof McpTokenError) return c.json({ error: err.message, code: err.code }, err.status);
    if (isMissingMcpTable(err)) {
      return c.json({ error: '伺服器尚未完成資料庫更新，請稍後再試。', code: 'MCP_NOT_MIGRATED' }, 503);
    }
    return routeErrorResponse(c, err, fallback);
  };

  app.get('/api/mcp-tokens', requireAuth, async (c) => {
    try {
      const tokens = await listMcpTokens(c.env.DB, c.get('authUser').id);
      return c.json({ ok: true, enabled: isMcpEnabled(c.env), tokens });
    } catch (err) {
      return mcpTokenError(c, err, '讀取權杖清單失敗');
    }
  });

  app.post('/api/mcp-tokens', requireAuth, async (c) => {
    // Before anything else: no attempt is counted, no password is checked and nothing is written
    if (!isMcpEnabled(c.env)) {
      return c.json({ error: '管理員尚未啟用 AI 助理連線（MCP）。', code: 'MCP_DISABLED' }, 403);
    }
    try {
      const user = c.get('authUser');
      const parsed = await readJsonBodyLimited(c, 4096, '請求內容過大（上限 4 KB）。');
      if (!parsed.ok) return parsed.response;
      const body = (parsed.body && typeof parsed.body === 'object' ? parsed.body : {}) as Record<string, unknown>;
      const request = parseMcpTokenRequest(body);

      // An unlocked device must not be enough to obtain a long-lived token
      const rateKey = `mcp_create:${user.id}`;
      const limit = await checkRateLimit(c.env.DB, rateKey);
      if (limit.blocked) {
        return c.json(
          { error: '嘗試次數過多，請稍後再試。', code: 'RATE_LIMITED', retryAfterSec: limit.retryAfterSec ?? 900 },
          429
        );
      }
      if (!(await isCurrentPassword(user, typeof body.password === 'string' ? body.password : ''))) {
        return c.json({ error: '主密碼不正確。', code: 'PASSWORD_INCORRECT' }, 403);
      }
      await clearRateLimit(c.env.DB, rateKey);

      const { token, summary } = await createMcpToken(c.env.DB, user, request);
      return c.json({ ok: true, token, tokenInfo: summary });
    } catch (err) {
      return mcpTokenError(c, err, '建立權杖失敗');
    }
  });

  app.delete('/api/mcp-tokens/:id', requireAuth, async (c) => {
    try {
      const ok = await revokeMcpToken(c.env.DB, c.get('authUser').id, c.req.param('id') || '');
      if (!ok) return c.json({ error: '找不到這個權杖。' }, 404);
      return c.json({ ok: true });
    } catch (err) {
      return mcpTokenError(c, err, '撤銷權杖失敗');
    }
  });

  // Admin Family Member Management API (metadata only — ZERO financial data access)
  app.get('/api/admin/users', requireAuth, requireAdmin, async (c) => {
    const [users, invites] = await Promise.all([listAdminUsers(c.env.DB), listInvites(c.env.DB)]);
    return c.json({ ok: true, users, invites });
  });

  app.post('/api/admin/invites', requireAuth, requireAdmin, async (c) => {
    try {
      const admin = c.get('authUser');
      const body = (await c.req.json().catch(() => ({}))) as {
        note?: string;
        expiresInDays?: number;
      };
      const created = await createInviteCode(c.env.DB, admin.id, body);
      return c.json({ ok: true, ...created });
    } catch (err) {
      return routeErrorResponse(c, err, '產生邀請碼失敗');
    }
  });

  app.delete('/api/admin/invites/:id', requireAuth, requireAdmin, async (c) => {
    const ok = await revokeInviteCode(c.env.DB, c.req.param('id') || '');
    if (!ok) {
      return c.json({ error: '找不到可作廢的邀請碼。' }, 404);
    }
    return c.json({ ok: true });
  });

  app.post('/api/admin/users/:id/reset-code', requireAuth, requireAdmin, async (c) => {
    try {
      const admin = c.get('authUser');
      const body = (await c.req.json().catch(() => ({}))) as { expiresInMinutes?: number };
      const created = await createPasswordResetCode(
        c.env.DB,
        admin.id,
        c.req.param('id') || '',
        body.expiresInMinutes
      );
      return c.json({ ok: true, ...created });
    } catch (err) {
      return routeErrorResponse(c, err, '產生密碼重置碼失敗');
    }
  });

  app.patch('/api/admin/users/:id', requireAuth, requireAdmin, async (c) => {
    try {
      const admin = c.get('authUser');
      const body = (await c.req.json().catch(() => ({}))) as {
        isActive?: boolean;
        showUtilityTab?: boolean;
      };
      const updated = await adminUpdateUser(c.env.DB, admin.id, c.req.param('id') || '', body);
      return c.json({ ok: true, user: updated });
    } catch (err) {
      return routeErrorResponse(c, err, '更新成員狀態失敗');
    }
  });

  // Shared Ledgers API (Phase 9 / v2.0.0 — strictly scoped to authUser.id membership)
  app.get('/api/shared-ledgers', requireAuth, async (c) => {
    try {
      const user = c.get('authUser');
      const ledgers = await listSharedLedgersForUser(c.env.DB, user.id);
      return c.json({ ok: true, ledgers });
    } catch (err) {
      return routeErrorResponse(c, err, '讀取共同帳本失敗');
    }
  });

  app.post('/api/shared-ledgers/:ledgerId/invites', requireAuth, async (c) => {
    try {
      const user = c.get('authUser');
      const parsed = await readJsonBodyLimited(c, 4096, '請求內容過大（上限 4 KB）。');
      if (!parsed.ok) return parsed.response;
      const body = (parsed.body && typeof parsed.body === 'object' ? parsed.body : {}) as {
        role?: string;
        note?: string;
        expiresInDays?: number;
      };
      const created = await createSharedLedgerInvite(c.env.DB, user.id, c.req.param('ledgerId') || '', body);
      return c.json({ ok: true, ...created });
    } catch (err) {
      return routeErrorResponse(c, err, '產生共同帳本邀請碼失敗');
    }
  });

  app.delete('/api/shared-ledgers/:ledgerId/invites/:inviteId', requireAuth, async (c) => {
    try {
      const user = c.get('authUser');
      const ok = await revokeSharedLedgerInvite(
        c.env.DB,
        user.id,
        c.req.param('ledgerId') || '',
        c.req.param('inviteId') || ''
      );
      if (!ok) {
        return c.json({ error: '找不到可作廢的邀請碼。' }, 404);
      }
      return c.json({ ok: true });
    } catch (err) {
      return routeErrorResponse(c, err, '作廢共同帳本邀請碼失敗');
    }
  });

  app.post('/api/shared-ledgers/join', requireAuth, async (c) => {
    const user = c.get('authUser');
    const ip = getRateLimitIp(c, c.req.header('cf-connecting-ip') || 'local');
    const ipKey = `shl_join:${ip}`;
    const userKey = `shl_join_u:${user.id}`;
    const dailyLimit = await checkRateLimit(c.env.DB, `shl_join_day:${ip}`, 50, 24 * 60 * 60 * 1000);
    const ipLimit = dailyLimit.blocked ? dailyLimit : await checkRateLimit(c.env.DB, ipKey);
    const userLimit = !ipLimit.blocked ? await peekRateLimit(c.env.DB, userKey, 15) : { blocked: false };
    if (ipLimit.blocked || userLimit.blocked) {
      const retry = Math.max(ipLimit.retryAfterSec || 0, userLimit.retryAfterSec || 0) || 900;
      return c.json({ error: `嘗試次數過多，請於 ${Math.ceil(retry / 60)} 分鐘後再試。` }, 429);
    }
    try {
      const parsed = await readJsonBodyLimited(c, 4096, '請求內容過大（上限 4 KB）。');
      if (!parsed.ok) return parsed.response;
      const body = (parsed.body && typeof parsed.body === 'object' ? parsed.body : {}) as { code?: string };
      const joined = await joinSharedLedgerByCode(c.env.DB, user.id, String(body.code || ''));
      await clearRateLimit(c.env.DB, userKey);
      return c.json({ ok: true, ...joined });
    } catch (err) {
      await checkRateLimit(c.env.DB, userKey, 15);
      return routeErrorResponse(c, err, '加入共同帳本失敗');
    }
  });

  app.patch('/api/shared-ledgers/:ledgerId/members/:memberUserId', requireAuth, async (c) => {
    try {
      const user = c.get('authUser');
      const parsed = await readJsonBodyLimited(c, 4096, '請求內容過大（上限 4 KB）。');
      if (!parsed.ok) return parsed.response;
      const body = (parsed.body && typeof parsed.body === 'object' ? parsed.body : {}) as { role?: string };
      await updateSharedLedgerMemberRole(
        c.env.DB,
        user.id,
        c.req.param('ledgerId') || '',
        c.req.param('memberUserId') || '',
        body.role
      );
      return c.json({ ok: true });
    } catch (err) {
      return routeErrorResponse(c, err, '更新成員權限失敗');
    }
  });

  app.delete('/api/shared-ledgers/:ledgerId/members/:memberUserId', requireAuth, async (c) => {
    try {
      const user = c.get('authUser');
      const res = await removeOrLeaveSharedLedger(
        c.env.DB,
        user.id,
        c.req.param('ledgerId') || '',
        c.req.param('memberUserId') || ''
      );
      return c.json({ ok: true, ...res });
    } catch (err) {
      return routeErrorResponse(c, err, '移除或退出共同帳本失敗');
    }
  });

  app.patch('/api/shared-ledgers/:ledgerId/preferences', requireAuth, async (c) => {
    try {
      const user = c.get('authUser');
      const parsed = await readJsonBodyLimited(c, 4096, '請求內容過大（上限 4 KB）。');
      if (!parsed.ok) return parsed.response;
      const body = (parsed.body && typeof parsed.body === 'object' ? parsed.body : {}) as { includeInNetWorth?: boolean };
      if (typeof body.includeInNetWorth !== 'boolean') {
        return c.json({ error: 'includeInNetWorth 必須為布林值。' }, 400);
      }
      await updateSharedLedgerPreference(
        c.env.DB,
        user.id,
        c.req.param('ledgerId') || '',
        body.includeInNetWorth
      );
      return c.json({ ok: true });
    } catch (err) {
      return routeErrorResponse(c, err, '更新共同帳本設定失敗');
    }
  });

  // Core Offline-First Bidirectional Sync Endpoint (strictly scoped to authUser.id)
  const MAX_SYNC_BODY_BYTES = 2 * 1024 * 1024; // 2 MB UTF-8 bytes
  const MAX_SYNC_MUTATIONS = 200;

  const checkExpectedUserMismatch = (
    expectedHeader: string | undefined,
    actualUserId: string
  ): { error: string; code: string; expectedUserId: string; actualUserId: string } | null => {
    const expectedUser = (expectedHeader || '').trim();
    if (expectedUser && expectedUser !== actualUserId) {
      return {
        error: '目前瀏覽器登入帳號已變更，已停止寫入以避免跨帳號污染。請重新整理或切換帳號。',
        code: 'ACCOUNT_MISMATCH',
        expectedUserId: expectedUser,
        actualUserId,
      };
    }
    return null;
  };

  app.post('/api/sync', requireAuth, async (c) => {
    const user = c.get('authUser');
    const mismatch = checkExpectedUserMismatch(c.req.header('x-expected-user'), user.id);
    if (mismatch) {
      return c.json(mismatch, 409);
    }

    const contentLength = Number(c.req.header('content-length') || '');
    if (Number.isFinite(contentLength) && contentLength > MAX_SYNC_BODY_BYTES) {
      return c.json({ error: '單次同步請求體積過大，請分批同步。' }, 413);
    }

    // P2-S11: read the body as a stream with a byte cap, so a chunked request without Content-Length
    // is never buffered beyond the limit.
    const rawText = await readBodyWithLimit(c.req.raw, MAX_SYNC_BODY_BYTES);
    if (rawText === null) {
      return c.json({ error: '單次同步請求體積過大，請分批同步。' }, 413);
    }
    let body: SyncRequest = { mutations: [] };
    try {
      body = (rawText ? JSON.parse(rawText) : { mutations: [] }) as SyncRequest;
    } catch {
      return c.json({ error: '同步請求格式錯誤（無效 JSON）。' }, 400);
    }

    if (Array.isArray(body.mutations) && body.mutations.length > MAX_SYNC_MUTATIONS) {
      return c.json({ error: `單次同步上限為 ${MAX_SYNC_MUTATIONS} 筆異動，請分批同步。` }, 400);
    }

    const budget = parsePositiveInt(c.env.D1_QUERY_BUDGET);
    const res = await processSyncRequest(
      c.env.DB,
      user.id,
      body,
      budget ? { queryBudget: budget - SYNC_AUTH_QUERY_RESERVE } : {}
    );
    return c.json(res);
  });

  // Manual Automation Triggers (strictly scoped to authUser.id)
  app.post('/api/automation/recurring', requireAuth, async (c) => {
    const user = c.get('authUser');
    const mismatch = checkExpectedUserMismatch(c.req.header('x-expected-user'), user.id);
    if (mismatch) return c.json(mismatch, 409);
    const body = (await c.req.json().catch(() => ({}))) as { year?: unknown; month?: unknown };
    const period = validateRecurringPeriod(body?.year, body?.month);
    if (!period.ok) return c.json({ error: period.error }, 400);
    const result = await runMonthlyRecurringD1(c.env.DB, user.id, period.year, period.month);
    return c.json({ ok: true, ...result });
  });

  app.post('/api/automation/snapshot', requireAuth, async (c) => {
    const user = c.get('authUser');
    const mismatch = checkExpectedUserMismatch(c.req.header('x-expected-user'), user.id);
    if (mismatch) return c.json(mismatch, 409);
    // v2.60.0 (Pkg G §6.2): 選填 expectedYearMonth（月結精靈）。用與快照相同的台灣時間基準先比對，
    // 不符時回報月份不符、不寫入快照；省略時行為與之前完全相同。
    const body = (await c.req.json().catch(() => null)) as { expectedYearMonth?: unknown } | null;
    const expected = body && typeof body === 'object' ? body.expectedYearMonth : undefined;
    const now = new Date();
    if (expected !== undefined && expected !== null) {
      if (typeof expected !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(expected)) {
        return c.json({ ok: false, error: 'expectedYearMonth 格式須為 YYYY-MM。' }, 400);
      }
      const actual = getTaiwanDateParts(now).yearMonth;
      if (actual !== expected) {
        return c.json(
          {
            ok: false,
            code: 'month_mismatch',
            yearMonth: actual,
            expectedYearMonth: expected,
            error: `目前已是 ${actual}，與月結的 ${expected} 不符，未寫入快照。`,
          },
          409
        );
      }
    }
    const result = await runMonthEndSnapshotD1(c.env.DB, user.id, now);
    return c.json({ ok: true, ...result });
  });

  app.post('/api/market/refresh', requireAuth, async (c) => {
    const user = c.get('authUser');
    const mismatch = checkExpectedUserMismatch(c.req.header('x-expected-user'), user.id);
    if (mismatch) return c.json(mismatch, 409);
    // Q8: optional `{ assetIds: string[] }` body limits the refresh to specific holdings (e.g. right after a
    // ticker replacement) so the new ticker gets a quote without waiting for the next scheduled run.
    const body = (await c.req.json().catch(() => null)) as { assetIds?: unknown } | null;
    const assetIds =
      body && Array.isArray(body.assetIds)
        ? body.assetIds.filter((x): x is string => typeof x === 'string' && x.trim() !== '').slice(0, 50)
        : undefined;
    // Respect user's autoFxEnabled setting instead of forcing FX overwrite
    // H6: bounded by the invocation's subrequest / D1 budgets; assets that do not fit are refreshed later
    const fetchBudget = createBudgetedFetch(fetch, (parsePositiveInt(c.env.SUBREQUEST_BUDGET) ?? 50) - 2);
    const counter = countD1Queries(c.env.DB);
    const d1Budget = (parsePositiveInt(c.env.D1_QUERY_BUDGET) ?? D1_QUERIES_PER_INVOCATION_FREE) - 8;
    const result = await refreshMarketData(counter.db, fetchBudget.fetch, user.id, {
      ...(assetIds && assetIds.length > 0 ? { assetIds } : {}),
      fetchBudget,
      shouldStop: () => counter.used() + 2 > d1Budget,
      twseMisProxy: resolveTwseMisProxy(c.env),
    });
    return c.json({ ok: true, ...result });
  });

  // Data Portability: JSON Export/Import & GAS CSV Import (strictly scoped to authUser.id)
  app.get('/api/export/json', requireAuth, async (c) => {
    const user = c.get('authUser');
    const data = await exportFullSnapshot(c.env.DB, user.id);
    return c.json({
      exportedAt: new Date().toISOString(),
      version: 1,
      data,
    });
  });

  app.post('/api/import/json', requireAuth, async (c) => {
    try {
      const user = c.get('authUser');
      const mismatch = checkExpectedUserMismatch(c.req.header('x-expected-user'), user.id);
      if (mismatch) return c.json(mismatch, 409);
      const parsed = await readJsonBodyLimited(c, MAX_SYNC_BODY_BYTES);
      if (!parsed.ok) return parsed.response;
      const body = (parsed.body && typeof parsed.body === 'object' ? parsed.body : {}) as {
        mode?: 'merge' | 'replace';
        data?: Record<string, unknown>;
        requiresNetWorthItems?: unknown;
      };
      const summary = await importFullSnapshot(
        c.env.DB,
        user.id,
        (body.data || body) as never,
        body.mode === 'replace' ? 'replace' : 'merge',
        { requiresNetWorthItems: body.requiresNetWorthItems === true }
      );
      return c.json({ ok: true, ...summary });
    } catch (err) {
      return routeErrorResponse(c, err, 'JSON 匯入失敗');
    }
  });

  app.post('/api/import/csv', requireAuth, async (c) => {
    try {
      const user = c.get('authUser');
      const mismatch = checkExpectedUserMismatch(c.req.header('x-expected-user'), user.id);
      if (mismatch) return c.json(mismatch, 409);
      const parsed = await readJsonBodyLimited(c, MAX_SYNC_BODY_BYTES);
      if (!parsed.ok) return parsed.response;
      const body = (parsed.body && typeof parsed.body === 'object' ? parsed.body : {}) as {
        csvText?: unknown;
        kind?: GoogleSheetCsvKind;
      };
      if (typeof body.csvText !== 'string') {
        return c.json({ error: 'CSV 內容格式錯誤（csvText 必須是文字）。' }, 400);
      }
      const csvText = body.csvText;
      const kind = body.kind || detectGoogleSheetCsvKind(csvText);
      if (!kind) {
        return c.json(
          {
            error:
              '無法辨識此 CSV 分頁格式。請直接由 Google Sheets 的 CashFlow_Log、Recurring_Config、Annual_Sinking_Fund、Assets_Liabilities 或 NetWorth_History 分頁匯出 CSV。',
          },
          400
        );
      }

      const nowIso = new Date().toISOString();
      const labels: Record<GoogleSheetCsvKind, string> = {
        cashflow: '收支流水帳 (CashFlow_Log)',
        recurring: '固定收支與訂閱 (Recurring_Config)',
        sinking: '不定期稅金分攤 (Annual_Sinking_Fund)',
        asset: '資產負債明細 (Assets_Liabilities)',
        networth: '淨資產歷史快照 (NetWorth_History)',
      };

      // P2-S1 / M13: one atomic D1 batch — bump change_seq, then the rows in chunks of IMPORT_CHUNK_ROWS through
      // `INSERT … SELECT … FROM json_each(?)`. Row ids are deterministic (SHA-256 of the normalized row plus its
      // occurrence number among identical rows), and `ON CONFLICT DO NOTHING` makes re-importing the same CSV a
      // no-op (never duplicating, never resurrecting a row the user deleted meanwhile).
      const currSeqExpr = 'COALESCE((SELECT change_seq FROM user_sync_state WHERE user_id = ?), 0)';
      const occurrences = new Map<string, number>();
      const deterministicId = async (prefix: string, row: unknown): Promise<string> => {
        const normalized = JSON.stringify(row);
        const n = (occurrences.get(normalized) ?? 0) + 1;
        occurrences.set(normalized, n);
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${user.id}|${prefix}|${normalized}|${n}`));
        const hex = Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, '0')).join('');
        return `csv-${prefix}-${hex.slice(0, 32)}`;
      };
      const commitCsvRows = async (insertHead: string, jsonColumns: number, rows: unknown[][]): Promise<number> => {
        if (rows.length === 0) return 0;
        const selectCols = Array.from({ length: jsonColumns }, (_, i) => `json_extract(value, '$[${i}]')`).join(', ');
        const rowStmts: D1PreparedStatement[] = [];
        for (let i = 0; i < rows.length; i += IMPORT_CHUNK_ROWS) {
          rowStmts.push(
            c.env.DB
              .prepare(
                `${insertHead} SELECT ?, ${selectCols}, NULL, 1, ${currSeqExpr} FROM json_each(?) WHERE true ON CONFLICT DO NOTHING`
              )
              .bind(user.id, user.id, JSON.stringify(rows.slice(i, i + IMPORT_CHUNK_ROWS)))
          );
        }
        const results = await c.env.DB.batch([
          c.env.DB
            .prepare('INSERT OR IGNORE INTO user_sync_state (user_id, change_seq, data_epoch, updated_at) VALUES (?, 0, 1, ?)')
            .bind(user.id, nowIso),
          c.env.DB
            .prepare('UPDATE user_sync_state SET change_seq = change_seq + 1, updated_at = ? WHERE user_id = ?')
            .bind(nowIso, user.id),
          ...rowStmts,
        ]);
        return results.slice(2).reduce((sum, r) => sum + Number(r?.meta?.changes ?? 0), 0);
      };

      if (kind === 'cashflow') {
        const settings = await ensureAppSettings(c.env.DB, user.id);
        const rows = parseCashFlowCsv(csvText, settings);
        const values: unknown[][] = [];
        for (const v of rows) {
          const id = await deterministicId('cf', [v.date, v.type, v.category, v.itemName, v.amount, v.currency, v.fxRate, v.source, v.note]);
          values.push([id, v.date, v.yearMonth, v.type, v.category, v.itemName, v.amount, v.currency, v.fxRate, v.twdAmount, v.source, v.note, v.ledgerId || 'default', nowIso, nowIso]);
        }
        const written = await commitCsvRows(
          `INSERT INTO cashflow_logs
            (user_id, id, date, year_month, type, category, item_name, amount, currency, fx_rate, twd_amount, source, note, ledger_id, created_at, updated_at, deleted_at, version, change_seq)`,
          15,
          values
        );
        return c.json({ ok: true, kind, label: labels[kind], importedCount: written, parsedCount: rows.length });
      }

      if (kind === 'recurring') {
        const rows = parseRecurringCsv(csvText);
        const values: unknown[][] = [];
        for (const v of rows) {
          const id = await deterministicId('rc', [v.itemName, v.category, v.type, v.amount, v.currency, v.cycle, v.billingSpec, v.status, v.note]);
          values.push([id, v.itemName, v.category, v.type, v.amount, v.currency, v.cycle, v.billingSpec, v.status, v.note, v.ledgerId || 'default', nowIso, nowIso]);
        }
        const written = await commitCsvRows(
          `INSERT INTO recurring_items
            (user_id, id, item_name, category, type, amount, currency, cycle, billing_spec, status, note, ledger_id, created_at, updated_at, deleted_at, version, change_seq)`,
          13,
          values
        );
        return c.json({ ok: true, kind, label: labels[kind], importedCount: written, parsedCount: rows.length });
      }

      if (kind === 'sinking') {
        const rows = parseSinkingFundCsv(csvText);
        const values: unknown[][] = [];
        for (const v of rows) {
          const id = await deterministicId('sk', [v.itemName, v.category, v.totalAmount, v.months, v.dueNote, v.status, v.note]);
          values.push([id, v.itemName, v.category, v.totalAmount, v.months, v.dueNote, v.status, v.note, nowIso, nowIso]);
        }
        const written = await commitCsvRows(
          `INSERT INTO sinking_fund_items
            (user_id, id, item_name, category, total_amount, months, due_note, status, note, created_at, updated_at, deleted_at, version, change_seq)`,
          10,
          values
        );
        return c.json({ ok: true, kind, label: labels[kind], importedCount: written, parsedCount: rows.length });
      }

      if (kind === 'asset') {
        const rows = parseAssetsCsv(csvText);
        const values: unknown[][] = [];
        for (const v of rows) {
          const id = await deterministicId('as', [v.updateMode, v.majorType, v.subCategory, v.liquidity, v.itemName, v.ticker, v.quantityOrAmount, v.currency, v.unitPrice, v.note]);
          values.push([id, v.updateMode, v.majorType, v.subCategory, v.liquidity, v.itemName, v.ticker, v.quantityOrAmount, v.currency, v.unitPrice, v.note, v.ledgerId || 'default', nowIso, nowIso]);
        }
        const written = await commitCsvRows(
          `INSERT INTO asset_items
            (user_id, id, update_mode, major_type, sub_category, liquidity, item_name, ticker, quantity_or_amount, currency, unit_price, note, ledger_id, created_at, updated_at, deleted_at, version, change_seq)`,
          14,
          values
        );
        return c.json({ ok: true, kind, label: labels[kind], importedCount: written, parsedCount: rows.length });
      }

      // NetWorth_History is keyed by (user_id, year_month): re-importing replaces the same month (deterministic)
      const rows = parseNetWorthHistoryCsv(csvText);
      const histStmts: D1PreparedStatement[] = [];
      for (let i = 0; i < rows.length; i += IMPORT_CHUNK_ROWS) {
        const chunk = rows.slice(i, i + IMPORT_CHUNK_ROWS).map((h) => [
          h.yearMonth, h.snapshotDate, h.totalAssets, h.totalLiabilities, h.netWorth, h.highLiquidityAssets,
          h.investmentAssets, h.insuranceAssets, h.monthlyIncome, h.monthlyConsumption, h.savingsRate, h.note, nowIso,
        ]);
        const selectCols = Array.from({ length: 13 }, (_, k) => `json_extract(value, '$[${k}]')`).join(', ');
        histStmts.push(
          c.env.DB
            .prepare(
              `INSERT OR REPLACE INTO networth_history
                (user_id, year_month, snapshot_date, total_assets, total_liabilities, net_worth, high_liquidity_assets, investment_assets, insurance_assets, monthly_income, monthly_consumption, savings_rate, note, updated_at, change_seq)
               SELECT ?, ${selectCols}, ${currSeqExpr} FROM json_each(?) WHERE true`
            )
            .bind(user.id, user.id, JSON.stringify(chunk))
        );
      }
      if (histStmts.length > 0) {
        await c.env.DB.batch([
          c.env.DB
            .prepare('INSERT OR IGNORE INTO user_sync_state (user_id, change_seq, data_epoch, updated_at) VALUES (?, 0, 1, ?)')
            .bind(user.id, nowIso),
          c.env.DB
            .prepare('UPDATE user_sync_state SET change_seq = change_seq + 1, updated_at = ? WHERE user_id = ?')
            .bind(nowIso, user.id),
          ...histStmts,
        ]);
      }
      return c.json({ ok: true, kind, label: labels[kind], importedCount: rows.length });
    } catch (err) {
      return routeErrorResponse(c, err, 'CSV 解析或匯入失敗');
    }
  });

  /* ====================== v2.13.0 推播通知（Web Push） ====================== */

  /** 0032 not applied yet → a clear 503 instead of a generic 500 */
  const pushRouteError = (c: AppContext, err: unknown, fallback: string) => {
    if (err instanceof Error && /no such table: push_subscriptions/i.test(err.message)) {
      return c.json({ error: '伺服器尚未啟用推播（需執行資料庫遷移 0032）。' }, 503);
    }
    if (isMissingBillAlertSchema(err)) {
      return c.json({ error: '帳單與到期提醒需要資料庫遷移 0034。' }, 503);
    }
    return routeErrorResponse(c, err, fallback);
  };
  const readEndpoint = (body: unknown): string => {
    const endpoint = body && typeof body === 'object' ? (body as Record<string, unknown>).endpoint : undefined;
    if (typeof endpoint !== 'string' || !endpoint || endpoint.length > 1024) throw new Error('缺少推播訂閱的網址。');
    return endpoint;
  };

  // Pkg J2: 使用者持有的台股在未來 30 天的除息預告（唯讀；代號由伺服器依帳號的持股決定，不經網址參數）
  app.get('/api/dividend-schedule', requireAuth, async (c) => {
    const user = c.get('authUser');
    // 其他分頁切換帳號後，這個分頁不應拿到另一個帳號的持股結果
    const mismatch = checkExpectedUserMismatch(c.req.header('x-expected-user'), user.id);
    if (mismatch) return c.json(mismatch, 409);
    return c.json(await loadUpcomingExDatesForUser(c.env.DB, user.id, todayInTimeZone(c.env.APP_TIMEZONE?.trim() || undefined)));
  });

  // Public key for PushManager.subscribe(); `available: false` until the VAPID secrets are set
  app.get('/api/push/config', requireAuth, (c) => {
    const keys = readVapidKeys(c.env);
    return c.json({ available: Boolean(keys), publicKey: keys?.publicKey ?? null });
  });

  // Save (or move to this account) the subscription of this device, with its preferences
  app.post('/api/push/subscription', requireAuth, async (c) => {
    const user = c.get('authUser');
    if (!readVapidKeys(c.env)) return c.json({ error: '伺服器尚未設定推播金鑰。' }, 503);
    const parsed = await readJsonBodyLimited(c, 16 * 1024, '請求內容過大。');
    if (!parsed.ok) return parsed.response;
    try {
      const body = (parsed.body || {}) as Record<string, unknown>;
      const sub = parseSubscriptionInput(body.subscription);
      const prefs = normalizePushPrefs(body.prefs);
      const saved = await upsertPushSubscription(c.env.DB, user.id, sub, prefs, c.req.header('user-agent') || '');
      return c.json({ ok: true, prefs: saved });
    } catch (err) {
      return pushRouteError(c, err, '儲存推播訂閱失敗');
    }
  });

  // Is this device subscribed (for this account), and with which preferences
  app.post('/api/push/subscription/status', requireAuth, async (c) => {
    const user = c.get('authUser');
    try {
      const endpoint = readEndpoint(await c.req.json());
      const row = await getPushSubscription(c.env.DB, user.id, endpoint);
      return c.json({ subscribed: Boolean(row), prefs: row ? rowToPrefs(row) : null });
    } catch (err) {
      return pushRouteError(c, err, '讀取推播設定失敗');
    }
  });

  app.put('/api/push/subscription/prefs', requireAuth, async (c) => {
    const user = c.get('authUser');
    try {
      const body = (await c.req.json()) as Record<string, unknown>;
      const endpoint = readEndpoint(body);
      const prefs = normalizePushPrefs(body.prefs);
      const rawPrefs = body.prefs as { billAlert?: unknown } | undefined;
      const saved = await updatePushPrefs(c.env.DB, user.id, endpoint, {
        ...prefs, billAlert: typeof rawPrefs?.billAlert === 'boolean' ? prefs.billAlert : undefined,
      });
      if (!saved) return c.json({ error: '這台裝置尚未開啟通知。' }, 404);
      return c.json({ ok: true, prefs: saved });
    } catch (err) {
      return pushRouteError(c, err, '儲存推播設定失敗');
    }
  });

  app.post('/api/push/unsubscribe', requireAuth, async (c) => {
    const user = c.get('authUser');
    try {
      const endpoint = readEndpoint(await c.req.json());
      await deletePushSubscription(c.env.DB, user.id, endpoint);
      return c.json({ ok: true });
    } catch (err) {
      return pushRouteError(c, err, '關閉通知失敗');
    }
  });

  // Send a test notification to this device right away
  app.post('/api/push/test', requireAuth, async (c) => {
    const user = c.get('authUser');
    const keys = readVapidKeys(c.env);
    if (!keys) return c.json({ error: '伺服器尚未設定推播金鑰。' }, 503);
    try {
      const endpoint = readEndpoint(await c.req.json());
      const row = await getPushSubscription(c.env.DB, user.id, endpoint);
      if (!row) return c.json({ error: '這台裝置尚未開啟通知。' }, 404);
      const result = await deliverPush(c.env.DB, row, testPushPayload(), keys, fetch, 10 * 60);
      if (!result.ok) {
        return c.json({
          error: `推播服務沒有接受這則通知（${describePushFailure(result)}），請關閉後重新開啟通知再試一次。`,
          pushStatus: result.status,
        }, 502);
      }
      return c.json({ ok: true });
    } catch (err) {
      return pushRouteError(c, err, '傳送測試通知失敗');
    }
  });

  /* ------------------------------------------------------------------ v2.15.0 AI 一句話記帳（Gemini） */

  const aiRouteError = (c: AppContext, err: unknown, fallback: string) => {
    if (err instanceof AiError) return c.json({ error: err.message }, err.status);
    if (err instanceof Error && /no such table: ai_(keys|usage)/i.test(err.message)) {
      return c.json({ error: '伺服器尚未啟用 AI（需執行資料庫遷移 0033）。' }, 503);
    }
    return routeErrorResponse(c, err, fallback);
  };
  const aiToday = (c: AppContext) => todayInTimeZone(c.env.APP_TIMEZONE?.trim() || undefined);

  app.get('/api/ai/status', requireAuth, async (c) => {
    const user = c.get('authUser');
    try {
      const available = await isAiAvailable(c.env);
      const limit = aiDailyLimit(c.env);
      if (!available) {
        return c.json({ available: false, configured: false, keyHint: null, model: defaultGeminiModel(c.env), defaultModel: defaultGeminiModel(c.env), usedToday: 0, dailyLimit: limit });
      }
      const row = await getAiKeyRow(c.env.DB, user.id);
      const usedToday = await getAiUsage(c.env.DB, user.id, aiToday(c));
      return c.json({
        available: true,
        configured: Boolean(row),
        keyHint: row ? row.key_hint : null,
        model: row?.model || defaultGeminiModel(c.env),
        defaultModel: defaultGeminiModel(c.env),
        usedToday,
        dailyLimit: limit,
      });
    } catch (err) {
      return aiRouteError(c, err, '讀取 AI 設定失敗');
    }
  });

  // Save (or replace) this account's own Gemini key; the key is checked with Google first
  app.put('/api/ai/key', requireAuth, async (c) => {
    const user = c.get('authUser');
    try {
      if (!(await isAiAvailable(c.env))) throw new AiError('伺服器尚未設定 AI 加密金鑰（AI_KEY_ENCRYPTION_KEY）。', 503);
      const body = (await c.req.json()) as { apiKey?: unknown; model?: unknown };
      const existing = await getAiKeyRow(c.env.DB, user.id);
      const rawModel = String(body.model ?? '').trim();
      const model = rawModel ? normalizeModelName(rawModel) : defaultGeminiModel(c.env);
      if (!model) throw new AiError('模型名稱格式不對，例如 gemini-2.5-flash。');
      let apiKey = String(body.apiKey ?? '').trim();
      if (!apiKey) {
        // changing only the model: keep the stored key
        if (!existing) throw new AiError('請貼上 Gemini API 金鑰。');
        apiKey = await decryptApiKey(c.env, user.id, existing.key_cipher, existing.key_iv);
      } else if (!isPlausibleGeminiKey(apiKey)) {
        throw new AiError('這看起來不像 Gemini API 金鑰，請確認是否貼完整。');
      }
      await verifyGeminiKey(apiKey, model);
      await saveAiKey(c.env.DB, c.env, user.id, apiKey, model);
      return c.json({ ok: true, keyHint: apiKey.slice(-4), model });
    } catch (err) {
      return aiRouteError(c, err, '儲存 Gemini 金鑰失敗');
    }
  });

  app.delete('/api/ai/key', requireAuth, async (c) => {
    const user = c.get('authUser');
    try {
      await deleteAiKey(c.env.DB, user.id);
      return c.json({ ok: true });
    } catch (err) {
      return aiRouteError(c, err, '刪除 Gemini 金鑰失敗');
    }
  });

  /**
   * The shared part of every AI call: the user's own key (decrypted), one request counted against the daily limit,
   * then `work` calls Gemini and returns its JSON reply plus the tokens it used.
   */
  async function withAiKey<T extends object>(
    c: AppContext,
    work: (apiKey: string, model: string) => Promise<{ result: T; tokens: number }>
  ): Promise<T & { usedToday: number; dailyLimit: number }> {
    const user = c.get('authUser');
    const row = await getAiKeyRow(c.env.DB, user.id);
    if (!row) throw new AiError('請先到「設定 → AI 記帳」輸入你的 Gemini 金鑰。', 400);
    const apiKey = await decryptApiKey(c.env, user.id, row.key_cipher, row.key_iv);
    const day = aiToday(c);
    const limit = aiDailyLimit(c.env);
    const used = await reserveAiRequest(c.env.DB, user.id, day, limit);
    const { result, tokens } = await work(apiKey, row.model || defaultGeminiModel(c.env));
    await addAiTokens(c.env.DB, user.id, day, tokens).catch(() => undefined);
    return { ...result, usedToday: used, dailyLimit: limit };
  }

  const requireAiAvailable = async (c: AppContext) => {
    if (!(await isAiAvailable(c.env))) throw new AiError('伺服器尚未設定 AI 加密金鑰（AI_KEY_ENCRYPTION_KEY）。', 503);
  };

  // One sentence → structured drafts (nothing is written here; the browser shows a preview first)
  app.post('/api/ai/quick-entry', requireAuth, async (c) => {
    try {
      await requireAiAvailable(c);
      // v2.16.0: a receipt photo (v2.73.0: or a recording) can be attached, so cap the body instead of reading it whole
      const parsed = await readJsonBodyLimited(c, 3 * 1024 * 1024, '照片或錄音太大了，請重新拍一張或錄短一點。');
      if (!parsed.ok) return parsed.response;
      const req = sanitizeQuickEntryRequest(parsed.body);
      return c.json(
        await withAiKey(c, async (apiKey, model) => {
          const r = await geminiQuickEntry(apiKey, model, req);
          return { result: { entries: r.entries, ...(r.heard ? { heard: r.heard } : {}) }, tokens: r.tokens };
        })
      );
    } catch (err) {
      return aiRouteError(c, err, 'AI 記帳失敗');
    }
  });

  // v2.18.0 問問帳本: a question → query conditions only (the browser adds up its own entries; no ledger data is sent)
  app.post('/api/ai/ledger-query', requireAuth, async (c) => {
    try {
      await requireAiAvailable(c);
      const parsed = await readJsonBodyLimited(c, 64 * 1024, '內容太長了。');
      if (!parsed.ok) return parsed.response;
      const req = sanitizeLedgerQuestion(parsed.body);
      return c.json(
        await withAiKey(c, async (apiKey, model) => {
          const r = await geminiGenerateJson(apiKey, model, {
            system: buildLedgerQuerySystemPrompt(req.context),
            parts: [{ text: req.question }],
            schema: GEMINI_LEDGER_QUERY_SCHEMA,
          });
          return { result: { query: parseLedgerQuery(r.text) }, tokens: r.tokens };
        })
      );
    } catch (err) {
      return aiRouteError(c, err, 'AI 查詢失敗');
    }
  });

  // v2.19.0 月度健檢: monthly statistics (computed in the browser) → 2–3 plain-language insights
  app.post('/api/ai/health-check', requireAuth, async (c) => {
    try {
      await requireAiAvailable(c);
      const parsed = await readJsonBodyLimited(c, 64 * 1024, '內容太長了。');
      if (!parsed.ok) return parsed.response;
      const stats = sanitizeHealthStats((parsed.body as { stats?: unknown } | null)?.stats);
      return c.json(
        await withAiKey(c, async (apiKey, model) => {
          const r = await geminiGenerateJson(apiKey, model, {
            label: 'health-check',
            system: buildHealthCheckSystemPrompt(),
            parts: [{ text: buildHealthCheckUserText(stats) }],
            schema: GEMINI_HEALTH_CHECK_SCHEMA,
          });
          return { result: { report: parseHealthReport(r.text) }, tokens: r.tokens };
        })
      );
    } catch (err) {
      return aiRouteError(c, err, 'AI 健檢失敗');
    }
  });

  // v2.23.0 小平安 AI 對話: budget %, streak and top categories (no amounts) → ten short lines in the chosen tone
  app.post('/api/ai/pet-talk', requireAuth, async (c) => {
    try {
      await requireAiAvailable(c);
      const parsed = await readJsonBodyLimited(c, 16 * 1024, '內容太長了。');
      if (!parsed.ok) return parsed.response;
      const req = sanitizePetTalkRequest(parsed.body);
      return c.json(
        await withAiKey(c, async (apiKey, model) => {
          const r = await geminiGenerateJson(apiKey, model, {
            system: buildPetTalkSystemPrompt(req),
            parts: [{ text: buildPetTalkUserText(req.stats) }],
            schema: GEMINI_PET_TALK_SCHEMA,
            temperature: 0.9,
          });
          return { result: { lines: parsePetTalk(r.text) }, tokens: r.tokens };
        })
      );
    } catch (err) {
      return aiRouteError(c, err, '小平安想不到要說什麼');
    }
  });

  app.post('/api/ai/affordability', requireAuth, async (c) => {
    try {
      await requireAiAvailable(c);
      const parsed = await readJsonBodyLimited(c, 8 * 1024, '內容太長了。');
      if (!parsed.ok) return parsed.response;
      const req = sanitizeAffordabilityAdviceRequest(parsed.body);
      return c.json(await withAiKey(c, async (apiKey, model) => {
        const reply = await geminiGenerateJson(apiKey, model, {
          system: affordabilityPrompt(req),
          parts: [{ text: JSON.stringify({ category: req.category, scenarios: req.scenarios }) }],
          schema: GEMINI_AFFORDABILITY_SCHEMA,
        });
        return { result: parseAffordabilityAdvice(JSON.parse(reply.text)), tokens: reply.tokens };
      }));
    } catch (err) {
      return aiRouteError(c, err, '買前短評暫時無法取得');
    }
  });

  // v2.21.0 水電分攤: a photo of a meter or a bill → the reading or amount (the browser asks which field to fill)
  app.post('/api/ai/meter-read', requireAuth, async (c) => {
    try {
      await requireAiAvailable(c);
      const parsed = await readJsonBodyLimited(c, 3 * 1024 * 1024, '照片太大了，請重新拍一張或裁切後再試。');
      if (!parsed.ok) return parsed.response;
      const req = sanitizeMeterReadRequest(parsed.body);
      return c.json(
        await withAiKey(c, async (apiKey, model) => {
          const r = await geminiGenerateJson(apiKey, model, {
            system: buildMeterReadSystemPrompt(),
            parts: [
              { inlineData: { mimeType: req.image.mimeType, data: req.image.data } },
              { text: req.hint ? `補充：${req.hint}` : '請讀出這張圖片。' },
            ],
            schema: GEMINI_METER_READ_SCHEMA,
            timeoutMs: 45_000,
          });
          return { result: { reading: parseMeterRead(r.text) }, tokens: r.tokens };
        })
      );
    } catch (err) {
      return aiRouteError(c, err, 'AI 讀取失敗');
    }
  });

  app.post('/api/ai/stock-tx', requireAuth, async (c) => {
    try {
      await requireAiAvailable(c);
      const parsed = await readJsonBodyLimited(c, 3 * 1024 * 1024, '截圖太大了，請裁切後再試。');
      if (!parsed.ok) return parsed.response;
      const image = sanitizeStockScreenshotRequest(parsed.body);
      return c.json(await withAiKey(c, async (apiKey, model) => {
        const reply = await geminiGenerateJson(apiKey, model, {
          system: STOCK_SCREENSHOT_PROMPT,
          parts: [{ inlineData: image }, { text: '請讀取這張券商截圖裡的交易與配息。' }],
          schema: GEMINI_STOCK_TX_SCHEMA,
          timeoutMs: 45_000,
        });
        return { result: { transactions: parseStockScreenshot(reply.text) }, tokens: reply.tokens };
      }));
    } catch (err) {
      return aiRouteError(c, err, '券商截圖讀取失敗');
    }
  });

  // v2.70.0 (Pkg AC1) AI 補分類: Gemini Decision picks from the user's own categories when no rule matched.
  // Separate model (AI_DECISION_MODEL) and its own daily count (ai_usage day "YYYY-MM-DD#decide"), so it never uses up
  // the quota of the other AI features. Only item / store names and category names are sent.
  app.post('/api/ai/categorize', requireAuth, async (c) => {
    try {
      await requireAiAvailable(c);
      const parsed = await readJsonBodyLimited(c, 64 * 1024, '內容太長了。');
      if (!parsed.ok) return parsed.response;
      const req = sanitizeCategorizeRequest(parsed.body);
      const options = buildCategorizeOptions(req);
      const user = c.get('authUser');
      const row = await getAiKeyRow(c.env.DB, user.id);
      if (!row) throw new AiError('請先到「設定 → AI 記帳」輸入你的 Gemini 金鑰。', 400);
      const apiKey = await decryptApiKey(c.env, user.id, row.key_cipher, row.key_iv);
      const day = decisionUsageDay(aiToday(c));
      const limit = aiDecisionDailyLimit(c.env);
      const used = await reserveAiRequest(c.env.DB, user.id, day, limit);
      const r = await geminiDecide(apiKey, defaultDecisionModel(c.env), {
        label: 'categorize',
        input: CATEGORIZE_SHARED_INPUT,
        questions: buildCategorizeQuestions(req, options),
      });
      await addAiTokens(c.env.DB, user.id, day, r.tokens).catch(() => undefined);
      return c.json({ picks: extractRawPicks(req, options, r.answers), decisionUsedToday: used, decisionDailyLimit: limit });
    } catch (err) {
      return aiRouteError(c, err, 'AI 分類失敗');
    }
  });

  // v2.49.0: Web Share Target fallback when the Service Worker is not active yet.
  // Never read the request body, store anything, or query D1 — simply redirect back to the app.
  app.post('/share-target', (c) => {
    const target = new URL('/?action=shared-image&error=offline-sw', c.req.url).href;
    return c.redirect(target, 303);
  });

  // Fallback to static PWA assets when running on Cloudflare Workers
  app.all('*', async (c) => {
    if (c.env.ASSETS) {
      return c.env.ASSETS.fetch(c.req.raw);
    }
    return c.text('Not Found', 404);
  });

  return app;
}

const app = createApp();

export default {
  fetch: app.fetch,
  async scheduled(controller: ScheduledController, env: WorkerEnv): Promise<void> {
    const now = new Date(controller.scheduledTime || Date.now());
    // v2.13.0: the hourly push run is its own cron, never mixed with the automation below
    // (runScheduledAutomation treats any cron it does not know as the 23:00 daily run)
    if (controller.cron === PUSH_CRON) {
      const keys = readVapidKeys(env);
      if (!keys) return;
      try {
        const summary = await runPushNotifications(env.DB, keys, now, {
          timeZone: env.APP_TIMEZONE,
          d1QueryBudget: parsePositiveInt(env.D1_QUERY_BUDGET) ?? D1_QUERIES_PER_INVOCATION_FREE,
          subrequestBudget: parsePositiveInt(env.SUBREQUEST_BUDGET) ?? 50,
        });
        console.log('[cron push]', JSON.stringify(summary));
      } catch (err) {
        console.error('[cron push] failed:', err);
      }
      return;
    }
    // H6 (v1.8.13): ordering, isolation, catch-up and per-invocation budgets live in runScheduledAutomation
    const summary = await runScheduledAutomation(env.DB, controller.cron, now, {
      fetchImpl: fetch,
      timeZone: env.APP_TIMEZONE,
      d1QueryBudget: parsePositiveInt(env.D1_QUERY_BUDGET) ?? D1_QUERIES_PER_INVOCATION_FREE,
      subrequestBudget: parsePositiveInt(env.SUBREQUEST_BUDGET) ?? 50,
      twseMisProxy: resolveTwseMisProxy(env),
    });
    console.log('[cron]', controller.cron, JSON.stringify(summary));
  },
};
