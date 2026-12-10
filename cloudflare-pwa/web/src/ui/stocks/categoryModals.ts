import { DEFAULT_STOCK_CATEGORIES } from '../../../../shared/constants';
import { computeStockPortfolioSummary } from '../../../../shared/calculations';
import type { AssetItem } from '../../../../shared/types';
import { normalizeStockCategory } from '../../../../shared/validation';
import { bindSubmit, closeModal, openModal, showToast } from '../helpers';
import type { UiContext } from '../state';
import { getAllStockCategories } from './ordering';

// Pkg K2（SDD_stocks_tab_split.md §4）：自 stocksTab.ts 原樣搬移

/* ==================== Modal 5: 單檔快速分類 & 分類管理 ==================== */

export function openQuickStockCategoryPicker(ctx: UiContext, asset: AssetItem, onReRender: () => void): void {
  const snap = ctx.engine.getSnapshot();
  const fresh = snap.assetItems.find((a) => a.id === asset.id && !a.deletedAt) || asset;
  const currentCat = normalizeStockCategory(fresh.stockCategory);
  const body = openModal(`設定持股分類 · ${fresh.itemName}`);

  const desc = document.createElement('div');
  desc.className = 'muted';
  desc.style.marginBottom = '12px';
  desc.textContent = '點擊下方標籤即可立即分類，方便在圓餅圖檢視「個股 / ETF / 特別股 / 自訂」佔比。';
  body.appendChild(desc);

  const chips = document.createElement('div');
  chips.className = 'quick-row';
  chips.style.marginBottom = '14px';

  const applyCat = async (nextCat: string) => {
    try {
      await ctx.engine.updateAssetStockCategory(fresh.id, nextCat);
      closeModal();
      showToast(nextCat ? `${fresh.itemName} 已歸類為「${nextCat}」` : `已清除 ${fresh.itemName} 的分類`, 'success');
      ctx.scheduleSync();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '分類更新失敗', 'error');
    }
  };

  const allCats = getAllStockCategories(ctx);
  for (const cat of allCats) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip-btn' + (currentCat === cat ? ' active' : '');
    btn.textContent = cat;
    btn.addEventListener('click', () => {
      void applyCat(cat);
    });
    chips.appendChild(btn);
  }
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'chip-btn' + (!currentCat ? ' active' : '');
  clearBtn.textContent = '未分類';
  clearBtn.addEventListener('click', () => {
    void applyCat('');
  });
  chips.appendChild(clearBtn);
  body.appendChild(chips);

  // Quick add custom category & apply
  const addWrap = document.createElement('div');
  addWrap.className = 'stock-cat-inline-add';
  addWrap.style.marginBottom = '12px';
  const inp = document.createElement('input');
  inp.type = 'text';
  inp.maxLength = 24;
  inp.placeholder = '新增自訂分類並立即套用（如 債券ETF）';
  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'btn btn-primary btn-sm';
  addBtn.textContent = '+ 新增套用';
  addBtn.addEventListener('click', async () => {
    const cleaned = normalizeStockCategory(inp.value);
    if (!cleaned) {
      showToast('請輸入分類名稱', 'error');
      return;
    }
    const curCustom = ctx.engine.getSnapshot().settings.customStockCategories || [];
    if (!DEFAULT_STOCK_CATEGORIES.includes(cleaned) && !curCustom.includes(cleaned)) {
      await ctx.engine.saveCustomStockCategories([...curCustom, cleaned]);
    }
    await applyCat(cleaned);
  });
  addWrap.appendChild(inp);
  addWrap.appendChild(addBtn);
  body.appendChild(addWrap);

  const manageLink = document.createElement('button');
  manageLink.type = 'button';
  manageLink.className = 'btn btn-outline btn-block btn-sm';
  manageLink.textContent = '管理所有分類與批次設定持股';
  manageLink.addEventListener('click', () => openStockCategoryManagerModal(ctx, onReRender));
  body.appendChild(manageLink);
}

