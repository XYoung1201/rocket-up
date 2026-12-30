/**
 * 飞行存档：在轨航天器的状态快照。
 * 存档保存在浏览器本地并可能被改动，恢复前必须经 sanitizeOrbitState 逐项校验。
 */
import { R_EARTH } from '../constants';
import { BODIES, isLandingBody, type LandingBody } from '../env/bodies';
import { clamp, norm, qNormalize, type Quat, type Vec3 } from '../math';
import type { Actuator, AttMode, ControlLaw } from '../attitude/adcs';
import type { LunarPhase } from './types';

export interface LunarSave {
  body: LandingBody;
  phase: Extract<LunarPhase, 'APPROACH' | 'ORBIT' | 'LANDED'>;
  r: Vec3; // 天体中心惯性系
  v: Vec3;
  separated: boolean;
  prop: number;
  stageProp: number;
  legs: number;
  dvUsed: number;
  touchdown: number;
  tDoi: number | null;
  /** 着陆后相对月面固定的位置与姿态 */
  fixed: { r: Vec3; q: Quat } | null;
  landing: { lat: number; lon: number; t: number } | null;
}

export interface OrbitState {
  v: 1;
  t: number;
  r: Vec3;
  vel: Vec3;
  q: Quat;
  w: Vec3;
  h: number[];
  prop: number;
  deploy: number;
  sada: number;
  soc: number;
  age: number; // 星箭分离后的时间 s
  mode: AttMode;
  law: ControlLaw;
  actuator: Actuator;
  auto: boolean;
  target: { lat: number; lon: number; name: string };
  inertialQ: Quat;
  spin: { rate: number; nutDamp: boolean };
  maneuvers: { label: string; tIgn: number; dvRtn: Vec3; duration: number }[];
  thrust: { on: boolean; acc: number; axes: Vec3; stopAlt: number | null; dv: number; used: number; time: number } | null;
  transfer: { stage: 'cruise' | 'done'; tArr: number; miss: number | null; minMoon: number | null; flags: string[] } | null;
  lunar: LunarSave | null;
}

const MODES: AttMode[] = ['OFF', 'DETUMBLE', 'SUN', 'NADIR', 'INERTIAL', 'TARGET', 'THRUST', 'SPIN'];
const TRANSFER_FLAGS = ['tcm1', 'tcm2', 'soi', 'closest'];

