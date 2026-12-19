import * as T from 'three';
import { rand } from './util';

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
  t.generateMipmaps = t.needsUpdate = true;
  return t;
}

export const noiseMap = turbulence();
