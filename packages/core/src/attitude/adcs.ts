/**
 * 姿态确定与控制分系统（ADCS）：
 *  - 指向模式：消旋（B-dot 磁控）/ 对日 / 对地（LVLH，可叠加欧拉偏置）/ 惯性定向 / 地面目标凝视 / 变轨推力定向
 *  - 控制律：限速特征轴 PD、PID（含积分抗饱和）、滑模 SMC，均含陀螺力矩补偿
 *  - 执行机构：反作用飞轮（力矩/角动量饱和、摩擦，伪逆分配）+ 磁力矩器（卸载 / B-dot）
 */
import {
  Mat3, Quat, Vec3, add, clamp, cross, dot, mulMV, norm, qConj, qErrVec, qFromBasis, qMul, qRotate, qRotateInv, scale, sub, unit, neg, DEG, qFromEuler321, qAngle, perpendicular,
} from '../math';
import { lvlhBasis } from '../env/frames';

export type AttMode = 'OFF' | 'DETUMBLE' | 'SUN' | 'NADIR' | 'INERTIAL' | 'TARGET' | 'THRUST' | 'SPIN';
export type Actuator = 'RW' | 'CMG';
export type ControlLaw = 'PD' | 'PID' | 'SMC';

export const ATT_MODE_NAMES: Record<AttMode, string> = {
  OFF: '控制关闭',
  DETUMBLE: '速率阻尼（B-dot）',
  SUN: '对日捕获',
  NADIR: '对地定向',
  INERTIAL: '惯性定向',
  TARGET: '地面目标凝视',
  THRUST: '变轨推力定向',
  SPIN: '自旋稳定',
};

export interface AdcsSettings {
  mode: AttMode;
  law: ControlLaw;
  bandwidth: number; // rad/s 闭环自然频率
  damping: number;
  maxSlewRate: number; // rad/s
  offset: Vec3; // 对地模式下的 roll/pitch/yaw 偏置 rad
  inertialQ: Quat;
  target: { lat: number; lon: number; name: string };
  useEstimator: boolean;
  desatGain: number;
  autoSequence: boolean;
  /** 三轴稳定执行机构：反作用飞轮或控制力矩陀螺（金字塔构型 4 × SGCMG） */
  actuator: Actuator;
  /** 自旋稳定：转速 rad/s、是否启用章动阻尼 */
  spin: { rate: number; nutDamp: boolean };
}

export const defaultAdcsSettings = (): AdcsSettings => ({
  mode: 'DETUMBLE',
  law: 'PD',
  bandwidth: 0.12,
  damping: 0.9,
  maxSlewRate: 1.2 * DEG,
  offset: [0, 0, 0],
  inertialQ: [0, 0, 0, 1],
  target: { lat: 39.9 * DEG, lon: 116.4 * DEG, name: '北京' },
  useEstimator: true,
  desatGain: 0.004,
  autoSequence: true,
  actuator: 'RW',
  spin: { rate: 5 * (2 * Math.PI) / 60, nutDamp: true },
});

export interface RefContext {
  r: Vec3;
  v: Vec3;
  sunDir: Vec3; // 卫星→太阳单位向量（ECI）
  targetEci: Vec3 | null;
  thrustDir: Vec3 | null; // 推力方向（ECI 单位向量）
}

