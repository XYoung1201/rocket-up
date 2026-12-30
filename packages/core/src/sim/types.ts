import type { Quat, Vec3 } from '../math';
import type { LandingBody } from '../env/bodies';
import type { LauncherConfig, LiveryId, RecoveryMode } from '../vehicle/launcher';
import type { SatelliteConfig, SpacecraftKind } from '../vehicle/spacecraft';
import type { AdcsSettings, AttMode, ControlLaw } from '../attitude/adcs';

export type Phase = 'PRELAUNCH' | 'COUNTDOWN' | 'ASCENT' | 'COAST' | 'ORBIT' | 'FAILED';
export type EventLevel = 'info' | 'major' | 'success' | 'warn' | 'fail';
export type EventDomain = 'launch' | 'orbit' | 'attitude' | 'power' | 'ground' | 'system';

export interface SimEvent {
  id: number;
  t: number; // MET s
  key: string;
  text: string;
  level: EventLevel;
  domain: EventDomain;
}

export interface EnvOptions {
  j2: boolean;
  j3j4: boolean;
  drag: boolean;
  srp: boolean;
  thirdBody: boolean;
  gravityGradient: boolean;
  magneticResidual: boolean;
  densityScale: number;
  sensorNoise: boolean;
}

export type TransferKind = 'moon' | 'mercury' | 'venus' | 'mars' | 'jupiter' | 'saturn' | 'uranus' | 'neptune';

export interface TargetConfig {
  name: string;
  perigeeAlt: number; // km
  apogeeAlt: number; // km
  inc: number; // deg
  /** 转移任务：先入 perigeeAlt 圆停泊轨道，再二次点火地月转移或逃逸。 */
  transfer?: TransferKind;
  /** 逃逸任务的双曲剩余速度 km/s */
  vInfKmS?: number;
}

export interface MissionConfig {
  launcher: LauncherConfig;
  satellite: SatelliteConfig;
  siteId: string;
  target: TargetConfig;
  launchEpochMs: number; // T-0 的 UTC 毫秒
  countdown: number; // s
  kickDeg: number | null; // 程序转弯角，null 为自动优化
  env: EnvOptions;
  seed: number;
}

export interface ManeuverPlan {
  id: number;
  label: string;
  tIgn: number; // MET
  dvRtn: Vec3; // m/s，RTN 分量（执行期间方向在 RTN 系中跟踪）
  dv: number;
  duration: number;
  status: 'planned' | 'slewing' | 'burning' | 'done' | 'aborted';
  delivered: number;
  attErrAtIgn?: number;
}

export type ManeuverRequest =
  | { type: 'hohmann'; alt: number } // km
  | { type: 'circularize' }
  | { type: 'inclination'; inc: number } // deg
  | { type: 'raise_perigee'; alt: number }
  | { type: 'dv'; r: number; t: number; n: number; delay: number }
  | { type: 'deorbit' };

export type Command =
  | { cmd: 'launch' }
  | { cmd: 'scrub' }
  | { cmd: 'adcs'; settings: Partial<Omit<AdcsSettings, 'mode'>> & { mode?: AttMode; law?: ControlLaw } }
  | { cmd: 'maneuver'; req: ManeuverRequest }
  | { cmd: 'cancelManeuver'; id: number }
  | { cmd: 'env'; env: Partial<EnvOptions> }
  | { cmd: 'disturb'; torque: Vec3; duration: number }
  | { cmd: 'kick'; degPerSec?: number }
  | { cmd: 'deploy' }
  /** 手动驾驶：input 为 [俯仰, 偏航, 滚转] 杆量 −1…1；engine 切换当前发动机开关机。 */
  | { cmd: 'pilot'; on?: boolean; input?: Vec3; throttle?: number; engine?: boolean }
  /** 伴星：最多 6 颗，按轨道根数（km、°）在当前时刻放入轨道；空列表清除。 */
  | { cmd: 'companions'; list: CompanionSpec[] }
  /** 跳过发射，直接把卫星注入指定轨道（km、°）。 */
  | { cmd: 'moon-orbit'; alt: number; body?: LandingBody }
  /** 梦舟：return 规划离轨返回，其余为返回舱的手动动作 */
  | { cmd: 'capsule'; action: 'return' | 'separate' | 'drogue' | 'main' | 'shield' | 'auto'; site?: string }
  /** 揽月：落月、月面起飞、中止 */
  | { cmd: 'lander'; action: 'land' | 'liftoff' | 'abort' }
  /** 电推进连续推力：axes 为径向 / 速度 / 法向分量，stopAlt 为自动关机的平均高度 km（null 表示不限） */
  | { cmd: 'thrust'; on: boolean; acc?: number; axes?: Vec3; stopAlt?: number | null }
  | { cmd: 'inject'; hp: number; ha: number; inc: number; raan?: number; argp?: number; nu?: number };

