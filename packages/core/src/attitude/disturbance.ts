/**
 * 环境力 / 力矩（本体系）：
 *  - 重力梯度力矩 τ = 3μ/r³ · r̂_b × (I r̂_b)
 *  - 气动：面元模型，自由分子流 F = −½ρ v² Cd A cosθ v̂（仅迎流面）
 *  - 太阳光压：面元吸收 + 镜面/漫反射（Cr 等效），受地影因子缩放
 *  - 剩磁力矩 τ = m_res × B
 * 力同时作用于轨道（姿态相关的阻力 / 光压即轨道—姿态耦合项）。
 */
import { MU_EARTH, P_SRP_1AU, AU } from '../constants';
import { Mat3, Vec3, cross, dot, mulMV, norm } from '../math';
import { Facet } from '../vehicle/spacecraft';

export function gravityGradientTorque(rBody: Vec3, I: Mat3): Vec3 {
  const rn = norm(rBody);
  const u: Vec3 = [rBody[0] / rn, rBody[1] / rn, rBody[2] / rn];
  const k = (3 * MU_EARTH) / (rn * rn * rn);
  const Iu = mulMV(I, u);
  const c = cross(u, Iu);
  return [k * c[0], k * c[1], k * c[2]];
}

export interface FT {
  force: Vec3; // 本体系 N
  torque: Vec3; // 本体系 N·m
}

/** vRelBody：大气相对速度（本体系） */
export function aeroForceTorque(fs: Facet[], vRelBody: Vec3, rho: number, cd: number, cpBias: Vec3): FT {
  const vn = norm(vRelBody);
  const out: FT = { force: [0, 0, 0], torque: [0, 0, 0] };
  if (vn < 1e-6 || rho <= 0) return out;
  const u: Vec3 = [vRelBody[0] / vn, vRelBody[1] / vn, vRelBody[2] / vn];
  const q = 0.5 * rho * vn * vn;
  for (const f of fs) {
    const c = dot(f.n, u);
    if (c <= 0) continue;
    const mag = q * cd * f.area * c;
    const F: Vec3 = [-mag * u[0], -mag * u[1], -mag * u[2]];
    const arm: Vec3 = [f.c[0] + cpBias[0], f.c[1] + cpBias[1], f.c[2] + cpBias[2]];
    const t = cross(arm, F);
    out.force[0] += F[0]; out.force[1] += F[1]; out.force[2] += F[2];
    out.torque[0] += t[0]; out.torque[1] += t[1]; out.torque[2] += t[2];
  }
  return out;
}

/** sunBody：卫星→太阳单位向量（本体系），dist：日距 m，illum：光照因子 */
export function srpForceTorque(fs: Facet[], sunBody: Vec3, dist: number, illum: number, cr: number, cpBias: Vec3): FT {
  const out: FT = { force: [0, 0, 0], torque: [0, 0, 0] };
  if (illum <= 0) return out;
  const P = P_SRP_1AU * (AU / dist) ** 2 * illum;
  const rs = cr - 1; // 等效反射率（Cr = 1 + ρs）
  for (const f of fs) {
    const c = dot(f.n, sunBody);
    if (c <= 0) continue;
    const a = P * f.area * c;
    // 吸收 + 漫反射沿 −s，镜面反射沿 −n
    const ks = a * (1 - rs);
    const kn = a * (2 * rs * c + (2 / 3) * 0.1);
    const F: Vec3 = [-ks * sunBody[0] - kn * f.n[0], -ks * sunBody[1] - kn * f.n[1], -ks * sunBody[2] - kn * f.n[2]];
    const arm: Vec3 = [f.c[0] + cpBias[0] * 0.5, f.c[1] + cpBias[1] * 0.5, f.c[2] + cpBias[2] * 0.5];
    const t = cross(arm, F);
    out.force[0] += F[0]; out.force[1] += F[1]; out.force[2] += F[2];
    out.torque[0] += t[0]; out.torque[1] += t[1]; out.torque[2] += t[2];
  }
  return out;
}

export function magneticTorque(dipoleBody: Vec3, bBody: Vec3): Vec3 {
  return cross(dipoleBody, bBody);
}
