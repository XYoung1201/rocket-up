/** 梦舟载人飞船：返回舱（防热大底、舷窗、缓冲气囊、降落伞）与服务舱（太阳翼、散热面、主发动机）。本体 +X 指向舱顶。 */
import * as T from 'three';
import type { CapsuleSnap, Vec3 } from '@rocket-up/core';
import { Craft, materials, type Finishes } from './satellite';
import { finish, Hardware, radial, TAU } from './hardware';
import { Exhaust } from './exhaust';
import { Parachute } from './parachute';
import { canvasTex, rand } from './util';
import { ease } from './kinematics';

/** 组合体中心到返回舱、服务舱中心的距离 m */
export const CAPSULE_X = 2.25;
export const SERVICE_X = -1.7;
const BASE = -1.22;

/** 舱壁半径随高度变化：直锥段、圆肩和顶盖 */
function wall(y: number) {
  if (y <= -1.02) return 1.99;
  if (y <= 1.3) return 1.99 - (0.95 * (y + 1.02)) / 2.32;
  if (y <= 1.7) return 0.64 + 0.4 * Math.cos(((y - 1.3) / 0.4) * (Math.PI / 2));
  return 0.64 * Math.sqrt(Math.max(0, 1 - ((y - 1.7) / 0.25) ** 2));
}

function flag(c: CanvasRenderingContext2D, x: number, y: number, w: number) {
  const h = (w * 2) / 3,
    u = w / 30;
  c.fillStyle = '#d6211c';
  c.fillRect(x, y, w, h);
  c.fillStyle = '#ffde2e';
  const star = (cx: number, cy: number, r: number, a0: number) => {
    c.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = a0 + (i * Math.PI) / 5,
        k = i % 2 ? r * 0.382 : r;
      c.lineTo(x + (cx + k * Math.sin(a)) * u, y + (cy - k * Math.cos(a)) * u);
    }
    c.fill();
  };
  star(5, 5, 3, 0);
  for (const [cx, cy] of [
    [10, 2],
    [12, 4],
    [12, 7],
    [10, 9],
  ])
    star(cx, cy, 1, Math.atan2(5 - cx, -(5 - cy)));
}

/** 蜂窝隔热瓦外皮：分块接缝、铆钉、字样和国旗。u 绕舱一周，v 自下而上。 */
function skinMap() {
  return canvasTex(2048, 1024, (c, w, h) => {
    const rnd = rand(8821);
    c.fillStyle = '#e9ebec';
    c.fillRect(0, 0, w, h);
    const rows = 9;
    for (let j = 0; j < rows; j++) {
      const cols = 24;
      for (let i = 0; i < cols; i++) {
        const g = 226 + 18 * rnd();
        c.fillStyle = `rgb(${g},${g + 1},${g + 2})`;
        const x = ((i + (j % 2) * 0.5) * w) / cols;
        c.fillRect(x + 1.5, (j * h) / rows + 1.5, w / cols - 3, h / rows - 3);
        if (x + w / cols > w) c.fillRect(x - w + 1.5, (j * h) / rows + 1.5, w / cols - 3, h / rows - 3);
        c.fillStyle = 'rgba(80,88,98,.4)';
        for (const [dx, dy] of [
          [7, 7],
          [w / cols - 7, 7],
          [7, h / rows - 7],
          [w / cols - 7, h / rows - 7],
        ])
          c.fillRect((x + dx) % w, (j * h) / rows + dy, 2, 2);
      }
      c.fillStyle = 'rgba(92,100,112,.55)';
      c.fillRect(0, (j * h) / rows, w, 1.6);
    }
    // 迎风面靠近大底处略有烟色
    const soot = c.createLinearGradient(0, h * 0.8, 0, h);
    soot.addColorStop(0, 'rgba(60,52,46,0)');
    soot.addColorStop(1, 'rgba(60,52,46,.2)');
    c.fillStyle = soot;
    c.fillRect(0, h * 0.8, w, h * 0.2);
    for (const x of [0.12, 0.62]) {
      flag(c, x * w, h * 0.5, 150);
      c.fillStyle = '#1d2a3c';
      c.textAlign = 'left';
      c.textBaseline = 'middle';
      c.font = '700 74px "PingFang SC","Microsoft YaHei",sans-serif';
      c.fillText('中国航天', x * w + 176, h * 0.55);
      c.font = '700 44px "PingFang SC","Microsoft YaHei",sans-serif';
      c.fillText('梦 舟', x * w + 176, h * 0.62);
    }
  });
}

