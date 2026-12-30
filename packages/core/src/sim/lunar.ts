/**
 * 登月与行星着陆飞行：近月制动、环月、降轨、动力下降、软着陆、月面起飞与再次入轨。
 * 平动在天体中心惯性系中积分（中心引力 + 地球或太阳潮汐项 + 火星稀薄大气阻力），地表速度计入天体自转。
 * 制导律：近月制动用速度增益制导；主减速与上升用线性加速度剖面的显式制导；末段按高度剖面控制下降率。
 */
import { G0 } from '../constants';
import { DEG, type Quat, type Vec3, add, addScaled, angleBetween, clamp, cross, dot, norm, qConj, qFromBasis, qIntegrate, qMul, qRotate, scale, sub, unit } from '../math';
import { BODIES, type BodyAxes, type BodyInfo } from '../env/bodies';
import { slew, type CapsuleEvent } from './capsule';
import type { LunarSave } from './archive';
import type { LunarPhase, LunarSnap } from './types';

/** 月面起飞的入轨点高度与目标远月点高度 */
const ASCENT_ALT = 28e3;
const ASCENT_APO = 100e3;
/** 着陆器迎风面积与阻力系数之积 m² */
const DRAG_AREA = 28;
/** 登月舱质心到足垫的高度 m */
export const LANDER_FOOT = 3.1;

export interface LunarVehicle {
  dry: number;
  prop: number;
  stageDry: number;
  stageProp: number;
  stageThrust: number;
  stageIsp: number;
  thrust: number;
  isp: number;
}

export const toMoonFixed = (r: Vec3, b: BodyAxes): Vec3 => [dot(r, b.x), dot(r, b.y), dot(r, b.z)];
export const fromMoonFixed = (r: Vec3, b: BodyAxes): Vec3 => add(add(scale(b.x, r[0]), scale(b.y, r[1])), scale(b.z, r[2]));

export class LunarFlight {
  phase: LunarPhase = 'APPROACH';
  /** 月心惯性状态 */
  r: Vec3;
  v: Vec3;
  q: Quat;
  w: Vec3 = [0, 0, 0];
  separated = false;
  throttle = 0;
  legs = 0;
  accel = 0;
  dvUsed = 0;
  touchdown = 0;
  landing: { lat: number; lon: number; t: number } | null = null;
  stage: { r: Vec3; v: Vec3; q: Quat; w: Vec3; alive: boolean } | null = null;
  message = '';
  private spinAxis: Vec3 = [0, 0, 1];
  private fixed: { r: Vec3; q: Quat } | null = null;
  private tDoi = Infinity;
  private capture: { tIgn: number } | null = null;
  private sepHold = 0;
  private flags = new Set<string>();
  private ascentDir: Vec3 = [1, 0, 0];
  private liftT = 0;

  constructor(public t: number, private jdAt: (t: number) => number, state: { r: Vec3; v: Vec3; q: Quat }, public veh: LunarVehicle, private emit: (e: CapsuleEvent) => void = () => {}, readonly body: BodyInfo = BODIES.moon) {
    this.r = [...state.r];
    this.v = [...state.v];
    this.q = [...state.q] as Quat;
    this.spinAxis = this.body.axes(jdAt(t)).z;
  }

  /* ---------------- 派生量 ---------------- */
  get alt() {
    return norm(this.r) - this.body.radius - (this.phase === 'LANDED' || this.legs > 0 ? LANDER_FOOT : 0);
  }
  get mass() {
    const s = this.veh;
    return s.dry + s.prop + (this.separated ? 0 : s.stageDry + s.stageProp);
  }
  /** 相对月面的速度 */
  get vSurf(): Vec3 {
    return sub(this.v, cross(scale(this.spinAxis, this.body.spin), this.r));
  }
  /** 姿态由登月制导直接控制的阶段 */
  get guided() {
    return this.phase !== 'APPROACH' && this.phase !== 'ORBIT' || (this.phase === 'APPROACH' && !!this.capture && this.t > this.capture.tIgn - 240) || (this.phase === 'ORBIT' && this.t > this.tDoi - 240);
  }
  get burning() {
    return this.throttle > 0;
  }
  get orbit() {
    const rn = norm(this.r);
    const e = dot(this.v, this.v) / 2 - this.body.mu / rn;
    const a = -this.body.mu / (2 * e);
    const h = norm(cross(this.r, this.v));
    const ecc = Math.sqrt(Math.max(0, 1 + (2 * e * h * h) / this.body.mu ** 2));
    return { a, e: ecc, hp: a * (1 - ecc) - this.body.radius, ha: ecc < 1 ? a * (1 + ecc) - this.body.radius : -1, period: ecc < 1 ? 2 * Math.PI * Math.sqrt(a ** 3 / this.body.mu) : 0 };
  }

