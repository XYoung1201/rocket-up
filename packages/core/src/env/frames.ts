/**
 * 时间与坐标系：
 *  - ECI：真赤道真春分点近似惯性系（忽略岁差章动，仿真时长内误差可忽略）
 *  - ECEF：地固系，由格林尼治恒星时 GMST 绕 Z 旋转
 *  - 大地坐标：WGS-84 椭球
 *  - LVLH / ENU / RTN 局部坐标系
 */
import { E2_EARTH, JD_J2000, OMEGA_EARTH, R_EARTH, SEC_PER_DAY } from '../constants';
import { Vec3, cross, unit, wrap2Pi, norm, dot, scale, add, neg, Mat3, fromColumns } from '../math';

/** 公历日期 → 儒略日（UTC） */
export function julianDate(y: number, mo: number, d: number, h = 0, mi = 0, s = 0): number {
  if (mo <= 2) {
    y -= 1;
    mo += 12;
  }
  const A = Math.floor(y / 100);
  const B = 2 - A + Math.floor(A / 4);
  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (mo + 1)) + d + B - 1524.5 + (h + mi / 60 + s / 3600) / 24;
}
export function jdFromUnixMs(ms: number) {
  return ms / 86400000 + 2440587.5;
}
export function unixMsFromJd(jd: number) {
  return (jd - 2440587.5) * 86400000;
}

/** IAU-1982 格林尼治平恒星时（rad） */
export function gmst(jdUt1: number): number {
  const T = (jdUt1 - JD_J2000) / 36525;
  const sec =
    67310.54841 + (876600 * 3600 + 8640184.812866) * T + 0.093104 * T * T - 6.2e-6 * T * T * T;
  return wrap2Pi(((sec % SEC_PER_DAY) / SEC_PER_DAY) * 2 * Math.PI);
}

export function eciToEcef(r: Vec3, theta: number): Vec3 {
  const c = Math.cos(theta), s = Math.sin(theta);
  return [c * r[0] + s * r[1], -s * r[0] + c * r[1], r[2]];
}
export function ecefToEci(r: Vec3, theta: number): Vec3 {
  const c = Math.cos(theta), s = Math.sin(theta);
  return [c * r[0] - s * r[1], s * r[0] + c * r[1], r[2]];
}

export interface Geodetic {
  lat: number; // rad
  lon: number; // rad
  alt: number; // m（椭球高）
}

export function geodeticToEcef(lat: number, lon: number, alt: number): Vec3 {
  const sl = Math.sin(lat), cl = Math.cos(lat);
  const N = R_EARTH / Math.sqrt(1 - E2_EARTH * sl * sl);
  return [(N + alt) * cl * Math.cos(lon), (N + alt) * cl * Math.sin(lon), (N * (1 - E2_EARTH) + alt) * sl];
}

/** ECEF → 大地坐标（Bowring 迭代，亚毫米精度） */
export function ecefToGeodetic(r: Vec3): Geodetic {
  const [x, y, z] = r;
  const p = Math.hypot(x, y);
  const lon = Math.atan2(y, x);
  if (p < 1e-6) return { lat: Math.sign(z) * Math.PI / 2, lon, alt: Math.abs(z) - R_EARTH * Math.sqrt(1 - E2_EARTH) };
  let lat = Math.atan2(z, p * (1 - E2_EARTH));
  let alt = 0;
  for (let i = 0; i < 5; i++) {
    const sl = Math.sin(lat);
    const N = R_EARTH / Math.sqrt(1 - E2_EARTH * sl * sl);
    alt = p / Math.cos(lat) - N;
    lat = Math.atan2(z, p * (1 - (E2_EARTH * N) / (N + alt)));
  }
  return { lat, lon, alt };
}

export function eciToGeodetic(r: Vec3, theta: number): Geodetic {
  return ecefToGeodetic(eciToEcef(r, theta));
}

/** 大气（与地球共转）相对速度 v - ω×r */
export function airRelativeVelocity(r: Vec3, v: Vec3): Vec3 {
  return [v[0] + OMEGA_EARTH * r[1], v[1] - OMEGA_EARTH * r[0], v[2]];
}

/** ENU 基（ECEF 表示） */
export function enuBasis(lat: number, lon: number): { e: Vec3; n: Vec3; u: Vec3 } {
  const sl = Math.sin(lat), cl = Math.cos(lat), so = Math.sin(lon), co = Math.cos(lon);
  return { e: [-so, co, 0], n: [-sl * co, -sl * so, cl], u: [cl * co, cl * so, sl] };
}

/** LVLH 基（惯性系表示）：x 沿迹（≈速度），y = -轨道法向，z 指地心（天底） */
export function lvlhBasis(r: Vec3, v: Vec3): { x: Vec3; y: Vec3; z: Vec3 } {
  const z = unit(neg(r));
  const h = cross(r, v);
  const y = unit(neg(h));
  const x = cross(y, z);
  return { x, y, z };
}
/** LVLH → 惯性 的旋转矩阵（列为 LVLH 轴） */
export function lvlhMatrix(r: Vec3, v: Vec3): Mat3 {
  const b = lvlhBasis(r, v);
  return fromColumns(b.x, b.y, b.z);
}
/** RTN（径向 R、横向 T、法向 N） */
export function rtnBasis(r: Vec3, v: Vec3): { R: Vec3; T: Vec3; N: Vec3 } {
  const R = unit(r);
  const N = unit(cross(r, v));
  const T = cross(N, R);
  return { R, T, N };
}

/** 站心 方位/俯仰/斜距 */
export function lookAngles(stationEcef: Vec3, lat: number, lon: number, satEcef: Vec3) {
  const d: Vec3 = [satEcef[0] - stationEcef[0], satEcef[1] - stationEcef[1], satEcef[2] - stationEcef[2]];
  const b = enuBasis(lat, lon);
  const e = dot(d, b.e), n = dot(d, b.n), u = dot(d, b.u);
  const range = norm(d);
  return { az: wrap2Pi(Math.atan2(e, n)), el: Math.asin(u / range), range };
}

export { add, scale };
