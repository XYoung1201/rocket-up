/**
 * 太阳系机位：日心黄道坐标下的太阳与八大行星（JPL 近似星历），
 * 显示当前任务时刻的行星位置、轨道，以及逃逸任务的日心转移轨迹与目标行星交会预测。
 * 比例：1 AU = 100 场景单位；行星尺寸按对数放大并随观察距离放大，仅作示意。
 *
 * 视觉：银河星空背景；行星轨道按「行星身后渐隐」的彗尾式亮度绘制；
 * 黄道面极坐标参考网格（AU 圆环 + 30° 辐射线）；太阳多层光晕；行星大气辉光。
 * 航天器：已飞过的日心轨迹 + 以当前状态外推的预测轨迹（亮度沿时间衰减），
 * 预测线首点每帧与航天器当前位置对齐。
 */
import * as T from 'three';
import type { Telemetry, Vec3, PlanetId } from '@rocket-up/core';
import { PLANETS, PLANET_ORDER, planetHelio, jdFromUnixMs, AU, MU_SUN, MU_EARTH } from '@rocket-up/core';
import { starField } from './earth';

const S = 100 / AU; // m → 场景单位
const EPS = (23.43929111 * Math.PI) / 180;
/** 赤道 ECI → 黄道 */
const eqToEcl = (v: Vec3): Vec3 => [v[0], v[1] * Math.cos(EPS) + v[2] * Math.sin(EPS), -v[1] * Math.sin(EPS) + v[2] * Math.cos(EPS)];
/** 黄道（m）→ 场景：黄道面为水平面 */
const toScene = (p: Vec3, out = new T.Vector3()) => out.set(p[0] * S, p[2] * S, -p[1] * S);

const TEX: Record<PlanetId, string> = {
  mercury: 'planet_mercury.webp',
  venus: 'planet_venus.webp',
  earth: 'earth_daymap.webp',
  mars: 'planet_mars.webp',
  jupiter: 'planet_jupiter.webp',
  saturn: 'planet_saturn.webp',
  uranus: 'planet_uranus.webp',
  neptune: 'planet_neptune.webp',
};
const ORBIT_N = 240;

export interface SolarLabel {
  key: string;
  text: string;
  pos: T.Vector3;
  cls: string;
}

function dispRadius(km: number) {
  return 0.55 + 0.75 * Math.log10(km / 2000);
}

