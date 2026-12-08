/**
 * v2.52.0 (Pkg D): 異常與漲價偵測 UI 卡片、重複記帳刪除彈窗與規則開關設定。
 *
 * 設計重點（見 SDD_insights_tax_insurance_month_close.md §1, §3, §7）：
 * - 偵測計算排入 requestIdleCallback（不支援時退回 setTimeout），避免阻塞首屏渲染。
 * - 忽略清單存在本機 IndexedDB kv（insightDismissed:<userId>），90 天後自動清除、刻意不同步。
 * - 規則開關存在 localStorage（finance_insight_rules），只套用在這台裝置。
 * - 隱私遮罩開啟時不顯示任何金額（IT-1），只呈現百分比、筆數與帳本名稱。
 */
import { getEffectiveLedgerId } from '../../../shared/calculations';
import { todayInTimeZone } from '../../../shared/dates';
import {
  ALL_INSIGHT_KINDS,
  DEFAULT_INSIGHT_RULE_PREFS,
  detectInsights,
  filterActiveInsights,
  normalizeInsightRulePrefs,
  type Insight,
  type InsightKind,
  type InsightRulePrefs,
} from '../../../shared/insights';
import type { CashFlowLog } from '../../../shared/types';
import { closeModal, fmtMoney, openModal, showToast } from './helpers';
import { getActiveLedgers } from './ledgerUi';
import { createDefaultLedgerSearchState, type UiContext } from './state';
import { getCurrentUiVariant } from './uiVariant';

export const INSIGHT_RULES_STORAGE_KEY = 'finance_insight_rules';

const MAX_COLLAPSED_ITEMS = 3;

const RULE_LABELS: Record<InsightKind, { title: string; desc: string }> = {
  duplicate: {
    title: '疑似重複記帳（D1）',
    desc: '同帳本同日同金額同品名，或同一張電子發票重複出現在不同帳本',
  },
  recurring_change: {
    title: '固定費用變動（D2）',
    desc: '過去 3～4 個月金額穩定的帳單，本月突然變動 ≥ 10% 且 ≥ NT$50',
  },
  category_spike: {
    title: '分類花費暴增（D3）',
    desc: '未設子預算的日常花費分類，本月超過近 3 月平均 1.5 倍且差額 ≥ NT$3,000',
  },
  large_single: {
    title: '大額單筆支出（D4）',
    desc: '單筆支出超過同分類近 6 月中位數 5 倍且 ≥ NT$5,000',
  },
};

interface CachedEntry {
  sig: string;
  insights: Insight[];
  dismissed: Record<string, string>;
}

const expandedContainers = new Set<string>();
const renderSeqByContainer = new Map<string, number>();
const cacheByContainer = new Map<string, CachedEntry>();

export function readInsightRulePrefs(): InsightRulePrefs {
  try {
    const raw = localStorage.getItem(INSIGHT_RULES_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_INSIGHT_RULE_PREFS };
    return normalizeInsightRulePrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_INSIGHT_RULE_PREFS };
  }
}

