import '@fontsource/barlow/latin-800-italic.css';
import '@fontsource/barlow-semi-condensed/latin-600.css';
import './style.css';
import type { Telemetry } from '@rocket-up/core';
import { store } from './net';
import { World, type CamMode } from './scene/world';
import { Flyout } from './ui/panels';
import { Instruments } from './ui/dock';
import { SequenceBar } from './ui/sequence';
import { Overview } from './ui/overview';
import { icon, installSymbols } from './ui/icons';
import { Pilot } from './ui/pilot';
import { Leap, shipName, shipStrip } from './ui/ship';
import { Ending } from './ui/ending';
import { Director } from './ui/director';
import { ReplayBar } from './ui/replayBar';
import { LiveView } from './ui/live';
import { ReportCard } from './ui/report';
import { Library } from './ui/library';
import { deck } from './ui/audio';
import { bootConfig, copyShareLink, screenshot } from './ui/tools';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const body = document.body;
installSymbols();
const world = new World($<HTMLCanvasElement>('gl'));
(window as unknown as { __ru: unknown }).__ru = { world, store };
const panel = new Flyout(world);
panel.leap = new Leap((m) => overview.notify(m, true));
panel.archive.notify = (m, calm) => overview.notify(m, calm);
world.onBlast = (d) => deck.explosion(d);
world.storm.onStrike = (d, k) => deck.thunder(d, k);
const data = new Instruments();
const overview = new Overview();
overview.flights = () => panel.archive.flights.length;
overview.onCore = () => world.mode === 'core' || world.mode === 'landing';
const ending = new Ending();
const sequence = new SequenceBar(
  (who) => {
    const onCore = overview.onCore();
    const core = store.tm?.recovery;
    // 芯一级还在高空时，着陆场机位里看不到它。
    if (who === 'core' && (!onCore || (world.mode === 'landing' && core?.active && core.alt > 5000))) choose(core?.active ? 'core' : 'landing');
    else if (who === 'rocket' && onCore) choose(store.tm?.sat ? 'sat' : 'chase');
  },
  (m) => overview.notify(m, true),
);
const replayBar = new ReplayBar();
const live = new LiveView();
const reportCard = new ReportCard(() => panel.open('report'));
const library = new Library();
library.onPick = (name, direct) => {
  closeTools();
  overview.notify(direct ? `已开始「${name}」` : `已载入「${name}」，弹道算好后即可发射`, true);
};
const pilot = new Pilot((m) => overview.notify(m, true));
const compact = matchMedia('(max-width: 759px), (max-height: 539px)');
const cameraButtons = document.querySelectorAll<HTMLButtonElement>('#cameras [data-cam]');
const cameraSelect = $<HTMLSelectElement>('cameraSelect');
const jump = $('skip');
const locationTitle = jump.parentElement!;
function placeSkip() {
  if (compact.matches) document.querySelector('.control-row')!.prepend(jump);
  else locationTitle.append(jump);
}
placeSkip();
const keys: CamMode[] = ['pad', 'chase', 'sat', 'orbit', 'engine', 'wide', 'solar', 'core', 'landing'];

