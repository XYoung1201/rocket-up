/** 可摆开的勤务臂、塔吊和发射平台。局部 +X 东，+Y 天，+Z 南，导流通道沿 X 贯通。 */
import * as T from 'three';
import type { VehicleGeometry } from '@rocket-up/core';
import { canvasTex } from './util';
import { waterOutlets } from './kinematics';
import { Hardware, finish, TAU, radial, type XYZ } from './hardware';
import { launchDeck, pouredConcrete } from './surfaces';

export function padFinishes() {
  return {
    red: finish(0xb33123, 0.55, 0.41),
    vermilion: finish(0xe1472c, 0.57, 0.32),
    white: finish(0xe0e4e0, 0.6, 0.19),
    ivory: finish(0xb4b9b4, 0.72, 0.23),
    steel: finish(0x64707b, 0.36, 0.62),
    alloy: finish(0xc5ced3, 0.28, 0.74),
    blue: finish(0x205688, 0.46, 0.42),
    dark: finish(0x283241, 0.72, 0.32),
    gold: finish(0xe59c27, 0.53, 0.29),
    black: finish(0x161d26, 0.66, 0.14),
    concrete: pouredConcrete(),
    deck: launchDeck(),
    glass: finish(0x2e506c, 0.16, 0.42, { emissive: 0x0b1a25 }),
    lamp: new T.MeshBasicMaterial({ color: new T.Color(2.35, 2.02, 1.6) }),
    beacon: new T.MeshBasicMaterial({ color: new T.Color(3.8, 0.021, 0.008) }),
  };
}
export type PadPalette = ReturnType<typeof padFinishes>;

function rail(hw: Hardware, mat: T.Material, a: XYZ, b: XYZ, height = 1.02) {
  const n = Math.ceil(Math.hypot(a[0] - b[0], a[2] - b[2]) / 1.9);
  for (const h of [height * 0.53, height]) hw.rod(mat, [a[0], a[1] + h, a[2]], [b[0], b[1] + h, b[2]], 0.032, 5);
  for (let i = 0; i <= n; i++) {
    const p = a.map((v, j) => T.MathUtils.lerp(v, b[j], i / n)) as XYZ;
    hw.rod(mat, p, [p[0], p[1] + height, p[2]], 0.033, 5);
  }
}

function safetyPlate() {
  const map = canvasTex(1024, 128, (c, w, h) => {
    c.fillStyle = '#181915';
    c.fillRect(0, 0, w, h);
    c.fillStyle = '#e7ac32';
    for (let x = -128; x < w + 128; x += 124) {
      c.beginPath();
      c.moveTo(x, 0);
      c.lineTo(x + 62, 0);
      c.lineTo(x - 18, h);
      c.lineTo(x - 80, h);
      c.closePath();
      c.fill();
    }
  });
  return finish(0xffffff, 0.53, 0.21, { map });
}

function towerInsignia() {
  const map = canvasTex(256, 1024, (c, w, h) => {
    c.fillStyle = '#ebebe1';
    c.fillRect(0, 0, w, h);
    c.fillStyle = '#163051';
    c.fillRect(0, 0, w, 203);
    c.fillStyle = '#ce3423';
    c.fillRect(0, 203, w, 21);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = 'bold 136px Bahnschrift, Arial';
    c.fillStyle = '#ffffff';
    c.fillText('01', w * 0.5, 107);
    c.translate(w * 0.5, 619);
    c.rotate(-Math.PI / 2);
    c.font = 'bold 119px Bahnschrift, Arial';
    c.fillStyle = '#142d4b';
    c.fillText('ROCKET UP', 0, 0);
  });
  return finish(0xffffff, 0.65, 0.12, { map });
}