export function writeInsightRulePrefs(prefs: InsightRulePrefs): void {
  const normalized = normalizeInsightRulePrefs(prefs);
  try {
    localStorage.setItem(INSIGHT_RULES_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    /* ignore storage quota/blocked errors */
  }
  cacheByContainer.clear();
}

export function invalidateInsightsCache(): void {
  cacheByContainer.clear();
}

/** 排程在瀏覽器閒置時執行計算（SDD §1.4） */
function scheduleIdle(task: () => void): void {
  const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
    .requestIdleCallback;
  if (typeof ric === 'function') {
    ric(task, { timeout: 250 });
  } else {
    window.setTimeout(task, 0);
  }
}

function buildSnapshotSignature(
  ctx: UiContext,
  scope: string,
  todayYmd: string,
  prefs: InsightRulePrefs
): string {
  const snap = ctx.engine.getSnapshot();
  const logs = snap.cashflowLogs || [];
  let latestLogTs = '';
  for (let i = 0; i < logs.length; i++) {
    const ts = logs[i].updatedAt || '';
    if (ts > latestLogTs) latestLogTs = ts;
  }
  const budgetsSig = JSON.stringify(snap.settings?.categoryBudgets || {});
  const splitsCount = (snap.splitReceivables || []).filter((s) => !s.deletedAt).length;
  const ledgersSig = (snap.ledgers || [])
    .filter((l) => !l.deletedAt)
    .map((l) => `${l.id}:${l.includeInNetWorth ? 1 : 0}`)
    .join(',');
  return [
    scope,
    todayYmd,
    logs.length,
    latestLogTs,
    splitsCount,
    budgetsSig,
    ledgersSig,
    JSON.stringify(prefs),
  ].join('|');
}

/**
 * 產出單筆留意項目的副標題文字。
 * IT-1：masked === true 時絕不輸出任何金額數字，僅顯示筆數、百分比與帳本名稱。
 */
export function formatInsightSubtext(
  insight: Insight,
  masked: boolean,
  ledgerNameById: ReadonlyMap<string, string>
): string {
  const parts: string[] = [];
  const d = insight.detail;
  if (insight.kind === 'duplicate') {
    if (!masked && d.amountTwd !== undefined) {
      parts.push(`單筆 ${fmtMoney(d.amountTwd, false)}`);
    }
    if (d.count !== undefined) {
      parts.push(`共 ${d.count} 筆`);
    }
    if (insight.ledgerIds.length > 1) {
      const names = insight.ledgerIds.map((id) => ledgerNameById.get(id) || id);
      parts.push(`涉及：${names.join('、')}`);
    }
  } else if (insight.kind === 'recurring_change') {
    if (!masked && d.amountTwd !== undefined && d.baselineTwd !== undefined) {
      parts.push(`本月 ${fmtMoney(d.amountTwd, false)} · 過去平均 ${fmtMoney(d.baselineTwd, false)}`);
    } else if (d.pct !== undefined) {
      const sign = d.pct > 0 ? '+' : '';
      parts.push(`變動 ${sign}${d.pct}%`);
    }
    if (d.count !== undefined) {
      parts.push(`基準 ${d.count} 個月`);
    }
  } else if (insight.kind === 'category_spike') {
    if (!masked && d.amountTwd !== undefined && d.baselineTwd !== undefined) {
      parts.push(`本月至今 ${fmtMoney(d.amountTwd, false)} · 近 3 月平均 ${fmtMoney(d.baselineTwd, false)}`);
    } else if (d.pct !== undefined) {
      parts.push(`較近 3 月平均 +${d.pct}%`);
    }
    if (d.count !== undefined) {
      parts.push(`${d.count} 筆`);
    }
  } else if (insight.kind === 'large_single') {
    if (!masked && d.amountTwd !== undefined && d.baselineTwd !== undefined) {
      parts.push(`單筆 ${fmtMoney(d.amountTwd, false)} · 同分類中位數 ${fmtMoney(d.baselineTwd, false)}`);
    } else if (d.pct !== undefined) {
      parts.push(`高於中位數 +${d.pct}%`);
    }
  }
  return parts.join(' · ');
}

function jumpToInsightLogs(ctx: UiContext, insight: Insight, specificLedgerId?: string): void {
  const nextSearch = createDefaultLedgerSearchState();
  nextSearch.datePreset = 'all';
  nextSearch.ids = [...insight.logIds];

  if (specificLedgerId) {
    ctx.state.activeLedgerId = specificLedgerId;
    try {
      localStorage.setItem('finance_active_ledger_id', specificLedgerId);
    } catch {
      /* ignore */
    }
    nextSearch.scopeMode = 'active';
  } else if (
    insight.ledgerIds.length > 1 ||
    (insight.ledgerIds.length === 1 && insight.ledgerIds[0] !== ctx.state.activeLedgerId)
  ) {
    nextSearch.scopeMode = 'all';
  } else {
    nextSearch.scopeMode = 'active';
  }

  ctx.state.ledgerSearch = nextSearch;
  ctx.state.ledgerPage = 1;
  ctx.navigateToTab('log');
  if (getCurrentUiVariant() === 'classic') {
    document.querySelector<HTMLButtonElement>('#logSubtabBar [data-log-sub="ledger"]')?.click();
  }
  ctx.renderAll();
}

function openDeleteDuplicateModal(
  ctx: UiContext,
  insight: Insight,
  ledgerNameById: Map<string, string>
): void {
  const snap = ctx.engine.getSnapshot();
  const idSet = new Set(insight.logIds);
  const matchedLogs: CashFlowLog[] = snap.cashflowLogs
    .filter((l) => !l.deletedAt && idSet.has(l.id))
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));

  const body = openModal('刪除疑似重複紀錄');
  body.innerHTML = '';

  const intro = document.createElement('p');
  intro.className = 'muted';
  intro.style.cssText = 'font-size:12px;margin:0 0 12px;line-height:1.5';
  intro.textContent = '請選擇要刪除的其中一筆紀錄。唯讀的共同帳本項目無法刪除；刪除後會同步至雲端。';
  body.appendChild(intro);

  if (matchedLogs.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'list-empty';
    empty.textContent = '找不到對應的未刪除紀錄（可能已被移除）。';
    body.appendChild(empty);
    return;
  }

  const list = document.createElement('div');
  list.className = 'insights-dup-list';
  for (const log of matchedLogs) {
    const lid = getEffectiveLedgerId(log);
    const ledgerName = ledgerNameById.get(lid) || lid;
    const isReadOnly = ctx.engine.isLedgerReadOnly(lid);

    const row = document.createElement('div');
    row.className = 'insights-dup-row';

    const info = document.createElement('div');
    info.className = 'insights-dup-info';

    const title = document.createElement('div');
    title.className = 'insights-dup-title';
    title.textContent = `${log.itemName || log.category} · ${fmtMoney(log.twdAmount, ctx.state.masked)}`;

    const meta = document.createElement('div');
    meta.className = 'muted tnum';
    meta.style.fontSize = '12px';
    const metaParts = [log.date, `[${ledgerName}]`, log.type, log.category];
    if (log.note) metaParts.push(log.note.replace(/\s+/g, ' ').slice(0, 40));
    meta.textContent = metaParts.join(' · ');

    info.appendChild(title);
    info.appendChild(meta);
    row.appendChild(info);

    if (isReadOnly) {
      const badge = document.createElement('span');
      badge.className = 'insights-readonly-badge';
      badge.textContent = '僅檢視';
      row.appendChild(badge);
    } else {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-outline btn-sm insights-del-btn';
      delBtn.textContent = '刪除此筆';
      delBtn.addEventListener('click', async () => {
        const amtLabel = ctx.state.masked ? '' : `（${fmtMoney(log.twdAmount, false)}）`;
        if (!confirm(`確定刪除「${log.itemName || log.category}」${amtLabel}（${log.date} · ${ledgerName}）？`)) {
          return;
        }
        delBtn.disabled = true;
        try {
          await ctx.engine.deleteCashFlow(log.id, {
            version: log.version,
            updatedAt: log.updatedAt,
          });
          invalidateInsightsCache();
          closeModal();
          showToast(`已刪除：${log.itemName || log.category}`, 'success');
          ctx.scheduleSync();
          ctx.renderAll();
        } catch (err) {
          delBtn.disabled = false;
          showToast(err instanceof Error ? err.message : '刪除失敗', 'error');
        }
      });
      row.appendChild(delBtn);
    }
    list.appendChild(row);
  }
  body.appendChild(list);
}