  private say(key: string, level: CapsuleEvent['level'], text: string, once = true) {
    if (once && this.flags.has(key)) return;
    this.flags.add(key);
    this.emit({ key, level, text });
  }

  /** 仅在滑行、环月和着陆后可存档 */
  save(): LunarSave | null {
    if (this.phase !== 'APPROACH' && this.phase !== 'ORBIT' && this.phase !== 'LANDED') return null;
    return {
      body: this.body.id, phase: this.phase, r: this.r, v: this.v, separated: this.separated, prop: this.veh.prop, stageProp: this.veh.stageProp, legs: this.legs, dvUsed: this.dvUsed, touchdown: this.touchdown,
      tDoi: Number.isFinite(this.tDoi) ? this.tDoi : null, fixed: this.fixed, landing: this.landing,
    };
  }

  restore(s: LunarSave, q: Quat) {
    this.phase = s.phase;
    this.r = [...s.r];
    this.v = [...s.v];
    this.q = [...q];
    this.separated = s.separated;
    this.veh.prop = Math.min(this.veh.prop, s.prop);
    this.veh.stageProp = s.separated ? 0 : Math.min(this.veh.stageProp, s.stageProp);
    this.legs = s.legs;
    this.dvUsed = s.dvUsed;
    this.touchdown = s.touchdown;
    this.tDoi = s.tDoi ?? Infinity;
    this.fixed = s.fixed && { r: [...s.fixed.r], q: [...s.fixed.q] };
    this.landing = s.landing && { ...s.landing };
  }

  /* ---------------- 指令 ---------------- */

  /** 环月时启动落月：选太阳高度角合适的着陆区，在其对侧降轨。返回失败原因。 */
  descend(): string | null {
    if (this.phase !== 'ORBIT') return `需要先进入${this.body.orbit}轨道`;
    if (this.tDoi < Infinity) return '着陆程序已经启动';
    const o = this.orbit;
    if (o.e > 0.05 || o.hp < this.body.pdiAlt + 5e3 || o.ha > this.body.maxApo) return `${this.body.orbit}轨道不是近圆低轨，无法自动着陆`;
    const N = unit(cross(this.r, this.v)), X = unit(this.r), Y = cross(N, X);
    const sun = this.body.sun(this.jdAt(this.t));
    // 从降轨点到着陆点约转过 180° 加制动航程角。
    const arc = Math.PI + this.body.arc;
    const n = (2 * Math.PI) / o.period;
    let best = 0, score = -Infinity;
    for (let u = 0; u < 2 * Math.PI; u += 0.01) {
      const wait = u / n;
      if (wait < 260) continue;
      const a = u + arc;
      const p = add(scale(X, Math.cos(a)), scale(Y, Math.sin(a)));
      const el = Math.asin(clamp(dot(p, sun), -1, 1)) / DEG;
      // 晨昏线附近、太阳高度约 18° 的着陆区阴影清楚，能分辨月坑起伏。
      const s = -Math.abs(el - 18) - wait / 4000;
      if (s > score) (score = s), (best = wait);
    }
    this.tDoi = this.t + best;
    this.say('ly-plan', 'major', `着陆程序启动：${(best / 60).toFixed(0)} min 后降轨，${this.body.peri}降至 ${(this.body.pdiAlt / 1000).toFixed(0)} km`, false);
    return null;
  }

  liftoff(): string | null {
    if (this.phase !== 'LANDED') return '登月舱尚未着陆';
    const ideal = this.veh.isp * G0 * Math.log((this.veh.dry + this.veh.prop) / this.veh.dry);
    const need = Math.sqrt(this.body.mu / this.body.radius) * 1.06;
    if (ideal < need) return `剩余推进剂只能提供 ${ideal.toFixed(0)} m/s，返回${this.body.orbit}轨道至少需要 ${need.toFixed(0)} m/s，无法起飞`;
    const up = unit(this.r);
    const east = unit(cross(this.spinAxis, up));
    this.ascentDir = east;
    this.phase = 'ASCENT';
    this.liftT = this.t;
    this.fixed = null;
    this.r = addScaled(this.r, up, 0.02);
    this.v = cross(scale(this.spinAxis, this.body.spin), this.r);
    this.say('ly-lift', 'major', `${this.cabin}主发动机点火，从${this.body.ground}起飞`, false);
    return null;
  }