function umbilical(m: PadPalette, length: number, level: number) {
  const a = new Hardware();
  const h = level === 2 ? 1.1 : 0.89;
  const z = 0.79;
  a.cyl(m.dark, [0, 0, 0], 0.47, 2.3, 18);
  a.cyl(m.alloy, [0, 0, 0], 0.271, 2.76, 18);
  for (const side of [-1, 1]) {
    a.ring(m.gold, [0, side * 1.05, 0], 0.482, 0.046, 18);
    for (const y of [-0.45, h - 0.45]) a.box(m.red, [length / 2, y, side * z], [length, 0.138, 0.14]);
    const n = Math.ceil(length / 1.25);
    for (let i = 0; i < n; i++) {
      const lo = (i * length) / n,
        hi = ((i + 1) * length) / n;
      a.rod(m.ivory, [lo, -0.45 + (i % 2) * h, z * side], [hi, -0.45 + ((i + 1) % 2) * h, z * side], 0.065, 6);
    }
    rail(a, m.gold, [0.26, h - 0.4, side * z], [length - 0.35, h - 0.4, side * z], 0.84);
    a.rod(m.alloy, [0.068, h - 0.244, side * 0.54], [length, h - 0.244, side * 0.54], 0.083, 9);
  }
  a.box(m.steel, [length / 2, h - 0.448, 0], [length, 0.11, 1.64]);
  for (let j = -1; j <= 1; j++) {
    a.pipe(
      j ? m.black : m.alloy,
      [
        [0, -0.37, j * 0.324],
        [length * 0.165, -0.86, j * 0.324],
        [length * 0.52, -1.04, j * 0.324],
        [length * 0.85, -0.76, j * 0.324],
        [length, -0.182, j * 0.324],
      ],
      0.085,
      7,
    );
  }
  a.box(m.white, [length - 0.57, 0.11, 0], [1.01, 1.24, 1.85]);
  a.box(m.red, [length - 0.475, 0.25, 0], [1.08, 0.18, 1.897]);
  a.box(m.steel, [length + 0.02, 0.066, 0], [0.24, 0.96, 1.32]);
  return a.build('勤务臂 ' + (level + 1));
}

function crane(m: PadPalette) {
  const hw = new Hardware();
  hw.cyl(m.dark, [0, 0.45, 0], 1.67, 0.9, 24);
  hw.cyl(m.gold, [0, 0.84, 0], 1.77, 0.19, 24);
  hw.box(m.red, [0, 1.39, 0], [3.61, 1.01, 2.68]);
  hw.box(m.white, [-2.6, 1.66, 0], [2.48, 1.6, 2.38]);
  hw.box(m.glass, [-2.61, 1.97, 0], [2.54, 0.55, 2.44]);
  hw.box(m.steel, [-5.15, 1.33, 0], [1.44, 2.32, 2.34]);
  const length = 16;
  for (const z of [-0.8, 0.8]) {
    hw.rod(m.red, [-5.4, 1.33, z], [length, 1.33, z], 0.133);
    hw.rod(m.red, [-5.4, 2.55, z], [length, 2.55, z], 0.095);
    for (let j = 0; j < 18; j++) {
      const x = -5.4 + (j * 21.4) / 18;
      hw.rod(m.vermilion, [x, 1.33 + (j % 2) * 1.22, z], [x + 21.4 / 18, 2.55 - (j % 2) * 1.22, z], 0.071, 6);
      if (z > 0) hw.rod(m.red, [x, 1.33, z], [x, 1.33, -z], 0.08, 6);
    }
    hw.rod(m.red, [-1, 1.33, z], [0.5, 5.41, z], 0.103);
    hw.rod(m.red, [2, 1.33, z], [0.5, 5.41, z], 0.103);
    for (const x of [-5, 8, 15.85]) hw.rod(m.dark, [0.5, 5.41, z], [x, 2.55, z], 0.052, 5);
  }
  hw.rod(m.red, [0.5, 5.41, -0.8], [0.5, 5.41, 0.8], 0.136);
  hw.rod(m.black, [13.51, 1.3, 0], [13.51, -1.65, 0], 0.028, 5);
  hw.box(m.gold, [13.51, -1.72, 0], [0.48, 0.434, 0.41]);
  return hw.build('回转吊机');
}

