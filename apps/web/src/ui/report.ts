/** 任务报告：入轨、着陆或失败后汇总目标与实际的差别、关键数据和动作时刻，可导出海报。 */
import type { MissionConfig, SimEvent, Telemetry } from '@rocket-up/core';
import { BODIES, RAD, rvToElements } from '@rocket-up/core';
import { store, type HistSample } from '../net';
import type { World } from '../scene/world';
import { h, group, note, fmtMet, fmtDur } from './dom';
import { icon } from './icons';
import { eventName } from './status';
import { savePng } from './tools';

export type Fact = [label: string, value: string, unit?: string];
export interface OrbitRow {
  name: string;
  target: string;
  actual: string;
  delta: string;
  ok: boolean;
}
export interface Report {
  title: string;
  tone: 'ok' | 'warn' | 'bad' | 'live';
  lead: string;
  orbit: OrbitRow[];
  groups: { title: string; facts: Fact[] }[];
  events: { t: number; name: string; core: boolean }[];
}

export interface ReportInput {
  tm: Telemetry;
  cfg: MissionConfig;
  events: SimEvent[];
  hist: HistSample[];
  frames: Telemetry[];
}

const n = (v: number, d = 1) => (Number.isFinite(v) ? (Math.abs(v) < 0.5 * 10 ** -d ? 0 : v).toFixed(d) : '—');
const signed = (v: number, d: number) => {
  const s = n(v, d);
  return +s > 0 ? '+' + s : s.replace('-', '−');
};

/** 入轨时刻的轨道根数。跳过发射或从存档继续的任务没有这项数据。 */
function insertion(x: ReportInput) {
  const cut = x.events.filter((e) => e.key === 'orbit').at(-1);
  if (!cut || x.events.some((e) => e.key === 'inject' || e.key === 'moon-orbit' || e.key === 'restore')) return null;
  const at = x.frames.find((f) => f.t >= cut.t && (f.rocket || f.sat));
  if (!at) return null;
  const s = at.sat ?? at.rocket!;
  const el = rvToElements(s.r, s.v);
  return { t: cut.t, hp: el.hp / 1000, ha: el.ha / 1000, inc: el.i * RAD, e: el.e, rocket: at.rocket };
}

