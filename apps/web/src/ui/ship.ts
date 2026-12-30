/**
 * 梦舟返回与揽月落月的操作面板。进程、读数与可用操作都来自遥测，
 * 状态栏、机位与底部读数共用这里的阶段名称。
 */
import type { CapsuleSnap, LandingBody, LunarSnap, SatSnap, SimEvent, Telemetry } from '@rocket-up/core';
import { BODIES, RETURN_SITES } from '@rocket-up/core';
import { store } from '../net';
import { chips, f, field, fmtDur, group, h, kvGrid, markChip, note, select } from './dom';
import type { Reading } from './status';
import { speedLimit, speeds } from './status';
import { WarpDriver } from './warpDriver';

export type ShipKind = 'mengzhou' | 'lanyue';
export const shipKind = (): ShipKind | null => {
  const k = store.config?.satellite.kind;
  return k === 'mengzhou' || k === 'lanyue' ? k : null;
};
const NAMES = { mengzhou: '梦舟', lanyue: '揽月' };
export const shipName = () => {
  const k = shipKind();
  return k ? NAMES[k] : '卫星';
};

const CAPSULE: Record<CapsuleSnap['phase'], string> = {
  COAST: '返回舱滑行',
  ENTRY: '大气再入',
  DROGUE: '引导伞减速',
  MAIN: '主伞下降',
  LANDED: '安全着陆',
  SPLASHED: '安全溅落',
  FAILED: '着陆失败',
};
const lunarPhase = (L: LunarSnap) => {
  const { name, ground, orbit } = BODIES[L.body];
  return {
    APPROACH: `飞近${name}`,
    ORBIT: `${orbit}飞行`,
    DEORBIT: '降轨点火',
    COAST: '滑行下降',
    BRAKING: '主减速',
    DESCENT: '接近与避障',
    LANDED: `${ground}工作`,
    ASCENT: `${ground}上升`,
    FAILED: `撞击${ground}`,
  }[L.phase];
};

export function shipPhase(tm: Telemetry): string | null {
  if (tm.capsule) return CAPSULE[tm.capsule.phase];
  if (tm.lunar) return tm.sat?.burning && tm.lunar.phase === 'APPROACH' ? '近月制动' : lunarPhase(tm.lunar);
  if (tm.returning && tm.sat && !tm.sat.burning) return '等待离轨制动';
  return null;
}

/** 屏幕下方四项读数 */
export function shipReadings(tm: Telemetry): Reading[] | null {
  const C = tm.capsule,
    L = tm.lunar;
  const height = (label: string, m: number): Reading =>
    m < 2000 ? [label, f(Math.max(0, m), m < 100 ? 1 : 0), 'm'] : [label, f(m / 1000, m < 1e5 ? 2 : 0), 'km'];
  if (C) {
    const chute = C.phase !== 'COAST' && C.phase !== 'ENTRY';
    return [
      height('离地高度', C.alt),
      C.speed > 1000 ? ['相对速度', f(C.speed / 1000, 2), 'km/s'] : ['相对速度', f(C.speed, 1), 'm/s'],
      ['过载', f(C.decel, 2), 'g'],
      chute ? ['下降速度', f(C.vDown, 1), 'm/s'] : ['驻点热流', f(C.heat, 0), 'kW/m²'],
    ];
  }
  if (L) {
    const near = L.separated;
    return [
      height(L.body === 'moon' ? '月面高度' : '离地高度', L.alt),
      ['垂直速度', f(L.vVert, Math.abs(L.vVert) < 100 ? 1 : 0), 'm/s'],
      ['水平速度', f(L.vHoriz, L.vHoriz < 100 ? 1 : 0), 'm/s'],
      near ? ['剩余推进剂', f(L.prop / 1000, 2), 't'] : ['推进舱推进剂', f(L.stageProp / 1000, 2), 't'],
    ];
  }
  return null;
}

