/**
 * AssemblyScript 计算内核，编译为 WASM SIMD。修改后运行 npm run build:wasm -w @rocket-up/web。
 * 不使用运行时和垃圾回收，所有缓冲地址由 src/wasm/index.ts 分配。
 */

/** 椭球密度 gain·(1 − r²) 与已有体素取最大值。行宽必须为 16 的倍数。 */
export function splat(
  out: usize, nx: i32, ny: i32,
  cx: f32, cy: f32, cz: f32,
  gain: f32, ax: f32, ay: f32, az: f32,
  x0: i32, x1: i32, y0: i32, y1: i32, z0: i32, z1: i32,
): void {
  const lane = f32x4(0, 1, 2, 3), wide = f32x4.splat(4), scale = f32x4.splat(ax);
  for (let k = z0; k <= z1; k++) {
    const dz = <f32>k - cz, row = gain - az * dz * dz;
    for (let j = y0; j <= y1; j++) {
      const dy = <f32>j - cy, q = row - ay * dy * dy;
      if (q <= 0) continue;
      const half = sqrt<f32>(q / ax);
      const a = max<i32>(x0, <i32>ceil<f32>(cx - half)), b = min<i32>(x1, <i32>floor<f32>(cx + half));
      const line = out + <usize>((k * ny + j) * nx), level = f32x4.splat(q);
      for (let i = a & ~15; i <= b; i += 16) {
        let d = f32x4.add(f32x4.splat(<f32>i - cx), lane);
        const v0 = i32x4.trunc_sat_f32x4_s(f32x4.sub(level, f32x4.mul(scale, f32x4.mul(d, d))));
        d = f32x4.add(d, wide);
        const v1 = i32x4.trunc_sat_f32x4_s(f32x4.sub(level, f32x4.mul(scale, f32x4.mul(d, d))));
        d = f32x4.add(d, wide);
        const v2 = i32x4.trunc_sat_f32x4_s(f32x4.sub(level, f32x4.mul(scale, f32x4.mul(d, d))));
        d = f32x4.add(d, wide);
        const v3 = i32x4.trunc_sat_f32x4_s(f32x4.sub(level, f32x4.mul(scale, f32x4.mul(d, d))));
        const bytes = i8x16.narrow_i16x8_u(i16x8.narrow_i32x4_s(v0, v1), i16x8.narrow_i32x4_s(v2, v3));
        const p = line + i;
        v128.store(p, i8x16.max_u(v128.load(p), bytes));
      }
    }
  }
}

// @ts-ignore: decorator
@inline function mixf(a: f32, b: f32, t: f32): f32 { return a + (b - a) * t; }
// @ts-ignore: decorator
@inline function fade(t: f32): f32 { return t * t * (3 - 2 * t); }

/** 周期三维值噪声。先在 y、z 方向合并晶格行，再沿 x 插值，每行只做一次双线性混合。 */
export function lattice(v: usize, count: i32, grid: usize, n: i32, weight: f32, line: usize): void {
  for (let z = 0; z < n; z++) {
    const kz = <f32>(count * z) / <f32>n, za = <i32>kz, zb = (za + 1) % count, tz = fade(kz - <f32>za);
    for (let y = 0; y < n; y++) {
      const ky = <f32>(count * y) / <f32>n, ya = <i32>ky, yb = (ya + 1) % count, ty = fade(ky - <f32>ya);
      const a = v + (<usize>((za * count + ya) * count) << 2), b = v + (<usize>((za * count + yb) * count) << 2);
      const c = v + (<usize>((zb * count + ya) * count) << 2), d = v + (<usize>((zb * count + yb) * count) << 2);
      for (let i = 0; i < count; i++) {
        const o = <usize>i << 2;
        store<f32>(line + o, mixf(mixf(load<f32>(a + o), load<f32>(b + o), ty), mixf(load<f32>(c + o), load<f32>(d + o), ty), tz));
      }
      store<f32>(line + (<usize>count << 2), load<f32>(line));
      let out = grid + (<usize>((z * n + y) * n) << 2);
      for (let x = 0; x < n; x++) {
        const kx = <f32>(count * x) / <f32>n, xa = <i32>kx, p = line + (<usize>xa << 2);
        store<f32>(out, load<f32>(out) + weight * mixf(load<f32>(p), load<f32>(p, 4), fade(kx - <f32>xa)));
        out += 4;
      }
    }
  }
}

