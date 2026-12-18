/**
 * v2.51.0: 電子發票載具 CSV 匯入精靈（lazy load，100% 本機解析與比對）。
 */
import { computeAllSavingsSummary } from '../../../shared/calculations';
import { CATEGORY_RULE_KEYWORD_MAX, CATEGORY_RULES_MAX } from '../../../shared/categoryRules';
import { ALL_CASHFLOW_TYPES, DEFAULT_LEDGER_ID } from '../../../shared/constants';
import { computeAllCreditCardsSummary } from '../../../shared/creditCard';
import type { AiCategoryPick } from '../../../shared/aiCategorize';
import {
  EINVOICE_AI_TYPES,
  EInvoiceFormatError,
  applyAiPicksToDrafts,
  buildEinvoiceAiItems,
  einvoiceAiKey,
  einvoiceRecordId,
  isEinvoiceAiEligible,
  findDuplicates,
  parseEInvoiceCsv,
  simplifySellerName,
  toCashFlowDraft,
  type DuplicateMatch,
  type EInvoiceDraft,
  type EInvoiceImportedEntry,
  type EInvoiceRecord,
  type EInvoiceSkippedLine,
} from '../../../shared/einvoice';
import { getEffectiveCategoriesForType, type CashFlowInputPayload } from '../../../shared/validation';
import { AiBatchError, canAiSuggestCategory, categorizeBatchByAi } from './aiCategorizeUi';
import { fmtMoney, openModal, showToast } from './helpers';
import { getActiveLedgers } from './ledgerUi';
import { getTodayYmd } from './logTab';
import type { UiContext } from './state';

type PreviewTab = 'new' | 'possible' | 'imported' | 'skipped';

interface RowState {
  record: EInvoiceRecord;
  draft: EInvoiceDraft;
  dup?: DuplicateMatch;
  selected: boolean;
  userEditedCategory: boolean;
  linkedAccountId?: string | null; // undefined = 跟隨全域帳戶設定
}

function buildCategoriesByType(ctx: UiContext): Record<string, string[]> {
  const custom = ctx.engine.getSnapshot().settings.customCategories;
  const map: Record<string, string[]> = {};
  for (const t of ALL_CASHFLOW_TYPES) {
    map[t] = getEffectiveCategoriesForType(t, custom);
  }
  return map;
}

function listAccountChoicesForLedger(ctx: UiContext, ledgerId: string): {
  defaultAccountId: string | null;
  options: Array<{ id: string | null; label: string }>;
} {
  const snap = ctx.engine.getSnapshot();
  const savings = computeAllSavingsSummary(
    snap.assetItems,
    snap.cashflowLogs,
    snap.savingsAdjustments || [],
    snap.settings,
    ledgerId
  );
  const cards = computeAllCreditCardsSummary(
    snap.assetItems,
    snap.cashflowLogs,
    snap.savingsAdjustments || [],
    snap.installmentPlans || [],
    snap.settings,
    ledgerId
  );
  const options: Array<{ id: string | null; label: string }> = [{ id: null, label: '不連動帳戶' }];
  for (const s of savings.accounts) {
    options.push({
      id: s.account.id,
      label: s.account.isDefaultSavings ? `${s.account.itemName}（預設活存）` : s.account.itemName,
    });
  }
  for (const c of cards.cards) {
    options.push({ id: c.card.id, label: `💳 ${c.card.itemName}` });
  }
  return {
    defaultAccountId: savings.defaultAccountId ?? null,
    options,
  };
}

