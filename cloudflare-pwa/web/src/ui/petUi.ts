/**
 * v2.12.0: 小平安 —— 在畫面底部（導覽列上方）走來走去的巴哥犬。
 *
 * - 平常坐著呼吸；每隔幾秒四處張望，或往左右跳幾步換位置。
 * - 手指點畫面（電腦上是滑鼠移動）時，轉頭看向那裡。
 * - 點牠會跳一下並說一句話，內容跟著本月預算使用率（隱藏金額時不說數字）。
 * - 打開 App／解鎖時揮手打招呼；記一筆收入會跳起來；超支時垂頭喪氣；打開總覽時托著下巴思考。
 * - 捲動畫面時先躲起來，停下來再出現，避免擋住內容。
 * - 只用換圖與 Web Animations，不需要放寬 CSP；系統開了「減少動態效果」時不跳、不走，只換表情。
 * - 開關存在這台裝置（設定 → 小平安）。
 */
import { computeBudgetUsage } from '../../../shared/budget';
import {
  aggregatePeriodMetrics,
  computeSinkingReserveForMonth,
  getEffectiveLedgerId,
} from '../../../shared/calculations';
import { DEFAULT_LEDGER_ID } from '../../../shared/constants';
import { todayInTimeZone } from '../../../shared/dates';
import { resolveActiveLedger } from './ledgerUi';
import {
  PET_ALL_SPRITES,
  PET_NAME,
  isIncomeType,
  lookFrameForOffset,
  petEntryMessage,
  petGreeting,
  petMoodFromBudget,
  petRoamTarget,
  petSpriteUrl,
  petTapMessage,
  readPetEnabled,
  writePetEnabled,
  type PetMood,
  type PetSprite,
} from './petLogic';
import type { AppUiState, UiContext } from './state';

const PET_WIDTH = 64;
const EDGE_GAP = 8;
/** 經典版右下角計算機按鈕（right 16px、寬 46px）留出的空間 */
const CALC_FAB_SPACE = 16 + 46 + 10;
const LOOK_HOLD_MS = 2000;
const SCROLL_SHOW_DELAY_MS = 900;

interface PetRuntime {
  root: HTMLDivElement;
  body: HTMLDivElement;
  img: HTMLImageElement;
  bubble: HTMLDivElement;
  x: number;
  sprite: PetSprite;
  /** 動作（揮手、跳、閒逛）進行中，視線跟隨與閒置動作先不打擾 */
  busyUntil: number;
  timers: Set<number>;
  idleTimer: number | null;
  lookTimer: number | null;
  bubbleTimer: number | null;
  scrollTimer: number | null;
  abort: AbortController;
  wasConcealed: boolean;
  observer: MutationObserver;
}

let petCtx: UiContext | null = null;
let rt: PetRuntime | null = null;
let preloaded = false;
let overviewHintShown = false;

const reducedMotion = (): boolean =>
  typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const isConcealed = (): boolean =>
  document.body.classList.contains('app-concealed') || document.body.classList.contains('app-backgrounded');

function later(run: PetRuntime, ms: number, fn: () => void): number {
  const id = window.setTimeout(() => {
    run.timers.delete(id);
    if (rt === run) fn();
  }, ms);
  run.timers.add(id);
  return id;
}

const wait = (run: PetRuntime, ms: number) => new Promise<boolean>((resolve) => later(run, ms, () => resolve(rt === run)));

function preloadSprites(): void {
  if (preloaded) return;
  preloaded = true;
  for (const s of PET_ALL_SPRITES) {
    const img = new Image();
    img.decoding = 'async';
    img.src = petSpriteUrl(s);
  }
}

function setSprite(run: PetRuntime, sprite: PetSprite): void {
  if (run.sprite === sprite) return;
  run.sprite = sprite;
  run.img.src = petSpriteUrl(sprite);
  run.root.dataset.sprite = sprite;
  run.img.classList.toggle('breathing', sprite === 'idle');
}

