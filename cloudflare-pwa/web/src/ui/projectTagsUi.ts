/**
 * v2.40.0: 跨分類 #專案標籤 與旅遊／事件預算管理彈窗（按需載入）。
 */
import { filterCashFlowsByLedgerScope } from '../../../shared/calculations';
import {
  buildProjectSummaries,
  isValidProjectTag,
  normalizeProjectBudgets,
  normalizeProjectTagKey,
  type ProjectSummary,
} from '../../../shared/projectTags';
import type { ProjectBudgetConfig } from '../../../shared/types';
import { bindSubmit, closeModal, fmtMoney, fmtPct, openModal, showToast } from './helpers';
import { getActiveLedgers } from './ledgerUi';
import type { UiContext } from './state';

function openProjectConfigEditor(
  ctx: UiContext,
  existing: ProjectSummary | null,
  onSaved: (tag: string) => void
): void {
  const isEdit = Boolean(existing);
  const body = openModal(isEdit ? `編輯專案 #${existing!.tag}` : '新增專案與旅遊預算');

  const form = document.createElement('form');
  form.style.display = 'flex';
  form.style.flexDirection = 'column';
  form.style.gap = '12px';

  const tagWrap = document.createElement('div');
  tagWrap.className = 'field';
  tagWrap.style.marginBottom = '0';
  const tagLbl = document.createElement('label');
  tagLbl.className = 'section-label';
  tagLbl.textContent = '專案標籤（不含 #）';
  const tagInput = document.createElement('input');
  tagInput.type = 'text';
  tagInput.maxLength = 30;
  tagInput.required = true;
  tagInput.placeholder = '例如：2026東京行、新家裝潢';
  tagInput.value = existing?.tag || '';
  if (isEdit) tagInput.readOnly = true;
  tagWrap.appendChild(tagLbl);
  tagWrap.appendChild(tagInput);

  const budgetWrap = document.createElement('div');
  budgetWrap.className = 'field';
  budgetWrap.style.marginBottom = '0';
  const budgetLbl = document.createElement('label');
  budgetLbl.className = 'section-label';
  budgetLbl.textContent = '專案總預算（TWD，選填）';
  const budgetInput = document.createElement('input');
  budgetInput.type = 'number';
  budgetInput.inputMode = 'numeric';
  budgetInput.min = '1';
  budgetInput.step = '100';
  budgetInput.className = 'tnum';
  budgetInput.placeholder = '留空＝只統計不設上限';
  budgetInput.value = existing?.budgetTwd ? String(existing.budgetTwd) : '';
  budgetWrap.appendChild(budgetLbl);
  budgetWrap.appendChild(budgetInput);

  const noteWrap = document.createElement('div');
  noteWrap.className = 'field';
  noteWrap.style.marginBottom = '0';
  const noteLbl = document.createElement('label');
  noteLbl.className = 'section-label';
  noteLbl.textContent = '備忘（選填）';
  const noteInput = document.createElement('input');
  noteInput.type = 'text';
  noteInput.maxLength = 100;
  noteInput.placeholder = '例如：11/12–11/17 五天四夜';
  noteInput.value = existing?.note || '';
  noteWrap.appendChild(noteLbl);
  noteWrap.appendChild(noteInput);

  const archLabel = document.createElement('label');
  archLabel.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer';
  const archCheck = document.createElement('input');
  archCheck.type = 'checkbox';
  archCheck.checked = Boolean(existing?.archived);
  archLabel.appendChild(archCheck);
  archLabel.appendChild(document.createTextNode('已結束封存（記帳補齊不再優先彈出）'));

  const btnRow = document.createElement('div');
  btnRow.style.cssText = 'display:flex;gap:8px;margin-top:4px';
  const saveBtn = document.createElement('button');
  saveBtn.type = 'submit';
  saveBtn.className = 'btn btn-primary';
  saveBtn.style.flex = '1';
  saveBtn.textContent = '儲存設定';
  btnRow.appendChild(saveBtn);

  if (existing?.hasConfig) {
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-outline';
    delBtn.textContent = '清除設定';
    delBtn.addEventListener('click', async () => {
      const current = normalizeProjectBudgets(ctx.engine.getSnapshot().settings.projectBudgets);
      const next = current.filter((c) => normalizeProjectTagKey(c.tag) !== existing.key);
      await ctx.engine.saveProjectBudgets(next);
      showToast(`已清除 #${existing.tag} 的預算設定`, 'success');
      ctx.scheduleSync();
      ctx.renderAll();
      onSaved('');
    });
    btnRow.appendChild(delBtn);
  }

  form.appendChild(tagWrap);
  form.appendChild(budgetWrap);
  form.appendChild(noteWrap);
  form.appendChild(archLabel);
  form.appendChild(btnRow);

  bindSubmit(form, async (ev) => {
    ev.preventDefault();
    const cleanTag = tagInput.value.trim().replace(/^#+/, '');
    if (!isValidProjectTag(cleanTag)) {
      showToast('標籤不可為純數字、色碼或含空白標點（限 30 字內）', 'error');
      return;
    }
    const rawBudget = budgetInput.value.trim();
    const budgetTwd = rawBudget ? Math.round(Number(rawBudget)) : null;
    if (budgetTwd !== null && (!Number.isFinite(budgetTwd) || budgetTwd < 1)) {
      showToast('專案總預算需為大於 0 的整數', 'error');
      return;
    }
    const current = normalizeProjectBudgets(ctx.engine.getSnapshot().settings.projectBudgets);
    const key = normalizeProjectTagKey(cleanTag);
    const nextItem: ProjectBudgetConfig = {
      tag: cleanTag,
      budgetTwd,
      archived: archCheck.checked,
      note: noteInput.value.trim().slice(0, 100),
    };
    const next = [...current.filter((c) => normalizeProjectTagKey(c.tag) !== key), nextItem];
    try {
      await ctx.engine.saveProjectBudgets(next);
      showToast(`已儲存 #${cleanTag}`, 'success');
      ctx.scheduleSync();
      ctx.renderAll();
      onSaved(cleanTag);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '儲存失敗', 'error');
    }
  });

  body.appendChild(form);
}

