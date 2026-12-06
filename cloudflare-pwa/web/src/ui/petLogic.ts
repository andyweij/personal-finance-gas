/**
 * v2.12.0: 小平安（App 裡的巴哥犬）的純函式：開關設定、視線方向、心情與台詞。
 * 畫面與動畫在 petUi.ts；這裡不碰 DOM，方便測試。
 */

export const PET_STORAGE_KEY = 'finance_pet_enabled';
export const PET_NAME = '小平安';

/**
 * v2.20.0：可以選擇要哪一隻夥伴。每隻都有一整套同檔名、同尺寸、同腳底基準的圖，
 * 放在各自的資料夾（巴哥犬留在原本的 /pet/，柴犬在 /pet/shiba/）。
 */
export type PetSkin = 'pug' | 'shiba' | 'chen';
/**
 * v2.20.0：多格動作片段（取自總表裡巴哥犬沒有的列）。有這些圖的夥伴，揮手、托下巴、原地跳、
 * 左右閒逛會逐格播放，閒著時也多了眨眼、東張西望；沒有的夥伴維持原本的單張圖。
 */
export const PET_CLIP_LENGTHS = {
  idle: 6,
  wait: 6,
  review: 6,
  wave: 4,
  jump: 5,
  'run-right': 8,
  'run-left': 8,
  // v2.38.0：陳平安專屬（Q 版人偶素材包）：左右抱拳馬步練拳、打坐、靜雪打坐
  'practice-left': 12,
  'practice-right': 12,
  meditate: 4,
  'meditate-snow': 64,
  // 初一、十五兩把飛劍從身側飛出、繞著他轉（72 格、12 FPS）
  swords: 72,
} as const;
export type PetClip = keyof typeof PET_CLIP_LENGTHS;
type Digit = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';
export type PetClipSprite = `${PetClip}-${Digit}${Digit}`;
/** 柴犬那套多格動作（取自栗栗的總表） */
export const PET_CLIPS: PetClip[] = ['idle', 'wait', 'review', 'wave', 'jump', 'run-right', 'run-left'];
/** v2.38.0：陳平安有的多格動作（沒有 wait / review / jump / run，那些維持單張圖） */
export const PET_CHEN_CLIPS: PetClip[] = ['idle', 'wave', 'practice-left', 'practice-right', 'meditate', 'meditate-snow', 'swords'];
/** 這些片段太長，不在換上場時預載，要用到前（例如開始打瞌睡時）才載 */
export const PET_LAZY_CLIPS: ReadonlySet<PetClip> = new Set<PetClip>(['meditate-snow', 'swords']);

export function petClipFrames(clip: PetClip): PetClipSprite[] {
  return Array.from({ length: PET_CLIP_LENGTHS[clip] }, (_, i) => `${clip}-${String(i + 1).padStart(2, '0')}` as PetClipSprite);
}

export interface PetSkinInfo {
  id: PetSkin;
  /** 夥伴的名字（選單、台詞、設定裡用） */
  name: string;
  breed: string;
  dir: string;
  /** 這隻夥伴有哪些多格動作片段 */
  clips: readonly PetClip[];
  /** v2.38.0：不是小狗（台詞不說「汪」） */
  human?: boolean;
}
export const PET_SKINS: readonly PetSkinInfo[] = [
  { id: 'pug', name: PET_NAME, breed: '巴哥犬', dir: '/pet/', clips: [] },
  { id: 'shiba', name: '栗栗', breed: '柴犬', dir: '/pet/shiba/', clips: PET_CLIPS },
  { id: 'chen', name: '陳平安', breed: 'Q 版少年', dir: '/pet/chen/', clips: PET_CHEN_CLIPS, human: true },
];
export const PET_SKIN_STORAGE_KEY = 'finance_pet_skin';
export const DEFAULT_PET_SKIN: PetSkin = 'pug';

