import * as T from 'three';
import type { LiveryId } from '@rocket-up/core';
import { canvasTex, rand } from './util';
import { TAU } from './hardware';

/** 一套涂装：底漆、字样、环带与金属感。hull / trim 供整流罩尖、电缆罩等实体件取色。 */
export interface Livery {
  id: LiveryId;
  name: string;
  desc: string;
  /** 选择器上的色样，自上而下对应箭体纵向配色 */
  swatch: string;
  base: string;
  ink: string;
  accent: string;
  accent2: string;
  mark: string;
  /** 接缝与铆钉压在底漆上的颜色 */
  seam: string;
  shine: number;
  hull: number;
  trim: number;
  rough: number;
  metal: number;
}
const swatch = (...c: [string, number][]) => {
  let at = 0;
  return 'linear-gradient(90deg,' + c.map(([k, w]) => `${k} ${at}% ${(at += w)}%`).join(',') + ')';
};
export const LIVERIES: Record<LiveryId, Livery> = {
  classic: { id: 'classic', name: '经典白', desc: '白色箭体，藏青与红色环带', swatch: swatch(['#112849', 14], ['#cf2537', 10], ['#eff2f3', 62], ['#112849', 14]), base: '#eff2f3', ink: '#112849', accent: '#cf2537', accent2: '#0963b8', mark: '#edf0ed', seam: '34,46,63', shine: 0.85, hull: 0xe8ecf0, trim: 0xc33228, rough: 0.44, metal: 0.055 },
  carbon: { id: 'carbon', name: '碳黑', desc: '哑光炭黑，香槟金环带', swatch: swatch(['#0c1015', 14], ['#c99a4b', 10], ['#20262e', 62], ['#c99a4b', 14]), base: '#20262e', ink: '#eef3f8', accent: '#c99a4b', accent2: '#c99a4b', mark: '#d9c18c', seam: '4,7,12', shine: 0.16, hull: 0x20262e, trim: 0xc99a4b, rough: 0.42, metal: 0.42 },
  ember: { id: 'ember', name: '熔岩橙', desc: '高可视橙色，炭黑与奶油白环带', swatch: swatch(['#20262d', 14], ['#f4e7d0', 10], ['#dc5a1d', 62], ['#20262d', 14]), base: '#dc5a1d', ink: '#fff7ea', accent: '#f4e7d0', accent2: '#20262d', mark: '#f7ead6', seam: '74,28,8', shine: 0.3, hull: 0xdc5a1d, trim: 0xf4e7d0, rough: 0.42, metal: 0.12 },
  aurora: { id: 'aurora', name: '极光', desc: '自下而上由深蓝过渡到青绿', swatch: 'linear-gradient(90deg,#5fe3bd,#1f8f9c 45%,#143a6b 80%,#0c1d3c)', base: '#174a78', ink: '#effcfa', accent: '#7af0cb', accent2: '#7af0cb', mark: '#c8f7ea', seam: '3,16,34', shine: 0.24, hull: 0x2fa7a0, trim: 0x7af0cb, rough: 0.34, metal: 0.24 },
  azure: { id: 'azure', name: '深海蓝', desc: '午夜蓝金属漆，青色与冰白细环', swatch: swatch(['#081d31', 14], ['#52c7e8', 10], ['#113d66', 62], ['#e6f7fd', 14]), base: '#113d66', ink: '#edf8ff', accent: '#52c7e8', accent2: '#e6f7fd', mark: '#cfeffb', seam: '2,12,26', shine: 0.22, hull: 0x113d66, trim: 0x52c7e8, rough: 0.36, metal: 0.3 },
  steel: { id: 'steel', name: '不锈钢', desc: '拉丝钢蒙皮，保留焊缝光泽', swatch: 'linear-gradient(90deg,#24323f 0 12%,#eef3f6 12%,#a8b5bf 30%,#dfe6eb 52%,#98a6b1 78%,#4c93c7 88%)', base: '#c3ccd3', ink: '#1c2936', accent: '#4c93c7', accent2: '#4c93c7', mark: '#eef3f6', seam: '48,62,76', shine: 0.7, hull: 0xc3ccd3, trim: 0x4c93c7, rough: 0.3, metal: 0.86 },
};
export const liveryOf = (id: string | undefined) => LIVERIES[id as LiveryId] ?? LIVERIES.classic;
/** 深色底漆上反白的环带底色 */
const bandOf = (p: Livery) => ({ classic: '#112849', carbon: '#0c1015', ember: '#20262d', aurora: '#0c1d3c', azure: '#081d31', steel: '#24323f' })[p.id];
type Part = 'core' | 'upper' | 'booster' | 'fairing';
const patch = new Image();
patch.src = import.meta.env.BASE_URL + 'logo.png';

