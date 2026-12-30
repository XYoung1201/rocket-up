import { describe, expect, it } from 'vitest';
import { WarpDriver } from '../src/ui/warpDriver';

/** 指令和回传各有延迟的连接 */
function link(lag: () => number) {
  let now = 0;
  const queue: { at: number; run: () => void }[] = [];
  const sent: number[] = [];
  const s = {
    warp: 1,
    running: true,
    control(action: string, value?: number) {
      if (action === 'warp') sent.push(value!);
      // 同一条连接保序，后发的不会先到。
      const at = Math.max(now + lag(), queue.at(-1)?.at ?? 0);
      queue.push({ at, run: () => (action === 'warp' ? (s.warp = value!) : (s.running = action === 'resume')) });
    },
  };
  return {
    s,
    sent,
    clock: () => now,
    tick(ms: number) {
      now += ms;
      while (queue.length && queue[0].at <= now) queue.shift()!.run();
    },
  };
}

describe('自动快进的倍率指令', () => {
  for (const lag of [0, 450, 900, 2600])
    it(`往返 ${lag} ms 时不误判接管，到点恢复 1×`, () => {
      const l = link(() => lag * (0.8 + 0.4 * Math.random()));
      const d = new WarpDriver(l.s, l.clock);
      d.begin();
      let left = 120;
      while (left > 0 && l.clock() < 200e3) {
        expect(d.poll()).toBeNull();
        d.set([50, 20, 10, 5, 2, 1].find((v) => v === 1 || v * (0.7 + d.delay) <= left)!);
        l.tick(80);
        left -= 0.08 * l.s.warp;
      }
      d.set(1);
      l.tick(6000);
      expect(l.s.warp).toBe(1);
      expect(l.sent.at(-1)).toBe(1);
      expect(left).toBeLessThanOrEqual(0);
    });
  it('确认之后使用者改倍率或暂停才算接管', () => {
    const l = link(() => 500);
    const d = new WarpDriver(l.s, l.clock);
    d.begin();
    d.set(50);
    l.tick(600);
    expect(d.poll()).toBeNull();
    l.s.warp = 5;
    expect(d.poll()).toBe('warp');
    l.s.warp = 50;
    l.s.running = false;
    expect(d.poll()).toBe('pause');
  });
  it('倍率刚发出又改回原值，旧回传不算确认', () => {
    const l = link(() => 600);
    const d = new WarpDriver(l.s, l.clock);
    d.begin();
    d.set(2);
    l.tick(200);
    d.set(1);
    for (let i = 0; i < 20; i++) {
      expect(d.poll()).toBeNull();
      l.tick(80);
    }
    expect(l.s.warp).toBe(1);
    l.s.warp = 10;
    expect(d.poll()).toBe('warp');
  });
  it('指令丢失时重发', () => {
    const l = link(() => 1e9);
    const d = new WarpDriver(l.s, l.clock);
    d.begin();
    d.set(20);
    l.tick(3100);
    expect(d.poll()).toBeNull();
    expect(l.sent).toEqual([20, 20]);
  });
});