/** 校验失败返回 null。数值越界时收回到合理范围，位置与速度不合理时整体拒绝。 */
export function sanitizeOrbitState(raw: unknown): OrbitState | null {
  const o = raw as Record<string, any> | null;
  if (!o || typeof o !== 'object' || o.v !== 1) return null;
  let bad = false;
  const fin = (x: unknown) => typeof x === 'number' && Number.isFinite(x);
  const num = (x: unknown, lo: number, hi: number, d: number) => (fin(x) ? clamp(x as number, lo, hi) : d);
  const opt = (x: unknown, lo: number, hi: number) => (fin(x) ? clamp(x as number, lo, hi) : null);
  const vec = (x: unknown, n: number, lim: number): number[] => {
    if (Array.isArray(x) && x.length === n && x.every((k) => fin(k) && Math.abs(k) <= lim)) return [...x];
    bad = true;
    return Array(n).fill(0);
  };
  const quat = (x: unknown): Quat => {
    const q = vec(x, 4, 2) as Quat;
    if (Math.hypot(...q) < 0.5) {
      bad = true;
      return [0, 0, 0, 1];
    }
    return qNormalize(q);
  };
  const text = (x: unknown, d: string) => (typeof x === 'string' ? x.slice(0, 60) : d);
  const pick = <T extends string>(x: unknown, all: readonly T[], d: T) => (all.includes(x as T) ? (x as T) : d);

  const r = vec(o.r, 3, 5e12) as Vec3;
  const vel = vec(o.vel, 3, 2e5) as Vec3;
  const w = vec(o.w, 3, 3) as Vec3;
  const q = quat(o.q);
  if (!fin(o.t) || o.t < 0 || o.t > 3e8 || norm(r) < R_EARTH + 100e3) return null;

  let lunar: LunarSave | null = null;
  if (o.lunar && typeof o.lunar === 'object') {
    const l = o.lunar;
    // 早期存档没有 body 字段，都在月球附近。
    const body = l.body === undefined ? 'moon' : l.body;
    if (!isLandingBody(body)) return null;
    const R = BODIES[body].radius;
    const lr = vec(l.r, 3, 1e8) as Vec3;
    const phase = pick(l.phase, ['APPROACH', 'ORBIT', 'LANDED'] as const, 'ORBIT');
    const fixed = l.fixed && typeof l.fixed === 'object' ? { r: vec(l.fixed.r, 3, 4e6) as Vec3, q: quat(l.fixed.q) } : null;
    if (norm(lr) < R - 10 || (phase === 'LANDED') !== !!fixed || (fixed && Math.abs(norm(fixed.r) - R) > 50)) return null;
    lunar = {
      body, phase, r: lr, v: vec(l.v, 3, 2e4) as Vec3, separated: l.separated === true || phase === 'LANDED',
      prop: num(l.prop, 0, 1e5, 0), stageProp: num(l.stageProp, 0, 1e5, 0), legs: num(l.legs, 0, 1, 0), dvUsed: num(l.dvUsed, 0, 2e4, 0), touchdown: num(l.touchdown, 0, 1e3, 0),
      tDoi: phase === 'ORBIT' ? opt(l.tDoi, o.t, o.t + 1e5) : null, fixed,
      landing: l.landing && typeof l.landing === 'object' ? { lat: num(l.landing.lat, -90, 90, 0), lon: num(l.landing.lon, -180, 180, 0), t: num(l.landing.t, 0, 3e8, 0) } : null,
    };
  }
  const c = o.thrust, x = o.transfer, g = o.target ?? {}, s = o.spin ?? {};
  const out: OrbitState = {
    v: 1, t: o.t, r, vel, q, w,
    h: Array.isArray(o.h) ? o.h.slice(0, 8).map((k: unknown) => num(k, -1e5, 1e5, 0)) : [],
    prop: num(o.prop, 0, 1e6, 0), deploy: num(o.deploy, 0, 1, 1), sada: num(o.sada, -10, 10, 0), soc: num(o.soc, 0, 1, 0.9), age: num(o.age, 0, 3e8, 0),
    mode: pick(o.mode, MODES, 'NADIR'), law: pick(o.law, ['PD', 'PID', 'SMC'] as const, 'PD'), actuator: pick(o.actuator, ['RW', 'CMG'] as const, 'RW'), auto: o.auto === true,
    target: { lat: num(g.lat, -Math.PI / 2, Math.PI / 2, 0.696), lon: num(g.lon, -Math.PI, Math.PI, 2.032), name: text(g.name, '北京') },
    inertialQ: quat(o.inertialQ),
    spin: { rate: num(s.rate, 0, 3, 0.5), nutDamp: s.nutDamp !== false },
    maneuvers: Array.isArray(o.maneuvers)
      ? o.maneuvers.slice(0, 12).filter((m: any) => m && fin(m.tIgn) && m.tIgn > o.t && m.tIgn < o.t + 1e8).map((m: any) => ({ label: text(m.label, '机动'), tIgn: m.tIgn, dvRtn: vec(m.dvRtn, 3, 2e4) as Vec3, duration: num(m.duration, 0, 1e6, 0) }))
      : [],
    thrust: c && typeof c === 'object'
      ? { on: c.on === true, acc: num(c.acc, 1e-5, 0.05, 1e-3), axes: vec(c.axes, 3, 1) as Vec3, stopAlt: opt(c.stopAlt, 150, 400000), dv: num(c.dv, 0, 1e6, 0), used: num(c.used, 0, 1e6, 0), time: num(c.time, 0, 3e8, 0) }
      : null,
    transfer: x && typeof x === 'object'
      ? { stage: x.stage === 'done' ? 'done' : 'cruise', tArr: num(x.tArr, 0, 3e9, 0), miss: opt(x.miss, 0, 1e9), minMoon: opt(x.minMoon, 0, 1e9), flags: Array.isArray(x.flags) ? TRANSFER_FLAGS.filter((k) => x.flags.includes(k)) : [] }
      : null,
    lunar,
  };
  if (out.thrust && norm(out.thrust.axes) < 1e-3) return null;
  return bad ? null : out;
}
