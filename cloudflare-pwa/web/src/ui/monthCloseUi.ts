/**
 * v2.60.0 (Pkg G §6): 月結對帳精靈（按需載入）。
 *
 * 6 個步驟，每一步都可以略過；進度存在記憶體，中途關閉會詢問是否保留（本機 kv，24 小時內有效）。
 * 1. 待確認項目　2. 活存帳戶對帳　3. 信用卡對帳　4. 手動資產更新　5. 本月回顧　6. 更新快照
 *
 * - 對帳差額只有在使用者點選「補記差額」或「直接校準」後才寫入（§6.3），預設不做任何事。
 * - 第 6 步：本次精靈產生的同步變更全部獲伺服器確認後才請求快照，並送出目標月份（expectedYearMonth）；
 *   失敗、待處理、衝突、拒絕時保留進度並顯示原因；伺服器回報月份不符時轉為上月模式，不會寫入錯月。
 * - 隱私遮罩開啟時金額一律遮蔽，只顯示筆數與百分比（IT-1）。
 */
import './monthCloseUi.css';
import {
  aggregatePeriodMetrics,
  computeLoanAmortizationSummary,
  computeSavingsAccountSummary,
  filterCashFlowsByLedgerScope,
  getEffectiveLedgerId,
  isAssetIncludedInNetWorth,
} from '../../../shared/calculations';
import { computeCreditCardSummary, isCreditCardAsset } from '../../../shared/creditCard';
import { getCurrencyDecimals, resolveFxRate } from '../../../shared/currency';
import { previousYearMonth, todayInTimeZone, ymdInTimeZone } from '../../../shared/dates';
import { detectInsights } from '../../../shared/insights';
import {
  MONTH_CLOSE_STEPS,
  monthCloseMode,
  monthCloseMonthLabel,
  monthCloseTargetMonth,
  mutationRecordKey,
  normalizeMonthCloseState,
  type MonthCloseProgress,
  type MonthCloseRecord,
} from '../../../shared/monthClose';
import {
  countMonthClosePending,
  evaluateSnapshotReadiness,
  isMonthCloseProgressFresh,
  listOtherCategoryLogs,
  listStaleManualAssets,
  monthCloseDiffEntry,
  previousMonthClose,
} from '../../../shared/monthCloseWizard';
import type { AssetItem } from '../../../shared/types';
import { openAiHealthCheck } from './aiHealthCard';
import { isAiQuickEntryReady } from './aiUi';
import { closeModal, fmtMoney, fmtPct, fmtRaw, openModal, showToast } from './helpers';
import { getActiveLedgers } from './ledgerUi';
import { createDefaultLedgerSearchState, type UiContext } from './state';
import { getCurrentUiVariant } from './uiVariant';

export const MONTH_CLOSE_STEP_NAMES: Record<number, string> = {
  1: '待確認項目',
  2: '活存帳戶對帳',
  3: '信用卡對帳',
  4: '手動資產更新',
  5: '本月回顧',
  6: '更新快照',
};
const STEP_SHORT: Record<number, string> = { 1: '待確認', 2: '活存', 3: '信用卡', 4: '資產', 5: '回顧', 6: '快照' };

/** 對帳列的暫存狀態（記憶體） */
interface RowState {
  actual?: number;
  done?: 'match' | 'diff' | 'calibrated';
}

interface Wizard {
  ym: string;
  mode: 'current' | 'previous';
  step: number;
  skipped: Set<number>;
  reconciled: Set<string>;
  diffTwd: number;
  updatedAssets: Set<string>;
  mutationIds: string[];
  recordKeys: Set<string>;
  rows: Map<string, RowState>;
  /** 第 4 步開始時的清單（更新後就不再「過期」，但仍要留在畫面上） */
  staleIds: string[] | null;
  snapshot: { state: 'idle' | 'working' | 'blocked' | 'error' | 'done' | 'mismatch'; message: string };
  completed: boolean;
}

/** Worker 型別的 Element.append 與 DOM 衝突，一律用 appendChild */
function put(parent: Node, ...nodes: Array<Node | string | null | false | undefined>): void {
  for (const n of nodes) {
    if (n === null || n === undefined || n === false) continue;
    parent.appendChild(typeof n === 'string' ? document.createTextNode(n) : n);
  }
}

