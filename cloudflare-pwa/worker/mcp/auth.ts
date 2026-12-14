/**
 * Pkg N (docs/SDD_mcp_server.md §4): personal access tokens for the read-only MCP service.
 * The plaintext token exists only in the response that creates it; D1 stores its SHA-256.
 */
import { constantTimeEqual, getUserById, hashSecretPbkdf2, sha256Hex } from '../auth';
import type { UserRow, WorkerEnv } from '../types';
import { isMissingMcpTable } from './revocation';

export const MCP_SCOPES = ['summary:read', 'forecast:read', 'transactions:read', 'portfolio:read'] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

export const MCP_TOKEN_TTL_DAYS = [30, 90, 365] as const;
const DEFAULT_TTL_DAYS = 90;
export const MCP_MAX_ACTIVE_TOKENS = 5;
const MAX_NAME_LENGTH = 40;
const DAY_MS = 24 * 60 * 60 * 1000;

const TOKEN_PREFIX = 'pfm_';
/** 32 bytes as unpadded base64url = 43 characters */
const TOKEN_RE = /^pfm_[A-Za-z0-9_-]{43}$/;

/** Errors with a message and code written for the user. */
export class McpTokenError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: 400 | 403 | 409
  ) {
    super(message);
    this.name = 'McpTokenError';
  }
}

/** §4.8: only the exact value `true` turns the feature on. */
export function isMcpEnabled(env: Pick<WorkerEnv, 'MCP_ENABLED'>): boolean {
  return env.MCP_ENABLED === 'true';
}

function generateToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const base64 = btoa(String.fromCharCode(...bytes));
  return TOKEN_PREFIX + base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Scopes this version does not know are dropped, never granted. */
function parseScopes(raw: string): McpScope[] {
  const stored = raw.split(' ');
  return MCP_SCOPES.filter((s) => stored.includes(s));
}

/* ==================== Verification ==================== */

export interface VerifiedMcpToken {
  tokenId: string;
  userId: string;
  scopes: McpScope[];
  lastUsedAt: string | null;
  /** D1 rows the MCP tools have read today (UTC), by this user and by everyone */
  usage: { user: number; total: number };
}

/** D1 resets its allowance at 00:00 UTC, so usage is counted per UTC day. */
const utcDay = () => new Date().toISOString().slice(0, 10);

/**
 * Checks the value of an `Authorization` header (§4.5 steps 1–2, one query). Returns null for every invalid token
 * without saying why. Must read the primary database and must not be cached, so that a revocation takes effect as
 * soon as it is committed. Throws if the migration has not been applied.
 */
export async function verifyMcpToken(
  db: D1Database,
  authorization: string | null | undefined
): Promise<VerifiedMcpToken | null> {
  const token = /^Bearer +(\S+) *$/i.exec(authorization || '')?.[1] ?? '';
  if (!TOKEN_RE.test(token)) return null;

  const row = await db
    .prepare(
      `SELECT t.id, t.user_id, t.scopes, t.credential_salt, t.expires_at, t.last_used_at, t.revoked_at,
              u.is_active, u.password_salt, mine.rows_read AS user_rows,
              (SELECT SUM(rows_read) FROM mcp_usage WHERE day = ?2) AS total_rows
       FROM mcp_tokens t JOIN users u ON u.id = t.user_id
       LEFT JOIN mcp_usage mine ON mine.day = ?2 AND mine.user_id = t.user_id
       WHERE t.token_hash = ?1`
    )
    .bind(await sha256Hex(token), utcDay())
    .first<{
      id: string;
      user_id: string;
      scopes: string;
      credential_salt: string;
      expires_at: string;
      last_used_at: string | null;
      revoked_at: string | null;
      is_active: number;
      password_salt: string;
      user_rows: number | null;
      total_rows: number | null;
    }>();
  if (!row) return null;
  if (row.revoked_at !== null || row.expires_at <= new Date().toISOString() || row.is_active !== 1) return null;
  // Second line of defence: every password change replaces the salt, so a token dies even if the change was made by
  // an older Worker that does not know this table
  if (row.credential_salt !== row.password_salt) return null;

  return {
    tokenId: row.id,
    userId: row.user_id,
    scopes: parseScopes(row.scopes),
    lastUsedAt: row.last_used_at,
    usage: { user: Number(row.user_rows ?? 0), total: Number(row.total_rows ?? 0) },
  };
}

/* ==================== Usage (§4.5) ==================== */

