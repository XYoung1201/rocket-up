import { describe, it, expect } from 'vitest';
import { arrayJoints, engineLayout, ease } from '../src/scene/kinematics';

describe('运载器与卫星的装配', () => {
  it('喷管在舱裙内互不交叠，九机布局保留中心喷管', () => {
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      const radius = 1.675;
      const { centers, exit } = engineLayout(n, radius, false, false);
      expect(centers.length).toBe(n);
      for (let i = 0; i < n; i++) {
        const [x, z] = centers[i];
        expect(Math.hypot(x, z) + exit).toBeLessThan(radius);
        for (const [xx, zz] of centers.slice(i + 1)) {
          expect(Math.hypot(x - xx, z - zz)).toBeGreaterThan(2 * exit);
        }
      }
      if (n === 9) expect(centers[8]).toEqual([0, 0]);
    }
  });

  it('整个展开过程中铰链连续，刚性太阳翼长度不变且左右镜像', () => {
    const length = 5.6;
    let span = 0;
    for (let i = 0; i <= 100; i++) {
      const left = arrayJoints(length, i / 100, -1);
      const right = arrayJoints(length, i / 100, 1);
      for (let k = 0; k < 4; k++) {
        const [y, z] = right.points[k];
        expect(left.points[k]).toEqual([-y, z]);
        if (!k) continue;
        const [y0, z0] = right.points[k - 1];
        expect(Math.hypot(y - y0, z - z0)).toBeCloseTo(length / 3, 9);
      }
      expect(right.points[3][0]).toBeGreaterThanOrEqual(span);
      span = right.points[3][0];
    }
    expect(span).toBeCloseTo(length + 0.6, 9);
  });

  it('机构时序在指定时间之外保持端点，暂停后可重复求值', () => {
    expect(ease(-30, -10, -5)).toBe(0);
    expect(ease(-7.5, -10, -5)).toBeCloseTo(0.5, 9);
    expect(ease(1, -10, -5)).toBe(1);
  });
});