function div(className: string, text?: string, id?: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = className;
  if (text !== undefined) d.textContent = text;
  if (id) d.id = id;
  return d;
}

function btn(text: string, className: string, onClick: () => void, attrs: Record<string, string> = {}): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `btn btn-sm ${className}`;
  b.textContent = text;
  for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, v);
  b.addEventListener('click', onClick);
  return b;
}

function numberInput(placeholder: string, value?: number): HTMLInputElement {
  const inp = document.createElement('input');
  inp.type = 'number';
  inp.step = 'any';
  inp.inputMode = 'decimal';
  inp.className = 'tnum';
  inp.placeholder = placeholder;
  if (value !== undefined && Number.isFinite(value)) inp.value = String(value);
  return inp;
}

function lastDayOf(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
}

function newWizard(ym: string, mode: 'current' | 'previous'): Wizard {
  return {
    ym,
    mode,
    step: 1,
    skipped: new Set(),
    reconciled: new Set(),
    diffTwd: 0,
    updatedAssets: new Set(),
    mutationIds: [],
    recordKeys: new Set(),
    rows: new Map(),
    staleIds: null,
    snapshot: { state: 'idle', message: '' },
    completed: false,
  };
}

function fromProgress(p: MonthCloseProgress): Wizard {
  const w = newWizard(p.ym, p.mode);
  w.step = p.step;
  w.skipped = new Set(p.skippedSteps);
  w.reconciled = new Set(p.reconciledAccountIds);
  w.diffTwd = p.diffTwd;
  w.updatedAssets = new Set(p.updatedAssetIds);
  w.mutationIds = [...p.mutationIds];
  w.recordKeys = new Set(p.recordKeys);
  for (const id of p.reconciledAccountIds) w.rows.set(id, { done: 'calibrated' });
  return w;
}

function toProgress(w: Wizard): MonthCloseProgress {
  return {
    ym: w.ym,
    mode: w.mode,
    step: w.step,
    skippedSteps: [...w.skipped],
    reconciledAccountIds: [...w.reconciled],
    diffTwd: Math.round(w.diffTwd),
    updatedAssetIds: [...w.updatedAssets],
    mutationIds: w.mutationIds.slice(-500),
    recordKeys: [...w.recordKeys].slice(-500),
    savedAt: new Date().toISOString(),
  };
}

export async function openMonthCloseWizard(ctx: UiContext): Promise<void> {
  const today = todayInTimeZone();
  const target = monthCloseTargetMonth(today);
  const saved = await ctx.engine.getMonthCloseProgress().catch(() => null);
  const resume = saved && isMonthCloseProgressFresh(saved, Date.now()) ? saved : null;
  if (saved && !resume) await ctx.engine.clearMonthCloseProgress();

  const ym = resume?.ym || target;
  const body = openModal(ym ? `🧾 ${monthCloseMonthLabel(ym)}月結` : '🧾 月結對帳');
  const root = div('mc-modal', undefined, 'monthCloseModalContent');
  put(body, root);

  const closes = () => normalizeMonthCloseState(ctx.engine.getSnapshot().settings.monthClose).closes;

  if (!ym) {
    renderOffWindow(ctx, root);
    return;
  }
  if (!resume && closes()[ym]) {
    renderClosedSummary(ctx, root, ym, closes()[ym], () => {
      startWizard(ctx, root, newWizard(ym, monthCloseMode(ym, today)), false);
    });
    return;
  }
  startWizard(ctx, root, resume ? fromProgress(resume) : newWizard(ym, monthCloseMode(ym, today)), Boolean(resume));
}

function renderOffWindow(ctx: UiContext, root: HTMLElement): void {
  const state = normalizeMonthCloseState(ctx.engine.getSnapshot().settings.monthClose);
  const latest = previousMonthClose(state, '9999-12');
  put(
    root,
    div('mc-box', '月結對帳精靈開放時間是每月 25 日到次月 5 日：25 日起對帳本月，月初 1～5 日補做上個月。', 'monthCloseOffWindow'),
    latest ? summaryBlock(ctx, latest.ym, latest.record) : div('mc-note', '還沒有月結紀錄。')
  );
}