export function tower(m: PadPalette, H: number, g: VehicleGeometry) {
  const root = new T.Group();
  const hw = new Hardware();
  const r = g.diameter * 0.5;
  const w = 4.12,
    x = -(r + 14.4),
    z = -(r + (g.boosters?.diameter ?? 0) + 6.79);
  const top = H * 1.025;
  const levels = Math.max(7, Math.round((top + 8) / 5.6));
  const gap = (top + 8.4) / levels;
  const base = -8.4;
  root.position.set(x, 0, z);
  hw.box(m.concrete, [0, -7.22, 0], [11.4, 2.36, 11.72]);
  // 四根箱形柱、斜撑及独立电梯井
  for (const dx of [-w, w])
    for (const dz of [-w, w]) {
      hw.box(m.red, [dx, (top + base) / 2, dz], [0.55, top - base, 0.55]);
      hw.box(m.concrete, [dx, base + 2.15, dz], [1.45, 4.3, 1.56]);
      hw.box(m.steel, [dx, base + 4.4, dz], [1.06, 0.24, 1.14]);
    }
  hw.box(m.ivory, [-2.11, (top + base) / 2, 0], [3.25, top - base, 7.4]);
  hw.box(m.white, [-2.38, (top + base) / 2, w + 0.01], [3.065, top - base, 0.46]);
  const signHeight = Math.min(H * 0.31, 12.4);
  const badge = Math.min(H * 0.114, 3.84);
  const panelY = 0.605 * H;
  hw.add(new T.PlaneGeometry(signHeight / 4, signHeight), towerInsignia(), [-2.31, panelY, w + 0.41]);
  const decal = new T.TextureLoader().load(import.meta.env.BASE_URL + 'logo.png');
  decal.colorSpace = T.SRGBColorSpace;
  decal.anisotropy = 8;
  const sign = finish(0xffffff, 0.63, 0.045, { map: decal, emissiveMap: decal, emissive: 0xffffff, emissiveIntensity: 0.28 });
  const center = panelY + (signHeight + badge) / 2 + 0.23;
  hw.box(m.steel, [-2.31, center, w + 0.481], [badge + 0.164, badge + 0.164, 0.185]);
  hw.add(new T.PlaneGeometry(badge, badge), sign, [-2.31, center, w + 0.58]);
  for (let k = 0; k < levels; k++) {
    const y = base + k * gap;
    const l = y + gap;
    const col = k % 4 < 2 ? m.red : m.vermilion;
    hw.box(m.steel, [0, l - 0.17, 0], [w * 2 + 0.77, 0.32, w * 2 + 0.8]);
    for (const s of [-1, 1]) {
      hw.box(col, [s * w, l - 0.33, 0], [0.32, 0.49, 2 * w + 0.24]);
      hw.box(col, [0, l - 0.33, s * w], [2 * w + 0.24, 0.49, 0.33]);
      hw.rod(col, [s * w, y, -w], [s * w, l, w], 0.131, 6);
      hw.rod(col, [s * w, y, w], [s * w, l, -w], 0.131, 6);
      hw.rod(m.red, [-w, y, s * w], [w, l, s * w], 0.124, 6);
      hw.rod(m.red, [w, y, s * w], [-w, l, s * w], 0.124, 6);
      // 楼梯井的钢踏步
      const dx = 1.71 + 0.76 * s;
      for (let j = 0; j < 13; j++) {
        const t = j / 13;
        hw.box(m.steel, [dx, y + gap * (s > 0 ? t * 0.5 : 0.5 + 0.5 * t), s * (2.77 - 5.54 * t)], [1.35, 0.11, 0.52]);
      }
      hw.rod(
        m.gold,
        [dx + 0.62, y + gap * (s > 0 ? 0 : 0.5) + 0.75, s * 2.77],
        [dx + 0.62, y + gap * (s > 0 ? 0.5 : 1) + 0.75, -s * 2.77],
        0.045,
      );
      hw.box(m.lamp, [s * 3.39, l - 0.52, w + 0.248], [0.63, 0.16, 0.134]);
      if (k % 2 === 0 || k === levels - 1) {
        const d = w + 0.95;
        hw.box(m.ivory, [s * (w + 0.55), l - 0.092, 0], [1.06, 0.205, 2 * d]);
        hw.box(m.ivory, [0, l - 0.092, s * (w + 0.55)], [2 * d, 0.205, 1.055]);
        rail(hw, m.gold, [-d, l, s * d], [d, l, s * d]);
        rail(hw, m.gold, [s * d, l, -d], [s * d, l, d]);
      }
    }
    if (k === levels - 2 || k === Math.ceil(levels * 0.42)) {
      hw.box(m.white, [0.68, l + 1.25, 0], [5.5, 2.5, 2 * w + 0.17]);
      hw.box(m.glass, [0.68, l + 1.74, 0], [5.54, 0.814, 2 * w + 0.2]);
      for (let j = 0; j < 5; j++) hw.box(m.steel, [-1.63 + j * 1.14, l + 1.74, w + 0.124], [0.079, 0.85, 0.071]);
    }
  }
  for (let k = 0; k < 5; k++) {
    const xPipe = -w - 0.46,
      zPipe = (k - 2) * 1.07;
    const pipe = k === 0 ? m.blue : k === 3 ? m.red : m.alloy;
    hw.cyl(pipe, [xPipe, (top + base) * 0.5, zPipe], 0.17 + 0.035 * (k % 3), top - base, 12);
    for (let i = 0; i < levels; i++) hw.ring(m.dark, [xPipe, base + (i + 0.52) * gap, zPipe], 0.245, 0.038, 12, 5);
  }
  // 从塔身前缘伸至活动臂转轴，给下方横向导流槽留出净空。
  const cantilever = -z - w - 0.37;
  for (const [i, level] of [H * 0.322, H * 0.522, H * 0.721, H - 0.69 * g.fairing.length].entries()) {
    hw.box(m.steel, [w - 0.22, level - 0.31, w + cantilever / 2], [1.44, 0.34, cantilever]);
    hw.rod(m.red, [w - 0.21, level - 3.34, w], [w - 0.21, level - 0.42, -z - 0.47], 0.16);
    hw.box(m.red, [w - 0.72, level + 0.36, w + cantilever / 2], [0.122, 0.17, cantilever]);
    const travel = i === 0 && g.boosters ? g.boosters.diameter + 0.37 : 0.64;
    const carriage = w + 0.29 - travel * 0.5;
    for (const side of [-1, 1]) {
      const zRail = -z - 0.37 + side * 0.31;
      hw.box(m.steel, [carriage, level - 1.27, zRail], [travel + 1.14, 0.26, 0.26]);
      hw.rod(m.alloy, [carriage - travel / 2 - 0.34, level - 1.1, zRail], [w + 0.61, level - 1.1, zRail], 0.073, 8);
    }
    hw.rod(m.red, [w - 0.27, level - 2.56, -z - 1.57], [carriage - travel * 0.5, level - 1.28, -z - 0.37], 0.118, 8);
  }
  // 上层斜拉桅杆及警示灯
  hw.cyl(m.white, [-w, top + 2.8, -w], 0.143, 5.6, 12, 0.072);
  hw.cyl(m.beacon, [-w, top + 5.71, -w], 0.16, 0.32, 10);
  root.add(hw.build('勤务塔'));
  const hoist = crane(m);
  hoist.position.y = top;
  root.add(hoist);
  const arms: T.Group[] = [];
  const armX = x + w + 0.29;
  for (const [i, level] of [H * 0.322, H * 0.522, H * 0.721, H - 0.69 * g.fairing.length].entries()) {
    const contact = i === 3 ? g.fairing.diameter * 0.5 : r;
    const arm = umbilical(m, -armX - contact - 0.125, i);
    arm.position.set(w + 0.29, level, -z - 0.37);
    root.add(arm);
    arms.push(arm);
  }
  return { root, arms, hoist };
}

