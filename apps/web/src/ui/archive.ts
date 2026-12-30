/** 飞行存档：在轨状态保存在本机浏览器，可随时载入继续飞行。 */
import type { Telemetry } from '@rocket-up/core';
import { BODIES, R_EARTH } from '@rocket-up/core';
import { store } from '../net';
import type { World } from '../scene/world';
import { h, group, note, f, fmtMet } from './dom';
import { sanitize, snapshot } from './tools';

const KEY = 'rocket-up-flights';
const MAX = 12;
const AUTO_PERIOD = 30e3;
const AUTO = 'auto';

export interface Flight {
  id: string;
  name: string;
  at: number;
  craft: string;
  where: string;
  met: number;
  thumb?: string;
  config: unknown;
  state: unknown;
}

const text = (v: unknown, d = '') => (typeof v === 'string' ? v.slice(0, 80) : d);

/** 本地存储可能被改动：丢弃结构不完整的条目，状态本身在载入时由仿真逐项校验。 */
export function parseFlights(raw: string | null): Flight[] {
  let list: unknown;
  try {
    list = JSON.parse(raw ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: Flight[] = [];
  for (const x of list as Record<string, unknown>[]) {
    if (!x || typeof x !== 'object' || typeof x.id !== 'string' || seen.has(x.id) || !x.state || typeof x.state !== 'object') continue;
    if (!Number.isFinite(x.at) || !Number.isFinite(x.met) || !sanitize(x.config)) continue;
    seen.add(x.id);
    const thumb = typeof x.thumb === 'string' && /^data:image\/(jpeg|png);base64,[\w+/=]+$/.test(x.thumb) ? x.thumb : undefined;
    out.push({ id: x.id.slice(0, 40), name: text(x.name) || '未命名', at: x.at as number, met: x.met as number, craft: text(x.craft), where: text(x.where), thumb, config: x.config, state: x.state });
  }
  return out.slice(0, MAX + 1);
}

/** 存档条目里的位置说明 */
export function whereText(tm: Telemetry): string {
  const L = tm.lunar, S = tm.sat;
  if (L) return L.phase === 'LANDED' ? BODIES[L.body].ground : L.phase === 'ORBIT' ? `${BODIES[L.body].orbit} ${f(L.hp / 1000, 0)} × ${f(L.ha / 1000, 0)} km` : '接近月球';
  if (!S) return '';
  if (S.el.e >= 1 || S.el.ha < 0) return `逃逸飞行，距地心 ${f((S.alt + R_EARTH) / 1e7, 1)} 万 km`;
  if (tm.transfer && tm.transfer.stage !== 'parking') return `奔月途中，高度 ${f(S.alt / 1e7, 1)} 万 km`;
  return `${f(S.el.hp / 1000, 0)} × ${f(S.el.ha / 1000, 0)} km · ${f(S.el.i, 1)}°`;
}

export class Archive {
  flights = parseFlights(read());
  private names = new Map<string, string>();
  private lastAuto = performance.now();
  /** 「上次飞行」是否由当前这次飞行写入 */
  private own = false;
  private flightNo = 0;
  onChange = () => {};
  notify: (m: string, calm?: boolean) => void = () => {};

  constructor(private world: World) {
    store.on('saved', () => void this.receive());
    store.on('reset', () => {
      this.own = false;
      this.flightNo++;
    });
    store.on('lost', () => this.rescue());
    document.addEventListener('visibilitychange', () => document.hidden && this.auto());
  }

  save(name: string) {
    const id = 'f' + Date.now().toString(36);
    this.names.set(id, name.trim().slice(0, 24));
    store.send({ type: 'save', key: id });
  }

  /** 飞行中定时更新「上次飞行」 */
  update(tm: Telemetry) {
    if (tm.sat && performance.now() - this.lastAuto > AUTO_PERIOD) this.auto();
  }
  private auto() {
    if (!store.tm?.sat || store.replay) return;
    this.lastAuto = performance.now();
    store.send({ type: 'save', key: AUTO });
  }

  private async receive() {
    const m = store.saved;
    if (!m?.key) return;
    const auto = m.key === AUTO;
    const name = this.names.get(m.key);
    this.names.delete(m.key);
    if (!auto && name === undefined) return;
    if (!m.state) {
      if (!auto) this.notify(m.error ?? '暂时不能存档');
      return;
    }
    const tm = store.tm;
    if (!tm?.sat || !store.config) return;
    const craft = store.config.satellite.name.split(' ')[0];
    const flight: Flight = { id: m.key, name: auto ? '上次飞行' : name || `${craft} ${this.flights.filter((x) => x.id !== AUTO).length + 1}`, at: Date.now(), craft, where: whereText(tm), met: tm.t, config: snapshot(), state: m.state };
    const no = this.flightNo;
    if (!document.hidden) flight.thumb = await this.thumbnail();
    else flight.thumb = this.flights.find((x) => x.id === AUTO)?.thumb;
    // 截图期间换了任务，不能再用旧任务覆盖「上次飞行」
    if (auto && no !== this.flightNo) return;
    const rest = this.flights.filter((x) => x.id !== flight.id);
    if (!auto && rest.filter((x) => x.id !== AUTO).length >= MAX) return this.notify(`最多保存 ${MAX} 个存档，请先删除不需要的`);
    const stored = this.write([flight, ...rest]);
    if (auto) this.own = stored;
    if (stored && !auto) this.notify(`已存档：${flight.name}`, true);
  }

  private thumbnail(): Promise<string | undefined> {
    if (this.world.capture) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const hook = (gl: HTMLCanvasElement) => {
        clearTimeout(timer);
        const c = document.createElement('canvas');
        c.width = 192;
        c.height = 108;
        const k = Math.max(c.width / gl.width, c.height / gl.height);
        const g = c.getContext('2d')!;
        g.imageSmoothingQuality = 'high';
        g.drawImage(gl, (c.width - gl.width * k) / 2, (c.height - gl.height * k) / 2, gl.width * k, gl.height * k);
        resolve(c.toDataURL('image/jpeg', 0.72));
      };
      const timer = setTimeout(() => {
        if (this.world.capture === hook) this.world.capture = null;
        resolve(undefined);
      }, 1500);
      this.world.capture = hook;
    });
  }

  load(id: string) {
    const x = this.flights.find((k) => k.id === id);
    const config = x && sanitize(x.config);
    if (!x || !config) return this.notify('存档内容已损坏，无法载入');
    if (!store.send({ type: 'restore', config, state: x.state })) this.notify('连接中断，存档没有载入，恢复后请重试');
  }

  /** 断线太久，服务端已放弃原会话：在轨飞行从自动存档继续，否则保留任务设置 */
  private rescue() {
    const tm = store.latest()!;
    const paused = !store.running && !store.replay;
    const x = this.own && tm.sat && tm.phase !== 'FAILED' ? this.flights.find((k) => k.id === AUTO) : null;
    if (x) {
      this.load(AUTO);
      if (paused) store.send({ type: 'control', action: 'pause' });
      this.notify(`连接中断过久，已从 ${fmtMet(x.met).split('.')[0]} 的自动存档继续`, true);
      return;
    }
    const config = sanitize(snapshot());
    if (config) store.send({ type: 'configure', config });
    if (tm.phase !== 'PRELAUNCH') this.notify('连接中断过久，这次飞行没有保留下来，任务设置已恢复');
  }
  rename(id: string, name: string) {
    this.write(this.flights.map((x) => (x.id === id ? { ...x, name: name.trim().slice(0, 24) || x.name } : x)));
  }
  remove(id: string) {
    this.write(this.flights.filter((x) => x.id !== id));
  }

  private write(list: Flight[]) {
    list = [...list].sort((a, b) => +(b.id === AUTO) - +(a.id === AUTO) || b.at - a.at);
    try {
      localStorage.setItem(KEY, JSON.stringify(list));
    } catch {
      this.notify('浏览器存储空间不足，存档没有保存');
      return false;
    }
    this.flights = list;
    this.onChange();
    return true;
  }
}

