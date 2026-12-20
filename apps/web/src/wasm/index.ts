/** WASM SIMD 计算内核的加载与线性内存分配。浏览器不支持 SIMD 时返回 null，由调用方使用等价的 JS 实现。 */
import { KERNELS } from './kernels';

interface Kernels {
  memory: WebAssembly.Memory;
  splat(
    out: number, nx: number, ny: number,
    cx: number, cy: number, cz: number,
    gain: number, ax: number, ay: number, az: number,
    x0: number, x1: number, y0: number, y1: number, z0: number, z1: number,
  ): void;
  lattice(values: number, count: number, grid: number, n: number, weight: number, line: number): void;
  worley(points: number, total: number, grid: number, n: number, span: number): void;
  packValue(grid: number, out: number, cells: number): void;
  packWorley(grid: number, out: number, cells: number, amplitude: number, span: number): void;
  creases(sites: number, count: number, heights: number, n: number): void;
}

const PAGE = 65536;
let compiled: WebAssembly.Module | null | undefined;

/** 每个使用者拥有独立的线性内存，用完随实例一起回收。 */
export class Workspace {
  private constructor(
    readonly run: Kernels,
    private top: number,
  ) {}

  static open(): Workspace | null {
    if (compiled === undefined) {
      try {
        compiled = new WebAssembly.Module(Uint8Array.from(atob(KERNELS), (c) => c.charCodeAt(0)));
      } catch {
        compiled = null;
      }
    }
    if (!compiled) return null;
    const run = new WebAssembly.Instance(compiled, { env: { abort() {} } }).exports as unknown as Kernels;
    return new Workspace(run, run.memory.buffer.byteLength);
  }

  /** 预留 16 字节对齐的区域。扩容会使旧视图失效，须先完成全部分配再调用 view。 */
  reserve(bytes: number) {
    const at = this.top;
    this.top += (bytes + 15) & ~15;
    const missing = this.top - this.run.memory.buffer.byteLength;
    if (missing > 0) this.run.memory.grow(Math.ceil(missing / PAGE));
    return at;
  }
  bytes(at: number, length: number) {
    return new Uint8Array(this.run.memory.buffer as ArrayBuffer, at, length);
  }
  floats(at: number, length: number) {
    return new Float32Array(this.run.memory.buffer, at, length);
  }
  doubles(at: number, length: number) {
    return new Float64Array(this.run.memory.buffer, at, length);
  }
}
