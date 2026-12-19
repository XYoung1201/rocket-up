import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { FlightTrail } from '../src/scene/history';
import { R, planetOccludes } from '../src/scene/earth';

describe('轨迹缓冲和地球遮挡', () => {
  it('环形轨迹绕回后保持时间顺序，复位后不显示旧轨迹', () => {
    const trail = new FlightTrail(4, 0.25);
    const points = trail.getAttribute('position');
    for (let i = 0; i < 11; i++) {
      trail.append(new Vector3(i, 0, 0));
      trail.append(new Vector3(i + 0.01, 0, 0));
    }
    const { start, count } = trail.drawRange;
    expect(count).toBe(4);
    expect(Array.from({ length: count }, (_, i) => points.getX(start + i))).toEqual([7, 8, 9, 10]);
    expect(trail.getAttribute('position')).toBe(points);
    trail.reset();
    expect(trail.drawRange.count).toBe(0);
    trail.append(new Vector3(11, 0, 0));
    expect(trail.drawRange.count).toBe(1);
    expect(points.getX(0)).toBe(11);
  });

  it('地球背面的标签被遮住，沿极区掠过的视线采用极半径', () => {
    const center = new Vector3(875, 123, -198);
    const at = (x: number, y = 0) => center.clone().add(new Vector3(x, y, 0));
    expect(planetOccludes(at(2 * R), at(-R - 400), center)).toBe(true);
    expect(planetOccludes(at(2 * R), at(R), center)).toBe(false);
    expect(planetOccludes(at(2 * R, R - 10), at(-R, R - 10), center)).toBe(false);
    expect(planetOccludes(at(2 * R, R - 30), at(-R, R - 30), center)).toBe(true);
  });
});