/** 底漆上的整体质感：极光的纵向渐变、钢蒙皮拉丝、深色漆的折面高光。 */
function basecoat(c: CanvasRenderingContext2D, p: Livery, part: Part, stage: number, w: number, h: number, random: () => number) {
  if (p.id === 'classic') return;
  if (p.id === 'aurora') {
    // 各段首尾色相接，整枚箭由尾部深蓝连续过渡到头部青绿。
    const ramp = ['#0f2c58', '#174a78', '#1f7f93', '#35b3a4', '#6fe6c1'];
    const [lo, hi] = part === 'fairing' ? [3, 4] : part === 'upper' ? [2, 3] : stage ? [1, 2] : [0, 2];
    const g = c.createLinearGradient(0, h, 0, 0);
    for (let i = lo; i <= hi; i++) g.addColorStop((i - lo) / (hi - lo), ramp[i]);
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
    for (let i = 0; i < 26; i++) {
      const x = random() * w;
      const d = 0.12 + 0.5 * random();
      const veil = c.createLinearGradient(x, 0, x + d, 0);
      veil.addColorStop(0, 'rgba(170,255,226,0)');
      veil.addColorStop(0.5, `rgba(170,255,226,${0.04 + 0.08 * random()})`);
      veil.addColorStop(1, 'rgba(170,255,226,0)');
      c.fillStyle = veil;
      c.fillRect(x, 0, d, h);
    }
    return;
  }
  if (p.id === 'steel') {
    for (let i = 0; i < 1500; i++) {
      c.fillStyle = random() > 0.5 ? `rgba(255,255,255,${0.04 + 0.1 * random()})` : `rgba(24,38,52,${0.03 + 0.07 * random()})`;
      c.fillRect(random() * w, 0, 0.007 + 0.024 * random(), h);
    }
    return;
  }
  const step = Math.max(1.4, w / 9);
  const lean = Math.min(h, w) * 0.5;
  for (let y = -lean; y < h + lean; y += step) {
    // 沿展开面满圈闭合的折线纹，接缝处不断开。
    for (const [dy, tint] of [
      [0, 'rgba(255,255,255,.035)'],
      [step * 0.42, 'rgba(0,0,0,.07)'],
    ] as const) {
      c.fillStyle = tint;
      c.beginPath();
      for (let k = 0; k <= 8; k++) c.lineTo((w * k) / 8, y + dy + (k % 2) * lean * 0.5);
      for (let k = 8; k >= 0; k--) c.lineTo((w * k) / 8, y + dy + step * 0.3 + (k % 2) * lean * 0.5);
      c.fill();
    }
  }
}

