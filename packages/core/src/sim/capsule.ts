/**
 * 返回舱再入：服务舱分离后，返回舱以升力式姿态再入，依次开引导伞、主伞，抛防热大底，
 * 气囊充气后着陆或溅落。服务舱沿自己的弹道再入烧毁。
 * 平动在 ECI 中积分，计入 J2、大气阻力与升力；姿态跟随气动配平方向和伞绳方向。
 */
import { G0, R_EARTH } from '../constants';
import { DEG, RAD, type Quat, type Vec3, add, addScaled, clamp, cross, dot, norm, qAngle, qConj, qFromBasis, qIntegrate, qMul, qNormalize, qRotate, qSlerp, scale, sub, unit } from '../math';
import { airRelativeVelocity, ecefToEci, eciToEcef, eciToGeodetic } from '../env/frames';
import { atmosphere } from '../env/atmosphere';
import { gravityAccel } from '../env/gravity';
import { isLand } from '../env/land';
import type { CapsulePhase, CapsuleSnap } from './types';

const AREA = Math.PI * 2.05 ** 2;
const CD = 1.4;
/** 升阻比：大底迎风，质心偏置产生的配平升力 */
const LD = 0.24;
const TRIM = 17 * DEG;
const DROGUE = { alt: 8200, cdA: 58, time: 1.6 };
const MAIN = { alt: 2600, cdA: 1560, time: 6 };
const SHIELD_ALT = 1100;
const BAGS_ALT = 650;
/** 触地时舱体中心离地高度 m：气囊压缩后的厚度加舱底高度 */
const CONTACT = 1.75;

export interface CapsuleInit {
  t: number;
  r: Vec3;
  v: Vec3;
  q: Quat;
  dryMass: number;
  shieldMass: number;
  prop: number;
  service: { r: Vec3; v: Vec3; q: Quat; w: Vec3; mass: number; deploy: number } | null;
  densityScale: number;
}

export type CapsuleEvent = { key: string; level: 'info' | 'major' | 'success' | 'warn' | 'fail'; text: string };

export class CapsuleReturn {
  t: number;
  r: Vec3;
  v: Vec3;
  q: Quat;
  phase: CapsulePhase = 'COAST';
  /** 伞面充气比例 0..1 */
  drogue = 0;
  main = 0;
  shield = true;
  /** 防热大底抛离后的位置，仅供显示 */
  shieldBody: { r: Vec3; v: Vec3; q: Quat; w: Vec3; alive: boolean } | null = null;
  bags = 0;
  bank = 0;
  heat = 0;
  peakHeat = 0;
  decel = 0;
  peakG = 0;
  alt = 0;
  speed = 0;
  vDown = 0;
  touchdown = 0;
  water = false;
  lat = 0;
  lon = 0;
  service: CapsuleInit['service'] & { alive: boolean; heat: number } | null = null;
  readonly t0: number;
  private tLanded = 0;
  private landEcef: Vec3 | null = null;
  private landQ: Quat | null = null;
  private landTheta = 0;
  private flags = new Set<string>();
  /** 手动开伞：关闭自动程序 */
  auto = true;
  target: { lat: number; lon: number; name: string } | null = null;

  constructor(private init: CapsuleInit, private emit: (e: CapsuleEvent) => void = () => {}) {
    this.t = this.t0 = init.t;
    this.r = [...init.r];
    this.v = [...init.v];
    this.q = [...init.q] as Quat;
    if (init.service) this.service = { ...init.service, alive: true, heat: 0 };
  }

  get mass() {
    return this.init.dryMass + this.init.prop - (this.shield ? 0 : this.init.shieldMass);
  }
  get landed() {
    return this.phase === 'LANDED' || this.phase === 'SPLASHED';
  }
  get done() {
    return this.landed || this.phase === 'FAILED';
  }

  private say(key: string, level: CapsuleEvent['level'], text: string) {
    if (this.flags.has(key)) return;
    this.flags.add(key);
    this.emit({ key, level, text });
  }

