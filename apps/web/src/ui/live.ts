/**
 * 直播画面：收起控制台后，在画面底部叠加速度、高度、任务时钟和发动机状态，
 * 关键动作发生时弹出字幕。
 */
import type { SimEvent, Telemetry } from '@rocket-up/core';
import { store } from '../net';
import { engineLayout } from '../scene/kinematics';
import { h, fmtMet } from './dom';
import { eventName, phaseName, readings, recoveryPhase } from './status';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag: string, attrs: Record<string, string | number>, ...kids: Element[]) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...kids);
  return el;
};
const set = (el: Element, v: string) => {
  if (el.textContent !== v) el.textContent = v;
};

/** 只进列表、不出字幕的次要动作 */
const MINOR = new Set(['pitch', 'gt', 'clg', 'term', 'lis', 'detumbled', 'ly-coast', 'ly-legs']);

const SWEEP = 0.72;
const LEN = 2 * Math.PI * 44;
class Gauge {
  private arc = svg('circle', { cx: 50, cy: 50, r: 44, class: 'lv-arc', 'stroke-dasharray': `0 ${LEN}` });
  private name = h('small');
  private value = h('b');
  private unit = h('span');
  el = h(
    'div',
    { class: 'lv-gauge' },
    svg('svg', { viewBox: '0 0 100 100' }, svg('circle', { cx: 50, cy: 50, r: 44, class: 'lv-ring', 'stroke-dasharray': `${LEN * SWEEP} ${LEN}` }), this.arc) as unknown as Node,
    h('div', {}, this.name, this.value, this.unit),
  );
  set([name, value, unit]: [string, string, string], part: number) {
    set(this.name, name);
    set(this.value, value);
    set(this.unit, unit);
    this.arc.setAttribute('stroke-dasharray', `${(LEN * SWEEP * Math.min(1, Math.max(0, part))).toFixed(1)} ${LEN}`);
  }
}

/** 仪表弧长用的满量程，高度按平方根刻度，低空变化更明显 */
export function dials(tm: Telemetry, core: boolean): [number, number] {
  const root = (v: number, max: number) => Math.sqrt(Math.max(0, v) / Math.max(1, max));
  if (core && tm.recovery?.active) return [root(tm.recovery.alt, 150e3), tm.recovery.speed / 2600];
  if (tm.capsule) return [root(tm.capsule.alt, 200e3), tm.capsule.speed / 7900];
  if (tm.lunar) return [root(tm.lunar.alt, Math.max(tm.lunar.ha, 1e5)), Math.abs(tm.lunar.vVert) / 120];
  if (tm.sat) return [root(tm.sat.alt, tm.sat.el.ha > tm.sat.alt ? tm.sat.el.ha : tm.sat.alt), tm.sat.speed / 11200];
  const R = tm.rocket;
  if (!R) return [0, 0];
  return [root(R.alt, Math.max(2e5, (store.plan?.profile.at(-1)?.alt ?? 0) * 1.05)), R.vRel / 8000];
}

export class LiveView {
  private root = document.getElementById('live')!;
  private caption = document.getElementById('caption')!;
  private mission = h('span');
  private badge = h('span', { class: 'lv-badge' });
  private left = new Gauge();
  private right = new Gauge();
  private clock = h('time');
  private phase = h('b', { class: 'lv-phase' });
  private next = h('span', { class: 'lv-next' });
  private cluster = svg('svg', { viewBox: '-50 -50 100 100', class: 'lv-engines' });
  private cells: SVGElement[] = [];
  private clusterKey = '';
  private extra = [h('div'), h('div')];
  private tank = h('i');
  private tankRow = h('div', { class: 'lv-tank' }, h('small', { text: '推进剂' }), h('b', {}, this.tank));
  private lastEvent = -1;
  private hide = 0;

  constructor() {
    this.root.append(
      h('header', {}, h('strong', {}, 'ROCKET ', h('em', { text: 'UP' })), this.mission, this.badge),
      h(
        'footer',
        {},
        h('div', { class: 'lv-pair' }, this.left.el, this.right.el),
        h('div', { class: 'lv-mid' }, this.phase, this.clock, this.next),
        h('div', { class: 'lv-pair lv-prop' }, h('div', { class: 'lv-stage' }, this.tankRow, ...this.extra), this.cluster as unknown as Node),
      ),
    );
    store.on('reset', () => {
      this.lastEvent = -1;
      this.caption.hidden = true;
    });
    store.on('replay', () => {
      this.lastEvent = store.events.at(-1)?.id ?? -1;
      this.caption.hidden = true;
    });
  }

  private engines(n: number, boosters: number, lit: (i: number) => boolean, side: boolean, solid: boolean) {
    const key = n + '/' + boosters;
    if (key !== this.clusterKey) {
      this.clusterKey = key;
      const r = boosters ? 26 : 44;
      const { centers, exit } = engineLayout(n, r, false, solid);
      const dots = centers.map(([x, y]) => svg('circle', { cx: x, cy: y, r: Math.min(n === 1 ? r * 0.6 : exit, 20) }));
      const around = Array.from({ length: boosters }, (_, i) => {
        const a = (i / boosters) * Math.PI * 2 + (boosters === 4 ? Math.PI / 4 : 0);
        return svg('circle', { cx: 39 * Math.cos(a), cy: 39 * Math.sin(a), r: 9, class: 'side' });
      });
      this.cells = [...dots, ...around];
      this.cluster.replaceChildren(svg('circle', { r, class: 'skirt' }), ...this.cells);
    }
    this.cells.forEach((c, i) => c.classList.toggle('lit', i < n ? lit(i) : side));
  }

