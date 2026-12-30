/**
 * 全任务一体化仿真：倒计时 → 上升段（多级、助推、整流罩、闭环制导）→ 入轨 / 二次点火
 * → 星箭分离（分离冲量、翻滚初速）→ 在轨（轨道摄动 + 姿态动力学 + 执行机构 + MEKF + 电源 + 测控 + 变轨）。
 * 所有对象共用同一 ECI 时空基准，轨道与姿态双向耦合：
 *   · 姿态决定迎风 / 迎光面积 → 大气阻力与光压 → 轨道
 *   · 轨道位置决定重力梯度、地磁场、地影 → 姿态力矩 / 敏感器可用性 / 电源
 *   · 变轨推力沿实际本体 +X 轴，姿态误差直接转化为 Δv 指向误差，发动机安装偏心产生扰动力矩由飞轮吸收
 *   · 太阳翼展开改变惯量，按角动量守恒重新分配角速度
 */
import {
  MU_EARTH, R_EARTH, OMEGA_EARTH, G0, AU, SOLAR_FLUX_1AU, R_MOON, J2,
} from '../constants';
import {
  Quat, Vec3, Mat3, add, addScaled, clamp, cross, dot, norm, scale, sub, unit, neg, mulMV, inv3, DEG, RAD,
  qFromBasis, qIntegrate, qRotate, qRotateInv, qMul, qConj, qAngle, qFromAxisAngle, qNormalize, Rng, perpendicular, angleBetween, qDeriv,
} from '../math';
import { gmst, eciToGeodetic, geodeticToEcef, ecefToEci, eciToEcef, airRelativeVelocity, enuBasis, rtnBasis, lookAngles, jdFromUnixMs, lvlhBasis } from '../env/frames';
import { gravityAccel, sunThirdBody, moonThirdBody } from '../env/gravity';
import { atmosphere } from '../env/atmosphere';
import { sunPosition, moonPosition, illumination } from '../env/ephemeris';
import { magneticFieldEci } from '../env/magnetic';
import { elementsToRv, rvToElements, timeToTrueAnomaly } from '../orbit/elements';
import { planLunarTransfer, planEscape, lunarCorrection, PLANETS, type PlanetId } from '../orbit/transfer';
import { RecoveryFlight, planRecoveryFlight, recoveryReserveKg, standbyRecoverySnapshot, type RecoveryInit } from './recovery';
import { LauncherSpec, buildLauncherSpec, dragCoefficient, LAUNCH_SITES, FUELS } from '../vehicle/launcher';
import { CapsuleReturn, planReturn } from './capsule';
import { LunarFlight } from './lunar';
import { BODIES, isLandingBody, type LandingBody } from '../env/bodies';
import { capsuleConfig, landerConfig, massProperties, wheelAxes, facets, SatelliteConfig } from '../vehicle/spacecraft';
import { ClosedLoopGuidance, BurnSegment, launchAzimuth, insertionTarget } from '../vehicle/guidance';
import {
  AdcsSettings, AttitudeController, defaultAdcsSettings, referenceAttitude, allocateWheels, desatDipole, bdotDipole, ATT_MODE_NAMES, AttMode, cmgMomentum, cmgSteer,
} from '../attitude/adcs';
import { gravityGradientTorque, aeroForceTorque, srpForceTorque, magneticTorque } from '../attitude/disturbance';
import { Mekf, GyroModel } from '../attitude/estimation';
import type { OrbitState } from './archive';
import type { ContThrustSnap, ReturnSnap, CompanionSpec, TransferKind, RecoveryInfo, RecoveryMilestone, SequenceStep,
  MissionConfig, Phase, SimEvent, EventLevel, EventDomain, Telemetry, RocketSnap, SatSnap, DebrisSnap, StationSnap, ManeuverPlan, ManeuverRequest, Command, VehicleGeometry,
} from './types';

export const GROUND_STATIONS = [
  { id: 'miyun', name: '密云', lat: 40.45, lon: 116.85, alt: 100 },
  { id: 'kashi', name: '喀什', lat: 39.5, lon: 76.0, alt: 1300 },
  { id: 'sanya', name: '三亚', lat: 18.3, lon: 109.3, alt: 20 },
  { id: 'jiamusi', name: '佳木斯', lat: 46.8, lon: 130.3, alt: 80 },
  { id: 'kiruna', name: '基律纳', lat: 67.86, lon: 20.96, alt: 400 },
  { id: 'santiago', name: '圣地亚哥', lat: -33.15, lon: -70.67, alt: 700 },
];
const EL_MASK = 5 * DEG;
/** 双头星敏感器光轴（本体系）：偏天顶安装、方位相差 180°，对日 / 对地模式下至少一头避开太阳与地球杂光 */
export const STAR_TRACKER_BORES: Vec3[] = [unit([-0.5, 0.6, -0.62]), unit([0.5, -0.6, -0.62])];

type GuidMode = 'HOLD' | 'VERTICAL' | 'PITCHOVER' | 'GRAVITY_TURN' | 'CLOSED_LOOP' | 'TERMINAL' | 'COAST' | 'APOGEE_COAST' | 'CIRCULARIZE' | 'ORIENT' | 'PASSIVE' | 'PARKING_COAST' | 'TRANSFER_BURN';
const GUID_NAMES: Record<GuidMode, string> = {
  HOLD: '发射台保持', VERTICAL: '垂直上升', PITCHOVER: '程序转弯', GRAVITY_TURN: '重力转弯（零攻角）', CLOSED_LOOP: '闭环迭代制导',
  TERMINAL: '末段制导', COAST: '滑行', APOGEE_COAST: '滑行至远地点', CIRCULARIZE: '远地点圆化', ORIENT: '分离姿态调整', PASSIVE: '无控', PARKING_COAST: '停泊轨道滑行', TRANSFER_BURN: '转移点火',
};

interface Rocket {
  r: Vec3; v: Vec3; q: Quat; w: Vec3;
  stage: number;
  boosters: boolean; boostersBurning: boolean; boosterProp: number;
  fairing: boolean; payload: boolean;
  prop: number[];
  engineOn: boolean; engineStartT: number; throttle: number; thrust: number;
  guid: GuidMode;
  liftoff: boolean;
  burnNo: number;
  lastAccel: number;
  dynQ: number; mach: number; vRel: number; ambientP: number; aoa: number;
  maxQ: number; maxQT: number; maxQLogged: boolean; machLogged: boolean;
  guidance: ClosedLoopGuidance | null; nextGuidT: number;
  restartsLeft: number;
}

const fmtMetText = (t: number) => (t < 86400 ? '' : `${Math.floor(t / 86400)} 天 `) + new Date((t % 86400) * 1000).toISOString().slice(11, 19);

/** 霍尔推力器比冲 s */
const EP_ISP = 1800;

interface Debris {
  id: number; kind: DebrisSnap['kind']; index: number;
  release: NonNullable<DebrisSnap['release']>;
  r: Vec3; v: Vec3; q: Quat; w: Vec3; mass: number; cdA: number; alive: boolean; label: string;
}

interface Sat {
  r: Vec3; v: Vec3; q: Quat; w: Vec3; h: number[]; prop: number; deploy: number; deploying: boolean; sada: number;
  settings: AdcsSettings; ctrl: AttitudeController; mekf: Mekf | null; gyro: GyroModel;
  axes: Vec3[]; mtq: Vec3; tauCtrl: Vec3; tauGG: Vec3; tauAero: Vec3; tauSrp: Vec3; tauMag: Vec3; fDrag: number; fSrp: number;
  qRef: Quat; qRefPrev: Quat | null; attErr: Vec3; attErrAngle: number; rateErr: Vec3; wheelSat: boolean;
  soc: number; pGen: number; pLoad: number; illum: number; stAvail: boolean; bPrev: Vec3 | null;
  sepT: number; seqTimer: number; burning: boolean; burnId: number; dvBurn: number; thrustDir: Vec3 | null; prevMode: AttMode;
  extTorque: Vec3; extTorqueUntil: number; lowSocWarned: boolean;
  reentry?: { t0: number; peakHeat: number; peakG: number; heat: number; decel: number; wings?: boolean };
  rcsOn: boolean; tauRcs: Vec3; stHeads: boolean[];
  /** 控制力矩陀螺：框架角、框架角速度、奇异度量、本步输出力矩 */
  cmg: { delta: number[]; ddot: number[]; sing: number; sat: boolean; tau: Vec3; h0: number };
  nutation: number;
  cont: (Omit<ContThrustSnap, 'meanAlt'> & { prev: AttMode; below: boolean }) | null;
  accel: SatSnap['forces'];
}

export interface AscentPlan {
  kickDeg: number;
  success: boolean;
  propMargin: number; // 末级剩余推进剂 kg
  insertionT: number;
  azimuthDeg: number;
  profile: { t: number; alt: number; vel: number; q: number; accel: number }[];
  dvBudget: number;
  message: string;
  recovery: RecoveryInfo | null;
  /** 预测的动作时序（起飞至入轨 / 回收着陆），按时间升序 */
  sequence: SequenceStep[];
}

const RECOVERY_ACTIONS: Record<RecoveryMilestone['key'], string> = {
  grid: '栅格舵展开', bbign: '返场点火', bbcut: '返场关机', entryign: '再入点火', entrycut: '再入关机', landign: '着陆点火', legs: '支腿展开', land: '芯一级着陆', fail: '回收失败',
};
/** 时序链显示的主箭动作；stage 级动作按级名生成 */
const ASCENT_ACTIONS: Record<string, string> = {
  liftoff: '起飞', pitch: '程序转弯', mach1: '突破音速', maxq: '最大动压', beco: '助推关机', bsep: '助推分离', fairing: '抛整流罩', seco: '末级关机', burn2: '二次点火', seco2: '二次关机', parking: '停泊轨道', orbit: '入轨',
};

export class MissionSim {
  cfg: MissionConfig;
  spec: LauncherSpec;
  site: (typeof LAUNCH_SITES)[number];
  t: number; // MET
  phase: Phase = 'PRELAUNCH';
  rocket: Rocket;
  sat: Sat | null = null;
  debris: Debris[] = [];
  events: SimEvent[] = [];
  maneuvers: ManeuverPlan[] = [];
  stations = GROUND_STATIONS.map((s) => ({ ...s, ecef: geodeticToEcef(s.lat * DEG, s.lon * DEG, s.alt), visible: false, el: -90, az: 0, range: 0 }));
  result: Telemetry['result'] = { status: 'pending', text: '' };
  headless: boolean;
  plan: AscentPlan | null = null;
  rng: Rng;
  jd0: number;
  private evId = 1;
  private debId = 1;
  private manId = 1;
  private az: number;
  private nTarget: Vec3 = [0, 0, 1];
  private kick: number;
  private ins: ReturnType<typeof insertionTarget>;
  private sunCache = { t: NaN, sun: [AU, 0, 0] as Vec3, moon: [3.84e8, 0, 0] as Vec3 };
  stepDt = 0.02;
  private propCap: number[];
  private satMass: number;
  private orbitAchievedT = -1;
  private ascentLog: AscentPlan['profile'] = [];
  /** 手动驾驶状态：上升段控制推力矢量与油门，在轨控制姿态力矩与主发动机。 */
  /** 转移任务状态 */
  xfer: { kind: TransferKind; stage: 'parking' | 'burn' | 'cruise' | 'done'; tIgn: number; tArr: number; energy: number; miss: number | null; minMoon: number; prevMoon: number; flags: Set<string> } | null = null;
  /** 卫星再入解体或箭体坠毁的结局记录，供界面弹窗总结。 */
  breakup: Telemetry['breakup'] = null;
  /** 分离后独立飞行的可回收芯一级 */
  recovery: RecoveryFlight | null = null;
  private recoverySite: RecoveryInfo['site'] | null = null;
  private recoveryLogged = 0;
  /** 无头规划时记录分离状态，用于随后推演回收 */
  private sepInit: RecoveryInit | null = null;
  private actions: { t: number; key: string }[] = [];
  pilot = { on: false, input: [0, 0, 0] as Vec3, throttle: 1, dir: null as Vec3 | null, satBurn: false };

  constructor(cfg: MissionConfig, opts: { headless?: boolean } = {}) {
    this.cfg = cfg;
    this.headless = !!opts.headless;
    this.spec = buildLauncherSpec(cfg.launcher);
    this.site = LAUNCH_SITES.find((s) => s.id === cfg.siteId) ?? LAUNCH_SITES[0];
    this.rng = new Rng(cfg.seed);
    this.jd0 = jdFromUnixMs(cfg.launchEpochMs);
    this.t = -cfg.countdown;
    this.satMass = cfg.satellite.dryMass + cfg.satellite.propellant;
    this.propCap = this.spec.stages.map((s) => s.propellant);
    // 转移任务先入圆停泊轨道。
    const parkAlt = cfg.target.transfer ? cfg.target.perigeeAlt : cfg.target.apogeeAlt;
    const tgt = { name: cfg.target.name, perigeeAlt: cfg.target.perigeeAlt * 1000, apogeeAlt: parkAlt * 1000, inc: cfg.target.inc * DEG };
    if (cfg.target.transfer) this.xfer = { kind: cfg.target.transfer, stage: 'parking', tIgn: Infinity, tArr: 0, energy: 0, miss: null, minMoon: Infinity, prevMoon: Infinity, flags: new Set() };
    this.ins = insertionTarget(tgt);
    const lat = this.site.lat * DEG;
    const la = launchAzimuth(lat, tgt.inc, this.ins.vIns);
    this.az = la.az;
    this.kick = (cfg.kickDeg ?? 3.0) * DEG;
    const r0 = this.padPosition(this.t);
    this.rocket = {
      r: r0, v: cross([0, 0, OMEGA_EARTH], r0), q: [0, 0, 0, 1], w: [0, 0, 0],
      stage: 0, boosters: !!this.spec.boosters, boostersBurning: false, boosterProp: this.spec.boosters?.propellant ?? 0,
      fairing: true, payload: true, prop: this.spec.stages.map((s) => s.propellant),
      engineOn: false, engineStartT: 0, throttle: 0, thrust: 0, guid: 'HOLD', liftoff: false, burnNo: 0, lastAccel: 0,
      dynQ: 0, mach: 0, vRel: 0, ambientP: 101325, aoa: 0, maxQ: 0, maxQT: 0, maxQLogged: false, machLogged: false,
      guidance: null, nextGuidT: 0, restartsLeft: this.spec.stages[this.spec.stages.length - 1].restarts,
    };
    this.holdOnPad(this.t);
    if (!la.feasible) this.log('warn', 'launch', 'inc', `目标倾角 ${cfg.target.inc.toFixed(1)}° 低于发射场纬度，按最小可达倾角 ${(la.incEff * RAD).toFixed(1)}° 发射`);
    this.log('info', 'system', 'cfg', `任务配置：${this.spec.name} · ${this.site.name} → ${cfg.target.name}，发射方位角 ${(this.az * RAD).toFixed(2)}°`);
  }

  /* ================= 公共接口 ================= */

  get utcMs() {
    return this.cfg.launchEpochMs + this.t * 1000;
  }
  get jd() {
    return this.jd0 + this.t / 86400;
  }
  theta(t = this.t) {
    return gmst(this.jd0 + t / 86400);
  }

  geometry(): VehicleGeometry {
    const s = this.spec;
    const sc = this.cfg.satellite;
    return {
      id: s.id,
      diameter: s.diameter,
      stages: s.stages.map((st, i) => ({
        name: st.name, length: st.length, diameter: st.diameter, fuel: st.fuel, engines: st.engines, solid: st.solid, vacuum: i > 0,
        flame: FUELS[st.fuel].flame, flameCore: FUELS[st.fuel].flameCore,
      })),
      boosters: s.boosters ? { count: s.boosters.count, engines: s.boosters.engines, length: s.boosters.length, diameter: s.boosters.diameter, fuel: s.boosters.fuel, solid: s.boosters.solid, flame: FUELS[s.boosters.fuel].flame, flameCore: FUELS[s.boosters.fuel].flameCore } : null,
      fairing: { length: s.fairing.length, diameter: s.fairing.diameter },
      recovery: s.recovery,
      livery: this.cfg.launcher.livery ?? 'classic',
      satellite: { kind: sc.kind ?? 'satellite', bus: sc.bus, wingLength: sc.wing.length, wingWidth: sc.wing.width, wingCount: sc.wing.count },
    };
  }

  command(c: Command) {
    switch (c.cmd) {
      case 'launch':
        if (this.phase === 'PRELAUNCH') {
          this.phase = 'COUNTDOWN';
          this.log('major', 'launch', 'countdown', `进入 ${this.cfg.countdown.toFixed(0)} 秒倒计时，自动发射程序启动`);
          // 短倒计时的首个动作可能恰好与启动指令同时发生。
          if(this.t===-10)this.log('info','launch','arms','T-10 s 勤务臂开始撤离');
          if(this.t===-5)this.log('info','launch','water','T-5 s 喷水降噪系统启动');
        }
        break;
      case 'scrub':
        if (this.phase === 'COUNTDOWN') {
          this.phase = 'PRELAUNCH';
          this.t = -this.cfg.countdown;
          this.rocket.engineOn = false;
          this.rocket.engineStartT = 0;
          this.rocket.thrust = 0;
          this.rocket.throttle = 0;
          this.holdOnPad(this.t);
          this.log('warn', 'launch', 'scrub', '发射中止，倒计时复位');
        }
        break;
      case 'adcs':
        if (this.sat) {
          const st = this.sat.settings;
          const prevMode = st.mode;
          const prevAct = st.actuator;
          Object.assign(st, c.settings);
          if (!['RW', 'CMG'].includes(st.actuator)) st.actuator = 'RW';
          st.spin = { rate: clamp(Number(st.spin?.rate) || 0, 0, 3), nutDamp: st.spin?.nutDamp !== false };
          if (st.actuator !== prevAct) {
            this.sat.ctrl.reset();
            this.log('info', 'attitude', 'act', st.actuator === 'CMG' ? '执行机构切换为控制力矩陀螺（4 × SGCMG 金字塔构型，奇异鲁棒操纵律）' : '执行机构切换为反作用飞轮');
          }
          if (c.settings.mode && c.settings.mode !== prevMode) {
            if (this.sat.cont?.on) this.stopCont('姿控模式改变，连续推力关闭', false);
            st.autoSequence = c.settings.autoSequence ?? false;
            this.sat.ctrl.reset();
            this.sat.qRefPrev = null;
            this.log('info', 'attitude', 'mode', `姿控模式切换：${ATT_MODE_NAMES[prevMode]} → ${ATT_MODE_NAMES[st.mode]}`);
          }
        }
        break;
      case 'maneuver':
        this.planManeuver(c.req);
        break;
      case 'cancelManeuver': {
        const m = this.maneuvers.find((x) => x.id === c.id);
        if (m && (m.status === 'planned' || m.status === 'slewing')) {
          m.status = 'aborted';
          if (this.sat && this.sat.settings.mode === 'THRUST') this.restoreAfterBurn();
          this.log('warn', 'orbit', 'mnv', `取消机动：${m.label}`);
        }
        break;
      }
      case 'env':
        Object.assign(this.cfg.env, c.env);
        break;
      case 'disturb':
        if (this.sat) {
          this.sat.extTorque = c.torque;
          this.sat.extTorqueUntil = this.t + c.duration;
          this.log('warn', 'attitude', 'dist', `注入外部扰动力矩 [${c.torque.map((x) => x.toFixed(2)).join(', ')}] N·m，持续 ${c.duration} s`);
        }
        break;
      case 'deploy':
        if (this.sat && this.sat.deploy < 1 && !this.sat.deploying) this.startDeploy();
        break;
      case 'kick':
        if (this.sat) {
          // 随机角速度脉冲：模拟碎片撞击或推力器误喷
          const mag = (c.degPerSec ?? 1 + this.rng.next() * 2) * DEG;
          const dir = unit(this.rng.gauss3(1));
          this.sat.w = add(this.sat.w, scale(dir, mag));
          this.log('warn', 'attitude', 'kick', `随机扰动脉冲：角速度增量 ${(mag * RAD).toFixed(2)}°/s，绕本体 [${dir.map((x) => x.toFixed(2)).join(', ')}]`);
        }
        break;
      case 'pilot':
        this.pilotCommand(c);
        break;
      case 'moon-orbit':
        this.injectMoon(c.alt, isLandingBody(c.body) ? c.body : 'moon');
        break;
      case 'capsule':
        this.capsuleCommand(c);
        break;
      case 'thrust':
        this.thrustCommand(c);
        break;
      case 'lander': {
        const L = this.lunar;
        const why = !L ? '着陆器还没有到达月球' : c.action === 'land' ? L.descend() : c.action === 'liftoff' ? L.liftoff() : L.abort();
        if (why) this.log('warn', 'orbit', 'lander', why);
        break;
      }
      case 'inject':
        this.injectOrbit(c);
        break;
      case 'companions':
        this.setCompanions(c.list);
        break;
    }
  }