/** 烧蚀材料大底：蜂窝格与再入后的流线焦痕 */
function shieldMap() {
  return canvasTex(512, 512, (c, w, h) => {
    const rnd = rand(77);
    c.fillStyle = '#6d5747';
    c.fillRect(0, 0, w, h);
    for (let i = 0; i < 2600; i++) {
      const k = rnd();
      c.fillStyle = `rgba(${30 + 60 * k},${24 + 44 * k},${20 + 34 * k},.3)`;
      c.fillRect(rnd() * w, rnd() * h, 2 + rnd() * 5, 6 + rnd() * 46);
    }
    c.strokeStyle = 'rgba(28,20,16,.5)';
    for (let i = 0; i <= 32; i++) c.strokeRect((i * w) / 32, -1, w / 32, h + 2);
    for (let i = 0; i <= 12; i++) c.strokeRect(-1, (i * h) / 12, w + 2, h / 12);
  });
}

export class CapsuleModel {
  /** 本体轴向坐标：+X 为舱顶 */
  readonly group = new T.Group();
  readonly shield: T.Group;
  readonly drogue = new Parachute(2, 2.5, 13, 11, 0.13, ['#d8491a', '#f0eee8'], 6);
  readonly main = new Parachute(3, 10.4, 27, 7.5, 0.34);
  private bags: T.Mesh[] = [];
  private ropeFrame = new T.Group();
  private skin: T.MeshStandardMaterial;
  private char: T.MeshStandardMaterial;

