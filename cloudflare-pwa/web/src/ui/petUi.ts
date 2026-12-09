/**
 * v2.12.0: 小平安 —— 在畫面上走來走去的巴哥犬。
 *
 * - 平常坐著呼吸；每隔幾秒四處張望，或往左右跳幾步換位置。
 * - 手指點畫面（電腦上是滑鼠移動）時，轉頭看向那裡；轉頭會一格一格經過中間的角度（petTurnPath）。
 * - 點牠會跳一下並說一句話，內容跟著本月預算使用率（隱藏金額時不說數字）。
 * - v2.14.0：點牠同時跳出快捷選單（記一筆、立即同步、更新股價、本月預算、隱藏金額、去睡覺）；
 *   同步與更新股價進行中牠會「工作中」（前腳忙著動），完成跳一下，失敗或超支時「失落」低頭再慢慢抬頭。實際動作由 main.ts 用 setPetActions 提供。
 * - 按住可以拖到畫面任何地方，放開後停在那裡（位置記在這台裝置，設定裡可以放回底部）；閒逛時在那一列左右跳。
 * - 打開 App／解鎖時揮手打招呼；記一筆收入會跳起來；超支時垂頭喪氣；打開總覽時托著下巴思考。
 * - 捲動畫面時變半透明、點不到，停下來再恢復，不會擋住要點的東西。
 * - 閒著時輪流換姿勢：歪頭、抬頭看、托下巴想事情、小揮手、伸懶腰、抖一抖、轉身（左右翻面）；
 *   一陣子沒操作（或選單按「去睡覺」）會先往下看、點兩下頭、閉上眼睛，再趴下來睡，頭上飄出 z；點畫面就醒來伸懶腰。
 * - 左右閒逛時先轉頭看要去的方向，空中換成側身跳的圖。
 *
 * 動畫：兩張圖疊在一起交叉淡入換圖（不會一格一格硬切）；跳躍用 requestAnimationFrame 逐格計算
 * 「蹲下蓄力 → 起跳拉長 → 空中弧線＋身體前傾 → 落地壓扁回彈」，只有在空中時水平移動。
 * 只用換圖、inline style 與 Web Animations，不需要放寬 CSP；系統開了「減少動態效果」時不跳、不走，只換表情。
 */
import { computeBudgetUsage, resolveLedgerBudgetScope } from '../../../shared/budget';
import { pickChenSaying } from '../../../shared/aiPetTalk';
import {
  aggregatePeriodMetrics,
  computeSinkingReserveForMonth,
  getEffectiveLedgerId,
} from '../../../shared/calculations';
import { DEFAULT_LEDGER_ID } from '../../../shared/constants';
import { todayInTimeZone } from '../../../shared/dates';
import { resolveActiveLedger } from './ledgerUi';
import {
  PET_WORK_FRAMES,
  PET_SNOW_FRAME_MS,
  petClipFrames,
  petMeditateSequence,
  petPracticeSequence,
  petSkinPreloadSprites,
  petSnowFrame,
  petSpriteIsWide,
  petSpriteIsExtraWide,
  petSwordsSequence,
  petVoice,
  isIncomeType,
  isPetDrag,
  lookFrameForOffset,
  petEntryMessage,
  petFractionToPosition,
  petBudgetMessage,
  petGreeting,
  petHopSprite,
  petMenuItems,
  petMenuPlacement,
  petMoodFromBudget,
  petPositionToFraction,
  petRoamTarget,
  petSadSequence,
  petSpriteHasDirection,
  petSpriteUrl,
  petTaskMessage,
  petTapMessage,
  petTurnPath,
  readPetEnabled,
  readPetSkin,
  petSkinHasClip,
  petWaveSequence,
  petReviewSequence,
  petIdleFidgetSequence,
  petWaitSequence,
  petJumpFrame,
  petRunFrame,
  type PetClip,
  type PetFrameSequence,
  readPetPosition,
  writePetEnabled,
  writePetSkin,
  petSkinInfo,
  type PetSkin,
  writePetPosition,
  type PetMenuAction,
  type PetMood,
  type PetSprite,
  readPetTalkStyle,
  writePetTalkStyle,
  type PetTalkStyle,
} from './petLogic';
import type { AppUiState, UiContext } from './state';

const PET_WIDTH = 64;
/** 圖片 165×202 縮成寬 64 */
const PET_HEIGHT_FALLBACK = 79;
const EDGE_GAP = 8;
/** 離底部基準線這麼近才需要避開計算機按鈕 */
const FAB_ROW_PX = 70;
/** 經典版右下角計算機按鈕（right 16px、寬 46px）留出的空間 */
const CALC_FAB_SPACE = 16 + 46 + 10;
const LOOK_HOLD_MS = 2000;
const SCROLL_SHOW_DELAY_MS = 700;
/** 轉頭時每一格停多久、換圖淡入多久 */
const TURN_STEP_MS = 55;
const FADE_MS = 110;
// v2.38.1: shorter than TURN_STEP_MS so each head-turn frame is fully shown before the next one starts
const TURN_FADE_MS = 50;
/** 閒逛時每一跳 */
const HOP_MS = 460;
const HOP_STRIDE_PX = 46;
/** 沒有操作多久後打瞌睡 */
const SLEEP_AFTER_MS = 40_000;

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  moved: boolean;
  lastX: number;
  tilt: number;
}

interface PetRuntime {
  root: HTMLDivElement;
  /** 跳躍的位移、壓扁拉長與前傾 */
  body: HTMLDivElement;
  /** 兩張疊在一起的圖片：揮手搖擺、呼吸、拖曳都作用在這一層 */
  sprite: HTMLDivElement;
  frames: [HTMLImageElement, HTMLImageElement];
  front: 0 | 1;
  bubble: HTMLDivElement;
  x: number;
  /** 從底部基準位置（導覽列上方）往上移了多少 px */
  y: number;
  current: PetSprite;
  /** 左右翻面（只套用在正面姿勢，視線圖本身有方向，不翻） */
  mirrored: boolean;
  sleeping: boolean;
  lastActivity: number;
  drag: DragState | null;
  /** 動作（揮手、跳、閒逛）進行中，視線跟隨與閒置動作先不打擾 */
  busyUntil: number;
  /** 換新動作時遞增，舊的轉頭／跳躍迴圈看到就停 */
  motionToken: number;
  turnToken: number;
  /** v2.38.1：每次換圖遞增；新圖解碼完才換框，期間又換了別張就作廢 */
  showToken: number;
  timers: Set<number>;
  lookTimer: number | null;
  bubbleTimer: number | null;
  scrollTimer: number | null;
  abort: AbortController;
  wasConcealed: boolean;
  observer: MutationObserver;
  menu: PetMenu | null;
  /** 同步或更新股價進行中 */
  task: PetMenuAction | null;
}