function summaryBlock(ctx: UiContext, ym: string, rec: MonthCloseRecord): HTMLElement {
  const box = div('mc-box mc-summary', undefined, 'monthCloseSummary');
  const closedYmd = ymdInTimeZone(rec.closedAt);
  put(
    box,
    div('mc-title', `✅ ${monthCloseMonthLabel(ym)}已月結（${closedYmd.slice(5).replace('-', '/')}）`),
    div('', `校準帳戶：${rec.reconciledAccounts} 個`),
    div('tnum', `差額合計：${fmtMoney(rec.diffTwd, ctx.state.masked)}`),
    div('', `更新資產：${rec.updatedAssets} 項`),
    div(
      '',
      `略過的步驟：${rec.skippedSteps.length ? rec.skippedSteps.map((s) => MONTH_CLOSE_STEP_NAMES[s]).join('、') : '無'}`
    ),
    rec.skippedSteps.includes(6) ? div('mc-note', '這次月結略過了快照更新，本月淨資產快照會在月底自動凍結。') : null
  );
  return box;
}

function renderClosedSummary(ctx: UiContext, root: HTMLElement, ym: string, rec: MonthCloseRecord, redo: () => void): void {
  root.innerHTML = '';
  put(
    root,
    summaryBlock(ctx, ym, rec),
    btn('重新月結（覆蓋這個月的紀錄）', 'btn-outline', redo, { id: 'monthCloseRedoBtn' })
  );
}

