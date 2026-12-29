/**
 * 芯一级垂直回收：分离 → 姿态翻转 →（返场减速）→ 再入减速 → 栅格舵气动修正 → 着陆制动 → 触地回正。
 * 与主箭共用同一套地球引力、大气与坐标系；规划（planRecoveryFlight）与实飞运行同一份代码，
 * 因此自动规划给出的场坪、推进剂余量和动作时刻就是实飞结果。
 */
import { G0, OMEGA_EARTH, R_EARTH } from '../constants';
import {
  DEG, RAD, add, clamp, cross, dot, norm, qAngle, qConj, qFromAxisAngle, qFromBasis, qMul, qNormalize, qRotate, qSlerp, scale, sub, unit,
  type Quat, type Vec3,
} from '../math';
import { airRelativeVelocity, ecefToEci, eciToEcef, eciToGeodetic, enuBasis, geodeticToEcef, gmst } from '../env/frames';
import { atmosphere } from '../env/atmosphere';
import { gravityAccel } from '../env/gravity';
import type { LauncherSpec, RecoveryMode } from '../vehicle/launcher';
import type { RecoveryInfo, RecoveryMilestone, RecoveryPhase, RecoverySite, RecoverySnap } from './types';

export interface RecoveryInit {
  mode: RecoveryMode;
  sepT: number;
  jdAtSep: number;
  r: Vec3; v: Vec3; q: Quat;
  propAtSep: number;
  dryMass: number;
  diameter: number;
  stageLength: number;
  thrustVac: number;
  engines: number;
  ispVac: number;
  siteLatDeg: number;
  siteLonDeg: number;
  siteAltM: number;
  site: RecoverySite | null;
  /** 返场点火瞄准点相对着陆场的偏移（°），补偿滑行段阻力造成的系统偏差 */
  aim?: { lat: number; lon: number };
}