function paintInsightsCard(
  ctx: UiContext,
  container: HTMLElement,
  containerId: string,
  allInsights: Insight[],
  dismissed: Record<string, string>,
  todayYmd: string
): void {
  const active = filterActiveInsights(allInsights, dismissed, todayYmd);
  container.replaceChildren();
  container.hidden = active.length === 0;
  if (active.length === 0) return;

  const ledgers = getActiveLedgers(ctx);
  const ledgerNameById = new Map(ledgers.map((l) => [l.id, l.name]));
  const masked = ctx.state.masked;
  const hasWarn = active.some((i) => i.level === 'warn');
  const isExpanded = expandedContainers.has(containerId);
  const visibleItems = isExpanded ? active : active.slice(0, MAX_COLLAPSED_ITEMS);

  // Header
  const head = document.createElement('div');
  head.className = 'insights-head';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'insights-head-title';
  const titleTxt = document.createElement('span');
  titleTxt.textContent = `🔔 留意（${active.length}）`;
  titleWrap.appendChild(titleTxt);
  if (hasWarn) {
    const dot = document.createElement('span');
    dot.className = 'insights-red-dot';
    dot.setAttribute('aria-label', '有警告項目');
    dot.title = '有疑似重複記帳警告';
    titleWrap.appendChild(dot);
  }
  head.appendChild(titleWrap);

  if (active.length > MAX_COLLAPSED_ITEMS) {
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'link-btn insights-toggle-btn';
    toggleBtn.textContent = isExpanded ? '收合' : `查看全部（${active.length}）`;
    toggleBtn.addEventListener('click', () => {
      if (expandedContainers.has(containerId)) expandedContainers.delete(containerId);
      else expandedContainers.add(containerId);
      paintInsightsCard(ctx, container, containerId, allInsights, dismissed, todayYmd);
    });
    head.appendChild(toggleBtn);
  }
  container.appendChild(head);

  // Items
  const list = document.createElement('div');
  list.className = 'insights-list';
  for (const item of visibleItems) {
    const row = document.createElement('div');
    row.className = `insights-item insights-level-${item.level}`;
    row.dataset.insightId = item.id;
    row.dataset.insightKind = item.kind;

    const mainBtn = document.createElement('button');
    mainBtn.type = 'button';
    mainBtn.className = 'insights-item-main';
    mainBtn.addEventListener('click', () => jumpToInsightLogs(ctx, item));

    const icon = document.createElement('span');
    icon.className = 'insights-item-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = item.level === 'warn' ? '⚠️' : 'ℹ️';

    const textBox = document.createElement('span');
    textBox.className = 'insights-item-text';

    const titleEl = document.createElement('span');
    titleEl.className = 'insights-item-title';
    titleEl.textContent = item.title;

    const subtext = formatInsightSubtext(item, masked, ledgerNameById);
    textBox.appendChild(titleEl);
    if (subtext) {
      const subEl = document.createElement('span');
      subEl.className = 'insights-item-sub tnum';
      subEl.textContent = subtext;
      textBox.appendChild(subEl);
    }

    mainBtn.appendChild(icon);
    mainBtn.appendChild(textBox);
    row.appendChild(mainBtn);

    // Cross-ledger shortcuts when an insight involves multiple ledgers
    if (item.ledgerIds.length > 1) {
      const ledgerRow = document.createElement('div');
      ledgerRow.className = 'insights-ledger-chips';
      for (const lid of item.ledgerIds) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'chip-btn sm';
        chip.textContent = `查看「${ledgerNameById.get(lid) || lid}」`;
        chip.addEventListener('click', () => jumpToInsightLogs(ctx, item, lid));
        ledgerRow.appendChild(chip);
      }
      row.appendChild(ledgerRow);
    }

    // Action buttons
    const actions = document.createElement('div');
    actions.className = 'insights-item-actions';

    if (item.kind === 'duplicate') {
      const delOneBtn = document.createElement('button');
      delOneBtn.type = 'button';
      delOneBtn.className = 'btn btn-outline btn-sm';
      delOneBtn.textContent = '刪除其中一筆';
      delOneBtn.addEventListener('click', () => openDeleteDuplicateModal(ctx, item, ledgerNameById));
      actions.appendChild(delOneBtn);
    }

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'btn btn-outline btn-sm insights-dismiss-btn';
    dismissBtn.textContent = '忽略';
    dismissBtn.addEventListener('click', async () => {
      const nextDismissed = await ctx.engine.dismissInsight(item.id, todayYmd);
      const cached = cacheByContainer.get(containerId);
      if (cached) cached.dismissed = nextDismissed;
      // 同步清掉另一個容器的快取（例如切換經典／簡潔版時保持一致）
      for (const [key, entry] of cacheByContainer) {
        if (key !== containerId) entry.dismissed = nextDismissed;
      }
      showToast('已忽略這則留意（90 天內不再顯示）');
      paintInsightsCard(ctx, container, containerId, allInsights, nextDismissed, todayYmd);
    });
    actions.appendChild(dismissBtn);

    row.appendChild(actions);
    list.appendChild(row);
  }
  container.appendChild(list);
}