const EVENTS: Record<string, string> = {
  'cap-sep': '服务舱分离',
  'cap-entry': '进入大气层',
  'cap-blackout': '进入黑障',
  'cap-clear': '飞出黑障',
  'cap-drogue': '引导伞打开',
  'cap-main': '主伞打开',
  'cap-shield': '抛防热大底',
  'cap-bags': '气囊充气',
  'cap-landed': '返回舱着陆',
  'ly-loi': '近月制动',
  'ly-orbit': '进入环月轨道',
  'moon-orbit': '进入环绕轨道',
  'ly-doi': '降轨点火',
  'ly-coast': '滑行下降',
  'ly-pdi': '动力下降',
  'ly-sep': '推进舱分离',
  'ly-gate': '接近段',
  'ly-legs': '着陆腿展开',
  'ly-hover': '悬停避障',
  'ly-landed': '登月舱着陆',
  'ly-lift': '月面起飞',
  'ly-ascent-done': '重返环月轨道',
};
/** 事件本身不带天体，着陆与起飞的称呼从正文取 */
export const shipEvent = (e: SimEvent) => (e.text.startsWith('着陆舱') ? { 'ly-landed': '着陆舱着陆', 'ly-lift': '着陆舱起飞' }[e.key] : undefined) ?? EVENTS[e.key];
export const cabinName = (body?: LandingBody) => (!body || body === 'moon' ? '登月舱' : '着陆舱');

/** 下一个关键动作的剩余时间 s，未知时为 null */
function ahead(tm: Telemetry): number | null {
  const C = tm.capsule,
    L = tm.lunar;
  if (C) {
    if (C.phase === 'MAIN' && C.vDown > 1) return (C.alt - 60) / C.vDown;
    return null;
  }
  if (L) {
    if (L.tNext !== null) return L.tNext - tm.t - 6;
    if (L.phase === 'DESCENT' && L.vVert < -0.5) return (L.alt - 40) / -L.vVert;
    return null;
  }
  if (tm.returning) {
    const d = tm.returning.tIgn - tm.t - 25;
    return d > 0 ? d : null;
  }
  return null;
}

const stage = (tm: Telemetry) => `${tm.capsule?.phase}|${tm.lunar?.phase}|${!!tm.sat?.burning}|${tm.phase}`;

/** 快进到下一个动作：临近时逐级降回 1×，阶段一变就停。 */
export class Leap {
  private from = '';
  private driver = new WarpDriver(store);
  constructor(private say: (text: string) => void) {
    store.on('reset', () => (this.from = ''));
  }
  get active() {
    return this.from !== '';
  }
  static can(tm: Telemetry | null) {
    if (!tm || tm.phase === 'FAILED') return false;
    const C = tm.capsule,
      L = tm.lunar;
    if (C) return !C.sinceLanding && (C.phase !== 'MAIN' || C.alt > 200);
    if (L) return L.phase === 'ORBIT' || L.phase === 'APPROACH' ? L.tNext !== null : L.phase !== 'LANDED' && L.phase !== 'FAILED' && (L.phase !== 'DESCENT' || L.alt > 150);
    return !!tm.returning;
  }
  toggle() {
    const tm = store.tm;
    if (this.active) return this.stop();
    if (!tm || !Leap.can(tm)) return;
    this.from = stage(tm);
    this.driver.begin();
    this.say('正在快进到下一个动作');
  }
  private stop() {
    this.from = '';
    this.driver.set(1);
  }
  update(tm: Telemetry) {
    if (!this.active) return;
    const left = ahead(tm);
    if (stage(tm) !== this.from || (left !== null && left <= 0)) return this.stop();
    const taken = this.driver.poll();
    if (taken === 'pause') return this.stop();
    if (taken === 'warp') {
      this.from = '';
      return;
    }
    const limit = Math.min(speedLimit(tm), left === null ? 200 : Infinity);
    const v = [...speeds].reverse().find((x) => x <= limit && (x === 1 || left === null || x * (0.7 + this.driver.delay) <= left)) ?? 1;
    this.driver.set(v);
  }
}

