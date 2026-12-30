/** 揽月着陆器：登月舱（四台主机、折叠支腿、太阳翼、登月梯）与推进舱。本体 +X 指向舱顶。 */
import * as T from 'three';
import type { LunarSnap, Vec3 } from '@rocket-up/core';
import { Craft, materials } from './satellite';
import { connect, finish, Hardware, radial, TAU } from './hardware';
import { Exhaust } from './exhaust';
import { canvasTex, rand } from './util';
import { ease } from './kinematics';

/** 组合体中心到登月舱、推进舱中心的距离 m */
export const LANDER_X = 1.85;
export const STAGE_X = -1.85;

function goldFoil() {
  return canvasTex(512, 512, (c, w, h) => {
    const rnd = rand(3391);
    c.fillStyle = '#c98f35';
    c.fillRect(0, 0, w, h);
    // 起皱的多层隔热膜：大量随机折面
    for (let i = 0; i < 1500; i++) {
      const x = rnd() * w,
        y = rnd() * h,
        r = 10 + 42 * rnd();
      const k = rnd();
      c.fillStyle = `rgba(${k > 0.5 ? 255 : 94},${k > 0.5 ? 214 : 54},${k > 0.5 ? 128 : 14},${0.05 + 0.16 * rnd()})`;
      c.beginPath();
      for (let j = 0; j < 3; j++) c.lineTo(x + r * Math.cos(j * 2.1 + k * 6), y + r * Math.sin(j * 2.1 + k * 6) * 0.7);
      c.fill();
    }
    c.fillStyle = 'rgba(70,38,8,.5)';
    for (let i = 0; i <= 4; i++) c.fillRect(0, (i * h) / 4 - 1, w, 2);
  });
}

function cabinMap() {
  return canvasTex(2048, 512, (c, w, h) => {
    const rnd = rand(551);
    c.fillStyle = '#e4e7ea';
    c.fillRect(0, 0, w, h);
    for (let i = 0; i < 32; i++)
      for (let j = 0; j < 5; j++) {
        const g = 220 + 24 * rnd();
        c.fillStyle = `rgb(${g},${g + 1},${g + 3})`;
        c.fillRect((i * w) / 32 + 1.5, (j * h) / 5 + 1.5, w / 32 - 3, h / 5 - 3);
      }
    for (const x of [0.06, 0.56]) {
      c.fillStyle = '#d6211c';
      c.fillRect(x * w, h * 0.32, 150, 100);
      c.fillStyle = '#ffde2e';
      const star = (cx: number, cy: number, r: number) => {
        c.beginPath();
        for (let i = 0; i < 10; i++) {
          const a = (i * Math.PI) / 5,
            q = i % 2 ? r * 0.382 : r;
          c.lineTo(x * w + cx * 5 + q * 5 * Math.sin(a), h * 0.32 + cy * 5 - q * 5 * Math.cos(a));
        }
        c.fill();
      };
      star(5, 5, 3);
      for (const [a, b] of [
        [10, 2],
        [12, 4],
        [12, 7],
        [10, 9],
      ])
        star(a, b, 1);
      c.fillStyle = '#1a2638';
      c.textBaseline = 'middle';
      c.font = '700 84px "PingFang SC","Microsoft YaHei",sans-serif';
      c.fillText('揽 月', x * w + 180, h * 0.42);
    }
  });
}

/** 支腿铰点与足垫，局部 +Y 向上 */
const HINGE = { r: 1.98, y: -0.78 };
const PAD = { r: 3.72, y: -3.1 };

interface Leg {
  swing: T.Group;
  braces: T.Mesh[];
  angle: number;
}

export class LanyueModel extends Craft {
  bus: Vec3;
  readonly lander = new T.Group();
  readonly stage = new T.Group();
  private stack: Vec3;
  private hull = new T.Group();
  private jets: Exhaust[] = [];
  private stageJet: Exhaust;
  private legs: Leg[] = [];
  private solo = false;
  /** 主机喷口到月面的距离 m */
  clearance = Infinity;

