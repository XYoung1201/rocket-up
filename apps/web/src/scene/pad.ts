/** 局部工位用米建模，先定位于 ECEF，再随地球转到以观察对象为原点的场景。 */
import * as T from 'three';
import { geodeticToEcef, enuBasis, DEG, type VehicleGeometry } from '@rocket-up/core';
import { ease } from './kinematics';
import { padFinishes, tower, launchTable } from './gantry';
import { landscape, mastTips, rangeFacilities } from './range';
import { PadEffects } from './padfx';
import { ApronLight } from './apronLight';
import { storm } from './weather';

const axes = (v: number[]) => new T.Vector3(v[0], v[2], -v[1]);

export class LaunchSite {
  readonly frame = new T.Group();
  readonly enu = new T.Group(); // 东、天、南
  private readonly station = new T.Group();
  private readonly padEcef: T.Vector3;
  private readonly ground: ReturnType<typeof landscape>;
  private readonly arms: T.Group[];
  private readonly hoist: T.Group;
  private readonly clamps: T.Group[];
  private readonly stopAngle: number;
  private readonly paint = padFinishes();
  private readonly effects: PadEffects;
  readonly apron: ApronLight;
  readonly opening: number;
  /** 避雷塔尖，场区局部坐标 m */
  readonly masts: T.Vector3[];
  private readonly concrete: T.MeshStandardMaterial;
  daylight = 1;
  private readonly lights: T.SpotLight[] = [];
  private readonly reflected: T.PointLight[] = [];
  private readonly up: T.Vector3;
  private readonly sunDir = { value: new T.Vector3() };
  private readonly stroke: number;

  constructor(
    lat: number,
    lon: number,
    alt: number,
    siteId: string,
    H: number,
    g: VehicleGeometry,
    sky: Record<string, T.IUniform>,
  ) {
    this.padEcef = axes(geodeticToEcef(lat * DEG, lon * DEG, alt + 0.5)).multiplyScalar(0.001);
    const b = enuBasis(lat * DEG, lon * DEG);
    this.up = axes(b.u);
    const basis = new T.Matrix4().makeBasis(axes(b.e), this.up, axes(b.n).negate());
    this.enu.quaternion.setFromRotationMatrix(basis);
    this.enu.scale.setScalar(0.001);
    this.frame.add(this.enu);
    const { root, arms, hoist } = tower(this.paint, H, g);
    const { decks, clamps, opening, stopAngle } = launchTable(this.paint, g);
    this.stopAngle = stopAngle;
    this.hoist = hoist;
    this.arms = arms;
    this.stroke = g.boosters ? g.boosters.diameter + 0.37 : 0.62;
    this.clamps = clamps;
    this.ground = landscape(siteId, sky);
    this.opening = opening;
    this.effects = new PadEffects(opening, g, H);
    this.apron = new ApronLight(Math.sqrt(g.diameter / 3.35), g.stages[0].solid ? 0 : -3);
    this.station.add(this.apron.mesh);
    const { day, coast } = this.ground.material.uniforms;
    this.station.add(
      root,
      decks,
      rangeFacilities(this.paint, H, siteId, { day, sunDir: this.sunDir }, coast.value, opening + 2.51),
      this.effects.group,
    );
    this.enu.add(this.ground, this.station);
    this.masts = mastTips(H);
    this.concrete = (this.station.getObjectByName('场坪') as T.Mesh).material as T.MeshStandardMaterial;
    // 两座投光灯舱由对角方向照向箭体。灯光的衰减距离以 km 计。
    for (const s of [-1, 1]) {
      const lamp = new T.SpotLight(s > 0 ? 0xe5efff : 0xffe7bd, 0, H * 0.0024, 0.55, 0.62, 2);
      lamp.position.set(s * H * 0.62, H * (s < 0 ? 0.49 : 0.24), s * H * 0.85);
      lamp.target.position.set(0, H * (s < 0 ? 0.62 : 0.48), 0);
      this.lights.push(lamp);
      this.station.add(lamp, lamp.target);
      const reflection = new T.PointLight(0xff9637, 0, 0.041, 1.48);
      reflection.position.set(s * 9, -2.51, 0.18);
      this.reflected.push(reflection);
      this.station.add(reflection);
    }
  }

