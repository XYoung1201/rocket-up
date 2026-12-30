/** 降落伞：带幅条与加强带的伞衣、伞绳和吊带。充气时先成灯泡形，随后张满；落地后侧倒塌落。 */
import * as T from 'three';
import { TAU, finish } from './hardware';
import { canvasTex, rand } from './util';
import { ease } from './kinematics';

const GORES = 32;
const RINGS = 18;

function clothMap(colors: [string, string], bands: number) {
  return canvasTex(1024, 512, (c, w, h) => {
    const rnd = rand(511);
    for (let g = 0; g < GORES; g++) {
      const x = (g * w) / GORES;
      for (let b = 0; b < bands; b++) {
        // 顶部为整圈白色，向下橙白相间，幅条错开。
        const orange = b > 0 && (b === bands - 1 || (g + (b >> 1)) % 4 < 2);
        c.fillStyle = colors[orange ? 0 : 1];
        c.fillRect(x, (b * h) / bands, w / GORES + 1, h / bands + 1);
      }
      c.fillStyle = `rgba(70,40,20,${0.05 + 0.05 * rnd()})`;
      c.fillRect(x, 0, w / GORES, h);
      c.fillStyle = 'rgba(40,30,30,.42)';
      c.fillRect(x - 1.2, 0, 2.4, h);
    }
    for (let b = 1; b < bands; b++) {
      c.fillStyle = 'rgba(20,18,22,.34)';
      c.fillRect(0, (b * h) / bands - 1.5, w, 3);
      c.fillStyle = 'rgba(255,250,240,.3)';
      c.fillRect(0, (b * h) / bands + 1.5, w, 2);
    }
    // 顶孔附近的加强带
    c.fillStyle = 'rgba(90,96,108,.75)';
    c.fillRect(0, 0, w, h * 0.035);
  });
}