/** 飞行进程条，已完成、进行中、未到三种状态 */
function track() {
  const el = h('ol', { class: 'ship-track' });
  let sig = '';
  return {
    el,
    set(names: string[], at: number, detail: string) {
      const s = names.join() + at + detail;
      if (s === sig) return;
      sig = s;
      el.replaceChildren(
        ...names.map((n, i) =>
          h('li', { class: i < at ? 'done' : i === at ? 'current' : '', 'aria-current': i === at ? 'step' : undefined }, h('i'), h('span', { text: n }), i === at && detail ? h('small', { text: detail }) : null),
        ),
      );
    },
  };
}

const CAP_STEPS = ['离轨制动', '服务舱分离', '大气再入', '引导伞减速', '主伞下降', '着陆'];
const LUN_STEPS = ['近月制动', '环月飞行', '降轨滑行', '主减速', '接近与避障', '月面着陆'];
const PLANET_STEPS = ['直接入轨', '环绕飞行', '降轨滑行', '主减速', '接近与避障', '软着陆'];
const UP_STEPS = ['月面起飞', '重返环月轨道'];

function capsuleAt(tm: Telemetry): [number, string] {
  const C = tm.capsule;
  if (!C) return tm.returning ? [tm.sat?.burning ? 0 : tm.t > tm.returning.tIgn + 5 ? 1 : 0, tm.t < tm.returning.tIgn ? fmtDur(tm.returning.tIgn - tm.t) + ' 后点火' : tm.sat?.burning ? '点火中' : '等待下降到 140 km'] : [-1, ''];
  switch (C.phase) {
    case 'COAST':
      return [2, '即将进入大气层'];
    case 'ENTRY':
      return [2, `侧倾 ${f(C.bank, 0)}°`];
    case 'DROGUE':
      return [3, `充气 ${f(C.drogue * 100, 0)}%`];
    case 'MAIN':
      return [4, C.main < 1 ? `充气 ${f(C.main * 100, 0)}%` : `约 ${fmtDur(C.alt / Math.max(1, C.vDown))} 后着陆`];
    case 'FAILED':
      return [5, '损毁'];
    default:
      return [6, ''];
  }
}

function lunarAt(tm: Telemetry): [string[], number, string] {
  const L = tm.lunar;
  if (!L) return [LUN_STEPS, -1, ''];
  const wait = L.tNext !== null ? fmtDur(L.tNext - tm.t) + ' 后点火' : '';
  if (L.phase === 'ASCENT') return [UP_STEPS, 0, `${f(L.alt / 1000, 1)} km`];
  if (L.phase === 'ORBIT' && L.separated) return [UP_STEPS, 2, ''];
  const at = { APPROACH: 0, ORBIT: 1, DEORBIT: 2, COAST: 2, BRAKING: 3, DESCENT: 4, LANDED: 6, FAILED: 5, ASCENT: 0 }[L.phase];
  return [L.body === 'moon' ? LUN_STEPS : PLANET_STEPS, at, L.phase === 'FAILED' ? '撞击损毁' : L.phase === 'DESCENT' && L.alt < 100 ? '悬停避障' : wait];
}

const geo = (lat: number, lon: number) => `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`;

