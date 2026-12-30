/**
 * 动作时序链：把规划得到的飞行动作排成一条随时间滑动的双层轨道，主箭在上、芯一级在下。
 * 点击已发生的动作切到对应机位，点击未来的动作快进到它发生前几秒。
 */
import type { SequenceStep, Telemetry } from '@rocket-up/core';
import { store } from '../net';
import { h, fmtMet } from './dom';
import { icon } from './icons';
import { speeds, speedLimit } from './status';
import { WarpDriver } from './warpDriver';

/** 快进后留给观看者的提前量 s */
const LEAD = 5;

export class SequenceBar {
  private root = document.getElementById('seqBar')!;
  private rail = h('div', { class: 'seq-rail' });
  private fill = h('i', { class: 'seq-fill' });
  private name = h('b');
  private left = h('time');
  private jump = h('button', { class: 'seq-jump', title: '快进到下一动作（J）', 'aria-label': '快进到下一动作' });
  private steps: SequenceStep[] = [];
  private nodes: HTMLButtonElement[] = [];
  private sig = '';
  private goal: number | null = null;
  private driver = new WarpDriver(store);
  private skipped: boolean | null = null;

  constructor(
    private view: (who: SequenceStep['who']) => void,
    private say: (text: string) => void,
  ) {
    this.jump.append(icon('skip'));
    this.jump.addEventListener('click', () => this.next());
    this.root.append(h('div', { class: 'seq-next' }, h('small', { text: '下一动作' }), this.name, this.left, this.jump), h('div', { class: 'seq-window' }, this.rail));
    store.on('reset', () => {
      this.goal = null;
      this.skipped = null;
      this.sig = '';
    });
  }

  get active() {
    return this.goal !== null;
  }

  /** 快进到下一个还没发生的动作；快进途中再按一次则取消。 */
  next() {
    if (this.goal !== null) return this.stop();
    const tm = store.tm;
    const step = tm && this.steps.find((s) => s.t > tm.t + LEAD + 1);
    if (step) this.seek(step);
  }

  private arrive: SequenceStep['who'] = 'rocket';
  private seek(step: SequenceStep) {
    const tm = store.tm;
    if (!tm || !store.connected || tm.phase === 'PRELAUNCH' || tm.phase === 'FAILED') return;
    if (step.t - tm.t <= LEAD + 1) return;
    this.goal = step.t - LEAD;
    this.arrive = step.who;
    this.driver.begin();
    this.say(`快进到「${step.label}」前 ${LEAD} 秒`);
  }

  private stop() {
    this.goal = null;
    this.driver.set(1);
  }

  private drive(tm: Telemetry) {
    if (this.goal === null) return;
    const left = this.goal - tm.t;
    if (left <= 0 || tm.phase === 'FAILED') {
      // 出发时芯一级可能还没分离，只能先看着陆场。到达后按当时的状态再选一次机位。
      if (left <= 0 && this.arrive === 'core') this.view('core');
      return this.stop();
    }
    // 使用者手动调了倍率就保留其选择。暂停时退出快进并恢复 1×，避免继续后仍是高倍率。
    const taken = this.driver.poll();
    if (taken === 'warp') {
      this.goal = null;
      return;
    }
    if (taken === 'pause') return this.stop();
    const limit = speedLimit(tm);
    this.driver.set([...speeds].reverse().find((v) => v <= limit && (v === 1 || v * (0.7 + this.driver.delay) <= left)) ?? 1);
  }

  private build() {
    this.nodes = this.steps.map((s, i) => {
      const b = h(
        'button',
        { class: 'seq-node ' + s.who, style: `left:${i * 84}px` },
        h('i'),
        h('span', { text: s.label }),
        h('time', { text: s.t < 0 ? 'T−' + Math.round(-s.t) : fmtMet(s.t).split('.')[0] }),
      );
      b.addEventListener('click', () => {
        const tm = store.tm;
        if (!tm) return;
        this.view(s.who);
        this.seek(s);
      });
      return b;
    });
    this.rail.replaceChildren(this.fill, ...this.nodes);
    this.rail.style.width = this.steps.length * 84 + 'px';
    this.root.classList.toggle('dual', this.steps.some((s) => s.who === 'core'));
  }

  update(tm: Telemetry) {
    if (store.replay) {
      this.root.hidden = true;
      return;
    }
    this.drive(tm);
    const steps = store.plan?.success ? (store.plan.sequence ?? []) : [];
    const sig = steps.map((s) => s.key + s.t.toFixed(1)).join('|');
    if (sig !== this.sig) {
      this.sig = sig;
      this.steps = steps;
      this.build();
    }
    const end = steps.at(-1)?.t ?? -Infinity;
    // 跳过发射直接入轨时，上升段的动作不会发生。
    if (this.skipped === null && tm.sat) this.skipped = store.events.some((e) => e.key === 'inject' || e.key === 'moon-orbit' || e.key === 'restore');
    const show = !this.skipped && steps.length > 0 && tm.phase !== 'PRELAUNCH' && tm.phase !== 'FAILED' && tm.t > -10 && tm.t < end + 12;
    if (this.root.hidden === show) this.root.hidden = !show;
    if (!show) return;
    let at = 0;
    while (at < steps.length && steps[at].t <= tm.t) at++;
    const a = steps[at - 1]?.t ?? steps[0].t - 8;
    const b = steps[at]?.t ?? a + 1;
    const pos = at - 1 + Math.min(1, Math.max(0, (tm.t - a) / Math.max(0.1, b - a)));
    // 轨道随进度滑动，当前位置停在可视区左侧三分之一处，首尾不留空白。
    const width = this.rail.parentElement!.clientWidth;
    const x = pos * 84 + 42;
    const shift = Math.max(Math.min(0, width - steps.length * 84), Math.min(0, width * 0.34 - x));
    this.rail.style.transform = `translateX(${shift.toFixed(1)}px)`;
    this.fill.style.width = Math.max(0, x).toFixed(1) + 'px';
    this.nodes.forEach((n, i) => {
      const s = i < at ? 'done' : i === at ? 'due' : '';
      if (n.dataset.s === s) return;
      n.dataset.s = s;
      n.title = steps[i].label + (i < at ? '，点击切到对应机位' : '，点击快进到此处');
    });
    const next = steps[at];
    const label = next?.label ?? '全部完成';
    if (this.name.textContent !== label) this.name.textContent = label;
    const d = next ? Math.max(0, next.t - tm.t) : 0;
    const left = !next ? '' : d < 60 ? d.toFixed(1) + ' s' : `${Math.floor(d / 60)}:${String(Math.floor(d % 60)).padStart(2, '0')}`;
    if (this.left.textContent !== left) this.left.textContent = left;
    this.root.dataset.who = next?.who ?? 'rocket';
    this.root.classList.toggle('seeking', this.goal !== null);
    this.jump.disabled = !this.goal && !steps.some((s) => s.t > tm.t + LEAD + 1);
  }
}
