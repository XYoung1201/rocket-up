/**
 * 卫星再入：迎风面的弓形激波与等离子尾迹，亮度随实时热流变化；结构解体后碎片各自拖着尾迹散开、熄灭。
 * 激波、碎片共用一种沿气流方向的公告板，一次绘制全部实例。
 */
import * as T from 'three';
import { noiseMap } from './noise';
import { KM, rand } from './util';
import { ease } from './kinematics';

const PIECES = 34;
/** 解体演出时长 s */
export const BREAKUP_TIME = 9;

const vertexShader = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec4 spot; // 位置 m，w 为半宽
attribute vec3 trait; // 长度、亮度、种子
uniform vec3 flow;
varying vec2 st;
varying float heat,seed,ratio,facing;
void main(){
  heat=trait.y;
  seed=trait.z;
  ratio=trait.x/spot.w;
  vec4 eye=modelViewMatrix*vec4(spot.xyz,1.);
  vec3 axis=normalize(mat3(modelViewMatrix)*flow);
  // 沿气流看过去时尾迹被压短，至少保留一个圆形光晕。
  float across=length(axis.xy);
  facing=across;
  vec2 a=across>.001?axis.xy/across:vec2(0.,1.);
  vec2 n=vec2(-a.y,a.x);
  // y 从迎风端 -1.4 倍半宽到尾端
  float y=mix(-1.6*spot.w,trait.x,position.y+.5);
  st=vec2(position.x*2.,y/spot.w);
  eye.xyz+=(vec3(n*position.x*2.*spot.w,0.)-axis*(y>0.?y:0.)+vec3(-a*(y<0.?y:0.),0.))*.001;
  if(heat<.004)gl_Position=vec4(2.,2.,2.,1.);
  else gl_Position=projectionMatrix*eye;
  #include <logdepthbuf_vertex>
}`;
const fragmentShader = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform sampler2D noiseMap;
uniform float time;
varying vec2 st;
varying float heat,seed,ratio,facing;
void main(){
  #include <logdepthbuf_fragment>
  float t=clamp(st.y/ratio,0.,1.);
  vec3 a=texture2D(noiseMap,vec2(st.x*.16+seed,st.y*.055-time*.9+seed*3.)).rgb-.5;
  vec3 b=texture2D(noiseMap,vec2(st.x*.42-seed,st.y*.12-time*1.9)+a.rg*.12).rgb-.5;
  float x=st.x+(a.g*.7+b.r*.35)*smoothstep(0.,.35,t)*1.1;
  // 弓形激波：抛物面包住迎风端，向后收束成尾迹。
  float bow=st.y+.95-1.15*x*x;
  float rim=exp(-pow(bow/.2,2.))*(1.-smoothstep(.55,1.,abs(x)));
  float cap=smoothstep(-.1,.35,bow)*exp(-max(0.,st.y+.6)*.75)*(1.-smoothstep(.25,.95,abs(x)));
  float width=mix(.62,.2,smoothstep(0.,.5,t))+.32*t;
  float core=exp(-pow(x/(width*.42),2.));
  float wake=exp(-pow(x/width,2.))*smoothstep(-.7,.3,st.y);
  float shred=clamp(.75+1.9*a.r+1.5*b.g,0.,1.6);
  float tail=pow(1.-t,1.7);
  float halo=exp(-dot(st,st)*1.7)*.8;
  float hot=clamp(heat,0.,1.);
  vec3 orange=vec3(2.5,.72,.13),pale=vec3(3.2,1.95,.82),violet=vec3(.85,.34,.95);
  vec3 col=mix(orange,pale,hot*.8)*(rim*1.5+cap*.55)
    +mix(orange,pale,core*hot*.7)*wake*tail*shred*(.35+.8*core)
    +violet*wake*tail*(1.-core)*.32*shred
    +orange*halo*(.25+.6*(1.-facing));
  float edge=1.-smoothstep(.8,1.,abs(st.x));
  gl_FragColor=vec4(col*(1.-.38*hot)*heat*edge*smoothstep(-1.6,-1.2,st.y),1.);
}`;

export class ReentryGlow {
  readonly group = new T.Group();
  /** 激波照亮星体的光源位置（场景系）与亮度 */
  readonly source = new T.Vector3();
  glow = 0;
  /** 解体后经过的真实时间 s，未解体为负 */
  age = -1;
  private spot: T.InstancedBufferAttribute;
  private trait: T.InstancedBufferAttribute;
  private flow = { value: new T.Vector3(0, 1, 0) };
  private time = { value: 0 };
  private chunks: T.InstancedMesh;
  private heat = 0;
  private pieces: { side: T.Vector3; lag: number; size: number; life: number; seed: number; spin: T.Vector3 }[] = [];

