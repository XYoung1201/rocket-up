import type { SimEvent, Telemetry } from '@rocket-up/core';
import { store } from '../net';
import { GroundMap } from './map';
import { Chart, type Series } from './chart';
import { TelemetryCard } from './hud';
import { h, fmtMet, select } from './dom';
import { icon } from './icons';
import { eventName } from './status';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
type Group = 'ascent' | 'orbit' | 'core';
type ChartDef = { id: string; label: string; series: () => Series[] };
const H = () => store.hist;
const S = (name: string, unit: string, color: string, key: keyof (typeof store.hist)[number], axis: 0 | 1 = 0): Series => ({
  name,
  unit,
  color,
  axis,
  data: H().map((x) => [x.t, x[key] as number]),
});
const CHARTS: Record<Group, ChartDef[]> = {
  core: [
    {
      id: 'corealt',
      label: '高度 / 速度',
      series: () => [
        { name: '高度', unit: 'km', color: '#63d6c1', data: store.coreHist.map((x) => [x.t, x.alt]) },
        { name: '相对速度', unit: 'm/s', color: '#efb546', axis: 1, data: store.coreHist.map((x) => [x.t, x.vel]) },
      ],
    },
    { id: 'coreprop', label: '推进剂', series: () => [{ name: '剩余推进剂', unit: 't', color: '#efb546', data: store.coreHist.map((x) => [x.t, x.prop]) }] },
  ],
  ascent: [
    {
      id: 'altvel',
      label: '高度 / 速度',
      series: () => {
        const out = [S('高度', 'km', '#81bafa', 'alt'), S('惯性速度', 'm/s', '#efb546', 'vel', 1)];
        const p = store.plan?.profile;
        if (p)
          out.push(
            { name: '高度', unit: 'km', color: '#81bafa', dashed: true, data: p.map((x) => [x.t, x.alt / 1000]) },
            { name: '惯性速度', unit: 'm/s', color: '#efb546', dashed: true, axis: 1, data: p.map((x) => [x.t, x.vel]) },
          );
        return out;
      },
    },
    {
      id: 'qg',
      label: '动压 / 过载',
      series: () => {
        const out = [S('动压', 'kPa', '#ff996a', 'q'), S('过载', 'g', '#c3acfa', 'g', 1)];
        const p = store.plan?.profile;
        if (p)
          out.push(
            { name: '动压', unit: 'kPa', color: '#ff996a', dashed: true, data: p.map((x) => [x.t, x.q / 1000]) },
            { name: '过载', unit: 'g', color: '#c3acfa', dashed: true, axis: 1, data: p.map((x) => [x.t, x.accel]) },
          );
        return out;
      },
    },
    { id: 'thr', label: '节流', series: () => [S('节流', '%', '#efb546', 'thr')] },
  ],
  orbit: [
    { id: 'apsis', label: '近 / 远地点', series: () => [S('近地点', 'km', '#81bafa', 'hp'), S('远地点', 'km', '#c3acfa', 'ha')] },
    {
      id: 'att',
      label: '指向误差',
      series: () => [S('指向误差', '°', '#6cdbb1', 'err'), S('估计误差', '″', '#efb546', 'est', 1)],
    },
    {
      id: 'rate',
      label: '角速度',
      series: () => [S('ωx', '°/s', '#ff5e78', 'wx'), S('ωy', '°/s', '#6cdbb1', 'wy'), S('ωz', '°/s', '#4c9dff', 'wz')],
    },
    {
      id: 'wheel',
      label: '飞轮',
      series: () => {
        const cols = ['#81bafa', '#efb546', '#c3acfa', '#6cdbb1'];
        const n = H().find((x) => x.rpm.length)?.rpm.length ?? 0;
        const out: Series[] = Array.from({ length: n }, (_, i) => ({
          name: `RW${i + 1}`,
          unit: 'rpm',
          color: cols[i % 4],
          data: H().map((x) => [x.t, x.rpm[i] ?? 0]),
        }));
        out.push(S('合成角动量', 'N·m·s', '#ff7a3c', 'h', 1));
        return out;
      },
    },
    { id: 'pwr', label: '电源', series: () => [S('SOC', '%', '#6cdbb1', 'soc'), S('发电', 'W', '#efb546', 'pgen', 1)] },
  ],
};

const domains: Record<string, string> = {
  launch: '发射',
  orbit: '轨道',
  attitude: '姿态',
  power: '电源',
  ground: '测控',
  system: '系统',
};
const titles: Record<string, string> = { map: '地面航迹', log: '事件日志', chart: '遥测曲线', telemetry: '实时遥测' };
const stageText: Record<string, string> = { ascent: '上升段', orbit: '在轨', core: '芯一级' };