/** 生成参考姿态（本体→ECI） */
export function referenceAttitude(mode: AttMode, s: AdcsSettings, ctx: RefContext, qNow: Quat): Quat {
  switch (mode) {
    case 'NADIR': {
      const b = lvlhBasis(ctx.r, ctx.v);
      let q = qFromBasis(b.x, b.y, b.z);
      if (s.offset[0] || s.offset[1] || s.offset[2]) q = qMul(q, qFromEuler321(s.offset[2], s.offset[1], s.offset[0]));
      return q;
    }
    case 'SUN': {
      // 太阳翼法向（SADA=0 时为 −Z）对日；+Y 尽量垂直于轨道面
      const zb = neg(ctx.sunDir);
      const h = unit(cross(ctx.r, ctx.v));
      let yb = sub(neg(h), scale(zb, dot(neg(h), zb)));
      if (norm(yb) < 1e-3) yb = perpendicular(zb);
      yb = unit(yb);
      const xb = cross(yb, zb);
      return qFromBasis(xb, yb, zb);
    }
    case 'TARGET': {
      if (!ctx.targetEci) return qNow;
      const zb = unit(sub(ctx.targetEci, ctx.r));
      let yb = cross(zb, ctx.v);
      if (norm(yb) < 1e-6) yb = perpendicular(zb);
      yb = unit(yb);
      const xb = cross(yb, zb);
      return qFromBasis(xb, yb, zb);
    }
    case 'THRUST': {
      if (!ctx.thrustDir) return qNow;
      const xb = unit(ctx.thrustDir);
      const nadir = unit(neg(ctx.r));
      let zb = sub(nadir, scale(xb, dot(nadir, xb)));
      if (norm(zb) < 1e-3) zb = perpendicular(xb);
      zb = unit(zb);
      const yb = cross(zb, xb);
      return qFromBasis(xb, yb, zb);
    }
    case 'INERTIAL':
      return s.inertialQ;
    default:
      return qNow;
  }
}

export interface ControlOutput {
  tauCmd: Vec3; // 期望本体控制力矩
  attErr: Vec3; // 姿态误差（rad，本体系小角度近似 / 大角度时为特征轴×角度）
  attErrAngle: number;
  rateErr: Vec3;
}

export class AttitudeController {
  integ: Vec3 = [0, 0, 0];
  reset() {
    this.integ = [0, 0, 0];
  }
  compute(s: AdcsSettings, I: Mat3, q: Quat, w: Vec3, hTot: Vec3, qRef: Quat, wRefBody: Vec3, dt: number, tauMax: number): ControlOutput {
    const qe = qMul(qConj(qRef), q); // 参考 → 本体
    const ang = qAngle(qe);
    let ev = qErrVec(qe);
    // 大角度：特征轴 × 角度（避免 sin 饱和）
    const vn = Math.hypot(qe[0], qe[1], qe[2]);
    if (vn > 1e-9) ev = scale([qe[0], qe[1], qe[2]], ((qe[3] < 0 ? -1 : 1) * ang) / vn);
    const wr = qRotateInv(qe, wRefBody); // 参考角速度变换到本体
    const we = sub(w, wr);
    const Idiag: Vec3 = [I[0], I[4], I[8]];
    const wn = s.bandwidth, z = s.damping;
    const gyro = cross(w, add(mulMV(I, w), hTot)); // 陀螺补偿
    let tau: Vec3;
    if (s.law === 'SMC') {
      const lam = wn * 1.2;
      const sv = add(we, scale(ev, lam));
      const phi = 0.002;
      tau = [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        const sat = clamp(sv[k] / phi, -1, 1);
        tau[k] = -Idiag[k] * lam * we[k] - 0.35 * tauMax * sat - Idiag[k] * wn * wn * 0.5 * ev[k];
      }
      // 大角度时限制滑模面趋近速度
      if (ang > 10 * DEG) {
        const wc = scale(unit(ev), -Math.min(s.maxSlewRate, ang * wn));
        tau = [0, 1, 2].map((k) => 2 * z * wn * Idiag[k] * (wc[k] - we[k])) as Vec3;
      }
    } else {
      // 限速 PD：ω_cmd = −(Kp/Kd) e 限幅，τ = Kd (ω_cmd − ω_e)
      const kratio = wn / (2 * z);
      let wc = scale(ev, -kratio);
      const wcn = norm(wc);
      if (wcn > s.maxSlewRate) wc = scale(wc, s.maxSlewRate / wcn);
      tau = [0, 1, 2].map((k) => 2 * z * wn * Idiag[k] * (wc[k] - we[k])) as Vec3;
      if (s.law === 'PID') {
        if (ang < 5 * DEG) {
          for (let k = 0; k < 3; k++) this.integ[k] = clamp(this.integ[k] + ev[k] * dt, -0.05, 0.05);
        } else this.integ = [0, 0, 0];
        const ki = wn * wn * wn * 0.25;
        for (let k = 0; k < 3; k++) tau[k] -= ki * Idiag[k] * this.integ[k];
      }
    }
    tau = add(tau, gyro);
    return { tauCmd: tau, attErr: ev, attErrAngle: ang, rateErr: we };
  }
}

