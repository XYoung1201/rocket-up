/**
 * 运载火箭构型：推进剂 / 发动机循环数据库，多级 + 捆绑助推器，派生性能参数。
 * 推力随环境压强变化：F(p) = F_vac − p·A_e，A_e 由海平面推力比反推，保证 F_sl/F_vac 与循环特性一致。
 */
import { G0, P0 } from '../constants';

export type FuelId = 'kerolox' | 'methalox' | 'hydrolox' | 'hypergolic' | 'solid';
export type EngineCycle = 'gas' | 'staged' | 'fullflow' | 'expander' | 'solid';

export const FUELS: Record<FuelId, { name: string; short: string; density: number; structFrac: number; ispVac: Partial<Record<EngineCycle, number>>; flame: string; flameCore: string; desc: string }> = {
  kerolox: { name: '煤油 / 液氧', short: 'RP-1/LOX', density: 1030, structFrac: 0.072, ispVac: { gas: 305, staged: 337, fullflow: 342, expander: 325 }, flame: '#ff7a2e', flameCore: '#ffe0a6', desc: '密度高、易储存，经典主力燃料' },
  methalox: { name: '甲烷 / 液氧', short: 'CH₄/LOX', density: 830, structFrac: 0.077, ispVac: { gas: 332, staged: 360, fullflow: 368, expander: 355 }, flame: '#4f9bff', flameCore: '#d4ecff', desc: '比冲较高、积碳少，适合可复用与全流量循环' },
  hydrolox: { name: '液氢 / 液氧', short: 'LH₂/LOX', density: 360, structFrac: 0.095, ispVac: { gas: 415, staged: 448, fullflow: 452, expander: 450 }, flame: '#86b8ff', flameCore: '#f4f9ff', desc: '比冲最高，但密度低、贮箱庞大、干重占比高' },
  hypergolic: { name: '偏二甲肼 / 四氧化二氮', short: 'UDMH/NTO', density: 1190, structFrac: 0.068, ispVac: { gas: 308, staged: 322, fullflow: 328, expander: 315 }, flame: '#ff8b33', flameCore: '#ffdfae', desc: '常温自燃、可多次启动，比冲偏低' },
  solid: { name: '固体推进剂', short: 'HTPB/AP/Al', density: 1750, structFrac: 0.1, ispVac: { solid: 280 }, flame: '#ff9b38', flameCore: '#fff6df', desc: '推力大、结构简单，不可关机或节流' },
};

export const CYCLES: Record<EngineCycle, { name: string; slFactor: number; twr: number; desc: string }> = {
  gas: { name: '燃气发生器循环', slFactor: 0.88, twr: 110, desc: '结构简单可靠，比冲略低' },
  staged: { name: '分级燃烧循环', slFactor: 0.91, twr: 95, desc: '高压补燃，比冲与推重比均衡' },
  fullflow: { name: '全流量补燃循环', slFactor: 0.925, twr: 120, desc: '燃烧充分，系统复杂' },
  expander: { name: '膨胀循环', slFactor: 0.8, twr: 60, desc: '适合氢氧上面级，可多次启动' },
  solid: { name: '固体发动机', slFactor: 0.88, twr: 0, desc: '大推力、不可关机' },
};

export interface StageConfig {
  name: string;
  fuel: FuelId;
  cycle: EngineCycle;
  engines: number;
  thrustVacPerEngine: number; // N
  propellant: number; // kg
  dryMass?: number; // kg（缺省按结构系数估算）
  vacuumNozzle?: boolean;
  throttleMin?: number; // 可节流下限（液体）
  restarts?: number; // 允许再启动次数
  diameter?: number; // m（缺省取全箭直径）
}

export interface BoosterConfig {
  count: number;
  fuel: FuelId;
  cycle: EngineCycle;
  engines: number;
  thrustVacPerEngine: number;
  propellant: number;
  dryMass?: number;
  diameter: number;
}

