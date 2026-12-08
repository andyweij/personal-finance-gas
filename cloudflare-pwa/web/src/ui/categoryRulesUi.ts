/**
 * v2.50.0: 記帳自動分類規則管理介面（lazy load）。
 *
 * 支援：
 * - 新增、編輯、啟用/停用、上下移動優先序、刪除規則（上限 100 條）
 * - 分類已被刪除的規則保留並標示 ⚠️ 失效（不自動刪除）
 * - 即時測試欄：輸入文字即時顯示會命中的規則（不寫入資料）
 * - 「從我的帳本找建議」：從歷史流水帳找出高一致性品名，一鍵勾選加入
 */
import { ALL_CASHFLOW_TYPES, CASHFLOW_TYPES } from '../../../shared/constants';
import {
  CATEGORY_RULE_KEYWORD_MAX,
  CATEGORY_RULE_RENAME_MAX,
  CATEGORY_RULES_MAX,
  isCategoryRuleValid,
  matchCategoryRule,
  suggestRuleCandidatesFromLogs,
  type SuggestedRuleCandidate,
} from '../../../shared/categoryRules';
import type { CategoryRule, CategoryRuleField } from '../../../shared/types';
import { getEffectiveCategoriesForType } from '../../../shared/validation';
import type { CategoryRulePrefill } from './categoryRulesEntry';
import { bindSubmit, openModal, showToast } from './helpers';
import type { UiContext } from './state';

const FIELD_LABELS: Record<CategoryRuleField, string> = {
  any: '品名／備註／店名',
  itemName: '僅品名',
  note: '僅備註',
};

function buildCategoriesByType(ctx: UiContext): Record<string, string[]> {
  const custom = ctx.engine.getSnapshot().settings.customCategories;
  const map: Record<string, string[]> = {};
  for (const t of ALL_CASHFLOW_TYPES) {
    map[t] = getEffectiveCategoriesForType(t, custom);
  }
  return map;
}

