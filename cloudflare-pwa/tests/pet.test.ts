/**
 * v2.12.0：小平安的純函式（開關、視線方向、心情、台詞、閒逛位置）。
 */
import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  PET_ALL_SPRITES,
  PET_SKINS,
  PET_SKIN_STORAGE_KEY,
  PET_STORAGE_KEY,
  readPetSkin,
  writePetSkin,
  PET_CLIPS,
  petClipFrames,
  petSkinHasClip,
  petSkinSprites,
  petSkinPreloadSprites,
  petPracticeSequence,
  petMeditateSequence,
  petSnowFrame,
  petSpriteIsWide,
  petSpriteIsExtraWide,
  petSwordsSequence,
  petVoice,
  petSpriteHasDirection,
  petWaveSequence,
  petReviewSequence,
  petIdleFidgetSequence,
  petWaitSequence,
  petJumpFrame,
  petRunFrame,
  isIncomeType,
  isPetDrag,
  lookFrameForOffset,
  normalizePetPosition,
  petFractionToPosition,
  petPositionToFraction,
  petTurnPath,
  readPetPosition,
  writePetPosition,
  petEntryMessage,
  petMoodFromBudget,
  petRoamTarget,
  petSpriteUrl,
  petTapMessage,
  readPetEnabled,
  writePetEnabled,
} from '../web/src/ui/petLogic';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    data,
  };
}

describe('pet enabled setting', () => {
  it('defaults to on and only turns off when saved as off', () => {
    expect(readPetEnabled(memoryStorage())).toBe(true);
    expect(readPetEnabled(null)).toBe(true);
    const s = memoryStorage();
    writePetEnabled(s, false);
    expect(s.data.get(PET_STORAGE_KEY)).toBe('0');
    expect(readPetEnabled(s)).toBe(false);
    writePetEnabled(s, true);
    expect(readPetEnabled(s)).toBe(true);
  });

  it('survives storage that throws', () => {
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readPetEnabled(broken)).toBe(true);
    expect(() => writePetEnabled(broken, false)).not.toThrow();
  });
});

describe('lookFrameForOffset', () => {
  it('maps screen directions to the 16 look frames', () => {
    expect(lookFrameForOffset(0, -100)).toBe('look-000'); // up
    expect(lookFrameForOffset(100, 0)).toBe('look-090'); // right
    expect(lookFrameForOffset(0, 100)).toBe('look-180'); // down
    expect(lookFrameForOffset(-100, 0)).toBe('look-270'); // left
    expect(lookFrameForOffset(100, -100)).toBe('look-045');
    expect(lookFrameForOffset(-100, 100)).toBe('look-225');
    // just left of straight up wraps to 337.5, not 360
    expect(lookFrameForOffset(-10, -100)).toBe('look-000');
    expect(lookFrameForOffset(-40, -100)).toBe('look-337');
  });

  it('ignores a pointer right on the head or invalid input', () => {
    expect(lookFrameForOffset(3, 4)).toBeNull();
    expect(lookFrameForOffset(Number.NaN, 10)).toBeNull();
  });
});

describe('mood and messages', () => {
  it('derives the mood from budget usage', () => {
    expect(petMoodFromBudget(null)).toBe('neutral');
    expect(petMoodFromBudget(Number.NaN)).toBe('neutral');
    expect(petMoodFromBudget(10)).toBe('happy');
    expect(petMoodFromBudget(80)).toBe('worried');
    expect(petMoodFromBudget(100)).toBe('sad');
  });

  it('never shows numbers while amounts are masked', () => {
    for (const mood of ['happy', 'worried', 'sad', 'neutral'] as const) {
      for (let i = 0; i < 10; i++) {
        expect(petTapMessage(mood, 87.4, true, i / 10)).not.toMatch(/\d/);
      }
    }
    expect(petTapMessage('worried', 87.4, false, 0)).toContain('87%');
  });

  it('reacts to income and overspending', () => {
    expect(isIncomeType('固定收入')).toBe(true);
    expect(isIncomeType('其他收入')).toBe(true);
    expect(isIncomeType('日常花費')).toBe(false);
    expect(petEntryMessage('income', 'sad')).toContain('收入');
    expect(petEntryMessage('expense', 'sad')).toContain('超支');
  });
});

