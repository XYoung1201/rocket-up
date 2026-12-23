/**
 * 太阳系机位：日心黄道坐标下的太阳与八大行星（JPL 近似星历），
 * 显示当前任务时刻的行星位置、轨道，以及逃逸任务的日心转移轨迹与目标行星交会预测。
 * 比例：1 AU = 100 场景单位；行星尺寸按对数放大，仅作示意。
 */
import * as T from 'three';
import type { Telemetry, Vec3, PlanetId } from '@rocket-up/core';
import { PLANETS, PLANET_ORDER, planetHelio, planetOrbit, jdFromUnixMs, AU, MU_SUN, MU_EARTH } from '@rocket-up/core';

const S = 100 / AU; // m → 场景单位
const EPS = (23.43929111 * Math.PI) / 180;
/** 赤道 ECI → 黄道 */
const eqToEcl = (v: Vec3): Vec3 => [v[0], v[1] * Math.cos(EPS) + v[2] * Math.sin(EPS), -v[1] * Math.sin(EPS) + v[2] * Math.cos(EPS)];
/** 黄道（m）→ 场景：黄道面为水平面 */
const toScene = (p: Vec3, out = new T.Vector3()) => out.set(p[0] * S, p[2] * S, -p[1] * S);

const TEX: Partial<Record<PlanetId, string>> = {
  mercury: 'planet_mercury.webp',
  venus: 'planet_venus.webp',
  mars: 'planet_mars.webp',
  jupiter: 'planet_jupiter.webp',
  saturn: 'planet_saturn.webp',
  uranus: 'planet_uranus.webp',
  neptune: 'planet_neptune.webp',
};

export interface SolarLabel {
  key: string;
  text: string;
  pos: T.Vector3;
  cls: string;
}

function dispRadius(km: number) {
  return 0.55 + 0.75 * Math.log10(km / 2000);
}

function ring(n = 256) {
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.BufferAttribute(new Float32Array(n * 3), 3));
  return g;
}

export class SolarView {
  scene = new T.Scene();
  camera = new T.PerspectiveCamera(40, 1, 0.05, 2e5);
  private bodies = new Map<PlanetId, T.Mesh>();
  private orbits = new Map<PlanetId, T.Line>();
  private sun: T.Mesh;
  private craft: T.Mesh;
  private path: T.Line;
  private ideal: T.Line;
  private arrive: T.Mesh;
  private lastOrbitJd = -1e9;
  private lastPath = 0;
  private info: { target: PlanetId | null; closestKm: number | null; arriveMs: number | null; helioKm: number | null } = { target: null, closestKm: null, arriveMs: null, helioKm: null };
  focus = new T.Vector3();
  private built = false;

  constructor() {
    const base = import.meta.env.BASE_URL + 'textures/';
    const loader = new T.TextureLoader();
    const tex = (f: string) => {
      const t = loader.load(base + f);
      t.colorSpace = T.SRGBColorSpace;
      t.anisotropy = 4;
      return t;
    };
    this.sun = new T.Mesh(new T.SphereGeometry(5, 64, 32), new T.MeshBasicMaterial({ map: tex('sun.webp'), color: 0xfff1d0 }));
    const glow = new T.Sprite(
      new T.SpriteMaterial({
        map: glowTex(),
        color: 0xffc46b,
        blending: T.AdditiveBlending,
        depthWrite: false,
        transparent: true,
      }),
    );
    glow.scale.setScalar(34);
    this.sun.add(glow);
    this.scene.add(this.sun, new T.AmbientLight(0x6f7f99, 0.32));
    const light = new T.PointLight(0xffffff, 3.2, 0, 0);
    this.scene.add(light);

    for (const id of PLANET_ORDER) {
      const p = PLANETS[id];
      const m = new T.MeshStandardMaterial({ color: id === 'earth' ? 0x6fb6ff : 0xffffff, roughness: 1, metalness: 0 });
      const file = TEX[id];
      if (file) m.map = tex(file);
      if (id === 'earth') m.emissive = new T.Color(0x0b2244);
      const mesh = new T.Mesh(new T.SphereGeometry(dispRadius(p.radius), 48, 24), m);
      if (id === 'saturn') {
        const rg = new T.RingGeometry(dispRadius(p.radius) * 1.25, dispRadius(p.radius) * 2.3, 96, 1);
        // 让环形纹理沿半径方向映射
        const pos = rg.attributes.position as T.BufferAttribute;
        const uv = rg.attributes.uv as T.BufferAttribute;
        const r0 = dispRadius(p.radius) * 1.25, r1 = dispRadius(p.radius) * 2.3;
        for (let i = 0; i < pos.count; i++) {
          const r = Math.hypot(pos.getX(i), pos.getY(i));
          uv.setXY(i, (r - r0) / (r1 - r0), 0.5);
        }
        const ringMesh = new T.Mesh(rg, new T.MeshBasicMaterial({ map: tex('saturn_ring.png'), side: T.DoubleSide, transparent: true, opacity: 0.9, depthWrite: false }));
        ringMesh.rotation.x = -Math.PI / 2 + 0.47;
        mesh.add(ringMesh);
      }
      this.bodies.set(id, mesh);
      const line = new T.Line(ring(361), new T.LineBasicMaterial({ color: new T.Color(p.color), transparent: true, opacity: id === 'earth' ? 0.55 : 0.28 }));
      this.orbits.set(id, line);
      this.scene.add(mesh, line);
    }
    this.craft = new T.Mesh(new T.OctahedronGeometry(0.7), new T.MeshBasicMaterial({ color: 0x4ef2ff }));
    this.path = new T.Line(ring(400), new T.LineBasicMaterial({ color: 0x4ef2ff, transparent: true, opacity: 0.9 }));
    this.ideal = new T.Line(ring(181), new T.LineDashedMaterial({ color: 0xffb454, dashSize: 2, gapSize: 1.6, transparent: true, opacity: 0.75 }));
    this.arrive = new T.Mesh(new T.TorusGeometry(2.2, 0.12, 8, 48), new T.MeshBasicMaterial({ color: 0xffb454 }));
    this.arrive.rotation.x = Math.PI / 2;
    this.craft.visible = this.path.visible = this.ideal.visible = this.arrive.visible = false;
    this.scene.add(this.craft, this.path, this.ideal, this.arrive);
    this.scene.background = new T.Color(0x02050c);
    this.built = true;
  }

