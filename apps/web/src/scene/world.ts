/** 以观察对象为浮动原点。三维模型用米建模，渲染场景统一以 km 为单位。 */
import * as THREE from 'three';
import { FramePipeline } from './pipeline';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { Telemetry, Vec3, DebrisSnap, SatSnap } from '@rocket-up/core';
import { DEG, ecefToEci, ecefToGeodetic, eciToEcef, geodeticToEcef, norm } from '@rocket-up/core';
import { store, lerpV, slerpQ, hermiteR } from '../net';
import { EarthSystem, cameraAltitude, planetOccludes, R as RE } from './earth';
import { RocketModel } from './rocket';
import { SatelliteModel, type Craft } from './satellite';
import { ShipLayer, buildCraft } from './ships';
import { LaunchSite } from './pad';
import { FlightCamera } from './camera';
import { eciToScene, bodyQuat, eciDir, KM } from './util';
import { SolarView, type SolarLabel } from './solar';
import { disposeModels } from './hardware';
import { ease } from './kinematics';
import { LaunchCloudPass, marchScale } from './volume';
import { FlightTrail } from './history';
import { ExhaustTrail } from './wake';
import { releaseGas } from './release';
import { CompanionLayer } from './companions';
import { ReturningCore } from './returning';
import { StormEffects, storm } from './storm';
import { Blast } from './blast';
import { ReentryGlow } from './reentry';
import { ClimateModel } from '../ui/climate';

export type { CamMode } from './camera';
export interface ViewOptions {
  orbit: boolean;
  trail: boolean;
  vectors: boolean;
  axes: boolean;
  target: boolean;
  labels: boolean;
  bloom: boolean;
  debris: boolean;
  digital: boolean;
  shadows: boolean;
  clouds: boolean;
}

const ecefScene = (v: Vec3) => new THREE.Vector3(v[0] * KM, v[2] * KM, -v[1] * KM);

export class World extends FlightCamera {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  private pipeline: FramePipeline;
  earth: EarthSystem;
  rocket = new RocketModel();
  sat: Craft | null = null;
  readonly ships: ShipLayer;
  satGhost = new THREE.Group();
  site: LaunchSite | null = null;
  debris = new Map<number, ReturnType<RocketModel['cloneDebris']> & { offset: THREE.Vector3; born: number }>();
  opts: ViewOptions = {
    orbit: true,
    trail: true,
    vectors: false,
    axes: false,
    target: false,
    labels: true,
    bloom: true,
    debris: true,
    digital: false,
    shadows: true,
    clouds: true,
  };
  private orbitLine: THREE.Line;
  readonly climate = new ClimateModel();
  readonly storm = new StormEffects();
  readonly blast = new Blast();
  /** 芯一级着陆失败，可能与主箭坠地同时出现 */
  readonly coreBlast = new Blast();
  private fireLight = new THREE.PointLight(0xffa04c, 0, 1.2, 1.7);
  readonly entry = new ReentryGlow();
  /** 爆炸声的触发回调，参数为到相机的距离 m */
  onBlast: (distance: number) => void = () => {};
  /** 卫星解体后遥测不再下传星体，用最后的状态维持取景 */
  private lost: SatSnap | null = null;
  /** 箭体落点，地固系 m */
  private wreck: Vec3 | null = null;
  private wreckNear = false;
  /** 相机处的雨声与风声强度 0..1 */
  rainLevel = 0;
  windLevel = 0;
  private eye = new THREE.Vector3();
  private companions = new CompanionLayer();
  readonly core: ReturningCore;
  private coreTrail: THREE.Line<FlightTrail>;
  private ascentTrail: THREE.Line<FlightTrail>;
  private orbitTrail: THREE.Line<FlightTrail>;
  private clouds = new LaunchCloudPass();
  private exhaustTrail = new ExhaustTrail(this.clouds.texture);
  private engineLight = new THREE.PointLight(0xff8b36, 0, 0.022, 1.35);
  private labelsEl = document.getElementById('labels')!;
  private pixels = new THREE.Vector2();
  private lastCrop = new THREE.Vector4(-1, -1, -1, -1);
  private labelDivs = new Map<string, HTMLDivElement>();
  private solar: SolarView | null = null;
  /** 空闲时提前创建太阳系场景并开始加载行星贴图，首次切换机位即可显示完整画面 */
  private solarWarm = setTimeout(() => (this.solar ??= new SolarView()), 6000);
  private solarLabels: SolarLabel[] = [];
  private previousTime: number | null = null;
  private satDetached = false;
  private assemblyKey = '';
  private idle = 0;
  private cold = true;
  /** 分离排气只存在约一秒。保留一份隐藏实例，其着色器不会在每次分离后被释放重编译。 */
  private gasKeeper: THREE.Mesh | null = null;

