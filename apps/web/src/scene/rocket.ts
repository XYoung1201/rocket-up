/** 运载器局部建模系为 +Y 向前、−X 对应本体 +Y。所有尺寸来自当前任务构型。 */
import * as T from 'three';
import type { VehicleGeometry, DebrisSnap, RocketSnap } from '@rocket-up/core';
import { Hardware, TAU, finish, radial, type XYZ } from './hardware';
import { engineLayout } from './kinematics';
import { Exhaust } from './exhaust';
import { liveryOf, paint } from './livery';
import { releaseGas } from './release';
import { burnoutSmoke, sepJets, type BurnoutSmoke, type Nozzle, type SepJets } from './motors';
import { bodyQuat } from './util';
import { RecoveryRig } from './recoveryHardware';

type Stage = VehicleGeometry['stages'][number];
type Motor = Stage | NonNullable<VehicleGeometry['boosters']>;
const headroom = (s: Motor, i: number) => Math.min(s.length * 0.46, s.solid ? 1.5 : i === 0 ? 2.6 : 3.2);

function finishes(id?: string) {
  const p = liveryOf(id);
  return {
    white: finish(p.hull, p.rough, p.metal),
    alloy: finish(0xb0bcc6, 0.3, 0.76),
    steel: finish(0x63707d, 0.36, 0.69),
    dark: finish(0x232e3b, 0.53, 0.37, { side: T.DoubleSide }),
    carbon: finish(0x101724, 0.63, 0.19),
    ceramic: finish(0xcab691, 0.71, 0.05, { side: T.BackSide }),
    gold: finish(0xd8a44d, 0.37, 0.65),
    red: finish(p.trim, 0.5, 0.18),
    bell: finish(0x514946, 0.39, 0.74),
    liner: finish(0x502b1a, 0.65, 0.54, { side: T.BackSide }),
  };
}
type Finishes = ReturnType<typeof finishes>;

/** 钟形喷管、冷却箍、推力室、万向节和外接管线。出口在 y=0。 */
function engine(h: Hardware, m: Finishes, x: number, z: number, r: number, height: number, solid: boolean) {
  const length = height * (solid ? 0.77 : 0.65);
  const yAt = (t: number) => length * t;
  const rAt = (t: number) => r * (0.277 + 0.723 * (1 - t) ** 1.48);
  const profile: [number, number][] = [];
  for (let i = 0; i <= 14; i++) profile.push([rAt(i / 14), yAt(i / 14)]);
  h.lathe(m.bell, [x, 0, z], profile, 40);
  h.lathe(
    m.liner,
    [x, 0, z],
    profile.map(([a, b]) => [a - r * 0.029, b]),
    40,
  );
  for (const t of [0, 0.066, 0.21, 0.39, 0.58, 0.79, 0.94]) {
    h.ring(t === 0 || t === 0.39 ? m.alloy : m.steel, [x, yAt(t), z], rAt(t) * 0.999, r * (t === 0 ? 0.034 : 0.018), 40);
  }
  h.cyl(m.carbon, [x, length, z], r * 0.27, 0.035);
  h.cyl(m.steel, [x, length * 1.13, z], r * 0.31, length * 0.26, 24, r * 0.45);
  h.ring(m.gold, [x, length * 1.08, z], r * 0.37, r * 0.066, 24);
  if (solid) return;
  h.cyl(m.bell, [x, height * 0.88, z], r * 0.44, height * 0.24, 24, r * 0.42);
  for (let i = 0; i < 6; i++) {
    const a = (TAU * i) / 6;
    const at = (u: number, v: number): XYZ => [x + Math.cos(a) * u * r, v * height, z + Math.sin(a) * u * r];
    h.rod(m.steel, at(0.46, 0.49), at(0.94, 0.94), r * 0.032);
    h.pipe(i % 3 === 0 ? m.gold : m.alloy, [at(0.39, 0.65), at(0.55, 0.65), at(0.65, 0.74), at(0.66, 0.92)], r * 0.041, 6);
  }
}

