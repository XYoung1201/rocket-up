/**
 * 三维场景总控：渲染器 / 后处理（泛光）/ 浮动原点 / 多相机模式 / 火箭·卫星·残骸·轨迹·尾烟 / 屏幕标签。
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { Telemetry, Vec3, DebrisSnap } from '@rocket-up/core';
import { eciToEcef, norm } from '@rocket-up/core';
import { store, lerpV, slerpQ } from '../net';
import { EarthSystem } from './earth';
import { RocketModel } from './rocket';
import { SatelliteModel } from './satellite';
import { LaunchSite } from './pad';
import { eciToScene, bodyQuat, KM, canvasTex } from './util';

export type CamMode = 'pad' | 'chase' | 'orbit' | 'sat';
export interface ViewOptions {
  orbit: boolean;
  trail: boolean;
  vectors: boolean;
  axes: boolean;
  target: boolean;
  labels: boolean;
  bloom: boolean;
  debris: boolean;
}

const RE = 6378.137;
const ecefScene = (v: Vec3) => new THREE.Vector3(v[0] * KM, v[2] * KM, -v[1] * KM);

export class World {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  composer: EffectComposer;
  bloom: UnrealBloomPass;
  earth: EarthSystem;
  rocket = new RocketModel();
  sat: SatelliteModel | null = null;
  satGhost = new THREE.Group();
  site: LaunchSite | null = null;
  debris = new Map<number, { obj: THREE.Group; offset: THREE.Vector3; born: number }>();
  mode: CamMode = 'pad';
  opts: ViewOptions = { orbit: true, trail: true, vectors: true, axes: false, target: true, labels: true, bloom: true, debris: true };
  // 相机球坐标（chase / orbit / sat）
  az = 0.6;
  el = 0.25;
  dist = 0.12;
  orbitDist = RE * 3.2;
  private orbitLine: THREE.Line;
  private ascentTrail: THREE.Line;
  private orbitTrail: THREE.Line;
  private ascentPts: number[] = [];
  private orbitPts: number[] = [];
  private smoke: THREE.Points;
  private smokeData: { p: THREE.Vector3; v: THREE.Vector3; born: number; life: number; size: number }[] = [];
  private labelsEl = document.getElementById('labels')!;
  private labelDivs = new Map<string, HTMLDivElement>();
  private satOffset = new THREE.Vector3();
  private satBorn = 0;
  private origin: Vec3 = [0, 0, 0];
  private lastTm: Telemetry | null = null;
  private dragging = false;
  private timeSec = 0;
  focusPos = new THREE.Vector3();

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.camera = new THREE.PerspectiveCamera(50, 1, 1e-5, 5e7);
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.65, 0.55, 0.82);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.earth = new EarthSystem(this.scene, this.renderer);
    this.scene.environment = this.makeEnv();
    this.scene.add(this.rocket.root);
    this.rocket.root.scale.setScalar(KM);

    const lineMat = (color: number, opacity: number) => new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false });
    this.orbitLine = new THREE.Line(new THREE.BufferGeometry(), lineMat(0x4ef2ff, 0.75));
    this.ascentTrail = new THREE.Line(new THREE.BufferGeometry(), lineMat(0xffb15a, 0.9));
    this.orbitTrail = new THREE.Line(new THREE.BufferGeometry(), lineMat(0x9b8cff, 0.55));
    for (const l of [this.orbitLine, this.ascentTrail, this.orbitTrail]) l.frustumCulled = false;
    this.scene.add(this.orbitLine, this.orbitTrail);
    this.earth.group.add(this.ascentTrail);

    // 尾烟粒子（ECEF 局部，随大气共转）
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(1500 * 3), 3));
    sg.setAttribute('size', new THREE.BufferAttribute(new Float32Array(1500), 1));
    sg.setAttribute('alpha', new THREE.BufferAttribute(new Float32Array(1500), 1));
    const puff = canvasTex(128, 128, (c, w, h) => {
      const g = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      g.addColorStop(0, 'rgba(255,255,255,0.9)');
      g.addColorStop(0.5, 'rgba(235,235,235,0.35)');
      g.addColorStop(1, 'rgba(220,220,220,0)');
      c.fillStyle = g;
      c.fillRect(0, 0, w, h);
    });
    this.smoke = new THREE.Points(
      sg,
      new THREE.ShaderMaterial({
        uniforms: { map: { value: puff }, scale: { value: 1 }, sunUp: { value: 1 } },
        transparent: true,
        depthWrite: false,
        vertexShader: `#include <common>
          #include <logdepthbuf_pars_vertex>
          attribute float size; attribute float alpha; varying float vA; uniform float scale;
          void main(){ vA = alpha; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_Position = projectionMatrix * mv; gl_PointSize = clamp(size * scale / -mv.z, 1.0, 900.0);
            #include <logdepthbuf_vertex>
          }`,
        fragmentShader: `#include <logdepthbuf_pars_fragment>
          uniform sampler2D map; uniform float sunUp; varying float vA;
          void main(){
            #include <logdepthbuf_fragment>
            vec4 t = texture2D(map, gl_PointCoord); gl_FragColor = vec4(vec3(0.92,0.92,0.94) * (0.25 + 0.75 * sunUp), t.a * vA); }`,
      }),
    );
    this.smoke.frustumCulled = false;
    this.earth.group.add(this.smoke);

    this.satGhost.visible = false;
    this.scene.add(this.satGhost);
    this.bindInput(canvas);
    addEventListener('resize', () => this.resize());
    this.resize();
  }

  private makeEnv() {
    const pm = new THREE.PMREMGenerator(this.renderer);
    const sc = new THREE.Scene();
    const geo = new THREE.SphereGeometry(10, 32, 16);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      vertexShader: `varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `varying vec3 vP; void main(){ float h = normalize(vP).y; vec3 c = mix(vec3(0.10,0.18,0.32), vec3(0.015,0.02,0.04), smoothstep(-0.3,0.6,h)); c += vec3(1.0,0.95,0.9)*smoothstep(0.96,1.0,normalize(vP).x)*3.0; gl_FragColor = vec4(c,1.0); }`,
    });
    sc.add(new THREE.Mesh(geo, mat));
    return pm.fromScene(sc, 0.02).texture;
  }

  resize() {
    const w = innerWidth, h = innerHeight;
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.bloom.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /* ---------------- 构型变化 ---------------- */
  rebuild() {
    const g = store.geometry, site = store.site;
    if (!g || !site) return;
    this.rocket.build(g);
    if (this.sat) this.sat.root.parent?.remove(this.sat.root);
    this.sat = new SatelliteModel(g.satellite.bus, g.satellite.wingLength, g.satellite.wingWidth);
    this.sat.setDeploy(0, 0);
    this.sat.vectors.visible = false;
    this.sat.axes.visible = false;
    this.rocket.payloadMount.add(this.sat.root);
    this.sat.root.position.set(0, g.satellite.bus[0] / 2 + 0.05, 0);
    this.sat.root.rotation.set(0, 0, Math.PI / 2); // 本体 +X 沿箭体 +Y（建模系）
    this.satGhost.clear();
    const gh = new THREE.Mesh(new THREE.BoxGeometry(...g.satellite.bus), new THREE.MeshBasicMaterial({ color: 0x4ef2ff, wireframe: true, transparent: true, opacity: 0.35 }));
    this.satGhost.add(gh);
    const ax = new THREE.AxesHelper(Math.max(...g.satellite.bus) * 1.6);
    this.satGhost.add(ax);
    this.satGhost.scale.setScalar(KM);
    if (this.site) this.site.frame.parent?.remove(this.site.frame);
    this.site = new LaunchSite(site.lat, site.lon, site.alt, this.rocket.height, g.diameter / 2, this.earth.earthUniforms.landMask.value);
    this.scene.add(this.site.frame);
    void this.earth.ready.then(() => this.site && (this.site.uniforms.landMask.value = this.earth.earthUniforms.landMask.value));
    this.debris.forEach((d) => this.scene.remove(d.obj));
    this.debris.clear();
    this.ascentPts = [];
    this.orbitPts = [];
    this.smokeData = [];
    this.satDetached = false;
    this.mode = 'pad';
  }
  private satDetached = false;

  setMode(m: CamMode) {
    this.mode = m;
    if (m === 'chase') {
      this.dist = Math.max(0.05, (this.rocket.height * 1.6) / 1000);
      this.az = 0.7;
      this.el = 0.2;
    } else if (m === 'sat') {
      this.dist = 0.022;
      this.az = 0.9;
      this.el = 0.35;
    } else if (m === 'orbit') {
      this.az = 0.3;
      this.el = 0.45;
    }
  }

  /* ---------------- 交互 ---------------- */
  private bindInput(cv: HTMLCanvasElement) {
    let lx = 0, ly = 0;
    cv.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      lx = e.clientX;
      ly = e.clientY;
      cv.setPointerCapture(e.pointerId);
    });
    cv.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - lx, dy = e.clientY - ly;
      lx = e.clientX;
      ly = e.clientY;
      if (this.mode === 'pad') this.setMode('chase');
      this.az -= dx * 0.005;
      this.el = THREE.MathUtils.clamp(this.el + dy * 0.004, -1.45, 1.45);
    });
    cv.addEventListener('pointerup', () => (this.dragging = false));
    cv.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const k = Math.exp(e.deltaY * 0.0012);
        if (this.mode === 'orbit') this.orbitDist = THREE.MathUtils.clamp(this.orbitDist * k, RE * 1.15, RE * 60);
        else {
          if (this.mode === 'pad') this.setMode('chase');
          this.dist = THREE.MathUtils.clamp(this.dist * k, 0.006, 20000);
        }
      },
      { passive: false },
    );
  }

  /* ---------------- 每帧 ---------------- */
  frame(dtReal: number) {
    this.timeSec += dtReal;
    const it = store.interp(performance.now());
    if (!it) {
      this.renderer.render(this.scene, this.camera);
      return;
    }
    const { a, b, f } = it;
    const tm = b;
    this.lastTm = tm;
    const t = a.t + (b.t - a.t) * f;
    const gmst = a.gmst + wrapDiff(b.gmst - a.gmst) * f;
    const R = b.rocket && a.rocket ? { ...b.rocket, r: lerpV(a.rocket.r, b.rocket.r, f), q: slerpQ(a.rocket.q, b.rocket.q, f) } : b.rocket;
    const S = b.sat && a.sat ? { ...b.sat, r: lerpV(a.sat.r, b.sat.r, f), q: slerpQ(a.sat.q, b.sat.q, f), qRef: slerpQ(a.sat.qRef, b.sat.qRef, f) } : b.sat;

    // 焦点（浮动原点）
    let focus: Vec3 = [0, 0, 0];
    if (this.mode === 'orbit') focus = [0, 0, 0];
    else if ((this.mode === 'sat' || !R) && S) focus = S.r;
    else if (R) focus = R.r;
    else if (S) focus = S.r;
    this.origin = focus;
    const center = eciToScene([0, 0, 0], focus);
    const sunDir = new THREE.Vector3(tm.sunEci[0], tm.sunEci[2], -tm.sunEci[1]).normalize();

    // ---- 火箭 ----
    const rk = this.rocket;
    if (R) {
      rk.root.visible = true;
      eciToScene(R.r, focus, rk.root.position);
      bodyQuat(R.q, rk.root.quaternion);
      rk.update({ ...R, liftoff: tm.phase !== 'PRELAUNCH' && tm.phase !== 'COUNTDOWN' }, this.timeSec);
      this.emitSmoke(R, gmst, dtReal, tm);
    } else rk.root.visible = false;

    // ---- 卫星 ----
    if (this.sat) {
      if (S && !this.satDetached) {
        // 分离：从火箭载荷位置接续，偏移量在 25 s 内衰减到 0
        const wp = new THREE.Vector3();
        this.sat.root.getWorldPosition(wp);
        this.scene.attach(this.sat.root);
        this.sat.root.scale.setScalar(KM);
        const simP = eciToScene(S.r, focus);
        this.satOffset.copy(wp).sub(simP);
        this.satBorn = t;
        this.satDetached = true;
        this.sat.vectors.visible = this.opts.vectors;
      }
      if (S && this.satDetached) {
        const k = Math.max(0, 1 - (t - this.satBorn) / 25);
        eciToScene(S.r, focus, this.sat.root.position).addScaledVector(this.satOffset, k);
        bodyQuat(S.q, this.sat.root.quaternion);
        this.sat.setDeploy(S.deploy, (S.sada * Math.PI) / 180);
        this.sat.setThrust(S.burning, S.rcsOn ? S.tauRcs : null, this.timeSec);
        this.sat.vectors.visible = this.opts.vectors;
        this.sat.axes.visible = this.opts.axes;
        this.sat.setVector('sun', S.illum > 0 ? S.sunBody : null);
        this.sat.setVector('nadir', S.nadirBody);
        this.sat.setVector('mag', S.bBody);
        this.sat.setVector('thrust', S.thrustBody);
        this.sat.setVector('target', S.targetBody);
        this.satGhost.visible = this.opts.target && S.mode !== 'DETUMBLE' && S.mode !== 'OFF';
        this.satGhost.position.copy(this.sat.root.position);
        bodyQuat(S.qRef, this.satGhost.quaternion);
      }
    }

    // ---- 残骸 ----
    this.updateDebris(tm.debris, b, a, f, focus, t);

    // ---- 地球 / 天空 / 发射场 ----
    const moon = eciToScene(tm.moonEci, focus);
    const camAlt = this.camera.position.distanceTo(center) - RE;
    this.site?.update(center, gmst, sunDir, t, camAlt);

    // ---- 轨迹 ----
    this.updatePaths(center, R?.r ?? null, S?.r ?? null, gmst, tm);

    // ---- 相机 ----
    this.updateCamera(R, S, center, focus, dtReal);
    const camAlt2 = this.camera.position.distanceTo(center) - RE;
    this.earth.update(center, gmst, sunDir, moon, this.camera, camAlt2, t);
    (this.smoke.material as THREE.ShaderMaterial).uniforms.scale.value = innerHeight / (2 * Math.tan((this.camera.fov * Math.PI) / 360));
    (this.smoke.material as THREE.ShaderMaterial).uniforms.sunUp.value = THREE.MathUtils.clamp(sunDir.dot(this.camera.position.clone().sub(center).normalize()) * 3 + 0.4, 0.05, 1);
    this.camera.near = camAlt2 < 50 ? 2e-5 : 1e-3;
    this.camera.updateProjectionMatrix();
    this.bloom.enabled = this.opts.bloom;
    // 低空明亮天空下减弱泛光，避免整体发白；进入太空后恢复
    const sp = THREE.MathUtils.smoothstep(camAlt2, 4, 80);
    this.bloom.strength = THREE.MathUtils.lerp(0.22, 0.65, sp);
    this.bloom.threshold = THREE.MathUtils.lerp(0.97, 0.82, sp);
    this.renderer.toneMappingExposure = camAlt2 < 30 ? 0.95 : 1.1;
    this.composer.render();
    this.updateLabels(tm, focus, center);
  }

  private updateCamera(R: Telemetry['rocket'], S: Telemetry['sat'], center: THREE.Vector3, focus: Vec3, dt: number) {
    const cam = this.camera;
    if (this.mode === 'pad' && this.site && R) {
      // 发射场固定机位，镜头跟踪火箭
      const p = new THREE.Vector3(420, 35, 520);
      this.site.enu.localToWorld(p);
      cam.position.copy(p);
      const tgt = this.rocket.root.position.clone();
      const up = tgt.clone().sub(center).normalize();
      const look = tgt.clone().addScaledVector(up, Math.min(this.rocket.height * 0.5, 60) * KM);
      cam.up.copy(up);
      cam.lookAt(look);
      const d = cam.position.distanceTo(look);
      cam.fov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(2 * Math.atan(((this.rocket.height * 1.6) * KM) / d / 2)), 1.2, 45);
      cam.updateProjectionMatrix();
      this.focusPos.copy(look);
      return;
    }
    cam.fov = THREE.MathUtils.lerp(cam.fov, 50, Math.min(1, dt * 3));
    if (this.mode === 'orbit') {
      const d = this.orbitDist;
      cam.position.set(Math.cos(this.el) * Math.cos(this.az) * d, Math.sin(this.el) * d, Math.cos(this.el) * Math.sin(this.az) * d).add(center);
      cam.up.set(0, 1, 0);
      cam.lookAt(center);
      this.focusPos.copy(center);
      return;
    }
    // 追随：以当地垂线为上方向、速度方向为前方向的局部系
    const obj = this.mode === 'sat' && S ? this.sat!.root : R ? this.rocket.root : S ? this.sat!.root : null;
    const vel = this.mode === 'sat' && S ? S.v : R ? R.v : S ? S.v : [1, 0, 0];
    if (!obj) return;
    const tgt = obj.position.clone();
    if (obj === this.rocket.root) {
      const ax = new THREE.Vector3(1, 0, 0).applyQuaternion(obj.quaternion);
      const stageMid = this.rocket.stageBase.length ? (this.rocket.stageBase[this.lastTm?.rocket?.stage ?? 0] + this.rocket.height) / 2 : 20;
      tgt.addScaledVector(ax, stageMid * KM);
    }
    const up = tgt.clone().sub(center).normalize();
    let fwd = new THREE.Vector3(vel[0], vel[2], -vel[1]);
    fwd.addScaledVector(up, -fwd.dot(up));
    if (fwd.lengthSq() < 1e-9) fwd = new THREE.Vector3(1, 0, 0).addScaledVector(up, -up.x);
    fwd.normalize();
    const right = new THREE.Vector3().crossVectors(fwd, up).normalize();
    const d = this.dist;
    const off = new THREE.Vector3()
      .addScaledVector(fwd, Math.cos(this.el) * Math.cos(this.az) * d)
      .addScaledVector(right, Math.cos(this.el) * Math.sin(this.az) * d)
      .addScaledVector(up, Math.sin(this.el) * d);
    cam.position.copy(tgt).add(off);
    // 不钻入地表
    const minR = RE + 0.003;
    const rc = cam.position.clone().sub(center);
    if (rc.length() < minR) cam.position.copy(center).addScaledVector(rc.normalize(), minR);
    cam.up.copy(up);
    cam.lookAt(tgt);
    this.focusPos.copy(tgt);
    void focus;
  }

  private emitSmoke(R: NonNullable<Telemetry['rocket']>, gmst: number, dt: number, tm: Telemetry) {
    const live = tm.phase === 'ASCENT' && R.alt < 40000 && (R.engineOn || R.boostersBurning);
    const pre = tm.phase === 'COUNTDOWN' && R.engineOn;
    const now = this.timeSec;
    if ((live || pre) && dt > 0) {
      const ecef = eciToEcef(R.r, gmst);
      const p0 = ecefScene(ecef);
      const n = Math.min(10, Math.ceil(dt * (R.alt < 5000 ? 140 : 60)));
      const up = p0.clone().normalize();
      for (let i = 0; i < n && this.smokeData.length < 1500; i++) {
        const spread = R.alt < 300 ? 0.06 : 0.012;
        const v = new THREE.Vector3((Math.random() - 0.5) * spread, (Math.random() - 0.5) * spread, (Math.random() - 0.5) * spread);
        if (R.alt < 300) v.addScaledVector(up, -0.01); // 导流槽排出
        this.smokeData.push({ p: p0.clone().addScaledVector(up, -0.01 * Math.random()), v, born: now, life: R.alt < 3000 ? 28 : 14, size: (R.alt < 3000 ? 0.05 : 0.09) * (R.boostersBurning ? 1.6 : 1) });
      }
    }
    // 更新
    const pos = this.smoke.geometry.getAttribute('position') as THREE.BufferAttribute;
    const size = this.smoke.geometry.getAttribute('size') as THREE.BufferAttribute;
    const alpha = this.smoke.geometry.getAttribute('alpha') as THREE.BufferAttribute;
    this.smokeData = this.smokeData.filter((s) => now - s.born < s.life);
    for (let i = 0; i < 1500; i++) {
      const s = this.smokeData[i];
      if (!s) {
        alpha.setX(i, 0);
        continue;
      }
      const age = (now - s.born) / s.life;
      s.p.addScaledVector(s.v, dt * 0.25);
      s.v.multiplyScalar(1 - dt * 0.5);
      pos.setXYZ(i, s.p.x, s.p.y, s.p.z);
      size.setX(i, s.size * (1 + age * 6));
      alpha.setX(i, (1 - age) * 0.55 * Math.min(1, age * 20));
    }
    pos.needsUpdate = size.needsUpdate = alpha.needsUpdate = true;
  }

  private updateDebris(list: DebrisSnap[], b: Telemetry, a: Telemetry, f: number, focus: Vec3, t: number) {
    const seen = new Set<number>();
    for (const d of list) {
      seen.add(d.id);
      let e = this.debris.get(d.id);
      if (!e) {
        const obj = this.rocket.cloneDebris(d.kind, d.index);
        obj.scale.setScalar(KM);
        this.scene.add(obj);
        // 接续位置：部件当前世界坐标 − 残骸仿真坐标
        const wp = new THREE.Vector3();
        const src = d.kind === 'booster' ? this.rocket.boosters[d.index] : d.kind === 'fairing' ? this.rocket.fairing[d.index] : this.rocket.stages[d.index];
        if (src) new THREE.Box3().setFromObject(src).getCenter(wp);
        const off = src ? wp.sub(eciToScene(d.r, focus)) : new THREE.Vector3();
        if (off.length() > 1) off.set(0, 0, 0);
        e = { obj, offset: off, born: t };
        this.debris.set(d.id, e);
      }
      const prev = a.debris.find((x) => x.id === d.id);
      const r = prev ? lerpV(prev.r, d.r, f) : d.r;
      const q = prev ? slerpQ(prev.q, d.q, f) : d.q;
      const k = Math.max(0, 1 - (t - e.born) / 20);
      eciToScene(r, focus, e.obj.position).addScaledVector(e.offset, k);
      bodyQuat(q, e.obj.quaternion);
      e.obj.visible = d.alive && this.opts.debris && (d.kind !== 'upper' || !b.rocket);
      if (d.kind === 'upper') e.obj.visible = d.alive && this.opts.debris;
    }
    for (const [id, e] of this.debris) if (!seen.has(id)) (this.scene.remove(e.obj), this.debris.delete(id));
  }

  private updatePaths(center: THREE.Vector3, rr: Vec3 | null, sr: Vec3 | null, gmst: number, tm: Telemetry) {
    // 上升段地固轨迹
    if (rr && tm.phase !== 'PRELAUNCH' && tm.phase !== 'COUNTDOWN' && !sr) {
      const e = ecefScene(eciToEcef(rr, gmst));
      const n = this.ascentPts.length;
      if (n < 3 || Math.hypot(e.x - this.ascentPts[n - 3], e.y - this.ascentPts[n - 2], e.z - this.ascentPts[n - 1]) > 0.05) {
        this.ascentPts.push(e.x, e.y, e.z);
        this.ascentTrail.geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.ascentPts, 3));
      }
    }
    this.ascentTrail.visible = this.opts.trail && this.ascentPts.length > 6;
    // 在轨惯性轨迹
    if (sr) {
      const p = new THREE.Vector3(sr[0] * KM, sr[2] * KM, -sr[1] * KM);
      const n = this.orbitPts.length;
      if (n < 3 || Math.hypot(p.x - this.orbitPts[n - 3], p.y - this.orbitPts[n - 2], p.z - this.orbitPts[n - 1]) > 15) {
        this.orbitPts.push(p.x, p.y, p.z);
        if (this.orbitPts.length > 3 * 1500) this.orbitPts.splice(0, 3);
        this.orbitTrail.geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.orbitPts, 3));
      }
    }
    this.orbitTrail.position.copy(center);
    this.orbitTrail.visible = this.opts.trail && this.orbitPts.length > 6;
    // 预测轨道
    this.orbitLine.position.copy(center);
    this.orbitLine.visible = this.opts.orbit && store.orbitPath.length > 2 && tm.phase !== 'PRELAUNCH';
  }

  setOrbitPath(path: Vec3[]) {
    const arr: number[] = [];
    for (const p of path) arr.push(p[0] * KM, p[2] * KM, -p[1] * KM);
    this.orbitLine.geometry.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    this.orbitLine.geometry.computeBoundingSphere();
  }

  private updateLabels(tm: Telemetry, focus: Vec3, center: THREE.Vector3) {
    const want = new Map<string, { text: string; pos: THREE.Vector3; cls: string }>();
    if (this.opts.labels) {
      if (tm.rocket && this.mode === 'orbit') want.set('rocket', { text: '运载火箭', pos: this.rocket.root.position.clone(), cls: '' });
      if (tm.sat && this.sat && (this.mode === 'orbit' || this.camera.position.distanceTo(this.sat.root.position) > 2)) want.set('sat', { text: '卫星', pos: this.sat.root.position.clone(), cls: '' });
      for (const d of tm.debris) {
        if (!d.alive || !this.opts.debris) continue;
        const e = this.debris.get(d.id);
        if (!e) continue;
        const dist = this.camera.position.distanceTo(e.obj.position);
        if (dist > 0.4 && dist < 3000) want.set(`d${d.id}`, { text: debrisName(d), pos: e.obj.position.clone(), cls: 'debris' });
      }
      if (this.mode === 'orbit') {
        for (const s of tm.stations) {
          const ecef: Vec3 = [Math.cos((s.lat * Math.PI) / 180) * Math.cos((s.lon * Math.PI) / 180), Math.cos((s.lat * Math.PI) / 180) * Math.sin((s.lon * Math.PI) / 180), Math.sin((s.lat * Math.PI) / 180)];
          const p = new THREE.Vector3(ecef[0], ecef[2], -ecef[1]).multiplyScalar(RE).applyAxisAngle(new THREE.Vector3(0, 1, 0), tm.gmst).add(center);
          if (p.clone().sub(center).dot(this.camera.position.clone().sub(p)) > 0) want.set(`st${s.id}`, { text: `${s.name}${s.visible ? ' ●' : ''}`, pos: p, cls: 'station' });
        }
      }
    }
    for (const [k, div] of this.labelDivs) if (!want.has(k)) (div.remove(), this.labelDivs.delete(k));
    for (const [k, w] of want) {
      let div = this.labelDivs.get(k);
      if (!div) {
        div = document.createElement('div');
        div.className = `lbl ${w.cls}`;
        this.labelsEl.appendChild(div);
        this.labelDivs.set(k, div);
      }
      const p = w.pos.project(this.camera);
      if (p.z > 1 || p.z < -1) {
        div.style.display = 'none';
        continue;
      }
      div.style.display = '';
      div.textContent = w.text;
      div.style.left = `${((p.x + 1) / 2) * innerWidth}px`;
      div.style.top = `${((1 - p.y) / 2) * innerHeight}px`;
    }
    void focus;
  }
}

function debrisName(d: DebrisSnap) {
  return d.kind === 'booster' ? `助推器 ${d.index + 1}` : d.kind === 'fairing' ? `整流罩 ${d.index ? 'B' : 'A'}` : d.kind === 'upper' ? '末级' : `${d.index + 1} 级残骸`;
}
function wrapDiff(d: number) {
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
}
export { norm };
