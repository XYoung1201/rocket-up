/** 梦舟与揽月的画面调度：两舱分离、返回舱着陆场、近月参考系与月面。 */
import * as T from 'three';
import { BODIES, isLand, jdFromUnixMs, moonBasis, qFromBasis, type BodyInfo, type CapsuleSnap, type LunarSnap, type SatSnap, type Telemetry, type Vec3, type VehicleGeometry } from '@rocket-up/core';
import { SatelliteModel, type Craft } from './satellite';
import { CAPSULE_X, MengzhouModel, SERVICE_X } from './mengzhou';
import { LANDER_X, LanyueModel, STAGE_X } from './lanyue';
import { CapsuleField } from './capsuleField';
import { LunarGround, moonPoint, type LunarView } from './lunarGround';
import { ReentryGlow } from './reentry';
import { hermiteR, lerpV, slerpQ, store } from '../net';
import { KM, bodyQuat, eciDir, eciToScene } from './util';
import { ease } from './kinematics';

export function buildCraft(g: VehicleGeometry): Craft {
  const { kind, bus, wingLength, wingWidth } = g.satellite;
  if (kind === 'mengzhou') return new MengzhouModel(bus, wingLength, wingWidth);
  if (kind === 'lanyue') return new LanyueModel(bus, wingLength, wingWidth);
  return new SatelliteModel(bus, wingLength, wingWidth);
}

/** 两帧遥测之间，所有数值字段线性插值，其余取较近一帧。 */
function blend<K extends object>(a: K | null, b: K | null, near: K | null, f: number): K | null {
  if (!a || !b || !near) return near;
  const out = { ...near } as Record<string, unknown>;
  const p = a as Record<string, unknown>,
    q = b as Record<string, unknown>;
  for (const k in out) if (typeof p[k] === 'number' && typeof q[k] === 'number') out[k] = (p[k] as number) + ((q[k] as number) - (p[k] as number)) * f;
  return out as K;
}

export class ShipLayer {
  capsule: CapsuleSnap | null = null;
  lunar: LunarSnap | null = null;
  field: CapsuleField | null = null;
  ground: LunarGround | null = null;
  /** 月心与月固系，未进入近月段时由星历给出 */
  readonly view: LunarView = { center: new T.Vector3(), turn: new T.Quaternion() };
  readonly plume = new ReentryGlow();
  /** 尾焰吹起月尘的强度 0..1，供声音与画面共用 */
  wash = 0;
  private sepT: number | null = null;
  private touched = false;
  /** 当前着陆目标，平时为月球 */
  body: BodyInfo = BODIES.moon;
  private maps: Partial<Record<BodyInfo['id'], T.Texture>> = {};
  private frameJd = NaN;

  constructor(private scene: T.Scene) {
    scene.add(this.plume.group);
  }

  setMoonMap(map: T.Texture) {
    this.maps.moon = map;
    if (this.body.id === 'moon') this.ground?.setMap(map);
  }

  /** 当前天体的全球底图，行星贴图在首次用到时载入 */
  get map() {
    const { id } = this.body;
    if (!this.maps[id] && id !== 'moon') {
      const map = (this.maps[id] = new T.TextureLoader().load(`${import.meta.env.BASE_URL}textures/planet_${id}.webp`));
      map.colorSpace = T.SRGBColorSpace;
      map.wrapS = T.RepeatWrapping;
      map.anisotropy = 4;
    }
    return this.maps[id] ?? null;
  }

  /** 复位或更换型号前，把挂在场景里的分离体归还给机体。 */
  reset(craft: Craft | null) {
    if (craft instanceof MengzhouModel && craft.capsule.shield.parent === this.scene) this.dock(craft);
    this.capsule = this.lunar = null;
    this.sepT = null;
    this.touched = false;
    this.wash = 0;
    this.field?.dispose();
    this.field = null;
    this.ground?.reset();
    this.plume.reset();
    if (craft instanceof MengzhouModel || craft instanceof LanyueModel) craft.join();
  }