  constructor(bus: Vec3, wingLen: number, wingW: number) {
    super();
    this.bus = this.stack = bus;
    const m = materials();
    const gold = finish(0xffffff, 0.38, 0.72, { map: goldFoil() });
    const skin = finish(0xffffff, 0.5, 0.08, { map: cabinMap() });
    const hull = this.hull;
    hull.rotation.z = -Math.PI / 2;
    this.lander.add(hull);
    const hw = new Hardware();
    // 八边形下降段：金色隔热膜与承力梁
    const oct = (r0: number, r1: number, h: number, mat: T.Material, y: number) => {
      const o = hw.cyl(mat, [0, y, 0], r0, h, 8, r1);
      o.rotation.y = Math.PI / 8;
    };
    oct(1.62, 2.02, 0.38, gold, -1.19);
    oct(2.02, 2.02, 0.95, gold, -0.525);
    oct(2.02, 1.86, 0.12, m.alloy, 0.01);
    for (let k = 0; k < 8; k++) {
      const a = (k * TAU) / 8 + Math.PI / 8;
      hw.rod(m.alloy, radial(a, 2.03, -1.0), radial(a, 2.03, -0.05), 0.032);
      const b = a + TAU / 8;
      for (const y of [-1.0, -0.05]) hw.rod(m.alloy, radial(a, 2.03, y), radial(b, 2.03, y), 0.026);
      // 器件舱门与散热片
      const f = a + TAU / 16;
      if (k % 2 === 0) hw.box(m.radiator, radial(f, 1.885, -0.53), [0.95, 0.6, 0.03], f, 0.01);
      else {
        hw.box(m.white, radial(f, 1.9, -0.56), [0.82, 0.62, 0.05], f, 0.02);
        hw.box(m.shroud, radial(f, 1.93, -0.56), [0.5, 0.34, 0.03], f, 0.01);
      }
    }
    // 乘员舱
    hw.lathe(
      skin,
      [0, 0, 0],
      [
        [1.52, 0.06],
        [1.62, 0.16],
        [1.62, 1.42],
        [1.5, 1.68],
        [1.12, 1.9],
        [0.62, 1.96],
      ],
      80,
    );
    for (const y of [0.16, 1.42]) hw.ring(m.alloy, [0, y, 0], 1.63, 0.024, 80);
    hw.cyl(m.steel, [0, 2.0, 0], 0.58, 0.14, 40, 0.52);
    hw.ring(m.alloy, [0, 2.08, 0], 0.5, 0.042, 48);
    hw.cyl(m.shroud, [0, 2.06, 0], 0.44, 0.04, 36);
    // 舷窗：正面两扇斜置大窗，供手控着陆观察
    for (const s of [-1, 1]) {
      const a = s * 0.42;
      const w = hw.add(new T.CylinderGeometry(0.34, 0.34, 0.05, 3).rotateX(Math.PI / 2), m.glass, radial(a, 1.6, 1.12));
      w.rotation.set(-0.12, a, s * 0.32, 'YXZ');
      const f = hw.add(new T.TorusGeometry(0.33, 0.026, 6, 3), m.alloy, radial(a, 1.63, 1.12));
      f.rotation.set(-0.12, a, s * 0.32 + Math.PI / 6 + Math.PI, 'YXZ');
    }
    // 舱门、平台和登月梯
    hw.box(m.white, radial(0, 1.63, 0.6), [0.78, 0.86, 0.07], 0, 0.03);
    hw.add(new T.TorusGeometry(0.34, 0.02, 8, 36), m.steel, radial(0, 1.69, 0.6));
    hw.box(m.alloy, [0, 0.12, 2.12], [1.0, 0.035, 0.86]);
    for (const x of [-0.5, 0.5]) {
      hw.rod(m.alloy, [x, 0.12, 2.54], [x, 0.78, 2.5], 0.018);
      hw.rod(m.alloy, [x, 0.12, 1.75], [x, 0.78, 1.8], 0.018);
      hw.rod(m.alloy, [x, 0.78, 1.8], [x, 0.78, 2.5], 0.018);
    }
    // 设备：姿控模块、测月雷达、相机、定向天线、折叠月球车
    for (let k = 0; k < 4; k++) {
      const a = (k * TAU) / 4 + Math.PI / 4;
      hw.box(m.foil, radial(a, 1.72, 0.95), [0.3, 0.34, 0.24], a, 0.03);
      for (const y of [-0.16, 0.16]) hw.cyl(m.shroud, radial(a, 1.88, 0.95 + y * 1.5), y > 0 ? 0.03 : 0.065, 0.13, 14, y > 0 ? 0.065 : 0.03, true);
      hw.add(new T.SphereGeometry(0.3, 24, 14), k % 2 ? m.alloy : gold, radial(a, 1.36, 0.02));
    }
    hw.box(m.steel, [0.9, -1.36, 0.9], [0.42, 0.1, 0.42], 0.78, 0.02);
    const mast = radial(-2.3, 1.42, 1.72);
    hw.rod(m.steel, mast, [mast[0] * 1.12, 2.38, mast[2] * 1.12], 0.026);
    const dish = hw.lathe(
      m.dish,
      [mast[0] * 1.12, 2.42, mast[2] * 1.12],
      [
        [0.02, 0],
        [0.2, 0.035],
        [0.38, 0.13],
      ],
      40,
    );
    dish.rotation.set(0.5, -2.3, 0, 'YXZ');
    hw.box(m.black, radial(Math.PI, 2.02, -0.5), [1.25, 0.78, 0.3], Math.PI, 0.05);
    for (const x of [-0.44, 0.44]) for (const y of [-0.28, 0.28]) hw.cyl(m.alloy, [x, -0.5 + y, -2.22], 0.2, 0.1, 20).rotation.x = Math.PI / 2;
    // 四台可调推力主机
    for (let k = 0; k < 4; k++) {
      const p = radial((k * TAU) / 4 + Math.PI / 4, 0.68, 0);
      hw.lathe(
        m.shroud,
        [p[0], 0, p[2]],
        [
          [0.36, -2.0],
          [0.3, -1.78],
          [0.15, -1.5],
          [0.13, -1.38],
        ],
        40,
      );
      hw.ring(m.amber, [p[0], -2.0, p[2]], 0.363, 0.014, 40);
      const jet = new Exhaust(0.34, 8, '#d98f86', '#ffeede', 'methalox', 0.2 + k * 0.21);
      jet.mesh.position.set(p[0], -1.98, p[2]);
      this.jets.push(jet);
      hull.add(jet.mesh);
    }
    hull.add(hw.build('登月舱'));
    this.buildLegs(m.alloy, m.steel, gold);

    // 推进舱
    const st = new Hardware();
    const silver = finish(0xdfe5ea, 0.34, 0.66);
    st.lathe(
      silver,
      [0, 0, 0],
      [
        [2.16, -0.86],
        [2.3, -0.72],
        [2.3, 2.02],
        [2.24, 2.12],
      ],
      96,
    );
    st.cyl(gold, [0, 1.35, 0], 2.312, 0.5, 96, 2.312, true);
    st.cyl(m.black, [0, -0.35, 0], 2.312, 0.3, 96, 2.312, true);
    st.cyl(m.shroud, [0, 1.96, 0], 2.2, 0.06, 64);
    for (const y of [-0.72, 0.2, 0.72, 2.05]) st.ring(m.alloy, [0, y, 0], 2.31, 0.032, 96);
    for (let k = 0; k < 16; k++) st.box(m.alloy, radial((k * TAU) / 16, 2.32, 0.6), [0.07, 2.6, 0.04], (k * TAU) / 16);
    for (let k = 0; k < 4; k++) {
      const a = (k * TAU) / 4 + Math.PI / 4;
      st.rod(m.steel, radial(a, 2.4, -0.7), radial(a, 2.4, 1.95), 0.05);
      st.box(m.steel, radial(a + 0.4, 2.38, 1.72), [0.3, 0.3, 0.16], a + 0.4, 0.03);
      st.cyl(m.amber, radial(a + 0.4, 2.42, 1.5), 0.08, 0.16, 16, 0.035, true);
    }
    st.lathe(
      m.foil,
      [0, 0, 0],
      [
        [0.5, -1.18],
        [1.4, -1.06],
        [2.16, -0.84],
      ],
      72,
    );
    st.lathe(
      m.shroud,
      [0, 0, 0],
      [
        [0.86, -2.2],
        [0.72, -1.86],
        [0.4, -1.42],
        [0.26, -1.16],
      ],
      64,
    );
    st.ring(m.alloy, [0, -2.2, 0], 0.868, 0.02, 64);
    const body = st.build('推进舱');
    const stageHull = new T.Group();
    stageHull.rotation.z = -Math.PI / 2;
    stageHull.add(body);
    this.stageJet = new Exhaust(0.84, 17, '#d98f86', '#ffeede', 'methalox', 0.4);
    this.stageJet.mesh.position.y = -2.16;
    stageHull.add(this.stageJet.mesh);
    this.stage.add(stageHull);

    this.root.add(this.lander, this.stage);
    this.addRcs(this.lander, [1.9, 3.3, 3.3], 1.25, m);
    this.addWings(this.lander, 2.03, 1.3, wingLen, wingW * 0.72, m);
    this.addGuides();
    this.join();
  }