  abort(): string | null {
    if (this.phase === 'ORBIT' && this.tDoi < Infinity) {
      this.tDoi = Infinity;
      this.say('ly-abort', 'warn', `着陆程序已取消，保持${this.body.orbit}飞行`, false);
      return null;
    }
    if (this.phase !== 'BRAKING' && this.phase !== 'DESCENT' && this.phase !== 'COAST') return '当前阶段不需要中止';
    if (this.body.id !== 'moon' && this.phase !== 'COAST') return `${this.body.name}着陆已经开始减速，剩余推进剂不够返回轨道，只能继续下降`;
    if (!this.separated) this.separate();
    this.ascentDir = unit(sub(this.v, scale(unit(this.r), dot(this.v, unit(this.r)))));
    this.liftT = this.t - 60;
    this.phase = 'ASCENT';
    this.say('ly-abort', 'warn', `中止着陆，${this.cabin}转入上升，返回${this.body.orbit}轨道`, false);
    return null;
  }

  /** 预测近月点时刻，决定近月制动点火时间 */
  private planCapture() {
    const rn = norm(this.r);
    if (dot(this.r, this.v) > 0) return;
    const e = dot(this.v, this.v) / 2 - this.body.mu / rn;
    const a = -this.body.mu / (2 * e);
    const h = norm(cross(this.r, this.v));
    const ecc = Math.sqrt(1 + (2 * e * h * h) / this.body.mu ** 2);
    if (ecc <= 1) return;
    const H = Math.acosh(Math.max(1, (1 - rn / a) / ecc));
    const tp = (ecc * Math.sinh(H) - H) * Math.sqrt(-(a ** 3) / this.body.mu);
    const rp = a * (1 - ecc);
    const dv = Math.sqrt(2 * (e + this.body.mu / rp)) - Math.sqrt(this.body.mu / rp);
    const ve = this.veh.stageIsp * G0;
    const burn = (this.mass * (1 - Math.exp(-dv / ve))) / (this.veh.stageThrust / ve);
    this.capture = { tIgn: this.t + tp - burn * 0.52 };
  }

  /* ---------------- 推进 ---------------- */

  /** extAccel 为非制导阶段由主仿真给出的推力加速度（惯性系） */
  step(dt: number, extAccel: Vec3 = [0, 0, 0]) {
    if (this.phase === 'LANDED' || this.phase === 'FAILED') {
      this.t += dt;
      this.throttle = 0;
      this.accel = 0;
      if (this.fixed) {
        const b = this.body.axes(this.jdAt(this.t));
        const bq = qFromBasis(b.x, b.y, b.z);
        this.r = fromMoonFixed(this.fixed.r, b);
        this.v = cross(scale(b.z, this.body.spin), this.r);
        this.q = qMul(bq, this.fixed.q);
      }
      this.stepStage(dt);
      return;
    }
    let left = dt;
    while (left > 1e-9) {
      const h = Math.min(left, this.guided ? 0.1 : 5);
      this.sub(h, extAccel);
      left -= h;
      if (this.phase === ('LANDED' as LunarPhase) || this.phase === ('FAILED' as LunarPhase)) return;
    }
  }

  private gravity(r: Vec3, tide: { mu: number; r: Vec3 }): Vec3 {
    const rn = norm(r);
    const d = sub(tide.r, r);
    const d3 = norm(d) ** 3, e3 = norm(tide.r) ** 3;
    return add(scale(r, -this.body.mu / rn ** 3), [0, 1, 2].map((k) => tide.mu * (d[k] / d3 - tide.r[k] / e3)) as Vec3);
  }

  /** 稀薄大气的阻力加速度（惯性系），无大气时为零 */
  private drag(r: Vec3, v: Vec3, mass: number): Vec3 {
    const air = this.body.air;
    const h = norm(r) - this.body.radius;
    if (!air || h > 150e3) return [0, 0, 0];
    const vr = sub(v, cross(scale(this.spinAxis, this.body.spin), r));
    return scale(vr, (-0.5 * air.rho * Math.exp(-Math.max(0, h) / air.scale) * norm(vr) * DRAG_AREA) / mass);
  }