export function shipPanel(leap: () => Leap) {
  let sig = '';
  let site = RETURN_SITES[0].id;
  let live: ((tm: Telemetry) => void) | null = null;
  const button = (text: string, on: () => void, cls = '') => h('button', { class: 'btn ' + cls, text, onclick: on });
  const state = (tm: Telemetry | null) =>
    !tm ? '' : [shipKind(), !!tm.sat, tm.phase, tm.capsule?.phase, tm.capsule?.shield, tm.capsule?.auto, tm.lunar?.phase, tm.lunar?.separated, tm.lunar?.tNext === null, !!tm.returning, tm.sat && ready(tm.sat)].join('|');
  const ready = (S: SatSnap) => S.mode !== 'DETUMBLE' && S.mode !== 'OFF';

  const skip = () => {
    const b = button('快进到下一个动作', () => leap().toggle());
    return {
      el: b,
      set(tm: Telemetry) {
        b.disabled = !Leap.can(tm);
        const t = leap().active ? '停止快进' : '快进到下一个动作';
        if (b.textContent !== t) b.textContent = t;
      },
    };
  };

  function capsuleView(tm: Telemetry) {
    const rail = track();
    const go = skip();
    const kv = kvGrid([
      { k: 'heat', label: '驻点热流', unit: 'kW/m²' },
      { k: 'g', label: '过载', unit: 'g' },
      { k: 'peak', label: '峰值热流', unit: 'kW/m²' },
      { k: 'peakG', label: '最大过载', unit: 'g' },
      { k: 'miss', label: '距目标点', unit: 'km' },
      { k: 'pos', label: '星下点', wide: true },
    ]);
    const C = tm.capsule;
    const out: (Node | null)[] = [rail.el];
    if (!C && !tm.returning) {
      const pick = chips(RETURN_SITES.map((s): [string, string] => [s.id, s.name]), site, (v) => {
        site = v;
        markChip(pick, v);
      });
      const start = button('启动返回程序', () => store.command({ cmd: 'capsule', action: 'return', site }), 'go');
      start.disabled = !tm.sat || !ready(tm.sat);
      out.push(
        group('着陆区', pick),
        note(start.disabled ? '飞船入轨并完成速率阻尼后，可以启动返回。' : '程序会在 36 小时内挑选星下点最接近着陆区的一圈，自动完成离轨制动、分离、再入与开伞。'),
        h('div', { class: 'row' }, start),
      );
    } else if (!C && tm.returning) {
      const R = tm.returning;
      const name = RETURN_SITES.find((s) => s.id === R.site)?.name ?? '';
      out.push(
        group('返回计划', h('div', { class: 'kv-grid' }, ...([['着陆区', name], ['制动量', f(R.dv, 0) + ' m/s'], ['预计偏差', f(R.missKm, 0) + ' km'], ['着陆时刻', 'T+' + fmtDur(R.tLand)]] as const).map(([k, v]) => h('div', {}, h('span', { text: k }), h('b', { text: v }))))),
        h('div', { class: 'row' }, go.el),
      );
      out.push(h('div', { class: 'row' }, button('立即分离服务舱', () => store.command({ cmd: 'capsule', action: 'separate' }), 'secondary')));
    } else if (C) {
      out.push(group('返回舱', kv.el));
      if (!C.sinceLanding) {
        out.push(h('div', { class: 'row' }, go.el));
        const auto = button(C.auto ? '改为手动开伞' : '恢复自动开伞', () => store.command({ cmd: 'capsule', action: 'auto' }), 'secondary');
        const hand = ([['drogue', '引导伞', C.phase === 'ENTRY'], ['main', '主伞', C.phase === 'ENTRY' || C.phase === 'DROGUE'], ['shield', '抛大底', C.phase === 'MAIN' && C.shield]] as const).map(([action, label, can]) => {
          const b = button(label, () => store.command({ cmd: 'capsule', action }), 'secondary');
          b.disabled = !can;
          return b;
        });
        out.push(group('降落伞', note(C.auto ? '引导伞、主伞和抛大底按高度自动执行，也可以随时手动提前。' : '自动开伞已关闭。引导伞适合在 8 km 左右打开，主伞在 2.5 km 左右打开。', C.auto ? '' : 'bad'), h('div', { class: 'row' }, ...hand), h('div', { class: 'row' }, auto)));
      } else {
        out.push(note(`${C.water ? '溅落' : '着陆'}速度 ${f(C.touchdown, 1)} m/s，全程 ${fmtDur(C.t)}${C.missKm !== null ? `，距${C.target?.name ?? '目标点'} ${f(C.missKm, 1)} km` : ''}。`, C.phase === 'FAILED' ? 'bad' : 'ok'));
      }
    }
    live = (t) => {
      const [at, d] = capsuleAt(t);
      rail.set(CAP_STEPS, at, d);
      go.set(t);
      const c = t.capsule;
      if (!c) return;
      kv.set('heat', f(c.heat, 0), c.heat > 600 ? 'warn' : '');
      kv.set('g', f(c.decel, 2), c.decel > 6 ? 'bad' : c.decel > 4 ? 'warn' : '');
      kv.set('peak', f(c.peakHeat, 0));
      kv.set('peakG', f(c.peakG, 2));
      kv.set('miss', c.missKm === null ? '—' : f(c.missKm, 1));
      kv.set('pos', geo(c.lat, c.lon));
    };
    return out;
  }

  function lunarView(tm: Telemetry) {
    const rail = track();
    const go = skip();
    const kv = kvGrid([
      { k: 'orbit', label: '环绕轨道', wide: true },
      { k: 'thr', label: '发动机推力', unit: '%' },
      { k: 'sun', label: '太阳高度角', unit: '°' },
      { k: 'prop', label: cabinName(tm.lunar?.body) + '推进剂', unit: 'kg' },
      { k: 'stage', label: '推进舱推进剂', unit: 'kg' },
      { k: 'pos', label: '星下点', wide: true },
    ]);
    const L = tm.lunar;
    const out: (Node | null)[] = [rail.el];
    const send = (action: 'land' | 'liftoff' | 'abort') => () => store.command({ cmd: 'lander', action });
    if (!L) {
      out.push(note('揽月由登月重型火箭送往月球，约三天后抵达并自动完成近月制动。也可以跳过转移飞行，直接从环绕月球、火星或水星的轨道开始。'));
      if (tm.phase === 'PRELAUNCH') out.push(h('div', { class: 'row' }, moonStart()));
    } else {
      out.push(group('着陆器', kv.el));
      if (L.phase === 'ORBIT' && !L.separated && L.tNext === null) out.push(note('程序会挑选日照合适的着陆点，随后自动降轨、分离推进舱、主减速和悬停避障。'), h('div', { class: 'row' }, button('启动着陆程序', send('land'), 'go')));
      else if (L.phase === 'LANDED') {
        out.push(note(`触地速度 ${f(L.touchdown, 1)} m/s，着陆点 ${geo(L.lat, L.lon)}。`, 'ok'));
        if (L.body === 'moon') out.push(h('div', { class: 'row' }, button('从月面起飞', send('liftoff'), 'go')));
        else out.push(note(`${BODIES[L.body].name}重力较大，剩余推进剂不够返回轨道，着陆器留在${BODIES[L.body].ground}工作。`));
      } else if (L.phase !== 'FAILED' && !(L.phase === 'ORBIT' && L.separated)) {
        out.push(h('div', { class: 'row' }, go.el));
        const stuck = L.body !== 'moon' && (L.phase === 'BRAKING' || L.phase === 'DESCENT');
        if (L.phase !== 'APPROACH' && L.phase !== 'ASCENT' && L.phase !== 'DEORBIT' && !stuck) out.push(h('div', { class: 'row' }, button(L.phase === 'ORBIT' ? '取消着陆' : `中止着陆，返回${BODIES[L.body].orbit}轨道`, send('abort'), 'secondary')));
      }
    }
    live = (t) => {
      rail.set(...lunarAt(t));
      go.set(t);
      const l = t.lunar;
      if (!l) return;
      kv.set('orbit', l.phase === 'LANDED' ? '已着陆' : l.hp < 0 ? '亚轨道' : l.ha > 0 && l.ha < 1e8 ? `${f(l.hp / 1000, 0)} × ${f(l.ha / 1000, 0)} km` : '飞越轨道');
      kv.set('thr', f(l.throttle * 100, 0));
      kv.set('sun', f(Math.round(l.sunEl) || 0, 0));
      kv.set('prop', f(l.prop, 0), l.prop < 400 ? 'warn' : '');
      kv.set('stage', l.separated ? '0' : f(l.stageProp, 0));
      kv.set('pos', geo(l.lat, l.lon));
    };
    return out;
  }

  return {
    get title() {
      return shipKind() === 'lanyue' ? '着陆与起飞' : '返回地球';
    },
    render() {
      const tm = store.tm;
      sig = state(tm);
      live = null;
      if (!tm || !shipKind()) return note('当前任务的载荷是卫星，没有返回或着陆程序。');
      return h('div', { class: 'ship' }, ...(shipKind() === 'lanyue' ? lunarView(tm) : capsuleView(tm)));
    },
    update: (tm: Telemetry) => live?.(tm),
    stale: (tm: Telemetry) => state(tm) !== sig,
  };
}

