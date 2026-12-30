import { shipKind } from './ship';
import type { Telemetry } from '@rocket-up/core';
import { store } from '../net';
import { h, fmtMet } from './dom';
import { icon, type SymbolName } from './icons';
import { elevation } from './vehicle';
import { countdownSteps, flightSteps, readings, milestoneTime, phaseName, recoveryPhase, speeds, speedLimit, type Milestone } from './status';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const text = (el: Element, v: string) => {
  if (el.textContent !== v) el.textContent = v;
};
const action = (button: HTMLButtonElement, name: string, glyph: SymbolName, title: string, hotkey?: string) => {
  if (button.dataset.action === name) return;
  button.dataset.action = name;
  button.title = title;
  button.setAttribute('aria-label', name);
  button.replaceChildren(icon(glyph), h('span', { text: name }));
  if (hotkey) button.append(h('kbd', { text: hotkey }));
};

export class Overview {
  private warp = $<HTMLSelectElement>('warp');
  private launch = $<HTMLButtonElement>('quickLaunch');
  private play = $<HTMLButtonElement>('btnPlay');
  private reset = $<HTMLButtonElement>('reset');
  private timeline = $('sequenceList');
  private viewSig = '';
  private rowSig = '';
  private limit = 0;
  private alert = '';
  private calm = false;
  /** 当前机位是否对准芯一级，由主程序提供 */
  onCore = () => false;
  flights = () => 0;
  private serial = 0;
  private skip = $<HTMLButtonElement>('skip');
  private readings = Array.from({ length: 4 }, () => {
    const key = h('dt'),
      value = h('b'),
      unit = h('small');
    $('metrics').append(h('div', {}, key, h('dd', {}, value, unit)));
    return { key, value, unit };
  });

  constructor() {
    this.warp.addEventListener('change', () => {
      this.setWarp(+this.warp.value);
      this.warp.blur();
    });
    this.play.addEventListener('click', () => this.togglePlay());
    this.skip.addEventListener('click', () => store.control('terminal'));
    this.skip.title = '跳至 T−10 秒';
    this.skip.setAttribute('aria-label', this.skip.title);
    this.launch.addEventListener('click', () => {
      if (store.tm?.phase === 'COUNTDOWN') store.command({ cmd: 'scrub' });
      else this.begin();
    });
    const dialog = $<HTMLDialogElement>('confirmReset');
    this.reset.addEventListener('click', () => {
      dialog.returnValue = '';
      dialog.showModal();
    });
    dialog.addEventListener('close', () => {
      if (dialog.returnValue === 'reset') {
        this.reset.disabled = true;
        store.control('reset');
      }
    });
    store.on('reset', () => {
      this.alert = '';
      this.rowSig = '';
      this.viewSig = '';
      this.serial++;
    });
    store.on('config', () => {
      if (store.geometry) $('blueprint').replaceChildren(elevation(store.geometry));
      this.viewSig = '';
    });
    store.on('error', () => this.notify(store.lastError));
    store.on('events', () => {
      const warn = store.newEvents
        .filter((e) => e.level === 'fail' || (e.level === 'warn' && !['inc', 'scrub'].includes(e.key)))
        .at(-1);
      if (warn) this.notify(warn.text);
    });
    store.on('clock', () => {
      if (store.tm) this.update(store.tm);
    });
    store.on('plan', () => {
      if (store.tm) this.update(store.tm);
    });
    store.on('link', () => {
      if (store.tm) this.update(store.tm);
    });
  }

  /** calm 为 true 时以普通提示色显示（操作反馈），否则按告警显示。 */
  notify(msg: string, calm = false) {
    this.alert = msg;
    this.calm = calm;
    if (store.tm) this.update(store.tm);
    const id = ++this.serial;
    window.setTimeout(() => {
      if (id === this.serial) this.alert = '';
    }, 5600);
  }