export interface ContThrustSnap {
  on: boolean;
  /** SLEW 对准中，FIRE 推进中，WAIT 等待脉冲机动结束 */
  phase: 'OFF' | 'SLEW' | 'FIRE' | 'WAIT';
  acc: number; // m/s²
  axes: Vec3;
  dv: number; // 累计 m/s
  used: number; // 累计推进剂 kg
  time: number; // 累计推进时长 s
  stopAlt: number | null;
  meanAlt: number; // km
}

export type CapsulePhase = 'COAST' | 'ENTRY' | 'DROGUE' | 'MAIN' | 'LANDED' | 'SPLASHED' | 'FAILED';

/** 梦舟返回舱遥测（位置、姿态与 sat 相同） */
export interface CapsuleSnap {
  phase: CapsulePhase;
  t: number;
  drogue: number;
  main: number;
  shield: boolean;
  bags: number;
  alt: number; // m
  speed: number; // 相对大气 m/s
  vDown: number;
  heat: number; // kW/m²
  peakHeat: number;
  decel: number; // g
  peakG: number;
  bank: number; // deg
  lat: number;
  lon: number;
  water: boolean;
  touchdown: number;
  sinceLanding: number;
  auto: boolean;
  target: { lat: number; lon: number; name: string } | null;
  missKm: number | null;
  mass: number;
  service: { r: Vec3; v: Vec3; q: Quat; alive: boolean; heat: number; deploy: number } | null;
  shieldBody: { r: Vec3; q: Quat; alive: boolean } | null;
}

export type LunarPhase = 'APPROACH' | 'ORBIT' | 'DEORBIT' | 'COAST' | 'BRAKING' | 'DESCENT' | 'LANDED' | 'ASCENT' | 'FAILED';

/** 揽月近月飞行遥测，r / v 为月心惯性系 */
export interface LunarSnap {
  body: LandingBody;
  phase: LunarPhase;
  r: Vec3;
  v: Vec3;
  alt: number; // 足垫离月面 m
  vVert: number;
  vHoriz: number;
  lat: number;
  lon: number;
  throttle: number;
  accel: number;
  dvUsed: number;
  separated: boolean;
  legs: number;
  prop: number;
  stageProp: number;
  hp: number;
  ha: number;
  period: number;
  /** 下一次点火（近月制动或降轨）的任务时刻 */
  tNext: number | null;
  sunEl: number; // 当地太阳高度角 deg
  touchdown: number;
  landing: { lat: number; lon: number; t: number } | null;
  sinceLanding: number;
  /** 月固系 → 惯性系 */
  frame: Quat;
  stage: { r: Vec3; q: Quat; alive: boolean } | null;
}

/** 计划中的离轨返回 */
export interface ReturnSnap {
  site: string;
  tIgn: number;
  tLand: number;
  missKm: number;
  dv: number;
}

export interface DebrisSnap {
  id: number;
  kind: 'booster' | 'stage' | 'fairing' | 'upper';
  index: number;
  r: Vec3;
  v: Vec3;
  q: Quat;
  alive: boolean;
  alt: number;
  /** 分离时的质点参考位置（箭体坐标，m）与姿态。渲染端用它把质点衔接到实际装配位置。 */
  release?: { t: number; point: Vec3; q: Quat };
}

export type RecoveryPhase = 'STANDBY' | 'SEP' | 'BOOSTBACK' | 'COAST' | 'ENTRY' | 'LANDING' | 'LANDED' | 'FAILED';