  openDrogue(manual = false) {
    if (this.phase !== 'ENTRY' && this.phase !== 'COAST') return;
    this.phase = 'DROGUE';
    this.drogue = Math.max(this.drogue, 0.02);
    this.say('cap-drogue', 'major', `${manual ? '手动' : '自动'}打开引导伞（高度 ${(this.alt / 1000).toFixed(1)} km，速度 ${this.speed.toFixed(0)} m/s）`);
  }
  openMain(manual = false) {
    if (this.phase === 'MAIN' || this.done) return;
    this.phase = 'MAIN';
    this.main = 0.02;
    this.say('cap-main', 'major', `${manual ? '手动' : '自动'}打开三具主伞（高度 ${(this.alt / 1000).toFixed(1)} km，速度 ${this.speed.toFixed(0)} m/s）`);
  }
  dropShield() {
    if (!this.shield || this.phase !== 'MAIN') return;
    this.shield = false;
    const x = qRotate(this.q, [1, 0, 0]);
    this.shieldBody = { r: addScaled(this.r, x, -1.6), v: addScaled(this.v, x, -1.5), q: [...this.q] as Quat, w: [0.1, 0.5, 0.25], alive: true };
    this.say('cap-shield', 'info', '抛防热大底，缓冲气囊准备充气');
  }

  private accel(r: Vec3, v: Vec3): Vec3 {
    const g = gravityAccel(r, { j2: true, j3j4: false });
    const alt = norm(r) - R_EARTH + this.bulge;
    if (alt > 200e3) return g;
    const rho = atmosphere(Math.max(0, alt), this.init.densityScale).rho;
    const vr = airRelativeVelocity(r, v);
    const sp = norm(vr);
    if (sp < 1e-6) return g;
    const chute = DROGUE.cdA * this.drogue ** 2 * (1 - 0.95 * this.main) + MAIN.cdA * (0.07 * Math.min(1, this.main * 3) + 0.93 * this.main ** 3);
    const q = (0.5 * rho * sp * sp) / this.mass;
    const dir = scale(vr, 1 / sp);
    let a = addScaled(g, dir, -q * (CD * AREA + chute));
    if (this.drogue < 0.1) {
      const up = unit(r);
      const l0 = unit(sub(up, scale(dir, dot(up, dir))));
      const side = cross(dir, l0);
      const lift = add(scale(l0, Math.cos(this.bank)), scale(side, Math.sin(this.bank)));
      a = addScaled(a, lift, q * CD * AREA * LD * clamp(sp / 900, 0, 1));
    }
    return a;
  }

  /** 椭球面与平均赤道半径的高差，每步更新一次 */
  private bulge = 0;

  step(dt: number, theta: number) {
    if (this.done) {
      this.hold(dt, theta);
      return;
    }
    let left = dt;
    while (left > 1e-9 && !this.done) {
      const geo = eciToGeodetic(this.r, theta + (dt - left) * 7.292115e-5);
      this.lat = geo.lat * RAD;
      this.lon = geo.lon * RAD;
      this.alt = geo.alt;
      this.bulge = geo.alt - (norm(this.r) - R_EARTH);
      const h = Math.min(left, this.phase === 'MAIN' || this.phase === 'DROGUE' ? 0.05 : this.alt < 130e3 ? 0.25 : 2);
      this.substep(h, theta + (dt - left) * 7.292115e-5);
      left -= h;
    }
  }

  private substep(h: number, theta: number) {
    const a1 = this.accel(this.r, this.v);
    const r2 = addScaled(this.r, this.v, h / 2), v2 = addScaled(this.v, a1, h / 2);
    const a2 = this.accel(r2, v2);
    const r3 = addScaled(this.r, v2, h / 2), v3 = addScaled(this.v, a2, h / 2);
    const a3 = this.accel(r3, v3);
    const r4 = addScaled(this.r, v3, h), v4 = addScaled(this.v, a3, h);
    const a4 = this.accel(r4, v4);
    this.r = [0, 1, 2].map((k) => this.r[k] + (h / 6) * (this.v[k] + 2 * v2[k] + 2 * v3[k] + v4[k])) as Vec3;
    this.v = [0, 1, 2].map((k) => this.v[k] + (h / 6) * (a1[k] + 2 * a2[k] + 2 * a3[k] + a4[k])) as Vec3;
    this.t += h;
    const g = gravityAccel(this.r, { j2: true, j3j4: false });
    this.decel = norm(sub(a1, g)) / G0;
    this.peakG = Math.max(this.peakG, this.decel);
    const vr = airRelativeVelocity(this.r, this.v);
    this.speed = norm(vr);
    const up = unit(this.r);
    this.vDown = -dot(vr, up);
    const rho = this.alt < 200e3 ? atmosphere(Math.max(0, this.alt), this.init.densityScale).rho : 0;
    // Sutton–Graves，等效头部半径 5.5 m（钝头大底）
    this.heat = 1.7415e-4 * Math.sqrt(rho / 5.5) * this.speed ** 3;
    this.peakHeat = Math.max(this.peakHeat, this.heat);
    this.sequence(h, up);
    this.attitude(h, vr, up);
    this.stepService(h);
    this.stepShield(h);
    if (this.alt - this.vDown * h <= CONTACT && this.alt < 60) this.land(theta);
  }

