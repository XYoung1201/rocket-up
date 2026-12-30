/** 回放控制条：浮在画面底缘，可拖动、调速，刻度为本次飞行的关键动作。 */
import { store } from '../net';
import { h, fmtMet } from './dom';
import { icon } from './icons';
import { eventName } from './status';

const RATES = [0.25, 0.5, 1, 2, 5, 10, 20, 50] as const;

export class ReplayBar {
  private root = document.getElementById('replayBar')!;
  private play = h('button', { class: 'rp-btn' });
  private clock = h('time', { class: 'rp-clock' });
  private track = h('div', { class: 'rp-track', role: 'slider', tabindex: 0, 'aria-label': '回放进度' });
  private fill = h('i', { class: 'rp-fill' });
  private knob = h('i', { class: 'rp-knob' });
  private tip = h('span', { class: 'rp-tip' });
  private rate = h('select', { 'aria-label': '回放速度', title: '回放速度' }, ...RATES.map((v) => h('option', { value: v, text: v + '×' })));
  private marks: { t: number; p: number; name: string }[] = [];
  private playing: boolean | null = null;
  private grabbed = false;

  constructor() {
    const back = h('button', { class: 'rp-btn', title: '后退 10 秒（←）', 'aria-label': '后退 10 秒', text: '−10' });
    const exit = h('button', { class: 'rp-exit', title: '退出回放（R）' }, icon('close'), h('span', { text: '退出回放' }));
    this.track.append(h('b', { class: 'rp-line' }), this.fill, this.knob, this.tip);
    this.root.append(this.play, back, this.clock, this.track, this.rate, exit);
    this.play.addEventListener('click', () => store.control(store.running ? 'pause' : 'resume'));
    back.addEventListener('click', () => this.nudge(-10));
    exit.addEventListener('click', () => store.stopReplay());
    this.rate.addEventListener('change', () => {
      store.control('warp', +this.rate.value);
      this.rate.blur();
    });
    const at = (e: PointerEvent) => {
      const r = this.track.getBoundingClientRect();
      return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    };
    /** 指针靠近刻度时吸附，点击落在动作发生前一点 */
    const near = (p: number) => {
      const w = this.track.clientWidth || 1;
      const m = this.marks.reduce<(typeof this.marks)[number] | null>((best, x) => (Math.abs(x.p - p) * w < 7 && (!best || Math.abs(x.p - p) < Math.abs(best.p - p)) ? x : best), null);
      return m;
    };
    const hint = (p: number) => {
      const m = near(p);
      const r = store.replay;
      if (!r) return;
      this.tip.textContent = (m ? m.name + '  ' : '') + fmtMet(m ? m.t : r.timeAt(p)).split('.')[0].replace('-', '−');
      this.tip.style.left = `clamp(52px, ${p * 100}%, calc(100% - 52px))`;
    };
    const go = (p: number, snap: boolean) => {
      const m = snap ? near(p) : null;
      store.replay?.seek(m ? m.t - 1.5 : store.replay.timeAt(p));
      store.advanceReplay(0);
    };
    this.track.addEventListener('pointerdown', (e) => {
      this.track.setPointerCapture(e.pointerId);
      this.grabbed = true;
      go(at(e), true);
      hint(at(e));
    });
    this.track.addEventListener('pointermove', (e) => {
      hint(at(e));
      if (this.grabbed && Math.abs(e.movementX) + Math.abs(e.movementY) > 0) go(at(e), false);
    });
    for (const n of ['pointerup', 'pointercancel'] as const) this.track.addEventListener(n, () => (this.grabbed = false));
    this.track.addEventListener('keydown', (e) => {
      const d = { ArrowLeft: -5, ArrowRight: 5, PageDown: -30, PageUp: 30 }[e.key];
      if (d === undefined) return;
      e.preventDefault();
      e.stopPropagation();
      this.nudge(d);
    });
    store.on('replay', () => this.toggle());
    store.on('reel', () => this.mark());
    store.on('clock', () => store.replay && this.update());
  }

  nudge(d: number) {
    if (!store.replay) return;
    store.replay.seek(store.replay.t + d);
    store.advanceReplay(0);
  }

  private toggle() {
    const p = store.replay;
    this.root.hidden = !p;
    document.body.classList.toggle('replaying', !!p);
    this.playing = null;
    this.mark();
  }

  private mark() {
    const p = store.replay;
    this.track.querySelectorAll('.rp-mark').forEach((x) => x.remove());
    this.marks = [];
    if (!p) return;
    for (const e of store.recorded()) {
      const name = eventName(e);
      if (!name || e.t < p.start || e.t > p.end) continue;
      const q = p.place(e.t);
      this.marks.push({ t: e.t, p: q, name });
      this.track.insertBefore(h('i', { class: 'rp-mark' + (e.key.startsWith('rec') ? ' core' : ''), style: `left:${(q * 100).toFixed(2)}%` }), this.knob);
    }
    this.update();
  }

  update() {
    const p = store.replay;
    if (!p) return;
    const pos = (p.place(p.t) * 100).toFixed(2) + '%';
    this.fill.style.width = this.knob.style.left = pos;
    const met = fmtMet(p.t).replace('-', '−');
    if (this.clock.textContent !== met) {
      this.clock.textContent = met;
      this.track.setAttribute('aria-valuetext', met);
      this.track.setAttribute('aria-valuenow', p.t.toFixed(0));
    }
    if (this.playing !== p.playing) {
      this.playing = p.playing;
      this.play.replaceChildren(icon(p.playing ? 'pause' : 'play'));
      this.play.title = p.playing ? '暂停（空格）' : '播放（空格）';
      this.play.setAttribute('aria-label', p.playing ? '暂停' : '播放');
    }
    const v = String(p.rate);
    if (this.rate.value !== v && RATES.some((x) => String(x) === v)) this.rate.value = v;
  }
}