  constructor(m: Finishes) {
    const hull = new T.Group();
    hull.rotation.z = -Math.PI / 2;
    this.group.add(hull);
    this.skin = finish(0xffffff, 0.48, 0.06, { map: skinMap() });
    this.char = finish(0xffffff, 0.92, 0.04, { map: shieldMap(), emissive: 0xff4a12, emissiveIntensity: 0 });
    const hw = new Hardware();
    const profile: [number, number][] = [];
    for (let i = 0; i <= 44; i++) {
      const y = -1.2 + (3.15 * i) / 44;
      profile.push([Math.max(0.001, wall(y)), y]);
    }
    hw.lathe(this.skin, [0, 0, 0], profile, 96);
    for (const y of [-0.94, 0.02, 0.86]) hw.ring(m.alloy, [0, y, 0], wall(y) + 0.004, 0.009, 96);
    hw.ring(m.steel, [0, 1.3, 0], 1.045, 0.02, 72);
    hw.ring(m.alloy, [0, 1.72, 0], 0.645, 0.026, 48);
    hw.cyl(m.shroud, [0, 1.9, 0], 0.46, 0.12, 36);
    // 沿舱壁布置的窗、舱门和姿控喷口都按当地母线倾角贴合。
    const slope = Math.atan(0.95 / 2.32);
    const place = (o: T.Object3D, a: number, y: number, lift = 0) => {
      const p = radial(a, wall(y) + lift, y);
      o.position.set(...p);
      o.rotation.set(-slope, a, 0, 'YXZ');
      return o;
    };
    for (const a of [-0.52, 0.52, Math.PI - 0.52, Math.PI + 0.52]) {
      place(hw.add(new T.TorusGeometry(0.17, 0.034, 10, 32), m.alloy), a, 0.42, 0.012);
      const glass = place(hw.add(new T.SphereGeometry(0.16, 24, 12), m.glass), a, 0.42, -0.02);
      glass.scale.z = 0.3;
      place(hw.add(new T.TorusGeometry(0.21, 0.012, 6, 32), m.shroud), a, 0.42, 0.006);
    }
    // 侧舱门
    const door = new T.TorusGeometry(0.44, 0.018, 8, 48);
    place(hw.add(door, m.steel), 0, -0.28, 0.01).scale.y = 1.12;
    place(hw.box(m.white, [0, 0, 0], [0.13, 0.05, 0.05], 0, 0.012), 0.16, -0.28, 0.03);
    place(hw.add(new T.TorusGeometry(0.1, 0.02, 8, 24), m.alloy), 0, -0.02, 0.012);
    for (let k = 0; k < 4; k++) {
      const a = (k * TAU) / 4 + Math.PI / 4;
      for (const d of [-0.09, 0.09]) {
        place(hw.box(m.shroud, [0, 0, 0], [0.15, 0.24, 0.05], 0, 0.02), a + d, -0.66, 0.006);
        place(hw.add(new T.CylinderGeometry(0.052, 0.03, 0.08, 14, 1, true).rotateX(Math.PI / 2), m.amber), a + d, -0.66, 0.05);
      }
      // 脐带与伞舱盖缝
      place(hw.box(m.steel, [0, 0, 0], [0.05, 0.42, 0.024]), a + 0.42, 1.04, 0.008);
    }
    // 底部承压框与气囊收纳环
    hw.cyl(m.shroud, [0, -1.21, 0], 1.9, 0.05, 72);
    hw.ring(m.alloy, [0, -1.2, 0], 1.95, 0.045, 96);
    for (let k = 0; k < 12; k++) {
      const p = radial((k * TAU) / 12, 1.24, -1.25);
      hw.box(m.steel, p, [0.09, 0.05, 1.1], (k * TAU) / 12);
    }
    hull.add(hw.build('返回舱'));

    const sh = new Hardware();
    const cap: [number, number][] = [];
    for (let i = 0; i <= 26; i++) {
      const r = (2.03 * i) / 26;
      cap.push([Math.max(0.001, r), 3.97 - Math.sqrt(5.6 ** 2 - r * r)]);
    }
    cap.push([2.06, -1.17], [2.0, -1.1]);
    sh.lathe(this.char, [0, 0, 0], cap, 96);
    sh.ring(m.steel, [0, -1.12, 0], 2.015, 0.02, 96);
    this.shield = sh.build('防热大底');
    const holder = new T.Group();
    holder.rotation.z = -Math.PI / 2;
    holder.add(this.shield);
    this.group.add(holder);

    const bagSkin = finish(0xe8832c, 0.74, 0.02);
    const seam = finish(0xf1e6d2, 0.8, 0.02);
    for (let k = 0; k < 6; k++) {
      const a = ((k + 0.5) * TAU) / 6;
      const g = new T.CapsuleGeometry(0.56, 0.62, 10, 28).rotateZ(Math.PI / 2);
      const bag = new T.Mesh(g, bagSkin);
      bag.castShadow = bag.receiveShadow = true;
      bag.position.set(...radial(a, 1.24, BASE));
      bag.rotation.y = a;
      for (const x of [-0.31, 0, 0.31]) {
        const hoop = new T.Mesh(new T.TorusGeometry(0.565, 0.014, 6, 36).rotateY(Math.PI / 2), seam);
        hoop.position.x = x;
        bag.add(hoop);
      }
      bag.visible = false;
      this.bags.push(bag);
      hull.add(bag);
    }
    this.ropeFrame.position.y = 1.86;
    this.ropeFrame.add(this.drogue.group, this.main.group);
    hull.add(this.ropeFrame);
  }