  private buildLegs(tube: T.Material, joint: T.Material, foil: T.Material) {
    for (let k = 0; k < 4; k++) {
      const a = (k * TAU) / 4 + Math.PI / 4;
      const base = new T.Group();
      base.rotation.y = a;
      const swing = new T.Group();
      swing.position.set(0, HINGE.y, HINGE.r);
      const hw = new Hardware();
      const dz = PAD.r - HINGE.r,
        dy = PAD.y - HINGE.y;
      hw.cyl(joint, [0, 0, 0], 0.1, 0.42, 20).rotation.z = Math.PI / 2;
      hw.rod(foil, [0, 0, 0], [0, dy * 0.56, dz * 0.56], 0.105, 18);
      hw.rod(tube, [0, dy * 0.5, dz * 0.5], [0, dy + 0.2, dz], 0.066, 16);
      hw.add(new T.SphereGeometry(0.1, 16, 12), joint, [0, dy + 0.2, dz]);
      hw.lathe(
        foil,
        [0, dy, dz],
        [
          [0.001, 0],
          [0.36, 0.01],
          [0.47, 0.12],
          [0.45, 0.14],
          [0.12, 0.09],
          [0.08, 0.2],
        ],
        40,
      );
      if (k === 0) {
        // 登月梯装在正对舱门的支腿旁
        for (const x of [-0.24, 0.24]) hw.rod(tube, [x, -0.1, 0.12], [x, dy + 0.62, dz + 0.02], 0.022);
        for (let i = 0; i < 7; i++) {
          const u = (i + 0.4) / 7;
          hw.rod(tube, [-0.24, -0.1 + (dy + 0.72) * u, 0.12 + (dz - 0.1) * u], [0.24, -0.1 + (dy + 0.72) * u, 0.12 + (dz - 0.1) * u], 0.016);
        }
      }
      swing.add(hw.build('支腿'));
      const braces = [-1, 1].map(() => {
        const b = new T.Mesh(new T.CylinderGeometry(0.036, 0.036, 1, 10), tube);
        b.castShadow = true;
        base.add(b);
        return b;
      });
      base.add(swing);
      this.hull.add(base);
      this.legs.push({ swing, braces, angle: a });
    }
    this.setLegs(0);
  }

