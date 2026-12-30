/** 本体系 +X 沿主推力、+Z 对地、±Y 伸展太阳翼。星体与翼板均按米建模。 */
import * as T from 'three';
import { STAR_TRACKER_BORES, type Vec3 } from '@rocket-up/core';
import { connect, finish, Hardware, TAU, type XYZ } from './hardware';
import { insulation, radiator, solarCells } from './blankets';
import { arrayJoints } from './kinematics';
import { Exhaust } from './exhaust';

export function materials() {
  return {
    foil: insulation(),
    cells: solarCells(),
    radiator: radiator(),
    amber: finish(0xd49238, 0.33, 0.74),
    white: finish(0xe1e4e9, 0.5, 0.18),
    dish: finish(0xf4efdf, 0.47, 0.32, { side: T.DoubleSide }),
    shroud: finish(0x171c28, 0.71, 0.23, { side: T.DoubleSide }),
    black: finish(0x0b101c, 0.5, 0.16),
    back: finish(0x283952, 0.44, 0.24),
    harness: finish(0xad551d, 0.51, 0.43),
    alloy: finish(0xbdcbd6, 0.29, 0.8),
    steel: finish(0x707c87, 0.38, 0.64),
    glass: new T.MeshPhysicalMaterial({
      color: 0x07306c,
      roughness: 0.105,
      metalness: 0.47,
      clearcoat: 1,
      iridescence: 0.8,
      iridescenceIOR: 1.46,
      envMapIntensity: 1.8,
    }),
  };
}
export type Finishes = ReturnType<typeof materials>;

/** 机身的承力边梁、隔热包、散热镜片和线束。 */
function busHardware(m: Finishes, bus: Vec3) {
  const [x, y, z] = bus.map((v) => v * 0.5);
  const s = Math.min(x, y, z);
  const hw = new Hardware();
  hw.box(m.shroud, [0, 0, 0], [2 * x - 0.052 * s, 2 * y - 0.052 * s, 2 * z - 0.052 * s], 0, 0.032 * s);
  for (const d of [-1, 1]) {
    for (const e of [-1, 1]) {
      hw.box(m.alloy, [x * d, y * e, 0], [s * 0.046, s * 0.06, z * 2]);
      hw.box(m.alloy, [0, d * y, e * z], [2 * x, 0.049 * s, 0.047 * s]);
      hw.box(m.steel, [d * x, 0, e * z], [0.064 * s, 2 * y, 0.051 * s]);
      for (const f of [-1, 1]) hw.box(m.steel, [d * x, e * y, f * z], [0.118 * s, 0.118 * s, 0.118 * s], 0, 0.015 * s);
      // 分缝隔热毯覆盖 ±X、±Z，保持真实边缘厚度。
      hw.box(m.foil, [d * x, 0, e * 0.497 * z], [s * 0.075, 1.88 * y, z * 0.935], 0, 0.023 * s);
      hw.box(m.foil, [e * 0.496 * x, 0, d * z], [0.933 * x, 1.9 * y, 0.065 * s], 0, 0.024 * s);
      hw.box(m.radiator, [0, d * y, e * z * 0.61], [1.81 * x, 0.051 * s, 0.62 * z], 0, 0.007 * s);
      hw.box(m.foil, [e * 0.575 * x, d * y, 0], [0.73 * x, 0.06 * s, 0.55 * z], 0, 0.018 * s);
      hw.box(m.amber, [e * 0.947 * x, d * (y + 0.028 * s), 0], [0.026 * s, 0.026 * s, 1.92 * z]);
      hw.box(m.alloy, [d * (x + 0.024 * s), e * y * 0.81, 0], [0.048 * s, 0.034 * s, 1.98 * z]);
      for (const k of [-1, 1]) {
        const zz = d * (z + 0.048 * s + k * 0.01 * s);
        hw.pipe(
          k === 1 ? m.harness : m.black,
          [
            [0.71 * x, -0.85 * y, zz],
            [0.84 * x, -0.68 * y, zz],
            [0.84 * x, 0.41 * y, zz],
            [0.73 * x, 0.69 * y, zz],
            [0.49 * x, 0.83 * y, zz],
            [0.1 * x, 0.83 * y, zz],
          ],
          0.016 * s,
          6,
        );
      }
    }
  }
  // 天顶设备舱，接插件和隔热罩
  hw.box(m.steel, [0, 0, -z - 0.058 * s], [0.8 * x, 1.42 * y, 0.103 * s], 0, 0.015 * s);
  hw.box(m.radiator, [0, 0, -z - 0.13 * s], [0.72 * x, 1.32 * y, 0.05 * s]);
  for (let j = 0; j < 4; j++) {
    const yy = (j - 1.5) * 0.292 * y;
    hw.box(m.alloy, [x + 0.06 * s, yy, 0], [0.076 * s, 0.255 * y, 1.14 * z], 0, 0.02 * s);
    hw.box(j === 2 ? m.white : m.back, [x + 0.11 * s, yy, 0.023 * z], [0.04 * s, 0.173 * y, 0.98 * z]);
    for (const d of [-1, 1]) hw.cyl(m.amber, [x + 0.13 * s, yy, d * 0.41 * z], 0.052 * s, 0.058 * s, 12).rotation.z = Math.PI / 2;
  }
  const collar = Math.min(y, z) * 0.89;
  hw.ring(m.alloy, [-x - 0.06, 0, 0], collar, 0.036 * s).rotation.z = Math.PI / 2;
  return hw.build('卫星平台');
}

