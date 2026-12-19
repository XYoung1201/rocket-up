/** 前端入口：连接后端 → 构建三维场景 → 顶栏时钟 / 分层菜单 / 遥测卡 / 底部停靠区 / 事件提示 */
import './style.css';
import type { SimEvent, Telemetry } from '@rocket-up/core';
import { store } from './net';
import { World } from './scene/world';
import { Flyout } from './ui/panels';
import { TelemetryCard } from './ui/hud';
import { GroundMap } from './ui/map';
import { Chart, type Series } from './ui/chart';
import { h, fmtMet } from './ui/dom';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const world = new World($('gl') as unknown as HTMLCanvasElement);
(window as unknown as { __ru: unknown }).__ru = { world, store };
const flyout = new Flyout(world);
const card = new TelemetryCard();
const map = new GroundMap($('mapCanvas') as unknown as HTMLCanvasElement);
const chart = new Chart($('chartCanvas') as unknown as HTMLCanvasElement);

/* ---------------- 启动 ---------------- */
let earthReady = false;
world.earth.ready.then(() => {
  earthReady = true;
  maybeBoot();
});
function maybeBoot() {
  if (earthReady && store.config) $('boot').classList.add('gone');
}
store.on('config', () => {
  world.rebuild();
  maybeBoot();
});
store.on('paths', () => world.setOrbitPath(store.orbitPath));
store.on('link', () => {
  $('link').classList.toggle('on', store.connected);
  $('link').title = store.connected ? '后端已连接' : '后端断开，正在重连…';
  if (!store.connected && !store.config) $('boot').querySelector('p')!.textContent = '正在连接仿真服务…（请先启动后端 npm run dev）';
});
store.on('error', () => toast(store.lastError, 'warn'));
store.on('reset', () => {
  bannerShown = '';
  lastPhase = '';
  $('logList').replaceChildren();
  $('toasts').replaceChildren();
  $('banner').classList.add('hidden');
});
store.connect();

/* ---------------- 顶栏 ---------------- */
const PHASES = ['PRELAUNCH', 'COUNTDOWN', 'ASCENT', 'COAST', 'ORBIT'];
let lastPhase = '';
function updateTop(tm: Telemetry) {
  $('met').textContent = fmtMet(tm.t);
  $('utc').textContent = new Date(tm.utcMs).toISOString().replace('T', ' ').slice(0, 19);
  if (tm.phase !== lastPhase) {
    const idx = PHASES.indexOf(tm.phase);
    $('phaseSteps')
      .querySelectorAll<HTMLElement>('li')
      .forEach((li, i) => {
        li.className = tm.phase === 'FAILED' ? (i <= Math.max(2, PHASES.indexOf(lastPhase)) ? 'fail' : '') : i < idx ? 'done' : i === idx ? 'now' : '';
      });
    onPhase(tm.phase, lastPhase);
    lastPhase = tm.phase;
  }
}
function updateClock() {
  $('btnPlay').classList.toggle('paused', !store.running);
  $('warpLabel').textContent = `${fmtWarp(store.warp)}×`;
  const eff = store.effWarp;
  $('effWarp').textContent = store.running && Math.abs(eff - store.warp) / store.warp > 0.08 && lastPhase !== 'PRELAUNCH' ? `实际 ${fmtWarp(eff)}×` : '';
}
const fmtWarp = (w: number) => (w >= 10 ? Math.round(w).toString() : w >= 1 ? w.toFixed(w % 1 ? 1 : 0) : w.toFixed(2));
store.on('clock', updateClock);

