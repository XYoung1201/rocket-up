/**
 * 大气模型：
 *  - 0–86 km：1976 美国标准大气（位势高度分层、温度递减率精确解析式）
 *  - 86–1000 km：Vallado 指数分段密度表（可乘以太阳活动系数），温度用热层渐近式
 */
import { GAMMA_AIR, R_AIR } from '../constants';

export interface AtmoState {
  rho: number; // kg/m^3
  p: number; // Pa
  T: number; // K
  a: number; // 声速 m/s
}

const R0 = 6356766; // US76 位势高度参考半径
const G0 = 9.80665;
// 基准位势高度(m)、温度递减率(K/m)、基准温度(K)、基准压强(Pa)
const LAYERS: [number, number, number, number][] = [
  [0, -0.0065, 288.15, 101325.0],
  [11000, 0.0, 216.65, 22632.06],
  [20000, 0.001, 216.65, 5474.889],
  [32000, 0.0028, 228.65, 868.0187],
  [47000, 0.0, 270.65, 110.9063],
  [51000, -0.0028, 270.65, 66.93887],
  [71000, -0.002, 214.65, 3.95642],
  [84852, 0.0, 186.946, 0.3734],
];

// 高度 km、基准密度 kg/m3、标高 km（Vallado, Fundamentals of Astrodynamics, Table 8-4）
const EXP_TABLE: [number, number, number][] = [
  [86, 6.958e-6, 5.6],
  [90, 3.396e-6, 5.382],
  [100, 5.297e-7, 5.877],
  [110, 9.661e-8, 7.263],
  [120, 2.438e-8, 9.473],
  [130, 8.484e-9, 12.636],
  [140, 3.845e-9, 16.149],
  [150, 2.07e-9, 22.523],
  [180, 5.464e-10, 29.74],
  [200, 2.789e-10, 37.105],
  [250, 7.248e-11, 45.546],
  [300, 2.418e-11, 53.628],
  [350, 9.518e-12, 53.298],
  [400, 3.725e-12, 58.515],
  [450, 1.585e-12, 60.828],
  [500, 6.967e-13, 63.822],
  [600, 1.454e-13, 71.835],
  [700, 3.614e-14, 88.667],
  [800, 1.17e-14, 124.64],
  [900, 5.245e-15, 181.05],
  [1000, 3.019e-15, 268.0],
];

function us76(z: number): AtmoState {
  const h = (R0 * z) / (R0 + z); // 位势高度
  let i = 0;
  for (let k = 1; k < LAYERS.length; k++) if (h >= LAYERS[k][0]) i = k;
  const [hb, L, Tb, pb] = LAYERS[i];
  const dh = h - hb;
  let T: number, p: number;
  if (Math.abs(L) < 1e-12) {
    T = Tb;
    p = pb * Math.exp((-G0 * dh) / (R_AIR * Tb));
  } else {
    T = Tb + L * dh;
    p = pb * Math.pow(Tb / T, G0 / (R_AIR * L));
  }
  const rho = p / (R_AIR * T);
  return { rho, p, T, a: Math.sqrt(GAMMA_AIR * R_AIR * T) };
}

/**
 * @param alt 几何高度 m
 * @param densityScale 热层密度系数（太阳活动高/低年约 0.3–3）
 */
export function atmosphere(alt: number, densityScale = 1): AtmoState {
  if (alt < 0) alt = 0;
  if (alt <= 86000) return us76(alt);
  const km = alt / 1000;
  if (km >= 1000) {
    const [h0, r0, H] = EXP_TABLE[EXP_TABLE.length - 1];
    const rho = r0 * Math.exp(-(km - h0) / H) * densityScale;
    return { rho, p: 0, T: 1000, a: 600 };
  }
  let i = 0;
  for (let k = 1; k < EXP_TABLE.length; k++) if (km >= EXP_TABLE[k][0]) i = k;
  const [h0, r0, H] = EXP_TABLE[i];
  // 86–150 km 内向 1 平滑过渡太阳活动系数，避免低层被缩放
  const sc = 1 + (densityScale - 1) * Math.min(1, Math.max(0, (km - 100) / 50));
  const rho = r0 * Math.exp(-(km - h0) / H) * sc;
  const T = 1000 - (1000 - 186.9) * Math.exp(-0.019 * (km - 86));
  const p = rho * R_AIR * T;
  return { rho, p, T, a: Math.sqrt(GAMMA_AIR * R_AIR * T) };
}
