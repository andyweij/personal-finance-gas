/**
 * v2.59.0 (Pkg F §5.4): 保單繳費與到期總覽（按需載入）。
 *
 * - 摘要、年繳保費日曆、依被保險人分組的保單卡片、篩選。
 * - 新增／編輯保單（可從常態收支或大額攤提帶入名稱與金額）。
 * - 「記錄這期保費」：預填的記帳表單，使用者確認後才以確定性 id（§5.3）寫入流水帳。
 * - 隱私遮罩開啟時所有金額一律遮蔽（IT-1）；保單號碼只存後 4 碼（IT-2）。
 */
import './insuranceUi.css';
import { computeAssetTwdValue } from '../../../shared/calculations';
import { CASHFLOW_TYPES } from '../../../shared/constants';
import { addDaysYmd, getDatePartsInTimeZone, todayInTimeZone } from '../../../shared/dates';
import {
  INSURANCE_DEFAULT_REMIND_DAYS,
  INSURANCE_NOTE_MAX,
  INSURANCE_POLICIES_MAX,
  INSURANCE_PREMIUM_CATEGORY,
  POLICY_STATUSES,
  POLICY_STATUS_LABELS,
  POLICY_TYPES,
  POLICY_TYPE_ICONS,
  POLICY_TYPE_LABELS,
  PREMIUM_CYCLES,
  PREMIUM_CYCLE_LABELS,
  annualPremiumCalendar,
  buildRecordedPremiumIndex,
  insurancePremiumRecordId,
  listPremiumDueDates,
  looksPaidUp,
  nextPremiumDue,
  normalizeInsurancePolicies,
  premiumPeriodKey,
  premiumSummary,
  premiumTwd,
} from '../../../shared/insurance';
import { normalizeEnabledCurrencies } from '../../../shared/validation';
import type { AssetItem, InsurancePolicy, PolicyStatus, PolicyType, PremiumCycle } from '../../../shared/types';
import { openCashFlowEditModal } from './cashflowEditUi';
import { fmtMoney, fmtRaw, openModal, showToast } from './helpers';
import { getActiveLedgers } from './ledgerUi';
import type { UiContext } from './state';

type View = { kind: 'list' } | { kind: 'edit'; policyId: string | null } | { kind: 'record'; policyId: string };

interface Filters {
  status: 'all' | PolicyStatus;
  type: 'all' | PolicyType;
  insured: string;
}

/** Worker 型別的 Element.append 與 DOM 衝突，一律用 appendChild */
function put(parent: Node, ...nodes: Array<Node | string>): void {
  for (const n of nodes) parent.appendChild(typeof n === 'string' ? document.createTextNode(n) : n);
}

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: { className?: string; text?: string; id?: string; type?: string } = {},
  children: Array<Node | string | null | false | undefined> = []
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props.className) node.className = props.className;
  if (props.text !== undefined) node.textContent = props.text;
  if (props.id) node.id = props.id;
  if (props.type && 'type' in node) (node as HTMLButtonElement).type = props.type as HTMLButtonElement['type'];
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    put(node, child);
  }
  return node;
}

function button(text: string, className: string, onClick: () => void, id?: string): HTMLButtonElement {
  const b = h('button', { className: `btn btn-sm ${className}`, text, type: 'button', id });
  b.addEventListener('click', onClick);
  return b;
}

function field(label: string, control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, hint?: string): HTMLDivElement {
  const wrap = h('div', { className: 'field' });
  const lbl = h('label', { className: 'section-label', text: label });
  if (control.id) lbl.htmlFor = control.id;
  put(wrap, lbl);
  put(wrap, control as Node);
  if (hint) put(wrap, h('div', { className: 'muted ins-hint', text: hint }));
  return wrap;
}

function input(id: string, type: string, value: string | number | null | undefined, placeholder = ''): HTMLInputElement {
  const inp = h('input', { id });
  inp.type = type;
  if (type === 'number') {
    inp.step = 'any';
    inp.inputMode = 'decimal';
    inp.className = 'tnum';
  }
  inp.value = value === null || value === undefined ? '' : String(value);
  if (placeholder) inp.placeholder = placeholder;
  return inp;
}