/** 本月（今天所在月份）目前帳本的預算使用率；沒有預算時回傳 null。算法同首頁預算卡。 */
export function currentBudgetUsagePct(ctx: UiContext): number | null {
  try {
    const snap = ctx.engine.getSnapshot();
    const ledger = resolveActiveLedger(ctx);
    const ym = todayInTimeZone().slice(0, 7);
    const isDefault = ledger.id === DEFAULT_LEDGER_ID;
    const budget = isDefault ? snap.settings.monthlyDailyBudget : Number(ledger.monthlyDailyBudget || 0);
    if (!(budget > 0)) return null;
    const logs = snap.cashflowLogs.filter(
      (l) => !l.deletedAt && getEffectiveLedgerId(l) === ledger.id && l.yearMonth === ym
    );
    const sinking = isDefault ? computeSinkingReserveForMonth(snap.sinkingItems, ym) : 0;
    const monthly = aggregatePeriodMetrics(logs, sinking, isDefault, isDefault ? snap.sinkingItems : undefined);
    return (computeBudgetUsage(monthly, snap.settings.budgetScope).spent / budget) * 100;
  } catch {
    return null;
  }
}

function currentMood(): { mood: PetMood; pct: number | null } {
  const pct = petCtx ? currentBudgetUsagePct(petCtx) : null;
  return { mood: petMoodFromBudget(pct), pct };
}

function say(run: PetRuntime, text: string, ms = 2600): void {
  run.bubble.textContent = text;
  // keep the bubble on screen: open it toward the side with more room
  run.bubble.classList.toggle('align-right', run.x + PET_WIDTH / 2 > window.innerWidth / 2);
  run.bubble.classList.add('show');
  if (run.bubbleTimer !== null) window.clearTimeout(run.bubbleTimer);
  run.bubbleTimer = later(run, ms, () => run.bubble.classList.remove('show'));
}

function hideBubble(run: PetRuntime): void {
  run.bubble.classList.remove('show');
}

function maxX(): number {
  const fab = document.getElementById('calcFabBtn');
  const fabShown = Boolean(fab && fab.offsetParent !== null);
  return Math.max(EDGE_GAP, window.innerWidth - PET_WIDTH - (fabShown ? CALC_FAB_SPACE : EDGE_GAP + 4));
}

function placeAt(run: PetRuntime, x: number, animateMs = 0): void {
  run.x = Math.round(Math.min(maxX(), Math.max(EDGE_GAP, x)));
  run.root.style.transition = animateMs > 0 ? `transform ${animateMs}ms linear, opacity 0.25s ease` : '';
  run.root.style.transform = `translate3d(${run.x}px, 0, 0)`;
}

function backToIdle(run: PetRuntime): void {
  setSprite(run, 'idle');
}

/** 保持某個姿勢一段時間後回到待機 */
function holdPose(run: PetRuntime, sprite: PetSprite, ms: number): void {
  setSprite(run, sprite);
  run.busyUntil = Date.now() + ms;
  later(run, ms, () => {
    if (run.sprite === sprite) backToIdle(run);
  });
}

function jump(run: PetRuntime, height = 34): void {
  if (reducedMotion()) {
    holdPose(run, 'jumping', 700);
    return;
  }
  setSprite(run, 'jumping');
  run.busyUntil = Date.now() + 700;
  run.body.animate(
    [
      { transform: 'translateY(0) scale(1, 1)' },
      { transform: 'translateY(2px) scale(1.07, 0.9)', offset: 0.12 },
      { transform: `translateY(-${height}px) scale(0.96, 1.05)`, offset: 0.48 },
      { transform: 'translateY(0) scale(1.07, 0.92)', offset: 0.86 },
      { transform: 'translateY(0) scale(1, 1)' },
    ],
    { duration: 640, easing: 'ease-out' }
  );
  later(run, 660, () => {
    if (run.sprite === 'jumping') backToIdle(run);
  });
}