/** 发射台面留空。高温射流在下方折向两个出口，台面无需在点火时切换可见性。 */
export function launchTable(m: PadPalette, g: VehicleGeometry) {
  const hw = new Hardware();
  const r = g.diameter / 2;
  const opening = r + (g.boosters?.diameter ?? 0) + 0.39;
  const edge = opening + 2.15;
  const stripe = safetyPlate();
  const decks = new T.Group();
  const clamps: T.Group[] = [];
  hw.box(m.black, [0, -8.19, 0], [58, 0.22, opening * 2 + 0.45]);
  for (const i of [-1, 1]) {
    hw.box(m.concrete, [0, -5.6, i * (opening + 0.76)], [37, 5.7, 1.16]);
    hw.box(m.dark, [0, -4.2, i * (opening + 0.17)], [35, 2.8, 0.16]);
    hw.box(m.deck, [0, -1.38, i * (opening + 0.98)], [edge * 2, 2.22, 2.12], 0, 0.054);
    hw.box(m.dark, [i * (opening + 1.02), -1.38, 0], [2.11, 2.24, opening * 2]);
    hw.box(m.deck, [i * (opening + 1.02), -0.39, 0], [opening * 2, 0.28, 2.16], Math.PI * 0.5, 0.037);
    for (const offset of [0.12, 0.23]) hw.box(m.alloy, [i * (opening + offset), -0.244, 0], [0.068, 0.022, opening * 2]);
    for (let j = -3; j <= 3; j++) {
      const x = edge * j * 0.279;
      hw.box(m.steel, [x, -0.17, i * (opening + 1.27)], [0.071, 0.117, 1.62]);
      for (const dz of [0.64, 1.68]) hw.cyl(m.alloy, [x, -0.094, i * (opening + dz)], 0.067, 0.048, 6);
    }
    hw.box(m.ivory, [0, -0.42, i * edge], [2 * edge + 0.16, 0.41, 0.22]);
    hw.box(m.dark, [0, -2.37, i * edge], [2 * edge + 0.12, 0.28, 0.21]);
    for (let k = 0; k < 16; k++) {
      hw.box(m.dark, [(k / 8 - 1) * edge, -1.46, i * (edge - 0.03)], [0.092, 1.66, 0.21]);
    }
    hw.add(new T.PlaneGeometry(4.04, 0.47), stripe, [0, -0.786, i * (edge + 0.12)], i < 0 ? Math.PI : 0);
    for (const j of [-1, 1]) {
      hw.box(m.concrete, [i * (edge - 1), -5.43, j * (edge - 0.91)], [1.82, 6.13, 1.96]);
      hw.box(m.steel, [i * (edge - 1), -3.041, j * (edge - 0.91)], [1.97, 0.39, 2.19]);
      hw.cyl(m.red, [i * (edge - 0.14), -0.22, j * (edge - 0.23)], 0.139, 0.73, 12);
      hw.cyl(m.lamp, [i * (edge - 0.14), 0.2, j * (edge - 0.23)], 0.133, 0.18, 12);
    }
    // 从水塔引入的降噪管路与平台喷头
    const waterZ = i * (edge + 0.36);
    hw.pipe(
      m.blue,
      [
        [-13, -10.4, waterZ],
        [-13, -7.74, waterZ],
        [-11.8, -7.37, waterZ],
        [-7.47, -7.37, waterZ],
        [-6.4, -6.54, waterZ],
        [-6.4, -4.09, waterZ],
        [-4.87, -3.3, waterZ],
        [edge, -3.3, waterZ],
        [edge + 1.13, -4.38, waterZ],
        [edge + 1.13, -6.1, waterZ],
        [edge + 2.1, -7.47, waterZ],
        [14.3, -7.47, waterZ],
      ],
      0.28,
      16,
    );
    for (const x of [-4, -1, 2, edge - 0.51]) {
      hw.rod(m.steel, [x - 0.07, -3.3, waterZ], [x + 0.07, -3.3, waterZ], 0.347, 14);
      hw.box(m.dark, [x, -3.3, i * (edge - 0.34)], [0.14, 0.25, 1.34]);
    }
    for (const x of [-13, 14.3]) {
      hw.box(m.ivory, [x, -7.94, waterZ], [1.45, 0.92, 1.08], 0, 0.061);
      hw.cyl(m.dark, [x, -7.31, waterZ], 0.44, 0.48, 20);
      hw.cyl(m.red, [x, -7.06, waterZ], 0.34, 0.094, 20);
    }
    for (let k = -4; k <= 4; k++) {
      const x = k * 3.86;
      hw.box(m.concrete, [x, -5.77, i * (opening + 1.414)], [0.47, 5.14, 0.65], 0, 0.041);
      if (Math.abs(k) > 1) {
        hw.box(m.steel, [x, -4.18, i * (opening + 1.8)], [0.67, 0.72, 0.22]);
        hw.box(m.lamp, [x, -4.15, i * (opening + 1.93)], [0.38, 0.114, 0.08]);
      }
    }
    for (const z of [opening + 1.53, opening + 1.7]) hw.rod(m.alloy, [-17.75, -5.84, i * z], [17.75, -5.84, i * z], 0.068);
    for (const x of waterOutlets(opening, !!g.boosters)) {
      hw.pipe(
        m.alloy,
        [
          [x, -3.33, i * (edge + 0.36)],
          [x, -2.81, i * (edge + 0.37)],
          [x, -0.08, i * (edge + 0.36)],
          [x, 0.18, i * (edge - 0.07)],
          [x, 0.17, i * (edge - 0.96)],
        ],
        0.114,
      );
      hw.rod(m.red, [x, 0.18, i * (edge - 0.83)], [x, 0.21, i * (edge - 1.31)], 0.157, 20);
      for (const d of [0.84, 0.896, 1.213, 1.282]) {
        const y = 0.18 + (d - 0.83) * 0.063;
        hw.rod(m.steel, [x, y, i * (edge - d)], [x, y, i * (edge - d - 0.027)], 0.174, 20);
      }
      hw.rod(m.black, [x, 0.21, i * (edge - 1.31)], [x, 0.21, i * (edge - 1.323)], 0.133, 20);
      for (const d of [0.227, 0.676]) {
        hw.rod(m.steel, [x, 0.178, i * (edge - d + 0.026)], [x, 0.178, i * (edge - d - 0.026)], 0.145, 16);
        hw.box(m.dark, [x, -0.096, i * (edge - d)], [0.267, 0.367, 0.066]);
      }
    }
    // V 形耐热导流板
    const slope = hw.box(m.steel, [i * 2.04, -5.72, 0], [6.03, 0.22, 2 * opening - 0.19]);
    slope.rotation.z = -i * 0.785;
    for (const k of [-1, 1]) {
      const x = i * 14.4,
        z = k * (opening + 0.762);
      hw.box(m.concrete, [x, -3.19, z], [9.41, 0.45, 1.63]);
      rail(hw, m.gold, [x - 4.56, -2.984, z], [x + 4.56, -2.984, z]);
      hw.box(m.concrete, [i * 20.98, -5.87, z], [6.4, 1.26, 1.21]).rotation.z = -i * 0.675;
    }
    for (let k = -2; k <= 2; k++) {
      hw.box(m.red, [i * (edge + 0.025), -1.48, k * 0.381 * opening], [0.12, 1.67, 0.11]);
    }
  }
  hw.cyl(m.black, [0, -3.64, 0], 0.18, 2 * opening, 16).rotation.x = Math.PI / 2;
  // 承力梁的外端埋入台面，内端止于喷管外沿之外。单芯级和捆绑构型共用铰链。
  const motor = g.boosters ?? g.stages[0];
  const roll = g.boosters ? Math.PI / 4 : 0;
  const reach = g.boosters ? r + g.boosters.diameter + 0.21 : r;
  const base = reach + 0.94,
    pivot = 0.29;
  const span = Math.max(0.78, opening / Math.cos(roll) - base + 1.13);
  const depth = span + 0.39;
  const pedestal = new Hardware();
  pedestal.box(m.dark, [0, -0.48, span - depth / 2], [1.02, 0.94, depth], 0, 0.052);
  pedestal.box(m.steel, [0, -0.122, span - depth / 2], [1.18, 0.296, depth + 0.04], 0, 0.023);
  pedestal.box(m.black, [0, 0.052, 0.048], [1.04, 0.066, 0.77], 0, 0.024);
  pedestal.add(new T.PlaneGeometry(0.961, 0.103), stripe, [0, -0.133, span + 0.024]);
  pedestal.rod(m.steel, [-0.59, pivot, 0], [0.59, pivot, 0], 0.138, 24);
  for (const side of [-1, 1]) {
    const x = 0.407 * side;
    pedestal.box(m.red, [x, 0.178, 0], [0.155, 0.26, 0.52], 0, 0.024);
    pedestal.rod(m.red, [x - side * 0.078, pivot, 0], [x + side * 0.078, pivot, 0], 0.22, 24);
    pedestal.rod(m.alloy, [x + side * 0.081, pivot, 0], [x + side * 0.132, pivot, 0], 0.163, 20);
    pedestal.rod(m.dark, [side * 0.55, pivot, 0], [side * 0.613, pivot, 0], 0.104, 16);
    pedestal.rod(m.alloy, [side * 0.614, pivot, 0], [side * 0.657, pivot, 0], 0.071, 6);
    for (const z of [-0.283, 0.282, 0.84 * span]) {
      pedestal.cyl(m.dark, [x, 0.043, z], 0.062, 0.05, 12);
      pedestal.cyl(m.alloy, [x, 0.091, z], 0.042, 0.077, 6);
    }
    // 主梁的侧向加强板、液压管和接头。
    for (let j = 0; j < 4; j++) {
      const z = -0.194 + j * depth * 0.271;
      pedestal.box(m.steel, [side * 0.525, -0.527, z], [0.065, 0.627, 0.051]);
    }
    pedestal.pipe(
      m.black,
      [
        [side * 0.515, 0.141, 0.027],
        [side * 0.594, 0.054, 0.247],
        [side * 0.484, 0.078, 0.508],
        [side * 0.362, 0.081, 0.641],
        [side * 0.28, -0.457, span + 0.06],
      ],
      0.029,
      6,
    );
    pedestal.cyl(m.gold, [side * 0.35, 0.07, 0.671], 0.051, 0.064, 6);
  }
  const support = pedestal.build('支座与承力梁');
  const head = new Hardware();
  const lift = motor.solid ? 0.919 : 1.73;
  head.rod(m.red, [-0.314, 0, 0], [0.314, 0, 0], 0.182, 20);
  head.rod(m.dark, [0, 0, 0], [0, lift, -0.91], 0.145, 12);
  for (const d of [-1, 1]) {
    const x = d * 0.199;
    head.rod(m.steel, [x, 0.01, -0.015], [x, lift * 0.71, -0.65], 0.097, 14);
    head.rod(m.alloy, [x, lift * 0.69, -0.626], [x, lift, -0.891], 0.066, 12);
    for (const k of [0.23, 0.62, 0.69]) {
      head.rod(
        k === 0.69 ? m.gold : m.alloy,
        [x, lift * k, -0.918 * k],
        [x, lift * (k + 0.034), -0.918 * (k + 0.034)],
        0.104,
        12,
      );
    }
    head.box(m.red, [x, lift, -0.861], [0.094, 0.324, 0.237], 0, 0.018);
    head.rod(m.steel, [x, lift, -0.874], [d * 0.347, lift, -0.874], 0.083, 12);
  }
  head.box(m.ivory, [0, lift, -0.862], [0.575, 0.242, 0.326], 0, 0.036);
  head.box(m.dark, [0, lift, -0.995], [0.542, 0.184, 0.105], 0, 0.016);
  head.add(new T.PlaneGeometry(0.48, 0.063), stripe, [0, lift, -0.697]);
  const template = head.build('锁紧臂');
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2 + roll;
    const fixed = support.clone();
    fixed.position.set(...radial(a, base, 0));
    fixed.rotation.y = a;
    decks.add(fixed);
    const claw = template.clone();
    claw.position.y = pivot;
    fixed.add(claw);
    clamps.push(claw);
  }
  const stopAngle = Math.atan(0.88 / lift) + Math.PI / 2 + 0.061;
  decks.add(hw.build('钢制发射平台'));
  return { decks, clamps, opening, stopAngle };
}
