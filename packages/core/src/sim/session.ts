/**
 * 仿真会话：每个客户端一个独立任务实例，以固定节拍推进物理仿真并推送遥测。
 * 传输层无关：后端经 WebSocket 发送，浏览器内置引擎经 Worker postMessage 发送。
 */
import { MissionSim } from './mission';
import type { MissionConfig, Command, Telemetry } from './types';
import type { AscentPlan } from './mission';
import { sanitizeOrbitState } from './archive';
import { defaultMissionConfig, TARGET_PRESETS } from './presets';
import { LAUNCHER_PRESETS, LAUNCH_SITES, LIVERY_IDS, canRecover, sanitizeLauncher, type LiveryId, type RecoveryMode } from '../vehicle/launcher';
import { SATELLITE_PRESETS } from '../vehicle/spacecraft';

const TICK_MS = 33;
const PATH_PERIOD_MS = 1000;

export type ConfigPatch = Partial<MissionConfig> & { launcherId?: string; satelliteIndex?: number; targetId?: string; recovery?: RecoveryMode | null; livery?: LiveryId };
export type Planner = (cfg: MissionConfig) => Promise<AscentPlan>;
export type Sender = (msg: unknown) => void;

export type ClientMsg =
  | { type: 'configure'; config: ConfigPatch }
  | { type: 'control'; action: 'launch' | 'terminal' | 'pause' | 'resume' | 'reset' | 'warp' | 'step'; value?: number }
  /** 导出在轨状态，回传 saved；key 原样带回 */
  | { type: 'save'; key?: string }
  /** 放弃当前任务，从存档继续 */
  | { type: 'restore'; config: ConfigPatch; state: unknown }
  | { type: 'csv' }
  | { type: 'command'; command: Command }
  | { type: 'ping'; t: number };

export interface HistoryRow {
  t: number;
  alt: number;
  vel: number;
  q: number;
  accel: number;
  hp: number;
  ha: number;
  attErr: number;
  wx: number;
  wy: number;
  wz: number;
  h: number;
  soc: number;
  estErr: number;
  mass: number;
}

let SESSION_SEQ = 1;

export class Session {
  id = `s${Date.now().toString(36)}${(SESSION_SEQ++).toString(36)}`;
  cfg: MissionConfig;
  sim: MissionSim;
  plan: AscentPlan | null = null;
  planning = false;
  running = true; // 时钟运行（倒计时前也运行，等待发射指令）
  warp = 1;
  effWarp = 1;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastTick = performance.now();
  private lastPath = 0;
  private lastEventId = 0;
  history: HistoryRow[] = [];
  private nextHist = -Infinity;
  private planSeq = 0;
  /** 每换一次任务加一，重连时用来判断客户端的画面是否还是同一次飞行 */
  private era = 1;

  constructor(
    private out: Sender,
    private planner: Planner,
    initial?: Partial<MissionConfig>,
  ) {
    this.cfg = defaultMissionConfig();
    this.cfg.launchEpochMs = nextLaunchWindow();
    if (initial) this.apply(initial);
    this.sim = new MissionSim(this.cfg);
    this.hello();
    void this.replan();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  dispose() {
    this.detach();
    this.planSeq++;
  }

  /** 连接中断：停住仿真，保留全部状态 */
  detach() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.out = () => {};
  }