  /** 更新到遥测时刻；返回需要绘制的标签。 */
  update(tm: Telemetry, aspect: number, az: number, el: number, dist: number): SolarLabel[] {
    if (!this.built) return [];
    const jd = jdFromUnixMs(tm.utcMs);
    const pos = new Map<PlanetId, Vec3>();
    for (const id of PLANET_ORDER) {
      const p = planetHelio(id, jd);
      pos.set(id, p);
      toScene(p, this.bodies.get(id)!.position);
      this.bodies.get(id)!.rotation.y = (jd % 1) * Math.PI * 2 * (id === 'jupiter' || id === 'saturn' ? 2.4 : 1);
    }
    // 行星轨道每模拟 10 天刷新一次（长期岁差可忽略）
    if (Math.abs(jd - this.lastOrbitJd) > 10) {
      this.lastOrbitJd = jd;
      for (const id of PLANET_ORDER) {
        const pts = planetOrbit(id, jd, 360);
        const a = (this.orbits.get(id)!.geometry.attributes.position as T.BufferAttribute);
        pts.forEach((p, k) => a.setXYZ(k, p[0] * S, p[2] * S, -p[1] * S));
        a.needsUpdate = true;
        this.orbits.get(id)!.geometry.computeBoundingSphere();
      }
    }

    // 航天器日心位置 = 地球日心位置 + 地心位置（赤道 → 黄道）
    const X = tm.transfer;
    const obj = tm.sat ?? tm.rocket;
    const earth = pos.get('earth')!;
    const target = X && X.kind !== 'moon' ? (X.kind as PlanetId) : null;
    this.info.target = target;
    const labels: SolarLabel[] = [];
    if (obj) {
      const rg = eqToEcl(obj.r);
      const rh: Vec3 = [earth[0] + rg[0], earth[1] + rg[1], earth[2] + rg[2]];
      toScene(rh, this.craft.position);
      this.craft.visible = true;
      // 逃逸后：按日心二体外推转移轨迹（每 1 s 刷新）
      const escaping = target && X!.stage !== 'parking' && X!.stage !== 'burn';
      if (escaping && performance.now() - this.lastPath > 1000) {
        this.lastPath = performance.now();
        const vEarth = earthVel(jd);
        const vInf = asymptoticVelocity(obj.r, obj.v);
        const vh: Vec3 = (() => {
          const e = eqToEcl(vInf);
          return [vEarth[0] + e[0], vEarth[1] + e[1], vEarth[2] + e[2]];
        })();
        const tofDays = Math.min(3200, Math.max(120, hohmannTof(target!) * 1.35));
        const res = propagateHelio(rh, vh, jd, tofDays, target!);
        const a = this.path.geometry.attributes.position as T.BufferAttribute;
        res.points.forEach((p, k) => a.setXYZ(k, p[0] * S, p[2] * S, -p[1] * S));
        a.needsUpdate = true;
        this.path.geometry.setDrawRange(0, res.points.length);
        this.path.geometry.computeBoundingSphere();
        this.path.visible = true;
        this.info.closestKm = res.closest / 1000;
        this.info.arriveMs = tm.utcMs + res.tClosest * 864e5;
        toScene(res.targetAt, this.arrive.position);
        this.arrive.visible = true;
      } else if (!escaping) this.path.visible = this.arrive.visible = false;
      this.info.helioKm = Math.hypot(...rh) / 1000;
    } else this.craft.visible = false;

    // 发射前或停泊段：显示从地球当前位置出发的理想霍曼椭圆
    if (target && (!X || X.stage === 'parking' || X.stage === 'burn')) {
      const r1 = Math.hypot(...earth);
      const r2 = PLANETS[target].a * AU;
      const a = (r1 + r2) / 2;
      const e = Math.abs(r2 - r1) / (r1 + r2);
      const lon0 = Math.atan2(earth[1], earth[0]) + (r2 < r1 ? Math.PI : 0);
      const attr = this.ideal.geometry.attributes.position as T.BufferAttribute;
      for (let k = 0; k <= 180; k++) {
        const nu = (k / 180) * Math.PI;
        const r = (a * (1 - e * e)) / (1 + e * Math.cos(nu));
        const th = lon0 + (r2 < r1 ? nu : nu);
        attr.setXYZ(k, r * Math.cos(th) * S, 0, -r * Math.sin(th) * S);
      }
      attr.needsUpdate = true;
      this.ideal.computeLineDistances();
      this.ideal.geometry.computeBoundingSphere();
      this.ideal.visible = true;
    } else this.ideal.visible = false;

    // 行星显示尺寸随观察距离放大，保证远景下仍看得见行星本体
    const k = Math.min(30, Math.max(1, dist / 140));
    for (const b of this.bodies.values()) b.scale.setScalar(k);
    this.craft.scale.setScalar(k);
    this.arrive.scale.setScalar(k);
    this.sun.scale.setScalar(Math.min(6, Math.max(1, dist / 400)));
    // 相机：环绕焦点（默认太阳；有目标行星时取地球与目标的中点）
    const focus = new T.Vector3();
    if (target) focus.copy(this.bodies.get('earth')!.position).add(this.bodies.get(target)!.position).multiplyScalar(0.5);
    this.focus.lerp(focus, 0.08);
    const cam = this.camera;
    cam.aspect = aspect;
    cam.position.set(Math.cos(el) * Math.cos(az) * dist, Math.sin(el) * dist, Math.cos(el) * Math.sin(az) * dist).add(this.focus);
    cam.up.set(0, 1, 0);
    cam.lookAt(this.focus);
    cam.near = dist * 0.001;
    cam.far = dist * 60 + 6000;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);

