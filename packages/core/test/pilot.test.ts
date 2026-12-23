import { describe, expect, it } from 'vitest';
import { MissionSim, Session, defaultMissionConfig, MISSION_PRESETS, TARGET_PRESETS, LAUNCH_SITES } from '../src';

describe('直接入轨与手动驾驶', () => {
  it('发射前直接注入指定轨道并完成星箭分离', () => {
    const s = new MissionSim(defaultMissionConfig());
    s.command({ cmd: 'inject', hp: 500, ha: 800, inc: 51.6, raan: 30 });
    s.advance(60, 1e6);
    const tm = s.telemetry();
    expect(tm.phase).toBe('ORBIT');
    expect(tm.sat!.el.hp / 1e3).toBeCloseTo(500, -1);
    expect(tm.sat!.el.ha / 1e3).toBeCloseTo(800, -1);
    expect(tm.sat!.el.i).toBeCloseTo(51.6, 1);
  });

  it('上升段 W 压低推力方向，S 抬高', () => {
    const pitchAfter = (input: number) => {
      const s = new MissionSim(defaultMissionConfig());
      s.command({ cmd: 'launch' });
      s.advance(120, 1e6);
      s.command({ cmd: 'pilot', on: true, input: [input, 0, 0] });
      s.advance(8, 1e6);
      return s.telemetry().rocket!.pitch;
    };
    const hold = pitchAfter(0);
    expect(pitchAfter(1)).toBeLessThan(hold - 10);
    expect(pitchAfter(-1)).toBeGreaterThan(hold + 10);
  });

  it('在轨杆量沿对应本体轴产生角速度', () => {
    const s = new MissionSim(defaultMissionConfig());
    s.command({ cmd: 'inject', hp: 500, ha: 500, inc: 51.6 });
    s.advance(600, 1e6);
    s.command({ cmd: 'pilot', on: true });
    s.advance(30, 1e6);
    s.command({ cmd: 'pilot', input: [0, 0, 1] });
    s.advance(10, 1e6);
    const w = s.telemetry().sat!.w;
    expect(Math.abs(w[0])).toBeGreaterThan(5 * Math.max(Math.abs(w[1]), Math.abs(w[2])));
  });
});

describe('会话配置', () => {
  it('典型任务引用的预设都存在', () => {
    for (const m of MISSION_PRESETS) {
      expect(TARGET_PRESETS.some((t) => t.id === m.targetId)).toBe(true);
      expect(LAUNCH_SITES.some((t) => t.id === m.siteId)).toBe(true);
    }
  });

  it('外部配置的数值被限制在合理范围', () => {
    const out: unknown[] = [];
    const s = new Session((m) => out.push(m), () => new Promise(() => {}), {
      target: { name: 'x', perigeeAlt: -5, apogeeAlt: 1e9, inc: 400 },
      countdown: 9999,
      seed: Number.NaN,
    });
    s.dispose();
    expect(s.cfg.target.perigeeAlt).toBe(120);
    expect(s.cfg.target.apogeeAlt).toBe(500000);
    expect(s.cfg.target.inc).toBe(180);
    expect(s.cfg.countdown).toBe(120);
    expect(Number.isFinite(s.cfg.seed)).toBe(true);
  });
});