const START_NOTE: Record<LandingBody, string> = {
  moon: '从环月圆轨道开始，练习落月、月面工作与起飞。',
  mars: '重力是月球的 2.3 倍，大气稀薄，不带防热罩与降落伞，全程靠发动机减速。发动机推力按 2.4 倍计算，着陆后推进剂不够返回轨道。',
  mercury: '没有大气，环绕速度约 3 km/s，阳光比地球附近强六倍多。发动机推力按 2.4 倍计算，着陆后推进剂不够返回轨道。',
};

/** 面板在弹道算完或配置变化时会整体重绘，选择放在外面才不会变回月球 */
const chosen: { body: LandingBody; alt: Partial<Record<LandingBody, string>> } = { body: 'moon', alt: {} };

/** 跳过发射与转移飞行，直接从环绕月球、火星或水星的轨道开始 */
export function moonStart() {
  const about = note('');
  const box = h('div', {});
  const go = h('button', { class: 'btn go' });
  const show = () => {
    const B = BODIES[chosen.body];
    const alt = (chosen.alt[B.id] ??= String(B.orbits[0]));
    about.textContent = START_NOTE[B.id];
    go.textContent = `直接从${B.orbit}轨道开始`;
    box.replaceChildren(field('轨道高度', select([...B.orbits].sort((a, b) => a - b).map((k): [string, string] => [String(k), `${k} km`]), alt, (x) => (chosen.alt[B.id] = x))));
  };
  const pick = chips(Object.values(BODIES).map((b): [string, string] => [b.id, b.name]), chosen.body, (v) => {
    chosen.body = v as LandingBody;
    markChip(pick, v);
    show();
  });
  go.addEventListener('click', () => {
    const { body } = chosen;
    store.command({ cmd: 'moon-orbit', alt: +chosen.alt[body]!, body });
    document.getElementById('flyClose')?.click();
  });
  show();
  return h('div', { class: 'body-start' }, pick, about, box, h('div', { class: 'row' }, go));
}