  update(C: CapsuleSnap | null, t: number, dt: number) {
    if (!C) {
      this.shield.visible = true;
      this.drogue.group.visible = this.main.group.visible = false;
      for (const b of this.bags) b.visible = false;
      this.char.emissiveIntensity = 0;
      return;
    }
    this.shield.visible = C.shield;
    const hot = ease(C.heat, 30, 320);
    // 大底升温快，冷却慢。
    const k = this.char.emissiveIntensity;
    this.char.emissiveIntensity += (1.5 * hot - k) * (1 - Math.exp(-dt * (1.5 * hot > k ? 2.4 : 0.12)));
    // 再入后舱壁留下焦痕
    const scorch = 1 - 0.3 * ease(C.peakHeat, 40, 220);
    this.skin.color.setRGB(scorch, scorch * 0.975, scorch * 0.94);
    const down = C.phase === 'LANDED' || C.phase === 'SPLASHED';
    const fallen = down ? Math.min(1, C.sinceLanding / 13) : 0;
    this.drogue.update(C.main > 0.22 ? 0 : C.drogue, t);
    if (C.main > 0) this.drogue.group.position.y = C.main * 60;
    else this.drogue.group.position.y = 0;
    this.main.update(down ? 1 : C.main, t, fallen, 1.86 + (C.water ? 0.5 : 1.75), 0.7);
    // 触地压缩：气囊底面不低于地面
    const reach = C.bags * Math.min(1.12, Math.max(0.53, C.alt + BASE));
    for (const b of this.bags) {
      b.visible = C.bags > 0.02;
      const squash = Math.max(0.06, reach / 1.12);
      b.position.y = BASE - 0.56 * squash;
      b.scale.set(0.5 + 0.5 * C.bags, squash, (0.5 + 0.5 * C.bags) * (1 + 0.34 * (1 - squash) * C.bags));
    }
  }
}

function serviceMap() {
  return canvasTex(1024, 512, (c, w, h) => {
    const rnd = rand(4409);
    c.fillStyle = '#dfe3e6';
    c.fillRect(0, 0, w, h);
    // 环形热辐射器：细密竖向流道
    for (let i = 0; i < 128; i++) {
      c.fillStyle = `rgba(${150 + 40 * rnd()},${162 + 40 * rnd()},${176 + 40 * rnd()},.55)`;
      c.fillRect((i * w) / 128, h * 0.1, w / 128 - 1.6, h * 0.36);
    }
    c.fillStyle = 'rgba(60,70,84,.7)';
    for (const y of [0.09, 0.275, 0.46, 0.6, 0.9]) c.fillRect(0, y * h, w, 2.4);
    for (let i = 0; i < 16; i++) c.fillRect((i * w) / 16, 0, 1.6, h);
    for (const x of [0.02, 0.52]) {
      c.fillStyle = '#1f2c3f';
      c.font = '700 52px "PingFang SC","Microsoft YaHei",sans-serif';
      c.textBaseline = 'middle';
      c.fillText('中国载人航天', x * w + 26, h * 0.76);
    }
  });
}

export class ServiceModel {
  readonly group = new T.Group();
  readonly jet: Exhaust;
  private hot: T.MeshStandardMaterial;

