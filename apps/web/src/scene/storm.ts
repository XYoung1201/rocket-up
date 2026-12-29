/** 雨幕、雨点水花、风吹草屑与闪电。几何以相机为中心循环铺设，坐标为场区局部系（东、天、南，米）。 */
import * as T from 'three';
import type { Air } from '../ui/climate';
import { ease } from './kinematics';
import { rand } from './util';
import { storm } from './weather';

const head = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
uniform vec3 eye;
uniform vec2 drift;
uniform float time,ground,wind;
attribute vec4 seed;`;
const tail = /* glsl */ `
  gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
  #include <logdepthbuf_vertex>`;
/** 点精灵按米给尺寸，场景单位为 km */
const pointSize = (metres: string, cap: string) => `gl_PointSize=min(${cap},${metres}*.001*lens/max(1.e-5,gl_Position.w));`;

const rainVertex = /* glsl */ `${head}
attribute float end;
uniform vec3 box;
varying float alpha;
void main(){
  float speed=17.+9.*seed.w;
  float lean=5.+7.*fract(seed.w*7.3);
  // 漂移量由逐帧积分得到，风速变化时整片雨幕不会错位跳动。
  vec3 q=seed.xyz*box+vec3(drift.x*lean,-speed*time,drift.y*lean);
  vec3 rel=mod(q-eye+box*.5,box)-box*.5;
  vec3 edge=smoothstep(vec3(0.),box*.14,box*.5-abs(rel));
  vec3 dir=normalize(vec3(WIND*wind*lean,-speed).xzy);
  vec3 p=eye+rel-dir*end*speed*.03;
  alpha=edge.x*edge.y*edge.z*(1.-end*.8)*(.45+.55*fract(seed.w*13.7))*smoothstep(1.4,4.5,length(rel))*step(ground,p.y);
  ${tail}
}`;
const rainFragment = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform float amount,day,flash;
varying float alpha;
void main(){
  #include <logdepthbuf_fragment>
  gl_FragColor=vec4(mix(vec3(.1,.13,.18),vec3(.66,.73,.81),day)+flash*vec3(.5,.6,.8),alpha*amount);
}`;
const splashVertex = /* glsl */ `${head}
uniform float lens;
varying float life,alpha;
void main(){
  vec2 rel=mod(seed.xy*80.-eye.xz+40.,80.)-40.;
  float beat=time*(1.5+seed.w)+seed.z;
  life=fract(beat);
  // 每次落点换到附近的新位置，水花不会在原地反复闪。
  vec2 hop=fract(sin(vec2(floor(beat)+seed.x*91.,floor(beat)+seed.y*57.))*437.58)*5.;
  vec3 p=vec3(eye.x+rel.x+hop.x,ground+.05,eye.z+rel.y+hop.y);
  alpha=(1.-life)*(1.-smoothstep(24.,40.,length(rel)));
  ${tail}
  ${pointSize('(.12+life*.42)', '26.')}
}`;
const splashFragment = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform float amount,day,flash;
varying float life,alpha;
void main(){
  #include <logdepthbuf_fragment>
  vec2 q=(gl_PointCoord-.5)*2.;
  q.y*=2.4;
  float r=length(q);
  float ring=smoothstep(.62,.8,r)*(1.-smoothstep(.84,1.,r));
  float drop=(1.-smoothstep(0.,.5,r))*(1.-smoothstep(.1,.35,life));
  float a=(ring*.7+drop)*alpha*amount;
  if(a<.01)discard;
  gl_FragColor=vec4(mix(vec3(.15,.19,.25),vec3(.82,.88,.94),day)+flash*vec3(.5,.6,.8),a);
}`;
const leafVertex = /* glsl */ `${head}
uniform float lens;
varying float spin,tone,alpha;
void main(){
  float lean=9.+8.*seed.w;
  vec2 rel=mod(seed.xy*90.+drift*lean-eye.xz+45.,90.)-45.;
  float gust=sin(time*(.7+seed.w)+seed.x*44.);
  vec3 p=vec3(eye.x+rel.x,ground+.3+seed.z*seed.z*15.+gust*1.4,eye.z+rel.y);
  spin=time*(2.+5.*seed.w)+seed.x*30.;
  tone=seed.w;
  alpha=(1.-smoothstep(30.,45.,length(rel)))*smoothstep(2.,5.,length(rel))*step(ground,p.y);
  ${tail}
  ${pointSize('(.16+.12*seed.y)', '20.')}
}`;
const leafFragment = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform float amount,day;
varying float spin,tone,alpha;
void main(){
  #include <logdepthbuf_fragment>
  vec2 q=(gl_PointCoord-.5)*2.;
  q=mat2(cos(spin),sin(spin),-sin(spin),cos(spin))*q;
  q.y*=1.7+3.*abs(sin(spin*.73));
  float a=(1.-smoothstep(.7,.95,length(q)))*alpha*amount;
  if(a<.02)discard;
  gl_FragColor=vec4(mix(vec3(.16,.2,.06),vec3(.42,.31,.11),tone)*(.08+.92*day),a);
}`;
const boltVertex = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec3 along;
attribute vec2 rib;
varying float side;
void main(){
  side=rib.x;
  vec4 a=modelViewMatrix*vec4(position,1.);
  vec3 dir=mat3(modelViewMatrix)*along;
  vec2 n=normalize(vec2(-dir.y,dir.x)+1.e-9);
  // 远处闪电至少保留约两个像素宽，不会断成虚线。
  a.xy+=n*rib.x*max(rib.y*.001,-a.z*.0016);
  gl_Position=projectionMatrix*a;
  #include <logdepthbuf_vertex>
}`;
const boltFragment = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform float power;
varying float side;
void main(){
  #include <logdepthbuf_fragment>
  float e=1.-abs(side);
  float core=smoothstep(.62,.9,e);
  gl_FragColor=vec4(vec3(.42,.58,1.)*e*e*1.6+vec3(5.,5.6,7.)*core,1.)*power;
}`;

const WIND = new T.Vector2(0.84, 0.54);
const define = { WIND: `vec2(${WIND.x},${WIND.y})` };

export class StormEffects {
  readonly group = new T.Group();
  /** 闪电亮度 0..1，照亮云层、地面与雨幕 */
  flash = 0;
  onStrike: (distance: number, strength: number) => void = () => {};
  /** 最近一次闪电到相机的距离 m，供雷声延迟 */
  strikeDistance = 0;
  private u = {
    eye: { value: new T.Vector3() },
    drift: { value: new T.Vector2() },
    time: { value: 0 },
    ground: { value: 0 },
    wind: { value: 0 },
    day: { value: 1 },
    flash: { value: 0 },
    lens: { value: 1000 },
  };
  private rain: { value: number }[] = [];
  private splash = { value: 0 };
  private leaf = { value: 0 };
  private bolt: T.Mesh<T.BufferGeometry, T.ShaderMaterial>;
  private age = Infinity;
  private power = 0;
  private random = rand(4021);

  constructor() {
    this.group.name = '天气';
    this.group.matrixAutoUpdate = false;
    for (const [count, w, h, opacity] of [
      [5200, 44, 34, 0.42],
      [6400, 150, 90, 0.2],
    ]) {
      const amount = { value: 0 };
      this.rain.push(amount);
      const geo = this.seeds(count, 2);
      const lines = new T.LineSegments(geo, this.material(rainVertex, rainFragment, { amount, box: { value: new T.Vector3(w, h, w) } }));
      lines.userData.opacity = opacity;
      this.add(lines);
    }
    this.add(new T.Points(this.seeds(900, 1), this.material(splashVertex, splashFragment, { amount: this.splash })));
    this.add(new T.Points(this.seeds(240, 1), this.material(leafVertex, leafFragment, { amount: this.leaf })));
    this.bolt = new T.Mesh(
      new T.BufferGeometry(),
      new T.ShaderMaterial({ uniforms: { power: { value: 0 } }, vertexShader: boltVertex, fragmentShader: boltFragment, transparent: true, depthWrite: false, side: T.DoubleSide, blending: T.AdditiveBlending }),
    );
    this.shape(new T.Vector3(0, 900, -4000), 1);
    this.add(this.bolt);
  }

  private add(o: T.Mesh | T.Points | T.LineSegments) {
    o.frustumCulled = false;
    o.renderOrder = 11;
    this.group.add(o);
  }
  private material(vertexShader: string, fragmentShader: string, extra: Record<string, T.IUniform>) {
    return new T.ShaderMaterial({ uniforms: { ...this.u, ...extra }, defines: define, vertexShader, fragmentShader, transparent: true, depthWrite: false });
  }
  private seeds(count: number, repeat: number) {
    const seed = new Float32Array(count * repeat * 4);
    const end = new Float32Array(count * repeat);
    for (let i = 0; i < count; i++) {
      const s = [0, 1, 2, 3].map(() => this.random());
      for (let k = 0; k < repeat; k++) {
        seed.set(s, (i * repeat + k) * 4);
        end[i * repeat + k] = k;
      }
    }
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(new Float32Array(count * repeat * 3), 3));
    g.setAttribute('seed', new T.BufferAttribute(seed, 4));
    g.setAttribute('end', new T.BufferAttribute(end, 1));
    return g;
  }

  /** 从云底到 tip 的折线主通道，沿途生出逐级变细的分叉。 */
  private shape(tip: T.Vector3, strength: number) {
    const rnd = this.random;
    const pos: number[] = [],
      along: number[] = [],
      rib: number[] = [],
      index: number[] = [];
    const path = (from: T.Vector3, to: T.Vector3, width: number, depth: number) => {
      const n = depth ? 9 : 30;
      const span = from.distanceTo(to);
      const pts: T.Vector3[] = [];
      const offset = new T.Vector3();
      for (let i = 0; i <= n; i++) {
        offset.multiplyScalar(0.74).add(new T.Vector3(rnd() - 0.5, (rnd() - 0.5) * 0.3, rnd() - 0.5).multiplyScalar(span * 0.055));
        pts.push(from.clone().lerp(to, i / n).addScaledVector(offset, Math.sin((Math.PI * i) / n)));
      }
      const base = pos.length / 3;
      pts.forEach((p, i) => {
        const d = pts[Math.min(n, i + 1)].clone().sub(pts[Math.max(0, i - 1)]);
        const w = width * (depth ? 1 - 0.85 * (i / n) : 1);
        for (const s of [-1, 1]) {
          pos.push(...p.toArray());
          along.push(...d.toArray());
          rib.push(s, w);
        }
        if (i < n) index.push(base + i * 2, base + i * 2 + 1, base + i * 2 + 2, base + i * 2 + 1, base + i * 2 + 3, base + i * 2 + 2);
      });
      if (depth > 1) return;
      for (let k = 0; k < (depth ? 1 : 5); k++) {
        const at = pts[2 + Math.floor(rnd() * (n * 0.7))];
        const reach = span * (0.13 + 0.16 * rnd());
        path(at, at.clone().add(new T.Vector3((rnd() - 0.5) * 1.6, -0.75, (rnd() - 0.5) * 1.6).multiplyScalar(reach)), width * 0.45, depth + 1);
      }
    };
    path(tip.clone().add(new T.Vector3((rnd() - 0.5) * 700, 0, (rnd() - 0.5) * 700)).setY(1900), tip, 5 * strength, 0);
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    g.setAttribute('along', new T.Float32BufferAttribute(along, 3));
    g.setAttribute('rib', new T.Float32BufferAttribute(rib, 2));
    g.setIndex(index);
    this.bolt.geometry.dispose();
    this.bolt.geometry = g;
  }

  /** mast 为避雷塔尖；没有避雷塔或随机落在别处时，闪电打在数公里外。 */
  strike(strength: number, masts: T.Vector3[]) {
    const near = masts.length && this.random() < 0.3;
    const a = this.random() * Math.PI * 2;
    const d = 2200 + 3600 * this.random();
    const tip = near ? masts[Math.floor(this.random() * masts.length)] : new T.Vector3(Math.cos(a) * d, this.u.ground.value, Math.sin(a) * d);
    this.shape(tip, strength);
    this.strikeDistance = tip.distanceTo(this.u.eye.value);
    this.onStrike(this.strikeDistance, strength);
    this.age = 0;
    this.power = strength * (near ? 1 : 0.72);
  }

  /** anchor 为场区局部系（米），near 表示相机在云底以下的程度 0..1。 */
  update(dt: number, air: Air, anchor: T.Object3D, eye: T.Vector3, ground: number, water: boolean, day: number, near: number, lens: number) {
    const u = this.u;
    this.group.matrix.copy(anchor.matrixWorld);
    this.group.matrixWorldNeedsUpdate = true;
    this.age += dt;
    // 一次回击由几个快速衰减的脉冲组成。
    let f = 0;
    for (const [t, k, w] of [
      [0, 1, 0.09],
      [0.13, 0.55, 0.07],
      [0.24, 0.85, 0.16],
    ])
      if (this.age >= t) f = Math.max(f, k * Math.exp(-(this.age - t) / w));
    this.flash = this.age < 1.2 ? f * this.power : 0;
    this.bolt.material.uniforms.power.value = this.flash;
    this.bolt.visible = this.flash > 0.01;
    const clock = u.time.value + dt;
    const wind = air.wind * (0.8 + 0.2 * Math.sin(clock * 0.8) + 0.1 * Math.sin(clock * 1.9));
    u.time.value = clock;
    u.drift.value.addScaledVector(WIND, wind * dt);
    u.eye.value.copy(eye);
    u.ground.value = ground;
    u.wind.value = wind;
    u.day.value = day;
    u.flash.value = this.flash;
    u.lens.value = lens;
    const rain = air.rain * near;
    this.rain.forEach((r, i) => (r.value = rain * (i ? 0.2 : 0.42)));
    const low = 1 - ease(eye.y - ground, 25, 70);
    this.splash.value = rain * low * 0.85;
    this.leaf.value = water ? 0 : ease(wind, 0.5, 0.95) * (1 - 0.8 * air.rain) * near * low;
    const [a, b, splash, leaf] = this.group.children;
    a.visible = b.visible = rain > 0.004;
    splash.visible = this.splash.value > 0.004;
    leaf.visible = this.leaf.value > 0.004;
    this.group.visible = near > 0;
  }
}
export { storm };
