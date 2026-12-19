import { describe, expect, it } from 'vitest';
import { axisRange, nearest } from '../src/ui/chart';
import { deg, footprint, groundProjection, rad, wrap } from '../src/ui/projection';

describe('地面航迹', () => {
  it('正反向过日界线时不跳到地图的另一边', () => {
    for (const side of [-1, 1]) {
      const view = groundProjection(1200, 180, 16, 179 * side);
      expect(view.x(-179 * side) - view.x(179 * side)).toBeCloseTo(side * view.scale * 2);
      expect(view.span).toBe(1200);
    }
    expect(wrap(1080 + 180)).toBe(-180);
  });
  it('横竖屏跟踪高纬度目标时不留空白或重复大陆', () => {
    for (const [w, h] of [
      [1300, 205],
      [320, 564],
      [640, 320],
    ]) {
      for (const lat of [-89, -20, 0, 15, 90]) {
        const { x, y, span } = groundProjection(w, h, lat, -90);
        expect(span).toBeGreaterThanOrEqual(w);
        expect(y(90)).toBeLessThanOrEqual(0);
        expect(y(-90)).toBeGreaterThanOrEqual(h);
        expect(x(-90)).toBe(w / 2);
        expect(y(lat)).toBeGreaterThanOrEqual(0);
        expect(y(lat)).toBeLessThanOrEqual(h);
      }
    }
  });
  it('可见圈跨过北极时球心角保持一致', () => {
    for (const [lat, lon] of footprint(78, 179, rad(24))) {
      const dot = Math.sin(rad(78)) * Math.sin(rad(lat)) + Math.cos(rad(78)) * Math.cos(rad(lat)) * Math.cos(rad(lon - 179));
      expect(deg(Math.acos(dot))).toBeCloseTo(24, 6);
    }
  });
});
describe('曲线坐标与采样', () => {
  it('读数只取本段实际采样，末值不延伸至预报的未来', () => {
    const data: [number, number][] = [
      [1, 10],
      [2, 11],
      [3, 12],
      [5, 13],
    ];
    expect(nearest(data, 0)).toBeNull();
    expect(nearest(data, 1)).toEqual([1, 10]);
    expect(nearest(data, 2.6)).toEqual([3, 12]);
    expect(nearest(data, 5)).toEqual([5, 13]);
    expect(nearest(data, 6)).toBeNull();
  });
  it('双轴刻度覆盖静态、负值和小数峰值', () => {
    for (const rows of [2, 3, 6])
      for (const [lo, hi] of [
        [0, 0],
        [400, 400],
        [-30, -10],
        [-8, 300],
        [0.000001, 0.000002],
      ]) {
        const [a, b] = axisRange(lo, hi, rows);
        expect(a).toBeLessThanOrEqual(lo);
        expect(b).toBeGreaterThanOrEqual(hi);
        expect(a).toBeLessThan(b);
      }
  });
});