export class Instruments {
  private map = new GroundMap($<HTMLCanvasElement>('mapCanvas'));
  private chart = new Chart($<HTMLCanvasElement>('chartCanvas'));
  private hud = new TelemetryCard();
  private body = document.querySelector<HTMLElement>('#dock .dock-body')!;
  private nav = document.querySelectorAll<HTMLButtonElement>('#dockTabs button');
  private group: Group = 'ascent';
  private chartSel: Record<string, string> = { ascent: 'altvel', orbit: 'apsis', core: 'corealt' };
  private separated: number | null = null;
  private coreAway = false;
  private log = $('logList');
  private logPane = this.log.parentElement!;
  tab = '';
  constructor() {
    this.nav.forEach((b) => b.addEventListener('click', () => this.show(this.tab === b.dataset.tab ? '' : b.dataset.tab!)));
    $('dockClose').addEventListener('click', () => this.show(''));
    $('dockSize').addEventListener('click', () => this.expand(!document.body.classList.contains('big-dock')));
    store.on('events', () => this.events(store.newEvents));
    store.on('reset', () => {
      this.log.replaceChildren();
      this.separated = null;
      this.coreAway = false;
      this.group = 'ascent';
      this.hud = new TelemetryCard();
      this.refreshSelect();
    });
    $('csv').addEventListener('click', () => store.send({ type: 'csv' }));
    store.on('tm', () => {
      const tm = store.tm!;
      if (tm.sat && this.separated === null) {
        this.separated = tm.t;
        if (this.group === 'ascent') this.group = 'orbit';
        this.refreshSelect();
      }
      if (!this.coreAway && tm.recovery?.active) {
        this.coreAway = true;
        this.refreshSelect();
      }
    });
    // 回放上升段时看上升段的曲线，退出后回到原来的分组
    let before: Group | null = null;
    store.on('replay', () => {
      if (store.replay) before = this.group;
      this.group = store.replay && this.group === 'orbit' ? 'ascent' : (before ?? this.group);
      this.refreshSelect();
    });
    this.show('');
  }

  private expand(large: boolean) {
    document.body.classList.toggle('big-dock', large);
    const btn = $('dockSize');
    btn.title = large ? '缩小数据面板' : '展开数据面板';
    btn.setAttribute('aria-label', btn.title);
    btn.replaceChildren(icon(large ? 'collapse' : 'expand'));
  }
  show(tab: string) {
    this.tab = tab;
    this.body.hidden = !tab;
    document.body.classList.toggle('dock-open', !!tab);
    $('dock').dataset.tab = tab;
    if (!tab) this.expand(false);
    this.nav.forEach((b) => {
      b.classList.toggle('on', b.dataset.tab === tab);
      b.setAttribute('aria-expanded', String(b.dataset.tab === tab));
    });
    document.querySelectorAll<HTMLElement>('.pane').forEach((p) => p.classList.toggle('on', p.dataset.pane === tab));
    $('dockTitle').textContent = titles[tab] ?? '';
    $('tmTabs').hidden = tab !== 'telemetry';
    this.refreshSelect();
    if (tab === 'log') this.logPane.scrollTop = this.logPane.scrollHeight;
    if (store.tm) this.draw(store.tm);
  }

  private refreshSelect() {
    const box = $('dockExtra');
    box.hidden = this.tab !== 'chart';
    if (box.hidden) return;
    const list = ['ascent', ...(this.separated === null ? [] : ['orbit']), ...(this.coreAway ? ['core'] : [])] as Group[];
    const options = list.flatMap((k) =>
      CHARTS[k].map((d): [string, string] => [k + '/' + d.id, (list.length > 1 ? stageText[k] + ' · ' : '') + d.label]),
    );
    const input = select(options, this.group + '/' + this.chartSel[this.group], (v) => {
      const [g, id] = v.split('/');
      this.group = g as Group;
      this.chartSel[g] = id;
    });
    input.setAttribute('aria-label', '曲线类型');
    box.replaceChildren(input);
  }

  private events(list: SimEvent[]) {
    const log = this.log;
    const viewport = this.logPane;
    const atBottom = viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 32;
    for (const e of list) {
      // 时间列已显示事件时间，正文去掉前缀。保留带时刻的 Max-Q 回溯信息。
      const copy = e.key === 'maxq' ? e.text : e.text.replace(/^T[+-][\d.]+\s*s\s*/, '');
      log.append(
        h(
          'li',
          { class: e.level },
          h('time', { text: fmtMet(e.t) }),
          h('span', { class: 'dom', text: domains[e.domain] ?? e.domain }),
          h('span', { text: copy }),
        ),
      );
    }
    while (log.children.length > 600) log.firstElementChild!.remove();
    if (atBottom && this.tab === 'log') viewport.scrollTop = viewport.scrollHeight;
  }

  draw(tm: Telemetry) {
    if (this.tab === 'telemetry') this.hud.update(tm);
    else if (this.tab === 'map') this.map.draw(tm);
    else if (this.tab === 'chart') {
      const def = CHARTS[this.group].find((d) => d.id === this.chartSel[this.group])!;
      const split = this.separated;
      let series = def.series();
      if (split !== null && this.group !== 'core')
        series = series.map((s) =>
          s.dashed ? s : { ...s, data: s.data.filter((p) => (this.group === 'ascent' ? p[0] <= split : p[0] >= split)) },
        );
      this.chart.marks = store.recorded().filter((e) => (this.group === 'core' ? e.key.startsWith('rec') : !e.key.startsWith('rec')) && eventName(e)).map((e) => ({ t: e.t, name: eventName(e) }));
      this.chart.cursor = store.replay ? tm.t : null;
      this.chart.draw(series);
    }
  }
}