/** 飞轮伪逆分配：返回各飞轮角动量变化率（本体力矩 = −A ḣ） */
export function allocateWheels(axes: Vec3[], tauCmd: Vec3, h: number[], hMax: number, tauMax: number): { hdot: number[]; saturated: boolean } {
  const n = axes.length;
  // A A^T
  const M = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const a of axes) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) M[i * 3 + j] += a[i] * a[j];
  const d = M[0] * (M[4] * M[8] - M[5] * M[7]) - M[1] * (M[3] * M[8] - M[5] * M[6]) + M[2] * (M[3] * M[7] - M[4] * M[6]);
  const Mi = [
    (M[4] * M[8] - M[5] * M[7]) / d, (M[2] * M[7] - M[1] * M[8]) / d, (M[1] * M[5] - M[2] * M[4]) / d,
    (M[5] * M[6] - M[3] * M[8]) / d, (M[0] * M[8] - M[2] * M[6]) / d, (M[2] * M[3] - M[0] * M[5]) / d,
    (M[3] * M[7] - M[4] * M[6]) / d, (M[1] * M[6] - M[0] * M[7]) / d, (M[0] * M[4] - M[1] * M[3]) / d,
  ];
  const y: Vec3 = [
    -(Mi[0] * tauCmd[0] + Mi[1] * tauCmd[1] + Mi[2] * tauCmd[2]),
    -(Mi[3] * tauCmd[0] + Mi[4] * tauCmd[1] + Mi[5] * tauCmd[2]),
    -(Mi[6] * tauCmd[0] + Mi[7] * tauCmd[1] + Mi[8] * tauCmd[2]),
  ];
  const hdot = axes.map((a) => dot(a, y));
  // 力矩饱和：等比例缩放保持方向
  let k = 1;
  for (const x of hdot) if (Math.abs(x) > tauMax) k = Math.min(k, tauMax / Math.abs(x));
  let saturated = k < 1;
  for (let i = 0; i < n; i++) {
    hdot[i] *= k;
    if ((h[i] >= hMax && hdot[i] > 0) || (h[i] <= -hMax && hdot[i] < 0)) {
      hdot[i] = 0;
      saturated = true;
    }
  }
  return { hdot, saturated };
}

/** 动量卸载磁矩 m = k (h × B)/|B|² */
export function desatDipole(hBody: Vec3, bBody: Vec3, k: number, mMax: number): Vec3 {
  const b2 = dot(bBody, bBody);
  if (b2 < 1e-16) return [0, 0, 0];
  const m = scale(cross(hBody, bBody), k / b2);
  return m.map((x) => clamp(x, -mMax, mMax)) as Vec3;
}

/** B-dot 消旋 */
export function bdotDipole(bDotBody: Vec3, mMax: number): Vec3 {
  return bDotBody.map((x) => -mMax * Math.tanh(x / 4e-8)) as Vec3;
}

export { qRotate };

/* ================= 控制力矩陀螺（CMG）================= */

/** 金字塔构型斜装角 β = 54.73°，四个单框架 CMG 的角动量在三轴上近似各向同性。 */
const BETA = Math.acos(1 / Math.sqrt(3));

/** 各 CMG 转子角动量方向（本体系），δ 为框架角。 */
export function cmgMomentum(delta: number[], h0: number): Vec3 {
  const cb = Math.cos(BETA), sb = Math.sin(BETA);
  const [d1, d2, d3, d4] = delta;
  return [
    h0 * (-cb * Math.sin(d1) - Math.cos(d2) + cb * Math.sin(d3) + Math.cos(d4)),
    h0 * (Math.cos(d1) - cb * Math.sin(d2) - Math.cos(d3) + cb * Math.sin(d4)),
    h0 * sb * (Math.sin(d1) + Math.sin(d2) + Math.sin(d3) + Math.sin(d4)),
  ];
}

