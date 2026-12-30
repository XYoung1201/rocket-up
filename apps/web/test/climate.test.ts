import { describe, expect, it } from 'vitest';
import { ClimateModel, type Climate } from '../src/ui/climate';

const seeded = (s: number) => () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
const run = (c: ClimateModel, seconds: number, each?: (bolt: number) => void) => {
  for (let i = 0; i < seconds * 10; i++) {
    const bolt = c.update(0.1);
    each?.(bolt);
  }
};

describe('场区天气', () => {
  it('自动模式从晴天开始，会经历全部五种天气，分量始终在 0..1', { timeout: 30000 }, () => {
    const c = new ClimateModel(seeded(7));
    expect(c.kind).toBe('sunny');
    const seen = new Set<Climate>();
    run(c, 12000, () => {
      seen.add(c.kind);
      for (const v of Object.values(c.air)) expect(v >= 0 && v <= 1).toBe(true);
    });
    expect(seen.size).toBe(5);
  });
  it('指定天气后不再自动转换，云层合拢后才下雨', () => {
    const c = new ClimateModel(seeded(3));
    c.choose('rain');
    run(c, 600, () => {
      if (c.air.cloud < 0.42) expect(c.air.rain).toBe(0);
      expect(c.kind).toBe('rain');
    });
    expect(c.air.rain).toBeGreaterThan(0.75);
  });
  it('只有雷暴产生闪电，间隔不少于 3 秒', () => {
    const c = new ClimateModel(seeded(9));
    c.choose('rain');
    run(c, 200, (b) => expect(b).toBe(0));
    c.choose('thunder');
    let since = 99;
    let count = 0;
    run(c, 300, (b) => {
      since += 0.1;
      if (!b) return;
      if (count++) expect(since).toBeGreaterThan(2.9);
      since = 0;
    });
    expect(count).toBeGreaterThan(20);
  });
});