/**
 * 渲染首頁（簡潔版）或總覽頁（經典版）的「🔔 留意」卡片。
 * 命中快取時立即繪製（例如切換隱私遮罩）；資料更新時排入 requestIdleCallback 計算。
 */
export function renderInsightsCard(
  ctx: UiContext,
  containerId: string,
  scope: string
): void {
  const container = document.getElementById(containerId);
  if (!container) return;

  const todayYmd = todayInTimeZone();
  const prefs = readInsightRulePrefs();
  const sig = buildSnapshotSignature(ctx, scope, todayYmd, prefs);
  const cached = cacheByContainer.get(containerId);

  if (cached && cached.sig === sig) {
    paintInsightsCard(ctx, container, containerId, cached.insights, cached.dismissed, todayYmd);
    return;
  }

  const seq = (renderSeqByContainer.get(containerId) || 0) + 1;
  renderSeqByContainer.set(containerId, seq);

  scheduleIdle(() => {
    if (renderSeqByContainer.get(containerId) !== seq) return;
    if (!container.isConnected) return;

    const snap = ctx.engine.getSnapshot();
    const ledgers = getActiveLedgers(ctx);
    const insights = detectInsights(
      {
        cashflowLogs: snap.cashflowLogs,
        recurringItems: snap.recurringItems,
        splitReceivables: snap.splitReceivables,
        settings: snap.settings,
        ledgers,
        ledgerScope: scope,
        todayYmd,
      },
      { enabled: prefs }
    );

    void ctx.engine.getDismissedInsights(todayYmd).then((dismissed) => {
      if (renderSeqByContainer.get(containerId) !== seq) return;
      if (!container.isConnected) return;
      cacheByContainer.set(containerId, { sig, insights, dismissed });
      paintInsightsCard(ctx, container, containerId, insights, dismissed, todayYmd);
    });
  });
}

