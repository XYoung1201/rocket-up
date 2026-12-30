/** 自动导播：按飞行进程选择机位。用户手动切换机位或拖动画面后退出。 */
import type { Telemetry } from '@rocket-up/core';
import type { CamMode } from '../scene/camera';

export interface Shot {
  mode: CamMode;
  /** 关键画面立即切换，不受最短镜头时长限制 */
  cut?: boolean;
}

/** 各事件的任务时间，由导播在飞行中记录 */
export interface Marks {
  stage: number; // 当前级开始工作
  stageNo: number;
  fairing: number; // 抛整流罩
  boosters: number; // 助推器分离
  sat: number; // 星箭分离
  landed: number; // 芯一级落地
}

export const newMarks = (): Marks => ({ stage: 0, stageNo: 0, fairing: Infinity, boosters: Infinity, sat: Infinity, landed: Infinity });

export function mark(m: Marks, prev: Telemetry | null, tm: Telemetry) {
  const R = tm.rocket, P = prev?.rocket;
  if (R && R.stage !== m.stageNo) (m.stageNo = R.stage), (m.stage = tm.t);
  if (P?.fairing && R && !R.fairing) m.fairing = tm.t;
  if (P?.boosters && R && !R.boosters) m.boosters = tm.t;
  if (tm.sat && m.sat === Infinity) m.sat = tm.t;
  if (tm.recovery?.landed && m.landed === Infinity) m.landed = tm.t;
}

/** held 为当前镜头已持续的真实秒数，用于巡航段轮换 */
export function pickShot(tm: Telemetry, m: Marks, mode: CamMode, held: number): Shot | null {
  const { t } = tm;
  if (tm.phase === 'FAILED') return null;
  if (tm.phase === 'PRELAUNCH') return { mode: 'pad' };
  // 点火特写，起飞瞬间回到全景
  if (t < 11.5 && !tm.sat) return { mode: t > -7 && t < 0.4 ? 'engine' : 'pad', cut: true };

  const C = tm.recovery;
  if (C?.active && !C.failed) {
    if (C.landed ? t - m.landed < 9 : C.phase === 'LANDING' || C.phase === 'ENTRY') return { mode: C.alt - C.site.alt < 900 ? 'landing' : 'core', cut: true };
    if (C.phase === 'BOOSTBACK' && C.engineOn && t - m.stage > 16 && t - m.stage < 40) return { mode: 'core' };
  }

  if (tm.sat) {
    if (tm.capsule || (tm.lunar && tm.lunar.phase !== 'ORBIT' && tm.lunar.phase !== 'APPROACH')) return { mode: 'sat', cut: true };
    const S = tm.sat;
    const busy = S.burning || S.reentry || S.deploy < 1 || t - m.sat < 40;
    if (busy) return { mode: 'sat', cut: true };
    return { mode: mode === 'sat' ? (held > 45 ? 'orbit' : 'sat') : mode === 'orbit' ? (held > 18 ? 'sat' : 'orbit') : 'sat' };
  }

  const R = tm.rocket;
  if (!R) return null;
  const near = (at: number, before: number, after: number) => t >= at - before && t < at + after;
  // 助推器、级间与整流罩分离由跟随机位自动构图
  if (near(m.boosters, 0, 8) || near(m.fairing, 0, 9) || (R.fairing && R.alt > 84e3) || (m.stageNo > 0 && near(m.stage, 0, 5))) return { mode: 'chase', cut: true };
  if (m.stageNo > 0 && near(m.stage, 0, 15) && R.engineOn) return { mode: 'engine' };
  if (!R.engineOn) return { mode: mode === 'orbit' ? (held > 14 ? 'chase' : 'orbit') : held > 22 ? 'orbit' : 'chase' };
  const s = (t - m.stage) % 80;
  // 低空远景会被云层挡住
  const wide = R.alt > 25e3;
  return { mode: s < 50 || (m.stageNo === 0 && t < 30) ? 'chase' : s < 66 && wide ? 'wide' : s < 66 ? 'chase' : 'engine' };
}

const MIN_HOLD = 5;

export class Director {
  on: boolean;
  private marks = newMarks();
  private prev: Telemetry | null = null;
  private held = 0;
  onChange = () => {};

  constructor(
    private view: { mode: CamMode; dragged: boolean; can(mode: CamMode): boolean; cut(mode: CamMode): void },
    private store = globalThis.localStorage as Storage | undefined,
  ) {
    let off = false;
    try {
      off = this.store?.getItem('rocket-up-director') === 'off';
    } catch {}
    this.on = !off;
  }

  /** 新任务开始时恢复用户上次的选择 */
  restore() {
    this.reset();
    try {
      this.set(this.store?.getItem('rocket-up-director') !== 'off');
    } catch {
      this.set(true);
    }
  }

  /** remember 为用户主动开关，下次打开沿用 */
  set(on: boolean, remember = false) {
    if (remember)
      try {
        this.store?.setItem('rocket-up-director', on ? 'on' : 'off');
      } catch {}
    if (this.on === on) return;
    this.on = on;
    this.held = MIN_HOLD;
    this.onChange();
  }

  reset() {
    this.marks = newMarks();
    this.prev = null;
    this.held = 0;
  }

  update(tm: Telemetry, dt: number) {
    if (this.prev && tm.t < this.prev.t - 1) this.reset();
    mark(this.marks, this.prev, tm);
    this.prev = tm;
    this.held += dt;
    if (!this.on) return;
    // 上一个镜头之后用户调整过视角，交还控制权
    if (this.view.dragged) return this.set(false);
    const shot = pickShot(tm, this.marks, this.view.mode, this.held);
    if (!shot || shot.mode === this.view.mode || !this.view.can(shot.mode)) return;
    if (!shot.cut && this.held < MIN_HOLD) return;
    this.held = 0;
    this.view.cut(shot.mode);
  }
}
