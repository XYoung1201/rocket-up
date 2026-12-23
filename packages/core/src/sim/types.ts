import type { Quat, Vec3 } from '../math';
import type { LauncherConfig } from '../vehicle/launcher';
import type { SatelliteConfig } from '../vehicle/spacecraft';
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

export interface TargetConfig {
  name: string;
  perigeeAlt: number; // km
  apogeeAlt: number; // km
  inc: number; // deg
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
  | { cmd: 'deploy' }
  /** 手动驾驶：input 为 [俯仰, 偏航, 滚转] 杆量 −1…1；engine 切换当前发动机开关机。 */
  | { cmd: 'pilot'; on?: boolean; input?: Vec3; throttle?: number; engine?: boolean }
  /** 跳过发射，直接把卫星注入指定轨道（km、°）。 */
  | { cmd: 'inject'; hp: number; ha: number; inc: number; raan?: number; argp?: number; nu?: number };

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

export interface PilotSnap {
  on: boolean;
  input: Vec3;
  throttle: number;
}

export interface Telemetry {
  t: number;
  pilot: PilotSnap;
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
}

export interface VehicleGeometry {
  id: string;
  diameter: number;
  stages: { name: string; length: number; diameter: number; fuel: string; engines: number; solid: boolean; vacuum: boolean; flame: string; flameCore: string }[];
  boosters: { count: number; engines: number; length: number; diameter: number; fuel: string; solid: boolean; flame: string; flameCore: string } | null;
  fairing: { length: number; diameter: number };
  satellite: { bus: Vec3; wingLength: number; wingWidth: number; wingCount: number };
}