  private show(e: SimEvent, name: string, tm: Telemetry) {
    const core = e.key.startsWith('rec') && tm.recovery?.active ? tm.recovery : null;
    const alt = core?.alt ?? tm.lunar?.alt ?? tm.capsule?.alt ?? tm.sat?.alt ?? tm.rocket?.alt ?? 0;
    const v = core?.speed ?? tm.capsule?.speed ?? (tm.lunar ? Math.hypot(tm.lunar.vVert, tm.lunar.vHoriz) : null) ?? tm.sat?.speed ?? tm.rocket?.vRel ?? 0;
    const facts = [fmtMet(e.t).split('.')[0], alt < 1000 ? `高度 ${Math.max(0, alt).toFixed(0)} m` : `高度 ${(alt / 1000).toFixed(alt < 1e5 ? 1 : 0)} km`, v < 1000 ? `${v.toFixed(0)} m/s` : `${(v / 1000).toFixed(2)} km/s`];
    this.caption.replaceChildren(h('b', { text: name }), h('span', { text: facts.join('　') }));
    this.caption.classList.toggle('core', !!core);
    this.caption.hidden = false;
    // 重新触发入场动画
    this.caption.style.animation = 'none';
    void this.caption.offsetWidth;
    this.caption.style.animation = '';
    this.hide = performance.now() + 4400;
  }

  update(tm: Telemetry, core: boolean) {
    const last = store.events.at(-1);
    const id = last?.id ?? -1;
    if (id !== this.lastEvent) {
      if (id > this.lastEvent) {
        // 高倍速下动作接连发生，只显示最近一个仍在当下的
        const fresh = store.events.filter((e) => e.id > this.lastEvent && tm.t - e.t < 1.5 + store.warp * 0.4 && !MINOR.has(e.key) && eventName(e)).at(-1);
        if (fresh && store.warp <= 20) this.show(fresh, eventName(fresh), tm);
      } else this.caption.hidden = true;
      this.lastEvent = id;
    }
    if (!this.caption.hidden && performance.now() > this.hide) this.caption.hidden = true;
    if (!document.body.classList.contains('live')) return;

    const cfg = store.config!;
    const solid = !!store.geometry?.stages[0].solid;
    const onCore = core && !!tm.recovery?.active;
    set(this.mission, [cfg.launcher.name.split(' ')[0], store.site?.name, cfg.target.name].filter(Boolean).join(' · '));
    this.badge.hidden = !store.replay && store.running;
    set(this.badge, store.replay ? `回放 ${store.warp}×` : '已暂停');
    const r = readings(tm, store.site!.alt, core);
    const [p, q] = dials(tm, core);
    this.left.set(r[1], q);
    this.right.set(r[0], p);
    set(this.clock, fmtMet(tm.t).replace('-', '−').replace(/\.\d$/, ''));
    set(this.phase, onCore ? '芯一级 · ' + recoveryPhase(tm.recovery!) : phaseName(tm, solid));
    const step = !tm.sat && store.plan?.success ? store.plan.sequence?.find((s) => s.t > tm.t && (s.who === 'core') === onCore) : undefined;
    set(this.next, step ? `${step.label}　${Math.ceil(step.t - tm.t)} s` : '');

    const g = store.geometry!;
    const R = tm.rocket;
    const powered = onCore || (!tm.sat && !!R);
    this.cluster.classList.toggle('off', !powered);
    if (powered) {
      const at = onCore ? 0 : Math.min(R!.stage, g.stages.length - 1);
      const n = g.stages[at].engines;
      const on = onCore ? (tm.recovery!.engineOn ? tm.recovery!.enginesOn : 0) : R!.engineOn ? n : 0;
      // 回收时少台点火，从中心向外点亮
      this.engines(n, !onCore && R!.boosters ? (g.boosters?.count ?? 0) : 0, (i) => (on >= n ? true : on > 0 && n - 1 - i < on), !!R?.boostersBurning, g.stages[at].solid);
      const left = onCore ? tm.recovery!.prop / Math.max(1, tm.recovery!.prop0) : R!.prop[at] / Math.max(1, R!.propCap[at]);
      this.tank.style.width = (Math.min(1, Math.max(0, left)) * 100).toFixed(1) + '%';
    }
    this.tankRow.hidden = !powered;
    r.slice(2, 4).forEach(([k, v, u], i) => {
      const text = `${k} ${v} ${u}`;
      if (this.extra[i].dataset.v === text) return;
      this.extra[i].dataset.v = text;
      this.extra[i].replaceChildren(h('small', { text: k }), h('b', { text: v }), h('span', { text: u }));
    });
  }
}