  private sub(h: number, ext: Vec3) {
    const cmd = this.guide(h);
    let a = ext;
    this.throttle = 0;
    this.accel = norm(ext);
    if (this.guided && cmd) {
      this.q = slew(this.q, this.aim(cmd.dir), (this.phase === 'DESCENT' || this.phase === 'ASCENT' ? 9 : 3) * DEG * h);
      const x = qRotate(this.q, [1, 0, 0]);
      const fuel = this.separated ? this.veh.prop : this.veh.stageProp;
      if (cmd.acc > 0 && fuel > 0 && angleBetween(x, cmd.dir) < (this.phase === 'APPROACH' ? 4 : 40) * DEG) {
        const F = this.separated ? this.veh.thrust : this.veh.stageThrust;
        const isp = this.separated ? this.veh.isp : this.veh.stageIsp;
        this.throttle = clamp((cmd.acc * this.mass) / F, 0.1, 1);
        const acc = (F * this.throttle) / this.mass;
        a = scale(x, acc);
        this.accel = acc;
        this.dvUsed += acc * h;
        const used = ((F * this.throttle) / (isp * G0)) * h;
        if (this.separated) this.veh.prop = Math.max(0, this.veh.prop - used);
        else this.veh.stageProp = Math.max(0, this.veh.stageProp - used);
      }
    }
    const tide = this.body.tide(this.jdAt(this.t));
    a = add(a, this.drag(this.r, this.v, this.mass));
    const f = (r: Vec3) => add(this.gravity(r, tide), a);
    const a1 = f(this.r);
    const r2 = addScaled(this.r, this.v, h / 2), v2 = addScaled(this.v, a1, h / 2);
    const a2 = f(r2);
    const r3 = addScaled(this.r, v2, h / 2), v3 = addScaled(this.v, a2, h / 2);
    const a3 = f(r3);
    const r4 = addScaled(this.r, v3, h), v4 = addScaled(this.v, a3, h);
    const a4 = f(r4);
    this.r = [0, 1, 2].map((k) => this.r[k] + (h / 6) * (this.v[k] + 2 * v2[k] + 2 * v3[k] + v4[k])) as Vec3;
    this.v = [0, 1, 2].map((k) => this.v[k] + (h / 6) * (a1[k] + 2 * a2[k] + 2 * a3[k] + a4[k])) as Vec3;
    this.t += h;
    this.stepStage(h);
    this.contact();
  }

  /** 本体 +X 对准推力方向，+Z 尽量朝向月心一侧，舷窗保持朝下前方 */
  private aim(dir: Vec3): Quat {
    const x = unit(dir);
    const up = unit(this.r);
    let z = sub(scale(up, -1), scale(x, -dot(up, x)));
    if (norm(z) < 0.35) {
      // 推力接近竖直时改用当前滚转，避免翻转
      const zc = qRotate(this.q, [0, 0, 1]);
      z = sub(zc, scale(x, dot(zc, x)));
    }
    z = unit(z);
    return qFromBasis(x, cross(z, x), z);
  }