export interface RecoverySite {
  lat: number; // deg
  lon: number;
  alt: number; // m
  type: 'land' | 'sea';
  label: string;
  downrangeKm: number;
}

export interface RecoveryMilestone {
  key: 'grid' | 'bbign' | 'bbcut' | 'entryign' | 'entrycut' | 'landign' | 'legs' | 'land' | 'fail';
  /** 相对芯一级分离的时间 s */
  t: number;
}

/** 规划得到的回收方案摘要 */
export interface RecoveryInfo {
  mode: RecoveryMode;
  success: boolean;
  site: RecoverySite;
  reserveKg: number;
  propAtSepKg: number;
  fuelUsedKg: number;
  fuelLeftKg: number;
  boostbackDv: number;
  entryDv: number;
  landingDv: number;
  totalDv: number;
  flightTimeS: number;
  sepAltKm: number;
  sepSpeedKmS: number;
  impactErrM: number;
  note: string;
  milestones: RecoveryMilestone[];
}

/** 芯一级回收遥测 */
export interface RecoverySnap {
  mode: RecoveryMode;
  /** 分离后为 true；分离前只提供着陆场位置 */
  active: boolean;
  phase: RecoveryPhase;
  t: number;
  r: Vec3;
  v: Vec3;
  q: Quat;
  alt: number; // m
  lat: number;
  lon: number;
  speed: number; // 相对大气 m/s
  downrange: number; // km
  prop: number;
  prop0: number;
  propUsed: number;
  engineOn: boolean;
  enginesOn: number;
  throttle: number;
  rcsOn: boolean;
  rcsTorque: Vec3;
  grid: number;
  /** 四片栅格舵偏角 rad */
  gridDefl: number[];
  legs: number;
  landed: boolean;
  failed: boolean;
  settled: boolean;
  distanceToSite: number; // m
  message: string;
  site: RecoverySite;
}

/** 规划时预测的一个飞行动作，供动作时序链显示 */
export interface SequenceStep {
  t: number;
  key: string;
  label: string;
  /** 所属对象：主箭或回收中的芯一级 */
  who: 'rocket' | 'core';
}

export interface RocketSnap {
  r: Vec3;
  v: Vec3;
  q: Quat;
  stage: number;
  boosters: boolean;
  boostersBurning: boolean;
  fairing: boolean;
  payload: boolean;
  engineOn: boolean;
  throttle: number;
  thrust: number;
  mass: number;
  alt: number;
  lat: number;
  lon: number;
  speed: number;
  vRel: number;
  vInertial: number;
  vVert: number;
  mach: number;
  dynQ: number;
  accelG: number;
  downrange: number;
  pitch: number; // 推力方向相对当地水平 deg
  aoa: number;
  ambientP: number;
  prop: number[];
  propCap: number[];
  boosterProp: number;
  boosterPropCap: number;
  guidance: { mode: string; A: number; B: number; tgo: number; converged: boolean; rErr: number; vrErr: number; yaw: number };
}

