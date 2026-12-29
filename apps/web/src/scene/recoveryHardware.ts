/** 可回收芯一级的活动部件：钛合金栅格舵、碳纤维着陆支腿与内埋冷气姿控喷管。 */
import * as T from 'three';
import { Hardware, TAU, finish, radial, type XYZ } from './hardware';
import { ColdGasJet } from './coldGas';

export function recoveryEngineIndices(engines: number, count: number) {
  const n = Math.max(1, Math.round(engines));
  const k = Math.max(0, Math.min(count, n));
  if (k <= 0) return [];
  const ringMap: Record<number, number> = { 5: 4, 7: 6, 9: 8 };
  const outer = ringMap[n] ?? n;
  const centered = outer < n;
  const center = centered ? n - 1 : 0;
  if (k === 1) return [center];
  if (!centered) {
    const out2 = [];
    for (let i = 0; i < k; i++) out2.push(i);
    return out2;
  }
  const out = [center, 0];
  if (k >= 3) out.push(outer / 2);
  for (let i = 1; i < outer && out.length < k; i++) if (!out.includes(i)) out.push(i);
  return out.slice(0, k);
}

const REC_X = new T.Vector3(1, 0, 0);

const REC_Y = new T.Vector3(0, 1, 0);

const RCS_CLUSTERS = 4;

const RCS_CLUSTER_ANGLES = [Math.PI / 8, 5 * Math.PI / 8, 9 * Math.PI / 8, 13 * Math.PI / 8];

const RCS_PORT_SPREAD = 0.13;

const RCS_CANT_DEG = 26;

function placeStrut(mesh: T.Object3D, a: T.Vector3, b: T.Vector3, radius: number) {
  const d = b.clone().sub(a);
  const len = Math.max(1e-4, d.length());
  mesh.position.copy(a).addScaledVector(d, 0.5);
  mesh.scale.set(radius, len, radius);
  mesh.quaternion.setFromUnitVectors(REC_Y, d.normalize());
}

const BELL_THROAT = 0.3;

const BELL_EXP = 2.1;

function bellRadiusAt(exitR: number, t: number) {
  const rT = exitR * BELL_THROAT;
  return rT + (exitR - rT) * (1 - (1 - t) ** BELL_EXP);
}

function bellProfile(exitR: number, L: number): [number, number][] {
  const pts: [number, number][] = [];
  for (let k = 16; k >= 1; k--) {
    const t = k / 16;
    pts.push([bellRadiusAt(exitR, t), 0.84 * L * (1 - t)]);
  }
  pts.push([exitR * BELL_THROAT, 0.84 * L]);
  pts.push([exitR * 0.4, 0.91 * L]);
  pts.push([exitR * 0.43, 0.975 * L]);
  pts.push([exitR * 0.4, 1.03 * L]);
  return pts;
}

const finishes = () => ({
  alloy: finish(0xb0bcc6, 0.3, 0.76),
  steel: finish(0x63707d, 0.36, 0.69),
  copper: finish(12088376, 0.42, 0.78),
  carbon: finish(922653, 0.63, 0.22),
  graphite: finish(2764598, 0.45, 0.52, { side: T.DoubleSide }),
  // 主体为暗色钛合金，倒角和棱线是切削亮面，紧固件为亮钢，网格在逆光下仍有层次。
  gridBlack: finish(2435891, 0.4, 0.66, { side: T.DoubleSide, envMapIntensity: 1.45 }),
  gridTitan: finish(3818318, 0.3, 0.88, { side: T.DoubleSide, envMapIntensity: 1.75 }),
  gridEdge: finish(10201012, 0.22, 0.96, { side: T.DoubleSide, envMapIntensity: 1.95 }),
  gridDark: finish(1119772, 0.48, 0.58, { side: T.DoubleSide, envMapIntensity: 1.05 }),
  gridBolt: finish(12174543, 0.18, 1, { side: T.DoubleSide, envMapIntensity: 2.05 }),
  legBlack: finish(1382429, 0.46, 0.38, { envMapIntensity: 1.1, side: T.DoubleSide }),
  portHole: finish(197637, 0.94, 0.04),
  portLip: finish(4147798, 0.34, 0.74),
});
type Finishes = ReturnType<typeof finishes>;
type P2 = [number, number];
interface RcsPort {
  exit: T.Vector3;
  dir: T.Vector3;
  cluster: number;
  side: number;
}
interface Leg {
  pivot: T.Group;
  phi: number;
  barrel: T.Mesh;
  rod: T.Mesh;
  strutA: T.Vector3;
  strutD: number;
  strutZB: number;
  hingeZ: number;
  barrelR: number;
  rodR: number;
}

export class RecoveryRig {
  /** 支腿完全展开后，足底低于箭体基准面的距离 m。 */
  legGroundLift = 0;
  private readonly fins: T.Group[] = [];
  private readonly legs: Leg[] = [];
  private readonly ports: RcsPort[];
  private readonly jets: ColdGasJet[] = [];