  private sequence(h: number, up: Vec3) {
    if (this.phase === 'COAST' && this.alt < 120e3) {
      this.phase = 'ENTRY';
      this.say('cap-entry', 'major', `返回舱进入大气层（高度 ${(this.alt / 1000).toFixed(0)} km，速度 ${(this.speed / 1000).toFixed(2)} km/s），防热大底迎风`);
    }
    if (this.phase === 'ENTRY') {
      if (this.heat > 60e3 && this.alt < 95e3) this.say('cap-blackout', 'warn', '等离子鞘形成，进入黑障');
      if (this.flags.has('cap-blackout') && this.alt < 45e3) this.say('cap-clear', 'info', `飞出黑障，峰值热流 ${(this.peakHeat / 1000).toFixed(0)} kW/m²，最大过载 ${this.peakG.toFixed(1)} g`);
      // 落点横向偏差由滚转角修正：升力向目标一侧倾斜。
      if (this.target && this.alt < 95e3 && this.speed > 1500) this.steer(up);
      else this.bank = 0;
      if (this.auto && this.alt < DROGUE.alt && this.vDown > 0) this.openDrogue();
    }
    if (this.phase === 'DROGUE') {
      this.drogue = Math.min(1, this.drogue + h / DROGUE.time);
      if (this.auto && this.alt < MAIN.alt) this.openMain();
    }
    if (this.phase === 'MAIN') {
      this.drogue = Math.max(0, this.drogue - h / 1.5);
      this.main = Math.min(1, this.main + h / MAIN.time);
      if (this.auto && this.shield && this.main >= 1 && this.alt < SHIELD_ALT) this.dropShield();
      if (!this.shield && this.alt < BAGS_ALT) {
        if (this.bags === 0) this.say('cap-bags', 'info', '六个缓冲气囊充气');
        this.bags = Math.min(1, this.bags + h / 2.4);
      }
    }
  }

