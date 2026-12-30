/**
 * 卫星构型：质量特性（随推进剂消耗、太阳翼展开实时变化）、执行机构、敏感器、面元几何。
 * 本体系约定（对地定向时）：+X 沿飞行方向，+Y 指向轨道负法向，+Z 指向天底。
 * 主发动机喷管位于 −X 面，推力沿 +X；太阳翼沿 ±Y 伸展，绕 Y 轴由 SADA 驱动。
 */
import { Mat3, Vec3, mDiag } from '../math';

/** satellite：普通卫星；mengzhou：两舱载人飞船；lanyue：登月舱 + 推进舱 */
export type SpacecraftKind = 'satellite' | 'mengzhou' | 'lanyue';

export interface SatelliteConfig {
  name: string;
  kind?: SpacecraftKind;
  /** 梦舟返回舱：分离后独立再入的部分 */
  capsule?: { dryMass: number; propellant: number; heatshield: number };
  /** 揽月两舱：推进舱负责近月制动与主减速，登月舱负责落月和月面起飞 */
  lander?: { dryMass: number; propellant: number; thrust: number; isp: number };
  dryMass: number;
  propellant: number;
  bus: Vec3; // 外形尺寸 m (x, y, z)
  wing: { count: number; length: number; width: number; mass: number; efficiency: number };
  rw: { hMax: number; tauMax: number; J: number; friction: number; layout: 'ortho3' | 'pyramid4' };
  mtq: { mMax: number };
  engine: { thrust: number; isp: number; misalign: number; offset: Vec3 };
  rcs: { thrust: number; arm: number; isp: number };
  cd: number;
  cr: number;
  residualDipole: Vec3; // A·m²
  cpOffset: Vec3; // 压心相对质心 m
  power: { batteryWh: number; loadBase: number; loadAdcs: number; loadPayload: number };
  sensors: {
    gyroArw: number; // rad/√s
    gyroBiasRw: number; // rad/s/√s
    gyroBias0: number; // rad/s 初始零偏 1σ
    starTrackerNoise: number; // rad 1σ（横轴）
    starTrackerRate: number; // Hz
    sunExclusion: number; // rad
    magNoise: number; // T
  };
}