export function buildReport(x: ReportInput): Report {
  const { tm, cfg, events, hist } = x;
  const orb = insertion(x);
  const T = cfg.target;
  const groups: Report['groups'] = [];
  const orbit: OrbitRow[] = [];
  if (orb && !T.transfer) {
    const span = Math.max(8, (T.apogeeAlt + 6378) * 0.004);
    const row = (name: string, target: number, actual: number, d: number, unit: string, tol: number) =>
      orbit.push({ name, target: n(target, d) + unit, actual: n(actual, d) + unit, delta: signed(actual - target, d), ok: Math.abs(actual - target) <= tol });
    row('近地点', T.perigeeAlt, orb.hp, 1, ' km', 8);
    row('远地点', T.apogeeAlt, orb.ha, 1, ' km', span);
    row('倾角', T.inc, orb.inc, 2, '°', 0.1);
  }

  const up = hist.filter((s) => s.q > 0 || s.g > 0);
  const top = (key: 'q' | 'g') => up.reduce<HistSample | null>((m, s) => (!m || s[key] > m[key] ? s : m), null);
  const q = top('q'),
    g = top('g');
  if (q && g && q.q > 0.1) {
    const facts: Fact[] = [
      ['最大动压', n(q.q, 1), `kPa · ${fmtMet(q.t).split('.')[0]}`],
      ['最大过载', n(g.g, 2), `g · ${fmtMet(g.t).split('.')[0]}`],
    ];
    if (orb) {
      facts.push(['入轨用时', fmtMet(orb.t).slice(2).split('.')[0]]);
      const R = orb.rocket;
      if (R) facts.push(['末级剩余推进剂', n(R.prop[R.prop.length - 1] / 1000, 2), 't']);
    }
    groups.push({ title: '上升段', facts });
  }

  const C = tm.recovery;
  if (C && (C.landed || C.failed)) {
    const land = events.find((e) => e.key === 'rec-land');
    groups.push({
      title: '芯一级回收',
      facts: [
        ['结果', C.landed && !C.failed ? '平稳着陆' : '回收失败'],
        ['落点偏差', n(C.distanceToSite, C.distanceToSite < 100 ? 1 : 0), 'm'],
        ['剩余推进剂', n(C.prop / 1000, 2), 't'],
        ...(land ? ([['着陆时刻', fmtMet(land.t).split('.')[0]]] as Fact[]) : []),
      ],
    });
  }
  const K = tm.capsule;
  if (K?.sinceLanding || K?.phase === 'FAILED')
    groups.push({
      title: '返回舱',
      facts: [
        [K.water ? '溅落速度' : '着陆速度', n(K.touchdown, 1), 'm/s'],
        ['落点偏差', K.missKm === null ? '—' : n(K.missKm, 1), 'km'],
        ['最大过载', n(K.peakG, 1), 'g'],
        ['峰值热流', n(K.peakHeat, 0), 'kW/m²'],
      ],
    });
  const L = tm.lunar;
  if (L?.landing || L?.phase === 'FAILED')
    groups.push({
      title: BODIES[L.body].name + '着陆',
      facts: [
        ['触地速度', n(L.touchdown, 1), 'm/s'],
        ['剩余推进剂', n(L.prop / 1000, 2), 't'],
        ...(L.landing ? ([['着陆点', `${n(Math.abs(L.landing.lat), 2)}°${L.landing.lat < 0 ? 'S' : 'N'} ${n(Math.abs(L.landing.lon), 2)}°${L.landing.lon < 0 ? 'W' : 'E'}`]] as Fact[]) : []),
      ],
    });
  const S = tm.sat;
  if (S && !L && !K) {
    const burns = tm.maneuvers.filter((m) => m.status === 'done');
    groups.push({
      title: '当前状态',
      facts: [
        S.el.e < 1 ? ['轨道', `${n(S.el.hp / 1000, 0)} × ${n(S.el.ha / 1000, 0)}`, 'km'] : ['轨道', '逃逸双曲线'],
        ...(S.el.e < 1 ? ([['周期', fmtDur(S.el.period)]] as Fact[]) : []),
        ['剩余推进剂', n(S.prop, 1), 'kg'],
        ...(burns.length ? ([['已完成机动', String(burns.length), `次 · Δv ${n(burns.reduce((s, m) => s + m.delivered, 0), 1)} m/s`]] as Fact[]) : []),
      ],
    });
  }

  const failed = tm.phase === 'FAILED';
  const lost = tm.breakup;
  const good = orbit.every((r) => r.ok);
  const [title, tone, lead]: [string, Report['tone'], string] = failed
    ? ['任务失败', 'bad', tm.result.text || (lost ? '飞行器损毁。' : '')]
    : K?.sinceLanding
      ? ['返回舱安全着陆', 'ok', tm.result.text]
      : L?.landing
        ? [`${BODIES[L.body].name}着陆成功`, 'ok', tm.result.text]
        : orb
          ? tm.result.status === 'partial'
            ? ['非标称入轨', 'warn', tm.result.text]
            : [good ? (T.transfer ? '进入转移轨道' : '精确入轨') : '已入轨，偏差较大', good ? 'ok' : 'warn', T.transfer ? tm.result.text : `${cfg.launcher.name.split(' ')[0]} 将 ${cfg.satellite.name.split(' ')[0]} 送入 ${T.name}。`]
          : ['飞行中', 'live', '入轨、着陆或任务结束后，这里会给出完整结果。'];

  const seen = events.filter((e) => eventName(e)).map((e) => ({ t: /^maxq$/.test(e.key) ? Number(e.text.match(/T\+([\d.]+)/)?.[1] ?? e.t) : e.t, name: eventName(e), core: e.key.startsWith('rec') }));
  return { title, tone, lead, orbit, groups, events: seen.sort((a, b) => a.t - b.t) };
}

const current = (): Report | null => {
  const tm = store.latest();
  return tm && store.config && tm.t > 0 ? buildReport({ tm, cfg: store.config, events: store.recorded(), hist: store.hist, frames: store.record.frames }) : null;
};