  begin() {
    if (!store.connected || store.tm?.phase !== 'PRELAUNCH' || store.planning || !store.plan?.success) return;
    this.launch.disabled = true;
    store.control('launch');
  }
  togglePlay() {
    if (!store.connected || !store.tm || (!store.replay && ['PRELAUNCH', 'FAILED'].includes(store.tm.phase))) return;
    store.control(store.running ? 'pause' : 'resume');
  }
  /** 单步推进 1 秒并保持暂停。 */
  stepOnce() {
    if (!store.connected || !store.tm || ['PRELAUNCH', 'FAILED'].includes(store.tm.phase)) return;
    store.control('step', 1);
  }
  step(dir: number) {
    const at = speeds.findIndex((v) => v >= +(this.warp.value || 1));
    this.setWarp(speeds[Math.min(speeds.length - 1, Math.max(0, at + dir))]);
  }
  private setWarp(target: number) {
    const value = Math.min(this.limit, target);
    this.warp.value = String(value);
    text($('warpLabel'), value + '×');
    store.control('warp', value);
  }
  private timing(tm: Telemetry) {
    const max = speedLimit(tm);
    if (max !== this.limit) {
      this.limit = max;
      this.warp.replaceChildren(...speeds.filter((v) => v <= max).map((v) => h('option', { value: v, text: v + '×' })));
    }
    const value = Math.min(store.warp, max);
    if (this.warp.value !== String(value)) this.warp.value = String(value);
    text($('warpLabel'), value + '×');
    const eff = store.effWarp;
    const capped = store.running && tm.phase !== 'PRELAUNCH' && Math.abs(eff - value) > 0.12 * value;
    text($('effWarp'), capped ? '实际 ' + Number(eff.toFixed(2)) + '×' : '');
    this.warp.disabled = !store.connected;
    text($('utc'), new Date(tm.utcMs).toISOString().replace('T', ' ').slice(0, 19));
  }
  private showSummary(tm: Telemetry) {
    const config = store.config!;
    const s = tm.sat;
    const sig = [config.launcher.id, config.satellite.name, config.target.name, config.siteId, !!s, tm.phase].join('|');
    if (this.viewSig === sig) return;
    this.viewSig = sig;
    const name = config.launcher.name.split(' ')[0];
    const satName = config.satellite.name.split(' ')[0];
    const target = config.target;
    const orbit = target.name.startsWith('自定义') ? target.perigeeAlt + ' × ' + target.apogeeAlt + ' km' : target.name;
    text($('summaryTitle'), s ? '在轨任务' : '任务概览');
    text($('editLabel'), tm.phase === 'PRELAUNCH' ? '设置' : '详情');
    const edit = document.querySelector<HTMLButtonElement>('[data-panel=mission]')!;
    edit.querySelector('i')!.replaceChildren(icon(tm.phase === 'PRELAUNCH' ? 'edit' : 'next'));
    text($('craft'), name);
    const fields = [
      ['发射场', store.site!.name],
      ['有效载荷', satName],
      ['目标轨道', orbit],
      ['轨道倾角', Number(target.inc.toFixed(2)) + '°'],
    ];
    $('specs').replaceChildren(
      ...fields.map(([label, value]) => h('div', {}, h('dt', { text: label }), h('dd', { text: value, title: value }))),
    );
  }

  private showSteps(tm: Telemetry, solid: boolean) {
    const early = tm.t < 6.96 && !tm.sat && tm.phase !== 'FAILED';
    const core = this.onCore() && !!tm.recovery?.active;
    const steps = early
      ? countdownSteps(store.config!.countdown, solid, tm.phase !== 'PRELAUNCH', tm.t)
      : flightSteps(store.events, !!tm.sat, core);
    this.skip.hidden = !(tm.phase === 'COUNTDOWN' && tm.t < -10.35);
    const kind = shipKind();
    const guided = !!tm.capsule || (!!tm.lunar && tm.lunar.phase !== 'ORBIT' && tm.lunar.phase !== 'APPROACH');
    $('satControls').hidden = !tm.sat || core;
    document.querySelectorAll<HTMLElement>('#satControls [data-panel]').forEach((b) => (b.hidden = b.dataset.panel === 'ship' ? !kind : guided || (!!tm.lunar && b.dataset.panel !== 'attitude')));
    $('libraryBtn').hidden = tm.phase !== 'PRELAUNCH';
    const row = $('archiveRow');
    row.hidden = !(tm.sat ? !core : tm.phase === 'PRELAUNCH' && this.flights() > 0);
    text($('shipLabel'), kind === 'lanyue' ? '着陆与起飞' : '返回地球');
    text($('sequenceTitle'), early ? '发射程序' : core ? '芯一级回收' : tm.sat ? (kind ? '飞船控制' : '卫星控制') : '飞行进程');
    const sig = steps.map((s) => s.label + String(s.time) + s.current + s.completed).join('|') + tm.phase;
    if (sig === this.rowSig) return;
    this.rowSig = sig;
    const item = (step: Milestone) => {
      const marker = h('i');
      if (step.completed) marker.append(icon('check'));
      const row = h(
        'li',
        { class: step.completed ? 'done' : step.current ? 'current' : '' },
        marker,
        h('span', { text: step.label }),
        h('time', { text: milestoneTime(step.time) }),
      );
      if (step.current) row.setAttribute('aria-current', 'step');
      return row;
    };
    this.timeline.replaceChildren(...steps.map(item));
  }