export function petSkinInfo(skin: PetSkin): PetSkinInfo {
  return PET_SKINS.find((s) => s.id === skin) ?? PET_SKINS[0];
}

/** 沒存過或存了不認得的值都用預設（巴哥犬） */
export function readPetSkin(storage: Pick<Storage, 'getItem'> | null | undefined): PetSkin {
  try {
    const v = storage?.getItem(PET_SKIN_STORAGE_KEY);
    return PET_SKINS.some((s) => s.id === v) ? (v as PetSkin) : DEFAULT_PET_SKIN;
  } catch {
    return DEFAULT_PET_SKIN;
  }
}

export function writePetSkin(storage: Pick<Storage, 'setItem'> | null | undefined, skin: PetSkin): void {
  try {
    storage?.setItem(PET_SKIN_STORAGE_KEY, skin);
  } catch {
    // private mode / blocked storage: the choice only lasts for this page view
  }
}

/** web/public/pet/（及各夥伴資料夾）底下的圖檔（去背的 webp，全部同尺寸、同一個腳底基準） */
/**
 * v2.14.1：
 * - sleep：坐著閉眼打瞌睡（由往下看的 look-180 修圖，眼睛改成閉上）
 * - sleep-lying：趴著睡
 * - hop-left / hop-right：側身往左／往右跳（空中那一格）
 */
export type PetPose = 'idle' | 'waving' | 'jumping' | 'review' | 'sleep' | 'sleep-lying' | 'hop-left' | 'hop-right';
/** 16 個視線方向：0 = 往上看，順時針每 22.5 度一張（以螢幕方向為準） */
export const PET_LOOK_FRAMES = [
  '000', '022', '045', '067', '090', '112', '135', '157',
  '180', '202', '225', '247', '270', '292', '315', '337',
] as const;
export type PetLookFrame = (typeof PET_LOOK_FRAMES)[number];
/** v2.14.1：多格動作（取自「完整動作定格」總表）：工作中 6 格（同步、更新股價時循環）、失落 8 格（超支、失敗時） */
export const PET_WORK_FRAMES = ['work-01', 'work-02', 'work-03', 'work-04', 'work-05', 'work-06'] as const;
export const PET_SAD_FRAMES = ['sad-01', 'sad-02', 'sad-03', 'sad-04', 'sad-05', 'sad-06', 'sad-07', 'sad-08'] as const;
export type PetFrameSprite = (typeof PET_WORK_FRAMES)[number] | (typeof PET_SAD_FRAMES)[number];
export type PetSprite = PetPose | `look-${PetLookFrame}` | PetFrameSprite | PetClipSprite;

export const PET_POSES: PetPose[] = ['idle', 'waving', 'jumping', 'review', 'sleep', 'sleep-lying', 'hop-left', 'hop-right'];

/** 橫向的圖畫在 1.5 倍寬的畫布上（247×202，高度與腳底基準相同），顯示時往左右各多出 25% */
export const PET_WIDE_SPRITES: ReadonlySet<PetSprite> = new Set<PetSprite>(['sleep-lying', 'hop-left', 'hop-right']);
/** v2.38.0：靜雪打坐連同飄雪畫在寬畫布上 */
export function petSpriteIsWide(sprite: PetSprite): boolean {
  return PET_WIDE_SPRITES.has(sprite) || sprite.startsWith('meditate-snow-');
}
/** v2.38.0：雙飛劍繞圈畫在 2.5 倍寬的畫布上（413×202），左右各超出 75% */
export function petSpriteIsExtraWide(sprite: PetSprite): boolean {
  return sprite.startsWith('swords-');
}

/** 有方向的圖不能左右翻面（視線圖、側身跳） */
export function petSpriteHasDirection(sprite: PetSprite): boolean {
  return sprite.startsWith('look-') || sprite.startsWith('hop-') || sprite.startsWith('run-') || sprite.startsWith('practice-');
}