/** 主要结果是否已经产生，变化时弹出提示卡 */
export function verdict(tm: Telemetry): string {
  if (tm.phase === 'FAILED') return 'failed';
  if (tm.capsule?.sinceLanding) return 'capsule';
  if (tm.lunar?.phase === 'LANDED') return 'lander';
  if (tm.recovery?.landed && tm.recovery.settled && tm.sat) return 'core';
  if (tm.sat) return 'orbit';
  return '';
}

export function reportPanel(world: World, close: () => void) {
  let sig = '';
  let status: HTMLElement;
  const key = (tm: Telemetry) => verdict(store.latest() ?? tm) + '|' + store.recorded().length + '|' + !!store.replay;
  return {
    title: '任务报告',
    render() {
      sig = store.tm ? key(store.tm) : '';
      const r = current();
      if (!r) return note('飞行开始后可查看任务报告。');
      status = h('div', { class: 'note' });
      const replay = h('button', { class: 'btn', onclick: () => (close(), store.startReplay()) }, icon('replay'), '回放本次飞行');
      replay.disabled = !!store.replay || store.record.frames.length < 12;
      const poster = h('button', { class: 'btn ghost', onclick: () => void exportPoster(world, r).then((m) => (status.textContent = m)) }, icon('download'), '导出海报');
      return h(
        'div',
        { class: 'report' },
        h('div', { class: 'rep-head ' + r.tone }, h('b', { text: r.title }), h('p', { text: r.lead })),
        h('div', { class: 'button-row' }, replay, poster),
        status,
        r.orbit.length
          ? group(
              '入轨精度',
              h('table', { class: 'rep-orbit' }, h('thead', {}, h('tr', {}, ...['', '目标', '实际', '偏差'].map((x) => h('th', { text: x })))), h('tbody', {}, ...r.orbit.map((o) => h('tr', {}, h('th', { text: o.name }), h('td', { text: o.target }), h('td', { text: o.actual }), h('td', { class: o.ok ? 'ok' : 'off', text: o.delta }))))),
            )
          : null,
        ...r.groups.map((x) => group(x.title, h('dl', { class: 'rep-facts' }, ...x.facts.map(([k, v, u]) => h('div', {}, h('dt', { text: k }), h('dd', {}, v, u ? h('small', { text: ' ' + u }) : null)))))),
        r.events.length
          ? group(
              '动作时刻',
              h(
                'ol',
                { class: 'rep-events' },
                ...r.events.map((e) =>
                  h('li', { class: e.core ? 'core' : '' }, h('button', { title: '从这里开始回放', onclick: () => (close(), store.replay ? store.replay.seek(e.t - 3) : store.startReplay(e.t - 3)) }, h('time', { text: fmtMet(e.t).split('.')[0].replace('-', '−') }), h('span', { text: e.name }))),
                ),
              ),
            )
          : null,
      );
    },
    stale: (tm: Telemetry) => key(tm) !== sig,
  };
}