const WARPS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
// 本地目标倍速：连续按键不必等待服务器回执
let warpTarget = 1, warpTouched = 0;
store.on('clock', () => {
  if (performance.now() - warpTouched > 800) warpTarget = store.warp;
});
function stepWarp(d: number) {
  const cur = performance.now() - warpTouched < 800 ? warpTarget : store.warp;
  const i = WARPS.findIndex((w) => w >= cur - 1e-9);
  warpTarget = WARPS[Math.max(0, Math.min(WARPS.length - 1, (i < 0 ? WARPS.length - 1 : i) + d))];
  warpTouched = performance.now();
  store.control('warp', warpTarget);
}
function togglePlay() {
  store.control(store.running ? 'pause' : 'resume');
}
$('btnPlay').addEventListener('click', togglePlay);
$('warpUp').addEventListener('click', () => stepWarp(1));
$('warpDown').addEventListener('click', () => stepWarp(-1));
$('btnHide').addEventListener('click', () => document.body.classList.toggle('ui-hidden'));
$('smallHud').addEventListener('click', () => {
  flyout.close();
  document.body.classList.toggle('hud-open');
});
const quickLaunch = $<HTMLButtonElement>('quickLaunch');
quickLaunch.addEventListener('click', () => {
  if (lastPhase === 'COUNTDOWN') store.command({ cmd: 'scrub' });
  else if (lastPhase === 'PRELAUNCH' && store.plan?.success && !store.planning) store.control('launch');
});
// 纯画面下轻触可唤回控件。旋转、双指缩放期间不触发。
let touchStart: { x: number; y: number; id: number } | null = null;
$('gl').addEventListener('pointerdown', (e) => {
  touchStart = e.isPrimary ? { x: e.clientX, y: e.clientY, id: e.pointerId } : null;
});
$('gl').addEventListener('pointerup', (e) => {
  if (touchStart?.id === e.pointerId && Math.hypot(e.clientX - touchStart.x, e.clientY - touchStart.y) < 4)
    document.body.classList.remove('ui-hidden');
  touchStart = null;
});
$('btnFull').addEventListener('click', toggleFull);
function toggleFull() {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen();
}

/** 阶段切换时的相机自动编排与底部视图切换 */
function onPhase(p: string, prev: string) {
  quickLaunch.classList.toggle('hidden', p !== 'PRELAUNCH' && p !== 'COUNTDOWN');
  quickLaunch.textContent = p === 'COUNTDOWN' ? '中止倒计时' : '发射';
  if (!prev) return;
  if (p === 'COUNTDOWN' && innerWidth < 760) flyout.close();
  if (p === 'ORBIT') {
    chartGroup = 'orbit';
    renderChartChips();
  }
  if (p === 'ASCENT' || p === 'COUNTDOWN') {
    chartGroup = 'ascent';
    renderChartChips();
  }
  flyout.refresh();
}

/* ---------------- 键盘 ---------------- */
addEventListener('keydown', (e) => {
  const el = e.target as HTMLElement;
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  if (e.key !== 'Escape' && (el.isContentEditable || el.matches('select,textarea,input:not([type="checkbox"])'))) return;
  if (e.key === ' ' && el.matches('input[type="checkbox"]')) return;
  switch (e.key) {
    case ' ':
      e.preventDefault();
      togglePlay();
      break;
    case '.':
    case '>':
      stepWarp(1);
      break;
    case ',':
    case '<':
      stepWarp(-1);
      break;
    case 'h':
    case 'H':
      document.body.classList.toggle('ui-hidden');
      break;
    case 'f':
    case 'F':
      toggleFull();
      break;
    case 'l':
    case 'L':
      if (lastPhase === 'PRELAUNCH' && !store.planning && store.plan?.success) store.control('launch');
      break;
    case 'Escape':
      document.body.classList.remove('ui-hidden','hud-open');
      flyout.close();
      break;
    case '1':
      world.setMode('pad');
      break;
    case '2':
      world.setMode('chase');
      break;
    case '3':
      world.setMode('sat');
      break;
    case '4':
      world.setMode('orbit');
      break;
    case '5':
      world.setMode('engine');
      break;
    case '6':
      world.setMode('wide');
      break;
  }
});

/* ---------------- 底部停靠区 ---------------- */
let dockTab = 'map';
$('dockTabs')
  .querySelectorAll<HTMLElement>('button[data-tab]')
  .forEach((b) =>
    b.addEventListener('click', () => {
      dockTab = b.dataset.tab!;
      if (document.body.classList.contains('dock-min')) document.body.classList.remove('dock-min');
      $('dockTabs').querySelectorAll('button[data-tab]').forEach((x) => x.classList.toggle('on', x === b));
      document.querySelectorAll<HTMLElement>('.pane').forEach((p) => p.classList.toggle('on', p.dataset.pane === dockTab));
      renderChartChips();
    }),
  );