/** 圆柱上的电缆罩、检查口、卡箍和接缝。 */
function tankDetail(hw: Hardware, m: Finishes, radius: number, bottom: number, length: number, booster: boolean, solid: boolean) {
  const r = radius;
  for (const f of solid ? [0.02, 0.24, 0.5, 0.76, 0.98] : [0.016, 0.58, 0.984]) {
    const y = bottom + f * length;
    hw.cyl(f === 0.58 ? m.white : m.alloy, [0, y, 0], r + 0.012, solid ? 0.082 : 0.057, 64, r + 0.012, true);
    hw.ring(m.steel, [0, y - 0.038, 0], r + 0.006, 0.013, 64);
  }
  for (const a of booster ? [Math.PI] : [Math.PI * 0.5, -Math.PI * 0.5]) {
    const w = r * (booster ? 0.12 : 0.158);
    const at = (dy: number, dr = 0) => radial(a, r + dr, bottom + dy * length);
    hw.box(m.white, at(0.5, 0.013), [w, length * 0.936, w * 0.6], a, 0.035);
    hw.box(m.alloy, at(0.5, w * 0.35), [w * 0.5, length * 0.9, 0.018], a);
    const count = Math.max(3, Math.ceil(length / 1.55));
    for (let i = 0; i < count; i++) hw.box(m.steel, at(0.07 + (0.86 * i) / (count - 1), 0.025), [w + 0.017, 0.048, w * 0.64], a);
  }
  for (let i = 0; i < 4; i++) {
    const a = Math.PI * 0.5 * i + 0.22;
    const y = bottom + length * (booster ? 0.65 : 0.16);
    const s = Math.min(r * 0.137, length * 0.058);
    for (const [offset, diameter, mat] of [
      [0.004, s, m.steel],
      [0.018, s * 0.81, m.white],
    ] as const) {
      hw.cyl(mat, radial(a, r + offset, y), diameter, 0.026, 16).quaternion.setFromUnitVectors(
        new T.Vector3(0, 1, 0),
        new T.Vector3(...radial(a, 1, 0)),
      );
    }
    hw.box(m.red, radial(a, r + 0.038, y), [s * 0.8, s * 0.18, 0.012], a);
  }
}

/** 分离小火箭：半埋在舱壁上的短筒，喷口斜向外。up 为 1 时向前喷（反推），−1 时向后喷（沉底正推）。 */
function sepMotors(hw: Hardware, m: Finishes, r: number, y: number, up: 1 | -1, angles: number[]): Nozzle[] {
  const size = T.MathUtils.clamp(r * 0.08, 0.09, 0.15);
  const cant = up > 0 ? 0.36 : 0.22;
  return angles.map((a) => {
    const dir: XYZ = [Math.sin(a) * Math.sin(cant), up * Math.cos(cant), Math.cos(a) * Math.sin(cant)];
    const turn = new T.Quaternion().setFromUnitVectors(new T.Vector3(0, up, 0), new T.Vector3(...dir));
    const foot = radial(a, r + size * 0.35, y);
    const on = (k: number): XYZ => [foot[0] + dir[0] * k, foot[1] + dir[1] * k, foot[2] + dir[2] * k];
    hw.cyl(m.white, on(-size * 2.6), size, size * 5.2, 18).quaternion.copy(turn);
    hw.cyl(m.steel, on(-size * 0.5), size * 1.09, size * 0.4, 18).quaternion.copy(turn);
    hw.cyl(m.bell, on(size * 0.4), up > 0 ? size * 0.5 : size * 0.86, size * 0.9, 18, up > 0 ? size * 0.86 : size * 0.5, true).quaternion.copy(turn);
    hw.box(m.alloy, radial(a, r + 0.01, y - up * size * 4), [size * 2.5, size * 0.5, size * 1.6], a);
    return { at: on(size * 0.8), dir, length: T.MathUtils.clamp(r * 2, 2, 4) };
  });
}

function stabilizers(hw: Hardware, m: Finishes, r: number, b: number) {
  const profile = new T.Shape();
  profile.moveTo(0, 0);
  profile.lineTo(r * 1.1, 0);
  profile.lineTo(r * 1.04, r * 0.62);
  profile.lineTo(0, r * 2.12);
  profile.closePath();
  for (let i = 0; i < 4; i++) {
    const a = ((i + 0.5) * TAU) / 4;
    const plate = new T.ExtrudeGeometry(profile, { depth: 0.055, bevelThickness: 0.018, bevelSize: 0.018, bevelSegments: 1 });
    plate.translate(0, 0, -0.0275);
    hw.add(plate, m.white, radial(a, r - 0.009, b), a - Math.PI / 2);
    hw.box(m.steel, radial(a, r, b + r), [0.15, 2.09 * r, 0.095], a);
  }
}