function payload(m: Finishes, bus: Vec3) {
  const [x, y, z] = bus.map((v) => v / 2);
  const s = Math.min(x, y, z);
  const dish = new Hardware();
  const r = 0.625 * s;
  const profile: [number, number][] = [];
  for (let i = 0; i <= 24; i++) {
    const u = i / 24;
    profile.push([u * r, 0.31 * r * u * u]);
  }
  dish.cyl(m.steel, [0, -r * 0.16, 0], r * 0.32, r * 0.32, 24, r * 0.23);
  dish.ring(m.amber, [0, -r * 0.025, 0], r * 0.195, 0.029 * s);
  dish.lathe(m.dish, [0, 0, 0], profile, 64);
  dish.ring(m.alloy, [0, 0.31 * r, 0], r, 0.014 * s, 64);
  for (let i = 0; i < 12; i++) {
    const a = (TAU * i) / 12,
      dx = Math.cos(a),
      dz = Math.sin(a);
    dish.pipe(
      m.steel,
      [
        [dx * r * 0.16, -0.023 * s, dz * r * 0.16],
        [dx * r * 0.58, r * 0.083, dz * r * 0.58],
        [dx * r * 0.99, 0.292 * r, dz * r * 0.99],
      ],
      0.008 * s,
      5,
    );
    if (i % 4 === 0) dish.rod(m.shroud, [dx * r * 0.88, 0.245 * r, dz * r * 0.88], [0, r * 0.82, 0], 0.009 * s);
  }
  dish.cyl(m.amber, [0, 0.79 * r, 0], r * 0.073, r * 0.27, 20, 0.11 * r);
  dish.cyl(m.shroud, [0, 0.697 * r, 0], r * 0.12, r * 0.093, 20, 0.071 * r);
  const reflector = dish.build('高增益天线');
  reflector.rotation.x = Math.PI / 2;
  reflector.position.set(0.315 * x, -0.065 * y, z + 0.21 * s);

  const camera = new Hardware();
  camera.box(m.steel, [0, 0.063 * s, 0], [0.66 * s, 0.126 * s, 0.7 * s], 0, 0.026 * s);
  camera.cyl(m.foil, [0, 0.234 * s, 0], 0.322 * s, 0.26 * s, 40, 0.295 * s);
  camera.cyl(m.shroud, [0, 0.447 * s, 0], 0.266 * s, 0.27 * s, 48, 0.297 * s, true);
  for (const [h, radius, mat] of [
    [0.133, 0.32, m.amber],
    [0.33, 0.284, m.alloy],
    [0.372, 0.27, m.black],
    [0.582, 0.294, m.steel],
  ] as const) {
    camera.ring(mat, [0, h * s, 0], radius * s, 0.019 * s);
  }
  camera.cyl(m.black, [0, 0.414 * s, 0], 0.251 * s, 0.05 * s, 40);
  camera.add(new T.SphereGeometry(0.223 * s, 48, 14), m.glass, [0, 0.427 * s, 0]).scale.y = 0.38;
  camera.ring(m.alloy, [0, 0.452 * s, 0], 0.227 * s, 0.012 * s);
  camera.ring(m.back, [0, 0.501 * s, 0], 0.252 * s, 0.018 * s);
  const imager = camera.build('光学载荷');
  imager.rotation.x = Math.PI / 2;
  imager.position.set(-0.573 * x, 0.236 * y, z + 0.026 * s);

  const deck = new T.Group();
  deck.add(reflector, imager);
  for (const dir of STAR_TRACKER_BORES) {
    const head = new Hardware();
    head.box(m.white, [0, 0, 0], [0.282 * s, 0.19 * s, 0.282 * s], 0, 0.021 * s);
    head.cyl(m.black, [0, 0.152 * s, 0], 0.147 * s, 0.14 * s, 24, 0.12 * s);
    head.cyl(m.shroud, [0, 0.322 * s, 0], 0.117 * s, 0.25 * s, 24, 0.16 * s, true);
    head.ring(m.steel, [0, 0.446 * s, 0], 0.157 * s, 0.011 * s, 24);
    head.cyl(m.glass, [0, 0.229 * s, 0], 0.099 * s, 0.035 * s, 24);
    const sensor = head.build('星敏感器');
    sensor.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), new T.Vector3(...dir));
    sensor.position.set(Math.sign(dir[0]) * 0.61 * x, Math.sign(dir[1]) * 0.62 * y, -z - 0.08 * s);
    deck.add(sensor);
  }
  return deck;
}

