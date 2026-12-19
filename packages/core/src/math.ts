/**
 * 基础数学：三维向量、四元数（标量在后 [x,y,z,w]，Hamilton 约定）、3×3 矩阵。
 * 姿态四元数 q 表示 本体系 → 惯性系 的旋转：v_I = q ⊗ v_B ⊗ q*。
 */
export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];
export type Mat3 = [number, number, number, number, number, number, number, number, number];

export const DEG = Math.PI / 180;
export const RAD = 180 / Math.PI;

export const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const wrapPi = (a: number) => {
  a = (a + Math.PI) % (2 * Math.PI);
  if (a < 0) a += 2 * Math.PI;
  return a - Math.PI;
};
export const wrap2Pi = (a: number) => {
  a %= 2 * Math.PI;
  return a < 0 ? a + 2 * Math.PI : a;
};

/* ---------------- Vec3 ---------------- */
export const v3 = (x = 0, y = 0, z = 0): Vec3 => [x, y, z];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const addScaled = (a: Vec3, b: Vec3, s: number): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const norm = (a: Vec3) => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
export const unit = (a: Vec3): Vec3 => {
  const n = norm(a);
  return n > 1e-300 ? [a[0] / n, a[1] / n, a[2] / n] : [0, 0, 0];
};
export const neg = (a: Vec3): Vec3 => [-a[0], -a[1], -a[2]];
export const angleBetween = (a: Vec3, b: Vec3) => {
  const c = norm(cross(a, b));
  return Math.atan2(c, dot(a, b));
};
/** 任意一个与 a 垂直的单位向量 */
export const perpendicular = (a: Vec3): Vec3 => {
  const u = unit(a);
  const t: Vec3 = Math.abs(u[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return unit(cross(u, t));
};

/* ---------------- Mat3（行主序） ---------------- */
export const mat3 = (...m: number[]): Mat3 => m as Mat3;
export const mIdentity = (): Mat3 => [1, 0, 0, 0, 1, 0, 0, 0, 1];
export const mDiag = (a: number, b: number, c: number): Mat3 => [a, 0, 0, 0, b, 0, 0, 0, c];
export const mulMV = (m: Mat3, v: Vec3): Vec3 => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];
export const mulMtV = (m: Mat3, v: Vec3): Vec3 => [
  m[0] * v[0] + m[3] * v[1] + m[6] * v[2],
  m[1] * v[0] + m[4] * v[1] + m[7] * v[2],
  m[2] * v[0] + m[5] * v[1] + m[8] * v[2],
];
export const mulMM = (a: Mat3, b: Mat3): Mat3 => {
  const r = new Array(9) as Mat3;
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  return r;
};
export const transpose = (m: Mat3): Mat3 => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
export const mAdd = (a: Mat3, b: Mat3): Mat3 => a.map((x, i) => x + b[i]) as Mat3;
export const mScale = (a: Mat3, s: number): Mat3 => a.map((x) => x * s) as Mat3;
export const det3 = (m: Mat3) =>
  m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
export const inv3 = (m: Mat3): Mat3 => {
  const d = det3(m) || 1e-300;
  return [
    (m[4] * m[8] - m[5] * m[7]) / d,
    (m[2] * m[7] - m[1] * m[8]) / d,
    (m[1] * m[5] - m[2] * m[4]) / d,
    (m[5] * m[6] - m[3] * m[8]) / d,
    (m[0] * m[8] - m[2] * m[6]) / d,
    (m[2] * m[3] - m[0] * m[5]) / d,
    (m[3] * m[7] - m[4] * m[6]) / d,
    (m[1] * m[6] - m[0] * m[7]) / d,
    (m[0] * m[4] - m[1] * m[3]) / d,
  ];
};
export const skew = (v: Vec3): Mat3 => [0, -v[2], v[1], v[2], 0, -v[0], -v[1], v[0], 0];
/** 由三列基向量构造矩阵（列 = 本体轴在参考系中的表示） */
export const fromColumns = (a: Vec3, b: Vec3, c: Vec3): Mat3 => [a[0], b[0], c[0], a[1], b[1], c[1], a[2], b[2], c[2]];
export const rotX = (a: number): Mat3 => {
  const c = Math.cos(a), s = Math.sin(a);
  return [1, 0, 0, 0, c, -s, 0, s, c];
};
export const rotY = (a: number): Mat3 => {
  const c = Math.cos(a), s = Math.sin(a);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
};
export const rotZ = (a: number): Mat3 => {
  const c = Math.cos(a), s = Math.sin(a);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
};

/* ---------------- Quaternion [x,y,z,w] ---------------- */
export const qIdentity = (): Quat => [0, 0, 0, 1];
export const qMul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
export const qConj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
export const qNormalize = (q: Quat): Quat => {
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
};
export const qFromAxisAngle = (axis: Vec3, ang: number): Quat => {
  const u = unit(axis);
  const s = Math.sin(ang / 2);
  return [u[0] * s, u[1] * s, u[2] * s, Math.cos(ang / 2)];
};
/** 用四元数旋转向量（本体 → 参考） */
export const qRotate = (q: Quat, v: Vec3): Vec3 => {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
};
/** 逆旋转（参考 → 本体） */
export const qRotateInv = (q: Quat, v: Vec3): Vec3 => qRotate(qConj(q), v);
export const qToMat = (q: Quat): Mat3 => {
  const [x, y, z, w] = q;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
};
export const qFromMat = (m: Mat3): Quat => {
  const tr = m[0] + m[4] + m[8];
  let x: number, y: number, z: number, w: number;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    w = 0.25 * s; x = (m[7] - m[5]) / s; y = (m[2] - m[6]) / s; z = (m[3] - m[1]) / s;
  } else if (m[0] > m[4] && m[0] > m[8]) {
    const s = Math.sqrt(1 + m[0] - m[4] - m[8]) * 2;
    w = (m[7] - m[5]) / s; x = 0.25 * s; y = (m[1] + m[3]) / s; z = (m[2] + m[6]) / s;
  } else if (m[4] > m[8]) {
    const s = Math.sqrt(1 + m[4] - m[0] - m[8]) * 2;
    w = (m[2] - m[6]) / s; x = (m[1] + m[3]) / s; y = 0.25 * s; z = (m[5] + m[7]) / s;
  } else {
    const s = Math.sqrt(1 + m[8] - m[0] - m[4]) * 2;
    w = (m[3] - m[1]) / s; x = (m[2] + m[6]) / s; y = (m[5] + m[7]) / s; z = 0.25 * s;
  }
  return qNormalize([x, y, z, w]);
};
/** 由本体三轴在惯性系中的表示构造 q（本体→惯性） */
export const qFromBasis = (xb: Vec3, yb: Vec3, zb: Vec3): Quat => qFromMat(fromColumns(xb, yb, zb));
/** 误差四元数的旋转角（rad） */
export const qAngle = (q: Quat) => 2 * Math.acos(clamp(Math.abs(q[3]), 0, 1));
/** 小角度误差向量 2·vec(q)·sign(w) */
export const qErrVec = (q: Quat): Vec3 => {
  const s = q[3] < 0 ? -2 : 2;
  return [q[0] * s, q[1] * s, q[2] * s];
};
export const qSlerp = (a: Quat, b: Quat, t: number): Quat => {
  let c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  let bb = b;
  if (c < 0) { c = -c; bb = [-b[0], -b[1], -b[2], -b[3]]; }
  if (c > 0.9995) return qNormalize([lerp(a[0], bb[0], t), lerp(a[1], bb[1], t), lerp(a[2], bb[2], t), lerp(a[3], bb[3], t)]);
  const th = Math.acos(c), s = Math.sin(th);
  const wa = Math.sin((1 - t) * th) / s, wb = Math.sin(t * th) / s;
  return [a[0] * wa + bb[0] * wb, a[1] * wa + bb[1] * wb, a[2] * wa + bb[2] * wb, a[3] * wa + bb[3] * wb];
};
/** q̇ = ½ q ⊗ [ω, 0]（ω 为本体系角速度） */
export const qDeriv = (q: Quat, w: Vec3): Quat => {
  const d = qMul(q, [w[0], w[1], w[2], 0]);
  return [d[0] * 0.5, d[1] * 0.5, d[2] * 0.5, d[3] * 0.5];
};
/** 本体系角速度 ω 下按精确指数映射推进四元数 */
export const qIntegrate = (q: Quat, w: Vec3, dt: number): Quat => {
  const n = norm(w);
  if (n * dt < 1e-12) return q;
  return qNormalize(qMul(q, qFromAxisAngle(w, n * dt)));
};
/** 3-2-1 欧拉角（yaw, pitch, roll）→ 四元数，旋转 参考→本体 的姿态 */
export const qFromEuler321 = (yaw: number, pitch: number, roll: number): Quat => {
  const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2);
  const cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2);
  const cr = Math.cos(roll / 2), sr = Math.sin(roll / 2);
  return [
    sr * cp * cy - cr * sp * sy,
    cr * sp * cy + sr * cp * sy,
    cr * cp * sy - sr * sp * cy,
    cr * cp * cy + sr * sp * sy,
  ];
};
/** 四元数 → 3-2-1 欧拉角 [roll, pitch, yaw] */
export const qToEuler321 = (q: Quat): Vec3 => {
  const [x, y, z, w] = q;
  const roll = Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y));
  const pitch = Math.asin(clamp(2 * (w * y - z * x), -1, 1));
  const yaw = Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
  return [roll, pitch, yaw];
};

/* ---------------- 随机数（可复现） ---------------- */
export class Rng {
  private s: number;
  private spare: number | null = null;
  constructor(seed = 20261218) {
    this.s = seed >>> 0 || 1;
  }
  next() {
    // mulberry32
    let t = (this.s += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  gauss() {
    if (this.spare !== null) {
      const s = this.spare;
      this.spare = null;
      return s;
    }
    let u = 0, v = 0, s = 0;
    do {
      u = this.next() * 2 - 1;
      v = this.next() * 2 - 1;
      s = u * u + v * v;
    } while (s >= 1 || s === 0);
    const m = Math.sqrt((-2 * Math.log(s)) / s);
    this.spare = v * m;
    return u * m;
  }
  gauss3(sigma: number): Vec3 {
    return [this.gauss() * sigma, this.gauss() * sigma, this.gauss() * sigma];
  }
}
