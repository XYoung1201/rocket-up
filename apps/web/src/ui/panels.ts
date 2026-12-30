/** 工具区与任务概览共用位置。切换工具不遮挡桌面取景框。 */
import type { AttMode, ControlLaw, EnvOptions, ManeuverRequest, Telemetry, AdcsSettings } from '@rocket-up/core';
import { defaultAdcsSettings, DEG, RAD, MU_EARTH, R_EARTH, G0, ATT_MODE_NAMES, MISSION_PRESETS, rvToElements, FUELS, CYCLES, buildLauncherSpec, LAUNCHER_PRESETS, canRecover, lunarWindows, hohmannWindow, PLANETS } from '@rocket-up/core';
import type { LauncherConfig, FuelId, EngineCycle, StageConfig, CompanionSpec } from '@rocket-up/core';
import { deck, PHASE_NAMES, type MusicPhase } from './audio';
import { saveLocal, hasSaved, clearSaved, copyShareLink } from './tools';
import { store } from '../net';
import { LIVERIES } from '../scene/livery';
import type { World, ViewOptions } from '../scene/world';
import { h, group, field, note, seg, chips, markChip, toggle, range, select, num, f, fmtDur } from './dom';
import { Chart } from './chart';
import { CLIMATE_NAMES, type ClimateMode } from './climate';
import { COMP_COLORS } from './colors';
import { Archive, archivePanel } from './archive';
import { reportPanel } from './report';
import { Leap, moonStart, shipKind, shipPanel } from './ship';

interface Panel {
  title: string;
  render(): HTMLElement;
  update?(tm: Telemetry): void;
  /** 返回 true 表示需要因状态变化整体重绘 */
  stale?(tm: Telemetry): boolean;
}

export class Flyout {
  private el = document.getElementById('flyout')!;
  private title = document.getElementById('flyTitle')!;
  private body = document.getElementById('flyBody')!;
  private entries = document.querySelectorAll<HTMLButtonElement>('button[data-panel]');
  cur: string | null = null;
  private panels: Record<string, Panel>;
  private lastUpdate = 0;
  private origin: HTMLButtonElement | null = null;

  leap = new Leap(() => {});
  archive: Archive;
  constructor(world: World) {
    this.archive = new Archive(world);
    this.archive.onChange = () => this.cur === 'archive' && !this.body.querySelector('.asking') && !this.body.contains(document.activeElement?.closest('input') ?? null) && this.refresh();
    this.panels = {
      mission: missionPanel(),
      rocket: rocketPanel(),
      orbit: orbitPanel(),
      attitude: attitudePanel(),
      companions: companionsPanel(),
      ship: shipPanel(() => this.leap),
      archive: archivePanel(() => this.archive, () => this.close()),
      view: viewPanel(world),
      report: reportPanel(world, () => this.close()),
    };
    this.entries.forEach((b) =>
      b.addEventListener('click', () => {
        if (this.cur === b.dataset.panel) this.close();
        else {
          this.origin = b;
          this.open(b.dataset.panel!);
        }
      }),
    );
    document.getElementById('flyClose')!.addEventListener('click', () => this.close());
    for (const e of ['config', 'plan'])
      store.on(e, () => {
        if (e === 'plan' && this.cur !== 'mission' && this.cur !== 'rocket') return;
        this.refresh();
      });
  }

  open(id: string) {
    if (!this.panels[id]) return;
    if (this.cur !== id) this.body.scrollTop = 0;
    this.cur = id;
    document.body.classList.add('tool-open');
    this.entries.forEach((b) => b.setAttribute('aria-expanded', String(id === b.dataset.panel)));
    this.el.classList.remove('hidden');
    this.refresh();
    document.getElementById('flyClose')!.focus({ preventScroll: true });
  }
  close() {
    if (!this.cur) return;
    this.cur = null;
    this.el.classList.add('hidden');
    this.body.replaceChildren();
    document.body.classList.remove('tool-open');
    this.entries.forEach((b) => b.setAttribute('aria-expanded', 'false'));
    this.origin?.focus({ preventScroll: true });
    this.origin = null;
  }
  refresh() {
    if (!this.cur) return;
    const p = this.panels[this.cur];
    this.title.textContent = p.title;
    const scroll = this.body.scrollTop;
    this.body.replaceChildren(p.render());
    this.body.scrollTop = scroll;
    if (store.tm) p.update?.(store.tm);
  }
  /** 遥测驱动的轻量刷新（≈5 Hz）；阶段跨越时整体重绘 */
  tick(tm: Telemetry) {
    if (!this.cur) return;
    const p = this.panels[this.cur];
    if (p.stale?.(tm) && !this.body.contains(document.activeElement)) return this.refresh();
    const now = performance.now();
    if (now - this.lastUpdate < 200) return;
    this.lastUpdate = now;
    p.update?.(tm);
  }
}

const phaseIs = (...p: string[]) => !!store.tm && p.includes(store.tm.phase);
const preLaunch = () => !store.tm || store.tm.phase === 'PRELAUNCH';

/** 追踪阶段的“粗粒度状态签名”，变化时面板重绘 */
function stateSig(tm: Telemetry) {
  return `${tm.phase}|${tm.sat ? 1 : 0}`;
}

