import type { RecoverySnap, Telemetry, SimEvent } from '@rocket-up/core';
import { fmtMet } from './dom';
import { shipEvent, shipPhase, shipReadings } from './ship';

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
const coreLabels: Record<string, string> = {
  recsep: '芯一级分离',
  'rec-grid': '栅格舵展开',
  'rec-bbign': '返场点火',
  'rec-bbcut': '返场关机',
  'rec-entryign': '再入点火',
  'rec-entrycut': '再入关机',
  'rec-landign': '着陆点火',
  'rec-legs': '支腿展开',
  'rec-land': '平稳着陆',
  'rec-fail': '回收失败',
};
const NAMES: Record<string, string> = { ...labels, ...coreLabels, ignite: '主发动机点火', burn2: '二次点火', seco2: '二次关机', parking: '进入停泊轨道', tcm: '中途修正', lunar: '抵达月球', escape: '飞离地球', ign: '轨道机动点火', cut: '轨道机动完成', reentry: '进入稠密大气' };
/** 事件对应的动作名称，不属于关键动作时为空 */
export function eventName(e: SimEvent): string {
  return NAMES[e.key] ?? shipEvent(e) ?? (/^meco\d+$/.test(e.key) ? '主发动机关机' : /^sep\d+$/.test(e.key) ? '级间分离' : /^ign\d+$/.test(e.key) ? '上面级点火' : '');
}
/** core 为 true 时只列芯一级的回收动作，与芯一级、着陆场机位配套。 */
export function flightSteps(events: SimEvent[], satellite: boolean, core = false): Milestone[] {
  const found: Milestone[] = [];
  for (let i = events.length - 1; i >= 0 && found.length < (satellite && !core ? 3 : 5); i--) {
    const e = events[i];
    if (!core && e.key === 'restore') {
      found.unshift({ time: e.t, label: '从存档继续', current: found.length === 0, completed: found.length > 0 });
      continue;
    }
    const name = core
      ? coreLabels[e.key]
      : (labels[e.key] ??
        shipEvent(e) ??
      (/^meco\d+$/.test(e.key)
        ? '主发动机关机'
        : /^sep\d+$/.test(e.key)
          ? '级间分离'
          : /^ign\d+$/.test(e.key)
            ? '上面级点火'
            : ''));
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

export const recoveryPhase = (r: RecoverySnap) =>
  ({
    STANDBY: '待分离',
    SEP: '分离调姿',
    BOOSTBACK: r.engineOn ? '返场点火' : '滑行返回',
    COAST: '惯性滑行',
    ENTRY: r.engineOn ? '再入点火' : '气动减速',
    LANDING: '着陆点火',
    LANDED: '已着陆',
    FAILED: '回收失败',
  })[r.phase as string] ?? r.phase;

/** 芯一级与着陆场机位下，底部读数换成芯一级自身的数据。 */
export function coreReadings(r: RecoverySnap): Reading[] {
  const d = r.distanceToSite;
  const height = Math.max(0, r.alt - r.site.alt);
  return [
    r.landed ? ['芯一级高度', '0', 'm'] : height < 1000 ? ['芯一级高度', fmt(height, 0), 'm'] : ['芯一级高度', fmt(r.alt / 1000, 2), 'km'],
    ['芯一级速度', fmt(r.speed, 1), 'm/s'],
    d < 1000 ? ['距着陆点', fmt(d, 0), 'm'] : ['距着陆点', fmt(d / 1000, 1), 'km'],
    ['剩余推进剂', fmt(r.prop / 1000, 2), 't'],
  ];
}

export function readings(tm: Telemetry, siteAltitude: number, core = false): Reading[] {
  if (core && tm.recovery?.active) return coreReadings(tm.recovery);
  const ship = shipReadings(tm);
  if (ship) return ship;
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
  const C = tm.capsule,
    L = tm.lunar;
  if (C) return C.sinceLanding ? 1000 : C.phase === 'COAST' || C.alt > 90e3 ? 50 : 20;
  if (L && L.phase !== 'ORBIT' && L.phase !== 'APPROACH') return L.phase === 'LANDED' ? 1000 : L.phase === 'COAST' ? 200 : L.alt < 400 ? 10 : 50;
  if (tm.phase === 'ASCENT' || tm.rocket?.engineOn || tm.sat?.burning || (tm.recovery?.active && !tm.recovery.settled)) return 50;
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
  const ship = shipPhase(tm);
  if (ship) return ship;
  if (tm.sat) return tm.sat.burning ? '轨道机动' : tm.result.status === 'partial' ? '非标称入轨' : '在轨运行';
  if (tm.result.status === 'success') return '入轨成功';
  if (tm.result.status === 'partial') return '非标称入轨';
  if (tm.phase === 'COAST') return '轨道滑行';
  return tm.t < 6 ? '起飞离台' : '上升飞行';
}