const UP = new T.Vector3(0, 1, 0);

export class RocketModel {
  root = new T.Group();
  inner = new T.Group();
  stages: T.Group[] = [];
  boosters: T.Group[] = [];
  fairing: T.Group[] = [];
  payloadMount = new T.Group();
  plumes: { stage: number; jet: Exhaust }[] = [];
  stageBase: number[] = [];
  stageTop: number[] = [];
  height = 0;
  payloadCenter = 0;
  fairingBase = 0;
  geom!: VehicleGeometry;
  /** 可回收芯一级的栅格舵、支腿与冷气姿控 */
  rig: RecoveryRig | null = null;
  private materials = finishes();
  private centers = new Map<T.Group, T.Vector3>();
  /** 液体发动机可绕喷注器摆动，同一级的喷管合并为实例网格 */
  private swivels: { stage: number; y: number; frame: number; still: boolean; at: [number, number][]; bells: T.InstancedMesh[]; jets: Exhaust[] }[] = [];
  private retro: Nozzle[][] = [];
  private ullage: SepJets[] = [];
  private staged = { stage: 0, t: -Infinity };
  private steer = { q: new T.Quaternion(), t: NaN, rate: new T.Vector3(), out: new T.Vector3() };

  constructor() {
    this.inner.rotation.z = -Math.PI / 2;
    this.root.add(this.inner);
  }