/* ================= 任务 ================= */
function missionPanel(): Panel {
  let sub: 'config' | 'plan' = 'config';
  let sig = '';
  const planBox = h('div');
  function planNote() {
    const p = store.plan;
    if (store.planning) return note('正在计算弹道…');
    if (!p) return note('暂无弹道数据');
    if (!p.success) return h('div', { class: 'note bad', text: p.message });
    return h('div', { class: 'note', text: `发射方位 ${f(p.azimuthDeg, 2)}°　可用 Δv ${f(p.dvBudget, 0)} m/s` });
  }
  function configView() {
    const cfg = store.config,
      cat = store.catalog;
    if (!cfg || !cat) return note('等待后端…');
    const locked = !preLaunch();
    const wrap = h('div');
    const satIdx = Math.max(
      0,
      cat.satellites.findIndex((s) => s.name === cfg.satellite.name),
    );
    const tgt = cat.targets.find((t) => t.name === cfg.target.name);
    const customRocket = !cat.launchers.some((l) => l.id === cfg.launcher.id && l.name === cfg.launcher.name);
    const launcher = select(
      [...cat.launchers.map((l): [string, string] => [l.id, l.name]), ...(customRocket ? [[cfg.launcher.id, cfg.launcher.name + '（自定义）'] as [string, string]] : [])],
      cfg.launcher.id,
      (v) => store.configure({ launcherId: v }),
      locked,
    );
    const payload = select(
      cat.satellites.map((s) => [String(s.index), `${s.name} · ${s.mass} kg`]),
      String(satIdx),
      (v) => store.configure({ satelliteIndex: +v }),
      locked,
    );
    const target = select(
      [...cat.targets.map((t): [string, string] => [t.id, t.name]), ['custom', '自定义轨道']],
      tgt?.id ?? 'custom',
      (id) => {
        if (id === 'custom') {
          custom.hidden = false;
          custom.querySelector('input')?.focus();
        } else store.configure({ targetId: id });
      },
      locked,
    );
    const custom = targetEditor(locked);
    custom.hidden = !!tgt;
    const launchSite = select(
      cat.sites.map((s) => [s.id, s.name]),
      cfg.siteId,
      (v) => store.configure({ siteId: v }),
      locked,
    );
    const countdown = range(
      10,
      120,
      5,
      cfg.countdown,
      (v) => v + ' s',
      (v) => store.configure({ countdown: v }),
    );
    countdown.querySelector('input')!.disabled = locked;
    const preset = MISSION_PRESETS.find(
      (m) => m.launcherId === cfg.launcher.id && m.siteId === cfg.siteId && m.targetId === tgt?.id && m.satelliteIndex === satIdx,
    );
    const presets = chips(
      MISSION_PRESETS.map((m): [string, string, string] => [m.id, m.name, m.desc]),
      preset?.id ?? null,
      (id) => {
        const m = MISSION_PRESETS.find((x) => x.id === id)!;
        store.configure({ launcherId: m.launcherId, satelliteIndex: m.satelliteIndex, siteId: m.siteId, targetId: m.targetId });
      },
    );
    presets.querySelectorAll('button').forEach((b) => (b.disabled = locked));
    if (!locked) presets.append(h('button', { class: 'chip more', text: '打开任务库', onclick: () => document.getElementById('libraryBtn')!.click() }));
    const status = h('div', { class: 'note', text: hasSaved() ? '本机已有存档，下次打开自动恢复。' : '保存后，下次打开自动恢复这套配置。' });
    const archive = h(
      'div',
      { class: 'button-row' },
      h('button', {
        class: 'btn ghost',
        text: '保存到本机',
        onclick: () => {
          saveLocal();
          status.textContent = '已保存。下次打开自动恢复这套配置。';
        },
      }),
      h('button', {
        class: 'btn ghost',
        text: '复制分享链接',
        onclick: () => void copyShareLink().then((m) => (status.textContent = m)),
      }),
      h('button', {
        class: 'btn ghost',
        text: '清除存档',
        onclick: () => {
          clearSaved();
          status.textContent = '存档已清除，下次打开使用默认配置。';
        },
      }),
    );
    wrap.append(
      group('典型任务', presets),
      group('飞行器', field('运载火箭', launcher), field('有效载荷', payload)),
      group(
        '发射计划',
        field('发射场', launchSite),
        field('目标轨道', target),
        custom,
        field('发射时刻 · UTC', epochInput(cfg.launchEpochMs, locked)),
        field('倒计时', countdown),
      ),
      ...(cfg.target.transfer ? [windowView(locked)] : []),
      h(
        'details',
        { class: 'advanced' },
        h('summary', { text: '仿真参数' }),
        field(
          '随机种子',
          num(cfg.seed, 1, (v) => store.configure({ seed: Math.round(v) }), 0, undefined, locked),
        ),
      ),
      ...(locked ? [] : [injectEditor()]),
      group('存档与分享', archive, status),
    );
    if (locked) wrap.prepend(note('任务已启动，复位后可编辑。'));
    return wrap;
  }
  function targetEditor(locked: boolean) {
    const t = store.config!.target;
    const v = { ...t };
    const box = h('div', { style: 'display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:8px' });
    const mk = (label: string, key: 'perigeeAlt' | 'apogeeAlt' | 'inc', step: number) =>
      h(
        'div',
        {},
        h('div', { style: 'font-size:11px;color:var(--muted)', text: label }),
        num(t[key], step, (x) => (v[key] = x), undefined, undefined, locked),
      );
    box.append(mk('近地点 km', 'perigeeAlt', 10), mk('远地点 km', 'apogeeAlt', 10), mk('倾角 °', 'inc', 0.1));
    box.querySelectorAll('input').forEach((i, k) => {
      i.setAttribute('aria-label', ['近地点 km', '远地点 km', '倾角 °'][k]);
      i.required = true;
      i.min = '0';
      i.max = k === 2 ? '180' : '1000000';
      i.step = 'any';
    });
    const apply = h('button', {
      class: 'btn ghost',
      text: '应用自定义轨道',
      disabled: locked,
      style: 'margin-top:6px;width:100%',
    });
    apply.addEventListener('click', () => {
      for (const i of box.querySelectorAll('input')) if (!i.reportValidity()) return;
      if (v.apogeeAlt < v.perigeeAlt) [v.apogeeAlt, v.perigeeAlt] = [v.perigeeAlt, v.apogeeAlt];
      store.configure({ target: { ...v, name: `自定义 ${v.perigeeAlt}×${v.apogeeAlt} km` } });
    });
    return h('div', {}, box, locked ? null : apply);
  }

  /** 跳过上升段，直接把卫星放到任意轨道，专注轨道与姿态练习。 */
  function injectEditor() {
    if (shipKind() === 'lanyue')
      return h('details', { class: 'advanced', open: true }, h('summary', { text: '直接环绕月球或行星' }), moonStart());
    const t = store.config!.target;
    const v = { hp: t.perigeeAlt, ha: t.apogeeAlt, inc: t.inc, raan: 0 };
    const box = h('div', { style: 'display:grid;grid-template-columns:repeat(4,1fr);gap:6px' });
    const labels: [keyof typeof v, string, number, number][] = [
      ['hp', '近地点 km', 160, 400000],
      ['ha', '远地点 km', 160, 400000],
      ['inc', '倾角 °', 0, 180],
      ['raan', '升交点 °', 0, 360],
    ];
    for (const [k, label, lo, hi] of labels) {
      const input = num(v[k], k === 'inc' || k === 'raan' ? 0.1 : 10, (x) => (v[k] = x), lo, hi);
      input.setAttribute('aria-label', label);
      input.step = 'any';
      input.required = true;
      box.append(h('div', {}, h('div', { style: 'font-size:11px;color:var(--muted)', text: label }), input));
    }
    const go = h('button', { class: 'btn ghost', text: '跳过发射，直接入轨', style: 'margin-top:6px;width:100%' });
    go.addEventListener('click', () => {
      for (const i of box.querySelectorAll('input')) if (!i.reportValidity()) return;
      store.command({ cmd: 'inject', hp: v.hp, ha: v.ha, inc: v.inc, raan: v.raan });
      document.getElementById('flyClose')?.click();
    });
    return h(
      'details',
      { class: 'advanced' },
      h('summary', { text: '直接入轨' }),
      note('跳过上升段，卫星在 T+0 以所选轨道分离，便于直接练习轨道机动与姿态控制。'),
      box,
      go,
    );
  }

  /** 转移任务的发射窗口：地月任务按轨道面对准月球抵达方向，行星任务按霍曼相位角。 */
  function windowView(locked: boolean) {
    const cfg = store.config!;
    const cat = store.catalog!;
    const site = cat.sites.find((s) => s.id === cfg.siteId)!;
    const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
    const box = h('div');
    // 倒计时结束才点火，窗口时刻对应点火时刻。
    const lead = cfg.countdown * 1000;
    if (cfg.target.transfer === 'moon') {
      const res = lunarWindows(cfg.launchEpochMs + lead, site, cfg.target.inc, 3);
      const ok = Math.abs(res.betaNow) <= 1.5;
      box.append(
        h('div', { class: ok ? 'note' : 'note bad', text: ok ? `当前发射时刻在窗口内：月球抵达方向偏离停泊轨道面 ${res.betaNow.toFixed(2)}°。` : `当前发射时刻不在窗口内：月球抵达方向偏离停泊轨道面 ${res.betaNow.toFixed(1)}°，中途修正需要更多推进剂。` }),
      );
      const list = h('div', { class: 'window-list' });
      for (const w of res.windows.slice(0, 4)) {
        const b = h('button', { class: 'btn ghost window-item', disabled: locked });
        b.append(h('span', { text: fmt(w.bestMs) + ' UTC' }), h('small', { text: `窗口 ${Math.round((w.endMs - w.startMs) / 60e3)} min · 偏差 ${w.betaDeg.toFixed(2)}°` }));
        b.addEventListener('click', () => store.configure({ launchEpochMs: w.bestMs - lead }));
        list.append(b);
      }
      if (!res.windows.length) list.append(note('未来 3 天内没有窗口，可调整发射日期或倾角。'));
      box.append(list, note('点选窗口会把发射时刻设到窗口中心（已扣除倒计时）。停泊轨道滑行约一圈后 TLI，飞行约 3.5–4.5 天，途中两次中途修正。'));
      return group('地月转移窗口', box);
    }
    const id = cfg.target.transfer!;
    const w = hohmannWindow(id, cfg.launchEpochMs + lead);
    const days = (w.nextMs - cfg.launchEpochMs - lead) / 864e5;
    const vInf = cfg.target.vInfKmS ?? w.vInf / 1000;
    box.append(
      h('div', { class: 'kv-grid' },
        ...[
          ['目标', PLANETS[id].name],
          ['霍曼飞行时间', `${w.tofDays.toFixed(0)} 天`],
          ['理想相位角', `${w.phaseIdeal.toFixed(1)}°`],
          ['当前相位角', `${w.phaseNow.toFixed(1)}°`],
          ['会合周期', `${(w.synodicDays / 30.44).toFixed(1)} 个月`],
          ['所需 C3', `${(vInf * vInf).toFixed(1)} km²/s²`],
        ].map(([k, v]) => h('div', {}, h('span', { text: k }), h('b', { text: v }))),
      ),
      h('div', { class: Math.abs(days) < 15 ? 'note' : 'note bad', text: Math.abs(days) < 15 ? `当前日期处于窗口附近（最佳日 ${fmt(w.nextMs).slice(0, 10)}）。` : `下一窗口：${fmt(w.nextMs).slice(0, 10)}（${days.toFixed(0)} 天后）。窗口外发射仍会逃逸，但到不了目标行星。` }),
    );
    const go = h('button', { class: 'btn ghost', text: '把发射日期设到窗口', disabled: locked || Math.abs(days) < 0.5, style: 'width:100%;margin-top:6px' });
    go.addEventListener('click', () => store.configure({ launchEpochMs: w.nextMs - lead }));
    const vin = num(+vInf.toFixed(2), 0.05, (x) => store.configure({ target: { ...cfg.target, vInfKmS: x } }), 0.5, 20, locked);
    box.append(go, field('双曲剩余速度 v∞ · km/s', vin));
    return group('行星际窗口', box);
  }

  function epochInput(ms: number, locked: boolean) {
    const d = new Date(ms);
    const iso = d.toISOString().slice(0, 16);
    const i = h('input', { type: 'datetime-local', value: iso, disabled: locked });
    i.addEventListener('change', () => {
      const t = Date.parse(i.value + 'Z');
      if (isFinite(t)) store.configure({ launchEpochMs: t });
    });
    return i;
  }

  function planView() {
    const p = store.plan;
    const wrap = h('div');
    if (p?.profile?.length) {
      wrap.append(h('p', { class: 'plan-copy', text: p.message }));
      const cv = h('canvas', { style: 'width:100%;height:190px;display:block;margin-top:8px' });
      wrap.append(group('预计上升轨迹'), cv);
      const chart = new Chart(cv);
      requestAnimationFrame(() =>
        chart.draw([
          { name: '高度', unit: 'km', color: '#81bafa', data: p.profile.map((x) => [x.t, x.alt / 1000]) },
          { name: '惯性速度', unit: 'm/s', color: '#ffc266', data: p.profile.map((x) => [x.t, x.vel]), axis: 1 },
        ]),
      );
      const cv2 = h('canvas', { style: 'width:100%;height:150px;display:block;margin-top:8px' });
      wrap.append(cv2);
      const c2 = new Chart(cv2);
      requestAnimationFrame(() =>
        c2.draw([
          { name: '动压', unit: 'kPa', color: '#ff7a3c', data: p.profile.map((x) => [x.t, x.q / 1000]) },
          { name: '过载', unit: 'g', color: '#9b8cff', data: p.profile.map((x) => [x.t, x.accel]), axis: 1 },
        ]),
      );
    }
    return wrap;
  }

  return {
    title: '任务设置',
    render() {
      sig = store.tm ? stateSig(store.tm) : '';
      const content = h('div');
      const show = () => content.replaceChildren(sub === 'config' ? configView() : h('div', {}, planBox, planView()));
      show();
      planBox.replaceChildren(planNote());
      return h(
        'div',
        {},
        seg(
          [
            ['config', '发射参数'],
            ['plan', '弹道预览'],
          ],
          sub,
          (v) => ((sub = v), show()),
        ),
        content,
      );
    },
    stale: (tm) => stateSig(tm) !== sig,
  };
}