/** 双面电池板。−Z 为受光面，背面包含散热层、汇流排与加强筋。 */
function panelHardware(m: Finishes, W: number, H: number) {
  const h = new Hardware();
  const w = W / 2,
    l = H / 2 - 0.024;
  h.box(m.back, [0, 0, 0], [W, l * 2, 0.028]);
  h.add(new T.PlaneGeometry(W - 0.057, 2 * l - 0.055), m.cells, [0, 0, -0.015]).rotation.y = Math.PI;
  for (const i of [-1, 1]) {
    h.box(m.alloy, [i * (w - 0.011), 0, 0], [0.022, 2 * l, 0.04]);
    h.box(m.alloy, [0, i * (l - 0.01), 0], [W, 0.02, 0.04]);
    h.box(m.steel, [i * w * 0.48, 0, 0.018], [0.018, 2 * l, 0.01]);
    h.box(m.amber, [i * w * 0.065, 0, 0.019], [0.012, 2 * l, 0.008]);
    h.box(m.black, [0, i * l * 0.445, 0.02], [W - 0.055, 0.024, 0.009]);
    for (const k of [-1, 1]) {
      h.box(m.amber, [w * 0.72 * k, i * l, 0.001], [w * 0.136, 0.04, 0.036]);
      h.cyl(m.steel, [w * 0.72 * k, i * (l + 0.012), 0.001], 0.014, 0.109, 12).rotation.z = Math.PI / 2;
    }
    for (let k = -1; k <= 1; k++) h.box(m.radiator, [w * 0.72 * i, k * 0.57 * l, 0.015], [w * 0.31, l * 0.44, 0.005]);
  }
  return h.build('光伏阵列');
}

type Wing = {
  drive: T.Group;
  leaves: T.Group[];
  yoke: T.Mesh[];
  joints: T.Mesh[];
};

/** 在轨航天器的公共部分：折叠太阳翼、姿控喷口、矢量标注。各型号只负责自己的舱体。 */
export abstract class Craft {
  root = new T.Group();
  vectors = new T.Group();
  axes = new T.Group();
  abstract bus: Vec3;
  wingLen = 0;
  wingW = 0;
  /** 机位取景的尺度 m 与沿本体 +X 的中心偏移，尺度为 0 时按外形推算 */
  frameSize = 0;
  frameShift = 0;
  private arrows: Record<string, T.ArrowHelper> = {};
  private wings: Wing[] = [];
  /** 再入时太阳翼烧蚀脱落 */
  setWings(on: boolean) {
    for (const w of this.wings) w.drive.visible = on;
  }
  protected rcs: { axis: number; sign: number; jet: Exhaust }[] = [];

  abstract setThrust(burning: boolean, torque: Vec3 | null, t: number): void;