  build(g: VehicleGeometry) {
    this.geom = g;
    this.inner.clear();
    this.stages = [];
    this.boosters = [];
    this.fairing = [];
    this.plumes = [];
    this.swivels = [];
    this.retro = [];
    this.ullage = [];
    this.staged = { stage: 0, t: -Infinity };
    this.steer.t = NaN;
    this.rig = null;
    this.stageBase = [];
    this.stageTop = [];
    this.centers.clear();
    this.materials = finishes(g.livery);
    const look = liveryOf(g.livery);
    const m = this.materials;
    let y = 0;
    const last = g.stages.length - 1;
    for (let i = 0; i <= last; i++) {
      const s = g.stages[i];
      const r = s.diameter / 2;
      const h = headroom(s, i);
      const L = s.length;
      const hw = new Hardware();
      const foam = i === 0 && s.fuel === 'hydrolox' && look.id === 'classic';
      const skin = finish(0xffffff, foam ? 0.84 : look.rough, foam ? 0.055 : look.metal, {
        map: paint(i === 0 ? 'core' : 'upper', r, L - h, g.id, i, foam, g.livery),
      });
      hw.cyl(skin, [0, (L + h) / 2, 0], r, L - h, 80, r, true);
      tankDetail(hw, m, r, h, L - h, false, s.solid);
      const moving = new T.Group();
      if (!i && !g.boosters && !g.recovery) stabilizers(hw, m, r, h * 0.7);
      const jets = this.engines(hw, s, i, r, h, 0);
      if (i) {
        const ullage = (this.ullage[i] = sepJets(sepMotors(hw, m, r, h + 0.3, -1, [0.45, 0.95, 3.6, 4.1])));
        jets.push(ullage.mesh);
      }

      // 级间外壳属于下一级，变径段在上一级喷管外收口。
      const next = g.stages[i + 1];
      let top = L;
      if (next) {
        const h2 = headroom(next, i + 1) + 0.3;
        const r2 = next.diameter / 2;
        top += h2;
        hw.cyl(m.dark, [0, L + h2 / 2, 0], r, h2, 80, r2, true);
        hw.ring(m.alloy, [0, L, 0], r, 0.045, 80);
        hw.ring(m.alloy, [0, top - 0.038, 0], r2, 0.04, 80);
        for (let j = 0; j < 48; j++) {
          const a = (j * TAU) / 48;
          hw.rod(m.steel, radial(a, r + 0.003, L + 0.05), radial(a, r2 + 0.003, top - 0.05), 0.018, 5);
          if (j % 4 === 0) hw.box(m.alloy, radial(a, r2 + 0.015, top - 0.123), [0.13, 0.18, 0.052], a);
        }
        for (const a of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
          hw.box(m.carbon, radial(a, (r + r2) / 2 + 0.02, L + h2 * 0.5), [r * 0.33, h2 * 0.19, 0.052], a);
          for (const j of [-1, 0, 1])
            hw.box(m.steel, radial(a, (r + r2) / 2 + 0.052, L + h2 * (0.5 + 0.046 * j)), [r * 0.28, 0.037, 0.032], a);
        }
        // 可回收芯一级用冷气姿控脱离，其余各级由反推小火箭拉开距离。
        if (i || !g.recovery) this.retro[i] = sepMotors(hw, m, Math.max(r, r2), top - 0.3, 1, [0.78, 2.36, 3.93, 5.5]);
        if (!i && g.recovery) this.rig = new RecoveryRig(moving, hw, r, r2, L, h2);
      }
      hw.cyl(m.carbon, [0, L - 0.057, 0], r - 0.018, 0.11, 64);
      hw.add(new T.SphereGeometry(r * 0.9, 40, 10, 0, TAU, 0, Math.PI / 2), m.steel, [0, L - 0.01, 0]).scale.y = 0.21;
      if (i === last) {
        const ring = Math.min(r * 0.71, Math.min(g.satellite.bus[1], g.satellite.bus[2]) * 0.45);
        const H = Math.min(0.96, g.fairing.length * 0.156);
        hw.cyl(m.dark, [0, L + H * 0.44, 0], r * 0.82, H * 0.88, 48, ring, true);
        for (let j = 0; j < 16; j++) {
          const a = (TAU * j) / 16;
          hw.rod(m.alloy, radial(a, r * 0.81, L), radial(a, ring, L + H * 0.9), 0.028, 6);
        }
        hw.ring(m.gold, [0, L + H * 0.89, 0], ring, 0.052);
        hw.cyl(m.alloy, [0, L + H * 0.95, 0], ring, H * 0.1, 48, ring, true);
        top = L + H;
        this.fairingBase = y + L;
        this.payloadMount.position.set(0, y + top, 0);
        this.payloadCenter = y + top + g.satellite.bus[0] / 2 + 0.06;
      }
      const group = hw.build(s.name);
      group.position.y = y;
      this.stageBase.push(y);
      this.stageTop.push(y + top);
      this.centers.set(group, new T.Vector3(0, y + top / 2, 0));
      this.inner.add(group);
      this.stages.push(group);
      group.add(...jets, moving);
      y += L + 0.3;
    }
    if (g.boosters) this.buildBoosters(g.boosters);
    this.buildFairing(g.fairing, g.stages[last].diameter / 2);
    this.inner.add(this.payloadMount);
    this.height = this.fairingBase + g.fairing.length;
  }

  private engines(hw: Hardware, s: Motor, stage: number, r: number, h: number, seed: number) {
    const m = this.materials;
    const n = s.engines;
    const { centers, exit } = engineLayout(n, r, stage > 0, s.solid);
    const sk = stage > 0 ? r * 0.88 : r * 1.028;
    const upper = stage > 0 ? r * 0.972 : r;
    hw.cyl(m.dark, [0, h * 0.854, 0], sk, h * 0.292, 64, upper, true);
    hw.cyl(m.steel, [0, h * 0.956, 0], r * 0.98, 0.048, 64);
    hw.ring(m.alloy, [0, h * 0.71, 0], sk, 0.04, 64);
    hw.ring(m.steel, [0, h * 0.941, 0], stage > 0 ? r * 0.923 : r, 0.04, 64);
    for (let j = 0; j < 24; j++) {
      const a = (j * TAU) / 24;
      hw.rod(m.steel, radial(a, sk, h * 0.71), radial(a, upper, h * 0.981), r * 0.015, 6);
    }
    const jets: Exhaust[] = [];
    const parts: T.Object3D[] = [];
    if (s.solid) for (const [x, z] of centers) engine(hw, m, x, z, exit, h, true);
    else {
      const one = new Hardware();
      engine(one, m, 0, 0, exit, h, false);
      const bells = (one.build('发动机').children as T.Mesh[]).map((part) => {
        const all = new T.InstancedMesh(part.geometry, part.material, centers.length);
        centers.forEach(([x, z], j) => all.setMatrixAt(j, new T.Matrix4().makeTranslation(x, 0, z)));
        all.castShadow = all.receiveShadow = true;
        return all;
      });
      parts.push(...bells);
      this.swivels.push({ stage, y: h * 0.93, frame: seed && this.geom.boosters ? (TAU * (seed - 1)) / this.geom.boosters.count - Math.PI / 4 : 0, still: false, at: centers, bells, jets });
    }
    centers.forEach(([x, z], j) => {
      const len = Math.min(stage > 0 ? 17 : 64, exit * (s.solid ? 94 : stage > 0 ? 28 : 64));
      const jet = new Exhaust(exit * 0.965, len, s.flame, s.flameCore, s.fuel, seed * 0.315 + j * 0.727);
      jet.mesh.position.set(x, 0.019, z);
      this.plumes.push({ stage, jet });
      jets.push(jet);
      parts.push(jet.mesh);
    });
    return parts;
  }