  private steer(up: Vec3) {
    const T = this.target!;
    const th = this.thetaAt(this.t);
    const la = T.lat * DEG, lo = T.lon * DEG;
    const goal = ecefToEci([Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)], th);
    const vr = airRelativeVelocity(this.r, this.v);
    const side = unit(cross(unit(vr), up));
    // 横向角偏差，正值表示目标在航迹右侧
    const off = dot(goal, side) * R_EARTH;
    const want = clamp(off / 9000, -1, 1) * 62 * DEG;
    this.bank += clamp(want - this.bank, -0.06, 0.06);
  }

  /** 由主仿真提供的恒星时，规划阶段同样可用 */
  thetaAt: (t: number) => number = () => 0;

  private attitude(h: number, vr: Vec3, up: Vec3) {
    const dir = this.speed > 1 ? unit(vr) : scale(up, -1);
    let x: Vec3;
    let rate: number;
    if (this.drogue > 0.05 || this.main > 0.05) {
      // 伞绳把舱体拉向来流反方向，叠加逐渐衰减的单摆晃动。
      const sway = (this.main > 0.4 ? 0.045 : 0.11) * Math.exp(-Math.max(0, this.main) * 0.6);
      const e = unit(cross([0, 0, 1], up)), n = cross(up, e);
      x = unit(add(scale(dir, -1), add(scale(e, sway * Math.sin(this.t * 0.83)), scale(n, sway * 0.7 * Math.cos(this.t * 0.61)))));
      rate = 38 * DEG;
    } else {
      const l0 = unit(sub(up, scale(dir, dot(up, dir))));
      const lift = add(scale(l0, Math.cos(this.bank)), scale(cross(dir, l0), Math.sin(this.bank)));
      x = unit(add(scale(dir, -Math.cos(TRIM)), scale(lift, -Math.sin(TRIM))));
      rate = 7 * DEG;
    }
    let z = sub(up, scale(x, dot(up, x)));
    if (this.drogue > 0.05 || this.main > 0.05 || norm(z) < 0.15) {
      const zc = qRotate(this.q, [0, 0, 1]);
      z = sub(zc, scale(x, dot(zc, x)));
    }
    z = unit(z);
    this.q = slew(this.q, qFromBasis(x, cross(z, x), z), rate * h);
  }

  private stepService(h: number) {
    const s = this.service;
    if (!s || !s.alive) return;
    const acc = (r: Vec3, v: Vec3) => {
      const g = gravityAccel(r, { j2: true, j3j4: false });
      const alt = norm(r) - R_EARTH;
      if (alt > 200e3) return g;
      const vr = airRelativeVelocity(r, v);
      return addScaled(g, vr, (-0.5 * atmosphere(Math.max(0, alt), this.init.densityScale).rho * norm(vr) * 24) / s.mass);
    };
    const a1 = acc(s.r, s.v);
    const vm = addScaled(s.v, a1, h / 2);
    const a2 = acc(addScaled(s.r, s.v, h / 2), vm);
    s.r = addScaled(s.r, vm, h);
    s.v = addScaled(s.v, a2, h);
    s.q = qIntegrate(s.q, s.w, h);
    const alt = norm(s.r) - R_EARTH;
    s.heat = alt < 130e3 ? 1.7415e-4 * Math.sqrt(atmosphere(alt, this.init.densityScale).rho / 2) * norm(airRelativeVelocity(s.r, s.v)) ** 3 : 0;
    if (alt < 76e3) {
      s.alive = false;
      this.say('cap-service', 'info', `服务舱在 ${(alt / 1000).toFixed(0)} km 高度解体烧毁`);
    }
  }

  private stepShield(h: number) {
    const s = this.shieldBody;
    if (!s || !s.alive) return;
    const vr = airRelativeVelocity(s.r, s.v);
    const rho = atmosphere(Math.max(0, this.alt), this.init.densityScale).rho;
    s.v = addScaled(add(s.v, scale(gravityAccel(s.r), h)), vr, (-0.5 * rho * norm(vr) * 15 * h) / this.init.shieldMass);
    s.r = addScaled(s.r, s.v, h);
    s.q = qIntegrate(s.q, s.w, h);
    if (norm(s.r) - R_EARTH + this.bulge < 0) s.alive = false;
  }

  private land(theta: number) {
    this.touchdown = Math.abs(this.vDown);
    this.water = !isLand(this.lat, this.lon);
    this.tLanded = this.t;
    this.landTheta = theta;
    this.r = addScaled(this.r, unit(this.r), CONTACT - this.alt);
    this.landEcef = eciToEcef(this.r, theta);
    this.landQ = [...this.q] as Quat;
    this.alt = 0;
    this.heat = 0;
    this.decel = 0;
    const where = `${this.lat.toFixed(2)}°, ${this.lon.toFixed(2)}°`;
    const near = this.target ? `，距${this.target.name} ${this.missKm().toFixed(0)} km` : '';
    if (this.touchdown > (this.bags > 0.5 ? 13 : 10)) {
      this.phase = 'FAILED';
      this.say('cap-fail', 'fail', `返回舱以 ${this.touchdown.toFixed(0)} m/s 触地损毁（${where}）`);
      return;
    }
    this.phase = this.water ? 'SPLASHED' : 'LANDED';
    this.say('cap-landed', 'success', `梦舟返回舱${this.water ? '安全溅落' : '安全着陆'}：${where}${near}，触地速度 ${this.touchdown.toFixed(1)} m/s，最大过载 ${this.peakG.toFixed(1)} g`);
  }

  missKm() {
    const T = this.target;
    if (!T) return 0;
    return angleKm(this.lat, this.lon, T.lat, T.lon);
  }

  /** 着陆后随地球转动，主伞在十几秒内塌落 */
  private hold(dt: number, theta: number) {
    this.t += dt;
    if (!this.landEcef) return;
    const th = theta + dt * 7.292115e-5;
    const old = this.r;
    this.r = ecefToEci(this.landEcef, th);
    if (dt > 0) this.v = scale(sub(this.r, old), 1 / dt);
    const spin: Quat = [0, 0, Math.sin((th - this.landTheta) / 2), Math.cos((th - this.landTheta) / 2)];
    const up = unit(ecefToEci(this.landEcef, this.landTheta));
    const zc = qRotate(this.landQ!, [0, 0, 1]);
    const z = unit(sub(zc, scale(up, dot(zc, up))));
    const k = clamp((this.t - this.tLanded) / 1.8, 0, 1);
    this.q = qMul(spin, qNormalize(qSlerp(this.landQ!, qFromBasis(up, cross(z, up), z), k)));
    this.main = Math.max(0, this.main - dt / 14);
    this.drogue = 0;
    this.speed = 0;
    this.vDown = 0;
    this.stepService(Math.min(dt, 1));
  }

  snapshot(): CapsuleSnap {
    const s = this.service;
    return {
      phase: this.phase, t: this.t - this.t0, drogue: this.drogue, main: this.main, shield: this.shield, bags: this.bags,
      alt: this.alt, speed: this.speed, vDown: this.vDown, heat: this.heat / 1e3, peakHeat: this.peakHeat / 1e3, decel: this.decel, peakG: this.peakG,
      bank: this.bank * RAD, lat: this.lat, lon: this.lon, water: this.water, touchdown: this.touchdown, sinceLanding: this.done ? this.t - this.tLanded : 0,
      auto: this.auto, target: this.target, missKm: this.target ? this.missKm() : null, mass: this.mass,
      service: s ? { r: s.r, v: s.v, q: s.q, alive: s.alive, heat: s.heat / 1e3, deploy: s.deploy } : null,
      shieldBody: this.shieldBody ? { r: this.shieldBody.r, q: this.shieldBody.q, alive: this.shieldBody.alive } : null,
    };
  }
}