/**
 * D1's free plan allows 5 million rows per day for the whole account. When they are used up the app itself cannot
 * read its data, so the MCP tools stop well before that.
 */
export const MCP_DAILY_ROWS_TOTAL = 2_000_000;
export const MCP_DAILY_ROWS_PER_USER = 1_000_000;

export function isOverDailyUsage(usage: VerifiedMcpToken['usage']): boolean {
  return usage.user >= MCP_DAILY_ROWS_PER_USER || usage.total >= MCP_DAILY_ROWS_TOTAL;
}

export async function recordMcpUsage(db: D1Database, userId: string, rowsRead: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO mcp_usage (day, user_id, rows_read, calls) VALUES (?, ?, ?, 1)
       ON CONFLICT (day, user_id) DO UPDATE SET rows_read = rows_read + excluded.rows_read, calls = calls + 1`
    )
    .bind(utcDay(), userId, Math.max(0, Math.round(rowsRead)))
    .run();
}

const LAST_USED_INTERVAL_MS = 60 * 60 * 1000;

/** At most one write per hour and token. */
export async function touchMcpToken(db: D1Database, token: VerifiedMcpToken): Promise<void> {
  const now = new Date();
  if (token.lastUsedAt !== null && now.getTime() - Date.parse(token.lastUsedAt) < LAST_USED_INTERVAL_MS) return;
  await db.prepare('UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?').bind(now.toISOString(), token.tokenId).run();
}

/* ==================== Management ==================== */

export interface McpTokenSummary {
  id: string;
  name: string;
  hint: string;
  scopes: McpScope[];
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  status: 'active' | 'expired' | 'revoked';
}

export interface McpTokenRequest {
  name: string;
  scopes: McpScope[];
  expiresInDays: number;
}

/** Validates everything except the password, so a malformed request never costs an attempt or a PBKDF2 run. */
export function parseMcpTokenRequest(body: Record<string, unknown>): McpTokenRequest {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > MAX_NAME_LENGTH) {
    throw new McpTokenError(`請輸入名稱（最多 ${MAX_NAME_LENGTH} 個字）。`, 'INVALID_NAME', 400);
  }
  const requested: unknown[] = Array.isArray(body.scopes) ? body.scopes : [];
  if (requested.length === 0 || requested.some((s) => !(MCP_SCOPES as readonly unknown[]).includes(s))) {
    throw new McpTokenError('請至少選擇一項有效的權限。', 'INVALID_SCOPES', 400);
  }
  const expiresInDays = body.expiresInDays ?? DEFAULT_TTL_DAYS;
  if (!(MCP_TOKEN_TTL_DAYS as readonly unknown[]).includes(expiresInDays)) {
    throw new McpTokenError(`有效期只能是 ${MCP_TOKEN_TTL_DAYS.join('、')} 天。`, 'INVALID_EXPIRY', 400);
  }
  return {
    name,
    scopes: MCP_SCOPES.filter((s) => requested.includes(s)),
    expiresInDays: expiresInDays as number,
  };
}

/** Compares like changeUserPassword(); verifyUserPassword() would also update last_login_at. */
export async function isCurrentPassword(user: UserRow, password: string): Promise<boolean> {
  return constantTimeEqual(await hashSecretPbkdf2(password, user.password_salt), user.password_hash);
}

/**
 * §4.6: creates a token with a single INSERT … SELECT that re-checks the account, because the password may be
 * changed or the account disabled while the password is being verified.
 *
 * @param user the row whose password was just verified; its password_hash identifies that credential
 */
export async function createMcpToken(
  db: D1Database,
  user: UserRow,
  request: McpTokenRequest
): Promise<{ token: string; summary: McpTokenSummary }> {
  const token = generateToken();
  const tokenHash = await sha256Hex(token);
  const id = crypto.randomUUID();
  const hint = token.slice(-4);
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + request.expiresInDays * DAY_MS).toISOString();

  const [inserted] = await db.batch<{ id: string }>([
    // Tokens whose salt no longer matches can never be used again, so they do not count towards the limit
    db
      .prepare(
        `INSERT INTO mcp_tokens
           (id, user_id, token_hash, token_hint, name, scopes, credential_salt, created_at, expires_at)
         SELECT ?, u.id, ?, ?, ?, ?, u.password_salt, ?, ?
         FROM users u
         WHERE u.id = ? AND u.is_active = 1 AND u.password_hash = ?
           AND (SELECT COUNT(*) FROM mcp_tokens t
                WHERE t.user_id = u.id AND t.revoked_at IS NULL AND t.expires_at > ?
                  AND t.credential_salt = u.password_salt) < ?
         RETURNING id`
      )
      .bind(
        id, tokenHash, hint, request.name, request.scopes.join(' '), nowIso, expiresAt,
        user.id, user.password_hash, nowIso, MCP_MAX_ACTIVE_TOKENS
      ),
    db
      .prepare(
        `INSERT INTO auth_security_events (id, user_id, kind, actor_user_id, created_at)
         SELECT ?, t.user_id, 'mcp_token_created', t.user_id, t.created_at FROM mcp_tokens t WHERE t.id = ?`
      )
      .bind(crypto.randomUUID(), id),
  ]);

  if (!inserted?.results?.length) {
    const current = await getUserById(db, user.id);
    if (!current || current.is_active !== 1) {
      throw new McpTokenError('帳號已停用，無法建立權杖。', 'ACCOUNT_DISABLED', 403);
    }
    if (current.password_hash !== user.password_hash) {
      throw new McpTokenError('主密碼已變更，請重新登入後再試。', 'PASSWORD_CHANGED', 409);
    }
    throw new McpTokenError(
      `最多只能有 ${MCP_MAX_ACTIVE_TOKENS} 個有效權杖，請先撤銷不用的。`,
      'TOKEN_LIMIT_REACHED',
      409
    );
  }

  return {
    token,
    summary: {
      id,
      name: request.name,
      hint,
      scopes: request.scopes,
      createdAt: nowIso,
      expiresAt,
      lastUsedAt: null,
      status: 'active',
    },
  };
}

export async function listMcpTokens(db: D1Database, userId: string): Promise<McpTokenSummary[]> {
  const nowIso = new Date().toISOString();
  // Unrevoked tokens first, so LIMIT can only cut off revoked ones (cleanup removes those after 30 days)
  const rows = await db
    .prepare(
      `SELECT t.id, t.name, t.token_hint, t.scopes, t.created_at, t.expires_at, t.last_used_at,
              (t.revoked_at IS NOT NULL OR t.credential_salt <> u.password_salt) AS revoked
       FROM mcp_tokens t JOIN users u ON u.id = t.user_id
       WHERE t.user_id = ?
       ORDER BY revoked, t.created_at DESC, t.id
       LIMIT 50`
    )
    .bind(userId)
    .all<{
      id: string;
      name: string;
      token_hint: string;
      scopes: string;
      created_at: string;
      expires_at: string;
      last_used_at: string | null;
      revoked: number;
    }>();
  return rows.results.map((r) => ({
    id: r.id,
    name: r.name,
    hint: r.token_hint,
    scopes: parseScopes(r.scopes),
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    lastUsedAt: r.last_used_at,
    status: r.revoked ? 'revoked' : r.expires_at <= nowIso ? 'expired' : 'active',
  }));
}

/** Revokes one of the user's own tokens. Revoking it again keeps the original time and still returns true. */
export async function revokeMcpToken(db: D1Database, userId: string, tokenId: string): Promise<boolean> {
  const row = await db
    .prepare('UPDATE mcp_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ? AND user_id = ? RETURNING id')
    .bind(new Date().toISOString(), tokenId, userId)
    .first<{ id: string }>();
  return row !== null;
}

/* ==================== Daily cleanup ==================== */

/**
 * Deletes tokens that expired or were revoked over 30 days ago, and usage rows older than 7 days. One D1 query.
 * Separate from cleanupExpiredAuthData() so a missing table cannot roll back the other housekeeping.
 */
export async function cleanupMcpData(db: D1Database, now: Date): Promise<string | void> {
  const tokenCutoff = new Date(now.getTime() - 30 * DAY_MS).toISOString();
  const usageCutoff = new Date(now.getTime() - 7 * DAY_MS).toISOString().slice(0, 10);
  try {
    await db.batch([
      db.prepare('DELETE FROM mcp_tokens WHERE revoked_at <= ? OR expires_at <= ?').bind(tokenCutoff, tokenCutoff),
      db.prepare('DELETE FROM mcp_usage WHERE day < ?').bind(usageCutoff),
    ]);
  } catch (err) {
    if (isMissingMcpTable(err) || isMissingMcpTable(err, 'mcp_usage')) return 'skipped: not migrated';
    throw err;
  }
}