/** 为回收预留的推进剂占芯一级加注量的比例 */
export const RECOVERY_RESERVE_FRAC: Record<RecoveryMode, number> = { rtls: 0.13, downrange: 0.08 };
export function recoveryReserveKg(spec: LauncherSpec) {
  if (!spec.recovery) return 0;
  return Math.round(spec.stages[0].propellant * RECOVERY_RESERVE_FRAC[spec.recovery]);
}
const RECOVERY_ATT_HOLD_S = 1.5;
const RECOVERY_GRID_DEPLOY_S = 1.2;
/** 支腿展开后脚底到箭体轴线的半径（m），与渲染端支腿铰链几何一致 */
export function recoveryFootRadius(diameter: number) {
  const r = diameter / 2;
  const q = r / 1.675;
  const legLen = 5.6 * q;
  const yHinge = (diameter >= 8 ? 1.6 : 2.1) * q;
  const legW = r * 1.42;
  const legD = legW * 0.195;
  const sharedEps = 0.06;
  const pivotR = r + 0.085 * q;
  const Rm = pivotR * Math.cos(Math.PI / 4 - sharedEps);
  const hingeZ = Rm - r;
  const panelBackZ = 0.075 * q - hingeZ;
  const footZ = panelBackZ + legD * 0.5 * 0.68 * 0.5;
  const legGroundLift = 0.55 * q;
  const footRestY = 0.085 * q - legGroundLift;
  const phi = Math.acos(clamp((footRestY - yHinge) / Math.hypot(legLen, footZ), -0.92, -0.05)) - Math.atan2(footZ, legLen);
  return Rm + legLen * Math.sin(phi) + footZ * Math.cos(phi);
}
const LAND_POLYS: [number, number][][] = [
  // 欧亚大陆（含东亚 / 中国沿海及环渤海完整岸线细化，避免把渤海、黄海近岸误判为陆地）
  [
    [-9, 36],
    [0, 44],
    [9, 44],
    [13, 38],
    [18, 40],
    [24, 38],
    [27, 36],
    [32, 31],
    [35, 36],
    [45, 40],
    [50, 37],
    [55, 40],
    [60, 44],
    [65, 55],
    [75, 70],
    [100, 76],
    [140, 72],
    [170, 68],
    [180, 62],
    [170, 60],
    [160, 56],
    [150, 59],
    [142, 52],
    // 俄罗斯滨海 → 朝鲜半岛东岸 → 南端 → 西岸
    [135, 43.2],
    [133, 42.8],
    [131.9, 43.1],
    [131.2, 42.5],
    [130.6, 42.3],
    [129.8, 41],
    [129.6, 40.5],
    [128.9, 39.8],
    [128, 39.2],
    [128.6, 38.5],
    [129.3, 37.6],
    [129.4, 36.2],
    [129.2, 35.2],
    [128.2, 34.8],
    [127.2, 34.5],
    [126.4, 34.4],
    [126.4, 35.2],
    [126.6, 36.5],
    [126.6, 37.2],
    [125.8, 37.7],
    [125, 37.9],
    [125.2, 38.6],
    [124.8, 39.3],
    [124.4, 39.9],
    // 辽东半岛东岸 → 环渤海海岸（辽东湾东岸、湾顶、西岸、渤海湾、莱州湾）→ 山东半岛
    [124.1, 40],
    [123.4, 39.8],
    [122.8, 39.6],
    [122.2, 39.3],
    [121.85, 38.82],
    [121.2, 38.75],
    [121.35, 39.05],
    [121.6, 39.35],
    [121.85, 39.65],
    [122.05, 39.95],
    [122.18, 40.25],
    [122.12, 40.55],
    [121.95, 40.82],
    [121.6, 40.86],
    [121.1, 40.72],
    [120.75, 40.65],
    [120.45, 40.42],
    [120.1, 40.12],
    [119.7, 39.97],
    [119.45, 39.82],
    [118.95, 39.45],
    [118.45, 39.05],
    [117.9, 38.95],
    [117.65, 38.98],
    [117.75, 38.55],
    [117.95, 38.3],
    [118.2, 38],
    [118.65, 37.8],
    [119.2, 37.75],
    [119.35, 37.25],
    [119.8, 37.22],
    [120.2, 37.42],
    [120.55, 37.65],
    [120.76, 37.86],
    [121.2, 37.68],
    [121.7, 37.6],
    [122.3, 37.55],
    [122.7, 37.4],
    [122.4, 37.05],
    [121.9, 36.75],
    [121.3, 36.55],
    [120.8, 36.25],
    [120.4, 36.05],
    [119.6, 35.2],
    [119.2, 34.7],
    // 江苏—上海—浙江—福建—广东—北部湾
    [120.1, 33.7],
    [120.8, 32.6],
    [121.4, 31.8],
    [121.7, 30.9],
    [121, 30.3],
    [121.9, 30.05],
    [122, 29.6],
    [121.6, 28.9],
    [121.15, 28.05],
    [120.65, 27.4],
    [119.9, 26.8],
    [119.6, 26],
    [119, 25.4],
    [118.5, 24.9],
    [118.1, 24.4],
    [117.4, 23.7],
    [116.8, 23.3],
    [116, 22.9],
    [114.8, 22.6],
    [114.1, 22.4],
    [113.5, 22.1],
    [112.5, 21.8],
    [111.5, 21.4],
    [110.6, 21],
    [110.4, 20.4],
    [110, 20.2],
    [109.7, 20.6],
    [109.1, 21.4],
    [108.6, 21.6],
    // 越南
    [108, 21.2],
    [106.7, 20.8],
    [106.5, 20],
    [105.8, 19],
    [106.3, 18],
    [106, 10],
    [100, 5],
    [98, 15],
    [92, 22],
    [88, 22],
    [80, 12],
    [72, 20],
    [65, 25],
    [58, 23],
    [50, 12],
    [45, 12],
    [43, 30],
    [35, 30],
    [26, 32],
    [18, 32],
    [10, 37],
    [0, 36],
    [-5, 36]
  ],
  // 非洲
  [[-17, 15], [-16, 25], [-5, 36], [10, 37], [25, 32], [35, 30], [43, 12], [51, 12], [42, -2], [40, -15], [32, -26], [25, -34], [18, -34], [12, -18], [9, -2], [0, 5], [-8, 5], [-15, 10]],
  // 北美
  [[-166, 65], [-140, 70], [-120, 72], [-95, 72], [-80, 63], [-65, 60], [-55, 52], [-66, 44], [-75, 36], [-81, 25], [-84, 30], [-97, 26], [-105, 20], [-115, 30], [-124, 40], [-125, 49], [-140, 60], [-160, 58]],
  // 南美
  [[-81, 8], [-70, 12], [-60, 8], [-50, 0], [-35, -8], [-38, -22], [-48, -28], [-58, -38], [-66, -55], [-75, -52], [-72, -30], [-70, -18], [-80, -5]],
  // 澳大利亚
  [[113, -22], [122, -18], [130, -12], [137, -12], [142, -11], [146, -19], [153, -27], [150, -37], [141, -38], [130, -32], [115, -34], [113, -26]],
  // 格陵兰 / 南极 / 岛屿
  [[-52, 60], [-20, 70], [-18, 81], [-45, 83], [-70, 78], [-58, 68]],
  [[-180, -65], [180, -65], [180, -90], [-180, -90]],
  [[130, 31], [134, 34], [140, 36], [142, 40], [145, 44], [141, 45], [139, 40], [136, 36], [131, 33]],
  [[120, 22], [121.8, 25.2], [121, 22], [120.1, 22]],
  [[108.6, 19.9], [110.6, 20.1], [111.1, 19.6], [110.5, 18.2], [109, 18.4], [108.6, 19.2]],
  [[95, 5], [105, -6], [115, -8], [125, -9], [132, -4], [140, -3], [150, -9], [140, 0], [130, 2], [120, 1], [110, 2], [100, 3]],
  [[130, -1], [141, -3], [150, -10], [144, -9], [136, -4], [131, -2]],
  [[166, -47], [174, -41], [178, -38], [172, -34], [172, -42], [166, -46]],
  [[-10, 51], [-5, 58], [0, 53], [-5, 50]],
  [[43, -25], [50, -15], [48, -25], [44, -22]],
  [[-84, 22], [-74, 20], [-77, 23], [-82, 23]],
  [[105, -6], [114, -8], [118, -3], [110, -6]],
  [[98, 2], [104, 1], [106, -3], [100, -1]],
  [[120, 18], [126, 8], [122, 6], [120, 15]]
];
function pointInPoly(lat: number, lon: number, poly: [number, number][]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const hit = yi > lat !== yj > lat && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}
export function isLandLatLon(latDeg: number, lonDeg: number) {
  let lon = lonDeg;
  while (lon > 180) lon -= 360;
  while (lon < -180) lon += 360;
  return LAND_POLYS.some((p) => pointInPoly(latDeg, lon, p));
}
export function greatCircleKm(lat1: number, lon1: number, lat2: number, lon2: number) {
  const a1 = lat1 * DEG, b1 = lon1 * DEG, a2 = lat2 * DEG, b2 = lon2 * DEG;
  const c = Math.sin(a1) * Math.sin(a2) + Math.cos(a1) * Math.cos(a2) * Math.cos(b2 - b1);
  return Math.acos(clamp(c, -1, 1)) * R_EARTH * 1e-3;
}
function qAlongX(xAxis: Vec3, qCur: Quat): Quat {
  const x = unit(xAxis);
  const pick = (v: Vec3): Vec3 => {
    const p = sub(v, scale(x, dot(v, x)));
    return norm(p) > 1e-4 ? unit(p) : [0, 0, 0];
  };
  let y = pick(qRotate(qCur, [0, 1, 0]));
  if (norm(y) < 0.5) y = pick(qRotate(qCur, [0, 0, 1]));
  if (norm(y) < 0.5) {
    const alt: Vec3 = Math.abs(x[1]) < 0.85 ? [0, 1, 0] : [1, 0, 0];
    y = pick(alt);
  }
  const z = cross(x, y);
  return qFromBasis(x, y, z);
}
function siteFromLatLon(lat: number, lon: number, alt: number, launchLat: number, launchLon: number, labelOverride?: string): RecoverySite {
  const land = isLandLatLon(lat, lon);
  const label = labelOverride ?? (land ? '陆地着陆平台' : '海上着陆驳船');
  return {
    lat,
    lon,
    alt: land ? Math.max(0, alt) : 0,
    type: land ? 'land' : 'sea',
    label,
    downrangeKm: greatCircleKm(launchLat, launchLon, lat, lon)
  };
}
const RTLS_OFFSET = { lat: -0.079, lon: -0.084 };
function rtlsSiteCoords(siteLatDeg: number, siteLonDeg: number) {
  return { lat: siteLatDeg + RTLS_OFFSET.lat, lon: siteLonDeg + RTLS_OFFSET.lon };
}
function rtlsSite(init: RecoveryInit) {
  const { lat, lon } = rtlsSiteCoords(init.siteLatDeg, init.siteLonDeg);
  return siteFromLatLon(lat, lon, init.siteAltM, init.siteLatDeg, init.siteLonDeg, '返场着陆平台');
}
function ballisticImpact(init: RecoveryInit) {
  let r: Vec3 = [...init.r], v: Vec3 = [...init.v];
  const dry = init.dryMass;
  const cdA = 2.6 * Math.PI * (init.diameter / 2) ** 2;
  let t = 0;
  let gm = gmst(init.jdAtSep);
  const dt = 1;
  for (let i = 0; i < 2400; i++) {
    const g2 = eciToGeodetic(r, gm);
    if (g2.alt <= 0 && t > 5) return { lat: g2.lat * RAD, lon: g2.lon * RAD, alt: 0, t };
    const m = dry + init.propAtSep * 0.35;
    const grav = gravityAccel(r, { j2: true, j3j4: false });
    const vr = airRelativeVelocity(r, v);
    const rho = atmosphere(Math.max(0, g2.alt)).rho;
    const va = norm(vr);
    const dragA: Vec3 = rho > 0 && va > 0.1 ? scale(unit(vr), -0.5 * rho * va * va * cdA / m) : [0, 0, 0];
    const a = add(grav, dragA);
    v = add(v, scale(a, dt));
    r = add(r, add(scale(v, dt), scale(a, 0.5 * dt * dt)));
    t += dt;
    gm = gmst(init.jdAtSep + t / 86400);
  }
  const g = eciToGeodetic(r, gm);
  return { lat: g.lat * RAD, lon: g.lon * RAD, alt: 0, t };
}
export class RecoveryFlight {
  mode: RecoveryMode;
  active = true;
  phase: RecoveryPhase = 'SEP';
  t = 0;
  r: Vec3;
  v: Vec3;
  q: Quat;
  prop: number;
  prop0: number;
  dryMass: number;
  diameter: number;
  thrustVac: number;
  engines: number;
  ispVac: number;
  engineOn = false;
  /** 当前点火台数：0=关机，返场/再入减速 3 台（中心 + 对置两台外圈），着陆制动中心 1 台 */
  enginesOn = 0;
  throttle = 0;
  grid = 0;
  legs = 0;
  /**
   * 四片栅格舵相对展开零位的偏转角（rad，顺序对应渲染中 k=0..3，方位角 a=π/4+kπ/2）。
   * 正值使该片舵外缘向箭体尾端（-X）偏转，产生指向该片径向向外的气动侧力。
   */
  gridDefl = [0, 0, 0, 0];
  legsDeployed = false;
  landed = false;
  failed = false;
  /** 成功触地后已在四脚-地面接触约束下完成重力回正并静止；失败坠毁时直接为 true */
  settled = false;
  message = '分离完成，回收程序启动';
  site: RecoverySite;
  boostbackDv = 0;
  entryDv = 0;
  landingDv = 0;
  totalDv = 0;
  /** 回收体当前是否位于下降/着陆阶段（供渲染判断） */
  descending = false;
  /** 回收段已发生的动作节点（时间相对芯一级分离） */
  milestones: RecoveryMilestone[] = [];
  /** 分离绝对 MET（s），供外部把 milestones 的相对时间还原为任务时间 */
  sepT: number;
  jdAtSep: number;
  milestoneKeys = new Set<string>();
  launchLat: number;
  launchLon: number;
  launchAlt: number;
  cdA: number;
  bbDelay: number;
  bbActive = false;
  bbDone = false;
  entryDone = false;
  entryActive = false;
  entryStartDv = 0;
  landActive = false;
  finalPhaseMarked = false;
  propOut = false;
  /** 返场：分离后计划着陆时刻（s，相对分离） */
  rtlsLandT = 330;
  /** 触地后固定在 ECEF 地面点：随地球自转同步更新 ECI 位置与姿态，避免落地后被平台甩开 */
  landEcef: Vec3 | null = null;
  landQ: Quat | null = null;
  landGm = 0;
  /** 着陆支腿完全展开时的脚底触地半径（m，由直径与支腿比例几何求得） */
  footRadius: number;
  /** 芯一级结构长度（m），用于触地后重力回正动力学的重心高度估算 */
  stageLength: number;
  /** 触地后四脚-地面接触回正状态（全部在触地点当地 ECEF 系中描述，随地球自转固连） */
  aim = { lat: 0, lon: 0 };
  /** 着陆点火时外推落点相对着陆场的偏差（°） */
  missAtBurn: { lat: number; lon: number } | null = null;
  settleGround: Vec3 = [0, 0, 0];
  settleUp: Vec3 = [0, 0, 1];
  /** 水平摇摆轴（垂直倾斜方向）：姿态 = rot(轴, δ) · 竖直基准姿态，δ>0 向倾斜方向倒 */
  settleAxis: Vec3 = [1, 0, 0];
  settleVertQ: Quat = [0, 0, 0, 1];
  settleDelta = 0;
  settleOmega = 0;
  settleMPos = 1;
  settleMNeg = 1;
  /** 相对本回收体分离时刻的栅格舵展开启动时间（s）；通用芯级芯一级顺延到助推分离之后 */
  gridDeployAt: number;
  /** 相对本回收体分离时刻的姿态保持时长（s）：通用芯级助推分离时芯一级会被外部重新对齐到同一时刻 */
  attHold: number;
  /** 回收体姿态机动角速度（rad/s），按角加速度限幅平滑建立和收束，避免分离/点火瞬间突然转向 */
  slewRate = 0;
  /** 顶部发动机舱冷气 RCS 输出：是否喷气 + 机体坐标系归一化控制力矩（X=滚转，Y/Z=俯仰偏航） */
  rcsOn = false;
  rcsTorque: Vec3 = [0, 0, 0];
  constructor(init: RecoveryInit) {
    this.message = '分离完成，芯一级回收程序启动';
    this.mode = init.mode;
    this.jdAtSep = init.jdAtSep;
    this.sepT = init.sepT;
    this.r = [...init.r];
    this.v = [...init.v];
    this.q = [...init.q];
    this.prop = Math.max(0, init.propAtSep);
    this.prop0 = this.prop;
    this.dryMass = init.dryMass;
    this.diameter = init.diameter;
    this.stageLength = Math.max(3, init.stageLength ?? init.diameter * 11);
    this.footRadius = recoveryFootRadius(init.diameter);
    this.thrustVac = init.thrustVac;
    this.engines = Math.max(1, init.engines);
    this.ispVac = init.ispVac;
    this.launchLat = init.siteLatDeg;
    this.launchLon = init.siteLonDeg;
    this.launchAlt = init.siteAltM;
    this.cdA = 2.6 * Math.PI * (init.diameter / 2) ** 2;
    this.bbDelay = 7.5;
    if (init.aim) this.aim = { ...init.aim };
    this.gridDeployAt = RECOVERY_GRID_DEPLOY_S;
    this.attHold = RECOVERY_ATT_HOLD_S;
    if (init.site) this.site = { ...init.site };
    else if (this.mode === 'rtls') this.site = rtlsSite(init);
    else {
      const bi = ballisticImpact(init);
      this.site = siteFromLatLon(bi.lat, bi.lon, 0, init.siteLatDeg, init.siteLonDeg);
    }
  }
  private mark(key: RecoveryMilestone['key']) {
    if (this.milestoneKeys.has(key)) return;
    this.milestoneKeys.add(key);
    this.milestones.push({ key, t: this.t });
  }
  get mass() {
    return this.dryMass + this.prop;
  }
  /** 单台发动机真空推力（芯一级回收各阶段均按台数取用） */
  get perEngineThrust() {
    return this.thrustVac / this.engines;
  }
  /** 返场 / 再入减速点火台数：参考猎鹰9号使用 3 台（中心一台 + 对置两台外圈） */
  get burnEngineCount() {
    return Math.min(3, this.engines);
  }
  /** 着陆制动点火台数：中心一台推重比足够时单机着陆，偏重的芯级改用三机 */
  get landEngineCount() {
    return this.perEngineThrust < 1.9 * this.dryMass * G0 ? this.burnEngineCount : 1;
  }
  get landMaxThrust() {
    return this.perEngineThrust * this.landEngineCount;
  }
  private burn(dt: number, dirThrust: Vec3, throttle: number, dvKey: 'bb' | 'entry' | 'land'): Vec3 {
    const th = clamp(throttle, 0, 1);
    const nBurn = dvKey === 'land' ? this.landEngineCount : this.burnEngineCount;
    if (this.prop <= 1e-6 || th <= 1e-4) {
      this.engineOn = false;
      this.enginesOn = 0;
      this.throttle = 0;
      return [0, 0, 0];
    }
    const fFull = this.perEngineThrust * nBurn;
    const m = this.mass;
    const aMag = fFull * th / m;
    const mdot = fFull / (this.ispVac * G0) * th;
    const useProp = Math.min(this.prop, mdot * dt);
    this.prop = Math.max(0, this.prop - useProp);
    this.engineOn = true;
    this.enginesOn = nBurn;
    this.throttle = th * (useProp / Math.max(1e-9, mdot * dt) || 1);
    const dv = aMag * dt;
    if (dvKey === 'bb') this.boostbackDv += dv;
    else if (dvKey === 'entry') this.entryDv += dv;
    else this.landingDv += dv;
    this.totalDv += dv;
    return scale(dirThrust, aMag);
  }
  /** 从当前高度以 72% 着陆推力连同大气阻力垂直制动，速度降到零时的高度 m */
  private brakingAltitude(alt: number, vDown: number, g: number) {
    const aT = (0.72 * this.landMaxThrust) / this.mass, kD = (0.5 * this.cdA) / this.mass, dt = 0.4;
    let h = alt, v = vDown;
    for (let i = 0; i < 200 && v > 0 && h > this.site.alt; i++) {
      v -= (aT + kD * atmosphere(Math.max(0, h)).rho * v * v - g) * dt;
      h -= Math.max(0, v) * dt;
    }
    return h;
  }
  /** 四个着陆脚中最低脚底相对着陆平台切平面的高度（m，>0 在平台上方）。 */
  lowestFootHeight(gm: number, site = this.site) {
    const upE = enuBasis(site.lat * DEG, site.lon * DEG).u;
    const upEci = unit(ecefToEci(upE, gm));
    const groundEci = ecefToEci(geodeticToEcef(site.lat * DEG, site.lon * DEG, site.alt), gm);
    const Rf = this.footRadius;
    let low = Infinity;
    for (let k = 0; k < 4; k++) {
      const a = Math.PI / 4 + k * Math.PI / 2;
      const foot = add(this.r, qRotate(this.q, [0, -Rf * Math.sin(a), Rf * Math.cos(a)]));
      const h = dot(sub(foot, groundEci), upEci);
      if (h < low) low = h;
    }
    return low;
  }
  /**
   * 四个着陆脚中最低脚底相对当地大地水准面的高度（m，>0 在地面以上）。
   * 用于回收体远离目标场坪时的真实触地判定：弹道回收（尤其大速度 CBC 芯级）的目标场坪
   * 位于分离点上千公里外，若仍以目标场坪切平面计算脚底高度，地球曲率会让分离后 1 s 的
   * 高空箭体被误判为“已触地”（离平台一千多公里），造成自动规划误报偏离回收平台。
   */
  lowestFootGeodeticAlt(gm: number) {
    const Rf = this.footRadius;
    let low = Infinity;
    for (let k = 0; k < 4; k++) {
      const a = Math.PI / 4 + k * Math.PI / 2;
      const foot = add(this.r, qRotate(this.q, [0, -Rf * Math.sin(a), Rf * Math.cos(a)]));
      const gd = eciToGeodetic(foot, gm);
      if (gd.alt < low) low = gd.alt;
    }
    return low;
  }
  /**
   * 触地瞬间进入四脚-地面接触回正阶段：不直接把姿态吸附为正垂直，而是记录实际触地倾角与倾侧方向，
   * 由重力绕最低支腿接触边的力矩把箭体缓慢“摇正”到四脚同时着地；过程中按最低脚始终贴地约束箭体中心高度，
   * 保证任何一只支腿都不会穿入平台地面。
   */
  private beginLandingSettle(gm: number, latRad: number, lonRad: number, groundEcef: Vec3) {
    const Rf = Math.max(0.5, this.footRadius);
    const basis = enuBasis(latRad, lonRad);
    const upE = unit(basis.u);
    const qEcef = qNormalize(qMul(qFromAxisAngle([0, 0, 1], -gm), this.q));
    const bE = unit(qRotate(qEcef, [1, 0, 0]));
    const delta0 = Math.acos(clamp(dot(bE, upE), -1, 1));
    let dE = unit(basis.e);
    const bh = sub(bE, scale(upE, dot(bE, upE)));
    if (norm(bh) > 1e-6) dE = unit(bh);
    const axisE = unit(cross(upE, dE));
    const qVertE = qNormalize(qMul(qFromAxisAngle(axisE, -delta0), qEcef));
    let mPos = 0, mNeg = 0;
    for (let k = 0; k < 4; k++) {
      const a = Math.PI / 4 + k * Math.PI / 2;
      const u = unit(qRotate(qVertE, [0, -Math.sin(a), Math.cos(a)]));
      const pr = dot(dE, u);
      if (pr > mPos) mPos = pr;
      if (-pr > mNeg) mNeg = -pr;
    }
    this.settleGround = [...groundEcef];
    this.settleUp = upE;
    this.settleAxis = axisE;
    this.settleVertQ = qVertE;
    this.settleDelta = delta0;
    this.settleOmega = 0;
    this.settleMPos = mPos > 1e-4 ? mPos : 1;
    this.settleMNeg = mNeg > 1e-4 ? mNeg : 1;
    this.settled = false;
    const height = Rf * Math.sin(delta0) * this.settleMPos;
    const centerEcef = add(groundEcef, scale(upE, height));
    const qVertEci = qNormalize(qMul(qFromAxisAngle([0, 0, 1], gm), qVertE));
    const qNow = qNormalize(qMul(qFromAxisAngle([0, 0, 1], gm), qNormalize(qMul(qFromAxisAngle(axisE, delta0), qVertE))));
    this.landEcef = centerEcef;
    this.landQ = qNow;
    this.landGm = gm;
    this.q = qNow;
    this.r = ecefToEci(centerEcef, gm);
    this.v = [-OMEGA_EARTH * this.r[1], OMEGA_EARTH * this.r[0], 0];
    if (delta0 < 12e-4) {
      this.settleDelta = 0;
      this.landEcef = [...groundEcef];
      this.landQ = qVertEci;
      this.landGm = gm;
      this.q = qVertEci;
      this.r = ecefToEci(groundEcef, gm);
      this.v = [-OMEGA_EARTH * this.r[1], OMEGA_EARTH * this.r[0], 0];
      this.settled = true;
    }
  }
  /**
   * 触地后的接触回正一步：只保留绕水平摇摆轴的倾斜自由度 δ。
   * 裸箭体重心在四脚支撑环内，重力使 δ 向 0 收敛；最低支腿接触边充当瞬时转轴，
   * 支腿液压阻尼耗散能量（接近临界阻尼，避免真实着陆支架那样的持续弹跳）。
   */
  private settleStep(hdt: number) {
    this.t += hdt;
    const gm = gmst(this.jdAtSep + this.t / 86400);
    const Rf = Math.max(0.5, this.footRadius);
    const L = Math.max(3, this.stageLength);
    const cgA = L * 0.42;
    const gMag = clamp(norm(gravityAccel(this.r, { j2: true, j3j4: false })), 1, 30);
    const m = Math.max(1, this.mass);
    const delta = this.settleDelta;
    const s = Math.abs(delta);
    const side = delta >= 0 ? 1 : -1;
    const ms = side >= 0 ? this.settleMPos : this.settleMNeg;
    const restoring = m * gMag * (Rf * ms * Math.cos(s) - cgA * Math.sin(s));
    const torque = -side * restoring;
    const inertia = Math.max(1, m * (L * L * 0.014 + cgA * cgA * 0.55 + (Rf * ms) ** 2));
    const stiffness = Math.max(1e-6, m * gMag * Rf * ms);
    const damp = 2 * 1.22 * Math.sqrt(stiffness * inertia);
    const alpha = (torque - damp * this.settleOmega) / inertia;
    this.settleOmega += alpha * hdt;
    this.settleDelta += this.settleOmega * hdt;
    const sNow = Math.abs(this.settleDelta);
    const sideNow = this.settleDelta >= 0 ? 1 : -1;
    const msNow = sideNow >= 0 ? this.settleMPos : this.settleMNeg;
    const qEcef = qNormalize(qMul(qFromAxisAngle(this.settleAxis, this.settleDelta), this.settleVertQ));
    const qNow = qNormalize(qMul(qFromAxisAngle([0, 0, 1], gm), qEcef));
    const centerEcef = add(this.settleGround, scale(this.settleUp, Rf * Math.sin(sNow) * msNow));
    this.landEcef = centerEcef;
    this.landQ = qNow;
    this.landGm = gm;
    this.q = qNow;
    this.r = ecefToEci(centerEcef, gm);
    this.v = [-OMEGA_EARTH * this.r[1], OMEGA_EARTH * this.r[0], 0];
    if (sNow < 16e-4 && Math.abs(this.settleOmega) < 0.018) {
      this.settleDelta = 0;
      this.settleOmega = 0;
      const qVertEci = qNormalize(qMul(qFromAxisAngle([0, 0, 1], gm), this.settleVertQ));
      this.landEcef = [...this.settleGround];
      this.landQ = qVertEci;
      this.landGm = gm;
      this.q = qVertEci;
      this.r = ecefToEci(this.settleGround, gm);
      this.v = [-OMEGA_EARTH * this.r[1], OMEGA_EARTH * this.r[0], 0];
      this.settled = true;
    }
  }
  /** 以 ≤0.05 s 内部子步推进完整 dt：时间加速时外部单帧 dt 可达 1 s 以上，必须细分到与规划一致的步长，
   * 否则着陆闭环在高增益段会产生数百米落点偏差（规划用 0.1 s，实飞曾因 0.25 s 步长偏离 440 m）。 */
  step(dt: number, maxSub = 0.05) {
    if (!this.active || this.failed) return;
    if (this.landed && this.settled) return;
    let rem = Math.max(dt, 0);
    if (rem <= 1e-9) return;
    let guard = 0;
    if (this.landed) {
      while (rem > 1e-9 && !this.settled && guard++ < 2e5) {
        const h = Math.min(rem, 4e-3);
        this.settleStep(h);
        rem -= h;
      }
      return;
    }
    const hMax = Math.max(1e-4, maxSub);
    while (rem > 1e-9 && !this.landed && !this.failed && guard++ < 5e4) {
      const h = Math.min(rem, hMax);
      this.integrate(h);
      rem -= h;
    }
  }
  private integrate(hdt: number) {
    // 位置与地球自转角取同一时刻，否则地面目标会差出一个步长的自转位移（赤道约 465 m/s）。
    const gm = gmst(this.jdAtSep + this.t / 86400);
    this.t += hdt;
    const gd = eciToGeodetic(this.r, gm);
    const lat = gd.lat * RAD, lon = gd.lon * RAD;
    const alt = gd.alt;
    const up = unit(this.r);
    const grav = gravityAccel(this.r, { j2: true, j3j4: false });
    const gMag = -dot(grav, up);
    const vr = airRelativeVelocity(this.r, this.v);
    const rho = atmosphere(Math.max(0, alt)).rho;
    const speed = norm(vr);
    const dragA: Vec3 = rho > 1e-9 && speed > 0.05 ? scale(unit(vr), -0.5 * rho * speed * speed * this.cdA / this.mass) : [0, 0, 0];
    const vz = dot(this.v, up);
    const h = alt - this.site.alt;
    let aT: Vec3 = [0, 0, 0];
    let aAero: Vec3 = [0, 0, 0];
    let aeroAuthority = 0;
    let aeroLean: Vec3 | null = null;
    let thrustDir: Vec3 | null = null;
    let throttleCmd = 0;
    const gridTarget = this.t > this.gridDeployAt ? 1 : 0;
    if (gridTarget > 0) this.mark('grid');
    this.grid += (gridTarget - this.grid) * (1 - Math.exp(-hdt * 1.25));
    if (!this.legsDeployed && this.t > 6 && h < 36 && vz < 0) {
      this.legsDeployed = true;
      this.mark('legs');
    }
    const legTarget = this.legsDeployed ? 1 : 0;
    this.legs += (legTarget - this.legs) * (1 - Math.exp(-hdt * 1.05));
    if (this.t < 0.8) {
      this.phase = 'SEP';
    }
    const rT = ecefToEci(geodeticToEcef(this.site.lat * DEG, this.site.lon * DEG, this.site.alt), gm);
    if (this.entryDone && !this.entryActive && !this.landActive && alt < 7e4 && this.grid > 0.5) {
      const vSite: Vec3 = [-OMEGA_EARTH * rT[1], OMEGA_EARTH * rT[0], 0];
      const vRel = sub(this.v, vSite);
      const vH = sub(vRel, scale(up, dot(vRel, up)));
      const drH = sub(sub(rT, this.r), scale(up, dot(sub(rT, this.r), up)));
      const distH = norm(drH);
      if (distH > 8) {
        const dirH: Vec3 = scale(drH, 1 / distH);
        // 期望速度取 2d/t，水平距离按 t² 收敛，到场坪上空时水平速度同时归零。
        const tRem = clamp(h / Math.max(160, -vz), 4, 80);
        const vDesMag = Math.min(1600, (2 * distH) / tRem);
        const errV = sub(scale(dirH, vDesMag), vH);
        const dragMag = norm(dragA);
        const aMaxLat = Math.min(14, Math.max(0.12, dragMag * 0.6));
        aeroAuthority = Math.max(aeroAuthority, aMaxLat);
        let cmd = scale(errV, 1 / 4.5);
        const mag = norm(cmd);
        if (mag > aMaxLat) cmd = scale(cmd, aMaxLat / mag);
        aAero = cmd;
        aeroLean = dirH;
      }
    }
    let bbAim: Vec3 | null = null;
    if (this.mode === 'rtls' && !this.bbDone) {
      const trem = Math.max(70, this.rtlsLandT - this.t);
      const jdLand = this.jdAtSep + this.rtlsLandT / 86400;
      const rTland = ecefToEci(geodeticToEcef((this.site.lat + this.aim.lat) * DEG, (this.site.lon + this.aim.lon) * DEG, this.site.alt), gmst(jdLand));
      const dr = sub(rTland, this.r);
      const gMid = gravityAccel(add(this.r, scale(dr, 0.5)), { j2: true, j3j4: false });
      const vNew = scale(sub(dr, scale(gMid, 0.5 * trem * trem)), 1 / trem);
      const dvVec = sub(vNew, this.v);
      const dvRemain = norm(dvVec);
      if (dvRemain > 1e-3) bbAim = unit(dvVec);
      let bbAligned = false;
      if (bbAim) {
        const bodyX = qRotate(this.q, [1, 0, 0]);
        const alignCos = clamp(dot(unit(bodyX), unit(bbAim)), -1, 1);
        bbAligned = Math.acos(alignCos) < 8 * DEG;
      }
      if (!this.bbActive && this.t >= this.bbDelay && bbAligned) {
        this.bbActive = true;
        this.message = `返场减速点火：${this.burnEngineCount} 台发动机（中心 + 对置外圈两台）反向制动返回发射场`;
      }
      if (this.bbActive) {
        if (dvRemain > 12 && this.prop > 1) {
          this.phase = 'BOOSTBACK';
          this.mark('bbign');
          thrustDir = bbAim ?? unit(dvVec);
          throttleCmd = 1;
          aT = this.burn(hdt, thrustDir, throttleCmd, 'bb');
        } else {
          if (this.milestoneKeys.has('bbign')) this.mark('bbcut');
          this.bbDone = true;
          this.bbActive = false;
          this.engineOn = false;
          this.enginesOn = 0;
          this.throttle = 0;
          this.message = '返场制动结束，滑行下降';
        }
      }
    }
    const entryTargetDv = this.mode === 'rtls' ? 360 : 760;
    if (this.bbDone || this.mode === 'downrange') {
      const canEntry = !this.entryDone && !this.landActive && alt < 66e3 && alt > 16e3 && vz < -30 && speed > 520;
      if (canEntry) {
        if (!this.entryActive) this.entryStartDv = this.entryDv;
        this.entryActive = true;
        this.phase = 'ENTRY';
        if (!this.finalPhaseMarked) {
          this.finalPhaseMarked = true;
          this.message = `再入减速点火：${this.burnEngineCount} 台发动机联合减速控制再入速度`;
          this.mark('entryign');
        }
        thrustDir = scale(unit(vr), -1);
        aT = this.burn(hdt, thrustDir, 1, 'entry');
        if (this.entryDv - this.entryStartDv >= entryTargetDv || alt < 28e3) {
          this.mark('entrycut');
          this.entryDone = true;
          this.entryActive = false;
          this.engineOn = false;
          this.enginesOn = 0;
          this.throttle = 0;
          this.message = '再入减速完成，滑行至着陆段';
        }
      } else if (!this.entryDone && alt < 22e3) {
        this.entryDone = true;
      }
    }
    if (!this.landActive && (this.bbDone || this.mode === 'downrange') && this.entryDone && !this.entryActive && h > 0 && alt < (this.landEngineCount > 1 ? 45e3 : 12e3)) {
      if (vz < -12 && this.brakingAltitude(alt, -vz, gMag) < this.site.alt + 180) {
        this.landActive = true;
        this.phase = 'LANDING';
        this.message = this.landEngineCount > 1 ? `着陆制动点火：${this.landEngineCount} 台发动机联合闭环制导飞向回收平台` : '着陆制动点火：仅中心发动机闭环制导飞向回收平台';
        this.mark('landign');
        // 制动段水平速度近似线性衰减，剩余水平位移约为当前速度乘半个制动时间。
        const b = enuBasis(gd.lat, gd.lon), rel = eciToEcef(vr, gm), tb = h / Math.max(60, -vz);
        this.missAtBurn = { lat: lat + (dot(rel, b.n) * tb) / R_EARTH * RAD - this.site.lat, lon: lon + (dot(rel, b.e) * tb) / (R_EARTH * Math.cos(gd.lat)) * RAD - this.site.lon };
      }
    }
    if (this.landActive) {
      this.phase = 'LANDING';
      this.descending = true;
      const hh = Math.max(1.5, h);
      const rH = sub(rT, this.r);
      const drH = sub(rH, scale(up, dot(rH, up)));
      const distH = norm(drH);
      const vSite: Vec3 = [-OMEGA_EARTH * rT[1], OMEGA_EARTH * rT[0], 0];
      const vSiteH = sub(vSite, scale(up, dot(vSite, up)));
      const vH = sub(this.v, scale(up, vz));
      const dirH: Vec3 = distH > 1 ? scale(drH, 1 / distH) : [0, 0, 0];
      const dragUp = dot(dragA, up);
      const dragH = sub(dragA, scale(up, dragUp));
      const maxTilt = hh > 4e3 ? 0.55 : hh > 1500 ? 0.45 : hh > 500 ? 0.3 : hh > 150 ? 0.22 : 0.12;
      const vzT = hh > 30 ? -2 : -(0.6 + 0.05 * hh);
      let aVnet = Math.max(0, (vz * vz - vzT * vzT) / (2 * hh));
      const vzCap = -(1 + Math.min(0.5 * hh, Math.sqrt(4.4 * hh)));
      if (vz < vzCap) aVnet = Math.max(aVnet, (vzCap - vz) / 1.2);
      // 低空阻力消失后只剩发动机减速，下降率须始终留在推力刹得住的包线内。
      const vStop = Math.sqrt(2 * Math.max(1, 0.8 * (this.landMaxThrust / this.mass) - gMag) * hh);
      if (-vz > vStop) aVnet = Math.max(aVnet, (-vz - vStop) / 1.2);
      let aUpNeed = Math.max(1.4, gMag + aVnet - dragUp);
      const aMaxLand = this.landMaxThrust / Math.max(1, this.mass);
            const tiltUse = maxTilt;
      const tV = 2 * hh / Math.max(8, -vz);
      const tgo = clamp(tV, 3.5, 40);
      const vApproach = Math.min((1.7 * distH) / Math.max(2.2, tgo), 0.8 * Math.sqrt(2 * 1.8 * Math.max(0, hh - 4)));
      const vDesH = add(vSiteH, scale(dirH, vApproach));
      let aH = sub(scale(sub(vDesH, vH), Math.max(0.9, tgo * 0.18)), dragH);
      if (this.grid > 0.5) {
        const aMag = norm(aH);
        if (aMag > 0.02) {
          const aMaxAero = Math.min(9, Math.max(0.1, norm(dragA) * 0.55));
          aeroAuthority = Math.max(aeroAuthority, aMaxAero);
          const share = Math.min(aMag * 0.65, aMaxAero);
          aAero = scale(aH, share / aMag);
          aH = sub(aH, aAero);
        }
      }
      const availH = Math.sqrt(Math.max(0, (0.98 * aMaxLand) ** 2 - aUpNeed * aUpNeed));
      const minH = hh > 12 ? 0.15 : hh > 4 ? 0.05 : 0.015;
      const maxH = Math.min(24, availH, Math.max(minH, aUpNeed * Math.tan(tiltUse)));
      const nh = norm(aH);
      if (nh > maxH && nh > 1e-9) aH = scale(aH, maxH / nh);
      const thrustVec = add(scale(up, aUpNeed), aH);
      const aCmdMag = norm(thrustVec);
      const minThr = 0.03;
      let thr = aCmdMag / Math.max(1e-6, aMaxLand);
      thr = thr > 1 ? 1 : Math.max(minThr, thr);
      thrustDir = unit(thrustVec);
      aT = this.burn(hdt, thrustDir, thr, 'land');
    }
    if (this.prop <= 1e-6 && !this.landed && !this.failed) {
      this.engineOn = false;
      this.enginesOn = 0;
      this.throttle = 0;
      if (!this.propOut) {
        this.propOut = true;
        this.message = '回收推进剂耗尽';
      }
    }
    let axisCmd: Vec3;
    if (thrustDir && this.engineOn && this.throttle > 1e-4) axisCmd = thrustDir;
    else if (this.mode === 'rtls' && !this.bbDone && bbAim) axisCmd = bbAim;
    else if (!this.entryDone) axisCmd = norm(vr) > 5 ? scale(unit(vr), -1) : up;
    else if (aeroLean) axisCmd = unit(add(up, scale(aeroLean, 0.085)));
    else axisCmd = up;
    let rcsAxis: Vec3 | null = null;
    let rcsLevel = 0;
    let attErrAxis: Vec3 = [0, 0, 0];
    let attErrMag = 0;
    if (this.t < this.attHold) {
      this.slewRate = Math.max(0, this.slewRate - 2 * DEG * hdt);
    } else {
      const qTarget = qAlongX(axisCmd, this.q);
      const relRaw = qMul(qConj(this.q), qTarget);
      const relSign = relRaw[3] < 0 ? -1 : 1;
      const rel: Quat = [relRaw[0] * relSign, relRaw[1] * relSign, relRaw[2] * relSign, relRaw[3] * relSign];
      const relV: Vec3 = [rel[0], rel[1], rel[2]];
      const relN = norm(relV);
      const delta = qAngle(rel);
      const burning = !!(thrustDir && this.engineOn && this.throttle > 1e-4);
      const maxRate = (this.landActive ? 2.6 : burning ? 2.4 : this.entryDone ? 3.2 : 4.2) * DEG;
      const maxAccel = (this.landActive ? 1.5 : burning ? 1.6 : this.entryDone ? 1.2 : 1.6) * DEG;
      const beforeRate = this.slewRate;
      if (delta > 1e-4) {
        const brakeRate = Math.sqrt(2 * maxAccel * Math.max(0, delta - 1e-3));
        const desiredRate = Math.min(maxRate, brakeRate, delta / Math.max(hdt, 1e-3));
        this.slewRate += clamp(desiredRate - this.slewRate, -maxAccel * hdt, maxAccel * hdt);
        this.slewRate = clamp(this.slewRate, 0, maxRate);
        const step = Math.min(delta, this.slewRate * hdt);
        this.q = qSlerp(qNormalize(this.q), qTarget, step / delta);
      } else {
        this.slewRate = Math.max(0, this.slewRate - maxAccel * hdt);
      }
      if (delta > 1e-4 && relN > 1e-8) {
        attErrAxis = scale(relV, 1 / relN);
        attErrMag = delta;
        const dRate = (this.slewRate - beforeRate) / Math.max(hdt, 1e-3);
        const hold = 0.42 * (this.slewRate / maxRate);
        const lvl = clamp(dRate / maxAccel + hold, -1, 1);
        if (Math.abs(lvl) > 0.035) {
          rcsAxis = scale(relV, 1 / relN);
          rcsLevel = lvl;
        }
      }
    }
    if (rcsAxis) {
      this.rcsOn = true;
      this.rcsTorque = scale(rcsAxis, rcsLevel);
    } else {
      this.rcsOn = false;
      this.rcsTorque = [0, 0, 0];
    }
    if (!this.landed && !this.failed && this.grid > 0.05) {
      const dragMag = norm(dragA);
      const authority = Math.max(0.04, aeroAuthority, Math.min(14, dragMag * 0.55));
      const bodyAero = qRotate(qNormalize(qConj(this.q)), aAero);
      let fy = bodyAero[1];
      let fz = bodyAero[2];
      const trimFrac = clamp(attErrMag / (8 * DEG) - 0.12, 0, 1) * 0.72;
      if (trimFrac > 0.01) {
        const trimAcc = authority * trimFrac;
        fy += trimAcc * attErrAxis[2];
        fz -= trimAcc * attErrAxis[1];
      }
      const demand = Math.hypot(fy, fz);
      let ratio = 0, dirY = 0, dirZ = 0;
      if (demand > 0.012) {
        ratio = clamp(demand / authority, 0, 1);
        dirY = fy / demand;
        dirZ = fz / demand;
      }
      const maxDefl = 0.32;
      const turbAmp = clamp(dragMag / 3, 0, 1) * 0.013;
      for (let k = 0; k < 4; k++) {
        const a = Math.PI / 4 + k * Math.PI / 2;
        const ry = -Math.sin(a);
        const rz = Math.cos(a);
        let target = maxDefl * ratio * (dirY * ry + dirZ * rz);
        if (turbAmp > 0) {
          const ph = 0.6 + k * 1.9;
          target += turbAmp * (0.65 * Math.sin(this.t * (2.2 + 0.33 * k) + ph) + 0.35 * Math.sin(this.t * (5.3 + 0.47 * k) + ph * 1.7));
        }
        target = clamp(target, -maxDefl, maxDefl);
        const cur = this.gridDefl[k];
        const desired = cur + (target - cur) * (1 - Math.exp(-hdt / 0.11));
        const maxDelta = 2.2 * hdt;
        this.gridDefl[k] = clamp(desired, cur - maxDelta, cur + maxDelta);
      }
    } else {
      for (let k = 0; k < 4; k++) {
        const cur = this.gridDefl[k];
        const desired = cur * Math.exp(-hdt / 0.12);
        const maxDelta = 2.2 * hdt;
        this.gridDefl[k] = clamp(desired, cur - maxDelta, cur + maxDelta);
      }
    }
    const acc = add(add(add(grav, dragA), aAero), aT);
    this.r = add(this.r, add(scale(this.v, hdt), scale(acc, 0.5 * hdt * hdt)));
    this.v = add(this.v, scale(acc, hdt));
    const gm2 = gmst(this.jdAtSep + this.t / 86400);
    const gd2 = eciToGeodetic(this.r, gm2);
    const lat2 = gd2.lat * RAD, lon2 = gd2.lon * RAD;
    const shownSite = this.site;
    const dToSiteM = greatCircleKm(lat2, lon2, shownSite.lat, shownSite.lon) * 1e3;
    let touching = false;
    // 远离目标时按大地高判定：目标切平面在千公里外因地球曲率已无意义。
    if (dToSiteM < 900) {
      if (gd2.alt - shownSite.alt < this.footRadius + 1) touching = this.lowestFootHeight(gm2, shownSite) <= 0;
    } else if (gd2.alt < this.footRadius + 1) {
      touching = this.lowestFootGeodeticAlt(gm2) <= 0;
    }
    if (touching && this.t > 1) {
      const dM = dToSiteM;
      const up2 = unit(this.r);
      const vz2 = dot(this.v, up2);
      const vSite2: Vec3 = [-OMEGA_EARTH * this.r[1], OMEGA_EARTH * this.r[0], 0];
      const vRel2 = sub(this.v, vSite2);
      const vH2 = norm(sub(vRel2, scale(up2, dot(vRel2, up2))));
      const padLimit = this.site.type === 'land' ? 195 : 140;
      const ok = !this.propOut && dM < padLimit && Math.abs(vz2) < 9 && vH2 < 9;
      this.landed = ok;
      this.failed = !ok;
      this.phase = ok ? 'LANDED' : 'FAILED';
      this.mark(ok ? 'land' : 'fail');
      this.engineOn = false;
      this.enginesOn = 0;
      this.throttle = 0;
      this.rcsOn = false;
      this.rcsTorque = [0, 0, 0];
      this.grid = 1;
      this.legs = 1;
      this.gridDefl = [0, 0, 0, 0];
      const groundEcef = geodeticToEcef(lat2 * DEG, lon2 * DEG, this.site.alt);
      this.landEcef = [...groundEcef];
      if (ok) {
        this.beginLandingSettle(gm2, lat2 * DEG, lon2 * DEG, groundEcef);
        this.message = dM < 120 ? `垂直回收成功：芯一级平稳着陆` : `垂直回收成功：落点偏差 ${dM.toFixed(0)} m`;
      } else {
        this.landQ = [...this.q];
        this.landGm = gm2;
        this.r = ecefToEci(groundEcef, gm2);
        this.v = [-OMEGA_EARTH * this.r[1], OMEGA_EARTH * this.r[0], 0];
        this.settled = true;
        const why = this.propOut ? '回收推进剂不足' : dM >= padLimit ? `偏离回收平台 ${dM.toFixed(0)} m` : '着陆速度过大';
        this.message = `回收失败：${why}`;
      }
      this.descending = false;
    }
  }
  snapshot(gmstNow: number): RecoverySnap {
    const gm = gmstNow;
    const onGround = !!this.landEcef && (this.landed || this.failed);
    const rNow = this.landEcef && onGround ? ecefToEci(this.landEcef, gm) : this.r;
    const qNow = onGround && this.landQ ? qNormalize(qMul(qFromAxisAngle([0, 0, 1], gm - this.landGm), this.landQ)) : this.q;
    const gd = eciToGeodetic(rNow, gm);
    const alt = gd.alt;
    const down = greatCircleKm(gd.lat * RAD, gd.lon * RAD, this.launchLat, this.launchLon);
    const shownSite = this.site;
    const dM = greatCircleKm(gd.lat * RAD, gd.lon * RAD, shownSite.lat, shownSite.lon) * 1e3;
    const vSiteNow: Vec3 = [-OMEGA_EARTH * rNow[1], OMEGA_EARTH * rNow[0], 0];
    const vNow = onGround ? vSiteNow : this.v;
    return {
      mode: this.mode,
      active: true,
      phase: this.phase,
      t: this.t,
      r: [...rNow],
      v: [...vNow],
      q: [...qNow],
      alt,
      lat: gd.lat * RAD,
      lon: gd.lon * RAD,
      speed: norm(sub(vNow, vSiteNow)),
      downrange: down,
      prop: this.prop,
      prop0: this.prop0,
      propUsed: Math.max(0, this.prop0 - this.prop),
      engineOn: this.engineOn,
      enginesOn: this.enginesOn,
      throttle: this.throttle,
      rcsOn: this.rcsOn,
      rcsTorque: [...this.rcsTorque],
      grid: clamp(this.grid, 0, 1),
      gridDefl: [
        clamp(this.gridDefl[0], -0.35, 0.35),
        clamp(this.gridDefl[1], -0.35, 0.35),
        clamp(this.gridDefl[2], -0.35, 0.35),
        clamp(this.gridDefl[3], -0.35, 0.35)
      ],
      legs: clamp(this.legs, 0, 1),
      landed: this.landed,
      failed: this.failed,
      settled: this.settled,
      distanceToSite: dM,
      message: this.message,
      site: { ...shownSite }
    };
  }
};
/** 分离前的待命快照：只提供着陆场位置，供场景提前布置场坪 */
export function standbyRecoverySnapshot(mode: RecoveryMode, site: RecoverySite): RecoverySnap {
  return {
    mode, active: false, phase: 'STANDBY', t: 0, r: [0, 0, 0], v: [0, 0, 0], q: [0, 0, 0, 1], alt: 0, lat: site.lat, lon: site.lon, speed: 0, downrange: 0,
    prop: 0, prop0: 0, propUsed: 0, engineOn: false, enginesOn: 0, throttle: 0, rcsOn: false, rcsTorque: [0, 0, 0], grid: 0, gridDefl: [0, 0, 0, 0], legs: 0,
    landed: false, failed: false, settled: false, distanceToSite: 0, message: '回收程序待命：芯一级分离后自动启动', site: { ...site },
  };
}

