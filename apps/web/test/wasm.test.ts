import { describe, expect, it } from 'vitest';
import { SteamField, plumeExtent } from '../src/scene/steam';
import { volumeData } from '../src/scene/noise';
import { creaseHeights } from '../src/scene/blankets';
import { rand } from '../src/scene/util';
import { Workspace } from '../src/wasm';

function worst(a: ArrayLike<number>, b: ArrayLike<number>) {
  let max = Math.abs(a.length - b.length);
  for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i] - b[i]));
  return max;
}

describe('WASM 计算内核', () => {
  it('当前环境可以加载 SIMD 模块，各实例内存互相独立', () => {
    const a = Workspace.open()!,
      b = Workspace.open()!;
    expect(a && b).toBeTruthy();
    expect(a.run.memory).not.toBe(b.run.memory);
  });
  it('蒸汽体素与标量实现最多相差一个量化级', () => {
    const fast = new SteamField(),
      slow = new SteamField(false);
    for (const [t, ignition, scale] of [
      [-2.4, -3, 1],
      [1.6, -3, 1],
      [7, 0, 0.77],
      [36, -3, 1.22],
    ]) {
      const [x, y, z] = plumeExtent(t, ignition, scale);
      for (const f of [fast, slow]) f.update(t, ignition, { x, y, z });
      expect(slow.data.some((v) => v > 100)).toBe(true);
      expect(worst(fast.data, slow.data)).toBeLessThanOrEqual(1);
    }
  });
  it('烟云噪声与折痕高度场逐点复现标量结果', () => {
    // 三层 Worley 各自取整，最坏情况下累计三个量化级。
    expect(worst(volumeData(), volumeData(false))).toBeLessThanOrEqual(3);
    const s0 = rand(1962),
      s1 = rand(1962);
    expect(worst(creaseHeights(s0), creaseHeights(s1, false))).toBeLessThan(1e-5);
    expect(s0()).toBe(s1());
  });
});