export const SATELLITE_PRESETS: SatelliteConfig[] = [
  {
    name: 'RU-SAT 通用遥感平台',
    dryMass: 1650,
    propellant: 450,
    bus: [1.8, 1.6, 2.1],
    wing: { count: 2, length: 5.6, width: 2.0, mass: 32, efficiency: 0.295 },
    rw: { hMax: 50, tauMax: 0.25, J: 0.18, friction: 2e-4, layout: 'pyramid4' },
    mtq: { mMax: 400 },
    engine: { thrust: 490, isp: 318, misalign: 0.05 * (Math.PI / 180), offset: [-1.05, 0.0025, -0.003] },
    rcs: { thrust: 10, arm: 0.9, isp: 225 },
    cd: 2.2,
    cr: 1.3,
    residualDipole: [0.4, -0.25, 0.6],
    cpOffset: [0.06, 0.03, -0.12],
    power: { batteryWh: 3200, loadBase: 1350, loadAdcs: 180, loadPayload: 2100 },
    sensors: {
      gyroArw: 0.002 * (Math.PI / 180) / 60, // 0.002°/√h
      gyroBiasRw: 5e-9,
      gyroBias0: 0.6 * (Math.PI / 180) / 3600,
      starTrackerNoise: 8 / 206265,
      starTrackerRate: 4,
      sunExclusion: 32 * (Math.PI / 180),
      magNoise: 80e-9,
    },
  },
  {
    name: 'RU-MINI 微小卫星',
    dryMass: 240,
    propellant: 25,
    bus: [0.9, 0.8, 1.0],
    wing: { count: 2, length: 2.4, width: 0.8, mass: 4, efficiency: 0.3 },
    rw: { hMax: 4, tauMax: 0.03, J: 0.012, friction: 2e-5, layout: 'ortho3' },
    mtq: { mMax: 30 },
    engine: { thrust: 22, isp: 228, misalign: 0.25 * (Math.PI / 180), offset: [-0.48, 0.003, -0.004] },
    rcs: { thrust: 1, arm: 0.4, isp: 210 },
    cd: 2.2,
    cr: 1.3,
    residualDipole: [0.08, -0.05, 0.1],
    cpOffset: [0.03, 0.02, -0.05],
    power: { batteryWh: 420, loadBase: 95, loadAdcs: 25, loadPayload: 110 },
    sensors: {
      gyroArw: 0.15 * (Math.PI / 180) / 60,
      gyroBiasRw: 3e-8,
      gyroBias0: 3 * (Math.PI / 180) / 3600,
      starTrackerNoise: 15 / 206265,
      starTrackerRate: 2,
      sunExclusion: 35 * (Math.PI / 180),
      magNoise: 150e-9,
    },
  },
  {
    // 新一代载人飞船近地构型：返回舱 5.56 t，服务舱 6.24 t。
    name: '梦舟载人飞船',
    kind: 'mengzhou',
    capsule: { dryMass: 5400, propellant: 160, heatshield: 620 },
    dryMass: 7600,
    propellant: 4200,
    bus: [8.4, 4.1, 4.1],
    wing: { count: 2, length: 6, width: 1.65, mass: 120, efficiency: 0.3 },
    rw: { hMax: 260, tauMax: 1.4, J: 1.2, friction: 2e-4, layout: 'pyramid4' },
    mtq: { mMax: 2200 },
    engine: { thrust: 5000, isp: 320, misalign: 0.02 * (Math.PI / 180), offset: [-4.4, 0.002, 0.003] },
    rcs: { thrust: 60, arm: 2, isp: 235 },
    cd: 1.7,
    cr: 1.25,
    residualDipole: [2, -1.5, 2.5],
    cpOffset: [-0.28, 0.02, -0.05],
    power: { batteryWh: 12000, loadBase: 900, loadAdcs: 300, loadPayload: 2600 },
    sensors: {
      gyroArw: 0.002 * (Math.PI / 180) / 60,
      gyroBiasRw: 5e-9,
      gyroBias0: 0.6 * (Math.PI / 180) / 3600,
      starTrackerNoise: 8 / 206265,
      starTrackerRate: 4,
      sunExclusion: 32 * (Math.PI / 180),
      magNoise: 80e-9,
    },
  },
  {
    // 两舱共 26 t：登月舱 4.30 + 8.40 t，推进舱 1.94 + 11.36 t。
    name: '揽月着陆器',
    kind: 'lanyue',
    lander: { dryMass: 4300, propellant: 8400, thrust: 60000, isp: 325 },
    dryMass: 6240,
    propellant: 19760,
    bus: [8.1, 5.2, 5.2],
    wing: { count: 2, length: 4.2, width: 2.6, mass: 90, efficiency: 0.3 },
    rw: { hMax: 300, tauMax: 4, J: 3.2, friction: 3e-4, layout: 'pyramid4' },
    mtq: { mMax: 3200 },
    engine: { thrust: 80000, isp: 330, misalign: 0, offset: [-3.75, 0.001, -0.001] },
    rcs: { thrust: 150, arm: 1.9, isp: 290 },
    cd: 2,
    cr: 1.35,
    residualDipole: [2.2, -1.8, 2.2],
    cpOffset: [-0.35, 0.02, -0.03],
    power: { batteryWh: 18000, loadBase: 600, loadAdcs: 320, loadPayload: 1800 },
    sensors: {
      gyroArw: 0.002 * (Math.PI / 180) / 60,
      gyroBiasRw: 5e-9,
      gyroBias0: 0.6 * (Math.PI / 180) / 3600,
      starTrackerNoise: 8 / 206265,
      starTrackerRate: 4,
      sunExclusion: 32 * (Math.PI / 180),
      magNoise: 80e-9,
    },
  },
];

/** 梦舟返回舱分离后的构型 */
export function capsuleConfig(cfg: SatelliteConfig, shield = true): SatelliteConfig {
  const c = cfg.capsule!;
  return {
    ...cfg, dryMass: c.dryMass - (shield ? 0 : c.heatshield), propellant: c.propellant, bus: [3.4, 4.1, 4.1],
    wing: { ...cfg.wing, count: 0, length: 0, width: 0, mass: 0 }, engine: { ...cfg.engine, thrust: 0 },
  };
}