function buildToggleSeg(
  label: string,
  value: boolean,
  onChange: (next: boolean) => void
): HTMLDivElement {
  const seg = document.createElement('div');
  seg.className = 'mini-seg';
  seg.setAttribute('role', 'radiogroup');
  seg.setAttribute('aria-label', label);
  for (const [v, text] of [
    [true, '開'],
    [false, '關'],
  ] as const) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mini-seg-btn' + (value === v ? ' active' : '');
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', value === v ? 'true' : 'false');
    btn.textContent = text;
    btn.addEventListener('click', () => {
      if (value !== v) onChange(v);
    });
    seg.appendChild(btn);
  }
  return seg;
}

/**
 * 設定視窗的「異常與漲價留意（只套用在這台裝置）」卡片（SDD §3.4）。
 */
export function buildInsightSettingsCard(ctx: UiContext): HTMLDivElement {
  const card = document.createElement('div');
  card.className = 'push-card';
  card.id = 'insightRulesSettingsCard';
  card.style.cssText = 'padding:12px 13px;border-radius:12px;background:var(--surface-alt);margin-bottom:14px';

  const title = document.createElement('div');
  title.style.cssText = 'font-size:13px;font-weight:700;margin-bottom:3px';
  title.textContent = '異常與漲價留意（只套用在這台裝置）';

  const sub = document.createElement('div');
  sub.className = 'muted';
  sub.style.cssText = 'font-size:11px;margin-bottom:10px;line-height:1.5';
  sub.textContent = '100% 本機離線計算，不會推播也不會上傳。可單獨開關每項提醒；已忽略的項目會在 90 天後自動清除。';

  const body = document.createElement('div');
  body.className = 'push-body';

  card.appendChild(title);
  card.appendChild(sub);
  card.appendChild(body);

  const renderRows = () => {
    body.replaceChildren();
    const prefs = readInsightRulePrefs();
    for (const kind of ALL_INSIGHT_KINDS) {
      const meta = RULE_LABELS[kind];
      const rowEl = document.createElement('div');
      rowEl.className = 'push-row';

      const labelBox = document.createElement('div');
      labelBox.className = 'push-row-label';
      const nameEl = document.createElement('div');
      nameEl.style.fontWeight = '600';
      nameEl.textContent = meta.title;
      const descEl = document.createElement('div');
      descEl.className = 'muted';
      descEl.style.fontSize = '11px';
      descEl.textContent = meta.desc;
      labelBox.appendChild(nameEl);
      labelBox.appendChild(descEl);

      const seg = buildToggleSeg(meta.title, prefs[kind], (nextVal) => {
        writeInsightRulePrefs({ ...prefs, [kind]: nextVal });
        renderRows();
        ctx.renderAll();
      });

      rowEl.appendChild(labelBox);
      rowEl.appendChild(seg);
      body.appendChild(rowEl);
    }

    const resetWrap = document.createElement('div');
    resetWrap.className = 'push-actions';
    resetWrap.style.marginTop = '8px';
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'btn btn-outline btn-sm';
    resetBtn.textContent = '重設已忽略的留意項目';
    resetBtn.addEventListener('click', async () => {
      await ctx.engine.clearDismissedInsights();
      invalidateInsightsCache();
      showToast('已重設本機忽略清單', 'success');
      ctx.renderAll();
    });
    resetWrap.appendChild(resetBtn);
    body.appendChild(resetWrap);
  };

  renderRows();
  return card;
}
