/**
 * 地磁场：IGRF-14（2025.0 历元）一阶系数的倾斜偶极子模型。
 * B(r) = (Re/r)^3 · [3(m·r̂)r̂ − m]，m = (g11, h11, g10) nT（ECEF）
 */
import { R_EARTH } from '../constants';
import { Vec3 } from '../math';
import { ecefToEci, eciToEcef } from './frames';

const G10 = -29350.0, G11 = -1410.3, H11 = 4545.5; // nT
const M_ECEF: Vec3 = [G11, H11, G10];

/** 返回 ECI 中的磁场（单位 T） */
export function magneticFieldEci(rEci: Vec3, theta: number): Vec3 {
  const r = eciToEcef(rEci, theta);
  const rn = Math.hypot(r[0], r[1], r[2]);
  const u: Vec3 = [r[0] / rn, r[1] / rn, r[2] / rn];
  const k = (R_EARTH / rn) ** 3 * 1e-9;
  const md = M_ECEF[0] * u[0] + M_ECEF[1] * u[1] + M_ECEF[2] * u[2];
  const b: Vec3 = [k * (3 * md * u[0] - M_ECEF[0]), k * (3 * md * u[1] - M_ECEF[1]), k * (3 * md * u[2] - M_ECEF[2])];
  return ecefToEci(b, theta);
}
