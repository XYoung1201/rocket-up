/**
 * 左侧分层菜单：一级导航（任务 / 火箭 / 轨道 / 姿态 / 环境 / 视图）→ 单一展开面板 → 面板内二级分段。
 * 同时只展开一个面板、一个分段，避免控件堆叠；阶段不适用的控件以说明替代而非灰显堆放。
 */
import type { AttMode, ControlLaw, EnvOptions, ManeuverRequest, Telemetry, AdcsSettings } from '@rocket-up/core';
import { defaultAdcsSettings, DEG, RAD, MU_EARTH, R_EARTH, G0, ATT_MODE_NAMES } from '@rocket-up/core';
import { store } from '../net';
import type { World, CamMode, ViewOptions } from '../scene/world';
import { h, group, field, note, seg, chips, markChip, toggle, range, select, num, f, fmtDur } from './dom';
import { Chart } from './chart';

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
  private rail = document.getElementById('rail')!;
  cur: string | null = null;
  private panels: Record<string, Panel>;
  private lastUpdate = 0;

  constructor(private world: World) {
    this.panels = {
      mission: missionPanel(),
      rocket: rocketPanel(),
      orbit: orbitPanel(),
      attitude: attitudePanel(),
      env: envPanel(),
      view: viewPanel(world),
    };
    this.rail.querySelectorAll<HTMLButtonElement>('button[data-panel]').forEach((b) => b.addEventListener('click', () => this.toggle(b.dataset.panel!)));
    document.getElementById('flyClose')!.addEventListener('click', () => this.close());
    for (const e of ['config', 'plan', 'reset']) store.on(e, () => this.refresh());
  }

  toggle(id: string) {
    if (this.cur === id) this.close();
    else this.open(id);
  }
  open(id: string) {
    if (this.cur !== id) this.body.scrollTop = 0;
    document.body.classList.remove('hud-open');
    this.cur = id;
    this.rail.querySelectorAll<HTMLElement>('button[data-panel]').forEach((b) => b.classList.toggle('on', b.dataset.panel === id));
    this.el.classList.remove('hidden');
    this.el.style.animation = 'none';
    void this.el.offsetWidth;
    this.el.style.animation = '';
    this.refresh();
  }
  close() {
    this.cur = null;
    this.el.classList.add('hidden');
    this.rail.querySelectorAll('button').forEach((b) => b.classList.remove('on'));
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
  let chart: Chart | null = null;
  const planBox = h('div');
  const actions = h('div', { class: 'row mission-actions' });

  function planNote() {
    const p = store.plan;
    if (store.planning) return note('<span class="spin"></span>正在搜索最优程序转弯角并全程仿真验证…');
    if (!p) return note('尚无规划结果');
    return note(
      `${p.success ? '✓ ' : '✕ '}${p.message}<br>发射方位 <b>${f(p.azimuthDeg, 2)}°</b> · 运载 Δv 能力 <b>${f(p.dvBudget, 0)} m/s</b>`,
      p.success ? 'ok' : 'bad',
    );
  }

  function renderActions() {
    actions.replaceChildren();
    const ph = store.tm?.phase ?? 'PRELAUNCH';
    if (ph === 'PRELAUNCH') {
      const b = h('button', { class: 'btn go', text: store.planning ? '规划中…' : '发射', title: '开始倒计时（L）', disabled: store.planning || !store.plan?.success });
      b.addEventListener('click', () => store.control('launch'));
      actions.append(b);
    } else if (ph === 'COUNTDOWN') {
      const b = h('button', { class: 'btn danger', text: '中止倒计时' });
      b.addEventListener('click', () => store.command({ cmd: 'scrub' }));
      actions.append(b);
    }
    const r = h('button', { class: 'btn ghost', text: '复位任务' });
    r.addEventListener('click', () => store.control('reset'));
    const csv = h('a', { class: 'btn ghost', text: '导出 CSV', href: `/api/sessions/${store.sessionId}/telemetry.csv`, download: 'rocket-up-telemetry.csv', style: 'text-align:center;text-decoration:none' });
    actions.append(r, csv);
  }

  function configView() {
    const cfg = store.config, cat = store.catalog;
    if (!cfg || !cat) return note('等待后端…');
    const locked = !preLaunch();
    const wrap = h('div');
    if (locked) wrap.append(note('任务已开始，配置已锁定。<b>复位任务</b>后可重新配置。'));
    const satIdx = Math.max(0, cat.satellites.findIndex((s) => s.name === cfg.satellite.name));
    const tgt = cat.targets.find((t) => t.name === cfg.target.name);
    wrap.append(
      group(
        '飞行器',
        field('运载火箭', select(cat.launchers.map((l) => [l.id, l.name]), cfg.launcher.id, (v) => store.configure({ launcherId: v }), locked)),
        field('有效载荷', select(cat.satellites.map((s) => [String(s.index), `${s.name}（${s.mass} kg）`]), String(satIdx), (v) => store.configure({ satelliteIndex: +v }), locked)),
      ),
      group(
        '发射场',
        chips(cat.sites.map((s) => [s.id, s.name, `${f(s.lat, 2)}°N ${f(s.lon, 2)}°E`]), cfg.siteId, (v) => !locked && store.configure({ siteId: v })),
      ),
      group(
        '目标轨道',
        chips(cat.targets.map((t) => [t.id, t.name, t.desc]), tgt?.id ?? null, (v) => !locked && store.configure({ targetId: v })),
        targetEditor(locked),
      ),
      group(
        '发射窗口',
        field('T-0 (UTC)', epochInput(cfg.launchEpochMs, locked)),
        field('倒计时', range(10, 120, 5, cfg.countdown, (v) => `${v} s`, (v) => store.configure({ countdown: v }))),
        field('随机种子', num(cfg.seed, 1, (v) => store.configure({ seed: Math.round(v) }), 0, undefined, locked)),
      ),
    );
    return wrap;
  }

  function targetEditor(locked: boolean) {
    const t = store.config!.target;
    const v = { ...t };
    const box = h('div', { style: 'display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:8px' });
    const mk = (label: string, key: 'perigeeAlt' | 'apogeeAlt' | 'inc', step: number) =>
      h('div', {}, h('div', { style: 'font-size:11px;color:var(--muted)', text: label }), num(t[key], step, (x) => (v[key] = x), undefined, undefined, locked));
    box.append(mk('近地点 km', 'perigeeAlt', 10), mk('远地点 km', 'apogeeAlt', 10), mk('倾角 °', 'inc', 0.1));
    const apply = h('button', { class: 'btn ghost', text: '应用自定义轨道', disabled: locked, style: 'margin-top:6px;width:100%' });
    apply.addEventListener('click', () => {
      if (v.apogeeAlt < v.perigeeAlt) [v.apogeeAlt, v.perigeeAlt] = [v.perigeeAlt, v.apogeeAlt];
      store.configure({ target: { ...v, name: `自定义 ${v.perigeeAlt}×${v.apogeeAlt} km` } });
    });
    return h('div', {}, box, apply);
  }

  function epochInput(ms: number, locked: boolean) {
    const d = new Date(ms);
    const iso = d.toISOString().slice(0, 16);
    const i = h('input', { type: 'datetime-local', value: iso, disabled: locked });
    i.addEventListener('change', () => {
      const t = Date.parse(i.value + ':00Z');
      if (isFinite(t)) store.configure({ launchEpochMs: t });
    });
    return i;
  }

  function planView() {
    const p = store.plan;
    const wrap = h('div');
    if (p?.profile?.length) {
      const cv = h('canvas', { style: 'width:100%;height:190px;display:block;margin-top:8px' });
      wrap.append(group('预规划弹道剖面'), cv);
      chart = new Chart(cv);
      requestAnimationFrame(() =>
        chart!.draw([
          { name: '高度', unit: 'km', color: '#4ef2ff', data: p.profile.map((x) => [x.t, x.alt / 1000]) },
          { name: '速度', unit: 'm/s', color: '#ffc266', data: p.profile.map((x) => [x.t, x.vel]), axis: 1 },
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
    title: '任务规划',
    render() {
      sig = store.tm ? stateSig(store.tm) : '';
      const content = h('div');
      const show = () => content.replaceChildren(sub === 'config' ? configView() : planView());
      show();
      planBox.replaceChildren(planNote());
      renderActions();
      return h(
        'div',
        {},
        seg([['config', '任务配置'], ['plan', '弹道规划']], sub, (v) => ((sub = v), show())),
        planBox,
        content,
        actions,
      );
    },
    stale: (tm) => stateSig(tm) !== sig,
  };
}

/* ================= 火箭 ================= */
function rocketPanel(): Panel {
  let sub: 'stack' | 'limits' = 'stack';
  return {
    title: '运载火箭',
    render() {
      const L = store.config?.launcher;
      if (!L) return note('等待后端…');
      const content = h('div');
      const show = () => {
        content.replaceChildren();
        if (sub === 'stack') {
          if (L.boosters) {
            const b = L.boosters;
            content.append(stageCard(`助推器 ×${b.count}`, b.fuel, b.cycle, b.engines, b.thrustVacPerEngine, b.propellant, b.dryMass));
          }
          L.stages.forEach((s) => content.append(stageCard(s.name, s.fuel, s.cycle, s.engines, s.thrustVacPerEngine, s.propellant, s.dryMass, s.restarts)));
          content.append(
            h('div', { class: 'mnv' }, h('b', { text: '整流罩' }), h('span', { class: 'st', text: `${L.fairing.mass} kg` }), h('small', { text: `长 ${L.fairing.length} m · 直径 ${L.fairing.diameter} m` }), h('small', { text: '' })),
          );
        } else {
          content.append(
            group('飞行约束'),
            note(`最大动压限制 <b>${f(L.maxQ / 1000, 1)} kPa</b>：液体级在跨音速段自动节流。<br>最大轴向过载 <b>${f(L.maxG, 1)} g</b>：末段节流以保护载荷。`),
            group('制导方案'),
            note(
              '垂直上升 → 程序转弯（转弯角由规划器黄金分割搜索）→ 零攻角重力转弯 → 闭环线性正切预测校正制导（含偏航平面修正，入轨前 12 s 冻结）。目标近地点高于 450 km 时采用两次点火：先入 200 km 停泊轨道，远地点二次点火圆化。',
            ),
          );
        }
      };
      show();
      return h('div', {}, seg([['stack', '级间构型'], ['limits', '约束与制导']], sub, (v) => ((sub = v), show())), content);
    },
  };
}
const FUEL_NAMES: Record<string, string> = { kerolox: '液氧煤油', hydrolox: '液氢液氧', methalox: '液氧甲烷', hypergolic: '常规推进剂', solid: '固体' };
function stageCard(name: string, fuel: string, cycle: string, engines: number, thrust: number, prop: number, dry?: number, restarts?: number) {
  return h(
    'div',
    { class: 'mnv' },
    h('b', { text: name }),
    h('span', { class: 'st', text: FUEL_NAMES[fuel] ?? fuel }),
    h('small', { text: `${engines} × ${f(thrust / 1000, 0)} kN · ${cycle}${restarts ? ` · 可再启动 ${restarts} 次` : ''}` }),
    h('small', { text: `${f(prop / 1000, 1)} t${dry ? ` / ${f(dry / 1000, 1)} t` : ''}` }),
  );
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
        dv = Math.abs(v1 * (Math.sqrt((2 * r2) / (r1 + r2)) - 1)) + Math.abs(Math.sqrt(MU_EARTH / r2) * (1 - Math.sqrt((2 * r1) / (r1 + r2))));
        break;
      }
      case 'circularize': {
        const ra = R_EARTH + S.el.ha, rp = R_EARTH + S.el.hp;
        dv = Math.sqrt(MU_EARTH / ra) - Math.sqrt((2 * MU_EARTH * rp) / (ra * (ra + rp)));
        break;
      }
      case 'raise_perigee': {
        const ra = R_EARTH + S.el.ha, rp = R_EARTH + S.el.hp, rp2 = R_EARTH + p.alt * 1000;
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
    const burn = (prop / (sc.engine.thrust / (sc.engine.isp * G0)));
    const ok = prop < S.prop;
    return {
      dv,
      text: `估算 Δv <b>${f(dv, 2)} m/s</b> · 推进剂 <b>${f(prop, 2)} kg</b> · 单次点火约 <b>${fmtDur(burn)}</b><br>剩余 Δv 能力 ${f(dvAvail, 0)} m/s${ok ? '' : ' · <b style="color:var(--red)">推进剂不足</b>'}`,
    };
  };

  function params() {
    const box = h('div');
    const upd = () => (preview.innerHTML = estimate().text);
    const inp = (label: string, key: keyof typeof p, step: number) => field(label, num(p[key], step, (v) => ((p[key] = v), upd())));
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
        box.append(inp('径向 R m/s', 'r', 0.5), inp('切向 T m/s', 't', 0.5), inp('法向 N m/s', 'n', 0.5), inp('延迟 s', 'delay', 30));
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

  const ST: Record<string, string> = { planned: '已计划', slewing: '姿态调整', burning: '点火中', done: '完成', aborted: '已取消' };
  function renderList(tm: Telemetry) {
    const now = tm.t;
    const items = tm.maneuvers.slice(-8).reverse();
    const key = items.map((m) => `${m.id}${m.status}${Math.round(m.delivered)}${Math.round((m.tIgn - now) / 5)}`).join();
    if ((list as any)._k === key) return;
    (list as any)._k = key;
    list.replaceChildren(
      ...(items.length
        ? items.map((m) => {
            const cancel = m.status === 'planned' || m.status === 'slewing' ? h('button', { class: 'chip', text: '取消', style: 'padding:2px 8px;font-size:10.5px' }) : null;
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
      if (!store.tm?.sat) return note('卫星尚未入轨分离。入轨后可在此规划霍曼转移、圆化、改倾角、自定义 Δv 与离轨等有限推力机动，执行时姿控自动切换到推力定向并在 RTN 系中跟踪推力方向。');
      const form = h('div');
      const showForm = () => form.replaceChildren(params());
      showForm();
      list = h('div');
      const go = h('button', { class: 'btn go', text: '加入机动队列' });
      go.addEventListener('click', () => store.command({ cmd: 'maneuver', req: request() }));
      return h(
        'div',
        {},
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
    },
    update(tm) {
      if (!tm.sat) return;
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

  function modeView() {
    const S = store.tm!.sat!;
    modeChips = chips(
      (['DETUMBLE', 'SUN', 'NADIR', 'INERTIAL', 'TARGET', 'OFF'] as AttMode[]).map((m) => [m, ATT_MODE_NAMES[m]]),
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
        range(-30, 30, 0.5, s.offset[i] * RAD, (v) => `${v.toFixed(1)}°`, (v) => {
          s.offset[i] = v * DEG;
          send({ offset: [...s.offset] });
        }),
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
      [['PD', 'PD'], ['PID', 'PID'], ['SMC', '滑模 SMC']] as [ControlLaw, string][],
      store.tm!.sat!.law,
      (v) => send({ law: v }),
    );
    return h(
      'div',
      {},
      group('控制律', lawSeg),
      note(
        'PD：带速率限幅的比例微分；PID：增加积分项抑制常值扰动；SMC：滑模控制，边界层饱和函数抑制抖振。所有控制律输出经飞轮伪逆分配，饱和时自动磁卸载。',
      ),
      group(
        '参数',
        field('闭环带宽', range(0.03, 0.4, 0.01, s.bandwidth, (v) => `${v.toFixed(2)} rad/s`, (v) => send({ bandwidth: (s.bandwidth = v) }))),
        field('阻尼比', range(0.4, 1.5, 0.05, s.damping, (v) => v.toFixed(2), (v) => send({ damping: (s.damping = v) }))),
        field('最大机动角速度', range(0.2, 3, 0.1, s.maxSlewRate * RAD, (v) => `${v.toFixed(1)} °/s`, (v) => send({ maxSlewRate: (s.maxSlewRate = v * DEG) }))),
        field('卸载增益', range(0, 0.02, 0.001, s.desatGain, (v) => v.toFixed(3), (v) => send({ desatGain: (s.desatGain = v) }))),
      ),
    );
  }

  function estView() {
    return h(
      'div',
      {},
      group(
        '姿态确定',
        toggle('使用 MEKF 估计值闭环', '关闭时以真值闭环（理想敏感器）', s.useEstimator, (v) => send({ useEstimator: (s.useEstimator = v) })),
      ),
      note('乘性扩展卡尔曼滤波：陀螺（含零偏与随机游走）传播，双头星敏感器量测更新；太阳 / 地球遮挡时自动切换可用星敏头。实时误差见右侧“姿态”页。'),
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
        seg([['0', 'X 轴'], ['1', 'Y 轴'], ['2', 'Z 轴']], String(dist.axis) as '0', (v) => (dist.axis = +v)),
        field('幅值', range(-0.5, 0.5, 0.01, dist.mag, (v) => `${v.toFixed(2)} N·m`, (v) => (dist.mag = v), true)),
        field('持续时间', range(1, 120, 1, dist.dur, (v) => `${v} s`, (v) => (dist.dur = v), true)),
        h('div', { class: 'row' }, apply),
      ),
      note('用于检验控制律鲁棒性：大于飞轮力矩能力（约 0.25 N·m）时姿态将偏离，角速度超过 0.3 °/s 后 RCS 自动介入。'),
    );
  }

  return {
    title: '姿态控制',
    render() {
      sig = store.tm ? stateSig(store.tm) : '';
      if (!store.tm?.sat) return note('卫星尚未分离。星箭分离后姿控系统自动上电：MEKF 初始化 → B-dot 速率阻尼 → 太阳翼展开 → 对日捕获 → 对地定向。');
      const content = h('div');
      const views = { mode: modeView, law: lawView, est: estView, dist: distView };
      const show = () => content.replaceChildren(views[sub]());
      show();
      return h(
        'div',
        {},
        seg([['mode', '模式'], ['law', '控制律'], ['est', '确定'], ['dist', '扰动']], sub, (v) => ((sub = v), show())),
        content,
      );
    },
    update(tm) {
      const S = tm.sat;
      if (!S) return;
      if (modeChips?.isConnected) markChip(modeChips, S.mode);
      if (autoT?.isConnected) autoT.checked = S.autoSeq;
    },
    stale: (tm) => stateSig(tm) !== sig,
  };
}

/* ================= 环境 ================= */
function envPanel(): Panel {
  const setEnv = (e: Partial<EnvOptions>) => {
    if (preLaunch()) store.configure({ env: e });
    else store.command({ cmd: 'env', env: e });
  };
  return {
    title: '环境与摄动',
    render() {
      const env = store.config?.env;
      if (!env) return note('等待后端…');
      const t = (k: keyof EnvOptions, label: string, sub: string) => toggle(label, sub, env[k] as boolean, (v) => setEnv({ [k]: v }));
      return h(
        'div',
        {},
        group('引力场', t('j2', 'J2 带谐项', '地球扁率：升交点进动、近地点旋转'), t('j3j4', 'J3 / J4 带谐项', '高阶非球形摄动'), t('thirdBody', '日月三体引力', 'Montenbruck 解析星历')),
        group(
          '非引力摄动',
          t('drag', '大气阻力', 'US76 + 指数外推，随姿态变化的迎风面积'),
          field('大气密度系数', range(0.2, 3, 0.1, env.densityScale, (v) => `× ${v.toFixed(1)}`, (v) => setEnv({ densityScale: v }))),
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
  return {
    title: '视图与显示',
    render() {
      const cam = seg(
        [['pad', '发射场'], ['chase', '跟随'], ['sat', '卫星'], ['orbit', '轨道'], ['engine', '发动机'], ['wide', '远景']] as [CamMode, string][],
        world.mode,
        (m) => world.setMode(m),
      );
      const o = world.opts;
      const t = (k: keyof ViewOptions, label: string, sub = '') => toggle(label, sub, o[k], (v) => (o[k] = v));
      return h(
        'div',
        {},
        group('相机', cam, note('数字键 1–6 切换机位。5 查看喷管，6 查看发射场与上升尾迹。拖动旋转，滚轮缩放，右键或 Shift 拖动调整构图，双击复位。')),
        group('渲染', t('clouds', '云雾与气流', '喷水、体积烟云、热扰动和凝结云'),
          t('shadows', '动态阴影'), t('bloom', '高光泛光'), t('digital', '数字地球', '切换为点阵地表')),
        group('轨迹', t('orbit', '预测轨道', '含 J2 的一圈预报'), t('trail', '飞行轨迹', '上升段 + 在轨历史')),
        group('辅助', t('vectors', '指向矢量', '太阳 / 天底 / 地磁 / 推力 / 目标'), t('axes', '本体坐标轴'), t('target', '目标姿态轮廓'), t('labels', '屏幕标签'), t('debris', '残骸与分离体')),
        group(
          '快捷键',
          note('<b>空格</b> 暂停/继续 · <b>, .</b> 减速/加速 · <b>L</b> 发射 · <b>H</b> 隐藏界面 · <b>F</b> 全屏 · <b>Esc</b> 收起面板'),
        ),
        note('地球纹理由 <a href="/textures/CREDITS.txt" target="_blank" rel="noopener">Solar System Scope 提供 · CC BY 4.0</a>'),
      );
    },
    update() {
      const segEl = document.querySelector('#flyBody .seg');
      if (segEl) markChip(segEl as HTMLElement, world.mode);
    },
  };
}

export { phaseIs };
