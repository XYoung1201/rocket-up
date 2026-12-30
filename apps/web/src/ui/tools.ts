/** 画面工具：截图、配置存档与分享链接。 */
import { LAUNCHER_PRESETS, type MissionConfig, type EnvOptions } from '@rocket-up/core';
import { store } from '../net';
import type { World } from '../scene/world';
import { fmtMet } from './dom';

const KEY = 'rocket-up:config';

/** 可分享的配置只含预设 id 与数值，不含任意对象。 */
export interface SharedConfig {
  launcherId?: string;
  launcher?: unknown;
  livery?: string;
  recovery?: string | null;
  satelliteIndex?: number;
  targetId?: string;
  target?: { name: string; perigeeAlt: number; apogeeAlt: number; inc: number };
  siteId?: string;
  launchEpochMs?: number;
  countdown?: number;
  seed?: number;
  env?: Partial<EnvOptions>;
}

export function snapshot(cfg: MissionConfig = store.config!): SharedConfig {
  const cat = store.catalog;
  const sat = cat?.satellites.findIndex((s) => s.name === cfg.satellite.name) ?? -1;
  const tgt = cat?.targets.find((t) => t.name === cfg.target.name);
  const L = cfg.launcher;
  const preset = LAUNCHER_PRESETS.find((l) => l.id === L.id && l.name === L.name);
  return {
    ...(preset ? {
          launcherId: L.id,
          // 预设之上只改了回收方式或涂装时，单独记录这两项。
          ...((L.livery ?? 'classic') !== (preset.livery ?? 'classic') ? { livery: L.livery } : {}),
          ...((L.recovery ?? null) !== (preset.recovery ?? null) ? { recovery: L.recovery ?? null } : {}),
        } : { launcher: cfg.launcher }),
    satelliteIndex: sat >= 0 ? sat : undefined,
    ...(tgt ? { targetId: tgt.id } : { target: { ...cfg.target } }),
    siteId: cfg.siteId,
    launchEpochMs: cfg.launchEpochMs,
    countdown: cfg.countdown,
    seed: cfg.seed,
    env: { ...cfg.env },
  };
}

const str = (v: unknown, max = 60) => (typeof v === 'string' && v.length <= max ? v : undefined);
const numv = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** 外部来源（链接、本地存储）只接受白名单字段与正确类型。 */
export function sanitize(raw: unknown): SharedConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const out: SharedConfig = {
    launcherId: str(o.launcherId, 40),
    // 构型对象由仿真会话逐项校验。
    launcher: o.launcher && typeof o.launcher === 'object' ? o.launcher : undefined,
    livery: str(o.livery, 20),
    recovery: o.recovery === null ? null : str(o.recovery, 20),
    satelliteIndex: numv(o.satelliteIndex),
    targetId: str(o.targetId, 40),
    siteId: str(o.siteId, 40),
    launchEpochMs: numv(o.launchEpochMs),
    countdown: numv(o.countdown),
    seed: numv(o.seed),
  };
  const t = o.target as Record<string, unknown> | undefined;
  if (t && typeof t === 'object') {
    const p = numv(t.perigeeAlt),
      a = numv(t.apogeeAlt),
      i = numv(t.inc);
    if (p !== undefined && a !== undefined && i !== undefined) out.target = { name: str(t.name) ?? `自定义 ${p}×${a} km`, perigeeAlt: p, apogeeAlt: a, inc: i };
  }
  const e = o.env as Record<string, unknown> | undefined;
  if (e && typeof e === 'object') {
    const env: Partial<EnvOptions> = {};
    for (const k of ['j2', 'j3j4', 'drag', 'srp', 'thirdBody', 'gravityGradient', 'magneticResidual', 'sensorNoise'] as const)
      if (typeof e[k] === 'boolean') env[k] = e[k] as boolean;
    const d = numv(e.densityScale);
    if (d !== undefined) env.densityScale = Math.max(0, Math.min(10, d));
    out.env = env;
  }
  for (const k of Object.keys(out) as (keyof SharedConfig)[]) if (out[k] === undefined) delete out[k];
  return out;
}

