/** 返回途中的芯一级：接管分离后的一级箭体，驱动栅格舵、支腿、姿控喷流、尾焰、着陆场和扬尘。 */
import * as T from 'three';
import type { RecoverySnap, Vec3 } from '@rocket-up/core';
import type { RocketModel } from './rocket';
import { GroundSplash } from './groundSplash';
import { LandingDust } from './landingDust';
import { disposeModels } from './hardware';
import { ease } from './kinematics';
import { recoveryEngineIndices } from './recoveryHardware';
import { RECOVERY_SITE_NEAR_RANGE_M, RecoverySite, rtlsLandHeight, type SiteWeather } from './recoverySite';
import { KM, bodyQuat, eciToScene } from './util';

export class ReturningCore {
  readonly root = new T.Group();
  readonly light = new T.PointLight(0xff953f, 0, 0.05, 1.35);
  site: RecoverySite | null = null;
  /** 尾焰吹地强度 0..1，同时供声音使用 */
  wash = 0;
  /** 箭体轴在当地的朝向，机位据此取景 */
  readonly axis = new T.Vector3(1, 0, 0);
  private inner = new T.Group();
  private splash = new GroundSplash();
  private dust: LandingDust | null = null;
  private siteKey = '';
  private ignition: number[] = [];
  private last = -Infinity;
  private local = new T.Vector3();
  private turn = new T.Quaternion();
  private flame = new T.Color();

  constructor(private scene: T.Scene) {
    this.inner.rotation.z = -Math.PI / 2;
    this.root.add(this.inner);
    this.root.scale.setScalar(KM);
    this.root.visible = false;
    scene.add(this.root, this.light);
  }

  /** 把借来的一级箭体还给全箭模型，随后可以安全重建或复位。 */
  release(rocket: RocketModel) {
    const stage = rocket.stages[0];
    if (stage?.parent === this.inner) rocket.inner.add(stage);
    rocket.rig?.setDeploy(0, 0);
    this.root.visible = false;
    this.light.intensity = 0;
    this.wash = 0;
    this.last = -Infinity;
    this.ignition = [];
    this.splash.hide();
    this.dust?.reset();
  }

  /** 着陆场随规划落点变化。返回 true 表示新建了场景物体，需要预编译。 */
  prepare(rec: RecoverySnap | null) {
    const key = rec ? [rec.site.type, rec.site.lat.toFixed(5), rec.site.lon.toFixed(5), rec.site.alt.toFixed(1)].join() : '';
    if (key === this.siteKey) return false;
    this.siteKey = key;
    if (this.site) {
      this.splash.mesh.removeFromParent();
      this.site.frame.removeFromParent();
      disposeModels(this.site.frame);
      this.site = this.dust = null;
    }
    if (!rec) return false;
    this.site = new RecoverySite(rec.site);
    this.dust = new LandingDust(this.site.isWater);
    this.site.enu.add(this.dust.mesh, this.splash.mesh);
    this.scene.add(this.site.frame);
    return true;
  }

  update(
    rec: RecoverySnap,
    rocket: RocketModel,
    focus: Vec3,
    center: T.Vector3,
    gmst: number,
    t: number,
    clock: number,
    sun: T.Vector3,
    dt: number,
    camera: T.Camera,
    show: boolean,
    local: boolean,
    weather: SiteWeather | null,
    flash: number,
  ) {
    const site = this.site!;
    site.update(center, gmst, clock, sun, weather, flash);
    site.frame.updateMatrixWorld(true);
    site.setRange(camera, show && local);
    this.root.visible = rec.active && show;
    this.light.intensity = 0;
    this.wash = 0;
    if (!rec.active) return;
    const rig = rocket.rig!;
    const stage = rocket.stages[0];
    if (stage.parent !== this.inner) {
      this.inner.add(stage);
      this.last = -Infinity;
    }
    stage.visible = true;
    eciToScene(rec.r, focus, this.root.position);
    bodyQuat(rec.q, this.root.quaternion);
    this.axis.set(1, 0, 0).applyQuaternion(this.root.quaternion);
    // 物理落点以箭体基准面计，支腿伸出后足底更低，把模型抬高同样的距离。
    this.root.position.addScaledVector(this.axis, rig.legGroundLift * ease(rec.legs) * KM);

    // 尾焰沿箭轴打到地面的距离
    let clearance = Infinity;
    const hit = this.local;
    site.enu.worldToLocal(hit.copy(this.root.position));
    if (Math.hypot(hit.x, hit.z) < RECOVERY_SITE_NEAR_RANGE_M) {
      const ground = (x: number, z: number) => (site.isWater ? 0 : rtlsLandHeight(x, z, rec.site.alt));
      const h = Math.max(0, hit.y - ground(hit.x, hit.z));
      const down = this.axis.clone().applyQuaternion(site.enu.getWorldQuaternion(this.turn).invert());
      clearance = h / Math.max(0.3, down.y);
      hit.x -= down.x * clearance;
      hit.z -= down.z * clearance;
      hit.y = ground(hit.x, hit.z);
    }

    rig.setDeploy(ease(rec.grid), ease(rec.legs), rec.gridDefl);
    rig.updateRcs(rec.rcsOn, rec.rcsTorque, clock, dt);
    const firing = rec.engineOn && rec.throttle > 0.01;
    const jets = rocket.plumes.filter((p) => p.stage === 0);
    const lit = new Set(firing ? recoveryEngineIndices(jets.length, rec.enginesOn) : []);
    if (t < this.last - 0.5) this.ignition = [];
    this.last = t;
    const pressure = Math.exp(-Math.max(0, rec.alt) / 8500);
    const vacuum = T.MathUtils.clamp(1 - Math.pow(pressure, 0.275), 0, 1);
    let contact = 0;
    jets.forEach(({ jet }, i) => {
      if (!lit.has(i)) {
        delete this.ignition[i];
        jet.update(0, vacuum, t);
        return;
      }
      this.ignition[i] ??= t;
      contact = Math.max(contact, jet.update(rec.throttle, vacuum, t, t - this.ignition[i], clearance));
    });
    // 场坪湿透后扬不起多少尘。
    this.wash = firing ? contact * (1 - 0.6 * (weather?.rain ?? 0)) : 0;

    const spec = rocket.geom.stages[0];
    if (firing) {
      const D = spec.diameter;
      this.light.position.copy(this.root.position).addScaledVector(this.axis, -Math.min(D * 0.85, clearance * 0.6) * KM);
      this.light.color.set(spec.fuel === 'hydrolox' ? 0x91bfff : 0xff953f);
      this.light.distance = 0.05 + 0.05 * contact;
      this.light.intensity = 0.034 * rec.throttle * (0.7 + 0.1 * rec.enginesOn) * (1 + 0.09 * Math.sin(t * 53)) * (1 + contact);
      if (contact > 0.002) {
        const radius = D * (2 + 2.2 * contact);
        this.splash.update(
          contact * Math.min(1.05, 0.55 + 0.62 * Math.sqrt(rec.throttle)) * site.currentFade,
          t,
          radius,
          radius * 0.17,
          spec.flame,
          spec.flameCore,
          spec.fuel,
          4.37,
        );
        this.splash.mesh.position.set(hit.x, hit.y + 0.1, hit.z);
      } else this.splash.hide();
    } else this.splash.hide();
    const near = 1 - ease(rec.alt - rec.site.alt, 45, 230);
    this.flame.set(spec.flame);
    this.dust?.update(dt, firing ? near * Math.sqrt(rec.throttle) : 0, hit.x, hit.z, site.daylight, this.flame, site.currentFade);
  }
}