/** 雅可比 A = ∂H/∂δ（3×4，按列存放） */
export function cmgJacobian(delta: number[], h0: number): Vec3[] {
  const cb = Math.cos(BETA), sb = Math.sin(BETA);
  const [d1, d2, d3, d4] = delta;
  return [
    [-h0 * cb * Math.cos(d1), -h0 * Math.sin(d1), h0 * sb * Math.cos(d1)],
    [h0 * Math.sin(d2), -h0 * cb * Math.cos(d2), h0 * sb * Math.cos(d2)],
    [h0 * cb * Math.cos(d3), h0 * Math.sin(d3), h0 * sb * Math.cos(d3)],
    [-h0 * Math.sin(d4), h0 * cb * Math.cos(d4), h0 * sb * Math.cos(d4)],
  ];
}

/**
 * 奇异鲁棒（SR）操纵律：δ̇ = Aᵀ (A Aᵀ + λ E)⁻¹ Ḣ，Ḣ = −τ。
 * λ 随奇异度量 m = √det(A Aᵀ)/h0³ 减小而指数增大；E 为非对角扰动矩阵，帮助逃离内部奇异。
 */
export function cmgSteer(delta: number[], h0: number, tauCmd: Vec3, rateMax: number, t: number) {
  const A = cmgJacobian(delta, h0);
  const M = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const a of A) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) M[i * 3 + j] += a[i] * a[j];
  const det0 = M[0] * (M[4] * M[8] - M[5] * M[7]) - M[1] * (M[3] * M[8] - M[5] * M[6]) + M[2] * (M[3] * M[7] - M[4] * M[6]);
  const m = Math.sqrt(Math.max(0, det0)) / h0 ** 3;
  const lam = 0.01 * h0 * h0 * Math.exp(-10 * m);
  const e1 = 0.01 * Math.sin(0.5 * t), e2 = 0.01 * Math.sin(0.5 * t + Math.PI / 2), e3 = 0.01 * Math.sin(0.5 * t + Math.PI);
  const E = [1, e3, e2, e3, 1, e1, e2, e1, 1];
  for (let k = 0; k < 9; k++) M[k] += lam * E[k];
  const d = M[0] * (M[4] * M[8] - M[5] * M[7]) - M[1] * (M[3] * M[8] - M[5] * M[6]) + M[2] * (M[3] * M[7] - M[4] * M[6]);
  const Mi = [
    (M[4] * M[8] - M[5] * M[7]) / d, (M[2] * M[7] - M[1] * M[8]) / d, (M[1] * M[5] - M[2] * M[4]) / d,
    (M[5] * M[6] - M[3] * M[8]) / d, (M[0] * M[8] - M[2] * M[6]) / d, (M[2] * M[3] - M[0] * M[5]) / d,
    (M[3] * M[7] - M[4] * M[6]) / d, (M[1] * M[6] - M[0] * M[7]) / d, (M[0] * M[4] - M[1] * M[3]) / d,
  ];
  const hd: Vec3 = neg(tauCmd);
  const y: Vec3 = [Mi[0] * hd[0] + Mi[1] * hd[1] + Mi[2] * hd[2], Mi[3] * hd[0] + Mi[4] * hd[1] + Mi[5] * hd[2], Mi[6] * hd[0] + Mi[7] * hd[1] + Mi[8] * hd[2]];
  const rate = A.map((a) => dot(a, y));
  let k = 1;
  for (const x of rate) if (Math.abs(x) > rateMax) k = Math.min(k, rateMax / Math.abs(x));
  const ddot = rate.map((x) => x * k);
  // 实际输出力矩 τ = −A δ̇
  const tau: Vec3 = [0, 0, 0];
  for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) tau[j] -= A[i][j] * ddot[i];
  return { ddot, tau, sing: m, saturated: k < 1 };
}
