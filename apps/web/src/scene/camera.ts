import * as T from 'three';
import type { RecoverySnap, RocketSnap, SatSnap, Vec3 } from '@rocket-up/core';
import type { LaunchSite } from './pad';
import type { RocketModel } from './rocket';
import type { Craft } from './satellite';
import type { ReturningCore } from './returning';
import { KM, bodyQuat, eciDir, eciToScene } from './util';
import { R } from './earth';
import { ease } from './kinematics';

export type CamMode = 'pad' | 'chase' | 'orbit' | 'sat' | 'engine' | 'wide' | 'solar' | 'core' | 'landing';

const clamp = T.MathUtils.clamp;
const lerp = T.MathUtils.lerp;
const PAD_AZ = 1.79,
  PAD_EL = 0.13;

/** 地面固定机位的短促振动。相位来自任务时间；暂停时冻结，复位后可重现。 */
export function padVibration(t: number, meters: number, solid: boolean) {
  const local = t - meters / 343;
  const pulse = (age: number) => ease(age, 0, 0.079) * Math.exp(-Math.max(0, age) * 3.18);
  const ignition = solid ? 0 : 0.68 * pulse(local + 2.91);
  const amplitude = ignition + 1.3 * pulse(local) + 0.26 * ease(local, -0.08, 0.18) * (1 - ease(local, 0.5, 2.42));
  const x = 0.63 * Math.sin(local * 58) + 0.37 * Math.sin(local * 103 + 1.55);
  const y = 0.71 * Math.sin(local * 71 + 0.08) + 0.29 * Math.sin(local * 121);
  return { x: amplitude * x * 0.00071, y: amplitude * y * 0.00131 };
}