describe('petRoamTarget', () => {
  it('stays within bounds and bounces off the edges', () => {
    for (let i = 0; i <= 20; i++) {
      const pick = i / 20;
      for (const x of [8, 100, 300]) {
        const t = petRoamTarget(x, 8, 300, pick);
        expect(t).toBeGreaterThanOrEqual(8);
        expect(t).toBeLessThanOrEqual(300);
      }
    }
    expect(petRoamTarget(300, 8, 300, 0.99)).toBeLessThan(300); // at the right edge, going right → turns back
    expect(petRoamTarget(8, 8, 300, 0.01)).toBeGreaterThan(8);
    expect(petRoamTarget(50, 60, 40, 0.5)).toBe(60);
  });
});

describe('sprite files', () => {
  it('ships every sprite the pet can show, for every partner', () => {
    for (const skin of PET_SKINS) {
      for (const s of petSkinSprites(skin.id)) {
        expect(existsSync(resolve(__dirname, '../web/public', petSpriteUrl(s, skin.id).slice(1))), `${skin.id}/${s}`).toBe(true);
      }
    }
  });

  it('keeps the pug at its original paths and puts other partners in their own folder', () => {
    expect(petSpriteUrl('idle')).toBe('/pet/idle.webp');
    expect(petSpriteUrl('idle', 'pug')).toBe('/pet/idle.webp');
    expect(petSpriteUrl('look-090', 'shiba')).toBe('/pet/shiba/look-090.webp');
    expect(petSpriteUrl('look-090', 'chen')).toBe('/pet/chen/look-090.webp');
  });
});

describe('陳平安 (v2.38.0)', () => {
  it('ships idle / wave plus practice, meditate and snow clips, but not the shiba-only ones', () => {
    for (const c of ['idle', 'wave', 'practice-left', 'practice-right', 'meditate', 'meditate-snow'] as const) {
      expect(petSkinHasClip('chen', c), c).toBe(true);
    }
    for (const c of ['wait', 'review', 'jump', 'run-left', 'run-right'] as const) expect(petSkinHasClip('chen', c), c).toBe(false);
    expect(petSkinHasClip('shiba', 'practice-left')).toBe(false);
    expect(petSkinSprites('chen').length).toBe(PET_ALL_SPRITES.length + 6 + 4 + 12 + 12 + 4 + 64 + 72);
  });

  it('does not preload the long snow clip up front', () => {
    const pre = petSkinPreloadSprites('chen');
    expect(pre.some((s) => s.startsWith('meditate-snow-') || s.startsWith('swords-'))).toBe(false);
    expect(pre).toContain('practice-left-12');
    expect(petSkinPreloadSprites('shiba')).toEqual(petSkinSprites('shiba'));
  });

  it('practice follows the asset timings on each side and never flips', () => {
    const left = petPracticeSequence('left');
    expect(left).toHaveLength(12);
    expect(left[0]).toEqual(['practice-left-01', 360]);
    expect(left[2]).toEqual(['practice-left-03', 720]);
    expect(petPracticeSequence('right')[11]).toEqual(['practice-right-12', 350]);
    expect(petSpriteHasDirection('practice-right-08')).toBe(true);
    const chen = new Set(petSkinSprites('chen'));
    for (const seq of [left, petPracticeSequence('right'), petMeditateSequence(2), petWaveSequence(), petIdleFidgetSequence()]) {
      for (const [frame] of seq) expect(chen.has(frame), frame).toBe(true);
    }
  });

  it('loops the snow frames and draws them wide', () => {
    expect(petSnowFrame(0)).toBe('meditate-snow-01');
    expect(petSnowFrame(63)).toBe('meditate-snow-64');
    expect(petSnowFrame(64)).toBe('meditate-snow-01');
    expect(petSpriteIsWide('meditate-snow-10')).toBe(true);
    expect(petSpriteIsWide('meditate-01')).toBe(false);
    expect(petSpriteIsWide('hop-left')).toBe(true);
  });

  it('flies 初一 and 十五 around him for one 6-second round on the extra-wide canvas', () => {
    const seq = petSwordsSequence();
    expect(seq).toHaveLength(72);
    expect(seq[0][0]).toBe('swords-01');
    expect(seq[71][0]).toBe('swords-72');
    expect(seq.reduce((t, [, ms]) => t + ms, 0)).toBeGreaterThan(5800);
    expect(petSpriteIsExtraWide('swords-30')).toBe(true);
    expect(petSpriteIsWide('swords-30')).toBe(false);
    expect(petSpriteIsExtraWide('idle')).toBe(false);
  });

  it('drops the dog bark from built-in lines only for 陳平安', () => {
    expect(petVoice('汪！', 'chen')).toBe('嘿！');
    expect(petVoice('這個月不准再亂買了，汪！', 'chen')).toBe('這個月不准再亂買了！');
    expect(petVoice('汪！帳記了沒？', 'chen')).toBe('嘿！帳記了沒？');
    expect(petVoice('汪！', 'shiba')).toBe('汪！');
    for (let i = 0; i < 10; i++) {
      for (const mood of ['happy', 'worried', 'sad', 'neutral'] as const) {
        for (const style of ['gentle', 'strict'] as const) {
          expect(petVoice(petTapMessage(mood, 50, false, i / 10, '陳平安', style), 'chen')).not.toContain('汪');
        }
      }
    }
  });
});

