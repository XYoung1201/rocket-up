/**
 * 箭体坠地爆炸：闪光、火球、翻滚黑烟、贴地尘环、火星和残骸。
 * 所有运动都是经过时间的解析函数，着色器只需一个时间量，中途切换机位或掉帧不会改变结果。
 */
import * as T from 'three';
import { noiseMap } from './noise';
import { KM, rand } from './util';
import { ease } from './kinematics';
import { STORM_GLSL, storm } from './weather';

const PUFFS = 330;
const SPARKS = 420;
const CHUNKS = 44;
const G = 9.81;
/** 主要演出时长 s，之后保留余烟与焦痕 */
export const BLAST_TIME = 14;

const puffVertex = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec4 path; // 初始方向 × 速度（按爆炸尺度归一），w 为阻力
attribute vec4 span; // 出生时刻、寿命、尺寸、类别（0 火球 1 烟柱 2 尘环）
attribute float seed;
uniform float time,scale,wind;
uniform vec3 sun;
varying vec2 plane,disc;
varying vec3 sunView;
varying float u,kind,tone,height,heat;
void main(){
  float age=time-span.x;
  u=age/span.y;
  kind=span.w;
  tone=seed;
  plane=position.xy*2.;
  if(u<=0.||u>=1.){gl_Position=vec4(2.,2.,2.,1.);return;}
  float travel=(1.-exp(-path.w*age))/path.w;
  vec3 p=path.xyz*travel*scale;
  float rise=kind<1.5?1.:.12;
  p.y+=rise*scale*(.075*age+.022*age*age/(1.+.12*age));
  p.x+=wind*rise*age*age*.09*scale*.06;
  float size=span.z*scale*(.34+1.*(1.-exp(-age*(kind<.5?2.6:.55))))*(1.+.5*u);
  p.y=max(p.y,size*.2);
  heat=kind<.5?1.15*exp(-age*.72):kind<1.5?.85*exp(-age*2.6)+.32*exp(-max(0.,p.y)/(scale*.16))*exp(-time*.22):.5*exp(-age*7.);
  float a=seed*6.283+age*(seed-.5)*.5;
  float c=cos(a),s=sin(a);
  vec2 q=mat2(c,s,-s,c)*position.xy*size*2.;
  vec4 eye=modelViewMatrix*vec4(p,1.);
  height=(p.y+dot(q,normalize(mat3(modelViewMatrix)[1]).xy))/size;
  disc=q/size;
  sunView=mat3(viewMatrix)*sun;
  eye.xy+=q*.001;
  gl_Position=projectionMatrix*eye;
  #include <logdepthbuf_vertex>
}`;
const puffFragment = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform sampler2D noiseMap;
uniform float day,time;
uniform vec3 dust;
${STORM_GLSL}
varying vec2 plane,disc;
varying vec3 sunView;
varying float u,kind,tone,height,heat;
void main(){
  #include <logdepthbuf_fragment>
  float r=length(plane);
  if(r>1.)discard;
  vec2 base=vec2(tone*17.31,tone*9.17);
  vec3 a=texture2D(noiseMap,plane*.13+base+u*.05).rgb-.5;
  vec3 b=texture2D(noiseMap,plane*.37+base.yx*1.7-u*.09+a.rg*.16).rgb-.5;
  float lobe=a.r+a.g*.8+b.b*.7+b.r*.4;
  float body=(1.-smoothstep(.12,.92,r+lobe*.95))*(1.-smoothstep(.62,1.,r));
  float fade=smoothstep(0.,.05,u)*pow(1.-u,kind<.5?1.1:.9);
  float density=clamp(body*(1.25+1.1*b.g)*fade*(kind<1.5?.92:.4)*smoothstep(-.1,.34,height),0.,1.);
  if(density<.004)discard;
  vec3 n=vec3(disc,sqrt(max(0.,1.-r*r)));
  // 每团烟按球面受光，向阳面亮、背阳面暗，叠起来有体积。
  float lit=clamp(.5+.55*dot(n,sunView)+b.r*1.5+a.g*1.1,.16,1.4);
  vec3 soot=mix(vec3(.062,.058,.055),vec3(.36,.35,.34),smoothstep(.1,.95,u+tone*.25));
  vec3 smoke=(kind<1.5?soot:dust)*lit*(.03+.97*day)*(1.-.45*storm.w);
  // 温度由中心向外、由新到旧下降：白黄、橙、暗红，最后只剩黑烟。
  float t=clamp(heat*(1.62-.8*r+1.9*b.g+1.3*a.r)-.16,0.,1.);
  vec3 fire=vec3(4.9,1.32,.17)*t*t+vec3(3.2,2.3,.95)*pow(t,5.);
  gl_FragColor=vec4((smoke*(1.-.8*t)+fire)*density,density*(1.-.35*t));
}`;
const sparkVertex = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec4 path;
attribute vec2 span;
attribute float end;
uniform float time,scale;
varying float glow;
vec3 at(float t){
  float k=.42;
  float f=(1.-exp(-k*t))/k;
  return vec3(path.xz*f,path.y*f-4.9*t*t*.72).xzy+vec3(0.,scale*.1,0.);
}
void main(){
  float age=time-span.x;
  float u=age/span.y;
  vec3 p=at(max(0.,age-end*.07));
  glow=(u<=0.||p.y<0.)?0.:pow(max(0.,1.-u),1.5)*(1.-.8*end);
  p.y=max(p.y,.05);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
  #include <logdepthbuf_vertex>
}`;
const sparkFragment = /* glsl */ `
#include <logdepthbuf_pars_fragment>
varying float glow;
void main(){
  #include <logdepthbuf_fragment>
  if(glow<.01)discard;
  gl_FragColor=vec4(vec3(5.2,2.1+1.6*glow,.5+glow)*glow,1.);
}`;
const groundVertex = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec2 p;
void main(){
  p=uv*2.-1.;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
  #include <logdepthbuf_vertex>
}`;
/** 焦痕、余火映光与冲击波环画在同一张贴地面片上。 */
const groundFragment = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform sampler2D noiseMap;
uniform float time,burn,ring;
varying vec2 p;
void main(){
  #include <logdepthbuf_fragment>
  float r=length(p);
  if(r>1.)discard;
  vec3 n=texture2D(noiseMap,p*.6+.3).rgb-.5;
  vec3 f=texture2D(noiseMap,p*1.9+.1).rgb-.5;
  float ang=texture2D(noiseMap,vec2(atan(p.y,p.x)/6.2832*3.,.37)).g-.5;
  float mark=(1.-smoothstep(.1,.34,r+n.r*.16+ang*.2+f.g*.06))*smoothstep(0.,.2,time)*burn;
  float front=min(1.,1.-exp(-time*2.6));
  float shock=exp(-pow((r-front)/.035,2.))*exp(-time*3.6)*ring;
  float glow=exp(-r*r*16.)*exp(-time*.55);
  float ember=smoothstep(.08,.3,f.r+.2*sin(time*3.+n.g*40.)*.4)*mark*exp(-time*.12);
  vec3 col=vec3(4.2,1.35,.24)*(glow*.55+ember*.8)+vec3(.95,.86,.74)*shock*.6;
  float a=max(mark*.82,shock*.32);
  gl_FragColor=vec4(vec3(.012,.011,.01)*mark+col,a);
}`;

interface Chunk {
  v: T.Vector3;
  spin: T.Vector3;
  size: T.Vector3;
  land: number;
}

export class Blast {
  readonly frame = new T.Group();
  active = false;
  /** 爆炸后经过的真实时间 s */
  age = 0;
  /** 火光亮度，由场景共用的点光源照出 */
  glow = 0;
  private enu = new T.Group();
  private ecef = new T.Vector3();
  private u = {
    noiseMap: { value: noiseMap },
    storm,
    time: { value: 0 },
    scale: { value: 60 },
    wind: { value: 0 },
    sun: { value: new T.Vector3() },
    day: { value: 1 },
    dust: { value: new T.Color(0.5, 0.44, 0.36) },
    burn: { value: 1 },
    ring: { value: 1 },
  };
  private parts: T.Object3D[] = [];
  private ground: T.Mesh;
  private flash: T.Sprite;
  private chunks: T.InstancedMesh;
  private flight: Chunk[] = [];

  constructor() {
    const rnd = rand(5511);
    this.frame.name = '坠毁';
    this.frame.visible = false;
    this.enu.scale.setScalar(KM);
    this.frame.add(this.enu);
    const mat = (vertexShader: string, fragmentShader: string, additive = false) =>
      new T.ShaderMaterial({
        uniforms: this.u,
        vertexShader,
        fragmentShader,
        transparent: true,
        depthWrite: false,
        ...(additive
          ? { blending: T.AdditiveBlending }
          : { blending: T.CustomBlending, blendSrc: T.OneFactor, blendDst: T.OneMinusSrcAlphaFactor }),
      });
    const add = (o: T.Object3D, order: number) => {
      o.frustumCulled = false;
      o.renderOrder = order;
      this.enu.add(o);
      this.parts.push(o);
      return o;
    };
    this.ground = new T.Mesh(new T.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), mat(groundVertex, groundFragment));
    this.ground.position.y = 0.25;
    add(this.ground, 1);

    const quad = new T.PlaneGeometry(1, 1);
    const geo = new T.InstancedBufferGeometry();
    geo.setIndex(quad.index);
    geo.setAttribute('position', quad.attributes.position);
    const path = new Float32Array(PUFFS * 4),
      span = new Float32Array(PUFFS * 4),
      seed = new Float32Array(PUFFS);
    for (let i = 0; i < PUFFS; i++) {
      const kind = i < 70 ? 2 : i < 250 ? 1 : 0;
      const a = rnd() * Math.PI * 2;
      const out = Math.sqrt(rnd());
      if (kind === 2) {
        const v = 1.5 + 1.3 * rnd();
        path.set([Math.cos(a) * v, 0.03 + 0.1 * rnd(), Math.sin(a) * v, 1.5], i * 4);
        span.set([rnd() * 0.12, 5 + 5 * rnd(), 0.2 + 0.16 * rnd(), 2], i * 4);
      } else if (kind === 1) {
        const late = i >= 130;
        const v = (late ? 0.14 : 0.95) * out;
        path.set([Math.cos(a) * v, (late ? 0.12 : 0.15) + (late ? 0.35 : 0.95) * rnd(), Math.sin(a) * v, late ? 0.5 : 1.1], i * 4);
        // 持续冒出的烟柱覆盖约一分半钟，之后自然散尽。
        span.set([late ? 0.3 + ((i - 130) / 120) ** 1.7 * 70 : 0.1 + rnd() * 0.7, late ? 11 + 7 * rnd() : 8 + 6 * rnd(), late ? 0.27 + 0.16 * rnd() : 0.32 + 0.26 * rnd(), 1], i * 4);
      } else {
        const v = (0.35 + 0.95 * rnd()) * (0.4 + 0.6 * out);
        path.set([Math.cos(a) * v, 0.2 + 1.05 * rnd(), Math.sin(a) * v, 2 + rnd()], i * 4);
        span.set([rnd() * 0.22, 2.2 + 2.4 * rnd(), 0.32 + 0.26 * rnd(), 0], i * 4);
      }
      seed[i] = rnd();
    }
    geo.setAttribute('path', new T.InstancedBufferAttribute(path, 4));
    geo.setAttribute('span', new T.InstancedBufferAttribute(span, 4));
    geo.setAttribute('seed', new T.InstancedBufferAttribute(seed, 1));
    geo.instanceCount = PUFFS;
    add(new T.Mesh(geo, mat(puffVertex, puffFragment)), 9);

    const sp = new Float32Array(SPARKS * 8),
      ss = new Float32Array(SPARKS * 4),
      se = new Float32Array(SPARKS * 2);
    for (let i = 0; i < SPARKS; i++) {
      const a = rnd() * Math.PI * 2;
      const v = 14 + 74 * rnd() ** 1.6;
      const rise = 8 + 52 * rnd();
      const born = rnd() ** 2 * 0.9,
        life = 1 + 2.6 * rnd();
      for (const k of [0, 1]) {
        sp.set([Math.cos(a) * v, rise, Math.sin(a) * v, 0], (i * 2 + k) * 4);
        ss.set([born, life], (i * 2 + k) * 2);
        se[i * 2 + k] = k;
      }
    }
    const lines = new T.BufferGeometry();
    lines.setAttribute('position', new T.BufferAttribute(new Float32Array(SPARKS * 6), 3));
    lines.setAttribute('path', new T.BufferAttribute(sp, 4));
    lines.setAttribute('span', new T.BufferAttribute(ss, 2));
    lines.setAttribute('end', new T.BufferAttribute(se, 1));
    add(new T.LineSegments(lines, mat(sparkVertex, sparkFragment, true)), 10);

    // 残骸取弯曲蒙皮的形状，按弹道飞出，落地后停住。
    const shell = new T.CylinderGeometry(1, 1, 2, 9, 2, true, 0, 1.9);
    shell.translate(0, 0, -0.75);
    this.chunks = new T.InstancedMesh(
      shell,
      new T.MeshStandardMaterial({ color: 0x4a4744, roughness: 0.82, metalness: 0.45, side: T.DoubleSide }),
      CHUNKS,
    );
    for (let i = 0; i < CHUNKS; i++) {
      const a = rnd() * Math.PI * 2,
        v = 7 + 34 * rnd(),
        up = 9 + 27 * rnd();
      const s = 0.4 + 1.5 * rnd() ** 2;
      this.flight.push({
        v: new T.Vector3(Math.cos(a) * v, up, Math.sin(a) * v),
        spin: new T.Vector3(rnd() * 5 - 2.5, rnd() * 5 - 2.5, rnd() * 5 - 2.5),
        size: new T.Vector3(s, s * (0.6 + rnd()), s),
        land: (up + Math.sqrt(up * up + 2 * G * 3)) / G,
      });
    }
    this.chunks.castShadow = true;
    add(this.chunks, 0);

    const glow = document.createElement('canvas');
    glow.width = glow.height = 128;
    const c = glow.getContext('2d')!;
    const g = c.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (const [k, v] of [[0, 1], [0.12, 0.62], [0.35, 0.17], [0.65, 0.03], [1, 0]]) g.addColorStop(k, `rgba(255,255,255,${v})`);
    c.fillStyle = g;
    c.fillRect(0, 0, 128, 128);
    this.flash = new T.Sprite(
      new T.SpriteMaterial({ map: new T.CanvasTexture(glow), blending: T.AdditiveBlending, transparent: true, depthWrite: false, depthTest: false }),
    );
    add(this.flash, 12);
  }

  /** ecef 为地固系场景坐标（km），height 为箭体剩余高度（m），vapor 为海面。 */
  start(ecef: T.Vector3, height: number, sea: boolean) {
    this.ecef.copy(ecef);
    this.enu.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), ecef.clone().normalize());
    this.u.scale.value = T.MathUtils.clamp(height, 28, 90) * 0.8;
    this.ground.scale.setScalar(this.u.scale.value * 3.2);
    this.u.burn.value = sea ? 0 : 1;
    this.u.dust.value.setRGB(...((sea ? [0.78, 0.84, 0.88] : [0.5, 0.44, 0.36]) as [number, number, number]));
    this.age = this.glow = 0;
    this.active = true;
  }
  stop() {
    this.active = false;
    this.glow = 0;
    this.frame.visible = false;
  }

  get scale() {
    return this.u.scale.value;
  }

  update(dt: number, center: T.Vector3, gmst: number, sun: T.Vector3, wind: number, show: boolean) {
    if (!this.active) return;
    this.age += dt;
    const t = this.age;
    this.frame.visible = show;
    this.frame.rotation.y = gmst;
    this.frame.position.copy(this.ecef).applyQuaternion(this.frame.quaternion).add(center);
    const up = this.frame.position.clone().sub(center).normalize();
    const S = this.u.scale.value;
    this.u.time.value = t;
    this.u.wind.value = 0.5 + wind;
    this.u.sun.value.copy(sun);
    this.u.day.value = ease(up.dot(sun), -0.16, 0.21);
    const flicker = 1 + 0.16 * Math.sin(t * 31) + 0.1 * Math.sin(t * 53);
    // 光源常驻场景，只改亮度和位置。灯光数量不变，爆炸瞬间不会触发材质重新编译。
    this.glow = show ? 0.9 * Math.exp(-t * 2.4) + 0.12 * flicker * Math.exp(-t * 0.35) : 0;
    const f = Math.exp(-t * 7);
    this.flash.visible = f > 0.004;
    this.flash.material.color.setRGB(7 * f, 5.2 * f, 3 * f);
    this.flash.scale.setScalar(S * (2.4 + 5 * (1 - f)));
    this.flash.position.y = S * 0.25;
    if (t < 9) {
      const m = new T.Matrix4(),
        p = new T.Vector3(),
        q = new T.Quaternion(),
        e = new T.Euler();
      this.flight.forEach((c, i) => {
        const k = Math.min(t, c.land);
        p.set(c.v.x * k, 3 + c.v.y * k - 0.5 * G * k * k, c.v.z * k);
        p.y = Math.max(p.y, c.size.x * 0.25);
        q.setFromEuler(e.set(c.spin.x * k, c.spin.y * k, c.spin.z * k));
        this.chunks.setMatrixAt(i, m.compose(p, q, c.size));
      });
      this.chunks.instanceMatrix.needsUpdate = true;
    }
  }
}
