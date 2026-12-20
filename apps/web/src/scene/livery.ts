import * as T from 'three';
import { canvasTex, rand } from './util';
import { TAU } from './hardware';

const navy = '#112849';
const red = '#cf2537';
const blue = '#0963b8';
type Part = 'core' | 'upper' | 'booster' | 'fairing';
const patch = new Image();
patch.src = import.meta.env.BASE_URL + 'logo.png';

/** 在实际展开尺寸（m）上排版，柱体与整流罩均按轴向高度取 v，避免文字随长径比变形。 */
export function paint(part: Part, radius: number, length: number, id: string, stage = 0, foam = false) {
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
    band(0, h, foam ? '#cf7739' : '#eff2f3');
    const rows = Math.max(1, Math.round(h / (part === 'booster' ? 1.55 : 2.65)));
    const cols = Math.max(6, Math.round(w / 1.45));
    for (let j = 0; j < rows; j++) {
      const y = (h * j) / rows;
      const dy = h / rows;
      const grad = c.createLinearGradient(0, y, 0, y + dy);
      grad.addColorStop(0, 'rgba(42,56,76,.13)');
      grad.addColorStop(0.034, 'rgba(108,132,154,.02)');
      grad.addColorStop(0.92, 'rgba(248,254,255,.04)');
      grad.addColorStop(1, 'rgba(31,45,67,.09)');
      c.fillStyle = grad;
      c.fillRect(0, y, w, dy);
      for (let i = 0; i < cols; i++) {
        const x = (w * i) / cols;
        c.fillStyle = 'rgba(37,50,71,' + (0.01 + 0.024 * random()) + ')';
        c.fillRect(x, y, w / cols, dy);
        c.fillStyle = 'rgba(40,62,86,.17)';
        c.fillRect(x, y, 0.009, dy);
      }
      band(y, 0.016, 'rgba(34,46,63,.35)');
      band(y + 0.017, 0.008, 'rgba(255,255,255,.85)');
      for (let x = 0.05; x < w; x += 0.108) {
        c.fillStyle = 'rgba(31,51,69,.5)';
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
        text('ROCKET UP', u * w, h * 0.852, radius * 0.147, navy);
        for (const side of [-1, 1]) {
          c.fillStyle = navy;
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
        c.fillStyle = '#edf0ed';
        c.fillRect((w * i) / markers, h - b * 1.42, w / markers, b * 1.1);
      }
      const code = id.toUpperCase().replace(/^RU-?/, 'RU-');
      const size = Math.min(radius * 0.58, h * 0.095);
      for (let i = 0; i < 4; i++) {
        const x = (0.125 + 0.25 * i) * w;
        if (isCore) {
          text(i % 2 ? 'ROCKET UP' : code, x, h * 0.341, size, navy, true);
          if (i % 2 === 0 && h > 8) {
            const y = h * 0.2;
            for (let j = 0; j < 3; j++) {
              c.fillStyle = j === 0 ? red : navy;
              c.beginPath();
              c.moveTo(x - size * 0.38, y + j * 0.23);
              c.lineTo(x + size * 0.38, y + j * 0.23 - 0.21);
              c.lineTo(x + size * 0.38, y + j * 0.23 - 0.08);
              c.lineTo(x - size * 0.38, y + j * 0.23 + 0.13);
              c.fill();
            }
          }
        } else if (isBooster) {
          text('RU', x, h * 0.29, size * 0.74, navy);
          c.fillStyle = red;
          c.fillRect(x - size * 0.25, h * 0.345, size * 0.5, h * 0.026);
        } else {
          text(code, x, h * 0.32, size * 0.61, navy);
          text('STAGE  0' + (stage + 1), x, h * 0.32 + size * 0.51, size * 0.22, navy);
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