interface PetMenu {
  el: HTMLDivElement;
  abort: AbortController;
}

export interface PetTaskResult {
  ok: boolean;
  /** 失敗原因（小平安會說出來） */
  message?: string;
}

/** main.ts 提供的實際動作：小平安只負責選單和反應 */
export interface PetActionHandlers {
  add: () => void;
  /** v2.16.0: AI 一句話記帳／拍收據（打開記帳表單） */
  ai: () => void;
  photo: () => void;
  /** v2.18.0: 問問帳本 */
  ask: () => void;
  afford: () => void;
  aiReady: () => boolean;
  /** v2.23.0: 小平安 AI 對話；沒有可用的 AI 台詞時回 null（改說內建台詞） */
  aiLine?: (info: { mood: PetMood; usagePct: number | null; masked: boolean; petName: string; breed: string; style: PetTalkStyle }) => string | null;
  sync: () => Promise<PetTaskResult>;
  stocks: () => Promise<PetTaskResult>;
  budget: () => void;
  mask: () => void;
  hasStocks: () => boolean;
}

let petCtx: UiContext | null = null;
let rt: PetRuntime | null = null;
/** v2.20.0：目前選的夥伴（mount 時從這台裝置的設定讀出） */
let skin: PetSkin = 'pug';
let preloadedSkin: PetSkin | null = null;
let overviewHintShown = false;
let actions: PetActionHandlers | null = null;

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

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function preloadSprites(): void {
  if (preloadedSkin === skin) return;
  preloadedSkin = skin;
  for (const s of petSkinPreloadSprites(skin)) {
    const img = new Image();
    img.decoding = 'async';
    img.src = petSpriteUrl(s, skin);
  }
}

const hasClip = (clip: PetClip): boolean => petSkinHasClip(skin, clip);

/** v2.38.0：長片段（靜雪打坐）要用到前才載 */
const clipLoads = new Map<string, Promise<void>>();
/** 開始載入一段長片段；回傳全部載完（或有失敗）時完成的 Promise */
function preloadClip(clip: PetClip): Promise<void> {
  const key = `${skin}/${clip}`;
  const known = clipLoads.get(key);
  if (known) return known;
  if (!hasClip(clip)) return Promise.resolve();
  const load = Promise.all(
    petClipFrames(clip).map(
      (f) =>
        new Promise<void>((resolve) => {
          const img = new Image();
          img.decoding = 'async';
          img.onload = img.onerror = () => resolve();
          img.src = petSpriteUrl(f, skin);
        })
    )
  ).then(() => undefined);
  clipLoads.set(key, load);
  return load;
}
const loadedClips = new Set<string>();

/** v2.38.0：初一、十五飛出來繞圈。圖還沒載完時這次先載、不播（下次閒著再播） */
function flyingSwords(run: PetRuntime): boolean {
  if (!hasClip('swords') || reducedMotion()) return false;
  const key = `${skin}/swords`;
  if (!loadedClips.has(key)) {
    void preloadClip('swords').then(() => loadedClips.add(key));
    return false;
  }
  void playSequence(run, petSwordsSequence(), 0);
  return true;
}

/* ------------------------------------------------------------------ 換圖 */

/**
 * 交叉淡入換圖：後面那張換成新圖後淡入、前面那張淡出。
 * v2.38.1：圖框寬度（一般／1.5 倍／2.5 倍）和翻面要等新圖解碼完才一起換；
 * 否則瀏覽器還顯示舊圖時框先變了，舊圖會被壓扁或拉寬（例如飛劍結束回待機時，
 * 2.5 倍寬的圖被擠進一般寬度，看起來像轉到側面的一張紙片）。
 * v2.38.1：不再「一張淡入、一張同時淡出」——兩張都半透明的那一刻疊起來只剩約 75% 不透明，
 * 逐格動畫（靜雪打坐每 125ms 一格）就會一直閃。改成新圖疊在上面淡入，舊圖在下面保持不透明，
 * 等淡入結束才收掉（transition-delay）。
 */
function showSprite(run: PetRuntime, sprite: PetSprite, fadeMs = FADE_MS): void {
  if (run.current === sprite) return;
  run.current = sprite;
  run.root.dataset.sprite = sprite;
  const token = ++run.showToken;
  const fade = reducedMotion() ? 0 : fadeMs;
  const next = run.front === 0 ? 1 : 0;
  const incoming = run.frames[next];
  const url = petSpriteUrl(sprite, skin);
  // 這張可能還墊在下面等著收掉：先立刻藏起來再換圖，免得新圖在錯的框裡露出來
  incoming.style.transitionDelay = '0ms';
  incoming.style.transitionDuration = '0ms';
  incoming.classList.remove('on');
  const apply = () => {
    if (rt !== run || token !== run.showToken) return;
    const outgoing = run.frames[run.front];
    run.sprite.classList.toggle('breathing', sprite === 'idle');
    run.sprite.classList.toggle('mirrored', run.mirrored && !petSpriteHasDirection(sprite));
    incoming.classList.toggle('wide', petSpriteIsWide(sprite));
    incoming.classList.toggle('xwide', petSpriteIsExtraWide(sprite));
    incoming.style.zIndex = '2';
    outgoing.style.zIndex = '1';
    incoming.style.transitionDelay = '0ms';
    incoming.style.transitionDuration = `${fade}ms`;
    incoming.classList.add('on');
    // 舊圖在下面墊著，等新圖完全淡入才一次收掉
    outgoing.style.transitionDuration = '0ms';
    outgoing.style.transitionDelay = `${fade}ms`;
    outgoing.classList.remove('on');
    run.front = next;
  };
  if (incoming.getAttribute('src') !== url) incoming.src = url;
  if (incoming.complete && incoming.naturalWidth > 0) {
    apply();
    return;
  }
  const decoded = typeof incoming.decode === 'function' ? incoming.decode() : Promise.reject(new Error('no decode'));
  decoded.then(apply, () => {
    // decode() unsupported or failed: fall back to the load event (or give up on error)
    if (incoming.complete) apply();
    else incoming.addEventListener('load', apply, { once: true });
  });
}

/** 轉頭：一格一格經過中間的角度 */
function turnTo(run: PetRuntime, target: PetSprite): Promise<boolean> {
  const token = ++run.turnToken;
  const path = petTurnPath(run.current, target);
  if (!path.length) return Promise.resolve(true);
  return new Promise((resolve) => {
    let i = 0;
    const step = () => {
      if (rt !== run || token !== run.turnToken) return resolve(false);
      const sprite = path[i];
      const last = i === path.length - 1;
      showSprite(run, sprite, last ? FADE_MS : TURN_FADE_MS);
      i++;
      if (last) resolve(true);
      else later(run, TURN_STEP_MS, step);
    };
    step();
  });
}