  private buildBoosters(b: NonNullable<VehicleGeometry['boosters']>) {
    const m = this.materials;
    const look = liveryOf(this.geom.livery);
    const r = b.diameter / 2;
    const h = headroom(b, 0),
      L = b.length;
    const radialDistance = this.geom.stages[0].diameter / 2 + r + 0.21;
    const skin = finish(0xffffff, look.rough + 0.04, look.metal, { map: paint('booster', r, L - h, this.geom.id, 0, false, this.geom.livery) });
    for (let i = 0; i < b.count; i++) {
      const hw = new Hardware();
      hw.cyl(skin, [0, (L + h) / 2, 0], r, L - h, 56, r, true);
      tankDetail(hw, m, r, h, L - h, true, b.solid);
      const pts = ogive(r, 2.64 * r);
      hw.lathe(m.white, [0, L, 0], pts, 56);
      hw.ring(m.alloy, [0, L, 0], r, 0.038);
      hw.ring(m.red, [0, L + r * 0.16, 0], r * 0.994, 0.029);
      const jets = this.engines(hw, b, -1, r, h, i + 1);
      for (const y of [h + 0.16 * L, L - 0.76 * r]) {
        hw.box(m.steel, [0, y, -r], [0.48, 0.59, 0.2], 0, 0.035);
        for (const dir of [-1, 1]) {
          hw.rod(m.alloy, [0, y + dir * 0.25, -r], [0, y, -r - 0.23], 0.078);
          hw.cyl(m.gold, [dir * 0.15, y, -r - 0.115], 0.082, 0.29, 12).rotation.x = Math.PI / 2;
        }
      }
      const group = hw.build('助推器 ' + (i + 1));
      const a = (TAU * i) / b.count - Math.PI / 4;
      group.position.set(...radial(a, radialDistance, 0));
      group.rotation.y = a;
      group.add(...jets);
      this.centers.set(group, group.position.clone().setY((L + 2.64 * r) / 2));
      this.inner.add(group);
      this.boosters.push(group);
    }
  }