/** 芯一级回收方式：rtls 返场着陆，downrange 沿弹道下行落到平台或驳船 */
export type RecoveryMode = 'rtls' | 'downrange';
/** 箭体涂装方案 */
export type LiveryId = 'classic' | 'carbon' | 'ember' | 'aurora' | 'azure' | 'steel';
export const LIVERY_IDS: LiveryId[] = ['classic', 'carbon', 'ember', 'aurora', 'azure', 'steel'];

export interface LauncherConfig {
  id: string;
  name: string;
  diameter: number;
  stages: StageConfig[];
  boosters: BoosterConfig | null;
  fairing: { mass: number; length: number; diameter: number };
  /** 最大动压限制 Pa（液体级节流），最大过载 g */
  maxQ: number;
  maxG: number;
  /** 芯一级垂直回收；仅适用于液体芯一级且不带捆绑助推器的构型 */
  recovery?: RecoveryMode | null;
  livery?: LiveryId;
}

export interface PropulsionSpec {
  name: string;
  fuel: FuelId;
  cycle: EngineCycle;
  engines: number;
  thrustVac: number; // 总真空推力 N
  ispVac: number;
  ispSl: number;
  mdot: number; // 满推力质量流量 kg/s
  exitArea: number; // 总喷口面积 m^2
  propellant: number;
  dryMass: number;
  burnTime: number;
  throttleMin: number;
  restarts: number;
  diameter: number;
  length: number; // 用于可视化与气动参考
  solid: boolean;
}

export interface LauncherSpec {
  id: string;
  name: string;
  diameter: number;
  stages: PropulsionSpec[];
  boosters: (PropulsionSpec & { count: number }) | null;
  fairing: { mass: number; length: number; diameter: number };
  maxQ: number;
  maxG: number;
  liftoffMass: number; // 不含载荷
  refArea: number;
  recovery: RecoveryMode | null;
}

/** 栅格舵、支腿、冷气推力器等回收硬件质量 kg，按箭径平方缩放 */
export const recoveryHardwareMass = (diameter: number) => Math.min(9000, Math.max(2000, 5200 * (diameter / 3.35) ** 2));
/** 构型是否具备芯一级回收条件 */
export const canRecover = (cfg: Pick<LauncherConfig, 'stages' | 'boosters'>) => cfg.stages.length > 1 && cfg.stages[0].fuel !== 'solid' && !(cfg.boosters && cfg.boosters.count > 0);

function buildPropulsion(name: string, fuel: FuelId, cycle: EngineCycle, engines: number, fVacEach: number, prop: number, dry: number | undefined, vac: boolean, diameter: number, throttleMin = 0.55, restarts = 0): PropulsionSpec {
  const f = FUELS[fuel];
  const c = CYCLES[cycle];
  const solid = fuel === 'solid';
  const ispTab = f.ispVac[cycle] ?? 300;
  const ispVac = ispTab + (vac && !solid ? 9 : 0);
  const thrustVac = fVacEach * engines;
  const slFactor = vac ? 0.62 : c.slFactor; // 真空喷管在海平面效率很差（仅用于信息展示）
  const exitArea = (thrustVac * (1 - slFactor)) / P0;
  const mdot = thrustVac / (ispVac * G0);
  const engineMass = solid ? 0 : thrustVac / (G0 * c.twr);
  const dryMass = dry ?? prop * f.structFrac + engineMass;
  const vol = prop / f.density;
  const r = diameter / 2;
  const tankLen = (vol / (Math.PI * r * r)) * 1.18 + (solid ? 0 : 1.2);
  const length = tankLen + (solid ? 1.5 : vac ? 3.2 : 2.6);
  return {
    name, fuel, cycle, engines, thrustVac, ispVac, ispSl: ispVac * slFactor, mdot, exitArea, propellant: prop, dryMass,
    burnTime: prop / mdot, throttleMin: solid ? 1 : throttleMin, restarts: solid ? 0 : restarts, diameter, length, solid,
  };
}

