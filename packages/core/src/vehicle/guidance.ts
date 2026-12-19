/**
 * 上升段制导：
 *  1. 垂直上升 → 程序转弯（初始转弯角 kick）→ 零攻角重力转弯（一子级 / 助推段）
 *  2. 二子级起闭环迭代制导：线性正切俯仰律 tanφ = A + B·τ + 偏航零化轨道面外速度，
 *     预测-校正（数值积分剩余飞行，牛顿迭代求 A、B）使关机点满足 r = r_t、γ = 0，
 *     比机械能达到目标值时关机。
 *  3. 高轨（近地点 > 450 km）采用两次点火：先入 200 km × 目标远地点转移轨道，再在远地点圆化。
 */
import { MU_EARTH, OMEGA_EARTH, R_EARTH, J2 } from '../constants';
import { Vec3, clamp, cross, dot, norm, unit, DEG } from '../math';

export interface TargetOrbit {
  name: string;
  perigeeAlt: number; // m
  apogeeAlt: number; // m
  inc: number; // rad
}

export interface BurnSegment {
  thrust: number; // N（真空）
  mdot: number; // kg/s
  prop: number; // 剩余推进剂 kg
  dropAfter: number; // 本段结束后抛掉的干重 kg
  coastAfter: number; // 本段结束后滑行 s
  canCutoff: boolean; // 液体级可关机
  maxAccel: number; // 过载限制对应的最大加速度 m/s²（液体级节流）
  throttleMin: number;
}

/** 发射方位角（考虑地球自转修正）。返回 rad（自北向东） */
export function launchAzimuth(lat: number, inc: number, vOrbit: number, ascendingNode = true): { az: number; feasible: boolean; incEff: number } {
  let feasible = true;
  let ratio = Math.cos(inc) / Math.cos(lat);
  if (Math.abs(ratio) > 1) {
    feasible = false;
    ratio = Math.sign(ratio);
  }
  let azI = Math.asin(ratio);
  if (!ascendingNode) azI = Math.PI - azI;
  const vx = vOrbit * Math.sin(azI) - OMEGA_EARTH * R_EARTH * Math.cos(lat);
  const vy = vOrbit * Math.cos(azI);
  const az = Math.atan2(vx, vy);
  const incEff = feasible ? inc : Math.abs(lat);
  return { az, feasible, incEff };
}

export interface GuidanceState {
  A: number;
  B: number;
  t0: number; // 解算参考时刻
  tgo: number;
  converged: boolean;
  feasible: boolean;
  rErr: number;
  vrErr: number;
  iterations: number;
}

interface PredResult {
  r: number;
  vr: number;
  tgo: number;
  ok: boolean;
  energy: number;
}

function accelGrav(r: Vec3): Vec3 {
  const [x, y, z] = r;
  const r2 = x * x + y * y + z * z;
  const rn = Math.sqrt(r2);
  const k = -MU_EARTH / (r2 * rn);
  const zz = (z * z) / r2;
  const kj = (-1.5 * J2 * MU_EARTH * R_EARTH * R_EARTH) / (r2 * r2 * rn);
  return [k * x + kj * x * (1 - 5 * zz), k * y + kj * y * (1 - 5 * zz), k * z + kj * z * (3 - 5 * zz)];
}

/** 线性正切 + 偏航律的推力方向 */
export function steeringDir(r: Vec3, v: Vec3, nT: Vec3, A: number, B: number, tau: number, yaw: number): Vec3 {
  const rh = unit(r);
  const th = unit(cross(nT, rh));
  const phi = Math.atan(A + B * tau);
  const cp = Math.cos(phi), sp = Math.sin(phi), cy = Math.cos(yaw), sy = Math.sin(yaw);
  return unit([
    cp * cy * th[0] + sp * cy * rh[0] + sy * nT[0],
    cp * cy * th[1] + sp * cy * rh[1] + sy * nT[1],
    cp * cy * th[2] + sp * cy * rh[2] + sy * nT[2],
  ]);
}

export class ClosedLoopGuidance {
  st: GuidanceState = { A: 0, B: 0, t0: 0, tgo: 0, converged: false, feasible: true, rErr: 0, vrErr: 0, iterations: 0 };
  yaw = 0; // 当前偏航角
  yawRate = 0; // 偏航角变化率（线性偏航律）
  constructor(public rT: number, public energyT: number, public nT: Vec3) {}