function toggleBrief(on: boolean) {
  body.classList.toggle('brief-open', on);
  const b = $('briefToggle');
  b.setAttribute('aria-expanded', String(on));
  b.replaceChildren(icon(on ? 'close' : 'menu'));
  b.title = on ? '关闭任务概览' : '任务概览';
  b.setAttribute('aria-label', b.title);
}
function closeTools() {
  panel.close();
  toggleBrief(false);
}
/** 直播画面保留关键数据，纯净画面只留三维场景 */
function setClean(on: false | 'live' | 'pure') {
  if (on) {
    closeTools();
    data.show('');
  }
  body.classList.toggle('ui-hidden', !!on);
  body.classList.toggle('live', on === 'live');
}
function choose(mode: CamMode) {
  const btn = document.querySelector<HTMLButtonElement>('[data-cam="' + mode + '"]');
  if (!btn || btn.disabled || btn.hidden) return;
  director.set(false);
  if (body.classList.contains('big-dock')) data.show('');
  world.setMode(mode);
  if (compact.matches) closeTools();
  updateCameras();
}
function updateCameras() {
  const tm = store.tm;
  if (!tm) return;
  const craft = tm.capsule ? '返回舱' : shipName();
  cameraButtons.forEach((b, i) => {
    const key = b.dataset.cam;
    const pressed = world.mode === key;
    if (pressed !== b.classList.contains('on') || !b.hasAttribute('aria-pressed')) {
      b.classList.toggle('on', pressed);
      b.setAttribute('aria-pressed', String(pressed));
    }
    if (key === 'sat' && b.textContent !== craft) {
      b.textContent = cameraSelect.options[i].textContent = craft;
      if (pressed) $('cameraLabel').textContent = craft;
    }
    b.disabled = (key === 'pad' && (tm.t >= 11.5 || !!tm.sat)) || (key === 'chase' && !!tm.sat) || (key === 'core' && !tm.recovery?.active);
    if (key === 'core' || key === 'landing') b.hidden = cameraSelect.options[i].hidden = !tm.recovery;
    cameraSelect.options[i].disabled = b.disabled;
    if (pressed && cameraSelect.value !== key) {
      cameraSelect.value = key!;
      $('cameraLabel').textContent = b.textContent;
    }
  });
}
cameraButtons.forEach((b) => {
  cameraSelect.add(new Option(b.textContent!, b.dataset.cam));
  b.addEventListener('click', () => choose(b.dataset.cam as CamMode));
});
const available = (mode: CamMode) => {
  const b = document.querySelector<HTMLButtonElement>('[data-cam="' + mode + '"]');
  return !!b && !b.disabled && !b.hidden;
};
const director = new Director({
  get mode() {
    return world.mode;
  },
  get dragged() {
    return world.dragged;
  },
  can: available,
  cut(mode) {
    world.setMode(mode);
    updateCameras();
  },
});
const autoCam = $<HTMLButtonElement>('autoCam');
const autoOption = new Option('自动导播', 'auto');
cameraSelect.add(autoOption);
function autoState() {
  autoCam.classList.toggle('on', director.on);
  autoCam.setAttribute('aria-pressed', String(director.on));
  autoCam.title = director.on ? '自动导播已开启，手动选择机位即退出（0）' : '开启自动导播（0）';
  autoOption.textContent = director.on ? '自动导播 ✓' : '自动导播';
  $('pickCamera').classList.toggle('auto', director.on);
}
function toggleDirector() {
  const on = !director.on;
  // 重新开启时清除手动视角，否则会立即退出
  if (on && world.dragged) world.setMode(world.mode);
  director.set(on, true);
  overview.notify(on ? '自动导播已开启，镜头随飞行进程切换' : '自动导播已关闭', true);
}
director.onChange = autoState;
autoState();
autoCam.addEventListener('click', toggleDirector);
cameraSelect.addEventListener('change', () => {
  if (cameraSelect.value === 'auto') {
    toggleDirector();
    cameraSelect.value = world.mode;
    cameraSelect.blur();
    return;
  }
  choose(cameraSelect.value as CamMode);
  $('cameraLabel').textContent = cameraSelect.selectedOptions[0].textContent;
  cameraSelect.blur();
});
$('briefToggle').addEventListener('click', () => {
  if (panel.cur || body.classList.contains('brief-open')) closeTools();
  else toggleBrief(true);
});
compact.addEventListener('change', () => {
  toggleBrief(false);
  placeSkip();
});
$('btnHide').addEventListener('click', () => setClean('live'));
$('libraryBtn').addEventListener('click', () => library.open());
/** 回放倒回到拍摄对象出现之前时，换到当时有内容的机位 */
let replayT = Infinity;
function replayView() {
  const tm = store.replay ? store.tm : null;
  if (!tm) {
    replayT = Infinity;
    return;
  }
  const gone = ((world.mode === 'core' || world.mode === 'landing') && !tm.recovery?.active) || (world.mode === 'sat' && !tm.sat);
  if (tm.t < replayT && gone) {
    world.setMode(tm.t < 12 ? 'pad' : 'chase');
    updateCameras();
  }
  replayT = tm.t;
}
function toggleReplay() {
  if (store.replay) return store.stopReplay();
  if (!store.startReplay()) return overview.notify('起飞后才有可以回放的内容', true);
  closeTools();
  data.show('');
}
$('replayBtn').addEventListener('click', toggleReplay);
store.on('replay', () => {
  director.reset();
  if (!store.replay && store.tm?.sat && (world.mode === 'pad' || world.mode === 'chase')) world.setMode('sat');
  updateCameras();
});
const shoot = () => void screenshot(world).then((m) => overview.notify(m, true));
$('btnShot').addEventListener('click', shoot);
$('btnShare').addEventListener('click', () => void copyShareLink().then((m) => overview.notify(m, true)));
function soundIcon() {
  const b = $('btnSound');
  const off = deck.prefs.muted;
  b.replaceChildren(icon(off ? 'mute' : 'sound'));
  b.title = off ? '打开声音（M）' : '静音（M）';
  b.setAttribute('aria-label', b.title);
}
soundIcon();
deck.onChange(soundIcon);
$('btnSound').addEventListener('click', () => deck.toggleMute());
$('btnStep').addEventListener('click', () => overview.stepOnce());
$('btnFull').addEventListener('click', toggleFull);
async function toggleFull() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    overview.notify('此窗口无法全屏，可按 H 隐藏界面。');
  }
}
if (!document.fullscreenEnabled) $('btnFull').hidden = true;
document.addEventListener('fullscreenchange', () => {
  const on = !!document.fullscreenElement;
  const b = $('btnFull');
  b.title = on ? '退出全屏（F）' : '全屏（F）';
  b.setAttribute('aria-label', b.title);
  b.replaceChildren(icon(on ? 'restore' : 'full'));
});