  update(
    center: T.Vector3,
    gmst: number,
    sun: T.Vector3,
    t: number,
    clock: number,
    enabled: boolean,
    thrust: number,
    lift: number,
  ) {
    this.frame.rotation.y = gmst;
    this.frame.position.copy(this.padEcef).applyQuaternion(this.frame.quaternion).add(center);
    const elevation = this.up.clone().applyQuaternion(this.frame.quaternion).dot(sun);
    const day = ease(elevation, -0.16, 0.21);
    // 天色昏暗时，场区灯光提前点亮。
    const dusk = Math.max(1 - ease(elevation, -0.08, 0.16), 0.55 * storm.value.w ** 2);
    this.ground.material.uniforms.day.value = this.daylight = day;
    // 雨水打湿场坪：颜色变深、反光增强。
    const wet = storm.value.y;
    this.concrete.color.setScalar(1 - 0.42 * wet);
    this.concrete.roughness = 0.95 - 0.6 * wet;
    this.concrete.metalness = 0.018 + 0.16 * wet;
    this.sunDir.value.copy(sun);
    this.hoist.rotation.y = -0.87 - 1.04 * ease(t, -26, -12);
    this.arms.forEach((a, i) => {
      const start = -10 + i * 0.42;
      a.position.x = 4.41 - (i === 0 ? this.stroke : 0.64) * ease(t, start, start + 1.46);
      a.rotation.y = -1.47 * ease(t, start + 1.21, start + 4.3);
    });
    this.clamps.forEach((a) => (a.rotation.x = this.stopAngle * ease(t, -0.054, 0.435)));
    const blink = Math.cos(clock * 4.7);
    this.paint.beacon.color.setRGB(0.41 + 4.6 * ease(blink, 0.45, 0.83), 0.017, 0.002);
    this.paint.lamp.color.setRGB(1.08 + 5.9 * dusk, 0.95 + 5.6 * dusk, 0.76 + 4.9 * dusk);
    this.lights.forEach((l, i) => (l.intensity = (i ? 0.0176 : 0.028) * dusk));
    this.reflected.forEach(
      (l, i) =>
        (l.intensity =
          (0.028 + 0.016 * ease(t, 0, 0.25)) * thrust * (0.91 + 0.117 * Math.sin(t * 39 + i * 4)) * (1 - ease(t, 1.64, 4.27))),
    );
    this.effects.update(t, clock, day, enabled);
    if (lift < 6000) this.apron.update(t, day, sun, this.enu, thrust / (1 + Math.pow(lift / 79, 2)), enabled);
  }
  /** 把地固系场景坐标落到近景地形表面。超出近景地皮时返回 null。 */
  surfaceAt(ecef: T.Vector3) {
    const local = ecef.clone().sub(this.padEcef).applyQuaternion(this.enu.quaternion.clone().invert()).multiplyScalar(1000);
    if (Math.hypot(local.x, local.z) > 8500) return null;
    const ray = new T.Raycaster(new T.Vector3(local.x, 6000, local.z), new T.Vector3(0, -1, 0));
    const world = this.ground.matrixWorld.clone();
    this.ground.matrixWorld.identity();
    const hit = ray.intersectObject(this.ground, false)[0];
    this.ground.matrixWorld.copy(world);
    return hit ? hit.point.multiplyScalar(0.001).applyQuaternion(this.enu.quaternion).add(this.padEcef) : null;
  }

  setRange(camera: T.Camera, near = true) {
    const d = camera.position.distanceTo(this.frame.position);
    this.frame.visible = near && d < 19;
    this.ground.material.uniforms.fade.value = 1 - ease(d, 6, 19);
    this.station.visible = d < 5;
  }
}