  constructor(canvas: HTMLCanvasElement) {
    super(canvas);
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      logarithmicDepthBuffer: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    const samples = Math.min(this.renderer.capabilities.maxSamples, devicePixelRatio > 1.4 ? 2 : 4);
    this.pipeline = new FramePipeline(this.renderer, samples, this.clouds);
    this.earth = new EarthSystem(this.scene, this.renderer, this.clouds.texture);
    const pm = new THREE.PMREMGenerator(this.renderer);
    const studio = new RoomEnvironment();
    this.scene.environment = pm.fromScene(studio, 0.04).texture;
    studio.dispose();
    pm.dispose();
    this.scene.add(this.rocket.root, this.satGhost, this.engineLight, this.storm.group, this.blast.frame, this.coreBlast.frame, this.entry.group, this.fireLight);
    this.core = new ReturningCore(this.scene);
    this.ships = new ShipLayer(this.scene);
    this.ships.earthMap = this.earth.earthUniforms.dayMap;
    this.earth.onMoonMap = (map) => this.ships.setMoonMap(map);
    this.floor = this.ships.floor;
    this.satGhost.visible = false;
    this.rocket.root.scale.setScalar(KM);
    const lineMat = (color: number, opacity: number) =>
      new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false });
    this.orbitLine = new THREE.Line(new THREE.BufferGeometry(), lineMat(0x4ef2ff, 0.86));
    this.ascentTrail = new THREE.Line(new FlightTrail(32768, 0.095), lineMat(0xffb15a, 0.91));
    this.orbitTrail = new THREE.Line(new FlightTrail(1500, 15), lineMat(0x9b8cff, 0.64));
    this.coreTrail = new THREE.Line(new FlightTrail(8192, 0.095), lineMat(0x6cdbb1, 0.9));
    for (const l of [this.orbitLine, this.ascentTrail, this.orbitTrail, this.coreTrail]) l.frustumCulled = false;
    this.scene.add(this.orbitLine, this.orbitTrail, this.companions.group);
    this.earth.group.add(this.ascentTrail, this.coreTrail, this.exhaustTrail.mesh);
  }

  private fitCanvas() {
    const bounds = this.crop;
    const ratio = Math.min(devicePixelRatio, 1.75);
    const changed = ratio !== this.renderer.getPixelRatio();
    if (!changed && this.lastCrop.equals(bounds)) return;
    if (changed) {
      this.renderer.setPixelRatio(ratio);
    }
    if (changed || bounds.z !== this.lastCrop.z || bounds.w !== this.lastCrop.w) {
      this.renderer.setSize(bounds.z, bounds.w, false);
      const pixels = this.renderer.getDrawingBufferSize(this.pixels);
      const scale = marchScale(ratio);
      this.pipeline.setSize(pixels.x, pixels.y, scale);
      this.earth.setSize(pixels.x, pixels.y, scale);
    }
    for (const el of [this.renderer.domElement, this.labelsEl]) {
      el.style.left = bounds.x + 'px';
      el.style.top = bounds.y + 'px';
      el.style.width = bounds.z + 'px';
      el.style.height = bounds.w + 'px';
    }
    this.lastCrop.copy(bounds);
  }

  rebuild() {
    const g = store.geometry,
      site = store.site;
    if (!g || !site) return;
    this.debris.forEach((d) => this.dropDebris(d));
    this.debris.clear();
    this.core.release(this.rocket);
    this.ships.reset(this.sat);
    // 仅更改时刻、目标轨道、环境或复位任务时，复用已上传的部件与贴图。
    const geometryKey = JSON.stringify([site, store.config!.siteId, g]);
    if (!this.sat || !this.site || this.assemblyKey !== geometryKey) {
      this.sat?.root.removeFromParent();
      this.site?.frame.removeFromParent();
      disposeModels(
        this.rocket.inner,
        this.satGhost,
        ...(this.sat ? [this.sat.root] : []),
        ...(this.site ? [this.site.frame] : []),
      );
      this.rocket.build(g);
      this.sat = buildCraft(g);
      this.satGhost.clear();
      const box = new THREE.BoxGeometry(...g.satellite.bus);
      const ghost = new THREE.LineSegments(
        new THREE.EdgesGeometry(box),
        new THREE.LineBasicMaterial({ color: 0x4ef2ff, transparent: true, opacity: 0.45, depthWrite: false }),
      );
      box.dispose();
      this.satGhost.add(ghost, new THREE.AxesHelper(Math.max(...g.satellite.bus) * 1.62));
      this.satGhost.scale.setScalar(KM);
      this.site = new LaunchSite(
        site.lat,
        site.lon,
        site.alt,
        store.config!.siteId,
        this.rocket.height,
        g,
        this.earth.earthUniforms,
      );
      this.scene.add(this.site.frame);
      this.assemblyKey = geometryKey;
      if (!this.gasKeeper) {
        this.gasKeeper = releaseGas(g, 'fairing', 0, 0)!;
        this.gasKeeper.visible = false;
        this.gasKeeper.scale.setScalar(KM);
        this.scene.add(this.gasKeeper);
      }
      this.cold = true;
    }
    this.sat.setDeploy(0, 0);
    this.sat.setThrust(false, null, 0);
    this.sat.root.visible = true;
    this.sat.root.scale.setScalar(1);
    this.sat.vectors.visible = this.sat.axes.visible = false;
    this.rocket.payloadMount.add(this.sat.root);
    this.sat.root.position.set(0, g.satellite.bus[0] / 2 + 0.06, 0);
    this.sat.root.rotation.set(0, 0, Math.PI / 2);
    this.satGhost.visible = false;
    this.ascentTrail.geometry.reset();
    this.coreTrail.geometry.reset();
    this.exhaustTrail.reset();
    this.orbitTrail.geometry.reset();
    this.moonTrail = false;
    this.previousTime = null;
    this.satDetached = false;
    this.lost = null;
    this.wreck = null;
    this.blast.stop();
    this.coreBlast.stop();
    this.entry.reset();
    this.sat.setWings(true);
    this.idle = 0;
    this.resetCamera();
  }

  private shape = '';
  private rewind() {
    const { mode } = this;
    this.rebuild();
    this.setMode(mode);
  }
  /** 时间倒退后，按记录重画这一刻之前的航迹 */
  private retrace(frames: Telemetry[], t: number) {
    this.ascentTrail.geometry.reset();
    this.coreTrail.geometry.reset();
    this.orbitTrail.geometry.reset();
    for (const x of frames) {
      if (x.t >= t) break;
      if (x.phase === 'COUNTDOWN') continue;
      if (x.rocket && !x.sat) this.ascentTrail.geometry.append(ecefScene(eciToEcef(x.rocket.r, x.gmst)));
      if (x.recovery?.active && !x.recovery.landed) this.coreTrail.geometry.append(ecefScene(eciToEcef(x.recovery.r, x.gmst)));
      if (x.sat) this.orbitTrail.geometry.append(eciDir(x.lunar ? x.lunar.r : x.sat.r).multiplyScalar(KM));
    }
  }

  /** 下一帧绘制完成后回调一次，用于截图。 */
  capture: ((canvas: HTMLCanvasElement) => void) | null = null;

  frame(dtReal: number) {
    const it = store.interp(performance.now());
    if (!it || !this.site || !this.sat) return;
    const { a, b, f } = it;
    const tm = f < 1 ? a : b;
    const t = THREE.MathUtils.lerp(a.t, b.t, f);
    const gmst = a.gmst + wrapDiff(b.gmst - a.gmst) * f;
    const delta = this.previousTime === null ? -1 : t - this.previousTime;
    // 回放往回拖时，已分离的部件要装回去。
    const shape = [!!tm.sat, !!tm.capsule, tm.capsule?.phase === 'LANDED', !!tm.lunar?.separated, tm.lunar?.phase === 'LANDED', !!tm.recovery?.active, !!tm.recovery?.landed, !!tm.breakup, !!tm.sat?.reentry?.wings].join();
    if (this.previousTime !== null && delta < 0 && shape !== this.shape) this.rewind();
    this.shape = shape;
    if (store.replay && delta < 0) this.retrace(store.replay.frames, t);
    this.previousTime = t;
    if (tm.phase === 'PRELAUNCH' && store.running) this.idle += dtReal;
    let R =
      b.rocket && a.rocket
        ? {
            ...tm.rocket!,
            r: hermiteR(a.rocket.r, a.rocket.v, b.rocket.r, b.rocket.v, b.t - a.t, f),
            q: slerpQ(a.rocket.q, b.rocket.q, f),
            v: lerpV(a.rocket.v, b.rocket.v, f),
            alt: THREE.MathUtils.lerp(a.rocket.alt, b.rocket.alt, f),
            ambientP: THREE.MathUtils.lerp(a.rocket.ambientP, b.rocket.ambientP, f),
            throttle: THREE.MathUtils.lerp(a.rocket.throttle, b.rocket.throttle, f),
            mach: THREE.MathUtils.lerp(a.rocket.mach, b.rocket.mach, f),
            boosterProp: THREE.MathUtils.lerp(a.rocket.boosterProp, b.rocket.boosterProp, f),
          }
        : tm.rocket;
    const live =
      b.sat && a.sat
        ? {
            ...tm.sat!,
            r: hermiteR(a.sat.r, a.sat.v, b.sat.r, b.sat.v, b.t - a.t, f),
            q: slerpQ(a.sat.q, b.sat.q, f),
            qRef: slerpQ(a.sat.qRef, b.sat.qRef, f),
            v: lerpV(a.sat.v, b.sat.v, f),
            deploy: THREE.MathUtils.lerp(a.sat.deploy, b.sat.deploy, f),
            sada: THREE.MathUtils.lerp(a.sat.sada, b.sat.sada, f),
          }
        : tm.sat;
    // 坠地后箭体随地球自转，落点固定在地面。
    if (tm.breakup?.kind === 'rocket' && R) {
      this.wreck ??= this.impactPoint(R.r, gmst);
      R = { ...R, r: ecefToEci(this.wreck, gmst) };
    }
    const broken = tm.breakup?.kind === 'satellite';
    if (live) this.lost = live;
    const S = live ?? (broken ? this.lost : null);
    const C =
      b.recovery?.active && a.recovery?.active
        ? {
            ...tm.recovery!,
            r: hermiteR(a.recovery.r, a.recovery.v, b.recovery.r, b.recovery.v, b.t - a.t, f),
            q: slerpQ(a.recovery.q, b.recovery.q, f),
            v: lerpV(a.recovery.v, b.recovery.v, f),
            alt: THREE.MathUtils.lerp(a.recovery.alt, b.recovery.alt, f),
            throttle: THREE.MathUtils.lerp(a.recovery.throttle, b.recovery.throttle, f),
            grid: THREE.MathUtils.lerp(a.recovery.grid, b.recovery.grid, f),
            legs: THREE.MathUtils.lerp(a.recovery.legs, b.recovery.legs, f),
            gridDefl: tm.recovery!.gridDefl.map((_, i) => THREE.MathUtils.lerp(a.recovery!.gridDefl[i], b.recovery!.gridDefl[i], f)),
          }
        : tm.recovery;
    if (this.core.prepare(C)) this.cold = true;
    const recovery = this.mode === 'core' || this.mode === 'landing';
    if (recovery && !(C && (C.active || this.mode === 'landing'))) this.setMode(S ? 'sat' : 'pad');
    const focus: Vec3 =
      this.mode === 'orbit'
        ? [0, 0, 0]
        : this.mode === 'core'
          ? C!.r
          : this.mode === 'landing'
            ? siteEci(C!.site, gmst)
            : (S?.r ?? R?.r ?? [0, 0, 0]);
    const center = eciToScene([0, 0, 0], focus);
    if (this.ships.prepare(a, b, tm, f, t, focus)) this.cold = true;
    const { lunar, capsule } = this.ships;
    this.gravity = this.ships.gravity;
    /** 返回舱坠地或着陆器撞月 */
    const crushed = broken && (capsule?.phase === 'FAILED' || lunar?.phase === 'FAILED');
    const sunDir = eciDir(tm.sunEci).normalize();
    const rk = this.rocket;
    const sat = this.sat;
    const age = (kind: DebrisSnap['kind']) => t - (tm.debris.find((d) => d.kind === kind)?.release?.t ?? -Infinity);
    const clean = document.body.classList.contains('ui-hidden');
    const lift = R ? Math.max(0, R.alt - store.site!.alt - 0.5) : Infinity;
    rk.root.visible = !!R && this.mode !== 'orbit';
    this.engineLight.intensity = 0;
    if (R) {
      eciToScene(R.r, focus, rk.root.position);
      bodyQuat(R.q, rk.root.quaternion);
      rk.update(R, t);
      rk.payloadMount.visible = !R.fairing || this.mode === 'sat';
      if (this.mode === 'sat') rk.fairing.forEach((half) => (half.visible = false));
      if (R.engineOn && this.mode !== 'orbit') {
        const h = rk.stageBase[R.stage];
        const light = this.engineLight;
        const dusk = 1 - ease(sunDir.dot(center.clone().normalize().negate()), -0.09, 0.13);
        const start = ease(lift, 0, 22) * (1 - ease(lift, 270, 1300));
        light.position.set(h - 2.6 - start * 4.85, 0, 0);
        const contact = (1 - ease(lift, 4, 52)) * (R.stage === 0 ? 1 : 0);
        const surge = 1 + 0.54 * Math.exp(-Math.pow((t - 0.14) / 0.18, 2)) + 0.36 * Math.exp(-Math.pow((t + 2.58) / 0.21, 2));
        light.distance = 0.024 + contact * 0.035 + start * (0.047 + 0.13 * dusk);
        rk.root.localToWorld(this.engineLight.position);
        this.engineLight.color.set(rk.geom.stages[R.stage].fuel === 'hydrolox' && !R.boostersBurning ? 0x91bfff : 0xff953f);
        // 场景长度单位为 km。点光源在 0.01 的衰减下界内仍需保持足够的反照。
        this.engineLight.intensity =
          (0.037 + 0.045 * contact) * R.throttle * (1 + 0.073 * Math.sin(t * 57)) * (R.boostersBurning ? 1.93 : 1) * surge;
      }
    }
    if (S) {
      if (!this.satDetached) {
        this.releasePayload(sat, t - age('upper'));
        this.scene.add(sat.root);
        sat.root.scale.setScalar(KM);
        this.satDetached = true;
      }
      eciToScene(S.r, focus, sat.root.position);
      bodyQuat(S.q, sat.root.quaternion);
      sat.root.visible = this.mode !== 'orbit' && !(broken && this.entry.age > 0.12) && !crushed;
      sat.setWings(!S.reentry?.wings && !broken);
      sat.setDeploy(S.deploy, (S.sada * Math.PI) / 180);
      sat.setThrust(S.burning, S.rcsOn ? S.tauRcs : null, t);
      if (sat instanceof SatelliteModel) sat.setIon(S.cont?.phase === 'FIRE' ? 0.5 + 0.5 * THREE.MathUtils.clamp((Math.log10(S.cont.acc) + 5) / 3.5, 0, 1) : 0, t);
      this.ships.pose(sat, S, a, b, f, focus, center, t, delta > 0 ? Math.min(dtReal, 0.1) : 0);
      sat.vectors.visible = this.opts.vectors && !clean;
      sat.axes.visible = this.opts.axes && !clean;
      sat.setVector('sun', S.illum > 0 ? S.sunBody : null);
      sat.setVector('nadir', S.nadirBody);
      sat.setVector('mag', S.bBody);
      sat.setVector('thrust', S.thrustBody);
      sat.setVector('target', S.targetBody);
      this.satGhost.visible = !clean && this.opts.target && S.mode !== 'DETUMBLE' && S.mode !== 'OFF' && sat.root.visible && !capsule && !(lunar && lunar.phase !== 'ORBIT');
      this.satGhost.position.copy(sat.root.position);
      bodyQuat(S.qRef, this.satGhost.quaternion);
    }
    const padTime = tm.phase === 'PRELAUNCH' ? Math.min(t, -30) : t;
    this.site.update(center, gmst, sunDir, padTime, t + this.idle, this.opts.clouds, R?.engineOn ? R.throttle : 0, lift);
    // 地月转移进入近月段（距月心 < 7 万 km）时，轨道视角改为绕月心环视。
    const X = tm.transfer;
    // 转移飞行中未手动缩放时，轨道视角自动拉远，让航天器（及月球）留在画面里。
    if (X && X.stage !== 'parking' && this.mode === 'orbit' && !this.manual && !(X.moonKm !== null && X.moonKm < 70000)) {
      const obj = S ?? R;
      const far = Math.max(obj ? Math.hypot(...obj.r) / 1000 : 0, X.kind === 'moon' ? Math.hypot(...tm.moonEci) / 1000 * 0.6 : 0);
      const want = THREE.MathUtils.clamp(far * 2.6, RE * 3.42, RE * 900);
      this.orbitDist += (want - this.orbitDist) * Math.min(1, dtReal * 1.5);
    }
    if (lunar || (X?.kind === 'moon' && X.moonKm !== null && X.moonKm < 70000)) {
      const mp = this.ships.view.center.clone();
      const range = lunar ? Math.hypot(...lunar.r) / 1000 : X!.moonKm!;
      if (!this.orbitPivot) {
        this.orbitPivot = { pos: mp, radius: this.ships.body.radius / 1000 };
        this.orbitDist = Math.min(this.orbitDist, Math.max((this.ships.body.radius / 1000) * 3.7, range * 1.6));
      } else this.orbitPivot.pos.copy(mp);
    } else if (this.orbitPivot) {
      this.orbitPivot = null;
      this.orbitDist = Math.max(this.orbitDist, RE * 1.2);
    }
    if (this.mode === 'core' || this.mode === 'landing') {
      this.followCore(C!, this.core, rk, focus, center, gmst, dtReal, this.coreBlast);
      // 上升段主箭已在数百公里外，近景的装配体积和尾迹都不参与本机位。
      this.satGhost.visible = false;
    } else this.follow(this.site, rk, sat, R, S, center, dtReal, t, delta, age('booster'), age('fairing'));
    if (this.wreck && R && !recovery && this.mode !== 'orbit' && this.mode !== 'solar') this.frameWreck(rk.root.position, R.v, center, this.blast.scale, this.blast.age);
    this.fitCanvas();
    // 两块近景地皮各自铺到十几公里外，只保留离镜头近的一块，避免远端互相叠出折面。
    const pads = this.site.frame.position;
    const landing = this.core.site?.frame.position;
    const atLanding = !!landing && this.camera.position.distanceTo(landing) < this.camera.position.distanceTo(pads);
    this.site.setRange(this.camera, !atLanding && (!this.wreck || this.wreckNear || this.mode === 'orbit'));
    const camAlt = cameraAltitude(this.camera.position, center);
    const simDt = store.running ? Math.min(dtReal, 0.05) * THREE.MathUtils.clamp(store.warp, 0.25, 4) : 0;
    const onMoon = this.ships.surfaces(sat, this.camera, center, gmst, sunDir, t + this.idle, dtReal, this.mode !== 'solar', simDt);
    this.updateClimate(dtReal, camAlt, atLanding);
    if (C)
      this.core.update(
        C, rk, focus, center, gmst, t, t + this.idle, sunDir,
        simDt,
        this.camera, this.mode !== 'orbit' && this.mode !== 'solar', atLanding, this.climate.air, storm.value.z,
      );
    this.updateDebris(tm.debris, b, a, f, focus, t);
    this.updateWreck(tm, C, R, S, center, gmst, sunDir, broken, crushed, dtReal);
    const fixed = R ? ecefScene(eciToEcef(R.r, gmst)) : null;
    this.exhaustTrail.update(
      R,
      rk.geom,
      fixed,
      rk.root.quaternion,
      t,
      gmst,
      sunDir,
      lift,
      camAlt,
      this.camera.position.distanceTo(rk.root.position),
      this.opts.clouds && this.mode !== 'orbit',
    );
    if (C?.active && !C.landed) this.coreTrail.geometry.append(ecefScene(eciToEcef(C.r, gmst)));
    this.updatePaths(center, fixed, S?.r ?? null, tm);
    this.companions.update(tm.companions ?? [], center, this.camera, performance.now(), this.mode === 'orbit' || this.mode === 'wide' || this.mode === 'sat', this.opts.orbit && this.mode === 'orbit');
    const close = this.camera.position.distanceTo(this.focusPos) < 0.52;
    if (this.mode !== 'orbit' && (clean || close || recovery || this.mode === 'wide')) {
      this.orbitLine.visible = this.orbitTrail.visible = this.ascentTrail.visible = this.coreTrail.visible = false;
    }
    const chuted = capsule && capsule.alt < 3000 && capsule.main > 0;
    const shadowRadius = chuted
      ? 0.05
      : lunar?.separated && lunar.alt < 400
        ? 0.034
        : S?.deploy !== undefined ? Math.max(0.004, sat.wingLen * 0.0015) : Math.min(0.09, (rk.height * 0.88 + 10) * KM);
    this.renderer.shadowMap.enabled = this.opts.shadows && this.mode !== 'orbit' && close;
    this.earth.earthUniforms.weather.value = this.opts.clouds;
    this.earth.update(
      center,
      gmst,
      sunDir,
      eciToScene(tm.moonEci, focus),
      this.camera,
      camAlt,
      t + this.idle,
      this.opts.digital,
      this.focusPos,
      shadowRadius,
      lunar ? this.moonlight(sunDir) : (S?.illum ?? 1),
      this.ships.view.turn,
    );
    this.earth.moon.visible = !onMoon;
    this.earth.moon.position.copy(this.ships.view.center);
    this.earth.setBody(this.ships.body, this.ships.map);
    this.earth.lunar(onMoon && lunar && lunar.alt < 60000 ? this.ships.ground!.up : null, sunDir, this.ships.body.air ? Math.exp(-lunar!.alt / this.ships.body.air.scale) : 0);
    this.clouds.update(this.camera, this.site, rk, R, padTime, sunDir, store.site!.alt);
    this.clouds.enabled &&= this.opts.clouds;
    const bloom = this.pipeline.bloom;
    bloom.enabled = this.opts.bloom;
    bloom.threshold = 1.64;
    const burner = recovery ? (C?.engineOn ? C.throttle * 0.6 : 0) : R?.engineOn && this.mode !== 'orbit' && this.mode !== 'sat' ? R.throttle : 0;
    const flare = burner * (1 - ease(camAlt, 15, 67));
    const amber = flare * (R && !recovery && rk.geom.stages[R.stage].fuel === 'hydrolox' && !R.boostersBurning ? 0 : 1);
    for (const tint of bloom.bloomTintColors) tint.set(1, 1 - 0.39 * amber, 1 - 0.81 * amber);
    bloom.strength = (this.mode === 'engine' ? 0.164 : 0.267) - 0.04 * ease(camAlt, 13, 85);
    this.renderer.toneMappingExposure =
      THREE.MathUtils.lerp(0.86, 0.98, ease(camAlt, 7, 48)) * (1 - flare * (this.mode === 'engine' ? 0.241 : 0.115));
    // 数据面板占满取景框时仍同步轨迹与姿态，省去完全被遮挡的 GPU 绘制。
    if (!document.body.classList.contains('big-dock') || this.capture) {
      if (this.cold) {
        this.cold = false;
        this.pipeline.warm(this.scene, this.camera);
      }
      if (this.mode === 'solar') {
        this.solar ??= new SolarView();
        if (!this.manual) this.solarDist += (this.solar.fitDist - this.solarDist) * Math.min(1, dtReal * 2);
        this.solarLabels = this.solar.update(tm, this.crop.z / Math.max(1, this.crop.w), this.az, this.el, this.solarDist, this.renderer.getPixelRatio());
        this.solar.render(this.renderer);
      } else {
        this.earth.renderClouds(this.camera);
        this.pipeline.render(this.scene, this.camera);
      }
    }
    if (this.capture) {
      // WebGL 画布未保留绘制缓冲，必须在本帧绘制完成的同一任务内读取。
      const fn = this.capture;
      this.capture = null;
      fn(this.renderer.domElement);
    }
    this.updateLabels(tm, center);
  }

  private impactPoint(r: Vec3, gmst: number): Vec3 {
    const at = eciToEcef(r, gmst);
    const p = this.site!.surfaceAt(ecefScene(at));
    this.wreckNear = !!p;
    // 判定坠地时箭体已略低于海平面，抬到地表，避免烟尘被地面切断。
    const lift = 1 + (6 - ecefToGeodetic(at).alt) / norm(at);
    return p ? [p.x / KM, -p.z / KM, p.y / KM] : [at[0] * lift, at[1] * lift, at[2] * lift];
  }

  /** 箭体或芯一级坠地爆炸，以及卫星再入。爆炸按真实时间推进，任务时钟停住后仍会播完。 */
  private updateWreck(tm: Telemetry, C: Telemetry['recovery'], R: Telemetry['rocket'], S: SatSnap | null, center: THREE.Vector3, gmst: number, sun: THREE.Vector3, broken: boolean, crushed: boolean, dt: number) {
    const { blast, coreBlast, entry, rocket, fireLight } = this;
    const show = this.mode !== 'orbit' && this.mode !== 'solar';
    const crash = tm.breakup?.kind === 'rocket' ? R : null;
    const core = C?.failed ? C : null;
    const run = (fx: Blast, r: Vec3 | undefined, height: number, sea: boolean) => {
      if (!r) return fx.active && fx.stop();
      const first = !fx.active;
      if (first) fx.start(ecefScene(eciToEcef(r, gmst)), height, sea);
      fx.update(first ? 0 : dt, center, gmst, sun, this.climate.air.wind, show);
      if (first) this.onBlast(fx.frame.position.distanceTo(this.camera.position) * 1000);
    };
    const capsule = this.ships.capsule;
    const fallen = crushed && capsule && S ? S.r : undefined;
    run(blast, crash?.r ?? fallen, crash ? rocket.height - rocket.stageBase[crash.stage] : 3, !!fallen && capsule!.water);
    run(coreBlast, core?.r, rocket.stageTop[0] - rocket.stageBase[0], !!core && this.core.site!.isWater);
    if (crash) rocket.root.visible = show && blast.age < 0.08;
    if (core) this.core.root.visible = show && coreBlast.age < 0.08;
    if (capsule && !broken) {
      entry.update(dt, this.sat!.root.position, eciDir(capsule.phase === 'COAST' ? S!.v : airVelocity(S!)), capsule.heat, 3.1, false, show);
    } else if ((S?.reentry || broken) && !crushed) {
      const v = eciDir(S?.v ?? [1, 0, 0]);
      entry.update(dt, this.sat!.root.position, v, S?.reentry?.heat ?? 0, Math.hypot(...this.sat!.bus) * 0.62, broken, show);
    } else if (entry.group.visible) entry.reset();
    const fire = blast.glow > coreBlast.glow ? blast : coreBlast;
    if (entry.glow > 0) {
      fireLight.position.copy(entry.source);
      fireLight.distance = 0.06;
      fireLight.intensity = entry.glow;
    } else {
      fireLight.position.copy(fire.frame.position).addScaledVector(fire.frame.position.clone().sub(center).normalize(), fire.scale * 0.45 * KM);
      fireLight.distance = 1.2;
      fireLight.intensity = fire.glow;
    }
  }

  /** 天气只作用在对流层内：雨幕限于云底以下，云量随相机升高淡出。 */
  private updateClimate(dt: number, alt: number, atLanding: boolean) {
    const { climate, storm: fx } = this;
    const bolt = climate.update(dt);
    const shown = this.opts.clouds && this.mode !== 'orbit' && this.mode !== 'solar' && !this.opts.digital;
    // 天气模型只描述发射场，返回舱着陆区按晴天处理。
    const under = shown && !this.ships.field ? 1 - ease(alt, 1.5, 2.6) : 0;
    const air = climate.air;
    const site = atLanding ? this.core.site! : this.site!;
    if (bolt && under > 0.5) fx.strike(bolt, atLanding ? [] : this.site!.masts);
    site.enu.updateWorldMatrix(true, false);
    site.enu.worldToLocal(this.eye.copy(this.camera.position));
    const lens = this.renderer.getDrawingBufferSize(this.pixels).y / (2 * Math.tan((this.camera.fov * Math.PI) / 360));
    const water = atLanding && this.core.site!.isWater;
    // 场坪远离相机时没有可靠的地面高度，雨幕照常，水花和草屑停用。
    fx.update(dt, air, site.enu, this.eye, atLanding ? this.core.site!.weatherGroundY : -8.35, water, site.daylight * (1 - 0.5 * air.cloud), under, lens);
    this.rainLevel = air.rain * under;
    this.windLevel = Math.max(0, air.wind - 0.3) * under;
    storm.value.set(shown ? air.cloud * (1 - ease(alt, 12, 30)) : 0, air.rain * under, fx.flash * under, Math.min(1, air.cloud * 0.72 + air.thunder * 0.28) * under);
  }

  /** 残骸与箭体共用网格，这里只释放它自己的特效和实例缓冲 */
  private dropDebris(d: { obj: THREE.Object3D; gas: THREE.Object3D | null; retro: { mesh: THREE.Object3D } | null; smoke: { mesh: THREE.Object3D } | null }) {
    d.obj.removeFromParent();
    for (const fx of [d.gas, d.retro?.mesh, d.smoke?.mesh]) if (fx) disposeModels(fx);
    d.obj.traverse((o) => {
      if (o instanceof THREE.InstancedMesh) o.dispose();
    });
  }

  private updateDebris(list: DebrisSnap[], b: Telemetry, a: Telemetry, f: number, focus: Vec3, t: number) {
    const seen = new Set<number>();
    for (const d of list) {
      if (!d.alive) continue;
      seen.add(d.id);
      let entry = this.debris.get(d.id);
      if (!entry) {
        const parts = this.rocket.cloneDebris(d.kind, d.index, !!d.release && t - d.release.t < 1.2);
        const { obj, gas } = parts;
        obj.scale.setScalar(KM);
        this.scene.add(obj);
        const offset = new THREE.Vector3();
        if (d.release) {
          offset.copy(this.rocket.partCenter(d.kind, d.index));
          if (d.kind === 'upper') offset.x -= this.rocket.payloadCenter;
          offset
            .sub(new THREE.Vector3(...d.release.point))
            .applyQuaternion(bodyQuat(d.release.q))
            .multiplyScalar(KM);
        }
        entry = { ...parts, gas, offset, born: d.release?.t ?? t };
        this.debris.set(d.id, entry);
      }
      const prev = a.debris.find((x) => x.id === d.id),
        next = b.debris.find((x) => x.id === d.id);
      const r = prev && next ? lerpV(prev.r, next.r, f) : d.r;
      const q = prev && next ? slerpQ(prev.q, next.q, f) : d.q;
      // 参考点偏移固定在分离瞬间的惯性系，不能随滚转或浮动原点一起旋转。
      eciToScene(r, focus, entry.obj.position).addScaledVector(entry.offset, 1 - ease(t - entry.born, 12, 76));
      bodyQuat(q, entry.obj.quaternion);
      entry.retro?.update(t - entry.born);
      entry.smoke?.update(t - entry.born);
      if (entry.gas) {
        entry.gas.material.uniforms.elapsed.value = t - entry.born;
        if (t - entry.born > 1.2) {
          entry.gas.removeFromParent();
          disposeModels(entry.gas);
          entry.gas = null;
        }
      }
      entry.obj.visible = this.opts.debris && this.mode !== 'orbit' && entry.obj.position.distanceTo(this.camera.position) < 18;
    }
    for (const [id, e] of this.debris)
      if (!seen.has(id)) {
        this.dropDebris(e);
        this.debris.delete(id);
      }
  }
  private updatePaths(center: THREE.Vector3, rr: THREE.Vector3 | null, sr: Vec3 | null, tm: Telemetry) {
    if (rr && tm.phase !== 'PRELAUNCH' && tm.phase !== 'COUNTDOWN' && !sr) {
      this.ascentTrail.geometry.append(rr);
    }
    this.ascentTrail.visible = this.opts.trail && this.ascentTrail.geometry.drawRange.count > 2;
    this.coreTrail.visible = this.opts.trail && this.coreTrail.geometry.drawRange.count > 2;
    const L = this.ships.lunar;
    const pivot = L ? this.ships.view.center : center;
    if (!!L !== this.moonTrail) {
      this.moonTrail = !!L;
      this.orbitTrail.geometry.reset();
      if (!L) this.setOrbitPath(store.orbitPath);
    }
    if (sr) this.orbitTrail.geometry.append(eciDir(L ? L.r : sr).multiplyScalar(KM));
    this.orbitTrail.position.copy(pivot);
    if (L && performance.now() - this.moonPathAt > 700) {
      this.moonPathAt = performance.now();
      this.drawPath(conicPath(L.r, L.v, this.ships.body));
    }
    this.orbitTrail.visible = this.opts.trail && this.orbitTrail.geometry.drawRange.count > 2;
    // 预测轨道
    this.orbitLine.position.copy(pivot);
    this.orbitLine.visible = this.opts.orbit && !this.ships.capsule?.sinceLanding && L?.phase !== 'LANDED' && (!!L || store.orbitPath.length > 2) && tm.phase !== 'PRELAUNCH';
  }

  private moonTrail = false;
  private moonPathAt = 0;

  /** 月球本影内没有日照 */
  private moonlight(sun: THREE.Vector3) {
    const p = this.ships.view.center.clone().negate().add(this.focusPos);
    const along = p.dot(sun);
    return along > 0 ? 1 : ease(Math.sqrt(Math.max(0, p.lengthSq() - along * along)) - this.ships.body.radius / 1000, -3.4, 1.6);
  }

  setOrbitPath(path: Vec3[]) {
    if (!this.ships.lunar) this.drawPath(path);
  }

  private drawPath(path: Vec3[]) {
    let geometry = this.orbitLine.geometry;
    let points = geometry.getAttribute('position');
    if (!points || points.count < path.length) {
      geometry.dispose();
      this.orbitLine.geometry = geometry = new THREE.BufferGeometry();
      points = new THREE.BufferAttribute(new Float32Array(Math.max(256, path.length) * 3), 3).setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('position', points);
    }
    path.forEach((p, k) => points.setXYZ(k, p[0] * KM, p[2] * KM, -p[1] * KM));
    points.needsUpdate = true;
    geometry.setDrawRange(0, path.length);
  }

  private updateLabels(tm: Telemetry, center: THREE.Vector3) {
    const want = new Map<string, { text: string; pos: THREE.Vector3; cls: string }>();
    const solar = this.mode === 'solar' && this.solar;
    const cam = solar ? this.solar!.camera : this.camera;
    if (solar) {
      if (this.opts.labels && !document.body.classList.contains('ui-hidden')) for (const l of this.solarLabels) want.set('s:' + l.key, l);
    } else if (this.opts.labels && !document.body.classList.contains('ui-hidden')) {
      if (tm.rocket && this.mode === 'orbit')
        want.set('rocket', { text: '运载火箭', pos: this.rocket.root.position.clone(), cls: '' });
      const C = tm.recovery;
      if (C?.active && (this.mode === 'orbit' || (this.mode === 'landing' && this.camera.position.distanceTo(this.core.root.position) > 4)) && !C.landed)
        want.set('core', { text: '芯一级', pos: this.core.root.position.clone(), cls: 'core' });
      if (C && this.core.site && this.mode === 'orbit')
        want.set('lz', { text: C.site.label, pos: this.core.site.frame.position.clone(), cls: 'station' });
      if (this.mode === 'orbit' && (tm.transfer?.kind === 'moon' || this.camera.position.distanceTo(center) > 60000))
        want.set('moon', { text: this.ships.body.name, pos: this.earth.moon.position.clone(), cls: '' });
      if (tm.sat && this.sat && (this.mode === 'orbit' || this.camera.position.distanceTo(this.sat.root.position) > 2))
        want.set('sat', { text: SHIP_NAME[store.geometry?.satellite.kind ?? 'satellite'], pos: this.sat.root.position.clone(), cls: '' });
      for (const d of tm.debris) {
        if (!d.alive || !this.opts.debris) continue;
        const e = this.debris.get(d.id);
        if (!e) continue;
        const dist = this.camera.position.distanceTo(e.obj.position);
        if (dist > 0.4 && dist < 3000) want.set(`d${d.id}`, { text: debrisName(d), pos: e.obj.position.clone(), cls: 'debris' });
      }
      (tm.companions ?? []).forEach((c, i) => {
        const pos = new THREE.Vector3(c.r[0] * KM, c.r[2] * KM, -c.r[1] * KM).add(center);
        if (this.mode === 'orbit' || this.camera.position.distanceTo(pos) < 4000)
          want.set(`c${i}`, { text: c.range === null ? c.name : `${c.name} · ${c.range < 10 ? c.range.toFixed(2) : c.range.toFixed(0)} km`, pos, cls: 'companion' });
      });
      if (this.mode === 'orbit') {
        for (const s of tm.stations) {
          const ecef: Vec3 = [
            Math.cos((s.lat * Math.PI) / 180) * Math.cos((s.lon * Math.PI) / 180),
            Math.cos((s.lat * Math.PI) / 180) * Math.sin((s.lon * Math.PI) / 180),
            Math.sin((s.lat * Math.PI) / 180),
          ];
          const p = new THREE.Vector3(ecef[0], ecef[2], -ecef[1])
            .multiplyScalar(RE)
            .applyAxisAngle(new THREE.Vector3(0, 1, 0), tm.gmst)
            .add(center);
          if (p.clone().sub(center).dot(this.camera.position.clone().sub(p)) > 0)
            want.set(`st${s.id}`, { text: `${s.name}${s.visible ? ' ●' : ''}`, pos: p, cls: 'station' });
        }
      }
    }
    for (const [k, div] of this.labelDivs) if (!want.has(k)) (div.remove(), this.labelDivs.delete(k));
    const placed: THREE.Vector2[] = [];
    for (const [k, w] of want) {
      let div = this.labelDivs.get(k);
      if (!div) {
        div = document.createElement('div');
        div.className = `lbl ${w.cls}`;
        this.labelsEl.appendChild(div);
        this.labelDivs.set(k, div);
      }
      const blocked = !solar && planetOccludes(this.camera.position, w.pos, center);
      const p = w.pos.project(cam);
      const x = (p.x + 1) * 0.5 * this.crop.z,
        y = (1 - p.y) * 0.5 * this.crop.w;
      if (
        blocked ||
        p.z > 1 ||
        p.z < -1 ||
        x < 0 ||
        x > this.crop.z ||
        y < 0 ||
        y > this.crop.w ||
        placed.some((q) => Math.abs(q.x - x) < 72 && Math.abs(q.y - y) < 20)
      ) {
        div.style.display = 'none';
        continue;
      }
      div.style.display = '';
      div.textContent = w.text;
      div.style.left = `${x}px`;
      div.style.top = `${y}px`;
      placed.push(new THREE.Vector2(x, y));
    }
  }
}