export function openProjectTagsModal(ctx: UiContext, initialTag?: string, scope?: string): void {
  const effectiveScope = scope || ctx.state.overviewLedgerScope || 'net_worth';
  let activeView: 'active' | 'archived' = 'active';
  let selectedTagKey: string | null = initialTag ? normalizeProjectTagKey(initialTag) : null;

  const renderModal = () => {
    const snap = ctx.engine.getSnapshot();
    const ledgers = getActiveLedgers(ctx);
    const scopedLogs = filterCashFlowsByLedgerScope(snap.cashflowLogs, effectiveScope, ledgers);
    const summaries = buildProjectSummaries(scopedLogs, snap.settings.projectBudgets);
    const masked = ctx.state.masked;

    const selected = selectedTagKey ? summaries.find((s) => s.key === selectedTagKey) || null : null;
    const body = openModal(selected ? `#${selected.tag} 專案明細` : '🏷️ 專案與旅遊標籤');

    if (selected) {
      const topBar = document.createElement('div');
      topBar.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:12px;flex-wrap:wrap';
      const backBtn = document.createElement('button');
      backBtn.type = 'button';
      backBtn.className = 'btn btn-outline btn-sm';
      backBtn.textContent = '‹ 全部專案';
      backBtn.addEventListener('click', () => {
        selectedTagKey = null;
        renderModal();
      });

      const rightBtns = document.createElement('div');
      rightBtns.style.cssText = 'display:flex;gap:6px';
      const addEntryBtn = document.createElement('button');
      addEntryBtn.type = 'button';
      addEntryBtn.className = 'btn btn-primary btn-sm';
      addEntryBtn.textContent = '＋ 記一筆到此專案';
      addEntryBtn.addEventListener('click', () => {
        closeModal();
        ctx.openQuickAdd();
        const noteEl = document.getElementById('noteInput') as HTMLInputElement | null;
        if (noteEl) {
          const cur = noteEl.value.trim();
          const token = `#${selected.tag}`;
          if (!cur.toLowerCase().includes(token.toLowerCase())) {
            noteEl.value = cur ? `${cur} ${token} ` : `${token} `;
          }
          noteEl.dispatchEvent(new Event('input'));
        }
      });

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn-outline btn-sm';
      editBtn.textContent = '編輯預算';
      editBtn.addEventListener('click', () => {
        openProjectConfigEditor(ctx, selected, (savedTag) => {
          selectedTagKey = savedTag ? normalizeProjectTagKey(savedTag) : null;
          renderModal();
        });
      });

      rightBtns.appendChild(addEntryBtn);
      rightBtns.appendChild(editBtn);
      topBar.appendChild(backBtn);
      topBar.appendChild(rightBtns);
      body.appendChild(topBar);

      // 摘要卡
      const hero = document.createElement('div');
      hero.className = 'card compact';
      hero.style.marginBottom = '12px';
      const rangeText = selected.dateRange
        ? `${selected.dateRange.firstDate} ～ ${selected.dateRange.lastDate} · 共 ${selected.txCount} 筆`
        : '尚無交易紀錄';
      hero.innerHTML = `
        <div class="muted" style="font-size:12px">${rangeText}</div>
        <div class="tnum" style="font-size:24px;font-weight:700;margin:4px 0">${fmtMoney(selected.netSpentTwd, masked)}</div>
      `;
      if (selected.note) {
        const noteP = document.createElement('div');
        noteP.className = 'muted';
        noteP.style.fontSize = '12px';
        noteP.textContent = selected.note;
        hero.appendChild(noteP);
      }
      if (selected.refundIncomeTwd > 0) {
        const refP = document.createElement('div');
        refP.className = 'muted tnum';
        refP.style.fontSize = '12px';
        refP.textContent = `總支出 ${fmtMoney(selected.totalExpenseTwd, masked)} − 退費／收回 ${fmtMoney(selected.refundIncomeTwd, masked)}`;
        hero.appendChild(refP);
      }
      if (selected.budgetTwd !== null && selected.usagePct !== null) {
        const bWrap = document.createElement('div');
        bWrap.style.marginTop = '8px';
        const level = selected.usagePct >= 100 ? 'over' : selected.usagePct >= 80 ? 'warn' : 'ok';
        const meta = document.createElement('div');
        meta.className = 'cat-env-top tnum';
        meta.style.fontSize = '12px';
        meta.textContent = `預算 ${fmtMoney(selected.budgetTwd, masked)} · 剩餘 ${fmtMoney(selected.remainingTwd || 0, masked)} (${fmtPct(selected.usagePct, 1)})`;
        const track = document.createElement('div');
        track.className = 'cat-env-track';
        const fill = document.createElement('div');
        fill.className = `cat-env-fill is-${level}`;
        fill.style.width = `${Math.min(100, Math.max(0, selected.usagePct))}%`;
        track.appendChild(fill);
        bWrap.appendChild(meta);
        bWrap.appendChild(track);
        hero.appendChild(bWrap);
      }
      body.appendChild(hero);

      // 幣別分布
      if (selected.byCurrency.length > 0) {
        const currWrap = document.createElement('div');
        currWrap.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px';
        for (const c of selected.byCurrency) {
          const pill = document.createElement('span');
          pill.className = 'chip-btn sm tnum';
          pill.style.pointerEvents = 'none';
          pill.textContent = masked
            ? `${c.currency} •••`
            : `${c.currency} ${c.nativeAmount.toLocaleString('zh-TW')} (${fmtMoney(c.twdAmount, false)})`;
          currWrap.appendChild(pill);
        }
        body.appendChild(currWrap);
      }

      // 分類拆解
      if (selected.byCategory.length > 0) {
        const catTitle = document.createElement('div');
        catTitle.className = 'section-label';
        catTitle.textContent = '跨分類支出拆解';
        body.appendChild(catTitle);
        const catList = document.createElement('div');
        catList.className = 'list-group';
        catList.style.marginBottom = '12px';
        for (const c of selected.byCategory) {
          const row = document.createElement('div');
          row.className = 'list-row';
          row.style.cssText = 'display:flex;justify-content:space-between;padding:8px 12px;font-size:13px';
          const l = document.createElement('span');
          l.textContent = c.category;
          const r = document.createElement('span');
          r.className = 'tnum';
          r.textContent = masked ? fmtPct(c.pct, 1) : `${fmtMoney(c.twdAmount, false)} (${fmtPct(c.pct, 1)})`;
          row.appendChild(l);
          row.appendChild(r);
          catList.appendChild(row);
        }
        body.appendChild(catList);
      }

      // 逐筆明細
      const logTitle = document.createElement('div');
      logTitle.className = 'section-label';
      logTitle.textContent = `相關流水帳（${selected.logs.length} 筆）`;
      body.appendChild(logTitle);
      const logList = document.createElement('div');
      logList.className = 'list-group';
      if (!selected.logs.length) {
        const empty = document.createElement('div');
        empty.className = 'list-empty';
        empty.textContent = `記帳時在備註寫入 #${selected.tag} 就會自動歸納到這裡`;
        logList.appendChild(empty);
      } else {
        for (const log of selected.logs) {
          const row = document.createElement('div');
          row.className = 'list-row';
          row.style.cssText = 'display:flex;justify-content:space-between;align-items:center;padding:8px 12px;gap:8px;font-size:13px';
          const left = document.createElement('div');
          const t = document.createElement('div');
          t.style.fontWeight = '600';
          t.textContent = `${log.itemName || log.category}`;
          const sub = document.createElement('div');
          sub.className = 'muted';
          sub.style.fontSize = '11px';
          sub.textContent = `${log.date} · ${log.category}`;
          left.appendChild(t);
          left.appendChild(sub);
          const right = document.createElement('div');
          right.className = 'tnum';
          right.style.fontWeight = '600';
          const isRefund = log.type === '其他收入';
          right.style.color = isRefund ? 'var(--pos)' : 'var(--text)';
          right.textContent = (isRefund ? '+' : '') + fmtMoney(log.twdAmount, masked);
          row.appendChild(left);
          row.appendChild(right);
          logList.appendChild(row);
        }
      }
      body.appendChild(logList);
      return;
    }

    // 列表檢視
    const headRow = document.createElement('div');
    headRow.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:12px;flex-wrap:wrap';
    const seg = document.createElement('div');
    seg.className = 'mini-seg';
    const activeCount = summaries.filter((s) => !s.archived).length;
    const archivedCount = summaries.filter((s) => s.archived).length;
    const btnActive = document.createElement('button');
    btnActive.type = 'button';
    btnActive.className = 'mini-seg-btn' + (activeView === 'active' ? ' active' : '');
    btnActive.textContent = `進行中 (${activeCount})`;
    btnActive.addEventListener('click', () => {
      activeView = 'active';
      renderModal();
    });
    const btnArch = document.createElement('button');
    btnArch.type = 'button';
    btnArch.className = 'mini-seg-btn' + (activeView === 'archived' ? ' active' : '');
    btnArch.textContent = `已封存 (${archivedCount})`;
    btnArch.addEventListener('click', () => {
      activeView = 'archived';
      renderModal();
    });
    seg.appendChild(btnActive);
    seg.appendChild(btnArch);

    const newBtn = document.createElement('button');
    newBtn.type = 'button';
    newBtn.className = 'btn btn-tinted btn-sm';
    newBtn.textContent = '+ 新增專案預算';
    newBtn.addEventListener('click', () => {
      openProjectConfigEditor(ctx, null, (tag) => {
        selectedTagKey = tag ? normalizeProjectTagKey(tag) : null;
        renderModal();
      });
    });

    headRow.appendChild(seg);
    headRow.appendChild(newBtn);
    body.appendChild(headRow);

    const hint = document.createElement('p');
    hint.className = 'muted';
    hint.style.cssText = 'font-size:12px;margin:0 0 10px';
    hint.textContent = '記帳備註加上 #標籤（例如 #2026東京行）就會自動跨月跨分類彙總；退費記「其他收入」並加同標籤會自動沖減淨花費。';
    body.appendChild(hint);

    const filtered = summaries.filter((s) => (activeView === 'archived' ? s.archived : !s.archived));
    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'list-empty';
      empty.textContent = activeView === 'archived' ? '目前沒有已封存的專案' : '尚無進行中的 #專案標籤，可直接新增或於記帳備註寫入 #標籤';
      body.appendChild(empty);
      return;
    }

    const list = document.createElement('div');
    list.style.cssText = 'display:flex;flex-direction:column;gap:8px';
    for (const proj of filtered) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'card compact project-card-btn';
      card.addEventListener('click', () => {
        selectedTagKey = proj.key;
        renderModal();
      });

      const top = document.createElement('div');
      top.style.cssText = 'display:flex;justify-content:space-between;align-items:baseline;gap:8px;width:100%';
      const name = document.createElement('span');
      name.style.fontWeight = '700';
      name.textContent = `#${proj.tag}`;
      const amt = document.createElement('span');
      amt.className = 'tnum';
      amt.style.fontWeight = '700';
      amt.textContent = fmtMoney(proj.netSpentTwd, masked);
      top.appendChild(name);
      top.appendChild(amt);

      const sub = document.createElement('div');
      sub.className = 'muted tnum';
      sub.style.cssText = 'font-size:11px;margin-top:3px;text-align:left;width:100%';
      sub.textContent = proj.dateRange
        ? `${proj.dateRange.firstDate}～${proj.dateRange.lastDate} · ${proj.txCount} 筆`
        : proj.note || '尚無交易紀錄';

      card.appendChild(top);
      card.appendChild(sub);

      if (proj.budgetTwd !== null && proj.usagePct !== null) {
        const level = proj.usagePct >= 100 ? 'over' : proj.usagePct >= 80 ? 'warn' : 'ok';
        const track = document.createElement('div');
        track.className = 'cat-env-track';
        track.style.marginTop = '6px';
        const fill = document.createElement('div');
        fill.className = `cat-env-fill is-${level}`;
        fill.style.width = `${Math.min(100, Math.max(0, proj.usagePct))}%`;
        track.appendChild(fill);
        const capHint = document.createElement('div');
        capHint.className = 'muted tnum';
        capHint.style.cssText = 'font-size:11px;margin-top:3px;text-align:left;width:100%';
        capHint.textContent = `預算 ${fmtMoney(proj.budgetTwd, masked)} · 已用 ${fmtPct(proj.usagePct, 0)}`;
        card.appendChild(track);
        card.appendChild(capHint);
      }
      list.appendChild(card);
    }
    body.appendChild(list);
  };

  renderModal();
}