/** 往 dx 方向跳時空中用哪一張 */
export function petHopSprite(dx: number): 'hop-left' | 'hop-right' {
  return dx < 0 ? 'hop-left' : 'hop-right';
}
export const PET_ALL_SPRITES: PetSprite[] = [
  ...PET_POSES,
  ...PET_LOOK_FRAMES.map((f) => `look-${f}` as const),
  ...PET_WORK_FRAMES,
  ...PET_SAD_FRAMES,
];

/**
 * 失落的播放順序：低下頭（01→05）、停在最低的那格一下、再慢慢抬頭（06→08）。
 * 每一項是 [圖, 停留毫秒]。
 */
export function petSadSequence(holdMs = 1400, stepMs = 150): Array<[PetFrameSprite, number]> {
  return PET_SAD_FRAMES.map((f, i) => [f, i === 4 ? holdMs : stepMs]);
}

export function petSkinHasClip(skin: PetSkin, clip: PetClip): boolean {
  return petSkinInfo(skin).clips.includes(clip);
}

/** 這隻夥伴所有的圖（共用的一套 + 牠有的多格片段） */
export function petSkinSprites(skin: PetSkin): PetSprite[] {
  return [...PET_ALL_SPRITES, ...petSkinInfo(skin).clips.flatMap((c) => petClipFrames(c))];
}

/** 換上場時要預載的圖（不含 PET_LAZY_CLIPS 那些長片段） */
export function petSkinPreloadSprites(skin: PetSkin): PetSprite[] {
  return [...PET_ALL_SPRITES, ...petSkinInfo(skin).clips.filter((c) => !PET_LAZY_CLIPS.has(c)).flatMap((c) => petClipFrames(c))];
}

/** 逐格動作的播放順序：每一項是 [圖, 停留毫秒] */
export type PetFrameSequence = Array<[PetSprite, number]>;

/** 揮手：抬起前腳 → 揮（停住）→ 放下 */
export function petWaveSequence(holdMs = 1000): PetFrameSequence {
  return [['wave-01', 110], ['wave-02', 140], ['wave-03', holdMs], ['wave-02', 130], ['wave-04', 220]];
}

/** 托下巴思考：看一看、瞇眼想、托住下巴（停住）、放下 */
export function petReviewSequence(holdMs = 1800): PetFrameSequence {
  return [['review-01', 160], ['review-02', 260], ['review-03', 420], ['review-04', 380], ['review-05', holdMs], ['review-06', 320]];
}

/** 待機的小動作：左右看、眨一隻眼，再坐好 */
export function petIdleFidgetSequence(): PetFrameSequence {
  return [['idle-02', 420], ['idle-03', 420], ['idle-04', 380], ['idle-05', 320], ['idle-06', 360], ['idle-01', 200]];
}

/** 等待：東張西望、歪頭 */
export function petWaitSequence(): PetFrameSequence {
  return [['wait-01', 360], ['wait-02', 420], ['wait-03', 420], ['wait-04', 700], ['wait-05', 380], ['wait-06', 360]];
}

/**
 * v2.38.0：陳平安的抱拳馬步練拳（站定 → 抱拳敬禮 → 下沉 → 蹲馬步 → 出拳 → 收式站定），
 * 每格時間照素材包的 timings.json。左右兩套前兩格相同（正面敬禮），轉向後才不同。
 */
export const PET_PRACTICE_TIMINGS = [360, 160, 720, 150, 170, 220, 165, 230, 235, 160, 180, 350] as const;
export function petPracticeSequence(side: 'left' | 'right'): PetFrameSequence {
  return PET_PRACTICE_TIMINGS.map((ms, i) => [`practice-${side}-${String(i + 1).padStart(2, '0')}` as PetClipSprite, ms]);
}