function siteEci(s: { lat: number; lon: number; alt: number }, gmst: number): Vec3 {
  const [x, y, z] = geodeticToEcef(s.lat * DEG, s.lon * DEG, s.alt);
  const c = Math.cos(gmst),
    k = Math.sin(gmst);
  return [c * x - k * y, k * x + c * y, z];
}

const SHIP_NAME = { satellite: '卫星', mengzhou: '梦舟', lanyue: '揽月' };

/** 相对大气的速度，返回舱的激波朝这个方向 */
function airVelocity(S: SatSnap): Vec3 {
  const w = 7.292115e-5;
  return [S.v[0] + w * S.r[1], S.v[1] - w * S.r[0], S.v[2]];
}

/** 天体中心二体轨道的一圈，双曲线时画出近心段 */
function conicPath(r: Vec3, v: Vec3, { mu, radius }: { mu: number; radius: number }): Vec3[] {
  const rn = Math.hypot(...r);
  const h: Vec3 = [r[1] * v[2] - r[2] * v[1], r[2] * v[0] - r[0] * v[2], r[0] * v[1] - r[1] * v[0]];
  const hn = Math.hypot(...h);
  if (hn < 1e8) return [];
  const rv = r[0] * v[0] + r[1] * v[1] + r[2] * v[2];
  const p = (hn * hn) / mu;
  const ec = p / rn - 1,
    es = (hn * rv) / (mu * rn);
  const e = Math.hypot(ec, es);
  const now = Math.atan2(es, ec);
  const X = r.map((k) => k / rn) as Vec3;
  const Y: Vec3 = [(h[1] * X[2] - h[2] * X[1]) / hn, (h[2] * X[0] - h[0] * X[2]) / hn, (h[0] * X[1] - h[1] * X[0]) / hn];
  const lim = e < 1 ? Math.PI : Math.acos(-1 / e) * 0.985;
  const out: Vec3[] = [];
  for (let i = 0; i <= 256; i++) {
    const nu = -lim + (2 * lim * i) / 256;
    const d = p / (1 + e * Math.cos(nu));
    if (d > 1.2e8 || d < radius * 0.999) continue;
    const c = Math.cos(nu - now) * d,
      s = Math.sin(nu - now) * d;
    out.push([c * X[0] + s * Y[0], c * X[1] + s * Y[1], c * X[2] + s * Y[2]]);
  }
  return out;
}

function debrisName(d: DebrisSnap) {
  return d.kind === 'booster'
    ? `助推器 ${d.index + 1}`
    : d.kind === 'fairing'
      ? `整流罩 ${d.index ? 'B' : 'A'}`
      : d.kind === 'upper'
        ? '末级'
        : `${d.index + 1} 级残骸`;
}
function wrapDiff(d: number) {
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
}
export { norm };