/** 从实际取景框读取可用空间，桌面和紧凑布局使用同一个透视中心。 */
export class FlightCamera {
  camera = new T.PerspectiveCamera(44, 1, 0.000025, 5e7);
  mode: CamMode = 'pad';
  focusPos = new T.Vector3();
  az = PAD_AZ;
  el = PAD_EL;
  dist = 0;
  orbitDist = R * 3.42;
  /** 太阳系机位的观察距离（场景单位，1 AU = 100） */
  solarDist = 420;
  /** 轨道视角的环绕中心（默认地心；地月转移近月段切到月心） */
  orbitPivot: { pos: T.Vector3; radius: number } | null = null;
  /** 近月飞行时以月心为重力中心，决定画面的上方与飞行方向 */
  protected gravity: { center: T.Vector3; v: Vec3 } | null = null;
  /** 相机最低高度约束，由当前所在的地表提供 */
  protected floor: ((p: T.Vector3) => void) | null = null;
  private orbitStart = true;
  private coreBurn = 0;
  protected manual = false;
  /** 用户拖动或缩放过当前机位 */
  get dragged() {
    return this.manual;
  }
  private transfer: { t: number; offset: T.Vector3; dir: T.Vector3; distance: number } | null = null;
  private zoom = 1;
  private pan = 0;
  private fitted = false;
  private activeHeight = 0;
  private activeCenter = 0;
  private viewFrame = new T.Vector4();
  private targetFrame = new T.Vector4();
  /** 实际可见的像素边界。只对取景中心做缓动，不在动画的每一帧重建帧缓冲。 */
  protected crop = new T.Vector4();
  private viewport = document.getElementById('stage')!;
  private reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)');

  constructor(canvas: HTMLCanvasElement) {
    const points = new Map<number, T.Vector2>();
    const end = (e: PointerEvent) => points.delete(e.pointerId);
    canvas.addEventListener('pointerdown', (e) => {
      points.set(e.pointerId, new T.Vector2(e.clientX, e.clientY));
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      const p = points.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x,
        dy = e.clientY - p.y;
      if (Math.abs(dx) + Math.abs(dy) < 0.15) return;
      if (points.size === 2) {
        const other = Array.from(points.values()).find((other) => other !== p)!;
        const before = p.distanceTo(other);
        p.set(e.clientX, e.clientY);
        this.adjustZoom(before / Math.max(2, p.distanceTo(other)));
        return;
      }
      p.set(e.clientX, e.clientY);
      this.manual = true;
      this.transfer = null;
      if (e.shiftKey || e.buttons === 2) {
        const limit = Math.max(1, this.zoom) * 0.68;
        this.pan = clamp(this.pan + (dy / Math.max(250, innerHeight)) * this.zoom, -limit, limit);
      } else {
        this.az += dx * 0.005;
        this.el = clamp(this.el + dy * 0.004, -1.47, 1.47);
      }
    });
    for (const evt of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) canvas.addEventListener(evt, end);
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.adjustZoom(Math.exp(clamp(e.deltaY, -400, 400) * 0.00115));
      },
      { passive: false },
    );
    canvas.addEventListener('dblclick', () => this.setMode(this.mode));
  }

  protected resetCamera() {
    this.setMode('pad');
    this.fitted = false;
    this.activeHeight = 0;
    this.orbitStart = true;
  }

  private adjustZoom(k: number) {
    this.manual = true;
    this.transfer = null;
    if (this.mode === 'solar') this.solarDist = clamp(this.solarDist * k, 12, 9000);
    else if (this.mode === 'orbit') this.orbitDist = clamp(this.orbitDist * k, (this.orbitPivot?.radius ?? R) * 1.08, R * 900);
    else {
      this.zoom = clamp(this.zoom * k, 0.047, 220000);
      const limit = Math.max(1, this.zoom) * 0.68;
      this.pan = clamp(this.pan, -limit, limit);
    }
  }

  setMode(m: CamMode) {
    this.mode = m;
    this.manual = false;
    this.transfer = null;
    this.zoom = 1;
    this.dist = 0;
    this.pan = 0;
    if (m === 'orbit') {
      this.orbitDist = R * 3.42;
      this.orbitStart = true;
    } else if (m === 'solar') {
      this.az = -1.15;
      this.el = 0.62;
      this.solarDist = 420;
    } else if (m === 'sat') {
      this.az = 0.63;
      this.el = 0.365;
    } else if (m === 'engine') {
      this.az = 0.83;
      this.el = -0.34;
    } else if (m === 'core') {
      this.az = 2.35;
      this.el = 0.2;
    } else if (m === 'landing') {
      this.az = 2.5;
      this.el = 0.075;
    } else if (m === 'wide') {
      this.az = 1.77;
      this.el = 0.214;
    } else {
      this.az = PAD_AZ;
      this.el = PAD_EL;
    }
  }

  /** 以载荷为参考保存分离前一帧的构图；切换浮动原点时不在 ECI 里追赶卫星。 */
  protected releasePayload(sat: Craft, t: number) {
    if (!['pad', 'chase', 'engine', 'wide'].includes(this.mode)) return;
    const offset = this.focusPos.clone().sub(sat.root.getWorldPosition(new T.Vector3()));
    const line = this.camera.position.clone().sub(this.focusPos);
    const distance = line.length();
    const follow = this.mode === 'chase' || this.mode === 'wide';
    this.setMode('sat');
    if (follow && distance > 0.0001 && distance < 0.22) this.transfer = { t, offset, dir: line.normalize(), distance };
  }

  private aperture(dt: number) {
    const w = innerWidth,
      h = innerHeight;
    const hidden = document.body.classList.contains('ui-hidden');
    const rect = this.targetFrame;
    rect.set(0, 0, w, h);
    if (!hidden) {
      const { left, top, right, bottom } = this.viewport.getBoundingClientRect();
      if (right > left && bottom > top) rect.set(left, top, right, bottom);
      else if (this.fitted) rect.set(this.crop.x, this.crop.y, this.crop.x + this.crop.z, this.crop.y + this.crop.w);
    }
    const x = Math.floor(rect.x),
      y = Math.floor(rect.y);
    this.crop.set(x, y, Math.ceil(rect.z) - x, Math.ceil(rect.w) - y);
    this.viewFrame.lerp(rect, this.fitted ? 1 - Math.exp(-dt * 11) : 1);
    this.fitted = true;
    const f = this.viewFrame;
    return { dx: (w - f.x - f.z) * 0.5, dy: (h - f.y - f.w) * 0.5, width: f.z - f.x, height: f.w - f.y };
  }

  /** 芯一级跟拍与着陆场长焦机位。方位以当地正北为零，返场掉头时画面不跟着翻转。 */
  protected followCore(
    C: RecoverySnap,
    core: ReturningCore,
    rocket: RocketModel,
    focus: Vec3,
    center: T.Vector3,
    gmst: number,
    dt: number,
    blast: { active: boolean; age: number; scale: number },
  ) {
    const cam = this.camera;
    const frame = this.aperture(dt);
    const H = (rocket.stageTop[0] - rocket.stageBase[0]) * KM;
    const base = eciToScene(C.r, focus);
    const axis = new T.Vector3(1, 0, 0).applyQuaternion(bodyQuat(C.q));
    const middle = base.clone().addScaledVector(axis, H * 0.5);
    const site = core.site!;
    site.place(center, gmst);
    const pad = site.frame.position;
    const up = (this.mode === 'core' ? base : pad).clone().sub(center).normalize();
    const north = new T.Vector3(0, 1, 0).addScaledVector(up, -up.y).normalize();
    const east = new T.Vector3().crossVectors(north, up);
    const dir = north
      .clone()
      .multiplyScalar(Math.cos(this.el) * Math.cos(this.az))
      .addScaledVector(east, Math.cos(this.el) * Math.sin(this.az))
      .addScaledVector(up, Math.sin(this.el));
    const height = Math.max(0, C.alt - C.site.alt) * KM;
    const target = new T.Vector3();
    let tangent = Math.tan(T.MathUtils.degToRad(22));
    if (this.mode === 'core') {
      // 点火时尾焰占去箭体后方一大段画面，视线中心随之后移。
      const burn = C.engineOn ? 1 : 0;
      this.coreBurn += (burn - this.coreBurn) * (1 - Math.exp(-dt * 1.6));
      const near = 1 - ease(height, 0.05, 0.9);
      target.copy(middle).addScaledVector(axis, (this.pan - 0.2 * this.coreBurn * (1 - near)) * H);
      target.addScaledVector(up, -0.12 * H * near);
      const d = H * (1.72 + 0.42 * this.coreBurn * (1 - near) + 0.3 * near) * this.zoom;
      cam.position.copy(target).addScaledVector(dir, d);
    } else {
      // 摄影车固定在场坪边缘。远处用长焦压住箭体，进近后逐渐拉开，把场坪收进画面。
      const range = 0.27 * Math.max(0.25, Math.min(4, this.zoom));
      cam.position.copy(pad).addScaledVector(dir, range).addScaledVector(up, 0.004);
      site.clampCameraAboveGround(cam.position);
      // 坠毁后以落点为准：机位退到爆炸之外，视线抬高到烟柱中部。
      const hit = C.failed && blast.active ? 1 - Math.exp(-blast.age * 1.3) : 0;
      const size = blast.scale * KM;
      if (hit > 0) {
        const away = cam.position.clone().sub(base);
        away.addScaledVector(up, -away.dot(up));
        const gap = away.length();
        if (gap < 1e-6) away.copy(dir);
        cam.position.addScaledVector(away.normalize(), Math.max(0, size * 5 - gap) * hit);
        site.clampCameraAboveGround(cam.position);
        middle.lerp(base.clone().addScaledVector(up, size * (0.55 + 0.75 * (1 - Math.exp(-blast.age * 0.45)))), hit);
      }
      const track = C.active ? 1 - ease(height, 34, 62) : 0;
      // 偏离场坪的箭体不会落进预设构图，低空也继续跟着它。
      const offset = base.clone().sub(pad);
      offset.addScaledVector(up, -offset.dot(up));
      const stray = Math.max(hit, ease(offset.length(), 0.05, 0.13));
      const ground = pad.clone().addScaledVector(up, H * (0.62 + this.pan));
      const line = ground.clone().sub(cam.position).normalize();
      const aim = middle.clone().sub(cam.position);
      const far = aim.length();
      line.lerp(aim.normalize(), track * lerp(ease(height, 0.0, 0.12) * 0.86 + 0.14, 1, stray)).normalize();
      target.copy(cam.position).addScaledVector(line, lerp(range, far, track));
      // 从下方仰视时箭体被透视压短，按投影长度取景。
      const along = Math.abs(axis.dot(line));
      const tele = Math.max(H * (0.24 + 0.78 * Math.sqrt(Math.max(0, 1 - along * along))), far * 0.0022) / far;
      const open = (H * 0.86) / range;
      tangent = lerp(open, Math.min(open, tele * this.zoom), track * ease(height, 0.03, 0.7));
      if (hit > 0) tangent = lerp(tangent, (size * 1.9 * clamp(this.zoom, 0.4, 5)) / Math.max(1e-6, far), hit);
    }
    if (this.mode === 'core') site.clampCameraAboveGround(cam.position);
    cam.up.copy(up);
    this.aim(target, tangent, Math.min(frame.height, frame.width * 1.05), frame);
  }

  protected follow(
    site: LaunchSite,
    rocket: RocketModel,
    sat: Craft,
    Rk: RocketSnap | null,
    S: SatSnap | null,
    center: T.Vector3,
    dt: number,
    t: number,
    missionDt: number,
    boosterAge: number,
    fairingAge: number,
  ) {
    if (!Rk && !S) return;
    const cam = this.camera;
    const frame = this.aperture(dt);
    if (this.mode === 'solar') return;
    const position = Rk ? rocket.root.position : sat.root.position;
    const up = position.clone().sub(this.gravity?.center ?? center).normalize();
    const fwd = eciDir(this.gravity?.v ?? (Rk ?? S)!.v);
    fwd.addScaledVector(up, -fwd.dot(up));
    if (fwd.lengthSq() < 1e-7) fwd.set(up.z, 0, -up.x);
    fwd.normalize();
    const right = new T.Vector3().crossVectors(fwd, up).normalize();
    const target = position.clone();
    let viewHeight = frame.height;
    let tangent = Math.tan(T.MathUtils.degToRad(22));
    const dir = new T.Vector3();
    const offset = (a: number, e: number) =>
      dir
        .copy(fwd)
        .multiplyScalar(Math.cos(e) * Math.cos(a))
        .addScaledVector(right, Math.cos(e) * Math.sin(a))
        .addScaledVector(up, Math.sin(e));
    cam.up.copy(up);
    if (this.mode === 'pad' && t >= 11.5 && Rk) this.mode = 'chase';
    const shipAxis = new T.Vector3(1, 0, 0).applyQuaternion(rocket.root.quaternion);
    if (Rk) {
      const low = rocket.stageBase[Rk.stage];
      const high = Rk.fairing ? rocket.height : rocket.payloadCenter + sat.bus[0] / 2;
      const k = this.activeHeight === 0 || missionDt < 0 ? 1 : 1 - Math.exp(-Math.max(0, missionDt) * 0.57);
      this.activeCenter = lerp(this.activeCenter, (low + high) / 2, k);
      this.activeHeight = lerp(this.activeHeight, high - low, k);
    }
    if (this.mode === 'orbit') {
      if (this.orbitStart) {
        const n = position.clone().sub(center).normalize();
        this.az = Math.atan2(n.z, n.x) + 0.52;
        this.el = clamp(Math.asin(n.y) + 0.135, -1.25, 1.25);
        this.orbitStart = false;
      }
      const pivot = this.orbitPivot?.pos ?? center;
      const d = Math.max(this.orbitDist, (this.orbitPivot?.radius ?? R) * 1.08);
      cam.position
        .set(Math.cos(this.el) * Math.cos(this.az) * d, Math.sin(this.el) * d, Math.cos(this.el) * Math.sin(this.az) * d)
        .add(pivot);
      cam.up.set(0, 1, 0);
      target.copy(pivot);
      viewHeight = Math.min(viewHeight, frame.width);
    } else if (this.mode === 'wide' && Rk) {
      // 远景机位从箭尖和工位的相对位置构图。穿云后沿着烟迹跟随，稀薄大气中拉回至分离体的尺度。
      const height = this.activeHeight * KM;
      const travel = position.distanceTo(site.frame.position);
      const pullIn = ease(travel, 9, 38);
      const tail = lerp(Math.min(travel, 5.4), height * 0.95, pullIn);
      const back = site.frame.position.clone().sub(position).normalize();
      back.lerp(shipAxis.clone().negate(), ease(travel, 3.5, 11)).normalize();
      target.addScaledVector(shipAxis, this.activeCenter * KM + this.pan * (height + tail));
      target.addScaledVector(back, tail * 0.435);
      const fit = 1.64 * (height + tail) + height * 0.77;
      if (!this.manual) {
        this.el = 0.214 + 0.21 * ease(travel, 0.014, 0.54);
        this.az = 1.77 + 0.43 * ease(travel, 0.05, 3.8);
      }
      cam.position.copy(target).addScaledVector(offset(this.az, this.el), Math.max(0.005, fit * this.zoom));
      viewHeight = Math.min(viewHeight, frame.width * 1.26);
    } else if (this.mode === 'engine' && Rk) {
      const axisY = new T.Vector3(0, 1, 0).applyQuaternion(rocket.root.quaternion);
      const axisZ = new T.Vector3(0, 0, 1).applyQuaternion(rocket.root.quaternion);
      const s = rocket.geom.stages[Rk.stage];
      const diameter = s.diameter + (Rk.boosters ? 2 * rocket.geom.boosters!.diameter : 0);
      const lift = ease(t, 1.3, 4.3);
      const el = this.el + (Rk.boosters ? 0.52 : 0.68) * (1 - lift);
      const az = this.az - (Rk.boosters ? 0 : 1.1) * (1 - lift);
      target.addScaledVector(shipAxis, (rocket.stageBase[Rk.stage] + diameter * (0.24 - 0.45 * lift + this.pan)) * KM);
      dir
        .copy(axisY)
        .multiplyScalar(Math.cos(az) * Math.cos(el))
        .addScaledVector(axisZ, Math.sin(az) * Math.cos(el))
        .addScaledVector(shipAxis, Math.sin(el));
      cam.up.copy(shipAxis);
      const frameWidth = diameter * 1.92 + (Rk.boosters ? 0 : 3.28 * (1 - lift));
      cam.position.copy(target).addScaledVector(dir, Math.max(0.62, frameWidth * this.zoom) * KM);
    } else if (this.mode === 'engine' && S) {
      // 载荷分离后，5 号机位固定在星体坐标系中，始终对准 −X 的轨控喷管。
      const s = Math.min(...sat.bus) * 0.5;
      const axis = new T.Vector3(1, 0, 0).applyQuaternion(sat.root.quaternion);
      target.addScaledVector(axis, (-sat.bus[0] * 0.5 + s * (this.pan * 2 - 0.57)) * KM);
      dir
        .set(Math.sin(this.el), Math.cos(this.el) * Math.cos(this.az), Math.cos(this.el) * Math.sin(this.az))
        .applyQuaternion(sat.root.quaternion);
      cam.up.copy(axis);
      cam.position.copy(target).addScaledVector(dir, Math.max(0.38, 3.54 * this.zoom) * s * KM);
      viewHeight = Math.min(viewHeight, frame.width * 1.35);
    } else if (this.mode === 'sat' || !Rk) {
      const phase = S?.deploy ?? 0;
      const body = Math.max(...sat.bus);
      const span = sat.bus[1] + 1.2 + 2 * sat.wingLen;
      const arm = ease(phase, 0.025, 0.98);
      const fit = sat.frameSize || lerp(body * 3.36, span * 1.51, Math.sin(arm * Math.PI * 0.5));
      const d = this.dist || Math.max(body * 0.94 * KM, fit * this.zoom * KM * (this.mode === 'wide' ? 2.26 : 1));
      sat.root.getWorldPosition(target);
      if (sat.frameShift) target.addScaledVector(new T.Vector3(1, 0, 0).applyQuaternion(sat.root.quaternion), sat.frameShift * KM);
      target.addScaledVector(up, this.pan * (sat.frameSize ? sat.frameSize * 0.4 : body) * KM);
      cam.position.copy(target).addScaledVector(offset(this.az, this.el), d);
      if (this.transfer) {
        const old = this.transfer;
        const k = ease(t - old.t, 0, 5.2);
        const turn = new T.Quaternion().setFromUnitVectors(old.dir, dir);
        const from = old.dir.clone().applyQuaternion(new T.Quaternion().slerp(turn, k));
        target.addScaledVector(old.offset, 1 - k);
        cam.position.copy(target).addScaledVector(from, lerp(old.distance, d, k));
        if (k === 1) this.transfer = null;
      }
      viewHeight = Math.min(viewHeight, frame.width * 1.05);
    } else {
      const H = rocket.height;
      const active = this.activeHeight;
      const exhaust = ease(t, -2, 3);
      // 自动构图只在默认跟拍中生效。抛罩前改变视角以免两半罩沿视线互相遮挡。
      const auto = !this.manual && !this.dist;
      const booster = auto ? ease(boosterAge, 0, 1.98) * (1 - ease(boosterAge, 2.37, 5.69)) : 0;
      const fairing = auto ? (Rk.fairing ? ease(Rk.alt, 88000, 105000) : 1 - ease(fairingAge, 1.74, 7.7)) : 0;
      target.addScaledVector(
        shipAxis,
        (this.activeCenter + (this.pan - 0.154 * exhaust - 0.205 * booster + 0.123 * fairing) * active) * KM,
      );
      const d =
        this.dist ||
        Math.max(
          rocket.geom.diameter * 0.75 * KM,
          active * (1.86 + 0.21 * exhaust + 0.52 * booster - 0.31 * fairing) * KM * this.zoom,
        );
      cam.position.copy(target).addScaledVector(offset(this.az + 0.52 * fairing, this.el + 0.61 * fairing), d);
      // 机位过渡用任务时间，暂停、快进和复位均不依赖定时器。
      if (this.mode === 'pad') {
        const k = ease(t, 1.75, 11.5);
        const ground = site.enu.localToWorld(new T.Vector3(H * 0.48, H * 0.17, H * 1.55));
        const padTarget = position.clone().addScaledVector(up, (0.46 + this.pan - 0.096 * ease(t, 0, 4.5)) * H * KM);
        const west = new T.Vector3(-1, 0, 0).transformDirection(site.enu.matrixWorld);
        padTarget.addScaledVector(west, H * 0.072 * KM * (1 - ease(t, 0, 8)));
        const padDir = ground.clone().sub(padTarget);
        const range = padDir.length();
        if (!this.manual && !(this.reducedMotion && this.reducedMotion.matches) && t > -3 && t < 3) {
          const shock = padVibration(t, H * Math.hypot(0.48, 0.17, 1.55), rocket.geom.stages[0].solid);
          frame.dx += shock.x * frame.height;
          frame.dy += shock.y * frame.height;
        }
        const padHeight = H * KM * (1.415 + 0.176 * ease(t, 0, 5.5));
        // 先求无人操作时的机位，再把手势的增量叠加上去。第一像素不切镜，
        // 缩放和拖动都保留，过渡到跟随后两套坐标在 k=1 处恰好重合。
        const angle = new T.Quaternion().setFromUnitVectors(padDir.normalize(), offset(PAD_AZ, PAD_EL));
        padDir.applyQuaternion(new T.Quaternion().slerp(angle, k));
        if (this.manual) {
          const heading = Math.atan2(padDir.dot(right), padDir.dot(fwd));
          const elevation = Math.asin(clamp(padDir.dot(up), -1, 1));
          padDir.copy(offset(heading + this.az - PAD_AZ, clamp(elevation + this.el - PAD_EL, -1.47, 1.47)));
        }
        target.lerp(padTarget, 1 - k);
        cam.position.copy(target).addScaledVector(padDir, lerp(range, d, k));
        tangent = lerp(padHeight * 0.5 * this.zoom, tangent * d, k) / Math.max(0.0001, cam.position.distanceTo(target));
      } else {
        const side = Math.sqrt(Math.max(0, 1 - shipAxis.dot(up) ** 2));
        viewHeight = Math.min(viewHeight, frame.width / Math.max(0.17, side));
      }
    }
    // 近地保护按椭球计算；在高海拔工位不使用赤道半径充当地面。
    if (Rk && this.mode !== 'orbit' && Rk.alt < 4500) {
      const minY = site.enu.worldToLocal(cam.position.clone());
      if (minY.y < -4.2 && Math.hypot(minY.x, minY.z) < 500) {
        minY.y = -4.2;
        cam.position.copy(site.enu.localToWorld(minY));
      }
    }
    if (this.mode !== 'orbit') this.floor?.(cam.position);
    this.aim(target, tangent, viewHeight, frame);
  }

  /** 坠地后镜头退到爆炸之外，仍可拖动环视和缩放。 */
  protected frameWreck(point: T.Vector3, velocity: Vec3, center: T.Vector3, scale: number, age: number) {
    const cam = this.camera;
    const frame = this.aperture(0);
    const up = point.clone().sub(center).normalize();
    const fwd = eciDir(velocity);
    fwd.addScaledVector(up, -fwd.dot(up));
    if (fwd.lengthSq() < 1e-7) fwd.set(up.z, 0, -up.x);
    fwd.normalize();
    const right = new T.Vector3().crossVectors(fwd, up).normalize();
    const el = Math.max(0.13, this.el);
    const range = scale * KM * (4.6 + 2.6 * (1 - Math.exp(-age * 0.7))) * clamp(this.zoom, 0.4, 5);
    const target = point.clone().addScaledVector(up, scale * KM * (0.55 + 0.75 * (1 - Math.exp(-age * 0.45))));
    cam.position
      .copy(target)
      .addScaledVector(fwd, range * Math.cos(el) * Math.cos(this.az))
      .addScaledVector(right, range * Math.cos(el) * Math.sin(this.az))
      .addScaledVector(up, range * Math.sin(el));
    const jolt = Math.exp(-age * 1.9) * scale * KM * 0.045;
    target.addScaledVector(up, jolt * Math.sin(age * 61)).addScaledVector(right, jolt * Math.sin(age * 47 + 1));
    cam.up.copy(up);
    this.aim(target, Math.tan(T.MathUtils.degToRad(22)), Math.min(frame.height, frame.width * 1.05), frame);
  }

  private aim(target: T.Vector3, tangent: number, viewHeight: number, frame: { dx: number; dy: number }) {
    const cam = this.camera;
    this.focusPos.copy(target);
    cam.lookAt(target);
    cam.near = clamp(cam.position.distanceTo(target) * 0.0005, 0.000015, 0.8);
    cam.fov = clamp(2 * T.MathUtils.radToDeg(Math.atan((tangent * innerHeight) / Math.max(36, viewHeight))), 0.35, 116);
    cam.setViewOffset(innerWidth, innerHeight, frame.dx + this.crop.x, frame.dy + this.crop.y, this.crop.z, this.crop.w);
    cam.updateMatrixWorld(true);
  }
}
