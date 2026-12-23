import { describe, expect, it } from 'vitest';
import { MissionSim, defaultMissionConfig, DEG, cmgMomentum, cmgJacobian, cmgSteer } from '../src';

function orbitSim() {
  const s = new MissionSim(defaultMissionConfig());
  s.command({ cmd: 'inject', hp: 600, ha: 600, inc: 97.8 });
  s.advance(400, 1e6);
  return s;
}

describe('姿控扩展：CMG、自旋稳定、随机扰动', () => {
  it('CMG 雅可比与角动量一致（数值差分）', () => {
    const d = [0.3, -0.7, 1.1, 0.2];
    const A = cmgJacobian(d, 10);
    for (let i = 0; i < 4; i++) {
      const dp = [...d];
      dp[i] += 1e-6;
      const h0 = cmgMomentum(d, 10), h1 = cmgMomentum(dp, 10);
      for (let k = 0; k < 3; k++) expect((h1[k] - h0[k]) / 1e-6).toBeCloseTo(A[i][k], 3);
    }
    const r = cmgSteer([0.5, 0.5, -0.5, 0.1], 10, [0.5, -0.2, 0.3], 1, 0);
    expect(r.tau[0]).toBeCloseTo(0.5, 2);
    expect(r.tau[1]).toBeCloseTo(-0.2, 2);
    expect(r.tau[2]).toBeCloseTo(0.3, 2);
  });
  it('CMG 机动明显快于飞轮：40° 滚动偏置 60 s 内稳定', () => {
    const s = orbitSim();
    s.command({ cmd: 'adcs', settings: { actuator: 'CMG', mode: 'NADIR', offset: [0, 0, 0] } });
    s.advance(200, 1e6);
    s.command({ cmd: 'adcs', settings: { offset: [40 * DEG, 0, 0] } });
    s.advance(60, 1e6);
    const tm = s.telemetry();
    expect(tm.sat!.attErrAngle).toBeLessThan(0.5);
    expect(tm.sat!.cmg).not.toBeNull();
    expect(tm.sat!.cmg!.sing).toBeGreaterThan(0.1);
  });
  it('自旋稳定：起旋到约 5 rpm，章动角收敛并抵抗随机扰动', () => {
    const s = orbitSim();
    s.command({ cmd: 'adcs', settings: { mode: 'SPIN', spin: { rate: (5 * 2 * Math.PI) / 60, nutDamp: true } } });
    s.advance(600, 1e6);
    let tm = s.telemetry();
    expect(tm.sat!.spinRpm).toBeGreaterThan(4.6);
    expect(tm.sat!.nutation).toBeLessThan(1);
    expect(tm.sat!.attErrAngle).toBeLessThan(3);
    s.command({ cmd: 'kick', degPerSec: 2 });
    s.advance(300, 1e6);
    tm = s.telemetry();
    expect(tm.sat!.nutation).toBeLessThan(1);
  });
});