$('dockSize').addEventListener('click', () => {
  const b = document.body;
  if (b.classList.contains('dock-min')) b.classList.remove('dock-min');
  else if (b.classList.contains('dock-big')) (b.classList.remove('dock-big'), b.classList.add('dock-min'));
  else b.classList.add('dock-big');
  $('dockSize').textContent = b.classList.contains('dock-big') ? '▾' : b.classList.contains('dock-min') ? '▴' : '▴';
});

type ChartDef = { id: string; label: string; series: () => Series[] };
const H = () => store.hist;
const S = (name: string, unit: string, color: string, key: keyof (typeof store.hist)[number], axis: 0 | 1 = 0): Series => ({
  name,
  unit,
  color,
  axis,
  data: H().map((x) => [x.t, x[key] as number]),
});
const CHARTS: Record<'ascent' | 'orbit', ChartDef[]> = {
  ascent: [
    {
      id: 'altvel',
      label: '高度 / 速度',
      series: () => {
        const out = [S('高度', 'km', '#4ef2ff', 'alt'), S('速度', 'm/s', '#ffc266', 'vel', 1)];
        const p = store.plan?.profile;
        if (p) out.push({ name: '规划高度', unit: 'km', color: 'rgba(78,242,255,0.45)', dashed: true, data: p.map((x) => [x.t, x.alt / 1000]) });
        return out;
      },
    },
    { id: 'qg', label: '动压 / 过载', series: () => [S('动压', 'kPa', '#ff7a3c', 'q'), S('过载', 'g', '#9b8cff', 'g', 1)] },
    { id: 'thr', label: '节流', series: () => [S('节流', '%', '#ffc266', 'thr')] },
  ],
  orbit: [
    { id: 'apsis', label: '近 / 远地点', series: () => [S('近地点', 'km', '#4ef2ff', 'hp'), S('远地点', 'km', '#9b8cff', 'ha')] },
    { id: 'att', label: '指向误差', series: () => [S('指向误差', '°', '#5fffc4', 'err'), S('估计误差', '″', '#ffc266', 'est', 1)] },
    { id: 'rate', label: '角速度', series: () => [S('ωx', '°/s', '#ff5e78', 'wx'), S('ωy', '°/s', '#5fffc4', 'wy'), S('ωz', '°/s', '#4c9dff', 'wz')] },
    {
      id: 'wheel',
      label: '飞轮',
      series: () => {
        const cols = ['#4ef2ff', '#ffc266', '#9b8cff', '#5fffc4'];
        const n = H().find((x) => x.rpm.length)?.rpm.length ?? 0;
        const out: Series[] = Array.from({ length: n }, (_, i) => ({ name: `RW${i + 1}`, unit: 'rpm', color: cols[i % 4], data: H().map((x) => [x.t, x.rpm[i] ?? 0]) }));
        out.push(S('合成角动量', 'N·m·s', '#ff7a3c', 'h', 1));
        return out;
      },
    },
    { id: 'pwr', label: '电源', series: () => [S('SOC', '%', '#5fffc4', 'soc'), S('发电', 'W', '#ffc266', 'pgen', 1)] },
  ],
};
let chartGroup: 'ascent' | 'orbit' = 'ascent';
const chartSel: Record<string, string> = { ascent: 'altvel', orbit: 'apsis' };
function renderChartChips() {
  const ex = $('dockExtra');
  ex.replaceChildren();
  if (dockTab !== 'chart') return;
  const defs = CHARTS[chartGroup];
  if (chartGroup === 'orbit') {
    const back = h('button', { class: 'chip', text: '上升段', title: '查看上升段曲线' });
    back.addEventListener('click', () => ((chartGroup = 'ascent'), renderChartChips()));
    ex.append(back, h('span', { style: 'width:10px' }));
  } else if (store.tm?.sat) {
    const fwd = h('button', { class: 'chip', text: '在轨 →' });
    fwd.addEventListener('click', () => ((chartGroup = 'orbit'), renderChartChips()));
    ex.append(fwd, h('span', { style: 'width:10px' }));
  }
  for (const d of defs) {
    const b = h('button', { class: `chip${chartSel[chartGroup] === d.id ? ' on' : ''}`, text: d.label });
    b.addEventListener('click', () => ((chartSel[chartGroup] = d.id), renderChartChips()));
    ex.append(b);
  }
}

