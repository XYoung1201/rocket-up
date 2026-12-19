/** 经典轨道根数 ⇄ 状态向量，开普勒方程，近地点/远地点等派生量 */
import { MU_EARTH, R_EARTH } from '../constants';
import { Vec3, cross, dot, norm, wrap2Pi, clamp } from '../math';

export interface Elements {
  a: number; // 半长轴 m（双曲为负）
  e: number;
  i: number; // rad
  raan: number;
  argp: number;
  nu: number; // 真近点角
  M: number; // 平近点角
  period: number; // s（非闭合轨道为 Infinity）
  rp: number; // 近地点地心距
  ra: number; // 远地点地心距
  hp: number; // 近地点高度（相对赤道半径）
  ha: number;
  energy: number;
  h: number; // 比角动量大小
  argLat: number; // 纬度幅角 u = ω + ν
}

export function rvToElements(r: Vec3, v: Vec3, mu = MU_EARTH): Elements {
  const rn = norm(r), vn = norm(v);
  const hv = cross(r, v);
  const h = norm(hv);
  const nv: Vec3 = [-hv[1], hv[0], 0];
  const nn = norm(nv);
  const rv = dot(r, v);
  const ev: Vec3 = [
    ((vn * vn - mu / rn) * r[0] - rv * v[0]) / mu,
    ((vn * vn - mu / rn) * r[1] - rv * v[1]) / mu,
    ((vn * vn - mu / rn) * r[2] - rv * v[2]) / mu,
  ];
  const e = norm(ev);
  const energy = (vn * vn) / 2 - mu / rn;
  const a = Math.abs(energy) > 1e-12 ? -mu / (2 * energy) : Infinity;
  const i = Math.acos(clamp(hv[2] / h, -1, 1));
  let raan = nn > 1e-9 ? Math.acos(clamp(nv[0] / nn, -1, 1)) : 0;
  if (nv[1] < 0) raan = 2 * Math.PI - raan;
  let argp = 0;
  if (nn > 1e-9 && e > 1e-9) {
    argp = Math.acos(clamp(dot(nv, ev) / (nn * e), -1, 1));
    if (ev[2] < 0) argp = 2 * Math.PI - argp;
  } else if (e > 1e-9) {
    argp = wrap2Pi(Math.atan2(ev[1], ev[0]));
  }
  let nu = 0;
  if (e > 1e-9) {
    nu = Math.acos(clamp(dot(ev, r) / (e * rn), -1, 1));
    if (rv < 0) nu = 2 * Math.PI - nu;
  } else if (nn > 1e-9) {
    nu = Math.acos(clamp(dot(nv, r) / (nn * rn), -1, 1));
    if (r[2] < 0) nu = 2 * Math.PI - nu;
  } else {
    nu = wrap2Pi(Math.atan2(r[1], r[0]));
  }
  let argLat = 0;
  if (nn > 1e-9) {
    argLat = Math.acos(clamp(dot(nv, r) / (nn * rn), -1, 1));
    if (r[2] < 0) argLat = 2 * Math.PI - argLat;
  } else argLat = wrap2Pi(argp + nu);
  let M = 0;
  if (e < 1) {
    const E = 2 * Math.atan2(Math.sqrt(1 - e) * Math.sin(nu / 2), Math.sqrt(1 + e) * Math.cos(nu / 2));
    M = wrap2Pi(E - e * Math.sin(E));
  }
  const rp = a * (1 - e);
  const ra = e < 1 ? a * (1 + e) : Infinity;
  const period = e < 1 && a > 0 ? 2 * Math.PI * Math.sqrt((a * a * a) / mu) : Infinity;
  return { a, e, i, raan, argp, nu, M, period, rp, ra, hp: rp - R_EARTH, ha: ra - R_EARTH, energy, h, argLat };
}

export function solveKepler(M: number, e: number): number {
  let E = e < 0.8 ? M : Math.PI;
  for (let k = 0; k < 30; k++) {
    const f = E - e * Math.sin(E) - M;
    const d = f / (1 - e * Math.cos(E));
    E -= d;
    if (Math.abs(d) < 1e-14) break;
  }
  return E;
}

export function elementsToRv(a: number, e: number, i: number, raan: number, argp: number, nu: number, mu = MU_EARTH) {
  const p = a * (1 - e * e);
  const rn = p / (1 + e * Math.cos(nu));
  const xp = rn * Math.cos(nu), yp = rn * Math.sin(nu);
  const k = Math.sqrt(mu / p);
  const vxp = -k * Math.sin(nu), vyp = k * (e + Math.cos(nu));
  const cO = Math.cos(raan), sO = Math.sin(raan), cw = Math.cos(argp), sw = Math.sin(argp), ci = Math.cos(i), si = Math.sin(i);
  const R11 = cO * cw - sO * sw * ci, R12 = -cO * sw - sO * cw * ci;
  const R21 = sO * cw + cO * sw * ci, R22 = -sO * sw + cO * cw * ci;
  const R31 = sw * si, R32 = cw * si;
  const r: Vec3 = [R11 * xp + R12 * yp, R21 * xp + R22 * yp, R31 * xp + R32 * yp];
  const v: Vec3 = [R11 * vxp + R12 * vyp, R21 * vxp + R22 * vyp, R31 * vxp + R32 * vyp];
  return { r, v };
}

export function trueFromMean(M: number, e: number) {
  const E = solveKepler(M, e);
  return 2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(E / 2), Math.sqrt(1 - e) * Math.cos(E / 2));
}

/** 从当前真近点角到目标真近点角的飞行时间（椭圆） */
export function timeToTrueAnomaly(el: Elements, nuTarget: number, mu = MU_EARTH): number {
  const e = el.e;
  const Mt = (() => {
    const E = 2 * Math.atan2(Math.sqrt(1 - e) * Math.sin(nuTarget / 2), Math.sqrt(1 + e) * Math.cos(nuTarget / 2));
    return wrap2Pi(E - e * Math.sin(E));
  })();
  const n = Math.sqrt(mu / (el.a * el.a * el.a));
  return wrap2Pi(Mt - el.M) / n;
}

/** 太阳同步轨道所需倾角 */
export function sunSyncInclination(alt: number, e = 0) {
  const a = R_EARTH + alt;
  const n = Math.sqrt(MU_EARTH / a ** 3);
  const rate = (2 * Math.PI) / (365.2422 * 86400);
  const cosi = -rate / (1.5 * n * 1.08262668e-3 * (R_EARTH / (a * (1 - e * e))) ** 2);
  return Math.acos(clamp(cosi, -1, 1));
}

/** J2 引起的升交点赤经与近地点幅角长期漂移率 rad/s */
export function j2SecularRates(a: number, e: number, i: number) {
  const n = Math.sqrt(MU_EARTH / a ** 3);
  const p = a * (1 - e * e);
  const k = 1.5 * n * 1.08262668e-3 * (R_EARTH / p) ** 2;
  return { raanDot: -k * Math.cos(i), argpDot: k * (2 - 2.5 * Math.sin(i) ** 2) };
}