describe('pet partner (skin) setting', () => {
  it('defaults to the pug and remembers the choice', () => {
    expect(readPetSkin(memoryStorage())).toBe('pug');
    expect(readPetSkin(null)).toBe('pug');
    const s = memoryStorage();
    writePetSkin(s, 'shiba');
    expect(s.data.get(PET_SKIN_STORAGE_KEY)).toBe('shiba');
    expect(readPetSkin(s)).toBe('shiba');
  });

  it('ignores unknown values and storage that throws', () => {
    expect(readPetSkin(memoryStorage({ [PET_SKIN_STORAGE_KEY]: 'cat' }))).toBe('pug');
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readPetSkin(broken)).toBe('pug');
    expect(() => writePetSkin(broken, 'shiba')).not.toThrow();
  });

  it('introduces itself by the chosen name', () => {
    const lines = Array.from({ length: 10 }, (_, i) => petTapMessage('neutral', null, false, i / 10, '栗栗'));
    expect(lines.some((l) => l.includes('栗栗'))).toBe(true);
    expect(lines.some((l) => l.includes('小平安'))).toBe(false);
  });
});

describe('petTurnPath', () => {
  it('turns one 22.5° step at a time the short way round', () => {
    expect(petTurnPath('look-000', 'look-067')).toEqual(['look-022', 'look-045', 'look-067']);
    expect(petTurnPath('look-022', 'look-315')).toEqual(['look-000', 'look-337', 'look-315']);
    expect(petTurnPath('look-090', 'look-270')).toHaveLength(8);
    expect(petTurnPath('look-090', 'look-090')).toEqual([]);
  });

  it('eases in from and out to a front-facing pose', () => {
    expect(petTurnPath('idle', 'look-090')).toEqual(['look-045', 'look-067', 'look-090']);
    expect(petTurnPath('idle', 'look-180')).toEqual(['look-180']);
    expect(petTurnPath('idle', 'look-157')).toEqual(['look-180', 'look-157']);
    expect(petTurnPath('look-090', 'idle')).toEqual(['look-067', 'look-045', 'idle']);
    expect(petTurnPath('look-202', 'review')).toEqual(['look-180', 'review']);
    expect(petTurnPath('idle', 'waving')).toEqual(['waving']);
  });

  it('always ends on the target', () => {
    for (const from of PET_ALL_SPRITES) {
      for (const to of PET_ALL_SPRITES) {
        const path = petTurnPath(from, to);
        if (from === to) expect(path).toEqual([]);
        else expect(path[path.length - 1]).toBe(to);
      }
    }
  });
});