  private pilotCommand(c: Extract<Command, { cmd: 'pilot' }>) {
    const P = this.pilot;
    if (this.phase === 'PRELAUNCH' || this.phase === 'COUNTDOWN' || this.phase === 'FAILED') return;
    if (c.on !== undefined && c.on !== P.on) {
      P.on = c.on;
      P.dir = null;
      P.input = [0, 0, 0];
      if (!c.on && P.satBurn && this.sat) {
        P.satBurn = false;
        this.sat.burning = false;
      }
      const where = this.sat ? '在轨：W/S A/D Q/E 施加姿态力矩，C 主发动机开关' : '上升段：W/S 俯仰 · A/D 偏航，Z/X 油门，C 发动机开关';
      this.log('info', 'system', 'pilot', c.on ? `切换为手动驾驶，自主导航关闭（${where}）` : '自主导航恢复，制导重新接管');
      if (!c.on && !this.sat && this.rocket.guidance) this.rocket.nextGuidT = this.t;
    }
    if (c.input) P.input = c.input.map((x) => clamp(Number(x) || 0, -1, 1)) as Vec3;
    if (c.throttle !== undefined && Number.isFinite(c.throttle)) P.throttle = clamp(c.throttle, 0, 1);
    if (c.engine && P.on) this.pilotEngine();
  }

  private pilotEngine() {
    const S = this.sat;
    if (S) {
      if (S.burning && !this.pilot.satBurn) return; // 计划机动执行中
      if (!S.burning && S.prop <= 0) return this.log('warn', 'orbit', 'pilot', '卫星推进剂耗尽，无法点火');
      this.pilot.satBurn = !S.burning;
      S.burning = this.pilot.satBurn;
      if (S.burning) S.dvBurn = 0;
      const el = rvToElements(S.r, S.v);
      this.log(S.burning ? 'major' : 'info', 'orbit', 'pilot', S.burning ? '手动点火：卫星主发动机沿本体 +X 推进' : `手动关机：累计 Δv ${S.dvBurn.toFixed(2)} m/s，当前轨道 ${fmtOrbit(el)}`);
      return;
    }
    const R = this.rocket;
    const st = this.spec.stages[R.stage];
    if (!st || !R.liftoff) return;
    if (st.solid) return this.log('warn', 'launch', 'pilot', `${st.name}为固体发动机，不能关机或节流`);
    if (R.engineOn) {
      R.engineOn = false;
      R.throttle = 0;
      const el = rvToElements(R.r, R.v);
      this.log('major', 'launch', 'pilot', `T+${this.t.toFixed(1)} s ${st.name}手动关机，${fmtOrbit(el)}`);
      if (R.stage < this.spec.stages.length - 1) this.scheduleOnce(`stagesep${R.stage}`, this.t + 2.0);
      else if (el.hp > 150e3 && R.payload) this.orbitAchieved();
    } else if (R.prop[R.stage] > 1 && (R.restartsLeft > 0 || this.t - R.engineStartT < 1)) {
      R.engineOn = true;
      R.engineStartT = this.t;
      R.restartsLeft--;
      R.burnNo++;
      if (this.phase === 'COAST' && R.payload) this.phase = 'ASCENT';
      this.log('major', 'launch', 'pilot', `T+${this.t.toFixed(1)} s ${st.name}手动再点火（剩余 ${Math.max(0, R.restartsLeft)} 次）`);
    } else this.log('warn', 'launch', 'pilot', R.prop[R.stage] > 1 ? `${st.name}再启动次数已用完` : `${st.name}推进剂耗尽`);
  }

  companions: { name: string; r: Vec3; v: Vec3 }[] = [];

