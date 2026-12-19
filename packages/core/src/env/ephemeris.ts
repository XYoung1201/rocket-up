/**
 * 日月低精度星历（Montenbruck & Gill, Satellite Orbits §3.3.2）
 * 太阳位置误差约 0.1%，月球约数百 km，对第三体摄动和光照计算足够。
 * 另含锥形地影模型（本影 / 半影）。
 */
import { AU, JD_J2000, R_EARTH, R_SUN } from '../constants';
import { DEG, Vec3, dot, norm } from '../math';

const EPS = 23.43929111 * DEG;

/** 太阳 ECI 位置 m（输入 TT 儒略日，近似可直接用 UTC） */
export function sunPosition(jd: number): Vec3 {
  const T = (jd - JD_J2000) / 36525;
  const M = (357.5256 + 35999.049 * T) * DEG;
  const L = (282.94 + 1.3972 * 0) * DEG + M + (6892 / 3600) * DEG * Math.sin(M) + (72 / 3600) * DEG * Math.sin(2 * M) + 1.3972 * T * DEG;
  const r = (149.619e9 - 2.499e9 * Math.cos(M) - 0.021e9 * Math.cos(2 * M));
  const x = r * Math.cos(L), y = r * Math.sin(L);
  return [x, y * Math.cos(EPS), y * Math.sin(EPS)];
}

/** 月球 ECI 位置 m */
export function moonPosition(jd: number): Vec3 {
  const T = (jd - JD_J2000) / 36525;
  const L0 = (218.31617 + 481267.88088 * T - 1.3972 * T) * DEG;
  const l = (134.96292 + 477198.86753 * T) * DEG;
  const lp = (357.52543 + 35999.04944 * T) * DEG;
  const F = (93.27283 + 483202.01873 * T) * DEG;
  const D = (297.85027 + 445267.11135 * T) * DEG;
  const as = DEG / 3600;
  const lon =
    L0 +
    as *
      (22640 * Math.sin(l) + 769 * Math.sin(2 * l) - 4586 * Math.sin(l - 2 * D) + 2370 * Math.sin(2 * D) -
        668 * Math.sin(lp) - 412 * Math.sin(2 * F) - 212 * Math.sin(2 * l - 2 * D) - 206 * Math.sin(l + lp - 2 * D) +
        192 * Math.sin(l + 2 * D) - 165 * Math.sin(lp - 2 * D) + 148 * Math.sin(l - lp) - 125 * Math.sin(D) -
        110 * Math.sin(l + lp) - 55 * Math.sin(2 * F - 2 * D));
  const lat =
    as *
    (18520 * Math.sin(F + lon - L0 + as * (412 * Math.sin(2 * F) + 541 * Math.sin(lp))) - 526 * Math.sin(F - 2 * D) +
      44 * Math.sin(l + F - 2 * D) - 31 * Math.sin(-l + F - 2 * D) - 25 * Math.sin(-2 * l + F) -
      23 * Math.sin(lp + F - 2 * D) + 21 * Math.sin(-l + F) + 11 * Math.sin(-lp + F - 2 * D));
  const r = 385000e3 - 20905e3 * Math.cos(l) - 3699e3 * Math.cos(2 * D - l) - 2956e3 * Math.cos(2 * D) - 570e3 * Math.cos(2 * l) +
    246e3 * Math.cos(2 * l - 2 * D) - 205e3 * Math.cos(lp - 2 * D) - 171e3 * Math.cos(l + 2 * D) - 152e3 * Math.cos(l + lp - 2 * D);
  const xe = r * Math.cos(lon) * Math.cos(lat);
  const ye = r * Math.sin(lon) * Math.cos(lat);
  const ze = r * Math.sin(lat);
  return [xe, ye * Math.cos(EPS) - ze * Math.sin(EPS), ye * Math.sin(EPS) + ze * Math.cos(EPS)];
}

/**
 * 锥形地影：返回光照因子 0（本影）… 1（全日照），半影区按视圆盘重叠面积计算。
 */
export function illumination(r: Vec3, rSun: Vec3): number {
  const s: Vec3 = [rSun[0] - r[0], rSun[1] - r[1], rSun[2] - r[2]];
  const sn = norm(s);
  const rn = norm(r);
  const a = Math.asin(Math.min(1, R_SUN / sn)); // 太阳视半径
  const b = Math.asin(Math.min(1, R_EARTH / rn)); // 地球视半径
  const c = Math.acos(Math.max(-1, Math.min(1, -dot(r, s) / (rn * sn)))); // 两圆盘中心角距
  if (c >= a + b) return 1;
  if (c <= b - a) return 0;
  if (c <= a - b) return 1 - (b * b) / (a * a);
  const x = (c * c + a * a - b * b) / (2 * c);
  const y = Math.sqrt(Math.max(0, a * a - x * x));
  const A = a * a * Math.acos(x / a) + b * b * Math.acos((c - x) / b) - c * y;
  return 1 - A / (Math.PI * a * a);
}

export const AU_M = AU;
