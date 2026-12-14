/**
 * Pkg N (docs/SDD_mcp_server.md §5.3): entry search in SQL, following the rules of searchCashFlowLogs().
 */
import { CASHFLOW_TYPES } from '../../shared/constants';
import { roundTo } from '../../shared/format';
import { searchCashFlowLogs, tokenizeSearchQuery } from '../../shared/ledgerSearch';
import type { CashFlowLog, Ledger } from '../../shared/types';
import { mapCashFlowRow } from '../sync';
import { commonStatements, McpToolError, readBatch, readCommon, type McpCommonData, type McpToolContext } from './data';
import { compareKeys, type SortKey } from './paging';

export const MAX_SEARCH_TOKENS = 10;

export interface McpSearchFilter {
  tokens: string[];
  from: string;
  to: string;
  types: string[];
  category: string;
  minAmount: number | null;
  maxAmount: number | null;
  ledgerId: string | null;
  includeNotes: boolean;
}

export interface McpSearchData extends McpCommonData {
  /** Newest first, starting after the cursor; at most `limit + 1` */
  rows: CashFlowLog[];
  totalCount: number;
  totalIncome: number;
  totalExpense: number;
  totalInvestment: number;
  accountNames: Map<string, string>;
}

export function parseSearchTokens(query: string | undefined): string[] {
  const tokens = tokenizeSearchQuery(query ?? '');
  if (tokens.length > MAX_SEARCH_TOKENS) throw new McpToolError(`關鍵字最多 ${MAX_SEARCH_TOKENS} 個詞。`);
  return tokens;
}

/** SQLite's lower() only knows A–Z, so É or full-width letters must be compared in JavaScript. */
function needsJsMatching(tokens: string[]): boolean {
  return tokens.some((t) => [...t].some((ch) => ch > '\x7f' && (ch.toUpperCase() !== ch || ch.toLowerCase() !== ch)));
}

export const searchSortKey = (l: CashFlowLog): SortKey => [l.date, l.createdAt, l.id];

/** Accounts whose name the app shows next to an entry */
const ACCOUNTS = 'FROM asset_items WHERE user_id = ?1 AND deleted_at IS NULL AND (is_linked_savings = 1 OR is_credit_card = 1)';
const INCOME = `'${CASHFLOW_TYPES.FIXED_INCOME}', '${CASHFLOW_TYPES.OTHER_INCOME}'`;
const INVESTMENT = `'${CASHFLOW_TYPES.INVESTMENT}'`;