  private guide(h: number): { dir: Vec3; acc: number } | null {
    const up = unit(this.r);
    const rn = norm(this.r);
    if (this.phase === 'APPROACH') {
      if (!this.capture || this.t < this.capture.tIgn - 60) this.planCapture();
      if (!this.capture || this.t < this.capture.tIgn - 240) return null;
      // 目标为当前高度的圆轨道，速度增益方向即推力方向
      const N = unit(cross(this.r, this.v));
      const want = scale(cross(N, up), Math.sqrt(this.body.mu / rn));
      const dv = sub(want, this.v);
      const mag = norm(dv);
      if (this.t < this.capture.tIgn) return { dir: unit(dv), acc: 0 };
      this.say('ly-loi', 'major', `近月制动点火：需要 Δv ${mag.toFixed(0)} m/s，推进舱主发动机工作`);
      if (mag < 1.2) {
        this.phase = 'ORBIT';
        const o = this.orbit;
        this.say('ly-orbit', 'success', `近月制动完成，进入${this.body.orbit}轨道 ${(o.hp / 1000).toFixed(0)} × ${(o.ha / 1000).toFixed(0)} km`);
        return null;
      }
      const amax = this.veh.stageThrust / this.mass;
      return { dir: unit(dv), acc: Math.min(amax, mag / 0.8) };
    }
    if (this.phase === 'ORBIT') {
      if (this.t < this.tDoi - 240) return null;
      const back = scale(unit(this.v), -1);
      if (this.t < this.tDoi) return { dir: back, acc: 0 };
      this.say('ly-doi', 'major', '降轨点火', false);
      this.phase = 'DEORBIT';
    }
    if (this.phase === 'DEORBIT') {
      const o = this.orbit;
      if (o.hp <= this.body.pdiAlt || this.veh.stageProp <= 0) {
        this.phase = 'COAST';
        this.tDoi = Infinity;
        this.say('ly-coast', 'info', `降轨完成，${this.body.peri} ${(o.hp / 1000).toFixed(1)} km，滑行至动力下降点`, false);
        return null;
      }
      return { dir: scale(unit(this.v), -1), acc: Math.min(this.veh.stageThrust / this.mass, Math.max(0.35, (o.hp - this.body.pdiAlt) / 9000)) };
    }
    if (this.phase === 'COAST') {
      const back = scale(unit(this.vSurf), -1);
      const slope = dot(this.v, up);
      // 有大气时阻力会继续压低轨道，不等到近心点就点火。
      if ((slope > -1 && this.alt < this.body.pdiAlt * 1.6) || (this.body.air && this.alt < this.body.pdiAlt * 1.25)) {
        this.phase = 'BRAKING';
        this.legs = 0;
        this.say('ly-pdi', 'major', `动力下降开始：高度 ${(this.alt / 1000).toFixed(1)} km，速度 ${norm(this.vSurf).toFixed(0)} m/s`, false);
      }
      return { dir: back, acc: 0 };
    }
    if (this.phase === 'BRAKING') return this.brake(h, up, rn);
    if (this.phase === 'DESCENT') return this.settle(h, up);
    if (this.phase === 'ASCENT') return this.climb(up, rn);
    return null;
  }

  /** 剩余加速能力扣除竖直分量后全部用于水平减速；竖直方向取线性加速度剖面 */
  private brake(h: number, up: Vec3, rn: number) {
    const vs = this.vSurf;
    const vv = dot(vs, up);
    const hz = sub(vs, scale(up, vv));
    const vh = norm(hz);
    if (!this.separated && this.veh.stageProp <= 40) this.separate();
    if (this.sepHold > 0) {
      this.sepHold -= h;
      return { dir: unit(scale(vs, -1)), acc: 0 };
    }
    const F = this.separated ? this.veh.thrust : this.veh.stageThrust;
    const amax = (F / this.mass) * 0.94;
    const gEff = this.body.mu / rn ** 2 - dot(this.v, this.v) / rn + (vv * vv) / rn;
    const vhEnd = 28, vvEnd = -32;
    let ah = amax * 0.9, tgo = 1, av = 0;
    for (let k = 0; k < 4; k++) {
      tgo = Math.max(4, (vh - vhEnd) / Math.max(0.5, ah));
      av = clamp(gEff + (6 * (this.body.gateAlt - this.alt)) / tgo ** 2 - (4 * vv + 2 * vvEnd) / tgo, -0.35 * amax, 0.92 * amax);
      ah = Math.sqrt(Math.max(0.05, amax * amax - av * av));
    }
    if (vh < vhEnd + 6 || this.alt < this.body.gateAlt * 0.8) {
      if (!this.separated) this.separate();
      this.phase = 'DESCENT';
      this.say('ly-gate', 'major', `主减速结束：高度 ${this.alt.toFixed(0)} m，水平速度 ${vh.toFixed(0)} m/s，转入接近段`, false);
    }
    const a = add(scale(unit(hz), -ah), scale(up, av));
    return { dir: unit(a), acc: norm(a) };
  }