  /** 0 收拢：足垫贴着舱壁朝上；1 展开锁定 */
  setLegs(k: number) {
    const e = ease(k);
    const dz = PAD.r - HINGE.r,
      dy = PAD.y - HINGE.y;
    const end = Math.atan2(dz, -dy);
    // 收拢时腿轴竖直朝上略向内收
    const turn = -(Math.PI - end + 0.02) * (1 - e);
    const mid = new T.Vector3(0, dy * 0.5, dz * 0.5).applyAxisAngle(new T.Vector3(1, 0, 0), turn).add(new T.Vector3(0, HINGE.y, HINGE.r));
    for (const { swing, braces } of this.legs) {
      swing.rotation.x = turn;
      braces.forEach((b, i) => {
        const side = i ? 1 : -1;
        connect(b, new T.Vector3(side * 0.74, -1.02 + 0.5 * (1 - e), 1.72 + 0.12 * (1 - e)), mid.clone().add(new T.Vector3(side * 0.06, 0, 0)));
      });
    }
  }

  join() {
    this.solo = false;
    this.lander.position.x = LANDER_X;
    this.stage.position.set(STAGE_X, 0, 0);
    this.stage.quaternion.identity();
    this.stage.scale.setScalar(1);
    this.stage.visible = true;
    if (this.stage.parent !== this.root) this.root.add(this.stage);
    this.bus = this.stack;
    this.frameSize = this.frameShift = 0;
    this.clearance = Infinity;
    this.setLegs(0);
  }

  update(L: LunarSnap | null, dt: number) {
    if (!L) return;
    this.setLegs(L.legs);
    this.solo = L.separated;
    if (!L.separated) return;
    this.bus = [4.4, 4.4, 4.4];
    const low = 1 - ease(L.alt, 30, 260);
    const want = 21 + 5 * low;
    if (!this.frameSize) this.frameSize = 24;
    this.frameSize += (want - this.frameSize) * (1 - Math.exp(-dt * 1.2));
    this.frameShift = -0.6 * low;
  }

  setThrust(burning: boolean, torque: Vec3 | null, t: number, throttle = 0.88) {
    const p = burning ? Math.max(0.12, throttle) : 0;
    this.stageJet.update(this.solo ? 0 : p, 1, t);
    for (const j of this.jets) j.update(this.solo ? p : 0, 1, t, Infinity, this.clearance);
    this.updateRcs(torque, t);
  }
}
