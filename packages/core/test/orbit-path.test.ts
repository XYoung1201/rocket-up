import { describe, expect, it } from 'vitest';
import { LAUNCHER_PRESETS, MissionSim, SATELLITE_PRESETS, defaultMissionConfig, norm } from '../src';

const craft = () => {
  const cfg = defaultMissionConfig();
  cfg.satellite = structuredClone(SATELLITE_PRESETS[3]);
  cfg.launcher = structuredClone(LAUNCHER_PRESETS.find((l) => l.id === 'ru10')!);
  return new MissionSim(cfg);
};
/** 多次取最小值，排除机器负载的影响 */
const cost = (run: () => unknown) => {
  let best = Infinity;
  for (let i = 0; i < 6; i++) {
    const t = performance.now();
    run();
    best = Math.min(best, performance.now() - t);
  }
  return best;
};

/** 会话每秒调用一次，服务端单线程，耗时直接影响所有在线用户 */
describe('预测轨道耗时', () => {
  it('环绕月球、火星、水星时不外推地心轨道', () => {
    for (const body of ['moon', 'mars', 'mercury'] as const) {
      const sim = craft();
      sim.command({ cmd: 'moon-orbit', alt: 250, body });
      sim.advance(5);
      expect(sim.telemetry().lunar!.phase).toBe('ORBIT');
      expect(sim.orbitPath(240)).toEqual([]);
    }
  });
  it('飞到行星际距离时，外推步数不随距离增长', () => {
    const sim = craft();
    sim.command({ cmd: 'inject', hp: 400, ha: 400, inc: 30, raan: 0 });
    sim.advance(5);
    const S = sim.sat!;
    S.v = [0, 3e4, 0];
    // 与地球影响球边缘的耗时相比，不用绝对毫秒数，机器繁忙时也成立
    S.r = [1e9, 0, 0];
    const near = cost(() => sim.orbitPath(240));
    S.r = [2e11, 0, 0];
    expect(cost(() => sim.orbitPath(240)) / near).toBeLessThan(5);
    const path = sim.orbitPath(240);
    expect(path.length).toBeGreaterThan(1);
    // 5 天匀速外推的位移
    expect(norm([path.at(-1)![0] - 2e11, path.at(-1)![1], path.at(-1)![2]]) / (3e4 * 5 * 86400)).toBeCloseTo(1, 3);
  });
  it('近地轨道与大椭圆轨道仍给出完整的一圈', () => {
    for (const ha of [400, 35786]) {
      const sim = craft();
      sim.command({ cmd: 'inject', hp: 400, ha, inc: 30, raan: 0 });
      sim.advance(5);
      const path = sim.orbitPath(240);
      expect(path.length).toBeGreaterThan(200);
      expect(Math.max(...path.map(norm)) / (6378137 + ha * 1000)).toBeCloseTo(1, 2);
    }
  });
});