  /** 在确定浮动原点之后、机位求解之前调用。返回 true 表示新建了需要预编译的物体。 */
  prepare(a: Telemetry, b: Telemetry, near: Telemetry, f: number, t: number, focus: Vec3) {
    this.capsule = blend(a.capsule, b.capsule, near.capsule, f);
    const L = blend(a.lunar, b.lunar, near.lunar, f);
    this.lunar = L;
    this.body = BODIES[L?.body ?? 'moon'];
    let fresh = false;
    if (L && a.lunar && b.lunar && a.sat && b.sat) {
      const dt = b.t - a.t;
      L.r = hermiteR(a.lunar.r, a.lunar.v, b.lunar.r, b.lunar.v, dt, f);
      L.v = lerpV(a.lunar.v, b.lunar.v, f);
      L.frame = slerpQ(a.lunar.frame, b.lunar.frame, f);
      // 月心由同一次插值的飞船位置反推，避免两套插值之间的微小差异造成抖动。
      const s = hermiteR(a.sat.r, a.sat.v, b.sat.r, b.sat.v, dt, f);
      eciToScene([s[0] - L.r[0], s[1] - L.r[1], s[2] - L.r[2]], focus, this.view.center);
    } else if (!L || !this.frameJd) eciToScene(near.moonEci, focus, this.view.center);
    if (L) bodyQuat(L.frame, this.view.turn);
    else {
      const jd = jdFromUnixMs(store.config!.launchEpochMs + t * 1000);
      if (!(Math.abs(jd - this.frameJd) < 1e-3)) {
        this.frameJd = jd;
        const m = moonBasis(jd);
        bodyQuat(qFromBasis(m.x, m.y, m.z), this.view.turn);
      }
    }
    const C = this.capsule;
    if (C && !this.field && C.alt < 12000 && this.earthMap) {
      this.field = new CapsuleField(C.lat, C.lon, !isLand(C.lat, C.lon), this.earthMap);
      this.scene.add(this.field.frame);
      fresh = true;
    }
    return fresh;
  }
  earthMap: T.IUniform | null = null;

  /** 近月时的重力中心与月心系速度 */
  get gravity() {
    return this.lunar ? { center: this.view.center, v: this.lunar.v } : null;
  }

  /** 相机离月面或行星表面的距离 km */
  moonHeight(camera: T.Vector3) {
    return camera.distanceTo(this.view.center) - this.body.radius / 1000;
  }

  floor = (p: T.Vector3) => {
    if (this.ground && this.lunar) this.ground.clamp(p, this.view);
    const f = this.field;
    if (f && this.capsule) {
      const local = f.enu.worldToLocal(p.clone());
      if (Math.hypot(local.x, local.z) < 8000 && local.y < 0.8) p.copy(f.enu.localToWorld(local.setY(0.8)));
    }
  };