/** 直接換到某個姿勢（揮手、跳等不是轉頭的換圖），並停下進行中的轉頭 */
function setPose(run: PetRuntime, sprite: PetSprite, fadeMs = FADE_MS): void {
  run.turnToken++;
  showSprite(run, sprite, fadeMs);
}

function backToIdle(run: PetRuntime): void {
  void turnTo(run, 'idle');
}

/** 保持某個姿勢一段時間後回到待機 */
/**
 * v2.20.0：逐格播放一段動作，播完回到待機。被別的動作（拖曳、跳、選單…）打斷就停。
 * 回傳 true 表示完整播完。
 */
async function playSequence(run: PetRuntime, seq: PetFrameSequence, fadeMs = 90): Promise<boolean> {
  const token = ++run.motionToken;
  run.busyUntil = Date.now() + seq.reduce((sum, [, ms]) => sum + ms, 0) + 300;
  for (const [frame, ms] of seq) {
    if (token !== run.motionToken || run.drag || rt !== run) return false;
    setPose(run, frame, fadeMs);
    if (!(await wait(run, ms))) return false;
  }
  if (token !== run.motionToken || run.drag) return false;
  backToIdle(run);
  return true;
}

/** 托著下巴想一想：有逐格動作的夥伴播整段，否則停在單張圖 */
function think(run: PetRuntime, ms: number): void {
  if (hasClip('review') && !reducedMotion()) void playSequence(run, petReviewSequence(Math.max(600, ms - 1540)));
  else holdPose(run, 'review', ms);
}

function holdPose(run: PetRuntime, sprite: PetSprite, ms: number, turn = false): void {
  if (turn) void turnTo(run, sprite);
  else setPose(run, sprite);
  run.busyUntil = Date.now() + ms;
  const token = run.motionToken;
  later(run, ms, () => {
    if (run.motionToken === token && !run.drag) backToIdle(run);
  });
}

/* ------------------------------------------------------------------ 預算與台詞 */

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
    return (computeBudgetUsage(monthly, resolveLedgerBudgetScope(ledger, snap.settings.budgetScope)).spent / budget) * 100;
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
  // keep the bubble on screen: open it toward the side with more room, and below the pet near the top
  run.bubble.classList.toggle('align-right', run.x + PET_WIDTH / 2 > window.innerWidth / 2);
  run.bubble.classList.toggle('below', run.sprite.getBoundingClientRect().top < 72);
  run.bubble.classList.add('show');
  if (run.bubbleTimer !== null) window.clearTimeout(run.bubbleTimer);
  run.bubbleTimer = later(run, ms, () => run.bubble.classList.remove('show'));
}

function hideBubble(run: PetRuntime): void {
  run.bubble.classList.remove('show');
}

/* ------------------------------------------------------------------ 位置 */

/** 拖曳時可以到的最右邊 */
function dragMaxX(): number {
  return Math.max(EDGE_GAP, window.innerWidth - PET_WIDTH - EDGE_GAP);
}

/** 閒逛時的最右邊：在底部那一列時避開經典版的計算機按鈕 */
function roamMaxX(run: PetRuntime): number {
  const fab = document.getElementById('calcFabBtn');
  const fabShown = Boolean(fab && fab.offsetParent !== null);
  if (!fabShown || run.y > FAB_ROW_PX) return dragMaxX();
  return Math.max(EDGE_GAP, window.innerWidth - PET_WIDTH - CALC_FAB_SPACE);
}

/** 最多可以往上移多少：底部基準位置的上緣到畫面頂端（留一點邊） */
function maxY(run: PetRuntime): number {
  const height = run.sprite.offsetHeight || PET_HEIGHT_FALLBACK;
  const baseTop = run.root.getBoundingClientRect().bottom + run.y - height;
  return Math.max(0, Math.round(baseTop - EDGE_GAP));
}

function placeAt(run: PetRuntime, x: number, y = run.y): void {
  run.x = Math.min(dragMaxX(), Math.max(EDGE_GAP, x));
  run.y = Math.min(maxY(run), Math.max(0, y));
  run.root.style.transform = `translate3d(${run.x.toFixed(1)}px, ${(-run.y).toFixed(1)}px, 0)`;
}

function savePosition(run: PetRuntime): void {
  writePetPosition(safeStorage(), petPositionToFraction(run.x - EDGE_GAP, run.y, dragMaxX() - EDGE_GAP, maxY(run)));
}

function restorePosition(run: PetRuntime): void {
  const saved = readPetPosition(safeStorage());
  if (!saved) {
    placeAt(run, Math.round(window.innerWidth * 0.12), 0);
    return;
  }
  // measure from the bottom row: maxY depends on where the pet is now
  placeAt(run, run.x, 0);
  const pos = petFractionToPosition(saved, dragMaxX() - EDGE_GAP, maxY(run));
  placeAt(run, pos.x + EDGE_GAP, pos.y);
}