/** 在实际展开尺寸（m）上排版，柱体与整流罩均按轴向高度取 v，避免文字随长径比变形。 */
export function paint(part: Part, radius: number, length: number, id: string, stage = 0, foam = false, livery?: string) {
  const p = liveryOf(livery);
  const { ink, accent: red, accent2: blue } = p;
  const navy = bandOf(p);
  const w = TAU * radius;
  const h = length;
  const random = rand(915 + stage);
  const width = part === 'booster' ? 768 : part === 'fairing' ? 2048 : 1280;
  const height = Math.min(3072, Math.max(512, Math.round((width * h) / w)));
  const tex = canvasTex(width, height, (c, W, H) => {
    c.scale(W / w, H / h);
    const band = (y: number, dy: number, color: string) => {
      c.fillStyle = color;
      c.fillRect(0, y, w, dy);
    };
    const text = (s: string, x: number, y: number, size: number, color: string, vertical = false) => {
      c.save();
      c.translate(x, y);
      if (vertical) c.rotate(-Math.PI / 2);
      c.scale(size / 100, size / 100);
      c.font = 'bold 100px Bahnschrift, Arial, sans-serif';
      c.textBaseline = 'middle';
      c.textAlign = 'center';
      c.fillStyle = color;
      c.fillText(s, 0, 0);
      c.restore();
    };
    band(0, h, foam ? '#cf7739' : p.base);
    if (!foam) basecoat(c, p, part, stage, w, h, random);
    const seam = (a: number) => `rgba(${p.seam},${a})`;
    const rows = Math.max(1, Math.round(h / (part === 'booster' ? 1.55 : 2.65)));
    const cols = Math.max(6, Math.round(w / 1.45));
    for (let j = 0; j < rows; j++) {
      const y = (h * j) / rows;
      const dy = h / rows;
      const grad = c.createLinearGradient(0, y, 0, y + dy);
      grad.addColorStop(0, seam(0.13));
      grad.addColorStop(0.034, 'rgba(108,132,154,.02)');
      grad.addColorStop(0.92, 'rgba(248,254,255,.04)');
      grad.addColorStop(1, seam(0.09));
      c.fillStyle = grad;
      c.fillRect(0, y, w, dy);
      for (let i = 0; i < cols; i++) {
        const x = (w * i) / cols;
        c.fillStyle = seam(0.01 + 0.024 * random());
        c.fillRect(x, y, w / cols, dy);
        c.fillStyle = seam(0.17);
        c.fillRect(x, y, 0.009, dy);
      }
      band(y, 0.016, seam(0.35));
      band(y + 0.017, 0.008, `rgba(255,255,255,${p.shine})`);
      for (let x = 0.05; x < w; x += 0.108) {
        c.fillStyle = seam(0.5);
        c.fillRect(x, y + 0.05, 0.017, 0.017);
      }
    }
    if (foam) {
      for (let j = 0; j < 48000; j++) {
        c.fillStyle = random() > 0.5 ? 'rgba(255,219,118,.14)' : 'rgba(94,42,8,.09)';
        c.fillRect(random() * w, random() * h, 0.025, 0.034);
      }
    }

    if (part === 'fairing') {
      band(h * 0.494, h * 0.013, red);
      band(h * 0.512, h * 0.003, red);
      band(h * 0.913, h * 0.024, navy);
      band(h * 0.938, h * 0.012, blue);
      for (const u of [0.1, 0.6]) {
        text('ROCKET UP', u * w, h * 0.852, radius * 0.147, ink);
        for (const side of [-1, 1]) {
          c.fillStyle = ink;
          c.fillRect((u + side * 0.135) * w - 0.06, h * 0.87, 0.12, h * 0.04);
        }
      }
    } else {
      const isBooster = part === 'booster';
      const isCore = part === 'core';
      const accent = part === 'upper' ? blue : red;
      const b = Math.min(h * 0.046, radius * 0.32);
      band(0, b * 0.6, navy);
      band(b * 0.64, b * 0.65, accent);
      band(b * 1.49, b * 0.12, accent);
      band(h - b * 1.6, b * 1.6, navy);
      band(h - b * 1.94, b * 0.24, accent);
      const markers = isBooster ? 8 : 16;
      for (let i = 0; i < markers; i += 2) {
        c.fillStyle = p.mark;
        c.fillRect((w * i) / markers, h - b * 1.42, w / markers, b * 1.1);
      }
      const code = id.toUpperCase().replace(/^RU-?/, 'RU-');
      const size = Math.min(radius * 0.58, h * 0.095);
      for (let i = 0; i < 4; i++) {
        const x = (0.125 + 0.25 * i) * w;
        if (isCore) {
          text(i % 2 ? 'ROCKET UP' : code, x, h * 0.341, size, ink, true);
          if (i % 2 === 0 && h > 8) {
            const y = h * 0.2;
            for (let j = 0; j < 3; j++) {
              c.fillStyle = j === 0 ? red : ink;
              c.beginPath();
              c.moveTo(x - size * 0.38, y + j * 0.23);
              c.lineTo(x + size * 0.38, y + j * 0.23 - 0.21);
              c.lineTo(x + size * 0.38, y + j * 0.23 - 0.08);
              c.lineTo(x - size * 0.38, y + j * 0.23 + 0.13);
              c.fill();
            }
          }
        } else if (isBooster) {
          text('RU', x, h * 0.29, size * 0.74, ink);
          c.fillStyle = red;
          c.fillRect(x - size * 0.25, h * 0.345, size * 0.5, h * 0.026);
        } else {
          text(code, x, h * 0.32, size * 0.61, ink);
          text('STAGE  0' + (stage + 1), x, h * 0.32 + size * 0.51, size * 0.22, ink);
        }
        // 小型地勤标志、加注口指示、方向标
        const x0 = x + w * 0.057;
        const y0 = h * 0.733;
        c.fillStyle = navy;
        c.fillRect(x0 - 0.108, y0 - 0.095, 0.216, 0.114);
        text('UP', x0, y0 - 0.033, 0.077, '#fff');
        c.fillStyle = '#c0382c';
        c.fillRect(x0 - 0.108, y0 + 0.05, 0.216, 0.03);
        for (let j = 0; j < 3; j++) {
          c.fillStyle = navy;
          c.fillRect(x0 - 0.1, y0 + 0.11 + j * 0.032, 0.18 - j * 0.03, 0.012);
        }
      }
    }
  });
  if (part === 'fairing') {
    const stamp = () => {
      const c = (tex.image as HTMLCanvasElement).getContext('2d')!;
      const d = Math.min(radius * 1.63, h * 0.289);
      // 柱面横向略作补偿，跨越接缝的一小段从另一端继续绘制。
      const span = 2 * radius * Math.asin(d / (2 * radius));
      for (const u of [0.1, 0.6, 1.1]) {
        c.save();
        c.translate(u * w, h * 0.674);
        c.drawImage(patch, -span / 2, -d / 2, span, d);
        c.restore();
      }
      tex.needsUpdate = true;
    };
    if (patch.complete && patch.naturalWidth) stamp();
    else patch.addEventListener('load', stamp, { once: true });
  }
  tex.wrapS = T.RepeatWrapping;
  return tex;
}