/** 从分离状态飞到触地，返回实飞同构的回收方案；弹道回收会迭代把着陆场移到真实落点 */
export function planRecoveryFlight(init: RecoveryInit, dt = 0.1): { flight: RecoveryFlight; info: RecoveryInfo; aim?: RecoveryInit['aim'] } {
  let site = init.site ?? null;
  if (!site) {
    if (init.mode === 'rtls') site = rtlsSite(init);
    else {
      const bi = ballisticImpact(init);
      site = siteFromLatLon(bi.lat, bi.lon, 0, init.siteLatDeg, init.siteLonDeg);
    }
  }
  let flight = new RecoveryFlight({ ...init, site });
  const runToEnd = (f2: RecoveryFlight) => {
    let guard = 0;
    while (!f2.landed && !f2.failed && f2.t < 900 && guard++ < 12e3) f2.step(dt, dt);
    return f2;
  };
  runToEnd(flight);
  let aim = init.aim;
  if (init.mode === 'rtls' && !init.aim) {
    // 以着陆点火时按当前速度外推的落点误差修正返场瞄准点。
    for (let it = 0; it < 4; it++) {
      const miss = flight.missAtBurn;
      if (!miss || Math.hypot(miss.lat, miss.lon) * DEG * R_EARTH < 60) break;
      aim = { lat: (aim?.lat ?? 0) - miss.lat, lon: (aim?.lon ?? 0) - miss.lon };
      flight = runToEnd(new RecoveryFlight({ ...init, site, aim }));
    }
  }
  if (init.mode === 'downrange' && !init.site) {
    let targetSite = site;
    for (let it = 0; it < 14; it++) {
      const gm = gmst(init.jdAtSep + flight.t / 86400);
      const gd = eciToGeodetic(flight.r, gm);
      const touch = siteFromLatLon(gd.lat * RAD, gd.lon * RAD, 0, init.siteLatDeg, init.siteLonDeg);
      const errKm = greatCircleKm(touch.lat, touch.lon, targetSite.lat, targetSite.lon);
      targetSite = touch;
      if (errKm < 0.02 && flight.landed) break;
      flight = new RecoveryFlight({ ...init, site: targetSite });
      runToEnd(flight);
      }
    site = targetSite;
  }
  const f = flight;
  const finalSite = f.site;
  const gd0 = eciToGeodetic(init.r, gmst(init.jdAtSep));
  const fuelLeft = Math.max(0, f.prop);
  const info: RecoveryInfo = {
    mode: init.mode,
    success: f.landed,
    site: { ...finalSite },
    reserveKg: Math.round(init.propAtSep),
    propAtSepKg: Math.round(init.propAtSep),
    fuelUsedKg: Math.round(Math.max(0, f.prop0 - f.prop)),
    fuelLeftKg: Math.round(fuelLeft),
    boostbackDv: Math.round(f.boostbackDv),
    entryDv: Math.round(f.entryDv),
    landingDv: Math.round(f.landingDv),
    totalDv: Math.round(f.totalDv),
    flightTimeS: Math.round(f.t),
    sepAltKm: gd0.alt / 1e3,
    sepSpeedKmS: norm(init.v) / 1e3,
    impactErrM: Math.round(f.landed ? greatCircleKm(
      eciToGeodetic(f.r, gmst(init.jdAtSep + f.t / 86400)).lat * RAD,
      eciToGeodetic(f.r, gmst(init.jdAtSep + f.t / 86400)).lon * RAD,
      finalSite.lat,
      finalSite.lon
    ) * 1e3 : -1),
    note: f.message,
    milestones: f.milestones.map((m) => ({ ...m }))
  };
  return { flight: f, info, aim };
}