/** 单位半径伞衣，原点在伞底平面中心，+Y 指向伞顶。幅条之间外鼓，伞底边缘呈扇贝形。 */
function canopyGeometry() {
  const seg = GORES * 4;
  const pos: number[] = [],
    uv: number[] = [],
    idx: number[] = [];
  for (let i = 0; i <= RINGS; i++) {
    const u = i / RINGS;
    const phi = 0.07 + u * (Math.PI * 0.545 - 0.07);
    for (let j = 0; j <= seg; j++) {
      const a = (j / seg) * TAU;
      const lobe = Math.abs(Math.sin((a * GORES) / 2));
      const puff = 1 + 0.034 * lobe * Math.sin(phi) - 0.012;
      const r = Math.sin(phi) * puff;
      const hem = u > 0.92 ? 0.03 * lobe * ((u - 0.92) / 0.08) : 0;
      pos.push(Math.cos(a) * r, 0.78 * Math.cos(phi) * puff + 0.11 + hem, Math.sin(a) * r);
      uv.push(j / seg, 1 - u);
    }
  }
  for (let i = 0; i < RINGS; i++)
    for (let j = 0; j < seg; j++) {
      const a = i * (seg + 1) + j,
        b = a + seg + 1;
      idx.push(a, a + 1, b, a + 1, b + 1, b);
    }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

interface Canopy {
  cloth: T.Mesh;
  lines: T.LineSegments<T.BufferGeometry, T.LineBasicMaterial>;
  azimuth: number;
}

export class Parachute {
  /** 局部 +Y 为伞绳拉力方向，原点在舱顶吊点 */
  readonly group = new T.Group();
  private canopies: Canopy[] = [];
  private riser: T.Mesh;

  constructor(
    count: number,
    readonly radius: number,
    readonly rope: number,
    readonly strap: number,
    private tilt: number,
    colors: [string, string] = ['#e2571d', '#efece4'],
    bands = 9,
  ) {
    const cloth = new T.MeshStandardMaterial({ map: clothMap(colors, bands), roughness: 0.86, metalness: 0, side: T.DoubleSide, emissive: 0xffffff, emissiveIntensity: 0.1 });
    cloth.emissiveMap = cloth.map;
    const geo = canopyGeometry();
    for (let k = 0; k < count; k++) {
      const mesh = new T.Mesh(geo, cloth);
      mesh.castShadow = true;
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.BufferAttribute(new Float32Array(GORES * 6), 3).setUsage(T.DynamicDrawUsage));
      const lines = new T.LineSegments(g, new T.LineBasicMaterial({ color: 0xd8d4c8, transparent: true, opacity: 0.62 }));
      lines.frustumCulled = false;
      this.canopies.push({ cloth: mesh, lines, azimuth: (k / count) * TAU + 0.5 });
      this.group.add(mesh, lines);
    }
    this.riser = new T.Mesh(new T.CylinderGeometry(0.035, 0.05, 1, 8).translate(0, 0.5, 0), finish(0xc9c3b2, 0.8, 0.05));
    this.group.add(this.riser);
    this.group.visible = false;
  }

  /** open 为充气比例；fallen 为着陆后塌落进度；drop 为吊点离地高度；lean 为倒向（局部 XZ 平面方位角）。 */
  update(open: number, t: number, fallen = 0, drop = 0, lean = 0) {
    this.group.visible = open > 0.004;
    if (!this.group.visible) return;
    const strap = this.strap * ease(open, 0, 0.12) * (1 - ease(fallen, 0.06, 0.7));
    const top = new T.Vector3(0, strap, 0);
    this.riser.scale.y = Math.max(0.01, strap);
    this.riser.visible = strap > 0.05;
    const rope = this.rope * ease(open, 0, 0.16);
    // 收口充气：半径先到约三成停顿，再整体张满。
    const fill = 0.07 + 0.25 * ease(open, 0.04, 0.3) + 0.68 * ease(open, 0.45, 1);
    const side = new T.Vector3(),
      dir = new T.Vector3(),
      up = new T.Vector3(0, 1, 0),
      v = new T.Vector3(),
      down = new T.Vector3(Math.cos(lean), 0, Math.sin(lean));
    this.canopies.forEach(({ cloth, lines, azimuth }, k) => {
      const breathe = Math.sin(t * 1.7 + k * 2.1) * 0.035 * open + Math.sin(t * 4.1 + k) * 0.012;
      const spread = this.tilt * ease(open, 0.1, 0.9) * (1 + breathe);
      const az = azimuth + 0.05 * Math.sin(t * 0.37 + k);
      side.set(Math.cos(az), 0, Math.sin(az));
      dir.copy(up).multiplyScalar(Math.cos(spread)).addScaledVector(side, Math.sin(spread));
      const r = this.radius * fill * (1 + breathe * 0.6) * (1 - 0.2 * fallen);
      const h = this.radius * (0.92 + 0.5 * (1 - fill)) * ease(open, 0.02, 0.2);
      if (fallen > 0) {
        // 失去拉力后伞衣侧倒，最终摊在下风方向的地面上。
        const f = ease(fallen, 0.04 * k, 0.86 + 0.05 * k);
        dir.lerp(v.copy(down).addScaledVector(side, 0.34), f).normalize();
      }
      const sag = ease(fallen, 0.3, 1);
      const at = top.clone().addScaledVector(dir, rope);
      if (fallen > 0) at.y = Math.max(-drop + 0.15, T.MathUtils.lerp(at.y, -drop + 0.15, ease(fallen, 0.25, 0.95)));
      cloth.position.copy(at);
      cloth.quaternion.setFromUnitVectors(up, v.copy(dir).lerp(up, sag).normalize());
      cloth.scale.set(r * (1 + 0.12 * sag), h * (1 - 0.93 * sag), r * (1 - 0.16 * sag));
      const p = lines.geometry.attributes.position as T.BufferAttribute;
      for (let i = 0; i < GORES; i++) {
        const a = (i / GORES) * TAU;
        v.set(Math.cos(a) * 0.985, -0.02, Math.sin(a) * 0.985).multiply(cloth.scale).applyQuaternion(cloth.quaternion).add(at);
        p.setXYZ(i * 2, top.x, top.y, top.z);
        p.setXYZ(i * 2 + 1, v.x, v.y, v.z);
      }
      p.needsUpdate = true;
      lines.material.opacity = 0.62 * (1 - 0.45 * sag);
    });
  }
}
