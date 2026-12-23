import { describe, expect, it } from 'vitest';
import { hohmannWindow, lunarWindows, planetHelio, AU, LAUNCH_SITES, MissionSim, defaultMissionConfig, TARGET_PRESETS, LAUNCHER_PRESETS, SATELLITE_PRESETS, Session } from '../src';

describe('转移窗口与星历', () => {
  it('行星近似星历：地球约 1 AU，火星 1.38–1.67 AU', () => {
    const jd = 2461410.5;
    const e = Math.hypot(...planetHelio('earth', jd)) / AU;
    const m = Math.hypot(...planetHelio('mars', jd)) / AU;
    expect(e).toBeGreaterThan(0.98);
    expect(e).toBeLessThan(1.02);
    expect(m).toBeGreaterThan(1.38);
    expect(m).toBeLessThan(1.67);
  });
  it('火星霍曼窗口：飞行约 259 天、理想相位角约 44°、C3 约 8.7', () => {
    const w = hohmannWindow('mars', Date.UTC(2027, 0, 1));
    expect(w.tofDays).toBeGreaterThan(250);
    expect(w.tofDays).toBeLessThan(265);
    expect(w.phaseIdeal).toBeGreaterThan(40);
    expect(w.phaseIdeal).toBeLessThan(48);
    expect(w.c3).toBeGreaterThan(7);
    expect(w.c3).toBeLessThan(10.5);
    // 2028 年底附近存在火星窗口
    const y = new Date(w.nextMs).getUTCFullYear();
    expect([2028, 2029]).toContain(y);
  });
  it('地月窗口：三天内至少 2 个，窗口中心轨道面偏差小于 1.5°', () => {
    const site = LAUNCH_SITES.find((s) => s.id === 'wenchang')!;
    const r = lunarWindows(Date.UTC(2027, 0, 10), site, 28.5, 3);
    expect(r.windows.length).toBeGreaterThanOrEqual(2);
    for (const w of r.windows) expect(Math.abs(w.betaDeg)).toBeLessThan(1.5);
  });
  it('转移字段经 Session 校验：普通轨道补丁会清掉 transfer', () => {
    const sent: unknown[] = [];
    const s = new Session((m) => sent.push(m), async () => ({}) as never);
    s.apply({ targetId: 'tli' });
    expect(s.cfg.target.transfer).toBe('moon');
    s.apply({ target: { name: 'x', perigeeAlt: 400, apogeeAlt: 400, inc: 42 } });
    expect(s.cfg.target.transfer).toBeUndefined();
    s.apply({ target: { name: 'm', perigeeAlt: 250, apogeeAlt: 250, inc: 30, transfer: 'mars', vInfKmS: 99 } });
    expect(s.cfg.target.vInfKmS).toBe(20);
    s.dispose();
  });
});

describe('地月转移全过程', () => {
  it('RU-5H 文昌窗口发射：停泊轨道 → TLI → 中途修正 → 近月 300 km 掠月', { timeout: 120000 }, () => {
    const cfg = defaultMissionConfig();
    const t = TARGET_PRESETS.find((x) => x.id === 'tli')!;
    cfg.target = { ...t };
    cfg.launcher = structuredClone(LAUNCHER_PRESETS.find((l) => l.id === 'ru5h')!);
    cfg.satellite = structuredClone(SATELLITE_PRESETS[1]);
    cfg.siteId = 'wenchang';
    const site = LAUNCH_SITES.find((s) => s.id === 'wenchang')!;
    cfg.launchEpochMs = lunarWindows(Date.UTC(2027, 0, 10), site, t.inc).windows[0].bestMs;
    const plan = MissionSim.planAscent(cfg);
    expect(plan.success).toBe(true);
    const sim = new MissionSim({ ...cfg, kickDeg: plan.kickDeg });
    sim.command({ cmd: 'launch' });
    while (sim.t < 6 * 86400 && sim.phase !== 'FAILED' && !sim.xfer?.flags.has('closest')) sim.advance(sim.t < 20000 ? 1 : 200, 4000);
    const tm = sim.telemetry();
    expect(tm.transfer?.stage).toBe('done');
    expect(tm.transfer!.minMoonKm! - 1737.4).toBeGreaterThan(50);
    expect(tm.transfer!.minMoonKm! - 1737.4).toBeLessThan(2000);
    expect(sim.result.status).toBe('success');
  });
});
