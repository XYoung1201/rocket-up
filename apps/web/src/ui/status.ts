import type { Telemetry, SimEvent } from '@rocket-up/core';
import { fmtMet } from './dom';

export interface Milestone {
  label: string;
  time: number;
  current: boolean;
  completed: boolean;
}

export function countdownSteps(duration: number, solid: boolean, started: boolean, t: number): Milestone[] {
  const start = -duration;
  const steps: [number, string][] = [[start, start === -10 ? '勤务臂撤离' : start === -5 ? '喷水降噪' : '启动倒计时']];
  if (start < -10) steps.push([-10, '勤务臂撤离']);
  if (start < -5) steps.push([-5, '喷水降噪']);
  if (!solid && start < -3) steps.push([-3, '主发动机点火']);
  steps.push([0, solid ? '点火起飞' : '起飞离台']);
  return steps.map(([time, label], i) => {
    const next = steps[i + 1]?.[0] ?? Infinity;
    return { time, label, current: started && time <= t && t < next, completed: started && next <= t };
  });
}

const labels: Record<string, string> = {
  liftoff: '起飞离台',
  pitch: '程序转弯',
  gt: '进入重力转弯',
  mach1: '突破音速',
  maxq: '通过最大动压',
  beco: '助推器关机',
  bsep: '助推器分离',
  fairing: '整流罩分离',
  clg: '闭环制导接入',
  term: '进入末段制导',
  seco: '末级关机',
  orbit: '轨道注入',
  sep: '星箭分离',
  lis: '星敏感器就绪',
  detumbled: '速率阻尼完成',
  deploy: '太阳翼展开',
  deployed: '太阳翼锁定',
  sunacq: '对日捕获',
};
export function flightSteps(events: SimEvent[], satellite: boolean): Milestone[] {
  const found: Milestone[] = [];
  for (let i = events.length - 1; i >= 0 && found.length < (satellite ? 3 : 5); i--) {
    const e = events[i];
    const name =
      labels[e.key] ??
      (/^meco\d+$/.test(e.key)
        ? '主发动机关机'
        : /^sep\d+$/.test(e.key)
          ? '级间分离'
          : /^ign\d+$/.test(e.key)
            ? '上面级点火'
            : '');
    if (!name) continue;
    const peak = e.key === 'maxq' ? e.text.match(/T\+([\d.]+)/) : null;
    found.unshift({ time: peak ? Number(peak[1]) : e.t, label: name, current: found.length === 0, completed: found.length > 0 });
  }
  return found;
}

export function milestoneTime(time: number) {
  if (time <= 0) return time === 0 ? 'T+00 s' : 'T−' + String(Math.round(-time)).padStart(2, '0') + ' s';
  return fmtMet(time).split('.')[0];
}

export type Reading = [label: string, value: string, unit: string];
const fmt = (x: number, d = 1) => (!Number.isFinite(x) ? '—' : (Math.abs(x) < 0.5 * 10 ** -d ? 0 : x).toFixed(d));

export function readings(tm: Telemetry, siteAltitude: number): Reading[] {
  if (tm.sat) {
    const s = tm.sat;
    return [
      ['轨道高度', fmt(s.alt / 1000), 'km'],
      ['轨道速度', fmt(s.speed / 1000, 3), 'km/s'],
      ['指向误差', fmt(s.attErrAngle, 2), '°'],
      ['电池电量', fmt(s.power.soc * 100), '%'],
    ];
  }
  const r = tm.rocket;
  if (!r)
    return [
      ['离台高度', '—', 'm'],
      ['相对速度', '—', 'm/s'],
      ['总推力', '—', 'kN'],
      ['动压', '—', 'kPa'],
    ];
  const height = Math.max(0, r.alt - siteAltitude - 0.5);
  return [
    height < 1000 ? ['离台高度', fmt(height), 'm'] : ['海拔高度', fmt(r.alt / 1000, 2), 'km'],
    ['相对速度', fmt(r.vRel), 'm/s'],
    ['总推力', fmt(r.thrust / 1000, 0), 'kN'],
    ['动压', fmt(r.dynQ / 1000, 2), 'kPa'],
  ];
}

export const speeds = [0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000] as const;
export function speedLimit(tm: Telemetry) {
  if (tm.phase === 'PRELAUNCH' || tm.phase === 'COUNTDOWN') return 20;
  if (tm.phase === 'ASCENT' || tm.rocket?.engineOn || tm.sat?.burning) return 50;
  return 10000;
}

export function phaseName(tm: Telemetry, solid: boolean) {
  if (tm.phase === 'FAILED') return '任务失败';
  if (tm.phase === 'PRELAUNCH') return '发射就绪';
  if (tm.phase === 'COUNTDOWN') {
    if (tm.t >= -3 && !solid) return '主发动机点火';
    if (tm.t >= -5) return '喷水降噪';
    if (tm.t >= -10) return '勤务臂撤离';
    return '发射倒计时';
  }
  if (tm.sat) return tm.sat.burning ? '轨道机动' : tm.result.status === 'partial' ? '非标称入轨' : '在轨运行';
  if (tm.result.status === 'success') return '入轨成功';
  if (tm.result.status === 'partial') return '非标称入轨';
  if (tm.phase === 'COAST') return '轨道滑行';
  return tm.t < 6 ? '起飞离台' : '上升飞行';
}
