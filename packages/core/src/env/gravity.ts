/**
 * 引力模型：中心引力 + J2/J3/J4 带谐项（WGS-84/EGM2008 系数）+ 日月第三体摄动。
 * 带谐项绕地轴对称，可在 ECI 中直接计算。
 */
import { J2, J3, J4, MU_EARTH, R_EARTH, MU_SUN, MU_MOON } from '../constants';
import { Vec3 } from '../math';

export interface GravityOptions {
  j2: boolean;
  j3j4: boolean;
}

export function gravityAccel(r: Vec3, opt: GravityOptions = { j2: true, j3j4: true }): Vec3 {
  const [x, y, z] = r;
  const r2 = x * x + y * y + z * z;
  const rn = Math.sqrt(r2);
  const r3 = r2 * rn;
  let ax = (-MU_EARTH * x) / r3;
  let ay = (-MU_EARTH * y) / r3;
  let az = (-MU_EARTH * z) / r3;
  if (!opt.j2) return [ax, ay, az];
  const z2r2 = (z * z) / r2;
  const r5 = r3 * r2;
  const k2 = (-1.5 * J2 * MU_EARTH * R_EARTH * R_EARTH) / r5;
  ax += k2 * x * (1 - 5 * z2r2);
  ay += k2 * y * (1 - 5 * z2r2);
  az += k2 * z * (3 - 5 * z2r2);
  if (!opt.j3j4) return [ax, ay, az];
  const r7 = r5 * r2;
  const k3 = (-2.5 * J3 * MU_EARTH * R_EARTH ** 3) / r7;
  const t3 = 3 * z - (7 * z * z * z) / r2;
  ax += k3 * x * t3;
  ay += k3 * y * t3;
  az += k3 * (6 * z * z - (7 * z * z * z * z) / r2 - 0.6 * r2);
  const k4 = (1.875 * J4 * MU_EARTH * R_EARTH ** 4) / r7;
  const z4r4 = z2r2 * z2r2;
  const t4 = 1 - 14 * z2r2 + 21 * z4r4;
  ax += k4 * x * t4;
  ay += k4 * y * t4;
  az += k4 * z * (5 - (70 / 3) * z2r2 + 21 * z4r4);
  return [ax, ay, az];
}

/** 第三体摄动（Battin 形式的直接差分，对日月距离足够稳定） */
export function thirdBodyAccel(r: Vec3, rBody: Vec3, mu: number): Vec3 {
  const d: Vec3 = [rBody[0] - r[0], rBody[1] - r[1], rBody[2] - r[2]];
  const dn = Math.hypot(d[0], d[1], d[2]);
  const bn = Math.hypot(rBody[0], rBody[1], rBody[2]);
  const d3 = dn * dn * dn, b3 = bn * bn * bn;
  return [mu * (d[0] / d3 - rBody[0] / b3), mu * (d[1] / d3 - rBody[1] / b3), mu * (d[2] / d3 - rBody[2] / b3)];
}

export const sunThirdBody = (r: Vec3, rSun: Vec3) => thirdBodyAccel(r, rSun, MU_SUN);
export const moonThirdBody = (r: Vec3, rMoon: Vec3) => thirdBodyAccel(r, rMoon, MU_MOON);

/** 重力梯度矩阵中用到的局部引力加速度大小（地表附近） */
export function localGravity(rn: number) {
  return MU_EARTH / (rn * rn);
}