/* ================= 火箭 ================= */
/** 构型编辑：级数、燃料、发动机、推进剂、助推器与名称，实时估算推重比与理想 Δv。 */
function builder(L: LauncherConfig, locked: boolean) {
  const d = structuredClone(L);
  const wrap = h('div');
  const summary = h('div', { class: 'note' });
  const body = h('div');
  const fuels = Object.keys(FUELS) as FuelId[];
  const cyclesFor = (fuel: FuelId) => (Object.keys(CYCLES) as EngineCycle[]).filter((c) => (fuel === 'solid' ? c === 'solid' : c !== 'solid' && c in FUELS[fuel].ispVac));
  const numField = (label: string, value: number, step: number, set: (v: number) => void, lo: number, hi: number) => {
    const i = num(value, step, (v) => (set(v), estimate()), lo, hi, locked);
    i.step = 'any';
    return h('div', {}, h('div', { class: 'mini-label', text: label }), i);
  };
  const engineRow = (
    o: { fuel: FuelId; cycle: EngineCycle; engines: number; thrustVacPerEngine: number; propellant: number; diameter?: number },
    title: string,
    extra?: Node,
  ) => {
    const fuel = select(fuels.map((k) => [k, FUELS[k].name]), o.fuel, (v) => {
      o.fuel = v as FuelId;
      if (!cyclesFor(o.fuel).includes(o.cycle)) o.cycle = cyclesFor(o.fuel)[0];
      draw();
    }, locked);
    const cycle = select(cyclesFor(o.fuel).map((k) => [k, CYCLES[k].name]), o.cycle, (v) => ((o.cycle = v as EngineCycle), estimate()), locked || o.fuel === 'solid');
    return h(
      'div',
      { class: 'build-card' },
      h('div', { class: 'build-head' }, h('b', { text: title }), extra ?? ''),
      h('div', { class: 'build-grid two' }, fuel, cycle),
      h(
        'div',
        { class: 'build-grid' },
        numField('发动机', o.engines, 1, (v) => (o.engines = Math.round(v)), 1, 33),
        numField('单台推力 kN', o.thrustVacPerEngine / 1000, 10, (v) => (o.thrustVacPerEngine = v * 1000), 2, 10000),
        numField('推进剂 t', o.propellant / 1000, 1, (v) => (o.propellant = v * 1000), 0.1, 2000),
        numField('直径 m', o.diameter ?? d.diameter, 0.1, (v) => (o.diameter = v), 0.6, 8),
      ),
    );
  };
  function estimate() {
    try {
      const sp = buildLauncherSpec(d);
      const pay = (store.config?.satellite.dryMass ?? 0) + (store.config?.satellite.propellant ?? 0);
      const m0 = sp.liftoffMass + pay;
      const s0 = sp.stages[0],
        b = sp.boosters;
      const tSl = s0.thrustVac * (s0.ispSl / s0.ispVac) + (b ? b.count * b.thrustVac * (b.ispSl / b.ispVac) : 0);
      const twr = tSl / (m0 * G0);
      // 理想 Δv：助推器与芯一级并联段 + 其余串联级。
      let m = m0,
        dv = 0;
      sp.stages.forEach((st, i) => {
        if (i === 0 && b) {
          const tb = Math.min(b.burnTime, st.burnTime);
          const used = (b.count * b.mdot + st.mdot) * tb;
          const isp = (b.count * b.thrustVac + st.thrustVac) / ((b.count * b.mdot + st.mdot) * G0);
          dv += isp * G0 * Math.log(m / (m - used));
          m -= used + b.count * b.dryMass;
          const rest = st.propellant - st.mdot * tb;
          dv += st.ispVac * G0 * Math.log(m / (m - rest));
          m -= rest + st.dryMass;
        } else {
          dv += st.ispVac * G0 * Math.log(m / (m - st.propellant));
          m -= st.propellant + st.dryMass;
        }
        if (i === sp.stages.length - 1) m += st.dryMass;
      });
      const ok = twr >= 1.15 && dv >= 9300;
      summary.className = 'note' + (ok ? '' : ' bad');
      summary.innerHTML = `起飞质量 <b>${f(m0 / 1000, 1)} t</b>　起飞推重比 <b>${f(twr, 2)}</b>　理想 Δv <b>${f(dv, 0)} m/s</b><br>${
        twr < 1.15 ? '推重比不足 1.15，无法离台。' : dv < 9300 ? '理想 Δv 低于近地轨道所需的约 9.3 km/s。' : '构型可行，应用后由弹道规划确认能否入轨。'
      }`;
    } catch {
      summary.textContent = '参数无效';
    }
  }
  function draw() {
    const nameInput = h('input', { type: 'text', value: d.name, maxlength: 32, disabled: locked });
    nameInput.addEventListener('change', () => (d.name = nameInput.value.trim() || d.name));
    const stageCount = chips(
      ['1', '2', '3', '4'].map((k): [string, string] => [k, k + ' 级']),
      String(d.stages.length),
      (v) => {
        const n = +v;
        while (d.stages.length < n) {
          const last = d.stages[d.stages.length - 1];
          const next: StageConfig = { ...last, name: `第 ${d.stages.length + 1} 级`, propellant: last.propellant * 0.3, engines: 1, thrustVacPerEngine: last.thrustVacPerEngine * 0.3, restarts: 2, diameter: Math.max(1, (last.diameter ?? d.diameter) * 0.8) };
          if (next.fuel === 'solid') next.fuel = 'hypergolic', (next.cycle = 'gas');
          delete next.dryMass;
          d.stages.push(next);
        }
        d.stages.length = n;
        draw();
      },
    );
    const bType = chips(
      [
        ['none', '无助推'],
        ['solid', '固体助推'],
        ['liquid', '液体助推'],
      ],
      !d.boosters ? 'none' : d.boosters.fuel === 'solid' ? 'solid' : 'liquid',
      (v) => {
        if (v === 'none') d.boosters = null;
        else if (v === 'solid') d.boosters = { count: d.boosters?.count ?? 4, fuel: 'solid', cycle: 'solid', engines: 1, thrustVacPerEngine: 950e3, propellant: 38000, diameter: 2 };
        else d.boosters = { count: d.boosters?.count ?? 4, fuel: 'kerolox', cycle: 'staged', engines: 2, thrustVacPerEngine: 1200e3, propellant: 90000, diameter: 3 };
        draw();
      },
    );
    const bCount = d.boosters
      ? chips(
          ['2', '3', '4', '6', '8'].map((k): [string, string] => [k, '× ' + k]),
          String(d.boosters.count),
          (v) => ((d.boosters!.count = +v), draw()),
        )
      : null;
    body.replaceChildren(
      group('名称', nameInput),
      group('级数', stageCount),
      ...d.stages.map((st, i) => engineRow(st, `${i + 1}. ${st.name}`)),
      group('助推器', bType, bCount ?? ''),
      d.boosters ? engineRow(d.boosters, `助推器 × ${d.boosters.count}`) : '',
      group('箭体直径'),
      h('div', { class: 'build-grid two' }, numField('芯级直径 m', d.diameter, 0.1, (v) => (d.diameter = v), 1, 8), numField('整流罩长度 m', d.fairing.length, 0.5, (v) => (d.fairing.length = v), 3, 25)),
    );
    body.querySelectorAll<HTMLButtonElement>('.chips button').forEach((b) => (b.disabled = locked));
    estimate();
  }
  draw();
  const apply = h('button', { class: 'btn', text: '应用构型并重新规划', disabled: locked });
  apply.addEventListener('click', () => store.configure({ launcher: d }));
  const presets = select(
    [['', '从预设载入…'], ...LAUNCHER_PRESETS.map((p): [string, string] => [p.id, p.name])],
    '',
    (id) => {
      const p = LAUNCHER_PRESETS.find((x) => x.id === id);
      if (p) store.configure({ launcherId: p.id });
    },
    locked,
  );
  wrap.append(locked ? note('任务已启动，复位后可编辑构型。') : '', presets, body, summary, h('div', { class: 'button-row', style: 'grid-template-columns:1fr' }, apply));
  return wrap;
}