export function angleKm(la1: number, lo1: number, la2: number, lo2: number) {
  const a = Math.sin(((la2 - la1) * DEG) / 2) ** 2 + Math.cos(la1 * DEG) * Math.cos(la2 * DEG) * Math.sin(((lo2 - lo1) * DEG) / 2) ** 2;
  return (2 * Math.asin(Math.min(1, Math.sqrt(a))) * R_EARTH) / 1000;
}

/** 以最大转角 step 把姿态转向目标 */
export function slew(q: Quat, target: Quat, step: number): Quat {
  const ang = qAngle(qMul(qConj(q), target));
  return ang <= step || ang < 1e-6 ? qNormalize(target) : qNormalize(qSlerp(q, target, step / ang));
}

/** 离轨方案：在未来若干圈里选点火时刻，使返回舱落在目标附近 */
export interface ReturnPlan {
  tIgn: number;
  dv: number;
  duration: number;
  missKm: number;
  lat: number;
  lon: number;
  water: boolean;
  tLand: number;
}

export interface ReturnInput {
  t: number;
  r: Vec3;
  v: Vec3;
  mass: number;
  thrust: number;
  isp: number;
  capsule: { dryMass: number; prop: number; shieldMass: number };
  densityScale: number;
  thetaAt: (t: number) => number;
  target: { lat: number; lon: number; name: string };
}

const RETURN_PERIGEE = 45e3;
const ENTRY_SEP_ALT = 140e3;