  private buildFairing(f: VehicleGeometry['fairing'], bottomRadius: number) {
    const m = this.materials;
    const look = liveryOf(this.geom.livery);
    const r = f.diameter / 2,
      L = f.length;
    const shoulder = L * 0.118;
    const barrel = L * 0.545;
    const pts: [number, number][] = [
      [bottomRadius, 0],
      [bottomRadius + 0.006, 0.06],
      [r - 0.012, shoulder - 0.035],
      [r, shoulder],
      [r, barrel - 0.05],
      ...ogive(r, L - barrel).map(([x, y]): [number, number] => [x, y + barrel]),
    ];
    const skin = finish(0xffffff, look.rough - 0.06, look.metal, { map: paint('fairing', r, L, this.geom.id, 0, false, this.geom.livery) });
    for (let i = 0; i < 2; i++) {
      // 本体 +Y 是建模系 −X。第 0 瓣必须向 −X 打开，与后端分离速度同向。
      const start = i === 0 ? Math.PI : 0;
      const hw = new Hardware();
      const surface = hw.lathe(skin, [0, 0, 0], pts, 48, start, Math.PI).geometry;
      const { position, uv } = surface.attributes;
      for (let k = 0; k < uv.count; k++) uv.setXY(k, (start / Math.PI + uv.getX(k)) * 0.5, position.getY(k) / L);
      const inside: [number, number][] = pts.map(([x, y]) => [Math.max(0.001, x - 0.058), y]);
      hw.lathe(m.ceramic, [0, 0, 0], inside, 48, start, Math.PI);
      // 分瓣法兰、内框与声学衬层压条
      for (const a of [start + 0.012, start + Math.PI - 0.012]) {
        for (let j = 1; j < pts.length; j++) {
          const [x0, y0] = pts[j - 1],
            [x1, y1] = pts[j];
          hw.rod(m.alloy, radial(a, x0 - 0.026, y0), radial(a, x1 - 0.026, y1), 0.037, 6);
        }
        for (let j = 0; j < 9; j++) {
          const y = shoulder + 0.17 + (j * (barrel - shoulder - 0.34)) / 8;
          hw.box(m.steel, radial(a, r - 0.075, y), [0.09, 0.12, 0.07], a);
        }
      }
      for (const y of [shoulder, barrel * 0.61, barrel]) {
        hw.lathe(
          m.gold,
          [0, y, 0],
          [
            [r - 0.055, 0],
            [r - 0.11, 0.012],
            [r - 0.11, 0.049],
            [r - 0.055, 0.067],
          ],
          48,
          start,
          Math.PI,
        );
      }
      for (let j = 1; j < 10; j++) {
        const a = start + (j * Math.PI) / 10;
        hw.rod(m.alloy, radial(a, r - 0.061, shoulder), radial(a, r - 0.061, barrel), 0.019, 5);
        if (j % 3 === 0) hw.box(m.dark, radial(a, r + 0.002, shoulder + 0.19), [0.155, 0.056, 0.018], a);
      }
      const group = hw.build('整流罩 ' + (i ? 'B' : 'A'));
      group.position.y = this.fairingBase;
      this.centers.set(group, new T.Vector3((i ? 1 : -1) * r * 0.5, this.fairingBase + L * 0.46, 0));
      this.inner.add(group);
      this.fairing.push(group);
    }
  }

  /**
   * 喷管摆角：由姿态变化推算控制方向，叠加迎角引起的配平量，上限 5°。
   * 仿真按姿态程序直接给出箭体指向，这里的摆动只用于画面。
   */
  private gimbal(st: RocketSnap, t: number) {
    const s = this.steer;
    const q = bodyQuat(st.q);
    const dt = t - s.t;
    if (!(dt > 0 && dt < 0.5)) {
      if (dt !== 0) {
        s.rate.set(0, 0, 0);
        s.out.set(0, 0, 0);
      }
    } else {
      const d = s.q.clone().invert().multiply(q);
      const rate = new T.Vector3(d.x, d.y, d.z).multiplyScalar((Math.sign(d.w) * 2 * T.MathUtils.RAD2DEG) / dt);
      const slow = 1 - Math.exp(-dt * 2.5);
      const turn = rate.clone().sub(s.rate);
      s.rate.addScaledVector(turn, slow);
      const aim = s.rate.clone().multiplyScalar(1.3).addScaledVector(turn, 2.2);
      s.out.lerp(aim.clampLength(0, 5), 1 - Math.exp(-dt * 6));
    }
    s.q.copy(q);
    s.t = t;
    return s.out;
  }

  /** 按摆角重摆喷管与焰流 */
  private swing(st: RocketSnap, t: number) {
    const out = this.gimbal(st, t);
    const pose = new T.Matrix4(),
      turn = new T.Quaternion(),
      one = new T.Vector3(1, 1, 1);
    for (const w of this.swivels) {
      const on = w.stage < 0 ? st.boostersBurning : w.stage === st.stage && st.engineOn;
      // 建模系 −X 对应本体 +Y。喷管绕控制轴反向摆动，侧向推力才能产生所需力矩。
      const axis = new T.Vector3(0, 0, 0);
      if (on) axis.set(out.y, 0, -out.z).multiplyScalar(T.MathUtils.DEG2RAD).applyAxisAngle(UP, -w.frame);
      const angle = axis.length();
      const still = angle < 1e-5;
      if (still && w.still) continue;
      w.still = still;
      turn.identity();
      if (!still) turn.setFromAxisAngle(axis.divideScalar(angle), angle);
      const hang = new T.Vector3(0, -w.y, 0).applyQuaternion(turn);
      w.at.forEach(([x, z], j) => {
        pose.compose(hang.clone().add(new T.Vector3(x, w.y, z)), turn, one);
        for (const b of w.bells) b.setMatrixAt(j, pose);
        w.jets[j].mesh.position.set(0, 0.019, 0).applyMatrix4(pose);
        w.jets[j].mesh.quaternion.copy(turn);
      });
      for (const b of w.bells) b.instanceMatrix.needsUpdate = true;
    }
  }

