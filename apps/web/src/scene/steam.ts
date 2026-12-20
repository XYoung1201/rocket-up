/**
 * 发射台导流槽两端的凝结云。低频密度按云团轨迹写入小体素网格，
 * 高频的翻滚、卷吸与光学厚度在片元着色器中计算。时间是唯一的动画输入。
 */
import { ease } from './kinematics';
import { rand } from './util';
import { Workspace } from '../wasm';

export const GRID = [160, 60, 80] as const;
export const TRENCH = 18.5; // 端墙距发射轴的距离，见 gantry.ts
export const GRADE = -8.35;

export function plumeExtent(t: number, ignition: number, scale: number) {
  const before = Math.max(0, Math.min(-ignition, t - ignition - 0.26));
  const surge = Math.max(0, t - 0.08);
  const solid = ignition === 0;
  // 喷气到达槽口后才开始增长。助推器启动后的冲击波传播得更快，随后减速。
  const run = 3 + 21 * (1 - Math.exp(-before * 0.68)) + (solid ? 68 : 51) * (1 - Math.exp(-surge * 0.48)) + 1.56 * surge;
  const rise = 3.3 + before * 5.78 + (solid ? 39 : 26) * (1 - Math.exp(-surge * 0.53)) + 1.74 * surge;
  const spread = 4.5 + before * 3.5 + (solid ? 39 : 31) * (1 - Math.exp(-surge * 0.47)) + 1.31 * surge;
  return [TRENCH + scale * run, rise * scale, spread * scale] as const;
}

const [NX, NY, NZ] = GRID;
const TAU = 2 * Math.PI;

export class SteamField {
  readonly data: Uint8Array<ArrayBuffer>;
  private readonly simd: Workspace | null;
  private readonly at: number = 0;
  private key = '';
  private sx = 0;
  private sy = 0;
  private sz = 0;
  // 在地面系包围盒上采样。间距随范围自适应，贴图中的距离只用于重建体积的粗轮廓。
  halfWidth = 0;
  height = 0;
  halfDepth = 0;

  /** simd 为 false 时使用标量实现，供不支持 WASM SIMD 的浏览器和等价性测试使用。 */
  constructor(simd = true) {
    this.simd = simd ? Workspace.open() : null;
    const size = NX * NY * NZ;
    if (this.simd) {
      this.at = this.simd.reserve(size);
      this.data = this.simd.bytes(this.at, size);
    } else this.data = new Uint8Array(size);
  }

  private ellipsoid(x: number, y: number, z: number, rx: number, ry: number, rz: number, weight = 1) {
    if (weight < 0.05 || ry < 0.025) return;
    const cx = this.sx * x + (NX - 1) * 0.5;
    const cy = this.sy * (y - GRADE) - 0.5;
    const cz = this.sz * z + (NZ - 1) * 0.5;
    const a = rx * this.sx,
      b = ry * this.sy,
      c = rz * this.sz;
    const x0 = Math.max(0, Math.ceil(cx - a)),
      x1 = Math.min(NX - 1, Math.floor(cx + a));
    const y0 = Math.max(0, Math.ceil(cy - b)),
      y1 = Math.min(NY - 1, Math.floor(cy + b));
    const z0 = Math.max(0, Math.ceil(cz - c)),
      z1 = Math.min(NZ - 1, Math.floor(cz + c));
    const gain = 255 * weight,
      ax = gain / (a * a),
      ay = gain / (b * b),
      az = gain / (c * c);
    if (this.simd) {
      this.simd.run.splat(this.at, NX, NY, cx, cy, cz, gain, ax, ay, az, x0, x1, y0, y1, z0, z1);
      return;
    }
    const out = this.data;
    for (let k = z0; k <= z1; k++) {
      const row = gain - az * (k - cz) * (k - cz);
      for (let j = y0; j <= y1; j++) {
        const q = row - ay * (j - cy) * (j - cy);
        if (q <= 0) continue;
        const o = (k * NY + j) * NX;
        for (let i = x0; i <= x1; i++) {
          const v = q - ax * (i - cx) * (i - cx);
          if (v > out[o + i]) out[o + i] = v;
        }
      }
    }
  }