  /** 接近与悬停下降：下降率随高度收小，30 m 以下匀速 1.2 m/s 触月 */
  private settle(h: number, up: Vec3) {
    if (this.legs < 1) {
      if (this.legs === 0) this.say('ly-legs', 'info', '四条着陆腿展开');
      this.legs = Math.min(1, this.legs + h / 5);
    }
    if (this.sepHold > 0) {
      this.sepHold -= h;
      return { dir: up, acc: 0 };
    }
    const alt = Math.max(0, this.alt);
    const vs = this.vSurf;
    const vv = dot(vs, up);
    const hz = sub(vs, scale(up, vv));
    const g = this.body.mu / norm(this.r) ** 2;
    const want = alt > 30 ? -Math.min(46, 1.2 + Math.sqrt(2 * 1.05 * (alt - 30)) * 0.86) : -1.2;
    if (alt < 100) this.say('ly-hover', 'info', '悬停避障，缓速下降');
    const amax = (this.veh.thrust / this.mass) * 0.96;
    const av = clamp(g + 0.9 * (want - vv) + (alt > 30 && vv < -2 ? 0.75 : 0), 0.3, amax);
    // 倾斜角上限随高度减小，触月前保持竖直
    const tilt = Math.tan((alt > 400 ? 38 : alt > 60 ? 16 : 5) * DEG);
    const ah = Math.min(norm(hz) * (alt > 60 ? 0.22 : 0.5), av * tilt, Math.sqrt(Math.max(0, amax * amax - av * av)));
    const a = add(scale(up, av), scale(unit(norm(hz) > 1e-4 ? hz : up), norm(hz) > 1e-4 ? -ah : 0));
    return { dir: unit(a), acc: norm(a) };
  }

  /** 垂直上升 8 s 后转弯，用同一套显式制导进入圆轨道 */
  private climb(up: Vec3, rn: number) {
    const amax = (this.veh.thrust / this.mass) * 0.98;
    const vv = dot(this.v, up);
    const flat = unit(sub(this.ascentDir, scale(up, dot(this.ascentDir, up))));
    if (this.t - this.liftT < 8) return { dir: up, acc: amax * 0.92 };
    this.legs = Math.max(0, this.legs);
    const vh = dot(this.v, flat);
    const goalR = this.body.radius + ASCENT_ALT;
    const vc = Math.sqrt(this.body.mu * (2 / goalR - 2 / (goalR + this.body.radius + ASCENT_APO)));
    const g = this.body.mu / rn ** 2 - (vh * vh) / rn;
    let ah = amax * 0.85, tgo = 1, av = 0;
    for (let k = 0; k < 12; k++) {
      tgo = Math.max(1.5, (vc - vh) / Math.max(0.5, ah));
      av = clamp(g + (tgo > 8 ? (6 * (goalR - rn)) / tgo ** 2 : 0) - (tgo > 8 ? (4 * vv) / tgo : vv / 2), -0.6 * amax, 0.85 * amax);
      ah = (ah + Math.sqrt(Math.max(0.05, amax * amax - av * av))) / 2;
    }
    const rest = vc - vh;
    if (rest < 0.8 || this.veh.prop <= 0) {
      this.phase = 'ORBIT';
      const o = this.orbit;
      const ok = o.hp > 10e3;
      this.say('ly-ascent-done', ok ? 'success' : 'fail', ok ? `${this.cabin}重返${this.body.orbit}轨道 ${(o.hp / 1000).toFixed(0)} × ${(o.ha / 1000).toFixed(0)} km，剩余推进剂 ${this.veh.prop.toFixed(0)} kg` : `推进剂耗尽，未能进入${this.body.orbit}轨道`, false);
      return null;
    }
    const cross0 = sub(this.v, add(scale(up, vv), scale(flat, vh)));
    const a = add(add(scale(flat, ah), scale(up, av)), scale(cross0, -0.15));
    return { dir: unit(a), acc: Math.min(norm(a), rest < 12 ? Math.max(0.8, rest / 1.2) : Infinity) };
  }

  /** 载人舱段的称呼，只有落月时叫登月舱 */
  private get cabin() {
    return this.body.id === 'moon' ? '登月舱' : '着陆舱';
  }

  separate() {
    if (this.separated) return;
    this.separated = true;
    const x = qRotate(this.q, [1, 0, 0]);
    this.stage = { r: addScaled(this.r, x, -3.75), v: addScaled(this.v, x, -0.9), q: [...this.q] as Quat, w: [0.01, 0.035, 0.02], alive: true };
    this.v = addScaled(this.v, x, 0.25);
    this.sepHold = 2.6;
    this.say('ly-sep', 'major', `推进舱分离，${this.cabin}接替减速（剩余推进剂 ${(this.veh.prop / 1000).toFixed(2)} t）`);
  }

