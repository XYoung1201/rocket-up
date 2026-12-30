/**
 * 飞行回放：把收到的遥测留在本机，之后按任意倍率重放，也可以拖到任意时刻。
 * 回放只替换画面和仪表读取的遥测，仿真保持暂停，退出后从原处继续。
 */
import type { Telemetry } from '@rocket-up/core';

/** 留存帧数上限，超出后先抽稀平稳滑行段 */
export const MAX_FRAMES = 2600;
/** 相邻两帧隔得太久时不插值，直接切到后一帧 */
const cutGap = (tm: Telemetry) => (quiet(tm) ? 45 : 6);
/** 进度条上一段最多占的长度 s，长时间滑行因此被压缩 */
const REEL_CAP = 2;

/** 没有动力、大气或分离动作的在轨滑行 */
export const quiet = (tm: Telemetry) =>
  !!tm.sat && !tm.sat.burning && !tm.sat.reentry && tm.sat.deploy >= 1 && !tm.capsule && !(tm.recovery?.active && !tm.recovery.settled) && !(tm.lunar && !['ORBIT', 'APPROACH', 'LANDED'].includes(tm.lunar.phase));

export class Recorder {
  frames: Telemetry[] = [];

  push(tm: Telemetry) {
    if (tm.phase === 'PRELAUNCH' || (tm.phase === 'COUNTDOWN' && tm.t < -10)) return;
    const f = this.frames;
    const last = f.at(-1);
    if (last) {
      if (tm.t < last.t) f.length = 0;
      else if (tm.t - last.t < (tm.t < 30 ? 0.1 : quiet(tm) ? 1 : 0.2) && tm.phase === last.phase && !!tm.sat === !!last.sat) return;
    }
    f.push(tm);
    if (f.length > MAX_FRAMES) this.thin();
  }

  /** 平稳滑行段隔帧抽掉，仍超出时再抽较早的一半 */
  private thin() {
    const drop = (test: (tm: Telemetry, i: number) => boolean) => {
      let odd = false;
      this.frames = this.frames.filter((tm, i, all) => {
        if (i === 0 || i === all.length - 1 || !test(tm, i)) return true;
        odd = !odd;
        return !odd;
      });
    };
    drop((tm) => quiet(tm));
    if (this.frames.length > MAX_FRAMES * 0.85) {
      const half = this.frames.length / 2;
      drop((_, i) => i < half);
    }
  }

  clear() {
    this.frames = [];
  }
}

export class Player {
  playing = true;
  rate = 1;
  t: number;
  private i = 0;
  private reel: number[] = [0];

  constructor(readonly frames: Telemetry[]) {
    this.t = frames[0].t;
    for (let i = 1; i < frames.length; i++) this.reel.push(this.reel[i - 1] + Math.min(REEL_CAP, frames[i].t - frames[i - 1].t));
  }

  /** 接上开始回放后才收到的一帧 */
  extend(tm: Telemetry) {
    const gap = tm.t - this.end;
    if (gap <= 0) return false;
    this.frames.push(tm);
    this.reel.push(this.reel[this.reel.length - 1] + Math.min(REEL_CAP, gap));
    return true;
  }

  get start() {
    return this.frames[0].t;
  }
  get end() {
    return this.frames[this.frames.length - 1].t;
  }
  get done() {
    return this.t >= this.end;
  }

  private locate(t: number) {
    const f = this.frames;
    let lo = 0,
      hi = f.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (f[mid].t <= t) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  seek(t: number) {
    this.t = Math.min(this.end, Math.max(this.start, t));
    this.i = this.locate(this.t);
  }

  /** dt 为真实秒数 */
  advance(dt: number) {
    if (!this.playing) return;
    const from = this.frames[this.i];
    const next = this.frames[this.i + 1];
    let t = this.t + dt * this.rate;
    // 跳过没有连续记录的空档
    if (next && next.t - from.t > cutGap(from) && t > from.t) t = Math.max(t, next.t);
    this.seek(t);
    if (this.done) this.playing = false;
  }

  sample(): { a: Telemetry; b: Telemetry; f: number } {
    const a = this.frames[this.i],
      b = this.frames[this.i + 1];
    const gap = b ? b.t - a.t : 0;
    if (!b || gap <= 0 || this.t <= a.t || gap > cutGap(a)) return { a, b: a, f: 0 };
    if (this.t >= b.t) return { a: b, b, f: 0 };
    return { a, b, f: (this.t - a.t) / gap };
  }

  /** 任务时间与进度条位置 0…1 的换算 */
  place(t: number) {
    const i = this.locate(t);
    const a = this.frames[i],
      b = this.frames[i + 1];
    const total = this.reel[this.reel.length - 1] || 1;
    if (!b) return 1;
    const f = Math.min(1, Math.max(0, (t - a.t) / Math.max(1e-6, b.t - a.t)));
    return (this.reel[i] + (this.reel[i + 1] - this.reel[i]) * f) / total;
  }
  timeAt(p: number) {
    const u = Math.min(1, Math.max(0, p)) * this.reel[this.reel.length - 1];
    let lo = 0,
      hi = this.reel.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.reel[mid] <= u) lo = mid;
      else hi = mid;
    }
    const w = this.reel[hi] - this.reel[lo];
    return this.frames[lo].t + (w > 0 ? (u - this.reel[lo]) / w : 0) * (this.frames[hi].t - this.frames[lo].t);
  }
}