  update(t: number, ignition: number, extent: { x: number; y: number; z: number }) {
    const key = [t, ignition, extent.x, extent.y, extent.z].join('|');
    if (this.key === key) return false;
    this.key = key;
    this.data.fill(0);
    const age = Math.max(0, t - ignition);
    const a = Math.max(0, t);
    const trail = Math.max(0, t - 3.1);
    const front = extent.x,
      h = extent.y,
      depth = extent.z;
    this.halfWidth = front + h * 0.94 + 2;
    this.height = h * 1.55 + 6;
    this.halfDepth = depth * 1.46 + 5;
    this.sx = (0.5 * NX) / this.halfWidth;
    this.sy = NY / this.height;
    this.sz = (0.5 * NZ) / this.halfDepth;
    const random = rand(0xf2174);
    const flow = Math.log1p(0.61 * age) + 0.58 * Math.log1p(0.88 * a);
    for (const side of [-1, 1]) {
      const start = age - (side > 0 ? 0.214 : 0.292);
      const scale = ease(start, 0, 0.35);
      const run = (front - TRENCH) * (side > 0 ? 1.03 : 0.893);
      const reach = TRENCH + run;
      const size = h * (side > 0 ? 0.99 : 0.87);
      const bottom = GRADE + trail * 0.68;
      const cork = side * 0.15;
      const swell = ease(a, 0.08, 1.17);
      const puff = (x: number, y: number, z: number, rx: number, ry: number, rz: number, w = 1) =>
        this.ellipsoid(x * side, bottom + y, z, rx, ry, rz, w * scale);

      // 槽外主流贴地射出，顶到静止空气后抬升。中心保留连续的低空补给层。
      puff(TRENCH + 0.486 * run, 0.123 * size, 0, 0.68 * run + 0.13 * size, 0.196 * size, 0.62 * depth);
      puff(reach - 0.136 * size, 0.321 * size, 0.037 * depth, 0.72 * size, 0.544 * size, 0.69 * depth);
      puff(reach - 0.495 * size, 0.242 * size, 0.018 * depth, 0.526 * size, 0.437 * size, 0.55 * depth);
      for (let i = 0; i < 9; i++) {
        const f = 0.13 + i * 0.103;
        const sz = (0.13 + f * 0.232) * size;
        const z = (random() - 0.5) * depth * 0.44;
        const y = size * (0.073 + 0.252 * f) + 0.061 * size * Math.sin(i * 1.75 - flow * 2.3 + cork);
        puff(TRENCH + run * f, y, z, sz + 0.16 * run, sz, 0.79 * sz + 0.132 * depth);
      }

      // 大涡上部卷回发射台，迎风面的小涡绕各自的局部中心翻卷。
      // 两侧的深度、源相位和速度独立，位置由绝对任务时刻计算，可直接跳帧。
      for (let i = 0; i < 15; i++) {
        const f = (i % 5) / 4;
        const lobe = Math.floor(i / 5);
        const phase = (random() - 0.5) * 2.19;
        const spin = flow * (0.47 + random() * 0.36) + phase;
        const arc = 0.15 + Math.sin(spin + f * 1.18) * 0.87 + f * 0.291;
        const x = reach + size * (0.22 * Math.cos(arc) - 0.186 - 0.652 * f);
        const y = size * (0.278 + 0.253 * Math.sin(arc) + 0.146 * random() - 0.061 * lobe);
        const z = (lobe - 1) * 0.294 * depth + 0.205 * depth * (random() - 0.5) + 0.09 * depth * Math.sin(phase + flow * 1.32);
        const r = size * (0.205 + 0.164 * random()) * (1 - 0.15 * f);
        puff(x, y, z, 1.17 * r, r, r * 0.96 + 0.05 * depth);
        for (let j = 0; j < 6; j++) {
          const phi = (TAU * (j + random() * 0.55)) / 6 + spin * 1.13;
          const beta = random() * 2 - 1;
          const rad = (0.315 + random() * 0.31) * r;
          const orbit = r * (0.739 + 0.205 * random());
          const offset = orbit * Math.sqrt(1 - beta * beta);
          puff(
            x + offset * Math.cos(phi),
            y + offset * Math.sin(phi),
            z + orbit * beta,
            rad * 1.1,
            rad,
            rad * 0.95,
            0.79 + random() * 0.203,
          );
        }
      }

      // 先行的贴地浪头和卷入的尘雾，扩散比悬浮蒸汽更远。
      for (let i = 0; i < 22; i++) {
        const fraction = 0.08 + random() * 0.92;
        const stage = (TAU * i) / 22;
        const x = TRENCH + run * fraction + size * (0.147 + 0.254 * Math.cos(stage)) * fraction;
        const y = size * (0.018 + random() * 0.082 + 0.025 * Math.sin(flow * 2 + stage));
        const z = depth * (0.297 + 0.437 * fraction) * Math.sin(stage + 0.119 * flow);
        const r = (0.125 + random() * 0.15) * size;
        puff(x, y, z, r * 1.34, r * 0.76, r * 1.33, 0.79 + 0.16 * random());
        puff(x * 0.91, 0.024 * size, z * 0.76, r * 2.01, r * 0.47, r * 1.63, 0.76);
      }

      // 离台后射流不再完全受槽壁约束。平台两侧的次生汽团向观察者扩散。
      const spill = 1 - Math.exp(-a * 0.615);
      const wash = 1 - ease(t, 3.7, 9);
      for (let i = 0; i < 17; i++) {
        const angle = (i / 16 - 0.5) * 2.88;
        const offset = random();
        const theta = angle + Math.sin(i + flow) * 0.092;
        const d = spill * (0.29 + 0.68 * offset);
        const x = 3.9 + (run * 0.816 + 6) * Math.cos(theta) * d;
        const z = (depth * 0.824 + 8) * Math.sin(theta) * d;
        const r = 1.78 + spill * size * (0.143 + 0.171 * random());
        const y = r * (0.286 + 0.63 * random()) + Math.sin(flow * 2.6 + angle) * 0.137 * r;
        puff(x, y, z, r * 1.38, r * 0.87, r * 1.22, swell * (0.57 + 0.43 * wash));
      }
    }
    return true;
  }
}