  /** 接上新的连接，从停住的时刻继续。era 与 after 为客户端最后见到的任务编号和事件编号。 */
  attach(out: Sender, era: number, after: number) {
    this.detach();
    this.out = out;
    this.lastTick = performance.now();
    this.lastPath = 0;
    if (era === this.era) {
      this.lastEventId = Math.min(this.lastEventId, Math.max(0, after));
      this.send({ type: 'resumed', config: this.cfg, plan: this.plan, planning: this.planning });
    } else {
      // 断线期间任务已经复位或换过，让客户端整体重来
      this.lastEventId = 0;
      this.hello();
    }
    this.send({ type: 'clock', running: this.running, warp: this.warp });
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  private send(obj: unknown) {
    this.out(obj);
  }

  private hello() {
    this.send({
      type: 'hello',
      sessionId: this.id,
      era: this.era,
      config: this.cfg,
      geometry: this.sim.geometry(),
      site: this.sim.site,
      catalog: catalog(),
      plan: this.plan,
      warp: this.warp,
    });
  }

  private newSim() {
    const sim = new MissionSim(this.cfg);
    sim.setRecoverySite(this.plan?.recovery?.site ?? null);
    return sim;
  }

  private rebuild() {
    this.sim = this.newSim();
    this.history = [];
    this.nextHist = -Infinity;
    this.lastEventId = 0;
    this.era++;
    this.send({ type: 'reset', era: this.era, config: this.cfg, geometry: this.sim.geometry(), site: this.sim.site, plan: this.plan });
  }

  async replan() {
    const seq = ++this.planSeq;
    this.planning = true;
    this.send({ type: 'planning', active: true });
    try {
      const cfg = structuredClone({ ...this.cfg, kickDeg: null });
      const plan = await this.planner(cfg);
      if (seq !== this.planSeq) return;
      this.plan = plan;
      this.cfg.kickDeg = plan.kickDeg;
      if (this.sim.phase === 'PRELAUNCH') this.sim = this.newSim();
      this.send({ type: 'plan', plan, config: this.cfg });
    } catch (e) {
      if (seq === this.planSeq) this.send({ type: 'error', message: `规划失败：${(e as Error).message}` });
    } finally {
      if (seq === this.planSeq) {
        this.planning = false;
        this.send({ type: 'planning', active: false });
      }
    }
  }

  /** 合并配置增量。名称与数值都做范围检查，分享链接和本地存档也走这里。 */
  apply(c: ConfigPatch) {
    if (c.launcherId) {
      const l = LAUNCHER_PRESETS.find((x) => x.id === c.launcherId);
      if (l) this.cfg.launcher = structuredClone(l);
    }
    if (c.launcher) {
      const l = sanitizeLauncher(c.launcher);
      if (l) this.cfg.launcher = l;
    }
    if (c.livery !== undefined && LIVERY_IDS.includes(c.livery)) this.cfg.launcher.livery = c.livery;
    if (c.recovery !== undefined) this.cfg.launcher.recovery = (c.recovery === 'rtls' || c.recovery === 'downrange') && canRecover(this.cfg.launcher) ? c.recovery : null;
    if (c.satelliteIndex !== undefined && SATELLITE_PRESETS[c.satelliteIndex]) this.cfg.satellite = structuredClone(SATELLITE_PRESETS[c.satelliteIndex]);
    if (c.targetId) {
      const t = TARGET_PRESETS.find((x) => x.id === c.targetId);
      if (t) this.cfg.target = { name: t.name, perigeeAlt: t.perigeeAlt, apogeeAlt: t.apogeeAlt, inc: t.inc, ...(t.transfer ? { transfer: t.transfer, vInfKmS: t.vInfKmS } : {}) };
    }
    if (c.target) {
      const t = { ...this.cfg.target, ...c.target };
      const clamp = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d);
      t.perigeeAlt = clamp(t.perigeeAlt, 120, 500000, 400);
      t.apogeeAlt = clamp(t.apogeeAlt, t.perigeeAlt, 500000, t.perigeeAlt);
      t.inc = clamp(t.inc, 0, 180, 41.5);
      t.name = String(t.name ?? '').slice(0, 60) || `自定义 ${t.perigeeAlt}×${t.apogeeAlt} km`;
      // 转移任务字段只取本次补丁里明确给出的值，避免切换普通轨道后残留。
      const kinds = ['moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune'];
      if (typeof c.target.transfer === 'string' && kinds.includes(c.target.transfer)) {
        t.perigeeAlt = Math.min(t.perigeeAlt, 2000);
        t.vInfKmS = c.target.transfer === 'moon' ? undefined : clamp(c.target.vInfKmS, 0.5, 20, 3);
      } else {
        delete t.transfer;
        delete t.vInfKmS;
      }
      this.cfg.target = t;
    }
    if (c.siteId && LAUNCH_SITES.some((s) => s.id === c.siteId)) this.cfg.siteId = c.siteId;
    if (c.launchEpochMs && isFinite(c.launchEpochMs) && Math.abs(c.launchEpochMs - Date.UTC(2026, 0, 1)) < 200 * 365.25 * 864e5) this.cfg.launchEpochMs = c.launchEpochMs;
    if (c.env) this.cfg.env = { ...this.cfg.env, ...c.env };
    if (c.countdown) this.cfg.countdown = Math.max(5, Math.min(120, c.countdown));
    if (c.seed !== undefined && Number.isFinite(c.seed)) this.cfg.seed = Math.round(c.seed);
  }

