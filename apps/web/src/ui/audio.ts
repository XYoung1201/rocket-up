/**
 * 声音：WebAudio 合成音效（倒计时、发动机轰鸣、分离、入轨）与按飞行阶段切换的背景音乐。
 * 背景音乐来自两处：部署目录 music/playlist.json（不随仓库分发），或用户临时选择的本地文件夹。
 */
import type { SimEvent, Telemetry } from '@rocket-up/core';
import { store } from '../net';

export type MusicPhase = 'pre' | 'flight' | 'orbit';
export const PHASE_NAMES: Record<MusicPhase, string> = { pre: '起飞前', flight: '飞行中', orbit: '入轨后' };
const FOLDER_ALIASES: Record<MusicPhase, string[]> = {
  pre: ['起飞前', 'prelaunch', 'pre', 'countdown'],
  flight: ['飞行中', 'ascent', 'flight', 'launch'],
  orbit: ['入轨后', 'orbit', 'inorbit', 'space'],
};
const AUDIO_EXT = /\.(ogg|oga|mp3|m4a|aac|wav|flac|opus|webm)$/i;
const PREF = 'rocket-up:audio';

interface Track {
  name: string;
  url: string;
}

interface Prefs {
  muted: boolean;
  sfx: boolean;
  music: boolean;
  sfxVol: number;
  musicVol: number;
}

export class SoundDeck {
  prefs: Prefs = { muted: false, sfx: true, music: true, sfxVol: 0.7, musicVol: 0.45 };
  lists: Record<MusicPhase, Track[]> = { pre: [], flight: [], orbit: [] };
  source = '';
  nowPlaying = '';
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private rumble: { src: AudioBufferSourceNode; gain: GainNode; filter: BiquadFilterNode } | null = null;
  private players: HTMLAudioElement[] = [new Audio(), new Audio()];
  private active = 0;
  private phase: MusicPhase | null = null;
  private index: Record<MusicPhase, number> = { pre: 0, flight: 0, orbit: 0 };
  private lastBeep = 99;
  private fadeTimer = 0;
  private listeners = new Set<() => void>();
  private localUrls: string[] = [];

  constructor() {
    try {
      Object.assign(this.prefs, JSON.parse(localStorage.getItem(PREF) ?? '{}'));
    } catch {
      /* 偏好损坏时使用默认值 */
    }
    for (const p of this.players) {
      p.preload = 'auto';
      p.addEventListener('ended', () => this.next());
    }
    // 浏览器要求用户操作后才能出声。
    const unlock = () => {
      this.ensure();
      void this.ctx?.resume();
      this.applyMusic();
    };
    addEventListener('pointerdown', unlock, { once: true });
    addEventListener('keydown', unlock, { once: true });
    store.on('events', () => this.events(store.newEvents));
    void this.loadPlaylist();
  }

  onChange(fn: () => void) {
    this.listeners.add(fn);
  }
  private changed() {
    localStorage.setItem(PREF, JSON.stringify(this.prefs));
    this.listeners.forEach((f) => f());
  }

  set<K extends keyof Prefs>(k: K, v: Prefs[K]) {
    this.prefs[k] = v;
    this.levels();
    this.applyMusic();
    this.changed();
  }
  toggleMute() {
    this.set('muted', !this.prefs.muted);
    return this.prefs.muted;
  }

  get trackCount() {
    return this.lists.pre.length + this.lists.flight.length + this.lists.orbit.length;
  }