function wave(run: PetRuntime, text?: string): void {
  setSprite(run, 'waving');
  run.busyUntil = Date.now() + 1700;
  if (!reducedMotion()) {
    run.img.animate(
      [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(-4deg)' },
        { transform: 'rotate(3deg)' },
        { transform: 'rotate(-4deg)' },
        { transform: 'rotate(3deg)' },
        { transform: 'rotate(0deg)' },
      ],
      { duration: 1400, easing: 'ease-in-out' }
    );
  }
  if (text) say(run, text, 2800);
  later(run, 1700, () => {
    if (run.sprite === 'waving') backToIdle(run);
  });
}

/** 先轉頭看要去的方向，再一小步一小步跳過去 */
async function roam(run: PetRuntime): Promise<void> {
  const target = petRoamTarget(run.x, EDGE_GAP, maxX(), Math.random());
  const distance = target - run.x;
  if (Math.abs(distance) < 8) return;
  const steps = Math.max(1, Math.ceil(Math.abs(distance) / 44));
  const hopMs = 340;
  run.busyUntil = Date.now() + 320 + steps * (hopMs + 30) + 200;
  hideBubble(run);
  setSprite(run, distance > 0 ? 'look-090' : 'look-270');
  if (!(await wait(run, 320))) return;
  for (let i = 1; i <= steps; i++) {
    if (isConcealed()) break;
    setSprite(run, 'jumping');
    placeAt(run, run.x + distance / steps, hopMs);
    run.body.animate(
      [
        { transform: 'translateY(0) scale(1, 1)' },
        { transform: 'translateY(-14px) scale(0.98, 1.03)', offset: 0.5 },
        { transform: 'translateY(0) scale(1.05, 0.94)', offset: 0.9 },
        { transform: 'translateY(0) scale(1, 1)' },
      ],
      { duration: hopMs, easing: 'ease-in-out' }
    );
    if (!(await wait(run, hopMs + 30))) return;
  }
  placeAt(run, target);
  backToIdle(run);
}

function glance(run: PetRuntime): void {
  const options: PetSprite[] = ['look-090', 'look-270', 'look-045', 'look-315', 'look-000'];
  holdPose(run, options[Math.floor(Math.random() * options.length)], 1100);
}

function idleAction(run: PetRuntime): void {
  if (document.hidden || isConcealed() || Date.now() < run.busyUntil || run.root.classList.contains('tucked')) return;
  const { mood } = currentMood();
  const r = Math.random();
  if (reducedMotion()) {
    if (r < 0.6) glance(run);
    return;
  }
  if (r < 0.5) {
    void roam(run);
  } else if (r < 0.8) {
    glance(run);
  } else if (mood === 'sad' || mood === 'worried') {
    holdPose(run, 'look-180', 1800); // 垂頭喪氣
  } else {
    jump(run, 14);
  }
}

function scheduleIdle(run: PetRuntime): void {
  run.idleTimer = later(run, 6000 + Math.random() * 6000, () => {
    idleAction(run);
    scheduleIdle(run);
  });
}

function onPointer(run: PetRuntime, e: PointerEvent): void {
  if (e.type === 'pointermove' && e.pointerType !== 'mouse') return;
  if (Date.now() < run.busyUntil || isConcealed() || run.root.classList.contains('tucked')) return;
  if (e.target instanceof Node && run.root.contains(e.target)) return;
  const rect = run.img.getBoundingClientRect();
  const frame = lookFrameForOffset(e.clientX - (rect.left + rect.width / 2), e.clientY - (rect.top + rect.height * 0.32), 24);
  if (!frame) return;
  setSprite(run, frame);
  if (run.lookTimer !== null) window.clearTimeout(run.lookTimer);
  run.lookTimer = later(run, LOOK_HOLD_MS, () => {
    if (run.sprite.startsWith('look-')) backToIdle(run);
  });
}

function onTap(run: PetRuntime): void {
  if (isConcealed()) return;
  const { mood, pct } = currentMood();
  jump(run);
  say(run, petTapMessage(mood, pct, Boolean(petCtx?.state.masked), Math.random()));
}