/** 芯一级回收方式。不满足条件时说明原因，不提供无效选项。 */
function recoveryGroup(L: LauncherConfig) {
  const locked = !preLaunch();
  const able = canRecover(L);
  const pick = chips(
    [
      ['none', '不回收'],
      ['rtls', '返场着陆', '分离后调头返回，落在发射场附近的场坪'],
      ['downrange', '下行着陆', '沿弹道下落，落在航程下方的回收船或场坪'],
    ],
    L.recovery ?? 'none',
    (v) => store.configure({ recovery: v === 'none' ? null : v }),
  );
  pick.querySelectorAll('button').forEach((b) => (b.disabled = locked || !able));
  const info = h('div', { class: 'note' });
  const r = store.plan?.recovery;
  if (!able) info.textContent = L.boosters ? '带助推器的构型不能回收：支腿与助推器安装位置重合。可在“构型编辑”中去掉助推器。' : '回收需要两级以上，且芯一级为液体发动机。';
  else if (!L.recovery) info.textContent = '芯一级分离后坠落。选择回收方式会预留部分推进剂，运载能力随之下降。';
  else if (store.planning || !r) info.textContent = '正在计算回收弹道…';
  else if (!r.success) {
    info.className = 'note bad';
    info.textContent = r.note;
  } else
    info.innerHTML = `落点 <b>${r.site.type === 'sea' ? '海上回收船' : '陆上场坪'}</b>，距发射场 <b>${f(r.site.downrangeKm, r.site.downrangeKm < 10 ? 1 : 0)} km</b><br>分离时推进剂 <b>${f(r.propAtSepKg / 1000, 1)} t</b>，着陆后剩余 <b>${f(r.fuelLeftKg / 1000, 1)} t</b><br>回收机动合计 <b>${f(r.totalDv, 0)} m/s</b>，分离后 <b>${f(r.flightTimeS / 60, 1)} min</b> 着陆`;
  return group('芯一级回收', pick, info);
}

/** 涂装只改外观，切换后画面立即更新，不重新规划弹道。 */
function liveryGroup(L: LauncherConfig) {
  const cur = L.livery ?? 'classic';
  const locked = !preLaunch();
  return group(
    '箭体涂装',
    h(
      'div',
      { class: 'liveries' },
      ...Object.values(LIVERIES).map((p) => {
        const b = h(
          'button',
          { class: 'livery' + (p.id === cur ? ' on' : ''), title: p.desc, disabled: locked, 'aria-pressed': String(p.id === cur) },
          h('i', { style: 'background:' + p.swatch }),
          h('span', { text: p.name }),
        );
        b.addEventListener('click', () => p.id !== cur && store.configure({ livery: p.id }));
        return b;
      }),
    ),
  );
}

function rocketPanel(): Panel {
  let sub: 'stack' | 'build' | 'limits' = 'stack';
  return {
    title: '运载火箭',
    render() {
      const L = store.config?.launcher;
      if (!L) return note('等待后端…');
      const content = h('div');
      const show = () => {
        content.replaceChildren();
        if (sub === 'build') {
          content.append(builder(L, !preLaunch()));
        } else if (sub === 'stack') {
          content.append(recoveryGroup(L), liveryGroup(L));
          const parts = group('各级参数');
          content.append(parts);
          if (L.boosters) {
            const b = L.boosters;
            content.append(
              stageCard(`助推器 ×${b.count}`, b.fuel, b.cycle, b.engines, b.thrustVacPerEngine, b.propellant, b.dryMass),
            );
          }
          L.stages.forEach((s) =>
            content.append(
              stageCard(s.name, s.fuel, s.cycle, s.engines, s.thrustVacPerEngine, s.propellant, s.dryMass, s.restarts),
            ),
          );
          content.append(
            h(
              'div',
              { class: 'mnv' },
              h('b', { text: '整流罩' }),
              h('span', { class: 'st', text: `${L.fairing.mass} kg` }),
              h('small', { text: `长 ${L.fairing.length} m · 直径 ${L.fairing.diameter} m` }),
              h('small', { text: '' }),
            ),
          );
        } else {
          content.append(
            group('飞行约束'),
            note(
              `最大动压限制 <b>${f(L.maxQ / 1000, 1)} kPa</b>：液体级在跨音速段自动节流。<br>最大轴向过载 <b>${f(L.maxG, 1)} g</b>：末段节流以保护载荷。`,
            ),
            group('制导方案'),
            note(
              '垂直上升 → 程序转弯（转弯角由规划器黄金分割搜索）→ 零攻角重力转弯 → 闭环线性正切预测校正制导（含偏航平面修正，入轨前 12 s 冻结）。目标近地点高于 450 km 时采用两次点火：先入 200 km 停泊轨道，远地点二次点火圆化。',
            ),
          );
        }
      };
      show();
      return h(
        'div',
        {},
        seg(
          [
            ['stack', '级间构型'],
            ['build', '构型编辑'],
            ['limits', '约束与制导'],
          ],
          sub,
          (v) => ((sub = v), show()),
        ),
        content,
      );
    },
  };
}
const FUEL_NAMES: Record<string, string> = {
  kerolox: '液氧煤油',
  hydrolox: '液氢液氧',
  methalox: '液氧甲烷',
  hypergolic: '常规推进剂',
  solid: '固体',
};
function stageCard(
  name: string,
  fuel: string,
  cycle: string,
  engines: number,
  thrust: number,
  prop: number,
  dry?: number,
  restarts?: number,
) {
  return h(
    'div',
    { class: 'mnv' },
    h('b', { text: name }),
    h('span', { class: 'st', text: FUEL_NAMES[fuel] ?? fuel }),
    h('small', { text: `${engines} × ${f(thrust / 1000, 0)} kN · ${CYCLES[cycle as EngineCycle]?.name ?? cycle}${restarts ? ` · 可再启动 ${restarts} 次` : ''}` }),
    h('small', { text: `${f(prop / 1000, 1)} t${dry ? ` / ${f(dry / 1000, 1)} t` : ''}` }),
  );
}