export function openCategoryRulesModal(ctx: UiContext, prefill?: CategoryRulePrefill): void {
  const body = openModal('自動分類規則');
  body.classList.add('cr-modal');

  let editingId: string | null = null;
  let busy = false;
  let suggestions: SuggestedRuleCandidate[] | null = null;
  const selectedSuggestionIds = new Set<string>();

  const root = document.createElement('div');
  root.className = 'cr-wrap';
  body.appendChild(root);

  const getRules = (): CategoryRule[] => [...(ctx.engine.getSnapshot().settings.categoryRules || [])];

  async function persistRules(nextRules: CategoryRule[], okMessage: string): Promise<boolean> {
    if (busy) return false;
    busy = true;
    try {
      await ctx.engine.saveCategoryRules(nextRules);
      ctx.scheduleSync();
      showToast(okMessage, 'success');
      prefill?.onSaved?.();
      render();
      return true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : '儲存規則失敗', 'error');
      return false;
    } finally {
      busy = false;
    }
  }

  let draftKeyword = (prefill?.keyword || '').trim().slice(0, CATEGORY_RULE_KEYWORD_MAX);
  let draftField: CategoryRuleField = 'any';
  let draftType = prefill?.type && ALL_CASHFLOW_TYPES.includes(prefill.type) ? prefill.type : CASHFLOW_TYPES.DAILY_EXPENSE;
  let draftCategory = prefill?.category || '';
  let draftRename = '';
  let testQuery = '';

  function resetForm(): void {
    editingId = null;
    draftKeyword = '';
    draftField = 'any';
    draftType = CASHFLOW_TYPES.DAILY_EXPENSE;
    draftCategory = '';
    draftRename = '';
  }

  function render(): void {
    root.innerHTML = '';
    const rules = getRules();
    const categoriesByType = buildCategoriesByType(ctx);

    const intro = document.createElement('p');
    intro.className = 'muted cr-intro';
    intro.textContent = `由上往下依序比對（子字串、不分大小寫與全半形），第一條命中即生效；適用記帳表單、AI 草稿與發票匯入。目前 ${rules.length} / ${CATEGORY_RULES_MAX} 條。`;
    root.appendChild(intro);

    // 1. Add / Edit Form
    const formCard = document.createElement('form');
    formCard.className = 'cr-card';
    formCard.id = 'categoryRuleForm';

    const formTitle = document.createElement('div');
    formTitle.className = 'cr-card-title';
    formTitle.textContent = editingId ? '編輯規則' : '新增規則';
    formCard.appendChild(formTitle);

    const row1 = document.createElement('div');
    row1.className = 'row-2';

    const kwField = document.createElement('div');
    kwField.className = 'field';
    const kwLabel = document.createElement('label');
    kwLabel.className = 'section-label';
    kwLabel.textContent = '關鍵字（必填）';
    const kwInput = document.createElement('input');
    kwInput.type = 'text';
    kwInput.id = 'crKeywordInput';
    kwInput.maxLength = CATEGORY_RULE_KEYWORD_MAX;
    kwInput.placeholder = '例如：全聯、星巴克、Uber';
    kwInput.value = draftKeyword;
    kwInput.required = true;
    kwInput.addEventListener('input', () => {
      draftKeyword = kwInput.value;
    });
    kwField.appendChild(kwLabel);
    kwField.appendChild(kwInput);

    const fieldWrap = document.createElement('div');
    fieldWrap.className = 'field';
    const fieldLabel = document.createElement('label');
    fieldLabel.className = 'section-label';
    fieldLabel.textContent = '比對範圍';
    const fieldSel = document.createElement('select');
    fieldSel.id = 'crFieldSelect';
    for (const f of ['any', 'itemName', 'note'] as const) {
      const opt = document.createElement('option');
      opt.value = f;
      opt.textContent = FIELD_LABELS[f];
      if (f === draftField) opt.selected = true;
      fieldSel.appendChild(opt);
    }
    fieldSel.addEventListener('change', () => {
      draftField = fieldSel.value as CategoryRuleField;
    });
    fieldWrap.appendChild(fieldLabel);
    fieldWrap.appendChild(fieldSel);
    row1.appendChild(kwField);
    row1.appendChild(fieldWrap);
    formCard.appendChild(row1);

    const row2 = document.createElement('div');
    row2.className = 'row-2';

    const typeWrap = document.createElement('div');
    typeWrap.className = 'field';
    const typeLabel = document.createElement('label');
    typeLabel.className = 'section-label';
    typeLabel.textContent = '套用類型';
    const typeSel = document.createElement('select');
    typeSel.id = 'crTypeSelect';
    for (const t of ALL_CASHFLOW_TYPES) {
      const opt = document.createElement('option');
      opt.value = t;
      opt.textContent = t;
      if (t === draftType) opt.selected = true;
      typeSel.appendChild(opt);
    }
    typeWrap.appendChild(typeLabel);
    typeWrap.appendChild(typeSel);

    const catWrap = document.createElement('div');
    catWrap.className = 'field';
    const catLabel = document.createElement('label');
    catLabel.className = 'section-label';
    catLabel.textContent = '套用分類';
    const catSel = document.createElement('select');
    catSel.id = 'crCategorySelect';

    const fillCategories = () => {
      const cats = categoriesByType[draftType] || [];
      catSel.innerHTML = '';
      if (!cats.includes(draftCategory)) draftCategory = cats[0] || '';
      for (const c of cats) {
        const opt = document.createElement('option');
        opt.value = c;
        opt.textContent = c;
        if (c === draftCategory) opt.selected = true;
        catSel.appendChild(opt);
      }
    };
    fillCategories();
    typeSel.addEventListener('change', () => {
      draftType = typeSel.value;
      fillCategories();
    });
    catSel.addEventListener('change', () => {
      draftCategory = catSel.value;
    });
    catWrap.appendChild(catLabel);
    catWrap.appendChild(catSel);
    row2.appendChild(typeWrap);
    row2.appendChild(catWrap);
    formCard.appendChild(row2);

    const renameWrap = document.createElement('div');
    renameWrap.className = 'field';
    const renameLabel = document.createElement('label');
    renameLabel.className = 'section-label';
    renameLabel.textContent = '自動改名（選填，例如把長店名改成「全聯」）';
    const renameInput = document.createElement('input');
    renameInput.type = 'text';
    renameInput.id = 'crRenameInput';
    renameInput.maxLength = CATEGORY_RULE_RENAME_MAX;
    renameInput.placeholder = '留空則保留原品名';
    renameInput.value = draftRename;
    renameInput.addEventListener('input', () => {
      draftRename = renameInput.value;
    });
    renameWrap.appendChild(renameLabel);
    renameWrap.appendChild(renameInput);
    formCard.appendChild(renameWrap);

    const formActions = document.createElement('div');
    formActions.className = 'cr-actions';
    const saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.id = 'crSaveRuleBtn';
    saveBtn.className = 'btn btn-primary btn-sm';
    saveBtn.textContent = editingId ? '更新規則' : '＋ 新增規則';
    formActions.appendChild(saveBtn);

    if (editingId) {
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn btn-outline btn-sm';
      cancelBtn.textContent = '取消編輯';
      cancelBtn.addEventListener('click', () => {
        resetForm();
        render();
      });
      formActions.appendChild(cancelBtn);
    }

    const suggestBtn = document.createElement('button');
    suggestBtn.type = 'button';
    suggestBtn.id = 'crSuggestBtn';
    suggestBtn.className = 'btn btn-tinted btn-sm';
    suggestBtn.textContent = '✨ 從我的帳本找建議';
    suggestBtn.addEventListener('click', () => {
      const snap = ctx.engine.getSnapshot();
      suggestions = suggestRuleCandidatesFromLogs(snap.cashflowLogs, rules, {
        minCount: 3,
        minRatio: 0.8,
        limit: 20,
        categoriesByType,
      });
      selectedSuggestionIds.clear();
      for (const s of suggestions) selectedSuggestionIds.add(s.rule.id);
      if (suggestions.length === 0) {
        showToast('目前沒有符合門檻（出現 ≥ 3 次且 ≥ 80% 同分類）的新建議');
      }
      render();
    });
    formActions.appendChild(suggestBtn);
    formCard.appendChild(formActions);

    bindSubmit(formCard, async (e) => {
      e.preventDefault();
      const kw = draftKeyword.trim();
      if (!kw) {
        showToast('請輸入關鍵字', 'error');
        return;
      }
      const next = getRules();
      const payload: CategoryRule = {
        id: editingId || crypto.randomUUID(),
        keyword: kw,
        field: draftField,
        type: draftType,
        category: draftCategory,
        enabled: true,
        ...(draftRename.trim() ? { renameTo: draftRename.trim() } : {}),
      };
      if (editingId) {
        const idx = next.findIndex((r) => r.id === editingId);
        if (idx >= 0) {
          payload.enabled = next[idx].enabled;
          next[idx] = payload;
        } else {
          next.push(payload);
        }
      } else {
        if (next.length >= CATEGORY_RULES_MAX) {
          showToast(`最多只能建立 ${CATEGORY_RULES_MAX} 條規則`, 'error');
          return;
        }
        next.push(payload);
      }
      const ok = await persistRules(next, editingId ? '規則已更新' : '已新增自動分類規則');
      if (ok) {
        resetForm();
        render();
      }
    });
    root.appendChild(formCard);

    // 2. Suggestions Panel (if triggered)
    if (suggestions && suggestions.length > 0) {
      const sugCard = document.createElement('div');
      sugCard.className = 'cr-card cr-suggest-card';
      const sugHead = document.createElement('div');
      sugHead.className = 'cr-card-head';
      const sugTitle = document.createElement('div');
      sugTitle.className = 'cr-card-title';
      sugTitle.textContent = `從歷史帳本找到 ${suggestions.length} 條建議規則`;
      const closeSug = document.createElement('button');
      closeSug.type = 'button';
      closeSug.className = 'btn btn-outline btn-sm';
      closeSug.textContent = '關閉';
      closeSug.addEventListener('click', () => {
        suggestions = null;
        render();
      });
      sugHead.appendChild(sugTitle);
      sugHead.appendChild(closeSug);
      sugCard.appendChild(sugHead);

      const sugList = document.createElement('div');
      sugList.className = 'cr-suggest-list';
      for (const s of suggestions) {
        const row = document.createElement('label');
        row.className = 'cr-suggest-row';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = selectedSuggestionIds.has(s.rule.id);
        cb.addEventListener('change', () => {
          if (cb.checked) selectedSuggestionIds.add(s.rule.id);
          else selectedSuggestionIds.delete(s.rule.id);
        });
        const info = document.createElement('span');
        info.className = 'cr-suggest-text';
        info.textContent = `${s.rule.keyword} → ${s.rule.type}／${s.rule.category}（過去 ${s.totalCount} 次中 ${s.matchedCount} 次）`;
        row.appendChild(cb);
        row.appendChild(info);
        sugList.appendChild(row);
      }
      sugCard.appendChild(sugList);

      const addSugBtn = document.createElement('button');
      addSugBtn.type = 'button';
      addSugBtn.id = 'crApplySuggestBtn';
      addSugBtn.className = 'btn btn-primary btn-sm';
      addSugBtn.textContent = '加入勾選的規則';
      addSugBtn.addEventListener('click', async () => {
        const chosen = (suggestions || []).filter((s) => selectedSuggestionIds.has(s.rule.id)).map((s) => s.rule);
        if (chosen.length === 0) {
          showToast('請至少勾選一條建議', 'error');
          return;
        }
        const current = getRules();
        const avail = Math.max(0, CATEGORY_RULES_MAX - current.length);
        const toAdd = chosen.slice(0, avail);
        if (toAdd.length === 0) {
          showToast(`規則已達上限 ${CATEGORY_RULES_MAX} 條`, 'error');
          return;
        }
        const ok = await persistRules([...current, ...toAdd], `已加入 ${toAdd.length} 條建議規則`);
        if (ok) {
          suggestions = null;
          render();
        }
      });
      sugCard.appendChild(addSugBtn);
      root.appendChild(sugCard);
    }

    // 3. Live Test Bar
    const testCard = document.createElement('div');
    testCard.className = 'cr-card';
    const testLabel = document.createElement('label');
    testLabel.className = 'section-label';
    testLabel.htmlFor = 'crTestInput';
    testLabel.textContent = '即時測試（不會寫入資料）';
    const testInput = document.createElement('input');
    testInput.type = 'text';
    testInput.id = 'crTestInput';
    testInput.placeholder = '輸入品名或店名試測，例如：全聯福利中心台北長安店';
    testInput.value = testQuery;
    const testOut = document.createElement('div');
    testOut.className = 'cr-test-result';
    testOut.id = 'crTestResult';

    const updateTest = () => {
      testQuery = testInput.value;
      const q = testQuery.trim();
      if (!q) {
        testOut.textContent = '輸入一段文字即可查看會命中哪一條規則。';
        testOut.className = 'cr-test-result muted';
        return;
      }
      const hit = matchCategoryRule(rules, { itemName: q, note: q, storeName: q }, categoriesByType);
      if (hit) {
        const renameNote = hit.rule.renameTo ? `，改名「${hit.itemName}」` : '';
        testOut.textContent = `📌 命中「${hit.rule.keyword}」→ ${hit.type}／${hit.category}${renameNote}`;
        testOut.className = 'cr-test-result is-hit';
      } else {
        testOut.textContent = '沒有命中的啟用規則。';
        testOut.className = 'cr-test-result muted';
      }
    };
    testInput.addEventListener('input', updateTest);
    updateTest();
    testCard.appendChild(testLabel);
    testCard.appendChild(testInput);
    testCard.appendChild(testOut);
    root.appendChild(testCard);

    // 4. Rules List
    const listCard = document.createElement('div');
    listCard.className = 'cr-card';
    const listTitle = document.createElement('div');
    listTitle.className = 'cr-card-title';
    listTitle.textContent = `規則清單（${rules.length}）`;
    listCard.appendChild(listTitle);

    if (rules.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'muted cr-empty';
      empty.textContent = '尚未建立任何規則，可手動新增或點「從我的帳本找建議」。';
      listCard.appendChild(empty);
    } else {
      const listEl = document.createElement('div');
      listEl.className = 'cr-list';
      rules.forEach((rule, idx) => {
        const valid = isCategoryRuleValid(rule, categoriesByType);
        const row = document.createElement('div');
        row.className = 'cr-row' + (!rule.enabled ? ' is-disabled' : '') + (!valid ? ' is-invalid' : '');

        const main = document.createElement('div');
        main.className = 'cr-row-main';
        const top = document.createElement('div');
        top.className = 'cr-row-top';
        const kwSpan = document.createElement('strong');
        kwSpan.textContent = rule.keyword;
        const fieldBadge = document.createElement('span');
        fieldBadge.className = 'badge cr-badge';
        fieldBadge.textContent = FIELD_LABELS[rule.field];
        top.appendChild(kwSpan);
        top.appendChild(fieldBadge);

        const target = document.createElement('div');
        target.className = 'cr-row-target';
        target.textContent = `→ ${rule.type}／${rule.category}${rule.renameTo ? ` · 改名「${rule.renameTo}」` : ''}`;
        main.appendChild(top);
        main.appendChild(target);

        if (!valid) {
          const warn = document.createElement('div');
          warn.className = 'cr-row-warn';
          warn.textContent = '⚠️ 指向的分類已不存在，套用時會略過（可編輯改選其他分類或刪除）';
          main.appendChild(warn);
        }

        const controls = document.createElement('div');
        controls.className = 'cr-row-controls';

        const toggle = document.createElement('input');
        toggle.type = 'checkbox';
        toggle.checked = rule.enabled;
        toggle.title = rule.enabled ? '停用此規則' : '啟用此規則';
        toggle.setAttribute('aria-label', `啟用規則 ${rule.keyword}`);
        toggle.addEventListener('change', () => {
          const next = getRules();
          if (next[idx]) {
            next[idx] = { ...next[idx], enabled: toggle.checked };
            void persistRules(next, toggle.checked ? '已啟用規則' : '已停用規則');
          }
        });

        const upBtn = document.createElement('button');
        upBtn.type = 'button';
        upBtn.className = 'btn btn-outline btn-sm';
        upBtn.textContent = '↑';
        upBtn.disabled = idx === 0;
        upBtn.setAttribute('aria-label', '提高優先順序');
        upBtn.addEventListener('click', () => {
          const next = getRules();
          if (idx > 0 && next[idx] && next[idx - 1]) {
            [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
            void persistRules(next, '已調整優先順序');
          }
        });

        const downBtn = document.createElement('button');
        downBtn.type = 'button';
        downBtn.className = 'btn btn-outline btn-sm';
        downBtn.textContent = '↓';
        downBtn.disabled = idx === rules.length - 1;
        downBtn.setAttribute('aria-label', '降低優先順序');
        downBtn.addEventListener('click', () => {
          const next = getRules();
          if (idx < next.length - 1 && next[idx] && next[idx + 1]) {
            [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
            void persistRules(next, '已調整優先順序');
          }
        });

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'btn btn-outline btn-sm';
        editBtn.textContent = '編輯';
        editBtn.addEventListener('click', () => {
          editingId = rule.id;
          draftKeyword = rule.keyword;
          draftField = rule.field;
          draftType = rule.type;
          draftCategory = rule.category;
          draftRename = rule.renameTo || '';
          render();
          document.getElementById('crKeywordInput')?.focus();
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-danger btn-sm';
        delBtn.textContent = '刪除';
        delBtn.addEventListener('click', () => {
          const next = getRules().filter((r) => r.id !== rule.id);
          if (editingId === rule.id) resetForm();
          void persistRules(next, '已刪除規則');
        });

        controls.appendChild(toggle);

        controls.appendChild(upBtn);

        controls.appendChild(downBtn);

        controls.appendChild(editBtn);

        controls.appendChild(delBtn);
        row.appendChild(main);
        row.appendChild(controls);
        listEl.appendChild(row);
      });
      listCard.appendChild(listEl);
    }
    root.appendChild(listCard);
  }

  render();
}