export async function searchEntries(
  ctx: McpToolContext,
  filter: McpSearchFilter,
  after: SortKey | null,
  limit: number
): Promise<McpSearchData> {
  const inJs = needsJsMatching(filter.tokens);

  const params: unknown[] = [ctx.userId];
  const param = (value: unknown) => `?${params.push(value)}`;
  // year_month is always derived from date; naming it lets SQLite use idx_cashflow_user_ym
  const conditions = [
    'user_id = ?1',
    'deleted_at IS NULL',
    `year_month >= ${param(filter.from.slice(0, 7))}`,
    `year_month <= ${param(filter.to.slice(0, 7))}`,
    `date >= ${param(filter.from)}`,
    `date <= ${param(filter.to)}`,
  ];
  if (filter.types.length) conditions.push(`type IN (${filter.types.map(param).join(', ')})`);
  if (filter.category) conditions.push(`category = ${param(filter.category)}`);
  if (filter.minAmount !== null) conditions.push(`twd_amount >= ${param(filter.minAmount)}`);
  if (filter.maxAmount !== null) conditions.push(`twd_amount <= ${param(filter.maxAmount)}`);
  if (filter.ledgerId !== null) conditions.push(`ledger_id = ${param(filter.ledgerId)}`);
  if (!inJs) {
    // instr() instead of LIKE: % and _ are ordinary characters here
    for (const token of filter.tokens) {
      const t = param(token);
      const columns = ['item_name', 'category', 'type', 'date', ...(filter.includeNotes ? ['note'] : [])];
      const matches = columns.map((col) => `instr(lower(${col}), ${t}) > 0`);
      matches.push(`linked_account_id IN (SELECT id ${ACCOUNTS} AND instr(lower(item_name), ${t}) > 0)`);
      if (filter.ledgerId === null) {
        matches.push(
          `ledger_id IN (SELECT id FROM ledgers WHERE user_id = ?1 AND deleted_at IS NULL AND instr(lower(name), ${t}) > 0)`
        );
      }
      conditions.push(`(${matches.join(' OR ')})`);
    }
  }
  const where = conditions.join(' AND ');
  const baseParams = [...params];
  const cols =
    'id, date, year_month, type, category, item_name, amount, currency, fx_rate, twd_amount, linked_account_id, ' +
    `ledger_id, created_at${filter.includeNotes ? ', note' : ''}`;

  const shared = {
    ...commonStatements(ctx),
    accounts: ctx.db.prepare(`SELECT id, item_name ${ACCOUNTS}`).bind(ctx.userId),
  };
  const namesOf = (rows: Array<Record<string, unknown>>) =>
    new Map(rows.map((r) => [String(r.id), String(r.item_name)] as [string, string]));

  if (inJs) {
    const rows = await readBatch(ctx, {
      ...shared,
      entries: ctx.db.prepare(`SELECT ${cols} FROM cashflow_logs WHERE ${where}`).bind(...baseParams),
    });
    const accountNames = namesOf(rows.accounts);
    const common = readCommon(rows);
    const { items, summary } = matchInJs(rows.entries.map(mapCashFlowRow), filter, common.ledgers, accountNames);
    const sorted = items.sort((a, b) => compareKeys(searchSortKey(b), searchSortKey(a)));
    return {
      ...common,
      accountNames,
      rows: (after ? sorted.filter((l) => compareKeys(searchSortKey(l), after) < 0) : sorted).slice(0, limit + 1),
      totalCount: summary.count,
      totalIncome: summary.totalIncome,
      totalExpense: summary.totalExpense,
      totalInvestment: summary.totalInvestment,
    };
  }

  const cursorSql = after ? ` AND (date, created_at, id) < (${after.map(param).join(', ')})` : '';
  const rows = await readBatch(ctx, {
    ...shared,
    entries: ctx.db
      .prepare(
        `SELECT ${cols} FROM cashflow_logs WHERE ${where}${cursorSql}
         ORDER BY date DESC, created_at DESC, id DESC LIMIT ${param(limit + 1)}`
      )
      .bind(...params),
    totals: ctx.db
      .prepare(
        `SELECT COUNT(*) AS n,
           SUM(CASE WHEN type IN (${INCOME}) THEN twd_amount END) AS income,
           SUM(CASE WHEN type NOT IN (${INCOME}, ${INVESTMENT}) THEN twd_amount END) AS expense,
           SUM(CASE WHEN type = ${INVESTMENT} THEN twd_amount END) AS investment
         FROM cashflow_logs WHERE ${where}`
      )
      .bind(...baseParams),
  });
  const totals = rows.totals[0] ?? {};
  const total = (key: string) => roundTo(Number(totals[key] ?? 0), 0);
  return {
    ...readCommon(rows),
    accountNames: namesOf(rows.accounts),
    rows: rows.entries.map(mapCashFlowRow),
    totalCount: Number(totals.n ?? 0),
    totalIncome: total('income'),
    totalExpense: total('expense'),
    totalInvestment: total('investment'),
  };
}

/** The rows already satisfy every condition except the keywords. `note` was not selected unless it may be used. */
function matchInJs(entries: CashFlowLog[], filter: McpSearchFilter, ledgers: Ledger[], accountNameById: Map<string, string>) {
  return searchCashFlowLogs(
    entries,
    { query: filter.tokens.join(' '), datePreset: 'all', ledgerScope: 'all' },
    // Without ledgers their names are not searched, as in the app when only one ledger is shown
    filter.ledgerId === null ? ledgers : [],
    undefined,
    { accountNameById }
  );
}
