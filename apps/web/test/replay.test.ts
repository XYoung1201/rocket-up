import { describe, expect, it } from 'vitest';
import type { MissionConfig, SimEvent, Telemetry } from '@rocket-up/core';
import { MAX_FRAMES, Player, Recorder } from '../src/replay';
import { buildReport, verdict } from '../src/ui/report';

const coast = { burning: false, reentry: false, deploy: 1 };
const tm = (t: number, sat = false) => ({ t, phase: sat ? 'ORBIT' : 'ASCENT', sat: sat ? coast : undefined }) as unknown as Telemetry;

describe('飞行记录', () => {
  it('发射前不记录，过密的帧被跳过', () => {
    const r = new Recorder();
    r.push({ t: -30, phase: 'PRELAUNCH' } as Telemetry);
    r.push({ t: -20, phase: 'COUNTDOWN' } as Telemetry);
    for (let i = 0; i < 100; i++) r.push(tm(100 + i * 0.05));
    expect(r.frames.length).toBeLessThanOrEqual(26);
    expect(r.frames[0].t).toBe(100);
  });
  it('帧数有上限，抽稀先动滑行段，首尾保留', () => {
    const r = new Recorder();
    for (let i = 0; i < 1000; i++) r.push(tm(i));
    for (let i = 1000; i < 9000; i++) r.push(tm(i, true));
    expect(r.frames.length).toBeLessThanOrEqual(MAX_FRAMES);
    expect(r.frames[0].t).toBe(0);
    expect(r.frames.at(-1)!.t).toBe(8999);
    expect(r.frames.every((f, i, a) => !i || f.t > a[i - 1].t)).toBe(true);
  });
  it('时间倒退说明换了一次飞行，重新记录', () => {
    const r = new Recorder();
    r.push(tm(50));
    r.push(tm(3));
    expect(r.frames.map((f) => f.t)).toEqual([3]);
  });
});

describe('回放', () => {
  const frames = [0, 1, 2, 3, 500, 501].map((t) => tm(t));
  it('按倍率推进，到末尾停下', () => {
    const p = new Player(frames.slice(0, 4));
    p.rate = 2;
    p.advance(0.75);
    expect(p.t).toBeCloseTo(1.5);
    const s = p.sample();
    expect([s.a.t, s.b.t, s.f]).toEqual([1, 2, 0.5]);
    p.advance(10);
    expect(p.t).toBe(3);
    expect(p.playing).toBe(false);
  });
  it('没有记录的空档直接跳过，进度条上也被压缩', () => {
    const p = new Player(frames);
    p.seek(3);
    p.advance(0.1);
    expect(p.t).toBe(500);
    expect(p.place(500) - p.place(3)).toBeCloseTo(2 / 6);
    for (const t of [0, 1.5, 2.9, 500.5]) expect(p.timeAt(p.place(t))).toBeCloseTo(t, 6);
  });
  it('拖动超出范围时夹在首尾', () => {
    const p = new Player(frames);
    p.seek(-9);
    expect(p.t).toBe(0);
    p.seek(1e9);
    expect(p.t).toBe(501);
  });
});

describe('任务报告', () => {
  const MU = 3.986004418e14,
    r = 6378137 + 400e3;
  const v = Math.sqrt(MU / r);
  const inc = (41.5 * Math.PI) / 180;
  const state = { r: [r, 0, 0], v: [0, v * Math.cos(inc), v * Math.sin(inc)], prop: [0, 9000], propCap: [1, 1] };
  const cfg = { launcher: { name: 'RU-2' }, satellite: { name: 'SAT' }, target: { name: 'LEO', perigeeAlt: 400, apogeeAlt: 400, inc: 41.5 } } as unknown as MissionConfig;
  const at = { t: 433, phase: 'ORBIT', rocket: state, maneuvers: [], result: { status: 'success', text: '' } } as unknown as Telemetry;
  const events = [{ id: 1, t: 433, key: 'orbit', text: '' }] as unknown as SimEvent[];
  const base = { tm: at, cfg, events, hist: [], frames: [at] };
  it('入轨偏差由入轨时刻的状态算出', () => {
    const rep = buildReport(base);
    expect(rep.title).toBe('精确入轨');
    expect(rep.orbit).toHaveLength(3);
    expect(rep.orbit.every((o) => o.ok)).toBe(true);
    expect(rep.orbit[2].actual).toBe('41.50°');
  });
  it('偏差过大时如实标出', () => {
    const rep = buildReport({ ...base, cfg: { ...cfg, target: { ...cfg.target, perigeeAlt: 500, apogeeAlt: 500 } } });
    expect(rep.tone).toBe('warn');
    expect(rep.orbit[0].ok).toBe(false);
    expect(rep.orbit[0].delta.startsWith('−')).toBe(true);
  });
  it('跳过发射的任务不给入轨精度，失败优先于其他结论', () => {
    expect(buildReport({ ...base, events: [...events, { id: 2, t: 434, key: 'inject', text: '' } as unknown as SimEvent] }).orbit).toHaveLength(0);
    const bad = { ...at, phase: 'FAILED', result: { status: 'failure', text: '解体' } } as Telemetry;
    expect(buildReport({ ...base, tm: bad }).title).toBe('任务失败');
    expect(verdict(bad)).toBe('failed');
  });
});