  constructor() {
    this.group.name = '再入';
    this.group.visible = false;
    this.group.scale.setScalar(KM);
    const quad = new T.PlaneGeometry(1, 1, 1, 24);
    const geo = new T.InstancedBufferGeometry();
    geo.setIndex(quad.index);
    geo.setAttribute('position', quad.attributes.position);
    this.spot = new T.InstancedBufferAttribute(new Float32Array((PIECES + 1) * 4), 4).setUsage(T.DynamicDrawUsage);
    this.trait = new T.InstancedBufferAttribute(new Float32Array((PIECES + 1) * 3), 3).setUsage(T.DynamicDrawUsage);
    geo.setAttribute('spot', this.spot);
    geo.setAttribute('trait', this.trait);
    geo.instanceCount = 1;
    const glow = new T.Mesh(
      geo,
      new T.ShaderMaterial({
        uniforms: { noiseMap: { value: noiseMap }, flow: this.flow, time: this.time },
        vertexShader,
        fragmentShader,
        transparent: true,
        depthWrite: false,
        side: T.DoubleSide,
        blending: T.AdditiveBlending,
      }),
    );
    glow.frustumCulled = false;
    glow.renderOrder = 10;
    const rnd = rand(907);
    for (let i = 0; i < PIECES; i++) {
      const a = rnd() * Math.PI * 2;
      this.pieces.push({
        side: new T.Vector3(Math.cos(a), rnd() * 0.4 - 0.2, Math.sin(a)).multiplyScalar(0.4 + 2.6 * rnd()),
        lag: 0.6 + 9 * rnd() ** 1.7,
        size: 0.12 + 0.42 * rnd() ** 2,
        life: 3 + (BREAKUP_TIME - 3) * rnd(),
        seed: rnd(),
        spin: new T.Vector3(rnd() * 8 - 4, rnd() * 8 - 4, rnd() * 8 - 4),
      });
    }
    this.chunks = new T.InstancedMesh(
      new T.DodecahedronGeometry(0.5),
      new T.MeshStandardMaterial({ color: 0x2f2a26, roughness: 0.7, metalness: 0.6, emissive: 0xff5a1c, emissiveIntensity: 0.9 }),
      PIECES,
    );
    this.chunks.frustumCulled = false;
    this.chunks.visible = false;
    this.group.add(glow, this.chunks);
  }

  reset() {
    this.age = -1;
    this.heat = 0;
    this.group.visible = false;
    this.glow = 0;
  }

  /** flux 为驻点热流 kW/m²，wind 为迎风方向（速度方向，场景系），size 为星体特征尺寸 m。 */
  update(dt: number, position: T.Vector3, wind: T.Vector3, flux: number, size: number, broken: boolean, show: boolean) {
    this.time.value += Math.min(dt, 0.05);
    if (broken) this.age = this.age < 0 ? 0 : this.age + dt;
    else {
      this.age = -1;
      const goal = ease(Math.log10(Math.max(1, flux)), 0.3, 2.6);
      this.heat += (goal - this.heat) * (1 - Math.exp(-dt * 3));
    }
    const lit = this.heat > 0.004 && this.age < BREAKUP_TIME;
    this.group.visible = lit && show;
    this.glow = 0;
    if (!this.group.visible) return;
    this.group.position.copy(position);
    this.flow.value.copy(wind).normalize();
    const w = this.flow.value;
    const t = Math.max(0, this.age);
    const flare = broken ? Math.exp(-t * 2.4) : 0;
    const flicker = 1 + 0.07 * Math.sin(this.time.value * 47) + 0.05 * Math.sin(this.time.value * 83);
    const main = broken ? Math.exp(-t * 2.6) * (0.7 + 0.5 * flare) : this.heat ** 1.4 * flicker;
    const half = size * (0.95 + 0.4 * this.heat + 1.6 * (broken ? 1 - flare : 0));
    this.spot.setXYZW(0, 0, 0, 0, half);
    this.trait.setXYZ(0, half * (3 + 11 * this.heat), main, 0.31);
    const n = broken ? PIECES : 0;
    const geo = (this.group.children[0] as T.Mesh<T.InstancedBufferGeometry>).geometry;
    geo.instanceCount = n + 1;
    this.chunks.visible = broken;
    if (broken) {
      const right = new T.Vector3(w.y, w.z, w.x).cross(w).normalize();
      const over = new T.Vector3().crossVectors(w, right);
      const p = new T.Vector3(),
        q = new T.Quaternion(),
        e = new T.Euler(),
        m = new T.Matrix4();
      this.pieces.forEach((c, i) => {
        const drift = size * (0.25 + 1.5 * (1 - Math.exp(-t * 0.7)) + 0.25 * t);
        p.set(0, 0, 0)
          .addScaledVector(right, c.side.x * drift)
          .addScaledVector(over, c.side.z * drift)
          .addScaledVector(w, c.side.y * drift - c.lag * size * 0.16 * t * t);
        const u = t / c.life;
        const bright = 0.85 * ease(t, 0, 0.18) * Math.max(0, 1 - u) ** 1.3 * (1 + 0.2 * Math.sin(t * 29 + i * 5));
        const r = Math.max(0.12, c.size * size * 0.42);
        this.spot.setXYZW(i + 1, p.x, p.y, p.z, r);
        this.trait.setXYZ(i + 1, r * (9 + 16 * c.seed), bright, c.seed);
        q.setFromEuler(e.set(c.spin.x * t, c.spin.y * t, c.spin.z * t));
        const s = c.size * size * 0.55 * Math.max(0.001, 1 - ease(u, 0.55, 1));
        this.chunks.setMatrixAt(i, m.compose(p, q, new T.Vector3(s, s * (0.35 + c.seed), s * 0.7)));
      });
      this.chunks.instanceMatrix.needsUpdate = true;
    }
    this.spot.needsUpdate = this.trait.needsUpdate = true;
    this.source.copy(position).addScaledVector(w, size * 1.3 * KM);
    this.glow = 4e-5 * size * size * (main + 2 * flare);
  }
}
