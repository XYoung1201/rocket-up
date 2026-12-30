import { describe, expect, it } from 'vitest';
import { MissionSim, SATELLITE_PRESETS, Session, defaultMissionConfig, norm, sanitizeOrbitState, sub, type OrbitState } from '../src';

const copy = (s: OrbitState | string) => {
  if (typeof s === 'string') throw new Error(s);
  return sanitizeOrbitState(JSON.parse(JSON.stringify(s)))!;
};
const orbit = (cfg = defaultMissionConfig()) => {
  const sim = new MissionSim(cfg);
  sim.command({ cmd: 'inject', hp: 500, ha: 620, inc: 41.5 });
  sim.advance(600);
  return sim;
};
const moon = () => {
  const cfg = defaultMissionConfig();
  cfg.satellite = structuredClone(SATELLITE_PRESETS.find((s) => s.kind === 'lanyue')!);
  const sim = new MissionSim(cfg);
  sim.command({ cmd: 'moon-orbit', alt: 100 });
  sim.advance(60);
  return { sim, cfg };
};

describe('飞行存档', () => {
  it('恢复后轨道与姿态连续，继续飞行一小时与原任务一致', () => {
    const cfg = defaultMissionConfig();
    const a = orbit(cfg);
    a.command({ cmd: 'maneuver', req: { type: 'dv', r: 0, t: 5, n: 0, delay: 900 } });
    const s = copy(a.saveOrbit());
    const b = new MissionSim(structuredClone(cfg));
    expect(b.restoreOrbit(s)).toBe(true);
    const A = a.telemetry(), B = b.telemetry();
    expect(B.t).toBe(A.t);
    expect(B.sat!.r).toEqual(A.sat!.r);
    expect(B.sat!.prop).toBe(A.sat!.prop);
    expect(B.maneuvers).toHaveLength(1);
    a.advance(3600);
    b.advance(3600);
    // 姿态测量噪声不同，点火方向有微小差别
    expect(norm(sub(a.telemetry().sat!.r, b.telemetry().sat!.r))).toBeLessThan(300);
    expect(b.telemetry().maneuvers[0].status).toBe('done');
  });
  it('连续推力在载入后继续', () => {
    const a = orbit();
    a.command({ cmd: 'adcs', settings: { mode: 'NADIR' } });
    a.advance(200);
    a.command({ cmd: 'thrust', on: true, acc: 2e-3, stopAlt: 900 });
    a.advance(600);
    const b = new MissionSim(defaultMissionConfig());
    b.restoreOrbit(copy(a.saveOrbit()));
    b.advance(600);
    const c = b.telemetry().sat!.cont!;
    expect(c.on).toBe(true);
    expect(c.dv).toBeGreaterThan(a.telemetry().sat!.cont!.dv + 0.5);
    expect(c.stopAlt).toBe(900);
  });
  it('环月与月面着陆状态可以恢复，着陆后可从月面起飞', () => {
    const { sim, cfg } = moon();
    sim.command({ cmd: 'lander', action: 'land' });
    let n = 0;
    let refused = false;
    while (sim.telemetry().lunar!.phase !== 'LANDED' && n++ < 4000) {
      sim.advance(5);
      if (sim.telemetry().lunar!.phase === 'BRAKING') refused ||= typeof sim.saveOrbit() === 'string';
    }
    expect(refused).toBe(true);
    const s = copy(sim.saveOrbit());
    const b = new MissionSim(structuredClone(cfg));
    expect(b.restoreOrbit(s)).toBe(true);
    sim.advance(5000);
    b.advance(5000);
    const A = sim.telemetry().lunar!, B = b.telemetry().lunar!;
    expect(B.phase).toBe('LANDED');
    expect(B.lat).toBeCloseTo(A.lat, 6);
    expect(B.lon).toBeCloseTo(A.lon, 6);
    b.command({ cmd: 'lander', action: 'liftoff' });
    b.advance(900);
    expect(b.telemetry().lunar!.phase).toBe('ORBIT');
  });
  it('未入轨不能存档，损坏的内容被拒绝', () => {
    const cfg = defaultMissionConfig();
    expect(typeof new MissionSim(cfg).saveOrbit()).toBe('string');
    const s = copy(orbit().saveOrbit());
    for (const patch of [{ r: [0, 0, 0] }, { r: [NaN, 1, 2] }, { vel: ['x', 0, 0] }, { q: [0, 0, 0, 0] }, { t: -1 }, { v: 2 }, { lunar: { phase: 'LANDED', r: [2e6, 0, 0], v: [0, 0, 0] } }])
      expect(sanitizeOrbitState({ ...s, ...patch })).toBeNull();
    for (const x of [null, 3, 'a', [], {}]) expect(sanitizeOrbitState(x)).toBeNull();
    expect(sanitizeOrbitState({ ...s, prop: 1e99, mode: '__proto__', h: 'zz' })).toMatchObject({ prop: 1e6, mode: 'NADIR', h: [] });
    // 登月状态不能用于普通卫星
    const l = copy(moon().sim.saveOrbit());
    expect(new MissionSim(cfg).restoreOrbit(l)).toBe(false);
  });
  it('会话：保存、载入、复位后重新计算弹道', async () => {
    const out: any[] = [];
    let plans = 0;
    const s = new Session((m) => out.push(m), async () => (plans++, { success: true, kickDeg: 3 }) as any);
    await Promise.resolve();
    try {
      s.handle({ type: 'command', command: { cmd: 'inject', hp: 400, ha: 400, inc: 50 } });
      s.sim.advance(300);
      s.handle({ type: 'save', key: 'k' });
      const m = out.filter((x) => x.type === 'saved').at(-1);
      expect(m.key).toBe('k');
      s.handle({ type: 'restore', config: { satelliteIndex: 0 }, state: { ...m.state, r: [1, 2, 3] } });
      expect(out.at(-1).type).toBe('error');
      expect(s.sim.phase).toBe('ORBIT');
      s.handle({ type: 'restore', config: { satelliteIndex: 0 }, state: m.state });
      expect(s.sim.phase).toBe('ORBIT');
      expect(s.sim.t).toBeCloseTo(m.state.t, 6);
      const before = plans;
      s.handle({ type: 'control', action: 'reset' });
      expect(s.sim.phase).toBe('PRELAUNCH');
      expect(plans).toBe(before + 1);
    } finally {
      s.dispose();
    }
  });
});