function startWizard(ctx: UiContext, root: HTMLElement, w: Wizard, resumed: boolean): void {
  const engine = ctx.engine;
  const backdrop = document.getElementById('modalBackdrop');
  const modalBody = document.getElementById('modalBody');
  /** 為了跳到其他畫面而關閉時不詢問，直接保留進度 */
  let leavingSilently = false;
  let finished = false;

  const persist = async () => {
    if (w.completed) return;
    await engine.saveMonthCloseProgress(toProgress(w)).catch(() => undefined);
  };

  const onClosed = () => {
    if (finished) return;
    finished = true;
    observer.disconnect();
    if (w.completed || ctx.engine !== engine) return;
    if (leavingSilently || window.confirm('要保留這次月結的進度嗎？（24 小時內有效，下次打開會從這一步接著做）')) {
      void persist();
    } else {
      void engine.clearMonthCloseProgress();
    }
  };
  const observer = new MutationObserver(() => {
    if (!backdrop?.classList.contains('open') || !root.isConnected) onClosed();
  });
  if (backdrop) observer.observe(backdrop, { attributes: true, attributeFilter: ['class'] });
  if (modalBody) observer.observe(modalBody, { childList: true });

  const leaveTo = (go: () => void) => {
    leavingSilently = true;
    void persist().then(() => {
      closeModal();
      go();
    });
  };

  /** 執行寫入並記下本次精靈產生的同步變更 */
  const tracked = async <T>(fn: () => Promise<T>): Promise<T> => {
    const { result, mutationIds, recordKeys } = await engine.trackMutations(fn);
    w.mutationIds.push(...mutationIds);
    for (const k of recordKeys) w.recordKeys.add(k);
    ctx.scheduleSync();
    return result;
  };

  const masked = () => ctx.state.masked;
  const snap = () => engine.getSnapshot();
  const today = () => todayInTimeZone();

  const render = () => {
    root.innerHTML = '';
    if (w.completed) return;
    const stepper = div('mc-stepper');
    for (const s of MONTH_CLOSE_STEPS) {
      const dot = div(
        `mc-step-dot${s === w.step ? ' is-current' : ''}${w.skipped.has(s) ? ' is-skipped' : ''}`,
        `${s} ${STEP_SHORT[s]}`
      );
      put(stepper, dot);
    }
    put(root, stepper);
    if (resumed && w.step > 0) {
      put(root, div('mc-note', '已接續上次保留的進度。'));
      resumed = false;
    }
    const prev = previousMonthClose(normalizeMonthCloseState(snap().settings.monthClose), w.ym);
    if (w.step === 1 && prev) {
      put(
        root,
        div(
          'mc-note tnum',
          `上次月結：${monthCloseMonthLabel(prev.ym)}，差額合計 ${fmtMoney(prev.record.diffTwd, masked())}，校準 ${prev.record.reconciledAccounts} 個帳戶。`
        )
      );
    }
    const section = div('mc-step', undefined, `monthCloseStep${w.step}`);
    section.dataset.step = String(w.step);
    put(section, div('mc-title', `步驟 ${w.step}／6：${MONTH_CLOSE_STEP_NAMES[w.step]}`));
    put(root, section);
    switch (w.step) {
      case 1:
        renderPending(section);
        break;
      case 2:
        renderAccounts(section, 'savings');
        break;
      case 3:
        renderAccounts(section, 'credit_card');
        break;
      case 4:
        renderAssets(section);
        break;
      case 5:
        renderReview(section);
        break;
      default:
        renderSnapshot(section);
    }
    if (w.step < 6) {
      const nav = div('mc-nav');
      const back = btn('上一步', 'btn-outline', () => go(w.step - 1), { id: 'monthClosePrevBtn' });
      back.disabled = w.step === 1;
      put(
        nav,
        back,
        btn('略過', 'btn-outline', () => {
          w.skipped.add(w.step);
          go(w.step + 1);
        }, { id: 'monthCloseSkipBtn' }),
        btn('下一步', 'btn-primary', () => {
          w.skipped.delete(w.step);
          go(w.step + 1);
        }, { id: 'monthCloseNextBtn' })
      );
      put(root, nav);
    }
  };

  const go = (step: number) => {
    w.step = Math.min(6, Math.max(1, step));
    render();
    root.scrollIntoView?.({ block: 'start' });
  };

  /* ---------------- 第 1 步 ---------------- */
  const renderPending = (section: HTMLElement) => {
    const s = snap();
    const counts = countMonthClosePending({
      logs: s.cashflowLogs,
      ym: w.ym,
      conflictCount: engine.getConflicts().length,
      rejectionCount: engine.getRejections().length,
    });
    if (counts.total === 0) {
      put(section, div('mc-box is-ok', '✅ 沒有待確認的項目。'));
      return;
    }
    const list = div('mc-list');
    const row = (label: string, count: number, action: string, onClick: () => void) => {
      if (count === 0) return;
      const r = div('mc-row');
      const top = div('mc-row-top');
      put(top, div('mc-row-name', label), div('tnum', `${count} 筆`));
      put(r, top, btn(action, 'btn-tinted', onClick));
      put(list, r);
    };
    row(`${monthCloseMonthLabel(w.ym)}分類為「其他」的流水帳（可能需要重新分類）`, counts.otherCategory, '到流水帳查看', () => {
      const ids = listOtherCategoryLogs(s.cashflowLogs, w.ym).map((l) => l.id);
      leaveTo(() => {
        ctx.state.ledgerSearch = { ...createDefaultLedgerSearchState(), datePreset: 'all', ids, scopeMode: 'all' };
        ctx.state.ledgerPage = 1;
        ctx.navigateToTab('log');
        if (getCurrentUiVariant() === 'classic') {
          document.querySelector<HTMLButtonElement>('#logSubtabBar [data-log-sub="ledger"]')?.click();
        }
        ctx.renderAll();
      });
    });
    const openConflicts = () =>
      leaveTo(() => {
        void import('./conflictUi').then((ui) => {
          if (ctx.engine === engine) ui.openConflictsModal(ctx);
        });
      });
    row('同步衝突', counts.conflicts, '處理衝突', openConflicts);
    row('同步被拒的變更', counts.rejections, '查看原因', openConflicts);
    put(section, list);
  };

  /* ---------------- 第 2、3 步 ---------------- */
  const renderAccounts = (section: HTMLElement, kind: 'savings' | 'credit_card') => {
    const s = snap();
    const accounts = s.assetItems.filter((a) =>
      kind === 'savings'
        ? !a.deletedAt && !a.isWatchlist && a.isLinkedSavings && a.majorType === '資產' && !engine.isLedgerReadOnly(getEffectiveLedgerId(a))
        : isCreditCardAsset(a) && !engine.isLedgerReadOnly(getEffectiveLedgerId(a))
    );
    put(
      section,
      div(
        'mc-note',
        kind === 'savings'
          ? '輸入網銀的實際餘額後按「比對」。有差額時可以「補記差額」（建立一筆「月結對帳差額」流水帳）或「直接校準」（重設基準餘額，差額不留紀錄）；不按就不會改任何資料。'
          : '輸入信用卡的實際未繳金額後按「比對」。有差額時可以「補記差額」或「直接校準」；不按就不會改任何資料。'
      )
    );
    if (accounts.length === 0) {
      put(section, div('mc-box', kind === 'savings' ? '沒有可以對帳的活存帳戶。' : '沒有可以對帳的信用卡。'));
      return;
    }
    const list = div('mc-list');
    for (const acc of accounts) {
      const computed =
        kind === 'savings'
          ? computeSavingsAccountSummary(acc, s.cashflowLogs, s.savingsAdjustments || [], s.settings).currentBalanceNative
          : computeCreditCardSummary(acc, s.cashflowLogs, s.savingsAdjustments || [], s.installmentPlans || [], s.settings, today()).currentBalanceNative;
      put(list, accountRow(acc, kind, computed));
    }
    put(section, list);
  };

  const accountRow = (acc: AssetItem, kind: 'savings' | 'credit_card', computed: number): HTMLElement => {
    const st = w.rows.get(acc.id) || {};
    const r = div('mc-row');
    r.dataset.accountId = acc.id;
    const top = div('mc-row-top');
    put(
      top,
      div('mc-row-name', acc.itemName),
      div('mc-row-meta tnum', `${kind === 'savings' ? '推算餘額' : '推算未繳'} ${fmtRaw(computed, acc.currency, masked())}`)
    );
    put(r, top);
    if (st.done) {
      put(r, div('mc-done', st.done === 'match' ? '✅ 與實際一致' : st.done === 'diff' ? '✅ 已補記差額' : '✅ 已校準'));
      return r;
    }
    const inputs = div('mc-row-inputs');
    const inp = numberInput(kind === 'savings' ? `網銀實際餘額 (${acc.currency})` : `實際未繳 (${acc.currency})`, st.actual);
    inp.setAttribute('data-role', 'actual');
    put(
      inputs,
      inp,
      btn('比對', 'btn-tinted', () => {
        const v = parseFloat(inp.value);
        if (!Number.isFinite(v) || (kind === 'credit_card' && v < 0)) {
          showToast('請輸入有效的金額', 'error');
          return;
        }
        st.actual = v;
        w.rows.set(acc.id, st);
        if (!monthCloseDiffEntry({ kind, computed, actual: v, decimals: getCurrencyDecimals(acc.currency) })) {
          st.done = 'match';
          w.reconciled.add(acc.id);
        }
        render();
      }, { 'data-action': 'compare' })
    );
    put(r, inputs);
    if (st.actual === undefined) return r;
    const entry = monthCloseDiffEntry({ kind, computed, actual: st.actual, decimals: getCurrencyDecimals(acc.currency) });
    if (!entry) return r;
    const diffTwd = Math.abs(entry.diff) * resolveFxRate(acc.currency, snap().settings);
    const sign = entry.diff > 0 ? '+' : '−';
    put(
      r,
      div(
        'mc-row-meta tnum',
        `差額 ${masked() ? fmtRaw(Math.abs(entry.diff), acc.currency, true) : sign + fmtRaw(Math.abs(entry.diff), acc.currency, false)}（補記時記為「${entry.type}／${entry.category}」）`
      )
    );
    const actions = div('mc-row-actions');
    const done = (how: RowState['done'], message: string) => {
      st.done = how;
      w.rows.set(acc.id, st);
      w.reconciled.add(acc.id);
      w.diffTwd += diffTwd;
      showToast(message, 'success');
      render();
    };
    put(
      actions,
      btn('補記差額', 'btn-primary', async () => {
        try {
          await tracked(() =>
            engine.addCashFlow({
              date: today(),
              type: entry.type,
              category: entry.category,
              itemName: entry.itemName,
              amount: entry.amount,
              currency: acc.currency,
              linkedAccountId: acc.id,
              ledgerId: getEffectiveLedgerId(acc),
              note: `${monthCloseMonthLabel(w.ym)}月結`,
            })
          );
          done('diff', `已補記「${acc.itemName}」的對帳差額`);
        } catch (err) {
          showToast(err instanceof Error ? err.message : '補記失敗', 'error');
        }
      }, { 'data-action': 'record-diff' }),
      btn('直接校準', 'btn-outline', async () => {
        try {
          const actual = st.actual as number;
          await tracked(() =>
            kind === 'savings'
              ? engine.reconcileSavingsAccount(acc.id, actual, today())
              : engine.reconcileCreditCard(acc.id, actual, today())
          );
          done('calibrated', `已校準「${acc.itemName}」`);
        } catch (err) {
          showToast(err instanceof Error ? err.message : '校準失敗', 'error');
        }
      }, { 'data-action': 'calibrate' })
    );
    put(r, actions);
    return r;
  };

  /* ---------------- 第 4 步 ---------------- */
  const renderAssets = (section: HTMLElement) => {
    const s = snap();
    const ledgers = s.ledgers || [];
    if (!w.staleIds) {
      w.staleIds = listStaleManualAssets({
        assets: s.assetItems,
        todayYmd: today(),
        insurancePolicies: s.settings.insurancePolicies,
        include: (a) => isAssetIncludedInNetWorth(a, ledgers) && !engine.isLedgerReadOnly(getEffectiveLedgerId(a)),
      }).map((r) => r.asset.id);
    }
    const rowsById = new Map(
      listStaleManualAssets({ assets: s.assetItems, todayYmd: today(), insurancePolicies: s.settings.insurancePolicies, staleDays: -1 }).map((r) => [r.asset.id, r])
    );
    put(section, div('mc-note', '超過 25 天沒有更新的手動資產與負債。數值沒變也可以直接按「更新」確認；有連結保單的保價金排在最前面。'));
    const items = w.staleIds.map((id) => rowsById.get(id)).filter((r): r is NonNullable<typeof r> => Boolean(r));
    if (items.length === 0) {
      put(section, div('mc-box is-ok', '✅ 手動資產都在 25 天內更新過。'));
      return;
    }
    const list = div('mc-list');
    for (const item of items) {
      const a = item.asset;
      const r = div('mc-row');
      r.dataset.assetId = a.id;
      const top = div('mc-row-top');
      const name = div('mc-row-name', `${item.linkedPolicyNames.length ? '🛡️ ' : ''}${a.itemName}`);
      const value = item.isAmortizingLoan
        ? computeLoanAmortizationSummary(a, s.settings, today()).currentBalance
        : a.quantityOrAmount * (Number(a.unitPrice) || 1);
      put(top, name, div('mc-row-meta tnum', fmtRaw(value, a.currency, masked())));
      put(r, top);
      put(
        r,
        div(
          'mc-row-meta',
          `${a.subCategory}${item.linkedPolicyNames.length ? `・保單：${item.linkedPolicyNames.join('、')}` : ''}・${
            item.daysSinceUpdate >= 0 ? `${item.daysSinceUpdate} 天前更新` : '從未更新'
          }`
        )
      );
      if (w.updatedAssets.has(a.id)) {
        put(r, div('mc-done', '✅ 已更新'));
        put(list, r);
        continue;
      }
      const unit = Number(a.unitPrice) || 1;
      const inputs = div('mc-row-inputs');
      const inp = numberInput(
        item.isAmortizingLoan ? `最新剩餘本金 (${a.currency})` : unit === 1 ? `最新數值 (${a.currency})` : '最新數量',
        undefined
      );
      inp.setAttribute('data-role', 'value');
      put(
        inputs,
        inp,
        btn(item.isAmortizingLoan ? '快照校準' : '更新', 'btn-tinted', async () => {
          const raw = inp.value.trim();
          const v = raw === '' ? (item.isAmortizingLoan ? value : a.quantityOrAmount) : parseFloat(raw);
          if (!Number.isFinite(v) || v < 0) {
            showToast('請輸入大於等於 0 的數值', 'error');
            return;
          }
          try {
            await tracked(() =>
              item.isAmortizingLoan
                ? engine.reconcileLoanBalance(a.id, v, today())
                : engine.saveAsset({ ...a, id: a.id, quantityOrAmount: v })
            );
            w.updatedAssets.add(a.id);
            showToast(`已更新「${a.itemName}」`, 'success');
            render();
          } catch (err) {
            showToast(err instanceof Error ? err.message : '更新失敗', 'error');
          }
        }, { 'data-action': 'update-asset' })
      );
      put(r, inputs);
      put(list, r);
    }
    put(section, list);
  };

  /* ---------------- 第 5 步 ---------------- */
  const renderReview = (section: HTMLElement) => {
    const s = snap();
    const ledgers = getActiveLedgers(ctx);
    const scoped = filterCashFlowsByLedgerScope(s.cashflowLogs.filter((l) => !l.deletedAt), 'net_worth', ledgers);
    const metrics = (ym: string) => aggregatePeriodMetrics(scoped.filter((l) => l.yearMonth === ym), 0, false);
    const cur = metrics(w.ym);
    const prevYm = previousYearMonth(w.ym);
    const prv = metrics(prevYm);
    const stats = div('mc-stats', undefined, 'monthCloseReviewStats');
    const stat = (label: string, value: string, prevText: string) => {
      const t = div('mc-stat');
      put(t, div('mc-stat-label', label), div('mc-stat-val tnum', value), div('mc-stat-prev tnum', prevText));
      put(stats, t);
    };
    const pm = monthCloseMonthLabel(prevYm);
    stat('收入', fmtMoney(cur.totalIncome, masked()), `${pm} ${fmtMoney(prv.totalIncome, masked())}`);
    stat('支出', fmtMoney(cur.totalConsumption, masked()), `${pm} ${fmtMoney(prv.totalConsumption, masked())}`);
    stat('儲蓄率', fmtPct(cur.savingsRate), `${pm} ${fmtPct(prv.savingsRate)}`);
    put(section, stats);

    const insightToday = w.mode === 'current' && today().slice(0, 7) === w.ym ? today() : lastDayOf(w.ym);
    const insights = detectInsights({
      cashflowLogs: s.cashflowLogs,
      recurringItems: s.recurringItems,
      splitReceivables: s.splitReceivables,
      settings: s.settings,
      ledgers,
      ledgerScope: 'net_worth',
      todayYmd: insightToday,
    }).filter((i) => i.detectedFor === w.ym);
    if (insights.length === 0) {
      put(section, div('mc-box is-ok', '✅ 這個月沒有偵測到值得留意的異常。'));
    } else {
      const box = div('mc-box is-warn');
      put(box, div('mc-row-name', `值得留意 ${insights.length} 項`));
      for (const i of insights.slice(0, 6)) put(box, div('', `・${i.title}`));
      put(section, box);
    }
    if (isAiQuickEntryReady()) {
      put(
        section,
        btn('🩺 AI 財務健檢', 'btn-outline', () => leaveTo(() => openAiHealthCheck(ctx, w.ym)), { id: 'monthCloseAiHealthBtn' })
      );
    }
  };

  /* ---------------- 第 6 步 ---------------- */
  const runSnapshot = async () => {
    w.snapshot = { state: 'working', message: '正在確認對帳變更已同步…' };
    render();
    const result = navigator.onLine === false ? { ok: false, error: '目前離線，無法同步與更新快照。' } : await engine.syncNow();
    const readiness = evaluateSnapshotReadiness({
      mutationIds: w.mutationIds,
      recordKeys: [...w.recordKeys],
      syncOk: result.ok,
      syncError: result.error ? `同步失敗：${result.error}` : undefined,
      outbox: await engine.getPendingMutationRefs(),
      conflicts: engine.getConflicts().map((c) => ({ mutationId: c.mutationId, recordKey: mutationRecordKey(c) })),
      rejections: engine.getRejections().map((r) => ({ mutationId: r.mutationId, recordKey: mutationRecordKey(r) })),
    });
    if (!readiness.ready) {
      w.snapshot = { state: 'blocked', message: `${readiness.message}本次對帳的進度已保留，處理後可以重試，或略過快照。` };
      await persist();
      render();
      return;
    }
    try {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (ctx.state.currentUser?.id) headers['x-expected-user'] = ctx.state.currentUser.id;
      const res = await fetch('/api/automation/snapshot', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify({ expectedYearMonth: w.ym }),
      });
      const json = (await res.json().catch(() => ({}))) as { code?: string; error?: string; yearMonth?: string; netWorth?: number };
      if (res.status === 409 && json.code === 'month_mismatch') {
        w.mode = 'previous';
        w.snapshot = {
          state: 'mismatch',
          message: `已經跨過月底（現在是 ${json.yearMonth || '新的月份'}），${monthCloseMonthLabel(w.ym)}的快照已在月底自動凍結，這次沒有寫入任何快照。`,
        };
        await persist();
        render();
        return;
      }
      if (!res.ok) throw new Error(json.error || '快照失敗');
      w.snapshot = {
        state: 'done',
        message: `${json.yearMonth || w.ym} 淨資產快照已更新：${fmtMoney(json.netWorth || 0, masked())}`,
      };
      w.skipped.delete(6);
      void engine.syncNow();
      render();
    } catch (err) {
      w.snapshot = { state: 'error', message: `${err instanceof Error ? err.message : '快照失敗'}。進度已保留，可以重試或略過快照。` };
      await persist();
      render();
    }
  };

  const finish = async () => {
    const record: MonthCloseRecord = {
      closedAt: new Date().toISOString(),
      reconciledAccounts: w.reconciled.size,
      diffTwd: Math.round(w.diffTwd),
      updatedAssets: w.updatedAssets.size,
      skippedSteps: [...w.skipped].sort((a, b) => a - b),
    };
    try {
      await engine.saveMonthCloseRecord(w.ym, record);
      await engine.clearMonthCloseProgress();
      w.completed = true;
      ctx.scheduleSync();
      ctx.renderAll();
      root.innerHTML = '';
      put(root, summaryBlock(ctx, w.ym, normalizeMonthCloseState(snap().settings.monthClose).closes[w.ym] || record));
      put(root, btn('完成', 'btn-primary', () => closeModal(), { id: 'monthCloseDoneBtn' }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : '寫入月結紀錄失敗', 'error');
    }
  };

  const renderSnapshot = (section: HTMLElement) => {
    const snapState = w.snapshot.state;
    if (w.mode === 'previous') {
      put(
        section,
        div(
          'mc-box',
          `${monthCloseMonthLabel(w.ym)}的淨資產快照已在月底自動凍結，不需要（也不會）再更新。這次更新的資產會反映在本月的快照。`
        )
      );
      if (snapState === 'mismatch') put(section, div('mc-box is-warn', w.snapshot.message, 'monthCloseSnapshotStatus'));
    } else {
      put(section, div('mc-note', '確認本次對帳的變更都已同步到伺服器後，用最新的資料更新本月淨資產快照。'));
      if (snapState !== 'idle') {
        put(
          section,
          div(
            `mc-box${snapState === 'done' ? ' is-ok' : snapState === 'working' ? '' : ' is-warn'}`,
            w.snapshot.message,
            'monthCloseSnapshotStatus'
          )
        );
      }
      if (snapState !== 'done') {
        const run = btn(snapState === 'idle' ? '更新本月淨資產快照' : '重試', 'btn-primary', () => void runSnapshot(), {
          id: 'monthCloseSnapshotBtn',
        });
        run.disabled = snapState === 'working';
        const skip = btn(w.skipped.has(6) ? '已略過快照' : '略過快照', 'btn-outline', () => {
          w.skipped.add(6);
          render();
        }, { id: 'monthCloseSkipSnapshotBtn' });
        skip.disabled = snapState === 'working' || w.skipped.has(6);
        const row = div('mc-row-actions');
        put(row, run, skip);
        put(section, row);
      }
    }
    const canFinish = w.mode === 'previous' || snapState === 'done' || w.skipped.has(6);
    const nav = div('mc-nav');
    const back = btn('上一步', 'btn-outline', () => go(5), { id: 'monthClosePrevBtn' });
    const finishBtn = btn('完成月結', 'btn-primary', () => void finish(), { id: 'monthCloseFinishBtn' });
    finishBtn.disabled = !canFinish || snapState === 'working';
    put(nav, back, div(''), finishBtn);
    put(section, nav);
    if (!canFinish) put(section, div('mc-note', '更新快照，或按「略過快照」後才能完成月結。'));
  };

  render();
}