export interface SatSnap {
  r: Vec3;
  v: Vec3;
  q: Quat;
  qRef: Quat;
  qEst: Quat;
  w: Vec3; // deg/s
  attErr: Vec3; // deg
  attErrAngle: number;
  rateErr: Vec3;
  estErr: number; // deg
  estSigma: Vec3; // arcsec 1σ
  biasEst: Vec3; // deg/h
  biasTrue: Vec3;
  mode: AttMode;
  law: ControlLaw;
  autoSeq: boolean;
  wheelH: number[];
  wheelRpm: number[];
  wheelSat: boolean;
  hTotal: number;
  mtq: Vec3;
  rcsOn: boolean;
  tauRcs: Vec3; // N·m
  tauCtrl: Vec3; // mN·m
  tauGG: Vec3;
  tauAero: Vec3;
  tauSrp: Vec3;
  tauMag: Vec3;
  /** 电推进连续推力，从未使用时为 null */
  cont: ContThrustSnap | null;
  /** 各项加速度量级 m/s² */
  forces: { grav: number; harmonics: number; third: number; drag: number; srp: number; thrust: number };
  fDrag: number; // mN
  fSrp: number;
  mass: number;
  prop: number;
  deploy: number;
  sada: number; // deg
  power: { gen: number; load: number; soc: number };
  illum: number;
  starTracker: boolean;
  stHeads: boolean[];
  estimatorReady: boolean;
  burning: boolean;
  dvDelivered: number;
  /** 再入中：热流 kW/m²、减速过载 g、太阳翼是否已脱落。 */
  reentry: { heat: number; decel: number; wings: boolean } | null;
  /** 控制力矩陀螺状态（框架角 °、框架角速度 °/s、奇异度量 0–1、合成角动量 N·m·s） */
  cmg: { gimbal: number[]; rate: number[]; sing: number; saturated: boolean; h: number; h0: number } | null;
  spinRpm: number;
  actuator: 'RW' | 'CMG';
  spinSet: { rate: number; nutDamp: boolean };
  /** 章动角：总角动量与本体 Z 轴夹角 ° */
  nutation: number;
  lat: number;
  lon: number;
  alt: number;
  speed: number;
  el: { a: number; e: number; i: number; raan: number; argp: number; nu: number; hp: number; ha: number; period: number; argLat: number };
  sunBody: Vec3;
  nadirBody: Vec3;
  bBody: Vec3;
  targetBody: Vec3 | null;
  thrustBody: Vec3 | null;
}

export interface StationSnap {
  id: string;
  name: string;
  lat: number;
  lon: number;
  el: number; // deg
  az: number;
  range: number; // km
  visible: boolean;
}

export interface CompanionSpec {
  name: string;
  hp: number;
  ha: number;
  inc: number;
  raan: number;
  argp: number;
  nu: number;
}

export interface CompanionSnap {
  name: string;
  r: Vec3;
  v: Vec3;
  lat: number;
  lon: number;
  alt: number;
  hp: number; // km
  ha: number;
  inc: number;
  raan: number;
  period: number; // s
  /** 与主星距离 km，主星不存在时为 null。 */
  range: number | null;
}

export interface PilotSnap {
  on: boolean;
  input: Vec3;
  throttle: number;
}

export interface TransferSnap {
  kind: TransferKind;
  stage: 'parking' | 'burn' | 'cruise' | 'done';
  tIgn: number;
  tArr: number;
  /** 月球任务：当前与月心距离、最近距离（km）；逃逸任务：地心距离 km。 */
  moonKm: number | null;
  minMoonKm: number | null;
  predictedMissKm: number | null;
  c3: number | null;
  text: string;
}

export interface Telemetry {
  t: number;
  transfer: TransferSnap | null;
  pilot: PilotSnap;
  companions: CompanionSnap[];
  /** 再入解体或坠毁的结局：kind、时刻、落点、峰值热流 kW/m²、最大过载 g（箭体为最大动压 kPa）。 */
  breakup: { kind: 'satellite' | 'rocket'; t: number; lat: number; lon: number; alt: number; peakHeat: number; peakG: number; duration: number; speed?: number } | null;
  utcMs: number;
  phase: Phase;
  gmst: number;
  sunEci: Vec3;
  moonEci: Vec3;
  rocket: RocketSnap | null;
  sat: SatSnap | null;
  debris: DebrisSnap[];
  stations: StationSnap[];
  maneuvers: ManeuverPlan[];
  stepDt: number;
  result: { status: 'pending' | 'success' | 'partial' | 'failed'; text: string };
  recovery: RecoverySnap | null;
  capsule: CapsuleSnap | null;
  lunar: LunarSnap | null;
  returning: ReturnSnap | null;
}

export interface VehicleGeometry {
  id: string;
  diameter: number;
  stages: { name: string; length: number; diameter: number; fuel: string; engines: number; solid: boolean; vacuum: boolean; flame: string; flameCore: string }[];
  boosters: { count: number; engines: number; length: number; diameter: number; fuel: string; solid: boolean; flame: string; flameCore: string } | null;
  fairing: { length: number; diameter: number };
  recovery: RecoveryMode | null;
  livery: LiveryId;
  satellite: { kind: SpacecraftKind; bus: Vec3; wingLength: number; wingWidth: number; wingCount: number };
}
