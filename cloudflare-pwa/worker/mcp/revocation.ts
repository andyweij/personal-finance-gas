/**
 * Pkg N (SDD_mcp_server §4.6): revoking MCP tokens together with an account change.
 * Kept free of imports so worker/auth.ts can use it without a cycle (worker/mcp/auth.ts imports worker/auth.ts).
 */

/** True only for "this table does not exist" — D1 reports `D1_ERROR: no such table: mcp_tokens: SQLITE_ERROR`. */
export function isMissingMcpTable(err: unknown, table: 'mcp_tokens' | 'mcp_usage' = 'mcp_tokens'): boolean {
  return err instanceof Error && new RegExp(`no such table: (main\\.)?${table}(?![\\w.])`).test(err.message);
}

/**
 * Runs an account change and the token revocation as one db.batch() (one transaction), whether or not MCP_ENABLED
 * is set: tokens must not come back to life when the switch is turned on again.
 *
 * `build` receives the revocation statement(s) to place in the batch. Before the migration is applied the whole
 * batch fails with "no such table: mcp_tokens" and is rolled back; only then is it retried without the revocation
 * (no table means no tokens). Any other error is thrown as is.
 *
 * @param condition optional extra SQL condition for the revocation, with its parameters
 */
export async function batchRevokingMcpTokens<T = unknown>(
  db: D1Database,
  userId: string,
  nowIso: string,
  build: (revocation: D1PreparedStatement[]) => D1PreparedStatement[],
  condition?: { sql: string; params: unknown[] }
): Promise<D1Result<T>[]> {
  const revocation = db
    .prepare(
      `UPDATE mcp_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL${condition ? ` AND ${condition.sql}` : ''}`
    )
    .bind(nowIso, userId, ...(condition?.params ?? []));
  try {
    return await db.batch<T>(build([revocation]));
  } catch (err) {
    if (!isMissingMcpTable(err)) throw err;
    return db.batch<T>(build([]));
  }
}
