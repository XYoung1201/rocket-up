import * as T from 'three';
import { rand } from './util';
import { Workspace } from '../wasm';

/** 周期性值噪声。各通道分别为山地、云、湍流和细颗粒，所有特效共享一份 mip 链。 */
export function turbulence(size = 512) {
  const data = new Uint8Array(size * size * 4);
  const random = rand(0x1957);
  const layer = (count: number) => {
    const cells = Float32Array.from({ length: count * count }, () => random());
    const out = new Float32Array(size * size);
    for (let j = 0; j < size; j++) {
      const v = (j * count) / size,
        y = Math.floor(v),
        ty = v - y;
      const sy = ty * ty * (3 - 2 * ty);
      const a = y * count,
        b = ((y + 1) % count) * count;
      for (let i = 0; i < size; i++) {
        const u = (i * count) / size,
          x = Math.floor(u),
          tx = u - x;
        const sx = tx * tx * (3 - 2 * tx);
        const x1 = (x + 1) % count;
        out[j * size + i] =
          (1 - sy) * ((1 - sx) * cells[a + x] + sx * cells[a + x1]) + sy * ((1 - sx) * cells[b + x] + sx * cells[b + x1]);
      }
    }
    return out;
  };
  const [a, b, c, d, e, f] = [4, 8, 16, 32, 64, 128].map(layer);
  for (let k = 0; k < size * size; k++) {
    data[k * 4] = 255 * (a[k] * 0.46 + b[k] * 0.24 + c[k] * 0.15 + d[k] * 0.09 + e[k] * 0.04 + f[k] * 0.02);
    data[k * 4 + 1] = 255 * (b[k] * 0.42 + c[k] * 0.26 + d[k] * 0.16 + e[k] * 0.1 + f[k] * 0.06);
    data[k * 4 + 2] = 255 * (c[k] * 0.5 + d[k] * 0.28 + e[k] * 0.14 + f[k] * 0.08);
    data[k * 4 + 3] = 255 * random();
  }
  const t = new T.DataTexture(data, size, size);
  t.wrapS = t.wrapT = T.RepeatWrapping;
  t.magFilter = T.LinearFilter;
  t.minFilter = T.LinearMipmapLinearFilter;
  // 贴地视角下的地表颗粒需要各向异性采样，否则沿视线糊成条纹。
  t.anisotropy = 4;
  t.generateMipmaps = t.needsUpdate = true;
  return t;
}

export const noiseMap = turbulence();

let sharedVolume: T.Data3DTexture | undefined;
/** 烟雾、天空和尾焰共用的周期三维纹理，只生成一次。 */
export function flowTexture() {
  return (sharedVolume ??= volumeNoise());
}

const N = 96;
const octaves = [
  [4, 0.46],
  [8, 0.26],
  [16, 0.155],
  [32, 0.09],
  [48, 0.035],
];
const cellular = [
  [6, 147],
  [12, 74],
  [24, 34],
];

/** R 为多尺度值噪声，G 为多尺度 Worley 距离场，交错存储。 */
export function volumeData(simd = true): Uint8Array<ArrayBuffer> {
  const ws = simd ? Workspace.open() : null;
  return ws ? volumeSimd(ws) : volumeScalar();
}

function volumeSimd(ws: Workspace) {
  const random = rand(0x6f313),
    cells = N ** 3;
  const table = ws.reserve(48 ** 3 * 4),
    line = ws.reserve(49 * 4),
    grid = ws.reserve(cells * 4),
    packed = ws.reserve(cells * 2);
  const values = ws.floats(table, 48 ** 3);
  for (const [count, weight] of octaves) {
    for (let i = 0; i < count ** 3; i++) values[i] = random();
    ws.run.lattice(table, count, grid, N, weight, line);
  }
  ws.run.packValue(grid, packed, cells);
  for (const [count, amplitude] of cellular) {
    const span = N / count;
    let i = 0;
    for (let z = 0; z < count; z++)
      for (let y = 0; y < count; y++)
        for (let x = 0; x < count; x++) for (const c of [x, y, z]) values[i++] = (c + 0.06 + 0.88 * random()) * span;
    ws.run.worley(table, count ** 3, grid, N, span);
    ws.run.packWorley(grid, packed, cells, amplitude, span);
  }
  // 复制到独立缓冲，避免纹理长期持有整块计算内存。
  return ws.bytes(packed, cells * 2).slice();
}

function volumeScalar() {
  const random = rand(0x6f313);
  const grid = new Float32Array(N * N * N);
  const lerp = (x: number, y: number, s: number) => x + (y - x) * s;
  for (const [count, weight] of octaves) {
    const v = Float32Array.from({ length: count ** 3 }, () => random());
    const coords = Array.from({ length: N }, (_, i) => {
      const k = (count * i) / N,
        a = Math.floor(k),
        f = k - a;
      return { a, b: (a + 1) % count, t: f * f * (3 - 2 * f) };
    });
    for (let z = 0; z < N; z++)
      for (let y = 0; y < N; y++) {
        const p = coords[z],
          q = coords[y];
        const a = (p.a * count + q.a) * count,
          b = (p.a * count + q.b) * count;
        const c = (p.b * count + q.a) * count,
          d = (p.b * count + q.b) * count;
        for (let x = 0; x < N; x++) {
          const u = coords[x];
          const v0 = lerp(lerp(v[a + u.a], v[a + u.b], u.t), lerp(v[b + u.a], v[b + u.b], u.t), q.t);
          const v1 = lerp(lerp(v[c + u.a], v[c + u.b], u.t), lerp(v[d + u.a], v[d + u.b], u.t), q.t);
          grid[(z * N + y) * N + x] += weight * lerp(v0, v1, p.t);
        }
      }
  }
  // G 通道为多尺度 Worley 距离场。以特征点为中心光栅化有限邻域，
  // 重复采样时边界连续。与 R 通道的平滑平流场分开，避免整片烟同时伸缩。
  const packed = new Uint8Array(N * N * N * 2);
  for (let k = 0; k < grid.length; k++) packed[k * 2] = grid[k] * 255;
  for (const [count, amplitude] of cellular) {
    const span = N / count;
    grid.fill(span * span);
    for (let z = 0; z < count; z++)
      for (let y = 0; y < count; y++)
        for (let x = 0; x < count; x++) {
          const cx = (x + 0.06 + 0.88 * random()) * span,
            cy = (y + 0.06 + 0.88 * random()) * span,
            cz = (z + 0.06 + 0.88 * random()) * span;
          for (let k = Math.ceil(cz - span); k <= cz + span; k++) {
            const a = ((k + N) % N) * N * N;
            for (let j = Math.ceil(cy - span); j <= cy + span; j++) {
              const b = a + ((j + N) % N) * N,
                d = (k - cz) ** 2 + (j - cy) ** 2;
              if (d >= span * span) continue;
              for (let i = Math.ceil(cx - span); i <= cx + span; i++) {
                const index = b + ((i + N) % N);
                grid[index] = Math.min(grid[index], d + (i - cx) ** 2);
              }
            }
          }
        }
    for (let k = 0; k < grid.length; k++) packed[k * 2 + 1] += Math.floor(amplitude * (1 - Math.sqrt(grid[k]) / span));
  }
  return packed;
}

function volumeNoise() {
  const tex = new T.Data3DTexture(volumeData(), N, N, N);
  tex.format = T.RGFormat;
  tex.minFilter = T.LinearMipmapLinearFilter;
  tex.magFilter = T.LinearFilter;
  tex.generateMipmaps = true;
  tex.wrapS = tex.wrapT = tex.wrapR = T.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}
