import { describe, expect, it } from 'vitest';
import { MissionSim, defaultMissionConfig, LAUNCHER_PRESETS, type SimEvent } from '@rocket-up/core';
import { fmtMet } from '../src/ui/dom';
import { countdownSteps, flightSteps, milestoneTime, phaseName, readings, speedLimit } from '../src/ui/status';

describe('任务时钟与发射控制', () => {
  it('倒计时不提前归零，跨分与跨小时始终进位', () => {
    expect(fmtMet(-0.005)).toBe('T-00:00.1');
    expect(fmtMet(-10 - 1e-12)).toBe('T-00:10.0');
    expect(fmtMet(0)).toBe('T+00:00.0');
    expect(fmtMet(59.999)).toBe('T+00:59.9');
    expect(fmtMet(3600)).toBe('T+01:00:00.0');
    expect(milestoneTime(-5)).toBe('T−05 s');
    expect(milestoneTime(67)).toBe('T+01:07');
  });
  it('不同倒计时长度和推进方式只有一个当前步骤', () => {
    for (const duration of [5, 10, 30, 120])
      for (const solid of [true, false]) {
        expect(countdownSteps(duration, solid, false, -duration).filter((x) => x.current)).toHaveLength(0);
        for (const t of [-duration, -5, -3, -0.001, 0, 1.78]) {
          const steps = countdownSteps(duration, solid, true, t);
          expect(steps.filter((x) => x.current)).toHaveLength(1);
          expect(new Set(steps.map((s) => s.time)).size).toBe(steps.length);
          expect(steps.some((x) => x.time === -3)).toBe(!solid);
          expect(steps[0].time).toBe(-duration);
        }
      }
  });
  it('面板和真实仿真在点火时刻、推力单位与离台高度上保持一致', () => {
    for (const i of [0, 1, 2]) {
      const sim = new MissionSim({ ...defaultMissionConfig(), launcher: LAUNCHER_PRESETS[i], kickDeg: 4.2 });
      expect(readings(sim.telemetry(), sim.site.alt)[0]).toEqual(['离台高度', '0.0', 'm']);
      expect(speedLimit(sim.telemetry())).toBe(20);
      sim.command({ cmd: 'launch' });
      sim.advance(-sim.t - 2);
      expect(phaseName(sim.telemetry(), i === 2)).toBe(i === 2 ? '喷水降噪' : '主发动机点火');
      sim.advance(2.7);
      const tm = sim.telemetry();
      expect(speedLimit(tm)).toBe(50);
      expect(readings(tm, sim.site.alt)[2]).toEqual(['总推力', (tm.rocket!.thrust / 1000).toFixed(0), 'kN']);
      expect(Number(readings(tm, sim.site.alt)[0][1])).toBeGreaterThan(0);
    }
  });
  it('只显示飞行里程碑，能回溯实际最大动压时刻', () => {
    const list = ['liftoff', 'pitch', 'maxq', 'inc', 'bsep', 'meco0', 'sep0'].map((key, i): SimEvent => ({
      key,
      level: 'info',
      domain: 'launch',
      t: i * 30,
      id: i,
      text: key === 'maxq' ? 'T+48.4 s 最大动压' : '',
    }));
    const steps = flightSteps(list, false);
    expect(steps).toHaveLength(5);
    expect(steps.at(-1)?.current).toBe(true);
    expect(steps.find((s) => s.label === '通过最大动压')?.time).toBe(48.4);
    expect(flightSteps(list, true)).toHaveLength(3);
  });
});