/** 顶部状态条的内容，没有进行中的程序时为 null */
export function shipStrip(tm: Telemetry): [string, string][] | null {
  const phase = shipPhase(tm);
  if (!phase || tm.phase === 'FAILED') return null;
  const parts: [string, string][] = [['', `${tm.capsule || tm.returning ? '梦舟' : '揽月'} · ${phase}`]];
  const C = tm.capsule,
    L = tm.lunar;
  if (tm.returning && !C) parts.push(['点火倒计时', fmtDur(Math.max(0, tm.returning.tIgn - tm.t))], ['预计偏差', f(tm.returning.missKm, 0) + ' km']);
  if (C) {
    if (C.phase === 'ENTRY') parts.push(['峰值热流', f(C.peakHeat, 0) + ' kW/m²'], ['最大过载', f(C.peakG, 1) + ' g']);
    if (C.phase === 'MAIN') parts.push(['预计着陆', fmtDur(C.alt / Math.max(1, C.vDown))]);
    if (C.missKm !== null && C.phase !== 'COAST') parts.push(['距目标点', f(C.missKm, 1) + ' km']);
  }
  if (L) {
    if (L.tNext !== null) parts.push(['点火倒计时', fmtDur(Math.max(0, L.tNext - tm.t))]);
    if (L.phase === 'ORBIT') parts.push([`${BODIES[L.body].orbit}轨道`, `${f(L.hp / 1000, 0)} × ${f(L.ha / 1000, 0)} km`]);
    if (L.phase === 'BRAKING' || L.phase === 'DESCENT' || L.phase === 'ASCENT') parts.push(['推力', f(L.throttle * 100, 0) + '%']);
    if (L.phase === 'LANDED') parts.push(['着陆点', geo(L.lat, L.lon)], ['太阳高度角', f(L.sunEl, 0) + '°']);
  }
  return parts;
}

