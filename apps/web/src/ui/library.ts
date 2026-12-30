/** 任务库：每个任务一张卡片，说明从哪里出发、去哪里、看点是什么，点选即载入。 */
import { LAUNCH_SITES, LAUNCHER_PRESETS, MISSION_PRESETS, type Command } from '@rocket-up/core';
import { store } from '../net';
import { h } from './dom';
import { icon } from './icons';

type Kind = 'all' | 'orbit' | 'ship' | 'deep' | 'direct';
interface Card {
  id: string;
  name: string;
  text: string;
  kind: Exclude<Kind, 'all'>[];
  route: string;
  /** 起飞到主要结果的任务时间 */
  time: string;
  art: string;
  config: Record<string, unknown>;
  /** 载入后立即执行，跳过发射 */
  start?: Command;
}

const NOTES: Record<string, [text: string, kind: Card['kind'], time: string, art: string]> = {
  'leo-remote': ['两级火箭带四枚固体助推器，直接送入近地圆轨道。适合第一次飞行。', ['orbit'], '约 7 分钟入轨', 'leo'],
  recovery: ['芯一级分离后调头返场，栅格舵控制再入，单台发动机垂直着陆。', ['orbit'], '约 9 分钟着陆', 'recovery'],
  'sso-imaging': ['先进入椭圆轨道滑行，到远地点再点火圆化，进入太阳同步轨道。', ['orbit'], '约 1 小时入轨', 'polar'],
  'gto-comm': ['重型火箭把通信卫星送往 35786 km 高的转移轨道。', ['orbit'], '约 20 分钟入轨', 'gto'],
  smallsat: ['四级固体火箭，点火后不能关机，加速度大、节奏快。', ['orbit'], '约 10 分钟入轨', 'polar'],
  equatorial: ['从接近赤道的库鲁发射，充分利用地球自转。', ['orbit'], '约 7 分钟入轨', 'leo'],
  molniya: ['大椭圆轨道，远地点长时间停留在高纬度上空。', ['orbit'], '约 20 分钟入轨', 'molniya'],
  crew: ['梦舟入轨后可返回地球：离轨制动、黑障、开伞、气囊着陆。', ['ship'], '数圈后返回', 'return'],
  moonlanding: ['重型火箭奔月，近月制动后分离推进舱，动力下降落月。', ['ship', 'deep'], '约 4 天抵达', 'moon'],
  lunar: ['停泊轨道二次点火，两次中途修正，在约 300 km 高度掠过月球。', ['deep'], '约 4 天抵达', 'flyby'],
  mars: ['从停泊轨道近地点逃逸，飞出地球影响球，进入日心转移轨道。', ['deep'], '数天后飞离地球', 'escape'],
};

const lander = { launcherId: 'ru10', satelliteIndex: 3, siteId: 'wenchang', targetId: 'tli' };
const DIRECT: Card[] = [
  { id: 'd-crew', name: '梦舟返回地球', text: '飞船已在 340 km 轨道，直接准备返回东风、四子王旗或南海。', kind: ['direct', 'ship'], route: '近地轨道 → 着陆场', time: '跳过发射', art: 'return', config: { launcherId: 'ru2', satelliteIndex: 2, siteId: 'wenchang', targetId: 'leo340' }, start: { cmd: 'inject', hp: 340, ha: 340, inc: 41.6, raan: 250 } },
  { id: 'd-moon', name: '月面着陆', text: '从 100 km 环月轨道开始降轨，悬停避障后软着陆，还可以起飞返回。', kind: ['direct', 'ship', 'deep'], route: '环月轨道 → 月面', time: '跳过发射', art: 'land-moon', config: lander, start: { cmd: 'moon-orbit', alt: 100, body: 'moon' } },
  { id: 'd-mars', name: '火星着陆', text: '穿过稀薄大气和尘霾，全程靠发动机减速，落在沙丘之间。', kind: ['direct', 'deep'], route: '环火轨道 → 火星', time: '跳过发射', art: 'land-mars', config: lander, start: { cmd: 'moon-orbit', alt: 250, body: 'mars' } },
  { id: 'd-mercury', name: '水星着陆', text: '没有大气，重力是月球的 2.3 倍，降落在布满陨坑的地表。', kind: ['direct', 'deep'], route: '环水轨道 → 水星', time: '跳过发射', art: 'land-mercury', config: lander, start: { cmd: 'moon-orbit', alt: 100, body: 'mercury' } },
];