  /** 预测：从当前状态按 (A,B) 飞完剩余各段 */
  predict(r0: Vec3, v0: Vec3, m0: number, segs: BurnSegment[], A: number, B: number, dt = 2): PredResult {
    let r: Vec3 = [...r0], v: Vec3 = [...v0], m = m0, tau = 0;
    const Et = this.energyT;
    const yaw = this.yaw;
    const energy = (rr: Vec3, vv: Vec3) => 0.5 * dot(vv, vv) - MU_EARTH / norm(rr);
    let E = energy(r, v);
    for (let si = 0; si < segs.length; si++) {
      const s = segs[si];
      let prop = s.prop;
      while (prop > 1e-6) {
        // 过载限制节流：推力与流量同比缩放
        const thr = s.canCutoff ? clamp((s.maxAccel * m) / s.thrust, s.throttleMin, 1) : 1;
        const mdot = s.mdot * thr;
        const h = Math.min(dt, prop / mdot);
        const deriv = (rr: Vec3, vv: Vec3, mm: number, tt: number): [Vec3, Vec3] => {
          const g = accelGrav(rr);
          const u = steeringDir(rr, vv, this.nT, A, B, tt, yaw + this.yawRate * tt);
          const a = (s.thrust * thr) / mm;
          return [vv, [g[0] + a * u[0], g[1] + a * u[1], g[2] + a * u[2]]];
        };
        const [k1r, k1v] = deriv(r, v, m, tau);
        const rm: Vec3 = [r[0] + k1r[0] * h * 0.5, r[1] + k1r[1] * h * 0.5, r[2] + k1r[2] * h * 0.5];
        const vm: Vec3 = [v[0] + k1v[0] * h * 0.5, v[1] + k1v[1] * h * 0.5, v[2] + k1v[2] * h * 0.5];
        const [k2r, k2v] = deriv(rm, vm, m - mdot * h * 0.5, tau + h * 0.5);
        const rn: Vec3 = [r[0] + k2r[0] * h, r[1] + k2r[1] * h, r[2] + k2r[2] * h];
        const vnn: Vec3 = [v[0] + k2v[0] * h, v[1] + k2v[1] * h, v[2] + k2v[2] * h];
        const En = energy(rn, vnn);
        if (s.canCutoff && En >= Et && En > E) {
          const f = clamp((Et - E) / (En - E), 0, 1);
          const rf: Vec3 = [r[0] + (rn[0] - r[0]) * f, r[1] + (rn[1] - r[1]) * f, r[2] + (rn[2] - r[2]) * f];
          const vf: Vec3 = [v[0] + (vnn[0] - v[0]) * f, v[1] + (vnn[1] - v[1]) * f, v[2] + (vnn[2] - v[2]) * f];
          const rfn = norm(rf);
          return { r: rfn, vr: dot(vf, rf) / rfn, tgo: tau + h * f, ok: true, energy: Et };
        }
        r = rn; v = vnn; E = En;
        m -= mdot * h; prop -= mdot * h; tau += h;
      }
      m -= s.dropAfter;
      // 滑行（无推力）
      let c = s.coastAfter;
      while (c > 1e-6 && si < segs.length - 1) {
        const h = Math.min(dt, c);
        const g1 = accelGrav(r);
        const rm: Vec3 = [r[0] + v[0] * h * 0.5, r[1] + v[1] * h * 0.5, r[2] + v[2] * h * 0.5];
        const vm: Vec3 = [v[0] + g1[0] * h * 0.5, v[1] + g1[1] * h * 0.5, v[2] + g1[2] * h * 0.5];
        const g2 = accelGrav(rm);
        r = [r[0] + vm[0] * h, r[1] + vm[1] * h, r[2] + vm[2] * h];
        v = [v[0] + g2[0] * h, v[1] + g2[1] * h, v[2] + g2[2] * h];
        c -= h; tau += h;
      }
      E = energy(r, v);
    }
    const rn = norm(r);
    return { r: rn, vr: dot(v, r) / rn, tgo: tau, ok: false, energy: E };
  }