/** 揽月登月舱在推进舱分离后的构型 */
export function landerConfig(cfg: SatelliteConfig): SatelliteConfig {
  const l = cfg.lander!;
  return { ...cfg, dryMass: l.dryMass, propellant: l.propellant, bus: [4.4, 4.4, 4.4], engine: { ...cfg.engine, thrust: l.thrust, isp: l.isp, offset: [-1.5, 0.001, -0.001] } };
}

/** 反作用飞轮安装矩阵（列 = 飞轮转轴在本体系的方向） */
export function wheelAxes(layout: 'ortho3' | 'pyramid4'): Vec3[] {
  if (layout === 'ortho3') return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const b = Math.atan(1 / Math.SQRT2); // 35.26° 金字塔构型
  const c = Math.cos(b), s = Math.sin(b);
  return [[c, 0, s], [0, c, s], [-c, 0, s], [0, -c, s]];
}

/**
 * 当前质量特性。deploy ∈ [0,1] 太阳翼展开进度；propLeft 剩余推进剂。
 */
export function massProperties(cfg: SatelliteConfig, propLeft: number, deploy: number): { mass: number; I: Mat3 } {
  const [bx, by, bz] = cfg.bus;
  const wingTot = cfg.wing.mass * cfg.wing.count;
  const mBus = cfg.dryMass - wingTot;
  let Ixx = (mBus / 12) * (by * by + bz * bz);
  let Iyy = (mBus / 12) * (bx * bx + bz * bz);
  let Izz = (mBus / 12) * (bx * bx + by * by);
  // 推进剂：球形贮箱，0.55 m 半径
  const tankI = 0.4 * propLeft * 0.55 * 0.55;
  Ixx += tankI; Iyy += tankI; Izz += tankI;
  // 太阳翼：收拢时贴在 ±Y 侧壁，展开后伸出到 L/2 + 0.6 m
  const L = cfg.wing.length * (0.3 + 0.7 * deploy);
  const W = cfg.wing.width;
  const d = by / 2 + 0.1 + (0.6 + L / 2 - 0.1) * deploy;
  const m = cfg.wing.mass;
  for (let k = 0; k < cfg.wing.count; k++) {
    Ixx += m * (d * d + (L * L) / 12);
    Iyy += (m * W * W) / 12;
    Izz += m * (d * d + (L * L) / 12 + (W * W) / 12);
  }
  // 少量惯量积（质量分布不对称）
  const I: Mat3 = mDiag(Ixx, Iyy, Izz);
  I[1] = I[3] = -0.012 * Izz;
  I[2] = I[6] = 0.008 * Iyy;
  I[5] = I[7] = -0.006 * Ixx;
  return { mass: cfg.dryMass + propLeft, I };
}

/**
 * 面元模型（本体系法向与面积），用于大气阻力 / 光压的力与力矩，随太阳翼 SADA 角变化。
 */
export interface Facet {
  n: Vec3;
  area: number;
  c: Vec3; // 面心相对质心
  wing?: boolean;
}
export function facets(cfg: SatelliteConfig, deploy: number, sada: number): Facet[] {
  const [bx, by, bz] = cfg.bus;
  const f: Facet[] = [
    { n: [1, 0, 0], area: by * bz, c: [bx / 2, 0, 0] },
    { n: [-1, 0, 0], area: by * bz, c: [-bx / 2, 0, 0] },
    { n: [0, 1, 0], area: bx * bz, c: [0, by / 2, 0] },
    { n: [0, -1, 0], area: bx * bz, c: [0, -by / 2, 0] },
    { n: [0, 0, 1], area: bx * by, c: [0, 0, bz / 2] },
    { n: [0, 0, -1], area: bx * by, c: [0, 0, -bz / 2] },
  ];
  if (deploy > 0.05) {
    const L = cfg.wing.length * deploy;
    const W = cfg.wing.width;
    // 翼面法向：SADA=0 时指向 −Z（天顶），绕 +Y 旋转
    const n: Vec3 = [-Math.sin(sada), 0, -Math.cos(sada)];
    for (const side of [1, -1]) {
      const cy = side * (by / 2 + 0.6 + L / 2);
      f.push({ n, area: L * W, c: [0, cy, 0], wing: true });
      f.push({ n: [-n[0], 0, -n[2]], area: L * W, c: [0, cy, 0], wing: true });
    }
  }
  return f;
}