const CARDS: Card[] = [
  ...MISSION_PRESETS.map((m): Card => {
    const [text, kind, time, art] = NOTES[m.id] ?? [m.desc, ['orbit'], '', 'leo'];
    const rocket = LAUNCHER_PRESETS.find((l) => l.id === m.launcherId)?.name.split(' ')[0] ?? '';
    const site = LAUNCH_SITES.find((s) => s.id === m.siteId)?.name ?? '';
    return { id: m.id, name: m.name, text, kind, time, art, route: `${rocket} · ${site}`, config: { launcherId: m.launcherId, satelliteIndex: m.satelliteIndex, siteId: m.siteId, targetId: m.targetId } };
  }),
  ...DIRECT,
];

/** 示意图：行星用实际贴图，航迹为 320×150 的矢量线。body 为 [贴图, 圆心 x, y, 半径] */
type Art = { bodies: [string, number, number, number][]; path: string; faint?: string; dot: [number, number]; warm?: string };
const ART: Record<string, Art> = {
  leo: { bodies: [['earth_daymap', 160, 330, 240]], path: 'M92 100C110 62 160 42 232 52', faint: 'M-10 122A254 254 0 0 1 330 122', dot: [232, 52] },
  recovery: { bodies: [['earth_daymap', 160, 330, 240]], path: 'M96 99C104 58 146 34 246 30', dot: [246, 30], warm: 'M142 45C176 34 178 62 146 76C128 84 120 88 118 95' },
  polar: { bodies: [['earth_daymap', 160, 78, 46]], path: 'M160 12C184 12 184 144 160 144', faint: 'M160 144C136 144 136 12 160 12', dot: [178, 78] },
  gto: { bodies: [['earth_daymap', 78, 78, 27]], path: 'M40 78C40 24 292 20 292 78', faint: 'M292 78C292 136 40 132 40 78', dot: [292, 78] },
  molniya: { bodies: [['earth_daymap', 208, 104, 25]], path: 'M240 124C222 150 176 130 122 76', faint: 'M122 76C70 24 84 2 134 22C196 48 254 100 240 124', dot: [122, 76] },
  return: { bodies: [['earth_daymap', 160, 330, 240]], path: 'M36 24C120 18 190 36 224 66', warm: 'M168 38C200 48 218 60 232 84', dot: [234, 90] },
  moon: { bodies: [['earth_daymap', 40, 122, 44], ['moon', 268, 56, 34]], path: 'M80 96C130 18 210 6 268 14', warm: 'M268 14C306 18 308 52 298 60', dot: [299, 58] },
  flyby: { bodies: [['earth_daymap', 40, 122, 44], ['moon', 256, 66, 24]], path: 'M80 96C120 30 210 4 262 22C300 36 296 88 262 106', dot: [262, 106] },
  escape: { bodies: [['earth_daymap', 62, 112, 38], ['planet_mars', 276, 36, 20]], path: 'M34 88C28 58 74 48 104 74C150 118 230 108 262 58', dot: [262, 58] },
  'land-moon': { bodies: [['moon', 160, 330, 240]], path: 'M20 26C130 22 192 46 204 88', dot: [204, 90] },
  'land-mars': { bodies: [['planet_mars', 160, 330, 240]], path: 'M20 26C130 22 192 46 204 88', dot: [204, 90] },
  'land-mercury': { bodies: [['planet_mercury', 160, 330, 240]], path: 'M20 26C130 22 192 46 204 88', dot: [204, 90] },
};

