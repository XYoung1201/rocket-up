import { describe, expect, it } from 'vitest';
import { BODIES, sanitizeOrbitState, LAUNCH_SITES, LAUNCHER_PRESETS, MissionSim, SATELLITE_PRESETS, TARGET_PRESETS, defaultMissionConfig, isLand, lunarWindows, norm, qRotate, dot, unit } from '../src';

const LOG = !!process.env.SHIP_LOG;
const dump = (sim: MissionSim) => LOG && console.log(sim.events.slice(-30).map((e) => `${e.t.toFixed(0)} ${e.text}`).join('\n'));

describe('梦舟返回', () => {
  it('规划离轨并在东风着陆场附近软着陆', { timeout: 60000 }, () => {
    const cfg = defaultMissionConfig();
    cfg.satellite = structuredClone(SATELLITE_PRESETS[2]);
    const sim = new MissionSim(cfg);
    sim.command({ cmd: 'inject', hp: 340, ha: 340, inc: 41.6, raan: 40 });
    while (sim.t < 900) sim.advance(2);
    sim.command({ cmd: 'capsule', action: 'return', site: 'dongfeng' });
    const plan = sim.telemetry().returning!;
    expect(plan.missKm).toBeLessThan(60);
    while (!sim.capsule?.done && sim.phase !== 'FAILED' && sim.t < 2 * 86400) sim.advance(sim.capsule ? 5 : 20);
    dump(sim);
    const c = sim.telemetry().capsule!;
    if (LOG) console.log(c, plan);
    expect(c.phase).toBe('LANDED');
    expect(c.missKm!).toBeLessThan(80);
    expect(c.touchdown).toBeLessThan(9);
    expect(c.peakG).toBeGreaterThan(2.5);
    expect(c.peakG).toBeLessThan(7);
    expect(c.shield).toBe(false);
    expect(c.bags).toBe(1);
    sim.advance(600);
    // 触地后回正，并随地球转动保持竖直
    expect(dot(qRotate(sim.sat!.q, [1, 0, 0]), unit(sim.sat!.r))).toBeGreaterThan(0.9999);
  });
  it('陆地掩膜：东风为陆地，南海为海面', () => {
    expect(isLand(41.3, 100.2)).toBe(true);
    expect(isLand(17.2, 112.8)).toBe(false);
  });
});

describe('揽月登月', () => {
  it('环月轨道 → 落月 → 起飞 → 重返环月轨道', { timeout: 60000 }, () => {
    const cfg = defaultMissionConfig();
    cfg.satellite = structuredClone(SATELLITE_PRESETS[3]);
    const sim = new MissionSim(cfg);
    sim.command({ cmd: 'moon-orbit', alt: 100 });
    sim.advance(60);
    expect(sim.telemetry().lunar!.ha - sim.telemetry().lunar!.hp).toBeLessThan(8000);
    sim.command({ cmd: 'lander', action: 'land' });
    while (sim.lunar!.phase !== 'LANDED' && sim.phase !== 'FAILED' && sim.t < 20000) sim.advance(5);
    dump(sim);
    let l = sim.telemetry().lunar!;
    if (LOG) console.log(l);
    expect(l.phase).toBe('LANDED');
    expect(l.touchdown).toBeLessThan(2.5);
    expect(l.separated).toBe(true);
    expect(l.sunEl).toBeGreaterThan(5);
    const site = [l.lat, l.lon];
    sim.advance(3000);
    l = sim.telemetry().lunar!;
    // 随月球自转，月固经纬度保持不变，舱体保持竖直
    expect(l.lat).toBeCloseTo(site[0], 3);
    expect(l.lon).toBeCloseTo(site[1], 3);
    expect(dot(qRotate(sim.sat!.q, [1, 0, 0]), unit(l.r))).toBeGreaterThan(0.9999);
    sim.command({ cmd: 'lander', action: 'liftoff' });
    while (sim.lunar!.phase === 'ASCENT' && sim.t < 40000) sim.advance(2);
    dump(sim);
    l = sim.telemetry().lunar!;
    if (LOG) console.log(l);
    expect(l.phase).toBe('ORBIT');
    // 入轨目标为 28 × 100 km 椭圆轨道
    expect(Math.abs(l.hp - 28e3)).toBeLessThan(6e3);
    expect(Math.abs(l.ha - 100e3)).toBeLessThan(12e3);
    expect(sim.sat!.prop).toBeGreaterThan(100);
  });

  it('RU-10 奔月：中途修正后近月制动入轨', { timeout: 120000 }, () => {
    const cfg = defaultMissionConfig();
    const t = TARGET_PRESETS.find((x) => x.id === 'tli')!;
    cfg.target = { ...t };
    cfg.launcher = structuredClone(LAUNCHER_PRESETS.find((l) => l.id === 'ru10')!);
    cfg.satellite = structuredClone(SATELLITE_PRESETS[3]);
    const site = LAUNCH_SITES.find((s) => s.id === 'wenchang')!;
    cfg.launchEpochMs = lunarWindows(Date.UTC(2027, 0, 10), site, t.inc).windows[0].bestMs;
    const plan = MissionSim.planAscent(cfg);
    if (LOG) console.log(plan.message, plan.dvBudget);
    expect(plan.success).toBe(true);
    const sim = new MissionSim({ ...cfg, kickDeg: plan.kickDeg });
    sim.command({ cmd: 'launch' });
    while (sim.t < 7 * 86400 && sim.phase !== 'FAILED' && sim.lunar?.phase !== 'ORBIT') sim.advance(sim.t < 20000 ? 1 : 200, 4000);
    dump(sim);
    const l = sim.telemetry().lunar!;
    if (LOG) console.log(l);
    expect(l.phase).toBe('ORBIT');
    expect(l.hp).toBeGreaterThan(40e3);
    expect(l.ha).toBeLessThan(250e3);
    expect(l.stageProp).toBeGreaterThan(2000);
    expect(norm(l.r)).toBeLessThan(2.1e6);
  });
});