    // 标签：行星名、航天器、交会预测
    labels.push({ key: 'sun', text: '太阳', pos: this.sun.position.clone().add(new T.Vector3(0, 7, 0)), cls: '' });
    for (const id of PLANET_ORDER) {
      const b = this.bodies.get(id)!;
      const outer = ['jupiter', 'saturn', 'uranus', 'neptune'].includes(id);
      if (outer && dist < 260 && id !== target) continue;
      labels.push({ key: id, text: PLANETS[id].name, pos: b.position.clone().add(new T.Vector3(0, (dispRadius(PLANETS[id].radius) + 1.4) * b.scale.x, 0)), cls: id === target ? 'companion' : 'station' });
    }
    if (this.craft.visible) labels.push({ key: 'craft', text: X && X.kind !== 'moon' ? '探测器' : '航天器（地球附近）', pos: this.craft.position.clone().add(new T.Vector3(0, -2.2, 0)), cls: '' });
    if (this.arrive.visible && this.info.closestKm !== null && this.info.arriveMs !== null) {
      const d = this.info.closestKm;
      const txt = d < 1e6 ? `${(d / 1e4).toFixed(0)} 万 km` : `${(d / 1.496e8).toFixed(2)} AU`;
      labels.push({ key: 'arrive', text: `最近 ${txt} · ${new Date(this.info.arriveMs).toISOString().slice(0, 10)}`, pos: this.arrive.position.clone().add(new T.Vector3(0, -3.4, 0)), cls: 'companion' });
    }
    return labels;
  }

  render(renderer: T.WebGLRenderer) {
    renderer.setRenderTarget(null);
    renderer.render(this.scene, this.camera);
  }
}

