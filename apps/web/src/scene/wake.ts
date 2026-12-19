import * as T from 'three';
import type { RocketSnap, VehicleGeometry } from '@rocket-up/core';
import { KM } from './util';

const spacing = 15; // 沿地固航迹的空间采样间隔，m
const capacity = 4608;
const northPole = new T.Vector3(0, 1, 0);

/** 相邻的遥测帧长短不一，按行程而非帧数投放烟团。相机变焦、隐藏和暂停不改变历史。 */
export class WakeSamples {
  readonly origin = new T.Vector3();
  readonly head = new T.Vector3();
  readonly buffer = new T.InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(T.DynamicDrawUsage);
  readonly weight = new T.InstancedBufferAttribute(new Float32Array(capacity), 1).setUsage(T.DynamicDrawUsage);
  count = 0;
  private previous: T.Vector3 | null = null;
  private previousT = 0;
  private previousPower = 0;
  private remaining = spacing;
  private sample = new T.Vector3();

  clear() {
    this.count = 0;
    this.previous = null;
    this.remaining = spacing;
    this.head.set(0, 0, 0);
  }

  add(ecef: T.Vector3, t: number, power: number) {
    if (this.previous && t < this.previousT) this.clear();
    if (!this.previous) {
      this.origin.copy(ecef);
      this.previous = new T.Vector3();
      this.previousT = t;
      this.previousPower = power;
    }
    this.head.subVectors(ecef, this.origin).multiplyScalar(1 / KM);
    if (t === this.previousT) return;
    const step = this.previous.distanceTo(this.head);
    const before = this.count;
    if (step > 0 && (power > 0 || this.previousPower > 0)) {
      while (this.remaining <= step && this.count < capacity) {
        const f = this.remaining / step;
        const x = this.sample.lerpVectors(this.previous, this.head, f);
        const birth = T.MathUtils.lerp(this.previousT, t, f);
        const mass = T.MathUtils.lerp(this.previousPower, power, f);
        this.buffer.setXYZW(this.count, x.x, x.y, x.z, birth);
        this.weight.setX(this.count, mass);
        this.count++;
        this.remaining += spacing;
      }
      this.remaining = Math.max(0, this.remaining - step);
    } else if (step > 0) this.remaining = spacing;
    if (before !== this.count) {
      this.buffer.needsUpdate = true;
      this.weight.needsUpdate = true;
    }
    this.previous.copy(this.head);
    this.previousT = t;
    this.previousPower = power;
  }
}

export function particulateDensity(lift: number, throttle: number, solid: boolean, fuel: string) {
  const air = 1 - T.MathUtils.smoothstep(lift, 12500, 41000);
  return (solid ? 1 : fuel === 'hydrolox' ? 0.044 : 0.148) * air * throttle;
}

export function distantWeight(km: number) {
  return T.MathUtils.smoothstep(km, 2.55, 3.98);
}

