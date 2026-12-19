/**
 * 乘性扩展卡尔曼滤波（MEKF）：陀螺 + 星敏感器
 * 误差状态 x = [δθ(本体系小角度), δb(陀螺零偏)]，6 维。
 * 陀螺模型：ω_m = ω + b + η_v，ḃ = η_u（Farrenkopf 模型）
 */
import { Quat, Vec3, qConj, qIntegrate, qMul, qNormalize, Rng } from '../math';

type M6 = Float64Array; // 6×6 行主序

const I6 = () => {
  const m = new Float64Array(36);
  for (let i = 0; i < 6; i++) m[i * 7] = 1;
  return m;
};

export class GyroModel {
  bias: Vec3;
  constructor(private rng: Rng, private arw: number, private biasRw: number, bias0: number) {
    this.bias = rng.gauss3(bias0);
  }
  measure(w: Vec3, dt: number): Vec3 {
    const sq = Math.sqrt(dt);
    for (let k = 0; k < 3; k++) this.bias[k] += this.biasRw * sq * this.rng.gauss();
    const sv = this.arw / Math.sqrt(Math.max(dt, 1e-3));
    return [w[0] + this.bias[0] + sv * this.rng.gauss(), w[1] + this.bias[1] + sv * this.rng.gauss(), w[2] + this.bias[2] + sv * this.rng.gauss()];
  }
}

export class Mekf {
  q: Quat;
  b: Vec3 = [0, 0, 0];
  P: M6;
  wEst: Vec3 = [0, 0, 0];
  lastResidual = 0;
  updates = 0;
  constructor(q0: Quat, private arw: number, private biasRw: number, attSigma0 = 0.05, biasSigma0 = 1e-4) {
    this.q = [...q0] as Quat;
    this.P = new Float64Array(36);
    for (let i = 0; i < 3; i++) {
      this.P[i * 7] = attSigma0 * attSigma0;
      this.P[(i + 3) * 7] = biasSigma0 * biasSigma0;
    }
  }

  reset(q0: Quat, attSigma = 0.05) {
    this.q = [...q0] as Quat;
    this.P.fill(0);
    for (let i = 0; i < 3; i++) {
      this.P[i * 7] = attSigma * attSigma;
      this.P[(i + 3) * 7] = Math.max(this.P[(i + 3) * 7], 1e-8);
    }
  }

  propagate(wMeas: Vec3, dt: number) {
    const w: Vec3 = [wMeas[0] - this.b[0], wMeas[1] - this.b[1], wMeas[2] - this.b[2]];
    this.wEst = w;
    this.q = qIntegrate(this.q, w, dt);
    // Φ = I + F dt，F = [[-[w×], -I],[0,0]]
    const Phi = I6();
    const S = [0, -w[2], w[1], w[2], 0, -w[0], -w[1], w[0], 0];
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) Phi[i * 6 + j] -= S[i * 3 + j] * dt;
      Phi[i * 6 + 3 + i] = -dt;
    }
    const tmp = new Float64Array(36);
    const P = this.P;
    for (let i = 0; i < 6; i++)
      for (let j = 0; j < 6; j++) {
        let s = 0;
        for (let k = 0; k < 6; k++) s += Phi[i * 6 + k] * P[k * 6 + j];
        tmp[i * 6 + j] = s;
      }
    for (let i = 0; i < 6; i++)
      for (let j = 0; j < 6; j++) {
        let s = 0;
        for (let k = 0; k < 6; k++) s += tmp[i * 6 + k] * Phi[j * 6 + k];
        P[i * 6 + j] = s;
      }
    const qv = this.arw * this.arw * dt + 1e-14 * dt;
    const qu = this.biasRw * this.biasRw * dt;
    for (let i = 0; i < 3; i++) {
      P[i * 7] += qv;
      P[(i + 3) * 7] += qu;
    }
  }

  /** 星敏感器四元数量测（本体→惯性），sigma: 三轴噪声 */
  update(qMeas: Quat, sigma: Vec3) {
    const dq = qMul(qConj(this.q), qMeas);
    const s = dq[3] < 0 ? -2 : 2;
    const z = [dq[0] * s, dq[1] * s, dq[2] * s];
    const P = this.P;
    // S = P[0:3,0:3] + R
    const Sm = [
      P[0] + sigma[0] ** 2, P[1], P[2],
      P[6], P[7] + sigma[1] ** 2, P[8],
      P[12], P[13], P[14] + sigma[2] ** 2,
    ];
    const d = Sm[0] * (Sm[4] * Sm[8] - Sm[5] * Sm[7]) - Sm[1] * (Sm[3] * Sm[8] - Sm[5] * Sm[6]) + Sm[2] * (Sm[3] * Sm[7] - Sm[4] * Sm[6]);
    if (!isFinite(d) || Math.abs(d) < 1e-300) return;
    const Si = [
      (Sm[4] * Sm[8] - Sm[5] * Sm[7]) / d, (Sm[2] * Sm[7] - Sm[1] * Sm[8]) / d, (Sm[1] * Sm[5] - Sm[2] * Sm[4]) / d,
      (Sm[5] * Sm[6] - Sm[3] * Sm[8]) / d, (Sm[0] * Sm[8] - Sm[2] * Sm[6]) / d, (Sm[2] * Sm[3] - Sm[0] * Sm[5]) / d,
      (Sm[3] * Sm[7] - Sm[4] * Sm[6]) / d, (Sm[1] * Sm[6] - Sm[0] * Sm[7]) / d, (Sm[0] * Sm[4] - Sm[1] * Sm[3]) / d,
    ];
    // K = P[:,0:3] S^-1  (6×3)
    const K = new Float64Array(18);
    for (let i = 0; i < 6; i++)
      for (let j = 0; j < 3; j++) K[i * 3 + j] = P[i * 6] * Si[j] + P[i * 6 + 1] * Si[3 + j] + P[i * 6 + 2] * Si[6 + j];
    const dx = new Float64Array(6);
    for (let i = 0; i < 6; i++) dx[i] = K[i * 3] * z[0] + K[i * 3 + 1] * z[1] + K[i * 3 + 2] * z[2];
    this.q = qNormalize(qMul(this.q, [dx[0] / 2, dx[1] / 2, dx[2] / 2, 1]));
    this.b = [this.b[0] + dx[3], this.b[1] + dx[4], this.b[2] + dx[5]];
    // P = (I - K H) P，H = [I 0]
    const Pn = new Float64Array(36);
    for (let i = 0; i < 6; i++)
      for (let j = 0; j < 6; j++) Pn[i * 6 + j] = P[i * 6 + j] - (K[i * 3] * P[j] + K[i * 3 + 1] * P[6 + j] + K[i * 3 + 2] * P[12 + j]);
    // 对称化
    for (let i = 0; i < 6; i++)
      for (let j = i + 1; j < 6; j++) {
        const a = 0.5 * (Pn[i * 6 + j] + Pn[j * 6 + i]);
        Pn[i * 6 + j] = Pn[j * 6 + i] = a;
      }
    this.P = Pn;
    this.lastResidual = Math.hypot(z[0], z[1], z[2]);
    this.updates++;
  }

  /** 3σ 姿态不确定度 rad */
  attSigma(): Vec3 {
    return [Math.sqrt(Math.max(0, this.P[0])), Math.sqrt(Math.max(0, this.P[7])), Math.sqrt(Math.max(0, this.P[14]))];
  }
  biasSigma(): Vec3 {
    return [Math.sqrt(Math.max(0, this.P[21])), Math.sqrt(Math.max(0, this.P[28])), Math.sqrt(Math.max(0, this.P[35]))];
  }
}
