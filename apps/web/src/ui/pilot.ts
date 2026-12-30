/** 手动驾驶：G 切换；上升段 W/S 俯仰、A/D 偏航、Z/X 油门、C 发动机；在轨 Q/E 增加滚转。 */
import type { Telemetry, Vec3 } from '@rocket-up/core';
import { store } from '../net';
import { h } from './dom';

const AXES: Record<string, [number, number]> = { w: [0, 1], s: [0, -1], d: [1, 1], a: [1, -1], e: [2, 1], q: [2, -1] };

export class Pilot {
  private held = new Set<string>();
  private bar = document.getElementById('pilotBar')!;
  private button = document.getElementById('btnPilot') as HTMLButtonElement;
  private sig = '';
  /** 切换后到遥测确认之前以本地意图为准，避免刚按 G 时的杆量被忽略。 */
  private intent: boolean | null = null;
  constructor(private notify: (msg: string) => void) {
    store.on('reset', () => {
      this.intent = null;
      this.held.clear();
    });
    this.button.addEventListener('click', () => this.toggle());
    addEventListener('keyup', (e) => {
      if (this.held.delete(e.key.toLowerCase())) this.sendInput();
    });
    addEventListener('blur', () => {
      if (this.held.size) {
        this.held.clear();
        this.sendInput();
      }
    });
  }
  get on() {
    return !store.replay && (this.intent ?? !!store.tm?.pilot?.on);
  }
  available(tm = store.tm) {
    if (store.replay) return false;
    return !!tm && (tm.phase === 'ASCENT' || tm.phase === 'COAST' || tm.phase === 'ORBIT') && (!!tm.sat || !!tm.rocket);
  }
  toggle() {
    if (!this.available()) return this.notify('起飞后才能切换手动驾驶');
    const on = !this.on;
    this.intent = on;
    this.held.clear();
    store.command({ cmd: 'pilot', on });
    this.notify(on ? '手动驾驶：自主导航已关闭' : '自主导航恢复接管');
  }
  /** 返回 true 表示按键已被手动驾驶处理。 */
  key(e: KeyboardEvent): boolean {
    const k = e.key.toLowerCase();
    if (k === 'g') {
      if (!e.repeat) this.toggle();
      return true;
    }
    if (!this.on) return false;
    if (AXES[k]) {
      if (!this.held.has(k)) {
        this.held.add(k);
        this.sendInput();
      }
      return true;
    }
    if (k === 'z' || k === 'x') {
      const thr = Math.round(Math.min(1, Math.max(0, (store.tm!.pilot.throttle ?? 1) + (k === 'x' ? 0.1 : -0.1))) * 10) / 10;
      store.command({ cmd: 'pilot', throttle: thr });
      return true;
    }
    if (k === 'c') {
      if (!e.repeat) store.command({ cmd: 'pilot', engine: true });
      return true;
    }
    return false;
  }
  private sendInput() {
    const v: Vec3 = [0, 0, 0];
    for (const k of this.held) v[AXES[k][0]] += AXES[k][1];
    store.command({ cmd: 'pilot', input: v });
  }
  update(tm: Telemetry) {
    if (this.intent !== null && !!tm.pilot?.on === this.intent) this.intent = null;
    const can = this.available(tm);
    this.button.hidden = !can;
    const on = !!tm.pilot?.on && can;
    this.button.classList.toggle('on', on);
    this.button.setAttribute('aria-pressed', String(on));
    this.bar.hidden = !on;
    if (!on) return;
    const sat = !!tm.sat;
    const R = tm.rocket;
    const engine = sat ? (tm.sat!.burning ? '点火中' : '关机') : R?.engineOn ? `开机 ${Math.round(R.throttle * 100)}%` : '关机';
    const sig = [sat, engine, Math.round(tm.pilot.throttle * 100), tm.pilot.input.join()].join('|');
    if (sig === this.sig) return;
    this.sig = sig;
    const keys = sat
      ? [['W/S', '俯仰'], ['A/D', '偏航'], ['Q/E', '滚转'], ['C', '主发动机']]
      : [['W/S', '俯仰'], ['A/D', '偏航'], ['Z/X', `油门 ${Math.round(tm.pilot.throttle * 100)}%`], ['C', '开关机']];
    this.bar.replaceChildren(
      h('b', { text: sat ? '手动姿态' : '手动驾驶' }),
      ...keys.map(([k, t]) => h('span', {}, h('kbd', { text: k }), t)),
      h('span', { class: 'state', text: '发动机 ' + engine }),
      h('span', {}, h('kbd', { text: 'G' }), '退出'),
    );
  }
}
