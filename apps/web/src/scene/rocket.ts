/**
 * 运载火箭程序化模型：按后端返回的构型（级数 / 直径 / 长度 / 发动机数 / 助推器 / 整流罩）实时生成，
 * 含发动机喷管、助推器、两瓣整流罩、涂装贴花与随环境压强膨胀的尾焰着色器。
 */
import * as THREE from 'three';
import type { VehicleGeometry } from '@rocket-up/core';
import { canvasTex } from './util';

const NOZ0 = 2.6, NOZU = 3.2, NOZS = 1.8;

export interface PlumeHandle {
  mesh: THREE.Group;
  mats: THREE.ShaderMaterial[];
  stage: number; // -1 = 助推器
  solid: boolean;
  baseRadius: number;
}

const plumeVS = `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  uniform float expand; uniform float len; uniform float r0;
  varying float vT; varying vec3 vN; varying vec3 vV; varying vec2 vUv;
  void main(){
    vec3 p = position;
    float t = clamp(-p.y, 0.0, 1.0);
    // 海平面：近似柱形收束；真空：大幅膨胀
    float prof = mix(1.0 + 0.35 * t - 0.25 * t * t, 1.0 + 9.0 * pow(t, 0.7), expand);
    p.xz *= r0 * prof;
    p.y *= len;
    vT = t; vUv = uv;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vN = normalize(normalMatrix * normal);
    vV = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
    #include <logdepthbuf_vertex>
  }`;
const plumeFS = `
  #include <logdepthbuf_pars_fragment>
  uniform vec3 c1; uniform vec3 c2; uniform float time; uniform float power; uniform float expand; uniform float core; uniform float diamonds;
  varying float vT; varying vec3 vN; varying vec3 vV; varying vec2 vUv;
  float hash(float n){ return fract(sin(n) * 43758.5453); }
  float noise(vec2 x){ vec2 p = floor(x); vec2 f = fract(x); f = f*f*(3.0-2.0*f); float n = p.x + p.y*57.0;
    return mix(mix(hash(n), hash(n+1.0), f.x), mix(hash(n+57.0), hash(n+58.0), f.x), f.y); }
  void main(){
    #include <logdepthbuf_fragment>
    float edge = pow(abs(dot(normalize(vN), normalize(vV))), mix(1.3, 2.2, core));
    float fall = pow(1.0 - vT, mix(1.6, 0.9, expand)) * smoothstep(0.0, 0.04, vT + 0.02);
    float n = noise(vec2(vUv.x * 10.0, vT * 18.0 - time * 22.0)) * 0.5 + noise(vec2(vUv.x * 23.0, vT * 41.0 - time * 37.0)) * 0.5;
    float md = diamonds * (1.0 - expand) * pow(max(0.0, sin(vT * 48.0)), 6.0) * (1.0 - vT) * 1.6;
    vec3 col = mix(c1, c2, smoothstep(0.0, 0.5, vT + (1.0 - edge) * 0.4));
    float a = edge * fall * (0.55 + 0.6 * n) * power * mix(1.0, 0.35, expand * (1.0 - core));
    col += vec3(1.0, 0.95, 0.85) * md;
    gl_FragColor = vec4(col * a * 1.8, a);
  }`;