/* ================= 伴星 ================= */
function companionsPanel(): Panel {
  let rows: CompanionSpec[] | null = null;
  const live = h('div');
  const fromSat = (phase: number, name: string): CompanionSpec => {
    const el = store.tm?.sat?.el;
    if (!el) return { name, hp: 500, ha: 500, inc: 45, raan: 0, argp: 0, nu: phase };
    return { name, hp: Math.round(el.hp / 100) / 10, ha: Math.round(el.ha / 100) / 10, inc: +el.i.toFixed(2), raan: +el.raan.toFixed(2), argp: +el.argp.toFixed(2), nu: +(((el.nu + phase) % 360 + 360) % 360).toFixed(1) };
  };
  const current = (): CompanionSpec[] =>
    (store.tm?.companions ?? []).map((c) => {
      const el = rvToElements(c.r, c.v);
      const deg = (x: number) => +((x * RAD + 360) % 360).toFixed(2);
      return { name: c.name, hp: +c.hp.toFixed(1), ha: +c.ha.toFixed(1), inc: +c.inc.toFixed(2), raan: deg(el.raan), argp: deg(el.argp), nu: deg(el.nu) };
    });
  function table(): HTMLElement {
    const list = rows!;
    const wrap = h('div');
    list.forEach((c, i) => {
      const cell = (k: keyof CompanionSpec, label: string, lo: number, hi: number) => {
        const inp = num(c[k] as number, 1, (v) => ((c[k] as number) = v), lo, hi);
        inp.step = 'any';
        inp.setAttribute('aria-label', `${c.name} ${label}`);
        return h('div', {}, h('div', { class: 'mini-label', text: label }), inp);
      };
      const name = h('input', { type: 'text', value: c.name, maxlength: 16 });
      name.addEventListener('change', () => (c.name = name.value.trim() || c.name));
      const del = h('button', { class: 'icon', title: '移除', 'aria-label': '移除' + c.name, text: '×' });
      del.addEventListener('click', () => (list.splice(i, 1), redraw()));
      wrap.append(
        h(
          'div',
          { class: 'build-card' },
          h('div', { class: 'build-head' }, h('i', { class: 'swatch', style: `background:${COMP_COLORS[i]}` }), name, del),
          h('div', { class: 'build-grid three' }, cell('hp', '近地点 km', 160, 400000), cell('ha', '远地点 km', 160, 400000), cell('inc', '倾角 °', 0, 180), cell('raan', '升交点 °', -360, 360), cell('argp', '近地点幅角 °', -360, 360), cell('nu', '真近点角 °', -360, 360)),
        ),
      );
    });
    return wrap;
  }
  const body = h('div');
  function redraw() {
    const list = rows!;
    const add = (spec: () => CompanionSpec) =>
      h('button', {
        class: 'btn ghost',
        disabled: list.length >= 6,
        onclick: () => {
          list.push(spec());
          redraw();
        },
      });
    const same = add(() => fromSat(20 * (list.length + 1), `伴星 ${list.length + 1}`));
    same.textContent = '同轨伴飞';
    const rnd = add(() => {
      const hp = 300 + Math.round(Math.random() * 1200);
      return { name: `伴星 ${list.length + 1}`, hp, ha: hp + Math.round(Math.random() * 800), inc: Math.round(Math.random() * 980) / 10, raan: Math.round(Math.random() * 360), argp: Math.round(Math.random() * 360), nu: Math.round(Math.random() * 360) };
    });
    rnd.textContent = '随机轨道';
    const apply = h('button', { class: 'btn', text: '应用并同屏显示' });
    apply.addEventListener('click', () => {
      for (const i of body.querySelectorAll('input')) if (!i.reportValidity()) return;
      store.command({ cmd: 'companions', list: list.map((c) => ({ ...c, ha: Math.max(c.ha, c.hp) })) });
      rows = null;
    });
    const clear = h('button', { class: 'btn ghost', text: '清空' });
    clear.addEventListener('click', () => {
      list.length = 0;
      store.command({ cmd: 'companions', list: [] });
      redraw();
    });
    body.replaceChildren(
      note('最多 6 颗伴星，与主星在同一时钟下按 J2 与大气阻力外推。轨道全景、航迹地图同屏显示，下方实时给出相对距离。'),
      h('div', { class: 'button-row' }, same, rnd, clear),
      table(),
      h('div', { class: 'button-row', style: 'grid-template-columns:1fr' }, apply),
      group('实时对比'),
      live,
    );
  }
  return {
    title: '伴星对比',
    render() {
      if (!rows) rows = current();
      redraw();
      if (store.tm) this.update!(store.tm);
      return body;
    },
    update(tm) {
      const list = tm.companions ?? [];
      if (!list.length) {
        live.replaceChildren(note('尚未放置伴星。'));
        return;
      }
      live.replaceChildren(
        h(
          'table',
          { class: 'comp-table' },
          h('tr', {}, ...['', '高度 km', '近×远 km', '倾角', '相距 km'].map((t) => h('th', { text: t }))),
          ...list.map((c, i) =>
            h(
              'tr',
              {},
              h('td', {}, h('i', { class: 'swatch', style: `background:${COMP_COLORS[i]}` }), c.name),
              h('td', { text: f(c.alt, 0) }),
              h('td', { text: `${f(c.hp, 0)}×${f(c.ha, 0)}` }),
              h('td', { text: f(c.inc, 1) + '°' }),
              h('td', { text: c.range === null ? '—' : f(c.range, 0) }),
            ),
          ),
        ),
      );
    },
  };
}

