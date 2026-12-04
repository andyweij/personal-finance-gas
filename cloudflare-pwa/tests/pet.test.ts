/**
 * v2.12.0：小平安的純函式（開關、視線方向、心情、台詞、閒逛位置）。
 */
import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  PET_ALL_SPRITES,
  PET_STORAGE_KEY,
  isIncomeType,
  lookFrameForOffset,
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
  it('ships every sprite the pet can show', () => {
    for (const s of PET_ALL_SPRITES) {
      expect(existsSync(resolve(__dirname, '../web/public', petSpriteUrl(s).slice(1))), s).toBe(true);
    }
  });
});
