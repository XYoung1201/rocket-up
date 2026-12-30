import { describe, expect, it } from 'vitest';
import { MissionSim, SATELLITE_PRESETS, defaultMissionConfig, type Telemetry } from '@rocket-up/core';
import { Leap, shipPhase, shipReadings, shipStrip } from '../src/ui/ship';
import { flightSteps, phaseName, readings, speedLimit } from '../src/ui/status';

function craft(index: number) {
  const cfg = defaultMissionConfig();
  cfg.satellite = structuredClone(SATELLITE_PRESETS[index]);
  return new MissionSim(cfg);
}
function run(sim: MissionSim, until: (t: Telemetry) => boolean, limit: number, step = 1) {
  for (let t = 0; t < limit; t += step) {
    sim.advance(step);
    const tm = sim.telemetry();
    if (until(tm)) return tm;
  }
  throw new Error('未到达预期阶段');
}

describe('梦舟与揽月的界面读数', () => {
  it('环月、下降与着陆各阶段的名称、读数和快进上限一致', { timeout: 30000 }, () => {
    const sim = craft(3);
    sim.command({ cmd: 'moon-orbit', alt: 100 });
    let tm = sim.telemetry();
    expect(phaseName(tm, false)).toBe('环月飞行');
    expect(readings(tm, 0).map((r) => r[0])).toEqual(['月面高度', '垂直速度', '水平速度', '推进舱推进剂']);
    expect(Leap.can(tm)).toBe(false);
    sim.command({ cmd: 'lander', action: 'land' });
    tm = sim.telemetry();
    expect(Leap.can(tm)).toBe(true);
    expect(shipStrip(tm)!.some(([k]) => k === '点火倒计时')).toBe(true);
    tm = run(sim, (t) => t.lunar!.phase === 'DESCENT' && t.lunar!.alt < 300, 12000);
    expect(speedLimit(tm)).toBe(10);
    expect(shipReadings(tm)![0][2]).toBe('m');
    tm = run(sim, (t) => t.lunar!.phase === 'LANDED', 600);
    expect(shipPhase(tm)).toBe('月面工作');
    expect(Leap.can(tm)).toBe(false);
    expect(flightSteps(sim.newEventsSince(0), true).at(-1)!.label).toBe('登月舱着陆');
  });
  it('在火星着陆后不再称登月舱', { timeout: 30000 }, () => {
    const sim = craft(3);
    sim.command({ cmd: 'moon-orbit', alt: 250, body: 'mars' });
    sim.command({ cmd: 'lander', action: 'land' });
    run(sim, (t) => t.lunar!.phase === 'LANDED', 3 * 86400);
    const events = sim.newEventsSince(0);
    expect(flightSteps(events, true).at(-1)!.label).toBe('着陆舱着陆');
    expect(events.filter((e) => e.text.includes('登月') || e.text.includes('月面')).map((e) => e.text)).toEqual([]);
  });
  it('返回舱分离后底部读数换成再入数据', () => {
    const sim = craft(2);
    sim.command({ cmd: 'inject', hp: 340, ha: 340, inc: 41.6, raan: 250 });
    expect(shipPhase(sim.telemetry())).toBeNull();
    sim.command({ cmd: 'capsule', action: 'separate' });
    const tm = sim.telemetry();
    expect(shipPhase(tm)).toBe('返回舱滑行');
    expect(readings(tm, 0).map((r) => r[0])).toEqual(['离地高度', '相对速度', '过载', '驻点热流']);
    expect(speedLimit(tm)).toBe(50);
  });
});