  private stepStage(h: number) {
    const s = this.stage;
    if (!s || !s.alive) return;
    let left = h;
    while (left > 1e-9 && s.alive) {
      const k = Math.min(left, 2);
      const a = scale(s.r, -this.body.mu / norm(s.r) ** 3);
      s.r = addScaled(addScaled(s.r, s.v, k), a, (k * k) / 2);
      s.v = addScaled(s.v, a, k);
      left -= k;
      if (norm(s.r) < this.body.radius) {
        s.alive = false;
        this.say('ly-stage', 'info', `推进舱撞击${this.body.ground}，速度 ${(norm(s.v) / 1000).toFixed(2)} km/s`);
      }
    }
    s.q = qIntegrate(s.q, s.w, h);
  }

  private contact() {
    const up = unit(this.r);
    if (norm(this.r) - this.body.radius - LANDER_FOOT > 0 || (this.phase === 'ASCENT' && dot(this.v, up) > 0)) return;
    const vs = this.vSurf;
    const vv = -dot(vs, up), vh = norm(add(vs, scale(up, vv)));
    const tilt = angleBetween(qRotate(this.q, [1, 0, 0]), up) / DEG;
    this.touchdown = vv;
    this.throttle = 0;
    const b = this.body.axes(this.jdAt(this.t));
    const f = toMoonFixed(up, b);
    const lat = Math.asin(clamp(f[2], -1, 1)) / DEG, lon = Math.atan2(f[1], f[0]) / DEG;
    this.landing = { lat, lon, t: this.t };
    const where = `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`;
    this.r = scale(up, this.body.radius + LANDER_FOOT);
    const ok = vv < 3.5 && vh < 1.5 && tilt < 9 && this.legs >= 1 && this.separated;
    const z0 = qRotate(this.q, [0, 0, 1]);
    const z = unit(sub(z0, scale(up, dot(z0, up))));
    if (ok) this.q = qFromBasis(up, cross(z, up), z);
    this.fixed = { r: toMoonFixed(this.r, b), q: qMul(qConj(qFromBasis(b.x, b.y, b.z)), this.q) };
    this.phase = ok ? 'LANDED' : 'FAILED';
    if (ok) this.say('ly-landed', 'success', `${this.cabin}软着陆：${where}，触地速度 ${vv.toFixed(1)} m/s，剩余推进剂 ${this.veh.prop.toFixed(0)} kg`, false);
    else this.say('ly-crash', 'fail', `着陆器撞击${this.body.ground}：${where}，竖直 ${vv.toFixed(0)} m/s，水平 ${vh.toFixed(0)} m/s`, false);
  }

  /** 下一次自动点火时刻 */
  snapshotNext(): number | null {
    return this.phase === 'APPROACH' ? this.capture?.tIgn ?? null : this.phase === 'ORBIT' && this.tDoi < Infinity ? this.tDoi : null;
  }

  snapshot(): LunarSnap {
    const o = this.orbit;
    const up = unit(this.r);
    const vs = this.vSurf;
    const vv = dot(vs, up);
    const b = this.body.axes(this.jdAt(this.t));
    const f = toMoonFixed(up, b);
    const jd = this.jdAt(this.t);
    return {
      body: this.body.id, phase: this.phase, r: this.r, v: this.v, alt: this.alt, vVert: vv, vHoriz: norm(sub(vs, scale(up, vv))), lat: Math.asin(clamp(f[2], -1, 1)) / DEG, lon: Math.atan2(f[1], f[0]) / DEG,
      throttle: this.throttle, accel: this.accel, dvUsed: this.dvUsed, separated: this.separated, legs: this.legs, prop: this.veh.prop, stageProp: this.veh.stageProp,
      hp: o.hp, ha: o.ha, period: o.period, tNext: this.snapshotNext(),
      sunEl: Math.asin(clamp(dot(up, this.body.sun(jd)), -1, 1)) / DEG, touchdown: this.touchdown, landing: this.landing, frame: qFromBasis(b.x, b.y, b.z),
      stage: this.stage ? { r: this.stage.r, q: this.stage.q, alive: this.stage.alive } : null,
      sinceLanding: this.landing && this.phase === 'LANDED' ? this.t - this.landing.t : 0,
    };
  }
}