  constructor(m: Finishes) {
    const hull = new T.Group();
    hull.rotation.z = -Math.PI / 2;
    this.group.add(hull);
    this.hot = finish(0xffffff, 0.46, 0.14, { map: serviceMap(), emissive: 0xff5a1c, emissiveIntensity: 0 });
    const hw = new Hardware();
    hw.lathe(
      this.hot,
      [0, 0, 0],
      [
        [1.86, -1.4],
        [1.9, -1.32],
        [1.9, 2.34],
        [1.95, 2.42],
      ],
      96,
    );
    hw.cyl(m.shroud, [0, 2.4, 0], 1.9, 0.05, 64);
    for (const y of [-1.34, -0.42, 2.36]) hw.ring(m.alloy, [0, y, 0], 1.915, 0.026, 96);
    // 与返回舱的六点连接和脐带
    for (let k = 0; k < 6; k++) hw.cyl(m.steel, radial((k * TAU) / 6, 1.7, 2.52), 0.075, 0.2, 14);
    hw.pipe(m.harness, [radial(0.3, 1.94, 1.8), radial(0.3, 2.05, 2.2), radial(0.3, 2.06, 2.7), radial(0.3, 1.95, 3.0)], 0.07);
    // 尾部隔热屏、贮箱与主机
    hw.lathe(
      m.foil,
      [0, 0, 0],
      [
        [0.62, -1.62],
        [1.35, -1.56],
        [1.86, -1.38],
      ],
      72,
    );
    for (let k = 0; k < 4; k++) hw.add(new T.SphereGeometry(0.4, 28, 18), m.alloy, radial((k * TAU) / 4 + 0.78, 1.16, -1.5));
    hw.cyl(m.steel, [0, -1.66, 0], 0.4, 0.22, 32, 0.52);
    hw.lathe(
      m.shroud,
      [0, 0, 0],
      [
        [0.52, -2.5],
        [0.43, -2.2],
        [0.25, -1.88],
        [0.17, -1.74],
      ],
      56,
    );
    hw.ring(m.alloy, [0, -2.5, 0], 0.525, 0.018, 56);
    // 八台辅助发动机与两副通信天线
    for (let k = 0; k < 4; k++)
      for (const d of [-0.11, 0.11]) {
        const p = radial((k * TAU) / 4 + d, 1.55, -1.62);
        hw.cyl(m.amber, p, 0.09, 0.2, 18, 0.045, true);
      }
    for (const a of [0.78, 0.78 + Math.PI]) {
      const tip = radial(a, 2.35, -0.75);
      hw.rod(m.steel, radial(a, 1.88, -0.95), tip, 0.028);
      const dish = hw.lathe(
        m.dish,
        tip,
        [
          [0.02, 0],
          [0.16, 0.03],
          [0.3, 0.11],
        ],
        36,
      );
      dish.rotation.set(0, a, -0.9, 'YXZ');
    }
    hull.add(hw.build('服务舱'));
    this.jet = new Exhaust(0.5, 9, '#d98f86', '#ffeede', 'methalox', 0.35);
    this.jet.mesh.position.y = -2.46;
    hull.add(this.jet.mesh);
  }

  /** 再入时整体烧红 */
  setHeat(k: number) {
    this.hot.emissiveIntensity = 1.3 * k;
  }
}

export class MengzhouModel extends Craft {
  bus: Vec3;
  readonly capsule: CapsuleModel;
  readonly service: ServiceModel;
  private stack: Vec3;

  constructor(bus: Vec3, wingLen: number, wingW: number) {
    super();
    this.bus = this.stack = bus;
    const m = materials();
    this.capsule = new CapsuleModel(m);
    this.service = new ServiceModel(m);
    this.root.add(this.capsule.group, this.service.group);
    this.addRcs(this.service.group, [3.2, 3.86, 3.86], 1.5, m);
    this.addWings(this.service.group, 1.93, 1.7, wingLen, wingW, m);
    this.addGuides();
    this.join();
  }

  /** 恢复成两舱组合体 */
  join() {
    this.capsule.group.position.x = CAPSULE_X;
    this.service.group.position.set(SERVICE_X, 0, 0);
    this.service.group.quaternion.identity();
    if (this.service.group.parent !== this.root) this.root.add(this.service.group);
    this.service.group.scale.setScalar(1);
    this.service.group.visible = true;
    this.service.setHeat(0);
    this.bus = this.stack;
    this.frameSize = this.frameShift = 0;
    this.capsule.update(null, 0, 0);
  }

  /** 分离后只剩返回舱：取景随伞绳展开拉远 */
  solo(C: CapsuleSnap, dt: number) {
    this.bus = [3.4, 4.1, 4.1];
    const down = C.phase === 'LANDED' || C.phase === 'SPLASHED';
    const k = 1 - Math.exp(-dt * 1.3);
    const chute = down ? 1 - ease(C.sinceLanding, 6, 16) : ease(C.main, 0.02, 0.8);
    const small = ease(C.drogue, 0, 1) * (1 - ease(C.main, 0, 0.3));
    const wide = 13 + 29 * small + 61 * chute;
    const shift = 13 * small + 20 * chute;
    if (!this.frameSize) this.frameSize = 28;
    this.frameSize += (wide - this.frameSize) * k;
    this.frameShift += (shift - this.frameShift) * k;
  }

  setThrust(burning: boolean, torque: Vec3 | null, t: number) {
    this.service.jet.update(burning ? 0.8 : 0, 1, t);
    this.updateRcs(torque, t);
  }
}
