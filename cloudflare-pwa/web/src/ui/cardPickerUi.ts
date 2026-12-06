/**
 * v2.42.0: 刷卡選卡速查表彈窗（按需載入）。
 * - 頂部模擬器：分類＋店名關鍵字＋試算金額 → 即時排行各卡實質回饋與免息期
 * - 下方各卡規則本期額度進度條（已刷 / 封頂上限、距離結帳天數）
 */
import { computeCardRuleUsage, recommendCreditCards } from '../../../shared/cardPerks';
import { isCreditCardAsset } from '../../../shared/creditCard';
import { todayInTimeZone } from '../../../shared/dates';
import { getAllConsumptionCategories } from './categoryBudgetUi';
import { openCreditCardModal } from './creditCardUi';
import { fmtMoney, fmtPct, openModal } from './helpers';
import type { UiContext } from './state';

export function openCardPickerModal(
  ctx: UiContext,
  prefill?: { category?: string; itemName?: string; amount?: number }
): void {
  const body = openModal('🃏 刷卡選卡小幫手');
  const snap = ctx.engine.getSnapshot();
  const masked = ctx.state.masked;
  const today = todayInTimeZone();
  const cards = snap.assetItems.filter((a) => !a.deletedAt && isCreditCardAsset(a));

  if (!cards.length) {
    const empty = document.createElement('div');
    empty.className = 'list-empty';
    empty.textContent = '目前尚未建立信用卡，請先到「資產 → 信用卡與分期」新增卡片。';
    body.appendChild(empty);
    return;
  }

  const allCats = getAllConsumptionCategories(ctx);

  // 模擬條件列
  const simCard = document.createElement('div');
  simCard.className = 'card compact';
  simCard.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin-bottom:12px';

  const row1 = document.createElement('div');
  row1.className = 'row-2';

  const catSel = document.createElement('select');
  catSel.setAttribute('aria-label', '試算消費分類');
  catSel.add(new Option('（不限分類）', ''));
  for (const c of allCats) catSel.add(new Option(c, c));
  if (prefill?.category && allCats.includes(prefill.category)) catSel.value = prefill.category;

  const amtInput = document.createElement('input');
  amtInput.type = 'number';
  amtInput.inputMode = 'decimal';
  amtInput.min = '0';
  amtInput.step = 'any';
  amtInput.className = 'tnum';
  amtInput.placeholder = '試算金額 (TWD)';
  amtInput.value = prefill?.amount && prefill.amount > 0 ? String(prefill.amount) : '1000';

  row1.appendChild(catSel);
  row1.appendChild(amtInput);

  const kwInput = document.createElement('input');
  kwInput.type = 'text';
  kwInput.placeholder = '店名或通路關鍵字（例如：LINE Pay、蝦皮、全聯）';
  kwInput.value = prefill?.itemName || '';

  simCard.appendChild(row1);
  simCard.appendChild(kwInput);
  body.appendChild(simCard);

  const rankHost = document.createElement('div');
  rankHost.style.marginBottom = '14px';
  body.appendChild(rankHost);

  const renderRanking = () => {
    const amount = Math.max(0, Number(amtInput.value || 0));
    const recs = recommendCreditCards(
      {
        category: catSel.value,
        itemName: kwInput.value,
        note: '',
        amountNative: amount,
        currency: 'TWD',
        dateYmd: today,
      },
      snap.assetItems,
      snap.cashflowLogs,
      snap.settings
    );

    rankHost.innerHTML = '';
    const title = document.createElement('div');
    title.className = 'section-label';
    title.textContent = '推薦排行（回饋高者優先，平手時免息期長者優先）';
    rankHost.appendChild(title);

    const list = document.createElement('div');
    list.className = 'list-group';
    recs.forEach((rec, idx) => {
      const row = document.createElement('div');
      row.className = 'list-row';
      row.style.cssText = 'display:flex;justify-content:space-between;align-items:center;padding:10px 12px;gap:8px';

      const left = document.createElement('div');
      const nameLine = document.createElement('div');
      nameLine.style.fontWeight = '700';
      nameLine.textContent = `${idx === 0 ? '🥇 ' : idx === 1 ? '🥈 ' : idx === 2 ? '🥉 ' : ''}${rec.card.itemName}`;

      const subLine = document.createElement('div');
      subLine.className = 'muted tnum';
      subLine.style.fontSize = '11px';
      const details: string[] = [];
      if (rec.matchedRule) {
        if (rec.cappedOut) {
          details.push(`⚠️「${rec.matchedRule.label}」本期已滿額（退回 ${fmtPct(rec.effectiveRatePct, 2)}）`);
        } else if (rec.willExceedCapBy > 0) {
          details.push(`「${rec.matchedRule.label}」超額 ${fmtMoney(rec.willExceedCapBy, masked, '')} 降回保底`);
        } else {
          details.push(rec.matchedRule.label);
          if (rec.remainingSpendNative !== null) {
            details.push(`尚可刷 ${fmtMoney(rec.remainingSpendNative, masked, '')}`);
          }
        }
      } else {
        details.push('未設回饋規則');
      }
      details.push(`距繳款 ${rec.daysToDue} 天`);
      subLine.textContent = details.join(' · ');

      left.appendChild(nameLine);
      left.appendChild(subLine);

      const right = document.createElement('div');
      right.className = 'tnum';
      right.style.cssText = 'text-align:right;flex-shrink:0';
      const rateEl = document.createElement('div');
      rateEl.style.cssText = `font-weight:700;font-size:15px;color:${rec.effectiveRatePct > 0 ? 'var(--pos)' : 'var(--text-secondary)'}`;
      rateEl.textContent = fmtPct(rec.effectiveRatePct, 2);
      right.appendChild(rateEl);
      if (amount > 0 && rec.estimatedRewardTwd > 0) {
        const rewEl = document.createElement('div');
        rewEl.className = 'muted';
        rewEl.style.fontSize = '11px';
        rewEl.textContent = masked ? '回饋 •••' : `約回饋 ${fmtMoney(rec.estimatedRewardTwd, false)}`;
        right.appendChild(rewEl);
      }

      row.appendChild(left);
      row.appendChild(right);
      list.appendChild(row);
    });
    rankHost.appendChild(list);
  };

  catSel.addEventListener('change', renderRanking);
  amtInput.addEventListener('input', renderRanking);
  kwInput.addEventListener('input', renderRanking);
  renderRanking();

  // 各卡本期額度總覽
  const secTitle = document.createElement('div');
  secTitle.className = 'section-label';
  secTitle.textContent = '各卡回饋規則與本期額度';
  body.appendChild(secTitle);

  const cardsWrap = document.createElement('div');
  cardsWrap.style.cssText = 'display:flex;flex-direction:column;gap:10px';
  for (const card of cards) {
    const overview = computeCardRuleUsage(card, snap.cashflowLogs, today, snap.settings);
    const box = document.createElement('div');
    box.className = 'card compact';

    const head = document.createElement('div');
    head.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px';
    const titleSpan = document.createElement('span');
    titleSpan.style.fontWeight = '700';
    titleSpan.textContent = `${card.itemName}`;
    const metaRight = document.createElement('div');
    metaRight.style.cssText = 'display:flex;align-items:center;gap:6px';
    const closeInfo = document.createElement('span');
    closeInfo.className = 'muted tnum';
    closeInfo.style.fontSize = '11px';
    closeInfo.textContent = `距結帳 ${overview.daysToClose} 天`;
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn-outline btn-sm';
    editBtn.textContent = '編輯規則';
    editBtn.addEventListener('click', () => openCreditCardModal(ctx, card));
    metaRight.appendChild(closeInfo);
    metaRight.appendChild(editBtn);
    head.appendChild(titleSpan);
    head.appendChild(metaRight);
    box.appendChild(head);

    if (!overview.rules.length) {
      const none = document.createElement('div');
      none.className = 'muted';
      none.style.fontSize = '12px';
      none.textContent = '尚未設定回饋規則，點「編輯規則」新增。';
      box.appendChild(none);
    } else {
      for (const rs of overview.rules) {
        const line = document.createElement('div');
        line.style.marginTop = '6px';
        const top = document.createElement('div');
        top.className = 'cat-env-top tnum';
        top.style.fontSize = '12px';
        const l = document.createElement('span');
        l.textContent = `${rs.rule.label} (${fmtPct(rs.rule.ratePct, 2)})`;
        const r = document.createElement('span');
        r.className = 'muted';
        r.textContent =
          rs.spendCapNative !== null
            ? masked
              ? `${fmtPct(rs.usagePct || 0, 0)}`
              : `${fmtMoney(rs.usedSpendNative, false, '')} / ${fmtMoney(rs.spendCapNative, false, '')}`
            : '無上限';
        top.appendChild(l);
        top.appendChild(r);
        line.appendChild(top);
        if (rs.spendCapNative !== null && rs.usagePct !== null) {
          const level = rs.isCappedOut ? 'over' : rs.usagePct >= 80 ? 'warn' : 'ok';
          const track = document.createElement('div');
          track.className = 'cat-env-track';
          const fill = document.createElement('div');
          fill.className = `cat-env-fill is-${level}`;
          fill.style.width = `${Math.min(100, Math.max(0, rs.usagePct))}%`;
          track.appendChild(fill);
          line.appendChild(track);
        }
        box.appendChild(line);
      }
    }
    cardsWrap.appendChild(box);
  }
  body.appendChild(cardsWrap);
}
