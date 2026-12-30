/**
 * 地月转移与行星际转移：行星近似星历、霍曼窗口、TLI 发射窗口与点火时机搜索。
 * 行星根数取 JPL「Approximate Positions of the Planets」表 1（1800–2050 年有效），
 * 日心黄道坐标，精度约角分级，足够用于窗口估算与太阳系示意。
 */
import { AU, JD_J2000, MU_EARTH, MU_MOON, MU_SUN, R_EARTH, R_MOON, SEC_PER_DAY } from '../constants';
import { DEG, RAD, type Vec3, add, addScaled, cross, dot, norm, scale, sub, unit } from '../math';
import { moonPosition, sunPosition } from '../env/ephemeris';
import { gmst, jdFromUnixMs, geodeticToEcef, ecefToEci } from '../env/frames';
import { thirdBodyAccel } from '../env/gravity';

export type PlanetId = 'mercury' | 'venus' | 'earth' | 'mars' | 'jupiter' | 'saturn' | 'uranus' | 'neptune';

/** a(AU) e I(°) L(°) ϖ(°) Ω(°) 及 L 的世纪变化率（°/世纪），半径 km */
export const PLANETS: Record<PlanetId, { name: string; a: number; e: number; I: number; L: number; w: number; O: number; dL: number; radius: number; color: string }> = {
  mercury: { name: '水星', a: 0.38709927, e: 0.20563593, I: 7.00497902, L: 252.2503235, w: 77.45779628, O: 48.33076593, dL: 149472.67411175, radius: 2439.7, color: '#b9aea3' },
  venus: { name: '金星', a: 0.72333566, e: 0.00677672, I: 3.39467605, L: 181.9790995, w: 131.60246718, O: 76.67984255, dL: 58517.81538729, radius: 6051.8, color: '#e8cf9a' },
  earth: { name: '地球', a: 1.00000261, e: 0.01671123, I: -0.00001531, L: 100.46457166, w: 102.93768193, O: 0, dL: 35999.37244981, radius: 6371, color: '#6fb6ff' },
  mars: { name: '火星', a: 1.52371034, e: 0.0933941, I: 1.84969142, L: -4.55343205, w: -23.94362959, O: 49.55953891, dL: 19140.30268499, radius: 3389.5, color: '#e0784a' },
  jupiter: { name: '木星', a: 5.202887, e: 0.04838624, I: 1.30439695, L: 34.39644051, w: 14.72847983, O: 100.47390909, dL: 3034.74612775, radius: 69911, color: '#d8b48a' },
  saturn: { name: '土星', a: 9.53667594, e: 0.05386179, I: 2.48599187, L: 49.95424423, w: 92.59887831, O: 113.66242448, dL: 1222.49362201, radius: 58232, color: '#e6d39c' },
  uranus: { name: '天王星', a: 19.18916464, e: 0.04725744, I: 0.77263783, L: 313.23810451, w: 170.9542763, O: 74.01692503, dL: 428.48202785, radius: 25362, color: '#9fe3e8' },
  neptune: { name: '海王星', a: 30.06992276, e: 0.00859048, I: 1.77004347, L: -55.12002969, w: 44.96476227, O: 131.78422574, dL: 218.45945325, radius: 24622, color: '#6f8cff' },
};
export const PLANET_ORDER: PlanetId[] = ['mercury', 'venus', 'earth', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune'];

function kepler(M: number, e: number) {
  let E = M + e * Math.sin(M);
  for (let k = 0; k < 8; k++) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
  return E;
}

/** 日心黄道直角坐标（m） */
export function planetHelio(id: PlanetId, jd: number): Vec3 {
  const p = PLANETS[id];
  const T = (jd - JD_J2000) / 36525;
  const a = p.a * AU;
  const L = (p.L + p.dL * T) * DEG;
  const w = p.w * DEG,
    O = p.O * DEG,
    I = p.I * DEG;
  const M = ((L - w) % (2 * Math.PI)) + 0;
  const E = kepler(M, p.e);
  const xp = a * (Math.cos(E) - p.e);
  const yp = a * Math.sqrt(1 - p.e * p.e) * Math.sin(E);
  const om = w - O;
  const cw = Math.cos(om), sw = Math.sin(om), cO = Math.cos(O), sO = Math.sin(O), cI = Math.cos(I), sI = Math.sin(I);
  return [
    (cw * cO - sw * sO * cI) * xp + (-sw * cO - cw * sO * cI) * yp,
    (cw * sO + sw * cO * cI) * xp + (-sw * sO + cw * cO * cI) * yp,
    sw * sI * xp + cw * sI * yp,
  ];
}

/** 椭圆轨道采样点（日心黄道，m），用于太阳系示意。 */
export function planetOrbit(id: PlanetId, jd: number, n = 180): Vec3[] {
  const p = PLANETS[id];
  const out: Vec3[] = [];
  for (let k = 0; k <= n; k++) {
    // 以平近点角均匀采样一圈。
    const dt = (k / n) * 360 / (p.dL / 36525);
    out.push(planetHelio(id, jd + dt));
  }
  return out;
}

const EPS = 23.43929111 * DEG;
/** 黄道 → 赤道（ECI 方向） */
export const eclToEq = (v: Vec3): Vec3 => [v[0], v[1] * Math.cos(EPS) - v[2] * Math.sin(EPS), v[1] * Math.sin(EPS) + v[2] * Math.cos(EPS)];

/** 地球日心速度方向（赤道系单位矢量），由太阳地心位置差分得到。 */
export function earthVelocityDir(jd: number): Vec3 {
  const a = sunPosition(jd - 0.5), b = sunPosition(jd + 0.5);
  return unit(sub(a, b));
}

export interface HohmannWindow {
  planet: PlanetId;
  tofDays: number;
  /** 出发时目标行星需领先地球的日心黄经，° */
  phaseIdeal: number;
  phaseNow: number;
  /** 下一次窗口（UTC ms）与会合周期 */
  nextMs: number;
  synodicDays: number;
  vInf: number; // m/s
  c3: number; // km²/s²
}

const lonOf = (v: Vec3) => Math.atan2(v[1], v[0]);
const wrapDeg = (x: number) => ((((x + 180) % 360) + 360) % 360) - 180;

/** 霍曼窗口：扫描未来一个会合周期，找相位角与理想值相差最小的日期。 */
export function hohmannWindow(planet: PlanetId, fromMs: number): HohmannWindow {
  const r1 = PLANETS.earth.a * AU, r2 = PLANETS[planet].a * AU;
  const at = (r1 + r2) / 2;
  const tof = Math.PI * Math.sqrt(at ** 3 / MU_SUN);
  const n2 = Math.sqrt(MU_SUN / r2 ** 3);
  const phaseIdeal = wrapDeg((Math.PI - n2 * tof) * RAD);
  const phaseAt = (jd: number) => wrapDeg((lonOf(planetHelio(planet, jd)) - lonOf(planetHelio('earth', jd))) * RAD);
  const jd0 = jdFromUnixMs(fromMs);
  const syn = 1 / Math.abs(1 / 365.256 - 1 / (365.256 * (r2 / r1) ** 1.5));
  let best = jd0, bestErr = 1e9;
  for (let d = 0; d <= Math.ceil(syn) + 1; d += 1) {
    const err = Math.abs(wrapDeg(phaseAt(jd0 + d) - phaseIdeal));
    if (err < bestErr) (bestErr = err), (best = jd0 + d);
  }
  for (let d = -1; d <= 1; d += 1 / 24) {
    const err = Math.abs(wrapDeg(phaseAt(best + d) - phaseIdeal));
    if (err < bestErr) (bestErr = err), (best = best + d);
  }
  const v1 = Math.sqrt(MU_SUN / r1);
  const vInf = Math.abs(Math.sqrt(MU_SUN * (2 / r1 - 1 / at)) - v1);
  return {
    planet, tofDays: tof / SEC_PER_DAY, phaseIdeal, phaseNow: phaseAt(jd0), nextMs: fromMs + (best - jd0) * 864e5, synodicDays: syn,
    vInf, c3: (vInf / 1000) ** 2,
  };
}

/* ------------------------ 地月转移 ------------------------ */

/** 由 200 km 圆停泊轨道到月球距离的霍曼半椭圆飞行时间（s）。 */
export function lunarTof(rPark: number, rMoon = 384400e3) {
  const a = (rPark + rMoon) / 2;
  return Math.PI * Math.sqrt(a ** 3 / MU_EARTH);
}

export interface LunarWindow {
  startMs: number;
  endMs: number;
  /** 轨道面最贴合月球抵达方向的最佳发射时刻 */
  bestMs: number;
  /** 窗口中心处月球偏离停泊轨道面的角度 ° */
  betaDeg: number;
}

/**
 * 地月 TLI 发射窗口：给定发射场与倾角，求停泊轨道面包含月球抵达位置的发射时刻。
 * 轨道面由发射时刻的发射场惯性位置与发射方位决定（东北向升段）。
 */
export function lunarWindows(fromMs: number, site: { lat: number; lon: number }, incDeg: number, days = 3, tolDeg = 1.5): { windows: LunarWindow[]; betaNow: number } {
  const lat = site.lat * DEG, lon = site.lon * DEG, inc = Math.max(incDeg, Math.abs(site.lat) + 0.05) * DEG;
  const azI = Math.asin(Math.max(-1, Math.min(1, Math.cos(inc) / Math.cos(lat))));
  const tof = lunarTof(R_EARTH + 200e3);
  const beta = (ms: number) => {
    const jd = jdFromUnixMs(ms);
    const r = ecefToEci(geodeticToEcef(lat, lon, 0), gmst(jd));
    const up = unit(r);
    const east = unit(cross([0, 0, 1], up));
    const north = cross(up, east);
    const dir = add(scale(east, Math.sin(azI)), scale(north, Math.cos(azI)));
    const n = unit(cross(up, dir));
    // 上升段约 8 min、停泊滑行约 1 圈后点火，抵达时刻取发射后 tof + 1.25 h。
    const m = unit(moonPosition(jd + (tof * 0.93 + 4500) / SEC_PER_DAY));
    return Math.asin(Math.max(-1, Math.min(1, dot(n, m)))) * RAD;
  };
  const step = 5 * 60e3;
  const windows: LunarWindow[] = [];
  let open: number | null = null, bestB = 99, bestT = 0;
  for (let t = fromMs - step; t <= fromMs + days * 864e5; t += step) {
    const b = beta(t);
    if (Math.abs(b) <= tolDeg) {
      if (open === null) (open = t), (bestB = 99);
      if (Math.abs(b) < Math.abs(bestB)) (bestB = b), (bestT = t);
    } else if (open !== null) {
      if (t > fromMs) windows.push({ startMs: open, endMs: t - step, bestMs: bestT, betaDeg: bestB });
      open = null;
    }
  }
  return { windows, betaNow: beta(fromMs) };
}

export interface TransferPlan {
  tIgn: number; // 点火时刻 MET
  targetEnergy: number; // J/kg
  tArr: number; // 预计抵达 MET
  missKm: number; // 二体 + 月球引力预测的最近距离（月心）km
  betaDeg: number;
  dv: number;
}

/** 地球 + 月球 + 太阳引力外推，返回与月心最近距离、时刻和相对位置。 */
function lunarMiss(r: Vec3, v: Vec3, jd0: number, tMax: number): { miss: number; tMin: number; rel: Vec3 } {
  let rr = r, vv = v, t = 0, miss = Infinity, tMin = 0;
  let rel: Vec3 = [0, 0, 0];
  const acc = (p: Vec3, jd: number) => {
    const g = scale(p, -MU_EARTH / norm(p) ** 3);
    return add(add(g, thirdBodyAccel(p, moonPosition(jd), MU_MOON)), thirdBodyAccel(p, sunPosition(jd), MU_SUN));
  };
  while (t < tMax) {
    const m = moonPosition(jd0 + t / SEC_PER_DAY);
    const dv = sub(rr, m);
    const d = norm(dv);
    if (d < miss) (miss = d), (tMin = t), (rel = dv);
    // 预测轨迹穿过月面时继续外推到月心附近，修正量才有可用的梯度。
    if (d < R_MOON * 0.15) break;
    // 离开最近点足够远就停止。
    if (miss < 1.5e8 && d > miss * 1.6 && t > tMin) break;
    // 步长随离月距离与离地距离自适应。
    const rn = norm(rr);
    const h = Math.max(5, Math.min(900, d / 2e5, 0.03 * Math.sqrt(rn ** 3 / MU_EARTH)));
    const jd = jd0 + t / SEC_PER_DAY;
    const a1 = acc(rr, jd);
    const r2 = addScaled(rr, vv, h / 2), v2 = addScaled(vv, a1, h / 2);
    const a2 = acc(r2, jd + h / 2 / SEC_PER_DAY);
    const r3 = addScaled(rr, v2, h / 2), v3 = addScaled(vv, a2, h / 2);
    const a3 = acc(r3, jd + h / 2 / SEC_PER_DAY);
    const r4 = addScaled(rr, v3, h), v4 = addScaled(vv, a3, h);
    const a4 = acc(r4, jd + h / SEC_PER_DAY);
    rr = add(rr, scale(add(add(vv, scale(add(v2, v3), 2)), v4), h / 6));
    vv = add(vv, scale(add(add(a1, scale(add(a2, a3), 2)), a4), h / 6));
    t += h;
  }
  return { miss, tMin, rel };
}

/**
 * 中途修正（TCM）：以近月点相对位置为目标，有限差分雅可比 + 阻尼最小二乘迭代求脉冲 Δv，
 * 使近月距离达到 aimAlt（默认 300 km 高度），保持原有掠月一侧。
 */
export function lunarCorrection(r: Vec3, v: Vec3, jd: number, aimAlt = 300e3, horizon = 7 * 86400) {
  const aim = R_MOON + aimAlt;
  const base = lunarMiss(r, v, jd, horizon);
  const before = base.miss;
  let dv: Vec3 = [0, 0, 0];
  let cur = base;
  // 目标点：沿当前相对位置方向，距月心 aim。
  const goal = scale(unit(base.rel), aim);
  for (let it = 0; it < 6; it++) {
    const err = sub(goal, cur.rel);
    if (norm(err) < 8e3) break;
    const J: number[][] = [[], [], []];
    const eps = 0.5;
    for (let k = 0; k < 3; k++) {
      const d: Vec3 = [...dv];
      d[k] += eps;
      const p = lunarMiss(r, add(v, d), jd, horizon);
      for (let i = 0; i < 3; i++) J[i][k] = (p.rel[i] - cur.rel[i]) / eps;
    }
    // (JᵀJ + λI) x = Jᵀ err
    const A = [0, 1, 2].map((i) => [0, 1, 2].map((j) => J[0][i] * J[0][j] + J[1][i] * J[1][j] + J[2][i] * J[2][j]));
    const lam = 1e-3 * (A[0][0] + A[1][1] + A[2][2]);
    for (let i = 0; i < 3; i++) A[i][i] += lam;
    const b = [0, 1, 2].map((i) => J[0][i] * err[0] + J[1][i] * err[1] + J[2][i] * err[2]);
    const x = solve3(A, b);
    let step = 1;
    let accepted = false;
    for (let ls = 0; ls < 4 && !accepted; ls++, step /= 2) {
      const cand: Vec3 = [dv[0] + x[0] * step, dv[1] + x[1] * step, dv[2] + x[2] * step];
      if (norm(cand) > 400) continue;
      const p = lunarMiss(r, add(v, cand), jd, horizon);
      if (norm(sub(goal, p.rel)) < norm(err)) (dv = cand), (cur = p), (accepted = true);
    }
    if (!accepted) break;
  }
  return { dv, before, after: cur.miss, tArr: cur.tMin };
}

function solve3(A: number[][], b: number[]): Vec3 {
  const det = (m: number[][]) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const D = det(A) || 1e-30;
  const col = (k: number) => det(A.map((row, i) => row.map((x, j) => (j === k ? b[i] : x))));
  return [col(0) / D, col(1) / D, col(2) / D];
}

/** 两体圆锥曲线外推（停泊轨道上找点火点用）。 */
function propagateTwoBody(r: Vec3, v: Vec3, dt: number): { r: Vec3; v: Vec3 } {
  let rr = r, vv = v;
  const n = Math.max(1, Math.ceil(dt / 20));
  const h = dt / n;
  const acc = (p: Vec3) => scale(p, -MU_EARTH / norm(p) ** 3);
  for (let k = 0; k < n; k++) {
    const a1 = acc(rr);
    const r2 = addScaled(rr, vv, h / 2), v2 = addScaled(vv, a1, h / 2);
    const a2 = acc(r2);
    const r3 = addScaled(rr, v2, h / 2), v3 = addScaled(vv, a2, h / 2);
    const a3 = acc(r3);
    const r4 = addScaled(rr, v3, h), v4 = addScaled(vv, a3, h);
    const a4 = acc(r4);
    rr = add(rr, scale(add(add(vv, scale(add(v2, v3), 2)), v4), h / 6));
    vv = add(vv, scale(add(add(a1, scale(add(a2, a3), 2)), a4), h / 6));
  }
  return { r: rr, v: vv };
}

/**
 * 地月转移点火规划：先按几何关系（点火点与月球抵达位置反向）给出初值，
 * 再在点火时刻与转移能量两个维度上用含月球引力的外推搜索最近交会。
 */
export function planLunarTransfer(r: Vec3, v: Vec3, t: number, jd: number, burnTime: number): TransferPlan {
  const rp = norm(r);
  const period = 2 * Math.PI * Math.sqrt(Math.abs(-MU_EARTH / (2 * (0.5 * dot(v, v) - MU_EARTH / rp))) ** 3 / MU_EARTH);
  const hHat = unit(cross(r, v));
  let best: TransferPlan | null = null;
  // 目标近月高度约 300 km：以「与目标近月距的偏差」为代价。
  const aim = R_MOON + 300e3;
  const cost = (miss: number) => Math.abs(miss - aim);
  const evalAt = (dtIgn: number, ra: number) => {
    const s = propagateTwoBody(r, v, dtIgn);
    const rn = norm(s.r);
    const a = (rn + ra) / 2;
    const vNeed = Math.sqrt(MU_EARTH * (2 / rn - 1 / a));
    const v1 = scale(unit(s.v), vNeed);
    const tof = Math.PI * Math.sqrt(a ** 3 / MU_EARTH);
    const res = lunarMiss(s.r, v1, jd + dtIgn / SEC_PER_DAY, tof * 1.35);
    return { miss: res.miss, tArr: dtIgn + res.tMin, energy: vNeed ** 2 / 2 - MU_EARTH / rn, dv: vNeed - norm(s.v) };
  };
  // 几何初值：点火点（近地点）与月球抵达位置反向，抵达时间按开普勒方程求到达月距的时刻。
  const tReach = (rpp: number, ra: number, D: number) => {
    const a = (rpp + ra) / 2, e = (ra - rpp) / (ra + rpp);
    const E = Math.acos(Math.max(-1, Math.min(1, (1 - D / a) / e)));
    return (E - e * Math.sin(E)) / Math.sqrt(MU_EARTH / a ** 3);
  };
  const take = (dt: number, ra: number) => {
    const e = evalAt(dt, ra);
    if (!best || cost(e.miss) < cost(best.missKm * 1000)) best = { tIgn: t + dt, targetEnergy: e.energy, tArr: t + e.tArr, missKm: e.miss / 1000, betaDeg: 0, dv: e.dv, _ra: ra } as TransferPlan;
  };
  // 1) 找月球穿越停泊轨道面的时刻（2.6–5.4 天后），在该时刻抵达可使转移轨道与月球共面。
  const side = (d: number) => dot(hHat, moonPosition(jd + d));
  const nodes: number[] = [];
  for (let d = 2.6; d < 5.4; d += 0.05) {
    const a = side(d), b = side(d + 0.05);
    if (a * b <= 0) {
      let lo = d, hi = d + 0.05;
      for (let k = 0; k < 30; k++) {
        const mid = (lo + hi) / 2;
        if (side(lo) * side(mid) <= 0) hi = mid;
        else lo = mid;
      }
      nodes.push((lo + hi) / 2);
    }
  }
  const tArrGuess = nodes.length ? nodes.reduce((p, c) => (Math.abs(c - 4.3) < Math.abs(p - 4.3) ? c : p)) : 4.5;
  // 2) 点火点与抵达时刻月球位置反向；按开普勒方程求使飞行时间匹配的远地点。
  const mArr = moonPosition(jd + tArrGuess);
  const D0 = norm(mArr);
  const mProj = unit(sub(mArr, scale(hHat, dot(mArr, hHat))));
  let dt0 = 0, bestAng = 1e9;
  for (let k = 0; k < 360; k++) {
    const dt = (k / 360) * period + 120;
    const s = propagateTwoBody(r, v, dt);
    const ang = Math.acos(Math.max(-1, Math.min(1, dot(unit(s.r), scale(mProj, -1)))));
    if (ang < bestAng) (bestAng = ang), (dt0 = dt);
  }
  const rn0 = norm(propagateTwoBody(r, v, dt0).r);
  const tofNeed = tArrGuess * SEC_PER_DAY - dt0;
  let lo = D0 * 0.985, hi = D0 * 4;
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    if (tReach(rn0, mid, D0) > tofNeed) lo = mid;
    else hi = mid;
  }
  const ra0 = (lo + hi) / 2;
  // 3) 在初值附近做含月球引力的小范围搜索。
  for (let di = -6; di <= 6; di += 3) for (const f of [0.97, 1.0, 1.03]) take(Math.max(60, dt0 + di * 60), ra0 * f);
  let stepT = 60, stepF = 0.01;
  for (let it = 0; it < 2; it++) {
    const b = best! as TransferPlan & { _ra: number };
    const dtB = b.tIgn - t, raB = b._ra;
    for (const dd of [-stepT, 0, stepT]) for (const ff of [-stepF, 0, stepF]) if (dd || ff) take(Math.max(60, dtB + dd), raB * (1 + ff));
    stepT /= 2;
    stepF /= 2;
  }
  const out = best!;
    // 有限推力：提前半个燃烧时间点火。
  out.tIgn -= burnTime / 2;
  const m = moonPosition(jd + (out.tArr - t) / SEC_PER_DAY);
  out.betaDeg = Math.asin(Math.max(-1, Math.min(1, dot(hHat, unit(m))))) * RAD;
  return out;
}