  private setCompanions(list: CompanionSpec[]) {
    const f = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : d);
    this.companions = (Array.isArray(list) ? list : []).slice(0, 6).map((x, i) => {
      const hp = f(x.hp, 160, 400000, 500),
        ha = Math.max(hp, f(x.ha, 160, 400000, hp));
      const a = R_EARTH + ((hp + ha) / 2) * 1000;
      const e = ((ha - hp) * 1000) / (2 * R_EARTH + (hp + ha) * 1000);
      const { r, v } = elementsToRv(a, e, f(x.inc, 0, 180, 45) * DEG, f(x.raan, -360, 360, 0) * DEG, f(x.argp, -360, 360, 0) * DEG, f(x.nu, -360, 360, 0) * DEG);
      return { name: String(x.name ?? '').slice(0, 16) || `伴星 ${i + 1}`, r, v };
    });
    this.log('info', 'orbit', 'comp', this.companions.length ? `伴星更新：${this.companions.map((c) => c.name).join('、')}` : '伴星已清空');
  }

  /** 伴星按 J2 引力与大气阻力外推（面质比取典型小卫星）。 */
  private companionStep(dt: number) {
    const env = this.cfg.env;
    const acc = (r: Vec3, v: Vec3): Vec3 => {
      const g = gravityAccel(r, { j2: env.j2, j3j4: env.j3j4 });
      const alt = norm(r) - R_EARTH;
      if (env.drag && alt < 600e3) {
        const a = atmosphere(alt, env.densityScale);
        const vr = airRelativeVelocity(r, v);
        const k = -0.5 * a.rho * norm(vr) * 2.2 * 0.01;
        return [g[0] + k * vr[0], g[1] + k * vr[1], g[2] + k * vr[2]];
      }
      return g;
    };
    for (const c of this.companions) {
      let left = dt;
      while (left > 1e-9) {
        const h = Math.min(10, left);
        const s = rk4Trans(c.r, c.v, h, acc);
        c.r = s.r;
        c.v = s.v;
        left -= h;
      }
    }
    this.companions = this.companions.filter((c) => {
      if (norm(c.r) - R_EARTH > 100e3) return true;
      this.log('warn', 'orbit', 'comp-reentry', `${c.name}轨道衰减再入大气层`);
      return false;
    });
  }

  /** 直接入轨：跳过上升段，在 T+0 把星箭组合体放到指定轨道并立即分离。 */
  private injectOrbit(c: Extract<Command, { cmd: 'inject' }>) {
    if (this.phase !== 'PRELAUNCH') return;
    const hp = clamp(Math.min(c.hp, c.ha), 160, 400000) * 1000;
    const ha = clamp(Math.max(c.hp, c.ha), hp / 1000, 400000) * 1000;
    const a = R_EARTH + (hp + ha) / 2;
    const e = (ha - hp) / (2 * R_EARTH + hp + ha);
    const deg = (x: number | undefined, d: number) => (Number.isFinite(x) ? (x as number) : d) * DEG;
    const { r, v } = elementsToRv(a, e, clamp(c.inc, 0, 180) * DEG, deg(c.raan, 0), deg(c.argp, 0), deg(c.nu, 0));
    const R = this.rocket;
    this.t = 0;
    this.updateEphemeris();
    R.r = r;
    R.v = v;
    R.liftoff = true;
    R.engineOn = false;
    R.throttle = 0;
    R.thrust = 0;
    R.boosters = false;
    R.boostersBurning = false;
    R.fairing = false;
    R.stage = this.spec.stages.length - 1;
    R.q = this.rocketAttitude(unit(v));
    R.w = [0, 0, 0];
    this.orbitAchievedT = this.t;
    const el = rvToElements(r, v);
    this.result = { status: 'success', text: `直接入轨：${fmtOrbit(el)}` };
    this.log('major', 'orbit', 'inject', `跳过发射，直接注入轨道 ${fmtOrbit(el)}`);
    this.separatePayload();
  }

  /** 手动推力矢量：W/S 绕当地水平轴俯仰，A/D 绕当地垂线偏航，3°/s。 */
  private pilotDirection(dt: number, xNow: Vec3): Vec3 {
    const P = this.pilot;
    const R = this.rocket;
    let d = P.dir ?? xNow;
    const up = unit(R.r);
    const rate = 3 * DEG * dt;
    let hz = cross(d, up);
    if (norm(hz) < 1e-6) hz = cross(this.downrangeDir(R.r, this.t), up);
    hz = unit(hz);
    const rot = (v: Vec3, k: Vec3, a: number) => add(add(scale(v, Math.cos(a)), scale(cross(k, v), Math.sin(a))), scale(k, dot(k, v) * (1 - Math.cos(a))));
    // 正角绕 hz 使箭头抬向天顶；W（前推）低头。
    d = rot(d, hz, -P.input[0] * rate);
    d = rot(d, up, -P.input[1] * rate);
    P.dir = unit(d);
    return P.dir;
  }

  /** 推进仿真 dtTotal 秒；maxSteps 用于限制单次 CPU 开销 */
  advance(dtTotal: number, maxSteps = 20000): number {
    let done = 0;
    let steps = 0;
    while (done < dtTotal - 1e-9 && steps < maxSteps) {
      const dt = Math.min(this.chooseDt(dtTotal), dtTotal - done);
      this.step(dt);
      done += dt;
      steps++;
    }
    return done;
  }

  private chooseDt(dtTotal: number) {
    if (this.phase === 'PRELAUNCH' || this.phase === 'COUNTDOWN') return 0.05;
    if (this.phase === 'ASCENT') return this.headless ? 0.1 : this.rocket.guid === 'TERMINAL' ? 0.01 : 0.02;
    const warp = dtTotal; // 每次调用约对应 1 帧，dtTotal 越大表示时间加速越高
    let dt = this.sat ? 0.1 : 0.5;
    if (warp > 3) dt = 0.25;
    if (warp > 15) dt = 0.5;
    if (warp > 40) dt = 1.0;
    if (this.sat?.burning || this.rocket.engineOn) dt = Math.min(dt, 0.1);
    if (this.sat?.rcsOn || this.sat?.deploying) dt = Math.min(dt, 0.1);
    if (this.sat && this.sat.settings.mode === 'DETUMBLE') dt = Math.min(dt, 0.25);
    if (this.sat?.reentry) dt = Math.min(dt, 0.2);
    // 返回舱和登月舱在模块内部自行细分步长。
    if (this.capsule) return this.capsule.done ? (warp > 3 ? 1 : 0.1) : 0.1;
    if (this.lunar) {
      if (this.lunar.guided) return this.lunar.phase === 'LANDED' ? (warp > 40 ? 10 : 0.1) : 0.1;
      const next = this.lunar.snapshotNext();
      if (next !== null && next - this.t < 260) return 0.1;
    }
    if (this.sat && (this.sat.settings.mode === 'SPIN' || (this.sat.settings.actuator === 'CMG' && this.sat.attErrAngle > 0.5 * DEG))) dt = Math.min(dt, 0.1);
    if (this.sat && this.sat.settings.mode !== 'DETUMBLE' && this.sat.attErrAngle > 5 * DEG) dt = Math.min(dt, 0.5);
    // 地月 / 逃逸巡航段远离地球，引力梯度弱，放宽步长以支持数天量级的时间加速。
    if (this.xfer && this.xfer.stage === 'cruise' || this.xfer?.stage === 'done') {
      const r = norm(this.sat ? this.sat.r : this.rocket.r);
      const quiet = !this.rocket.engineOn && !this.sat?.burning && !this.sat?.rcsOn && !this.sat?.deploying && (this.sat?.attErrAngle ?? 0) < 2 * DEG;
      if (quiet && r > 3e7 && warp > 40) dt = Math.min(4, r / 2e7);
    }
    return dt;
  }

  /* ================= 主步进 ================= */

  step(dt: number) {
    this.stepDt = dt;
    const t0 = this.t;
    this.updateEphemeris();
    if (this.phase === 'PRELAUNCH') {
      this.holdOnPad(t0);
      return;
    }
    if (this.phase === 'COUNTDOWN') {
      // 终止于精确的 T0，不能因网络步长或浮点累积让离台和助推点火错后一帧。
      const held = Math.max(0, Math.min(-this.t, dt));
      this.countdownStep(held);
      this.t += held;
      if (this.t > -1e-9) this.t = 0;
      this.holdOnPad(this.t);
      if (this.t === 0 && !this.rocket.liftoff) this.liftoff();
      const push = this.thrustNow(this.rocket.ambientP);
      this.rocket.thrust = push.T + push.Tb;
      if (dt - held > 1e-9) this.step(dt - held);
      return;
    }
    // 上升段 / 滑行 / 在轨
    // 分离事件在 rocketStep 的 RK4 步末发生。新分离体已处于 t+dt，再积分会超前一整步。
    const debrisCount = this.debris.length;
    const hadSatellite = !!this.sat;
    const core = this.recovery;
    if (this.phase === 'ASCENT' || this.phase === 'COAST') this.rocketStep(dt);
    if (hadSatellite) this.satStep(dt);
    this.debrisStep(dt, debrisCount);
    if (core) this.recoveryStep(core, dt);
    if (this.companions.length) this.companionStep(dt);
    if (this.xfer && !this.headless) this.transferWatch();
    this.t += dt;
    if (!this.headless) this.stationStep();
  }

  /* ================= 发射台 / 倒计时 ================= */

  private padPosition(t: number): Vec3 {
    const e = geodeticToEcef(this.site.lat * DEG, this.site.lon * DEG, this.site.alt + 0.5);
    return ecefToEci(e, this.theta(t));
  }

  private holdOnPad(t: number) {
    const r = this.padPosition(t);
    this.rocket.r = r;
    this.rocket.v = cross([0, 0, OMEGA_EARTH], r);
    this.rocket.q = this.rocketAttitude(this.upAt(r, t));
    const atm = atmosphere(this.site.alt);
    this.rocket.ambientP = atm.p;
  }

  private upAt(r: Vec3, t: number): Vec3 {
    const g = eciToGeodetic(r, this.theta(t));
    const b = enuBasis(g.lat, g.lon);
    return ecefToEci(b.u, this.theta(t));
  }

  private downrangeDir(r: Vec3, t: number): Vec3 {
    const g = eciToGeodetic(r, this.theta(t));
    const b = enuBasis(g.lat, g.lon);
    const d: Vec3 = add(scale(b.n, Math.cos(this.az)), scale(b.e, Math.sin(this.az)));
    return ecefToEci(d, this.theta(t));
  }

  private countdownStep(dt: number) {
    const t1 = this.t + dt;
    const passes = (x: number) => this.t < x - 1e-9 && t1 >= x - 1e-9;
    if (passes(-10)) this.log('info', 'launch', 'arms', 'T-10 s 勤务臂开始撤离', -10);
    if (passes(-5)) this.log('info', 'launch', 'water', 'T-5 s 喷水降噪系统启动', -5);
    const st0 = this.spec.stages[0];
    if (!st0.solid && passes(-3)) {
      this.rocket.engineOn = true;
      this.rocket.engineStartT = -3;
      this.log('major', 'launch', 'ignite', `T-3 s ${st0.name}发动机点火，推力爬升`, -3);
    }
    if (this.rocket.engineOn) this.rocket.throttle = clamp((t1 - this.rocket.engineStartT) / 2.5, 0, 1);
  }

  private liftoff() {
    const R = this.rocket;
    R.liftoff = true;
    R.engineOn = true;
    R.throttle = 1;
    if (R.engineStartT > -2.5) R.engineStartT = -3; // 无倒计时预点火时视为已达额定推力
    if (this.spec.boosters) R.boostersBurning = true;
    this.phase = 'ASCENT';
    R.guid = 'VERTICAL';
    this.log('major', 'launch', 'liftoff', `起飞！${this.spec.name}从${this.site.name}升空`);
  }

  /* ================= 火箭动力学 ================= */

  private rocketMass(): number {
    const R = this.rocket;
    let m = 0;
    for (let i = R.stage; i < this.spec.stages.length; i++) m += this.spec.stages[i].dryMass + R.prop[i];
    if (R.boosters && this.spec.boosters) m += this.spec.boosters.count * (this.spec.boosters.dryMass + R.boosterProp);
    if (R.fairing) m += this.spec.fairing.mass;
    if (R.payload) m += this.satMass;
    return m;
  }

  /** 由推力轴方向构造火箭姿态：+X 箭体纵轴，+Z 腹部朝向地面（发射平面内） */
  private rocketAttitude(x: Vec3): Quat {
    const R = this.rocket;
    const r = R ? R.r : [1, 0, 0] as Vec3;
    const rh = unit(r);
    let z = add(neg(rh), scale(x, dot(rh, x)));
    if (norm(z) < 1e-3) z = this.downrangeDir(r, this.t);
    z = unit(sub(z, scale(x, dot(z, x))));
    const y = cross(z, x);
    return qFromBasis(x, y, z);
  }

  private thrustNow(p: number): { T: number; mdot: number; Tb: number; mdotB: number } {
    const R = this.rocket;
    let T = 0, mdot = 0, Tb = 0, mdotB = 0;
    if (R.engineOn && R.stage < this.spec.stages.length && R.prop[R.stage] > 0) {
      const s = this.spec.stages[R.stage];
      const thr = R.throttle;
      T = Math.max(0, s.thrustVac * thr - p * s.exitArea);
      mdot = s.mdot * thr;
    }
    if (R.boosters && R.boostersBurning && this.spec.boosters && R.boosterProp > 0) {
      const b = this.spec.boosters;
      // 固体药柱推力曲线：前段略高、尾段拖尾
      const frac = R.boosterProp / b.propellant;
      const prof = frac > 0.15 ? 1.0 + 0.08 * (frac - 0.5) : 0.35 + (0.65 * frac) / 0.15;
      Tb = b.count * Math.max(0, b.thrustVac * prof - p * b.exitArea);
      mdotB = b.count * b.mdot * prof;
    }
    return { T, mdot, Tb, mdotB };
  }

  private rocketStep(dt: number) {
    const R = this.rocket;
    const env = this.cfg.env;
    const th = this.theta();
    const geo = eciToGeodetic(R.r, th);
    const atm = atmosphere(geo.alt, 1);
    R.ambientP = atm.p;
    const vr = airRelativeVelocity(R.r, R.v);
    const vrn = norm(vr);
    R.vRel = vrn;
    R.mach = vrn / atm.a;
    R.dynQ = 0.5 * atm.rho * vrn * vrn;
    if (this.phase === 'ASCENT') this.ascentEventsCheck(geo.alt);

    // ---- 制导 ----
    const dirCmd = this.guidanceCommand(dt, geo.alt);
    // ---- 节流：最大动压 / 最大过载 ----
    const st = this.spec.stages[R.stage];
    if (R.engineOn && st && !st.solid && R.liftoff) {
      let thr = 1;
      const tb = this.thrustNow(atm.p);
      const m = this.rocketMass();
      if (R.dynQ > this.spec.maxQ * 0.9) thr = Math.min(thr, clamp(1 - (R.dynQ - this.spec.maxQ * 0.9) / (this.spec.maxQ * 0.25), st.throttleMin, 1));
      const aMaxT = this.spec.maxG * G0 * m - tb.Tb;
      const tFull = st.thrustVac - atm.p * st.exitArea;
      if (tFull > 0) thr = Math.min(thr, clamp(aMaxT / tFull, st.throttleMin, 1));
      const ramp = clamp((this.t - R.engineStartT) / 2.0, 0.05, 1);
      R.throttle = Math.min(thr, ramp) * (R.guid === 'TERMINAL' ? 1 : 1);
      // 手动油门仍受最大过载保护，下限为发动机最低节流。
      if (this.pilot.on) R.throttle = Math.min(R.throttle, Math.max(st.throttleMin, this.pilot.throttle));
    }
    // ---- 姿态（速率 / 角加速度受限的推力矢量跟踪）----
    this.rocketAttitudeStep(dirCmd, dt);

    // ---- 平动 RK4 ----
    const xb = qRotate(R.q, [1, 0, 0]);
    const tn = this.thrustNow(atm.p);
    const m0 = this.rocketMass();
    const mdotTot = tn.mdot + tn.mdotB;
    const Fthr = tn.T + tn.Tb;
    R.thrust = Fthr;
    const cdA = dragCoefficient(R.mach) * (R.fairing || R.stage === 0 ? this.spec.refArea : Math.PI * (this.spec.stages[Math.min(R.stage, this.spec.stages.length - 1)].diameter / 2) ** 2);
    const accel = (r: Vec3, v: Vec3, m: number): Vec3 => {
      const g = gravityAccel(r, { j2: env.j2, j3j4: env.j3j4 });
      let ax = g[0] + (Fthr / m) * xb[0], ay = g[1] + (Fthr / m) * xb[1], az = g[2] + (Fthr / m) * xb[2];
      const rn = norm(r);
      const alt = rn - R_EARTH;
      if (alt < 150e3) {
        const a2 = atmosphere(alt);
        const vrel = airRelativeVelocity(r, v);
        const vn = norm(vrel);
        const k = (-0.5 * a2.rho * vn * cdA) / m;
        ax += k * vrel[0]; ay += k * vrel[1]; az += k * vrel[2];
      }
      return [ax, ay, az];
    };
    const r0 = R.r, v0 = R.v;
    const mid = m0 - mdotTot * dt * 0.5, m1 = m0 - mdotTot * dt;
    const a1 = accel(r0, v0, m0);
    const r2 = addScaled(r0, v0, dt / 2), v2 = addScaled(v0, a1, dt / 2);
    const a2 = accel(r2, v2, mid);
    const r3 = addScaled(r0, v2, dt / 2), v3 = addScaled(v0, a2, dt / 2);
    const a3 = accel(r3, v3, mid);
    const r4 = addScaled(r0, v3, dt), v4 = addScaled(v0, a3, dt);
    const a4 = accel(r4, v4, m1);
    R.r = [
      r0[0] + (dt / 6) * (v0[0] + 2 * v2[0] + 2 * v3[0] + v4[0]),
      r0[1] + (dt / 6) * (v0[1] + 2 * v2[1] + 2 * v3[1] + v4[1]),
      r0[2] + (dt / 6) * (v0[2] + 2 * v2[2] + 2 * v3[2] + v4[2]),
    ];
    R.v = [
      v0[0] + (dt / 6) * (a1[0] + 2 * a2[0] + 2 * a3[0] + a4[0]),
      v0[1] + (dt / 6) * (a1[1] + 2 * a2[1] + 2 * a3[1] + a4[1]),
      v0[2] + (dt / 6) * (a1[2] + 2 * a2[2] + 2 * a3[2] + a4[2]),
    ];
    R.lastAccel = norm(sub(a1, gravityAccel(r0, { j2: env.j2, j3j4: env.j3j4 }))) / G0;
    // ---- 推进剂消耗 ----
    if (tn.mdot > 0) R.prop[R.stage] = Math.max(0, R.prop[R.stage] - tn.mdot * dt);
    if (tn.mdotB > 0 && this.spec.boosters) R.boosterProp = Math.max(0, R.boosterProp - (tn.mdotB / this.spec.boosters.count) * dt);
    this.stagingLogic(geo.alt);
    this.checkGround();
    if (this.headless && this.phase === 'ASCENT' && this.ascentLog.length < 4000 && Math.floor((this.t + dt) / 2) !== Math.floor(this.t / 2)) {
      this.ascentLog.push({ t: this.t, alt: geo.alt, vel: norm(R.v), q: R.dynQ, accel: R.lastAccel });
    }
  }

  private rocketAttitudeStep(dirCmd: Vec3, dt: number) {
    const R = this.rocket;
    const x = qRotate(R.q, [1, 0, 0]);
    const ang = angleBetween(x, dirCmd);
    const maxRate = (R.stage === 0 ? 3.0 : 5.0) * DEG;
    const maxAcc = (R.stage === 0 ? 1.5 : 4.0) * DEG;
    let axis = cross(x, dirCmd);
    const an = norm(axis);
    axis = an > 1e-12 ? scale(axis, 1 / an) : [0, 0, 0];
    const wDes = Math.min(maxRate, Math.sqrt(2 * maxAcc * ang) * 0.9, ang / Math.max(dt, 1e-3));
    const wDesV = scale(axis, wDes);
    // 惯性系角速度向期望值逼近（角加速度限制）
    const wI = qRotate(R.q, R.w);
    const dw = sub(wDesV, wI);
    const dwn = norm(dw);
    const lim = maxAcc * dt;
    const wNew = dwn > lim ? add(wI, scale(dw, lim / dwn)) : wDesV;
    const rot = norm(wNew) * dt;
    let xNew = x;
    if (rot > 1e-12) {
      const qr = qFromAxisAngle(wNew, rot);
      xNew = unit(qRotate(qr, x));
    }
    R.q = this.rocketAttitude(xNew);
    R.w = qRotateInv(R.q, wNew);
  }

  /** 剩余燃烧段描述（供闭环制导预测） */
  private burnSegments(): BurnSegment[] {
    const R = this.rocket;
    const segs: BurnSegment[] = [];
    for (let i = R.stage; i < this.spec.stages.length; i++) {
      const s = this.spec.stages[i];
      let drop = s.dryMass;
      if (i === this.spec.stages.length - 1) drop = 0;
      segs.push({ thrust: s.thrustVac, mdot: s.mdot, prop: R.prop[i], dropAfter: drop, coastAfter: 5, canCutoff: !s.solid, maxAccel: this.spec.maxG * G0, throttleMin: s.throttleMin });
    }
    return segs;
  }

  private guidanceCommand(dt: number, alt: number): Vec3 {
    const R = this.rocket;
    const t = this.t;
    const up = unit(R.r);
    const xNow = qRotate(R.q, [1, 0, 0]);
    if (this.pilot.on && R.liftoff) return this.pilotDirection(dt, xNow);
    switch (R.guid) {
      case 'VERTICAL': {
        if (t > 6 && alt - this.site.alt > 120) {
          R.guid = 'PITCHOVER';
          this.log('info', 'launch', 'pitch', `T+${t.toFixed(0)} s 程序转弯开始，转弯角 ${(this.kick * RAD).toFixed(2)}°`);
        }
        return this.upAt(R.r, t);
      }
      case 'PITCHOVER': {
        const d = this.downrangeDir(R.r, t);
        const u = this.upAt(R.r, t);
        const k = Math.min(this.kick, ((t - 6) / 10) * this.kick);
        const dir = unit(add(scale(u, Math.cos(k)), scale(d, Math.sin(k))));
        const vr = airRelativeVelocity(R.r, R.v);
        if (t > 16 && angleBetween(vr, u) >= this.kick * 0.97) {
          R.guid = 'GRAVITY_TURN';
          this.log('info', 'launch', 'gt', `T+${t.toFixed(0)} s 进入零攻角重力转弯`);
        }
        if (t > 40) R.guid = 'GRAVITY_TURN';
        return dir;
      }
      case 'GRAVITY_TURN': {
        const vr = airRelativeVelocity(R.r, R.v);
        R.aoa = angleBetween(xNow, vr) * RAD;
        return unit(vr);
      }
      case 'CLOSED_LOOP':
      case 'TERMINAL': {
        const G = R.guidance!;
        if (R.guid === 'CLOSED_LOOP' && t >= R.nextGuidT) {
          const st = G.update(t, R.r, R.v, this.rocketMass(), this.burnSegments(), this.headless ? 1 : 2, this.headless ? 4 : 2);
          R.nextGuidT = t + (this.headless ? 2 : 1);
          const tgoNow = st.tgo;
          const isLastLiquid = !this.spec.stages[R.stage].solid && R.stage === this.lastStageIndex();
          if (tgoNow < 12 && isLastLiquid) {
            R.guid = 'TERMINAL';
            this.log('info', 'launch', 'term', `末段制导：冻结导引参数，按能量关机（tgo ${tgoNow.toFixed(1)} s）`);
          }
        }
        // 能量关机
        const E = 0.5 * dot(R.v, R.v) - MU_EARTH / norm(R.r);
        const st = this.spec.stages[R.stage];
        if (R.engineOn && !st.solid && E >= G.energyT) {
          this.cutoff('insertion');
          return xNow;
        }
        return G.dirAt(t, R.r, R.v);
      }
      case 'APOGEE_COAST': {
        const el = rvToElements(R.r, R.v);
        const prograde = unit(cross(unit(cross(R.r, R.v)), unit(R.r)));
        const dvNeed = Math.sqrt(MU_EARTH * (2 / el.ra - 1 / ((this.ins.rpT + el.ra) / 2))) - Math.sqrt(MU_EARTH * (2 / el.ra - 1 / el.a));
        const st = this.spec.stages[R.stage];
        const m = this.rocketMass();
        const burnT = (m * (1 - Math.exp(-dvNeed / (st.ispVac * G0)))) / st.mdot;
        const tApo = timeToTrueAnomaly(el, Math.PI);
        if ((tApo < burnT / 2 || (el.nu > Math.PI && el.nu < Math.PI + 0.3)) && R.restartsLeft > 0 && R.prop[R.stage] > 1) {
          R.guid = 'CIRCULARIZE';
          R.engineOn = true;
          R.engineStartT = t;
          R.restartsLeft--;
          R.burnNo++;
          this.log('major', 'launch', 'burn2', `${st.name}二次点火（远地点圆化，需 Δv ≈ ${dvNeed.toFixed(0)} m/s）`);
        }
        return prograde;
      }
      case 'CIRCULARIZE': {
        const el = rvToElements(R.r, R.v);
        const prograde = unit(cross(unit(cross(R.r, R.v)), unit(R.r)));
        if (el.rp >= this.ins.rpT - 300 || el.e < 2e-4) {
          this.cutoff('circularized');
        }
        return prograde;
      }
      case 'COAST':
      case 'ORIENT': {
        return unit(R.v);
      }
      case 'PARKING_COAST': {
        const X = this.xfer!;
        const st = this.spec.stages[R.stage];
        if (t >= X.tIgn && !R.engineOn && R.restartsLeft > 0 && R.prop[R.stage] > 1) {
          R.guid = 'TRANSFER_BURN';
          R.engineOn = true;
          R.engineStartT = t;
          R.restartsLeft--;
          R.burnNo++;
          X.stage = 'burn';
          this.phase = 'ASCENT';
          this.log('major', 'launch', 'burn2', X.kind === 'moon' ? `${st.name}二次点火：地月转移（TLI）` : `${st.name}二次点火：近地点逃逸加速`);
        }
        return unit(R.v);
      }
      case 'TRANSFER_BURN': {
        const X = this.xfer!;
        const E = 0.5 * dot(R.v, R.v) - MU_EARTH / norm(R.r);
        if (R.engineOn && E >= X.energy) {
          this.cutoff('transfer');
          return xNow;
        }
        return unit(R.v);
      }
      default:
        return xNow;
    }
  }

  private lastStageIndex() {
    return this.spec.stages.length - 1;
  }

  private cutoff(reason: 'insertion' | 'circularized' | 'depletion' | 'transfer') {
    const R = this.rocket;
    R.engineOn = false;
    R.throttle = 0;
    if (reason === 'transfer') return this.transferCutoff();
    const st = this.spec.stages[R.stage];
    const el = rvToElements(R.r, R.v);
    if (reason === 'insertion') {
      this.log('major', 'launch', 'seco', `${st.name}关机（SECO-${R.burnNo + 1}），入轨参数 ${fmtOrbit(el)}`);
      if (this.ins.twoBurn) {
        R.guid = 'APOGEE_COAST';
        this.phase = 'COAST';
        this.log('info', 'launch', 'coast', `滑行段：等待远地点进行二次点火（约 ${(timeToTrueAnomaly(el, Math.PI) / 60).toFixed(1)} min）`);
        return;
      }
    } else if (reason === 'circularized') {
      this.log('major', 'launch', 'seco2', `${st.name}二次关机，轨道 ${fmtOrbit(el)}`);
    }
    this.orbitAchieved();
  }

  private orbitAchieved() {
    const R = this.rocket;
    const el = rvToElements(R.r, R.v);
    if (this.xfer && this.xfer.stage === 'parking' && !this.headless) return this.planTransfer(el);
    R.guid = 'ORIENT';
    this.phase = 'COAST';
    this.orbitAchievedT = this.t;
    const tgt = this.cfg.target;
    const dp = el.hp / 1000 - tgt.perigeeAlt, da = el.ha / 1000 - tgt.apogeeAlt, di = el.i * RAD - tgt.inc;
    if (el.hp > 150e3) {
      this.result = { status: 'success', text: `成功入轨：${fmtOrbit(el)}（偏差 Δhp ${dp.toFixed(1)} km，Δha ${da.toFixed(1)} km，Δi ${di.toFixed(3)}°）` };
      this.log('success', 'launch', 'orbit', `入轨成功！近地点 ${(el.hp / 1000).toFixed(1)} km 远地点 ${(el.ha / 1000).toFixed(1)} km 倾角 ${(el.i * RAD).toFixed(3)}°`);
    } else {
      this.result = { status: 'partial', text: `进入低轨：${fmtOrbit(el)}` };
      this.log('warn', 'launch', 'orbit', `近地点偏低 ${(el.hp / 1000).toFixed(1)} km`);
    }
    if (this.headless) return;
  }

  /** 停泊轨道入轨后规划二次点火：地月转移（TLI）或近地点逃逸。 */
  private planTransfer(el: ReturnType<typeof rvToElements>) {
    const R = this.rocket;
    const X = this.xfer!;
    const st = this.spec.stages[R.stage];
    R.guid = 'PARKING_COAST';
    this.phase = 'COAST';
    const m = this.rocketMass();
    const dvAvail = st.ispVac * G0 * Math.log(m / Math.max(1, m - R.prop[R.stage]));
    const burnFor = (dv: number) => (m * (1 - Math.exp(-dv / (st.ispVac * G0)))) / st.mdot;
    let dvNeed = 0;
    if (X.kind === 'moon') {
      const p = planLunarTransfer(R.r, R.v, this.t, this.jd, burnFor(3150));
      X.tIgn = p.tIgn;
      X.tArr = p.tArr;
      X.energy = p.targetEnergy;
      X.miss = p.missKm;
      dvNeed = p.dv;
      this.log('major', 'launch', 'parking', `进入停泊轨道 ${fmtOrbit(el)}，滑行 ${((p.tIgn - this.t) / 60).toFixed(1)} min 后 TLI 点火（Δv ≈ ${p.dv.toFixed(0)} m/s，预计 ${((p.tArr - p.tIgn) / 86400).toFixed(2)} 天后抵达，${lunarText(p.betaDeg, p.missKm)}）`);
    } else {
      const vInf = (this.cfg.target.vInfKmS ?? 3) * 1000;
      const outward = !['mercury', 'venus'].includes(X.kind);
      const p = planEscape(R.r, R.v, this.t, this.jd, vInf, outward, burnFor(3600));
      X.tIgn = p.tIgn;
      X.energy = p.targetEnergy;
      dvNeed = p.dv;
      this.log('major', 'launch', 'parking', `进入停泊轨道 ${fmtOrbit(el)}，滑行 ${((p.tIgn - this.t) / 60).toFixed(1)} min 后近地点逃逸点火（v∞ ${(vInf / 1000).toFixed(2)} km/s，Δv ≈ ${p.dv.toFixed(0)} m/s，渐近线偏差 ${p.alignDeg.toFixed(1)}°，出面 ${p.outOfPlaneDeg.toFixed(1)}°）`);
    }
    if (dvAvail < dvNeed) this.log('warn', 'launch', 'xfer-dv', `末级剩余 Δv 约 ${dvAvail.toFixed(0)} m/s，低于所需 ${dvNeed.toFixed(0)} m/s，转移轨道将达不到目标`);
    if (R.restartsLeft <= 0) this.log('warn', 'launch', 'xfer-restart', `${st.name}已无再启动次数，无法执行二次点火`);
  }

  /** 地月转移中途修正：卫星推进系统执行脉冲修正，推进剂按火箭方程扣除。 */
  private tcm(name: string) {
    const X = this.xfer!;
    const S = this.sat!;
    X.flags.add(name === 'TCM-1' ? 'tcm1' : 'tcm2');
    const res = lunarCorrection(S.r, S.v, this.jd, this.cfg.satellite.kind === 'lanyue' ? 110e3 : undefined);
    const sc = this.cfg.satellite;
    let dv = res.dv;
    let mag = norm(dv);
    const m0 = sc.dryMass + S.prop;
    const dvMax = sc.engine.isp * G0 * Math.log(m0 / sc.dryMass);
    if (mag > dvMax) (dv = scale(dv, dvMax / mag)), (mag = dvMax);
    if (mag < 0.05) return this.log('info', 'orbit', 'tcm', `${name}：弹道已满足要求，取消修正（预测近月高度 ${((res.before - R_MOON) / 1000).toFixed(0)} km）`);
    S.v = add(S.v, dv);
    S.prop = Math.max(0, S.prop - m0 * (1 - Math.exp(-mag / (sc.engine.isp * G0))));
    X.tArr = this.t + res.tArr;
    X.miss = res.after / 1000;
    this.log('major', 'orbit', 'tcm', `${name} 中途修正 Δv ${mag.toFixed(2)} m/s：预测近月距离 ${(res.before / 1000).toFixed(0)} → ${(res.after / 1000).toFixed(0)} km（近月高度 ${((res.after - R_MOON) / 1000).toFixed(0)} km）`);
  }

  private transferSnap(): Telemetry['transfer'] {
    const X = this.xfer;
    if (!X) return null;
    const r = this.sat ? this.sat.r : this.rocket.r;
    const moonKm = X.kind === 'moon' && X.stage !== 'parking' ? norm(sub(r, this.sunCache.moon)) / 1000 : null;
    const el = rvToElements(r, this.sat ? this.sat.v : this.rocket.v);
    const text =
      X.stage === 'parking'
        ? Number.isFinite(X.tIgn) ? `停泊轨道滑行，T+${X.tIgn.toFixed(0)} s ${X.kind === 'moon' ? 'TLI' : '逃逸'}点火` : '上升段 · 入轨后进入停泊轨道'
        : X.stage === 'burn'
          ? X.kind === 'moon' ? 'TLI 点火中' : '逃逸点火中'
          : X.kind === 'moon'
            ? `${X.stage === 'done' ? '飞越月球后' : '地月转移飞行'}，距月心 ${moonKm?.toFixed(0)} km`
            : `逃逸飞行，地心距离 ${(norm(r) / 1e3).toFixed(0)} km`;
    return {
      kind: X.kind, stage: X.stage, tIgn: Number.isFinite(X.tIgn) ? X.tIgn : -1, tArr: X.tArr, moonKm, minMoonKm: Number.isFinite(X.minMoon) ? X.minMoon : null,
      predictedMissKm: X.miss, c3: el.e >= 1 ? (2 * el.energy) / 1e6 : null, text,
    };
  }

  private transferCutoff() {
    const R = this.rocket;
    const X = this.xfer!;
    const st = this.spec.stages[R.stage];
    const el = rvToElements(R.r, R.v);
    X.stage = 'cruise';
    R.guid = 'ORIENT';
    this.phase = 'COAST';
    this.orbitAchievedT = this.t;
    if (X.kind === 'moon') {
      const p = planLunarTransfer(R.r, R.v, this.t, this.jd, 0);
      void p;
      const arr = new Date(this.cfg.launchEpochMs + X.tArr * 1000).toISOString().slice(0, 16).replace('T', ' ');
      this.log('success', 'launch', 'orbit', `${st.name}关机，进入地月转移轨道：近地点 ${(el.hp / 1000).toFixed(0)} km · 远地点 ${(el.ha / 1000).toFixed(0)} km，预计 ${arr} UTC 抵达月球附近`);
      this.result = { status: 'success', text: `成功进入地月转移轨道，远地点 ${(el.ha / 1000).toFixed(0)} km，预计 ${arr} UTC 抵达月球附近` };
    } else {
      const c3 = (2 * el.energy) / 1e6;
      this.log('success', 'launch', 'orbit', `${st.name}关机，进入逃逸双曲线：C3 = ${c3.toFixed(2)} km²/s²，e = ${el.e.toFixed(3)}`);
      this.result = { status: 'success', text: `成功进入逃逸轨道：C3 = ${c3.toFixed(2)} km²/s²，飞往${PLANETS[X.kind as PlanetId].name}` };
    }
  }

  /** 转移飞行监视：月球交会、最近点、撞击，或飞出地球影响球。 */
  private transferWatch() {
    const X = this.xfer;
    if (!X || (X.stage !== 'cruise' && X.stage !== 'done')) return;
    if (this.lunar) {
      X.minMoon = Math.min(X.minMoon, norm(this.lunar.r) / 1000);
      return;
    }
    const r = this.sat ? this.sat.r : this.rocket.r;
    if (X.kind === 'moon' && X.stage === 'cruise' && this.sat && !this.sat.burning) {
      if (!X.flags.has('tcm1') && this.t > this.orbitAchievedT + 3 * 3600) this.tcm('TCM-1');
      else if (X.flags.has('tcm1') && !X.flags.has('tcm2') && this.t > X.tArr - 20 * 3600) this.tcm('TCM-2');
    }
    if (X.kind === 'moon') {
      const d = norm(sub(r, moonPosition(this.jd))) / 1000;
      if (d < X.minMoon) X.minMoon = d;
      if (d < 66100 && !X.flags.has('soi')) {
        X.flags.add('soi');
        this.log('success', 'orbit', 'lunar', `月球交会！航天器距月心 ${d.toFixed(0)} km，进入月球引力影响范围`);
        this.result = { status: 'success', text: `地月转移成功：距月心 ${d.toFixed(0)} km，正在接近月球` };
        if (this.cfg.satellite.kind === 'lanyue' && this.sat) {
          this.enterLunar();
          return;
        }
      }
      if (d < R_MOON / 1000 && !X.flags.has('impact')) {
        X.flags.add('impact');
        this.log('fail', 'orbit', 'lunar-impact', '航天器撞击月面');
        this.result = { status: 'failed', text: '航天器撞击月球表面' };
        if (this.sat) this.sat = null;
        this.phase = 'FAILED';
      }
      if (d > X.minMoon + 20 + X.minMoon * 0.002 && X.prevMoon < 400000 && !X.flags.has('closest') && X.minMoon < 200000 && this.t > X.tArr - 2 * 86400) {
        X.flags.add('closest');
        X.stage = 'done';
        const alt = X.minMoon - R_MOON / 1000;
        this.log(X.minMoon < 66100 ? 'success' : 'warn', 'orbit', 'lunar-min', `月球最近点：距月心 ${X.minMoon.toFixed(0)} km（近月高度 ${alt.toFixed(0)} km）`);
        if (X.minMoon < 66100) this.result = { status: 'success', text: `地月转移与月球交会成功：近月高度 ${alt.toFixed(0)} km` };
        else this.result = { status: 'partial', text: `未进入月球影响球，最近距月心 ${X.minMoon.toFixed(0)} km` };
      }
      X.prevMoon = d;
    } else {
      const dist = norm(r) / 1000;
      if (dist > 925000 && !X.flags.has('soi')) {
        X.flags.add('soi');
        X.stage = 'done';
        this.log('success', 'orbit', 'escape', `飞出地球引力影响范围（${(dist / 1e4).toFixed(1)} 万 km），进入日心转移轨道，目标${PLANETS[X.kind as PlanetId].name}`);
        this.result = { status: 'success', text: `成功逃逸地球，进入飞往${PLANETS[X.kind as PlanetId].name}的日心转移轨道` };
      }
    }
  }

  private stagingLogic(alt: number) {
    const R = this.rocket;
    const sp = this.spec;
    // 助推器燃尽分离
    if (R.boosters && sp.boosters && R.boosterProp <= 0 && R.boostersBurning) {
      R.boostersBurning = false;
      this.log('info', 'launch', 'beco', `T+${this.t.toFixed(1)} s 助推器燃尽`);
      this.scheduleOnce('boostersep', this.t + 1.0);
    }
    if (this.dueOnce('boostersep')) {
      R.boosters = false;
      const b = sp.boosters!;
      for (let i = 0; i < b.count; i++) {
        const ang = (i / b.count) * Math.PI * 2 + Math.PI / 4;
        const yb = qRotate(R.q, [0, Math.cos(ang), Math.sin(ang)]);
        this.spawnDebris('booster', i, add(R.r, scale(yb, sp.diameter / 2 + b.diameter / 2)), add(R.v, scale(yb, 4)), R.q, b.dryMass, 1.2 * Math.PI * (b.diameter / 2) ** 2 * 3, `助推器 ${i + 1}`);
      }
      this.log('major', 'launch', 'bsep', `T+${this.t.toFixed(1)} s 助推器分离（高度 ${(alt / 1000).toFixed(1)} km）`);
    }
    // 整流罩抛罩：高度 > 105 km 且热流足够小
    if (R.fairing && alt > 105e3 && R.dynQ < 150 && R.stage >= 0 && this.phase === 'ASCENT') {
      R.fairing = false;
      for (let i = 0; i < 2; i++) {
        const side = qRotate(R.q, [0, i === 0 ? 1 : -1, 0]);
        this.spawnDebris('fairing', i, add(R.r, add(scale(qRotate(R.q, [1, 0, 0]), 12), scale(side, 1.5))), add(R.v, scale(side, 3)), R.q, sp.fairing.mass / 2, 25, `整流罩 ${i === 0 ? 'A' : 'B'}`);
      }
      this.log('major', 'launch', 'fairing', `T+${this.t.toFixed(1)} s 整流罩分离（高度 ${(alt / 1000).toFixed(1)} km）`);
    }
    // 可回收芯一级：留足回收推进剂后提前关机
    if (sp.recovery && R.stage === 0 && R.engineOn && R.prop[0] <= recoveryReserveKg(sp)) {
      R.engineOn = false;
      R.throttle = 0;
      this.log('major', 'launch', 'meco0', `T+${this.t.toFixed(1)} s ${sp.stages[0].name}关机（预留 ${(R.prop[0] / 1000).toFixed(1)} t 回收推进剂）`);
      this.scheduleOnce('stagesep0', this.t + 2.0);
    }
    // 当前级燃尽
    const st = sp.stages[R.stage];
    if (st && R.engineOn && R.prop[R.stage] <= 0) {
      R.engineOn = false;
      R.throttle = 0;
      if (R.stage < sp.stages.length - 1) {
        this.log('major', 'launch', `meco${R.stage}`, `T+${this.t.toFixed(1)} s ${st.name}关机（推进剂耗尽）`);
        this.scheduleOnce(`stagesep${R.stage}`, this.t + 2.0);
      } else {
        // 末级耗尽
        const el = rvToElements(R.r, R.v);
        this.log('warn', 'launch', 'depl', `${st.name}推进剂耗尽，${fmtOrbit(el)}`);
        if (el.hp > 150e3) {
          this.orbitAchieved();
          this.result = { status: 'partial', text: `末级耗尽，进入非标称轨道 ${fmtOrbit(el)}` };
        } else this.fail(`末级推进剂耗尽仍未入轨（近地点 ${(el.hp / 1000).toFixed(0)} km）`);
      }
    }
    if (this.dueOnce(`stagesep${R.stage}`)) {
      const spent = sp.stages[R.stage];
      const xb = qRotate(R.q, [1, 0, 0]);
      if (R.stage === 0 && sp.recovery) this.releaseCore(xb);
      else this.spawnDebris('stage', R.stage, addScaled(R.r, xb, -spent.length * 0.6), addScaled(R.v, xb, -1.5), R.q, spent.dryMass, Math.PI * (spent.diameter / 2) ** 2 * 1.5, `${spent.name}残骸`);
      R.stage++;
      this.log('major', 'launch', `sep${R.stage}`, `T+${this.t.toFixed(1)} s 级间分离（高度 ${(alt / 1000).toFixed(1)} km，速度 ${(norm(R.v) / 1000).toFixed(2)} km/s）`);
      this.scheduleOnce(`ignite${R.stage}`, this.t + 2.5);
    }
    if (this.dueOnce(`ignite${R.stage}`)) {
      const ns = sp.stages[R.stage];
      R.engineOn = true;
      R.engineStartT = this.t;
      R.throttle = ns.solid ? 1 : 0.05;
      this.log('major', 'launch', `ign${R.stage}`, `T+${this.t.toFixed(1)} s ${ns.name}点火`);
      if (!R.guidance) {
        const G = new ClosedLoopGuidance(this.ins.rIns, this.ins.energyIns, this.targetPlaneNormal());
        // 初值：当前航迹角
        const rh = unit(R.r);
        const vr = dot(R.v, rh);
        const vh = Math.sqrt(Math.max(1, dot(R.v, R.v) - vr * vr));
        const A0 = vr / vh;
        const segs = this.burnSegments();
        const tb = segs.reduce((s, g) => s + g.prop / g.mdot, 0);
        G.st.A = A0;
        G.st.B = -A0 / Math.max(tb, 60);
        G.st.t0 = this.t;
        G.update(this.t, R.r, R.v, this.rocketMass(), segs, 8, 2);
        R.guidance = G;
        R.nextGuidT = this.t + 1;
        this.log('info', 'launch', 'clg', `闭环迭代制导接入：预计关机 tgo ${G.st.tgo.toFixed(0)} s，${G.st.feasible ? '能量可达' : '⚠ 预测能量不足'}`);
      }
      R.guid = 'CLOSED_LOOP';
    }
    // 入轨后分离载荷
    if (this.orbitAchievedT >= 0 && R.payload && this.t - this.orbitAchievedT > 30 && !this.headless) this.separatePayload();
  }

  /** 芯一级分离：转入独立的回收飞行 */
  private releaseCore(xb: Vec3) {
    const R = this.rocket, s = this.spec.stages[0], sepT = this.t + this.stepDt;
    const init: RecoveryInit = {
      mode: this.spec.recovery!, sepT, jdAtSep: this.jd0 + sepT / 86400,
      r: [...R.r], v: addScaled(R.v, xb, -3), q: [...R.q], propAtSep: R.prop[0], dryMass: s.dryMass, diameter: s.diameter, stageLength: s.length,
      thrustVac: s.thrustVac, engines: s.engines, ispVac: s.ispVac, siteLatDeg: this.site.lat, siteLonDeg: this.site.lon, siteAltM: this.site.alt, site: null,
    };
    if (this.headless) {
      this.sepInit = init;
      return;
    }
    // 用真实分离状态重新求一次着陆场，弹道回收的驳船才能停在实际落点。
    const { info, aim } = planRecoveryFlight(init);
    this.recoverySite = info.site;
    this.recovery = new RecoveryFlight({ ...init, site: info.site, aim });
    this.recoveryLogged = 0;
    this.log('major', 'launch', 'recsep', `芯一级转入${init.mode === 'rtls' ? '返场' : '下行'}回收，剩余推进剂 ${(init.propAtSep / 1000).toFixed(1)} t，目标${info.site.label}`);
  }

  private recoveryStep(core: RecoveryFlight, dt: number) {
    core.step(dt);
    for (; this.recoveryLogged < core.milestones.length; this.recoveryLogged++) {
      const m = core.milestones[this.recoveryLogged], at = core.sepT + m.t;
      if (m.key === 'land') this.log('success', 'launch', 'rec-land', `T+${at.toFixed(0)} s ${core.message}，落点偏差 ${core.snapshot(this.theta()).distanceToSite.toFixed(0)} m`, at);
      else if (m.key === 'fail') this.log('warn', 'launch', 'rec-fail', `T+${at.toFixed(0)} s 芯一级${core.message}`, at);
      else this.log('major', 'launch', `rec-${m.key}`, `T+${at.toFixed(1)} s 芯一级${RECOVERY_ACTIONS[m.key]}`, at);
    }
  }

  /** 供会话在规划完成后告知着陆场位置，分离前即可布置场坪 */
  setRecoverySite(site: RecoveryInfo['site'] | null) {
    this.recoverySite = site;
  }

  private targetPlaneNormal(): Vec3 {
    // 当前位置与发射方位确定的目标轨道面（惯性）法向，按目标倾角修正
    const R = this.rocket;
    const r = unit(R.r);
    const inc = this.cfg.target.inc * DEG;
    // 解 n·ẑ = cos i，n ⟂ r，选择与当前角动量最接近者
    const hNow = unit(cross(R.r, R.v));
    const z: Vec3 = [0, 0, 1];
    const a = sub(z, scale(r, r[2]));
    const an = norm(a);
    if (an < 1e-6) return hNow;
    const e1 = scale(a, 1 / an), e2 = cross(r, e1);
    const c = Math.cos(inc) / an;
    if (Math.abs(c) > 1) return hNow;
    const s = Math.sqrt(1 - c * c);
    const n1 = add(scale(e1, c), scale(e2, s)), n2 = add(scale(e1, c), scale(e2, -s));
    return dot(n1, hNow) > dot(n2, hNow) ? n1 : n2;
  }

  private ascentEventsCheck(alt: number) {
    const R = this.rocket;
    if (R.dynQ > R.maxQ) {
      R.maxQ = R.dynQ;
      R.maxQT = this.t;
    } else if (!R.maxQLogged && R.maxQ > 5000 && R.dynQ < R.maxQ * 0.97) {
      R.maxQLogged = true;
      this.log('info', 'launch', 'maxq', `T+${R.maxQT.toFixed(1)} s 通过最大动压 ${(R.maxQ / 1000).toFixed(1)} kPa`);
    }
    if (!R.machLogged && R.mach >= 1) {
      R.machLogged = true;
      this.log('info', 'launch', 'mach1', `T+${this.t.toFixed(1)} s 突破音速（高度 ${(alt / 1000).toFixed(1)} km）`);
    }
  }

  private checkGround() {
    const R = this.rocket;
    if (!R.liftoff) return;
    const g = eciToGeodetic(R.r, this.theta());
    if (g.alt < -1 && dot(R.v, R.r) < 0) {
      this.breakup = { kind: 'rocket', t: this.t, lat: g.lat * RAD, lon: g.lon * RAD, alt: 0, peakHeat: 0, peakG: R.maxQ / 1000, duration: this.t, speed: norm(airRelativeVelocity(R.r, R.v)) };
      this.fail(`箭体坠地（${(g.lat * RAD).toFixed(2)}°, ${(g.lon * RAD).toFixed(2)}°，触地速度 ${norm(airRelativeVelocity(R.r, R.v)).toFixed(0)} m/s）`);
    }
  }

  private fail(reason: string) {
    if (this.phase === 'FAILED') return;
    this.phase = 'FAILED';
    this.rocket.engineOn = false;
    this.result = { status: 'failed', text: reason };
    this.log('fail', 'launch', 'fail', `任务失败：${reason}`);
  }

  /* ================= 星箭分离 ================= */

  private separatePayload() {
    const R = this.rocket;
    const sc = this.cfg.satellite;
    R.payload = false;
    const xb = qRotate(R.q, [1, 0, 0]);
    const dvSep = 0.65; // 分离弹簧冲量
    const satR = addScaled(R.r, xb, 3.0);
    const satV = addScaled(R.v, xb, dvSep * (this.rocketMass() / (this.rocketMass() + this.satMass)));
    R.v = addScaled(R.v, xb, -dvSep * (this.satMass / (this.rocketMass() + this.satMass)));
    // 翻滚初速（分离不对称性）
    const tip: Vec3 = this.rng.gauss3(0.9 * DEG);
    tip[0] += 0.6 * DEG;
    const axes = wheelAxes(sc.rw.layout);
    const settings = defaultAdcsSettings();
    const q0 = R.q;
    const gyro = new GyroModel(this.rng, this.cfg.env.sensorNoise ? sc.sensors.gyroArw : 0, this.cfg.env.sensorNoise ? sc.sensors.gyroBiasRw : 0, this.cfg.env.sensorNoise ? sc.sensors.gyroBias0 : 0);
    this.sat = {
      r: satR, v: satV, q: q0, w: tip, h: axes.map(() => 0), prop: sc.propellant, deploy: 0, deploying: false, sada: 0,
      settings, ctrl: new AttitudeController(), mekf: null, gyro, axes,
      mtq: [0, 0, 0], tauCtrl: [0, 0, 0], tauGG: [0, 0, 0], tauAero: [0, 0, 0], tauSrp: [0, 0, 0], tauMag: [0, 0, 0], fDrag: 0, fSrp: 0,
      cont: null, accel: { grav: 0, harmonics: 0, third: 0, drag: 0, srp: 0, thrust: 0 },
      qRef: q0, qRefPrev: null, attErr: [0, 0, 0], attErrAngle: 0, rateErr: [0, 0, 0], wheelSat: false,
      soc: 0.92, pGen: 0, pLoad: 0, illum: 1, stAvail: false, bPrev: null,
      sepT: this.t, seqTimer: 0, burning: false, burnId: 0, dvBurn: 0, thrustDir: null, prevMode: 'NADIR',
      extTorque: [0, 0, 0], extTorqueUntil: -1, lowSocWarned: false, rcsOn: false, tauRcs: [0, 0, 0], stHeads: [false, false],
      cmg: { delta: [0, 0, 0, 0], ddot: [0, 0, 0, 0], sing: 1, sat: false, tau: [0, 0, 0], h0: Math.max(1, 1.6 * sc.rw.hMax) }, nutation: 0,
    };
    this.rocket.guid = 'PASSIVE';
    this.rocket.w = this.rng.gauss3(0.3 * DEG);
    this.phase = 'ORBIT';
    this.debris.push({ id: this.debId++, kind: 'upper', index: R.stage, r: R.r, v: R.v, q: R.q, w: R.w, mass: this.rocketMass(), cdA: 2.2 * 12, alive: true, label: '末级',
      release: { t: this.t + this.stepDt, point: qRotateInv(R.q, sub(R.r, satR)), q: R.q } });
    this.log('major', 'orbit', 'sep', `星箭分离！分离速度 ${dvSep.toFixed(2)} m/s，初始角速度 ${(norm(tip) * RAD).toFixed(2)}°/s，进入速率阻尼`);
  }

  /* ================= 卫星在轨 ================= */

  private startDeploy() {
    if (!this.sat) return;
    this.sat.deploying = true;
    this.log('info', 'attitude', 'deploy', '太阳翼解锁，开始展开（惯量随展开增大，角动量守恒）');
  }

  capsule: CapsuleReturn | null = null;
  lunar: LunarFlight | null = null;
  private returning: ReturnSnap | null = null;

  /** 当前在飞部分的构型：分离服务舱 / 推进舱后质量与外形随之改变 */
  private activeConfig(): SatelliteConfig {
    const sc = this.cfg.satellite;
    if (this.capsule) return capsuleConfig(sc, this.capsule.shield);
    if (this.lunar?.separated) return landerConfig(sc);
    return sc;
  }

  private emitShip = (e: { key: string; level: EventLevel; text: string }) => {
    this.log(e.level, 'orbit', e.key, e.text);
    if (e.level === 'success' || e.level === 'fail') this.result = { status: e.level === 'success' ? 'success' : 'failed', text: e.text };
  };

  /** 服务舱分离：返回舱改由再入模块推进，服务舱留在原弹道上 */
  private separateCapsule() {
    const S = this.sat!;
    const sc = this.cfg.satellite;
    const c = sc.capsule!;
    const x = qRotate(S.q, [1, 0, 0]);
    const svc = sc.dryMass - c.dryMass + Math.max(0, S.prop - c.propellant);
    const cap = Math.min(S.prop, c.propellant);
    const push = 1.6;
    const total = svc + c.dryMass + cap;
    this.capsule = new CapsuleReturn({
      t: this.t, r: S.r, v: addScaled(S.v, x, (push * svc) / total), q: S.q, dryMass: c.dryMass, shieldMass: c.heatshield, prop: cap, densityScale: this.cfg.env.densityScale,
      service: { r: S.r, v: addScaled(S.v, x, (-push * (c.dryMass + cap)) / total), q: S.q, w: [0.004, 0.03, 0.05], mass: svc, deploy: S.deploy },
    }, this.emitShip);
    this.capsule.thetaAt = (t) => this.theta(t);
    if (this.returning) this.capsule.target = RETURN_SITES.find((s) => s.id === this.returning!.site) ?? null;
    S.prop = cap;
    S.burning = false;
    S.deploying = false;
    S.reentry = undefined;
    S.rcsOn = false;
    S.w = [0, 0, 0];
    for (const m of this.maneuvers) if (m.status !== 'done') m.status = 'aborted';
    this.log('major', 'orbit', 'cap-sep', `服务舱分离（高度 ${((norm(S.r) - R_EARTH) / 1000).toFixed(0)} km），返回舱调整到大底迎风姿态`);
  }

  private capsuleCommand(c: Extract<Command, { cmd: 'capsule' }>) {
    const S = this.sat;
    if (!S || this.cfg.satellite.kind !== 'mengzhou') return this.log('warn', 'orbit', 'capsule', '当前任务没有在轨的梦舟飞船');
    const C = this.capsule;
    if (c.action === 'return') {
      if (C) return;
      const site = RETURN_SITES.find((s) => s.id === c.site) ?? RETURN_SITES[0];
      if (S.settings.mode === 'DETUMBLE' || S.settings.mode === 'OFF') return this.log('warn', 'orbit', 'return', '飞船还没有建立三轴稳定，稍后再启动返回');
      const cap = this.cfg.satellite.capsule!;
      for (const m of this.maneuvers) if (m.status === 'planned' || m.status === 'slewing') m.status = 'aborted';
      const p = planReturn({
        t: this.t, r: S.r, v: S.v, mass: this.cfg.satellite.dryMass + S.prop, thrust: this.cfg.satellite.engine.thrust, isp: this.cfg.satellite.engine.isp,
        capsule: { dryMass: cap.dryMass, prop: cap.propellant, shieldMass: cap.heatshield }, densityScale: this.cfg.env.densityScale, thetaAt: (t) => this.theta(t), target: site,
      });
      if (!p) return this.log('warn', 'orbit', 'return', '当前轨道过高，无法直接规划返回，请先降低轨道');
      this.maneuvers.push({ id: this.manId++, label: `离轨制动（返回${site.name}）`, tIgn: p.tIgn, dvRtn: [0, p.dv, 0], dv: Math.abs(p.dv), duration: p.duration, status: 'planned', delivered: 0 });
      this.returning = { site: site.id, tIgn: p.tIgn, tLand: p.tLand, missKm: p.missKm, dv: Math.abs(p.dv) };
      this.log('major', 'orbit', 'return', `返回程序启动：${((p.tIgn - this.t) / 60).toFixed(0)} min 后离轨制动 ${Math.abs(p.dv).toFixed(0)} m/s，预计落点距${site.name} ${p.missKm.toFixed(0)} km`);
      return;
    }
    if (c.action === 'separate') {
      if (!C) this.separateCapsule();
      return;
    }
    if (!C) return this.log('warn', 'orbit', 'capsule', '请先分离服务舱');
    if (c.action === 'drogue') C.openDrogue(true);
    else if (c.action === 'main') C.openMain(true);
    else if (c.action === 'shield') C.dropShield();
    else if (c.action === 'auto') C.auto = !C.auto;
  }

  private capsuleStep(dt: number) {
    const S = this.sat!, C = this.capsule!;
    C.step(dt, this.theta());
    S.r = C.r;
    S.v = C.v;
    S.q = C.q;
    S.qRef = C.q;
    S.attErrAngle = 0;
    S.fDrag = C.decel * C.mass * G0;
    if (C.phase === 'FAILED' && this.phase !== 'FAILED') {
      this.phase = 'FAILED';
      this.breakup = { kind: 'satellite', t: this.t, lat: C.lat, lon: C.lon, alt: 0, peakHeat: C.peakHeat / 1e3, peakG: C.peakG, duration: C.t - C.t0, speed: C.touchdown };
      this.sat = null;
    }
  }

  /** 进入月球或行星附近：平动切换到该天体的中心系 */
  private enterLunar(id: LandingBody = 'moon') {
    const S = this.sat!;
    const l = this.cfg.satellite.lander!;
    const sc = this.cfg.satellite;
    const body = BODIES[id];
    this.lunar = new LunarFlight(this.t, (t) => jdFromUnixMs(this.cfg.launchEpochMs + t * 1000), this.toMoon(S.r, S.v, S.q, id), {
      dry: l.dryMass, prop: Math.min(S.prop, l.propellant), stageDry: sc.dryMass - l.dryMass, stageProp: Math.max(0, S.prop - l.propellant),
      stageThrust: sc.engine.thrust * body.thrust, stageIsp: sc.engine.isp, thrust: l.thrust * body.thrust, isp: l.isp,
    }, this.emitShip, body);
  }

  private moonState(t: number, id: LandingBody = this.lunar?.body.id ?? 'moon'): { r: Vec3; v: Vec3 } {
    const jd = jdFromUnixMs(this.cfg.launchEpochMs + t * 1000);
    const h = 30 / 86400;
    const at = BODIES[id].position;
    return { r: at(jd), v: scale(sub(at(jd + h), at(jd - h)), 1 / 60) };
  }
  private toMoon(r: Vec3, v: Vec3, q: Quat, id: LandingBody) {
    const m = this.moonState(this.t, id);
    return { r: sub(r, m.r), v: sub(v, m.v), q };
  }

  private lunarStep(dt: number, thrust: Vec3 = [0, 0, 0]) {
    const S = this.sat!, L = this.lunar!;
    const guided = L.guided;
    L.veh.prop = Math.min(L.veh.prop, S.prop);
    if (!L.separated) L.veh.stageProp = Math.max(0, S.prop - L.veh.prop);
    L.step(dt, thrust);
    const m = this.moonState(L.t);
    S.r = add(L.r, m.r);
    S.v = add(L.v, m.v);
    S.prop = L.veh.prop + (L.separated ? 0 : L.veh.stageProp);
    if (guided) {
      S.q = L.q;
      S.qRef = L.q;
      S.w = [0, 0, 0];
      S.attErrAngle = 0;
      S.qRefPrev = null;
      S.rcsOn = false;
      S.burning = L.burning;
      S.dvBurn = L.dvUsed;
      if (S.mekf) S.mekf.q = L.q;
    } else L.q = S.q;
    if (!L.guided && guided) {
      S.burning = false;
      S.settings.mode = 'NADIR';
      S.ctrl.reset();
      if (this.xfer) this.xfer.stage = 'done';
    }
    if (L.phase === 'FAILED' && this.phase !== 'FAILED') {
      this.phase = 'FAILED';
      this.breakup = { kind: 'satellite', t: this.t, lat: L.landing?.lat ?? 0, lon: L.landing?.lon ?? 0, alt: 0, peakHeat: 0, peakG: 0, duration: 0, speed: L.touchdown };
    }
  }

  /** 导出当前在轨状态。不能存档时返回原因。 */
  saveOrbit(): OrbitState | string {
    const S = this.sat;
    if (!S || this.phase !== 'ORBIT') return '航天器入轨并与火箭分离后才能存档';
    if (this.capsule || this.returning) return '返回过程中不能存档';
    if (S.reentry || norm(S.r) < R_EARTH + 120e3) return '再入过程中不能存档';
    if (S.burning || this.maneuvers.some((m) => m.status === 'slewing' || m.status === 'burning')) return '变轨机动执行中，关机后再存档';
    const L = this.lunar;
    const lunar = L ? L.save() : null;
    if (L && (!lunar || (L.guided && L.phase !== 'LANDED'))) return '登月舱正在执行制动、下降或上升，结束后再存档';
    const st = S.settings, X = this.xfer, C = S.cont;
    return structuredClone<OrbitState>({
      v: 1, t: this.t, r: S.r, vel: S.v, q: S.q, w: S.w, h: S.h, prop: S.prop, deploy: S.deploy, sada: S.sada, soc: S.soc, age: this.t - S.sepT,
      mode: C?.on ? C.prev : st.mode, law: st.law, actuator: st.actuator, auto: st.autoSequence, target: st.target, inertialQ: st.inertialQ, spin: st.spin,
      maneuvers: this.maneuvers.filter((m) => m.status === 'planned').map((m) => ({ label: m.label, tIgn: m.tIgn, dvRtn: m.dvRtn, duration: m.duration })),
      thrust: C && { on: C.on, acc: C.acc, axes: C.axes, stopAlt: C.stopAlt, dv: C.dv, used: C.used, time: C.time },
      transfer: X && (X.stage === 'cruise' || X.stage === 'done') ? { stage: X.stage, tArr: X.tArr, miss: X.miss, minMoon: Number.isFinite(X.minMoon) ? X.minMoon : null, flags: [...X.flags] } : null,
      lunar,
    });
  }

  /** 从存档状态继续飞行。s 须先经 sanitizeOrbitState 校验。 */
  restoreOrbit(s: OrbitState): boolean {
    const sc = this.cfg.satellite;
    if (this.phase !== 'PRELAUNCH' || (s.lunar && sc.kind !== 'lanyue')) return false;
    this.t = s.t;
    this.updateEphemeris();
    const R = this.rocket;
    R.r = [...s.r];
    R.v = [...s.vel];
    R.liftoff = true;
    R.engineOn = false;
    R.throttle = R.thrust = 0;
    R.boosters = R.boostersBurning = R.fairing = false;
    R.stage = this.spec.stages.length - 1;
    R.q = [...s.q];
    this.orbitAchievedT = s.t - s.age;
    this.separatePayload();
    this.debris = [];
    this.events = [];
    const S = this.sat!;
    S.r = [...s.r];
    S.v = [...s.vel];
    S.q = [...s.q];
    S.w = [...s.w];
    S.h = S.h.map((_, i) => clamp(s.h[i] ?? 0, -sc.rw.hMax, sc.rw.hMax));
    S.prop = Math.min(sc.propellant, s.prop);
    S.deploy = s.deploy;
    S.deploying = s.deploy > 0 && s.deploy < 1;
    S.sada = s.sada;
    S.soc = s.soc;
    S.sepT = s.t - s.age;
    Object.assign(S.settings, { mode: s.mode, law: s.law, actuator: s.actuator, autoSequence: s.auto, target: { ...s.target }, inertialQ: [...s.inertialQ], spin: { ...s.spin } });
    if (s.lunar) {
      this.enterLunar(s.lunar.body);
      this.lunar!.restore(s.lunar, S.q);
    }
    this.maneuvers = s.maneuvers.map((m) => ({ ...m, id: this.manId++, dv: norm(m.dvRtn), status: 'planned', delivered: 0 }));
    if (s.thrust) S.cont = { ...s.thrust, phase: s.thrust.on ? 'SLEW' : 'OFF', prev: s.mode === 'THRUST' ? 'NADIR' : s.mode, below: s.thrust.stopAlt === null || this.meanAlt() < s.thrust.stopAlt };
    if (this.xfer && s.transfer) {
      const x = s.transfer;
      Object.assign(this.xfer, { stage: x.stage, tArr: x.tArr, miss: x.miss, minMoon: x.minMoon ?? Infinity, flags: new Set(x.flags) });
    } else this.xfer = null;
    const where = this.lunar ? (this.lunar.phase === 'LANDED' ? this.lunar.body.ground : `${this.lunar.body.name}附近`) : fmtOrbit(rvToElements(S.r, S.v));
    this.result = { status: 'success', text: `从存档继续：${where}` };
    this.log('major', 'orbit', 'restore', `已载入飞行存档，从 T+${fmtMetText(s.t)} 继续，${where}`);
    return true;
  }

  /** 跳过发射与转移，直接从环绕月球或行星的圆轨道开始 */
  private injectMoon(altKm: number, id: LandingBody) {
    const body = BODIES[id];
    if (this.phase !== 'PRELAUNCH') return;
    if (this.cfg.satellite.kind !== 'lanyue') return this.log('warn', 'orbit', 'inject', `${body.orbit}轨道需要先选择揽月着陆器`);
    this.t = 0;
    this.updateEphemeris();
    const jd = jdFromUnixMs(this.cfg.launchEpochMs);
    const m = this.moonState(0, id);
    const lo = Math.min(...body.orbits), hi = Math.max(...body.orbits);
    const alt = clamp(Number.isFinite(altKm) ? altKm : body.orbits[0], id === 'moon' ? 30 : lo, id === 'moon' ? 300 : hi) * 1000;
    const rn = body.radius + alt;
    // 环月轨道面接近白道面，行星轨道面接近赤道面，光照随真实日期变化
    const N = unit(add(id === 'moon' ? unit(cross(m.r, m.v)) : body.axes(jd).z, [0.1, 0.05, 0]));
    const X = unit(cross(N, body.sun(jd)));
    const r = scale(X, rn), v = scale(cross(N, X), Math.sqrt(body.mu / rn));
    const R = this.rocket;
    R.r = add(r, m.r);
    R.v = add(v, m.v);
    R.liftoff = true;
    R.engineOn = false;
    R.throttle = R.thrust = 0;
    R.boosters = R.boostersBurning = R.fairing = false;
    R.stage = this.spec.stages.length - 1;
    R.q = lookQuat(v, scale(X, -1));
    this.orbitAchievedT = 0;
    this.separatePayload();
    this.debris = [];
    const S = this.sat!;
    S.r = R.r;
    S.v = R.v;
    S.w = [0, 0, 0];
    S.deploy = 1;
    S.settings.mode = 'NADIR';
    S.settings.autoSequence = false;
    // 近月制动已消耗的推进剂。行星入轨由转移级完成，着陆器保持满载。
    if (id === 'moon') S.prop -= 6100;
    this.enterLunar(id);
    this.lunar!.phase = 'ORBIT';
    this.result = { status: 'success', text: `已进入 ${(alt / 1000).toFixed(0)} km ${body.orbit}轨道` };
    this.log('major', 'orbit', 'moon-orbit', `直接从 ${(alt / 1000).toFixed(0)} km ${body.orbit}圆轨道开始，可以启动着陆程序`);
  }

  private satStep(dt: number) {
    const S = this.sat!;
    if (this.capsule) return this.capsuleStep(dt);
    if (this.cfg.satellite.kind === 'mengzhou' && this.returning && norm(S.r) - R_EARTH < 140e3 && dot(S.r, S.v) < 0) {
      this.separateCapsule();
      return this.capsuleStep(dt);
    }
    if (this.lunar?.guided) return this.lunarStep(dt);
    const sc = this.activeConfig();
    // 月球或行星附近的对地、轨道参考均以该天体中心为基准
    const local = this.lunar ? { r: this.lunar.r, v: this.lunar.v } : { r: S.r, v: S.v };
    const env = this.cfg.env;
    const th = this.theta();
    const { sun, moon } = this.sunCache;
    // ---- 质量特性（展开 / 推进剂）----
    const mpOld = massProperties(sc, S.prop, S.deploy);
    if (S.deploying) {
      const H = add(mulMV(mpOld.I, S.w), [0, 0, 0]);
      S.deploy = Math.min(1, S.deploy + dt / 70);
      const mpNew = massProperties(sc, S.prop, S.deploy);
      S.w = mulMV(inv3(mpNew.I), H); // 角动量守恒
      if (S.deploy >= 1) {
        S.deploying = false;
        this.log('success', 'attitude', 'deployed', '太阳翼展开到位锁定');
      }
    }
    const mp = massProperties(sc, S.prop, S.deploy);
    const I = mp.I, Iinv = inv3(I);
    const m = mp.mass;
    // ---- 环境 ----
    const rn = norm(S.r);
    const alt = rn - R_EARTH;
    const atm = atmosphere(alt, env.densityScale);
    const illum = illumination(S.r, sun);
    S.illum = illum;
    const sunRel = sub(sun, S.r);
    const sunDist = norm(sunRel);
    const sunDir = scale(sunRel, 1 / sunDist);
    const sunB = qRotateInv(S.q, sunDir);
    const bEci = magneticFieldEci(S.r, th);
    const bB = qRotateInv(S.q, bEci);
    const vRelB = qRotateInv(S.q, airRelativeVelocity(S.r, S.v));
    const fs = facets(sc, S.deploy, S.sada);
    const aero = env.drag ? aeroForceTorque(fs, vRelB, atm.rho, sc.cd, sc.cpOffset) : { force: [0, 0, 0] as Vec3, torque: [0, 0, 0] as Vec3 };
    const srp = env.srp ? srpForceTorque(fs, sunB, sunDist, illum, sc.cr, sc.cpOffset) : { force: [0, 0, 0] as Vec3, torque: [0, 0, 0] as Vec3 };
    const tauGG = env.gravityGradient ? gravityGradientTorque(qRotateInv(S.q, S.r), I) : [0, 0, 0] as Vec3;
    const tauMagRes = env.magneticResidual ? magneticTorque(sc.residualDipole, bB) : [0, 0, 0] as Vec3;
    S.tauGG = tauGG; S.tauAero = aero.torque; S.tauSrp = srp.torque; S.tauMag = tauMagRes;
    S.fDrag = norm(aero.force); S.fSrp = norm(srp.force);

    // ---- 敏感器 ----
    const wMeas = S.gyro.measure(S.w, dt);
    const nadir = unit(neg(S.r));
    const earthAng = Math.asin(Math.min(1, R_EARTH / rn));
    S.stHeads = STAR_TRACKER_BORES.map((b) => {
      const bore = qRotate(S.q, b);
      return angleBetween(bore, sunDir) > sc.sensors.sunExclusion && angleBetween(bore, nadir) > earthAng + 15 * DEG && norm(S.w) < 1.5 * DEG;
    });
    const stOk = S.stHeads.some((x) => x);
    S.stAvail = stOk;
    const noise = env.sensorNoise;
    if (!S.mekf && stOk) {
      S.mekf = new Mekf(S.q, sc.sensors.gyroArw, sc.sensors.gyroBiasRw, 0.002, sc.sensors.gyroBias0 || 1e-6);
      this.log('info', 'attitude', 'lis', '星敏感器全天自主识别完成，MEKF 初始化');
    }
    if (S.mekf) {
      // 时序：t 时刻量测更新 → 控制使用 q̂(t) → 步末用陀螺外推到 t+dt
      const stPeriod = 1 / sc.sensors.starTrackerRate;
      if (stOk && Math.floor((this.t + dt) / stPeriod) !== Math.floor(this.t / stPeriod)) {
        const sig: Vec3 = [sc.sensors.starTrackerNoise, sc.sensors.starTrackerNoise, sc.sensors.starTrackerNoise * 6];
        const n: Vec3 = noise ? [this.rng.gauss() * sig[0], this.rng.gauss() * sig[1], this.rng.gauss() * sig[2]] : [0, 0, 0];
        const qm = qMul(S.q, [n[0] / 2, n[1] / 2, n[2] / 2, 1]);
        S.mekf.update(qNormalize(qm), noise ? sig : [1e-6, 1e-6, 1e-6]);
      }
      S.mekf.wEst = sub(wMeas, S.mekf.b);
    }
    const bMeas: Vec3 = noise ? add(bB, this.rng.gauss3(sc.sensors.magNoise)) : bB;
    const bDot: Vec3 = S.bPrev ? scale(sub(bMeas, S.bPrev), 1 / dt) : [0, 0, 0];
    S.bPrev = bMeas;

    // ---- 自主模式序列 ----
    if (!this.pilot.on) {
      this.autoSequence(dt);
      this.maneuverExecutive(dt);
      this.contExecutive();
    }
    if (this.pilot.satBurn && S.prop <= 0) {
      this.pilot.satBurn = false;
      S.burning = false;
      this.log('warn', 'orbit', 'pilot', '卫星推进剂耗尽，主发动机关机');
    }

    // ---- 参考姿态与控制 ----
    const st = S.settings;
    const useEst = st.useEstimator && !!S.mekf;
    const qK = useEst ? S.mekf!.q : S.q;
    const wK: Vec3 = useEst ? S.mekf!.wEst : S.w;
    const station = st.target;
    const tgtEci = ecefToEci(geodeticToEcef(station.lat, station.lon, 0), th);
    const ctx = { r: local.r, v: local.v, sunDir, targetEci: tgtEci, thrustDir: S.thrustDir };
    const hWheel: Vec3 = [0, 0, 0];
    for (let i = 0; i < S.axes.length; i++) {
      hWheel[0] += S.axes[i][0] * S.h[i]; hWheel[1] += S.axes[i][1] * S.h[i]; hWheel[2] += S.axes[i][2] * S.h[i];
    }
    let hdot = S.h.map(() => 0);
    let mCmd: Vec3 = [0, 0, 0];
    let tauRcs: Vec3 = [0, 0, 0];
    let rcsOn = false;
    const rcsMax = sc.rcs.thrust * sc.rcs.arm * 2;
    // CMG 角动量参与陀螺耦合与卸载；本步默认框架不动。
    const C = S.cmg;
    const hCmg = cmgMomentum(C.delta, C.h0);
    const hAct = add(hWheel, hCmg);
    C.ddot = [0, 0, 0, 0];
    C.tau = [0, 0, 0];
    {
      const Hb = add(mulMV(I, S.w), hAct);
      const hn = norm(Hb);
      S.nutation = hn > 1e-9 ? Math.acos(Math.min(1, Math.abs(Hb[2]) / hn)) : 0;
    }
    if (this.pilot.on) {
      // 手动姿态：杆量按飞轮力矩上限施加，松杆时飞轮做速率阻尼保持当前姿态。
      // 杆量 [俯仰, 偏航, 滚转] 对应本体 [Y, Z, X] 轴；点火期间由推力器承担，以压住发动机偏心力矩。
      const inp = this.pilot.input;
      const lim = S.burning ? rcsMax : sc.rw.tauMax;
      const damp = mulMV(I, wK).map((x) => -x * (S.burning ? 0.6 : 0.2)) as Vec3;
      const stick: Vec3 = [inp[2], inp[0], inp[1]];
      const tauCmd = stick.map((x, i) => clamp(x !== 0 ? x * lim * 0.8 : damp[i], -lim, lim)) as Vec3;
      S.qRef = S.q;
      S.attErr = [0, 0, 0];
      S.attErrAngle = 0;
      S.rateErr = wK;
      if (S.burning) {
        tauRcs = tauCmd;
        rcsOn = true;
      } else {
        const al = allocateWheels(S.axes, tauCmd, S.h, sc.rw.hMax, sc.rw.tauMax);
        hdot = al.hdot;
        S.wheelSat = al.saturated;
      }
      const hn = norm(hWheel);
      if (hn > 0.15 * sc.rw.hMax) mCmd = desatDipole(hWheel, bMeas, st.desatGain * (hn > 0.6 * sc.rw.hMax ? 4 : 1), sc.mtq.mMax);
    } else if (st.mode === 'OFF') {
      S.attErrAngle = 0;
    } else if (st.mode === 'SPIN') {
      // 自旋稳定：绕最大惯量主轴自旋（带能量耗散时唯一稳定的自旋轴），自旋轴指向轨道法向。
      // 推力器负责起旋 / 消旋与进动；飞轮做主动章动阻尼（衰减横向角速度）；磁力矩器卸载飞轮。
      const ax = spinAxisIndex(I);
      const e: Vec3 = [0, 0, 0];
      e[ax] = 1;
      const nOrb = unit(cross(S.r, S.v));
      const aDes = qRotateInv(qK, nOrb);
      const Hb = add(mulMV(I, wK), hAct);
      const Hn = norm(Hb);
      const hHat = Hn > 1e-9 ? scale(Hb, 1 / Hn) : e;
      const ws = st.spin.rate;
      const wAx = wK[ax];
      const dW = ws - wAx;
      const tau: Vec3 = [0, 0, 0];
      const Iax = I[ax * 4];
      if (Math.abs(dW) > 0.03 * Math.max(ws, 0.02)) tau[ax] = clamp(Iax * 0.08 * dW, -rcsMax, rcsMax);
      // 进动：自旋建立后，施加垂直于 H 的力矩，使 H 转向轨道法向
      const ang = Math.acos(clamp(dot(hHat, aDes), -1, 1));
      if (ws > 0.02 && wAx > 0.5 * ws && ang > 1.5 * DEG) {
        const perp = sub(aDes, scale(hHat, dot(aDes, hHat)));
        const pn = norm(perp);
        if (pn > 1e-9) {
          const tp = scale(perp, Math.min(rcsMax * 0.5, Hn * 0.01 * Math.min(1, ang / (10 * DEG))) / pn);
          for (let k = 0; k < 3; k++) tau[k] += tp[k];
        }
      }
      // 主动章动控制：章动角较大时由推力器衰减横向角速度，小章动交给飞轮
      // 章动角取 ω 与 H 的夹角：纯主轴自旋时二者共线，章动时 ω 绕 H 锥进
      const wn = norm(wK);
      const nut = wn > 1e-6 ? Math.acos(clamp(dot(scale(wK, 1 / wn), hHat), -1, 1)) : 0;
      if (st.spin.nutDamp && nut > 0.3 * DEG) {
        const wPerp = sub(wK, scale(hHat, dot(wK, hHat)));
        const td = mulMV(I, wPerp);
        for (let k = 0; k < 3; k++) tau[k] -= td[k] * 0.15;
      }
      if (norm(tau) > 1e-9 && S.prop > 0) {
        tauRcs = tau.map((x) => clamp(x, -rcsMax, rcsMax)) as Vec3;
        rcsOn = true;
      }
      // 飞轮在自旋模式下缓慢降速至零，避免本体固连的偏置角动量把自旋轴拉离主轴
      hdot = S.h.map((h) => clamp(-0.02 * h, -sc.rw.tauMax, sc.rw.tauMax));
      S.nutation = nut;
      S.qRef = S.q;
      S.qRefPrev = null;
      S.attErrAngle = ang;
      const c3 = cross(hHat, aDes);
      S.attErr = norm(c3) > 1e-12 ? scale(unit(c3), ang) : [0, 0, 0];
      S.rateErr = [0, 1, 2].map((k) => (k === ax ? dW : wK[k])) as Vec3;
      const hn = norm(hWheel);
      if (hn > 0.15 * sc.rw.hMax) mCmd = desatDipole(hWheel, bMeas, st.desatGain * 2, sc.mtq.mMax);
    } else if (st.mode === 'DETUMBLE') {
      S.qRef = S.q;
      S.attErr = [0, 0, 0];
      S.attErrAngle = 0;
      S.rateErr = S.w;
      const wn = norm(wMeas);
      if (wn > 0.3 * DEG && S.prop > 0) {
        // 高速翻滚：推力器速率阻尼（τ = −Iω/τc，推力器力偶限幅）
        tauRcs = mulMV(I, wMeas).map((x) => clamp(-x / 4, -rcsMax, rcsMax)) as Vec3;
        rcsOn = true;
      } else {
        // 低速：飞轮速率阻尼 + 磁力矩器（B-dot / 卸载）
        const tauW = mulMV(I, wMeas).map((x) => -x * 0.05) as Vec3;
        const al = allocateWheels(S.axes, tauW, S.h, sc.rw.hMax, sc.rw.tauMax);
        hdot = al.hdot;
      }
      const hn = norm(hWheel);
      mCmd = hn > 0.05 * sc.rw.hMax ? desatDipole(hWheel, bMeas, st.desatGain * 4, sc.mtq.mMax) : bdotDipole(bDot, sc.mtq.mMax);
    } else {
      const qRef = referenceAttitude(st.mode, st, ctx, S.q);
      let wRef: Vec3 = [0, 0, 0];
      if (S.qRefPrev) {
        const dq = qMul(qConj(S.qRefPrev), qRef);
        const s = dq[3] < 0 ? -2 : 2;
        wRef = [(dq[0] * s) / dt, (dq[1] * s) / dt, (dq[2] * s) / dt];
        if (norm(wRef) > 0.05) wRef = [0, 0, 0];
      }
      S.qRefPrev = qRef;
      S.qRef = qRef;
      // 变轨点火期间由推力器承担姿控（主发动机偏心力矩远超飞轮能力），带宽提升并启用积分
      // 十吨以上的飞船大角度调姿所需角动量超出飞轮容量，对准推力方向时同样改用推力器。
      const jets = S.burning || (!!sc.kind && sc.kind !== 'satellite' && st.mode === 'THRUST');
      const useCmg = st.actuator === 'CMG' && !jets;
      const cmgTauMax = C.h0 * 0.8;
      // CMG 力矩能力约为飞轮的数十倍：允许更快的机动角速度与更高带宽
      const stEff = jets
        ? { ...st, bandwidth: Math.max(st.bandwidth, 0.45), damping: 0.8, law: 'PID' as const }
        : useCmg
          ? { ...st, bandwidth: Math.max(st.bandwidth, 0.3), maxSlewRate: Math.max(st.maxSlewRate, 3 * DEG) }
          : st;
      const out = S.ctrl.compute(stEff, I, qK, wK, hAct, qRef, wRef, dt, jets ? rcsMax : useCmg ? cmgTauMax : sc.rw.tauMax);
      // 真值误差（显示用）
      const qeT = qMul(qConj(qRef), S.q);
      S.attErrAngle = qAngle(qeT);
      const vn = Math.hypot(qeT[0], qeT[1], qeT[2]);
      S.attErr = vn > 1e-12 ? scale([qeT[0], qeT[1], qeT[2]], ((qeT[3] < 0 ? -1 : 1) * S.attErrAngle) / vn) : [0, 0, 0];
      S.rateErr = out.rateErr;
      if (jets) {
        tauRcs = out.tauCmd.map((x) => clamp(x, -rcsMax, rcsMax)) as Vec3;
        rcsOn = true;
      } else if (useCmg) {
        const res = cmgSteer(C.delta, C.h0, out.tauCmd, 1.0, this.t);
        C.ddot = res.ddot;
        C.tau = res.tau;
        C.sing = res.sing;
        C.sat = res.saturated;
        S.wheelSat = false;
      } else {
        const al = allocateWheels(S.axes, out.tauCmd, S.h, sc.rw.hMax, sc.rw.tauMax);
        hdot = al.hdot;
        S.wheelSat = al.saturated;
      }
      // 动量卸载（CMG 角动量包络约 3.3 h0，超过 40% 开始卸载）
      const hn = norm(hWheel);
      if (useCmg && norm(hCmg) > 0.4 * C.h0) mCmd = desatDipole(hAct, bMeas, st.desatGain * 4, sc.mtq.mMax);
      else if (hn > 0.15 * sc.rw.hMax) mCmd = desatDipole(hWheel, bMeas, st.desatGain * (hn > 0.6 * sc.rw.hMax ? 4 : 1), sc.mtq.mMax);
    }
    S.mtq = mCmd;
    const tauMtq = cross(mCmd, bB);
    // 飞轮摩擦
    const fric = S.h.map((h) => (-sc.rw.friction * h) / sc.rw.J);
    const hdotTot = hdot.map((x, i) => x + fric[i]);
    const tauRw: Vec3 = [0, 0, 0];
    for (let i = 0; i < S.axes.length; i++) {
      tauRw[0] -= S.axes[i][0] * hdotTot[i]; tauRw[1] -= S.axes[i][1] * hdotTot[i]; tauRw[2] -= S.axes[i][2] * hdotTot[i];
    }
    S.tauCtrl = add(add(add(tauRw, tauMtq), tauRcs), C.tau);
    S.rcsOn = rcsOn;
    S.tauRcs = tauRcs;
    const mdotRcs = rcsOn ? (Math.abs(tauRcs[0]) + Math.abs(tauRcs[1]) + Math.abs(tauRcs[2])) / sc.rcs.arm / (sc.rcs.isp * G0) : 0;

    // ---- 发动机 ----
    let thrustB: Vec3 = [0, 0, 0];
    let tauThr: Vec3 = [0, 0, 0];
    let mdot = 0;
    if (S.burning && S.prop > 0) {
      const a = sc.engine.misalign;
      const dirB: Vec3 = [Math.cos(a), Math.sin(a) * 0.7, Math.sin(a) * 0.7];
      thrustB = scale(dirB, sc.engine.thrust);
      tauThr = cross(sc.engine.offset, thrustB);
      mdot = sc.engine.thrust / (sc.engine.isp * G0);
    }
    const push = S.cont?.phase === 'FIRE' && !this.pilot.on ? S.cont : null;
    if (push) thrustB = add(thrustB, [m * push.acc, 0, 0]);
    const tauExt = this.t < S.extTorqueUntil ? S.extTorque : [0, 0, 0] as Vec3;
    const tauTotalExt = add(add(add(tauGG, aero.torque), add(srp.torque, tauMagRes)), add(tauThr, tauExt));
    const fNonGravB = add(add(aero.force, srp.force), thrustB);
    const fNonGravI = qRotate(S.q, fNonGravB);
    // 第三体（步内冻结）
    let a3: Vec3 = [0, 0, 0];
    if (env.thirdBody || this.xfer) a3 = add(sunThirdBody(S.r, sun), moonThirdBody(S.r, moon));
    S.accel = {
      grav: norm(gravityAccel(S.r, { j2: false, j3j4: false })),
      harmonics: env.j2 ? norm(sub(gravityAccel(S.r, { j2: true, j3j4: env.j3j4 }), gravityAccel(S.r, { j2: false, j3j4: false }))) : 0,
      third: norm(a3), drag: S.fDrag / m, srp: S.fSrp / m, thrust: norm(thrustB) / m,
    };
    const aExt = add(a3, scale(fNonGravI, 1 / m));
    // ---- RK4（平动 + 转动 + 飞轮）----
    const gopt = { j2: env.j2, j3j4: env.j3j4 };
    const nW = S.h.length;
    const deriv = (r: Vec3, v: Vec3, q: Quat, w: Vec3, h: number[]) => {
      const g = gravityAccel(r, gopt);
      const hw: Vec3 = [hCmg[0], hCmg[1], hCmg[2]];
      for (let i = 0; i < nW; i++) {
        hw[0] += S.axes[i][0] * h[i]; hw[1] += S.axes[i][1] * h[i]; hw[2] += S.axes[i][2] * h[i];
      }
      const Iw = mulMV(I, w);
      const gyro = cross(w, add(Iw, hw));
      const tau: Vec3 = [tauTotalExt[0] + S.tauCtrl[0] - gyro[0], tauTotalExt[1] + S.tauCtrl[1] - gyro[1], tauTotalExt[2] + S.tauCtrl[2] - gyro[2]];
      return { dr: v, dv: add(g, aExt), dq: qDeriv(q, w), dw: mulMV(Iinv, tau), dh: hdotTot };
    };
    const k1 = deriv(S.r, S.v, S.q, S.w, S.h);
    const s2 = stateAdd(S, k1, dt / 2);
    const k2 = deriv(s2.r, s2.v, s2.q, s2.w, s2.h);
    const s3 = stateAdd(S, k2, dt / 2);
    const k3 = deriv(s3.r, s3.v, s3.q, s3.w, s3.h);
    const s4 = stateAdd(S, k3, dt);
    const k4 = deriv(s4.r, s4.v, s4.q, s4.w, s4.h);
    const c = dt / 6;
    const before = { r: S.r, v: S.v };
    // 已发布的遥测仍引用上一步的向量。先复制，再累加，避免缓存帧里的卫星
    // 提前一个积分步移动，导致同帧的末级在近景中偏离数百米。
    S.r = [...S.r]; S.v = [...S.v]; S.w = [...S.w];
    for (let k = 0; k < 3; k++) {
      S.r[k] += c * (k1.dr[k] + 2 * k2.dr[k] + 2 * k3.dr[k] + k4.dr[k]);
      S.v[k] += c * (k1.dv[k] + 2 * k2.dv[k] + 2 * k3.dv[k] + k4.dv[k]);
      S.w[k] += c * (k1.dw[k] + 2 * k2.dw[k] + 2 * k3.dw[k] + k4.dw[k]);
    }
    const qn: Quat = [0, 0, 0, 0];
    for (let k = 0; k < 4; k++) qn[k] = S.q[k] + c * (k1.dq[k] + 2 * k2.dq[k] + 2 * k3.dq[k] + k4.dq[k]);
    S.q = qNormalize(qn);
    if (C.ddot.some((x) => x !== 0)) C.delta = C.delta.map((d, i) => d + C.ddot[i] * dt);
    for (let i = 0; i < nW; i++) S.h[i] = clamp(S.h[i] + c * (k1.dh[i] + 2 * k2.dh[i] + 2 * k3.dh[i] + k4.dh[i]), -sc.rw.hMax * 1.02, sc.rw.hMax * 1.02);
    if (S.mekf) S.mekf.propagate(wMeas, dt);
    if (this.lunar) {
      S.r = before.r;
      S.v = before.v;
    }
    if (mdotRcs > 0) S.prop = Math.max(0, S.prop - mdotRcs * dt);
    if (push) {
      const used = Math.min(S.prop, ((m * push.acc) / (EP_ISP * G0)) * dt);
      S.prop -= used;
      push.used += used;
      push.dv += push.acc * dt;
      push.time += dt;
    }
    if (mdot > 0) {
      S.prop = Math.max(0, S.prop - mdot * dt);
      S.dvBurn += (sc.engine.thrust / m) * dt;
      if (S.prop <= 0) this.log('fail', 'orbit', 'prop', '卫星推进剂耗尽');
    }

    if (this.lunar) this.lunarStep(dt, scale(fNonGravI, 1 / m));
    // ---- 太阳翼驱动（SADA）----
    let sadaCmd = 0;
    if (S.deploy >= 1 && st.mode !== 'SUN' && st.mode !== 'DETUMBLE' && st.mode !== 'SPIN') sadaCmd = Math.atan2(-sunB[0], -sunB[2]);
    const dS = Math.atan2(Math.sin(sadaCmd - S.sada), Math.cos(sadaCmd - S.sada));
    S.sada += clamp(dS, -1.5 * DEG * dt, 1.5 * DEG * dt);

    // ---- 电源 ----
    const S0 = SOLAR_FLUX_1AU * (AU / sunDist) ** 2;
    const nWing: Vec3 = [-Math.sin(S.sada), 0, -Math.cos(S.sada)];
    const cosA = Math.max(0, dot(nWing, sunB));
    const wingArea = sc.wing.length * sc.wing.width * sc.wing.count * S.deploy;
    const bodyArea = sc.bus[0] * sc.bus[1] * 0.5; // 本体贴片
    S.pGen = sc.wing.efficiency * S0 * illum * (wingArea * cosA + bodyArea * Math.max(0, -sunB[2]) * 0.6);
    const rwPow = S.h.reduce((s, h, i) => s + Math.abs(hdot[i] * (h / sc.rw.J)) * 0.6 + 6, 0);
    S.pLoad = sc.power.loadBase + sc.power.loadAdcs + rwPow + (st.mode === 'TARGET' ? sc.power.loadPayload : 0) + (S.burning ? 120 : 0) + norm(mCmd) * 0.05;
    S.soc = clamp(S.soc + ((S.pGen - S.pLoad) * dt) / 3600 / sc.power.batteryWh * 0.95, 0, 1);
    if (S.soc < 0.3 && !S.lowSocWarned) {
      S.lowSocWarned = true;
      this.log('warn', 'power', 'soc', `蓄电池电量低（${(S.soc * 100).toFixed(0)}%）`);
    } else if (S.soc > 0.4) S.lowSocWarned = false;
    this.reentryStep(S, alt, atm.rho, m);
  }

  /** 再入：120 km 以下记录气动加热与过载，约 78 km 结构解体。 */
  private reentryStep(S: Sat, alt: number, rho: number, mass: number) {
    if (this.sat !== S) return;
    if (alt > 120e3 && !S.reentry) return;
    const vRel = norm(airRelativeVelocity(S.r, S.v));
    // Sutton–Graves 驻点热流，等效鼻锥半径 1 m。
    const heat = 1.7415e-4 * Math.sqrt(rho / 1.0) * vRel ** 3;
    const decel = S.fDrag / mass / G0;
    const geo = eciToGeodetic(S.r, this.theta());
    if (!S.reentry) {
      S.reentry = { t0: this.t, peakHeat: 0, peakG: 0, heat: 0, decel: 0 };
      this.log('warn', 'orbit', 'reentry', `卫星进入稠密大气（高度 ${(alt / 1000).toFixed(0)} km，速度 ${(vRel / 1000).toFixed(2)} km/s），开始再入加热`);
    }
    const R = S.reentry;
    R.heat = heat;
    R.decel = decel;
    R.peakHeat = Math.max(R.peakHeat, heat);
    R.peakG = Math.max(R.peakG, decel);
    if (S.deploy > 0.5 && !R.wings && (R.peakHeat > 50e3 || alt < 95e3)) {
      R.wings = true;
      this.log('warn', 'orbit', 'reentry-wings', `太阳翼在 ${(alt / 1000).toFixed(0)} km 高度烧蚀脱落`);
    }
    if (alt < 78e3) {
      const where = `${(geo.lat * RAD).toFixed(2)}°, ${(geo.lon * RAD).toFixed(2)}°`;
      const text = `卫星再入解体：${where}，高度 ${(alt / 1000).toFixed(0)} km，峰值热流 ${(R.peakHeat / 1e3).toFixed(0)} kW/m²，最大过载 ${R.peakG.toFixed(1)} g，历时 ${(this.t - R.t0).toFixed(0)} s`;
      this.log('fail', 'orbit', 'breakup', text);
      this.result = { status: 'failed', text };
      this.breakup = { kind: 'satellite', t: this.t, lat: geo.lat * RAD, lon: geo.lon * RAD, alt: alt / 1000, peakHeat: R.peakHeat / 1e3, peakG: R.peakG, duration: this.t - R.t0 };
      this.sat = null;
      this.phase = 'FAILED';
    }
  }

  private autoSequence(dt: number) {
    const S = this.sat!;
    const st = S.settings;
    const since = this.t - S.sepT;
    // 太阳翼自动展开
    if (S.deploy === 0 && !S.deploying && since > 90 && norm(S.w) < 2.0 * DEG) this.startDeploy();
    if (!st.autoSequence) return;
    const wn = norm(S.w);
    if (st.mode === 'DETUMBLE') {
      if (wn < 0.2 * DEG && S.mekf) S.seqTimer += dt;
      else S.seqTimer = 0;
      if (S.seqTimer > 20) {
        st.mode = 'SUN';
        S.seqTimer = 0;
        S.ctrl.reset();
        S.qRefPrev = null;
        this.log('success', 'attitude', 'detumbled', `速率阻尼完成（|ω| = ${(wn * RAD).toFixed(3)}°/s），转入对日捕获`);
      }
    } else if (st.mode === 'SUN') {
      if (S.attErrAngle < 3 * DEG && S.deploy >= 1) S.seqTimer += dt;
      else S.seqTimer = 0;
      if (S.seqTimer > 60) {
        st.mode = 'NADIR';
        S.seqTimer = 0;
        S.ctrl.reset();
        S.qRefPrev = null;
        this.log('success', 'attitude', 'sunacq', '对日捕获稳定，转入对地三轴稳定');
        st.autoSequence = false;
      }
    }
  }

  /* ================= 轨道机动 ================= */

  planManeuver(req: ManeuverRequest) {
    const S = this.sat;
    if (!S) {
      this.log('warn', 'orbit', 'mnv', '尚未星箭分离，无法规划卫星机动');
      return;
    }
    if (S.settings.mode === 'DETUMBLE' || S.settings.mode === 'OFF') {
      this.log('warn', 'orbit', 'mnv', '卫星尚未建立三轴稳定（速率阻尼中），暂不能规划变轨');
      return;
    }
    const sc = this.cfg.satellite;
    const el = rvToElements(S.r, S.v);
    const m = massProperties(sc, S.prop, S.deploy).mass;
    const ve = sc.engine.isp * G0;
    const burnDur = (dv: number, mm: number) => (mm * (1 - Math.exp(-Math.abs(dv) / ve))) / (sc.engine.thrust / ve);
    const lead = 420; // 姿态机动预留
    const add1 = (label: string, tCenter: number, dvRtn: Vec3, mm: number) => {
      const dv = norm(dvRtn);
      const dur = burnDur(dv, mm);
      let tIgn = tCenter - dur / 2;
      if (tIgn < this.t + lead) tIgn += el.period * Math.ceil((this.t + lead - tIgn) / el.period);
      const p: ManeuverPlan = { id: this.manId++, label, tIgn, dvRtn, dv, duration: dur, status: 'planned', delivered: 0 };
      this.maneuvers.push(p);
      return p;
    };
    const mu = MU_EARTH;
    switch (req.type) {
      case 'hohmann': {
        const r1 = norm(S.r);
        const r2 = R_EARTH + req.alt * 1000;
        const at = (r1 + r2) / 2;
        const v1 = Math.sqrt(mu / r1);
        const dv1 = Math.sqrt(mu * (2 / r1 - 1 / at)) - norm(S.v);
        const dv2 = Math.sqrt(mu / r2) - Math.sqrt(mu * (2 / r2 - 1 / at));
        const tc1 = this.t + lead + 60;
        const p1 = add1(`霍曼转移 · 第一次点火（→ ${req.alt} km）`, tc1 + burnDur(dv1, m) / 2, [0, dv1, 0], m);
        const m2 = m * Math.exp(-Math.abs(dv1) / ve);
        const tTransfer = Math.PI * Math.sqrt(at ** 3 / mu);
        add1(`霍曼转移 · 第二次点火（圆化 ${req.alt} km）`, p1.tIgn + p1.duration / 2 + tTransfer, [0, dv2, 0], m2);
        this.log('info', 'orbit', 'plan', `规划霍曼转移：Δv₁ ${dv1.toFixed(1)} m/s，Δv₂ ${dv2.toFixed(1)} m/s，转移时间 ${(tTransfer / 60).toFixed(1)} min（v₁≈${v1.toFixed(0)}）`);
        break;
      }
      case 'circularize': {
        const tApo = timeToTrueAnomaly(el, Math.PI);
        const vA = Math.sqrt(mu * (2 / el.ra - 1 / el.a));
        const dv = Math.sqrt(mu / el.ra) - vA;
        add1(`远地点圆化（${(el.ha / 1000).toFixed(0)} km）`, this.t + tApo, [0, dv, 0], m);
        this.log('info', 'orbit', 'plan', `规划远地点圆化：Δv ${dv.toFixed(1)} m/s`);
        break;
      }
      case 'raise_perigee': {
        const tApo = timeToTrueAnomaly(el, Math.PI);
        const rpN = R_EARTH + req.alt * 1000;
        const aN = (rpN + el.ra) / 2;
        const dv = Math.sqrt(mu * (2 / el.ra - 1 / aN)) - Math.sqrt(mu * (2 / el.ra - 1 / el.a));
        add1(`远地点调整近地点（→ ${req.alt} km）`, this.t + tApo, [0, dv, 0], m);
        break;
      }
      case 'inclination': {
        const di = req.inc * DEG - el.i;
        // 下一交点：u = 0（升）或 π（降）
        const n = Math.sqrt(mu / el.a ** 3);
        const toU = (u: number) => {
          const nuT = ((u - el.argp) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
          return timeToTrueAnomaly(el, nuT);
        };
        let tA = toU(0), tD = toU(Math.PI);
        while (tA < lead) tA += el.period;
        while (tD < lead) tD += el.period;
        const asc = tA < tD;
        const tN = asc ? tA : tD;
        const v = norm(S.v);
        const dvN = (asc ? 1 : -1) * v * Math.sin(di);
        const dvT = v * (Math.cos(di) - 1);
        add1(`轨道倾角修正（${(el.i * RAD).toFixed(2)}° → ${req.inc.toFixed(2)}°）`, this.t + tN, [0, dvT, dvN], m);
        this.log('info', 'orbit', 'plan', `规划倾角修正：Δv ${Math.hypot(dvT, dvN).toFixed(1)} m/s，于${asc ? '升' : '降'}交点执行（n=${n.toFixed(5)}）`);
        break;
      }
      case 'dv': {
        const dvc = Math.hypot(req.r, req.t, req.n);
        add1(`自定义脉冲 R ${req.r} / T ${req.t} / N ${req.n} m/s`, this.t + Math.max(lead + 10, req.delay) + burnDur(dvc, m) / 2, [req.r, req.t, req.n], m);
        break;
      }
      case 'deorbit': {
        const tApo = timeToTrueAnomaly(el, Math.PI);
        const rpN = R_EARTH + 50e3;
        const aN = (rpN + el.ra) / 2;
        const dv = Math.sqrt(mu * (2 / el.ra - 1 / aN)) - Math.sqrt(mu * (2 / el.ra - 1 / el.a));
        add1('离轨制动（近地点降至 50 km）', this.t + tApo, [0, dv, 0], m);
        break;
      }
    }
    this.maneuvers.sort((a, b) => a.tIgn - b.tIgn);
  }

  private maneuverExecutive(dt: number) {
    const S = this.sat!;
    const next = this.maneuvers.find((p) => p.status === 'planned' || p.status === 'slewing' || p.status === 'burning');
    if (!next) return;
    const rtn = rtnBasis(S.r, S.v);
    const dir = unit(add(add(scale(rtn.R, next.dvRtn[0]), scale(rtn.T, next.dvRtn[1])), scale(rtn.N, next.dvRtn[2])));
    if (next.status === 'planned' && this.t >= next.tIgn - 400) {
      next.status = 'slewing';
      S.prevMode = S.settings.mode === 'THRUST' ? 'NADIR' : S.settings.mode;
      S.settings.mode = 'THRUST';
      S.settings.autoSequence = false;
      S.ctrl.reset();
      S.qRefPrev = null;
      this.log('info', 'orbit', 'slew', `机动「${next.label}」：姿态调整至推力方向`);
    }
    if (next.status === 'slewing' || next.status === 'burning') S.thrustDir = dir;
    if (next.status === 'slewing' && this.t >= next.tIgn) {
      if (S.attErrAngle < 2 * DEG) {
        next.status = 'burning';
        next.attErrAtIgn = S.attErrAngle * RAD;
        S.burning = true;
        S.dvBurn = 0;
        this.log('major', 'orbit', 'ign', `主发动机点火：${next.label}（指向误差 ${(S.attErrAngle * RAD).toFixed(3)}°）`);
      } else if (this.t > next.tIgn + 120) {
        next.status = 'aborted';
        this.log('fail', 'orbit', 'abort', `指向误差 ${(S.attErrAngle * RAD).toFixed(2)}° 超限，机动中止`);
        this.restoreAfterBurn();
      }
    }
    if (next.status === 'burning') {
      next.delivered = S.dvBurn;
      if (S.dvBurn >= next.dv || S.prop <= 0) {
        next.status = 'done';
        S.burning = false;
        const el = rvToElements(S.r, S.v);
        this.log('success', 'orbit', 'cut', `机动完成：Δv ${S.dvBurn.toFixed(2)} m/s，当前轨道 ${fmtOrbit(el)}`);
        const more = this.maneuvers.find((p) => p.status === 'planned' && p.tIgn - this.t < 600);
        if (!more) this.restoreAfterBurn();
      }
    }
  }

  private thrustCommand(c: Extract<Command, { cmd: 'thrust' }>) {
    const S = this.sat;
    if (!S || (this.cfg.satellite.kind ?? 'satellite') !== 'satellite') return this.log('warn', 'orbit', 'cont', '只有在轨卫星装有电推进');
    if (!c.on) return this.stopCont('连续推力关闭');
    const C = (S.cont ??= { on: false, phase: 'OFF', acc: 1e-3, axes: [0, 1, 0], dv: 0, used: 0, time: 0, stopAlt: null, prev: 'NADIR', below: true });
    if (c.acc !== undefined && Number.isFinite(c.acc)) C.acc = clamp(c.acc, 1e-5, 0.05);
    if (c.axes) {
      const a = c.axes.map((x) => clamp(Number(x) || 0, -1, 1)) as Vec3;
      if (norm(a) < 1e-3) return this.log('warn', 'orbit', 'cont', '请先设置推力方向');
      C.axes = a;
    }
    if (c.stopAlt !== undefined) C.stopAlt = c.stopAlt === null || !Number.isFinite(c.stopAlt) ? null : clamp(c.stopAlt, 150, 400000);
    if (C.stopAlt !== null) C.below = this.meanAlt() < C.stopAlt;
    if (C.on) return;
    if (S.settings.mode === 'DETUMBLE' || S.settings.mode === 'OFF' || S.prop <= 0)
      return this.log('warn', 'orbit', 'cont', S.prop <= 0 ? '推进剂已耗尽，无法开启连续推力' : '还没有建立三轴稳定，稍后再开启连续推力');
    C.on = true;
    C.dv = C.used = C.time = 0;
    C.prev = S.settings.mode === 'THRUST' ? 'NADIR' : S.settings.mode;
    C.phase = 'SLEW';
    this.log('major', 'orbit', 'cont-on', `电推进连续推力开启：加速度 ${(C.acc * 1000).toFixed(2)} mm/s²，先对准推力方向`);
  }

  /** 平均轨道高度 km，扣除 J2 引起的每圈数公里短周期摆动 */
  private meanAlt() {
    const S = this.sat!;
    const e = rvToElements(S.r, S.v);
    if (!(e.a > 0) || e.e >= 1) return Infinity;
    const rn = norm(S.r);
    const s2 = Math.sin(e.i) ** 2;
    const swing = this.cfg.env.j2 ? ((J2 * R_EARTH ** 2) / e.a) * ((e.a / rn) ** 3 * (1 - 3 * (S.r[2] / rn) ** 2) - (1 - 1.5 * s2) * (1 - e.e ** 2) ** -1.5) : 0;
    return (e.a - swing - R_EARTH) / 1000;
  }

  private stopCont(why: string, restore = true) {
    const S = this.sat!;
    const C = S.cont;
    if (!C?.on) return;
    C.on = false;
    C.phase = 'OFF';
    this.log('info', 'orbit', 'cont-off', `${why}：累计 Δv ${C.dv.toFixed(2)} m/s，消耗推进剂 ${C.used.toFixed(2)} kg，当前轨道 ${fmtOrbit(rvToElements(S.r, S.v))}`);
    if (!restore || this.maneuvers.some((m) => m.status === 'slewing' || m.status === 'burning')) return;
    S.thrustDir = null;
    S.settings.mode = C.prev;
    S.ctrl.reset();
    S.qRefPrev = null;
  }

  /** 推力轴对准 1.5° 以内才推进，偏差超过 5° 时暂停并重新对准。 */
  private contExecutive() {
    const S = this.sat!;
    const C = S.cont;
    if (!C?.on) return;
    if (S.prop <= 0) return this.stopCont('推进剂耗尽，连续推力关闭');
    if (C.stopAlt !== null && this.meanAlt() >= C.stopAlt === C.below) return this.stopCont(`平均高度到达 ${C.stopAlt.toFixed(0)} km，连续推力关闭`);
    if (this.maneuvers.some((m) => m.status === 'slewing' || m.status === 'burning')) {
      C.phase = 'WAIT';
      return;
    }
    if (S.settings.mode !== 'THRUST') {
      S.settings.mode = 'THRUST';
      S.settings.autoSequence = false;
      S.ctrl.reset();
      S.qRefPrev = null;
    }
    const b = rtnBasis(S.r, S.v);
    // 速度方向取瞬时速度，椭圆轨道上与当地水平方向不同。
    S.thrustDir = unit(add(add(scale(b.R, C.axes[0]), scale(unit(S.v), C.axes[1])), scale(b.N, C.axes[2])));
    const err = angleBetween(qRotate(S.q, [1, 0, 0]), S.thrustDir);
    if (C.phase === 'FIRE' ? err > 5 * DEG : err > 1.5 * DEG) C.phase = 'SLEW';
    else C.phase = 'FIRE';
  }

  private restoreAfterBurn() {
    const S = this.sat!;
    S.burning = false;
    S.thrustDir = null;
    S.settings.mode = S.prevMode || 'NADIR';
    S.ctrl.reset();
    S.qRefPrev = null;
  }

  /* ================= 残骸 ================= */

  private spawnDebris(kind: Debris['kind'], index: number, r: Vec3, v: Vec3, q: Quat, mass: number, cdA: number, label: string) {
    const w = this.rng.gauss3(kind === 'fairing' ? 12 * DEG : 2 * DEG);
    // 抛罩弹簧使两半罩绕各自质心沿相反方向张开，保留小幅随机滚动。
    if (kind === 'fairing') {
      w[0] *= 0.16;
      w[1] *= 0.16;
      w[2] = (index === 0 ? 1 : -1) * (14 * DEG + Math.min(5 * DEG, Math.abs(w[2])));
    }
    const release = { t: this.t + this.stepDt, point: qRotateInv(q, sub(r, this.rocket.r)), q };
    this.debris.push({ id: this.debId++, kind, index, r: [...r], v: [...v], q: [...q] as Quat, w, mass, cdA, alive: true, label, release });
  }

  private debrisStep(dt: number, count: number) {
    const env = this.cfg.env;
    for (let i = 0; i < count; i++) {
      const d = this.debris[i];
      if (!d.alive) continue;
      const acc = (r: Vec3, v: Vec3): Vec3 => {
        const g = gravityAccel(r, { j2: env.j2, j3j4: false });
        const alt = norm(r) - R_EARTH;
        if (alt < 600e3) {
          const a = atmosphere(alt, env.densityScale);
          const vr = airRelativeVelocity(r, v);
          const k = (-0.5 * a.rho * norm(vr) * d.cdA) / d.mass;
          return [g[0] + k * vr[0], g[1] + k * vr[1], g[2] + k * vr[2]];
        }
        return g;
      };
      const h = d.kind === 'upper' ? dt : Math.min(dt, 0.5);
      let left = dt;
      while (left > 1e-9) {
        const hh = Math.min(h, left);
        const s = rk4Trans(d.r, d.v, hh, acc);
        d.r = s.r; d.v = s.v;
        left -= hh;
      }
      d.q = qIntegrate(d.q, d.w, dt);
      if (d.kind === 'upper') {
        this.rocket.r = d.r; this.rocket.v = d.v; this.rocket.q = d.q;
      }
      const g = eciToGeodetic(d.r, this.theta());
      if (g.alt <= 0) {
        d.alive = false;
        this.log('info', 'launch', `impact${d.id}`, `${d.label}落区：${(g.lat * RAD).toFixed(2)}°, ${(g.lon * RAD).toFixed(2)}°（T+${this.t.toFixed(0)} s）`);
      }
    }
  }

  /* ================= 测控站 ================= */

  private stationStep() {
    const obj = this.sat ? this.sat.r : this.rocket.liftoff ? this.rocket.r : null;
    if (!obj) return;
    const ecef = eciToEcef(obj, this.theta());
    for (const s of this.stations) {
      const la = lookAngles(s.ecef, s.lat * DEG, s.lon * DEG, ecef);
      s.el = la.el * RAD;
      s.az = la.az * RAD;
      s.range = la.range / 1000;
      const vis = la.el > EL_MASK;
      if (vis !== s.visible && this.t > 1) {
        this.log('info', 'ground', `aos-${s.id}`, `${s.name}站${vis ? '捕获（AOS）' : '失锁（LOS）'}，仰角 ${s.el.toFixed(1)}°`);
      }
      s.visible = vis;
    }
  }

  /* ================= 星历缓存 ================= */

  private updateEphemeris() {
    // 远离地球（地月转移）时月球位置需要更频繁更新。
    let far = this.xfer && this.xfer.stage !== 'parking' ? 2 : 30;
    // 近月段（距月心 10 万 km 内）每步刷新，避免月球位置滞后造成的近月点误差
    if (far === 2 && this.sat && norm(sub(this.sat.r, this.sunCache.moon)) < 1e8) far = 0;
    if (Math.abs(this.t - this.sunCache.t) < far) return;
    this.sunCache = { t: this.t, sun: sunPosition(this.jd), moon: moonPosition(this.jd) };
  }

  /* ================= 计划时序 ================= */

  private timers = new Map<string, number>();
  private fired = new Set<string>();
  private scheduleOnce(key: string, at: number) {
    if (!this.timers.has(key) && !this.fired.has(key)) this.timers.set(key, at);
  }
  private dueOnce(key: string) {
    const at = this.timers.get(key);
    if (at !== undefined && this.t >= at) {
      this.timers.delete(key);
      this.fired.add(key);
      return true;
    }
    return false;
  }

  /* ================= 事件 ================= */

  newEventsSince(id: number) {
    return this.events.filter((e) => e.id > id);
  }

  private log(level: EventLevel, domain: EventDomain, key: string, text: string, at = this.t) {
    if (this.headless) this.actions.push({ t: at, key });
    if (this.headless && level !== 'fail' && level !== 'success') return;
    this.events.push({ id: this.evId++, t: at, key, text, level, domain });
    if (this.events.length > 600) this.events.splice(0, this.events.length - 600);
  }

  /* ================= 遥测快照 ================= */

  telemetry(): Telemetry {
    this.updateEphemeris();
    const th = this.theta();
    const R = this.rocket;
    let rocket: RocketSnap | null = null;
    if (R.payload) {
      const g = eciToGeodetic(R.r, th);
      const rh = unit(R.r);
      const vr = airRelativeVelocity(R.r, R.v);
      const xb = qRotate(R.q, [1, 0, 0]);
      const pad = this.padPosition(0);
      const G = R.guidance;
      rocket = {
        r: R.r, v: R.v, q: R.q, stage: R.stage, boosters: R.boosters, boostersBurning: R.boostersBurning && R.liftoff, fairing: R.fairing, payload: R.payload,
        engineOn: R.engineOn, throttle: R.throttle, thrust: R.thrust, mass: this.rocketMass(), alt: g.alt, lat: g.lat * RAD, lon: g.lon * RAD,
        speed: norm(vr), vRel: R.vRel, vInertial: norm(R.v), vVert: dot(R.v, rh), mach: R.mach, dynQ: R.dynQ, accelG: R.liftoff ? R.lastAccel : 0,
        downrange: (angleBetween(unit(eciToEcef(R.r, th)), unit(eciToEcef(pad, this.theta(0)))) * R_EARTH) / 1000,
        pitch: Math.asin(clamp(dot(xb, rh), -1, 1)) * RAD, aoa: angleBetween(xb, vr) * RAD * (norm(vr) > 50 ? 1 : 0), ambientP: R.ambientP,
        prop: [...R.prop], propCap: this.propCap, boosterProp: R.boosterProp, boosterPropCap: this.spec.boosters?.propellant ?? 0,
        guidance: { mode: GUID_NAMES[R.guid], A: G?.st.A ?? 0, B: G?.st.B ?? 0, tgo: G ? Math.max(0, G.st.tgo - (this.t - G.st.t0)) : 0, converged: G?.st.converged ?? false, rErr: G?.st.rErr ?? 0, vrErr: G?.st.vrErr ?? 0, yaw: (G?.yaw ?? 0) * RAD },
      };
    }
    let sat: SatSnap | null = null;
    const S = this.sat;
    if (S) {
      const sc = this.activeConfig();
      const g = eciToGeodetic(S.r, th);
      const el = rvToElements(S.r, S.v);
      const sunRel = sub(this.sunCache.sun, S.r);
      const qEst = S.mekf ? S.mekf.q : S.q;
      const hW: Vec3 = [0, 0, 0];
      S.axes.forEach((a, i) => { hW[0] += a[0] * S.h[i]; hW[1] += a[1] * S.h[i]; hW[2] += a[2] * S.h[i]; });
      const tgtE = ecefToEci(geodeticToEcef(S.settings.target.lat, S.settings.target.lon, 0), th);
      sat = {
        r: S.r, v: S.v, q: S.q, qRef: S.qRef, qEst,
        w: scale(S.w, RAD), attErr: scale(S.attErr, RAD), attErrAngle: S.attErrAngle * RAD, rateErr: scale(S.rateErr, RAD),
        estErr: S.mekf ? qAngle(qMul(qConj(S.mekf.q), S.q)) * RAD * 3600 : 0,
        estSigma: S.mekf ? (S.mekf.attSigma().map((x) => x * RAD * 3600) as Vec3) : [0, 0, 0],
        biasEst: S.mekf ? (S.mekf.b.map((x) => x * RAD * 3600) as Vec3) : [0, 0, 0],
        biasTrue: S.gyro.bias.map((x) => x * RAD * 3600) as Vec3,
        mode: S.settings.mode, law: S.settings.law, autoSeq: S.settings.autoSequence,
        cmg: S.settings.actuator === 'CMG' || S.cmg.delta.some((d) => d !== 0)
          ? { gimbal: S.cmg.delta.map((d) => ((((d * RAD + 180) % 360) + 360) % 360) - 180), rate: S.cmg.ddot.map((d) => d * RAD), sing: S.cmg.sing, saturated: S.cmg.sat, h: norm(cmgMomentum(S.cmg.delta, S.cmg.h0)), h0: S.cmg.h0 }
          : null,
        spinRpm: (S.w[spinAxisIndex(massProperties(sc, S.prop, S.deploy).I)] * 60) / (2 * Math.PI),
        nutation: S.nutation * RAD,
        actuator: S.settings.actuator,
        spinSet: { rate: (S.settings.spin.rate * 60) / (2 * Math.PI), nutDamp: S.settings.spin.nutDamp },
        wheelH: [...S.h], wheelRpm: S.h.map((h) => ((h / sc.rw.J) * 60) / (2 * Math.PI)), wheelSat: S.wheelSat, hTotal: norm(hW),
        mtq: S.mtq, rcsOn: S.rcsOn, tauRcs: S.tauRcs, tauCtrl: scale(S.tauCtrl, 1000), tauGG: scale(S.tauGG, 1e6), tauAero: scale(S.tauAero, 1e6), tauSrp: scale(S.tauSrp, 1e6), tauMag: scale(S.tauMag, 1e6),
        cont: S.cont ? { on: S.cont.on, phase: S.cont.phase, acc: S.cont.acc, axes: S.cont.axes, dv: S.cont.dv, used: S.cont.used, time: S.cont.time, stopAlt: S.cont.stopAlt, meanAlt: this.meanAlt() } : null,
        forces: S.accel,
        fDrag: S.fDrag * 1000, fSrp: S.fSrp * 1000,
        mass: massProperties(sc, S.prop, S.deploy).mass, prop: S.prop, deploy: S.deploy, sada: S.sada * RAD,
        power: { gen: S.pGen, load: S.pLoad, soc: S.soc }, illum: S.illum, starTracker: S.stAvail, stHeads: S.stHeads, estimatorReady: !!S.mekf,
        burning: S.burning, dvDelivered: S.dvBurn,
        reentry: S.reentry ? { heat: S.reentry.heat / 1e3, decel: S.reentry.decel, wings: !!S.reentry.wings } : null,
        lat: g.lat * RAD, lon: g.lon * RAD, alt: g.alt, speed: norm(S.v),
        el: { a: el.a, e: el.e, i: el.i * RAD, raan: el.raan * RAD, argp: el.argp * RAD, nu: el.nu * RAD, hp: el.hp, ha: Number.isFinite(el.ha) ? el.ha : -1, period: Number.isFinite(el.period) ? el.period : 0, argLat: el.argLat * RAD },
        sunBody: qRotateInv(S.q, unit(sunRel)), nadirBody: qRotateInv(S.q, unit(neg(S.r))), bBody: scale(qRotateInv(S.q, magneticFieldEci(S.r, th)), 1e9),
        targetBody: S.settings.mode === 'TARGET' ? qRotateInv(S.q, unit(sub(tgtE, S.r))) : null,
        thrustBody: S.thrustDir ? qRotateInv(S.q, S.thrustDir) : null,
      };
    }
    const debris: DebrisSnap[] = this.debris.map((d) => ({ id: d.id, kind: d.kind, index: d.index, r: d.r, v: d.v, q: d.q, alive: d.alive, alt: norm(d.r) - R_EARTH,
      release: this.t - d.release.t < 90 ? d.release : undefined }));
    const stations: StationSnap[] = this.stations.map((s) => ({ id: s.id, name: s.name, lat: s.lat, lon: s.lon, el: s.el, az: s.az, range: s.range, visible: s.visible }));
    return {
      t: this.t, utcMs: this.utcMs, phase: this.phase, gmst: th, sunEci: this.lunar ? this.lunar.body.sun(this.jd) : unit(this.sunCache.sun), moonEci: this.sunCache.moon,
      rocket, sat, debris, stations, maneuvers: this.maneuvers.slice(-12), stepDt: this.stepDt, result: this.result,
      pilot: { on: this.pilot.on, input: this.pilot.input, throttle: this.pilot.throttle },
      breakup: this.breakup,
      transfer: this.transferSnap(),
      capsule: this.capsule?.snapshot() ?? null,
      lunar: this.lunar?.snapshot() ?? null,
      returning: this.returning,
      recovery: this.recovery ? this.recovery.snapshot(th) : this.spec.recovery && this.recoverySite && R.payload ? standbyRecoverySnapshot(this.spec.recovery, this.recoverySite) : null,
      companions: this.companions.map((c) => {
        const g = eciToGeodetic(c.r, th);
        const el = rvToElements(c.r, c.v);
        return {
          name: c.name, r: c.r, v: c.v, lat: g.lat * RAD, lon: g.lon * RAD, alt: g.alt / 1000, hp: el.hp / 1000, ha: el.ha / 1000, inc: el.i * RAD, raan: el.raan * RAD,
          period: el.period, range: this.sat ? norm(sub(c.r, this.sat.r)) / 1000 : null,
        };
      }),
    };
  }

  /** 预测星下点轨迹（J2 二体，供地图绘制），返回 [lat, lon] 度 */
  groundTrack(duration: number, n = 240): { past: number[][]; future: number[][] } {
    const obj = this.sat ?? (this.rocket.liftoff ? this.rocket : null);
    if (!obj) return { past: [], future: [] };
    const out: number[][] = [];
    let r: Vec3 = [...obj.r], v: Vec3 = [...obj.v];
    const dt = duration / n;
    const acc = (rr: Vec3) => gravityAccel(rr, { j2: true, j3j4: false });
    let t = this.t;
    for (let i = 0; i <= n; i++) {
      const g = eciToGeodetic(r, this.theta(t));
      out.push([g.lat * RAD, g.lon * RAD, g.alt / 1000]);
      if (g.alt < 0) break;
      const sub = 4;
      for (let k = 0; k < sub; k++) {
        const s = rk4Trans(r, v, dt / sub, acc);
        r = s.r; v = s.v;
      }
      t += dt;
    }
    return { past: [], future: out };
  }

  /** 预测轨道（地心惯性系折线，开普勒 + J2），供 3D 轨道线。环绕或着陆在其他天体时为空，界面按该天体的二体轨道绘制。 */
  orbitPath(n = 256): Vec3[] {
    if (this.lunar) return [];
    const obj = this.sat ?? (this.rocket.liftoff ? this.rocket : null);
    if (!obj) return [];
    const el = rvToElements(obj.r, obj.v);
    const hyper = !(el.e < 1) || !isFinite(el.period);
    const out: Vec3[] = [];
    let r: Vec3 = [...obj.r], v: Vec3 = [...obj.v];
    // 逃逸双曲线：外推 5 天；地月转移大椭圆：外推一个周期。
    if (hyper || el.e > 0.3) {
      // 大偏心率：按局部轨道周期自适应步长，保证近地点处精度。
      // 地月 / 逃逸任务：外推计入月球与太阳引力（随时间更新星历），预测线与实际飞行一致。
      const third = !!this.xfer && this.xfer.stage !== 'parking';
      const span = third ? 10 * 86400 : hyper ? 5 * 86400 : el.period;
      let t = 0;
      out.push(r);
      while (t < span && out.length < n * 3) {
        const rn = norm(r);
        let h = 0.004 * 2 * Math.PI * Math.sqrt(rn ** 3 / MU_EARTH);
        let hs = 120;
        if (third) {
          const dm = norm(sub3(r, moonPosition(this.jd + t / 86400)));
          h = Math.min(h, Math.max(20, dm / 1.5e5) * 8);
          if (dm < 6e7) hs = Math.max(5, dm / 4e5);
        }
        // 先截到剩余时长再分子步：远离地球时 h 可达数年，按它分步会白算几十万次。
        h = Math.min(h, span - t);
        const nsub = Math.max(1, Math.ceil(h / hs));
        for (let k = 0; k < nsub; k++) {
          const jd = this.jd + (t + (k * h) / nsub) / 86400;
          const moon = third ? moonPosition(jd) : null;
          const sun = third ? sunPosition(jd) : null;
          const s = rk4Trans(r, v, h / nsub, (rr) => {
            const g = gravityAccel(rr, { j2: true, j3j4: false });
            return moon && sun ? add(g, add(moonThirdBody(rr, moon), sunThirdBody(rr, sun))) : g;
          });
          r = s.r; v = s.v;
        }
        t += h;
        out.push(r);
        if (norm(r) < R_EARTH) break;
      }
      return out;
    }
    const dt = el.period / n;
    for (let i = 0; i <= n; i++) {
      out.push(r);
      const s = rk4Trans(r, v, dt, (rr) => gravityAccel(rr, { j2: true, j3j4: false }));
      r = s.r; v = s.v;
      if (norm(r) < R_EARTH) break;
    }
    return out;
  }

  /* ================= 无头上升段规划（转弯角寻优）================= */

  private predictedSequence(recovery: RecoveryInfo | null): SequenceStep[] {
    const out: SequenceStep[] = [];
    const stages = this.spec.stages;
    if (!stages[0].solid) out.push({ t: -3, key: 'ignite', label: `${stages[0].name}点火`, who: 'rocket' });
    const seen = new Set<string>();
    for (const a of this.actions) {
      if (seen.has(a.key)) continue;
      const m = /^(meco|sep|ign)(\d)$/.exec(a.key);
      const i = m ? +m[2] : 0;
      const label = m ? (m[1] === 'meco' ? `${stages[i].name}关机` : m[1] === 'ign' ? `${stages[i].name}点火` : i === 1 ? '一二级分离' : `${stages[i - 1].name}分离`) : ASCENT_ACTIONS[a.key];
      if (!label) continue;
      seen.add(a.key);
      out.push({ t: a.t, key: a.key, label, who: 'rocket' });
    }
    if (recovery && this.sepInit) for (const m of recovery.milestones) out.push({ t: this.sepInit.sepT + m.t, key: `rec-${m.key}`, label: RECOVERY_ACTIONS[m.key], who: 'core' });
    return out.sort((a, b) => a.t - b.t);
  }

  static planAscent(cfg: MissionConfig): AscentPlan {
    const run = (kickDeg: number) => {
      const sim = new MissionSim({ ...cfg, kickDeg, countdown: 0.1, env: { ...cfg.env } }, { headless: true });
      sim.command({ cmd: 'launch' });
      let guard = 0;
      while (sim.phase !== 'FAILED' && sim.orbitAchievedT < 0 && sim.t < 30000 && guard++ < 200000) {
        if (sim.phase === 'COAST' && sim.rocket.guid === 'APOGEE_COAST') sim.step(timeToTrueAnomaly(rvToElements(sim.rocket.r, sim.rocket.v), Math.PI) > 120 ? 4.0 : 0.5);
        else sim.step(0.1);
      }
      const R = sim.rocket;
      const last = sim.spec.stages.length - 1;
      const ok = sim.orbitAchievedT >= 0 && sim.result.status === 'success';
      const el = rvToElements(R.r, R.v);
      const score = ok ? R.prop[last] : -1e6 + Math.max(-1e6, el.hp / 10);
      return { k: kickDeg, sim, ok, score, el, propLeft: R.prop[last] };
    };
    const all: ReturnType<typeof run>[] = [];
    let best = { k: 3, score: -Infinity, res: null as ReturnType<typeof run> | null };
    const grid = [0.3, 0.6, 1.0, 1.5, 2.0, 2.6, 3.3, 4.2, 5.2, 6.5, 8.0, 10, 12.5, 15];
    for (const k of grid) {
      const r = run(k);
      all.push(r);
      if (r.score > best.score) best = { k, score: r.score, res: r };
    }
    // 黄金分割细化
    const i = grid.indexOf(best.k);
    let a = grid[Math.max(0, i - 1)], b = grid[Math.min(grid.length - 1, i + 1)];
    const gr = (Math.sqrt(5) - 1) / 2;
    for (let it = 0; it < 6; it++) {
      const c = b - gr * (b - a), d = a + gr * (b - a);
      const rc = run(c), rd = run(d);
      all.push(rc, rd);
      if (rc.score > best.score) best = { k: c, score: rc.score, res: rc };
      if (rd.score > best.score) best = { k: d, score: rd.score, res: rd };
      if (rc.score > rd.score) b = d;
      else a = c;
    }
    let res = best.res!;
    // 芯一级回收：余量最大的弹道若收不回来，就在能入轨的候选里按余量依次找一条能回收的。
    let recovery: RecoveryInfo | null = null;
    if (res.ok && res.sim.sepInit) {
      recovery = planRecoveryFlight(res.sim.sepInit).info;
      if (!recovery.success) {
        for (const r of all.filter((x) => x.ok && x !== res && x.sim.sepInit).sort((x, y) => y.score - x.score).slice(0, 8)) {
          const alt = planRecoveryFlight(r.sim.sepInit!).info;
          if (!alt.success) continue;
          res = r;
          recovery = alt;
          break;
        }
      }
    }
    const sim = res.sim;
    const spec = sim.spec;
    // 理想 Δv 预算
    let m = spec.liftoffMass + cfg.satellite.dryMass + cfg.satellite.propellant;
    let dv = 0;
    if (spec.boosters) {
      const b = spec.boosters;
      const s0 = spec.stages[0];
      const tb = b.burnTime;
      const mpB = b.count * b.propellant, mp0 = Math.min(spec.stages[0].propellant, s0.mdot * tb);
      const ispAvg = (b.count * b.thrustVac + s0.thrustVac) / (b.count * b.mdot + s0.mdot) / G0;
      dv += ispAvg * G0 * Math.log(m / (m - mpB - mp0));
      m -= mpB + mp0 + b.count * b.dryMass;
      const rem = spec.stages[0].propellant - mp0;
      dv += s0.ispVac * G0 * Math.log(m / (m - rem));
      m -= rem + s0.dryMass;
      for (let k = 1; k < spec.stages.length; k++) {
        const s = spec.stages[k];
        if (k === 1) m -= spec.fairing.mass * 0;
        dv += s.ispVac * G0 * Math.log(m / (m - s.propellant));
        m -= s.propellant + s.dryMass;
      }
    } else {
      for (const [k, s] of spec.stages.entries()) {
        const used = s.propellant - (k === 0 ? recoveryReserveKg(spec) : 0);
        dv += s.ispVac * G0 * Math.log(m / (m - used));
        m -= s.propellant + s.dryMass;
      }
    }
    const recText = !recovery ? '' : recovery.success
      ? `；芯一级落${recovery.site.label}，余量 ${(recovery.fuelLeftKg / 1000).toFixed(1)} t`
      : `；芯一级回收预计失败（${recovery.note.replace('回收失败：', '')}）`;
    return {
      kickDeg: res.k,
      success: res.ok,
      recovery,
      sequence: sim.predictedSequence(recovery),
      propMargin: res.propLeft,
      insertionT: sim.orbitAchievedT,
      azimuthDeg: sim.az * RAD,
      profile: sim.ascentLog,
      dvBudget: dv,
      message: res.ok
        ? `规划成功：转弯角 ${res.k.toFixed(2)}°，预计 T+${sim.orbitAchievedT.toFixed(0)} s 入轨，末级余量 ${res.propLeft.toFixed(0)} kg${recText}`
        : `运载能力不足：最优方案近地点仅 ${(res.el.hp / 1000).toFixed(0)} km，请减小载荷或降低目标轨道`,
    };
  }
}

