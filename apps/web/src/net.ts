/** WebSocket 客户端 + 遥测插值缓冲 + 共享状态 */
import type { Telemetry, SimEvent, MissionConfig, VehicleGeometry, AscentPlan, Vec3, Quat } from '@rocket-up/core';
import { qSlerp } from '@rocket-up/core';

export interface Catalog {
  launchers: { id: string; name: string }[];
  satellites: { index: number; name: string; mass: number }[];
  sites: { id: string; name: string; lat: number; lon: number; alt: number }[];
  targets: { id: string; name: string; perigeeAlt: number; apogeeAlt: number; inc: number; desc: string }[];
}

export interface HistSample {
  t: number;
  alt: number;
  vel: number;
  q: number;
  g: number;
  thr: number;
  hp: number;
  ha: number;
  err: number;
  wx: number;
  wy: number;
  wz: number;
  h: number;
  soc: number;
  pgen: number;
  est: number;
  rpm: number[];
  lat: number;
  lon: number;
}

type Listener = () => void;

export class Store {
  ws: WebSocket | null = null;
  connected = false;
  sessionId = '';
  config: MissionConfig | null = null;
  geometry: VehicleGeometry | null = null;
  site: { lat: number; lon: number; alt: number; name: string } | null = null;
  catalog: Catalog | null = null;
  plan: AscentPlan | null = null;
  planning = false;
  frames: { recv: number; tm: Telemetry }[] = [];
  tm: Telemetry | null = null;
  events: SimEvent[] = [];
  warp = 1;
  effWarp = 1;
  running = true;
  orbitPath: Vec3[] = [];
  groundFuture: number[][] = [];
  hist: HistSample[] = [];
  peakDynQ = 0; // 遥测峰值（Pa），关闭面板后继续记录。
  track: [number, number][] = [];
  impacts: { lat: number; lon: number; label: string }[] = [];
  private lastHistT = -1e9;
  private listeners = new Map<string, Set<Listener>>();
  lastError = '';

  on(evt: string, fn: Listener) {
    if (!this.listeners.has(evt)) this.listeners.set(evt, new Set());
    this.listeners.get(evt)!.add(fn);
  }
  emit(evt: string) {
    this.listeners.get(evt)?.forEach((f) => f());
  }

  connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const url = (import.meta.env.VITE_WS_URL as string | undefined) ?? `${proto}://${location.host}${import.meta.env.BASE_URL}ws`;
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      this.emit('link');
    };
    ws.onclose = () => {
      this.connected = false;
      this.emit('link');
      setTimeout(() => this.connect(), 1500);
    };
    ws.onmessage = (e) => this.onMsg(JSON.parse(e.data));
  }

  send(obj: unknown) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }
  control(action: string, value?: number) {
    this.send({ type: 'control', action, value });
  }
  command(command: unknown) {
    this.send({ type: 'command', command });
  }
  configure(config: unknown) {
    if(!this.connected || this.tm?.phase && this.tm.phase!=='PRELAUNCH')return;
    this.planning = true;
    this.emit('plan');
    this.send({ type: 'configure', config });
  }

  private resetLocal() {
    this.frames = [];
    this.tm = null;
    this.events = [];
    this.hist = [];
    this.peakDynQ = 0;
    this.track = [];
    this.impacts = [];
    this.orbitPath = [];
    this.groundFuture = [];
    this.lastHistT = -1e9;
  }

  private onMsg(m: any) {
    switch (m.type) {
      case 'hello':
        this.planning = !m.plan;
        this.warp = m.warp ?? 1;
        this.sessionId = m.sessionId;
        this.catalog = m.catalog;
        this.config = m.config;
        this.geometry = m.geometry;
        this.site = m.site;
        this.plan = m.plan;
        this.resetLocal();
        this.emit('config');
        this.emit('reset');
        break;
      case 'reset':
        this.config = m.config;
        this.geometry = m.geometry;
        this.site = m.site;
        this.plan = m.plan;
        this.resetLocal();
        this.emit('config');
        this.emit('reset');
        break;
      case 'plan':
        this.plan = m.plan;
        this.config = m.config;
        this.emit('plan');
        break;
      case 'planning':
        this.planning = m.active;
        this.emit('plan');
        break;
      case 'clock':
        this.running = m.running;
        this.warp = m.warp;
        this.emit('clock');
        break;
      case 'error':
        this.lastError = m.message;
        this.emit('error');
        break;
      case 'paths':
        this.orbitPath = m.orbit;
        this.groundFuture = m.ground;
        this.emit('paths');
        break;
      case 'tm': {
        const tm: Telemetry = m.tm;
        this.warp = m.warp;
        this.effWarp = m.effWarp;
        this.running = m.running;
        // 中止倒计时或重置后不能在旧任务和复位后的工位之间反向插值。
        if (this.tm && (tm.t < this.tm.t || (tm.phase === 'COUNTDOWN' && tm.t - this.tm.t > 2.5))) this.frames = [];
        this.frames.push({ recv: performance.now(), tm });
        if (this.frames.length > 8) this.frames.shift();
        this.tm = tm;
        if (tm.rocket) this.peakDynQ = tm.t <= 0 ? 0 : Math.max(this.peakDynQ, tm.rocket.dynQ);
        if (m.events?.length) {
          for (const e of m.events as SimEvent[]) {
            this.events.push(e);
            const im = /(.+)落区：(-?[\d.]+)°, (-?[\d.]+)°/.exec(e.text);
            if (im) this.impacts.push({ label: im[1], lat: +im[2], lon: +im[3] });
          }
          if (this.events.length > 800) this.events.splice(0, this.events.length - 800);
          this.newEvents = m.events;
          this.emit('events');
        }
        this.sample(tm);
        this.emit('tm');
        break;
      }
    }
  }
  newEvents: SimEvent[] = [];

  private sample(tm: Telemetry) {
    if (tm.phase === 'PRELAUNCH' || tm.phase === 'COUNTDOWN') return;
    const R = tm.rocket, S = tm.sat;
    const step = tm.phase === 'ASCENT' ? 0.5 : Math.max(1, this.effWarp / 30);
    if (tm.t - this.lastHistT < step) return;
    this.lastHistT = tm.t;
    const s: HistSample = {
      t: tm.t,
      alt: (S ? S.alt : R ? R.alt : 0) / 1000,
      vel: S ? S.speed : R ? R.vInertial : 0,
      q: R ? R.dynQ / 1000 : 0,
      g: R ? R.accelG : 0,
      thr: R ? R.throttle * 100 : 0,
      hp: S ? S.el.hp / 1000 : 0,
      ha: S ? S.el.ha / 1000 : 0,
      err: S ? S.attErrAngle : 0,
      wx: S ? S.w[0] : 0,
      wy: S ? S.w[1] : 0,
      wz: S ? S.w[2] : 0,
      h: S ? S.hTotal : 0,
      soc: S ? S.power.soc * 100 : 0,
      pgen: S ? S.power.gen : 0,
      est: S ? S.estErr : 0,
      rpm: S ? S.wheelRpm : [],
      lat: S ? S.lat : R ? R.lat : 0,
      lon: S ? S.lon : R ? R.lon : 0,
    };
    this.hist.push(s);
    if (this.hist.length > 6000) this.hist.splice(0, this.hist.length - 6000);
    this.track.push([s.lat, s.lon]);
    if (this.track.length > 6000) this.track.splice(0, this.track.length - 6000);
  }

  /**
   * 渲染用插值状态：以 1 帧延迟在相邻两帧遥测之间做位置线性插值 + 姿态球面插值，
   * 保证 30 Hz 遥测在 60+ fps 下平滑。
   */
  interp(now: number): { a: Telemetry; b: Telemetry; f: number } | null {
    const fr = this.frames;
    if (!fr.length) return null;
    if (fr.length === 1) return { a: fr[0].tm, b: fr[0].tm, f: 0 };
    const delay = 40;
    const tq = now - delay;
    for (let i = fr.length - 1; i > 0; i--) {
      if (fr[i - 1].recv <= tq) {
        const a = fr[i - 1], b = fr[i];
        // 暂停后仍会收到同一时刻的遥测。对相等的端点作加权和可能产生
        // 1 ulp 的时间回退，令烟迹被当成复位清空。直接取延时窗口内的原帧。
        if (a.tm.t === b.tm.t) {
          const tm = tq < b.recv ? a.tm : b.tm;
          return { a: tm, b: tm, f: 0 };
        }
        const f = Math.min(1, Math.max(0, (tq - a.recv) / Math.max(1, b.recv - a.recv)));
        return { a: a.tm, b: b.tm, f };
      }
    }
    return { a: fr[0].tm, b: fr[0].tm, f: 0 };
  }
}

export const lerpV = (a: Vec3, b: Vec3, f: number): Vec3 => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
export const slerpQ = (a: Quat, b: Quat, f: number): Quat => qSlerp(a, b, f);

export const store = new Store();