/**
 * 逃逸点火规划：在停泊轨道上找点火点，使双曲线出发渐近线尽量对准目标方向
 * （外行星沿地球公转方向，内行星逆向）。
 */
export function planEscape(r: Vec3, v: Vec3, t: number, jd: number, vInf: number, outward: boolean, burnTime: number) {
  const rp = norm(r);
  const vp = Math.sqrt(vInf ** 2 + (2 * MU_EARTH) / rp);
  const e = 1 + (rp * vInf ** 2) / MU_EARTH;
  const thetaInf = Math.acos(-1 / e);
  const hHat = unit(cross(r, v));
  let want = earthVelocityDir(jd);
  if (!outward) want = scale(want, -1);
  const wProj = unit(sub(want, scale(hHat, dot(want, hHat))));
  const period = 2 * Math.PI * Math.sqrt(rp ** 3 / MU_EARTH);
  let best = 0, bestAng = 1e9;
  for (let k = 0; k < 360; k++) {
    const dt = (k / 360) * period + 120;
    const s = propagateTwoBody(r, v, dt);
    // 渐近线方向 = 近地点方向在轨道面内转过 θ∞。
    const p = unit(s.r);
    const q = cross(hHat, p);
    const asym = add(scale(p, Math.cos(thetaInf)), scale(q, Math.sin(thetaInf)));
    const ang = Math.acos(Math.max(-1, Math.min(1, dot(asym, wProj))));
    if (ang < bestAng) (bestAng = ang), (best = dt);
  }
  const outOfPlane = Math.asin(Math.max(-1, Math.min(1, dot(hHat, want)))) * RAD;
  return { tIgn: t + best - burnTime / 2, targetEnergy: vInf ** 2 / 2, dv: vp - Math.sqrt(MU_EARTH / rp), alignDeg: bestAng * RAD, outOfPlaneDeg: outOfPlane, vp };
}

