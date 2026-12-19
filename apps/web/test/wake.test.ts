import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { WakeSamples, distantWeight, particulateDensity } from '../src/scene/wake';

describe('地固尾迹', () => {
  it('相同行程按几何距离采样，低帧率与高帧率得到相同的释放点和释放时刻', () => {
    function record(interval: number) {
      const history = new WakeSamples();
      for (let ms = 0; ms <= 4000; ms += interval) {
        const t = ms / 1000;
        history.add(new Vector3(5300 + t * 0.07, 1100, -2835), t, 0.2 * t + 0.1);
      }
      return history;
    }
    const a = record(20),
      b = record(1000);
    expect(a.count).toBe(18);
    expect(b.count).toBe(a.count);
    for (let i = 0; i < a.count; i++) {
      expect(a.buffer.getX(i)).toBeCloseTo(15 * (i + 1), 4);
      expect(a.buffer.getX(i)).toBeCloseTo(b.buffer.getX(i), 4);
      expect(a.buffer.getW(i)).toBeCloseTo(b.buffer.getW(i), 5);
      expect(a.weight.getX(i)).toBeCloseTo(b.weight.getX(i), 5);
    }
    const before = a.count;
    a.add(new Vector3(5300.28, 1100, -2835), 4, 0.9);
    expect(a.count).toBe(before);
    a.add(new Vector3(5298, 0, -2904), 0, 0.4);
    expect(a.count).toBe(0);
  });

  it('关机时保留既有烟迹，停止投放新烟团，复位后清空', () => {
    const samples = new WakeSamples();
    samples.add(new Vector3(100, 0, 0), 0, 1);
    samples.add(new Vector3(100, 0.301, 0), 2, 0);
    expect(samples.count).toBe(20);
    samples.add(new Vector3(100, 0.603, 0), 4, 0);
    expect(samples.count).toBe(20);
    samples.clear();
    expect(samples.count).toBe(0);
  });

  it('近远景在重叠区域过渡，密度响应燃料、节流和海拔', () => {
    expect(distantWeight(2)).toBe(0);
    expect(distantWeight(3.3)).toBeGreaterThan(0);
    expect(distantWeight(3.3)).toBeLessThan(1);
    expect(distantWeight(4)).toBe(1);
    const solid = particulateDensity(0, 1, true, 'solid');
    const kerosene = particulateDensity(0, 1, false, 'kerolox');
    expect(solid).toBeGreaterThan(kerosene);
    expect(kerosene).toBeGreaterThan(particulateDensity(0, 1, false, 'hydrolox'));
    expect(particulateDensity(0, 0.55, false, 'kerolox')).toBeCloseTo(kerosene * 0.55);
    expect(particulateDensity(42000, 1, true, 'solid')).toBe(0);
  });
});