/** 打坐：4 格緩慢呼吸，重複 rounds 輪 */
export function petMeditateSequence(rounds = 3): PetFrameSequence {
  const one = petClipFrames('meditate').map((f) => [f, 430] as [PetSprite, number]);
  return Array.from({ length: rounds }, () => one).flat();
}

/** 雙飛劍：初一、十五從身側飛出再繞圈，一輪 6 秒（12 FPS） */
export const PET_SWORDS_FRAME_MS = 83;
export function petSwordsSequence(): PetFrameSequence {
  return petClipFrames('swords').map((f) => [f, PET_SWORDS_FRAME_MS] as [PetSprite, number]);
}

/** 靜雪打坐（睡著時循環）：第 n 格，每格 125ms */
export const PET_SNOW_FRAME_MS = 125;
export function petSnowFrame(n: number): PetClipSprite {
  const len = PET_CLIP_LENGTHS['meditate-snow'];
  const i = ((Math.floor(n) % len) + len) % len;
  return `meditate-snow-${String(i + 1).padStart(2, '0')}` as PetClipSprite;
}

/** v2.38.0：人形夥伴說內建台詞時，把小狗的「汪」拿掉 */
export function petVoice(text: string, skin: PetSkin): string {
  if (!petSkinInfo(skin).human) return text;
  const out = text
    .replace(/，汪！/g, '！')
    .replace(/汪！/g, '嘿！')
    .replace(/汪/g, '')
    .trim();
  return out || '嘿！';
}

/** 原地跳每一刻用哪一格：蹲 → 蹬 → 空中 → 落地 → 站穩（p 是這一跳的進度 0～1） */
export function petJumpFrame(p: number): PetClipSprite {
  if (p < 0.09) return 'jump-01';
  if (p < 0.18) return 'jump-02';
  if (p < 0.8) return 'jump-03';
  if (p < 0.9) return 'jump-04';
  return 'jump-05';
}

/** 左右閒逛：每一跳播完一輪 8 格跑步（第 4 格是騰空那格，剛好落在拋物線最高點附近） */
export function petRunFrame(dx: number, p: number): PetClipSprite {
  const i = Math.min(7, Math.max(0, Math.floor(p * 8)));
  return `${dx < 0 ? 'run-left' : 'run-right'}-0${i + 1}` as PetClipSprite;
}

export function petSpriteUrl(sprite: PetSprite, skin: PetSkin = DEFAULT_PET_SKIN): string {
  return `${petSkinInfo(skin).dir}${sprite}.webp`;
}