function glowTex() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,240,200,1)');
  grd.addColorStop(0.18, 'rgba(255,200,120,0.55)');
  grd.addColorStop(0.5, 'rgba(255,150,60,0.12)');
  grd.addColorStop(1, 'rgba(255,120,40,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const t = new T.CanvasTexture(c);
  t.colorSpace = T.SRGBColorSpace;
  return t;
}

function earthVel(jd: number): Vec3 {
  const a = planetHelio('earth', jd - 0.05),
    b = planetHelio('earth', jd + 0.05);
  return [(b[0] - a[0]) / 8640, (b[1] - a[1]) / 8640, (b[2] - a[2]) / 8640];
}

function hohmannTof(id: PlanetId) {
  const r1 = AU,
    r2 = PLANETS[id].a * AU;
  return (Math.PI * Math.sqrt(((r1 + r2) / 2) ** 3 / MU_SUN)) / 86400;
}

/** 地心双曲线的渐近速度矢量（赤道系，m/s）；椭圆轨道返回当前速度。 */
function asymptoticVelocity(r: Vec3, v: Vec3): Vec3 {
  const rn = Math.hypot(...r);
  const E = 0.5 * (v[0] ** 2 + v[1] ** 2 + v[2] ** 2) - MU_EARTH / rn;
  if (E <= 0) return v;
  const vinf = Math.sqrt(2 * E);
  // 偏心率矢量与角动量
  const h: Vec3 = [r[1] * v[2] - r[2] * v[1], r[2] * v[0] - r[0] * v[2], r[0] * v[1] - r[1] * v[0]];
  const rv = r[0] * v[0] + r[1] * v[1] + r[2] * v[2];
  const v2 = v[0] ** 2 + v[1] ** 2 + v[2] ** 2;
  const ev: Vec3 = [0, 1, 2].map((i) => ((v2 - MU_EARTH / rn) * r[i] - rv * v[i]) / MU_EARTH) as Vec3;
  const e = Math.hypot(...ev);
  const hn = Math.hypot(...h);
  const p = ev.map((x) => x / e) as Vec3;
  const hh = h.map((x) => x / hn) as Vec3;
  const q: Vec3 = [hh[1] * p[2] - hh[2] * p[1], hh[2] * p[0] - hh[0] * p[2], hh[0] * p[1] - hh[1] * p[0]];
  const th = Math.acos(-1 / e);
  // 出射渐近线方向 = 速度方向在 ν → θ∞ 的极限
  const dir: Vec3 = [0, 1, 2].map((i) => -Math.sin(th) * p[i] + (e + Math.cos(th)) * q[i]) as Vec3;
  const dn = Math.hypot(...dir);
  return dir.map((x) => (x / dn) * vinf) as Vec3;
}

/** 日心二体外推（RK4，步长 1 天），并求与目标行星的最近距离。 */
function propagateHelio(r0: Vec3, v0: Vec3, jd0: number, days: number, target: PlanetId) {
  let r = r0, v = v0;
  const h = 86400;
  const acc = (p: Vec3): Vec3 => {
    const n = Math.hypot(...p);
    const k = -MU_SUN / (n * n * n);
    return [p[0] * k, p[1] * k, p[2] * k];
  };
  const add = (a: Vec3, b: Vec3, s: number): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
  const points: Vec3[] = [r];
  let closest = Infinity, tClosest = 0;
  let targetAt: Vec3 = planetHelio(target, jd0);
  const stride = Math.max(1, Math.ceil(days / 399));
  for (let d = 1; d <= days; d++) {
    const a1 = acc(r);
    const a2 = acc(add(r, v, h / 2));
    const k2v = add(v, a1, h / 2);
    const a3 = acc(add(r, k2v, h / 2));
    const k3v = add(v, a2, h / 2);
    const a4 = acc(add(r, k3v, h));
    const k4v = add(v, a3, h);
    r = [0, 1, 2].map((i) => r[i] + (h / 6) * (v[i] + 2 * k2v[i] + 2 * k3v[i] + k4v[i])) as Vec3;
    v = [0, 1, 2].map((i) => v[i] + (h / 6) * (a1[i] + 2 * a2[i] + 2 * a3[i] + a4[i])) as Vec3;
    if (d % stride === 0) points.push(r);
    const pt = planetHelio(target, jd0 + d);
    const dd = Math.hypot(r[0] - pt[0], r[1] - pt[1], r[2] - pt[2]);
    if (dd < closest) (closest = dd), (tClosest = d), (targetAt = pt);
  }
  return { points: points.slice(0, 400), closest, tClosest, targetAt };
}