  /** 牛顿迭代更新 (A,B)，t 为当前时刻 */
  update(t: number, r: Vec3, v: Vec3, m: number, segs: BurnSegment[], iters = 2, dt = 2) {
    // 时间参考平移：tanφ 在 t 时刻为 A + B (t - t0)
    let A = this.st.A + this.st.B * (t - this.st.t0);
    let B = this.st.B;
    // 偏航：使剩余燃烧期间面外速度归零
    // 剩余可用 Δv（按上次预测的关机时刻截断）
    const tgoGuess = this.st.tgo > 0 ? Math.max(3, this.st.tgo - (t - this.st.t0)) : Infinity;
    let dvRem = 0, mm = m, tt = 0;
    for (const g of segs) {
      if (tt >= tgoGuess) break;
      const ve = g.thrust / g.mdot;
      const burn = Math.min(g.prop / g.mdot, tgoGuess - tt);
      const used = g.mdot * burn * (g.canCutoff ? clamp((g.maxAccel * mm) / g.thrust, g.throttleMin, 1) : 1);
      dvRem += ve * Math.log(mm / Math.max(mm - used, 1));
      mm -= used + g.dropAfter;
      tt += burn + g.coastAfter;
    }
    // 线性偏航律 ψ(τ) = ψ0 + ψ1 τ，同时零化关机点面外位置与速度（常加速度近似）
    const vn = dot(v, this.nT);
    const yn = dot(r, this.nT);
    const T = isFinite(tgoGuess) ? tgoGuess : segs.reduce((s2, g) => s2 + g.prop / g.mdot, 0);
    const a = dvRem / Math.max(T, 1);
    if (T > 8 && a > 0) {
      // vn + a(ψ0 T + ψ1 T²/2) = 0 ; yn + vn T + a(ψ0 T²/2 + ψ1 T³/6) = 0
      const c1 = -vn / a, c2 = -(yn + vn * T) / a;
      const p0 = (-2 * c1) / T + (6 * c2) / (T * T);
      const p1 = (6 * c1) / (T * T) - (12 * c2) / (T * T * T);
      this.yaw = clamp(p0, -12 * DEG, 12 * DEG);
      this.yawRate = clamp(p1, -0.5 * DEG, 0.5 * DEG);
    } else if (T > 8) {
      this.yaw = 0;
      this.yawRate = 0;
    }
    let res = this.predict(r, v, m, segs, A, B, dt);
    let it = 0;
    for (; it < iters; it++) {
      const F0 = [(res.r - this.rT) / 1e4, res.vr / 10];
      const dA = 1e-3, dB = 1e-5;
      const rA = this.predict(r, v, m, segs, A + dA, B, dt);
      const rB = this.predict(r, v, m, segs, A, B + dB, dt);
      const J = [
        [(rA.r - res.r) / 1e4 / dA, (rB.r - res.r) / 1e4 / dB],
        [(rA.vr - res.vr) / 10 / dA, (rB.vr - res.vr) / 10 / dB],
      ];
      const det = J[0][0] * J[1][1] - J[0][1] * J[1][0];
      if (!isFinite(det) || Math.abs(det) < 1e-12) break;
      let sA = -(J[1][1] * F0[0] - J[0][1] * F0[1]) / det;
      let sB = -(-J[1][0] * F0[0] + J[0][0] * F0[1]) / det;
      // 步长限制
      const lim = 0.25;
      const k = Math.max(1, Math.abs(sA) / lim, Math.abs(sB * Math.max(res.tgo, 10)) / lim);
      sA /= k; sB /= k;
      A = clamp(A + sA, -2.5, 2.5);
      B = clamp(B + sB, -0.05, 0.05);
      res = this.predict(r, v, m, segs, A, B, dt);
    }
    this.st = {
      A, B, t0: t, tgo: res.tgo,
      converged: Math.abs(res.r - this.rT) < 2000 && Math.abs(res.vr) < 15,
      feasible: res.ok,
      rErr: res.r - this.rT,
      vrErr: res.vr,
      iterations: this.st.iterations + it,
    };
    return this.st;
  }

  dirAt(t: number, r: Vec3, v: Vec3): Vec3 {
    const tau = t - this.st.t0;
    return steeringDir(r, v, this.nT, this.st.A, this.st.B, tau, clamp(this.yaw + this.yawRate * tau, -15 * DEG, 15 * DEG));
  }
}

/** 入轨目标：直接入轨 or 两次点火 */
export function insertionTarget(target: TargetOrbit) {
  const rpT = R_EARTH + target.perigeeAlt;
  const raT = R_EARTH + Math.max(target.apogeeAlt, target.perigeeAlt);
  const twoBurn = target.perigeeAlt > 450e3;
  const rIns = twoBurn ? R_EARTH + 200e3 : rpT;
  const aIns = twoBurn ? (rIns + raT) / 2 : (rpT + raT) / 2;
  return { rIns, energyIns: -MU_EARTH / (2 * aIns), twoBurn, rpT, raT, vIns: Math.sqrt(MU_EARTH * (2 / rIns - 1 / aIns)) };
}