/* ================= 工具 ================= */

function rk4Trans(r: Vec3, v: Vec3, h: number, acc: (r: Vec3, v: Vec3) => Vec3) {
  const a1 = acc(r, v);
  const r2 = addScaled(r, v, h / 2), v2 = addScaled(v, a1, h / 2);
  const a2 = acc(r2, v2);
  const r3 = addScaled(r, v2, h / 2), v3 = addScaled(v, a2, h / 2);
  const a3 = acc(r3, v3);
  const r4 = addScaled(r, v3, h), v4 = addScaled(v, a3, h);
  const a4 = acc(r4, v4);
  return {
    r: [r[0] + (h / 6) * (v[0] + 2 * v2[0] + 2 * v3[0] + v4[0]), r[1] + (h / 6) * (v[1] + 2 * v2[1] + 2 * v3[1] + v4[1]), r[2] + (h / 6) * (v[2] + 2 * v2[2] + 2 * v3[2] + v4[2])] as Vec3,
    v: [v[0] + (h / 6) * (a1[0] + 2 * a2[0] + 2 * a3[0] + a4[0]), v[1] + (h / 6) * (a1[1] + 2 * a2[1] + 2 * a3[1] + a4[1]), v[2] + (h / 6) * (a1[2] + 2 * a2[2] + 2 * a3[2] + a4[2])] as Vec3,
  };
}