  update(st: RocketSnap, t: number) {
    this.swing(st, t);
    if (st.stage !== this.staged.stage) this.staged = { stage: st.stage, t: st.stage > this.staged.stage && st.payload ? t : -Infinity };
    this.ullage.forEach((jet, i) => jet.update(i === st.stage ? t - this.staged.t : -1));
    this.stages.forEach((g, i) => (g.visible = i >= st.stage));
    this.boosters.forEach((g) => (g.visible = st.boosters));
    this.fairing.forEach((g) => (g.visible = st.fairing));
    const vacuum = T.MathUtils.clamp(1 - Math.pow(Math.max(st.ambientP, 0) / 101325, 0.275), 0, 1);
    const frac = st.boosterProp / Math.max(1, st.boosterPropCap);
    const boosterPower = st.boostersBurning ? (frac > 0.15 ? 1 + 0.08 * (frac - 0.5) : 0.35 + (0.65 * frac) / 0.15) : 0;
    for (const { stage, jet } of this.plumes) {
      const power = stage < 0 ? boosterPower : stage === st.stage && st.engineOn ? st.throttle : 0;
      const since = stage > 0 ? Infinity : stage === 0 && !this.geom.stages[0].solid ? t + 3 : t;
      jet.update(power, vacuum, t, since);
    }
  }

  private source(kind: DebrisSnap['kind'], index: number) {
    return kind === 'booster' ? this.boosters[index] : kind === 'fairing' ? this.fairing[index] : this.stages[index];
  }

  /** 返回本体坐标系中的转动中心，忽略尾焰和任何世界平移。 */
  partCenter(kind: DebrisSnap['kind'], index: number) {
    const p = this.centers.get(this.source(kind, index))!;
    return new T.Vector3(p.y, -p.x, p.z);
  }

  /** 与箭体共享静态网格，残骸不复制运行中的发动机特效。 */
  cloneDebris(kind: DebrisSnap['kind'], index: number, recent: boolean) {
    const out = new T.Group();
    const src = this.source(kind, index);
    const copy = src.clone(false);
    for (const child of src.children) {
      if (child instanceof T.Mesh && !(child.material instanceof T.ShaderMaterial)) copy.add(child.clone());
    }
    copy.visible = true;
    copy.position.sub(this.centers.get(src)!);
    const gas = recent
      ? releaseGas(this.geom, kind, index, kind === 'stage' ? this.stageTop[index] - this.stageBase[index] : 0)
      : null;
    if (gas) copy.add(gas);
    // 分离后仍留在残骸上的效果：级间反推焰流、固体助推器余烟
    let retro: SepJets | null = null,
      smoke: BurnoutSmoke | null = null;
    if (recent && kind === 'stage' && this.retro[index]) copy.add((retro = sepJets(this.retro[index])).mesh);
    const b = this.geom.boosters;
    if (recent && kind === 'booster' && b?.solid) copy.add((smoke = burnoutSmoke(engineLayout(b.engines, b.diameter / 2, false, true).exit)).mesh);
    const inner = new T.Group();
    inner.rotation.z = -Math.PI / 2;
    inner.add(copy);
    out.add(inner);
    return { obj: out, gas, retro, smoke };
  }
}

function ogive(r: number, length: number): [number, number][] {
  const rho = (r * r + length * length) / (2 * r);
  const p: [number, number][] = [];
  for (let i = 0; i < 32; i++) {
    const y = (length * i) / 32;
    p.push([Math.sqrt(Math.max(0, rho * rho - y * y)) + r - rho, y]);
  }
  p.push([r * 0.025, length - 0.022 * r], [0, length]);
  return p;
}