const vertexShader = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec4 parcel;
attribute float mass;
uniform vec3 head,east,north,jetAxis,sun;
uniform float met,blend,altitude;
varying vec2 plane;
varying vec3 anchor,light;
varying float age,depth;
void main(){
  age=max(0.,met-parcel.w);
  float d=length(parcel.xyz-head);
  // 近段仍在箭体局部系中做高密度积分，远段过渡到地固系。过渡区随距离加宽。
  float free=smoothstep(690.,2210.,d);
  float weight=mix(smoothstep(960.,1350.,d),1.,blend)*smoothstep(5.,45.,d);
  float slow=1.-exp(-age*.044);
  float width=11.+(1.-exp(-d*.00156))*49.+slow*83.;
  vec3 center=mix(head-jetAxis*d,parcel.xyz,free);
  vec3 drift=east*(2.89+.76*sin(parcel.w*.22))+north*(.95+.67*cos(parcel.w*.28));
  center+=drift*age*free+.11*width*vec3(sin(parcel.w*.95),cos(parcel.w*1.12),sin(parcel.w*1.42));
  anchor=center*.0032+vec3(0.,-.013*age,0.);
  vec4 eye=modelViewMatrix*vec4(center,1.);
  float distanceKm=length(eye.xyz);
  float fade=(1.-smoothstep(24.,126.,age))*(1.-smoothstep(26.,105.,distanceKm));
  // 薄云和空气的光学厚度随观测距离增加。低层烟团在云层下逐渐被遮挡。
  float beyond=smoothstep(3.,8.,altitude)*(1.-smoothstep(1600.,3450.,length(parcel.xyz)));
  fade*=mix(1.,.23,beyond)*exp(-distanceKm*.031);
  depth=weight*fade*mass*15./width*3.74/(1.+slow*1.25);
  plane=position.xy*2.;
  light=mat3(viewMatrix)*sun;
  if(depth<.0003||eye.z>0.)gl_Position=vec4(2.,2.,2.,1.);
  else {
    eye.xy+=plane*width*.001;
    gl_Position=projectionMatrix*eye;
  }
  #include <logdepthbuf_vertex>
}`;

const fragmentShader = /* glsl */ `
#include <logdepthbuf_pars_fragment>
precision highp sampler3D;
uniform sampler3D field;
uniform mat4 modelViewMatrix;
uniform float day;
varying vec2 plane;
varying vec3 anchor,light;
varying float age,depth;
void main(){
  float r=dot(plane,plane);
  if(r>=1.)discard;
  float z=sqrt(1.-r);
  vec3 surface=vec3(plane,z);
  vec3 local=transpose(mat3(modelViewMatrix))*surface*1000.;
  vec3 p=anchor+local*.191;
  vec2 large=textureLod(field,p,0.).rg-.5;
  vec2 fine=textureLod(field,p*3.21+vec3(.018,0.,-.037)*age,0.).rg-.5;
  float n=dot(large,vec2(.89,.46))+dot(fine,vec2(.55,.32));
  float density=(1.-smoothstep(.21,.97,r-n*.83))*z*max(.1,.79+n*1.2);
  float alpha=1.-exp(-density*depth);
  float shade=clamp(.38+.38*dot(light,surface)+n*.79,.02,.96);
  vec3 color=mix(vec3(.207,.24,.292),vec3(1.09,1.047,1.01),shade)*(.071+day*.929);
  gl_FragColor=vec4(color,alpha);
  #include <logdepthbuf_fragment>
}`;

export class ExhaustTrail {
  private history = new WakeSamples();
  private u = {
    head: { value: this.history.head },
    east: { value: new T.Vector3() },
    north: { value: new T.Vector3() },
    field: { value: null as T.Data3DTexture | null },
    jetAxis: { value: new T.Vector3() },
    sun: { value: new T.Vector3() },
    met: { value: 0 },
    day: { value: 0 },
    blend: { value: 0 },
    altitude: { value: 0 },
  };
  private geometry = new T.InstancedBufferGeometry();
  private up = new T.Vector3();
  mesh: T.Mesh<T.InstancedBufferGeometry, T.ShaderMaterial>;

  constructor(texture: T.Data3DTexture) {
    this.u.field.value = texture;
    const base = new T.PlaneGeometry(1, 1);
    this.geometry.setAttribute('position', base.attributes.position);
    this.geometry.setIndex(base.index);
    this.geometry.setAttribute('parcel', this.history.buffer);
    this.geometry.setAttribute('mass', this.history.weight);
    this.geometry.instanceCount = 0;
    const mat = new T.ShaderMaterial({ uniforms: this.u, vertexShader, fragmentShader, transparent: true, depthWrite: false });
    this.mesh = new T.Mesh(this.geometry, mat);
    this.mesh.scale.setScalar(KM);
    this.mesh.name = '地固尾迹';
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  reset() {
    this.history.clear();
    this.mesh.visible = false;
  }

  update(
    r: RocketSnap | null,
    g: VehicleGeometry,
    where: T.Vector3 | null,
    q: T.Quaternion,
    t: number,
    gmst: number,
    sun: T.Vector3,
    lift: number,
    altitude: number,
    range: number,
    enabled: boolean,
  ) {
    this.mesh.visible = false;
    if (!r || !where || t > 315) return;
    if (t < 0) {
      if (this.history.count) this.history.clear();
      this.history.add(where, 0, 0);
      return;
    }
    const solid = g.stages[0].solid || !!(g.boosters?.solid && r.boostersBurning);
    const power = r.stage === 0 && r.engineOn ? particulateDensity(lift, r.throttle, solid, g.stages[0].fuel) : 0;
    this.history.add(where, t, power);
    if (!enabled || !this.history.count || range > 105) return;
    this.mesh.position.copy(this.history.origin);
    this.up.copy(this.history.origin).normalize();
    const u = this.u;
    u.east.value.set(this.up.z, 0, -this.up.x).normalize();
    u.north.value.crossVectors(this.up, u.east.value);
    u.jetAxis.value.set(1, 0, 0).applyQuaternion(q).applyAxisAngle(northPole, -gmst);
    u.met.value = t;
    u.blend.value = distantWeight(range);
    u.altitude.value = altitude;
    u.sun.value.copy(sun);
    u.day.value = T.MathUtils.smoothstep(this.up.clone().applyAxisAngle(northPole, gmst).dot(sun), -0.16, 0.21);
    this.geometry.instanceCount = this.history.count;
    this.mesh.visible = true;
  }
}