export function buildLauncherSpec(cfg: LauncherConfig): LauncherSpec {
  const stages = cfg.stages.map((s, i) =>
    buildPropulsion(s.name, s.fuel, s.cycle, s.engines, s.thrustVacPerEngine, s.propellant, s.dryMass, s.vacuumNozzle ?? i > 0, s.diameter ?? cfg.diameter, s.throttleMin, s.restarts ?? (i === cfg.stages.length - 1 ? 2 : 0)),
  );
  const recovery = cfg.recovery && canRecover(cfg) ? cfg.recovery : null;
  if (recovery) stages[0].dryMass += recoveryHardwareMass(stages[0].diameter);
  let boosters: LauncherSpec['boosters'] = null;
  if (cfg.boosters && cfg.boosters.count > 0) {
    const b = cfg.boosters;
    boosters = { ...buildPropulsion('助推器', b.fuel, b.cycle, b.engines, b.thrustVacPerEngine, b.propellant, b.dryMass, false, b.diameter, 1), count: b.count };
  }
  let liftoff = cfg.fairing.mass;
  for (const s of stages) liftoff += s.propellant + s.dryMass;
  if (boosters) liftoff += boosters.count * (boosters.propellant + boosters.dryMass);
  const refArea = Math.PI * (cfg.diameter / 2) ** 2 + (boosters ? boosters.count * Math.PI * (boosters.diameter / 2) ** 2 : 0);
  return { id: cfg.id, name: cfg.name, diameter: cfg.diameter, stages, boosters, fairing: cfg.fairing, maxQ: cfg.maxQ, maxG: cfg.maxG, liftoffMass: liftoff, refArea, recovery };
}

/** 气动阻力系数随马赫数（细长体，零攻角） */
const CD_TABLE: [number, number][] = [
  [0, 0.3], [0.6, 0.3], [0.8, 0.34], [0.95, 0.48], [1.05, 0.6], [1.2, 0.58], [1.5, 0.5], [2, 0.42], [3, 0.34], [5, 0.28], [10, 0.25], [30, 0.24],
];
export function dragCoefficient(mach: number) {
  if (mach <= 0) return CD_TABLE[0][1];
  for (let i = 1; i < CD_TABLE.length; i++) {
    if (mach < CD_TABLE[i][0]) {
      const [m0, c0] = CD_TABLE[i - 1], [m1, c1] = CD_TABLE[i];
      return c0 + ((c1 - c0) * (mach - m0)) / (m1 - m0);
    }
  }
  return CD_TABLE[CD_TABLE.length - 1][1];
}