  update(tm: Telemetry) {
    if (!store.config || !store.site) return;
    const ready = tm.phase === 'PRELAUNCH';
    const count = tm.phase === 'COUNTDOWN';
    const broken = tm.phase === 'FAILED';
    const solid = !!store.geometry?.stages[0].solid;
    const waiting = store.planning || !store.plan;
    const possible = !!store.plan?.success;
    this.timing(tm);
    this.showSummary(tm);
    this.showSteps(tm, solid);
    const stopped = !store.running && !ready && (!broken || !!store.replay);
    const invalid = ready && !waiting && !possible;
    const issue = !store.connected || invalid || broken || tm.result.status === 'partial';
    const name = !store.connected
      ? '正在重连'
      : ready && waiting
        ? '计算弹道中'
        : invalid
          ? '需调整任务'
          : store.replay
            ? '回放 · ' + phaseName(tm, solid)
          : stopped
            ? '已暂停'
            : this.onCore() && tm.recovery?.active
              ? '芯一级 · ' + recoveryPhase(tm.recovery)
              : phaseName(tm, solid);
    text($('phase'), name);
    $('state').dataset.level = issue ? 'bad' : (ready && waiting) || stopped ? 'idle' : ready ? 'ready' : 'active';
    const notice = $('notice');
    const info = !store.connected
      ? '连接中断，正在尝试恢复。'
      : this.alert || (invalid ? store.plan!.message : broken || tm.result.status === 'partial' ? tm.result.text : '');
    notice.hidden = !info;
    notice.classList.toggle('calm', !!this.alert && info === this.alert && this.calm);
    text(notice, info);
    this.launch.hidden = (!ready && !count) || !!store.replay;
    this.launch.disabled = !store.connected || (ready && (!possible || waiting));
    this.launch.classList.toggle('go', ready);
    this.launch.classList.toggle('cancel', count);
    if (ready) action(this.launch, '开始倒计时', 'launch', '开始倒计时（L）', 'L');
    if (count) action(this.launch, '中止倒计时', 'stop', '中止倒计时并回到发射准备');
    this.play.hidden = ready || (broken && !store.replay);
    this.play.disabled = !store.connected;
    action(this.play, stopped ? '继续' : '暂停', stopped ? 'play' : 'pause', stopped ? '继续仿真（空格）' : '暂停仿真（空格）');
    $('btnStep').hidden = !stopped;
    this.reset.hidden = ready || count;
    this.reset.disabled = !store.connected;
    $('actions').classList.toggle('counting', count && !store.replay);
    $('actions').classList.toggle('airborne', (!ready && !count) || !!store.replay);
    document.body.dataset.phase = tm.phase;
    readings(tm, store.site.alt, this.onCore()).forEach(([label, v, u], i) => {
      const { key, value, unit } = this.readings[i];
      text(key, label);
      text(value, v);
      text(unit, u);
    });
  }
  tick(tm: Telemetry) {
    const v = fmtMet(tm.t).replace('-', '−');
    text($('met'), v);
    $('met').classList.toggle('long-time', v.length > 9);
  }
}