// 纯净画面单击返回，拖动或双指缩放不会误触。
let finger: { x: number; y: number; id: number } | null = null;
$('gl').addEventListener('pointerdown', (e) => {
  finger = e.isPrimary && e.button === 0 ? { x: e.clientX, y: e.clientY, id: e.pointerId } : null;
});
$('gl').addEventListener('pointermove', (e) => {
  // 拖出去再回到原处也属于环绕手势，松开时不应退出纯净画面。
  if (finger?.id === e.pointerId && Math.hypot(e.clientX - finger.x, e.clientY - finger.y) >= 4) finger = null;
});
for (const name of ['pointercancel', 'lostpointercapture'] as const)
  $('gl').addEventListener(name, (e) => {
    if (finger?.id === e.pointerId) finger = null;
  });
$('gl').addEventListener('pointerup', (e) => {
  if (finger?.id === e.pointerId && Math.hypot(e.clientX - finger.x, e.clientY - finger.y) < 4) {
    if (body.classList.contains('ui-hidden')) setClean(false);
    else if (compact.matches) closeTools();
  }
  finger = null;
});

// 鼠标点过的按钮不截获空格，键盘 Tab 聚焦的按钮仍按原生方式激活。
addEventListener('click', (e) => {
  if (e.detail > 0 && document.activeElement instanceof HTMLButtonElement) document.activeElement.blur();
});
addEventListener('keydown', (e) => {
  if (library.isOpen || $<HTMLDialogElement>('confirmReset').open || $<HTMLDialogElement>('endModal').open || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  const focus = e.target as HTMLElement;
  // 编辑文字、数字和日期时保留原生输入。显示开关和滑杆不应吞掉机位快捷键。
  const control = focus.matches('input[type=checkbox],input[type=radio],input[type=range]');
  if (e.key !== 'Escape' && (focus.isContentEditable || (!control && focus.matches('select,textarea,input')))) return;
  if (e.key === ' ' && (control || focus.matches('button:focus-visible,summary'))) return;
  if (!e.ctrlKey && pilot.key(e)) {
    e.preventDefault();
    return;
  }
  if (e.repeat && !['.', ',', '<', '>'].includes(e.key)) return;
  switch (e.key.toLowerCase()) {
    case ' ':
      e.preventDefault();
      overview.togglePlay();
      break;
    case '.':
    case '>':
      overview.step(1);
      break;
    case ',':
    case '<':
      overview.step(-1);
      break;
    case 'p':
      shoot();
      break;
    case 'j':
      if (store.replay) break;
      if (panel.leap.active || Leap.can(store.tm)) panel.leap.toggle();
      else sequence.next();
      break;
    case 'r':
      toggleReplay();
      break;
    case 't':
      library.open();
      break;
    case 'arrowleft':
    case 'arrowright':
      if (store.replay) replayBar.nudge(e.key === 'ArrowLeft' ? -5 : 5);
      break;
    case 'n':
      overview.stepOnce();
      break;
    case 'm':
      overview.notify(deck.toggleMute() ? '已静音' : '声音已打开', true);
      break;
    case 'b':
      if (deck.trackCount) deck.next();
      else overview.notify('尚未载入背景音乐，可在 设置 › 声音 中选择本地文件夹', true);
      break;
    case '?':
      panel.open('view');
      break;
    case 'h':
      setClean(!body.classList.contains('ui-hidden') ? 'live' : body.classList.contains('live') ? 'pure' : false);
      break;
    case 'f':
      void toggleFull();
      break;
    case 'l':
      overview.begin();
      break;
    case 'escape':
      if (body.classList.contains('ui-hidden')) setClean(false);
      else if (panel.cur) panel.close();
      else if (store.replay) store.stopReplay();
      else if (body.classList.contains('brief-open')) toggleBrief(false);
      else data.show('');
      break;
    default:
      if (e.key === '0') toggleDirector();
      else if (keys[+e.key - 1]) choose(keys[+e.key - 1]);
  }
});

let prepared = false;
let phase = '';
let sat = false;
function ready() {
  if (prepared && store.tm && store.config) $('boot').classList.add('gone');
}
world.earth.ready.then(() => {
  prepared = true;
  ready();
});
store.on('config', () => world.rebuild());
store.on('paths', () => world.setOrbitPath(store.orbitPath));
store.on('link', () => {
  if (!store.connected && !store.config) $('boot').querySelector('p')!.textContent = '正在重新连接仿真服务…';
});
store.on('resumed', () => overview.notify('连接已恢复，任务从断开处继续', true));
store.on('reset', () => {
  if (phase && phase !== 'PRELAUNCH') {
    closeTools();
    data.show('');
  }
  phase = '';
  sat = false;
  director.restore();
});
function syncPhase(tm: Telemetry) {
  if (phase === tm.phase && sat === !!tm.sat) return;
  if (phase) {
    if (tm.phase === 'COUNTDOWN' || tm.phase === 'PRELAUNCH') {
      closeTools();
      data.show('');
      if (tm.phase === 'PRELAUNCH') world.setMode('pad');
    } else panel.refresh();
    // 直接入轨或星箭分离后，发射台与跟随机位失效，转到卫星机位。
    if (tm.sat && !sat && (world.mode === 'pad' || world.mode === 'chase')) world.setMode('sat');
  }
  phase = tm.phase;
  sat = !!tm.sat;
  overview.update(tm);
  ready();
}

/** 转移任务状态条：停泊滑行倒计时、点火、巡航距离与近月预测。 */
const xferEl = document.getElementById('xferStrip')!;
let xferSig = '';
function xferStrip(tm: Telemetry) {
  const X = tm.transfer;
  const ship = shipStrip(tm);
  if ((!X && !ship) || tm.phase === 'PRELAUNCH' || tm.phase === 'COUNTDOWN') {
    if (!xferEl.hidden) xferEl.hidden = true;
    return;
  }
  const parts: [string, string][] = ship ?? strip(X!, tm);
  const sig = parts.map((p) => p.join(':')).join('|');
  if (sig === xferSig && !xferEl.hidden) return;
  xferSig = sig;
  xferEl.hidden = false;
  xferEl.replaceChildren(...parts.map(([k, v], i) => {
    const s = document.createElement('span');
    if (i === 0) s.textContent = v;
    else {
      s.textContent = k + ' ';
      const b = document.createElement('b');
      b.textContent = v;
      s.append(b);
    }
    return s;
  }));
}
function strip(X: NonNullable<Telemetry['transfer']>, tm: Telemetry) {
  const parts: [string, string][] = [];
  const moon = X.kind === 'moon';
  parts.push([moon ? '地月转移' : '行星际逃逸', X.text]);
  if (X.stage === 'parking' && X.tIgn > 0) parts.push(['点火倒计时', fmtClock(X.tIgn - tm.t)]);
  if (moon && X.stage !== 'parking' && X.tArr > tm.t) parts.push(['预计抵达', fmtClock(X.tArr - tm.t)]);
  if (moon && X.predictedMissKm != null && X.stage !== 'parking') parts.push(['预测近月高度', `${Math.max(0, X.predictedMissKm - 1737.4).toFixed(0)} km`]);
  if (moon && X.minMoonKm != null && X.stage === 'done') parts.push(['最近距月心', `${X.minMoonKm.toFixed(0)} km`]);
  if (!moon && X.c3 != null) parts.push(['C3', `${X.c3.toFixed(2)} km²/s²`]);
  return parts;
}
function fmtClock(s: number) {
  s = Math.max(0, s);
  const d = Math.floor(s / 86400), hh = Math.floor((s % 86400) / 3600), mm = Math.floor((s % 3600) / 60), ss = Math.floor(s % 60);
  return d > 0 ? `${d} 天 ${hh} 时 ${mm} 分` : `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

let lastT = performance.now(),
  lastSlow = 0;
function loop(now: number) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.1, (now - lastT) / 1000);
  lastT = now;
  store.advanceReplay(dt);
  replayView();
  const tm = store.tm;
  if (tm) syncPhase(tm);
  world.frame(dt);
  if (!tm) return;
  overview.tick(tm);
  if (now - lastSlow >= 80) {
    lastSlow = now;
    overview.update(tm);
    live.update(tm, overview.onCore());
    $('flightTools').hidden = tm.phase === 'PRELAUNCH' || tm.phase === 'COUNTDOWN' || tm.t < 10;
    if (store.replay) replayBar.update();
    else {
      pilot.update(tm);
      ending.update(tm);
      if (panel.cur !== 'report') reportCard.update(tm);
      else $('reportCard').hidden = true;
      panel.archive.update(tm);
      panel.leap.update(tm);
    }
    xferStrip(tm);
    deck.update(tm, world.mode);
    deck.climate(world.rainLevel, world.windLevel);
    updateCameras();
    // 暂停或正在操作面板时不轮换镜头
    director.update(tm, store.running && !panel.cur ? 0.08 : 0);
    sequence.update(tm);
    panel.tick(tm);
    data.draw(tm);
  }
}
const restored = bootConfig();
store.connect();
if (restored) overview.notify(restored, true);
requestAnimationFrame(loop);