/** 總覽頁輕量專案摘要卡（供經典版 overviewTab.ts 渲染） */
export function renderOverviewProjectsCard(ctx: UiContext, container: HTMLElement, scope: string): void {
  const snap = ctx.engine.getSnapshot();
  const ledgers = getActiveLedgers(ctx);
  const scopedLogs = filterCashFlowsByLedgerScope(snap.cashflowLogs, scope, ledgers);
  const active = buildProjectSummaries(scopedLogs, snap.settings.projectBudgets).filter((p) => !p.archived);
  const masked = ctx.state.masked;

  container.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'card-header';
  const title = document.createElement('span');
  title.className = 'card-title';
  title.textContent = '🏷️ 專案與旅遊標籤';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn btn-outline btn-sm';
  btn.textContent = active.length ? `管理全部 (${active.length})` : '+ 設定專案';
  btn.addEventListener('click', () => openProjectTagsModal(ctx, undefined, scope));
  head.appendChild(title);
  head.appendChild(btn);
  container.appendChild(head);

  if (!active.length) {
    const p = document.createElement('div');
    p.className = 'muted';
    p.style.fontSize = '12px';
    p.textContent = '在流水帳備註寫入 #2026東京行 等標籤，即可跨月跨分類彙總花費與追蹤預算。';
    container.appendChild(p);
    return;
  }

  const list = document.createElement('div');
  list.style.cssText = 'display:flex;flex-direction:column;gap:8px';
  for (const proj of active.slice(0, 3)) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'cat-env-item is-' + (proj.usagePct !== null && proj.usagePct >= 100 ? 'over' : proj.usagePct !== null && proj.usagePct >= 80 ? 'warn' : 'ok');
    row.addEventListener('click', () => openProjectTagsModal(ctx, proj.tag, scope));
    const top = document.createElement('div');
    top.className = 'cat-env-top';
    const l = document.createElement('span');
    l.className = 'cat-env-name';
    l.textContent = `#${proj.tag} (${proj.txCount}筆)`;
    const r = document.createElement('span');
    r.className = 'cat-env-val tnum';
    r.textContent = proj.budgetTwd !== null && proj.usagePct !== null
      ? `${fmtMoney(proj.netSpentTwd, masked, '')} / ${fmtMoney(proj.budgetTwd, masked, '')} (${fmtPct(proj.usagePct, 0)})`
      : fmtMoney(proj.netSpentTwd, masked);
    top.appendChild(l);
    top.appendChild(r);
    row.appendChild(top);
    if (proj.budgetTwd !== null && proj.usagePct !== null) {
      const track = document.createElement('div');
      track.className = 'cat-env-track';
      const fill = document.createElement('div');
      fill.className = 'cat-env-fill is-' + (proj.usagePct >= 100 ? 'over' : proj.usagePct >= 80 ? 'warn' : 'ok');
      fill.style.width = `${Math.min(100, Math.max(0, proj.usagePct))}%`;
      track.appendChild(fill);
      row.appendChild(track);
    }
    list.appendChild(row);
  }
  container.appendChild(list);
}