function select(id: string, options: Array<[string, string]>, selected: string): HTMLSelectElement {
  const sel = h('select', { id });
  for (const [value, label] of options) {
    const opt = h('option', { text: label });
    opt.value = value;
    if (value === selected) opt.selected = true;
    put(sel, opt);
  }
  return sel;
}

function daysUntil(fromYmd: string, toYmd: string): number {
  return Math.round((Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`)) / 86_400_000);
}

function isInsuranceAsset(a: AssetItem): boolean {
  return !a.deletedAt && a.subCategory === '保單(保價金)';
}

function isPaymentAccount(a: AssetItem): boolean {
  return !a.deletedAt && Boolean(a.isLinkedSavings || a.isCreditCard);
}

export function openInsuranceModal(ctx: UiContext): void {
  const body = openModal('🛡️ 保單總覽');
  const root = h('div', { className: 'ins-modal', id: 'insuranceModalContent' });
  put(body, root);
  const filters: Filters = { status: 'all', type: 'all', insured: '' };
  let view: View = { kind: 'list' };

  const policies = (): InsurancePolicy[] => normalizeInsurancePolicies(ctx.engine.getSnapshot().settings.insurancePolicies);
  const go = (next: View): void => {
    view = next;
    render();
    root.scrollIntoView?.({ block: 'start' });
  };

  const save = async (next: InsurancePolicy[], message: string): Promise<boolean> => {
    try {
      await ctx.engine.saveInsurancePolicies(next);
      ctx.scheduleSync();
      showToast(message, 'success');
      return true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : '儲存失敗', 'error');
      return false;
    }
  };

  function render(): void {
    root.replaceChildren();
    if (view.kind === 'edit') renderEdit(view.policyId);
    else if (view.kind === 'record') renderRecord(view.policyId);
    else renderList();
  }

  // -------------------------------------------------------------------------
  // 總覽
  // -------------------------------------------------------------------------
  function renderList(): void {
    const snap = ctx.engine.getSnapshot();
    const masked = ctx.state.masked;
    const today = todayInTimeZone();
    const year = getDatePartsInTimeZone(new Date()).year;
    const all = policies();
    const active = all.filter((p) => p.status === 'active');
    const calendar = annualPremiumCalendar(all, year, snap.settings);
    const yearTotal = calendar.reduce((sum, m) => sum + m.items.reduce((s, i) => s + i.amountTwd, 0), 0);
    const upcoming = active
      .map((p) => ({ p, next: nextPremiumDue(p, today, snap.settings) }))
      .filter((x): x is { p: InsurancePolicy; next: { date: string; amountTwd: number } } => x.next !== null)
      .sort((a, b) => a.next.date.localeCompare(b.next.date));

    // 摘要
    const nextText = upcoming[0]
      ? `${upcoming[0].p.name}・${upcoming[0].next.date.slice(5).replace('-', '/')}（${daysUntil(today, upcoming[0].next.date)} 天後）`
      : '—';
    put(root, 
      h('div', { className: 'ins-summary' }, [
        h('div', { className: 'ins-summary-tile' }, [
          h('div', { className: 'muted', text: '有效保單' }),
          h('div', { className: 'ins-summary-val tnum', text: `${active.length} 張` }),
        ]),
        h('div', { className: 'ins-summary-tile' }, [
          h('div', { className: 'muted', text: `${year} 年保費合計` }),
          h('div', { className: 'ins-summary-val tnum', id: 'insuranceYearTotal', text: fmtMoney(yearTotal, masked) }),
        ]),
        h('div', { className: 'ins-summary-tile ins-summary-wide' }, [
          h('div', { className: 'muted', text: '下一筆繳費' }),
          h('div', { className: 'ins-summary-next', text: nextText }),
        ]),
      ])
    );

    // 年繳保費日曆
    const maxMonth = Math.max(1, ...calendar.map((m) => m.items.reduce((s, i) => s + i.amountTwd, 0)));
    const bars = h('div', { className: 'ins-calendar', id: 'insuranceCalendar' });
    for (const m of calendar) {
      const total = m.items.reduce((s, i) => s + i.amountTwd, 0);
      const col = h('div', { className: 'ins-cal-col' });
      col.title = masked
        ? `${m.month} 月：${m.items.length} 筆`
        : `${m.month} 月：${m.items.length} 筆，${fmtMoney(total, false)}`;
      const track = h('div', { className: 'ins-cal-track' });
      const bar = h('div', { className: 'ins-cal-bar' });
      bar.style.height = `${total > 0 ? Math.max(6, Math.round((total / maxMonth) * 100)) : 0}%`;
      put(track, bar);
      put(col, 
        h('div', { className: 'ins-cal-count muted tnum', text: m.items.length ? String(m.items.length) : '' }),
        track,
        h('div', { className: 'ins-cal-label muted', text: String(m.month) })
      );
      put(bars, col);
    }
    put(root, 
      h('div', { className: 'card compact ins-section' }, [
        h('div', { className: 'ins-section-title', text: `${year} 年繳費日曆` }),
        bars,
        h('div', { className: 'muted ins-hint', text: '長條越高代表當月保費越多（外幣依目前匯率換算），可依此規劃大額攤提。' }),
      ])
    );

    // 工具列：新增 + 篩選
    const insuredNames = [...new Set(all.map((p) => p.insured || '未填被保險人'))].sort((a, b) => a.localeCompare(b, 'zh-Hant'));
    const statusSel = select('insuranceFilterStatus', [['all', '全部狀態'], ...POLICY_STATUSES.map((s): [string, string] => [s, POLICY_STATUS_LABELS[s]])], filters.status);
    statusSel.addEventListener('change', () => { filters.status = statusSel.value as Filters['status']; render(); });
    const typeSel = select('insuranceFilterType', [['all', '全部類型'], ...POLICY_TYPES.map((t): [string, string] => [t, POLICY_TYPE_LABELS[t]])], filters.type);
    typeSel.addEventListener('change', () => { filters.type = typeSel.value as Filters['type']; render(); });
    const insuredSel = select('insuranceFilterInsured', [['', '全部被保險人'], ...insuredNames.map((n): [string, string] => [n, n])], filters.insured);
    insuredSel.addEventListener('change', () => { filters.insured = insuredSel.value; render(); });
    const addBtn = button('＋ 新增保單', 'btn-primary', () => {
      if (all.length >= INSURANCE_POLICIES_MAX) {
        showToast(`保單最多 ${INSURANCE_POLICIES_MAX} 張。`, 'error');
        return;
      }
      go({ kind: 'edit', policyId: null });
    }, 'insuranceAddBtn');
    put(root, 
      h('div', { className: 'ins-toolbar' }, [
        addBtn,
        h('div', { className: 'ins-filters' }, [statusSel, typeSel, insuredSel]),
      ])
    );

    if (all.length === 0) {
      put(root, h('div', { className: 'card compact muted ins-empty', text: '還沒有保單。新增後會自動推算每期繳費日、提醒繳費，並列入未來 30 天現金流。' }));
      return;
    }

    const shown = all.filter((p) =>
      (filters.status === 'all' || p.status === filters.status)
      && (filters.type === 'all' || p.policyType === filters.type)
      && (!filters.insured || (p.insured || '未填被保險人') === filters.insured)
    );
    if (shown.length === 0) {
      put(root, h('div', { className: 'card compact muted ins-empty', text: '沒有符合篩選條件的保單。' }));
      return;
    }
    const groups = new Map<string, InsurancePolicy[]>();
    for (const p of shown) {
      const key = p.insured || '未填被保險人';
      groups.set(key, [...(groups.get(key) || []), p]);
    }
    const assetsById = new Map(snap.assetItems.filter((a) => !a.deletedAt).map((a) => [a.id, a]));
    const recorded = buildRecordedPremiumIndex(snap.cashflowLogs);
    for (const [insured, list] of [...groups].sort((a, b) => a[0].localeCompare(b[0], 'zh-Hant'))) {
      const group = h('div', { className: 'ins-group' }, [h('div', { className: 'ins-group-title', text: `👤 ${insured}（${list.length}）` })]);
      for (const p of list) put(group, renderCard(p, today, masked, assetsById, recorded));
      put(root, group);
    }
    put(root, h('div', { className: 'muted ins-hint', text: '已繳期數依繳費年期推算，不比對實際付款紀錄。保單本身不計入淨資產，保價金仍以連結的資產計算。' }));
  }

  function renderCard(
    p: InsurancePolicy,
    today: string,
    masked: boolean,
    assetsById: Map<string, AssetItem>,
    recorded: Map<string, unknown>
  ): HTMLElement {
    const snap = ctx.engine.getSnapshot();
    const summary = premiumSummary(p, today);
    const next = nextPremiumDue(p, today, snap.settings);
    const card = h('div', { className: `card compact ins-card ins-status-${p.status}` });
    card.dataset.policyId = p.id;

    const meta = [p.insurer, POLICY_TYPE_LABELS[p.policyType], p.policyNoMasked].filter(Boolean).join('・');
    put(card, 
      h('div', { className: 'ins-card-head' }, [
        h('span', { className: 'ins-card-icon', text: POLICY_TYPE_ICONS[p.policyType] }),
        h('div', { className: 'ins-card-title' }, [
          h('div', { className: 'ins-card-name', text: p.name }),
          h('div', { className: 'muted', text: meta }),
        ]),
        h('span', { className: 'ins-badge', text: POLICY_STATUS_LABELS[p.status] }),
      ])
    );

    const premiumText = p.currency === 'TWD'
      ? fmtMoney(p.premium, masked)
      : `${fmtRaw(p.premium, p.currency, masked)}（約 ${fmtMoney(premiumTwd(p, snap.settings), masked)}）`;
    const rows: Array<[string, string]> = [
      [`每期保費（${PREMIUM_CYCLE_LABELS[p.cycle]}）`, premiumText],
      ['下次繳費', next ? `${next.date}（${daysUntil(today, next.date)} 天後）${recorded.has(premiumPeriodKey(p.id, next.date)) ? '・已記錄' : ''}` : '—'],
      [
        '已繳／總期數',
        summary.totalPeriods === null
          ? `${summary.paidPeriods} 期／繳到保單結束`
          : `${Math.min(summary.paidPeriods, summary.totalPeriods)}／${summary.totalPeriods} 期${summary.paidUpDate ? `（${summary.paidUpDate} 繳清）` : ''}`,
      ],
      ['滿期日', p.maturityDate || '終身／未設定'],
    ];
    const linkedAsset = p.linkedAssetId ? assetsById.get(p.linkedAssetId) : undefined;
    if (linkedAsset) rows.push(['保價金', `${linkedAsset.itemName} ${fmtMoney(computeAssetTwdValue(linkedAsset, snap.settings), masked)}`]);
    const dl = h('dl', { className: 'ins-card-rows' });
    for (const [k, v] of rows) put(dl, h('dt', { className: 'muted', text: k }), h('dd', { className: 'tnum', text: v }));
    put(card, dl);

    if (looksPaidUp(p, today)) {
      put(card, 
        h('div', { className: 'ins-paidup-hint' }, [
          h('span', { text: '依繳費年期推算已繳完所有期數，已繳清？' }),
          button('標示為已繳清', 'btn-tinted', () => {
            void save(policies().map((x) => (x.id === p.id ? { ...x, status: 'paid_up' as const } : x)), '已標示為已繳清').then((ok) => ok && render());
          }),
        ])
      );
    }

    const actions = h('div', { className: 'ins-card-actions' });
    if (p.status === 'active') {
      const recordBtn = button('記錄這期保費', 'btn-primary', () => go({ kind: 'record', policyId: p.id }));
      recordBtn.dataset.action = 'record';
      put(actions, recordBtn);
    }
    const editBtn = button('編輯', 'btn-outline', () => go({ kind: 'edit', policyId: p.id }));
    editBtn.dataset.action = 'edit';
    const delBtn = button('刪除', 'btn-danger', () => {
      if (!window.confirm(`確定刪除保單「${p.name}」？已記錄的保費流水帳不會被刪除。`)) return;
      void save(policies().filter((x) => x.id !== p.id), '已刪除保單').then((ok) => ok && render());
    });
    put(actions, editBtn, delBtn);
    put(card, actions);
    return card;
  }

  // -------------------------------------------------------------------------
  // 新增／編輯保單
  // -------------------------------------------------------------------------
  function renderEdit(policyId: string | null): void {
    const snap = ctx.engine.getSnapshot();
    const existing = policyId ? policies().find((p) => p.id === policyId) : undefined;
    if (policyId && !existing) {
      go({ kind: 'list' });
      return;
    }
    const today = todayInTimeZone();
    const currencies = normalizeEnabledCurrencies(snap.settings.enabledCurrencies);
    if (existing && !currencies.includes(existing.currency)) currencies.push(existing.currency);
    const ledgers = getActiveLedgers(ctx).filter((l) => !ctx.engine.isLedgerReadOnly(l.id));
    const assets = snap.assetItems.filter(isInsuranceAsset);
    const accounts = snap.assetItems.filter(isPaymentAccount);
    const recurring = snap.recurringItems.filter((r) => !r.deletedAt);
    const sinking = snap.sinkingItems.filter((s) => !s.deletedAt);

    const form = document.createElement('form');
    form.className = 'ins-form';
    form.id = 'insurancePolicyForm';
    form.noValidate = true;
    put(root, h('div', { className: 'ins-section-title', text: existing ? `編輯保單：${existing.name}` : '新增保單' }), form);

    const nameInp = input('insName', 'text', existing?.name, '例如「OO 終身醫療」');
    nameInp.maxLength = 60;
    const insurerInp = input('insInsurer', 'text', existing?.insurer, '保險公司');
    insurerInp.maxLength = 40;
    const typeSel = select('insType', POLICY_TYPES.map((t) => [t, `${POLICY_TYPE_ICONS[t]} ${POLICY_TYPE_LABELS[t]}`]), existing?.policyType || 'medical');
    const insuredInp = input('insInsured', 'text', existing?.insured ?? '自己', '例如「自己」「媽媽」');
    insuredInp.maxLength = 20;
    const policyNoInp = input('insPolicyNo', 'text', existing?.policyNoMasked?.slice(4), '只填後 4 碼');
    policyNoInp.maxLength = 4;
    policyNoInp.pattern = '[0-9A-Za-z]{4}';
    policyNoInp.autocomplete = 'off';
    const premiumInp = input('insPremium', 'number', existing?.premium, '每期保費');
    const currencySel = select('insCurrency', currencies.map((c) => [c, c]), existing?.currency || 'TWD');
    const cycleSel = select('insCycle', PREMIUM_CYCLES.map((c) => [c, PREMIUM_CYCLE_LABELS[c]]), existing?.cycle || 'annual');
    const dueInp = input('insFirstDue', 'date', existing?.firstDueDate || today);
    const payYearsInp = input('insPayYears', 'number', existing?.payYears ?? '', '例如 20；留空 = 繳到保單結束');
    payYearsInp.step = '1';
    payYearsInp.inputMode = 'numeric';
    const maturityInp = input('insMaturity', 'date', existing?.maturityDate || '');
    const statusSel = select('insStatus', POLICY_STATUSES.map((s) => [s, POLICY_STATUS_LABELS[s]]), existing?.status || 'active');
    const remindInp = input('insRemindDays', 'number', existing?.remindDaysBefore ?? INSURANCE_DEFAULT_REMIND_DAYS);
    remindInp.step = '1';
    remindInp.inputMode = 'numeric';
    const accountSel = select('insAccount', [['', '不指定'], ...accounts.map((a): [string, string] => [a.id, `${a.isCreditCard ? '💳 ' : '🏦 '}${a.itemName}`])], existing?.linkedAccountId || '');
    const ledgerSel = select('insLedger', ledgers.map((l) => [l.id, l.name]), existing?.ledgerId || 'default');
    const assetSel = select('insLinkedAsset', [['', '不連結'], ...assets.map((a): [string, string] => [a.id, a.itemName])], existing?.linkedAssetId || '');
    const sinkingSel = select('insLinkedSinking', [['', '不連結'], ...sinking.map((s): [string, string] => [s.id, s.itemName])], existing?.linkedSinkingId || '');
    const recurringSel = select('insLinkedRecurring', [['', '不連結'], ...recurring.map((r): [string, string] => [r.id, `${r.itemName}（${r.type}・${r.cycle}）`])], existing?.linkedRecurringId || '');
    const noteInp = h('textarea', { id: 'insNote' });
    noteInp.maxLength = INSURANCE_NOTE_MAX;
    noteInp.rows = 3;
    noteInp.placeholder = '例如保障內容摘要';
    noteInp.value = existing?.note || '';

    // 從常態收支或大額攤提帶入
    if (!existing && (recurring.length || sinking.length)) {
      const importSel = select('insImportFrom', [
        ['', '從常態收支或大額攤提帶入…'],
        ...recurring.map((r): [string, string] => [`rec:${r.id}`, `常態收支：${r.itemName}`]),
        ...sinking.map((s): [string, string] => [`sink:${s.id}`, `大額攤提：${s.itemName}`]),
      ], '');
      importSel.addEventListener('change', () => {
        const [kind, id] = importSel.value.split(/:(.+)/);
        if (kind === 'rec') {
          const r = recurring.find((x) => x.id === id);
          if (!r) return;
          nameInp.value = r.itemName;
          premiumInp.value = String(r.amount);
          if (currencies.includes(r.currency || 'TWD')) currencySel.value = r.currency || 'TWD';
          cycleSel.value = r.cycle === '月繳' ? 'monthly' : r.cycle === '一次性' ? 'single' : 'annual';
          recurringSel.value = r.id;
          if (r.linkedAccountId && accounts.some((a) => a.id === r.linkedAccountId)) accountSel.value = r.linkedAccountId;
        } else if (kind === 'sink') {
          const s = sinking.find((x) => x.id === id);
          if (!s) return;
          nameInp.value = s.itemName;
          premiumInp.value = String(s.totalAmount);
          currencySel.value = 'TWD';
          cycleSel.value = s.repeatYearly ? 'annual' : 'single';
          sinkingSel.value = s.id;
        }
      });
      put(form, field('快速帶入', importSel, '帶入名稱、金額與連結，其餘欄位請再確認。'));
    }

    const row = (...nodes: HTMLDivElement[]) => h('div', { className: 'ins-form-row' }, nodes);
    put(form, 
      field('保單名稱 *', nameInp),
      row(field('保險公司', insurerInp), field('類型', typeSel)),
      row(field('被保險人', insuredInp), field('保單號碼（後 4 碼）', policyNoInp)),
      row(field('每期保費 *', premiumInp), field('幣別', currencySel)),
      row(field('繳費週期', cycleSel), field('繳費日 *', dueInp)),
      h('div', { className: 'muted ins-hint', text: '繳費日填第一期或任一已知期的日期，之後依週期推算（31 日遇小月以月底計）。' }),
      row(field('繳費年期', payYearsInp), field('滿期日', maturityInp)),
      row(field('狀態', statusSel), field('提前幾天提醒', remindInp, '0 = 不提醒；前 1 天另提醒一次')),
      row(field('預設扣款帳戶', accountSel), field('記錄保費的帳本', ledgerSel)),
      field('連結保價金資產', assetSel, assets.length ? undefined : '在「資產負債」新增「保單(保價金)」資產後即可連結。'),
      field('連結大額攤提', sinkingSel),
      field('連結常態收支', recurringSel, '常態收支自動入帳的類型是「固定支出」（建議分類「保費」），「記錄這期保費」寫入的是「稅金與大額／保費」，兩者在統計上會分開。'),
      field('備註', noteInp)
    );

    const actions = h('div', { className: 'ins-form-actions' }, [
      button('取消', 'btn-outline', () => go({ kind: 'list' })),
      h('button', { className: 'btn btn-sm btn-primary', text: '儲存保單', type: 'submit', id: 'insuranceSaveBtn' }),
    ]);
    put(form, actions);

    let saving = false;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (saving) return;
      const policyNo = policyNoInp.value.trim();
      const draft: Record<string, unknown> = {
        id: existing?.id || crypto.randomUUID(),
        name: nameInp.value,
        insurer: insurerInp.value,
        policyType: typeSel.value,
        insured: insuredInp.value,
        policyNoMasked: policyNo || undefined,
        premium: premiumInp.value.trim() === '' ? NaN : Number(premiumInp.value),
        currency: currencySel.value,
        cycle: cycleSel.value as PremiumCycle,
        firstDueDate: dueInp.value,
        payYears: payYearsInp.value.trim() === '' ? null : Number(payYearsInp.value),
        maturityDate: maturityInp.value || null,
        status: statusSel.value,
        linkedAssetId: assetSel.value || null,
        linkedSinkingId: sinkingSel.value || null,
        linkedRecurringId: recurringSel.value || null,
        linkedAccountId: accountSel.value || null,
        ledgerId: ledgerSel.value || 'default',
        note: noteInp.value,
        remindDaysBefore: remindInp.value.trim() === '' ? INSURANCE_DEFAULT_REMIND_DAYS : Number(remindInp.value),
      };
      const current = policies();
      const next = existing
        ? current.map((p) => (p.id === existing.id ? (draft as unknown as InsurancePolicy) : p))
        : [...current, draft as unknown as InsurancePolicy];
      saving = true;
      void save(next, existing ? '已更新保單' : '已新增保單').then((ok) => {
        saving = false;
        if (ok) go({ kind: 'list' });
      });
    });
    window.setTimeout(() => nameInp.focus(), 0);
  }

  // -------------------------------------------------------------------------
  // 記錄這期保費（預填的記帳表單，確認後才寫入）
  // -------------------------------------------------------------------------
  function renderRecord(policyId: string): void {
    const snap = ctx.engine.getSnapshot();
    const p = policies().find((x) => x.id === policyId);
    if (!p) {
      go({ kind: 'list' });
      return;
    }
    const today = todayInTimeZone();
    const recorded = buildRecordedPremiumIndex(snap.cashflowLogs);
    const next = nextPremiumDue(p, today, snap.settings);
    const periods = listPremiumDueDates(p, addDaysYmd(today, -366), next?.date || today);
    if (next && !periods.includes(next.date)) periods.push(next.date);
    if (periods.length === 0) {
      showToast('這張保單目前沒有可記錄的期別。', 'error');
      go({ kind: 'list' });
      return;
    }
    // 預設：今天（含提醒期間）以前最近一期尚未記錄的；都記過了就選下一期
    const horizon = addDaysYmd(today, Math.max(p.remindDaysBefore ?? INSURANCE_DEFAULT_REMIND_DAYS, 0));
    const unrecorded = periods.filter((d) => !recorded.has(premiumPeriodKey(p.id, d)));
    const defaultPeriod = [...unrecorded].reverse().find((d) => d <= horizon) || unrecorded[0] || periods[periods.length - 1];

    const ledgers = getActiveLedgers(ctx).filter((l) => !ctx.engine.isLedgerReadOnly(l.id));
    const ledgerNames = new Map(getActiveLedgers(ctx).map((l) => [l.id, l.name]));
    const accounts = snap.assetItems.filter(isPaymentAccount);
    const sinkingValid = p.linkedSinkingId && snap.sinkingItems.some((s) => !s.deletedAt && s.id === p.linkedSinkingId);

    const form = document.createElement('form');
    form.className = 'ins-form';
    form.id = 'insuranceRecordForm';
    form.noValidate = true;
    put(root, h('div', { className: 'ins-section-title', text: `記錄保費：${p.name}` }), form);

    const periodSel = select('insRecPeriod', [...periods].reverse().map((d) => [
      d, `${d}${recorded.has(premiumPeriodKey(p.id, d)) ? '（已記錄）' : ''}`,
    ]), defaultPeriod);
    const dateInp = input('insRecDate', 'date', defaultPeriod <= today ? defaultPeriod : today);
    const amountInp = input('insRecAmount', 'number', p.premium);
    const itemInp = input('insRecItem', 'text', `${p.name} 保費`);
    itemInp.maxLength = 80;
    const accountSel = select('insRecAccount', [['', '不指定'], ...accounts.map((a): [string, string] => [a.id, `${a.isCreditCard ? '💳 ' : '🏦 '}${a.itemName}`])],
      p.linkedAccountId && accounts.some((a) => a.id === p.linkedAccountId) ? p.linkedAccountId : '');
    const ledgerSel = select('insRecLedger', ledgers.map((l) => [l.id, l.name]),
      ledgers.some((l) => l.id === p.ledgerId) ? p.ledgerId || 'default' : 'default');
    const noteInp = input('insRecNote', 'text', '');
    noteInp.maxLength = 200;
    const existingBox = h('div', { className: 'ins-existing', id: 'insRecExisting' });

    put(form, 
      h('div', { className: 'muted ins-hint', text: `類型「${CASHFLOW_TYPES.TAX_LARGE}」・分類「${INSURANCE_PREMIUM_CATEGORY}」・幣別 ${p.currency}${sinkingValid ? '・連結大額攤提' : ''}` }),
      field('期別（原定繳費日）', periodSel),
      existingBox,
      h('div', { className: 'ins-form-row' }, [field('付款日期', dateInp), field(`金額（${p.currency}）`, amountInp)]),
      field('品名', itemInp),
      h('div', { className: 'ins-form-row' }, [field('扣款帳戶', accountSel), field('帳本', ledgerSel)]),
      field('備註', noteInp),
      h('div', { className: 'muted ins-hint', text: '同一期只會記一次；付款日與原定繳費日不同也沒關係。要改記到其他帳本，請先刪除原紀錄再重新記錄。' })
    );
    const submitBtn = h('button', { className: 'btn btn-sm btn-primary', text: '確認記帳', type: 'submit', id: 'insuranceRecordSaveBtn' });
    put(form, h('div', { className: 'ins-form-actions' }, [button('取消', 'btn-outline', () => go({ kind: 'list' })), submitBtn]));

    const refreshExisting = (): void => {
      const log = recorded.get(premiumPeriodKey(p.id, periodSel.value));
      existingBox.replaceChildren();
      submitBtn.disabled = Boolean(log);
      if (!log) return;
      put(existingBox, 
        h('div', { text: `這一期已在「${ledgerNames.get(log.ledgerId || 'default') || '其他帳本'}」記錄（${log.date}，${fmtRaw(log.amount, log.currency, ctx.state.masked)}）。` }),
        button('開啟這筆紀錄', 'btn-tinted', () => openCashFlowEditModal(ctx, log))
      );
    };
    periodSel.addEventListener('change', () => {
      if (periodSel.value <= today) dateInp.value = periodSel.value;
      refreshExisting();
    });
    refreshExisting();

    let saving = false;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (saving) return;
      const due = periodSel.value;
      const amount = Number(amountInp.value);
      if (!dateInp.value || !Number.isFinite(amount) || amount <= 0) {
        showToast('請確認付款日期與大於 0 的金額', 'error');
        return;
      }
      const ledgerId = ledgerSel.value || 'default';
      let id: string;
      try {
        id = insurancePremiumRecordId(ledgerId, p.id, due);
      } catch (err) {
        showToast(err instanceof Error ? err.message : '無法產生紀錄 ID', 'error');
        return;
      }
      saving = true;
      void ctx.engine.addCashFlow({
        date: dateInp.value,
        type: CASHFLOW_TYPES.TAX_LARGE,
        category: INSURANCE_PREMIUM_CATEGORY,
        itemName: itemInp.value.trim() || `${p.name} 保費`,
        amount,
        currency: p.currency,
        note: noteInp.value.trim(),
        sinkingItemId: sinkingValid ? p.linkedSinkingId : null,
        linkedAccountId: accountSel.value || null,
        ledgerId,
      }, { id }).then((created) => {
        ctx.scheduleSync();
        ctx.renderAll();
        showToast(`已記錄保費：${created.itemName}（${fmtMoney(created.twdAmount, ctx.state.masked)}）`, 'success');
        go({ kind: 'list' });
      }).catch((err: unknown) => {
        showToast(err instanceof Error ? err.message : '寫入失敗', 'error');
      }).finally(() => {
        saving = false;
      });
    });
  }

  render();
}
