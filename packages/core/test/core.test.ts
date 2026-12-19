import { describe, it, expect } from 'vitest';
import {
  atmosphere, rvToElements, elementsToRv, gravityAccel, MU_EARTH, R_EARTH, DEG, RAD, j2SecularRates, norm,
  MissionSim, defaultMissionConfig, TARGET_PRESETS, qFromAxisAngle, qMul, qAngle, qConj, Mekf, Rng, GyroModel, illumination, sunPosition,
} from '../src';

describe('环境模型', () => {
  it('US76 标准大气关键点', () => {
    expect(atmosphere(0).rho).toBeCloseTo(1.225, 3);
    expect(atmosphere(11019).T).toBeCloseTo(216.65, 1); // 几何高度 11019 m = 位势高度 11 km
    expect(atmosphere(20063).p).toBeCloseTo(5474.9, -1);
    expect(atmosphere(400e3).rho).toBeGreaterThan(1e-12);
    expect(atmosphere(400e3).rho).toBeLessThan(1e-11);
  });

  it('地影：日下点一侧全日照，背日侧本影', () => {
    const sun = sunPosition(2461000.5);
    const u = sun.map((x) => x / norm(sun)) as [number, number, number];
    expect(illumination(u.map((x) => x * 7e6) as any, sun)).toBe(1);
    expect(illumination(u.map((x) => -x * 7e6) as any, sun)).toBe(0);
  });
});

describe('轨道力学', () => {
  it('根数 ⇄ 状态向量往返', () => {
    const { r, v } = elementsToRv(7000e3, 0.01, 51.6 * DEG, 30 * DEG, 40 * DEG, 50 * DEG);
    const el = rvToElements(r, v);
    expect(el.a).toBeCloseTo(7000e3, 0);
    expect(el.e).toBeCloseTo(0.01, 8);
    expect(el.i * RAD).toBeCloseTo(51.6, 8);
    expect(el.raan * RAD).toBeCloseTo(30, 6);
    expect(el.argp * RAD).toBeCloseTo(40, 6);
    expect(el.nu * RAD).toBeCloseTo(50, 6);
  });

  it('J2 升交点进动与解析解一致（1 天）', () => {
    const a = R_EARTH + 500e3, inc = 60 * DEG;
    let { r, v } = elementsToRv(a, 0.001, inc, 0, 0, 0);
    const el0 = rvToElements(r, v);
    const dt = 5;
    const N = 86400 / dt;
    for (let k = 0; k < N; k++) {
      const f = (rr: number[], vv: number[]) => [vv, gravityAccel(rr as any, { j2: true, j3j4: false })];
      const [k1r, k1v] = f(r, v);
      const r2 = r.map((x, i) => x + (k1r[i] * dt) / 2), v2 = v.map((x, i) => x + (k1v[i] * dt) / 2);
      const [k2r, k2v] = f(r2, v2);
      const r3 = r.map((x, i) => x + (k2r[i] * dt) / 2), v3 = v.map((x, i) => x + (k2v[i] * dt) / 2);
      const [k3r, k3v] = f(r3, v3);
      const r4 = r.map((x, i) => x + k3r[i] * dt), v4 = v.map((x, i) => x + k3v[i] * dt);
      const [k4r, k4v] = f(r4, v4);
      r = r.map((x, i) => x + (dt / 6) * (k1r[i] + 2 * k2r[i] + 2 * k3r[i] + k4r[i])) as any;
      v = v.map((x, i) => x + (dt / 6) * (k1v[i] + 2 * k2v[i] + 2 * k3v[i] + k4v[i])) as any;
    }
    const el1 = rvToElements(r, v);
    const rate = j2SecularRates(el0.a, el0.e, el0.i).raanDot;
    let dO = el1.raan - el0.raan;
    if (dO > Math.PI) dO -= 2 * Math.PI;
    expect(Math.abs(dO - rate * 86400) * RAD).toBeLessThan(0.02);
    expect(norm(gravityAccel([R_EARTH, 0, 0]))).toBeCloseTo(MU_EARTH / R_EARTH ** 2, -1);
  });
});

describe('姿态估计', () => {
  it('MEKF 在 60 s 内收敛到角秒级', () => {
    const rng = new Rng(7);
    const arw = 1e-6, brw = 1e-9;
    const gyro = new GyroModel(rng, arw, brw, 1e-5);
    let q = qFromAxisAngle([1, 2, 3], 0.4);
    const w: [number, number, number] = [0.001, -0.002, 0.0015];
    const f = new Mekf(qMul(q, qFromAxisAngle([0, 1, 0], 0.01)), arw, brw, 0.02, 1e-4);
    const dt = 0.1;
    for (let k = 0; k < 600; k++) {
      const wm = gyro.measure(w, dt);
      if (k % 2 === 0) {
        const s = 8 / 206265;
        const qm = qMul(q, [rng.gauss() * s * 0.5, rng.gauss() * s * 0.5, rng.gauss() * s * 0.5, 1]);
        f.update(qm, [s, s, s]);
      }
      f.propagate(wm, dt);
      q = qMul(q, qFromAxisAngle(w, norm(w) * dt));
    }
    expect(qAngle(qMul(qConj(f.q), q)) * RAD * 3600).toBeLessThan(15);
  });
});

describe('全任务联动', () => {
  it('RU-2 文昌 → LEO 400：闭环制导入轨精度', () => {
    const cfg = defaultMissionConfig();
    cfg.kickDeg = 4.2;
    const sim = new MissionSim(cfg);
    sim.command({ cmd: 'launch' });
    while (!sim.sat && sim.phase !== 'FAILED' && sim.t < 1200) sim.advance(1);
    expect(sim.result.status).toBe('success');
    const el = rvToElements(sim.sat!.r, sim.sat!.v);
    expect(Math.abs(el.hp / 1000 - 400)).toBeLessThan(8); // 含分离后 J2 短周期项
    expect(Math.abs(el.i * RAD - cfg.target.inc)).toBeLessThan(0.05);
    // 星箭分离后自主序列：速率阻尼 → 对日 → 对地
    while (sim.t < 1600) sim.advance(1);
    expect(sim.sat!.settings.mode).toBe('NADIR');
    expect(sim.sat!.attErrAngle * RAD).toBeLessThan(0.1);
  }, 60000);

  it('SSO 两次点火入轨规划可行', () => {
    const cfg = defaultMissionConfig();
    const t = TARGET_PRESETS.find((x) => x.id === 'sso600')!;
    cfg.target = { name: t.name, perigeeAlt: t.perigeeAlt, apogeeAlt: t.apogeeAlt, inc: t.inc };
    cfg.siteId = 'jiuquan';
    const plan = MissionSim.planAscent(cfg);
    expect(plan.success).toBe(true);
  }, 60000);
});