const encode = (o: unknown) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const decode = (s: string) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));

export function shareUrl() {
  const u = new URL(location.href);
  u.hash = 'cfg=' + encode(snapshot());
  return u.toString();
}

export async function copyShareLink(): Promise<string> {
  const url = shareUrl();
  try {
    await navigator.clipboard.writeText(url);
    return '分享链接已复制，打开即载入同样的任务配置';
  } catch {
    history.replaceState(null, '', url);
    return '已写入地址栏，可直接复制分享';
  }
}

export function saveLocal() {
  localStorage.setItem(KEY, JSON.stringify(snapshot()));
}
export function hasSaved() {
  return !!localStorage.getItem(KEY);
}
export function clearSaved() {
  localStorage.removeItem(KEY);
}
export function loadSaved(): SharedConfig | null {
  try {
    return sanitize(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return null;
  }
}

/** 启动时读取分享链接或本机存档，返回提示文字。 */
export function bootConfig(): string {
  const m = /(?:^|[#&])cfg=([\w-]+)/.exec(location.hash);
  if (m) {
    try {
      const cfg = sanitize(decode(m[1]));
      history.replaceState(null, '', location.pathname + location.search);
      if (cfg) {
        store.pending = cfg as Record<string, unknown>;
        return '已载入分享的任务配置';
      }
    } catch {
      return '分享链接无法解析，已使用默认配置';
    }
  }
  const saved = loadSaved();
  if (saved) {
    store.pending = saved as Record<string, unknown>;
    return '已恢复上次保存的任务配置';
  }
  return '';
}

export function savePng(c: HTMLCanvasElement, kind = ''): Promise<string> {
  return new Promise((resolve) =>
    c.toBlob((blob) => {
      if (!blob) return resolve('导出失败');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `rocket-up-${kind ? kind + '-' : ''}${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      resolve(kind ? '海报已导出 PNG' : '截图已导出 PNG');
    }, 'image/png'),
  );
}

/** 截取下一帧三维画面，叠加任务信息水印后导出 PNG。 */
export function screenshot(world: World): Promise<string> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      world.capture = null;
      resolve('画面尚未就绪，稍后再试');
    }, 3000);
    world.capture = (gl) => {
      clearTimeout(timer);
      const c = document.createElement('canvas');
      c.width = gl.width;
      c.height = gl.height;
      const g = c.getContext('2d')!;
      g.drawImage(gl, 0, 0);
      const tm = store.tm,
        cfg = store.config;
      const k = c.height / 900;
      const lines = [
        'ROCKET UP',
        [cfg?.launcher.name.split(' ')[0], store.site?.name, cfg?.target.name].filter(Boolean).join(' · '),
        tm ? `${fmtMet(tm.t).replace('-', '−')}   ${new Date(tm.utcMs).toISOString().replace('T', ' ').slice(0, 19)} UTC` : '',
      ];
      const pad = 28 * k;
      g.fillStyle = 'rgba(8,16,28,.55)';
      g.fillRect(pad - 14 * k, c.height - pad - 92 * k, 520 * k, 100 * k);
      g.fillStyle = '#f3c24a';
      g.font = `italic 800 ${26 * k}px Barlow, sans-serif`;
      g.fillText(lines[0], pad, c.height - pad - 56 * k);
      g.fillStyle = '#e6eef8';
      g.font = `600 ${17 * k}px "Barlow Semi Condensed", sans-serif`;
      g.fillText(lines[1], pad, c.height - pad - 28 * k);
      g.fillStyle = '#9fb3c8';
      g.fillText(lines[2], pad, c.height - pad - 4 * k);
      savePng(c).then(resolve);
    };
  });
}