/* ================= 轨道 ================= */
type MType = ManeuverRequest['type'];
function orbitPanel(): Panel {
  let mtype: MType = 'hohmann';
  const p = { alt: 600, inc: 42, r: 0, t: 5, n: 0, delay: 300 };
  let sig = '';
  let list = h('div');
  const preview = h('div', { class: 'note' });

  const estimate = (): { dv: number; text: string } => {
    const S = store.tm?.sat;
    if (!S) return { dv: 0, text: '' };
    const r1 = S.el.a;
    const v1 = Math.sqrt(MU_EARTH / r1);
    let dv = 0;
    switch (mtype) {
      case 'hohmann': {
        const r2 = R_EARTH + p.alt * 1000;
        dv =
          Math.abs(v1 * (Math.sqrt((2 * r2) / (r1 + r2)) - 1)) +
          Math.abs(Math.sqrt(MU_EARTH / r2) * (1 - Math.sqrt((2 * r1) / (r1 + r2))));
        break;
      }
      case 'circularize': {
        const ra = R_EARTH + S.el.ha,
          rp = R_EARTH + S.el.hp;
        dv = Math.sqrt(MU_EARTH / ra) - Math.sqrt((2 * MU_EARTH * rp) / (ra * (ra + rp)));
        break;
      }
      case 'raise_perigee': {
        const ra = R_EARTH + S.el.ha,
          rp = R_EARTH + S.el.hp,
          rp2 = R_EARTH + p.alt * 1000;
        dv = Math.abs(Math.sqrt((2 * MU_EARTH * rp2) / (ra * (ra + rp2))) - Math.sqrt((2 * MU_EARTH * rp) / (ra * (ra + rp))));
        break;
      }
      case 'inclination':
        dv = 2 * v1 * Math.sin((Math.abs(p.inc - S.el.i) * DEG) / 2);
        break;
      case 'dv':
        dv = Math.hypot(p.r, p.t, p.n);
        break;
      case 'deorbit': {
        const rp2 = R_EARTH + 50e3;
        dv = v1 - Math.sqrt((2 * MU_EARTH * rp2) / (r1 * (r1 + rp2)));
        break;
      }
    }
    const sc = store.config!.satellite;
    const prop = S.mass * (1 - Math.exp(-dv / (sc.engine.isp * G0)));
    const dvAvail = sc.engine.isp * G0 * Math.log(S.mass / (S.mass - S.prop));
    const burn = prop / (sc.engine.thrust / (sc.engine.isp * G0));
    const ok = prop < S.prop;
    return {
      dv,
      text: `估算 Δv <b>${f(dv, 2)} m/s</b> · 推进剂 <b>${f(prop, 2)} kg</b> · 单次点火约 <b>${fmtDur(burn)}</b><br>剩余 Δv 能力 ${f(dvAvail, 0)} m/s${ok ? '' : ' · <b style="color:var(--red)">推进剂不足</b>'}`,
    };
  };

  function params() {
    const box = h('div');
    const upd = () => (preview.innerHTML = estimate().text);
    const inp = (label: string, key: keyof typeof p, step: number) =>
      field(
        label,
        num(p[key], step, (v) => ((p[key] = v), upd())),
      );
    switch (mtype) {
      case 'hohmann':
        box.append(inp('目标高度 km', 'alt', 10), note('两次切向点火：近地点加速进入转移轨道，远地点圆化。', ''));
        break;
      case 'raise_perigee':
        box.append(inp('目标近地点 km', 'alt', 10), note('在远地点切向点火抬升近地点。'));
        break;
      case 'circularize':
        box.append(note('在下一次远地点切向点火，将轨道圆化。'));
        break;
      case 'inclination':
        box.append(inp('目标倾角 °', 'inc', 0.1), note('在升 / 降交点沿轨道法向点火。'));
        break;
      case 'dv':
        box.append(
          inp('径向 R m/s', 'r', 0.5),
          inp('切向 T m/s', 't', 0.5),
          inp('法向 N m/s', 'n', 0.5),
          inp('延迟 s', 'delay', 30),
        );
        break;
      case 'deorbit':
        box.append(note('切向减速使近地点降至 50 km，进入再入走廊。', 'bad'));
        break;
    }
    upd();
    return box;
  }

  function request(): ManeuverRequest {
    switch (mtype) {
      case 'hohmann':
        return { type: 'hohmann', alt: p.alt };
      case 'raise_perigee':
        return { type: 'raise_perigee', alt: p.alt };
      case 'circularize':
        return { type: 'circularize' };
      case 'inclination':
        return { type: 'inclination', inc: p.inc };
      case 'dv':
        return { type: 'dv', r: p.r, t: p.t, n: p.n, delay: p.delay };
      default:
        return { type: 'deorbit' };
    }
  }

  let tab: 'mnv' | 'cont' | 'force' = 'mnv';
  let live: ((tm: Telemetry) => void) | null = null;
  const thrust = { acc: 1e-3, axes: [0, 1, 0] as [number, number, number], stop: '' };

  /** 电推进：方向和推力可在推进中实时调整 */
  function contView() {
    const C = store.tm?.sat?.cont;
    if (C?.on) Object.assign(thrust, { acc: C.acc, axes: [...C.axes], stop: C.stopAlt === null ? '' : String(C.stopAlt) });
    const send = (on: boolean) => store.command(on ? { cmd: 'thrust', on, acc: thrust.acc, axes: thrust.axes, stopAlt: thrust.stop === '' ? null : +thrust.stop } : { cmd: 'thrust', on });
    const tune = () => store.tm?.sat?.cont?.on && send(true);
    const DIRS: [string, string, [number, number, number]][] = [
      ['up', '加速升轨', [0, 1, 0]],
      ['down', '减速降轨', [0, -1, 0]],
      ['out', '径向向外', [1, 0, 0]],
      ['in', '径向向内', [-1, 0, 0]],
      ['n', '法向 +H', [0, 0, 1]],
      ['s', '法向 −H', [0, 0, -1]],
    ];
    const match = () => DIRS.find(([, , a]) => a.every((v, i) => v === thrust.axes[i]))?.[0] ?? null;
    const sliders = h('div');
    const draw = () =>
      sliders.replaceChildren(
        ...['径向 R', '速度 V', '法向 H'].map((label, i) =>
          field(label, range(-1, 1, 0.05, thrust.axes[i], (v) => v.toFixed(2), (v) => {
            thrust.axes[i] = v;
            markChip(dirs, match());
            tune();
          })),
        ),
      );
    const dirs = chips(DIRS.map(([id, label]): [string, string] => [id, label]), match(), (id) => {
      thrust.axes = [...DIRS.find((d) => d[0] === id)![2]];
      markChip(dirs, id);
      draw();
      tune();
    });
    draw();
    const mass = store.tm!.sat!.mass;
    const force = (a: number) => (a * mass < 1 ? f(a * mass * 1000, 0) + ' mN' : f(a * mass, 1) + ' N');
    const stop = h('input', { type: 'number', min: 150, max: 400000, step: 'any', value: thrust.stop, placeholder: '不限' });
    stop.addEventListener('change', () => {
      if (!stop.reportValidity()) return;
      thrust.stop = stop.value;
      tune();
    });
    const kv = h('div', { class: 'kv-grid' });
    const cells = ['状态', '平均高度', '累计 Δv', '已用推进剂', '推进时长', '指向误差'].map((k) => {
      const b = h('b', { text: '—' });
      kv.append(h('div', {}, h('span', { text: k }), b));
      return b;
    });
    const go = h('button', { class: 'btn', onclick: () => send(!store.tm?.sat?.cont?.on) });
    live = (tm) => {
      const S = tm.sat!,
        c = S.cont;
      go.textContent = c?.on ? '关闭推力' : '开启推力';
      go.classList.toggle('go', !c?.on);
      go.classList.toggle('secondary', !!c?.on);
      const text = c
        ? [{ OFF: '已关闭', SLEW: '对准方向', FIRE: '推进中', WAIT: '等待机动' }[c.phase], f(c.meanAlt, 1) + ' km', f(c.dv, 2) + ' m/s', f(c.used, 2) + ' kg', fmtDur(c.time), f(S.attErrAngle, 2) + '°']
        : ['未开启', '—', '—', '—', '—', f(S.attErrAngle, 2) + '°'];
      cells.forEach((b, i) => b.textContent !== text[i] && (b.textContent = text[i]));
    };
    return [
      group('推力方向', dirs, sliders),
      group(
        '推力大小',
        field('加速度', range(-5, Math.log10(0.05), 0.01, Math.log10(thrust.acc), (v) => `${f(10 ** v * 1000, v < -3 ? 3 : 1)} mm/s² · ${force(10 ** v)}`, (v) => {
          thrust.acc = 10 ** v;
          tune();
        })),
        field('关机高度 km', stop),
        h('div', { class: 'row' }, go),
      ),
      group('推进状态', kv),
      note('电推进比冲 1800 s。推力很小，需要连续工作许多圈，轨道呈螺旋形缓慢变化，可配合加速时间观察。'),
    ];
  }

  /** 对数刻度的受力对比，1e-12 到 10 m/s² */
  function forceView() {
    const env = store.config!.env;
    const rows: [keyof NonNullable<Telemetry['sat']>['forces'], string, boolean][] = [
      ['grav', '地球中心引力', true],
      ['harmonics', '地球扁率等带谐项', env.j2],
      ['third', '日月引力', env.thirdBody],
      ['drag', '大气阻力', env.drag],
      ['srp', '太阳光压', env.srp],
      ['thrust', '发动机推力', true],
    ];
    const sup = (n: number) => String(n).replace(/[-\d]/g, (c) => (c === '-' ? '⁻' : '⁰¹²³⁴⁵⁶⁷⁸⁹'[+c]));
    const sci = (v: number) => {
      if (!(v > 1e-15)) return '0';
      if (v >= 0.01) return f(v, 3);
      const e = Math.floor(Math.log10(v));
      return `${f(v / 10 ** e, 2)}×10${sup(e)}`;
    };
    const bars = rows.map(([key, label, on]) => {
      const fill = h('i');
      const value = h('b');
      return { key, on, fill, value, el: h('div', { class: 'force' + (on ? '' : ' off') }, h('span', { text: label }), value, h('div', { class: 'force-bar' }, fill)) };
    });
    live = (tm) => {
      for (const b of bars) {
        const v = tm.sat!.forces[b.key];
        b.value.textContent = b.on ? sci(v) + ' m/s²' : '未计入';
        b.fill.style.width = (v > 1e-12 ? Math.min(100, ((Math.log10(v) + 12) / 13) * 100) : 0).toFixed(1) + '%';
      }
    };
    return [group('当前加速度', ...bars.map((b) => b.el)), note('横条为对数刻度，每格相差 10 倍。近地轨道上扁率摄动约为中心引力的千分之一，阻力随高度迅速减小，高轨上日月引力与光压成为主要摄动。各项可在「显示与环境设置」中开关。')];
  }

  const ST: Record<string, string> = {
    planned: '已计划',
    slewing: '姿态调整',
    burning: '点火中',
    done: '完成',
    aborted: '已取消',
  };
  function renderList(tm: Telemetry) {
    const now = tm.t;
    const items = tm.maneuvers.slice(-8).reverse();
    const key = items.map((m) => `${m.id}${m.status}${Math.round(m.delivered)}${Math.round((m.tIgn - now) / 5)}`).join();
    if ((list as any)._k === key) return;
    (list as any)._k = key;
    list.replaceChildren(
      ...(items.length
        ? items.map((m) => {
            const cancel =
              m.status === 'planned' || m.status === 'slewing'
                ? h('button', { class: 'chip', text: '取消', style: 'padding:2px 8px;font-size:10.5px' })
                : null;
            cancel?.addEventListener('click', () => store.command({ cmd: 'cancelManeuver', id: m.id }));
            const eta = m.tIgn - now;
            return h(
              'div',
              { class: `mnv ${m.status}` },
              h('b', { text: m.label }),
              h('span', { class: 'st', text: ST[m.status] }),
              h('small', {
                text: `Δv ${f(m.dv, 2)} m/s · ${fmtDur(m.duration)}${m.status === 'burning' || m.status === 'done' ? ` · 已执行 ${f(m.delivered, 2)}` : eta > 0 ? ` · 点火倒计时 ${fmtDur(eta)}` : ''}`,
              }),
              cancel ?? h('small', { text: m.attErrAtIgn !== undefined ? `点火指向误差 ${f(m.attErrAtIgn, 3)}°` : '' }),
            );
          })
        : [h('div', { class: 'note', text: '暂无机动计划' })]),
    );
  }

  return {
    title: '轨道控制',
    render() {
      sig = store.tm ? stateSig(store.tm) : '';
      if (!store.tm?.sat)
        return note(
          '卫星尚未入轨分离。入轨后可在此规划霍曼转移、圆化、改倾角、自定义 Δv 与离轨等有限推力机动，执行时姿控自动切换到推力定向并在 RTN 系中跟踪推力方向。',
        );
      const form = h('div');
      const showForm = () => form.replaceChildren(params());
      showForm();
      list = h('div');
      live = null;
      const tabs = seg([['mnv', '变轨机动'], ...(shipKind() ? [] : [['cont', '连续推力']]), ['force', '受力分析']] as [typeof tab, string][], tab, (v) => {
        tab = v;
        host.replaceWith(this.render());
      });
      const host = h('div', {}, tabs);
      if (tab === 'cont' && shipKind()) tab = 'mnv';
      if (tab !== 'mnv') {
        host.append(...(tab === 'cont' ? contView() : forceView()));
        live = live as ((tm: Telemetry) => void) | null;
        live?.(store.tm);
        return host;
      }
      const go = h('button', { class: 'btn go', text: '加入机动队列' });
      go.addEventListener('click', () => store.command({ cmd: 'maneuver', req: request() }));
      host.append(
        group('机动类型'),
        chips(
          [
            ['hohmann', '霍曼转移'],
            ['circularize', '圆化'],
            ['raise_perigee', '抬升近地点'],
            ['inclination', '改倾角'],
            ['dv', '自定义 Δv'],
            ['deorbit', '离轨'],
          ] as [MType, string][],
          mtype,
          (v) => {
            mtype = v;
            markChip(form.parentElement!.querySelector('.chips')!, v);
            showForm();
          },
        ),
        form,
        preview,
        h('div', { class: 'row' }, go),
        group('机动队列'),
        list,
      );
      return host;
    },
    update(tm) {
      if (!tm.sat) return;
      if (tab !== 'mnv') return live?.(tm);
      renderList(tm);
      const est = estimate().text;
      if (preview.innerHTML !== est) preview.innerHTML = est;
    },
    stale: (tm) => stateSig(tm) !== sig,
  };
}