  /** r、top 为贮箱段与级间段顶部的半径，L 为贮箱顶高度，h2 为级间段高度。 */
  constructor(group: T.Group, hw: Hardware, r: number, top: number, L: number, h2: number) {
    const m = finishes();
    const at = 0.72;
    this.ports = this.embedPorts(hw, m, r + (top - r) * at, L + h2 * at);
    this.addJets(group, r * 2);
    this.build(group, m, r, L);
    this.setDeploy(0, 0);
  }

  private build(group: T.Group, m2: Finishes, r: number, L: number) {
    const cl = T.MathUtils.clamp;
    const q = r / 1.675;
            const bar2d = (hw: Hardware, mat: T.Material, x1: number, y1: number, x2: number, y2: number, thick: number, depth: number, z = 0, bevel = 0) => {
      const dx = x2 - x1, dy = y2 - y1;
      const o = hw.box(mat, [(x1 + x2) / 2, (y1 + y2) / 2, z], [Math.hypot(dx, dy), thick, depth], 0, bevel);
      o.rotation.z = Math.atan2(dy, dx);
      return o;
    };
    const finBolt = (hw: Hardware, x: number, y: number, z: number, rad2: number, len: number, mat: T.Material = m2.gridBolt) => {
      const o = hw.cyl(mat, [x, y, z], rad2, len, 12);
      o.rotation.x = Math.PI / 2;
      return o;
    };
    const offsetConvex = (pts: P2[], dist: number): P2[] => {
      const n = pts.length;
      const lines = pts.map((p, i) => {
        const q2 = pts[(i + 1) % n];
        const ex = q2[0] - p[0], ey = q2[1] - p[1], el = Math.hypot(ex, ey) || 1;
        const nx = -ey / el, ny = ex / el;
        return { px: p[0] + nx * dist, py: p[1] + ny * dist, dx: ex / el, dy: ey / el };
      });
      return pts.map((_, i) => {
        const a = lines[(i - 1 + n) % n], b = lines[i];
        const den = a.dx * b.dy - a.dy * b.dx;
        if (Math.abs(den) < 1e-9) return [b.px, b.py];
        const t = ((b.px - a.px) * b.dy - (b.py - a.py) * b.dx) / den;
        return [a.px + a.dx * t, a.py + a.dy * t];
      });
    };
    const extrudeRing = (outerPts: P2[], innerPts: P2[], thickness: number, bevelT: number, bevelS: number, segments = 2) => {
      const shape = new T.Shape();
      outerPts.forEach(([x, y], i) => i ? shape.lineTo(x, y) : shape.moveTo(x, y));
      shape.closePath();
      const hole = new T.Path();
      innerPts.forEach(([x, y], i) => i ? hole.lineTo(x, y) : hole.moveTo(x, y));
      hole.closePath();
      shape.holes.push(hole);
      const coreDepth = Math.max(2e-4, thickness - 2 * bevelT);
      const geo = new T.ExtrudeGeometry(shape, {
        depth: coreDepth,
        steps: 1,
        curveSegments: 1,
        bevelEnabled: true,
        bevelThickness: bevelT,
        bevelSize: bevelS,
        bevelSegments: segments
      });
      geo.translate(0, 0, -coreDepth / 2);
      geo.computeVertexNormals();
      return geo;
    };
    const finW = 0.76 * r;
    const finH = 0.92 * r;
    const finD = 0.14 * r;
    const frameT = finW * 0.058;
    const ribT = frameT * 0.55;
    const yFin = L - 0.16 * r;
    const hingeOff = 0.11 * r;
    const w = finW / 2;
    for (let k = 0; k < 4; k++) {
      const a = Math.PI / 4 + k * Math.PI / 2;
      const mount = new T.Group();
      mount.position.set(...radial(a, r, yFin));
      mount.rotation.y = a;
      const mh = new Hardware();
      mh.box(m2.gridBlack, [0, -0.02 * q, 0.075 * q], [finW * 0.48, finH * 0.25, 0.15 * q], 0, 0.045 * q);
      mh.box(m2.gridTitan, [0, -0.02 * q, 0.158 * q], [finW * 0.32, finH * 0.19, 0.065 * q], 0, 0.022 * q);
      mh.box(m2.gridBlack, [0, finH * 0.09, 0.09 * q], [finW * 0.34, finH * 0.1, 0.125 * q], 0, 0.03 * q);
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
        mh.cyl(m2.gridDark, [sx * finW * 0.112, -0.02 * q + sy * finH * 0.058, 0.191 * q], finW * 0.026, 0.012 * q, 16).rotation.x = Math.PI / 2;
        finBolt(mh, sx * finW * 0.112, -0.02 * q + sy * finH * 0.058, 0.198 * q, finW * 0.017, 0.018 * q);
      }
      for (const s of [-1, 1]) {
        mh.box(m2.gridBlack, [s * finW * 0.21, 0, hingeOff], [0.07 * q, finH * 0.23, 0.18 * q], 0, 0.02 * q);
        mh.cyl(m2.gridEdge, [s * finW * 0.26, 0, hingeOff], finW * 0.05, 0.024 * q, 20).rotation.z = Math.PI / 2;
        mh.cyl(m2.gridBolt, [s * finW * 0.276, 0, hingeOff], finW * 0.028, 0.014 * q, 6).rotation.z = Math.PI / 2;
        mh.cyl(m2.gridEdge, [s * finW * 0.322, 0, hingeOff], finW * 0.061, 0.026 * q, 20).rotation.z = Math.PI / 2;
        mh.cyl(m2.gridBolt, [s * finW * 0.34, 0, hingeOff], finW * 0.026, 0.014 * q, 6).rotation.z = Math.PI / 2;
      }
      const motor = mh.cyl(m2.gridBlack, [0, -finH * 0.03, 0.135 * q], finW * 0.095, finW * 0.34, 24);
      motor.rotation.z = Math.PI / 2;
      for (const s of [-1, 1]) {
        const band = mh.cyl(m2.gridEdge, [s * finW * 0.108, -finH * 0.03, 0.135 * q], finW * 0.1005, 0.02 * q, 24);
        band.rotation.z = Math.PI / 2;
        const band2 = mh.cyl(m2.gridDark, [s * finW * 0.14, -finH * 0.03, 0.135 * q], finW * 0.0985, 0.012 * q, 24);
        band2.rotation.z = Math.PI / 2;
      }
      const motorCap = mh.cyl(m2.graphite, [-finW * 0.185, -finH * 0.03, 0.135 * q], finW * 0.068, 0.032 * q, 20);
      motorCap.rotation.z = Math.PI / 2;
      mh.cyl(m2.gridBolt, [-finW * 0.204, -finH * 0.03, 0.135 * q], finW * 0.03, 0.014 * q, 6).rotation.z = Math.PI / 2;
      const axle = mh.cyl(m2.gridTitan, [0, 0, hingeOff], finW * 0.044, finW * 0.7, 20);
      axle.rotation.z = Math.PI / 2;
      for (const s of [-1, 1]) {
        mh.cyl(m2.gridEdge, [s * finW * 0.322, 0, hingeOff], finW * 0.061, 0.026 * q, 20).rotation.z = Math.PI / 2;
        mh.cyl(m2.gridBolt, [s * finW * 0.34, 0, hingeOff], finW * 0.026, 0.014 * q, 6).rotation.z = Math.PI / 2;
      }
      const swivelR = finW * 0.074;
      const swivelHub = mh.cyl(m2.gridTitan, [0, 0, hingeOff + 0.01 * q], swivelR, 0.085 * q, 28);
      swivelHub.rotation.x = Math.PI / 2;
      mh.cyl(m2.gridDark, [0, 0, hingeOff + 0.05 * q], swivelR * 1.13, 0.016 * q, 28).rotation.x = Math.PI / 2;
      mh.cyl(m2.gridEdge, [0, 0, hingeOff + 0.06 * q], swivelR * 1.02, 0.01 * q, 28).rotation.x = Math.PI / 2;
      mount.add(mh.build("gridFinMount"));
      const hinge = new T.Group();
      hinge.position.set(0, 0, hingeOff);
      const fh = new Hardware();
      fh.cyl(m2.gridTitan, [0, -0.075 * finH, 0], finW * 0.064, finH * 0.19, 24);
      for (const yy of [-0.158, -0.012]) {
        fh.cyl(m2.gridEdge, [0, yy * finH, 0], finW * 0.07, finH * 0.024, 24);
      }
      fh.box(m2.gridEdge, [finW * 0.066, -0.082 * finH, 0], [finW * 0.02, finH * 0.06, finH * 0.03], 0, 4e-3 * q);
      const outline: P2[] = [
        [-0.32 * w, 0],
        [0.32 * w, 0],
        [0.56 * w, -0.1 * finH],
        [0.82 * w, -0.22 * finH],
        [w, -0.34 * finH],
        [w, -0.86 * finH],
        [0.94 * w, -0.94 * finH],
        [0.84 * w, -finH],
        [-0.84 * w, -finH],
        [-0.94 * w, -0.94 * finH],
        [-w, -0.86 * finH],
        [-w, -0.34 * finH],
        [-0.82 * w, -0.22 * finH],
        [-0.56 * w, -0.1 * finH]
      ];
      const frameBevel = Math.min(0.012 * q, frameT * 0.16);
      const frameOuter = offsetConvex(outline, frameT * 0.5 - frameBevel);
      const frameInner = offsetConvex(outline, -(frameT * 0.5 - frameBevel));
      fh.add(extrudeRing(frameOuter, frameInner, finD, frameBevel, frameBevel, 2), m2.gridTitan);
      const rimT = frameT * 0.21;
      const rimOutTarget = frameT * 0.5 + 6e-4 * q;
      const rimInTarget = rimOutTarget - rimT;
      const rimBevel = Math.min(rimT * 0.28, 6e-3 * q);
      const rimOuter = offsetConvex(outline, rimOutTarget - rimBevel);
      const rimInner = offsetConvex(outline, rimInTarget + rimBevel);
      fh.add(extrudeRing(rimOuter, rimInner, finD * 1.045, rimBevel, rimBevel, 2), m2.gridEdge);
      const gusW = w * 0.115;
      for (const [gx, gy] of [
        [-0.9 * w, -0.43 * finH],
        [0.9 * w, -0.43 * finH],
        [-0.835 * w, -0.905 * finH],
        [0.835 * w, -0.905 * finH]
      ]) {
        fh.box(m2.gridTitan, [gx, gy, 0], [gusW, gusW, finD * 1.075], 0, 0.01 * q);
        for (const zs of [-1, 1]) {
          finBolt(fh, gx, gy, zs * finD * 0.538, gusW * 0.37, finD * 0.022, m2.gridDark);
          finBolt(fh, gx, gy, zs * finD * 0.556, gusW * 0.225, finD * 0.03, m2.gridBolt);
        }
      }
      const clipLine = (px: number, py: number, dx: number, dy: number) => {
        let lo = -1e9, hi = 1e9;
        for (let i = 0; i < outline.length; i++) {
          const a0 = outline[i], b0 = outline[(i + 1) % outline.length];
          const ex = b0[0] - a0[0], ey = b0[1] - a0[1];
          const nx = ey, ny = -ex;
          const num2 = (a0[0] - px) * nx + (a0[1] - py) * ny;
          const den = dx * nx + dy * ny;
          if (Math.abs(den) < 1e-9) {
            if (num2 > 0) return null;
            continue;
          }
          const t = num2 / den;
          if (den > 0) lo = Math.max(lo, t);
          else hi = Math.min(hi, t);
          if (lo > hi) return null;
        }
        return lo > -1e8 && hi < 1e8 ? [lo, hi] : null;
      };
      const sparX = 0.54 * w;
      for (const s of [-1, 1]) {
        const seg2 = clipLine(s * sparX, -finH * 0.5, 0, 1);
        if (!seg2) continue;
        const y0 = -finH * 0.5 + seg2[0], y1 = -finH * 0.5 + seg2[1];
        bar2d(fh, m2.gridTitan, s * sparX, y0, s * sparX, y1, frameT * 0.78, finD * 0.93, 0, 0.01 * q);
        for (const zs of [-1, 1]) {
          bar2d(fh, m2.gridEdge, s * sparX, y0, s * sparX, y1, frameT * 0.25, finD * 0.055, zs * finD * 0.468, 4e-3 * q);
          for (const t of [0.14, 0.38, 0.62, 0.86]) {
            finBolt(fh, s * sparX, y0 + (y1 - y0) * t, zs * finD * 0.458, frameT * 0.135, finD * 0.048);
          }
        }
      }
      const addDiamond = (sign: number) => {
        const vals = outline.map(([x, y]) => y - sign * x);
        const minC = Math.min(...vals), maxC = Math.max(...vals);
        const cnt = Math.max(4, Math.round((maxC - minC) / (finW * 0.17)));
        const step = (maxC - minC) / cnt;
        for (let i = 0; i < cnt; i++) {
          const c = minC + step * (i + 0.5);
          const seg2 = clipLine(0, c, 1, sign);
          if (!seg2) continue;
          const ax = seg2[0], ay = c + sign * seg2[0];
          const bx = seg2[1], by = c + sign * seg2[1];
          if (Math.hypot(bx - ax, by - ay) < frameT * 1.5) continue;
          bar2d(fh, m2.gridTitan, ax, ay, bx, by, ribT, finD * 0.82, 0, 5e-3 * q);
          for (const zs of [-1, 1]) {
            bar2d(fh, m2.gridEdge, ax, ay, bx, by, ribT * 0.3, finD * 0.052, zs * finD * 0.412, 2e-3 * q);
          }
        }
      };
      addDiamond(1);
      addDiamond(-1);
      const rootHalf = 0.2 * w;
      const rootT = frameT * 0.72;
      for (const s of [-1, 1]) {
        fh.box(m2.gridTitan, [s * rootHalf, -0.155 * finH, 0], [rootT, 0.3 * finH, finD * 1.12], 0, 0.014 * q);
        fh.box(m2.gridEdge, [s * (rootHalf + rootT * 0.43), -0.155 * finH, 0], [rootT * 0.2, 0.296 * finH, finD * 1.155], 0, 4e-3 * q);
        for (const zs of [-1, 1]) {
          for (const yy of [-0.078, -0.232]) {
            finBolt(fh, s * rootHalf, yy * finH, zs * finD * 0.555, rootT * 0.2, finD * 0.046);
          }
        }
      }
      for (const yy of [-0.012, -0.155, -0.298]) {
        fh.box(m2.gridTitan, [0, yy * finH, 0], [2 * rootHalf + rootT, rootT * 0.92, finD * 1.12], 0, 0.012 * q);
      }
      for (const zs of [-1, 1]) finBolt(fh, 0, -0.155 * finH, zs * finD * 0.558, rootT * 0.25, finD * 0.05);
      for (const s of [-1, 1]) {
        bar2d(fh, m2.gridTitan, s * rootHalf, -0.205 * finH, s * 0.56 * w, -0.105 * finH, frameT * 0.78, finD * 1.04, 0, 8e-3 * q);
        bar2d(fh, m2.gridTitan, s * rootHalf, -0.285 * finH, s * 0.44 * w, -0.185 * finH, frameT * 0.66, finD * 1, 0, 8e-3 * q);
        for (const [px, py] of [[s * rootHalf, -0.205 * finH], [s * 0.56 * w, -0.105 * finH], [s * rootHalf, -0.285 * finH], [s * 0.44 * w, -0.185 * finH]]) {
          for (const zs of [-1, 1]) finBolt(fh, px, py, zs * finD * 0.535, rootT * 0.17, finD * 0.036);
        }
      }
      const ear = fh.cyl(m2.gridTitan, [0, 0, 0], finW * 0.092, finW * 0.35, 24);
      ear.rotation.z = Math.PI / 2;
      for (const s of [-1, 1]) {
        fh.cyl(m2.gridEdge, [s * finW * 0.148, 0, 0], finW * 0.102, finW * 0.045, 24).rotation.z = Math.PI / 2;
        fh.cyl(m2.gridDark, [s * finW * 0.115, 0, 0], finW * 0.098, finW * 0.014, 24).rotation.z = Math.PI / 2;
      }
      hinge.add(fh.build("gridFin"));
      mount.add(hinge);
      group.add(mount);
      this.fins.push(hinge);
    }
    const legLen = 5.6 * q;
    const yHinge = (r * 2 >= 8 ? 1.6 : 2.1) * q;
    const legW = r * 1.42;
    const legD = legW * 0.195;
    const sharedEps = 0.06;
    const pivotR = r + 0.085 * q;
    const legDelta = Math.PI / 4 - sharedEps;
    const Rm = pivotR * Math.cos(legDelta);
    const hingeZ = Rm - r;
    const forkX = pivotR * Math.sin(legDelta);
    const sharedHalf = pivotR * Math.sin(sharedEps);
    const sharedPivotZ = pivotR * Math.cos(sharedEps) - r;
    const panelBackZ = 0.075 * q - hingeZ;
    const forkH = legLen * 0.115;
    const bladeY0 = forkH * 0.82;
    const bladeY1 = legLen;
    const bladeL = Math.max(0.5 * q, bladeY1 - bladeY0);
    const armW0 = legW * 0.13;
    const armThick = legD * 0.62;
    const smoothStep = (a: number, b: number, x: number) => {
      const t = cl((x - a) / (b - a), 0, 1);
      return t * t * (3 - 2 * t);
    };
    const widthFactor = (y: number) => {
      const t = cl((y - bladeY0) / bladeL, 0, 1);
      if (t < 0.12) return 0.9 + 0.1 * smoothStep(0, 0.12, t);
      if (t < 0.68) {
        const u2 = (t - 0.12) / 0.56;
        return 1 - 0.6 * u2 ** 0.92;
      }
      if (t < 0.86) {
        const u2 = (t - 0.68) / 0.18;
        return 0.4 - 0.08 * smoothStep(0, 1, u2);
      }
      const u = (t - 0.86) / 0.14;
      return 0.32 * (0.56 + 0.44 * Math.sqrt(Math.max(0, 1 - u * u)));
    };
    const depthFactor = (y: number) => {
      const t = cl((y - bladeY0) / bladeL, 0, 1);
      const base = 0.5 + 0.5 * (1 - t) ** 0.72;
      if (t < 0.86) return base;
      const u = (t - 0.86) / 0.14;
      return base * (0.68 + 0.32 * Math.sqrt(Math.max(0, 1 - u * u)));
    };
    const bladeHalfW = (y: number) => 0.5 * legW * widthFactor(y);
    const bladeDepthAt = (y: number) => legD * depthFactor(y);
    const bladeCenterZ = (y: number) => panelBackZ + bladeDepthAt(y) * 0.5;
    const footZ = bladeCenterZ(bladeY1);
    const legGroundLift = 0.55 * q;
    const footRestY = 0.085 * q - legGroundLift;
    this.legGroundLift = legGroundLift;
    const phi = Math.acos(cl((footRestY - yHinge) / Math.hypot(legLen, footZ), -0.92, -0.05)) - Math.atan2(footZ, legLen);
    const strutD = legLen * 0.86;
    const strutZB = panelBackZ + bladeDepthAt(strutD) + 0.028 * q;
    const barrelR = r * 0.085;
    const rodR = barrelR * 0.62;
    const yActMount = legLen * 0.68;
    const BLADE_SECTION = [
      [-1, 0],
      [1, 0],
      [1, 0.34],
      [0.82, 0.74],
      [0.36, 0.98],
      [0, 1.08],
      [-0.36, 0.98],
      [-0.82, 0.74],
      [-1, 0.34]
    ];
    const addBladeLoft = (hw: Hardware, yA: number, yB: number, grow = 0, stations = 28, mat = m2.legBlack) => {
      const ringN = BLADE_SECTION.length;
      const pos: number[] = [], uv: number[] = [], idx: number[] = [];
      for (let i = 0; i <= stations; i++) {
        const y = yA + (yB - yA) * (i / stations);
        const hwid = bladeHalfW(y) + grow;
        const dep = bladeDepthAt(y) + grow * 1.6;
        for (let j = 0; j < ringN; j++) {
          const [ux, uz] = BLADE_SECTION[j];
          pos.push(ux * hwid, y, panelBackZ - grow + uz * dep);
          uv.push(j / (ringN - 1), i / stations);
        }
      }
      for (let i = 0; i < stations; i++) {
        for (let j = 0; j < ringN; j++) {
          const j2 = (j + 1) % ringN;
          const a = i * ringN + j, b = i * ringN + j2, c = (i + 1) * ringN + j2, d = (i + 1) * ringN + j;
          idx.push(a, b, c, a, c, d);
        }
      }
      const cap = (ring: number, top: boolean) => {
        const base = ring * ringN;
        for (let j = 1; j < ringN - 1; j++) {
          if (top) idx.push(base, base + j, base + j + 1);
          else idx.push(base, base + j + 1, base + j);
        }
      };
      cap(0, false);
      cap(stations, true);
      const geo = new T.BufferGeometry();
      geo.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
      geo.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      hw.add(geo, mat);
    };
    const armTopY = bladeY0 + forkH * 0.72;
    const addForkArm = (hw: Hardware, s: number) => {
      const yBot = -0.02 * q;
      const yTop = armTopY;
      const topDepth = bladeDepthAt(yTop);
      const botIn = s * (forkX - armW0 * 0.46);
      const botOut = s * (forkX + armW0 * 0.46);
      const topIn = s * legW * 0.09;
      const topOut = s * legW * 0.47;
      const zB0 = -armThick * 0.45;
      const zB1 = armThick * 0.55;
      const zT0 = panelBackZ - 0.01 * q;
      const zT1 = panelBackZ + topDepth * 0.74;
      const pts = [
        [botIn, yBot, zB0],
        [botOut, yBot, zB0],
        [botOut, yBot, zB1],
        [botIn, yBot, zB1],
        [topIn, yTop, zT0],
        [topOut, yTop, zT0],
        [topOut, yTop, zT1],
        [topIn, yTop, zT1]
      ];
      let cx = 0, cy = 0, cz = 0;
      for (const p of pts) {
        cx += p[0] / 8;
        cy += p[1] / 8;
        cz += p[2] / 8;
      }
      const faces = [
        [0, 1, 2, 3],
        [4, 5, 6, 7],
        [0, 1, 5, 4],
        [1, 2, 6, 5],
        [2, 3, 7, 6],
        [3, 0, 4, 7]
      ];
      const pos: number[] = [], uv: number[] = [], idx: number[] = [];
      let n = 0;
      for (const [i0, i1, i2, i3] of faces) {
        const a = pts[i0], b = pts[i1], c = pts[i2], d = pts[i3];
        const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
        const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const fx = (a[0] + b[0] + c[0] + d[0]) / 4 - cx;
        const fy = (a[1] + b[1] + c[1] + d[1]) / 4 - cy;
        const fz = (a[2] + b[2] + c[2] + d[2]) / 4 - cz;
        const quad = nx * fx + ny * fy + nz * fz < 0 ? [a, d, c, b] : [a, b, c, d];
        for (const p of quad) pos.push(p[0], p[1], p[2]);
        uv.push(0, 0, 1, 0, 1, 1, 0, 1);
        idx.push(n, n + 1, n + 2, n, n + 2, n + 3);
        n += 4;
      }
      const geo = new T.BufferGeometry();
      geo.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
      geo.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      hw.add(geo, m2.carbon);
    };
    const earR = legW * 0.05;
    const earT = legW * 0.025;
    const earOff = armThick * 0.51 + earT * 0.5 + 4e-3 * q;
    const mountBaseW = 2 * sharedHalf + 2 * earR + 0.024 * legW;
    const mountBaseD = Math.max(0.065 * q, sharedPivotZ * 0.95 + 0.04 * q);
    const mountBaseH = legW * 0.1;
    for (let j = 0; j < 4; j++) {
      const beta = j * Math.PI / 2;
      const sg = new T.Group();
      sg.position.set(...radial(beta, r, yHinge));
      sg.rotation.y = beta;
      const sh = new Hardware();
      sh.box(m2.carbon, [0, -0.045 * q, sharedPivotZ * 0.55], [mountBaseW, mountBaseH, mountBaseD], 0, 0.018 * q);
      sh.box(m2.graphite, [0, -0.095 * q, sharedPivotZ * 0.34], [mountBaseW * 0.84, legW * 0.05, Math.max(0.04 * q, mountBaseD * 0.35)], 0, 0.01 * q);
      sg.add(sh.build("landingLegSharedMount"));
      for (const s of [-1, 1]) {
        const pg = new T.Group();
        pg.position.set(s * sharedHalf, 0, sharedPivotZ);
        pg.rotation.y = s * Math.PI / 4;
        const ph = new Hardware();
        for (const e of [-1, 1]) {
          const ear = ph.cyl(m2.graphite, [e * earOff, 0, 0], earR, earT, 20);
          ear.rotation.z = Math.PI / 2;
        }
        const pin = ph.cyl(m2.legBlack, [0, 0, 0], legW * 0.022, 2 * (earOff + earT * 0.55) + 0.02 * q, 16);
        pin.rotation.z = Math.PI / 2;
        pg.add(ph.build("landingLegSharedHinge"));
        sg.add(pg);
      }
      group.add(sg);
    }
    for (let k = 0; k < 4; k++) {
      const a = Math.PI / 4 + k * Math.PI / 2;
      const frame = new T.Group();
      frame.position.set(...radial(a, r, yHinge));
      frame.rotation.y = a;
      const ah = new Hardware();
      ah.box(m2.carbon, [0, yActMount, 0.07 * q], [legW * 0.32, 0.42 * q, 0.15 * q], 0, 0.04 * q);
      ah.add(new T.SphereGeometry(barrelR * 1.15, 16, 12), m2.graphite, [0, yActMount, 0.118 * q]);
      frame.add(ah.build("landingLegActMount"));
      const swing = new T.Group();
      swing.position.set(0, 0, hingeZ);
      const lh = new Hardware();
      for (const s of [-1, 1]) {
        addForkArm(lh, s);
        const boss = lh.cyl(m2.graphite, [s * forkX, 0, 0], legW * 0.072, armThick * 0.94, 22);
        boss.rotation.z = Math.PI / 2;
        const hub = lh.cyl(m2.legBlack, [s * forkX, 0, 0], legW * 0.042, armThick * 1, 20);
        hub.rotation.z = Math.PI / 2;
      }
      addBladeLoft(lh, bladeY0, bladeY1, 0, 40);
      addBladeLoft(lh, bladeY0, bladeY0 + 0.11 * q, 0.01 * q, 3, m2.graphite);
      addBladeLoft(lh, bladeY0 + bladeL * 0.51, bladeY0 + bladeL * 0.51 + 0.065 * q, 9e-3 * q, 3, m2.graphite);
      const racePts = [0.12, 0.32, 0.54, 0.76, 0.9].map((t): XYZ => {
        const y = bladeY0 + bladeL * t;
        return [0, y, panelBackZ + bladeDepthAt(y) * 1.08];
      });
      lh.pipe(m2.graphite, racePts, Math.max(0.012 * q, legW * 0.015), 8);
      lh.box(m2.graphite, [0, strutD, strutZB - 0.026 * q], [legW * 0.15, 0.17 * q, 0.088 * q], 0, 0.028 * q);
      swing.add(lh.build("landingLeg"));
      const unit = new T.CylinderGeometry(1, 1, 1, 16);
      const barrel = new T.Mesh(unit, m2.legBlack);
      const rod = new T.Mesh(unit, m2.graphite);
      barrel.castShadow = rod.castShadow = true;
      barrel.receiveShadow = rod.receiveShadow = true;
      frame.add(swing, barrel, rod);
      group.add(frame);
      this.legs.push({
        pivot: swing,
        phi,
        barrel,
        rod,
        strutA: new T.Vector3(0, yActMount, 0.118 * q),
        strutD,
        strutZB,
        hingeZ,
        barrelR,
        rodR
      });
    }
  }

  setDeploy(grid: number, legs: number, gridDefl?: number[]) {
    const g = T.MathUtils.clamp(grid, 0, 1);
    const l = T.MathUtils.clamp(legs, 0, 1);
    for (let k = 0; k < this.fins.length; k++) {
      const d = gridDefl && gridDefl.length > k ? T.MathUtils.clamp(Number(gridDefl[k]) || 0, -0.35, 0.35) : 0;
      this.fins[k].rotation.x = -g * (Math.PI / 2);
      this.fins[k].rotation.y = g * d;
    }
    for (const leg of this.legs) {
      const phi = l * leg.phi;
      leg.pivot.rotation.x = phi;
      const bLocal = new T.Vector3(0, leg.strutD, leg.strutZB).applyAxisAngle(REC_X, phi);
      bLocal.z += leg.hingeZ;
      const dir = bLocal.clone().sub(leg.strutA);
      const span = dir.length();
      if (span < 1e-4) continue;
      dir.multiplyScalar(1 / span);
      const bEnd = leg.strutA.clone().addScaledVector(dir, span * 0.64);
      placeStrut(leg.barrel, leg.strutA, bEnd, leg.barrelR);
      const rEnd = bLocal.clone().addScaledVector(dir, -span * 0.72);
      placeStrut(leg.rod, bLocal, rEnd, leg.rodR);
    }
  }

  private embedPorts(hw: Hardware, m2: Finishes, rWall: number, yPort: number, normalTilt = 0): RcsPort[] {
    const cl = T.MathUtils.clamp;
    const portR = cl(rWall * 0.074, 0.088, 0.118);
    const exitR = cl(portR * 0.56, 0.044, 0.06);
    const nozLen = exitR * 4;
    const beta = RCS_CANT_DEG * Math.PI / 180;
    const cb = Math.cos(beta), sb = Math.sin(beta);
    const minSpread = normalTilt > 1e-6 ? Math.asin(Math.min(0.9, portR * 1.18 * 1.24 / Math.max(0.05, rWall))) : 0;
    const spread = Math.min(0.22, Math.max(RCS_PORT_SPREAD, minSpread));
    const defs: RcsPort[] = [];
    const Z = new T.Vector3(0, 0, 1);
    const Y = new T.Vector3(0, 1, 0);
    for (let k = 0; k < RCS_CLUSTERS; k++) {
      const tc = RCS_CLUSTER_ANGLES[k];
      for (const side of [1, -1]) {
        const theta = tc + side * spread;
        const er = new T.Vector3(Math.sin(theta), 0, Math.cos(theta));
        const et = new T.Vector3(Math.cos(theta), 0, -Math.sin(theta));
        const n = er.clone().addScaledVector(Y, normalTilt).normalize();
        const dir = n.clone().multiplyScalar(cb).addScaledVector(et, side * sb).normalize();
        const pSurf = er.clone().multiplyScalar(rWall);
        pSurf.y = yPort;
        const pWall = pSurf.clone().addScaledVector(n, 2e-3);
        const hole = hw.add(new T.CircleGeometry(portR, 32), m2.portHole, [pWall.x, pWall.y, pWall.z]);
        hole.quaternion.setFromUnitVectors(Z, n);
        const lipPos: XYZ = [pWall.x + n.x * 6e-3, pWall.y + n.y * 6e-3, pWall.z + n.z * 6e-3];
        const lip = hw.add(new T.TorusGeometry(portR * 1.02, Math.max(0.015, portR * 0.16), 10, 36), m2.alloy, lipPos);
        lip.quaternion.setFromUnitVectors(Z, n);
        const innerLipPos: XYZ = [pWall.x + n.x * 8e-3, pWall.y + n.y * 8e-3, pWall.z + n.z * 8e-3];
        const innerLip = hw.add(new T.TorusGeometry(portR * 0.8, Math.max(6e-3, portR * 0.062), 8, 30), m2.steel, innerLipPos);
        innerLip.quaternion.setFromUnitVectors(Z, n);
        const pExit = pSurf.clone().addScaledVector(n, -0.052);
        const prof = bellProfile(exitR, nozLen);
        const qNoz = new T.Quaternion().setFromUnitVectors(Y, dir.clone().negate());
        const bell = hw.lathe(m2.portLip, [pExit.x, pExit.y, pExit.z], prof, 20);
        bell.quaternion.copy(qNoz);
        const linerProf = prof.map(([a, b]): [number, number] => [Math.max(1e-3, a * 0.9), 0.011 * nozLen + b * 0.988]);
        const liner = hw.lathe(m2.portHole, [pExit.x, pExit.y, pExit.z], linerProf, 18);
        liner.quaternion.copy(qNoz);
        const pBody = pExit.clone().addScaledVector(dir, -nozLen * 1.12);
        hw.add(new T.SphereGeometry(exitR * 1.2, 12, 10), m2.graphite, [pBody.x, pBody.y, pBody.z]);
        const pAnchor = pSurf.clone().addScaledVector(n, -0.075);
        pAnchor.y -= nozLen * 1.25;
        hw.rod(m2.steel, [pBody.x, pBody.y, pBody.z], [pAnchor.x, pAnchor.y, pAnchor.z], exitR * 0.27, 8);
        const pFeed = pSurf.clone().addScaledVector(n, -0.09);
        pFeed.y -= nozLen * 0.48;
        hw.rod(m2.copper, [pBody.x, pBody.y, pBody.z], [pFeed.x, pFeed.y, pFeed.z], Math.max(0.012, exitR * 0.28), 7);
        const pStart = pWall.clone().addScaledVector(n, 6e-3).addScaledVector(dir, 0.014);
        defs.push({ exit: pStart, dir, cluster: k, side });
      }
    }
    return defs;
  }

  private addJets(group: T.Group, D: number) {
    const length = T.MathUtils.clamp(D * 0.95, 2.6, 3.8);
    const exitR = T.MathUtils.clamp(D * 0.019, 0.05, 0.068);
    this.ports.forEach((d, i) => {
      const holder = new T.Group();
      holder.position.copy(d.exit);
      holder.quaternion.setFromUnitVectors(new T.Vector3(0, -1, 0), d.dir);
      const jet = new ColdGasJet(exitR, length, i * 0.371 + 0.23);
      holder.add(jet.group);
      group.add(holder);
      this.jets.push(jet);
    });
  }

  updateRcs(on: boolean, torque: number[], t: number, dtReal: number) {
    const defs = this.ports;
    const raw = new Array(defs.length).fill(0);
    const mag = on ? Math.min(1.6, Math.hypot(torque[0], torque[1], torque[2])) : 0;
    if (mag > 1e-4) {
      const tx = -torque[1];
      const ty = torque[0];
      const tz = torque[2];
      const pairW = new Array(RCS_CLUSTERS).fill(0);
      for (let k = 0; k < RCS_CLUSTERS; k++) {
        const theta = RCS_CLUSTER_ANGLES[k];
        pairW[k] = Math.max(0, -tx * Math.cos(theta) + tz * Math.sin(theta));
      }
      const rollP = Math.max(0, ty);
      const rollN = Math.max(0, -ty);
      let maxW = 0;
      for (let i = 0; i < defs.length; i++) {
        const d = defs[i];
        const w = pairW[d.cluster] + (d.side > 0 ? rollN : rollP);
        raw[i] = w;
        if (w > maxW) maxW = w;
      }
      const scale = maxW > 1 ? 1 / maxW : 1;
      for (let i = 0; i < raw.length; i++) raw[i] = T.MathUtils.clamp(raw[i] * scale, 0, 1);
    }
    for (let i = 0; i < this.jets.length; i++) {
      this.jets[i].setLevel(raw[i], t, dtReal);
    }
  }
}