/** §4.3：「完成」按鈕要重繪持股頁，由 stocksTab.ts 傳入 onReRender，本模組不 import stocksTab.ts。 */
export function openStockCategoryManagerModal(ctx: UiContext, onReRender: () => void): void {
  const body = openModal('持股分類管理與快速標記');

  const renderContent = () => {
    body.innerHTML = '';
    const snap = ctx.engine.getSnapshot();
    const portfolio = computeStockPortfolioSummary(
      snap.assetItems,
      snap.stockTransactions || [],
      snap.settings
    );
    const customCats = snap.settings.customStockCategories || [];
    const allCats = getAllStockCategories(ctx);

    // Section 1: Category tags
    const s1 = document.createElement('div');
    s1.className = 'stock-cat-section';
    const s1Title = document.createElement('div');
    s1Title.className = 'section-label';
    s1Title.textContent = '分類標籤（預設：個股 / ETF / 特別股，可自由新增自訂分類）';
    s1.appendChild(s1Title);

    const tagRow = document.createElement('div');
    tagRow.className = 'quick-row';
    tagRow.style.marginBottom = '10px';

    for (const def of DEFAULT_STOCK_CATEGORIES) {
      const pill = document.createElement('span');
      pill.className = 'stock-cat-chip is-default';
      pill.textContent = def;
      tagRow.appendChild(pill);
    }

    for (const custom of customCats) {
      const pill = document.createElement('span');
      pill.className = 'stock-cat-chip is-custom';
      const txt = document.createElement('span');
      txt.textContent = custom;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'stock-cat-chip-del';
      del.textContent = '×';
      del.title = `刪除自訂分類「${custom}」`;
      del.addEventListener('click', async () => {
        const usingAssets = snap.assetItems.filter(
          (a) => !a.deletedAt && normalizeStockCategory(a.stockCategory) === custom
        );
        if (usingAssets.length > 0) {
          if (
            !confirm(
              `目前有 ${usingAssets.length} 檔持股使用「${custom}」。確定移除此自訂分類並將這些持股改為「未分類」？`
            )
          ) {
            return;
          }
          for (const a of usingAssets) {
            await ctx.engine.updateAssetStockCategory(a.id, '');
          }
        }
        const nextCustom = customCats.filter((c) => c !== custom);
        await ctx.engine.saveCustomStockCategories(nextCustom);
        showToast(`已移除自訂分類：${custom}`, 'success');
        ctx.scheduleSync();
        renderContent();
      });
      pill.appendChild(txt);
      pill.appendChild(del);
      tagRow.appendChild(pill);
    }
    s1.appendChild(tagRow);

    const addForm = document.createElement('form');
    addForm.className = 'stock-cat-inline-add';
    const addInp = document.createElement('input');
    addInp.type = 'text';
    addInp.maxLength = 24;
    addInp.placeholder = '輸入新分類名稱（如：債券ETF、高股息、美股科技）';
    const addBtn = document.createElement('button');
    addBtn.type = 'submit';
    addBtn.className = 'btn btn-primary btn-sm';
    addBtn.textContent = '+ 新增分類';
    addForm.appendChild(addInp);
    addForm.appendChild(addBtn);
    bindSubmit(addForm, async (ev) => {
      ev.preventDefault();
      const cleaned = normalizeStockCategory(addInp.value);
      if (!cleaned) {
        showToast('請輸入分類名稱', 'error');
        return;
      }
      if (DEFAULT_STOCK_CATEGORIES.includes(cleaned) || customCats.includes(cleaned)) {
        showToast(`分類「${cleaned}」已存在`, 'error');
        return;
      }
      await ctx.engine.saveCustomStockCategories([...customCats, cleaned]);
      showToast(`已新增自訂分類：${cleaned}`, 'success');
      ctx.scheduleSync();
      renderContent();
    });
    s1.appendChild(addForm);
    body.appendChild(s1);

    // Section 2: Quick batch-tagging per stock
    const s2 = document.createElement('div');
    s2.className = 'stock-cat-section';
    const s2Title = document.createElement('div');
    s2Title.className = 'section-label';
    s2Title.textContent = `快速標記各檔持股（共 ${portfolio.positions.length} 檔，點一下立即儲存）`;
    s2.appendChild(s2Title);

    if (!portfolio.positions.length) {
      const empty = document.createElement('div');
      empty.className = 'list-empty';
      empty.textContent = '目前尚未建立股票持股';
      s2.appendChild(empty);
    } else {
      const rows = document.createElement('div');
      rows.className = 'stock-cat-batch-list';

      for (const pos of portfolio.positions) {
        const row = document.createElement('div');
        row.className = 'cat-manage-row';

        const header = document.createElement('div');
        header.className = 'cat-manage-head';
        const nm = document.createElement('strong');
        nm.textContent = pos.asset.itemName;
        header.appendChild(nm);
        if (pos.asset.ticker) {
          const tk = document.createElement('span');
          tk.className = 'badge';
          tk.style.marginRight = '0';
          tk.textContent = pos.asset.ticker;
          header.appendChild(tk);
        }
        row.appendChild(header);

        const curCat = normalizeStockCategory(pos.asset.stockCategory);
        const pillWrap = document.createElement('div');
        pillWrap.className = 'quick-row';

        const choices: Array<{ label: string; value: string }> = [
          ...allCats.map((c) => ({ label: c, value: c })),
          { label: '未分類', value: '' },
        ];
        for (const ch of choices) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'chip-btn sm' + (curCat === ch.value ? ' active' : '');
          b.textContent = ch.label;
          b.addEventListener('click', async () => {
            await ctx.engine.updateAssetStockCategory(pos.asset.id, ch.value);
            ctx.scheduleSync();
            renderContent();
          });
          pillWrap.appendChild(b);
        }
        row.appendChild(pillWrap);
        rows.appendChild(row);
      }
      s2.appendChild(rows);
    }
    body.appendChild(s2);

    const footerBtn = document.createElement('button');
    footerBtn.type = 'button';
    footerBtn.className = 'btn btn-primary btn-block';
    footerBtn.style.marginTop = '12px';
    footerBtn.textContent = '完成並檢視「持股分類」圖表';
    footerBtn.addEventListener('click', () => {
      ctx.state.stockChartDimension = 'category';
      ctx.state.stockChartHighlight = null;
      localStorage.setItem('finance_stock_chart_dim', 'category');
      closeModal();
      onReRender();
    });
    body.appendChild(footerBtn);
  };

  renderContent();
}
