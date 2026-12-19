import { describe, expect, it } from 'vitest';
import { GRID, SteamField, plumeExtent, TRENCH } from '../src/scene/steam';
import { waterOutlets } from '../src/scene/kinematics';

const at = (f: SteamField, t: number, ignition = -3, scale = 1) => {
  const [x, y, z] = plumeExtent(t, ignition, scale);
  return f.update(t, ignition, { x, y, z });
};
function profile(f: SteamField) {
  const [nx, ny, nz] = GRID;
  let left = 0,
    right = 0,
    contact = 0,
    top = 0,
    reach = 0,
    boundary = 0;
  for (let i = 0; i < f.data.length; i++) {
    if (!f.data[i]) continue;
    const x = i % nx,
      y = Math.floor(i / nx) % ny,
      z = Math.floor(i / nx / ny);
    if (x === 0 || x === nx - 1 || y === ny - 1 || z === 0 || z === nz - 1) boundary = Math.max(f.data[i], boundary);
    if (f.data[i] < 114) continue;
    if (x < nx / 2) left++;
    else right++;
    if (y === 0) contact++;
    top = Math.max(top, ((y + 0.5) / ny) * f.height);
    reach = Math.max(reach, ((2 * (x + 0.5)) / nx - 1) * f.halfWidth);
  }
  return { left, right, top, reach, boundary, contact };
}

describe('导流槽与平台水汽', () => {
  it('液体和固体构型均先点火，凝结云有传播延迟', () => {
    const f = new SteamField();
    for (const start of [-3, 0]) {
      for (const t of [start - 0.01, start, start + 0.18]) {
        at(f, t, start);
        expect(f.data.some((v) => v !== 0)).toBe(false);
      }
      at(f, start + 0.6, start);
      const p = profile(f);
      expect(p.left).toBeGreaterThan(0);
      expect(p.right).toBeGreaterThan(0);
      expect(p.reach).toBeGreaterThan(TRENCH);
      expect(p.contact).toBeGreaterThan(0);
      expect(p.left).not.toBe(p.right);
    }
  });
  it('离台后浪头向外推进并抬升，晚期脱离地面', () => {
    const f = new SteamField();
    at(f, -0.05);
    const held = profile(f);
    at(f, 1.6);
    const rise = profile(f);
    at(f, 14);
    const late = profile(f);
    expect(rise.top).toBeGreaterThan(held.top);
    expect(rise.reach).toBeGreaterThan(held.reach);
    expect(late.top).toBeGreaterThan(rise.top);
    expect(late.contact).toBeLessThan(rise.contact);
  });
  it('三种尺寸在近、中、远景均不会碰到三维贴图的侧壁或顶面', () => {
    const f = new SteamField();
    for (const [ignition, diameter] of [
      [-3, 3.35],
      [-3, 5],
      [0, 2],
    ]) {
      for (const t of [ignition + 0.54, 0.87, 2.8, 7, 18, 36, 40.9]) {
        at(f, t, ignition, Math.sqrt(diameter / 3.35));
        expect(profile(f).boundary).toBe(0);
      }
    }
  });
  it('暂停不重复上传，跳转和复位再播放能逐体素复现', () => {
    const f = new SteamField();
    expect(at(f, 1.25)).toBe(true);
    const a = f.data.slice();
    expect(at(f, 1.25)).toBe(false);
    at(f, 3.21);
    at(f, -4);
    at(f, -0.83);
    at(f, 1.25);
    expect(f.data.every((v, i) => v === a[i])).toBe(true);
    at(f, 1.25, 0, 0.802);
    expect(f.data.some((v, i) => v !== a[i])).toBe(true);
  });
  it('紧凑型发射台为正中的支座让出水路空间', () => {
    for (const d of [1.39, 4.065, 6.24]) {
      const xs = waterOutlets(d, d > 2);
      expect(xs).toEqual([...xs].reverse().map((x) => (x === 0 ? 0 : -x)));
      if (d < 2) expect(xs.every((x) => Math.abs(x) > 0.59 + 0.174)).toBe(true);
      expect(xs.every((x) => Math.abs(x) < d)).toBe(true);
    }
  });
});