  /** 部署者可在 music/ 下放置曲目并生成 playlist.json（见 README）。 */
  private async loadPlaylist() {
    try {
      const base = import.meta.env.BASE_URL + 'music/';
      const res = await fetch(base + 'playlist.json', { cache: 'no-cache' });
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) return;
      const data = (await res.json()) as Record<string, unknown>;
      let n = 0;
      for (const phase of Object.keys(FOLDER_ALIASES) as MusicPhase[]) {
        const key = Object.keys(data).find((k) => FOLDER_ALIASES[phase].includes(k.toLowerCase()) || FOLDER_ALIASES[phase].includes(k));
        const items = key && Array.isArray(data[key]) ? (data[key] as unknown[]) : [];
        this.lists[phase] = items
          .filter((x): x is string => typeof x === 'string' && AUDIO_EXT.test(x) && !x.includes('..') && !/^[a-z]+:/i.test(x))
          .map((x) => ({ name: trackName(x), url: base + x.split('/').map(encodeURIComponent).join('/') }));
        n += this.lists[phase].length;
      }
      if (n && !this.localUrls.length) {
        this.source = `站点曲库 · ${n} 首`;
        this.changed();
        this.applyMusic();
      }
    } catch {
      /* 没有曲库时静默 */
    }
  }

  /** 用户选择本地文件夹：按一级子文件夹名（起飞前 / 飞行中 / 入轨后）归类；没有子文件夹时三个阶段共用。 */
  useLocalFiles(files: FileList | File[]) {
    const list = Array.from(files).filter((f) => AUDIO_EXT.test(f.name));
    if (!list.length) return 0;
    this.localUrls.forEach((u) => URL.revokeObjectURL(u));
    this.localUrls = [];
    const lists: Record<MusicPhase, Track[]> = { pre: [], flight: [], orbit: [] };
    const loose: Track[] = [];
    for (const f of list.sort((a, b) => a.name.localeCompare(b.name, 'zh'))) {
      const url = URL.createObjectURL(f);
      this.localUrls.push(url);
      const parts = ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name).split('/');
      const folders = parts.slice(0, -1).map((x) => x.toLowerCase());
      const phase = (Object.keys(FOLDER_ALIASES) as MusicPhase[]).find((p) => folders.some((d) => FOLDER_ALIASES[p].includes(d)));
      (phase ? lists[phase] : loose).push({ name: trackName(f.name), url });
    }
    for (const p of Object.keys(lists) as MusicPhase[]) if (!lists[p].length) lists[p] = loose.length ? loose : [];
    this.lists = lists;
    this.index = { pre: 0, flight: 0, orbit: 0 };
    this.source = `本地文件夹 · ${list.length} 首`;
    this.phase = null;
    this.changed();
    this.applyMusic();
    return list.length;
  }

  next() {
    const p = this.phase;
    if (!p || !this.lists[p].length) return;
    this.index[p] = (this.index[p] + 1) % this.lists[p].length;
    this.play(p, true);
  }

  private ensure() {
    if (this.ctx) return;
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.connect(this.ctx.destination);
    this.sfxBus = this.ctx.createGain();
    this.sfxBus.connect(this.master);
    this.levels();
  }

  private levels() {
    if (this.master) this.master.gain.value = this.prefs.muted ? 0 : 1;
    if (this.sfxBus) this.sfxBus.gain.value = this.prefs.sfx ? this.prefs.sfxVol : 0;
    for (const p of this.players) p.muted = this.prefs.muted;
    this.players[this.active].volume = this.prefs.musicVol;
  }

  private phaseOf(tm: Telemetry): MusicPhase {
    if (tm.sat) return 'orbit';
    return tm.phase === 'PRELAUNCH' || tm.phase === 'COUNTDOWN' ? 'pre' : 'flight';
  }

  private applyMusic() {
    const tm = store.tm;
    if (!tm) return;
    const want = this.prefs.music && !this.prefs.muted ? this.phaseOf(tm) : null;
    if (!want || !this.lists[want].length) {
      this.phase = want;
      this.fadeOut(this.players[this.active]);
      this.nowPlaying = '';
      return;
    }
    if (want !== this.phase) this.play(want, false);
  }

  private play(phase: MusicPhase, skip: boolean) {
    this.phase = phase;
    const list = this.lists[phase];
    const track = list[this.index[phase] % list.length];
    const old = this.players[this.active];
    this.active = 1 - this.active;
    const cur = this.players[this.active];
    cur.src = track.url;
    cur.volume = 0;
    cur.muted = this.prefs.muted;
    void cur.play().catch(() => {
      /* 未获得播放许可时等待下一次用户操作 */
    });
    this.nowPlaying = track.name;
    this.fadeOut(old, skip ? 0.6 : 2.5);
    const target = this.prefs.musicVol;
    const t0 = performance.now();
    clearInterval(this.fadeTimer);
    this.fadeTimer = window.setInterval(() => {
      const f = Math.min(1, (performance.now() - t0) / ((skip ? 0.6 : 2.5) * 1000));
      cur.volume = target * f;
      if (f >= 1) clearInterval(this.fadeTimer);
    }, 50);
    this.listeners.forEach((fn) => fn());
  }

  private fadeOut(p: HTMLAudioElement, sec = 1.5) {
    if (p.paused) return;
    const v0 = p.volume;
    const t0 = performance.now();
    const id = window.setInterval(() => {
      const f = Math.min(1, (performance.now() - t0) / (sec * 1000));
      p.volume = v0 * (1 - f);
      if (f >= 1) {
        clearInterval(id);
        p.pause();
      }
    }, 50);
  }

  /** 每帧调用：阶段切换音乐、倒计时提示音、发动机轰鸣。 */
  update(tm: Telemetry, view = '') {
    if (this.phase !== (this.prefs.music && !this.prefs.muted ? this.phaseOf(tm) : null)) this.applyMusic();
    if (!this.ctx || this.ctx.state !== 'running') return;
    if (tm.phase === 'COUNTDOWN' && tm.t < 0) {
      const s = Math.ceil(-tm.t);
      if (s <= 10 && s < this.lastBeep && store.running) this.beep(s <= 3 ? 1320 : 880, 0.09);
      this.lastBeep = s;
    } else this.lastBeep = 99;
    const R = tm.rocket;
    // 发动机轰鸣：随推力增大、随环境大气压降低而衰减，暂停时静音。
    const loud = R && R.thrust > 0 && store.running && !tm.sat ? Math.min(1, R.thrust / 8e6) * (0.25 + 0.75 * Math.min(1, R.ambientP / 101325)) : 0;
    const C = tm.recovery;
    if (C?.active && store.running && (view === 'core' || view === 'landing')) {
      // 对准芯一级时改听它的发动机；着陆场机位按距离衰减并受空气密度影响。
      const air = Math.exp(-Math.max(0, C.alt) / 7800);
      const near = view === 'core' ? 1 : 1 / (1 + (C.distanceToSite / 2600) ** 2);
      this.engine(C.engineOn ? (0.22 + 0.34 * Math.min(1, (C.enginesOn * C.throttle) / 3)) * (0.2 + 0.8 * air) * near : 0);
      if (C.rcsOn && C.alt > 25e3 && view === 'core') this.hiss();
      if (view === 'landing' && this.coreSpeed > 340 && C.speed <= 340 && C.alt < 20e3) this.boom(C.distanceToSite / 340);
      this.coreSpeed = C.speed;
      return;
    }
    this.coreSpeed = 0;
    const ship = tm.capsule,
      moon = tm.lunar;
    if (ship && store.running && !ship.sinceLanding) {
      // 再入气动噪声随动压增大，开伞后只剩风声。
      const rho = Math.exp(-Math.max(0, ship.alt) / 7400);
      const q = 0.6 * rho * ship.speed ** 2;
      return this.engine(Math.min(0.55, 0.055 * Math.sqrt(q / 100)));
    }
    // 月面没有空气，只有经结构传来的低沉振动。
    if (moon && store.running && moon.throttle > 0) return this.engine(0.1 + 0.16 * moon.throttle);
    this.engine(loud);
  }

  private beds: { gain: GainNode; level: number }[] = [];
  /** 雨声与风声：同一段白噪声经不同滤波循环播放。 */
  climate(rain: number, wind: number) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    if (!this.beds.length) {
      if (rain < 0.02 && wind < 0.02) return;
      const buf = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      for (const [type, freq, q] of [
        ['bandpass', 2600, 0.4],
        ['bandpass', 260, 0.9],
      ] as [BiquadFilterType, number, number][]) {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        const filter = ctx.createBiquadFilter();
        filter.type = type;
        filter.frequency.value = freq;
        filter.Q.value = q;
        const gain = ctx.createGain();
        gain.gain.value = 0;
        src.connect(filter).connect(gain).connect(this.sfxBus!);
        src.start();
        this.beds.push({ gain, level: 0 });
      }
    }
    [rain * 0.1, wind * 0.3 * (0.75 + 0.25 * Math.sin(ctx.currentTime * 0.9))].forEach((v, i) => {
      const bed = this.beds[i];
      if (Math.abs(v - bed.level) < 0.002) return;
      bed.level = v;
      bed.gain.gain.setTargetAtTime(v, ctx.currentTime, 0.4);
    });
  }
  /** 雷声按距离延迟，越远越低沉、越绵长。 */
  thunder(distance: number, strength: number) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime + distance / 340;
    const far = Math.min(1, distance / 5000);
    if (far < 0.25) this.burst(t, 0.35, 'highpass', 900, 0.5 * strength);
    for (let i = 0; i < 4; i++) this.burst(t + i * (0.2 + 0.5 * Math.random()), 1.6 + 1.6 * far, 'lowpass', 260 - 150 * far - i * 15, (1.7 - far) * strength * 0.8 ** i);
  }

  /** 坠地爆炸：冲击声、低频轰鸣与零星残骸落地，按距离延迟并减弱。 */
  explosion(distance: number) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime + Math.min(8, distance / 340);
    const k = 1 / (1 + distance / 2500);
    this.burst(t, 0.4, 'highpass', 500, 0.7 * k);
    this.burst(t, 1.4, 'lowpass', 420, 2.2 * k);
    this.burst(t + 0.08, 4.5, 'lowpass', 110, 3 * k);
    for (let i = 0; i < 7; i++) this.burst(t + 1.6 + Math.random() * 3.4, 0.16, 'bandpass', 500 + 1500 * Math.random(), 0.3 * k);
  }

  /** 开伞：伞绳拉直的脆响、伞衣兜风的闷响与随后的抖动声。 */
  private canopy(main: boolean) {
    const t = this.ctx!.currentTime;
    const k = main ? 1 : 0.6;
    this.burst(t, 0.12, 'highpass', 1500, 0.35 * k);
    this.burst(t + 0.12, 0.55, 'lowpass', main ? 260 : 420, 1.5 * k);
    for (let i = 0; i < 9; i++) this.burst(t + 0.5 + i * 0.11 + Math.random() * 0.05, 0.13, 'bandpass', 380 + 240 * Math.random(), 0.4 * k * 0.82 ** i);
  }
  /** 气囊充气 */
  private air() {
    const t = this.ctx!.currentTime;
    this.burst(t, 1.5, 'highpass', 1900, 0.16);
    this.burst(t, 1.1, 'bandpass', 700, 0.18);
  }

  private coreSpeed = 0;
  private lastHiss = 0;
  /** 冷气姿控喷嘴：短促的高频气流声。 */
  private hiss() {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    if (t - this.lastHiss < 0.26) return;
    this.lastHiss = t;
    this.burst(t, 0.2, 'highpass', 2600, 0.05);
  }
  /** 音爆：前后激波各一声，按距离延迟传到着陆场。 */
  private boom(delay: number) {
    const t = this.ctx!.currentTime + Math.min(6, delay);
    this.burst(t, 0.5, 'lowpass', 210, 1.5);
    this.burst(t + 0.13, 0.7, 'lowpass', 170, 1.3);
  }
  private burst(t: number, dur: number, type: BiquadFilterType, freq: number, vol: number) {
    const ctx = this.ctx!;
    const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * dur), ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 2;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    const gain = ctx.createGain();
    gain.gain.value = vol;
    src.connect(filter).connect(gain).connect(this.sfxBus!);
    src.start(t);
  }

  private engine(level: number) {
    const ctx = this.ctx!;
    if (!this.rumble && level > 0.01) {
      const len = ctx.sampleRate * 2;
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      let b = 0;
      for (let i = 0; i < len; i++) {
        // 褐噪声：积分白噪声，低频厚重。
        b = (b + 0.02 * (Math.random() * 2 - 1)) / 1.02;
        d[i] = b * 3.5;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 420;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      src.connect(filter).connect(gain).connect(this.sfxBus!);
      src.start();
      this.rumble = { src, gain, filter };
    }
    if (!this.rumble) return;
    const now = ctx.currentTime;
    this.rumble.gain.gain.setTargetAtTime(level * 0.9, now, 0.25);
    this.rumble.filter.frequency.setTargetAtTime(180 + level * 520, now, 0.3);
    if (level <= 0.01 && this.rumble.gain.gain.value < 0.005) {
      this.rumble.src.stop();
      this.rumble = null;
    }
  }

  private beep(freq: number, dur: number, type: OscillatorType = 'sine', vol = 0.25) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.value = freq;
    const t = ctx.currentTime;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.sfxBus!);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  /** 分离、点火等瞬态：短促低频冲击。 */
  private thump(vol = 0.6) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    const t = ctx.currentTime;
    o.frequency.setValueAtTime(120, t);
    o.frequency.exponentialRampToValueAtTime(38, t + 0.35);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
    o.connect(g).connect(this.sfxBus!);
    o.start(t);
    o.stop(t + 0.5);
  }

  private chime(notes: number[], gap = 0.12) {
    notes.forEach((f, i) => setTimeout(() => this.ctx && this.beep(f, 0.5, 'triangle', 0.18), i * gap * 1000));
  }

  private events(list: SimEvent[]) {
    if (!this.ctx || this.ctx.state !== 'running' || !this.prefs.sfx) return;
    for (const e of list) {
      if (/^(bsep|fairing|sep\d*|sep)$/.test(e.key)) this.thump();
      else if (/^ign\d+$|^burn2$|^ign$|^rec-(bbign|entryign|landign|legs)$/.test(e.key)) this.thump(0.35);
      else if (e.key === 'orbit' && e.level === 'success') this.chime([660, 880, 1320]);
      else if (/^cap-(drogue|main)$/.test(e.key)) this.canopy(e.key === 'cap-main');
      else if (/^(cap-sep|cap-shield|ly-sep|ly-lift)$/.test(e.key)) this.thump(0.5);
      else if (/^ly-(loi|doi|pdi)$/.test(e.key)) this.thump(0.3);
      else if (e.key === 'cap-bags') this.air();
      else if (/^(cap-landed|ly-landed)$/.test(e.key)) {
        this.thump(0.7);
        this.chime([523, 659, 784, 1047]);
      } else if (e.key === 'ly-orbit' || e.key === 'ly-ascent-done') this.chime([660, 880, 1320]);
      else if (e.key === 'rec-land') this.chime([523, 659, 784, 1047]);
      else if (e.key === 'cut' && e.level === 'success') this.chime([880, 1320], 0.1);
      else if (e.level === 'fail') this.chime([440, 330, 220], 0.18);
    }
  }
}

function trackName(path: string) {
  return decodeURIComponent(path.split('/').pop() ?? path).replace(AUDIO_EXT, '');
}

export const deck = new SoundDeck();