function picture(name: string) {
  const a = ART[name];
  const el = h('div', { class: 'lib-art' });
  const base = import.meta.env.BASE_URL + 'textures/';
  for (const [map, x, y, r] of a.bodies) {
    const big = r > 100;
    el.append(
      h('i', {
        class: 'lib-globe ' + (map === 'earth_daymap' ? 'air' : map === 'planet_mars' ? 'dust' : ''),
        style: `left:${((x - r) / 320) * 100}%;top:${((y - r) / 150) * 100}%;width:${((2 * r) / 320) * 100}%;background-image:url(${base}${map}.webp);background-size:auto ${big ? 150 : 100}%;background-position:${big ? '62% 28%' : '74% 50%'}`,
      }),
    );
  }
  const line = (d: string, cls: string) => `<path d="${d}" class="${cls}"/>`;
  const svg = h('div', { class: 'lib-line' });
  svg.innerHTML = `<svg viewBox="0 0 320 150" aria-hidden="true">${a.faint ? line(a.faint, 'faint') : ''}${line(a.path, 'main')}${a.warm ? line(a.warm, 'warm') : ''}<circle cx="${a.dot[0]}" cy="${a.dot[1]}" r="4.5"/></svg>`;
  el.append(svg);
  return el;
}

const KINDS: [Kind, string][] = [
  ['all', '全部'],
  ['orbit', '入轨发射'],
  ['ship', '飞船'],
  ['deep', '月球与行星'],
  ['direct', '跳过发射'],
];

export class Library {
  private dialog = document.getElementById('library') as HTMLDialogElement;
  private grid = h('div', { class: 'lib-grid' });
  private kind: Kind = 'all';
  private queued: Command | null = null;
  onPick: (name: string, direct: boolean) => void = () => {};

  constructor() {
    const tabs = h('div', { class: 'tabs', role: 'group', 'aria-label': '任务类型' });
    for (const [id, name] of KINDS) {
      const b = h('button', { text: name, class: id === 'all' ? 'on' : '', 'aria-pressed': String(id === 'all') });
      b.addEventListener('click', () => {
        this.kind = id;
        tabs.querySelectorAll('button').forEach((x) => {
          x.classList.toggle('on', x === b);
          x.setAttribute('aria-pressed', String(x === b));
        });
        this.fill();
        this.grid.scrollTop = 0;
      });
      tabs.append(b);
    }
    this.dialog.append(h('header', {}, h('h2', { id: 'libTitle', text: '任务库' }), tabs, h('button', { class: 'icon', title: '关闭（Esc）', 'aria-label': '关闭任务库', onclick: () => this.dialog.close() }, icon('close'))), this.grid);
    this.dialog.addEventListener('click', (e) => e.target === this.dialog && this.dialog.close());
    store.on('config', () => {
      const c = this.queued;
      this.queued = null;
      if (c) store.command(c);
    });
  }

  get isOpen() {
    return this.dialog.open;
  }
  open() {
    if (this.dialog.open || store.tm?.phase !== 'PRELAUNCH') return;
    this.fill();
    this.dialog.showModal();
    this.grid.scrollTop = 0;
  }

  private fill() {
    const cfg = store.config;
    const now = MISSION_PRESETS.find((m) => m.launcherId === cfg?.launcher.id && m.siteId === cfg.siteId && store.catalog?.targets.find((t) => t.name === cfg.target.name)?.id === m.targetId && store.catalog?.satellites[m.satelliteIndex]?.name === cfg.satellite.name)?.id;
    this.grid.replaceChildren(
      ...CARDS.filter((c) => this.kind === 'all' || c.kind.includes(this.kind)).map((c) =>
        h(
          'button',
          { class: 'lib-card' + (c.id === now ? ' on' : ''), 'data-id': c.id, onclick: () => this.pick(c) },
          picture(c.art),
          h('div', { class: 'lib-text' }, h('b', { text: c.name }), c.id === now ? h('em', { text: '当前' }) : null, h('p', { text: c.text }), h('span', { text: c.route }), h('time', { text: c.time })),
        ),
      ),
    );
  }

  private pick(c: Card) {
    if (store.tm?.phase !== 'PRELAUNCH') return;
    this.queued = c.start ?? null;
    store.configure(c.config);
    this.dialog.close();
    this.onPick(c.name, !!c.start);
  }
}