describe('dragged position', () => {
  it('is stored as a fraction and survives a different screen size', () => {
    const s = memoryStorage();
    expect(readPetPosition(s)).toBeNull();
    const frac = petPositionToFraction(150, 200, 300, 400);
    expect(frac).toEqual({ fx: 0.5, fy: 0.5 });
    writePetPosition(s, frac);
    const back = readPetPosition(s)!;
    expect(petFractionToPosition(back, 600, 800)).toEqual({ x: 300, y: 400 });
    writePetPosition(s, null);
    expect(readPetPosition(s)).toBeNull();
  });

  it('clamps and rejects bad values', () => {
    expect(petPositionToFraction(-50, 9999, 300, 400)).toEqual({ fx: 0, fy: 1 });
    expect(petPositionToFraction(10, 10, 0, 0)).toEqual({ fx: 0, fy: 0 });
    expect(normalizePetPosition({ fx: 2, fy: -1 })).toEqual({ fx: 1, fy: 0 });
    expect(normalizePetPosition({ fx: 'a', fy: 0 })).toBeNull();
    expect(readPetPosition(memoryStorage({ finance_pet_position: 'not json' }))).toBeNull();
  });

  it('tells a tap from a drag', () => {
    expect(isPetDrag(3, 3)).toBe(false);
    expect(isPetDrag(8, 0)).toBe(true);
  });
});

describe('multi-frame clips (v2.20.0)', () => {
  it('names clip frames 01…n', () => {
    expect(petClipFrames('wave')).toEqual(['wave-01', 'wave-02', 'wave-03', 'wave-04']);
    expect(petClipFrames('run-left')).toHaveLength(8);
  });

  it('only the shiba has the extra clips; the pug keeps its single sprites', () => {
    for (const c of PET_CLIPS) {
      expect(petSkinHasClip('shiba', c)).toBe(true);
      expect(petSkinHasClip('pug', c)).toBe(false);
    }
    expect(petSkinSprites('pug')).toEqual(PET_ALL_SPRITES);
    expect(petSkinSprites('shiba').length).toBe(PET_ALL_SPRITES.length + 43);
  });

  it('sequences only use frames the shiba ships, with positive durations', () => {
    const shiba = new Set(petSkinSprites('shiba'));
    for (const seq of [petWaveSequence(), petReviewSequence(), petIdleFidgetSequence(), petWaitSequence()]) {
      expect(seq.length).toBeGreaterThan(2);
      for (const [frame, ms] of seq) {
        expect(shiba.has(frame), frame).toBe(true);
        expect(ms).toBeGreaterThan(0);
      }
    }
    expect(petWaveSequence(1234).find(([f]) => f === 'wave-03')?.[1]).toBe(1234);
    expect(petReviewSequence(999).find(([f]) => f === 'review-05')?.[1]).toBe(999);
  });

  it('jump goes crouch → push → air → land → settle', () => {
    expect([0, 0.12, 0.5, 0.85, 1].map(petJumpFrame)).toEqual(['jump-01', 'jump-02', 'jump-03', 'jump-04', 'jump-05']);
  });

  it('runs through 8 frames per hop in the direction of travel, and never flips them', () => {
    expect(petRunFrame(10, 0)).toBe('run-right-01');
    expect(petRunFrame(10, 0.45)).toBe('run-right-04');
    expect(petRunFrame(-10, 0.99)).toBe('run-left-08');
    expect(petRunFrame(-10, 1)).toBe('run-left-08');
    expect(petSpriteHasDirection('run-left-03')).toBe(true);
    expect(petSpriteHasDirection('wave-02')).toBe(false);
  });
});
