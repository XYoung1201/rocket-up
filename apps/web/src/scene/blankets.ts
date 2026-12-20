/** 星体的多层隔热材料、散热面和光伏单元。贴图全由固定种子生成。 */
import * as T from 'three';
import { canvasTex, rand } from './util';
import { finish } from './hardware';
import { Workspace } from '../wasm';

const N = 512;
const folds = [5, 11, 23, 47, 89];

/** 隔热膜折痕的高度场。seed 在返回后继续用于薄膜颗粒，两种实现消耗相同个数的随机数。 */
export function creaseHeights(seed: () => number, simd = true): Float32Array {
  const ws = simd ? Workspace.open() : null;
  if (ws) {
    const size = 2 * 89 * 89;
    const table = ws.reserve(size * 8),
      out = ws.reserve(N * N * 4);
    const sites = ws.doubles(table, size);
    for (const count of folds) {
      for (let i = 0; i < 2 * count * count; i++) sites[i] = seed();
      ws.run.creases(table, count, out, N);
    }
    return ws.floats(out, N * N).slice();
  }
  const heights = new Float32Array(N * N);
  for (const count of folds) {
    const sites = Array.from({ length: count * count }, () => [seed(), seed()]);
    for (let j = 0; j < N; j++) {
      const y = (j * count) / N;
      for (let i = 0; i < N; i++) {
        const x = (i * count) / N;
        let a = 8,
          b = 8;
        for (let u = Math.floor(x) - 1; u <= Math.floor(x) + 1; u++) {
          for (let v = Math.floor(y) - 1; v <= Math.floor(y) + 1; v++) {
            const pt = sites[((u + count) % count) + count * ((v + count) % count)];
            const d = (pt[0] + u - x) ** 2 + (pt[1] + v - y) ** 2;
            if (d < a) {
              b = a;
              a = d;
            } else if (d < b) b = d;
          }
        }
        const gap = Math.sqrt(b) - Math.sqrt(a);
        heights[j * N + i] += Math.sqrt(N / count) * (0.66 * Math.sqrt(a) - 0.29 * Math.exp(-gap * 11));
      }
    }
  }
  return heights;
}

/** 多尺度折线高度场求法线，金属膜上的高光随太阳与观察方向变化。 */
export function insulation() {
  const seed = rand(1962);
  const heights = creaseHeights(seed);
  const normals = new Uint8Array(N * N * 4);
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const k = j * N + i;
      const dx = heights[j * N + ((i + N - 1) % N)] - heights[j * N + ((i + 1) % N)];
      const dy = heights[((j + N - 1) % N) * N + i] - heights[((j + 1) % N) * N + i];
      const n = 127 / Math.hypot(dx, dy, 2.05);
      normals.set([128 + n * dx, 128 + n * dy, 128 + n * 2.05, 255], k * 4);
    }
  const normalMap = new T.DataTexture(normals, N, N);
  normalMap.wrapS = normalMap.wrapT = T.RepeatWrapping;
  normalMap.minFilter = T.LinearMipmapLinearFilter;
  normalMap.magFilter = T.LinearFilter;
  normalMap.generateMipmaps = true;
  normalMap.needsUpdate = true;
  const map = canvasTex(N, N, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#db8120');
    g.addColorStop(0.35, '#ffc055');
    g.addColorStop(0.65, '#ef9a2d');
    g.addColorStop(1, '#ecb547');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h);
    for (let k = 0; k < w * h; k++) {
      const ao = 0.93 + 0.06 * (heights[k] - 4) + 0.025 * seed();
      for (let c = 0; c < 3; c++) data.data[k * 4 + c] *= ao;
    }
    ctx.putImageData(data, 0, 0);
    ctx.strokeStyle = '#744523';
    ctx.lineWidth = 8;
    ctx.strokeRect(3, 3, w - 6, h - 6);
    ctx.strokeStyle = '#ffdb95';
    ctx.lineWidth = 3;
    ctx.strokeRect(10, 10, w - 20, h - 20);
    ctx.fillStyle = '#583a22';
    for (let i = 24; i < N; i += 44) {
      for (const y of [10, h - 10]) {
        ctx.fillRect(i, y - 2, 5, 5);
        ctx.fillRect(y - 2, i, 5, 5);
      }
    }
  });
  return finish(0xffffff, 0.38, 0.65, { map, normalMap, envMapIntensity: 1.45 });
}

export function solarCells() {
  const random = rand(1958);
  const map = canvasTex(1024, 1024, (c, w, h) => {
    c.fillStyle = '#101b31';
    c.fillRect(0, 0, w, h);
    const nx = 12,
      ny = 22;
    const cw = w / nx,
      ch = h / ny;
    for (let i = 0; i < nx; i++)
      for (let j = 0; j < ny; j++) {
        const x = i * cw,
          y = j * ch;
        c.save();
        c.translate(x, y);
        const g = c.createLinearGradient(0, 0, cw, ch);
        g.addColorStop(0, random() > 0.5 ? '#1d4799' : '#295db7');
        g.addColorStop(0.5, '#223c83');
        g.addColorStop(1, '#12255c');
        c.fillStyle = g;
        c.beginPath();
        const cut = 7;
        c.moveTo(2, cut);
        c.lineTo(cut, 2);
        c.lineTo(cw - cut, 2);
        c.lineTo(cw - 2, cut);
        c.lineTo(cw - 2, ch - cut);
        c.lineTo(cw - cut, ch - 2);
        c.lineTo(cut, ch - 2);
        c.lineTo(2, ch - cut);
        c.closePath();
        c.fill();
        c.strokeStyle = '#5a7fc4';
        c.lineWidth = 1.4;
        c.stroke();
        c.fillStyle = 'rgba(175,210,249,.32)';
        for (let k = 8; k < cw - 6; k += 5) c.fillRect(k, 3, 0.9, ch - 6);
        c.fillStyle = '#94b4dc';
        c.fillRect(3, ch / 2, cw - 6, 1.2);
        c.fillStyle = '#fbd9a0';
        c.fillRect(cw * 0.27, 0, 6, 3);
        c.fillRect(cw * 0.65, 0, 6, 3);
        if (i % 3 === 0) {
          c.fillStyle = '#98a9c8';
          c.fillRect(0, 0, 1.65, ch);
        }
        c.restore();
      }
  });
  return finish(0xffffff, 0.26, 0.25, { map, envMapIntensity: 1.18 });
}

export function radiator() {
  const map = canvasTex(512, 512, (c, w, h) => {
    c.fillStyle = '#52657a';
    c.fillRect(0, 0, w, h);
    for (let x = 3; x < w; x += 64)
      for (let y = 3; y < h; y += 32) {
        c.fillStyle = (x + y) % 5 ? '#d5e1e4' : '#c8d3da';
        c.fillRect(x, y, 62, 31);
      }
  });
  return finish(0xffffff, 0.31, 0.27, { map });
}