  /** bus 为喷口所在的包络盒，s 为喷口尺度 */
  protected addRcs(parent: T.Object3D, bus: Vec3, s: number, m: Finishes) {
    // 12 个喷口按力偶配对。安装臂 r 和反推力 F 满足 r × F 的符号与遥测一致。
    const pods = new Hardware();
    for (let axis = 0; axis < 3; axis++)
      for (const sign of [-1, 1])
        for (const arm of [-1, 1]) {
          const i = (axis + 1) % 3,
            j = (axis + 2) % 3;
          const p: XYZ = [0, 0, 0];
          p[i] = (arm * bus[i]) / 2;
          p[j] = (-arm * sign * bus[j]) / 2;
          const d = new T.Vector3().setComponent(j, -arm * sign);
          const q = new T.Quaternion().setFromUnitVectors(new T.Vector3(0, -1, 0), d);
          pods.box(m.steel, p, [0.13 * s, 0.13 * s, 0.13 * s], 0, 0.017 * s);
          const tip = new T.Vector3(...p).addScaledVector(d, 0.158 * s);
          const loc = new T.Vector3(...p).addScaledVector(d, 0.107 * s);
          pods.cyl(m.shroud, loc.toArray(), 0.044 * s, 0.104 * s, 14, 0.023 * s, true).quaternion.copy(q);
          pods
            .ring(m.amber, tip.toArray(), 0.044 * s, 0.006 * s, 12)
            .quaternion.copy(q)
            .multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), Math.PI / 2));
          const jet = new Exhaust(0.044 * s, 0.92 * s, '#69a5ff', '#d8f5ff', 'rcs', axis + 0.35);
          jet.mesh.position.copy(tip);
          jet.mesh.quaternion.copy(q);
          this.rcs.push({ axis, sign, jet });
          parent.add(jet.mesh);
        }
    parent.add(pods.build('姿控喷口'));
  }

  /** y 为翼根到本体轴线的距离，s 为驱动机构尺度 */
  protected addWings(parent: T.Object3D, y: number, s: number, wingLen: number, wingW: number, m: Finishes) {
    this.wingLen = wingLen;
    this.wingW = wingW;
    const panel = panelHardware(m, wingW, wingLen / 3);
    for (const side of [1, -1]) {
      const drive = new T.Group();
      drive.name = '太阳翼驱动机构';
      drive.position.y = side * y;
      const hub = new Hardware();
      hub.cyl(m.steel, [0, side * 0.034, 0], 0.17 * s, 0.082, 32);
      hub.ring(m.amber, [0, side * 0.066, 0], 0.15 * s, 0.018 * s);
      drive.add(hub.build('SADA'));
      const leaves = [panel.clone(), panel.clone(), panel.clone()];
      const yoke = [m.alloy, m.amber, m.alloy].map((mat) => {
        const beam = new T.Mesh(new T.CylinderGeometry(0.017, 0.017, 1, 10), mat);
        beam.castShadow = true;
        return beam;
      });
      const joints = leaves.map(() => {
        const joint = new T.Mesh(new T.CylinderGeometry(0.019, 0.019, wingW * 0.84, 10), m.steel);
        joint.rotation.z = Math.PI / 2;
        joint.castShadow = true;
        return joint;
      });
      drive.add(...yoke, ...leaves, ...joints);
      this.wings.push({ drive, leaves, yoke, joints });
      parent.add(drive);
    }
    this.setDeploy(0, 0);
  }

  setDeploy(deploy: number, sada: number) {
    this.wings.forEach(({ drive, leaves, yoke, joints }, i) => {
      const side = i === 0 ? 1 : -1;
      drive.rotation.y = sada;
      const { points, angle } = arrayJoints(this.wingLen, deploy, side);
      yoke.forEach((beam, k) => {
        const end = new T.Vector3((k - 1) * this.wingW * 0.36, ...points[0]);
        connect(beam, new T.Vector3(0, side * 0.056, 0), end);
      });
      leaves.forEach((leaf, k) => {
        const [y, z] = points[k],
          [y1, z1] = points[k + 1];
        leaf.position.set(0, (y + y1) / 2, (z + z1) / 2);
        leaf.rotation.x = side * (k === 1 ? -1 : 1) * angle;
        joints[k].position.set(0, y, z);
      });
    });
  }

  protected updateRcs(torque: Vec3 | null, t: number) {
    for (const { axis, sign, jet } of this.rcs) {
      const demand = (torque?.[axis] ?? 0) * sign;
      const duty = Math.min(1, 0.22 + demand * 0.14);
      const on = demand > 0.002 && (t * 6 + axis / 3) % 1 < duty;
      jet.update(on ? 0.6 + 0.34 * duty : 0, 0.41, t);
    }
  }

  protected addGuides() {
    const l = Math.max(...this.bus) * 2.2;
    const arrow = (dir: T.Vector3, color: number, len: number) => {
      const a = new T.ArrowHelper(dir, new T.Vector3(), len, color, len * 0.086, len * 0.042);
      for (const child of [a.line, a.cone]) {
        child.renderOrder = 10;
        const mat = child.material as T.Material;
        mat.depthTest = false;
        mat.depthWrite = false;
        mat.transparent = true;
        mat.opacity = 0.81;
      }
      return a;
    };
    for (const [name, col, k] of [
      ['sun', 0xffd54a, 1.3],
      ['nadir', 0x5fffc4, 1.2],
      ['mag', 0xb38cff, 1],
      ['thrust', 0xff7a3c, 1.4],
      ['target', 0x4ef2ff, 1.4],
    ] as const) {
      this.arrows[name] = arrow(new T.Vector3(1, 0, 0), col, l * k);
      this.vectors.add(this.arrows[name]);
    }
    [0xff5e78, 0x5fffc4, 0x4c9dff].forEach((col, i) => this.axes.add(arrow(new T.Vector3().setComponent(i, 1), col, l * 0.81)));
    this.root.add(this.vectors, this.axes);
  }

  setVector(name: string, dirBody: Vec3 | null) {
    const a = this.arrows[name];
    a.visible = !!dirBody;
    if (dirBody) a.setDirection(new T.Vector3(...dirBody).normalize());
  }
}

