import { computeDividendCalendar } from '../../../shared/analytics';
import { aggregatePeriodMetrics, filterCashFlowsByLedgerScope, isStockAsset } from '../../../shared/calculations';
import { todayInTimeZone } from '../../../shared/dates';
import { addYearsYmd, projectDividends } from '../../../shared/dividendForecast';
import { fmtMoney, fmtPct, fmtRaw } from './helpers';
import { getActiveLedgers } from './ledgerUi';
import type { UiContext } from './state';

function estimateMonthlyConsumptionTwd(ctx: UiContext, year: number): number {
  const snap = ctx.engine.getSnapshot();
  const ledgers = getActiveLedgers(ctx);
  const netWorthLogs = filterCashFlowsByLedgerScope(snap.cashflowLogs, 'net_worth', ledgers);
  const yearLogs = netWorthLogs.filter((l) => l.yearMonth.startsWith(`${year}-`));
  if (!yearLogs.length) return 0;
  const distinctMonths = new Set(yearLogs.map((l) => l.yearMonth)).size;
  if (distinctMonths <= 0) return 0;
  const metrics = aggregatePeriodMetrics(yearLogs, 0, false);
  return Math.round(metrics.totalConsumption / distinctMonths);
}

export function renderDividendCalendarCard(ctx: UiContext, container: HTMLElement): void {
  const snap = ctx.engine.getSnapshot();
  const masked = ctx.state.masked;
  const year = ctx.state.dividendCalendarYear || ctx.state.selectedYear;
  const monthlyCons = estimateMonthlyConsumptionTwd(ctx, year);

  const today = todayInTimeZone();
  const todayYear = Number(today.slice(0, 4));
  const forecastBase = {
    assets: snap.assetItems, transactions: snap.stockTransactions || [], cashflowLogs: snap.cashflowLogs, fx: snap.settings,
  };
  // Pkg J1: 年份選單納入「今天起 12 個月內有預估」的年度；所選年度早於今年時不預估
  const horizon = addYearsYmd(today, 1) || today;
  const projectedYears = Array.from(new Set(
    projectDividends({ ...forecastBase, fromYmd: today, throughYmd: horizon }).map((p) => Number(p.date.slice(0, 4)))
  ));
  const yearStart = `${year}-01-01`;
  const projected = year < todayYear ? [] : projectDividends({
    ...forecastBase, fromYmd: yearStart > today ? yearStart : today, throughYmd: `${year}-12-31`,
  });

  const cal = computeDividendCalendar(
    snap.assetItems,
    snap.stockTransactions || [],
    snap.settings,
    year,
    monthlyCons,
    {
      cashflowLogs: snap.cashflowLogs,
      referenceDateYmd: today,
      projected,
      projectedYears,
    }
  );

  container.innerHTML = '';
  // Show card whenever user has at least 1 holding or any dividend record
  const hasAnyHolding = snap.assetItems.some((a) => isStockAsset(a));
  if (!hasAnyHolding && cal.txCount === 0 && cal.projectedCount === 0 && cal.availableYears.length <= 1) {
    container.style.display = 'none';
    return;
  }
  container.style.display = 'flex';

  // Header + Year switcher
  const head = document.createElement('div');
  head.className = 'card-header';
  head.style.marginBottom = '10px';

  const titleWrap = document.createElement('div');
  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = '持股配息月曆';
  const sub = document.createElement('div');
  sub.className = 'muted';
  sub.textContent = cal.hasEstimatedFx
    ? '點擊月份柱狀檢視明細 · 未連動流水帳之外幣配息以現行匯率估算'
    : '點擊月份柱狀檢視各檔配息明細';
  titleWrap.appendChild(title);
  titleWrap.appendChild(sub);

  const yearSel = document.createElement('select');
  yearSel.className = 'div-year-select tnum';
  yearSel.setAttribute('aria-label', '選擇配息年份');
  for (const y of cal.availableYears) {
    const opt = document.createElement('option');
    opt.value = String(y);
    opt.textContent = `${y} 年`;
    if (y === cal.year) opt.selected = true;
    yearSel.appendChild(opt);
  }
  yearSel.addEventListener('change', () => {
    ctx.state.dividendCalendarYear = Number(yearSel.value) || year;
    ctx.state.dividendCalendarSelectedMonth = null;
    renderDividendCalendarCard(ctx, container);
  });

  head.appendChild(titleWrap);
  head.appendChild(yearSel);
  container.appendChild(head);

  // KPI strip
  const kpiRow = document.createElement('div');
  kpiRow.className = 'nw-detail-grid tnum';
  const avgLabel =
    cal.averageMonthsCount < 12 ? `月均被動收入（前${cal.averageMonthsCount}月）` : '月均被動收入（全年）';
  const kpis: Array<[string, string, string]> = [
    ['累計配息總額（已入帳）', fmtMoney(cal.annualTotalTwd, masked), cal.annualTotalTwd > 0 ? 'pos' : ''],
    ...(cal.projectedCount > 0
      ? [['含預估', fmtMoney(cal.annualWithProjectedTwd, masked), 'inv'] as [string, string, string]]
      : []),
    [avgLabel, fmtMoney(cal.monthlyAverageTwd, masked), 'inv'],
    [
      '月均消費覆蓋率',
      cal.expenseCoveragePct !== null
        ? masked
          ? '••%'
          : fmtPct(cal.expenseCoveragePct, 1)
        : '--',
      cal.expenseCoveragePct !== null && cal.expenseCoveragePct >= 10 ? 'pos' : '',
    ],
  ];
  for (const [k, v, cls] of kpis) {
    const cell = document.createElement('div');
    cell.className = 'nw-detail-cell';
    const kl = document.createElement('span');
    kl.className = 'ledger-summary-k';
    kl.textContent = k;
    const vl = document.createElement('strong');
    vl.className = 'ledger-summary-v' + (cls ? ' ' + cls : '');
    vl.textContent = v;
    cell.appendChild(kl);
    cell.appendChild(vl);
    kpiRow.appendChild(cell);
  }
  container.appendChild(kpiRow);

  if (cal.txCount === 0 && cal.projectedCount === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.style.cssText = 'text-align:center;padding:12px 4px;font-size:12.5px';
    empty.textContent = `${cal.year} 年尚無現金配息紀錄，可於持股卡片點「配息」登錄`;
    container.appendChild(empty);
    return;
  }

  // Pick default selected month (peak month if none selected)
  const selectedMonth =
    ctx.state.dividendCalendarSelectedMonth && ctx.state.dividendCalendarSelectedMonth >= 1 && ctx.state.dividendCalendarSelectedMonth <= 12
      ? ctx.state.dividendCalendarSelectedMonth
      : cal.peakMonth || cal.months.find((m) => m.projectedItems.length)?.month || 1;

  // 12-month bar chart
  const barsWrap = document.createElement('div');
  barsWrap.className = 'div-bars-grid tnum';
  const maxVal = Math.max(1, cal.maxMonthWithProjectedTwd);

  for (const bucket of cal.months) {
    const col = document.createElement('button');
    col.type = 'button';
    col.className =
      'div-bar-col' +
      (bucket.month === selectedMonth ? ' active' : '') +
      (bucket.totalTwd + bucket.projectedTotalTwd > 0 ? ' has-val' : '');
    col.setAttribute('aria-label', `${bucket.month} 月配息 ${fmtMoney(bucket.totalTwd, masked)}${bucket.projectedTotalTwd > 0 ? `，預估 ${fmtMoney(bucket.projectedTotalTwd, masked)}` : ''}`);

    const valLabel = document.createElement('span');
    valLabel.className = 'div-bar-val';
    const labelTotal = bucket.totalTwd + bucket.projectedTotalTwd;
    if (labelTotal > 0 && !masked) {
      valLabel.textContent =
        labelTotal >= 10_000 ? `${(labelTotal / 1000).toFixed(1)}k` : String(Math.round(labelTotal));
    }

    const track = document.createElement('div');
    track.className = 'div-bar-track';
    const fill = document.createElement('div');
    fill.className = 'div-bar-fill';
    track.style.flexDirection = 'column-reverse';
    const pct = bucket.totalTwd > 0 ? Math.max(8, Math.round((bucket.totalTwd / maxVal) * 100)) : 0;
    fill.style.height = `${pct}%`;
    track.appendChild(fill);
    if (bucket.projectedTotalTwd > 0) {
      const projFill = document.createElement('div');
      projFill.className = 'div-bar-fill div-bar-fill-projected';
      projFill.style.height = `${Math.max(8, Math.round((bucket.projectedTotalTwd / maxVal) * 100))}%`;
      track.appendChild(projFill);
    }

    const mLabel = document.createElement('span');
    mLabel.className = 'div-bar-month';
    mLabel.textContent = `${bucket.month}月`;

    col.appendChild(valLabel);
    col.appendChild(track);
    col.appendChild(mLabel);
    col.addEventListener('click', () => {
      ctx.state.dividendCalendarSelectedMonth = bucket.month;
      renderDividendCalendarCard(ctx, container);
    });
    barsWrap.appendChild(col);
  }
  container.appendChild(barsWrap);

  // Selected month detail items
  const selBucket = cal.months[selectedMonth - 1];
  const detailBox = document.createElement('div');
  detailBox.className = 'nw-detail-strip tnum';
  const dHead = document.createElement('div');
  dHead.className = 'nw-detail-head';
  const dTitle = document.createElement('strong');
  dTitle.textContent = `${cal.year} 年 ${selBucket.month} 月配息明細`;
  const dSum = document.createElement('strong');
  dSum.style.color = selBucket.totalTwd > 0 ? 'var(--pos)' : 'var(--text-muted)';
  dSum.textContent = fmtMoney(selBucket.totalTwd, masked)
    + (selBucket.projectedTotalTwd > 0 ? `（預估 +${fmtMoney(selBucket.projectedTotalTwd, masked)}）` : '');
  const hasProjected = selBucket.projectedItems.length > 0;
  dHead.appendChild(dTitle);
  dHead.appendChild(dSum);
  detailBox.appendChild(dHead);

  if (!selBucket.items.length && !hasProjected) {
    const none = document.createElement('div');
    none.className = 'muted';
    none.style.fontSize = '12px';
    none.textContent = '本月無配息入帳';
    detailBox.appendChild(none);
  } else {
    const list = document.createElement('div');
    list.className = 'div-detail-list';
    if (!selBucket.items.length) {
      const none = document.createElement('div');
      none.className = 'muted';
      none.style.fontSize = '12px';
      none.textContent = '本月尚無已入帳配息';
      list.appendChild(none);
    }
    for (const item of selBucket.items) {
      const row = document.createElement('div');
      row.className = 'div-detail-row';
      const left = document.createElement('div');
      const name = document.createElement('div');
      name.style.fontWeight = '600';
      name.textContent = item.ticker ? `${item.assetName} (${item.ticker})` : item.assetName;
      const meta = document.createElement('div');
      meta.className = 'muted';
      meta.style.fontSize = '11px';
      meta.textContent = `${item.date}${item.currency !== 'TWD' ? ` · 原幣 ${fmtRaw(item.rawAmount, item.currency, masked)}` : ''}${item.note ? ` · ${item.note}` : ''}`;
      left.appendChild(name);
      left.appendChild(meta);

      const amt = document.createElement('strong');
      amt.style.color = 'var(--pos)';
      amt.textContent = `+${fmtMoney(item.twdAmount, masked)}`;
      row.appendChild(left);
      row.appendChild(amt);
      list.appendChild(row);
    }
    for (const item of selBucket.projectedItems) {
      const row = document.createElement('div');
      row.className = 'div-detail-row div-detail-row-projected';
      const left = document.createElement('div');
      const name = document.createElement('div');
      name.style.fontWeight = '600';
      name.textContent = `${item.ticker ? `${item.assetName} (${item.ticker})` : item.assetName} · 預估`;
      const meta = document.createElement('div');
      meta.className = 'muted';
      meta.style.fontSize = '11px';
      meta.textContent = `${item.date}${item.currency !== 'TWD' ? ` · 原幣 ${fmtRaw(item.rawAmount, item.currency, masked)}（依目前匯率）` : ''}`;
      left.appendChild(name);
      left.appendChild(meta);
      const amt = document.createElement('strong');
      amt.style.color = 'var(--text-muted)';
      amt.textContent = `+${fmtMoney(item.twdAmount, masked)}`;
      row.appendChild(left);
      row.appendChild(amt);
      list.appendChild(row);
    }
    detailBox.appendChild(list);
  }
  container.appendChild(detailBox);

  if (cal.projectedCount > 0) {
    const note = document.createElement('div');
    note.className = 'muted';
    note.style.cssText = 'font-size:11px;margin-top:8px';
    note.textContent = '預估依過去 12 個月的實際入帳推算，以目前持股與匯率換算，僅供參考。';
    container.appendChild(note);
  }
}
