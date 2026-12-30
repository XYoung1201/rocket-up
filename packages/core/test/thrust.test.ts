import { describe, expect, it } from 'vitest';
import { MissionSim, defaultMissionConfig } from '../src';

const orbit = () => {
  const sim = new MissionSim(defaultMissionConfig());
  sim.command({ cmd: 'inject', hp: 500, ha: 500, inc: 41.5 });
  sim.advance(600);
  sim.command({ cmd: 'adcs', settings: { mode: 'NADIR' } });
  sim.advance(300);
  return sim;
};

describe('电推进连续推力', () => {
  it('沿速度方向推进，平均高度按 Δa = 2aΔv/v 抬升，到达设定高度自动关机并恢复姿态', () => {
    const sim = orbit();
    sim.command({ cmd: 'thrust', on: true, acc: 2e-3, axes: [0, 1, 0] });
    const a0 = sim.telemetry().sat!.cont!.meanAlt;
    sim.command({ cmd: 'thrust', on: true, stopAlt: a0 + 8 });
    let guard = 0;
    while (sim.telemetry().sat!.cont!.on && guard++ < 400) sim.advance(20);
    const S = sim.telemetry().sat!;
    expect(S.cont!.on).toBe(false);
    expect(S.mode).toBe('NADIR');
    const gain = S.cont!.meanAlt - a0;
    expect(Math.abs(gain - 8)).toBeLessThan(0.2);
    expect(Math.abs(gain - (2 * S.el.a * S.cont!.dv) / S.speed / 1000)).toBeLessThan(0.4);
    // 再滑行一圈，平均高度基本不变
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < 60; i++) {
      sim.advance(95);
      const h = sim.telemetry().sat!.cont!.meanAlt;
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
    }
    expect(hi - lo).toBeLessThan(0.5);
    expect(S.cont!.used).toBeGreaterThan(0);
  });
  it('改变姿控模式会关闭推力，受力量级符合近地轨道', () => {
    const sim = orbit();
    sim.command({ cmd: 'thrust', on: true, acc: 1e-3 });
    sim.advance(400);
    let S = sim.telemetry().sat!;
    expect(S.cont!.phase).toBe('FIRE');
    expect(S.forces.thrust).toBeCloseTo(1e-3, 5);
    expect(S.forces.grav).toBeCloseTo(8.42, 1);
    expect(S.forces.harmonics).toBeGreaterThan(0.005);
    expect(S.forces.harmonics).toBeLessThan(0.03);
    expect(S.forces.third).toBeLessThan(1e-5);
    sim.command({ cmd: 'adcs', settings: { mode: 'SUN' } });
    sim.advance(1);
    S = sim.telemetry().sat!;
    expect(S.cont!.on).toBe(false);
    expect(S.mode).toBe('SUN');
  });
});