export function openEinvoiceImportModal(ctx: UiContext): void {
  const body = openModal('匯入電子發票載具 CSV');
  body.classList.add('einv-modal');

  const root = document.createElement('div');
  root.className = 'einv-wrap';
  body.appendChild(root);

  const allLedgers = getActiveLedgers(ctx);
  const writableLedgers = allLedgers.filter((l) => l.myRole !== 'viewer');
  const ledgerNameById = new Map<string, string>(allLedgers.map((l) => [l.id, l.name]));

  let targetLedgerId = writableLedgers.some((l) => l.id === ctx.state.activeLedgerId)
    ? ctx.state.activeLedgerId
    : writableLedgers[0]?.id || DEFAULT_LEDGER_ID;
  let globalAccountId: string | null = listAccountChoicesForLedger(ctx, targetLedgerId).defaultAccountId;
  let dateFrom = '';
  let dateTo = '';
  let activeTab: PreviewTab = 'new';
  let fileName = '';
  let detectedFormat = '';
  let parseError: { message: string; preview: string[] } | null = null;
  let rawRecords: EInvoiceRecord[] = [];
  let skippedLines: EInvoiceSkippedLine[] = [];
  let rows: RowState[] = [];
  let importedHistory: Record<string, EInvoiceImportedEntry> = {};
  let lastBatch: { ids: string[]; ledgerId: string; importedAt: string; count: number } | null = null;
  let completedResult: { inserted: number; pending: number; ids: string[] } | null = null;
  let busy = false;
  // v2.72.0（Pkg AC2）：AI 分類結果依發票號碼記住，換帳本或建立規則重算草稿後再套回去
  const aiPicksByNo = new Map<string, AiCategoryPick>();
  let aiBusy = false;
  let fileSeq = 0;

  const loadLocalMeta = async () => {
    const [hist, batch] = await Promise.all([
      ctx.engine.getEinvoiceImportedHistory(),
      ctx.engine.getLastEinvoiceImportBatch(),
    ]);
    importedHistory = hist;
    lastBatch = batch;
    render();
  };

  function recomputeDraftsAndDuplicates(preserveManual = false): void {
    const snap = ctx.engine.getSnapshot();
    const rules = snap.settings.categoryRules || [];
    const categoriesByType = buildCategoriesByType(ctx);
    const prevByNo = new Map(rows.map((r) => [r.record.invoiceNo, r]));

    const drafts: EInvoiceDraft[] = rawRecords.map((rec) => {
      const nextDraft = toCashFlowDraft(rec, rules, {
        categoriesByType,
        historyLogs: snap.cashflowLogs,
        activeLedgerId: targetLedgerId,
        todayYmd: getTodayYmd(),
      });
      const prev = preserveManual ? prevByNo.get(rec.invoiceNo) : undefined;
      if (prev && prev.userEditedCategory) {
        return {
          ...nextDraft,
          type: prev.draft.type,
          category: prev.draft.category,
          categorySource: prev.draft.categorySource,
        };
      }
      return nextDraft;
    });

    const dups = findDuplicates(drafts, snap.cashflowLogs, {
      targetLedgerId,
      ledgerNameById,
      importedHistory,
    });

    rows = rawRecords.map((rec, idx) => {
      const draft = drafts[idx];
      const dup = dups.get(rec.invoiceNo);
      const prev = preserveManual ? prevByNo.get(rec.invoiceNo) : undefined;
      let selected: boolean;
      if (dup?.kind === 'exact') {
        selected = false;
      } else if (prev && prev.dup?.kind === dup?.kind) {
        selected = prev.selected;
      } else {
        selected = !dup; // 新項目預設勾選；可能重複與之前已刪除預設不勾選
      }
      return {
        record: rec,
        draft,
        dup,
        selected,
        userEditedCategory: prev?.userEditedCategory ?? false,
        linkedAccountId: prev?.linkedAccountId,
      };
    });
    reapplyAiPicks();
  }

  function reapplyAiPicks(): void {
    if (aiPicksByNo.size === 0) return;
    const picks: AiCategoryPick[] = [];
    rows.forEach((r, idx) => {
      const p = aiPicksByNo.get(r.record.invoiceNo);
      if (p) picks.push({ ...p, key: einvoiceAiKey(idx) });
    });
    rows = applyAiPicksToDrafts(rows, picks);
  }

  /** 目前日期範圍內、可以交給 AI 的列 */
  function aiEligibleRows(): RowState[] {
    return filteredRows().filter(isEinvoiceAiEligible);
  }

  async function handleAiCategorize(): Promise<void> {
    if (aiBusy || busy) return;
    const visible = new Set(aiEligibleRows());
    const items = buildEinvoiceAiItems(rows).filter((it) => visible.has(rows[Number(it.key.slice(1))]));
    if (items.length === 0) return;
    const noByKey = new Map(items.map((it) => [it.key, rows[Number(it.key.slice(1))].record.invoiceNo]));
    const seq = fileSeq;
    aiBusy = true;
    render();
    let picks: AiCategoryPick[] = [];
    let failure: AiBatchError | null = null;
    try {
      picks = await categorizeBatchByAi(items, EINVOICE_AI_TYPES, buildCategoriesByType(ctx));
    } catch (err) {
      failure = err instanceof AiBatchError ? err : new AiBatchError('AI 分類失敗', [], false);
      picks = failure.partial;
    } finally {
      aiBusy = false;
    }
    if (seq !== fileSeq) return; // 請求期間換了檔案
    for (const p of picks) {
      const no = noByKey.get(p.key);
      if (no && p.level !== 'none') aiPicksByNo.set(no, p);
    }
    reapplyAiPicks();
    const asked = new Set(picks.map((p) => noByKey.get(p.key)));
    const auto = rows.filter((r) => asked.has(r.record.invoiceNo) && r.draft.categorySource === 'ai' && !r.userEditedCategory).length;
    const suggest = rows.filter((r) => asked.has(r.record.invoiceNo) && r.draft.categorySource === 'unclassified' && r.draft.aiCandidates?.length).length;
    const none = picks.length - auto - suggest;
    if (failure) {
      showToast(
        failure.quota ? '今天的 AI 分類次數用完了，剩下的請手動選分類' : `AI 分類失敗：${failure.message}`,
        'error'
      );
    } else {
      const parts = [`AI 分好 ${auto} 筆`];
      if (suggest) parts.push(`${suggest} 筆列出候選`);
      if (none > 0) parts.push(`${none} 筆猜不出來`);
      showToast(parts.join('，'), 'success');
    }
    render();
  }

  function filteredRows(): RowState[] {
    return rows.filter((r) => {
      if (dateFrom && r.draft.date < dateFrom) return false;
      if (dateTo && r.draft.date > dateTo) return false;
      return true;
    });
  }

  function bucketOf(r: RowState): PreviewTab {
    if (!r.dup) return 'new';
    if (r.dup.kind === 'possible') return 'possible';
    return 'imported';
  }

  async function handleUndoBatch(ids: string[]): Promise<void> {
    if (busy || !ids.length) return;
    busy = true;
    try {
      const removed = await ctx.engine.deleteCashFlowBatch(ids);
      await ctx.engine.clearLastEinvoiceImportBatch();
      lastBatch = null;
      completedResult = null;
      ctx.scheduleSync();
      ctx.renderAll();
      if (rawRecords.length > 0) recomputeDraftsAndDuplicates(false);
      showToast(`已復原並刪除 ${removed} 筆匯入發票`, 'success');
      render();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '復原失敗', 'error');
    } finally {
      busy = false;
    }
  }

  async function handleFileSelected(file: File): Promise<void> {
    parseError = null;
    completedResult = null;
    fileName = file.name;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const parsed = parseEInvoiceCsv(bytes);
      rawRecords = parsed.records;
      skippedLines = parsed.skipped;
      fileSeq += 1;
      aiPicksByNo.clear();
      detectedFormat = parsed.format;
      dateFrom = '';
      dateTo = '';
      recomputeDraftsAndDuplicates(false);
      const hasNew = rows.some((r) => !r.dup);
      activeTab = hasNew ? 'new' : rows.some((r) => r.dup?.kind === 'possible') ? 'possible' : 'imported';
      render();
    } catch (err) {
      rawRecords = [];
      skippedLines = [];
      rows = [];
      if (err instanceof EInvoiceFormatError) {
        parseError = { message: err.message, preview: err.detectedPreview };
      } else {
        parseError = { message: err instanceof Error ? err.message : '無法解析檔案', preview: [] };
      }
      render();
    }
  }

  async function handleCommitImport(): Promise<void> {
    if (busy) return;
    const chosen = filteredRows().filter((r) => r.selected && r.dup?.kind !== 'exact');
    if (chosen.length === 0) {
      showToast('請先勾選至少一筆要匯入的發票', 'error');
      return;
    }
    busy = true;
    render();
    try {
      const payloads: CashFlowInputPayload[] = chosen.map((r) => ({
        date: r.draft.date,
        type: r.draft.type,
        category: r.draft.category,
        itemName: r.draft.itemName,
        amount: r.draft.amount,
        currency: 'TWD',
        note: r.draft.note,
        source: '匯入',
        ledgerId: targetLedgerId,
        linkedAccountId: r.linkedAccountId !== undefined ? r.linkedAccountId : globalAccountId,
      }));

      const created = await ctx.engine.addCashFlowBatch(payloads, {
        idFor: (_p, idx) => einvoiceRecordId(targetLedgerId, chosen[idx].draft.invoiceNo),
      });

      const nowIso = new Date().toISOString();
      await ctx.engine.recordEinvoiceImported(
        chosen.map((r) => ({
          invoiceNo: r.draft.invoiceNo,
          ledgerId: targetLedgerId,
          importedAt: nowIso,
        }))
      );
      const batchInfo = {
        ids: created.map((c) => c.id),
        ledgerId: targetLedgerId,
        importedAt: nowIso,
        count: created.length,
      };
      await ctx.engine.saveLastEinvoiceImportBatch(batchInfo);
      lastBatch = batchInfo;
      importedHistory = await ctx.engine.getEinvoiceImportedHistory();

      ctx.scheduleSync();
      ctx.renderAll();

      const pending = ctx.engine.getStatus().pendingCount || 0;
      completedResult = { inserted: created.length, pending, ids: batchInfo.ids };
      recomputeDraftsAndDuplicates(false);
      showToast(`已匯入 ${created.length} 筆電子發票`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '批次匯入失敗', 'error');
    } finally {
      busy = false;
      render();
    }
  }

  function render(): void {
    root.innerHTML = '';

    // 0. 復原最近一次匯入（24 小時內）
    if (lastBatch && !completedResult) {
      const undoBar = document.createElement('div');
      undoBar.className = 'einv-banner';
      const txt = document.createElement('span');
      txt.textContent = `最近一次匯入了 ${lastBatch.count} 筆發票（24 小時內可復原）`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-outline btn-sm';
      btn.textContent = '復原上次匯入';
      btn.disabled = busy;
      btn.addEventListener('click', () => {
        if (lastBatch && confirm(`確定要刪除上次匯入的 ${lastBatch.count} 筆發票紀錄嗎？`)) {
          void handleUndoBatch(lastBatch.ids);
        }
      });
      undoBar.appendChild(txt);
      undoBar.appendChild(btn);
      root.appendChild(undoBar);
    }

    // 1. 選檔說明與檔案選擇器
    const pickCard = document.createElement('div');
    pickCard.className = 'einv-card';
    const guide = document.createElement('div');
    guide.className = 'muted einv-guide';
    guide.textContent =
      '請到財政部電子發票整合服務平台（einvoice.nat.gov.tw）登入載具 →「消費明細查詢」→ 下載 CSV。檔案只在本機解析，不會上傳原始檔或紀錄載具號碼（上限 2 MB、2,000 張）。';
    pickCard.appendChild(guide);

    const fileRow = document.createElement('div');
    fileRow.className = 'einv-file-row';
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.id = 'einvoiceFileInput';
    fileInput.accept = '.csv,.txt,text/csv,text/plain';
    fileInput.style.display = 'none';
    fileInput.addEventListener('change', () => {
      const f = fileInput.files?.[0];
      fileInput.value = '';
      if (f) void handleFileSelected(f);
    });
    const pickBtn = document.createElement('button');
    pickBtn.type = 'button';
    pickBtn.id = 'einvoicePickFileBtn';
    pickBtn.className = 'btn btn-primary btn-sm';
    pickBtn.textContent = fileName ? '重新選擇 CSV 檔案' : '📄 選擇發票 CSV 檔案';
    pickBtn.disabled = busy;
    pickBtn.addEventListener('click', () => fileInput.click());
    fileRow.appendChild(fileInput);
    fileRow.appendChild(pickBtn);
    if (fileName) {
      const nameTag = document.createElement('span');
      nameTag.className = 'muted einv-filename';
      nameTag.textContent = `${fileName}${detectedFormat ? ` (${detectedFormat})` : ''}`;
      fileRow.appendChild(nameTag);
    }
    pickCard.appendChild(fileRow);
    root.appendChild(pickCard);

    if (parseError) {
      const errBox = document.createElement('div');
      errBox.className = 'einv-error';
      const msg = document.createElement('div');
      msg.textContent = parseError.message;
      errBox.appendChild(msg);
      if (parseError.preview.length > 0) {
        const pre = document.createElement('pre');
        pre.className = 'einv-preview-raw';
        pre.textContent = `偵測到的前 ${parseError.preview.length} 列欄位：\n${parseError.preview.join('\n')}`;
        errBox.appendChild(pre);
      }
      root.appendChild(errBox);
    }

    if (completedResult) {
      const doneCard = document.createElement('div');
      doneCard.className = 'einv-card einv-done';
      doneCard.id = 'einvoiceDoneBanner';
      const txt = document.createElement('div');
      txt.textContent = `✅ 已加入 ${completedResult.inserted} 筆，正在背景同步（剩 ${completedResult.pending} 筆）`;
      const undoBtn = document.createElement('button');
      undoBtn.type = 'button';
      undoBtn.id = 'einvoiceUndoBtn';
      undoBtn.className = 'btn btn-outline btn-sm';
      undoBtn.textContent = '復原這次匯入';
      undoBtn.disabled = busy;
      undoBtn.addEventListener('click', () => {
        if (completedResult) void handleUndoBatch(completedResult.ids);
      });
      doneCard.appendChild(txt);
      doneCard.appendChild(undoBtn);
      root.appendChild(doneCard);
    }

    if (rawRecords.length === 0 && skippedLines.length === 0) return;

    // 2. 設定：目標帳本、付款帳戶、日期篩選
    const cfgCard = document.createElement('div');
    cfgCard.className = 'einv-card';

    const cfgGrid = document.createElement('div');
    cfgGrid.className = 'row-2';

    const ledgerField = document.createElement('div');
    ledgerField.className = 'field';
    const ledgerLabel = document.createElement('label');
    ledgerLabel.className = 'section-label';
    ledgerLabel.textContent = '匯入帳本';
    const ledgerSel = document.createElement('select');
    ledgerSel.id = 'einvoiceLedgerSelect';
    for (const l of writableLedgers) {
      const opt = document.createElement('option');
      opt.value = l.id;
      opt.textContent = l.isShared ? `${l.name}（共同）` : l.name;
      if (l.id === targetLedgerId) opt.selected = true;
      ledgerSel.appendChild(opt);
    }
    ledgerSel.addEventListener('change', () => {
      targetLedgerId = ledgerSel.value;
      globalAccountId = listAccountChoicesForLedger(ctx, targetLedgerId).defaultAccountId;
      for (const r of rows) r.linkedAccountId = undefined;
      recomputeDraftsAndDuplicates(true);
      render();
    });
    ledgerField.appendChild(ledgerLabel);
    ledgerField.appendChild(ledgerSel);

    const accField = document.createElement('div');
    accField.className = 'field';
    const accLabel = document.createElement('label');
    accLabel.className = 'section-label';
    accLabel.textContent = '付款帳戶（套用到全部）';
    const accSel = document.createElement('select');
    accSel.id = 'einvoiceAccountSelect';
    const accChoices = listAccountChoicesForLedger(ctx, targetLedgerId);
    for (const o of accChoices.options) {
      const opt = document.createElement('option');
      opt.value = o.id ?? '';
      opt.textContent = o.label;
      if ((o.id ?? '') === (globalAccountId ?? '')) opt.selected = true;
      accSel.appendChild(opt);
    }
    accSel.addEventListener('change', () => {
      globalAccountId = accSel.value || null;
      render();
    });
    accField.appendChild(accLabel);
    accField.appendChild(accSel);

    cfgGrid.appendChild(ledgerField);
    cfgGrid.appendChild(accField);
    cfgCard.appendChild(cfgGrid);

    const dateGrid = document.createElement('div');
    dateGrid.className = 'row-2';
    const fromField = document.createElement('div');
    fromField.className = 'field';
    fromField.style.marginBottom = '0';
    const fromLabel = document.createElement('label');
    fromLabel.className = 'section-label';
    fromLabel.textContent = '開始日期（選填）';
    const fromInp = document.createElement('input');
    fromInp.type = 'date';
    fromInp.value = dateFrom;
    fromInp.addEventListener('change', () => {
      dateFrom = fromInp.value;
      render();
    });
    fromField.appendChild(fromLabel);
    fromField.appendChild(fromInp);

    const toField = document.createElement('div');
    toField.className = 'field';
    toField.style.marginBottom = '0';
    const toLabel = document.createElement('label');
    toLabel.className = 'section-label';
    toLabel.textContent = '結束日期（選填）';
    const toInp = document.createElement('input');
    toInp.type = 'date';
    toInp.value = dateTo;
    toInp.addEventListener('change', () => {
      dateTo = toInp.value;
      render();
    });
    toField.appendChild(toLabel);
    toField.appendChild(toInp);
    dateGrid.appendChild(fromField);
    dateGrid.appendChild(toField);
    cfgCard.appendChild(dateGrid);
    root.appendChild(cfgCard);

    // 3. 彙總與四個分頁
    const visible = filteredRows();
    const byTab: Record<Exclude<PreviewTab, 'skipped'>, RowState[]> = {
      new: [],
      possible: [],
      imported: [],
    };
    for (const r of visible) {
      const b = bucketOf(r);
      if (b !== 'skipped') byTab[b].push(r);
    }

    const selectedRows = visible.filter((r) => r.selected && r.dup?.kind !== 'exact');
    const selectedTotal = selectedRows.reduce((sum, r) => sum + r.draft.amount, 0);

    const summaryBar = document.createElement('div');
    summaryBar.className = 'einv-summary';
    const sumText = document.createElement('span');
    sumText.className = 'tnum';
    sumText.id = 'einvoiceSelectionSummary';
    sumText.textContent = `已勾選 ${selectedRows.length} 筆 · 合計 ${fmtMoney(selectedTotal, ctx.state.masked)}`;
    const commitBtn = document.createElement('button');
    commitBtn.type = 'button';
    commitBtn.id = 'einvoiceCommitBtn';
    commitBtn.className = 'btn btn-primary btn-sm';
    commitBtn.disabled = busy || selectedRows.length === 0;
    commitBtn.textContent = busy ? '寫入中…' : `確認匯入（${selectedRows.length} 筆）`;
    commitBtn.addEventListener('click', () => void handleCommitImport());
    summaryBar.appendChild(sumText);
    summaryBar.appendChild(commitBtn);
    root.appendChild(summaryBar);

    // v2.72.0（Pkg AC2）：未分類的列一次交給 AI（使用者按了才送出；只送店名）
    const aiCount = aiEligibleRows().length;
    if (aiCount > 0 && (aiBusy || canAiSuggestCategory())) {
      const aiBar = document.createElement('div');
      aiBar.className = 'einv-ai-bar';
      aiBar.id = 'einvoiceAiBar';
      const aiText = document.createElement('span');
      aiText.textContent = `未分類 ${aiCount} 筆`;
      const aiBtn = document.createElement('button');
      aiBtn.type = 'button';
      aiBtn.id = 'einvoiceAiCategorizeBtn';
      aiBtn.className = 'btn btn-outline btn-sm';
      aiBtn.disabled = aiBusy || busy;
      aiBtn.textContent = aiBusy ? '✨ AI 分類中…' : `✨ 用 AI 分類這 ${aiCount} 筆`;
      aiBtn.title = '只送出店名與你的分類名稱，不送金額與品項明細';
      aiBtn.addEventListener('click', () => void handleAiCategorize());
      aiBar.appendChild(aiText);
      aiBar.appendChild(aiBtn);
      root.appendChild(aiBar);
    }

    const tabsBar = document.createElement('div');
    tabsBar.className = 'seg-bar cols-4 einv-tabs';
    tabsBar.id = 'einvoicePreviewTabs';
    const tabDefs: Array<{ key: PreviewTab; label: string; count: number }> = [
      { key: 'new', label: '新項目', count: byTab.new.length },
      { key: 'possible', label: '可能重複', count: byTab.possible.length },
      { key: 'imported', label: '已匯入過', count: byTab.imported.length },
      { key: 'skipped', label: '已略過', count: skippedLines.length },
    ];
    for (const td of tabDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'seg-btn' + (activeTab === td.key ? ' active' : '');
      btn.dataset.einvTab = td.key;
      btn.textContent = `${td.label} (${td.count})`;
      btn.addEventListener('click', () => {
        activeTab = td.key;
        render();
      });
      tabsBar.appendChild(btn);
    }
    root.appendChild(tabsBar);

    // 4. 分頁清單
    const listWrap = document.createElement('div');
    listWrap.className = 'einv-list';
    listWrap.id = 'einvoicePreviewList';
    const categoriesByType = buildCategoriesByType(ctx);

    if (activeTab === 'skipped') {
      if (skippedLines.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'muted einv-empty';
        empty.textContent = '沒有略過的發票或資料列。';
        listWrap.appendChild(empty);
      } else {
        for (const sk of skippedLines) {
          const item = document.createElement('div');
          item.className = 'einv-row is-skipped';
          item.textContent = `第 ${sk.line} 列${sk.invoiceNo ? ` [${sk.invoiceNo}]` : ''}：${sk.reason}`;
          listWrap.appendChild(item);
        }
      }
    } else {
      const tabRows = byTab[activeTab];
      if (tabRows.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'muted einv-empty';
        empty.textContent = '這個分頁沒有項目。';
        listWrap.appendChild(empty);
      } else {
        for (const r of tabRows) {
          const isExact = r.dup?.kind === 'exact';
          const row = document.createElement('div');
          row.className = 'einv-row' + (isExact ? ' is-locked' : '');

          const head = document.createElement('div');
          head.className = 'einv-row-head';

          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = r.selected;
          cb.disabled = isExact || busy;
          cb.addEventListener('change', () => {
            r.selected = cb.checked;
            render();
          });

          const dateSpan = document.createElement('span');
          dateSpan.className = 'tnum einv-date';
          dateSpan.textContent = r.draft.date;

          const nameSpan = document.createElement('strong');
          nameSpan.className = 'einv-name';
          nameSpan.textContent = r.draft.itemName;

          const amtSpan = document.createElement('span');
          amtSpan.className = 'tnum einv-amt';
          amtSpan.textContent = fmtMoney(r.draft.amount, ctx.state.masked);

          head.appendChild(cb);
          head.appendChild(dateSpan);
          head.appendChild(nameSpan);
          head.appendChild(amtSpan);
          row.appendChild(head);

          const meta = document.createElement('div');
          meta.className = 'einv-row-meta';

          const catSel = document.createElement('select');
          catSel.className = 'einv-cat-select';
          catSel.disabled = isExact || busy;
          const cats = categoriesByType[r.draft.type] || [];
          for (const c of cats) {
            const opt = document.createElement('option');
            opt.value = c;
            opt.textContent = c;
            if (c === r.draft.category) opt.selected = true;
            catSel.appendChild(opt);
          }
          catSel.addEventListener('change', () => {
            r.draft.category = catSel.value;
            r.userEditedCategory = true;
            render();
          });
          meta.appendChild(catSel);

          const badge = document.createElement('span');
          badge.className = 'badge einv-src-badge';
          badge.textContent =
            r.draft.categorySource === 'rule'
              ? '📌 規則'
              : r.draft.categorySource === 'history'
                ? '🕘 歷史'
                : r.draft.categorySource === 'ai'
                  ? '✨ AI'
                  : '❔ 待分類';
          meta.appendChild(badge);

          // AI 分類的列也可以存成規則（使用者自己按，AI 猜的結果不會自動變成規則）
          if (!isExact && (r.draft.categorySource === 'unclassified' || r.draft.categorySource === 'ai')) {
            const makeRuleBtn = document.createElement('button');
            makeRuleBtn.type = 'button';
            makeRuleBtn.className = 'btn btn-outline btn-sm';
            makeRuleBtn.textContent = r.draft.categorySource === 'ai' ? '存成規則' : '建立規則';
            makeRuleBtn.addEventListener('click', async () => {
              const kw = (simplifySellerName(r.draft.sellerName) || r.draft.itemName)
                .trim()
                .slice(0, CATEGORY_RULE_KEYWORD_MAX);
              if (!kw) return;
              const current = [...(ctx.engine.getSnapshot().settings.categoryRules || [])];
              if (current.length >= CATEGORY_RULES_MAX) {
                showToast(`規則已達上限 ${CATEGORY_RULES_MAX} 條`, 'error');
                return;
              }
              try {
                current.push({
                  id: crypto.randomUUID(),
                  keyword: kw,
                  field: 'any',
                  type: r.draft.type,
                  category: r.draft.category,
                  enabled: true,
                });
                await ctx.engine.saveCategoryRules(current);
                ctx.scheduleSync();
                recomputeDraftsAndDuplicates(true);
                showToast(`已建立規則「${kw} → ${r.draft.category}」並套用整批`, 'success');
                render();
              } catch (err) {
                showToast(err instanceof Error ? err.message : '建立規則失敗', 'error');
              }
            });
            meta.appendChild(makeRuleBtn);
          }
          row.appendChild(meta);

          // AI 不太確定：列出候選，點一下套用
          if (!isExact && r.draft.categorySource === 'unclassified' && !r.userEditedCategory && r.draft.aiCandidates?.length) {
            const sug = document.createElement('div');
            sug.className = 'einv-ai-suggest';
            const lead = document.createElement('span');
            lead.className = 'muted';
            lead.textContent = '✨ 是不是：';
            sug.appendChild(lead);
            for (const c of r.draft.aiCandidates) {
              const chip = document.createElement('button');
              chip.type = 'button';
              chip.className = 'chip-btn sm einv-ai-candidate';
              chip.textContent = c.type === r.draft.type ? c.category : `${c.category}（${c.type}）`;
              chip.addEventListener('click', () => {
                r.draft = { ...r.draft, type: c.type, category: c.category, categorySource: 'ai' };
                r.userEditedCategory = true;
                render();
              });
              sug.appendChild(chip);
            }
            row.appendChild(sug);
          }

          if (r.dup) {
            const dupLine = document.createElement('div');
            dupLine.className = 'einv-dup-note';
            if (r.dup.kind === 'exact') {
              dupLine.textContent = `🔒 已匯入過：${r.dup.reason}（一張發票只存在一個帳本；若要換帳本請先刪除原紀錄再重新匯入）`;
            } else if (r.dup.kind === 'deleted_previously') {
              dupLine.textContent = `♻️ ${r.dup.reason}（預設不勾選，勾選即可重新匯入到目前所選帳本）`;
            } else {
              dupLine.textContent = `⚠️ ${r.dup.reason}（預設不勾選，確認非重複可手動勾選）`;
            }
            row.appendChild(dupLine);
          }

          listWrap.appendChild(row);
        }
      }
    }
    root.appendChild(listWrap);
  }

  render();
  void loadLocalMeta();
}