/* ================= 姿态 ================= */
const TARGETS: [string, number, number][] = [
  ['北京', 39.9, 116.4],
  ['上海', 31.23, 121.47],
  ['三亚', 18.25, 109.5],
  ['喀什', 39.47, 75.99],
  ['纽约', 40.71, -74.0],
  ['巴黎', 48.86, 2.35],
];
function attitudePanel(): Panel {
  let sub: 'mode' | 'law' | 'est' | 'dist' = 'mode';
  let s: AdcsSettings = defaultAdcsSettings();
  let sig = '';
  let modeChips: HTMLElement | null = null;
  let autoT: HTMLInputElement | null = null;
  store.on('reset', () => (s = defaultAdcsSettings()));
  const send = (settings: Record<string, unknown>) => store.command({ cmd: 'adcs', settings });
  const dist = { axis: 0, mag: 0.05, dur: 20 };
  const kick = { mag: 2 };
  let show: () => void = () => {};
  let shownMode = '';
  let shownAct = '';
  /** 随遥测刷新的读数行 */
  let live: HTMLElement | null = null;
  let liveFn: ((tm: Telemetry) => string) | null = null;

  function modeView() {
    const S = store.tm!.sat!;
    shownMode = S.mode;
    modeChips = chips(
      (['DETUMBLE', 'SUN', 'NADIR', 'INERTIAL', 'TARGET', 'SPIN', 'OFF'] as AttMode[]).map((m) => [m, ATT_MODE_NAMES[m]]),
      S.mode,
      (m) => {
        send({ mode: m, autoSequence: false });
        markChip(modeChips!, m);
      },
    );
    const auto = toggle('自动模式序列', '速率阻尼 → 帆板展开 → 对日 → 对地', S.autoSeq, (v) => send({ autoSequence: v }));
    autoT = auto.querySelector('input');
    const off = (i: 0 | 1 | 2, label: string) =>
      field(
        label,
        range(
          -30,
          30,
          0.5,
          s.offset[i] * RAD,
          (v) => `${v.toFixed(1)}°`,
          (v) => {
            s.offset[i] = v * DEG;
            send({ offset: [...s.offset] });
          },
        ),
      );
    const tgt = chips(
      TARGETS.map(([n]) => [n, n]),
      s.target.name,
      (n) => {
        const t = TARGETS.find((x) => x[0] === n)!;
        s.target = { name: n, lat: t[1] * DEG, lon: t[2] * DEG };
        send({ target: s.target, mode: 'TARGET', autoSequence: false });
        markChip(tgt, n);
      },
    );
    const dep = h('button', { class: 'btn ghost', text: S.deploy >= 1 ? '帆板已展开' : '展开太阳翼', disabled: S.deploy >= 1 });
    dep.addEventListener('click', () => store.command({ cmd: 'deploy' }));
    // 自旋模式有自己的参数；其他模式显示偏置与凝视目标，避免无关控件堆叠
    if (S.mode === 'SPIN') {
      live = h('div', { class: 'note' });
      liveFn = (tm) => `转速 ${tm.sat!.spinRpm.toFixed(2)} rpm　章动角 ${tm.sat!.nutation.toFixed(2)}°　自旋轴指向误差 ${tm.sat!.attErrAngle.toFixed(2)}°`;
      return h(
        'div',
        {},
        group('工作模式', modeChips, auto),
        group(
          '自旋稳定',
          field('目标转速', range(0, 20, 0.5, S.spinSet.rate, (v) => `${v.toFixed(1)} rpm`, (v) => send({ spin: { rate: (v * 2 * Math.PI) / 60, nutDamp: store.tm!.sat!.spinSet.nutDamp } }))),
          toggle('章动阻尼', '推力器衰减 ω 与角动量的夹角，关闭后可观察章动锥运动', S.spinSet.nutDamp, (v) => send({ spin: { rate: (store.tm!.sat!.spinSet.rate * 2 * Math.PI) / 60, nutDamp: v } })),
          live,
        ),
        note('绕最大惯量主轴自旋，自旋轴指向轨道法向。推力器起旋与进动，飞轮在本模式下降速到零，磁力矩器负责卸载。可到“扰动”里施加随机脉冲检验稳定性。'),
      );
    }
    live = null;
    return h(
      'div',
      {},
      group('工作模式', modeChips, auto),
      group('对地偏置（滚转 / 俯仰 / 偏航）', off(0, '滚转'), off(1, '俯仰'), off(2, '偏航')),
      group('凝视目标', tgt),
      group('机构', h('div', { class: 'row' }, dep)),
    );
  }

  function lawView() {
    const lawSeg = seg(
      [
        ['PD', 'PD'],
        ['PID', 'PID'],
        ['SMC', '滑模 SMC'],
      ] as [ControlLaw, string][],
      store.tm!.sat!.law,
      (v) => send({ law: v }),
    );
    const S = store.tm!.sat!;
    shownAct = S.actuator;
    const act = seg(
      [
        ['RW', '反作用飞轮'],
        ['CMG', '控制力矩陀螺'],
      ] as ['RW' | 'CMG', string][],
      S.actuator,
      (v) => send({ actuator: v }),
    );
    live = h('div', { class: 'note' });
    liveFn = (tm) => {
      const c = tm.sat!.cmg;
      if (tm.sat!.actuator !== 'CMG' || !c) return `飞轮合成角动量 ${tm.sat!.hTotal.toFixed(2)} N·m·s${tm.sat!.wheelSat ? '　已饱和' : ''}`;
      return `框架角 ${c.gimbal.map((g) => g.toFixed(0) + '°').join(' / ')}　奇异度量 ${c.sing.toFixed(2)}${c.sing < 0.3 ? '（接近奇异）' : ''}　角动量 ${c.h.toFixed(1)} / ${(c.h0 * 3.26).toFixed(0)} N·m·s`;
    };
    return h(
      'div',
      {},
      group('执行机构', act, live),
      note('控制力矩陀螺为 4 个单框架 CMG 金字塔构型（斜装角 54.7°），奇异鲁棒操纵律；力矩能力约为飞轮的数十倍，大角度机动快得多，但接近奇异构型时输出力矩方向受限。'),
      group('控制律', lawSeg),
      note(
        'PD：带速率限幅的比例微分；PID：增加积分项抑制常值扰动；SMC：滑模控制，边界层饱和函数抑制抖振。所有控制律输出经飞轮伪逆分配，饱和时自动磁卸载。',
      ),
      group(
        '参数',
        field(
          '闭环带宽',
          range(
            0.03,
            0.4,
            0.01,
            s.bandwidth,
            (v) => `${v.toFixed(2)} rad/s`,
            (v) => send({ bandwidth: (s.bandwidth = v) }),
          ),
        ),
        field(
          '阻尼比',
          range(
            0.4,
            1.5,
            0.05,
            s.damping,
            (v) => v.toFixed(2),
            (v) => send({ damping: (s.damping = v) }),
          ),
        ),
        field(
          '最大机动角速度',
          range(
            0.2,
            3,
            0.1,
            s.maxSlewRate * RAD,
            (v) => `${v.toFixed(1)} °/s`,
            (v) => send({ maxSlewRate: (s.maxSlewRate = v * DEG) }),
          ),
        ),
        field(
          '卸载增益',
          range(
            0,
            0.02,
            0.001,
            s.desatGain,
            (v) => v.toFixed(3),
            (v) => send({ desatGain: (s.desatGain = v) }),
          ),
        ),
      ),
    );
  }

  function estView() {
    return h(
      'div',
      {},
      group(
        '姿态确定',
        toggle('使用 MEKF 估计值闭环', '关闭时以真值闭环（理想敏感器）', s.useEstimator, (v) =>
          send({ useEstimator: (s.useEstimator = v) }),
        ),
      ),
      note(
        '乘性扩展卡尔曼滤波：陀螺（含零偏与随机游走）传播，双头星敏感器量测更新；太阳 / 地球遮挡时自动切换可用星敏头。在“遥测”中查看姿态误差。',
      ),
    );
  }

  function distView() {
    const apply = h('button', { class: 'btn danger', text: '注入扰动' });
    apply.addEventListener('click', () => {
      const tq: [number, number, number] = [0, 0, 0];
      tq[dist.axis] = dist.mag;
      store.command({ cmd: 'disturb', torque: tq, duration: dist.dur });
    });
    return h(
      'div',
      {},
      group(
        '外部扰动力矩',
        seg(
          [
            ['0', 'X 轴'],
            ['1', 'Y 轴'],
            ['2', 'Z 轴'],
          ],
          String(dist.axis) as '0',
          (v) => (dist.axis = +v),
        ),
        field(
          '幅值',
          range(
            -0.5,
            0.5,
            0.01,
            dist.mag,
            (v) => `${v.toFixed(2)} N·m`,
            (v) => (dist.mag = v),
            true,
          ),
        ),
        field(
          '持续时间',
          range(
            1,
            120,
            1,
            dist.dur,
            (v) => `${v} s`,
            (v) => (dist.dur = v),
            true,
          ),
        ),
        h('div', { class: 'row' }, apply),
      ),
      note('用于检验控制律鲁棒性：大于飞轮力矩能力（约 0.25 N·m）时姿态将偏离，角速度超过 0.3 °/s 后 RCS 自动介入。'),
      group(
        '随机扰动脉冲',
        field('角速度增量', range(0.5, 6, 0.5, kick.mag, (v) => `${v.toFixed(1)} °/s`, (v) => (kick.mag = v), true)),
        h('div', { class: 'row' }, h('button', { class: 'btn danger', text: '施加随机脉冲', onclick: () => store.command({ cmd: 'kick', degPerSec: kick.mag }) })),
      ),
    );
  }

  return {
    title: '姿态控制',
    render() {
      sig = store.tm ? stateSig(store.tm) : '';
      if (!store.tm?.sat)
        return note(
          '卫星尚未分离。星箭分离后姿控系统自动上电：MEKF 初始化 → B-dot 速率阻尼 → 太阳翼展开 → 对日捕获 → 对地定向。',
        );
      const content = h('div');
      const views = { mode: modeView, law: lawView, est: estView, dist: distView };
      show = () => {
        live = null;
        content.replaceChildren(views[sub]());
      };
      show();
      return h(
        'div',
        {},
        seg(
          [
            ['mode', '模式'],
            ['law', '控制律'],
            ['est', '确定'],
            ['dist', '扰动'],
          ],
          sub,
          (v) => ((sub = v), show()),
        ),
        content,
      );
    },
    update(tm) {
      const S = tm.sat;
      if (!S) return;
      if (modeChips?.isConnected) markChip(modeChips, S.mode);
      if (autoT?.isConnected) autoT.checked = S.autoSeq;
      // 进入或离开自旋模式、切换执行机构时，重绘对应子页
      if ((sub === 'mode' && (S.mode === 'SPIN') !== (shownMode === 'SPIN')) || (sub === 'law' && S.actuator !== shownAct)) show();
      if (live?.isConnected && liveFn) live.textContent = liveFn(tm);
    },
    stale: (tm) => stateSig(tm) !== sig,
  };
}