/** 從目前位置滑到 (x, y)，用 rAF 逐格移動（放回底部時用） */
function glideTo(run: PetRuntime, x: number, y: number, ms: number): void {
  const token = ++run.motionToken;
  const fromX = run.x;
  const fromY = run.y;
  if (reducedMotion() || ms <= 0) {
    placeAt(run, x, y);
    return;
  }
  const start = performance.now();
  const frame = (now: number) => {
    if (rt !== run || token !== run.motionToken) return;
    const t = Math.min(1, (now - start) / ms);
    const e = 1 - Math.pow(1 - t, 3);
    placeAt(run, fromX + (x - fromX) * e, fromY + (y - fromY) * e);
    if (t < 1) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/* ------------------------------------------------------------------ 跳躍 */

const easeOutQuad = (t: number) => 1 - (1 - t) * (1 - t);
const easeInOutSine = (t: number) => -(Math.cos(Math.PI * t) - 1) / 2;

function setBody(run: PetRuntime, lift: number, sx: number, sy: number, tilt: number): void {
  run.body.style.transform =
    lift === 0 && sx === 1 && sy === 1 && tilt === 0
      ? ''
      : `translateY(${(-lift).toFixed(2)}px) rotate(${tilt.toFixed(2)}deg) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
}

interface HopPlan {
  hops: number;
  /** 每一跳水平移動多少 px（負數往左） */
  stride: number;
  height: number;
  hopMs: number;
  /** 在地上時的圖（蓄力、落地） */
  groundSprite: PetSprite;
  /** 空中的圖（預設 jumping；左右閒逛時是側身跳） */
  airSprite?: PetSprite;
  /** v2.20.0：有逐格動作時，依這一跳的進度 p（0～1）決定每一刻的圖，取代 ground／air 兩張 */
  frameFor?: (p: number) => PetSprite;
}

/**
 * 逐格計算的連續跳躍。每一跳分成：
 *   0.00–0.18 蹲下蓄力（壓扁）→ 0.18–0.80 空中（拋物線、拉長再恢復、朝前進方向前傾、水平移動）
 *   → 0.80–1.00 落地壓扁再回彈。
 */
function hop(run: PetRuntime, plan: HopPlan): Promise<boolean> {
  const token = ++run.motionToken;
  const total = plan.hops * plan.hopMs;
  const startX = run.x;
  const dir = Math.sign(plan.stride);
  run.busyUntil = Date.now() + total + 150;
  return new Promise((resolve) => {
    const start = performance.now();
    let lastPhase: 'ground' | 'air' | null = null;
    const frame = (now: number) => {
      if (rt !== run || token !== run.motionToken) return resolve(false);
      const elapsed = Math.min(total, now - start);
      const k = Math.min(plan.hops - 1, Math.floor(elapsed / plan.hopMs));
      const p = (elapsed - k * plan.hopMs) / plan.hopMs;
      let lift = 0;
      let sx = 1;
      let sy = 1;
      let tilt = 0;
      let travelled = k; // finished hops
      let phase: 'ground' | 'air' = 'ground';
      if (p < 0.18) {
        const c = easeInOutSine(p / 0.18);
        sx = 1 + 0.07 * c;
        sy = 1 - 0.1 * c;
        tilt = -dir * 2 * c; // lean back a little before pushing off
      } else if (p < 0.8) {
        phase = 'air';
        const q = (p - 0.18) / 0.62;
        lift = plan.height * Math.sin(Math.PI * q);
        const stretch = Math.max(0, 1 - q * 2.2); // stretched at take-off, round at the top
        sx = 1 - 0.04 * stretch;
        sy = 1 + 0.07 * stretch;
        tilt = dir * 6 * Math.sin(Math.PI * q);
        travelled = k + easeInOutSine(q);
      } else {
        const c = 1 - easeOutQuad((p - 0.8) / 0.2); // 1 → 0
        sx = 1 + 0.08 * c;
        sy = 1 - 0.1 * c;
        travelled = k + 1;
      }
      if (elapsed >= total) {
        lift = 0;
        sx = sy = 1;
        tilt = 0;
        travelled = plan.hops;
        phase = 'ground';
      }
      if (plan.frameFor) {
        const s = plan.frameFor(elapsed >= total ? 1 : p);
        if (s !== run.current) setPose(run, s, 50);
      } else if (phase !== lastPhase) {
        setPose(run, phase === 'air' ? (plan.airSprite ?? 'jumping') : plan.groundSprite, 90);
        lastPhase = phase;
      }
      if (plan.stride !== 0) placeAt(run, startX + plan.stride * travelled);
      setBody(run, lift, sx, sy, tilt);
      if (elapsed < total) requestAnimationFrame(frame);
      else resolve(true);
    };
    requestAnimationFrame(frame);
  });
}

function jump(run: PetRuntime, height = 34): void {
  if (reducedMotion()) {
    holdPose(run, 'jumping', 700);
    return;
  }
  const frameFor = hasClip('jump') ? petJumpFrame : undefined;
  void hop(run, { hops: 1, stride: 0, height, hopMs: 640, groundSprite: 'idle', frameFor }).then((done) => {
    if (done) backToIdle(run);
  });
}

function wave(run: PetRuntime, text?: string): void {
  if (hasClip('wave') && !reducedMotion()) {
    if (text) say(run, text, 2800);
    void playSequence(run, petWaveSequence());
    return;
  }
  run.motionToken++;
  setPose(run, 'waving');
  run.busyUntil = Date.now() + 1800;
  if (!reducedMotion()) {
    run.sprite.animate(
      [
        { transform: 'rotate(0deg)' },
        { transform: 'rotate(-4deg)', offset: 0.18 },
        { transform: 'rotate(3deg)', offset: 0.38 },
        { transform: 'rotate(-4deg)', offset: 0.58 },
        { transform: 'rotate(3deg)', offset: 0.78 },
        { transform: 'rotate(0deg)' },
      ],
      { duration: 1500, easing: 'ease-in-out' }
    );
  }
  if (text) say(run, text, 2800);
  const token = run.motionToken;
  later(run, 1800, () => {
    if (run.motionToken === token && run.current === 'waving') backToIdle(run);
  });
}

/** 先轉頭看要去的方向，再一小步一小步跳過去，最後轉回正面 */
async function roam(run: PetRuntime): Promise<void> {
  const target = petRoamTarget(run.x, EDGE_GAP, roamMaxX(run), Math.random());
  const distance = target - run.x;
  if (Math.abs(distance) < 8) return;
  const hops = Math.max(1, Math.round(Math.abs(distance) / HOP_STRIDE_PX));
  const facing: PetSprite = distance > 0 ? 'look-090' : 'look-270';
  run.busyUntil = Date.now() + 600 + hops * HOP_MS + 400;
  hideBubble(run);
  if (!(await turnTo(run, facing))) return;
  if (!(await wait(run, 160))) return;
  const running = hasClip(distance < 0 ? 'run-left' : 'run-right');
  const done = await hop(run, {
    hops,
    stride: distance / hops,
    height: running ? 9 : 16, // the run frames already bob up and down
    hopMs: HOP_MS,
    groundSprite: facing,
    airSprite: petHopSprite(distance),
    frameFor: running ? (p) => petRunFrame(distance, p) : undefined,
  });
  if (!done) return;
  savePosition(run);
  if (!(await wait(run, 220))) return;
  backToIdle(run);
}

function glance(run: PetRuntime): void {
  const options: PetSprite[] = ['look-090', 'look-270', 'look-045', 'look-315', 'look-000', 'look-112', 'look-247'];
  holdPose(run, options[Math.floor(Math.random() * options.length)], 1300, true);
}

/** 在原地用動畫做出的姿勢（同一張圖，靠旋轉、壓扁拉長變化） */
function animateSprite(run: PetRuntime, keyframes: Keyframe[], ms: number): void {
  if (reducedMotion()) return;
  run.sprite.animate(keyframes, { duration: ms, easing: 'ease-in-out' });
}

/** 歪頭：整隻往一邊傾、停一下再回正 */
function tiltHead(run: PetRuntime): void {
  const side = Math.random() < 0.5 ? -1 : 1;
  void turnTo(run, 'idle');
  run.busyUntil = Date.now() + 1700;
  animateSprite(
    run,
    [
      { transform: 'rotate(0deg)' },
      { transform: `rotate(${side * 9}deg)`, offset: 0.25 },
      { transform: `rotate(${side * 8}deg)`, offset: 0.7 },
      { transform: 'rotate(0deg)' },
    ],
    1600
  );
}

/** 伸懶腰：先往上拉長、再壓低、回彈 */
function stretch(run: PetRuntime): void {
  void turnTo(run, 'look-000');
  run.busyUntil = Date.now() + 1900;
  animateSprite(
    run,
    [
      { transform: 'scale(1, 1)' },
      { transform: 'scale(0.94, 1.1)', offset: 0.35 },
      { transform: 'scale(0.95, 1.09)', offset: 0.55 },
      { transform: 'scale(1.08, 0.92)', offset: 0.78 },
      { transform: 'scale(1, 1)' },
    ],
    1600
  );
  const token = run.motionToken;
  later(run, 1700, () => {
    if (run.motionToken === token && !run.drag) backToIdle(run);
  });
}

/** 抖一抖：快速左右晃 */
function shake(run: PetRuntime): void {
  void turnTo(run, 'idle');
  run.busyUntil = Date.now() + 800;
  animateSprite(
    run,
    [
      { transform: 'rotate(0deg)' },
      { transform: 'rotate(-6deg)', offset: 0.12 },
      { transform: 'rotate(6deg)', offset: 0.26 },
      { transform: 'rotate(-5deg)', offset: 0.4 },
      { transform: 'rotate(5deg)', offset: 0.54 },
      { transform: 'rotate(-3deg)', offset: 0.68 },
      { transform: 'rotate(2deg)', offset: 0.82 },
      { transform: 'rotate(0deg)' },
    ],
    700
  );
}

/** 轉身：側過去再翻成另一面（之後的坐姿、揮手、思考都是反過來的） */
async function turnAround(run: PetRuntime): Promise<void> {
  run.busyUntil = Date.now() + 1200;
  const side: PetSprite = run.mirrored ? 'look-270' : 'look-090';
  if (!(await turnTo(run, side))) return;
  if (!(await wait(run, 180))) return;
  run.mirrored = !run.mirrored;
  const back: PetSprite = run.mirrored ? 'look-270' : 'look-090';
  if (!(await turnTo(run, back))) return;
  if (!(await wait(run, 120))) return;
  backToIdle(run);
}

/** 失落（超支、失敗）：低頭、停一下、慢慢抬頭，再坐回去 */
async function droop(run: PetRuntime): Promise<void> {
  const token = ++run.motionToken;
  const seq = petSadSequence();
  run.busyUntil = Date.now() + seq.reduce((sum, [, ms]) => sum + ms, 0) + 400;
  setBody(run, 0, 1, 1, 0);
  for (const [frame, ms] of seq) {
    if (token !== run.motionToken || run.drag) return;
    setPose(run, frame, 90);
    if (!(await wait(run, ms))) return;
  }
  if (token === run.motionToken && !run.drag) backToIdle(run);
}

/** 工作中（同步、更新股價）：6 格循環，直到工作結束 */
async function workLoop(run: PetRuntime, action: PetMenuAction): Promise<void> {
  let i = 0;
  while (rt === run && run.task === action && !run.drag) {
    setPose(run, PET_WORK_FRAMES[i % PET_WORK_FRAMES.length], 60);
    i++;
    if (!(await wait(run, 170))) return;
  }
}

/** 打瞌睡：往下看 → 點兩下頭 → 閉上眼睛，頭上飄 z */
function fallAsleep(run: PetRuntime): void {
  run.sleeping = true;
  run.busyUntil = Number.POSITIVE_INFINITY;
  hideBubble(run);
  const token = ++run.motionToken;
  const still = () => rt === run && run.sleeping && token === run.motionToken;
  // v2.38.0：陳平安閉眼打坐後，在飄雪裡靜坐（逐格循環），不趴下
  const snow = hasClip('meditate-snow');
  if (snow) preloadClip('meditate-snow');
  void turnTo(run, 'look-180');
  const nod = (at: number) =>
    later(run, at, () => {
      if (!still()) return;
      animateSprite(
        run,
        [
          { transform: 'translateY(0) rotate(0deg)' },
          { transform: 'translateY(3px) rotate(2deg)', offset: 0.55 },
          { transform: 'translateY(0) rotate(0deg)' },
        ],
        620
      );
    });
  nod(500);
  nod(1300);
  // eyes close while still sitting…
  later(run, 2100, () => {
    if (!still()) return;
    setPose(run, 'sleep', 380);
  });
  if (snow) {
    later(run, 3500, () => {
      if (!still()) return;
      run.sprite.classList.add('sleeping');
      run.root.classList.add('asleep');
      if (reducedMotion()) {
        setPose(run, 'sleep-lying', 320);
        return;
      }
      let n = 0;
      const tick = () => {
        if (!still()) return;
        // v2.38.2: pause the snow loop while the app is in the background or locked; pick up on the same frame when it is back
        if (document.hidden) {
          document.addEventListener('visibilitychange', tick, { once: true, signal: run.abort.signal });
          return;
        }
        if (isConcealed()) {
          later(run, 1000, tick);
          return;
        }
        setPose(run, petSnowFrame(n++), n === 1 ? 320 : 60);
        later(run, PET_SNOW_FRAME_MS, tick);
      };
      tick();
    });
    return;
  }
  // …then it lies down: sink a little, swap to the lying sprite, settle
  later(run, 3500, () => {
    if (!still()) return;
    animateSprite(
      run,
      [
        { transform: 'translateY(0) scale(1, 1)' },
        { transform: 'translateY(4px) scale(1.04, 0.9)', offset: 0.5 },
        { transform: 'translateY(0) scale(1, 1)' },
      ],
      520
    );
    later(run, 200, () => {
      if (!still()) return;
      setPose(run, 'sleep-lying', 320);
      run.sprite.classList.add('sleeping');
      run.root.classList.add('asleep');
    });
  });
}

/** 清掉睡覺狀態（不播醒來動作） */
function clearSleep(run: PetRuntime): void {
  run.sleeping = false;
  run.motionToken++;
  run.sprite.classList.remove('sleeping');
  run.root.classList.remove('asleep');
  hideBubble(run);
  run.busyUntil = 0;
}

function wakeUp(run: PetRuntime): void {
  if (!run.sleeping) return;
  clearSleep(run);
  backToIdle(run);
  stretch(run);
}

function idleAction(run: PetRuntime): void {
  if (run.drag || run.sleeping || run.menu || run.task || document.hidden || isConcealed() || Date.now() < run.busyUntil) return;
  if (run.root.classList.contains('scrolling')) return;
  if (Date.now() - run.lastActivity > SLEEP_AFTER_MS) {
    fallAsleep(run);
    return;
  }
  const { mood } = currentMood();
  const r = Math.random();
  if (reducedMotion()) {
    if (r < 0.4) glance(run);
    else if (r < 0.6) think(run, 2600);
    return;
  }
  if ((mood === 'sad' || mood === 'worried') && r < 0.15) {
    void droop(run); // 垂頭喪氣
    return;
  }
  // weights: roam 26, glance 18, tilt 12, think 10, look up 8, turn around 8, stretch 7, shake 6, small wave 5
  const actions: Array<[number, () => void]> = [
    [26, () => void roam(run)],
    [18, () => glance(run)],
    [12, () => tiltHead(run)],
    [10, () => think(run, 2800)],
    [8, () => holdPose(run, 'look-000', 1800, true)],
    [8, () => void turnAround(run)],
    [7, () => stretch(run)],
    [6, () => shake(run)],
    [5, () => wave(run)],
  ];
  // v2.20.0: partners with the extra frames also blink / look around on the spot
  if (hasClip('idle')) actions.push([12, () => void playSequence(run, petIdleFidgetSequence())]);
  if (hasClip('wait')) actions.push([9, () => void playSequence(run, petWaitSequence())]);
  // v2.38.0: 陳平安 practises a horse-stance punch (either side) or sits down to meditate for a moment
  if (hasClip('practice-left')) actions.push([5, () => void playSequence(run, petPracticeSequence('left'))]);
  if (hasClip('practice-right')) actions.push([5, () => void playSequence(run, petPracticeSequence('right'))]);
  if (hasClip('meditate')) actions.push([5, () => void playSequence(run, petMeditateSequence())]);
  if (hasClip('swords')) actions.push([6, () => {
    if (!flyingSwords(run)) glance(run);
  }]);
  const total = actions.reduce((sum, [w]) => sum + w, 0);
  let pick = Math.random() * total;
  for (const [w, act] of actions) {
    pick -= w;
    if (pick <= 0) {
      act();
      return;
    }
  }
}

function scheduleIdle(run: PetRuntime): void {
  later(run, 4500 + Math.random() * 5000, () => {
    idleAction(run);
    scheduleIdle(run);
  });
}

/* ------------------------------------------------------------------ 互動 */

function onPointer(run: PetRuntime, e: PointerEvent): void {
  if (e.type === 'pointerdown') {
    run.lastActivity = Date.now();
    if (run.sleeping) {
      wakeUp(run);
      return;
    }
  }
  if (run.drag || run.sleeping) return;
  if (e.type === 'pointermove' && e.pointerType !== 'mouse') return;
  if (Date.now() < run.busyUntil || isConcealed()) return;
  if (e.target instanceof Node && run.root.contains(e.target)) return;
  const rect = run.sprite.getBoundingClientRect();
  const frame = lookFrameForOffset(e.clientX - (rect.left + rect.width / 2), e.clientY - (rect.top + rect.height * 0.32), 24);
  if (!frame) return;
  void turnTo(run, frame);
  if (run.lookTimer !== null) window.clearTimeout(run.lookTimer);
  run.lookTimer = later(run, LOOK_HOLD_MS, () => {
    if (!run.drag && run.current.startsWith('look-') && Date.now() >= run.busyUntil) backToIdle(run);
  });
}

function onTap(run: PetRuntime): void {
  if (isConcealed()) return;
  if (run.menu) {
    closeMenu(run);
    return;
  }
  const { mood, pct } = currentMood();
  const masked = Boolean(petCtx?.state.masked);
  const info = petSkinInfo(skin);
  const style = getPetTalkStyle();
  // v2.23.0: 有 AI 台詞時大多說 AI 的，偶爾穿插內建台詞
  const aiLine = actions?.aiLine?.({ mood, usagePct: pct, masked, petName: info.name, breed: info.breed, style }) ?? null;
  // v2.38.0: 陳平安的內建台詞一半以上從他的語錄挑（語錄不含數字，隱藏金額時也能說）
  const builtIn =
    skin === 'chen' && Math.random() < 0.6
      ? pickChenSaying(mood, Math.random())
      : petVoice(petTapMessage(mood, pct, masked, Math.random(), info.name, style), skin);
  const message = aiLine && Math.random() < 0.75 ? aiLine : builtIn;
  if (run.task) {
    // still working: just say what it is doing
    say(run, petTaskMessage(run.task === 'stocks' ? 'stocks' : 'sync', 'busy'));
    return;
  }
  jump(run);
  if (actions) openMenu(run, message);
  else say(run, message);
}

/* ------------------------------------------------------------------ 快捷選單 */

function openMenu(run: PetRuntime, message: string): void {
  closeMenu(run);
  hideBubble(run);
  const ctx = petCtx;
  const items = petMenuItems({
    authenticated: Boolean(ctx?.state.authenticated),
    online: typeof navigator === 'undefined' || navigator.onLine !== false,
    masked: Boolean(ctx?.state.masked),
    hasStocks: actions?.hasStocks() ?? false,
    busy: run.task,
    ai: actions?.aiReady() ?? false,
  });
  const menu = document.createElement('div');
  menu.className = 'pet-menu';
  menu.id = 'petMenu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', `${petSkinInfo(skin).name}的快捷選單`);
  const head = document.createElement('div');
  head.className = 'pet-menu-head';
  head.textContent = message;
  menu.appendChild(head);
  for (const item of items) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pet-menu-item';
    btn.setAttribute('role', 'menuitem');
    btn.dataset.petAction = item.action;
    btn.disabled = item.disabled;
    const icon = document.createElement('span');
    icon.className = 'pet-menu-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = item.icon;
    const label = document.createElement('span');
    label.className = 'pet-menu-label';
    label.textContent = item.label;
    btn.appendChild(icon);
    btn.appendChild(label);
    if (item.hint) {
      const hint = document.createElement('span');
      hint.className = 'pet-menu-hint';
      hint.textContent = item.hint;
      btn.appendChild(hint);
    }
    btn.addEventListener('click', () => void runMenuAction(run, item.action));
    menu.appendChild(btn);
  }
  document.body.appendChild(menu);

  const rect = run.sprite.getBoundingClientRect();
  const place = petMenuPlacement(
    rect,
    { width: menu.offsetWidth, height: menu.offsetHeight },
    { width: window.innerWidth, height: window.innerHeight }
  );
  menu.style.left = `${place.left}px`;
  menu.style.top = `${place.top}px`;
  menu.classList.toggle('below', place.below);
  // origin toward the pet so it grows out of it
  menu.style.transformOrigin = `${Math.round(rect.left + rect.width / 2 - place.left)}px ${place.below ? 0 : '100%'}`;
  requestAnimationFrame(() => menu.classList.add('open'));

  const abort = new AbortController();
  const opts = { signal: abort.signal, capture: true } as const;
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.target instanceof Node && (menu.contains(e.target) || run.sprite.contains(e.target))) return;
      closeMenu(run);
    },
    opts
  );
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') closeMenu(run);
    },
    opts
  );
  window.addEventListener('scroll', () => closeMenu(run), { signal: abort.signal, passive: true });
  window.addEventListener('resize', () => closeMenu(run), { signal: abort.signal });
  run.menu = { el: menu, abort };
  run.busyUntil = Math.max(run.busyUntil, Date.now() + 600);
}

function closeMenu(run: PetRuntime): void {
  const menu = run.menu;
  if (!menu) return;
  run.menu = null;
  menu.abort.abort();
  menu.el.classList.remove('open');
  const node = menu.el;
  window.setTimeout(() => node.remove(), 160);
}

async function runMenuAction(run: PetRuntime, action: PetMenuAction): Promise<void> {
  const handlers = actions;
  closeMenu(run);
  if (!handlers || rt !== run) return;
  run.lastActivity = Date.now();
  switch (action) {
    case 'add':
      handlers.add();
      return;
    case 'ai':
      handlers.ai();
      return;
    case 'ask':
      handlers.ask();
      return;
    case 'afford':
      handlers.afford();
      return;
    case 'photo':
      // still inside the tap, so the browser lets the photo picker open
      handlers.photo();
      return;
    case 'budget':
      handlers.budget();
      run.motionToken++;
      setBody(run, 0, 1, 1, 0);
      think(run, 2400);
      say(run, petBudgetMessage(petCtx ? currentBudgetUsagePct(petCtx) : null, Boolean(petCtx?.state.masked)));
      return;
    case 'mask':
      handlers.mask();
      jump(run, 14);
      say(run, petCtx?.state.masked ? '好，我不偷看' : '數字回來了！');
      return;
    case 'sleep':
      run.motionToken++;
      setBody(run, 0, 1, 1, 0);
      fallAsleep(run);
      return;
    case 'sync':
    case 'stocks':
      await runTask(run, action, action === 'sync' ? handlers.sync : handlers.stocks);
      return;
  }
}

/** 同步／更新股價：等待時托著下巴，成功跳一下，失敗垂頭喪氣 */
async function runTask(run: PetRuntime, action: 'sync' | 'stocks', task: () => Promise<PetTaskResult>): Promise<void> {
  if (run.task) return;
  run.task = action;
  run.motionToken++;
  run.busyUntil = Number.POSITIVE_INFINITY;
  setBody(run, 0, 1, 1, 0);
  void workLoop(run, action);
  say(run, petTaskMessage(action, 'busy'), 60_000);
  let result: PetTaskResult;
  try {
    result = await task();
  } catch (err) {
    result = { ok: false, message: err instanceof Error ? err.message : undefined };
  }
  if (rt !== run) return;
  run.task = null;
  run.busyUntil = 0;
  run.lastActivity = Date.now();
  if (run.drag) return;
  if (result.ok) {
    backToIdle(run);
    jump(run, 30);
    say(run, petTaskMessage(action, 'done'));
  } else {
    void droop(run);
    say(run, petTaskMessage(action, 'fail'), 3200);
  }
}

/** 按住小平安：移動超過幾 px 就是拖曳，否則放開時當成點一下 */
function onDragStart(run: PetRuntime, e: PointerEvent): void {
  if (e.button !== 0 || isConcealed()) return;
  run.lastActivity = Date.now();
  if (run.sleeping) {
    clearSleep(run);
    backToIdle(run);
  }
  e.preventDefault(); // no text selection / image drag ghost
  run.sprite.setPointerCapture(e.pointerId);
  run.drag = {
    pointerId: e.pointerId,
    startX: e.clientX,
    startY: e.clientY,
    originX: run.x,
    originY: run.y,
    moved: false,
    lastX: e.clientX,
    tilt: 0,
  };
}

function onDragMove(run: PetRuntime, e: PointerEvent): void {
  const d = run.drag;
  if (!d || d.pointerId !== e.pointerId) return;
  const dx = e.clientX - d.startX;
  const dy = e.clientY - d.startY;
  if (!d.moved) {
    if (!isPetDrag(dx, dy)) return;
    d.moved = true;
    closeMenu(run);
    run.motionToken++; // stop any hop in progress
    run.root.classList.add('dragging');
    hideBubble(run);
    setPose(run, 'jumping', 90); // lifted: feet off the ground
    run.busyUntil = Number.POSITIVE_INFINITY;
  }
  // swing a little toward the direction it is being pulled, easing back when the finger stops
  const vx = e.clientX - d.lastX;
  d.lastX = e.clientX;
  d.tilt = d.tilt * 0.7 + Math.max(-14, Math.min(14, vx * 1.6)) * 0.3;
  placeAt(run, d.originX + dx, d.originY - dy);
  if (!reducedMotion()) setBody(run, 0, 1.06, 1.06, d.tilt);
}

function onDragEnd(run: PetRuntime, e: PointerEvent, cancelled: boolean): void {
  const d = run.drag;
  if (!d || d.pointerId !== e.pointerId) return;
  run.drag = null;
  if (run.sprite.hasPointerCapture(e.pointerId)) run.sprite.releasePointerCapture(e.pointerId);
  if (!d.moved) {
    if (!cancelled) onTap(run);
    return;
  }
  run.root.classList.remove('dragging');
  run.busyUntil = Date.now() + 500;
  savePosition(run);
  if (reducedMotion()) {
    setBody(run, 0, 1, 1, 0);
    backToIdle(run);
    return;
  }
  // set down: a small squash and settle, then back to sitting
  const token = ++run.motionToken;
  const tilt0 = d.tilt;
  const start = performance.now();
  const frame = (now: number) => {
    if (rt !== run || token !== run.motionToken) return;
    const t = Math.min(1, (now - start) / 320);
    const squash = Math.sin(Math.PI * Math.min(1, t * 1.4)) * (1 - t);
    setBody(run, 0, 1 + 0.08 * squash, 1 - 0.1 * squash, tilt0 * (1 - easeOutQuad(t)));
    if (t < 1) requestAnimationFrame(frame);
    else setBody(run, 0, 1, 1, 0);
  };
  requestAnimationFrame(frame);
  later(run, 120, () => backToIdle(run));
}

/** 捲動時變半透明、點不到，停下來再恢復（不再整隻消失） */
function onScroll(run: PetRuntime): void {
  if (run.drag) return;
  run.lastActivity = Date.now();
  run.root.classList.add('scrolling');
  hideBubble(run);
  if (run.scrollTimer !== null) window.clearTimeout(run.scrollTimer);
  run.scrollTimer = later(run, SCROLL_SHOW_DELAY_MS, () => run.root.classList.remove('scrolling'));
}

function greet(run: PetRuntime): void {
  wave(run, petGreeting(new Date().getHours()));
}

/* ------------------------------------------------------------------ 掛載 */

function mount(intro?: string): void {
  if (rt) return;
  skin = readPetSkin(safeStorage());
  preloadSprites();
  const root = document.createElement('div');
  root.className = 'pet-buddy';
  root.id = 'petBuddy';
  root.setAttribute('aria-hidden', 'true'); // decorative: everything it says is also on screen elsewhere
  const bubble = document.createElement('div');
  bubble.className = 'pet-bubble';
  const body = document.createElement('div');
  body.className = 'pet-body';
  const sprite = document.createElement('div');
  sprite.className = 'pet-sprite breathing';
  sprite.title = petSkinInfo(skin).name;
  const makeFrame = (on: boolean) => {
    const img = document.createElement('img');
    img.className = 'pet-frame' + (on ? ' on' : '');
    img.alt = '';
    img.draggable = false;
    img.decoding = 'async';
    img.src = petSpriteUrl('idle', skin);
    sprite.appendChild(img);
    return img;
  };
  const frames: [HTMLImageElement, HTMLImageElement] = [makeFrame(true), makeFrame(false)];
  body.appendChild(sprite);
  root.appendChild(bubble);
  const zzz = document.createElement('div');
  zzz.className = 'pet-zzz';
  for (const ch of ['z', 'z', 'Z']) {
    const z = document.createElement('span');
    z.textContent = ch;
    zzz.appendChild(z);
  }
  root.appendChild(zzz);
  root.appendChild(body);
  document.body.appendChild(root);

  const abort = new AbortController();
  const run: PetRuntime = {
    root,
    body,
    sprite,
    frames,
    front: 0,
    bubble,
    x: EDGE_GAP,
    y: 0,
    current: 'idle',
    mirrored: false,
    sleeping: false,
    lastActivity: Date.now(),
    drag: null,
    busyUntil: 0,
    motionToken: 0,
    turnToken: 0,
    showToken: 0,
    timers: new Set(),
    lookTimer: null,
    bubbleTimer: null,
    scrollTimer: null,
    abort,
    wasConcealed: isConcealed(),
    menu: null,
    task: null,
    observer: new MutationObserver(() => {
      const concealed = isConcealed();
      if (run.wasConcealed && !concealed) later(run, 450, () => greet(run)); // just unlocked / signed in
      if (concealed) {
        hideBubble(run);
        closeMenu(run);
      }
      run.wasConcealed = concealed;
    }),
  };
  rt = run;
  root.dataset.sprite = 'idle';
  // v2.38.1: lets CSS place things per partner (陳平安 sits upright, so his z float beside his head)
  root.dataset.skin = skin;
  restorePosition(run);

  const own = { signal: abort.signal };
  const opts = { signal: abort.signal, passive: true } as const;
  sprite.addEventListener('pointerdown', (e) => onDragStart(run, e), own);
  sprite.addEventListener('pointermove', (e) => onDragMove(run, e), own);
  sprite.addEventListener('pointerup', (e) => onDragEnd(run, e, false), own);
  sprite.addEventListener('pointercancel', (e) => onDragEnd(run, e, true), own);
  sprite.addEventListener('dragstart', (e) => e.preventDefault(), own);
  window.addEventListener('pointermove', (e) => onPointer(run, e), opts);
  window.addEventListener('pointerdown', (e) => onPointer(run, e), opts);
  window.addEventListener('scroll', () => onScroll(run), opts);
  window.addEventListener('keydown', () => (run.lastActivity = Date.now()), opts);
  window.addEventListener('resize', () => restorePosition(run), opts);
  run.observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });

  if (!run.wasConcealed) later(run, intro ? 450 : 900, () => (intro ? wave(run, intro) : greet(run)));
  scheduleIdle(run);
  // v2.38.0: load the flying-sword frames in the background once things have settled, so they are ready for the next idle turn
  if (hasClip('swords')) later(run, 15_000, () => void preloadClip('swords').then(() => loadedClips.add(`${skin}/swords`)));
}

function unmount(): void {
  const run = rt;
  if (!run) return;
  rt = null;
  closeMenu(run);
  run.abort.abort();
  run.observer.disconnect();
  for (const id of run.timers) window.clearTimeout(id);
  run.timers.clear();
  run.root.remove();
}

/* ------------------------------------------------------------------ 對外 */

/** 設定裡的「放回底部」 */
export function resetPetPosition(): void {
  writePetPosition(safeStorage(), null);
  const run = rt;
  if (!run) return;
  glideTo(run, Math.round(window.innerWidth * 0.12), 0, 420);
}

export function hasCustomPetPosition(): boolean {
  return readPetPosition(safeStorage()) !== null;
}

export function isPetEnabled(): boolean {
  return readPetEnabled(safeStorage());
}

export function setPetEnabled(enabled: boolean): void {
  writePetEnabled(safeStorage(), enabled);
  if (enabled) mount();
  else unmount();
}

/** v2.23.0：說話語氣（溫柔誇誇／嚴格守財） */
export function getPetTalkStyle(): PetTalkStyle {
  return readPetTalkStyle(safeStorage());
}

export function setPetTalkStyle(style: PetTalkStyle): void {
  writePetTalkStyle(safeStorage(), style);
  const run = rt;
  if (run && !run.sleeping && !isConcealed()) {
    say(run, style === 'strict' ? '好，從現在起我會盯緊你的錢包！' : '好～我會多多誇獎你！');
  }
}

export function getPetSkin(): PetSkin {
  return readPetSkin(safeStorage());
}

/** v2.20.0：換夥伴。正在顯示時直接換一隻上場（位置不變，新的那隻會揮手打招呼） */
export function setPetSkin(next: PetSkin): void {
  writePetSkin(safeStorage(), next);
  if (rt && skin !== next) {
    unmount();
    mount(`我是${petSkinInfo(next).name}，請多指教！`);
  }
}

/** main.ts 提供選單裡各項目的實際動作 */
export function setPetActions(handlers: PetActionHandlers): void {
  actions = handlers;
}

export function initPet(ctx: UiContext): void {
  petCtx = ctx;
  if (isPetEnabled()) mount();
}

/** 換分頁時：打開總覽／資產時托著下巴看一看 */
export function petOnTabChange(tab: AppUiState['activeTab']): void {
  const run = rt;
  if (run) closeMenu(run);
  if (!run || run.drag || isConcealed() || run.task) return;
  if (run.sleeping) wakeUp(run);
  if (tab === 'overview' || tab === 'assets') {
    run.motionToken++;
    setBody(run, 0, 1, 1, 0);
    think(run, 2200);
    if (tab === 'overview' && !overviewHintShown) {
      overviewHintShown = true;
      say(run, '讓我看看這個月…');
    }
  }
}

/** 記完一筆：收入跳起來，超支就垂頭喪氣 */
export function petOnEntrySaved(type: string): void {
  const run = rt;
  if (!run || run.drag || isConcealed()) return;
  if (run.sleeping) wakeUp(run);
  const { mood } = currentMood();
  const income = isIncomeType(type);
  // let the quick-add sheet close first so the reaction is visible
  later(run, 350, () => {
    // v2.38.0: 陳平安收到收入時放出初一、十五繞一圈慶祝（圖還沒載好就照舊跳一下）
    if (income) {
      if (!flyingSwords(run)) jump(run, 40);
    } else if (mood === 'sad') void droop(run);
    else jump(run, 16);
    say(run, petVoice(petEntryMessage(income ? 'income' : 'expense', mood, getPetTalkStyle()), skin));
  });
}