export class SatelliteModel extends Craft {
  private jet: Exhaust;

  constructor(
    readonly bus: Vec3,
    wingLen: number,
    wingW: number,
  ) {
    super();
    const m = materials();
    const [x, y, z] = bus.map((n) => n / 2);
    const s = Math.min(x, y, z);
    this.root.add(busHardware(m, bus), payload(m, bus));

    // 喷口与主推力严格反向。收拢时喷管插入开口的载荷适配环。
    const main = new Hardware();
    main.cyl(m.alloy, [0, -0.115 * s, 0], 0.163 * s, 0.16 * s, 28, 0.189 * s);
    main.ring(m.amber, [0, -0.18 * s, 0], 0.12 * s, 0.037 * s);
    main.lathe(
      m.shroud,
      [0, 0, 0],
      [
        [0.247 * s, -0.634 * s],
        [0.209 * s, -0.49 * s],
        [0.09 * s, -0.24 * s],
        [0.096 * s, -0.183 * s],
      ],
    );
    main.ring(m.alloy, [0, -0.633 * s, 0], 0.25 * s, 0.013 * s);
    for (let i = 0; i < 4; i++) {
      const a = (TAU * i) / 4;
      main.pipe(
        m.amber,
        [
          [0.11 * s * Math.cos(a), -0.215 * s, 0.11 * s * Math.sin(a)],
          [0.25 * s * Math.cos(a), -0.212 * s, 0.25 * s * Math.sin(a)],
          [0.32 * s * Math.cos(a), 0, 0.32 * s * Math.sin(a)],
        ],
        0.012 * s,
      );
    }
    const nozzle = main.build('轨道机动发动机');
    nozzle.rotation.z = -Math.PI / 2;
    nozzle.position.x = -x;
    this.jet = new Exhaust(0.238 * s, 4.65 * s, '#ff6630', '#fff0be', 'hypergolic', 0.55);
    this.jet.mesh.position.y = -0.615 * s;
    nozzle.add(this.jet.mesh);
    this.root.add(nozzle);
    // 主喷管两侧各一台霍尔推力器，供连续推力使用。
    const hall = new Hardware();
    for (const side of [-1, 1]) {
      const at: XYZ = [-x - 0.05 * s, 0, side * 0.44 * s];
      hall.box(m.steel, at, [0.1 * s, 0.24 * s, 0.24 * s], 0, 0.02 * s);
      const jet = new Exhaust(0.085 * s, 2.6 * s, '#3f8cff', '#cfeaff', 'hydrolox', 0.3 + side * 0.2);
      jet.mesh.rotation.z = -Math.PI / 2;
      jet.mesh.position.set(-x - 0.1 * s, 0, side * 0.44 * s);
      this.root.add(jet.mesh);
      this.ion.push(jet);
    }
    this.root.add(hall.build('霍尔推力器'));
    this.addRcs(this.root, bus, s, m);
    this.addWings(this.root, y, s, wingLen, wingW, m);
    this.addGuides();
  }

  private ion: Exhaust[] = [];
  /** power 为 0..1 的电推进功率 */
  setIon(power: number, t: number) {
    for (const jet of this.ion) jet.update(power * 0.8, 1, t);
  }

  setThrust(burning: boolean, torque: Vec3 | null, t: number) {
    this.jet.update(burning ? 0.88 : 0, 0.7, t);
    this.updateRcs(torque, t);
  }
}