/** 1920×1080 海报：左侧为当前画面，右侧为结果和关键数据 */
function exportPoster(world: World, r: Report): Promise<string> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      world.capture = null;
      resolve('画面尚未就绪，稍后再试');
    }, 3000);
    world.capture = (gl) => {
      clearTimeout(timer);
      const W = 1920,
        H = 1080,
        side = 620;
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const g = c.getContext('2d')!;
      const w = W - side;
      const k = Math.max(w / gl.width, H / gl.height);
      g.imageSmoothingQuality = 'high';
      g.drawImage(gl, (w - gl.width * k) / 2, (H - gl.height * k) / 2, gl.width * k, gl.height * k);
      g.fillStyle = '#0b1626';
      g.fillRect(w, 0, side, H);
      const num = (px: number, weight = 600) => `${weight} ${px}px "Barlow Semi Condensed","PingFang SC","Microsoft YaHei",sans-serif`;
      const x = w + 56,
        right = W - 56;
      const put = (s: string, px: number, color: string, X: number, Y: number, align: CanvasTextAlign = 'left', font = num(px)) => {
        g.font = font;
        g.fillStyle = color;
        g.textAlign = align;
        g.fillText(s, X, Y);
      };
      put('ROCKET UP', 30, '#f3ba39', x, 92, 'left', 'italic 800 30px Barlow,sans-serif');
      put(r.title, 56, '#fff', x, 186);
      const cfg = store.config!;
      put([cfg.launcher.name.split(' ')[0], store.site?.name, cfg.target.name].filter(Boolean).join(' · '), 26, '#a6b6cb', x, 232);
      let y = 306;
      const rows: [string, string, string?][] = [
        ...r.orbit.map((o): [string, string, string] => [o.name, o.actual, o.delta]),
        ...r.groups.flatMap((q) => q.facts.map(([a, b, u]): [string, string] => [a === '结果' ? q.title : a, b + (u ? ' ' + u.split(' · ')[0] : '')])),
      ];
      for (const [a, b, d] of rows.slice(0, 11)) {
        put(a, 25, '#a6b6cb', x, y);
        put(b, 31, '#f1f5fb', d ? right - 96 : right, y, 'right');
        if (d) put(d, 24, '#6bd3b0', right, y, 'right');
        g.fillStyle = '#22344c';
        g.fillRect(x, y + 20, right - x, 1);
        y += 58;
      }
      const tm = store.tm!;
      put(new Date(tm.utcMs).toISOString().replace('T', ' ').slice(0, 19) + ' UTC', 24, '#8095ae', x, H - 56);
      put(fmtMet(tm.t).split('.')[0].replace('-', '−'), 24, '#8095ae', right, H - 56, 'right');
      savePng(c, 'report').then(resolve);
    };
  });
}

/** 结果出现时在画面角落停留一会儿的提示卡 */
export class ReportCard {
  private el = document.getElementById('reportCard')!;
  private last: string | null = null;
  private due = 0;
  private until = 0;
  constructor(private open: () => void) {
    store.on('reset', () => {
      this.last = null;
      this.due = 0;
      this.el.hidden = true;
    });
    store.on('replay', () => (this.el.hidden = true));
  }
  update(tm: Telemetry) {
    const v = verdict(tm);
    if (this.last === null || store.events.some((e) => e.key === 'restore' && tm.t - e.t < 5)) {
      this.last = v;
      return;
    }
    const now = performance.now();
    if (v !== this.last) {
      this.last = v;
      const skipped = v === 'orbit' && store.events.some((e) => e.key === 'inject' || e.key === 'moon-orbit');
      // 失败另有总结窗口
      this.due = v && v !== 'failed' && !skipped ? now + 3500 : 0;
    }
    if (this.due && now > this.due) {
      this.due = 0;
      this.show(v);
      this.until = now + 14000;
    }
    if (!this.el.hidden && now > this.until && !this.el.matches(':hover,:focus-within')) this.el.hidden = true;
  }
  private show(v: string) {
    const r = current();
    if (!r) return;
    const core = r.groups.find((g) => g.title === '芯一级回收');
    const facts: [string, string][] =
      v === 'core' && core
        ? core.facts.slice(1).map(([k, a, u]): [string, string] => [k, a + (u ? ' ' + u : '')])
        : v === 'orbit' && r.orbit.length
          ? r.orbit.map((o): [string, string] => [o.name + '偏差', o.delta + (o.name === '倾角' ? '°' : ' km')])
          : (r.groups.at(-1)?.facts ?? []).slice(0, 3).map(([k, a, u]): [string, string] => [k, a + (u ? ' ' + u : '')]);
    const act = (text: string, glyph: 'log' | 'replay', on: () => void) => h('button', { class: 'btn', onclick: () => ((this.el.hidden = true), on()) }, icon(glyph), text);
    const x = h('button', { class: 'icon', 'aria-label': '关闭', onclick: () => (this.el.hidden = true) }, icon('close'));
    this.el.replaceChildren(
      h('header', {}, h('b', { text: v === 'core' ? '芯一级平稳着陆' : r.title }), x),
      h('dl', {}, ...facts.map(([k, a]) => h('div', {}, h('dt', { text: k }), h('dd', { text: a })))),
      h('div', { class: 'row' }, act('任务报告', 'log', this.open), act('回放', 'replay', () => store.startReplay())),
    );
    this.el.hidden = false;
  }
}
