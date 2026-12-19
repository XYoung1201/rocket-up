import { describe, it, expect } from 'vitest';
import { defaultMissionConfig, MissionSim, qRotate, norm, add, sub, LAUNCHER_PRESETS } from '../src';

const mission = (index = 0) =>
  new MissionSim({
    ...defaultMissionConfig(),
    launcher: LAUNCHER_PRESETS[index],
    kickDeg: 4.2,
    launchEpochMs: Date.UTC(2026, 11, 19, 2),
  });

describe('发射和分离的时空连续性', () => {
  it('跨步推进不提前记录撤臂、喷水和点火，短倒计时启动点也只记录一次', () => {
    for (const duration of [5, 10, 30, 120]) {
      const sim = new MissionSim({ ...defaultMissionConfig(), countdown: duration, kickDeg: 4.2 });
      sim.command({ cmd: 'launch' });
      while (sim.t < 0) sim.advance(Math.min(0.193, -sim.t));
      for (const [key, at] of [
        ['arms', -10],
        ['water', -5],
        ['ignite', -3],
        ['liftoff', 0],
      ] as const) {
        const entries = sim.events.filter((e) => e.key === key);
        expect(entries.map((e) => e.t)).toEqual(at < -duration ? [] : [at]);
      }
    }
  });

  it('点火后中止倒计时，立刻回到初始地固位置，发动机重新熄火', () => {
    const sim = mission();
    const initial = sim.telemetry().rocket!;
    sim.command({ cmd: 'launch' });
    sim.advance(-sim.t - 1);
    const ignition = sim.telemetry().rocket!;
    expect(ignition.engineOn).toBe(true);
    expect(ignition.throttle).toBeGreaterThan(0.5);
    expect(ignition.thrust).toBeGreaterThan(0);
    expect(ignition.boostersBurning).toBe(false);
    sim.command({ cmd: 'scrub' });
    const after = sim.telemetry().rocket!;
    expect(after.engineOn).toBe(false);
    expect(after.throttle).toBe(0);
    expect(after.thrust).toBe(0);
    expect(norm(sub(after.r, initial.r))).toBeLessThan(1e-6);
    expect(after.q).toEqual(initial.q);
    sim.command({ cmd: 'launch' });
    sim.advance(-sim.t);
    expect(sim.t).toBe(0);
    expect(sim.phase).toBe('ASCENT');
    expect(sim.telemetry().rocket!.boostersBurning).toBe(true);
  });

  it('固体首级不提前点火，离台时推力才建立', () => {
    const sim = mission(2);
    sim.command({ cmd: 'launch' });
    sim.advance(-sim.t - 0.1);
    expect(sim.telemetry().rocket!.engineOn).toBe(false);
    sim.advance(0.2);
    expect(sim.t).toBeCloseTo(0.1, 8);
    expect(sim.telemetry().rocket!.engineOn).toBe(true);
  });

  it('缓存分离后的遥测连续回放，卫星位置与速度不会被后续积分改写', () => {
    const sim = mission();
    sim.command({ cmd: 'launch' });
    while (!sim.sat && sim.t < 520 && sim.phase !== 'FAILED') sim.advance(0.5);
    expect(sim.sat).not.toBeNull();
    const samples = Array.from({ length: 30 }, () => {
      const frame = sim.telemetry();
      const frozen = structuredClone(frame);
      sim.advance(0.02);
      return { frame, frozen };
    });
    for (const { frame, frozen } of samples) {
      expect(frame.sat!.r).toEqual(frozen.sat!.r);
      expect(frame.sat!.v).toEqual(frozen.sat!.v);
      expect(frame.debris.at(-1)!.r).toEqual(frozen.debris.at(-1)!.r);
    }
    expect(samples.at(-1)!.frame.sat!.r).not.toEqual(samples[0].frame.sat!.r);
  }, 30000);

  it('新分离体不会抢先积分一步，释放点和所在级在同一时刻对齐', () => {
    const sim = mission();
    sim.command({ cmd: 'launch' });
    sim.advance(-sim.t + 0.2);
    let count = 0;
    const released: string[] = [];
    while (!sim.sat && sim.phase !== 'FAILED' && sim.t < 650) {
      const dt = sim.phase === 'COAST' ? 0.113 : 0.02;
      sim.step(dt);
      if (sim.debris.length === count) continue;
      const tm = sim.telemetry();
      const reference = (tm.sat ?? tm.rocket)!.r;
      for (const d of tm.debris.slice(count)) {
        const { t, point, q } = d.release!;
        expect(t).toBeCloseTo(tm.t, 9);
        expect(norm(sub(d.r, add(reference, qRotate(q, point))))).toBeLessThan(1e-5);
        expect(d.q).toEqual(q);
        released.push(d.kind);
      }
      count = sim.debris.length;
    }
    expect(released).toEqual(['booster', 'booster', 'booster', 'booster', 'fairing', 'fairing', 'stage', 'upper']);
    const halves = sim.debris.filter((d) => d.kind === 'fairing');
    expect(halves[0].w[2] * halves[1].w[2]).toBeLessThan(0);
    expect(sim.telemetry().debris[0].release).toBeUndefined();
  }, 30000);
});