function makePlumeMat(c1: string, c2: string, core: number, diamonds: number) {
  return new THREE.ShaderMaterial({
    uniforms: {
      c1: { value: new THREE.Color(c1) }, c2: { value: new THREE.Color(c2) }, time: { value: 0 }, power: { value: 0 },
      expand: { value: 0 }, len: { value: 20 }, r0: { value: 1 }, core: { value: core }, diamonds: { value: diamonds },
    },
    vertexShader: plumeVS,
    fragmentShader: plumeFS,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}
const PLUME_GEO = (() => {
  const g = new THREE.CylinderGeometry(1, 1, 1, 40, 48, true);
  g.translate(0, -0.5, 0);
  return g;
})();

export class RocketModel {
  root = new THREE.Group(); // 本体系（+X 箭头）
  inner = new THREE.Group(); // 建模系（+Y 沿箭体）
  stages: THREE.Group[] = [];
  boosters: THREE.Group[] = [];
  fairing: THREE.Group[] = [];
  payloadMount = new THREE.Group();
  plumes: PlumeHandle[] = [];
  stageBase: number[] = [];
  stageTop: number[] = [];
  height = 0;
  geom: VehicleGeometry | null = null;
  private mats: Record<string, THREE.Material> = {};
  private decal: HTMLImageElement | null = null;

  constructor() {
    this.inner.rotation.z = -Math.PI / 2; // +Y → +X
    this.root.add(this.inner);
    const img = new Image();
    img.src = '/textures/mission_decal.png';
    img.onload = () => {
      this.decal = img;
      if (this.geom) this.build(this.geom);
    };
    this.mats = {
      white: new THREE.MeshStandardMaterial({ color: 0xf2f4f7, roughness: 0.42, metalness: 0.05 }),
      dark: new THREE.MeshStandardMaterial({ color: 0x1b1f27, roughness: 0.55, metalness: 0.3 }),
      metal: new THREE.MeshStandardMaterial({ color: 0x8a8f99, roughness: 0.3, metalness: 0.9 }),
      bell: new THREE.MeshStandardMaterial({ color: 0x3a3532, roughness: 0.35, metalness: 0.85, side: THREE.DoubleSide }),
      copper: new THREE.MeshStandardMaterial({ color: 0xb87333, roughness: 0.3, metalness: 1, side: THREE.BackSide, emissive: 0x220800 }),
      foam: new THREE.MeshStandardMaterial({ color: 0xd9822b, roughness: 0.8, metalness: 0 }),
    };
  }

  private bodyTex(label: string, accent: string, foam: boolean) {
    return canvasTex(1024, 512, (c, w, h) => {
      c.fillStyle = foam ? '#d48230' : '#f3f5f8';
      c.fillRect(0, 0, w, h);
      if (foam) {
        for (let i = 0; i < 3000; i++) {
          c.fillStyle = `rgba(${120 + Math.random() * 60},${60 + Math.random() * 30},20,0.12)`;
          c.fillRect(Math.random() * w, Math.random() * h, 3, 3);
        }
      }
      // 面板线
      c.strokeStyle = foam ? 'rgba(80,40,10,0.25)' : 'rgba(120,130,150,0.22)';
      c.lineWidth = 1.5;
      for (let y = 0; y < h; y += 64) { c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke(); }
      for (let x = 0; x < w; x += 128) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke(); }
      // 竖排字样
      c.save();
      c.translate(w * 0.25, h * 0.5);
      c.rotate(-Math.PI / 2);
      c.font = 'bold 54px Bahnschrift, DIN Alternate, Arial';
      c.fillStyle = foam ? '#2a1606' : '#0d2a5a';
      c.textAlign = 'center';
      c.fillText(label, 0, 18);
      c.restore();
      // 识别色带
      c.fillStyle = accent;
      c.fillRect(0, 6, w, 10);
      c.fillRect(0, h - 16, w, 10);
      if (this.decal) c.drawImage(this.decal, w * 0.68, h * 0.3, 160, 160);
    });
  }

  build(g: VehicleGeometry) {
    this.geom = g;
    this.inner.clear();
    this.stages = [];
    this.boosters = [];
    this.fairing = [];
    this.plumes = [];
    this.stageBase = [];
    this.stageTop = [];
    const n = g.stages.length;
    let y = 0;
    for (let i = 0; i < n; i++) {
      const s = g.stages[i];
      const grp = new THREE.Group();
      grp.name = `stage${i}`;
      const r = s.diameter / 2;
      const noz = s.solid ? NOZS : i === 0 ? NOZ0 : NOZU;
      const b = y;
      this.stageBase.push(b);
      const bodyLen = Math.max(2, s.length - noz);
      const foam = s.fuel === 'hydrolox' && i === 0;
      const tex = this.bodyTex(i === 0 ? 'ROCKET UP' : `${s.name}`, i === 0 ? '#e23b3b' : '#2f74ff', foam);
      tex.wrapS = THREE.RepeatWrapping;
      const bodyMat = new THREE.MeshStandardMaterial({ map: tex, roughness: foam ? 0.85 : 0.42, metalness: 0.05 });
      const body = new THREE.Mesh(new THREE.CylinderGeometry(r, r, bodyLen, 64, 1, true), bodyMat);
      body.position.y = b + noz + bodyLen / 2;
      grp.add(body);
      // 发动机舱裙 / 底板
      const skirt = new THREE.Mesh(new THREE.CylinderGeometry(r, r * (i === 0 ? 1.04 : 0.98), noz * 0.45, 64, 1, true), this.mats.dark);
      skirt.position.y = b + noz - noz * 0.22;
      grp.add(skirt);
      const plate = new THREE.Mesh(new THREE.CircleGeometry(r * 0.99, 48), this.mats.dark);
      plate.rotation.x = Math.PI / 2;
      plate.position.y = b + noz * 0.55;
      grp.add(plate);
      // 加强环
      for (const fy of [0.02, 0.5, 0.98]) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(r * 1.002, 0.035, 6, 64), this.mats.metal);
        ring.rotation.x = Math.PI / 2;
        ring.position.y = b + noz + bodyLen * fy;
        grp.add(ring);
      }
      // 电缆整流罩
      const cable = new THREE.Mesh(new THREE.BoxGeometry(0.22, bodyLen * 0.92, 0.18), this.mats.white);
      cable.position.set(r + 0.05, b + noz + bodyLen / 2, 0);
      grp.add(cable);
      // 发动机
      const engR = Math.min(r * 0.42, (s.engines > 1 ? (r * 0.95) / (1 + Math.sqrt(s.engines)) : r * 0.55));
      const exitR = s.solid ? r * 0.45 : i === 0 ? engR * 0.95 : r * 0.62;
      const pos = layout(s.engines, r * (s.engines > 4 ? 0.62 : 0.5));
      for (const [ex, ez] of pos) {
        const e = makeEngine(exitR / (s.engines > 1 && i === 0 ? 1 : 1), noz * 0.9, this.mats);
        e.position.set(ex, b, ez);
        grp.add(e);
      }
      // 尾翼（一子级无助推器时）
      if (i === 0 && !g.boosters) {
        for (let k = 0; k < 4; k++) {
          const fin = new THREE.Mesh(new THREE.BoxGeometry(0.08, 3.2, 1.6), this.mats.dark);
          const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
          fin.position.set(Math.cos(a) * (r + 0.8), b + noz + 1.6, Math.sin(a) * (r + 0.8));
          fin.rotation.y = -a;
          grp.add(fin);
        }
      }
      // 级间段（属于下面级，包住上面级喷管）
      let top = b + noz + bodyLen;
      if (i < n - 1) {
        const nu = g.stages[i + 1];
        const nNoz = nu.solid ? NOZS : NOZU;
        const r2 = nu.diameter / 2;
        const inter = new THREE.Mesh(new THREE.CylinderGeometry(Math.max(r2, r * 0.999), r, nNoz + 0.3, 64, 1, true), new THREE.MeshStandardMaterial({ color: 0x222831, roughness: 0.6, metalness: 0.2, side: THREE.DoubleSide }));
        inter.position.y = top + (nNoz + 0.3) / 2;
        grp.add(inter);
        y = top + 0.3;
      } else {
        // 末级顶部：载荷适配器
        const pa = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.45, r, 0.9, 48), this.mats.metal);
        pa.position.y = top + 0.45;
        grp.add(pa);
        this.payloadMount.position.set(0, top + 0.9, 0);
        top += 0.9;
        y = top;
      }
      this.stageTop.push(top);
      this.inner.add(grp);
      this.stages.push(grp);
      // 尾焰
      this.addPlume(grp, b, pos, exitR, i, s.solid, s.flame, s.flameCore, s.engines);
    }
    // 助推器
    if (g.boosters) {
      const bo = g.boosters;
      const r0 = g.stages[0].diameter / 2;
      const rb = bo.diameter / 2;
      const tex = this.bodyTex('', '#e23b3b', false);
      const m = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.45 });
      for (let k = 0; k < bo.count; k++) {
        const a = (k / bo.count) * Math.PI * 2 + Math.PI / 4;
        const grp = new THREE.Group();
        const L = bo.length;
        const noz = bo.solid ? NOZS : NOZ0;
        const cx = Math.cos(a) * (r0 + rb + 0.12), cz = Math.sin(a) * (r0 + rb + 0.12);
        const body = new THREE.Mesh(new THREE.CylinderGeometry(rb, rb, L - noz, 48, 1, true), m);
        body.position.set(cx, noz + (L - noz) / 2, cz);
        grp.add(body);
        const nose = new THREE.Mesh(new THREE.LatheGeometry(ogive(rb, rb * 2.6, 24), 48), this.mats.white);
        nose.position.set(cx, L, cz);
        grp.add(nose);
        const sk = new THREE.Mesh(new THREE.CylinderGeometry(rb, rb * 1.08, noz * 0.5, 48, 1, true), this.mats.dark);
        sk.position.set(cx, noz * 0.75, cz);
        grp.add(sk);
        // 连接支杆
        for (const yy of [noz + 1.5, L - 3]) {
          const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.4, 8), this.mats.metal);
          strut.position.set(Math.cos(a) * (r0 + 0.1), yy, Math.sin(a) * (r0 + 0.1));
          strut.rotation.z = Math.PI / 2;
          strut.rotation.y = -a;
          grp.add(strut);
        }
        const pos = layout(bo.solid ? 1 : 2, rb * 0.45).map(([x, z]) => [x + cx, z + cz] as [number, number]);
        const exitR = bo.solid ? rb * 0.55 : rb * 0.4;
        for (const [ex, ez] of pos) {
          const e = makeEngine(exitR, noz * 0.9, this.mats);
          e.position.set(ex, 0, ez);
          grp.add(e);
        }
        this.inner.add(grp);
        this.boosters.push(grp);
        this.addPlume(grp, 0, pos, exitR, -1, bo.solid, bo.flame, bo.flameCore, pos.length);
      }
    }
    // 整流罩
    const f = g.fairing;
    const fr = f.diameter / 2;
    const base = this.stageTop[n - 1] - 0.9;
    const cylL = f.length * 0.5;
    const pts: THREE.Vector2[] = [new THREE.Vector2(g.stages[n - 1].diameter / 2, 0), new THREE.Vector2(fr, 0.8), new THREE.Vector2(fr, cylL)];
    for (const p of ogive(fr, f.length - cylL, 28)) pts.push(new THREE.Vector2(p.x, p.y + cylL));
    const fTex = canvasTex(1024, 512, (c, w, h) => {
      c.fillStyle = '#f5f7fa';
      c.fillRect(0, 0, w, h);
      c.fillStyle = '#0d2a5a';
      c.font = 'bold 70px Bahnschrift, Arial';
      c.textAlign = 'center';
      c.fillText('ROCKET UP', w * 0.25, h * 0.55);
      if (this.decal) c.drawImage(this.decal, w * 0.62, h * 0.18, 200, 200);
      c.fillStyle = '#e23b3b';
      c.fillRect(0, h - 40, w, 8);
    });
    for (let k = 0; k < 2; k++) {
      const half = new THREE.Mesh(
        new THREE.LatheGeometry(pts, 48, k * Math.PI, Math.PI),
        new THREE.MeshStandardMaterial({ map: fTex, roughness: 0.38, metalness: 0.05, side: THREE.DoubleSide }),
      );
      half.position.y = base;
      const grp = new THREE.Group();
      grp.add(half);
      this.inner.add(grp);
      this.fairing.push(grp);
    }
    this.inner.add(this.payloadMount);
    this.height = base + f.length;
  }

  private addPlume(parent: THREE.Group, b: number, pos: [number, number][], exitR: number, stage: number, solid: boolean, c1: string, c2: string, nEng: number) {
    const grp = new THREE.Group();
    const mats: THREE.ShaderMaterial[] = [];
    // 每台发动机：外焰 + 内核
    for (const [x, z] of pos) {
      const outer = makePlumeMat(c2, c1, 0, solid ? 0 : 1);
      const core = makePlumeMat('#ffffff', c2, 1, 0);
      outer.uniforms.r0.value = exitR * 0.95;
      core.uniforms.r0.value = exitR * 0.55;
      const mo = new THREE.Mesh(PLUME_GEO, outer);
      const mc = new THREE.Mesh(PLUME_GEO, core);
      mo.position.set(x, b - 0.05, z);
      mc.position.set(x, b - 0.05, z);
      mo.frustumCulled = mc.frustumCulled = false;
      grp.add(mo, mc);
      mats.push(outer, core);
    }
    parent.add(grp);
    this.plumes.push({ mesh: grp, mats, stage, solid, baseRadius: exitR * Math.sqrt(nEng) });
  }

  /** 更新部件显隐与尾焰 */
  update(st: { stage: number; boosters: boolean; boostersBurning: boolean; fairing: boolean; engineOn: boolean; throttle: number; ambientP: number; payload: boolean; liftoff: boolean }, time: number) {
    this.stages.forEach((g, i) => (g.visible = i >= st.stage));
    this.boosters.forEach((g) => (g.visible = st.boosters));
    this.fairing.forEach((g) => (g.visible = st.fairing));
    const expand = THREE.MathUtils.clamp(1 - Math.pow(st.ambientP / 101325, 0.25), 0, 1);
    for (const p of this.plumes) {
      const on = p.stage === -1 ? st.boostersBurning : p.stage === st.stage && st.engineOn;
      const power = on ? (p.stage === -1 ? 1 : Math.max(0.15, st.throttle)) : 0;
      p.mesh.visible = power > 0.01;
      for (let k = 0; k < p.mats.length; k++) {
        const u = p.mats[k].uniforms;
        u.time.value = time;
        u.power.value = power * (p.solid ? 1.25 : 1);
        u.expand.value = expand;
        const isCore = k % 2 === 1;
        const base = p.stage <= 0 ? 26 : 16;
        u.len.value = (isCore ? base * 0.35 : base) * (0.6 + 0.4 * power) * (1 + expand * 1.8) * (p.solid ? 1.3 : 1);
      }
    }
  }

  /** 部件在建模系中的中心点（米），用于残骸 / 卫星接续位置 */
  partCenter(kind: 'stage' | 'booster' | 'fairing' | 'payload', index: number): THREE.Vector3 {
    const v = new THREE.Vector3();
    if (kind === 'stage') v.set(0, (this.stageBase[index] + this.stageTop[index]) / 2, 0);
    else if (kind === 'booster') {
      const grp = this.boosters[index];
      if (grp) new THREE.Box3().setFromObject(grp).getCenter(v), grp.parent?.worldToLocal(v);
    } else if (kind === 'fairing') v.set(0, this.height - (this.geom?.fairing.length ?? 10) / 2, 0);
    else v.copy(this.payloadMount.position);
    return v;
  }

  /** 克隆某个部件作为独立残骸模型（局部原点移到部件中心） */
  cloneDebris(kind: 'booster' | 'stage' | 'fairing' | 'upper', index: number): THREE.Group {
    const out = new THREE.Group();
    const inner = new THREE.Group();
    inner.rotation.z = -Math.PI / 2;
    out.add(inner);
    let src: THREE.Group | undefined;
    if (kind === 'booster') src = this.boosters[index];
    else if (kind === 'stage' || kind === 'upper') src = this.stages[index];
    else if (kind === 'fairing') src = this.fairing[index];
    if (!src) return out;
    const c = src.clone(true);
    c.visible = true;
    c.traverse((o) => {
      if ((o as THREE.Mesh).material && ((o as THREE.Mesh).material as THREE.Material).type === 'ShaderMaterial') o.visible = false;
    });
    const box = new THREE.Box3().setFromObject(src);
    const center = new THREE.Vector3();
    box.getCenter(center);
    src.parent!.worldToLocal(center);
    c.position.sub(center);
    inner.add(c);
    return out;
  }
}