function drawDock() {
  if (document.body.classList.contains('dock-min')) return;
  if (dockTab === 'map') map.draw(store.tm);
  else if (dockTab === 'chart') {
    const def = CHARTS[chartGroup].find((d) => d.id === chartSel[chartGroup])!;
    let series = def.series();
    if (chartGroup === 'ascent') series = series.map((s) => (s.dashed ? s : { ...s, data: s.data.filter((p) => !tmSatStart || p[0] <= tmSatStart) }));
    else series = series.map((s) => ({ ...s, data: s.data.filter((p) => p[0] >= (tmSatStart ?? 0)) }));
    chart.draw(series);
  }
}
let tmSatStart: number | null = null;

/* ---------------- 事件：日志 / 提示 / 横幅 ---------------- */
const DOM_NAMES: Record<string, string> = { launch: '发射', orbit: '轨道', attitude: '姿态', power: '电源', ground: '测控', system: '系统' };
function logEvents(evts: SimEvent[]) {
  const ul = $('logList');
  const atBottom = ul.scrollTop + ul.clientHeight >= ul.scrollHeight - 30;
  for (const e of evts) {
    ul.append(h('li', { class: e.level }, h('time', { text: fmtMet(e.t) }), h('span', { class: 'dom', text: DOM_NAMES[e.domain] ?? e.domain }), h('span', { text: e.text })));
    if (e.level === 'major' || e.level === 'success' || e.level === 'fail' || e.level === 'warn') toast(e.text, e.level === 'major' ? '' : e.level);
  }
  while (ul.children.length > 600) ul.firstElementChild!.remove();
  if (atBottom) ul.scrollTop = ul.scrollHeight;
}
store.on('events', () => logEvents(store.newEvents));

function toast(text: string, cls = '') {
  const box = $('toasts');
  const t = h('div', { class: `toast ${cls}`, text: text.length > 70 ? text.slice(0, 68) + '…' : text });
  box.replaceChildren(t);
  setTimeout(() => t.remove(), 4200);
}

let bannerShown = '';
let bannerTimer: number | undefined;
function banner(tm: Telemetry) {
  const r = tm.result;
  if (r.status === 'pending' || bannerShown === r.status + r.text) return;
  bannerShown = r.status + r.text;
  const b = $('banner');
  b.className = `glass ${r.status === 'failed' ? 'fail' : 'success'}`;
  b.replaceChildren(h('h2', { text: r.status === 'success' ? '入轨成功' : r.status === 'partial' ? '非标称入轨' : '任务失败' }), h('p', { text: r.text }));
  clearTimeout(bannerTimer);
  bannerTimer = window.setTimeout(() => b.classList.add('hidden'), 6000);
}

/* ---------------- 主循环 ---------------- */
let lastT = performance.now();
let lastSlow = 0;
store.on('tm', () => {
  const tm = store.tm!;
  if (tm.sat && tmSatStart === null) {
    tmSatStart = tm.t;
    renderChartChips();
  }
  if (!tm.sat) tmSatStart = null;
});
function loop(now: number) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.1, (now - lastT) / 1000);
  lastT = now;
  world.frame(dt);
  const tm = store.tm;
  if (!tm) return;
  updateTop(tm);
  if (now - lastSlow > 100) {
    lastSlow = now;
    quickLaunch.disabled = tm.phase === 'PRELAUNCH' && (store.planning || !store.plan?.success);
    card.update(tm);
    flyout.tick(tm);
    updateClock();
    drawDock();
    banner(tm);
  }
}
requestAnimationFrame(loop);

// 首次进入：打开任务面板，引导用户
if (innerWidth >= 760 && innerHeight >= 530) flyout.open('mission');