/** 带逐点亮度（fade 0–1）的线：加色混合，适合深色背景下的轨道与轨迹 */
function fadeLine(n: number, color: number, base: number, peak: number, gamma = 2.2) {
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.BufferAttribute(new Float32Array(n * 3), 3).setUsage(T.DynamicDrawUsage));
  g.setAttribute('fade', new T.BufferAttribute(new Float32Array(n), 1).setUsage(T.DynamicDrawUsage));
  const m = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending,
    uniforms: { color: { value: new T.Color(color) }, base: { value: base }, peak: { value: peak }, gamma: { value: gamma } },
    vertexShader: `attribute float fade; varying float vF;
      void main(){ vF = fade; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
    fragmentShader: `uniform vec3 color; uniform float base; uniform float peak; uniform float gamma; varying float vF;
      void main(){ float a = base + peak * pow(clamp(vF, 0., 1.), gamma); gl_FragColor = vec4(color * a, 1.); }`,
  });
  const line = new T.Line(g, m);
  line.frustumCulled = false;
  return line;
}

function glowTex(inner: string, mid: string) {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  grd.addColorStop(0, inner);
  grd.addColorStop(0.2, mid);
  grd.addColorStop(0.55, 'rgba(255,255,255,0.04)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 256, 256);
  const t = new T.CanvasTexture(c);
  t.colorSpace = T.SRGBColorSpace;
  return t;
}

function sprite(tex: T.Texture, color: number, scale: number, opacity = 1) {
  const s = new T.Sprite(new T.SpriteMaterial({ map: tex, color, blending: T.AdditiveBlending, depthWrite: false, transparent: true, opacity }));
  s.scale.setScalar(scale);
  return s;
}

export class SolarView {
  scene = new T.Scene();
  camera = new T.PerspectiveCamera(40, 1, 0.05, 2e5);
  private stars = starField();
  private bodies = new Map<PlanetId, T.Mesh>();
  private orbits = new Map<PlanetId, T.Line>();
  private sun: T.Mesh;
  private craft: T.Mesh;
  private path: T.Line;
  private trail: T.Line;
  private trailPts: Vec3[] = [];
  private ideal: T.Line;
  private arrive: T.Mesh;
  private lastOrbitJd = -1e9;
  private lastPath = 0;
  private pathRel: Vec3[] = []; // 预测轨迹（日心，m），首点为计算时刻航天器位置
  private info: { closestKm: number | null; arriveMs: number | null } = { closestKm: null, arriveMs: null };
  focus = new T.Vector3();
  /** 未手动缩放时建议的观察距离 */
  fitDist = 420;

  constructor() {
    const base = import.meta.env.BASE_URL + 'textures/';
    const loader = new T.TextureLoader();
    // 贴图加载完成后才挂到材质上：加载期间用纯色占位，避免出现黑色圆盘
    const tex = (f: string, mat?: T.MeshBasicMaterial | T.MeshStandardMaterial) => {
      const t = loader.load(base + f, () => {
        if (mat) {
          mat.map = t;
          if ('roughness' in mat) mat.color.set(0xffffff);
          if (mat.transparent) mat.opacity = 0.92;
          mat.needsUpdate = true;
        }
      });
      t.colorSpace = T.SRGBColorSpace;
      t.anisotropy = 4;
      return t;
    };
    this.scene.background = new T.Color(0x010309);
    this.stars.renderOrder = -10;
    this.scene.add(this.stars);

    // 太阳：贴图本体 + 三层光晕
    const sunMat = new T.MeshBasicMaterial({ color: 0xffe2b0 });
    tex('sun.webp', sunMat);
    this.sun = new T.Mesh(new T.SphereGeometry(5, 64, 32), sunMat);
    const warm = glowTex('rgba(255,244,214,1)', 'rgba(255,190,110,0.55)');
    for (const h of [sprite(warm, 0xffd59a, 22, 1), sprite(warm, 0xff9a4a, 60, 0.55), sprite(warm, 0x6a7cff, 170, 0.12)]) this.sun.add(h);
    this.scene.add(this.sun, new T.AmbientLight(0x5a6b8a, 0.16));
    this.scene.add(new T.PointLight(0xfff4e6, 3.4, 0, 0));

    // 黄道面极坐标参考网格
    this.scene.add(eclipticGrid());

    const halo = glowTex('rgba(255,255,255,0.9)', 'rgba(255,255,255,0.25)');
    for (const id of PLANET_ORDER) {
      const p = PLANETS[id];
      const m = new T.MeshStandardMaterial({ roughness: 1, metalness: 0, color: 0xffffff });
      m.color.set(p.color);
      tex(TEX[id], m);
      if (id === 'earth') m.emissive = new T.Color(0x0a1a33);
      const r = dispRadius(p.radius);
      const mesh = new T.Mesh(new T.SphereGeometry(r, 48, 24), m);
      if (id === 'saturn') {
        const r0 = r * 1.25,
          r1 = r * 2.3;
        const rg = new T.RingGeometry(r0, r1, 128, 1);
        const pos = rg.attributes.position as T.BufferAttribute;
        const uv = rg.attributes.uv as T.BufferAttribute;
        for (let i = 0; i < pos.count; i++) uv.setXY(i, (Math.hypot(pos.getX(i), pos.getY(i)) - r0) / (r1 - r0), 0.5);
        const ringMat = new T.MeshBasicMaterial({ color: 0xd9c9a0, side: T.DoubleSide, transparent: true, opacity: 0.5, depthWrite: false });
        tex('saturn_ring.png', ringMat);
        const ringMesh = new T.Mesh(rg, ringMat);
        ringMesh.rotation.x = -Math.PI / 2 + 0.47;
        mesh.add(ringMesh);
      }
      mesh.add(sprite(halo, new T.Color(p.color).getHex(), r * 4.2, id === 'earth' ? 0.55 : 0.32));
      this.bodies.set(id, mesh);
      const line = fadeLine(ORBIT_N + 1, new T.Color(p.color).getHex(), id === 'earth' ? 0.1 : 0.06, id === 'earth' ? 0.75 : 0.55);
      this.orbits.set(id, line);
      this.scene.add(mesh, line);
    }

    // 航天器与轨迹
    this.craft = new T.Mesh(new T.OctahedronGeometry(0.55), new T.MeshBasicMaterial({ color: 0x9ff8ff }));
    this.craft.add(sprite(halo, 0x4ef2ff, 4.5, 0.85));
    this.trail = fadeLine(1200, 0x4ef2ff, 0.12, 0.85, 1.4);
    this.path = fadeLine(402, 0x4ef2ff, 0.05, 0.9, 1.2);
    this.ideal = new T.Line(
      new T.BufferGeometry().setAttribute('position', new T.BufferAttribute(new Float32Array(181 * 3), 3)),
      new T.LineDashedMaterial({ color: 0xffb454, dashSize: 2.4, gapSize: 1.8, transparent: true, opacity: 0.8 }),
    );
    this.ideal.frustumCulled = false;
    this.arrive = new T.Mesh(new T.TorusGeometry(2.2, 0.1, 8, 64), new T.MeshBasicMaterial({ color: 0xffb454, transparent: true, opacity: 0.9 }));
    this.arrive.rotation.x = Math.PI / 2;
    this.craft.visible = this.path.visible = this.trail.visible = this.ideal.visible = this.arrive.visible = false;
    this.scene.add(this.craft, this.path, this.trail, this.ideal, this.arrive);
  }

  /** 新任务（复位）时清空航天器的日心轨迹记录 */
  reset() {
    this.trailPts = [];
    this.pathRel = [];
  }

  /** 更新到遥测时刻；返回需要绘制的标签。 */
  update(tm: Telemetry, aspect: number, az: number, el: number, dist: number, dpr: number): SolarLabel[] {
    const jd = jdFromUnixMs(tm.utcMs);
    if (tm.phase === 'PRELAUNCH') this.reset();
    (this.stars.material as T.ShaderMaterial).uniforms.dpr.value = dpr;
    const pos = new Map<PlanetId, Vec3>();
    for (const id of PLANET_ORDER) {
      const p = planetHelio(id, jd);
      pos.set(id, p);
      const b = this.bodies.get(id)!;
      toScene(p, b.position);
      b.rotation.y = (jd % 1) * Math.PI * 2 * (id === 'jupiter' || id === 'saturn' ? 2.4 : 1);
    }
    // 轨道：取行星过去一个公转周期的位置，末点即行星当前位置，亮度沿时间递增（彗尾式渐隐）
    if (Math.abs(jd - this.lastOrbitJd) > 0.25) {
      this.lastOrbitJd = jd;
      for (const id of PLANET_ORDER) {
        const P = 36525 * (360 / PLANETS[id].dL);
        const line = this.orbits.get(id)!;
        const a = line.geometry.attributes.position as T.BufferAttribute;
        const f = line.geometry.attributes.fade as T.BufferAttribute;
        for (let k = 0; k <= ORBIT_N; k++) {
          const p = planetHelio(id, jd - P + (P * k) / ORBIT_N);
          a.setXYZ(k, p[0] * S, p[2] * S, -p[1] * S);
          f.setX(k, k / ORBIT_N);
        }
        a.needsUpdate = f.needsUpdate = true;
      }
    }

    const X = tm.transfer;
    const obj = tm.sat ?? tm.rocket;
    const earth = pos.get('earth')!;
    const target = X && X.kind !== 'moon' ? (X.kind as PlanetId) : null;
    if (obj && tm.phase !== 'PRELAUNCH') {
      const rg = eqToEcl(obj.r);
      const rh: Vec3 = [earth[0] + rg[0], earth[1] + rg[1], earth[2] + rg[2]];
      toScene(rh, this.craft.position);
      this.craft.visible = true;
      // 已飞过的日心轨迹（按场景距离抽稀）
      const last = this.trailPts[this.trailPts.length - 1];
      if (!last || Math.hypot(rh[0] - last[0], rh[1] - last[1], rh[2] - last[2]) * S > 0.15) {
        this.trailPts.push(rh);
        if (this.trailPts.length > 1200) this.trailPts.splice(0, this.trailPts.length - 1200);
      }
      this.writeLine(this.trail, [...this.trailPts.slice(0, -1), rh], (k, n) => k / Math.max(1, n - 1));

      const escaping = !!target && X!.stage !== 'parking' && X!.stage !== 'burn';
      if (escaping && performance.now() - this.lastPath > 250) {
        this.lastPath = performance.now();
        const vInf = asymptoticVelocity(obj.r, obj.v);
        const ve = earthVel(jd);
        const e = eqToEcl(vInf);
        const vh: Vec3 = [ve[0] + e[0], ve[1] + e[1], ve[2] + e[2]];
        const tofDays = Math.min(3200, Math.max(120, hohmannTof(target!) * 1.35));
        const res = propagateHelio(rh, vh, jd, tofDays, target!);
        this.pathRel = res.points;
        this.info.closestKm = res.closest / 1000;
        this.info.arriveMs = tm.utcMs + res.tClosest * 864e5;
        toScene(res.targetAt, this.arrive.position);
        this.arrive.visible = true;
      } else if (!escaping) {
        this.pathRel = [];
        this.arrive.visible = false;
      }
      if (this.pathRel.length > 1) {
        // 预测线首点与航天器当前位置对齐，消除两次外推之间的位移
        const pts = this.pathRel.slice();
        pts[0] = rh;
        this.writeLine(this.path, pts, (k, n) => 1 - k / Math.max(1, n - 1));
      } else this.path.visible = false;
    } else {
      this.craft.visible = this.trail.visible = this.path.visible = this.arrive.visible = false;
    }

    // 发射前或停泊段：显示从地球当前位置出发的理想霍曼转移半椭圆
    if (target && (!X || X.stage === 'parking' || X.stage === 'burn')) {
      const r1 = Math.hypot(...earth);
      const r2 = PLANETS[target].a * AU;
      const a = (r1 + r2) / 2;
      const e = Math.abs(r2 - r1) / (r1 + r2);
      const outward = r2 > r1;
      const lon0 = Math.atan2(earth[1], earth[0]);
      const attr = this.ideal.geometry.attributes.position as T.BufferAttribute;
      for (let k = 0; k <= 180; k++) {
        const nu = (k / 180) * Math.PI;
        // 外行星：近日点在地球处；内行星：远日点在地球处
        const r = outward ? (a * (1 - e * e)) / (1 + e * Math.cos(nu)) : (a * (1 - e * e)) / (1 - e * Math.cos(nu));
        const th = lon0 + nu;
        attr.setXYZ(k, r * Math.cos(th) * S, 0, -r * Math.sin(th) * S);
      }
      attr.needsUpdate = true;
      this.ideal.computeLineDistances();
      this.ideal.visible = true;
    } else this.ideal.visible = false;

    const cam0 = this.camera;
    // 尺寸：行星与航天器随观察距离放大，远景下仍看得见
    const k = Math.min(40, Math.max(1, dist / 75));
    for (const b of this.bodies.values()) b.scale.setScalar(k);
    this.craft.scale.setScalar(k);
    this.arrive.scale.setScalar(k);
    this.sun.scale.setScalar(Math.min(6, Math.max(1, dist / 400)));
    this.arrive.rotation.z = performance.now() * 0.0008;

    // 相机：环绕焦点（默认太阳；有目标行星时取地球与目标的中点）
    // 取景：包住太阳、地球、目标行星、交会圆环和探测器的已飞 / 预测轨迹。
    // 在当前视线方向下逐点求“恰好放进视锥”所需的距离（含天体与圆环的显示半径），窄屏同样适用
    const focus = new T.Vector3();
    if (target) {
      const pts: [T.Vector3, number][] = [];
      const tgt = this.bodies.get(target)!;
      pts.push([this.sun.position, 7 * this.sun.scale.x]);
      pts.push([this.bodies.get('earth')!.position, (dispRadius(PLANETS.earth.radius) + 2) * k]);
      pts.push([tgt.position, (dispRadius(PLANETS[target].radius) + 2) * k]);
      if (this.arrive.visible) pts.push([this.arrive.position, 2.6 * k]);
      if (this.craft.visible) pts.push([this.craft.position, 2 * k]);
      for (const q of this.pathRel) pts.push([toScene(q, new T.Vector3()), 0]);
      const box = new T.Box3();
      for (const [q] of pts) box.expandByPoint(q);
      box.getCenter(focus);
      // 相机基：back 指向相机，right / up 为屏幕方向
      const back = new T.Vector3(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az));
      const right = new T.Vector3().crossVectors(new T.Vector3(0, 1, 0), back).normalize();
      const up = new T.Vector3().crossVectors(back, right);
      const tanV = Math.tan(T.MathUtils.degToRad(cam0.fov / 2)) * 0.86;
      const tanH = tanV * Math.max(0.2, aspect);
      const rel = new T.Vector3();
      let need = 120;
      for (const [q, pad] of pts) {
        rel.subVectors(q, focus);
        const z = rel.dot(back);
        need = Math.max(need, z + (Math.abs(rel.dot(right)) + pad) / tanH, z + (Math.abs(rel.dot(up)) + pad) / tanV);
      }
      this.fitDist = Math.min(9000, need);
    } else this.fitDist = 420;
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
    const labels: SolarLabel[] = [{ key: 'sun', text: '太阳', pos: this.sun.position.clone().add(new T.Vector3(0, 7 * this.sun.scale.x, 0)), cls: '' }];
    for (const id of PLANET_ORDER) {
      const b = this.bodies.get(id)!;
      const outer = ['jupiter', 'saturn', 'uranus', 'neptune'].includes(id);
      if (outer && dist < 260 && id !== target) continue;
      labels.push({ key: id, text: PLANETS[id].name, pos: b.position.clone().add(new T.Vector3(0, (dispRadius(PLANETS[id].radius) + 1.4) * b.scale.x, 0)), cls: id === target ? 'companion' : 'station' });
    }
    if (this.craft.visible)
      labels.push({ key: 'craft', text: target ? '探测器' : '航天器（地球附近）', pos: this.craft.position.clone().add(new T.Vector3(0, -2.2 * k, 0)), cls: '' });
    if (this.arrive.visible && this.info.closestKm !== null && this.info.arriveMs !== null) {
      const d = this.info.closestKm;
      const txt = d < 1e6 ? `${(d / 1e4).toFixed(0)} 万 km` : `${(d / 1.496e8).toFixed(2)} AU`;
      labels.push({ key: 'arrive', text: `最近 ${txt} · ${new Date(this.info.arriveMs).toISOString().slice(0, 10)}`, pos: this.arrive.position.clone().add(new T.Vector3(0, -3.4 * k, 0)), cls: 'companion' });
    }
    return labels;
  }

  private writeLine(line: T.Line, pts: Vec3[], fade: (k: number, n: number) => number) {
    const a = line.geometry.attributes.position as T.BufferAttribute;
    const f = line.geometry.attributes.fade as T.BufferAttribute;
    const n = Math.min(pts.length, a.count);
    const off = pts.length - n;
    for (let k = 0; k < n; k++) {
      const p = pts[off + k];
      a.setXYZ(k, p[0] * S, p[2] * S, -p[1] * S);
      f.setX(k, fade(k, n));
    }
    a.needsUpdate = f.needsUpdate = true;
    line.geometry.setDrawRange(0, n);
    line.visible = n > 1;
  }

  render(renderer: T.WebGLRenderer) {
    const exp = renderer.toneMappingExposure;
    renderer.toneMappingExposure = 1.05;
    renderer.setRenderTarget(null);
    renderer.render(this.scene, this.camera);
    renderer.toneMappingExposure = exp;
  }
}

/** 黄道面参考网格：1、2、5、10、20、30 AU 圆环与每 30° 一条辐射线，0° 指向春分点 */
function eclipticGrid() {
  const g = new T.Group();
  const ringMat = new T.LineBasicMaterial({ color: 0x5f86c9, transparent: true, opacity: 0.11, depthWrite: false });
  for (const au of [1, 2, 5, 10, 20, 30]) {
    const pts: T.Vector3[] = [];
    for (let k = 0; k <= 256; k++) {
      const th = (k / 256) * Math.PI * 2;
      pts.push(new T.Vector3(Math.cos(th) * au * 100, 0, -Math.sin(th) * au * 100));
    }
    g.add(new T.Line(new T.BufferGeometry().setFromPoints(pts), ringMat));
  }
  const spokeMat = new T.LineBasicMaterial({ color: 0x5f86c9, transparent: true, opacity: 0.05, depthWrite: false });
  const vernal = new T.LineBasicMaterial({ color: 0xffb454, transparent: true, opacity: 0.14, depthWrite: false });
  for (let d = 0; d < 360; d += 30) {
    const th = (d * Math.PI) / 180;
    const a = new T.Vector3(Math.cos(th) * 60, 0, -Math.sin(th) * 60),
      b = new T.Vector3(Math.cos(th) * 3000, 0, -Math.sin(th) * 3000);
    g.add(new T.Line(new T.BufferGeometry().setFromPoints([a, b]), d === 0 ? vernal : spokeMat));
  }
  return g;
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
  const h: Vec3 = [r[1] * v[2] - r[2] * v[1], r[2] * v[0] - r[0] * v[2], r[0] * v[1] - r[1] * v[0]];
  const rv = r[0] * v[0] + r[1] * v[1] + r[2] * v[2];
  const v2 = v[0] ** 2 + v[1] ** 2 + v[2] ** 2;
  const ev = [0, 1, 2].map((i) => ((v2 - MU_EARTH / rn) * r[i] - rv * v[i]) / MU_EARTH) as Vec3;
  const e = Math.hypot(...ev);
  const hn = Math.hypot(...h);
  const p = ev.map((x) => x / e) as Vec3;
  const hh = h.map((x) => x / hn) as Vec3;
  const q: Vec3 = [hh[1] * p[2] - hh[2] * p[1], hh[2] * p[0] - hh[0] * p[2], hh[0] * p[1] - hh[1] * p[0]];
  const th = Math.acos(-1 / e);
  // 出射渐近线方向 = 速度方向在 ν → θ∞ 的极限
  const dir = [0, 1, 2].map((i) => -Math.sin(th) * p[i] + (e + Math.cos(th)) * q[i]) as Vec3;
  const dn = Math.hypot(...dir);
  return dir.map((x) => (x / dn) * vinf) as Vec3;
}

/** 日心二体外推（RK4，步长 1 天），并求与目标行星的最近距离。 */
function propagateHelio(r0: Vec3, v0: Vec3, jd0: number, days: number, target: PlanetId) {
  let r = r0,
    v = v0;
  const h = 86400;
  const acc = (p: Vec3): Vec3 => {
    const n = Math.hypot(...p);
    const k = -MU_SUN / (n * n * n);
    return [p[0] * k, p[1] * k, p[2] * k];
  };
  const add = (a: Vec3, b: Vec3, s: number): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
  const points: Vec3[] = [r];
  let closest = Infinity,
    tClosest = 0;
  let targetAt: Vec3 = planetHelio(target, jd0);
  const stride = Math.max(1, Math.ceil(days / 399));
  for (let d = 1; d <= days; d++) {
    const a1 = acc(r);
    const k2v = add(v, a1, h / 2);
    const a2 = acc(add(r, v, h / 2));
    const k3v = add(v, a2, h / 2);
    const a3 = acc(add(r, k2v, h / 2));
    const k4v = add(v, a3, h);
    const a4 = acc(add(r, k3v, h));
    r = [0, 1, 2].map((i) => r[i] + (h / 6) * (v[i] + 2 * k2v[i] + 2 * k3v[i] + k4v[i])) as Vec3;
    v = [0, 1, 2].map((i) => v[i] + (h / 6) * (a1[i] + 2 * a2[i] + 2 * a3[i] + a4[i])) as Vec3;
    if (d % stride === 0) points.push(r);
    const pt = planetHelio(target, jd0 + d);
    const dd = Math.hypot(r[0] - pt[0], r[1] - pt[1], r[2] - pt[2]);
    if (dd < closest) (closest = dd), (tClosest = d), (targetAt = pt);
  }
  return { points: points.slice(0, 402), closest, tClosest, targetAt };
}