function read() {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** 需要再按一次才执行的按钮 */
function confirmButton(cls: string, label: string, ask: () => string | null, run: () => void) {
  const b = h('button', { class: cls, text: label });
  let timer = 0;
  b.addEventListener('click', () => {
    const q = ask();
    if (!q || timer) {
      clearTimeout(timer);
      timer = 0;
      b.textContent = label;
      return run();
    }
    b.textContent = q;
    b.classList.add('asking');
    timer = window.setTimeout(() => {
      timer = 0;
      b.textContent = label;
      b.classList.remove('asking');
    }, 4000);
  });
  return b;
}

export function archivePanel(get: () => Archive, close: () => void) {
  let draft = '';
  return {
    title: '飞行存档',
    render() {
      const a = get();
      const root = h('div');
      if (store.tm?.sat) {
        const name = h('input', { type: 'text', maxlength: 24, value: draft, placeholder: '存档名称，可不填', 'aria-label': '存档名称' });
        name.addEventListener('input', () => (draft = name.value));
        const save = () => {
          a.save(name.value);
          draft = name.value = '';
        };
        name.addEventListener('keydown', (e) => e.key === 'Enter' && save());
        root.append(group('保存当前飞行', h('div', { class: 'save-row' }, name, h('button', { class: 'btn go', text: '存档', onclick: save }))));
      }
      const list = a.flights.map((x) => {
        const auto = x.id === AUTO;
        const title = auto ? h('b', { text: x.name }) : h('input', { type: 'text', maxlength: 24, value: x.name, 'aria-label': '存档名称' });
        if (title instanceof HTMLInputElement) {
          title.addEventListener('change', () => a.rename(x.id, title.value));
          title.addEventListener('keydown', (e) => e.key === 'Enter' && title.blur());
        }
        return h(
          'li',
          {},
          x.thumb ? h('img', { src: x.thumb, alt: '', width: 192, height: 108 }) : h('div', { class: 'no-thumb' }),
          h(
            'div',
            { class: 'flight-text' },
            title,
            h('span', { text: `${x.craft} · ${x.where}` }),
            h('span', { text: `T+${fmtMet(x.met).replace(/^T?\+/, '').split('.')[0]} · ${auto ? '自动保存于 ' : ''}${new Date(x.at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` }),
          ),
          h(
            'div',
            { class: 'flight-actions' },
            confirmButton('btn secondary', '继续飞行', () => (store.tm && !['PRELAUNCH', 'FAILED'].includes(store.tm.phase) ? '放弃当前任务并载入？' : null), () => {
              a.load(x.id);
              close();
            }),
            confirmButton('btn ghost', '删除', () => '确认删除？', () => a.remove(x.id)),
          ),
        );
      });
      root.append(group('本机存档', list.length ? h('ul', { class: 'flights' }, ...list) : note('还没有存档。航天器入轨后可以随时保存。')));
      root.append(note('飞行中每 30 秒自动更新「上次飞行」。存档只保存在这台设备的浏览器里，清除网站数据会一并删除。'));
      return root;
    },
    stale: (() => {
      let sig = '';
      return (tm: Telemetry) => {
        const now = String(!!tm.sat);
        const changed = sig !== '' && sig !== now;
        sig = now;
        return changed;
      };
    })(),
  };
}
