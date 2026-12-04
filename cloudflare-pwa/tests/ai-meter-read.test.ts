// v2.21.0: 水電分攤拍照帶入 —— 讀數檢查與「填哪一顆錶」的推薦
import { describe, expect, it } from 'vitest';
import { buildMeterReadSystemPrompt, parseMeterRead, sanitizeMeterReadRequest, suggestMeterField } from '../shared/aiMeterRead';

const JPEG_B64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8U';

describe('parseMeterRead', () => {
  it('keeps the reading for a meter and the amount for a bill', () => {
    expect(parseMeterRead(JSON.stringify({ kind: 'meter', reading: 3482.7, digits: 4, amount: 99, confidence: 'high' }))).toMatchObject({
      kind: 'meter', reading: 3482, digits: 4, amount: null, confidence: 'high',
    });
    expect(parseMeterRead({ kind: 'electricity_bill', amount: 2456, kwh: 512, period: '115年11月', reading: 1 })).toMatchObject({
      kind: 'electricity_bill', amount: 2456, kwh: 512, reading: null, period: '115年11月',
    });
    expect(parseMeterRead({ kind: 'water_bill', amount: 380, kwh: 9 })).toMatchObject({ kwh: null, amount: 380 });
  });

  it('turns anything odd into unknown / null', () => {
    expect(parseMeterRead({ kind: 'gas', reading: 5, confidence: 'sure' })).toMatchObject({ kind: 'unknown', reading: null, confidence: 'medium' });
    expect(parseMeterRead({ kind: 'meter', reading: -3 }).reading).toBeNull();
    expect(() => parseMeterRead('oops')).toThrow('無法解讀');
  });
});

describe('suggestMeterField', () => {
  const prev = { utCurTotal: 52340, utCur6F: 3400, utCurA: 1200, utCurB: 8800, utCurC: 9990 };

  it('uses a room or meter label when there is one', () => {
    expect(suggestMeterField(1300, prev, ['B 房'])).toBe('utCurB');
    expect(suggestMeterField(1300, prev, ['總表'])).toBe('utCurTotal');
    expect(suggestMeterField(1300, prev, ['6F'])).toBe('utCur6F');
  });

  it('otherwise picks the meter with the smallest sensible use, including roll-over', () => {
    expect(suggestMeterField(1260, prev)).toBe('utCurA');
    expect(suggestMeterField(3550, prev)).toBe('utCur6F');
    expect(suggestMeterField(40, prev)).toBe('utCurC'); // 9990 → 40 after reaching 10,000
    expect(suggestMeterField(52600, prev)).toBe('utCurTotal');
    expect(suggestMeterField(7000, {})).toBeNull();
  });
});

describe('request and prompt', () => {
  it('needs a photo and trims the hint', () => {
    expect(() => sanitizeMeterReadRequest({})).toThrow('請先拍');
    const r = sanitizeMeterReadRequest({ image: { mimeType: 'image/jpeg', data: JPEG_B64 }, hint: ' B 房 '.padEnd(300, 'x') });
    expect(r.hint.startsWith('B 房')).toBe(true);
    expect(r.hint.length).toBe(100);
  });

  it('explains how to read a mechanical meter', () => {
    expect(buildMeterReadSystemPrompt()).toContain('紅框或小數位不要');
  });
});
