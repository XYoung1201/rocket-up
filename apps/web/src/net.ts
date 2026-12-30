/** WebSocket 客户端 + 遥测插值缓冲 + 共享状态 */
import type { Telemetry, SimEvent, MissionConfig, VehicleGeometry, AscentPlan, Vec3, Quat } from '@rocket-up/core';
import { qSlerp } from '@rocket-up/core';
import { Player, Recorder } from './replay';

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
/** 这么久收不到任何消息就重连 ms */
const SILENCE = 15e3;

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
  /** 芯一级分离后的星下点与高度、速度记录 */
  coreTrack: [number, number][] = [];
  coreHist: { t: number; alt: number; vel: number; prop: number }[] = [];
  impacts: { lat: number; lon: number; label: string }[] = [];
  private lastHistT = -1e9;
  private listeners = new Map<string, Set<Listener>>();
  lastError = '';
  /** 最近一次存档回复 */
  saved: { key?: string; state?: unknown; error?: string } | null = null;

  on(evt: string, fn: Listener) {
    if (!this.listeners.has(evt)) this.listeners.set(evt, new Set());
    this.listeners.get(evt)!.add(fn);
  }
  emit(evt: string) {
    this.listeners.get(evt)?.forEach((f) => f());
  }

  /** server：Node 后端经 WebSocket；local：浏览器内置引擎（Worker）。 */
  engine: 'server' | 'local' = 'server';
  /** 分享链接或本地存档带来的初始配置，连接建立后应用一次。 */
  pending: Record<string, unknown> | null = null;
  private worker: Worker | null = null;
  private everOpen = false;
  /** 断线后凭令牌接回原会话，era 与 seen 说明本机看到了哪次任务的哪个事件 */
  private token = '';
  private era = 0;
  private seen = 0;
  private heard = 0;
  private watch = 0;

  connect() {
    const q = new URLSearchParams(location.search).get('engine');
    const forced = q ?? (import.meta.env.VITE_ENGINE as string | undefined);
    if (forced === 'local') return this.startLocal();
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const url = (import.meta.env.VITE_WS_URL as string | undefined) ?? `${proto}://${location.host}${import.meta.env.BASE_URL}ws`;
    let ws: WebSocket;
    try {
      const u = new URL(url, location.href);
      if (this.token) {
        u.searchParams.set('resume', this.token);
        u.searchParams.set('era', String(this.era));
        u.searchParams.set('after', String(this.seen));
      }
      ws = new WebSocket(u);
    } catch {
      return this.startLocal();
    }
    this.ws = ws;
    ws.onopen = () => {
      this.everOpen = true;
      this.connected = true;
      this.heard = performance.now();
      this.emit('link');
    };
    // 遥测从不间断。久无消息说明连接已经失效，不等浏览器发现，直接重连。
    clearInterval(this.watch);
    this.watch = window.setInterval(() => {
      if (!this.connected || performance.now() - this.heard < SILENCE) return;
      ws.onclose = ws.onmessage = null;
      ws.close();
      this.connected = false;
      this.emit('link');
      this.connect();
    }, 3000);
    ws.onclose = () => {
      this.connected = false;
      // 首次就连不上后端（静态托管、仅打开 dist）时改用内置引擎；曾经连上则继续重连。
      if (!this.everOpen && forced !== 'server') return this.startLocal();
      this.emit('link');
      setTimeout(() => this.connect(), 1500);
    };
    ws.onmessage = (e) => {
      this.heard = performance.now();
      this.onMsg(JSON.parse(e.data));
    };
  }

  private startLocal() {
    if (this.worker) return;
    this.ws = null;
    clearInterval(this.watch);
    this.engine = 'local';
    const w = new Worker(new URL('./engine/sim.worker.ts', import.meta.url), { type: 'module' });
    this.worker = w;
    w.onmessage = (e) => this.onMsg(e.data);
    w.onerror = (e) => {
      this.lastError = '内置仿真引擎出错：' + (e.message || '未知错误');
      this.emit('error');
    };
    const config = this.pending;
    this.pending = null;
    w.postMessage({ type: 'start', config });
    this.connected = true;
    this.emit('link');
  }

  /** 本次飞行留下的遥测，供回放和任务报告使用 */
  record = new Recorder();
  /** 正在回放时为播放器，画面和仪表改读它的遥测 */
  replay: Player | null = null;
  private fresh = false;
  private held: { tm: Telemetry; events: SimEvent[]; running: boolean; warp: number; effWarp: number; orbit: Vec3[]; ground: number[][]; fresh: SimEvent[] } | null = null;

  startReplay(at?: number) {
    const frames = this.record.frames;
    if (this.replay || frames.length < 12 || !this.tm) return false;
    this.held = { tm: this.tm, events: [...this.events], running: this.running, warp: this.warp, effWarp: this.effWarp, orbit: this.orbitPath, ground: this.groundFuture, fresh: [] };
    this.control('pause');
    this.replay = new Player([...frames]);
    this.orbitPath = [];
    this.groundFuture = [];
    this.emit('paths');
    if (at !== undefined) this.replay.seek(at);
    this.syncReplay();
    this.emit('replay');
    return true;
  }
  /** 退出回放，仿真停在离开时的状态。resume 为 true 时按原先的运行状态继续。 */
  stopReplay(resume = true) {
    const h = this.held;
    if (!this.replay || !h) return;
    this.replay = null;
    this.held = null;
    this.frames = [];
    Object.assign(this, { tm: h.tm, events: h.events, warp: h.warp, effWarp: h.effWarp, orbitPath: h.orbit, groundFuture: h.ground });
    this.running = false;
    this.frames = [{ recv: performance.now(), tm: h.tm }];
    if (h.fresh.length) {
      this.newEvents = h.fresh;
      this.emit('events');
    }
    this.emit('tm');
    this.emit('paths');
    if (resume && h.running && this.tm!.phase !== 'FAILED') this.control('resume');
    this.emit('replay');
  }
  /** 完整的事件记录，回放期间不受播放进度影响 */
  recorded() {
    return this.held?.events ?? this.events;
  }
  /** 仿真的最新状态，回放期间不受播放进度影响 */
  latest() {
    return this.held?.tm ?? this.tm;
  }
  advanceReplay(dt: number) {
    if (!this.replay) return;
    this.replay.advance(dt);
    this.syncReplay();
  }
  private syncReplay() {
    const p = this.replay!;
    const { a, b, f } = p.sample();
    this.tm = f < 1 ? a : b;
    this.running = p.playing;
    this.warp = this.effWarp = p.rate;
    const all = this.held!.events;
    let n = all.length;
    while (n > 0 && all[n - 1].t > p.t) n--;
    if (this.events.length !== n) this.events = all.slice(0, n);
  }
  /** 回放期间的播放控制，指令不会送到仿真 */
  private steer(action: string, value = 0) {
    const p = this.replay!;
    if (action === 'pause') p.playing = false;
    else if (action === 'resume') {
      if (p.done) p.seek(p.start);
      p.playing = true;
    } else if (action === 'warp') p.rate = Math.min(100, Math.max(0.1, value));
    else if (action === 'step') p.seek(p.t + value);
    this.syncReplay();
    this.emit('clock');
  }

  /** 连接中断时返回 false，指令不会补发 */
  send(obj: unknown): boolean {
    if (this.worker) this.worker.postMessage(obj);
    else if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(obj));
    else return false;
    return true;
  }
  control(action: string, value?: number) {
    if (this.replay) {
      if (action !== 'reset') return this.steer(action, value);
      this.stopReplay(false);
    }
    this.send({ type: 'control', action, value });
  }
  command(command: unknown) {
    if (this.replay) {
      this.lastError = '回放中不能操作飞行器，请先退出回放。';
      this.emit('error');
      return;
    }
    if (!this.send({ type: 'command', command })) {
      this.lastError = '连接中断，指令没有发出，恢复后请重试。';
      this.emit('error');
    }
  }
  configure(config: unknown) {
    if(!this.connected || this.tm?.phase && this.tm.phase!=='PRELAUNCH')return;
    this.planning = true;
    this.emit('plan');
    this.send({ type: 'configure', config });
  }

  private resetLocal() {
    this.record.clear();
    if (this.replay) {
      this.replay = this.held = null;
      this.emit('replay');
    }
    this.frames = [];
    this.tm = null;
    this.events = [];
    this.hist = [];
    this.peakDynQ = 0;
    this.track = [];
    this.coreTrack = [];
    this.coreHist = [];
    this.impacts = [];
    this.orbitPath = [];
    this.groundFuture = [];
    this.lastHistT = -1e9;
  }

  private onMsg(m: any) {
    if (m.type === 'tm' && m.events?.length) this.seen = m.events[m.events.length - 1].id;
    if (this.held && (m.type === 'tm' || m.type === 'paths' || m.type === 'clock')) {
      this.absorb(m);
      return;
    }
    switch (m.type) {
      case 'token':
        this.fresh = !!this.token;
        this.token = m.token;
        break;
      case 'resumed':
        this.fresh = false;
        this.config = m.config;
        this.plan = m.plan;
        this.planning = m.planning;
        this.emit('plan');
        // 进入回放时的暂停可能随断线丢失
        if (this.held) this.send({ type: 'control', action: 'pause' });
        this.emit('resumed');
        break;
      case 'hello':
        // 带着旧令牌重连却得到新会话：原任务已不在服务端，趁本机状态还在时通知界面补救
        if (this.fresh && m.era === 1 && this.latest()) this.emit('lost');
        this.fresh = false;
        this.era = m.era;
        this.seen = 0;
        if (this.pending) {
          // 后端会话先以默认配置建立，再应用分享 / 存档的配置。
          const cfg = this.pending;
          this.pending = null;
          this.send({ type: 'configure', config: cfg });
        }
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
        this.era = m.era;
        this.seen = 0;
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
      case 'saved':
        this.saved = m;
        this.emit('saved');
        break;
      case 'clock':
        this.running = m.running;
        this.warp = m.warp;
        this.emit('clock');
        break;
      case 'csv': {
        const url = URL.createObjectURL(new Blob(['\ufeff' + m.text], { type: 'text/csv;charset=utf-8' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = `rocket-up-telemetry-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')}.csv`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        break;
      }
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
        if (m.events?.length) {
          this.log(this.events, m.events);
          this.newEvents = m.events;
          this.emit('events');
        }
        this.keep(tm, m.effWarp);
        this.emit('tm');
        break;
      }
    }
  }
  newEvents: SimEvent[] = [];

  /**
   * 回放期间收到的消息。暂停指令要经过一次网络往返才生效，高倍率时任务会先多飞一段，
   * 这一段接到回放末尾并照常计入记录，退出回放后画面才能接上。
   */
  private absorb(m: any) {
    const h = this.held!;
    if (m.type === 'paths') Object.assign(h, { orbit: m.orbit, ground: m.ground });
    if (m.type !== 'tm') return;
    const events: SimEvent[] = m.events ?? [];
    h.tm = m.tm;
    h.effWarp = m.effWarp;
    h.fresh.push(...events);
    this.log(h.events, events);
    this.keep(m.tm, m.effWarp);
    if (this.replay!.extend(m.tm) || events.length) this.emit('reel');
  }

  private log(list: SimEvent[], fresh: SimEvent[]) {
    for (const e of fresh) {
      list.push(e);
      const im = /(.+)落区：(-?[\d.]+)°, (-?[\d.]+)°/.exec(e.text);
      if (im) this.impacts.push({ label: im[1], lat: +im[2], lon: +im[3] });
      const bk = /^卫星再入解体：(-?[\d.]+)°, (-?[\d.]+)°/.exec(e.text);
      if (bk) this.impacts.push({ label: '卫星解体', lat: +bk[1], lon: +bk[2] });
    }
    if (list.length > 800) list.splice(0, list.length - 800);
  }

  /** 计入峰值、曲线与飞行记录 */
  private keep(tm: Telemetry, rate: number) {
    if (tm.rocket) this.peakDynQ = tm.t <= 0 ? 0 : Math.max(this.peakDynQ, tm.rocket.dynQ);
    this.sample(tm, rate);
    this.record.push(tm);
  }

  private sample(tm: Telemetry, rate: number) {
    if (tm.phase === 'PRELAUNCH' || tm.phase === 'COUNTDOWN') return;
    const R = tm.rocket, S = tm.sat;
    const step = tm.phase === 'ASCENT' ? 0.5 : Math.max(1, rate / 30);
    if (tm.t - this.lastHistT < step) return;
    this.lastHistT = tm.t;
    const C = tm.recovery;
    if (C?.active && (!C.landed || !this.coreHist.length || this.coreHist[this.coreHist.length - 1].vel > 0.5)) {
      this.coreTrack.push([C.lat, C.lon]);
      this.coreHist.push({ t: tm.t, alt: Math.max(0, C.alt - C.site.alt) / 1000, vel: C.speed, prop: C.prop / 1000 });
    }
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
    if (this.replay) return this.replay.sample();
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
/** 位置的三次 Hermite 插值（用两端速度）：高倍速下快照间隔长，线性插值会切割轨道弧线。 */
export const hermiteR = (ra: Vec3, va: Vec3, rb: Vec3, vb: Vec3, dt: number, f: number): Vec3 => {
  if (!(dt > 0)) return lerpV(ra, rb, f);
  const f2 = f * f, f3 = f2 * f;
  const h00 = 2 * f3 - 3 * f2 + 1, h10 = f3 - 2 * f2 + f, h01 = -2 * f3 + 3 * f2, h11 = f3 - f2;
  return [0, 1, 2].map((i) => h00 * ra[i] + h10 * dt * va[i] + h01 * rb[i] + h11 * dt * vb[i]) as Vec3;
};
export const slerpQ = (a: Quat, b: Quat, f: number): Quat => qSlerp(a, b, f);

export const store = new Store();
