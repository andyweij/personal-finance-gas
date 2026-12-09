/**
 * v2.56.0 (Pkg E §4): 股利二代健保補充保費與綜合所得稅試算彈窗（按需載入）。
 *
 * 設計重點：
 * - 100% 離線確定性試算（純函式來自 shared/dividendTax.ts 與 shared/taxRules.ts）
 * - 畫面固定標示「試算僅供參考」及套用之稅制年度與核對日期（IT-3、IT-4）
 * - 隱私遮罩開啟時所有金額一律遮蔽，只顯示百分比與筆數（IT-1）
 */
import {
  computeDividendTaxReport,
  normalizeTaxProfile,
  resolveInitialTaxIncomeYear,
  validateTaxProfileInput,
  type DividendTaxReport,
  type IncomeSourceReason,
} from '../../../shared/dividendTax';
import { getDatePartsInTimeZone, todayInTimeZone } from '../../../shared/dates';
import { toRocYear } from '../../../shared/taxRules';
import type { TaxProfile } from '../../../shared/types';
import { fmtMoney, fmtPct, openModal, showToast } from './helpers';
import { getActiveLedgers } from './ledgerUi';
import type { UiContext } from './state';

function describeUnconfirmedReason(reason: IncomeSourceReason): string {
  switch (reason) {
    case 'contradictory_detail':
      return '備註同時含國內與海外標記，資料互相矛盾';
    case 'contradictory_asset':
      return '資產市場分類與代號／名稱（如 KY 股）不一致';
    case 'unlinked_cashflow':
      return '未連動持股的流水帳且未註明所得來源';
    case 'unknown_asset':
    default:
      return '找不到對應持股（可能已刪除）或無法辨識國內／海外來源，可在配息備註註明「國內股利」或「海外所得」';
  }
}