  handle(msg: ClientMsg) {
    switch (msg.type) {
      case 'configure': {
        if (this.sim.phase !== 'PRELAUNCH') {
          this.send({ type: 'error', message: '任务进行中，请先复位再修改配置' });
          return;
        }
        this.apply(msg.config);
        // 换涂装不影响弹道，保留已有规划。
        if (Object.keys(msg.config).join() === 'livery') {
          this.rebuild();
          this.send({ type: 'planning', active: this.planning });
          return;
        }
        this.plan = null;
        this.cfg.kickDeg = null;
        this.rebuild();
        void this.replan();
        break;
      }
      case 'control':
        switch (msg.action) {
          case 'launch':
            if (this.planning || !this.plan?.success) {
              this.send({ type: 'error', message: this.planning ? '正在计算弹道' : '请调整任务设置后再发射' });
              return;
            }
            this.running = true;
            this.sim.command({ cmd: 'launch' });
            break;
          case 'terminal':
            // 跳过等待时仍按积分步长推进，保留摆杆动作、喷水及其事件。
            if(this.sim.phase==='COUNTDOWN' && this.sim.t< -10) this.sim.advance(-10-this.sim.t);
            break;
          case 'pause':
            this.running = false;
            break;
          case 'resume':
            this.running = true;
            break;
          case 'reset':
            this.warp = 1;
            this.running = true;
            this.rebuild();
            // 从存档进入时没有计算过弹道。
            if (!this.plan && !this.planning) void this.replan();
            break;
          case 'warp':
            this.warp = Math.max(0.1, Math.min(10000, msg.value ?? 1));
            break;
          case 'step': {
            // 暂停时单步推进（默认 1 s），保持暂停状态便于逐帧观察。
            if (this.sim.phase === 'PRELAUNCH' || this.sim.phase === 'FAILED') break;
            this.running = false;
            this.sim.advance(Math.max(0.05, Math.min(60, msg.value ?? 1)), 20000);
            this.recordHistory();
            break;
          }
        }
        this.send({ type: 'clock', running: this.running, warp: this.warp });
        break;
      case 'command':
        this.sim.command(msg.command);
        if (msg.command.cmd === 'env') this.cfg.env = { ...this.cfg.env, ...msg.command.env };
        break;
      case 'save': {
        const s = this.sim.saveOrbit();
        this.send({ type: 'saved', key: msg.key, ...(typeof s === 'string' ? { error: s } : { state: s }) });
        break;
      }
      case 'restore':
        this.restore(msg.config, msg.state);
        break;
      case 'csv':
        this.send({ type: 'csv', text: this.csv() });
        break;
      case 'ping':
        this.send({ type: 'pong', t: msg.t });
        break;
    }
  }

  private restore(config: ConfigPatch, raw: unknown) {
    const state = sanitizeOrbitState(raw);
    const before = structuredClone(this.cfg);
    if (state && config && typeof config === 'object') this.apply(config);
    const sim = state && new MissionSim(this.cfg);
    if (!sim || !sim.restoreOrbit(state)) {
      this.cfg = before;
      this.sim.cfg = before;
      this.send({ type: 'error', message: '存档内容已损坏，无法载入' });
      return;
    }
    this.planSeq++; // 作废进行中的弹道计算
    this.planning = false;
    this.plan = null;
    this.cfg.kickDeg = null;
    this.warp = 1;
    this.running = true;
    this.rebuild();
    this.sim = sim;
    this.send({ type: 'planning', active: false });
    this.send({ type: 'clock', running: true, warp: 1 });
  }

  /** 上升段 / 点火期间限制时间加速，保证积分步长与可视化连贯 */
  private warpLimit(): number {
    const s = this.sim;
    if (s.phase === 'COUNTDOWN' || s.phase === 'PRELAUNCH') return 20;
    if (s.phase === 'ASCENT') return 50;
    if (s.capsule) return s.capsule.done ? 1000 : s.capsule.phase === 'COAST' || s.capsule.alt > 90e3 ? 50 : 20;
    if (s.lunar?.guided) return s.lunar.phase === 'LANDED' ? 1000 : s.lunar.phase === 'COAST' ? 200 : s.lunar.alt < 400 ? 10 : 50;
    if (s.rocket.engineOn || s.sat?.burning) return 50;
    if (s.sat?.reentry) return 20;
    if (s.recovery && !s.recovery.settled) return 50;
    return 10000;
  }

  private tick() {
    const now = performance.now();
    const realDt = Math.min(0.25, (now - this.lastTick) / 1000);
    this.lastTick = now;
    const sim = this.sim;
    if (this.running && !(sim.phase === 'PRELAUNCH')) {
      const w = Math.min(this.warp, this.warpLimit());
      const want = realDt * w;
      const t0 = performance.now();
      let done = 0;
      // 分块推进，CPU 预算 22 ms
      while (done < want - 1e-9 && performance.now() - t0 < 22) {
        done += sim.advance(Math.min(want - done, Math.max(0.05, want / 4)), 4000);
      }
      this.effWarp = realDt > 0 ? done / realDt : 0;
      this.recordHistory();
    }
    const tm = sim.telemetry();
    const events = sim.newEventsSince(this.lastEventId);
    if (events.length) this.lastEventId = events[events.length - 1].id;
    this.send({ type: 'tm', tm: slim(tm), events, warp: this.warp, effWarp: this.effWarp, running: this.running });
    if (now - this.lastPath > PATH_PERIOD_MS) {
      this.lastPath = now;
      if (sim.phase !== 'PRELAUNCH' && sim.phase !== 'COUNTDOWN') {
        const el = tm.sat?.el;
        const period = el && isFinite(el.period) ? el.period : 5400;
        this.send({ type: 'paths', orbit: roundPath(sim.orbitPath(240)), ground: sim.groundTrack(Math.min(period * 1.6, 3 * 86400), 260).future.map((p) => p.map((x) => +x.toFixed(3))) });
      }
    }
  }