export function planReturn(I: ReturnInput, lead = 480, hours = 36): ReturnPlan | null {
  const grav = (r: Vec3) => gravityAccel(r, { j2: true, j3j4: false });
  const move = (r: Vec3, v: Vec3, h: number, thrust?: (v: Vec3, r: Vec3) => Vec3): [Vec3, Vec3] => {
    const f = (rr: Vec3, vv: Vec3) => (thrust ? add(grav(rr), thrust(vv, rr)) : grav(rr));
    const a1 = f(r, v);
    const r2 = addScaled(r, v, h / 2), v2 = addScaled(v, a1, h / 2);
    const a2 = f(r2, v2);
    const r3 = addScaled(r, v2, h / 2), v3 = addScaled(v, a2, h / 2);
    const a3 = f(r3, v3);
    const r4 = addScaled(r, v3, h), v4 = addScaled(v, a3, h);
    const a4 = f(r4, v4);
    return [
      [0, 1, 2].map((k) => r[k] + (h / 6) * (v[k] + 2 * v2[k] + 2 * v3[k] + v4[k])) as Vec3,
      [0, 1, 2].map((k) => v[k] + (h / 6) * (a1[k] + 2 * a2[k] + 2 * a3[k] + a4[k])) as Vec3,
    ];
  };
  // 每 60 s 存一个轨道点，点火时刻在点间再积分到位。
  const STEP = 60;
  const track: { r: Vec3; v: Vec3 }[] = [{ r: I.r, v: I.v }];
  for (let k = 0; k < (hours * 3600) / STEP; k++) {
    let { r, v } = track[k];
    for (let j = 0; j < 3; j++) [r, v] = move(r, v, STEP / 3);
    track.push({ r, v });
  }
  const at = (t: number) => {
    const k = clamp(Math.floor((t - I.t) / STEP), 0, track.length - 1);
    return move(track[k].r, track[k].v, t - I.t - k * STEP);
  };
  const r0 = norm(I.r);
  const aNow = 1 / (2 / r0 - dot(I.v, I.v) / 3.986004418e14);
  if (!(aNow > 0) || aNow > R_EARTH + 3000e3) return null;
  const fly = (tIgn: number, target: CapsuleReturn['target']) => {
    let [r, v] = at(tIgn);
    const rn = norm(r);
    const dv = Math.sqrt(3.986004418e14 * (2 / rn - 1 / ((rn + R_EARTH + RETURN_PERIGEE) / 2))) - norm(v);
    const ve = I.isp * G0;
    const duration = (I.mass * (1 - Math.exp(-Math.abs(dv) / ve))) / (I.thrust / ve);
    let t = tIgn;
    let m = I.mass;
    for (let left = duration; left > 1e-6; ) {
      const h = Math.min(4, left);
      const a = I.thrust / m;
      [r, v] = move(r, v, h, (vv, rr) => {
        const R = unit(rr), N = unit(cross(rr, vv));
        return scale(cross(N, R), -a);
      });
      m -= (I.thrust / ve) * h;
      t += h;
      left -= h;
    }
    let guard = 0;
    while (norm(r) - R_EARTH > ENTRY_SEP_ALT && guard++ < 2000) {
      [r, v] = move(r, v, 5);
      t += 5;
    }
    const cap = new CapsuleReturn({ t, r, v, q: [0, 0, 0, 1], dryMass: I.capsule.dryMass, shieldMass: I.capsule.shieldMass, prop: I.capsule.prop, service: null, densityScale: I.densityScale });
    cap.target = target;
    cap.thetaAt = I.thetaAt;
    while (!cap.done && cap.t - t < 3000) cap.step(0.5, I.thetaAt(cap.t));
    return { cap, dv, duration, tIgn };
  };
  // 先飞一次，得到从点火到落地的航程角与时间，再按几何关系筛选所有时刻。
  const first = fly(I.t + lead, null);
  const ref = first.cap;
  const [ri, vi] = at(first.tIgn);
  const N0 = unit(cross(ri, vi));
  const end = unit(ref.r);
  const inPlane = unit(sub(end, scale(N0, dot(end, N0))));
  const arcRaw = Math.atan2(dot(cross(unit(ri), inPlane), N0), dot(unit(ri), inPlane));
  const arc = arcRaw < 0 ? arcRaw + 2 * Math.PI : arcRaw;
  const tof = ref.t - first.tIgn;
  const T = I.target;
  const la = T.lat * DEG, lo = T.lon * DEG;
  const goal: Vec3 = [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
  const guess = (t: number) => {
    const [r, v] = at(t);
    const R = unit(r), N = unit(cross(r, v));
    const d = add(scale(R, Math.cos(arc)), scale(cross(N, R), Math.sin(arc)));
    return Math.acos(clamp(dot(d, unit(ecefToEci(goal, I.thetaAt(t + tof)))), -1, 1)) * R_EARTH;
  };
  let best = I.t + lead, bestD = Infinity;
  for (let t = I.t + lead; t < I.t + hours * 3600 - 600; t += 30) {
    const d = guess(t);
    // 相差不到 40 km 时取更早的一圈，少等几个小时。
    if (d < bestD - 40e3) (bestD = d), (best = t);
  }
  for (let s = 16; s >= 1; s /= 2) for (const c of [best - s, best + s]) if (c >= I.t + lead && guess(c) < bestD) (bestD = guess(c)), (best = c);
  // 完整再入仿真修正沿航迹误差
  let out = fly(best, T);
  for (let k = 0; k < 4; k++) {
    const [r, v] = at(out.tIgn);
    const along = unit(cross(cross(r, v), out.cap.r));
    const g = ecefToEci(goal, I.thetaAt(out.cap.t));
    const err = (dot(sub(g, unit(out.cap.r)), along) * R_EARTH) / 7300;
    if (Math.abs(err) < 0.6) break;
    const next = fly(Math.max(I.t + lead, out.tIgn + err), T);
    if (next.cap.missKm() >= out.cap.missKm()) break;
    out = next;
  }
  return { tIgn: out.tIgn, dv: out.dv, duration: out.duration, missKm: out.cap.missKm(), lat: out.cap.lat, lon: out.cap.lon, water: out.cap.water, tLand: out.cap.t };
}