describe('行星着陆', () => {
  for (const [body, tilt] of [['mars', 52.89], ['mercury', 61.42]] as const)
    it(`${BODIES[body].name}：环绕轨道 → 软着陆，落点随自转固定`, { timeout: 60000 }, () => {
      const cfg = defaultMissionConfig();
      cfg.satellite = structuredClone(SATELLITE_PRESETS[3]);
      const sim = new MissionSim(cfg);
      sim.command({ cmd: 'moon-orbit', alt: BODIES[body].orbits[0], body });
      sim.advance(60);
      let l = sim.telemetry().lunar!;
      expect(l.body).toBe(body);
      expect(l.ha - l.hp).toBeLessThan(8000);
      expect(Math.asin(BODIES[body].axes(sim.jd).z[2]) * 57.29578).toBeCloseTo(tilt, 1);
      const saved = sim.saveOrbit();
      expect(typeof saved).toBe('object');
      expect(sanitizeOrbitState(JSON.parse(JSON.stringify(saved)))!.lunar!.body).toBe(body);
      sim.command({ cmd: 'lander', action: 'land' });
      while (sim.lunar!.phase !== 'LANDED' && sim.phase !== 'FAILED' && sim.t < 30000) sim.advance(5);
      dump(sim);
      l = sim.telemetry().lunar!;
      if (LOG) console.log(l);
      expect(l.phase).toBe('LANDED');
      expect(l.touchdown).toBeLessThan(2.5);
      expect(l.prop).toBeGreaterThan(300);
      expect(l.sunEl).toBeGreaterThan(5);
      const site = [l.lat, l.lon];
      sim.advance(3000);
      const land = sim.saveOrbit();
      expect(sanitizeOrbitState(JSON.parse(JSON.stringify(land)))!.lunar!.fixed).not.toBeNull();
      l = sim.telemetry().lunar!;
      expect(l.lat).toBeCloseTo(site[0], 3);
      expect(l.lon).toBeCloseTo(site[1], 3);
      // 两份存档都能在新的任务里接着飞
      for (const [file, phase] of [[saved, 'ORBIT'], [land, 'LANDED']] as const) {
        const next = new MissionSim(structuredClone(cfg));
        expect(next.restoreOrbit(sanitizeOrbitState(JSON.parse(JSON.stringify(file)))!)).toBe(true);
        next.advance(20);
        const back = next.telemetry().lunar!;
        expect([back.body, back.phase]).toEqual([body, phase]);
        if (phase === 'LANDED') expect(back.lon).toBeCloseTo(site[1], 3);
      }
      // 推进剂不够返回轨道时保持着陆，并说明原因
      sim.command({ cmd: 'lander', action: 'liftoff' });
      sim.advance(1);
      expect(sim.lunar!.phase).toBe('LANDED');
      expect(sim.events.some((e) => e.text.includes('无法起飞'))).toBe(true);
    });
});