function onScroll(run: PetRuntime): void {
  run.root.classList.add('tucked');
  hideBubble(run);
  if (run.scrollTimer !== null) window.clearTimeout(run.scrollTimer);
  run.scrollTimer = later(run, SCROLL_SHOW_DELAY_MS, () => run.root.classList.remove('tucked'));
}

function greet(run: PetRuntime): void {
  wave(run, petGreeting(new Date().getHours()));
}

function mount(): void {
  if (rt) return;
  preloadSprites();
  const root = document.createElement('div');
  root.className = 'pet-buddy';
  root.id = 'petBuddy';
  root.setAttribute('aria-hidden', 'true'); // decorative: everything it says is also on screen elsewhere
  const bubble = document.createElement('div');
  bubble.className = 'pet-bubble';
  const body = document.createElement('div');
  body.className = 'pet-body';
  const img = document.createElement('img');
  img.className = 'pet-img breathing';
  img.alt = '';
  img.draggable = false;
  img.width = PET_WIDTH;
  img.src = petSpriteUrl('idle');
  img.title = PET_NAME;
  body.appendChild(img);
  root.appendChild(bubble);
  root.appendChild(body);
  document.body.appendChild(root);

  const abort = new AbortController();
  const run: PetRuntime = {
    root,
    body,
    img,
    bubble,
    x: EDGE_GAP,
    sprite: 'idle',
    busyUntil: 0,
    timers: new Set(),
    idleTimer: null,
    lookTimer: null,
    bubbleTimer: null,
    scrollTimer: null,
    abort,
    wasConcealed: isConcealed(),
    observer: new MutationObserver(() => {
      const concealed = isConcealed();
      if (run.wasConcealed && !concealed) later(run, 450, () => greet(run)); // just unlocked / signed in
      if (concealed) hideBubble(run);
      run.wasConcealed = concealed;
    }),
  };
  rt = run;
  root.dataset.sprite = 'idle';
  placeAt(run, Math.round(window.innerWidth * 0.12));

  const opts = { signal: abort.signal, passive: true } as const;
  img.addEventListener('click', () => onTap(run), { signal: abort.signal });
  window.addEventListener('pointermove', (e) => onPointer(run, e), opts);
  window.addEventListener('pointerdown', (e) => onPointer(run, e), opts);
  window.addEventListener('scroll', () => onScroll(run), opts);
  window.addEventListener('resize', () => placeAt(run, run.x), opts);
  run.observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });

  if (!run.wasConcealed) later(run, 900, () => greet(run));
  scheduleIdle(run);
}

function unmount(): void {
  const run = rt;
  if (!run) return;
  rt = null;
  run.abort.abort();
  run.observer.disconnect();
  for (const id of run.timers) window.clearTimeout(id);
  run.timers.clear();
  run.root.remove();
}

export function isPetEnabled(): boolean {
  return readPetEnabled(safeStorage());
}

export function setPetEnabled(enabled: boolean): void {
  writePetEnabled(safeStorage(), enabled);
  if (enabled) mount();
  else unmount();
}

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function initPet(ctx: UiContext): void {
  petCtx = ctx;
  if (isPetEnabled()) mount();
}

/** 換分頁時：打開總覽／資產時托著下巴看一看 */
export function petOnTabChange(tab: AppUiState['activeTab']): void {
  const run = rt;
  if (!run || isConcealed()) return;
  if (tab === 'overview' || tab === 'assets') {
    holdPose(run, 'review', 2200);
    if (tab === 'overview' && !overviewHintShown) {
      overviewHintShown = true;
      say(run, '讓我看看這個月…');
    }
  }
}

/** 記完一筆：收入跳起來，超支就垂頭喪氣 */
export function petOnEntrySaved(type: string): void {
  const run = rt;
  if (!run || isConcealed()) return;
  const { mood } = currentMood();
  const income = isIncomeType(type);
  // let the quick-add sheet close first so the reaction is visible
  later(run, 350, () => {
    if (income) jump(run, 40);
    else if (mood === 'sad') holdPose(run, 'look-180', 2200);
    else jump(run, 16);
    say(run, petEntryMessage(income ? 'income' : 'expense', mood));
  });
}