/* ================= 环境 ================= */
function envPanel(): Panel {
  const setEnv = (e: Partial<EnvOptions>) => {
    if (preLaunch()) store.configure({ env: e });
    else {
      store.command({ cmd: 'env', env: e });
      if (store.config) Object.assign(store.config.env, e);
    }
  };
  return {
    title: '环境与摄动',
    render() {
      const env = store.config?.env;
      if (!env) return note('等待后端…');
      const t = (k: keyof EnvOptions, label: string, sub: string) =>
        toggle(label, sub, env[k] as boolean, (v) => setEnv({ [k]: v }));
      return h(
        'div',
        {},
        group(
          '引力场',
          t('j2', 'J2 带谐项', '地球扁率：升交点进动、近地点旋转'),
          t('j3j4', 'J3 / J4 带谐项', '高阶非球形摄动'),
          t('thirdBody', '日月三体引力', 'Montenbruck 解析星历'),
        ),
        group(
          '非引力摄动',
          t('drag', '大气阻力', 'US76 + 指数外推，随姿态变化的迎风面积'),
          field(
            '大气密度系数',
            range(
              0.2,
              3,
              0.1,
              env.densityScale,
              (v) => `× ${v.toFixed(1)}`,
              (v) => setEnv({ densityScale: v }),
            ),
          ),
          t('srp', '太阳光压', '锥形地影模型，面元法随姿态计算'),
        ),
        group('姿态扰动', t('gravityGradient', '重力梯度力矩', ''), t('magneticResidual', '剩磁力矩', 'IGRF 倾斜偶极子')),
        group('敏感器', t('sensorNoise', '敏感器噪声', '陀螺零偏 / 随机游走，星敏噪声')),
        note(preLaunch() ? '发射前修改将触发重新规划弹道。' : '飞行中修改即时生效。'),
      );
    },
  };
}

/* ================= 视图 ================= */
function viewPanel(world: World): Panel {
  let active: 'visual' | 'env' | 'sound' | 'keys' = 'visual';
  const env = envPanel();
  const o = world.opts;
  const t = (k: keyof ViewOptions, label: string, sub = '') => toggle(label, sub, o[k], (v) => (o[k] = v));
  const visual = () => {
    const climate = chips(Object.entries(CLIMATE_NAMES) as [ClimateMode, string][], world.climate.mode, (v) => {
      world.climate.choose(v);
      markChip(climate, v);
    });
    return h(
      'div',
      {},
      group(
        '场景',
        t('clouds', '云雾与气流', '喷水、烟羽、天气、热扰动和凝结云'),
        t('shadows', '动态阴影'),
        t('bloom', '高光泛光'),
        t('digital', '数字地球'),
      ),
      group('天气', climate, note('天气只改变画面和声音，不影响弹道和发射条件。')),
      group('轨迹', t('orbit', '预测轨道'), t('trail', '历史轨迹'), t('debris', '分离体与残骸')),
      group('辅助标记', t('labels', '屏幕标签'), t('vectors', '方向矢量'), t('axes', '本体坐标轴'), t('target', '目标姿态轮廓')),
      note('地球纹理由 <a href="' + import.meta.env.BASE_URL + 'textures/CREDITS.txt" target="_blank" rel="noopener">Solar System Scope · CC BY 4.0</a> 提供'),
    );
  };
  const sound = () => {
    const p = deck.prefs;
    const picker = h('input', { type: 'file', accept: 'audio/*', multiple: true, hidden: true });
    picker.setAttribute('webkitdirectory', '');
    const status = h('div', { class: 'note' });
    const showStatus = () => {
      const counts = (Object.keys(PHASE_NAMES) as MusicPhase[]).map((k) => `${PHASE_NAMES[k]} ${deck.lists[k].length}`).join(' · ');
      status.textContent = deck.trackCount
        ? `${deck.source}（${counts}）${deck.nowPlaying ? '，正在播放：' + deck.nowPlaying : ''}`
        : '尚未载入曲目。';
    };
    showStatus();
    picker.addEventListener('change', () => {
      const n = picker.files ? deck.useLocalFiles(picker.files) : 0;
      if (!n) status.textContent = '所选文件夹里没有可播放的音频文件。';
      else showStatus();
    });
    const pick = h('button', { class: 'btn ghost', text: '选择本地音乐文件夹', onclick: () => picker.click() });
    const next = h('button', { class: 'btn ghost', text: '下一首', onclick: () => (deck.next(), setTimeout(showStatus, 50)) });
    return h(
      'div',
      {},
      group(
        '音效',
        toggle('合成音效', '倒计时提示、发动机轰鸣、分离与入轨提示', p.sfx, (v) => deck.set('sfx', v)),
        field('音效音量', range(0, 1, 0.05, p.sfxVol, (v) => Math.round(v * 100) + '%', (v) => deck.set('sfxVol', v), true)),
      ),
      group(
        '背景音乐',
        toggle('按飞行阶段播放', '起飞前、飞行中、入轨后各自循环，切换时淡入淡出', p.music, (v) => deck.set('music', v)),
        field('音乐音量', range(0, 1, 0.05, p.musicVol, (v) => Math.round(v * 100) + '%', (v) => deck.set('musicVol', v), true)),
        h('div', { class: 'button-row', style: 'grid-template-columns:2fr 1fr' }, pick, next),
        picker,
        status,
        note('文件夹内建 <b>起飞前</b>、<b>飞行中</b>、<b>入轨后</b> 三个子文件夹即可按阶段播放；没有子文件夹时三个阶段共用。曲目只在本机播放，不会上传。'),
      ),
    );
  };
  const keys = () =>
    h(
      'div',
      { class: 'hotkeys' },
      ...[
        ['旋转', '拖动'],
        ['缩放', '滚轮或双指'],
        ['调整构图', '右键拖动'],
        ['重置机位', '双击画面'],
        ['启动倒计时', 'L'],
        ['暂停或继续', '空格'],
        ['暂停时单步 1 秒', 'N'],
        ['快进到下一动作', 'J'],
        ['截图导出 PNG', 'P'],
        ['声音开关 / 下一首', 'M  /  B'],
        ['手动驾驶开关', 'G'],
        ['俯仰 / 偏航 / 滚转', 'W S  /  A D  /  Q E'],
        ['油门减 / 增', 'Z  /  X'],
        ['发动机开关机', 'C'],
        ['调整速度', ',  /  .'],
        ['发射台、跟随', '1  /  2'],
        ['卫星、轨道', '3  /  4'],
        ['发动机、远景', '5  /  6'],
        ['太阳系', '7'],
        ['芯一级、着陆场', '8  /  9'],
        ['直播画面 / 纯净画面 / 恢复', 'H'],
        ['回放本次飞行', 'R'],
        ['回放时后退 / 前进 5 秒', '←  /  →'],
        ['任务库', 'T'],
        ['切换全屏', 'F'],
        ['返回', 'Esc'],
        ['打开本页', '?'],
      ].map(([name, key]) => h('div', {}, h('span', { text: name }), h('kbd', { text: key }))),
    );
  return {
    title: '控制台设置',
    render() {
      const content = h('div');
      const show = () =>
        content.replaceChildren(active === 'visual' ? visual() : active === 'env' ? env.render() : active === 'sound' ? sound() : keys());
      show();
      return h(
        'div',
        {},
        seg(
          [
            ['visual', '显示'],
            ['env', '环境'],
            ['sound', '声音'],
            ['keys', '操作'],
          ],
          active,
          (v) => {
            active = v;
            show();
          },
        ),
        content,
      );
    },
  };
}
export { phaseIs };