/** 預設開啟；只有明確存過 '0' 才關閉 */
export function readPetEnabled(storage: Pick<Storage, 'getItem'> | null | undefined): boolean {
  try {
    return storage?.getItem(PET_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function writePetEnabled(storage: Pick<Storage, 'setItem'> | null | undefined, enabled: boolean): void {
  try {
    storage?.setItem(PET_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // private mode / blocked storage: the choice only lasts for this page view
  }
}

/**
 * 從小平安的頭看向 (dx, dy)（螢幕座標，y 往下為正）要用哪一張視線圖。
 * 距離太近（手指就在頭上）回傳 null，維持原本的姿勢。
 */
export function lookFrameForOffset(dx: number, dy: number, minDistance = 12): `look-${PetLookFrame}` | null {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  if (Math.hypot(dx, dy) < minDistance) return null;
  // atan2(dx, -dy): 0° = straight up, 90° = right, 180° = down, 270° = left
  const deg = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
  const idx = Math.round(deg / 22.5) % PET_LOOK_FRAMES.length;
  return `look-${PET_LOOK_FRAMES[idx]}`;
}

export type PetMood = 'happy' | 'worried' | 'sad' | 'neutral';

/** 依本月預算使用率決定心情；沒有預算時是 neutral */
export function petMoodFromBudget(usagePct: number | null | undefined): PetMood {
  if (usagePct === null || usagePct === undefined || !Number.isFinite(usagePct)) return 'neutral';
  if (usagePct >= 100) return 'sad';
  if (usagePct >= 80) return 'worried';
  return 'happy';
}

export function petGreeting(hour: number): string {
  if (hour >= 5 && hour < 11) return '早安！今天也一起記帳吧';
  if (hour >= 11 && hour < 14) return '午安～吃飽了嗎？';
  if (hour >= 14 && hour < 18) return '午後好！記得記帳喔';
  if (hour >= 18 && hour < 23) return '晚安～今天辛苦了';
  return '這麼晚還沒睡呀？';
}

/** v2.23.0：說話語氣（只存在這台裝置） */
export type PetTalkStyle = 'gentle' | 'strict';
export const PET_TALK_STYLE_STORAGE_KEY = 'finance_pet_talk_style';
export const PET_AI_TALK_STORAGE_KEY = 'finance_pet_ai_talk';

export function readPetTalkStyle(storage: Pick<Storage, 'getItem'> | null | undefined): PetTalkStyle {
  try {
    return storage?.getItem(PET_TALK_STYLE_STORAGE_KEY) === 'strict' ? 'strict' : 'gentle';
  } catch {
    return 'gentle';
  }
}

export function writePetTalkStyle(storage: Pick<Storage, 'setItem'> | null | undefined, style: PetTalkStyle): void {
  try {
    storage?.setItem(PET_TALK_STYLE_STORAGE_KEY, style);
  } catch {
    /* 無痕模式等情況存不了就算了 */
  }
}

/** AI 台詞預設開啟（還要有 AI 金鑰才會真的用到） */
export function readPetAiTalk(storage: Pick<Storage, 'getItem'> | null | undefined): boolean {
  try {
    return storage?.getItem(PET_AI_TALK_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function writePetAiTalk(storage: Pick<Storage, 'setItem'> | null | undefined, on: boolean): void {
  try {
    storage?.setItem(PET_AI_TALK_STORAGE_KEY, on ? '1' : '0');
  } catch {
    /* ignore */
  }
}

/**
 * 點小平安時說的話（內建台詞）。隱藏金額時不提任何數字（百分比也不提）。
 * @param pick 0～1 的亂數（測試時可固定）
 */
export function petTapMessage(
  mood: PetMood,
  usagePct: number | null,
  masked: boolean,
  pick: number,
  name: string = PET_NAME,
  style: PetTalkStyle = 'gentle',
): string {
  const choose = (list: string[]) => list[Math.min(list.length - 1, Math.floor(Math.max(0, pick) * list.length))];
  const pct = usagePct !== null && Number.isFinite(usagePct) ? Math.round(usagePct) : null;
  const pctText = !masked && pct !== null ? `預算用了 ${pct}%` : '';
  if (style === 'strict') {
    switch (mood) {
      case 'sad':
        return choose([
          pctText ? `${pctText}！超支了，錢包禁足` : '超支了！錢包先禁足',
          '這個月不准再亂買了，汪！',
          '想買的東西，先放購物車三天',
        ]);
      case 'worried':
        return choose([
          pctText ? `${pctText}，該踩煞車了` : '預算快見底，該踩煞車了',
          '手放開那個購物車！',
          '剩下的日子，能省則省',
        ]);
      case 'happy':
        return choose([
          pctText ? `${pctText}，守得不錯，別鬆懈` : '預算守得不錯，別鬆懈',
          '今天的帳記了沒？我在盯著喔',
          '存下來的錢才是你的',
          '很好，繼續保持紀律',
        ]);
      default:
        return choose(['汪！帳記了沒？', `我是${name}，負責看緊你的錢包`, '先設個預算，我才好幫你把關']);
    }
  }
  switch (mood) {
    case 'sad':
      return choose([
        pctText ? `嗚…${pctText}，超支了` : '嗚…這個月超支了',
        '接下來省一點好不好？',
        '我陪你一起把錢存回來！',
      ]);
    case 'worried':
      return choose([
        pctText ? `${pctText}，要小心喔` : '預算快用完了，要小心喔',
        '最近花比較多，忍一下下！',
        '嗯…這個月還剩不多了',
      ]);
    case 'happy':
      return choose([
        pctText ? `${pctText}，很棒！` : '這個月預算控制得很好！',
        '汪！今天也很會存錢',
        '摸摸頭～繼續保持',
        '有記帳的人最棒了',
      ]);
    default:
      return choose(['汪！', `我是${name}，請多指教`, '記一筆給我看看嘛']);
  }
}

/** 記完一筆後說的話 */
export function petEntryMessage(kind: 'income' | 'expense', mood: PetMood, style: PetTalkStyle = 'gentle'): string {
  if (style === 'strict') {
    if (kind === 'income') return '有收入！記得先存起來';
    if (mood === 'sad') return '記好了。已經超支，不能再花了';
    if (mood === 'worried') return '記好了，預算快到了，收手吧';
    return '記好了，很好';
  }
  if (kind === 'income') return '有收入！好耶～';
  if (mood === 'sad') return '記好了…不過超支了喔';
  if (mood === 'worried') return '記好了，預算快到了';
  return '記好了！';
}

export function isIncomeType(type: string | null | undefined): boolean {
  return typeof type === 'string' && type.includes('收入');
}

/**
 * 閒逛時跳到哪裡：在 [minX, maxX] 之間，離目前位置至少 minStep，最多 maxStep。
 * @param pick 0～1 的亂數
 */
export function petRoamTarget(currentX: number, minX: number, maxX: number, pick: number, minStep = 48, maxStep = 160): number {
  if (maxX <= minX) return minX;
  const span = minStep + (maxStep - minStep) * Math.abs(pick * 2 - 1);
  const goRight = pick >= 0.5;
  let target = currentX + (goRight ? span : -span);
  // bounce off the edge instead of getting stuck there
  if (target > maxX) target = currentX - span;
  if (target < minX) target = currentX + span;
  return Math.round(Math.min(maxX, Math.max(minX, target)));
}

/**
 * 拖曳後的位置，存成「可移動範圍內的比例」(0～1)，換方向或換螢幕大小也能放在相對的位置。
 * fx：0 = 最左、1 = 最右；fy：0 = 底部（導覽列上方）、1 = 最上面。
 */
export const PET_POSITION_STORAGE_KEY = 'finance_pet_position';
export interface PetPosition {
  fx: number;
  fy: number;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

export function normalizePetPosition(raw: unknown): PetPosition | null {
  if (!raw || typeof raw !== 'object') return null;
  const { fx, fy } = raw as Record<string, unknown>;
  if (typeof fx !== 'number' || typeof fy !== 'number' || !Number.isFinite(fx) || !Number.isFinite(fy)) return null;
  return { fx: clamp01(fx), fy: clamp01(fy) };
}

export function readPetPosition(storage: Pick<Storage, 'getItem'> | null | undefined): PetPosition | null {
  try {
    const text = storage?.getItem(PET_POSITION_STORAGE_KEY);
    return text ? normalizePetPosition(JSON.parse(text)) : null;
  } catch {
    return null;
  }
}

export function writePetPosition(storage: Pick<Storage, 'setItem' | 'removeItem'> | null | undefined, pos: PetPosition | null): void {
  try {
    if (pos) storage?.setItem(PET_POSITION_STORAGE_KEY, JSON.stringify({ fx: clamp01(pos.fx), fy: clamp01(pos.fy) }));
    else storage?.removeItem(PET_POSITION_STORAGE_KEY);
  } catch {
    // private mode / blocked storage: the position only lasts for this page view
  }
}

/** 像素位置 ↔ 比例；範圍是 0 時一律當成 0 */
export function petPositionToFraction(x: number, y: number, maxX: number, maxY: number): PetPosition {
  return { fx: maxX > 0 ? clamp01(x / maxX) : 0, fy: maxY > 0 ? clamp01(y / maxY) : 0 };
}

export function petFractionToPosition(pos: PetPosition, maxX: number, maxY: number): { x: number; y: number } {
  return { x: Math.round(clamp01(pos.fx) * Math.max(0, maxX)), y: Math.round(clamp01(pos.fy) * Math.max(0, maxY)) };
}

/** 手指移動超過這個距離才算拖曳，否則放開時當成點一下 */
export const PET_DRAG_THRESHOLD_PX = 6;
export function isPetDrag(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) > PET_DRAG_THRESHOLD_PX;
}

function lookIndex(sprite: PetSprite): number | null {
  if (!sprite.startsWith('look-')) return null;
  const idx = PET_LOOK_FRAMES.indexOf(sprite.slice(5) as PetLookFrame);
  return idx >= 0 ? idx : null;
}

/** 從 from 往 to 一格一格走（最短方向），不含 from、含 to */
function stepFrames(from: number, to: number): PetSprite[] {
  const n = PET_LOOK_FRAMES.length;
  const forward = (to - from + n) % n;
  const dir = forward <= n / 2 ? 1 : -1;
  const steps = dir === 1 ? forward : n - forward;
  const out: PetSprite[] = [];
  for (let i = 1; i <= steps; i++) out.push(`look-${PET_LOOK_FRAMES[(from + dir * i + n) % n]}`);
  return out;
}

/**
 * 轉頭的分解畫格：從目前的圖到目標，中間經過哪些視線方向（每 22.5 度一張），讓轉頭是連續的而不是直接跳過去。
 * - 兩張都是視線圖：沿最短方向一格一格轉。
 * - 從正面姿勢（idle 等）轉去看某個方向：從正上或正下（較近的一邊）開始轉，最多經過 3 張。
 * - 從視線圖轉回正面：先往正上／正下轉回最多 2 張，再換回正面。
 * 回傳的陣列不含目前的圖、最後一張一定是目標。
 */
export function petTurnPath(from: PetSprite, to: PetSprite, maxLead = 3): PetSprite[] {
  if (from === to) return [];
  const a = lookIndex(from);
  const b = lookIndex(to);
  const n = PET_LOOK_FRAMES.length;
  if (a !== null && b !== null) return stepFrames(a, b);
  if (a === null && b !== null) {
    // upper half (incl. straight left / right) starts from looking up, lower half from looking down
    const start = b <= n / 4 || b >= (3 * n) / 4 ? 0 : n / 2;
    const path = start === b ? [] : [`look-${PET_LOOK_FRAMES[start]}` as PetSprite, ...stepFrames(start, b)];
    return path.length ? path.slice(-maxLead) : [to];
  }
  if (a !== null && b === null) {
    const home = a <= n / 4 || a >= (3 * n) / 4 ? 0 : n / 2;
    return [...stepFrames(a, home).slice(0, 2), to];
  }
  return [to];
}

/* ------------------------------------------------------------------ v2.14.0 快捷選單 */

export type PetMenuAction = 'add' | 'ai' | 'photo' | 'ask' | 'afford' | 'sync' | 'stocks' | 'budget' | 'mask' | 'sleep';

export interface PetMenuItem {
  action: PetMenuAction;
  icon: string;
  label: string;
  disabled: boolean;
  /** 不能按時顯示的原因（離線、進行中） */
  hint?: string;
}

export interface PetMenuOptions {
  /** 已登入（同步、更新股價需要伺服器） */
  authenticated: boolean;
  online: boolean;
  masked: boolean;
  /** 有持股才顯示「更新股價」 */
  hasStocks: boolean;
  /** 同步或更新股價進行中 */
  busy: PetMenuAction | null;
  /** v2.16.0: 這個帳號設定好 AI 記帳金鑰 → 顯示「AI 記帳」「拍收據記帳」 */
  ai?: boolean;
}

/** 點小平安時跳出的選單項目，依登入、連線、持股狀態增減 */
export function petMenuItems(opts: PetMenuOptions): PetMenuItem[] {
  const remote = (action: PetMenuAction, icon: string, label: string): PetMenuItem => {
    if (opts.busy === action) return { action, icon, label, disabled: true, hint: '進行中…' };
    if (opts.busy) return { action, icon, label, disabled: true, hint: '請稍候' };
    if (!opts.online) return { action, icon, label, disabled: true, hint: '離線' };
    return { action, icon, label, disabled: false };
  };
  const items: PetMenuItem[] = [{ action: 'add', icon: '➕', label: '記一筆', disabled: false }];
  if (opts.ai) {
    const offline = !opts.online ? { disabled: true, hint: '離線' } : { disabled: false };
    items.push({ action: 'ai', icon: '✨', label: 'AI 記帳', ...offline });
    items.push({ action: 'photo', icon: '📷', label: '拍收據記帳', ...offline });
    items.push({ action: 'ask', icon: '🔎', label: '問問帳本', ...offline });
  }
  if (opts.authenticated) items.push(remote('sync', '🔄', '立即同步'));
  if (opts.authenticated && opts.hasStocks) items.push(remote('stocks', '📈', '更新股價'));
  items.push({ action: 'afford', icon: '🤔', label: '買前問問', disabled: false });
  items.push({ action: 'budget', icon: '📊', label: '本月預算', disabled: false });
  items.push({ action: 'mask', icon: opts.masked ? '👀' : '🙈', label: opts.masked ? '顯示金額' : '隱藏金額', disabled: false });
  items.push({ action: 'sleep', icon: '💤', label: '去睡覺', disabled: false });
  return items;
}

export interface PetRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * 選單放在小平安上方（空間不夠時放下方），水平對齊牠的中心，並且整個留在畫面內。
 */
export function petMenuPlacement(
  anchor: PetRect,
  size: { width: number; height: number },
  view: { width: number; height: number },
  gap = 8,
  edge = 8
): { left: number; top: number; below: boolean } {
  const center = (anchor.left + anchor.right) / 2;
  const maxLeft = Math.max(edge, view.width - edge - size.width);
  const left = Math.round(Math.min(maxLeft, Math.max(edge, center - size.width / 2)));
  const above = anchor.top - gap - size.height;
  if (above >= edge) return { left, top: Math.round(above), below: false };
  const maxTop = Math.max(edge, view.height - edge - size.height);
  return { left, top: Math.round(Math.min(maxTop, anchor.bottom + gap)), below: true };
}

/** 同步／更新股價時小平安說的話 */
export function petTaskMessage(action: 'sync' | 'stocks', phase: 'busy' | 'done' | 'fail'): string {
  if (action === 'sync') {
    if (phase === 'busy') return '同步中，等我一下…';
    if (phase === 'done') return '同步好了！';
    return '嗚…同步失敗了';
  }
  if (phase === 'busy') return '去看看股價…';
  if (phase === 'done') return '股價更新好了！';
  return '嗚…股價沒拿到';
}

/** 「本月預算」：隱藏金額時不說百分比 */
export function petBudgetMessage(usagePct: number | null, masked: boolean): string {
  if (usagePct === null || !Number.isFinite(usagePct)) return '這個月還沒設定預算喔';
  const mood = petMoodFromBudget(usagePct);
  if (masked) {
    if (mood === 'sad') return '這個月超支了…';
    if (mood === 'worried') return '預算快用完了，要小心';
    return '預算還很夠，很棒！';
  }
  const pct = Math.round(usagePct);
  if (mood === 'sad') return `預算用了 ${pct}%，超支了…`;
  if (mood === 'worried') return `預算用了 ${pct}%，要小心`;
  return `預算用了 ${pct}%，還很夠！`;
}
