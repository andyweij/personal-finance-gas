/**
 * v2.3.0: 流水帳編輯規則 —— 哪些紀錄能改、哪些欄位要鎖住。
 *
 * 活存餘額、信用卡未繳與預算都是從流水帳即時算出來的，所以一般紀錄改了金額或連動帳戶，其他數字會自動跟著對。
 * 但有些紀錄的金額是由別的資料決定的，改了會對不上：
 *   - 分期付款產生的每期：金額、幣別、類型、日期、刷卡帳戶由分期計畫決定。
 *   - 拆帳時記下的個人分攤額：金額由拆帳的應收款決定，要從拆帳那邊調整。
 * 自動入帳的紀錄可以改（只影響這一筆，不會被重新入帳，也不改固定收支設定）。
 */
import type { CashFlowLog, SplitReceivable } from './types';

export type CashFlowEditableField =
  | 'date'
  | 'type'
  | 'category'
  | 'itemName'
  | 'amount'
  | 'currency'
  | 'note'
  | 'linkedAccountId';

export interface CashFlowEditPolicy {
  /** 是否能編輯（唯讀帳本或已刪除時為 false） */
  editable: boolean;
  /** 不能改的欄位 */
  locked: CashFlowEditableField[];
  /** 給使用者看的說明（為什麼有欄位被鎖、或這筆的特殊情況） */
  notice: string | null;
}

const INSTALLMENT_LOCKED: CashFlowEditableField[] = ['date', 'type', 'amount', 'currency', 'linkedAccountId'];
const SPLIT_LOCKED: CashFlowEditableField[] = ['type', 'amount', 'currency', 'linkedAccountId'];

export function getCashFlowEditPolicy(
  log: CashFlowLog,
  opts: { readOnly?: boolean; splitReceivables?: SplitReceivable[] | null } = {}
): CashFlowEditPolicy {
  if (log.deletedAt) return { editable: false, locked: [], notice: '這筆紀錄已刪除。' };
  if (opts.readOnly) {
    return { editable: false, locked: [], notice: '這是僅檢視權限的共同帳本，無法修改紀錄。' };
  }
  if (log.installmentPlanId) {
    return {
      editable: true,
      locked: INSTALLMENT_LOCKED,
      notice: '這是分期付款自動產生的一期，金額與日期由分期計畫決定，只能修改分類、名稱與備註。',
    };
  }
  const isSplitSource = (opts.splitReceivables || []).some((s) => !s.deletedAt && s.sourceCashflowId === log.id);
  if (isSplitSource) {
    return {
      editable: true,
      locked: SPLIT_LOCKED,
      notice: '這筆是拆帳時記下的個人分攤額，金額要從「代墊與拆帳」調整，這裡只能修改日期、分類、名稱與備註。',
    };
  }
  if (log.source === '自動入帳') {
    return {
      editable: true,
      locked: [],
      notice: '這筆由固定收支自動入帳。修改只影響這一筆，不會改到固定收支的設定，也不會被重新入帳。',
    };
  }
  return { editable: true, locked: [], notice: null };
}
