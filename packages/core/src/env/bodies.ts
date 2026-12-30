/**
 * 可着陆天体：月球、火星与水星的物理参数、自转、地心位置，以及动力下降的高度参数。
 * 火星与水星的自转轴和本初子午线取 IAU 2015 报告的线性项；行星位置来自近似星历（角分级）。
 */
import { JD_J2000, MU_EARTH, MU_MOON, MU_SUN, R_MOON } from '../constants';
import { DEG, type Vec3, cross, scale, sub, unit } from '../math';
import { eclToEq, planetHelio } from '../orbit/transfer';
import { moonPosition, sunPosition } from './ephemeris';

export type LandingBody = 'moon' | 'mars' | 'mercury';
export interface BodyAxes {
  x: Vec3;
  y: Vec3;
  z: Vec3;
}

export interface BodyInfo {
  id: LandingBody;
  /** 天体、地表、近心点、远心点与环绕轨道的叫法 */
  name: string;
  ground: string;
  peri: string;
  apo: string;
  orbit: string;
  radius: number;
  mu: number;
  spin: number; // rad/s
  /** 动力下降点高度与转入接近段的高度 m */
  pdiAlt: number;
  gateAlt: number;
  /** 从降轨点到着陆点，除半圈外多飞过的航程角。火星在到达近心点之前就开始减速，取负值。 */
  arc: number;
  /** 可选的初始圆轨道高度 km，首项为默认值 */
  orbits: number[];
  /** 允许开始下降的最大远心点高度 m */
  maxApo: number;
  /** 指数大气：地表密度 kg/m³ 与标高 m */
  air: { rho: number; scale: number } | null;
  /** 着陆器发动机推力倍数。行星重力约为月球的 2.3 倍，原推力不足以减速。 */
  thrust: number;
  axes(jd: number): BodyAxes;
  /** 地心惯性系位置 m */
  position(jd: number): Vec3;
  /** 指向太阳的单位矢量（地心惯性系方向） */
  sun(jd: number): Vec3;
  /** 主要摄动天体：引力参数与相对本天体的位置 */
  tide(jd: number): { mu: number; r: Vec3 };
}

/** 月固坐标系：X 指向地球，Z 为自转轴 */
export function moonBasis(jd: number): BodyAxes {
  const m = moonPosition(jd);
  const x = scale(unit(m), -1);
  const h = 0.02;
  const n = unit(cross(moonPosition(jd - h), moonPosition(jd + h)));
  const y = unit(cross(n, x));
  return { x, y, z: cross(x, y) };
}

/** 由极轴赤经赤纬与本初子午线角（度，度/天）得到天体固连坐标系 */
function iauAxes(ra: number, dec: number, w0: number, rate: number) {
  const a = ra * DEG, d = dec * DEG;
  const z: Vec3 = [Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d)];
  const node: Vec3 = [-Math.sin(a), Math.cos(a), 0];
  const side = cross(z, node);
  return (jd: number): BodyAxes => {
    const w = ((w0 + rate * (jd - JD_J2000)) % 360) * DEG;
    const c = Math.cos(w), s = Math.sin(w);
    const x: Vec3 = [node[0] * c + side[0] * s, node[1] * c + side[1] * s, node[2] * c + side[2] * s];
    return { x, y: cross(z, x), z };
  };
}

function planet(id: 'mars' | 'mercury') {
  const helio = (jd: number) => eclToEq(planetHelio(id, jd));
  return {
    position: (jd: number) => sub(helio(jd), eclToEq(planetHelio('earth', jd))),
    sun: (jd: number) => scale(unit(helio(jd)), -1),
    tide: (jd: number) => ({ mu: MU_SUN, r: scale(helio(jd), -1) }),
  };
}

const perDay = (deg: number) => (deg * DEG) / 86400;

export const BODIES: Record<LandingBody, BodyInfo> = {
  moon: {
    id: 'moon', name: '月球', ground: '月面', peri: '近月点', apo: '远月点', orbit: '环月',
    radius: R_MOON, mu: MU_MOON, spin: 2.6616995e-6, pdiAlt: 15e3, gateAlt: 1500, arc: 0.17, orbits: [100, 60, 200], maxApo: 400e3, air: null, thrust: 1,
    axes: moonBasis, position: moonPosition, sun: (jd) => unit(sunPosition(jd)), tide: (jd) => ({ mu: MU_EARTH, r: scale(moonPosition(jd), -1) }),
  },
  mars: {
    id: 'mars', name: '火星', ground: '火星表面', peri: '近火点', apo: '远火点', orbit: '环火',
    radius: 3389.5e3, mu: 4.282837e13, spin: perDay(350.89198226), pdiAlt: 45e3, gateAlt: 2200, arc: -0.4, orbits: [250, 200, 400], maxApo: 700e3, air: { rho: 0.02, scale: 11100 }, thrust: 2.4,
    axes: iauAxes(317.68143, 52.8865, 176.63, 350.89198226), ...planet('mars'),
  },
  mercury: {
    id: 'mercury', name: '水星', ground: '水星表面', peri: '近心点', apo: '远心点', orbit: '环水星',
    radius: 2439.7e3, mu: 2.2032e13, spin: perDay(6.1385108), pdiAlt: 18e3, gateAlt: 2000, arc: 0.18, orbits: [100, 80, 200], maxApo: 400e3, air: null, thrust: 2.4,
    axes: iauAxes(281.0103, 61.4155, 329.5988, 6.1385108), ...planet('mercury'),
  },
};
export const isLandingBody = (x: unknown): x is LandingBody => typeof x === 'string' && Object.hasOwn(BODIES, x);
