import { describe, it, expect } from 'vitest';
import { MathUtils, Vector3 } from 'three';
import type { Telemetry } from '@rocket-up/core';
import { Store } from '../src/net';
import { WakeSamples } from '../src/scene/wake';

const frame = (recv: number, t: number) => ({ recv, tm: { t } as Telemetry });

describe('遥测渲染时钟', () => {
  it('连续收到相同时间戳时不把浮点噪声当成复位，不抹掉尾迹', () => {
    const store = new Store();
    const t = 15.635565000027315;
    store.frames = [frame(0, t), frame(33, t), frame(66, t)];
    const history = new WakeSamples();
    const p = new Vector3(5300, 1100, -2835);
    history.add(p, 0, 1);
    p.y += 0.635;
    history.add(p, t, 1);
    expect(history.count).toBe(42);
    for (let i = 0; i < 680; i++) {
      const { a, b, f } = store.interp(40 + i * 0.1)!;
      const rendered = MathUtils.lerp(a.t, b.t, f);
      expect(rendered).toBe(t);
      history.add(p, rendered, 1);
      expect(history.count).toBe(42);
    }
  });
  it('暂停时按接收序列保留最新指令，恢复后正常插值', () => {
    const store = new Store();
    store.frames = [frame(0, 24), frame(35, 24), frame(71, 24.3)];
    expect(store.interp(60)?.a).toBe(store.frames[0].tm);
    expect(store.interp(75)?.a).toBe(store.frames[1].tm);
    const { a, b, f } = store.interp(93)!;
    expect(a.t).toBe(24);
    expect(b.t).toBe(24.3);
    expect(f).toBe(0.5);
  });
});