function layout(n: number, ring: number): [number, number][] {
  if (n <= 1) return [[0, 0]];
  if (n === 2) return [[-ring * 0.8, 0], [ring * 0.8, 0]];
  if (n === 4) return [[-ring * 0.75, -ring * 0.75], [ring * 0.75, -ring * 0.75], [-ring * 0.75, ring * 0.75], [ring * 0.75, ring * 0.75]].map(([a, b]) => [a * 0.95, b * 0.95]) as [number, number][];
  const out: [number, number][] = [];
  const outer = n === 9 ? 8 : n;
  for (let k = 0; k < outer; k++) {
    const a = (k / outer) * Math.PI * 2;
    out.push([Math.cos(a) * ring, Math.sin(a) * ring]);
  }
  if (n === 9) out.push([0, 0]);
  return out;
}

function ogive(r: number, len: number, seg: number): THREE.Vector2[] {
  const pts: THREE.Vector2[] = [];
  const rho = (r * r + len * len) / (2 * r);
  for (let i = 0; i <= seg; i++) {
    const y = (i / seg) * len;
    const x = Math.sqrt(Math.max(0, rho * rho - y * y)) + r - rho;
    pts.push(new THREE.Vector2(Math.max(0.001, x), y));
  }
  return pts;
}

function makeEngine(exitR: number, len: number, mats: Record<string, THREE.Material>) {
  const g = new THREE.Group();
  const pts: THREE.Vector2[] = [];
  const throat = exitR * 0.32;
  for (let i = 0; i <= 20; i++) {
    const t = i / 20;
    pts.push(new THREE.Vector2(throat + (exitR - throat) * Math.pow(1 - t, 1.7), t * len));
  }
  const bell = new THREE.Mesh(new THREE.LatheGeometry(pts, 40), mats.bell);
  const inside = new THREE.Mesh(new THREE.LatheGeometry(pts.map((p) => new THREE.Vector2(p.x * 0.97, p.y)), 40), mats.copper);
  g.add(bell, inside);
  const ch = new THREE.Mesh(new THREE.CylinderGeometry(throat * 1.3, throat * 1.6, len * 0.35, 20), mats.metal);
  ch.position.y = len * 1.05;
  g.add(ch);
  return g;
}