export function openDividendTaxModal(ctx: UiContext, initialYear?: number): void {
  const body = openModal('💰 股利稅務試算');
  const todayYmd = todayInTimeZone();
  const currentYear = getDatePartsInTimeZone(new Date()).year;
  const savedProfile = normalizeTaxProfile(ctx.engine.getSnapshot().settings.taxProfile);

  // Working draft state (allows instant preview before saving to settings)
  const draft: {
    incomeYear: number;
    netIncomeRaw: string;
    nhiExempt: boolean;
    householdNote: string;
    useCustomLedgers: boolean;
    customLedgerIds: Set<string>;
  } = {
    incomeYear: resolveInitialTaxIncomeYear(currentYear, initialYear, savedProfile.incomeYear),
    netIncomeRaw:
      savedProfile.netIncomeExDividendTwd !== undefined && savedProfile.netIncomeExDividendTwd !== null
        ? String(savedProfile.netIncomeExDividendTwd)
        : '',
    nhiExempt: Boolean(savedProfile.nhiExempt),
    householdNote: savedProfile.householdNote || '',
    useCustomLedgers: Boolean(savedProfile.includeLedgerIds && savedProfile.includeLedgerIds.length > 0),
    customLedgerIds: new Set(savedProfile.includeLedgerIds || []),
  };

  const root = document.createElement('div');
  root.className = 'dividend-tax-modal';
  root.id = 'dividendTaxModalContent';
  body.appendChild(root);

  // 注意：刻意不將瀏覽用的 incomeYear 存進 TaxProfile，避免跨年後開啟一直停在舊年度（Review #5）
  const buildDraftProfile = (): TaxProfile => {
    const out: TaxProfile = {};
    const trimmedIncome = draft.netIncomeRaw.trim();
    if (trimmedIncome !== '') {
      const n = Number(trimmedIncome);
      if (Number.isFinite(n) && n >= 0) {
        out.netIncomeExDividendTwd = Math.round(n);
      }
    } else {
      out.netIncomeExDividendTwd = null;
    }
    const note = draft.householdNote.trim();
    if (note) out.householdNote = note;
    if (draft.nhiExempt) out.nhiExempt = true;
    if (draft.useCustomLedgers && draft.customLedgerIds.size > 0) {
      out.includeLedgerIds = Array.from(draft.customLedgerIds);
    }
    return out;
  };

  const render = (): void => {
    const snap = ctx.engine.getSnapshot();
    const masked = ctx.state.masked;
    const ledgers = getActiveLedgers(ctx);
    const activeProfile = buildDraftProfile();
    const emptyCustomLedgers = draft.useCustomLedgers && draft.customLedgerIds.size === 0;

    const report: DividendTaxReport = computeDividendTaxReport({
      assets: snap.assetItems,
      stockTransactions: snap.stockTransactions || [],
      cashflowLogs: snap.cashflowLogs,
      ledgers,
      fxSource: snap.settings,
      incomeYear: draft.incomeYear,
      referenceDateYmd: todayYmd,
      taxProfile: activeProfile,
      archivedAssets: ctx.engine.getDeletedStockMeta(),
      ...(draft.useCustomLedgers ? { selectedLedgerIds: Array.from(draft.customLedgerIds) } : {}),
    });

    // Build year options: available years + currentYear + currentYear - 1
    const yearSet = new Set<number>([...report.availableYears, currentYear, currentYear - 1, draft.incomeYear]);
    const yearOptions = Array.from(yearSet).sort((a, b) => b - a);

    root.replaceChildren();

    // 1. Mandatory Disclaimer + Tax Year Rule Badge (IT-3, IT-4)
    const disclaimer = document.createElement('div');
    disclaimer.className = 'dtax-disclaimer';
    const discLead = document.createElement('div');
    discLead.className = 'dtax-disclaimer-lead';
    discLead.textContent = '試算僅供參考，實際稅額與補充保費以財政部及健保署核定為準。';
    const discMeta = document.createElement('div');
    discMeta.className = 'dtax-disclaimer-meta tnum';
    const ruleRoc = toRocYear(report.rules.incomeYear);
    discMeta.textContent = `套用 ${report.rules.incomeYear} 年度（民國 ${ruleRoc} 年度）稅制 · 核對日期 ${report.rules.verifiedAt}`;
    disclaimer.appendChild(discLead);
    disclaimer.appendChild(discMeta);

    if (report.isFallbackRules) {
      const fb = document.createElement('div');
      fb.className = 'dtax-fallback-warn';
      fb.textContent = `⚠️ 尚無 ${report.incomeYear} 年度官方公告設定，目前使用 ${report.rules.incomeYear} 年度（民國 ${ruleRoc} 年度）稅制估算。`;
      disclaimer.appendChild(fb);
    }

    const srcDetails = document.createElement('details');
    srcDetails.className = 'dtax-source-details';
    const srcSum = document.createElement('summary');
    srcSum.textContent = '查看稅制參數與公告出處';
    const srcBody = document.createElement('div');
    srcBody.className = 'dtax-source-body tnum';
    srcBody.textContent =
      `股利合併可抵減 ${fmtPct(report.rules.dividendCreditRate * 100, 1)}（上限 ${fmtMoney(report.rules.dividendCreditCap, false)}）、` +
      `分開計稅 ${fmtPct(report.rules.separateDividendRate * 100, 0)}、` +
      `二代健保補充保費 ${fmtPct(report.rules.nhiSupplementRate * 100, 2)}（單次達 ${fmtMoney(report.rules.nhiSingleThreshold, false)} 起扣，上限 ${fmtMoney(report.rules.nhiSingleCap, false)}）、` +
      `海外所得門檻 ${fmtMoney(report.rules.amtOverseasThreshold, false)}。出處：${report.rules.source}`;
    srcDetails.appendChild(srcSum);
    srcDetails.appendChild(srcBody);
    disclaimer.appendChild(srcDetails);
    root.appendChild(disclaimer);

    // 2. Controls & Profile Card
    const ctrlCard = document.createElement('div');
    ctrlCard.className = 'dtax-card';

    const topRow = document.createElement('div');
    topRow.className = 'dtax-ctrl-row';

    const yearWrap = document.createElement('div');
    yearWrap.className = 'field';
    yearWrap.style.marginBottom = '0';
    const yearLbl = document.createElement('label');
    yearLbl.className = 'section-label';
    yearLbl.htmlFor = 'dtaxYearSelect';
    yearLbl.textContent = '所得年度';
    const yearSel = document.createElement('select');
    yearSel.id = 'dtaxYearSelect';
    yearSel.className = 'tnum';
    for (const y of yearOptions) {
      const opt = document.createElement('option');
      opt.value = String(y);
      opt.textContent = `${y} 年（民國 ${toRocYear(y)} 年）`;
      if (y === draft.incomeYear) opt.selected = true;
      yearSel.appendChild(opt);
    }
    yearSel.addEventListener('change', () => {
      draft.incomeYear = Number(yearSel.value) || currentYear;
      render();
    });
    yearWrap.appendChild(yearLbl);
    yearWrap.appendChild(yearSel);

    const incWrap = document.createElement('div');
    incWrap.className = 'field';
    incWrap.style.marginBottom = '0';
    const incLbl = document.createElement('label');
    incLbl.className = 'section-label';
    incLbl.htmlFor = 'dtaxNetIncomeInput';
    incLbl.textContent = '不含股利之綜合所得淨額 (TWD)';
    const incInput = document.createElement('input');
    incInput.id = 'dtaxNetIncomeInput';
    incInput.type = masked ? 'password' : 'number';
    incInput.inputMode = 'numeric';
    incInput.min = '0';
    incInput.step = '10000';
    incInput.className = 'tnum';
    incInput.placeholder = masked ? '已遮蔽金額' : '可參考去年核定通知書（選填）';
    incInput.value = draft.netIncomeRaw;
    incInput.addEventListener('change', () => {
      draft.netIncomeRaw = incInput.value;
      render();
    });
    incWrap.appendChild(incLbl);
    incWrap.appendChild(incInput);

    topRow.appendChild(yearWrap);
    topRow.appendChild(incWrap);
    ctrlCard.appendChild(topRow);

    const noteWrap = document.createElement('div');
    noteWrap.className = 'field';
    noteWrap.style.margin = '10px 0 0';
    const noteLbl = document.createElement('label');
    noteLbl.className = 'section-label';
    noteLbl.htmlFor = 'dtaxHouseholdNote';
    noteLbl.textContent = '申報備註（選填）';
    const noteInput = document.createElement('input');
    noteInput.id = 'dtaxHouseholdNote';
    noteInput.type = 'text';
    noteInput.maxLength = 100;
    noteInput.placeholder = '例如：與配偶合併申報';
    noteInput.value = draft.householdNote;
    noteInput.addEventListener('input', () => {
      draft.householdNote = noteInput.value;
    });
    noteWrap.appendChild(noteLbl);
    noteWrap.appendChild(noteInput);
    ctrlCard.appendChild(noteWrap);

    const exemptLabel = document.createElement('label');
    exemptLabel.className = 'dtax-check-row';
    const exemptCheck = document.createElement('input');
    exemptCheck.type = 'checkbox';
    exemptCheck.id = 'dtaxNhiExempt';
    exemptCheck.checked = draft.nhiExempt;
    exemptCheck.addEventListener('change', () => {
      draft.nhiExempt = exemptCheck.checked;
      render();
    });
    exemptLabel.appendChild(exemptCheck);
    exemptLabel.appendChild(document.createTextNode('具免扣取二代健保補充保費身分（預估補充保費以 0 計算）'));
    ctrlCard.appendChild(exemptLabel);

    // Optional ledger scope selector when user has multiple ledgers
    if (ledgers.length > 1) {
      const ledgerBox = document.createElement('div');
      ledgerBox.className = 'dtax-ledger-scope';
      const scopeToggle = document.createElement('label');
      scopeToggle.className = 'dtax-check-row';
      const customCb = document.createElement('input');
      customCb.type = 'checkbox';
      customCb.checked = draft.useCustomLedgers;
      customCb.addEventListener('change', () => {
        draft.useCustomLedgers = customCb.checked;
        if (draft.useCustomLedgers && draft.customLedgerIds.size === 0) {
          for (const id of report.includedLedgerIds) draft.customLedgerIds.add(id);
        }
        render();
      });
      scopeToggle.appendChild(customCb);
      scopeToggle.appendChild(
        document.createTextNode('自訂計入帳本（未勾選＝依個人淨資產帳本範圍，預設排除他人共同帳本）')
      );
      ledgerBox.appendChild(scopeToggle);

      if (draft.useCustomLedgers) {
        const chipRow = document.createElement('div');
        chipRow.className = 'dtax-ledger-chips';
        for (const l of ledgers) {
          const chip = document.createElement('label');
          chip.className = 'dtax-ledger-chip';
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = draft.customLedgerIds.has(l.id);
          cb.addEventListener('change', () => {
            if (cb.checked) draft.customLedgerIds.add(l.id);
            else draft.customLedgerIds.delete(l.id);
            render();
          });
          chip.appendChild(cb);
          const sharedTag = l.isShared
            ? l.myRole === 'owner'
              ? '（共同）'
              : '（他人共同）'
            : '';
          chip.appendChild(document.createTextNode(`${l.name}${sharedTag}`));
          chipRow.appendChild(chip);
        }
        ledgerBox.appendChild(chipRow);

        if (emptyCustomLedgers) {
          const emptyWarn = document.createElement('div');
          emptyWarn.className = 'dtax-fallback-warn';
          emptyWarn.textContent = '⚠️ 請至少勾選 1 本帳本，或取消勾選「自訂計入帳本」以改回預設範圍。';
          ledgerBox.appendChild(emptyWarn);
        }
      }
      ctrlCard.appendChild(ledgerBox);
    }

    const actionsRow = document.createElement('div');
    actionsRow.className = 'dtax-ctrl-actions';
    const previewBtn = document.createElement('button');
    previewBtn.type = 'button';
    previewBtn.className = 'btn btn-outline btn-sm';
    previewBtn.textContent = '重新計算';
    previewBtn.addEventListener('click', () => {
      draft.netIncomeRaw = incInput.value;
      draft.householdNote = noteInput.value;
      render();
    });

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.id = 'dtaxSaveProfileBtn';
    saveBtn.className = 'btn btn-primary btn-sm';
    saveBtn.textContent = '儲存試算設定';
    saveBtn.disabled = emptyCustomLedgers;
    saveBtn.addEventListener('click', async () => {
      if (draft.useCustomLedgers && draft.customLedgerIds.size === 0) {
        showToast('請至少勾選 1 本帳本，或取消「自訂計入帳本」', 'error');
        return;
      }
      draft.netIncomeRaw = incInput.value;
      draft.householdNote = noteInput.value;
      if (draft.netIncomeRaw.trim() !== '') {
        const num = Number(draft.netIncomeRaw.trim());
        if (!Number.isFinite(num) || num < 0) {
          showToast('不含股利的綜合所得淨額請輸入大於等於 0 的數字', 'error');
          return;
        }
      }
      try {
        const toSave = validateTaxProfileInput(buildDraftProfile());
        saveBtn.disabled = true;
        await ctx.engine.saveTaxProfile(toSave);
        ctx.scheduleSync();
        showToast('已儲存股利稅務試算設定', 'success');
        render();
      } catch (err) {
        showToast(err instanceof Error ? err.message : '儲存失敗', 'error');
      } finally {
        saveBtn.disabled = draft.useCustomLedgers && draft.customLedgerIds.size === 0;
      }
    });

    actionsRow.appendChild(previewBtn);
    actionsRow.appendChild(saveBtn);
    ctrlCard.appendChild(actionsRow);
    root.appendChild(ctrlCard);

    // 3. Scope & Data Quality Notices
    const scopeBox = document.createElement('div');
    scopeBox.className = 'dtax-scope-box';
    const scopeLine = document.createElement('div');
    scopeLine.className = 'dtax-scope-line tnum';
    scopeLine.textContent =
      `試算範圍：${report.incomeYear} 年度截至 ${report.referenceDateYmd} 已發放股利（共 ${report.overall.totalCount} 筆：` +
      `國內 ${report.domestic.totalCount} 筆、海外 ${report.overseas.totalCount} 筆` +
      `${report.unconfirmed.totalCount > 0 ? `、來源待確認 ${report.unconfirmed.totalCount} 筆` : ''}）`;
    scopeBox.appendChild(scopeLine);

    const includedSet = new Set(report.includedLedgerIds);
    const includedSharedNames = ledgers
      .filter((l) => l.isShared && includedSet.has(l.id))
      .map((l) => l.name);

    const hints: string[] = [];
    if (includedSharedNames.length > 0) {
      hints.push(`目前計入共同帳本：${includedSharedNames.join('、')}（請確認其中股利皆屬本人申報戶所得）`);
    }
    if (report.domestic.feeCheckCount > 0) {
      hints.push(`${report.domestic.feeCheckCount} 筆已扣金額待確認（紀錄扣費與預估補充保費相差超過 1 元）`);
    }
    if (report.domestic.netOnlyCount > 0) {
      hints.push(`${report.domestic.netOnlyCount} 筆國內股利只有淨額（無扣費明細）`);
    }
    if (report.unconfirmed.totalCount > 0) {
      hints.push(`${report.unconfirmed.totalCount} 筆所得來源待確認（暫不計入綜所稅、補充保費與海外所得門檻）`);
    }
    if (report.excludedFutureCount > 0) {
      hints.push(`已略過 ${report.excludedFutureCount} 筆尚未到給付日的紀錄（本版僅試算已發放股利）`);
    }
    if (report.hasDomesticEtf) {
      hints.push('ETF 的實際扣費與可抵減稅額以發放通知為準，本試算可能偏高');
    }
    if (report.hasEstimatedFx) {
      hints.push('未連動流水帳之外幣配息改以現行設定匯率換算');
    }

    if (hints.length > 0) {
      const ul = document.createElement('ul');
      ul.className = 'dtax-hints-list';
      for (const h of hints) {
        const li = document.createElement('li');
        li.textContent = h;
        ul.appendChild(li);
      }
      scopeBox.appendChild(ul);
    }
    root.appendChild(scopeBox);

    // 4. NHI Supplementary Premium Summary Card
    const nhiCard = document.createElement('div');
    nhiCard.className = 'dtax-card';
    const nhiHead = document.createElement('div');
    nhiHead.className = 'dtax-section-title';
    nhiHead.textContent = '二代健保補充保費彙整（國內股利）';
    nhiCard.appendChild(nhiHead);

    const kpiGrid = document.createElement('div');
    kpiGrid.className = 'nw-detail-grid tnum';
    const nhiKpis: Array<[string, string, string]> = [
      ['國內股利毛額', fmtMoney(report.domestic.totalGrossTwd, masked), ''],
      [
        report.nhiExempt ? '預估補充保費（免扣）' : '預估補充保費',
        fmtMoney(report.domestic.totalEstimatedNhiTwd, masked),
        report.domestic.totalEstimatedNhiTwd > 0 ? 'neg' : '',
      ],
      ['已確認扣取', fmtMoney(report.domestic.totalConfirmedNhiTwd, masked), ''],
    ];
    for (const [k, v, cls] of nhiKpis) {
      const cell = document.createElement('div');
      cell.className = 'nw-detail-cell';
      const kl = document.createElement('span');
      kl.className = 'ledger-summary-k';
      kl.textContent = k;
      const vl = document.createElement('strong');
      vl.className = 'ledger-summary-v' + (cls ? ` ${cls}` : '');
      vl.textContent = v;
      cell.appendChild(kl);
      cell.appendChild(vl);
      kpiGrid.appendChild(cell);
    }
    nhiCard.appendChild(kpiGrid);
    root.appendChild(nhiCard);

    // 5. Income Tax Comparison Card
    const taxCard = document.createElement('div');
    taxCard.className = 'dtax-card';
    const taxHead = document.createElement('div');
    taxHead.className = 'dtax-section-title';
    taxHead.textContent = '綜所稅計稅方式試算比較（國內股利）';
    taxCard.appendChild(taxHead);

    if (!report.incomeTax) {
      const emptyTax = document.createElement('div');
      emptyTax.className = 'dtax-empty-hint';
      emptyTax.textContent = '填入不含股利的綜合所得淨額後才能試算合併計稅與分開計稅比較。';
      taxCard.appendChild(emptyTax);
    } else {
      const cmp = report.incomeTax;
      const cmpGrid = document.createElement('div');
      cmpGrid.className = 'dtax-compare-grid tnum';

      // Combined card
      const combBox = document.createElement('div');
      combBox.className = 'dtax-compare-box' + (cmp.recommended === 'combined' ? ' recommended' : '');
      const combTitle = document.createElement('div');
      combTitle.className = 'dtax-compare-title';
      combTitle.textContent =
        cmp.recommended === 'combined' ? '✅ 合併計稅（較省）' : '合併計稅（8.5% 抵減）';
      const combVal = document.createElement('div');
      combVal.className = 'dtax-compare-val';
      combVal.textContent = cmp.combined.isRefund
        ? `可退稅 ${fmtMoney(Math.abs(cmp.combined.taxPayableTwd), masked)}`
        : fmtMoney(cmp.combined.taxPayableTwd, masked);
      if (cmp.combined.isRefund) combVal.style.color = 'var(--pos)';
      const combDetail = document.createElement('div');
      combDetail.className = 'dtax-compare-detail muted';
      combDetail.textContent =
        `合併級距 ${fmtPct(cmp.combined.marginalRate * 100, 0)} · ` +
        `累進稅 ${fmtMoney(cmp.combined.progressiveTaxTwd, masked)} − 抵減 ${fmtMoney(cmp.combined.dividendCreditTwd, masked)}` +
        `${cmp.combined.creditCapped ? '（已達上限）' : ''}`;
      combBox.appendChild(combTitle);
      combBox.appendChild(combVal);
      combBox.appendChild(combDetail);

      // Separate card
      const sepBox = document.createElement('div');
      sepBox.className = 'dtax-compare-box' + (cmp.recommended === 'separate' ? ' recommended' : '');
      const sepTitle = document.createElement('div');
      sepTitle.className = 'dtax-compare-title';
      sepTitle.textContent =
        cmp.recommended === 'separate'
          ? `✅ 分開計稅 ${fmtPct(report.rules.separateDividendRate * 100, 0)}（較省）`
          : `分開計稅（單一 ${fmtPct(report.rules.separateDividendRate * 100, 0)}）`;
      const sepVal = document.createElement('div');
      sepVal.className = 'dtax-compare-val';
      sepVal.textContent = fmtMoney(cmp.separate.taxPayableTwd, masked);
      const sepDetail = document.createElement('div');
      sepDetail.className = 'dtax-compare-detail muted';
      sepDetail.textContent =
        `原所得稅 ${fmtMoney(cmp.separate.baseTaxTwd, masked)}（級距 ${fmtPct(cmp.separate.baseMarginalRate * 100, 0)}）` +
        `＋ 股利稅 ${fmtMoney(cmp.separate.dividendTaxTwd, masked)}`;
      sepBox.appendChild(sepTitle);
      sepBox.appendChild(sepVal);
      sepBox.appendChild(sepDetail);

      cmpGrid.appendChild(combBox);
      cmpGrid.appendChild(sepBox);
      taxCard.appendChild(cmpGrid);

      const recBar = document.createElement('div');
      recBar.className = 'dtax-recommend-bar tnum';
      if (cmp.recommended === 'equal') {
        recBar.textContent = '試算建議：兩種計稅方式應納稅額相同。';
      } else {
        const winner = cmp.recommended === 'combined' ? '合併計稅' : '分開計稅';
        recBar.textContent = `試算建議：「${winner}」較省 ${fmtMoney(cmp.savingsTwd, masked)}`;
      }
      taxCard.appendChild(recBar);

      const mofNote = document.createElement('div');
      mofNote.className = 'dtax-mof-note muted';
      mofNote.textContent =
        '實際申報時，財政部系統會自動幫你選擇對你有利的方式，本試算讓你提早知道大概的金額。';
      taxCard.appendChild(mofNote);
    }
    root.appendChild(taxCard);

    // 6. Domestic Dividend Breakdown Table
    const domCard = document.createElement('div');
    domCard.className = 'dtax-card';
    const domHead = document.createElement('div');
    domHead.className = 'dtax-section-title';
    domHead.textContent = `國內股利彙整（${report.domestic.byHolding.length} 檔 / ${report.domestic.totalCount} 筆）`;
    domCard.appendChild(domHead);

    if (report.domestic.byHolding.length === 0) {
      const emptyDom = document.createElement('div');
      emptyDom.className = 'dtax-empty-hint';
      emptyDom.textContent = `${report.incomeYear} 年度尚無已確認的國內現金股利紀錄。`;
      domCard.appendChild(emptyDom);
    } else {
      const tableWrap = document.createElement('div');
      tableWrap.className = 'dtax-table-wrap';
      const table = document.createElement('table');
      table.className = 'dtax-table tnum';
      const thead = document.createElement('thead');
      const hr = document.createElement('tr');
      for (const h of ['標的', '次數', '毛額', '已扣 / 預估保費']) {
        const th = document.createElement('th');
        th.textContent = h;
        hr.appendChild(th);
      }
      thead.appendChild(hr);
      table.appendChild(thead);

      const tbody = document.createElement('tbody');
      for (const row of report.domestic.byHolding) {
        const tr = document.createElement('tr');
        const tdName = document.createElement('td');
        const nameStrong = document.createElement('div');
        nameStrong.style.fontWeight = '600';
        nameStrong.textContent = row.ticker ? `${row.assetName} (${row.ticker})` : row.assetName;
        tdName.appendChild(nameStrong);
        if (row.isEtf || row.feeCheckCount > 0 || row.netOnlyCount > 0) {
          const tags = document.createElement('div');
          tags.className = 'dtax-row-tags';
          if (row.isEtf) {
            const b = document.createElement('span');
            b.className = 'dtax-tag';
            b.textContent = 'ETF';
            tags.appendChild(b);
          }
          if (row.feeCheckCount > 0) {
            const b = document.createElement('span');
            b.className = 'dtax-tag warn';
            b.textContent = `${row.feeCheckCount} 筆待確認`;
            tags.appendChild(b);
          }
          if (row.netOnlyCount > 0) {
            const b = document.createElement('span');
            b.className = 'dtax-tag';
            b.textContent = '僅淨額';
            tags.appendChild(b);
          }
          tdName.appendChild(tags);
        }

        const tdCount = document.createElement('td');
        tdCount.textContent = `${row.count}`;

        const tdGross = document.createElement('td');
        tdGross.textContent = fmtMoney(row.grossTwd, masked);

        const tdNhi = document.createElement('td');
        if (row.feeCheckCount > 0) {
          tdNhi.textContent = `紀錄 ${fmtMoney(row.feeTwd, masked)} / 預估 ${fmtMoney(row.estimatedNhiTwd, masked)}`;
        } else {
          tdNhi.textContent = `${fmtMoney(row.confirmedNhiTwd, masked)} / ${fmtMoney(row.estimatedNhiTwd, masked)}`;
        }

        tr.appendChild(tdName);
        tr.appendChild(tdCount);
        tr.appendChild(tdGross);
        tr.appendChild(tdNhi);
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      tableWrap.appendChild(table);
      domCard.appendChild(tableWrap);

      // Show explicit per-payout detail for feeCheck items so user can judge both numbers
      const checkItems = report.domestic.items.filter((i) => i.deductedNhiStatus === 'needs_check');
      if (checkItems.length > 0) {
        const det = document.createElement('details');
        det.className = 'dtax-sub-details';
        const sum = document.createElement('summary');
        sum.textContent = `檢視 ${checkItems.length} 筆「已扣金額待確認」明細`;
        det.appendChild(sum);
        const list = document.createElement('div');
        list.className = 'dtax-check-list tnum';
        for (const it of checkItems) {
          const itemRow = document.createElement('div');
          itemRow.className = 'dtax-check-item';
          itemRow.textContent =
            `${it.date} ${it.assetName}：毛額 ${fmtMoney(it.grossTwd, masked)}，` +
            `紀錄扣費 ${fmtMoney(it.feeTwd, masked)} vs 預估補充保費 ${fmtMoney(it.estimatedNhiTwd, masked)}`;
          list.appendChild(itemRow);
        }
        det.appendChild(list);
        domCard.appendChild(det);
      }
    }
    root.appendChild(domCard);

    // 7. Overseas / US Dividend Summary Card
    const ovCard = document.createElement('div');
    ovCard.className = 'dtax-card';
    const ovHead = document.createElement('div');
    ovHead.className = 'dtax-section-title';
    ovHead.textContent = `美股與海外股利摘要（${report.overseas.totalCount} 筆，不計入國內綜所稅與補充保費）`;
    ovCard.appendChild(ovHead);

    if (report.overseas.totalCount === 0) {
      const emptyOv = document.createElement('div');
      emptyOv.className = 'dtax-empty-hint';
      emptyOv.textContent = `${report.incomeYear} 年度無海外股利紀錄。`;
      ovCard.appendChild(emptyOv);
    } else {
      const ovGrid = document.createElement('div');
      ovGrid.className = 'nw-detail-grid tnum';
      const ovKpis: Array<[string, string]> = [
        ['海外股利總額', fmtMoney(report.overseas.totalGrossTwd, masked)],
        ['實領淨額', fmtMoney(report.overseas.totalNetTwd, masked)],
        [
          '美國預扣稅額',
          report.overseas.totalWithholdingTwd > 0
            ? fmtMoney(report.overseas.totalWithholdingTwd, masked)
            : report.overseas.unknownWithholdingCount > 0
              ? '僅有淨額'
              : fmtMoney(0, masked),
        ],
      ];
      for (const [k, v] of ovKpis) {
        const cell = document.createElement('div');
        cell.className = 'nw-detail-cell';
        const kl = document.createElement('span');
        kl.className = 'ledger-summary-k';
        kl.textContent = k;
        const vl = document.createElement('strong');
        vl.className = 'ledger-summary-v';
        vl.textContent = v;
        cell.appendChild(kl);
        cell.appendChild(vl);
        ovGrid.appendChild(cell);
      }
      ovCard.appendChild(ovGrid);

      if (report.overseas.amtAlert !== 'none') {
        const amtWarn = document.createElement('div');
        amtWarn.className = 'dtax-amt-warn tnum';
        amtWarn.textContent =
          report.overseas.amtAlert === 'exceeded'
            ? `⚠️ 全年海外股利已達最低稅負制申報門檻（${fmtMoney(report.overseas.amtThresholdTwd, masked)}），須留意是否應全數計入基本所得額（本工具不試算最低稅負）。`
            : `ℹ️ 全年海外股利已接近最低稅負制門檻（${fmtMoney(report.overseas.amtThresholdTwd, masked)}），請留意是否合併其他海外所得達門檻（本工具不試算最低稅負）。`;
        ovCard.appendChild(amtWarn);
      }

      const ovList = document.createElement('div');
      ovList.className = 'dtax-simple-list tnum';
      for (const h of report.overseas.byHolding) {
        const r = document.createElement('div');
        r.className = 'dtax-simple-row';
        const left = document.createElement('span');
        left.textContent = `${h.ticker ? `${h.assetName} (${h.ticker})` : h.assetName} · ${h.count} 筆`;
        const right = document.createElement('strong');
        right.textContent =
          h.withholdingTwd > 0
            ? `${fmtMoney(h.grossTwd, masked)}（預扣 ${fmtMoney(h.withholdingTwd, masked)}）`
            : `${fmtMoney(h.netTwd, masked)}（僅淨額）`;
        r.appendChild(left);
        r.appendChild(right);
        ovList.appendChild(r);
      }
      ovCard.appendChild(ovList);
    }
    root.appendChild(ovCard);

    // 8. Unconfirmed Source Section (shown only if any)
    if (report.unconfirmed.totalCount > 0) {
      const uncCard = document.createElement('div');
      uncCard.className = 'dtax-card dtax-card-warn';
      const uncHead = document.createElement('div');
      uncHead.className = 'dtax-section-title';
      uncHead.textContent = `所得來源待確認（${report.unconfirmed.totalCount} 筆，暫未計入上方稅額試算）`;
      uncCard.appendChild(uncHead);

      const uncList = document.createElement('div');
      uncList.className = 'dtax-simple-list tnum';
      for (const it of report.unconfirmed.items) {
        const r = document.createElement('div');
        r.className = 'dtax-simple-row';
        const left = document.createElement('div');
        const t1 = document.createElement('div');
        t1.style.fontWeight = '600';
        t1.textContent = `${it.date} · ${it.ticker ? `${it.assetName} (${it.ticker})` : it.assetName}`;
        const t2 = document.createElement('div');
        t2.className = 'muted';
        t2.style.fontSize = '11.5px';
        t2.textContent = describeUnconfirmedReason(it.reason);
        left.appendChild(t1);
        left.appendChild(t2);

        const right = document.createElement('strong');
        right.textContent = fmtMoney(it.grossTwd, masked);
        r.appendChild(left);
        r.appendChild(right);
        uncList.appendChild(r);
      }
      uncCard.appendChild(uncList);
      root.appendChild(uncCard);
    }
  };

  render();
}