  private recordHistory() {
    const sim = this.sim;
    if (sim.phase === 'PRELAUNCH' || sim.phase === 'COUNTDOWN') return;
    if (sim.t < this.nextHist) return;
    const tm = sim.telemetry();
    const inAscent = sim.phase === 'ASCENT' || sim.phase === 'COAST';
    this.nextHist = sim.t + (inAscent ? 1 : tm.sat ? (this.effWarp > 200 ? 20 : this.effWarp > 20 ? 5 : 1) : 5);
    const R = tm.rocket, S = tm.sat;
    const row: HistoryRow = {
      t: +sim.t.toFixed(2),
      alt: (S ? S.alt : R ? R.alt : 0) / 1000,
      vel: S ? S.speed : R ? R.vInertial : 0,
      q: R ? R.dynQ / 1000 : 0,
      accel: R ? R.accelG : 0,
      hp: S ? S.el.hp / 1000 : 0,
      ha: S ? S.el.ha / 1000 : 0,
      attErr: S ? S.attErrAngle : 0,
      wx: S ? S.w[0] : 0,
      wy: S ? S.w[1] : 0,
      wz: S ? S.w[2] : 0,
      h: S ? S.hTotal : 0,
      soc: S ? S.power.soc * 100 : 0,
      estErr: S ? S.estErr : 0,
      mass: S ? S.mass : R ? R.mass : 0,
    };
    this.history.push(row);
    if (this.history.length > 50000) this.history.splice(0, this.history.length - 50000);
  }

  csv(): string {
    const cols: (keyof HistoryRow)[] = ['t', 'alt', 'vel', 'q', 'accel', 'hp', 'ha', 'attErr', 'wx', 'wy', 'wz', 'h', 'soc', 'estErr', 'mass'];
    const head = 'MET_s,alt_km,vel_mps,dynQ_kPa,accel_g,perigee_km,apogee_km,att_err_deg,wx_dps,wy_dps,wz_dps,wheel_H_Nms,soc_pct,est_err_arcsec,mass_kg';
    return [head, ...this.history.map((r) => cols.map((c) => r[c]).join(','))].join('\n');
  }
}

function round(v: number[], d: number) {
  return v.map((x) => +x.toFixed(d));
}
function roundPath(p: number[][]) {
  return p.map((x) => round(x, 0));
}

/** 精简遥测（四舍五入，降低带宽） */
function slim(tm: Telemetry): Telemetry {
  return JSON.parse(
    // GMST 舍入至 7 位有效数会让工位相对火箭抖动数米，月固系与落点经纬度同理。位置保留毫米级精度。
    JSON.stringify(tm, (k, v) => {
      if (k === 'gmst' || k === 't' || k === 'frame' || k === 'lat' || k === 'lon') return v;
      if (k === 'r' && Array.isArray(v)) return round(v, 3);
      return typeof v === 'number' ? (Math.abs(v) >= 1e5 ? Math.round(v * 10) / 10 : Number(v.toPrecision(7))) : v;
    }),
  );
}

export function catalog() {
  return {
    launchers: LAUNCHER_PRESETS.map((l) => ({ id: l.id, name: l.name })),
    satellites: SATELLITE_PRESETS.map((s, i) => ({ index: i, name: s.name, mass: s.dryMass + s.propellant })),
    sites: LAUNCH_SITES,
    targets: TARGET_PRESETS,
  };
}

/** 默认发射窗口：发射场当地太阳时 09:00–15:00 内的下一个整点（白昼发射，便于观察） */
function nextLaunchWindow(lonDeg = 110.951) {
  const d = new Date();
  d.setUTCMinutes(0, 0, 0);
  for (let k = 1; k <= 24; k++) {
    const t = d.getTime() + k * 3600e3;
    const local = (((new Date(t).getUTCHours() + lonDeg / 15) % 24) + 24) % 24;
    if (local >= 9 && local <= 15) return t;
  }
  return d.getTime() + 3600e3;
}