/* ---------------- 预设 ---------------- */
export const LAUNCHER_PRESETS: LauncherConfig[] = [
  {
    id: 'ru2',
    name: 'RU-2 中型 · 煤油两级 + 4 固体助推',
    diameter: 3.35,
    stages: [
      { name: '芯一级', fuel: 'kerolox', cycle: 'staged', engines: 4, thrustVacPerEngine: 860e3, propellant: 198000, throttleMin: 0.6 },
      { name: '芯二级', fuel: 'kerolox', cycle: 'staged', engines: 1, thrustVacPerEngine: 760e3, propellant: 62000, throttleMin: 0.5, restarts: 2 },
    ],
    boosters: { count: 4, fuel: 'solid', cycle: 'solid', engines: 1, thrustVacPerEngine: 950e3, propellant: 38000, diameter: 2.0 },
    fairing: { mass: 1800, length: 10.5, diameter: 4.2 },
    maxQ: 38000,
    maxG: 4.5,
  },
  {
    id: 'ru5h',
    name: 'RU-5H 重型 · 氢氧芯级 + 4 煤油助推',
    diameter: 5.0,
    stages: [
      { name: '芯一级', fuel: 'hydrolox', cycle: 'gas', engines: 2, thrustVacPerEngine: 720e3, propellant: 165000, throttleMin: 0.6 },
      { name: '芯二级', fuel: 'hydrolox', cycle: 'expander', engines: 2, thrustVacPerEngine: 100e3, propellant: 30000, throttleMin: 0.6, restarts: 2 },
    ],
    boosters: { count: 4, fuel: 'kerolox', cycle: 'staged', engines: 2, thrustVacPerEngine: 1450e3, propellant: 125000, diameter: 3.35 },
    fairing: { mass: 3200, length: 12.5, diameter: 5.2 },
    maxQ: 35000,
    maxG: 4.2,
  },
  {
    id: 'ru1s',
    name: 'RU-1S 轻型 · 三级固体 + 液体末级',
    diameter: 2.0,
    stages: [
      { name: '一级', fuel: 'solid', cycle: 'solid', engines: 1, thrustVacPerEngine: 1100e3, propellant: 42000 },
      { name: '二级', fuel: 'solid', cycle: 'solid', engines: 1, thrustVacPerEngine: 430e3, propellant: 14000, diameter: 2.0 },
      { name: '三级', fuel: 'solid', cycle: 'solid', engines: 1, thrustVacPerEngine: 110e3, propellant: 3600, diameter: 1.4 },
      { name: '末级', fuel: 'hypergolic', cycle: 'gas', engines: 1, thrustVacPerEngine: 9e3, propellant: 650, throttleMin: 0.8, restarts: 3, diameter: 1.4, dryMass: 220 },
    ],
    boosters: null,
    fairing: { mass: 450, length: 5.2, diameter: 2.2 },
    maxQ: 60000,
    maxG: 7,
  },
  {
    id: 'ru9r',
    name: 'RU-9R 可回收 · 煤油两级，芯一级返场着陆',
    diameter: 3.66,
    stages: [
      { name: '芯一级', fuel: 'kerolox', cycle: 'staged', engines: 9, thrustVacPerEngine: 860e3, propellant: 380000, dryMass: 26000, throttleMin: 0.4 },
      { name: '芯二级', fuel: 'kerolox', cycle: 'staged', engines: 1, thrustVacPerEngine: 950e3, propellant: 98000, throttleMin: 0.45, restarts: 2 },
    ],
    boosters: null,
    fairing: { mass: 1900, length: 12, diameter: 5.0 },
    maxQ: 36000,
    maxG: 4.5,
    recovery: 'rtls',
  },
  {
    id: 'ru10',
    name: 'RU-10 登月重型 · 三芯并联 + 氢氧三级',
    diameter: 5.0,
    stages: [
      { name: '芯一级', fuel: 'kerolox', cycle: 'staged', engines: 7, thrustVacPerEngine: 1340e3, propellant: 480000, dryMass: 38000, throttleMin: 0.55 },
      { name: '芯二级', fuel: 'kerolox', cycle: 'staged', engines: 2, thrustVacPerEngine: 1450e3, propellant: 210000, dryMass: 15000, throttleMin: 0.5, restarts: 1 },
      { name: '芯三级', fuel: 'hydrolox', cycle: 'expander', engines: 3, thrustVacPerEngine: 110e3, propellant: 62000, dryMass: 7200, throttleMin: 0.6, restarts: 3 },
    ],
    boosters: { count: 2, fuel: 'kerolox', cycle: 'staged', engines: 7, thrustVacPerEngine: 1340e3, propellant: 480000, dryMass: 34000, diameter: 5.0 },
    fairing: { mass: 4200, length: 16, diameter: 6.0 },
    maxQ: 36000,
    maxG: 4.2,
  },
];

export interface LaunchSite {
  id: string;
  name: string;
  lat: number; // deg
  lon: number;
  alt: number;
}
export const LAUNCH_SITES: LaunchSite[] = [
  { id: 'wenchang', name: '文昌', lat: 19.614, lon: 110.951, alt: 10 },
  { id: 'jiuquan', name: '酒泉', lat: 40.958, lon: 100.291, alt: 1000 },
  { id: 'taiyuan', name: '太原', lat: 38.849, lon: 111.608, alt: 1500 },
  { id: 'xichang', name: '西昌', lat: 28.246, lon: 102.027, alt: 1830 },
  { id: 'kourou', name: '库鲁', lat: 5.239, lon: -52.768, alt: 15 },
  { id: 'canaveral', name: '卡纳维拉尔角', lat: 28.562, lon: -80.577, alt: 5 },
  { id: 'vandenberg', name: '范登堡', lat: 34.632, lon: -120.611, alt: 110 },
  { id: 'baikonur', name: '拜科努尔', lat: 45.92, lon: 63.342, alt: 90 },
  { id: 'tanegashima', name: '种子岛', lat: 30.4, lon: 130.975, alt: 20 },
];