  /** 摆放机体：分离后的参考点由组合体中心平滑过渡到各舱自身中心。 */
  pose(craft: Craft, S: SatSnap, a: Telemetry, b: Telemetry, f: number, focus: Vec3, center: T.Vector3, t: number, dt: number) {
    const C = this.capsule,
      L = this.lunar;
    const split = !!C || !!L?.separated;
    if (!split) this.sepT = null;
    else this.sepT ??= t;
    if (this.sepT !== null && t < this.sepT) this.sepT = t;
    const keep = split ? 1 - ease(t - this.sepT!, 0, 14) : 1;
    if (craft instanceof MengzhouModel) {
      craft.capsule.update(C, t, dt);
      if (!C) {
        if (craft.frameSize) craft.join();
        return;
      }
      craft.solo(C, dt);
      craft.capsule.group.position.x = CAPSULE_X * keep;
      if (C.phase === 'SPLASHED') craft.root.position.addScaledVector(craft.root.position.clone().sub(center).normalize(), ((this.field?.heave ?? 0) - 1.25 * ease(C.sinceLanding, 0, 1.6)) * KM);
      const part = craft.service.group;
      const s = C.service;
      if (s) {
        if (part.parent !== this.scene) {
          this.scene.add(part);
          part.scale.setScalar(KM);
        }
        const p = a.capsule?.service,
          q = b.capsule?.service;
        const r = p && q ? hermiteR(p.r, p.v, q.r, q.v, b.t - a.t, f) : s.r;
        bodyQuat(p && q ? slerpQ(p.q, q.q, f) : s.q, part.quaternion);
        eciToScene(r, focus, part.position).addScaledVector(new T.Vector3(1, 0, 0).applyQuaternion(part.quaternion), SERVICE_X * keep * KM);
        part.visible = s.alive && part.position.length() < 60;
        craft.service.setHeat(ease(s.heat, 20, 300));
        craft.setWings(s.heat < 90);
        this.plume.update(dt, part.position, eciDir(s.v), s.alive ? s.heat : 0, 3.2, !s.alive, part.position.length() < 200);
      }
      const shed = C.shieldBody;
      const dish = craft.capsule.shield;
      if (shed) {
        if (dish.parent !== this.scene) {
          this.home = dish.parent;
          this.scene.add(dish);
          dish.scale.setScalar(KM);
        }
        const p = a.capsule?.shieldBody,
          q = b.capsule?.shieldBody;
        eciToScene(p && q ? lerpV(p.r, q.r, f) : shed.r, focus, dish.position);
        bodyQuat(p && q ? slerpQ(p.q, q.q, f) : shed.q, dish.quaternion).multiply(TURN);
        dish.position.addScaledVector(new T.Vector3(0, 1, 0).applyQuaternion(dish.quaternion), 1.6 * KM);
        dish.visible = shed.alive;
      } else if (dish.parent === this.scene) this.dock(craft);
    } else if (craft instanceof LanyueModel) {
      craft.update(L, dt);
      if (!L?.separated) return;
      craft.lander.position.x = LANDER_X * keep;
      const part = craft.stage;
      const s = L.stage;
      if (part.parent !== this.scene) {
        this.scene.add(part);
        part.scale.setScalar(KM);
      }
      part.visible = !!s?.alive;
      if (s) {
        const p = a.lunar?.stage,
          q = b.lunar?.stage;
        const r = p && q ? lerpV(p.r, q.r, f) : s.r;
        bodyQuat(p && q ? slerpQ(p.q, q.q, f) : s.q, part.quaternion);
        part.position.copy(eciDir(r)).multiplyScalar(KM).add(this.view.center).addScaledVector(new T.Vector3(1, 0, 0).applyQuaternion(part.quaternion), STAGE_X * keep * KM);
      }
      craft.clearance = L.legs > 0 ? L.alt + 1.05 : Infinity;
      craft.setThrust(S.burning, S.rcsOn ? S.tauRcs : null, t, L.throttle);
    }
  }
  private home: T.Object3D | null = null;

  /** 大底装回返回舱 */
  private dock(craft: MengzhouModel) {
    const dish = craft.capsule.shield;
    this.home?.add(dish);
    dish.position.set(0, 0, 0);
    dish.quaternion.identity();
    dish.scale.setScalar(1);
  }

  /** 机位确定之后更新地表。返回相机是否处于月面近景。 */
  surfaces(craft: Craft, camera: T.PerspectiveCamera, center: T.Vector3, gmst: number, sun: T.Vector3, time: number, dt: number, show: boolean, simDt: number) {
    const C = this.capsule,
      L = this.lunar;
    if (this.field && C) {
      const down = C.phase === 'LANDED' || C.phase === 'SPLASHED' || C.phase === 'FAILED';
      if (down && !this.touched && C.sinceLanding < 4) this.field.touch();
      this.touched = down;
      this.field.update(center, gmst, sun, time, simDt, craft.root.position, camera, show);
    }
    const high = this.moonHeight(camera.position);
    const near = show && high < 2600;
    if (this.ground && this.ground.body !== this.body.id) {
      this.ground.dispose();
      this.ground = null;
    }
    if (near && !this.ground) {
      this.ground = new LunarGround(this.body.id);
      this.ground.setMap(this.map);
      this.scene.add(this.ground.group);
    }
    this.wash = L && L.separated && L.throttle > 0 && L.legs > 0 ? Math.sqrt(L.throttle) * (1 - ease(L.alt, 5, 58)) : 0;
    if (L?.phase === 'FAILED') this.wash = Math.max(0, 1 - (this.crash += dt) / 5);
    else this.crash = 0;
    if (!this.ground) return false;
    if (!near) {
      this.ground.group.visible = false;
      return false;
    }
    if (L) {
      if (L.landing) this.ground.setHome((L.landing.lat * Math.PI) / 180, (L.landing.lon * Math.PI) / 180, 1);
      else if (L.separated && L.alt < 6000) {
        const p = moonPoint(L.r, bodyQuat(L.frame));
        this.ground.setHome(p.lat, p.lon, 1 - ease(L.alt, 700, 4500));
      }
    }
    this.ground.update(this.view, camera, sun, simDt, this.wash, L?.phase === 'LANDED');
    return true;
  }
  private crash = 0;
}
const TURN = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), -Math.PI / 2);