function stateAdd(S: { r: Vec3; v: Vec3; q: Quat; w: Vec3; h: number[] }, k: { dr: Vec3; dv: Vec3; dq: Quat; dw: Vec3; dh: number[] }, h: number) {
  return {
    r: addScaled(S.r, k.dr, h),
    v: addScaled(S.v, k.dv, h),
    q: [S.q[0] + k.dq[0] * h, S.q[1] + k.dq[1] * h, S.q[2] + k.dq[2] * h, S.q[3] + k.dq[3] * h] as Quat,
    w: addScaled(S.w, k.dw, h),
    h: S.h.map((x, i) => x + k.dh[i] * h),
  };
}

/** 梦舟返回着陆区 */
export const RETURN_SITES = [
  { id: 'dongfeng', name: '东风着陆场', lat: 41.3, lon: 100.2 },
  { id: 'siziwang', name: '四子王旗着陆场', lat: 41.4, lon: 111.4 },
  { id: 'sea', name: '南海回收海域', lat: 17.2, lon: 112.8 },
];

/** 本体 +X 沿 dir、+Z 尽量沿 down 的姿态 */
function lookQuat(dir: Vec3, down: Vec3): Quat {
  const x = unit(dir);
  const z = unit(sub(down, scale(x, dot(down, x))));
  return qFromBasis(x, cross(z, x), z);
}

export function fmtOrbit(el: { hp: number; ha: number; i: number }) {
  const ha = Number.isFinite(el.ha) && el.ha > 0 ? `${(el.ha / 1000).toFixed(1)} km` : '∞（逃逸）';
  return `${(el.hp / 1000).toFixed(1)} × ${ha}，i = ${(el.i * RAD).toFixed(2)}°`;
}

export { lvlhBasis, perpendicular };

function lunarText(beta: number, missKm: number) {
  if (missKm < 30000 || Math.abs(beta) <= 1.5) return `轨道面偏差 ${beta.toFixed(2)}°，预测近月高度约 ${Math.max(0, missKm - R_MOON / 1000).toFixed(0)} km`;
  return `⚠ 月球偏离停泊轨道面 ${beta.toFixed(1)}°，预测错过月心约 ${(missKm / 1e4).toFixed(1)} 万 km，请在任务设置里对准发射窗口`;
}

/** 最大惯量主轴（近似取对角元最大者） */
const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

function spinAxisIndex(I: Mat3) {
  return I[0] >= I[4] && I[0] >= I[8] ? 0 : I[4] >= I[8] ? 1 : 2;
}