/** 周期 Worley 距离平方场。points 为各晶格特征点的 x、y、z 坐标（体素单位）。 */
export function worley(points: usize, total: i32, grid: usize, n: i32, span: f32): void {
  const limit = span * span, cells = n * n * n;
  const fill = f32x4.splat(limit), lane = f32x4(0, 1, 2, 3);
  for (let i = 0; i < cells; i += 4) v128.store(grid + (<usize>i << 2), fill);
  for (let m = 0; m < total; m++) {
    const cx = load<f32>(points), cy = load<f32>(points, 4), cz = load<f32>(points, 8);
    points += 12;
    for (let k = <i32>ceil<f32>(cz - span); <f32>k <= cz + span; k++) {
      const plane = ((k + n) % n) * n, dz = <f32>k - cz;
      for (let j = <i32>ceil<f32>(cy - span); <f32>j <= cy + span; j++) {
        const dy = <f32>j - cy, d = dz * dz + dy * dy;
        if (d >= limit) continue;
        const row = grid + (<usize>((plane + ((j + n) % n)) * n) << 2);
        const half = sqrt<f32>(limit - d), base = f32x4.splat(d);
        let i = <i32>ceil<f32>(cx - half);
        const end = <i32>floor<f32>(cx + half);
        while (i <= end) {
          const at = (i + n) % n, p = row + (<usize>at << 2);
          if (i + 3 <= end && at + 3 < n) {
            const dx = f32x4.add(f32x4.splat(<f32>i - cx), lane);
            v128.store(p, f32x4.min(v128.load(p), f32x4.add(base, f32x4.mul(dx, dx))));
            i += 4;
          } else {
            const dx = <f32>i - cx;
            store<f32>(p, min<f32>(load<f32>(p), d + dx * dx));
            i++;
          }
        }
      }
    }
  }
}

/** 写入交错的 RG8 纹理。 */
export function packValue(grid: usize, out: usize, cells: i32): void {
  for (let k = 0; k < cells; k++) store<u8>(out + (<usize>k << 1), <u8>(load<f32>(grid + (<usize>k << 2)) * 255));
}
export function packWorley(grid: usize, out: usize, cells: i32, amplitude: f32, span: f32): void {
  const inv: f32 = 1 / span;
  for (let k = 0; k < cells; k++) {
    const p = out + (<usize>k << 1);
    store<u8>(p, load<u8>(p, 1) + <u8>(amplitude * (1 - sqrt<f32>(load<f32>(grid + (<usize>k << 2))) * inv)), 1);
  }
}

/** 隔热膜的一层折痕高度。sites 为 count × count 个晶格内偏移，按 u + count·v 排列。 */
export function creases(sites: usize, count: i32, heights: usize, n: i32): void {
  const gain = sqrt<f64>(<f64>n / <f64>count);
  for (let j = 0; j < n; j++) {
    const y = <f64>(j * count) / <f64>n, v0 = <i32>y;
    for (let i = 0; i < n; i++) {
      const x = <f64>(i * count) / <f64>n, u0 = <i32>x;
      let a: f64 = 8, b: f64 = 8;
      for (let v = v0 - 1; v <= v0 + 1; v++) {
        const line = ((v + count) % count) * count;
        for (let u = u0 - 1; u <= u0 + 1; u++) {
          const p = sites + (<usize>(line + ((u + count) % count)) << 4);
          const dx = load<f64>(p) + <f64>u - x, dy = load<f64>(p, 8) + <f64>v - y, d = dx * dx + dy * dy;
          if (d < a) { b = a; a = d; } else if (d < b) b = d;
        }
      }
      const near = sqrt<f64>(a), gap = sqrt<f64>(b) - near, o = heights + (<usize>(j * n + i) << 2);
      store<f32>(o, <f32>(<f64>load<f32>(o) + gain * (0.66 * near - 0.29 * Math.exp(-gap * 11))));
    }
  }
}