/** 校验外部（界面编辑、分享链接）传入的构型，越界数值收回合理范围，结构错误返回 null。 */
export function sanitizeLauncher(raw: unknown): LauncherConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  const text = (v: unknown, d: string, max = 24) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : d);
  const fuelOf = (v: unknown): FuelId => (typeof v === 'string' && v in FUELS ? (v as FuelId) : 'kerolox');
  const cycleOf = (fuel: FuelId, v: unknown): EngineCycle => {
    if (fuel === 'solid') return 'solid';
    const ok = typeof v === 'string' && v !== 'solid' && v in CYCLES && v in FUELS[fuel].ispVac;
    return ok ? (v as EngineCycle) : 'gas';
  };
  const diameter = num(o.diameter, 1, 8, 3.35);
  const rawStages = Array.isArray(o.stages) ? o.stages.slice(0, 4) : [];
  if (!rawStages.length) return null;
  const stages: StageConfig[] = rawStages.map((x, i) => {
    const s = (x ?? {}) as Record<string, unknown>;
    const fuel = fuelOf(s.fuel);
    const st: StageConfig = {
      name: text(s.name, i === 0 ? '芯一级' : `第 ${i + 1} 级`, 12),
      fuel,
      cycle: cycleOf(fuel, s.cycle),
      engines: Math.round(num(s.engines, 1, 33, 1)),
      thrustVacPerEngine: num(s.thrustVacPerEngine, 2e3, 1e7, 500e3),
      propellant: num(s.propellant, 100, 2e6, 50000),
      throttleMin: num(s.throttleMin, 0.3, 1, 0.55),
      restarts: Math.round(num(s.restarts, 0, 5, i === rawStages.length - 1 ? 2 : 0)),
      diameter: num(s.diameter, 0.6, 8, diameter),
    };
    if (typeof s.dryMass === 'number' && Number.isFinite(s.dryMass)) st.dryMass = num(s.dryMass, 20, 3e5, 1000);
    return st;
  });
  let boosters: BoosterConfig | null = null;
  const b = o.boosters as Record<string, unknown> | null | undefined;
  if (b && typeof b === 'object' && num(b.count, 0, 8, 0) >= 1) {
    const fuel = fuelOf(b.fuel);
    boosters = {
      count: Math.round(num(b.count, 1, 8, 4)),
      fuel,
      cycle: cycleOf(fuel, b.cycle),
      engines: Math.round(num(b.engines, 1, 9, 1)),
      thrustVacPerEngine: num(b.thrustVacPerEngine, 1e4, 1e7, 900e3),
      propellant: num(b.propellant, 500, 6e5, 38000),
      diameter: num(b.diameter, 0.6, 6, 2),
    };
    if (typeof b.dryMass === 'number' && Number.isFinite(b.dryMass)) boosters.dryMass = num(b.dryMass, 50, 1e5, 3000);
  }
  const fr = (o.fairing ?? {}) as Record<string, unknown>;
  const name = text(o.name, '自定义运载器', 32);
  const code = (/^[A-Za-z][\w-]{0,9}/.exec(name)?.[0] ?? 'custom').toLowerCase();
  const recovery = o.recovery === 'rtls' || o.recovery === 'downrange' ? o.recovery : null;
  return {
    id: code,
    name,
    diameter,
    stages,
    boosters,
    fairing: { mass: num(fr.mass, 100, 1e4, 1800), length: num(fr.length, 3, 25, 10.5), diameter: num(fr.diameter, 1.2, 9, Math.max(diameter, 2.2)) },
    maxQ: num(o.maxQ, 15000, 90000, 38000),
    maxG: num(o.maxG, 2.5, 9, 4.5),
    recovery: recovery && canRecover({ stages, boosters }) ? recovery : null,
    livery: LIVERY_IDS.includes(o.livery as LiveryId) ? (o.livery as LiveryId) : 'classic',
  };
}
