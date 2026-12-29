import { describe, expect, it } from 'vitest';
import { MissionSim, LAUNCHER_PRESETS, defaultMissionConfig, sanitizeLauncher, canRecover, type RecoveryMode } from '../src';

const EPOCH = Date.UTC(2026, 5, 1, 4);
const config = (recovery: RecoveryMode | null) => {
  const cfg = defaultMissionConfig();
  cfg.launcher = { ...structuredClone(LAUNCHER_PRESETS.find((l) => l.id === 'ru9r')!), recovery };
  cfg.launchEpochMs = EPOCH;
  return cfg;
};
/** 实飞到芯一级触地并静止 */
const fly = (cfg: ReturnType<typeof config>, dt: number) => {
  const sim = new MissionSim(cfg);
  sim.command({ cmd: 'launch' });
  while (sim.t < 900 && !(sim.recovery && (sim.recovery.settled || sim.recovery.failed))) sim.advance(dt);
  return sim;
};

describe.each(['rtls', 'downrange'] as const)('芯一级回收 %s', (mode) => {
  const cfg = config(mode);
  const plan = MissionSim.planAscent(cfg);
  const flown = { ...cfg, kickDeg: plan.kickDeg };

  it('规划能同时入轨和回收，时序链按时间排列', () => {
    expect(plan.success, plan.message).toBe(true);
    expect(plan.recovery?.success, plan.recovery?.note).toBe(true);
    expect(plan.recovery!.fuelLeftKg).toBeGreaterThan(0);
    expect(plan.sequence.map((s) => s.t)).toEqual([...plan.sequence.map((s) => s.t)].sort((a, b) => a - b));
    const keys = plan.sequence.map((s) => s.key);
    for (const k of ['ignite', 'liftoff', 'sep1', 'fairing', 'rec-grid', 'rec-landign', 'rec-land']) expect(keys).toContain(k);
    expect(keys.includes('rec-bbign')).toBe(mode === 'rtls');
  });

  it.each([0.033, 1.65])('实飞着陆与规划一致，帧步长 %s s', (dt) => {
    const sim = fly(flown, dt);
    const rec = sim.telemetry().recovery!;
    expect(rec.landed, rec.message).toBe(true);
    expect(rec.settled).toBe(true);
    expect(rec.distanceToSite).toBeLessThan(140);
    expect(rec.legs).toBe(1);
    expect(sim.debris.some((d) => d.kind === 'stage' && d.index === 0)).toBe(false);
    expect(sim.events.filter((e) => e.key === 'rec-land')).toHaveLength(1);
    if (mode === 'rtls') expect(rec.site.downrangeKm).toBeLessThan(20);
    else expect(rec.site.downrangeKm).toBeGreaterThan(200);
  });

  it('着陆后随地球自转固定在着陆场', () => {
    const sim = fly(flown, 0.5);
    const a = sim.telemetry().recovery!;
    sim.advance(120);
    const b = sim.telemetry().recovery!;
    expect(Math.abs(a.lat - b.lat) + Math.abs(a.lon - b.lon)).toBeLessThan(1e-6);
  });
});

describe('回收构型', () => {
  it('带助推器或固体芯级不能回收', () => {
    for (const id of ['ru2', 'ru1s']) expect(canRecover(LAUNCHER_PRESETS.find((l) => l.id === id)!)).toBe(false);
    expect(sanitizeLauncher({ ...LAUNCHER_PRESETS.find((l) => l.id === 'ru2')!, recovery: 'rtls' })!.recovery).toBeNull();
    expect(sanitizeLauncher({ ...LAUNCHER_PRESETS.find((l) => l.id === 'ru9r')!, livery: 'nope' })!.livery).toBe('classic');
  });
  it('关闭回收时芯一级烧尽并成为残骸', () => {
    const cfg = config(null);
    const plan = MissionSim.planAscent(cfg);
    expect(plan.recovery).toBeNull();
    const sim = new MissionSim({ ...cfg, kickDeg: plan.kickDeg });
    sim.command({ cmd: 'launch' });
    while (sim.rocket.stage === 0 && sim.t < 400) sim.advance(1);
    expect(sim.recovery).toBeNull();
    expect(sim.debris.some((d) => d.kind === 'stage')).toBe(true);
  });
});
